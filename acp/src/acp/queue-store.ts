import { preserveQueueMetadata, queueRevision, readRecoveredSnapshot, snapshotMessages, updateSnapshot, type SnapshotTab } from "../../../dist/app/session/tab-snapshot.js";
import { resolve } from "node:path";
import { getAgentDir } from "@earendil-works/pi-coding-agent";
import type { DesktopQueuedForkMessage, DesktopQueuedUserMessage } from "./desktop-commands.js";
import { tuiTabSnapshotPath } from "./tui-tabs.js";

export interface PersistedDesktopQueues {
	readonly owner?: { revision: string };
	readonly auto: DesktopQueuedUserMessage[];
	readonly deferred: DesktopQueuedUserMessage[];
	readonly fork?: DesktopQueuedForkMessage[];
}

type MutableTab = Record<string, unknown> & {
	path: string;
	autoUserMessages?: DesktopQueuedUserMessage[];
	deferredUserMessages?: DesktopQueuedUserMessage[];
	forkUserMessages?: DesktopQueuedForkMessage[];
};

const EMPTY_QUEUES: PersistedDesktopQueues = { auto: [], deferred: [] };
const writeTails = new Map<string, Promise<void>>();
type MutableTabState = { version: number; cwd?: string; activePath?: string; tabs: MutableTab[] };

export async function loadDesktopQueues(
	cwd: string,
	sessionPath: string | undefined,
	agentDir = getAgentDir(),
): Promise<PersistedDesktopQueues> {
	if (!sessionPath) return EMPTY_QUEUES;
	const parsed = await readRecoveredSnapshot(tuiTabSnapshotPath(cwd, agentDir));
	const target = resolve(sessionPath);
	const tab = parsed?.tabs.find(candidate => resolve(candidate.path) === target);
	return { ...(tab ? queuesFromTab(tab) : EMPTY_QUEUES), owner: { revision: queueRevision(tab) } };
}

export function saveDesktopQueues(
	cwd: string,
	sessionPath: string | undefined,
	queues: PersistedDesktopQueues,
	agentDir = getAgentDir(),
): Promise<void> {
	if (!sessionPath) return Promise.resolve();
	let revision: string;
	return updateTabState(cwd, agentDir, (existing) => {
		const target = resolve(sessionPath);
		let tab = existing.tabs.find((candidate) => resolve(candidate.path) === target);
		if (queues.owner && queues.owner.revision !== queueRevision(tab)) {
			throw new Error("Session queue changed in another client. Reopen before sending.");
		}
		if (!tab) {
			tab = { path: target };
			existing.tabs.push(tab);
		}
		const original = { ...tab };
		if (queues.auto.length > 0) tab.autoUserMessages = queues.auto.map(cloneMessage);
		else delete tab.autoUserMessages;
		if (queues.deferred.length > 0) tab.deferredUserMessages = queues.deferred.map(cloneMessage);
		else delete tab.deferredUserMessages;
		if (queues.fork !== undefined) {
			if (queues.fork.length > 0) tab.forkUserMessages = queues.fork.map(cloneMessage);
			else delete tab.forkUserMessages;
		}
		preserveQueueMetadata(original, tab);
		revision = queueRevision(tab);
	}, () => { if (queues.owner) queues.owner.revision = revision; });
}

/** Remove an unpublished orphan entirely, not an empty-but-restorable tab. */
export function removeDesktopQueueTab(cwd: string, sessionPath: string, agentDir = getAgentDir()): Promise<void> {
	return updateTabState(cwd, agentDir, (existing) => {
		const target = resolve(sessionPath);
		existing.tabs = existing.tabs.filter((tab) => resolve(tab.path) !== target);
		if (existing.activePath && resolve(existing.activePath) === target) delete existing.activePath;
	});
}

function updateTabState(cwd: string, agentDir: string, update: (existing: MutableTabState) => void, committed?: () => void): Promise<void> {
	const path = tuiTabSnapshotPath(cwd, agentDir);
	const previous = writeTails.get(path) ?? Promise.resolve();
	const write = previous.catch(() => {}).then(async () => {
		await updateSnapshot(path, loaded => {
			const existing = (loaded ?? { version: 4, tabs: [] }) as MutableTabState;
			update(existing);
			existing.version = 4;
			existing.cwd = typeof existing.cwd === "string" ? existing.cwd : resolve(cwd);
			return existing;
		});
		committed?.();
	}).finally(() => {
		if (writeTails.get(path) === write) writeTails.delete(path);
	});
	writeTails.set(path, write);
	return write;
}

function queuesFromTab(tab: SnapshotTab): PersistedDesktopQueues {
	return {
		auto: snapshotMessages(tab, "autoUserMessages"),
		deferred: snapshotMessages(tab, "deferredUserMessages"),
		fork: snapshotMessages(tab, "forkUserMessages"),
	};
}

function cloneMessage(message: DesktopQueuedForkMessage): DesktopQueuedForkMessage {
	return {
		id: message.id,
		promptText: message.promptText,
		displayText: message.displayText,
		images: message.images.map((image) => ({ ...image })),
		...(message.error !== undefined ? { error: message.error } : {}),
	};
}
