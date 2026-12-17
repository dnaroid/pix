import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { readRecoveredSnapshot, snapshotMessages, updateSnapshot } from "../../dist/app/session/tab-snapshot.js";
import { TuiSnapshotWriter } from "../../dist/app/session/tui-snapshot-writer.js";
import { loadDesktopQueues, saveDesktopQueues } from "../src/acp/queue-store.js";
import { tuiTabSnapshotPath } from "../src/acp/tui-tabs.js";

const message = (promptText: string, id = randomUUID() as string) => ({
	id, promptText, displayText: "display", images: [{ type: "image" as const, data: "YQ==", mimeType: "image/png" }],
});

async function fixture() {
	const root = fileURLToPath(new URL("../../.pi/artifacts/", import.meta.url));
	await mkdir(root, { recursive: true });
	const dir = await mkdtemp(join(root, "queue-recovery-"));
	const path = tuiTabSnapshotPath(dir, dir);
	await mkdir(dirname(path), { recursive: true });
	const tabs = [message("wake", `supervisor-digest:${randomUUID()}`), message("[Supervisor digest] old"),
		message("[Supervisor worker rules] rules\n\n[Supervisor] task"), message("[Supervisor] user quote"),
		message("[Supervisor rework] redo"), message("\0pix:supervisor-response:{}")].map((item, index) => ({
		path: join(dir, `${index}.jsonl`), extra: index, autoUserMessages: [message("before"), item, message("after")],
		deferredUserMessages: [message("review")], forkUserMessages: [message("fork")],
	}));
	const normal = { path: join(dir, "normal.jsonl"), autoUserMessages: [message("quote [Supervisor]", "supervisor-digest:example")] };
	const bytes = JSON.stringify({ version: 4, extra: true, tabs: [...tabs, normal] });
	await writeFile(path, bytes);
	return { dir, path, tabs, normal, bytes };
}

for (const first of ["Desktop", "TUI"]) test(`${first} first: mixed queues held once without registry or history`, async () => {
	const { dir, path, tabs, normal } = await fixture();
	if (first === "Desktop") await loadDesktopQueues(dir, normal.path, dir);
	else await readRecoveredSnapshot(path);
	const committed = await readFile(path, "utf8");
	const snapshot = (await readRecoveredSnapshot(path))!;
	assert.equal(snapshot.extra, true);
	for (const [index, tab] of tabs.entries()) {
		const queues = await loadDesktopQueues(dir, tab.path, dir);
		assert.deepEqual(queues.auto, []);
		assert.deepEqual(queues.deferred, [...tab.deferredUserMessages, ...tab.autoUserMessages]);
		assert.deepEqual(queues.fork, tab.forkUserMessages);
		assert.deepEqual(snapshot.tabs[index], { path: tab.path, extra: index, deferredUserMessages: queues.deferred, forkUserMessages: queues.fork });
	}
	assert.equal(await readFile(path, "utf8"), committed);
	const desktop = await loadDesktopQueues(dir, normal.path, dir);
	assert.deepEqual(desktop.auto, normal.autoUserMessages);
	const tui = new TuiSnapshotWriter();
	tui.remember(snapshot.tabs);
	tui.rememberLoaded([normal.path]);
	const takeTui = () => tui.save(path, `${path}.tmp`, { version: 4, tabs: [{ path: normal.path }] });
	const takeDesktop = () => saveDesktopQueues(dir, normal.path, { ...desktop, auto: [] }, dir);
	const [winner, stale] = first === "Desktop" ? [takeDesktop, takeTui] : [takeTui, takeDesktop];
	await winner();
	await assert.rejects(stale(), /another client/);
	assert.deepEqual((await loadDesktopQueues(dir, normal.path, dir)).auto, []);
	const latest = (await readRecoveredSnapshot(path))!;
	assert.equal(latest.extra, true);
	assert.deepEqual(latest.tabs.filter(tab => tab.path !== normal.path), snapshot.tabs.slice(0, -1));
});

test("an initially empty TUI cannot drop a tab created by another writer", async () => {
	const { path, normal } = await fixture();
	const writer = new TuiSnapshotWriter();
	writer.remember([]);
	const other = { path: normal.path, input: { text: "draft", cursor: 5 }, extra: true };
	await writeFile(path, JSON.stringify({ version: 4, tabs: [other] }));
	for (let save = 0; save < 2; save++) {
		await writer.save(path, `${path}.tmp`, { version: 4, tabs: [] });
		assert.deepEqual((await readRecoveredSnapshot(path))!.tabs, [other]);
	}
});

test("old ID-less fork deliveries keep opaque fields across recovery and Desktop save", async () => {
	const { dir, path, normal } = await fixture();
	const { id: _id, ...legacy } = message("[Supervisor] old");
	const item = { ...legacy, opaque: 42 };
	for (const version of [1, 2, 3, 4]) {
		await writeFile(path, JSON.stringify({ version, tabs: [{ ...normal, forkUserMessages: [item] }] }));
		const queues = await loadDesktopQueues(dir, normal.path, dir);
		assert.deepEqual(queues.auto, normal.autoUserMessages);
		assert.deepEqual(queues.fork, []);
		assert.equal(queues.deferred.length, 1);
		const id = queues.deferred[0]!.id;
		assert.ok(id);
		await saveDesktopQueues(dir, normal.path, queues, dir);
		assert.deepEqual((await readRecoveredSnapshot(path))!.tabs[0]!.deferredUserMessages, [{ ...item, id }]);
	}
});

test("ordinary ID-less neighbors retain opaque fields after a take without a migration write", async () => {
	const { dir, path, normal } = await fixture();
	const { id: _id, ...item } = message("same");
	const first = { ...item, opaque: 1 };
	const second = { ...item, opaque: 2 };
	const raw = JSON.stringify({ version: 4, tabs: [{ path: normal.path, autoUserMessages: [first, second] }] });
	await writeFile(path, raw);
	const queues = await loadDesktopQueues(dir, normal.path, dir);
	const original = (await readRecoveredSnapshot(path))!.tabs[0]!;
	assert.deepEqual(snapshotMessages(original, "autoUserMessages"), queues.auto);
	assert.equal(await readFile(path, "utf8"), raw);
	assert.notEqual(queues.auto[0]!.id, queues.auto[1]!.id);
	await saveDesktopQueues(dir, normal.path, { ...queues, auto: queues.auto.slice(1) }, dir);
	assert.deepEqual((await readRecoveredSnapshot(path))!.tabs[0]!.autoUserMessages, [{ ...second, id: queues.auto[1]!.id }]);
	await writeFile(path, raw);
	const writer = new TuiSnapshotWriter();
	writer.remember([original]);
	writer.rememberLoaded([normal.path]);
	await writer.save(path, `${path}.tmp`, { version: 4, tabs: [{ path: normal.path, autoUserMessages: queues.auto.slice(1) }] });
	assert.deepEqual((await readRecoveredSnapshot(path))!.tabs[0]!.autoUserMessages, [{ ...second, id: queues.auto[1]!.id }]);
});

test("independent processes serialize snapshot updates with migration", async () => {
	const { path, tabs } = await fixture();
	const module = new URL("../../dist/app/session/tab-snapshot.js", import.meta.url).href;
	await Promise.all([0, 1, 2, 3].map(index => promisify(execFile)(process.execPath, ["--input-type=module", "-e", `
		import { readRecoveredSnapshot, updateSnapshot } from ${JSON.stringify(module)};
		const path = process.argv[1];
		await readRecoveredSnapshot(path);
		await updateSnapshot(path, current => ({ ...current, count: (current.count ?? 0) + 1 }));
	`, path, String(index)])));
	const snapshot = (await readRecoveredSnapshot(path))!;
	assert.equal(snapshot.count, 4);
	assert.deepEqual(snapshot.tabs[0]!.deferredUserMessages, [...tabs[0]!.deferredUserMessages, ...tabs[0]!.autoUserMessages]);
});

test("malformed registry is inert and unknown message fields survive both writers", async () => {
	const { dir, path, tabs } = await fixture();
	const registry = join(dir, ".pi", "supervisor", "registry.json");
	await mkdir(dirname(registry), { recursive: true });
	await writeFile(registry, "{broken");
	const tab = tabs[2]!;
	const held = tab.autoUserMessages[1]!;
	Object.assign(held, { extra: true });
	Object.assign(held.images[0]!, { extra: true });
	await writeFile(path, JSON.stringify({ version: 4, tabs: [tab] }));
	const queues = await loadDesktopQueues(dir, tab.path, dir);
	assert.deepEqual(queues.auto, []);
	await saveDesktopQueues(dir, tab.path, queues, dir);
	const writer = new TuiSnapshotWriter();
	writer.remember((await readRecoveredSnapshot(path))!.tabs);
	writer.rememberLoaded([tab.path]);
	await writer.save(path, `${path}.tmp`, { version: 4, tabs: [{ path: tab.path, deferredUserMessages: queues.deferred }] });
	assert.deepEqual((await readRecoveredSnapshot(path))!.tabs[0]!.deferredUserMessages, [...tab.deferredUserMessages, ...tab.autoUserMessages]);
	assert.equal(await readFile(registry, "utf8"), "{broken");
});

test("failed commit leaves original intact and recoverable; invalid and newer snapshots never overwritten", async () => {
	const { dir, path, normal, bytes } = await fixture();
	await assert.rejects(updateSnapshot(path, () => ({ version: 4, tabs: [] }), join(dir, "missing", "temp")), /ENOENT/);
	assert.equal(await readFile(path, "utf8"), bytes);
	assert.equal((await readRecoveredSnapshot(path))!.tabs[0]!.autoUserMessages, undefined);
	for (const raw of ["{secret", bytes.replace('"version":4', '"version":5'), bytes.replace('"images":[', '"images":[null,')]) {
		await writeFile(path, raw);
		await assert.rejects(loadDesktopQueues(dir, normal.path, dir), /Invalid or unsupported/);
		await assert.rejects(saveDesktopQueues(dir, normal.path, { auto: [], deferred: [] }, dir), /Invalid or unsupported/);
		assert.equal(await readFile(path, "utf8"), raw);
	}
});
