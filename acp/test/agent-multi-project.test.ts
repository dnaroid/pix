import "./isolated-env.js";
import assert from "node:assert/strict";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { test, type TestContext } from "node:test";
import { client, ndJsonStream, PROTOCOL_VERSION, type CreateElicitationResponse } from "@agentclientprotocol/sdk";
import { PIX_DEFER_MESSAGE_METHOD, PIX_QUEUE_STATE_METHOD, PIX_REGISTRY_ACTION_METHOD, type DesktopQueueStateResponse } from "../src/acp/desktop-commands.js";
import { loadDesktopQueues, saveDesktopQueues } from "../src/acp/queue-store.js";
import type { PiEvent } from "../src/pi/pi-rpc-client.js";
import { createTestAdapter, FakePiClient } from "./agent-fixture.js";

// The same NDJSON framing as acp-main, with byte pipes instead of stdio.
// Observe the actual outgoing action ids, not an assumed SDK sequence.
async function windowConnection(t: TestContext, setup: (app: ReturnType<typeof client>) => void, startGate?: Promise<void>) {
	const runtimes = new Map<string, FakePiClient>();
	const { adapter, sessionMapPath } = createTestAdapter({
		createPiClient: ({ cwd }) => {
			const pi = new FakePiClient({ sessionFile: join(cwd, "session.jsonl") });
			pi.startGate = startGate;
			runtimes.set(cwd, pi);
			return pi;
		},
		loadDesktopQueues: (cwd, path) => loadDesktopQueues(cwd, path, profile),
		saveDesktopQueues: (cwd, path, queues) => saveDesktopQueues(cwd, path, queues, profile),
		registryService: {
			action: async (_, ctx) => ({
				version: 1, configured: false, branch: "main", items: [], checkedAt: "2026-09-23T12:00:00Z",
				projectKey: await ctx.ui.input("Project key") ?? "cancelled",
			}),
			diff: async () => { throw new Error("unexpected diff"); },
		},
	});
	const profile = dirname(sessionMapPath);
	const a = join(profile, "a");
	const b = join(profile, "b");
	const requests = new TransformStream<Uint8Array>();
	const responses = new TransformStream<Uint8Array>();
	const actionOwners = new Map<unknown, string>();
	const serverStream = ndJsonStream(responses.writable, requests.readable);
	const server = adapter.connect({
		...serverStream,
		readable: serverStream.readable.pipeThrough(new TransformStream({
			transform(message, controller) {
				if ("method" in message && message.method === PIX_REGISTRY_ACTION_METHOD && "id" in message) {
					actionOwners.set(message.id, (message.params as { cwd: string }).cwd);
				}
				controller.enqueue(message);
			},
		})),
	});
	const app = client({ name: "pix-desktop" });
	setup(app);
	const connection = app.connect(ndJsonStream(requests.writable, responses.readable));
	t.after(async () => {
		connection.close();
		server.close();
		await adapter.dispose();
		await rm(profile, { recursive: true, force: true, maxRetries: 50, retryDelay: 100 });
	});
	const cx = connection.agent;
	await Promise.all([mkdir(a), mkdir(b)]);
	await cx.request("initialize", {
		protocolVersion: PROTOCOL_VERSION, clientInfo: { name: "pix-desktop", version: "test" },
		clientCapabilities: { elicitation: { form: {} } },
	});
	return { cx, a, b, profile, runtimes, actionOwners, adapter };
}

test("release admission excludes new work on A only, never aborts or stops a Pi", async t => {
	const { cx, a, b, runtimes, adapter } = await windowConnection(t, () => {});
	const open = (cwd: string) => cx.request("session/new", { cwd, mcpServers: [] });
	const release = () => cx.request<{ released: boolean; releasedSessionIds: string[] }>("pix/releaseWorkspace", { cwd: a });
	const { sessionId } = await open(a);
	const pi = runtimes.get(a)!;
	const session = adapter.getSession(sessionId)!;
	const entered = Promise.withResolvers<void>();
	const gate = Promise.withResolvers<boolean>();
	let attempts = 0;
	Object.assign(pi, { releaseIdle: () => { attempts++; entered.resolve(); return gate.promise; } });
	session.pendingDialogIds.add("input");
	assert.equal((await release()).released, false);
	session.pendingDialogIds.clear();
	session.agentControlState = "paused";
	assert.equal((await release()).released, false);
	session.agentControlState = "idle";
	session.followUpQueue.push("later");
	assert.equal((await release()).released, false);
	session.followUpQueue.length = 0;
	assert.equal(attempts, 0);
	const retiring = release();
	try {
		await Promise.race([entered.promise, retiring.then(result => { throw Error(JSON.stringify(result)); })]);
		assert.equal((await release()).released, false);
		await assert.rejects(open(a), /being released/);
		await open(b);
	} finally { gate.resolve(true); }
	assert.deepEqual(await retiring, { released: true, releasedSessionIds: [sessionId] });
	assert.equal(adapter.getSession(sessionId), undefined);
	assert.equal(pi.started, true);
	assert.equal(runtimes.get(b)?.started, true);
	assert.equal((await release()).released, true);
	await open(a);
});

test("releasing one project does not refuse history of another project's unloaded session", async t => {
	const { cx, a, b, runtimes } = await windowConnection(t, () => {});
	const release = (cwd: string) => cx.request<{ released: boolean }>("pix/releaseWorkspace", { cwd });
	const { sessionId: other } = await cx.request("session/new", { cwd: b, mcpServers: [] });
	Object.assign(runtimes.get(b)!, { releaseIdle: async () => true });
	assert.equal((await release(b)).released, true);
	await cx.request("session/new", { cwd: a, mcpServers: [] });
	const entered = Promise.withResolvers<void>();
	const gate = Promise.withResolvers<boolean>();
	Object.assign(runtimes.get(a)!, { releaseIdle: () => { entered.resolve(); return gate.promise; } });
	const retiring = release(a);
	try {
		await entered.promise;
		const outcome = await cx.request("pix/session/history", { sessionId: other }).then(() => "ok", (error: Error) => error.message);
		assert.doesNotMatch(outcome, /being released/);
	} finally { gate.resolve(true); }
	assert.equal((await retiring).released, true);
});

test("a drain timeout prevents a second writer until the retired child actually exits", async t => {
	const { cx, a, runtimes, adapter } = await windowConnection(t, () => {});
	const { sessionId } = await cx.request("session/new", { cwd: a, mcpServers: [] });
	const pi = runtimes.get(a)!;
	Object.assign(pi, { releaseIdle: async () => {
		Object.assign(pi, { retirement: "committed" });
		throw new Error("drain timeout");
	} });
	assert.deepEqual(await cx.request("pix/releaseWorkspace", { cwd: a }),
		{ released: false, releasedSessionIds: [], reason: "failed" });
	for (const lazy of [true, false]) {
		await assert.rejects(cx.request("session/load", { sessionId, cwd: a, mcpServers: [], _meta: { "pix.lazyHistory": lazy } }), /unresolved/);
	}
	assert.equal(runtimes.get(a), pi);
	assert.equal(pi.started, true);
	pi.emitExit(new Error("late exit"));
	assert.equal(adapter.getSession(sessionId), undefined);
	await cx.request("session/load", { sessionId, cwd: a, mcpServers: [], _meta: { "pix.lazyHistory": true } });
	assert.notEqual(runtimes.get(a), pi);
});

test("missing acknowledgement never reattaches or replaces a possibly busy Pi", async t => {
	const { cx, a, runtimes } = await windowConnection(t, () => {});
	const { sessionId } = await cx.request("session/new", { cwd: a, mcpServers: [] });
	const pi = runtimes.get(a)!;
	Object.assign(pi, { releaseIdle: async () => {
		Object.assign(pi, { retirement: "pending" });
		throw new Error("reply timeout");
	} });
	assert.deepEqual(await cx.request("pix/releaseWorkspace", { cwd: a }),
		{ released: false, releasedSessionIds: [], reason: "failed" });
	await assert.rejects(cx.request("session/load", { sessionId, cwd: a, mcpServers: [], _meta: { "pix.lazyHistory": true } }), /unresolved/);
	assert.equal(runtimes.get(a), pi);
	assert.equal(pi.started, true);
});

test("a lazy start and an autonomous Pi refusal both veto release", async t => {
	const startup = Promise.withResolvers<void>();
	const { cx, a, runtimes } = await windowConnection(t, () => {}, startup.promise);
	const { sessionId } = await cx.request("session/new", { cwd: a, mcpServers: [], _meta: { "pix.lazyRuntime": true } });
	const release = () => cx.request<{ released: boolean }>("pix/releaseWorkspace", { cwd: a });
	try { assert.equal((await release()).released, false); } finally { startup.resolve(); }
	await cx.request("session/load", { sessionId, cwd: a, mcpServers: [], _meta: { "pix.lazyHistory": true } });
	const pi = runtimes.get(a)!;
	Object.assign(pi, { releaseIdle: async () => false });
	assert.equal((await release()).released, false);
	assert.equal(pi.started, true);
});

function prepareRun(pi: FakePiClient, cwd: string) {
	const file = join(cwd, "same.txt");
	const started = Promise.withResolvers<void>();
	const answered = Promise.withResolvers<void>();
	pi.promptHook = async (message) => {
		await writeFile(file, (await readFile(file, "utf8")) + ":" + message);
		pi.emit({ type: "agent_start" });
		pi.emit({ type: "extension_ui_request", method: "input", id: "same-id", title: "Value" });
		started.resolve();
	};
	const respond = pi.respondToExtensionUi.bind(pi);
	pi.respondToExtensionUi = (response) => { respond(response); answered.resolve(); };
	return { file, started: started.promise, answered: answered.promise };
}

test("one Desktop transport isolates concurrent prompts, replies, files, queues and close", async (t) => {
	const replies = new Map<string, ReturnType<typeof Promise.withResolvers<CreateElicitationResponse>>>();
	const bothAsked = Promise.withResolvers<void>();
	const chunks: [string, string][] = [];
	const dialogs = new Map<string, unknown>();
	const streams = new Map<string, unknown>();
	const { cx, a, b, profile, runtimes } = await windowConnection(t, (app) => {
		app.onRequest("elicitation/create", ({ params }) => {
			const reply = Promise.withResolvers<CreateElicitationResponse>();
			const { sessionId } = params as { sessionId: string };
			dialogs.set(sessionId, params._meta?.["pix.activityOwner"]);
			replies.set(sessionId, reply);
			if (replies.size === 2) bothAsked.resolve();
			return reply.promise;
		});
		app.onNotification("session/update", ({ params: { sessionId, update, _meta } }) => {
			if (update.sessionUpdate === "agent_message_chunk" && update.content.type === "text") {
				streams.set(sessionId, _meta?.["pix.activityOwner"]);
				chunks.push([sessionId, update.content.text]);
			}
		});
	});
	const open = (cwd: string) => cx.request("session/new", { cwd, mcpServers: [], _meta: { "pix.activityOwner": cwd === a ? "owner-a" : "owner-b" } });
	const [{ sessionId: idA }, { sessionId: idB }] = await Promise.all([open(a), open(b)]);
	assert.notEqual(idA, idB);
	const piA = runtimes.get(a)!;
	const piB = runtimes.get(b)!;
	const runA = prepareRun(piA, a);
	const runB = prepareRun(piB, b);
	await Promise.all([writeFile(runA.file, "A"), writeFile(runB.file, "B")]);
	const prompt = (sessionId: string, text: string) => cx.request("session/prompt", { sessionId, prompt: [{ type: "text", text }] });
	const first = prompt(idA, "one");
	const second = prompt(idB, "two");
	await Promise.all([runA.started, runB.started, bothAsked.promise]);
	const enqueue = async (sessionId: string, text: string) => {
		await cx.request(PIX_DEFER_MESSAGE_METHOD, { sessionId, prompt: [{ type: "text", text }], displayText: text });
		const queue = await cx.request<DesktopQueueStateResponse>(PIX_QUEUE_STATE_METHOD, { sessionId });
		assert.deepEqual(queue.items.map(item => item.text), [text]);
	};
	await Promise.all([enqueue(idA, "later A"), enqueue(idB, "later B")]);
	replies.get(idB)!.resolve({ action: "accept", content: { value: "answer B" } });
	await runB.answered;
	assert.deepEqual(piA.uiResponses, []);
	replies.get(idA)!.resolve({ action: "accept", content: { value: "answer A" } });
	await runA.answered;
	const finish = (pi: FakePiClient, delta: string) => {
		pi.emit({ type: "message_update", assistantMessageEvent: { type: "text_delta", contentIndex: 0, delta } } as PiEvent);
		pi.emit({ type: "agent_settled", aborted: false });
	};
	finish(piA, "first");
	assert.equal((await first).stopReason, "end_turn");
	await cx.request("session/close", { sessionId: idA });
	assert.equal(piA.started, false);
	assert.equal(piB.started, true);
	assert.equal(piB.aborts, 0);
	finish(piB, "second");
	assert.equal((await second).stopReason, "end_turn");
	assert.deepEqual(chunks, [[idA, "first"], [idB, "second"]]);
	const expectedOwners = new Map([[idA, "owner-a"], [idB, "owner-b"]]);
	assert.deepEqual(dialogs, expectedOwners);
	assert.deepEqual(streams, expectedOwners);
	for (const [cwd, label, file, expected] of [[a, "A", runA.file, "A:one"], [b, "B", runB.file, "B:two"]] as const) {
		const pi = runtimes.get(cwd)!;
		assert.deepEqual(pi.uiResponses, [{ type: "extension_ui_response", id: "same-id", value: "answer " + label }]);
		assert.equal(await readFile(file, "utf8"), expected);
		const queues = await loadDesktopQueues(cwd, pi.state.sessionFile, profile);
		assert.deepEqual(queues.deferred.map(item => item.displayText), ["later " + label]);
	}
});

test("Desktop cannot attach, replace or fork another workspace's session", async (t) => {
	const startup = Promise.withResolvers<void>();
	const { cx, a, b, runtimes } = await windowConnection(t, () => {}, startup.promise);
	const { sessionId } = await cx.request("session/new", { cwd: a, mcpServers: [], _meta: { "pix.lazyRuntime": true } });
	const wrong = { sessionId, cwd: b, mcpServers: [] };
	const lazy = { ...wrong, _meta: { "pix.lazyHistory": true } };
	try {
		await assert.rejects(cx.request("session/load", lazy), /workspace/);
	} finally {
		startup.resolve();
	}
	await cx.request("session/load", { ...lazy, cwd: a });
	const original = runtimes.get(a)!;
	await assert.rejects(cx.request("session/load", lazy), /workspace/);
	for (const method of ["session/load", "session/resume", "session/fork"] as const) {
		await assert.rejects(cx.request(method, wrong), /workspace/);
	}
	assert.equal(original.started, true);
	assert.equal(runtimes.size, 1);
	await cx.request("session/close", { sessionId });
	await assert.rejects(cx.request("session/load", wrong), /workspace/);
	assert.equal(runtimes.has(b), false);
});

test("sessionless Registry dialogs carry the parent request id even with identical titles", async (t) => {
	const bothAsked = Promise.withResolvers<void>();
	const owners: unknown[] = [];
	const { cx, a, b, actionOwners } = await windowConnection(t, (app) => {
		app.onRequest("elicitation/create", async ({ params }) => {
			const owner = params._meta?.["pix.parentRequestId"];
			owners.push(owner);
			if (owners.length === 2) bothAsked.resolve();
			await bothAsked.promise;
			return { action: "accept", content: { value: actionOwners.get(owner) ?? "unknown" } };
		});
	});
	await Promise.all([a, b].map(async (cwd) => {
		const result = await cx.request<{ snapshot: { projectKey: string } }>(PIX_REGISTRY_ACTION_METHOD, { cwd, action: "project-key" });
		assert.equal(result.snapshot.projectKey, cwd);
	}));
	assert.equal(new Set(owners).size, 2);
});
