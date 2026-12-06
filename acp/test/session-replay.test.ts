import assert from "node:assert/strict";
import { test } from "node:test";
import type { SessionNotification } from "@agentclientprotocol/sdk";
import {
	deferredSessionHistoryFromMessages,
	deferredToolResultUpdate,
	replaySessionHistory,
} from "../src/acp/session-replay.js";
import type { PiAgentMessage, PiClient } from "../src/pi/pi-rpc-client.js";

test("replayed failed mutations retain failed status", async () => {
	const messages = [
		{
			role: "assistant",
			content: [{ type: "toolCall", id: "edit-1", name: "edit", arguments: { path: "a.ts", edits: [] } }],
		},
		{
			role: "toolResult",
			toolCallId: "edit-1",
			isError: true,
			content: [{ type: "text", text: "edit failed" }],
		},
	] as unknown as PiAgentMessage[];
	const notifications: SessionNotification[] = [];
	const pi = { getMessages: async () => messages } as unknown as PiClient;

	await replaySessionHistory(pi, { sessionId: "session-1", cwd: "/repo" }, async (notification) => {
		notifications.push(notification);
	});

	const result = notifications.find((notification) => notification.update.sessionUpdate === "tool_call_update");
	assert.equal(result?.update.sessionUpdate, "tool_call_update");
	assert.equal(result.update.status, "failed");
});

test("desktop history replays persisted Pi bash executions as execution rows", () => {
	const messages = [
		{
			role: "bashExecution",
			command: "pwd",
			output: "/repo\n",
			exitCode: 0,
			cancelled: false,
			truncated: false,
			timestamp: 1_000,
		},
		{
			role: "bashExecution",
			command: "git status",
			output: "fatal: not a git repository\n",
			exitCode: 128,
			cancelled: false,
			truncated: false,
			excludeFromContext: true,
			timestamp: 2_000,
		},
	] as unknown as PiAgentMessage[];

	const history = deferredSessionHistoryFromMessages(messages, { sessionId: "session-bash", cwd: "/repo" });
	const starts = history.updates.filter((update) => update.sessionUpdate === "tool_call") as Array<SessionNotification["update"] & {
		title: string;
		rawInput?: unknown;
	}>;
	const results = history.updates.filter((update) => update.sessionUpdate === "tool_call_update") as Array<SessionNotification["update"] & {
		status: string;
		content?: unknown;
	}>;

	assert.equal(starts.length, 2);
	assert.equal(starts[0]?.title, "Bash: pwd");
	assert.equal(starts[1]?.title, "Bash (no context): git status");
	assert.deepEqual(starts[1]?.rawInput, { command: "git status", excludeFromContext: true });
	assert.deepEqual(results.map((update) => update.status), ["completed", "failed"]);
	assert.equal(JSON.stringify(results[1]?.content).includes("exit 128"), true);
});

test("desktop lazy tool hydration preserves normalized details, images, and status without mutating history", () => {
	const messages = [
		{
			role: "assistant",
			content: [{ type: "toolCall", id: "read-1", name: "read", arguments: { path: "/repo/big.log" } }],
		},
		{
			role: "toolResult",
			toolCallId: "read-1",
			isError: false,
			content: [
				{ type: "text", text: "bounded result" },
				{ type: "image", data: "QUJDRA==", mimeType: "image/png" },
			],
			details: {
				truncation: {
					truncated: true,
					truncatedBy: "bytes",
					totalLines: 2300,
					outputLines: 400,
					totalBytes: 140000,
					outputBytes: 24000,
					lastLinePartial: false,
					firstLineExceedsLimit: false,
					maxLines: 2000,
					maxBytes: 51200,
				},
				fullOutputPath: "/tmp/pi-bash-final.log",
			},
		},
	] as unknown as PiAgentMessage[];
	const before = structuredClone(messages);

	const history = deferredSessionHistoryFromMessages(messages, { sessionId: "session-1", cwd: "/repo" });
	const light = history.updates.find((update) => update.sessionUpdate === "tool_call_update");
	assert.equal(light?.sessionUpdate, "tool_call_update");
	assert.equal(light.status, "completed");
	assert.equal("content" in light, false, "lazy history keeps tool body deferred");
	assert.equal("rawOutput" in light, false, "lazy history keeps details deferred");

	const deferred = history.toolResults.get("read-1");
	assert.ok(deferred);
	const hydrated = deferredToolResultUpdate({ sessionId: "session-1", cwd: "/repo" }, deferred);
	assert.ok(hydrated);
	const hydratedRecord = hydrated as unknown as Record<string, unknown>;
	assert.equal(hydratedRecord.status, "completed");
	assert.deepEqual(hydratedRecord.rawInput, { path: "/repo/big.log" });
	assert.deepEqual(hydratedRecord.content, [
		{ type: "content", content: { type: "text", text: "bounded result" } },
		{ type: "content", content: { type: "image", data: "QUJDRA==", mimeType: "image/png" } },
	]);
	const sourceDetails = (messages[1] as unknown as { details: unknown }).details;
	assert.deepEqual(hydratedRecord.rawOutput, sourceDetails);
	assert.equal(JSON.stringify(hydratedRecord.rawOutput).includes('"content"'), false, "normalized truncation metadata stays normalized on replay");
	assert.deepEqual(messages, before, "history translation is UI-only and does not rewrite stored messages");
});

test("desktop replay does not retroactively normalize legacy tool-result metadata", () => {
	const legacyDuplicate = "LEGACY_TRUNCATION_DUPLICATE";
	const messages = [
		{
			role: "assistant",
			content: [{ type: "toolCall", id: "legacy-read", name: "read", arguments: { path: "/repo/legacy.log" } }],
		},
		{
			role: "toolResult",
			toolCallId: "legacy-read",
			isError: false,
			content: [{ type: "text", text: legacyDuplicate }],
			details: {
				truncation: {
					content: legacyDuplicate,
					truncated: true,
					truncatedBy: "bytes",
					totalLines: 2,
					outputLines: 1,
					totalBytes: 100,
					outputBytes: 50,
					lastLinePartial: false,
					firstLineExceedsLimit: false,
					maxLines: 2000,
					maxBytes: 51200,
				},
			},
		},
	] as unknown as PiAgentMessage[];

	const history = deferredSessionHistoryFromMessages(messages, { sessionId: "session-legacy", cwd: "/repo" });
	const deferred = history.toolResults.get("legacy-read");
	assert.ok(deferred);
	const hydrated = deferredToolResultUpdate({ sessionId: "session-legacy", cwd: "/repo" }, deferred);
	assert.ok(hydrated);
	const rawOutput = (hydrated as unknown as Record<string, unknown>).rawOutput;
	assert.equal(JSON.stringify(rawOutput).includes(legacyDuplicate), true, "replay reflects persisted history instead of rewriting it");
});

test("desktop history preserves thinking blocks and assistant/tool ordering", () => {
	const messages = [
		{
			role: "assistant",
			content: [
				{ type: "thinking", thinking: "inspect the implementation" },
				{ type: "toolCall", id: "read-ordered", name: "read", arguments: { path: "src/a.ts" } },
				{ type: "text", text: "First result." },
				{ type: "thinking", thinking: "compare the tests" },
				{ type: "text", text: "Second result." },
			],
		},
	] as unknown as PiAgentMessage[];

	const history = deferredSessionHistoryFromMessages(messages, { sessionId: "session-order", cwd: "/repo" });
	assert.deepEqual(history.updates.map((update) => update.sessionUpdate), [
		"agent_thought_chunk",
		"tool_call",
		"agent_message_chunk",
		"agent_thought_chunk",
		"agent_message_chunk",
	]);
	assert.deepEqual(
		history.updates
			.filter((update) => update.sessionUpdate === "agent_thought_chunk")
			.map((update) => update.content),
		[
			{ type: "text", text: "inspect the implementation" },
			{ type: "text", text: "compare the tests" },
		],
	);
	assert.deepEqual(
		history.updates
			.filter((update) => update.sessionUpdate === "agent_message_chunk")
			.map((update) => update.messageId),
		["replay-0:text:0", "replay-0:text:1"],
	);
});

test("displayed extension messages replay as system rows; hidden ones stay hidden", async () => {
	const messages = [
		{ role: "custom", customType: "code-health-report", display: true, timestamp: 777, content: "# Code health\n1 high" },
		{ role: "custom", customType: "dcp-compress-trigger", display: false, timestamp: 778, content: "hidden" },
	] as unknown as PiAgentMessage[];
	const context = { sessionId: "s-custom", cwd: "/repo" };
	const expected = [{
		sessionUpdate: "agent_message_chunk",
		messageId: "pix-system:custom:code-health-report:777",
		content: { type: "text", text: "# Code health\n1 high" },
	}];
	assert.deepEqual(deferredSessionHistoryFromMessages(messages, context).updates, expected);
	const live: SessionNotification[] = [];
	await replaySessionHistory({ getMessages: async () => messages } as unknown as PiClient, context, async (n) => { live.push(n); });
	assert.deepEqual(live.map((n) => n.update), expected);
});

test("provider errors survive deferred history and replay without becoming assistant text", async () => {
	const messages = [
		{ role: "user", content: "Change the marker" },
		{ role: "assistant", timestamp: 12_345, stopReason: "error", errorMessage: "Claude proposed an unknown tool: Edit", content: [{ type: "thinking", thinking: "hmm" }] },
		{ role: "user", content: "завис?" },
	] as unknown as PiAgentMessage[];
	const context = { sessionId: "s-error", cwd: "/repo" };
	const history = deferredSessionHistoryFromMessages(messages, context);
	const failures = history.updates.filter((update) => update.sessionUpdate === "agent_message_chunk");
	assert.deepEqual(failures, [{
		sessionUpdate: "agent_message_chunk",
		messageId: "pix-system:error:12345",
		content: { type: "text", text: "Claude proposed an unknown tool: Edit" },
	}]);
	const liveReplay: import("@agentclientprotocol/sdk").SessionNotification[] = [];
	await replaySessionHistory({ getMessages: async () => messages } as unknown as PiClient, context, async (notification) => { liveReplay.push(notification); });
	assert.deepEqual(liveReplay.filter((notification) => notification.update.sessionUpdate === "agent_message_chunk").map((notification) => notification.update), failures);
});

test("desktop replay carries persisted activity timing for one thinking block and tool execution", () => {
	const messages = [
		{
			role: "assistant",
			timestamp: 1_000,
			persistedAtMs: 2_500,
			content: [
				{ type: "thinking", thinking: "plan" },
				{ type: "toolCall", id: "todo-1", name: "todo", arguments: { action: "create" } },
				{ type: "toolCall", id: "repo-1", name: "repo_knowledge", arguments: { action: "search" } },
			],
		},
		{
			role: "toolResult",
			toolCallId: "todo-1",
			isError: false,
			content: [],
			persistedAtMs: 4_000,
		},
		{
			role: "toolResult",
			toolCallId: "repo-1",
			isError: false,
			content: [],
			persistedAtMs: 5_000,
		},
	] as unknown as PiAgentMessage[];

	const history = deferredSessionHistoryFromMessages(messages, { sessionId: "session-timing", cwd: "/repo" });
	const thought = history.updates.find((update) => update.sessionUpdate === "agent_thought_chunk");
	const toolStarts = history.updates.filter((update) => update.sessionUpdate === "tool_call");
	const toolEnds = history.updates.filter((update) => update.sessionUpdate === "tool_call_update");

	assert.deepEqual(thought?._meta?.["pix.activityTiming"], { startedAtMs: 1_000, endedAtMs: 2_500 });
	assert.deepEqual(toolStarts.map((update) => update._meta?.["pix.activityTiming"]), [
		{ startedAtMs: 2_500 },
		{ startedAtMs: 2_500 },
	]);
	assert.deepEqual(toolEnds.map((update) => update._meta?.["pix.activityTiming"]), [
		{ endedAtMs: 4_000 },
		{ endedAtMs: 5_000 },
	]);
});

test("lazy history keeps small todo inputs for Desktop step navigation", () => {
	const messages = [
		{
			role: "assistant",
			content: [
				{ type: "toolCall", id: "todo-1", name: "todo", arguments: { action: "update", id: 2, status: "in_progress" } },
				{ type: "toolCall", id: "read-1", name: "read", arguments: { path: "/repo/a.ts" } },
			],
		},
		{ role: "toolResult", toolCallId: "todo-1", toolName: "todo", isError: false, content: [{ type: "text", text: "ok" }] },
		{ role: "toolResult", toolCallId: "read-1", toolName: "read", isError: false, content: [{ type: "text", text: "x" }] },
	] as unknown as PiAgentMessage[];
	const history = deferredSessionHistoryFromMessages(messages, { sessionId: "session-todo", cwd: "/repo" });
	const starts = history.updates.filter((update) => update.sessionUpdate === "tool_call") as Array<{ toolCallId: string; rawInput?: unknown }>;
	assert.deepEqual(starts.find((update) => update.toolCallId === "todo-1")?.rawInput, { action: "update", id: 2, status: "in_progress" });
	assert.equal(starts.find((update) => update.toolCallId === "read-1")?.rawInput, undefined);
});
