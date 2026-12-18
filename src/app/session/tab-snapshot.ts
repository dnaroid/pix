import { createHash, randomUUID } from "node:crypto";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { lock } from "proper-lockfile";
import { logPixEvent } from "../logger.js";

type Row = Record<string, unknown>;
type QueueKey = "autoUserMessages" | "deferredUserMessages" | "forkUserMessages";
type RawMessage = Row & {
	id?: string;
	promptText: string;
	displayText: string;
	images?: Array<{ type: "image"; data: string; mimeType: string }>;
};
export type SnapshotTab = Row & { path: string };
export type TabSnapshot = Row & { version: number; tabs: SnapshotTab[] };

function record(value: unknown): value is Row {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

function validMessage(value: unknown): value is RawMessage {
	return record(value) && typeof value.promptText === "string" && typeof value.displayText === "string"
		&& (value.id === undefined || typeof value.id === "string")
		&& (value.images === undefined || (Array.isArray(value.images) && value.images.every(image =>
			record(image) && image.type === "image" && typeof image.data === "string" && typeof image.mimeType === "string")));
}

function validSnapshot(value: unknown): value is TabSnapshot {
	if (!record(value) || typeof value.version !== "number" || ![1, 2, 3, 4].includes(value.version) || !Array.isArray(value.tabs)) return false;
	const paths = new Map<string, boolean>();
	for (const tab of value.tabs) {
		if (!record(tab) || typeof tab.path !== "string" || !tab.path) return false;
		const path = resolve(tab.path);
		let queued = false;
		for (const queue of [tab.autoUserMessages, tab.deferredUserMessages, tab.forkUserMessages]) {
			if (queue !== undefined && (!Array.isArray(queue) || !queue.every(validMessage))) return false;
			if (Array.isArray(queue) && queue.length) queued = true;
		}
		if (paths.has(path) && (paths.get(path) || queued)) return false;
		paths.set(path, queued);
	}
	return true;
}

// Match the original wire fields, before either client synthesizes a missing ID.
// Early digests and all worker deliveries used plain UUIDs. Text is not proof
// of authorship: pause the ordered batch for review, never discard a match.
function legacyDelivery(message: Row): boolean {
	return (typeof message.id === "string" && /^supervisor-digest:[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/iu.test(message.id))
		|| (typeof message.promptText === "string" && /^(?:\[Supervisor(?: worker rules| digest| rework)?\]|\0pix:supervisor-response:)/u.test(message.promptText));
}

function pauseLegacyDeliveries(snapshot: TabSnapshot): boolean {
	let changed = false;
	for (const tab of snapshot.tabs) {
		for (const key of ["autoUserMessages", "forkUserMessages"]) {
			const messages = tab[key];
			if (!Array.isArray(messages) || !messages.some(legacyDelivery)) continue;
			// Once classified, give ID-less rows one shared identity so both
			// clients can preserve their unknown fields on later saves.
			for (const message of messages) if (!message.id) message.id = randomUUID();
			tab.deferredUserMessages = [...(Array.isArray(tab.deferredUserMessages) ? tab.deferredUserMessages : []), ...messages];
			delete tab[key];
			changed = true;
		}
	}
	return changed;
}

// An ordinary legacy queue must not be rewritten merely to assign IDs. Give
// each missing ID a stable projection until the first save, even for identical
// neighbors. Both writers check the original queue revision before merging.
function projectedId(tab: SnapshotTab, key: QueueKey, item: RawMessage, index: number): string {
	if (item.id) return item.id;
	return "queued-user-" + createHash("sha256").update(JSON.stringify([tab.path, key, index, item])).digest("hex");
}

export function snapshotMessages(tab: SnapshotTab, key: QueueKey) {
	const messages = tab[key];
	if (!Array.isArray(messages)) return [];
	return messages.map((item, index) => {
		if (!validMessage(item)) throw new Error("Invalid queued message in Pix tab snapshot");
		return {
			id: projectedId(tab, key, item, index),
			promptText: item.promptText,
			displayText: item.displayText,
			images: (item.images ?? []).map(({ type, data, mimeType }) => ({ type, data, mimeType })),
			...(typeof item.error === "string" ? { error: item.error } : {}),
		};
	});
}

// Runtime clones only know their own fields. Carry opaque metadata across a
// save for surviving rows, not for removed messages or replacement images.
export function preserveQueueMetadata(original: SnapshotTab, next: SnapshotTab): void {
	for (const key of ["autoUserMessages", "deferredUserMessages", "forkUserMessages"] as const) {
		const before = original[key];
		const after = next[key];
		if (!Array.isArray(before) || !Array.isArray(after)) continue;
		const byId = new Map(before.map((item, index) => [projectedId(original, key, item, index), item]));
		next[key] = after.map(item => {
			const old = byId.get(item.id);
			if (!old || old === item || !Array.isArray(item.images)) return item;
			const { error: _error, images, ...fields } = old;
			return { ...fields, ...item, images: item.images.map((image: Row, index: number) => {
				const prior = images?.[index];
				return prior?.data === image.data && prior.mimeType === image.mimeType ? { ...prior, ...image } : image;
			}) };
		});
	}
}

/** Both clients must commit queue changes against the version they loaded. */
export function queueRevision(tab?: SnapshotTab): string {
	return createHash("sha256").update(JSON.stringify([tab?.autoUserMessages ?? [], tab?.deferredUserMessages ?? [], tab?.forkUserMessages ?? []])).digest("hex");
}

export async function readSnapshot(path: string): Promise<TabSnapshot | undefined> {
	let raw: string;
	try {
		raw = await readFile(path, "utf8");
	} catch (error) {
		if (record(error) && error.code === "ENOENT") return undefined;
		throw new Error("Cannot read Pix tab snapshot");
	}
	let parsed: unknown;
	try { parsed = JSON.parse(raw); } catch { /* Never log JSON snippets. */ }
	if (!validSnapshot(parsed)) throw new Error("Invalid or unsupported Pix tab snapshot; refusing to overwrite queues");
	return parsed;
}

/** Windows refuses to replace a file another process (an unlocked reader) has
 * open; that sharing violation is transient, so retry it briefly. */
async function replaceFile(temp: string, path: string): Promise<void> {
	for (let attempt = 0; ; attempt++) {
		try { return await rename(temp, path); } catch (error) {
			const code = record(error) ? error.code : undefined;
			if (process.platform !== "win32" || attempt >= 10 || !(code === "EPERM" || code === "EACCES" || code === "EBUSY")) throw error;
			await new Promise(resolve => setTimeout(resolve, 10 * (attempt + 1)));
		}
	}
}

/** Serialize the entire read/modify/rename across processes, not just the rename. */
export async function updateSnapshot(path: string, update: (current: TabSnapshot | undefined) => TabSnapshot | undefined, temp = `${path}.${process.pid}.${randomUUID()}.tmp`): Promise<TabSnapshot | undefined> {
	await mkdir(dirname(path), { recursive: true });
	let compromised = false;
	const release = await lock(path, {
		realpath: false, retries: { retries: 12, minTimeout: 15, maxTimeout: 250 },
		onCompromised: () => { compromised = true; },
	});
	let created = false;
	try {
		const current = await readSnapshot(path);
		const next = update(current);
		if (!next) return current;
		if (!validSnapshot(next)) throw new Error("Cannot save invalid Pix tab snapshot");
		await writeFile(temp, JSON.stringify(next, null, 2), { flag: "wx", mode: 0o600 });
		created = true;
		if (compromised) throw new Error("Lost Pix tab snapshot lock");
		await replaceFile(temp, path);
		return next;
	} catch (error) {
		if (created) await rm(temp, { force: true }).catch(() => logPixEvent("warn", "tabs:temp-cleanup-failed"));
		throw error;
	} finally {
		await release().catch(() => logPixEvent("warn", "tabs:unlock-failed"));
	}
}

/** No caller receives runnable queues until the hold has been committed. */
export async function readRecoveredSnapshot(path: string): Promise<TabSnapshot | undefined> {
	const snapshot = await readSnapshot(path);
	if (!snapshot || !pauseLegacyDeliveries(snapshot)) return snapshot;
	return updateSnapshot(path, latest => latest && pauseLegacyDeliveries(latest) ? latest : undefined);
}
