import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { deferredSessionHistoryFromMessages } from "../src/acp/session-replay.js";
import {
	DEFERRED_PERSISTED_IMAGE_PREFIX,
	readPersistedHistoryBefore,
	readPersistedHistoryTail,
	readPersistedImage,
	readPersistedToolResult,
} from "../src/acp/session-history-file.js";

test("question results are visible in initial persisted history without expanding tools", async () => {
	const dir = mkdtempSync(join(tmpdir(), "pix-history-question-"));
	const sessionPath = join(dir, "session.jsonl");
	const details = { canceled: false, answers: [{ id: "target", label: "Desktop", value: "desktop", wasCustom: false, index: 1 }] };
	const input = { questions: [{ id: "target", label: "Platform", prompt: "Which platform should we check?" }] };
	const lines = [
		{ type: "message", id: "u1", parentId: null, message: { role: "user", content: "ask" } },
		{ type: "message", id: "a1", parentId: "u1", message: { role: "assistant", content: [{ type: "toolCall", id: "q1", name: "question", arguments: input }] } },
		{ type: "message", id: "r1", parentId: "a1", message: { role: "toolResult", toolName: "question", toolCallId: "q1", isError: false, details, content: [{ type: "text", text: "question answers: Platform: Desktop." }, { type: "image", data: "QUJDRA==", mimeType: "image/png" }] } },
	];
	await writeFile(sessionPath, `${lines.map((line) => JSON.stringify(line)).join("\n")}\n`);
	const tail = await readPersistedHistoryTail(sessionPath);
	assert.ok(tail);
	assert.equal(tail.toolResultRefs.size, 0);
	const history = deferredSessionHistoryFromMessages(tail.messages, { sessionId: "s1", cwd: "/repo" }, tail.replayKeys);
	assert.equal(history.toolResults.size, 0);
	const call = history.updates.find((update) => update.sessionUpdate === "tool_call");
	assert.ok(call && call.sessionUpdate === "tool_call");
	assert.deepEqual(call.rawInput, input, "full question prompt must be available before tool expansion");
	const result = history.updates.find((update) => update.sessionUpdate === "tool_call_update");
	assert.ok(result && result.sessionUpdate === "tool_call_update");
	assert.deepEqual(result.rawOutput, details);
	assert.equal(result.content?.length, 2);
});

test("persisted history tail defers large tool-result JSON until requested", async () => {
	const dir = mkdtempSync(join(tmpdir(), "pix-history-tail-"));
	const sessionPath = join(dir, "session.jsonl");
	const hugeOutput = "x".repeat(300_000);
	const lines = [
		{ type: "session", version: 3, id: "s1", timestamp: "2026-09-06T00:00:00.000Z", cwd: "/repo" },
		{ type: "message", id: "u1", parentId: null, timestamp: "2026-09-06T00:00:01.000Z", message: { role: "user", content: "inspect" } },
		{
			type: "message",
			id: "a1",
			parentId: "u1",
			timestamp: "2026-09-06T00:00:02.000Z",
			message: {
				role: "assistant",
				timestamp: Date.parse("2026-09-06T00:00:01.250Z"),
				content: [{ type: "toolCall", id: "tool-1", name: "read", arguments: { path: "/repo/big.log" } }],
			},
		},
		{
			type: "message",
			id: "r1",
			parentId: "a1",
			timestamp: "2026-09-06T00:00:03.000Z",
			message: {
				role: "toolResult",
				toolCallId: "tool-1",
				isError: false,
				content: [{ type: "text", text: hugeOutput }],
				details: { bytes: hugeOutput.length },
			},
		},
	];
	await writeFile(sessionPath, `${lines.map((line) => JSON.stringify(line)).join("\n")}\n`, "utf8");

	const tail = await readPersistedHistoryTail(sessionPath);
	assert.ok(tail);
	assert.equal(tail.messages.length, 3);
	assert.deepEqual(tail.messages[0], {
		role: "user",
		content: "inspect",
		persistedAtMs: Date.parse("2026-09-06T00:00:01.000Z"),
	});
	assert.equal(tail.messages[1]?.timestamp, Date.parse("2026-09-06T00:00:01.250Z"));
	assert.equal(tail.messages[1]?.persistedAtMs, Date.parse("2026-09-06T00:00:02.000Z"));
	assert.deepEqual((tail.messages[2] as { content?: unknown }).content, [], "tool body stays unmaterialized in the initial tail");
	assert.equal((tail.messages[2] as { persistedAtMs?: number }).persistedAtMs, Date.parse("2026-09-06T00:00:03.000Z"));

	const ref = tail.toolResultRefs.get("tool-1");
	assert.ok(ref);
	const hydrated = await readPersistedToolResult(ref);
	assert.equal((hydrated as { content?: Array<{ text?: string }> } | undefined)?.content?.[0]?.text, hugeOutput);
	assert.deepEqual((hydrated as { details?: unknown } | undefined)?.details, { bytes: hugeOutput.length });
});

test("persisted Pi provider errors retain the original reason through lazy Desktop history", async () => {
  const dir = mkdtempSync(join(tmpdir(), "pix-history-error-"));
  const sessionPath = join(dir, "session.jsonl");
  const lines = [
    { type: "session", version: 3, id: "s1", timestamp: "2026-10-08T12:56:00.000Z", cwd: "/repo" },
    { type: "message", id: "u1", parentId: null, timestamp: "2026-10-08T12:56:39.000Z", message: { role: "user", content: "Fix the marker" } },
    { type: "message", id: "a1", parentId: "u1", timestamp: "2026-10-08T12:57:05.000Z", message: {
      role: "assistant", stopReason: "error", errorMessage: "Claude proposed an unknown tool: Edit",
      timestamp: Date.parse("2026-10-08T12:57:05.000Z"), content: [{ type: "thinking", thinking: "" }],
    } },
    { type: "message", id: "u2", parentId: "a1", timestamp: "2026-10-08T13:00:43.000Z", message: { role: "user", content: "завис?" } },
  ];
  await writeFile(sessionPath, `${lines.map((line) => JSON.stringify(line)).join("\n")}\n`, "utf8");
  const tail = await readPersistedHistoryTail(sessionPath);
  assert.ok(tail);
  const deferred = deferredSessionHistoryFromMessages(tail.messages, { sessionId: "s1", cwd: "/repo" }, tail.replayKeys);
  const errors = deferred.updates.filter((update) => update.sessionUpdate === "agent_message_chunk");
  assert.deepEqual(errors, [{
    sessionUpdate: "agent_message_chunk",
    messageId: `pix-system:error:${Date.parse("2026-10-08T12:57:05.000Z")}`,
    content: { type: "text", text: "Claude proposed an unknown tool: Edit" },
  }]);
  assert.ok(deferred.updates.some((update) => update.sessionUpdate === "user_message_chunk" && update.content.type === "text" && update.content.text === "завис?"));
});

test("persisted history tail defers user image bodies until requested", async () => {
	const dir = mkdtempSync(join(tmpdir(), "pix-history-image-"));
	const sessionPath = join(dir, "session.jsonl");
	const imageData = "A".repeat(600_000);
	const lines = [
		{ type: "session", version: 3, id: "s1", timestamp: "2026-09-06T00:00:00.000Z", cwd: "/repo" },
		{
			type: "message",
			id: "u1",
			parentId: null,
			timestamp: "2026-09-06T00:00:01.000Z",
			message: {
				role: "user",
				content: [
					{ type: "text", text: "look" },
					{ type: "image", data: imageData, mimeType: "image/png" },
				],
			},
		},
	];
	await writeFile(sessionPath, `${lines.map((line) => JSON.stringify(line)).join("\n")}\n`, "utf8");

	const tail = await readPersistedHistoryTail(sessionPath);
	assert.ok(tail);
	assert.equal(tail.messages.length, 1);
	const content = (tail.messages[0] as { content?: Array<Record<string, unknown>> }).content;
	assert.equal(content?.[0]?.text, "look");
	const deferredId = content?.[1]?.data;
	assert.equal(typeof deferredId, "string");
	assert.ok(String(deferredId).startsWith(DEFERRED_PERSISTED_IMAGE_PREFIX));
	assert.equal(String(deferredId).includes(imageData.slice(0, 100)), false, "initial tail must not retain image body");

	const ref = tail.imageRefs.get(String(deferredId));
	assert.ok(ref);
	const hydrated = await readPersistedImage(ref);
	assert.deepEqual(hydrated, { data: imageData, mimeType: "image/png" });
});

test("persisted history cursor pages older turns without splitting the first visible turn", async () => {
	const dir = mkdtempSync(join(tmpdir(), "pix-history-cursor-"));
	const sessionPath = join(dir, "session.jsonl");
	const lines: unknown[] = [
		{ type: "session", version: 3, id: "s1", timestamp: "2026-09-06T00:00:00.000Z", cwd: "/repo" },
	];
	for (let index = 0; index < 6; index += 1) {
		lines.push(
			{
				type: "message",
				id: `u${index}`,
				parentId: index === 0 ? null : `a${index - 1}`,
				timestamp: `2026-09-06T00:00:${String(index * 2 + 1).padStart(2, "0")}.000Z`,
				message: { role: "user", content: `user ${index}` },
			},
			{
				type: "message",
				id: `a${index}`,
				parentId: `u${index}`,
				timestamp: `2026-09-06T00:00:${String(index * 2 + 2).padStart(2, "0")}.000Z`,
				message: { role: "assistant", content: [{ type: "text", text: `assistant ${index}` }] },
			},
		);
	}
	await writeFile(sessionPath, `${lines.map((line) => JSON.stringify(line)).join("\n")}\n`, "utf8");

	const tail = await readPersistedHistoryTail(sessionPath, 3);
	assert.ok(tail?.cursor);
	assert.deepEqual(tail.replayKeys, ["u4", "a4", "u5", "a5"]);
	assert.ok(tail.endCursor);
	await writeFile(sessionPath, JSON.stringify(lines.at(-1)) + "\n", { flag: "a" });
	const restored = await readPersistedHistoryBefore(sessionPath, tail.endCursor, 3);
	assert.deepEqual(restored?.replayKeys, tail.replayKeys);
	assert.equal(restored?.cursor, tail.cursor);
	assert.equal(tail.messages[0]?.role, "user", "the visible page starts at a user-turn boundary");

	const older = await readPersistedHistoryBefore(sessionPath, tail.cursor, 3);
	assert.ok(older?.cursor);
	assert.deepEqual(older.replayKeys, ["u2", "a2", "u3", "a3"]);
	assert.equal(older.messages[0]?.role, "user");

	const oldest = await readPersistedHistoryBefore(sessionPath, older.cursor, 3);
	assert.ok(oldest);
	assert.equal(oldest.cursor, undefined);
	assert.deepEqual(oldest.replayKeys, ["u0", "a0", "u1", "a1"]);
});
