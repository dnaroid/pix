import { describe, expect, test } from "bun:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

class FakePi {
	tools = new Map<string, any>();

	registerTool(tool: any) {
		this.tools.set(tool.name, tool);
	}
}

class FakeSessionManager {
	constructor(
		private readonly activeEntries: unknown[],
		private readonly allEntries: unknown[],
	) {}

	getBranch() { return this.activeEntries; }
	getEntries() { return this.allEntries; }
	getHeader() { return { type: "session", id: "session-1", parentSession: "/sessions/parent.jsonl" }; }
	getSessionFile() { return "/sessions/current.jsonl"; }
	getSessionId() { return "session-1"; }
	getSessionName() { return "Recovery test"; }
}

function textPart(text: string) {
	return { type: "text", text };
}

function toolCall(id: string, name: string, args: unknown) {
	return { type: "toolCall", id, name, arguments: args };
}

function fixture() {
	const active = [
		{
			type: "message",
			id: "u1",
			parentId: null,
			timestamp: "2026-01-01T00:00:00.000Z",
			message: { role: "user", content: "Fix ФАЙЛ alpha before compaction" },
		},
		{
			type: "message",
			id: "a1",
			parentId: "u1",
			timestamp: "2026-01-01T00:00:01.000Z",
			message: {
				role: "assistant",
				content: [textPart("Inspecting alpha"), toolCall("call-read", "read", { path: "src/read.ts" })],
			},
		},
		{
			type: "message",
			id: "r1",
			parentId: "a1",
			timestamp: "2026-01-01T00:00:02.000Z",
			message: {
				role: "toolResult",
				toolCallId: "call-read",
				toolName: "read",
				content: [textPart("alpha source")],
				isError: false,
			},
		},
		{
			type: "compaction",
			id: "comp1",
			parentId: "r1",
			timestamp: "2026-01-01T00:00:03.000Z",
			summary: "Earlier alpha work was compacted",
			firstKeptEntryId: "u2",
			tokensBefore: 42_000,
			details: { readFiles: ["carried-read.ts"], modifiedFiles: ["carried-write.ts"] },
		},
		{
			type: "message",
			id: "u2",
			parentId: "comp1",
			timestamp: "2026-01-01T00:00:04.000Z",
			message: { role: "user", content: [textPart("Latest instruction: finish recovery")] },
		},
		{
			type: "message",
			id: "a2",
			parentId: "u2",
			timestamp: "2026-01-01T00:00:05.000Z",
			message: {
				role: "assistant",
				content: [toolCall("call-patch", "apply_patch", {
					input: "*** Begin Patch\n*** Update File: src/changed.ts\n*** End Patch",
				})],
			},
		},
		{
			type: "message",
			id: "r2",
			parentId: "a2",
			timestamp: "2026-01-01T00:00:06.000Z",
			message: {
				role: "toolResult",
				toolCallId: "call-patch",
				toolName: "apply_patch",
				content: [textPart("Patch failed")],
				isError: true,
			},
		},
		{
			type: "message",
			id: "a3",
			parentId: "r2",
			timestamp: "2026-01-01T00:00:07.000Z",
			message: {
				role: "assistant",
				content: [
					toolCall("pending-other", "read", { path: "src/pending.ts" }),
					toolCall("current-call", "session", { action: "recovery" }),
				],
			},
		},
		{ type: "custom", id: "custom1", parentId: "a3", timestamp: "2026-01-01T00:00:08.000Z", customType: "safe", data: { value: 1 } },
		{ type: "message", message: { role: "user", content: "malformed without id" } },
	];
	const abandoned = {
		type: "message",
		id: "u-abandoned",
		parentId: "u1",
		timestamp: "2026-01-01T00:00:03.500Z",
		message: { role: "user", content: "Abandoned branch phrase" },
	};
	return { active, all: [...active, abandoned] };
}

async function setup() {
	const { default: register } = await import("../src/session/index.js");
	const pi = new FakePi();
	register(pi as any);
	const entries = fixture();
	const ctx = { sessionManager: new FakeSessionManager(entries.active, entries.all) };
	return { pi, ctx };
}

async function execute(tool: any, action: string, callId: string, params: any, ctx: unknown) {
	return tool.execute(callId, { action, ...params }, undefined, undefined, ctx);
}

function jsonContent(result: any) {
	return JSON.parse(result.content[0].text);
}

describe("session recovery tools", () => {
	test("registers one tool and maps stable active/all sections", async () => {
		const { pi, ctx } = await setup();
		expect([...pi.tools.keys()]).toEqual(["session"]);

		const activeResult = await execute(pi.tools.get("session"), "overview", "overview", {}, ctx);
		const allResult = await execute(pi.tools.get("session"), "overview", "overview", { scope: "all" }, ctx);
		const active = jsonContent(activeResult);
		const all = jsonContent(allResult);

		expect(active.session).toEqual({ id: "session-1", name: "Recovery test", persisted: true, hasParentSession: true });
		expect(active.sections.map((section: any) => section.id)).toEqual(["section:u1", "section:comp1", "section:u2"]);
		expect(active.counts.activeEntries).toBe(9);
		expect(active.counts.allEntries).toBe(10);
		expect(all.sections.map((section: any) => section.id)).toContain("section:u-abandoned");
	});

	test("searches raw pre-compaction history and Unicode case-insensitively", async () => {
		const { pi, ctx } = await setup();
		const activeResult = await execute(pi.tools.get("session"), "search", "search", { query: "файл" }, ctx);
		const active = jsonContent(activeResult);

		expect(active.totalMatches).toBe(1);
		expect(active.matches[0]).toMatchObject({ entryId: "u1", sectionId: "section:u1", role: "user" });

		const hiddenResult = await execute(pi.tools.get("session"), "search", "search", { query: "Abandoned" }, ctx);
		expect(jsonContent(hiddenResult).totalMatches).toBe(0);

		const allResult = await execute(pi.tools.get("session"), "search", "search", { query: "Abandoned", scope: "all" }, ctx);
		expect(jsonContent(allResult).matches[0].entryId).toBe("u-abandoned");
	});

	test("streams the owned file rather than the presentation tail, respecting the selected leaf", async () => {
		const { pi } = await setup();
		const dir = await mkdtemp(join(tmpdir(), "session-search-"));
		const path = join(dir, "current.jsonl");
		const timestamp = "2026-01-01T00:00:00.000Z";
		const message = (id: string, parentId: string | null, role: string, content: unknown) =>
			JSON.stringify({ type: "message", id, parentId, timestamp, message: { role, content } });
		const entries = [
			JSON.stringify({ type: "session", id: "live", timestamp }),
			message("root", null, "user", "Ключ начальной задачи"),
			message("active", "root", "assistant", [textPart(`${"a".repeat(65_537)} КЛЮЧ из старого фрагмента`)]),
			JSON.stringify({ type: "custom", customType: "dcp-journal", data: "ключ служебный", id: "control", parentId: "active", timestamp }),
			message("leaf", "control", "assistant", [{ type: "thinking", thinking: "ключ чернового плана" }]),
			message("side", "root", "user", "ключ заброшенной ветки"),
			message("escaped", "side", "assistant", [textPart("ключ")]).replace("ключ", "\\u043aлюч"),
		];
		let leaf = "leaf";
		const ctx = { sessionManager: {
			getSessionFile: () => path, getSessionId: () => "live", getLeafId: () => leaf,
			getBranch: () => [], getEntries: () => [],
		} };
		const search = (params: object) => execute(pi.tools.get("session"), "search", "search", { query: "ключ", include_thinking: true, ...params }, ctx);
		try {
			await writeFile(path, entries.join("\r\n") + "\r\n");
			const first = jsonContent(await search({ limit: 1 }));
			expect(first.totalMatches).toBe(3);
			expect(first.matches[0]).toMatchObject({ entryId: "root", sectionId: "section:root" });
			const second = jsonContent(await search({ cursor: first.nextCursor }));
			expect(second.matches).toMatchObject([
				{ entryId: "active", sectionId: "section:root" },
				{ entryId: "leaf", sectionId: "section:root", source: "thinking" },
			]);
			const all = jsonContent(await search({ scope: "all" }));
			expect(all.matches.map((hit: { entryId: string }) => hit.entryId)).toEqual(["root", "active", "leaf", "side", "escaped"]);
			leaf = "missing";
			expect((await search({})).isError).toBe(true);
		} finally {
			await rm(dir, { recursive: true, force: true });
		}
	});

	test("only searches saved non-redacted thinking when explicitly requested", async () => {
		const { pi } = await setup();
		const thinking = (body: string, redacted = false) => ({ type: "thinking", thinking: body, redacted });
		const entries = [
			{ id: "notice", type: "message", message: { role: "assistant", content: [textPart("План готов"), thinking("План — черновик")] } },
			{ id: "draft", type: "message", message: { role: "assistant", content: [thinking("Заметки: план этапов S0–S7")] } },
			{ id: "hidden", type: "message", message: { role: "assistant", content: [thinking("план скрыт", true)] } },
		];
		const ctx = { sessionManager: new FakeSessionManager(entries, entries) };
		const search = (params: object) => execute(pi.tools.get("session"), "search", "search", { query: "план", ...params }, ctx);
		expect(jsonContent(await search({})).matches.map((match: any) => match.entryId)).toEqual(["notice"]);
		const first = jsonContent(await search({ include_thinking: true, limit: 1 }));
		expect(first.totalMatches).toBe(2);
		expect(first.matches[0]).toMatchObject({ entryId: "notice", snippet: "План готов" });
		expect((await search({ cursor: first.nextCursor })).details.cursorValid).toBe(false);
		const second = jsonContent(await search({ include_thinking: true, cursor: first.nextCursor }));
		expect(second.matches).toMatchObject([{ entryId: "draft", source: "thinking", snippet: "Заметки: план этапов S0–S7" }]);
	});

	test("accepts max_body_chars on search and paginates large snippets without truncating JSON", async () => {
		const { pi } = await setup();
		const query = "深".repeat(500);
		const entries = Array.from({ length: 10 }, (_, i) => ({
			id: `hit-${i}`, type: "message", message: { role: "assistant", content: [textPart(`${"a".repeat(4_000)}${query}${"b".repeat(4_000)}`)] },
		}));
		const ctx = { sessionManager: new FakeSessionManager(entries, entries) };
		const search = (max_body_chars: number, cursor?: string) => execute(pi.tools.get("session"), "search", "search", { query, limit: 50, max_body_chars, ...(cursor ? { cursor } : {}) }, ctx);
		expect(jsonContent(await search(1_500)).matches[0].snippet).toHaveLength(1_500);
		const ids: string[] = [];
		let cursor: string | undefined;
		do {
			const result = await search(8_000, cursor);
			expect(result.isError).not.toBe(true);
			expect(result.content[0].text.length).toBeLessThanOrEqual(30_000);
			const page = jsonContent(result);
			expect(page.totalMatches).toBe(10);
			expect(page.matches[0].snippet).toContain(query);
			ids.push(...page.matches.map((match: any) => match.entryId));
			cursor = page.nextCursor;
		} while (cursor && ids.length < 10);
		expect(cursor).toBeNull();
		expect(ids).toEqual(entries.map((entry) => entry.id));
	});

	test("reads a bounded section and reports unknown section IDs normally", async () => {
		const { pi, ctx } = await setup();
		const readResult = await execute(pi.tools.get("session"), "read", "read-section", {
			section_id: "section:u1",
			max_entries: 2,
			max_body_chars: 100,
		}, ctx);

		expect(readResult.content[0].text).toContain("Fix ФАЙЛ alpha");
		expect(readResult.details).toMatchObject({ sectionId: "section:u1", entryCount: 3, renderedCount: 2, hasMore: true, truncated: true, sourceAvailable: true });
		expect(typeof readResult.details.nextCursor).toBe("string");

		const missing = await execute(pi.tools.get("session"), "read", "read-section", { section_id: "section:nope" }, ctx);
		expect(missing.details).toMatchObject({ found: false, sectionId: "section:nope", sourceAvailable: false });
	});

	test("reads an exact late entry and continues a long entry body without returning to the section head", async () => {
		const { pi } = await setup();
		const entries = Array.from({ length: 120 }, (_, index) => ({
			type: "message",
			id: index === 0 ? "u-long" : `r-${index}`,
			parentId: index === 0 ? null : (index === 1 ? "u-long" : `r-${index - 1}`),
			timestamp: `2026-01-01T00:00:${String(index % 60).padStart(2, "0")}.000Z`,
			message: index === 0
				? { role: "user", content: "one long section" }
				: {
					role: "toolResult",
					toolCallId: `call-${index}`,
					toolName: "read",
					content: [textPart(index === 119 ? `LATE_SENTINEL:${"z".repeat(12_000)}` : `result-${index}`)],
					isError: false,
				},
		}));
		const ctx = { sessionManager: new FakeSessionManager(entries, entries) };

		const direct = await execute(pi.tools.get("session"), "read", "direct", {
			entry_id: "r-119",
			max_body_chars: 500,
		}, ctx);
		expect(direct.content[0].text).toContain("LATE_SENTINEL");
		expect(direct.content[0].text).not.toContain("result-1");
		expect(direct.details).toMatchObject({ entryId: "r-119", sourceAvailable: true, hasMore: true });

		let cursor = direct.details.nextCursor as string | undefined;
		let collected = direct.content[0].text;
		for (let page = 0; cursor && page < 40; page += 1) {
			const next = await execute(pi.tools.get("session"), "read", `direct-${page}`, { cursor, max_body_chars: 500 }, ctx);
			collected += next.content[0].text;
			cursor = next.details.nextCursor as string | undefined;
		}
		expect(cursor).toBeUndefined();
		expect(collected.match(/z/g)?.length).toBeGreaterThanOrEqual(12_000);
	});

	test("paginates overview and search results and hides DCP control custom entries", async () => {
		const { pi } = await setup();
		const entries: any[] = [];
		let parentId: string | null = null;
		for (let index = 0; index < 55; index += 1) {
			const id = `u-page-${index}`;
			entries.push({
				type: "message",
				id,
				parentId,
				timestamp: `2026-01-01T00:${String(index).padStart(2, "0")}:00.000Z`,
				message: { role: "user", content: `PAGE_SENTINEL ${index}` },
			});
			parentId = id;
		}
		entries.splice(10, 0, {
			type: "custom",
			id: "dcp-control",
			parentId: "u-page-9",
			timestamp: "2026-01-01T00:09:30.000Z",
			customType: "dcp-journal",
			data: { secret: "DCP_CONTROL_SECRET" },
		});
		const ctx = { sessionManager: new FakeSessionManager(entries, entries) };

		const overviewOne = jsonContent(await execute(pi.tools.get("session"), "overview", "overview-1", { max_sections: 20 }, ctx));
		expect(overviewOne.sections).toHaveLength(20);
		expect(overviewOne.hasMore).toBe(true);
		const overviewTwo = jsonContent(await execute(pi.tools.get("session"), "overview", "overview-2", { max_sections: 20, cursor: overviewOne.nextCursor }, ctx));
		expect(overviewTwo.sections[0].id).toBe("section:u-page-20");
		const wrongAction = await execute(pi.tools.get("session"), "read", "wrong-action", { cursor: overviewOne.nextCursor }, ctx);
		expect(wrongAction.details.cursorValid).toBe(false);
		const wrongScope = await execute(pi.tools.get("session"), "overview", "wrong-scope", { cursor: overviewOne.nextCursor, scope: "all" }, ctx);
		expect(wrongScope.details.cursorValid).toBe(false);
		const invalidCursor = await execute(pi.tools.get("session"), "overview", "invalid-cursor", { cursor: "not-a-cursor" }, ctx);
		expect(invalidCursor.details.cursorValid).toBe(false);

		const searchOne = jsonContent(await execute(pi.tools.get("session"), "search", "search-1", { query: "PAGE_SENTINEL", limit: 20 }, ctx));
		expect(searchOne.matches).toHaveLength(20);
		expect(searchOne.hasMore).toBe(true);
		const searchTwo = jsonContent(await execute(pi.tools.get("session"), "search", "search-2", { query: "PAGE_SENTINEL", limit: 20, cursor: searchOne.nextCursor }, ctx));
		expect(searchTwo.matches[0].entryId).toBe("u-page-20");
		const wrongQuery = await execute(pi.tools.get("session"), "search", "wrong-query", { query: "different", cursor: searchOne.nextCursor }, ctx);
		expect(wrongQuery.details.cursorValid).toBe(false);

		const hidden = jsonContent(await execute(pi.tools.get("session"), "search", "hidden", { query: "DCP_CONTROL_SECRET" }, ctx));
		expect(hidden.totalMatches).toBe(0);
	});

	test("recovers deterministic context, file evidence, errors, and pending calls", async () => {
		const { pi, ctx } = await setup();
		const result = await execute(pi.tools.get("session"), "recovery", "current-call", {}, ctx);
		const recovered = jsonContent(result);

		expect(recovered.originalUserRequest).toMatchObject({ entryId: "u1", sectionId: "section:u1" });
		expect(recovered.latestUserInstruction).toMatchObject({ entryId: "u2", sectionId: "section:u2" });
		expect(recovered.readFiles).toEqual(["src/read.ts", "carried-read.ts", "src/pending.ts"]);
		expect(recovered.modifiedFiles).toEqual(["carried-write.ts", "src/changed.ts"]);
		expect(recovered.recentErrors).toHaveLength(1);
		expect(recovered.recentErrors[0]).toMatchObject({ entryId: "r2", toolName: "apply_patch", message: "Patch failed" });
		expect(recovered.pendingToolCalls).toEqual([
			{ id: "pending-other", name: "read", entryId: "a3", sectionId: "section:u2" },
		]);
		expect(recovered.lastMeaningfulAction).toMatchObject({ entryId: "a3", toolCalls: [{ id: "pending-other", name: "read" }] });
		expect(recovered.compactionCount).toBe(1);
	});

	test("recovers pending consolidated and historical repository calls", async () => {
		const { pi } = await setup();
		const entries = [
			{ type: "message", id: "user", message: { role: "user", content: "Inspect source" } },
			{ type: "message", id: "calls", parentId: "user", message: { role: "assistant", content: [
				toolCall("new", "repo_inspect", { mode: "ast", target: "src/new.ts" }),
				toolCall("old", "repo_ast", { target: "src/old.ts" }),
			] } },
		];
		const result = await execute(pi.tools.get("session"), "recovery", "current", {}, {
			sessionManager: new FakeSessionManager(entries, entries),
		});
		expect(jsonContent(result).pendingToolCalls).toEqual([
			{ id: "new", name: "repo_inspect", entryId: "calls", sectionId: "section:user" },
			{ id: "old", name: "repo_ast", entryId: "calls", sectionId: "section:user" },
		]);
	});

	test("returns a clear normal result for an empty or unavailable session", async () => {
		const { pi } = await setup();
		const result = await execute(pi.tools.get("session"), "overview", "overview", {}, {});

		expect(result.content[0].text).toContain("No raw session entries are available");
		expect(result.details).toEqual({ scope: "active", entryCount: 0 });
	});

	test("bounds rendered entry bodies", async () => {
		const { pi } = await setup();
		const longEntry = {
			type: "message",
			id: "long-user",
			parentId: null,
			timestamp: "2026-01-01T00:00:00.000Z",
			message: { role: "user", content: "x".repeat(10_000) },
		};
		const ctx = { sessionManager: new FakeSessionManager([longEntry], [longEntry]) };
		const result = await execute(pi.tools.get("session"), "read", "read", {
			section_id: "section:long-user",
			max_body_chars: 100,
		}, ctx);

		expect(result.content[0].text).toContain("more available");
		expect(result.details).toMatchObject({ hasMore: true, truncated: true, sourceAvailable: true });
		expect(typeof result.details.nextCursor).toBe("string");
		expect(result.content[0].text.length).toBeLessThan(1_000);
	});
});
