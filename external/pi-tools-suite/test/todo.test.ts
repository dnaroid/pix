import { afterEach, describe, expect, mock, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { delimiter, join } from "node:path";
import { tmpdir } from "node:os";
import { createPiAiMock } from "./support/pi-ai-mock.js";
import { createTypeboxMock } from "./support/typebox-mock.js";

mock.module("typebox", () => createTypeboxMock());

mock.module("@earendil-works/pi-ai", () => createPiAiMock());

function createFakeEventBus() {
	const handlers = new Map<string, Array<(data: unknown) => void>>();
	return {
		on(channel: string, handler: (data: unknown) => void) {
			const list = handlers.get(channel) ?? [];
			list.push(handler);
			handlers.set(channel, list);
		},
		emit(channel: string, data: unknown) {
			for (const handler of handlers.get(channel) ?? []) handler(data);
		},
	};
}

class FakePi {
	tools = new Map<string, any>();
	commands = new Map<string, any>();
	// Backing store for the pi.on / emit session-lifecycle event API.
	sessionEvents = new Map<string, Array<(event: unknown, ctx: any) => unknown>>();
	// SDK extension event bus: pi.events.on(channel, handler) / pi.events.emit(channel, data).
	events = createFakeEventBus();
	sentMessages: string[] = [];
	sentMessageOptions: unknown[] = [];
	customEntries: Array<{ customType: string; data: unknown }> = [];
	thinkingLevel = "off";
	setThinkingLevelCalls: string[] = [];

	registerTool(tool: any) { this.tools.set(tool.name, tool); }
	registerCommand(name: string, command: any) { this.commands.set(name, command); }
	on(name: string, handler: (event: unknown, ctx: any) => unknown) {
		const handlers = this.sessionEvents.get(name) ?? [];
		handlers.push(handler);
		this.sessionEvents.set(name, handlers);
	}
	sendUserMessage(message: string, options?: unknown) {
		this.sentMessages.push(message);
		this.sentMessageOptions.push(options);
	}
	appendEntry(customType: string, data: unknown) {
		this.customEntries.push({ customType, data });
	}
	getThinkingLevel() { return this.thinkingLevel; }
	setThinkingLevel(level: string) {
		this.thinkingLevel = level;
		this.setThinkingLevelCalls.push(level);
	}
	async emit(name: string, event: unknown, ctx: any = {}) {
		for (const handler of this.sessionEvents.get(name) ?? []) await handler(event, ctx);
	}
}

const successfulAssistantMessages = [{
	role: "assistant",
	stopReason: "stop",
	content: [{ type: "text", text: "Completed the response." }],
}];

async function emitSuccessfulSettledRun(pi: FakePi, ctx: any) {
	await pi.emit("agent_end", { messages: successfulAssistantMessages }, ctx);
	await pi.emit("agent_settled", {}, ctx);
}

async function loadTodoModule() {
	const mod = await import("../src/todo/todo.js");
	mod.__resetState();
	return mod;
}

async function expectToolError(promise: Promise<unknown>, message: string) {
	try {
		await promise;
		expect.unreachable(`expected todo tool to throw: ${message}`);
	} catch (err) {
		expect((err as Error).message).toContain(message);
	}
}

afterEach(async () => {
	const mod = await import("../src/todo/todo.js");
	mod.__resetState();
});

describe.serial("todo tool", () => {
	test.serial("registers metadata and performs create/list/get/update/delete/clear", async () => {
		const { registerTodoTool, getTodos } = await loadTodoModule();
		const pi = new FakePi();
		registerTodoTool(pi as any);
		const tool = pi.tools.get("todo");
		const promptGuidelines = tool.promptGuidelines.join("\n");
		expect(tool.promptGuidelines.length).toBeGreaterThan(3);
		expect(promptGuidelines).toContain("Use `todo` for complex work with 3+ steps");
		expect(promptGuidelines).toContain("include a final user-facing report todo in the initial plan");
		expect(promptGuidelines).toContain("close it immediately before the final response");
		expect(promptGuidelines).toContain("scope, requirements, safety, feasibility, approach, dependencies, or order");
		expect(promptGuidelines).toContain("reactivate and reuse an equivalent deferred todo instead of duplicating it");
		expect(promptGuidelines).toContain("list and reconcile all visible todos, including deferred ones");
		expect(tool.promptSnippet).toContain("include final report item");
		expect(tool.promptSnippet).toContain("close it before sending the report");

		const created = await tool.execute("call", { action: "create", subject: "Write tests", description: "cover tools" }, undefined, undefined, {});
		expect(created.content[0].text).toContain("Created #1");
		expect(created.content[0].text).toContain("include a final todo item for the user-facing final report");
		expect(created.content[0].text).toContain("summarize changed files and behavior");
		expect(created.content[0].text).toContain("never replace the user-facing report with a compression/housekeeping note");
		expect(created.content[0].text).toContain("Close that report todo immediately before sending the report");
		expect(created.content[0].text).toContain("none is in_progress");
		expect(getTodos()).toMatchObject([{ id: 1, subject: "Write tests", status: "pending" }]);

		const listed = await tool.execute("call", { action: "list" }, undefined, undefined, {});
		expect(listed.content[0].text).toContain("[pending] #1 Write tests");

		const updated = await tool.execute("call", { action: "update", id: 1, status: "in_progress", activeForm: "writing tests" }, undefined, undefined, {});
		expect(updated.content[0].text).toContain("pending → in_progress");
		expect(updated.content[0].text).not.toContain("user-facing final report");
		expect(updated.content[0].text).not.toContain("none is in_progress");
		expect(updated.content[0].text).toContain("before your final response");
		expect(updated.content[0].text).toContain("close finished todos (including the report step)");

		const got = await tool.execute("call", { action: "get", id: 1 }, undefined, undefined, {});
		expect(got.content[0].text).toContain("writing tests");

		const deleted = await tool.execute("call", { action: "delete", id: 1 }, undefined, undefined, {});
		expect(deleted.content[0].text).toContain("Deleted #1");
		expect((await tool.execute("call", { action: "list" }, undefined, undefined, {})).content[0].text).toContain("No tasks");
		expect((await tool.execute("call", { action: "list", includeDeleted: true }, undefined, undefined, {})).content[0].text).toContain("[deleted]");

		const cleared = await tool.execute("call", { action: "clear" }, undefined, undefined, {});
		expect(cleared.content[0].text).toContain("Cleared");
		expect(getTodos()).toEqual([]);
	});

	test.serial("stores and formats per-task thinking levels", async () => {
		const { registerTodoTool, getTodos } = await loadTodoModule();
		const pi = new FakePi();
		registerTodoTool(pi as any);
		const tool = pi.tools.get("todo");

		await tool.execute("call", { action: "create", subject: "Deep fix", thinking: "high" }, undefined, undefined, {});
		expect(getTodos()).toMatchObject([{ id: 1, subject: "Deep fix", status: "pending", thinking: "high" }]);

		const listed = await tool.execute("call", { action: "list" }, undefined, undefined, {});
		expect(listed.content[0].text).toContain("[pending] #1 Deep fix {thinking:high}");

		const got = await tool.execute("call", { action: "get", id: 1 }, undefined, undefined, {});
		expect(got.content[0].text).toContain("thinking: high");
	});

	test.serial("keeps live tool state isolated by session id in one process", async () => {
		const { activateTodoStateScope, registerTodoTool, getTodos } = await loadTodoModule();
		const pi = new FakePi();
		registerTodoTool(pi as any);
		const tool = pi.tools.get("todo");
		const ctxA = { cwd: "/tmp/project", sessionManager: { getSessionId: () => "session-a" } };
		const ctxB = { cwd: "/tmp/project", sessionManager: { getSessionId: () => "session-b" } };

		await tool.execute("call-a", { action: "create", subject: "Session A" }, undefined, undefined, ctxA);
		expect(getTodos()).toMatchObject([{ id: 1, subject: "Session A" }]);

		await tool.execute("call-b", { action: "create", subject: "Session B" }, undefined, undefined, ctxB);
		expect(getTodos()).toMatchObject([{ id: 1, subject: "Session B" }]);

		activateTodoStateScope(ctxA);
		expect(getTodos()).toMatchObject([{ id: 1, subject: "Session A" }]);

		activateTodoStateScope(ctxB);
		expect(getTodos()).toMatchObject([{ id: 1, subject: "Session B" }]);
	});

	test.serial("warns before appending to unfinished todos and supports replace for new plans", async () => {
		const { registerTodoTool, getTodos } = await loadTodoModule();
		const pi = new FakePi();
		registerTodoTool(pi as any);
		const tool = pi.tools.get("todo");

		await tool.execute("call", { action: "create", subject: "Old stale task" }, undefined, undefined, {});
		const appended = await tool.execute("call", { action: "create", subject: "New task without replace" }, undefined, undefined, {});
		expect(appended.content[0].text).toContain("existing unfinished todos are still present");
		expect(appended.content[0].text).toContain("batch_create with replace:true");
		expect(getTodos()).toMatchObject([
			{ id: 1, subject: "Old stale task", status: "pending" },
			{ id: 2, subject: "New task without replace", status: "pending" },
		]);

		const replaced = await tool.execute(
			"call",
			{
				action: "batch_create",
				replace: true,
				items: [{ subject: "Fresh plan" }, { subject: "Сформулировать финальный отчет пользователю", thinking: "off" }],
			},
			undefined,
			undefined,
			{},
		);
		expect(replaced.content[0].text).toContain("Replaced 2 existing todo items; Created 2 tasks: #1, #2");
		expect(replaced.content[0].text).not.toContain("existing unfinished todos are still present");
		expect(getTodos()).toMatchObject([
			{ id: 1, subject: "Fresh plan", status: "pending" },
			{ id: 2, subject: "Сформулировать финальный отчет пользователю", status: "pending", thinking: "off" },
		]);
	});

	test.serial("publishes live todo state events after commits", async () => {
		const { registerTodoTool, TODO_STATE_EVENT } = await loadTodoModule();
		const pi = new FakePi();
		const emitted: Array<{ channel: string; data: any }> = [];
		(pi.events as any).emit = (channel: string, data: any) => emitted.push({ channel, data });
		registerTodoTool(pi as any);

		await pi.tools.get("todo").execute(
			"call",
			{ action: "create", subject: "Update widget" },
			undefined,
			undefined,
			{ sessionManager: { getSessionFile: () => "/tmp/session.jsonl" } },
		);

		expect(emitted).toHaveLength(1);
		expect(emitted[0].channel).toBe(TODO_STATE_EVENT);
		expect(emitted[0].data).toMatchObject({
			version: 1,
			sessionFile: "/tmp/session.jsonl",
			details: {
				action: "create",
				tasks: [{ id: 1, subject: "Update widget", status: "pending" }],
				nextId: 2,
			},
		});
		expect(typeof emitted[0].data.checkedAt).toBe("number");
	});

	test.serial("mirrors live todo state through the reserved RPC widget envelope", async () => {
		const { registerTodoTool, TODO_STATE_EVENT } = await loadTodoModule();
		const pi = new FakePi();
		const widgets: Array<{ key: string; lines: string[] | undefined }> = [];
		registerTodoTool(pi as any);

		const previousBridge = process.env.PIX_ACP_SESSION_STATE_BRIDGE;
		process.env.PIX_ACP_SESSION_STATE_BRIDGE = "1";
		try {
			await pi.tools.get("todo").execute(
				"call",
				{ action: "create", subject: "Desktop state" },
				undefined,
				undefined,
				{
					mode: "rpc",
					ui: { setWidget: (key: string, lines: string[] | undefined) => widgets.push({ key, lines }) },
					sessionManager: { getSessionId: () => "pi-session" },
				},
			);
		} finally {
			if (previousBridge === undefined) delete process.env.PIX_ACP_SESSION_STATE_BRIDGE;
			else process.env.PIX_ACP_SESSION_STATE_BRIDGE = previousBridge;
		}

		expect(widgets).toHaveLength(1);
		expect(widgets[0]?.key).toBe("pix.session-state");
		expect(widgets[0]?.lines?.[0]).toBe(TODO_STATE_EVENT);
		expect(JSON.parse(widgets[0]?.lines?.[1] ?? "null")).toMatchObject({
			version: 1,
			sessionId: "pi-session",
			details: { tasks: [{ subject: "Desktop state", status: "pending" }] },
		});
	});

	test.serial("does not expose the private state widget to other RPC hosts", async () => {
		const { registerTodoTool } = await loadTodoModule();
		const pi = new FakePi();
		const widgets: unknown[] = [];
		registerTodoTool(pi as any);
		const previousBridge = process.env.PIX_ACP_SESSION_STATE_BRIDGE;
		delete process.env.PIX_ACP_SESSION_STATE_BRIDGE;
		try {
			await pi.tools.get("todo").execute(
				"call",
				{ action: "create", subject: "Private state" },
				undefined,
				undefined,
				{ mode: "rpc", ui: { setWidget: (...args: unknown[]) => widgets.push(args) } },
			);
		} finally {
			if (previousBridge !== undefined) process.env.PIX_ACP_SESSION_STATE_BRIDGE = previousBridge;
		}

		expect(widgets).toEqual([]);
	});

	test.serial("throws Pi tool errors without committing invalid mutations", async () => {
		const { registerTodoTool, getTodos } = await loadTodoModule();
		const pi = new FakePi();
		registerTodoTool(pi as any);
		const tool = pi.tools.get("todo");

		await expectToolError(tool.execute("call", { action: "create" }, undefined, undefined, {}), "subject required for create");
		expect(getTodos()).toEqual([]);

		await tool.execute("call", { action: "create", subject: "Valid" }, undefined, undefined, {});
		await expectToolError(tool.execute("call", { action: "update", id: 1 }, undefined, undefined, {}), "update requires at least one mutable field");
		expect(getTodos()).toMatchObject([{ id: 1, subject: "Valid", status: "pending" }]);
	});

	test.serial("honors initial statuses and reports the committed state without redundant activation", async () => {
		const { registerTodoTool, getTodos } = await loadTodoModule();
		const pi = new FakePi();
		registerTodoTool(pi as any);
		const tool = pi.tools.get("todo");
		const created = await tool.execute("call", { action: "create", subject: "Working", status: "in_progress", activeForm: "working" }, undefined, undefined, {});
		expect(created.content[0].text).toContain("Working (in_progress)");
		expect(created.content[0].text).not.toContain("none is in_progress");
		const batch = await tool.execute("call", { action: "batch_create", replace: true, items: [
			{ subject: "Working", status: "in_progress", activeForm: "working" },
			{ subject: "Later", status: "deferred" },
			{ subject: "Default" },
		] }, undefined, undefined, {});
		expect(batch.content[0].text).not.toContain("none is in_progress");
		expect(getTodos().map((task: any) => task.status)).toEqual(["in_progress", "deferred", "pending"]);
		const snapshot = getTodos();
		await expectToolError(tool.execute("call", { action: "batch_create", replace: true, items: [
			{ subject: "Valid", status: "in_progress" }, { subject: "Bad", status: "bogus" },
		] }, undefined, undefined, {}), "item 2: invalid task status");
		expect(getTodos()).toEqual(snapshot);
	});

	test.serial("switches blocked work to pending while independent work becomes active", async () => {
		const { registerTodoTool, getTodos } = await loadTodoModule();
		const pi = new FakePi();
		registerTodoTool(pi as any);
		const tool = pi.tools.get("todo");
		await tool.execute("call", { action: "batch_create", items: [
			{ subject: "Blocked work", status: "in_progress" }, { subject: "Resolve dependency" },
		] }, undefined, undefined, {});
		await tool.execute("call", { action: "batch_update", items: [
			{ id: 1, status: "pending", addBlockedBy: [2] }, { id: 2, status: "in_progress" },
		] }, undefined, undefined, {});
		expect(getTodos()).toMatchObject([{ id: 1, status: "pending", blockedBy: [2] }, { id: 2, status: "in_progress" }]);
	});

	test.serial("automatically clears todo state when all visible tasks are completed", async () => {
		const { registerTodoTool, getTodos } = await loadTodoModule();
		const pi = new FakePi();
		registerTodoTool(pi as any);
		const tool = pi.tools.get("todo");

		await tool.execute("call", { action: "create", subject: "One" }, undefined, undefined, {});
		await tool.execute("call", { action: "create", subject: "Two" }, undefined, undefined, {});
		await tool.execute("call", { action: "update", id: 1, status: "completed" }, undefined, undefined, {});
		expect(getTodos()).toMatchObject([{ id: 1, status: "completed" }, { id: 2, status: "pending" }]);

		const completed = await tool.execute("call", { action: "update", id: 2, status: "completed" }, undefined, undefined, {});
		expect(completed.content[0].text).toContain("Updated #2 (pending → completed)");
		expect(completed.content[0].text).toContain("All todos completed; cleared automatically.");
		expect(completed.details.tasks).toEqual([]);
		expect(completed.details.nextId).toBe(1);
		expect(getTodos()).toEqual([]);
	});

	test.serial("validates dependency invariants", async () => {
		const { registerTodoTool, detectCycle, getTodos } = await loadTodoModule();
		const pi = new FakePi();
		registerTodoTool(pi as any);
		const tool = pi.tools.get("todo");
		await tool.execute("call", { action: "create", subject: "Task one" }, undefined, undefined, {});
		await tool.execute("call", { action: "create", subject: "Task two", blockedBy: [1] }, undefined, undefined, {});
		await tool.execute("call", { action: "update", id: 1, status: "in_progress", activeForm: "doing one" }, undefined, undefined, {});

		await expectToolError(
			tool.execute("call", { action: "update", id: 1, addBlockedBy: [1], activeForm: "doing one" }, undefined, undefined, {}),
			"cannot block #1 on itself",
		);
		await expectToolError(tool.execute("call", { action: "delete", id: 1 }, undefined, undefined, {}), "cannot delete #1; still blocks #2");
		expect(detectCycle(getTodos(), 1, [2])).toBe(true);
		await tool.execute("call", { action: "update", id: 2, removeBlockedBy: [1] }, undefined, undefined, {});
		expect((await tool.execute("call", { action: "delete", id: 1 }, undefined, undefined, {})).content[0].text).toContain("Deleted #1");
	});

	test.serial("filters list output and formats get output with inverse blocks", async () => {
		const { registerTodoTool } = await loadTodoModule();
		const pi = new FakePi();
		registerTodoTool(pi as any);
		const tool = pi.tools.get("todo");
		await tool.execute("call", { action: "create", subject: "Parent", owner: "agent" }, undefined, undefined, {});
		await tool.execute("call", { action: "create", subject: "Child", blockedBy: [1] }, undefined, undefined, {});
		await tool.execute("call", { action: "update", id: 1, status: "in_progress", activeForm: "doing parent" }, undefined, undefined, {});

		const pendingOnly = await tool.execute("call", { action: "list", status: "pending" }, undefined, undefined, {});
		expect(pendingOnly.content[0].text).toContain("[pending] #2 Child ⛓ #1");
		expect(pendingOnly.content[0].text).not.toContain("Parent");

		const got = await tool.execute("call", { action: "get", id: 1 }, undefined, undefined, {});
		expect(got.content[0].text).toContain("activeForm: doing parent");
		expect(got.content[0].text).toContain("blocks: #2");
		expect(got.content[0].text).toContain("owner: agent");
	});

	test.serial("supports hierarchy, batch operations, and import/export", async () => {
		const { registerTodoTool, getTodos } = await loadTodoModule();
		const pi = new FakePi();
		registerTodoTool(pi as any);
		const tool = pi.tools.get("todo");

		const batch = await tool.execute(
			"call",
			{
				action: "batch_create",
				items: [
					{ subject: "Plan release" },
					{ subject: "Write migration", parentId: 1, blockedBy: [1] },
				],
			},
			undefined,
			undefined,
			{},
		);
		expect(batch.content[0].text).toContain("Created 2 tasks: #1, #2");
		expect(batch.content[0].text).toContain("include a final todo item for the user-facing final report");
		expect(batch.content[0].text).toContain("summarize changed files and behavior");
		expect(batch.content[0].text).toContain("Close that report todo immediately before sending the report");
		expect(getTodos()).toMatchObject([
			{ id: 1, subject: "Plan release" },
			{ id: 2, parentId: 1, blockedBy: [1] },
		]);

		const filtered = await tool.execute("call", { action: "list", blockedOnly: true }, undefined, undefined, {});
		expect(filtered.content[0].text).toContain("[pending] #2 Write migration ↳ #1 ⛓ #1");
		expect(filtered.content[0].text).not.toContain("Plan release");

		await expectToolError(tool.execute("call", { action: "delete", id: 1 }, undefined, undefined, {}), "cannot delete #1; still blocks #2");
		await expectToolError(tool.execute("call", { action: "update", id: 1, parentId: 2 }, undefined, undefined, {}), "parentId would create a cycle");

		const updated = await tool.execute(
			"call",
			{ action: "batch_update", items: [{ id: 2, removeBlockedBy: [1] }, { id: 1, status: "in_progress", activeForm: "planning" }] },
			undefined,
			undefined,
			{},
		);
		expect(updated.content[0].text).toContain("Updated 2 tasks: #2, #1");
		expect(getTodos()[1]?.blockedBy).toBeUndefined();

		const exported = await tool.execute("call", { action: "export", format: "json" }, undefined, undefined, {});
		expect(exported.content[0].text).toContain('"subject": "Plan release"');
		expect(exported.content[0].text).toContain('"parentId": 1');

		await tool.execute("call", { action: "clear" }, undefined, undefined, {});
		const imported = await tool.execute("call", { action: "import", content: exported.content[0].text, replace: true }, undefined, undefined, {});
		expect(imported.content[0].text).toContain("Imported 2 tasks (replaced existing tasks)");
		expect(getTodos()).toHaveLength(2);

		const markdown = await tool.execute("call", { action: "export", format: "markdown" }, undefined, undefined, {});
		expect(markdown.content[0].text).toContain("- [ ] #1 Plan release");
		expect(markdown.content[0].text).toContain("  - [ ] #2 Write migration");
	});
});

describe.serial("todo reducer", () => {
	test.serial("rejects repeated task ids in a batch update without changing the plan", async () => {
		const { applyTaskMutation } = await import("../src/todo/state/state-reducer.js");
		const state = {
			tasks: [
				{ id: 3, subject: "Обновить глобальный скилл", status: "pending" as const, description: "Old description" },
				{ id: 4, subject: "Сообщить результат", status: "pending" as const },
			],
			nextId: 5,
		};

		const result = applyTaskMutation(state, "batch_update", {
			action: "batch_update",
			items: [
				{ id: 3, description: "Опубликовать пакет" },
				{ id: 4, subject: "Обновить глобальный скилл" },
				{ id: 4, metadata: { note: "global sync" } },
			],
		} as any);

		expect(result.op).toEqual({ kind: "error", message: "duplicate id in batch_update: #4" });
		expect(result.state).toBe(state);
		expect(result.state.tasks).toEqual(state.tasks);
	});

	test.serial("validates create blockedBy references", async () => {
		const { applyTaskMutation } = await import("../src/todo/state/state-reducer.js");
		const state = { tasks: [{ id: 1, subject: "Deleted", status: "deleted" as const }], nextId: 2 };

		expect(applyTaskMutation(state, "create", { action: "create" } as any).op).toMatchObject({ kind: "error", message: "subject required for create" });
		expect(applyTaskMutation(state, "create", { action: "create", items: [{ subject: "A" }] } as any).op).toMatchObject({ kind: "error", message: "create takes a single subject; use batch_create for items" });
		expect(applyTaskMutation(state, "create", { action: "create", subject: "Blocked", blockedBy: [99] } as any).op).toMatchObject({ kind: "error", message: "blockedBy: #99 not found" });
		expect(applyTaskMutation(state, "create", { action: "create", subject: "Blocked", blockedBy: [1] } as any).op).toMatchObject({ kind: "error", message: "blockedBy: #1 is deleted" });
	});

	test.serial("enforces status transitions and deleted terminal behavior", async () => {
		const { applyTaskMutation } = await import("../src/todo/state/state-reducer.js");
		const state = {
			tasks: [
				{ id: 1, subject: "Done", status: "completed" as const },
				{ id: 2, subject: "Tombstone", status: "deleted" as const },
			],
			nextId: 3,
		};

		expect(applyTaskMutation(state, "update", { action: "update", id: 1, status: "pending" } as any).op).toMatchObject({ kind: "error", message: "illegal transition completed → pending" });
		expect(applyTaskMutation(state, "update", { action: "update", id: 2, status: "pending" } as any).op).toMatchObject({ kind: "error", message: "illegal transition deleted → pending" });
		expect(applyTaskMutation(state, "update", { action: "update", id: 1, status: "completed" } as any).op).toMatchObject({ kind: "update", fromStatus: "completed", toStatus: "completed" });
		expect(applyTaskMutation(state, "update", { action: "update", id: 1, status: "deleted" } as any).op).toMatchObject({ kind: "update", fromStatus: "completed", toStatus: "deleted" });
	});

	test.serial("merges metadata, removes blockedBy, and catches graph edge cases", async () => {
		const { applyTaskMutation } = await import("../src/todo/state/state-reducer.js");
		const state = {
			tasks: [
				{ id: 1, subject: "A", status: "pending" as const, blockedBy: [2], metadata: { keep: true, drop: "old" } },
				{ id: 2, subject: "B", status: "pending" as const },
				{ id: 3, subject: "Deleted", status: "deleted" as const },
			],
			nextId: 4,
		};

		expect(applyTaskMutation(state, "update", { action: "update", id: 99, subject: "x" } as any).op).toMatchObject({ kind: "error", message: "#99 not found" });
		expect(applyTaskMutation(state, "update", { action: "update", id: 1, addBlockedBy: [99] } as any).op).toMatchObject({ kind: "error", message: "addBlockedBy: #99 not found" });
		expect(applyTaskMutation(state, "update", { action: "update", id: 1, addBlockedBy: [3] } as any).op).toMatchObject({ kind: "error", message: "addBlockedBy: #3 is deleted" });

		const cycleState = { tasks: [{ id: 1, subject: "A", status: "pending" as const, blockedBy: [2] }, { id: 2, subject: "B", status: "pending" as const }], nextId: 3 };
		expect(applyTaskMutation(cycleState, "update", { action: "update", id: 2, addBlockedBy: [1] } as any).op).toMatchObject({ kind: "error", message: "addBlockedBy would create a cycle in the blockedBy graph" });

		const updated = applyTaskMutation(state, "update", { action: "update", id: 1, removeBlockedBy: [2], metadata: { drop: null, added: 42 } } as any).state.tasks[0];
		expect(updated.blockedBy).toBeUndefined();
		expect(updated.metadata).toEqual({ keep: true, added: 42 });
	});

	test.serial("handles missing ids and delete edge cases", async () => {
		const { applyTaskMutation } = await import("../src/todo/state/state-reducer.js");
		const state = { tasks: [{ id: 1, subject: "Gone", status: "deleted" as const }], nextId: 2 };

		expect(applyTaskMutation(state, "get", { action: "get" } as any).op).toMatchObject({ kind: "error", message: "id required for get" });
		expect(applyTaskMutation(state, "get", { action: "get", id: 2 } as any).op).toMatchObject({ kind: "error", message: "#2 not found" });
		expect(applyTaskMutation(state, "delete", { action: "delete" } as any).op).toMatchObject({ kind: "error", message: "id required for delete" });
		expect(applyTaskMutation(state, "delete", { action: "delete", id: 2 } as any).op).toMatchObject({ kind: "error", message: "#2 not found" });
		expect(applyTaskMutation(state, "delete", { action: "delete", id: 1 } as any).op).toMatchObject({ kind: "error", message: "#1 is already deleted" });
	});
});

describe.serial("todo replay", () => {
	test.serial("replays the last valid todo branch snapshot and clones task objects", async () => {
		const { isTaskDetails, replayFromBranch } = await import("../src/todo/state/replay.js");
		const first = { action: "create", params: {}, tasks: [{ id: 1, subject: "Old", status: "pending" as const }], nextId: 2 };
		const second = { action: "update", params: { id: 1 }, tasks: [{ id: 1, subject: "New", status: "in_progress" as const }], nextId: 3 };
		const branch = [
			{ type: "message", message: { role: "toolResult", toolName: "todo", details: { tasks: "bad", nextId: 2 } } },
			{ type: "message", message: { role: "toolResult", toolName: "other", details: second } },
			{ type: "message", message: { role: "toolResult", toolName: "todo", details: first } },
			{ type: "message", message: { role: "toolResult", toolName: "todo", details: second } },
		];

		expect(isTaskDetails(undefined)).toBe(false);
		expect(isTaskDetails(second)).toBe(true);
		const replayed = replayFromBranch({ sessionManager: { getBranch: () => branch } });
		expect(replayed).toEqual({ tasks: second.tasks, nextId: 3 });
		expect(replayed.tasks[0]).not.toBe(second.tasks[0]);
		replayed.tasks[0].subject = "Mutated clone";
		expect(second.tasks[0].subject).toBe("New");
	});

	test.serial("replays a command snapshot after an older tool result", async () => {
		const { replayFromBranch, TODO_STATE_ENTRY_TYPE } = await import("../src/todo/state/replay.js");
		const older = { action: "create", params: {}, tasks: [{ id: 1, subject: "Restored before fix", status: "pending" as const }], nextId: 2 };
		const cleared = { action: "clear", params: { action: "clear" }, tasks: [], nextId: 1 };
		const branch = [
			{ type: "message", message: { role: "toolResult", toolName: "todo", details: older } },
			{ type: "custom", customType: TODO_STATE_ENTRY_TYPE, data: { tasks: "bad", nextId: 1 } },
			{ type: "custom", customType: "other-extension", data: older },
			{ type: "custom", customType: TODO_STATE_ENTRY_TYPE, data: cleared },
		];

		expect(replayFromBranch({ sessionManager: { getBranch: () => branch } })).toEqual({ tasks: [], nextId: 1 });
	});

});

describe.serial("/todos command", () => {
	test.serial("/todos command renders empty and grouped UI summaries and handles non-interactive mode", async () => {
		const { registerTodoTool, registerTodosCommand } = await loadTodoModule();
		const pi = new FakePi();
		registerTodoTool(pi as any);
		registerTodosCommand(pi as any);
		const notifications: Array<{ message: string; level: string }> = [];
		const ui = { notify: (message: string, level: string) => notifications.push({ message, level }) };

		const consoleError = mock(() => {});
		const originalConsoleError = console.error;
		console.error = consoleError;
		try {
			await pi.commands.get("todos").handler([], { hasUI: false });
		} finally {
			console.error = originalConsoleError;
		}
		expect(notifications).toHaveLength(0);
		expect(consoleError).toHaveBeenCalledWith("/todos requires interactive mode");

		await pi.commands.get("todos").handler([], { hasUI: true, ui });
		expect(notifications[notifications.length - 1]).toEqual({ message: "No todos yet. Ask the agent to add some!", level: "info" });

		await pi.tools.get("todo").execute("call", { action: "create", subject: "Pending" }, undefined, undefined, {});
		await pi.tools.get("todo").execute("call", { action: "create", subject: "Active" }, undefined, undefined, {});
		await pi.tools.get("todo").execute("call", { action: "create", subject: "Done" }, undefined, undefined, {});
		await pi.tools.get("todo").execute("call", { action: "update", id: 2, status: "in_progress", activeForm: "working" }, undefined, undefined, {});
		await pi.tools.get("todo").execute("call", { action: "update", id: 3, status: "completed" }, undefined, undefined, {});

		await pi.commands.get("todos").handler([], { hasUI: true, ui });
		const summary = notifications[notifications.length - 1]?.message ?? "";
		expect(summary).toContain("1/3 completed · 1 in progress · 1 pending");
		expect(summary).toContain("── Pending ──\n  ○ #1 Pending");
		expect(summary).toContain("── In Progress ──\n  ◐ #2 Active (working)");
		expect(summary).toContain("── Completed ──\n  ✓ #3 Done");
	});

		test.serial("/todos command supports filters, tree view, and export", async () => {
		const { registerTodoTool, registerTodosCommand } = await loadTodoModule();
		const pi = new FakePi();
		registerTodoTool(pi as any);
		registerTodosCommand(pi as any);
		expect(pi.commands.get("todos").getArgumentCompletions("persist ").map((item: any) => item.value)).toContain("persist on");
		expect(pi.commands.get("todos").getArgumentCompletions("--e").map((item: any) => item.value)).toContain("--export markdown");
		expect(pi.commands.get("todos").getArgumentCompletions("--r").map((item: any) => item.value)).toContain("--ready");
		const notifications: Array<{ message: string; level: string }> = [];
		const ui = { notify: (message: string, level: string) => notifications.push({ message, level }) };
		const tool = pi.tools.get("todo");

		await tool.execute("call", { action: "create", subject: "Epic" }, undefined, undefined, {});
		await tool.execute("call", { action: "create", subject: "Child", parentId: 1, blockedBy: [1] }, undefined, undefined, {});
		await tool.execute("call", { action: "create", subject: "Other" }, undefined, undefined, {});

		await pi.commands.get("todos").handler("--blocked", { hasUI: true, ui });
		const blocked = notifications[notifications.length - 1]?.message ?? "";
		expect(blocked).toContain("1 pending");
		expect(blocked).toContain("#2 Child    ↳ #1    ⛓ #1");
		expect(blocked).not.toContain("Epic");

		await pi.commands.get("todos").handler("--ready", { hasUI: true, ui });
		const readyBeforeDependencyCompletes = notifications[notifications.length - 1]?.message ?? "";
		expect(readyBeforeDependencyCompletes).toContain("#1 Epic");
		expect(readyBeforeDependencyCompletes).toContain("#3 Other");
		expect(readyBeforeDependencyCompletes).not.toContain("#2 Child");

		await tool.execute("call", { action: "update", id: 1, status: "completed" }, undefined, undefined, {});
		await pi.commands.get("todos").handler("--ready", { hasUI: true, ui });
		const readyAfterDependencyCompletes = notifications[notifications.length - 1]?.message ?? "";
		expect(readyAfterDependencyCompletes).toContain("#2 Child");
		expect(readyAfterDependencyCompletes).not.toContain("#1 Epic");

		await pi.commands.get("todos").handler("--tree", { hasUI: true, ui });
		const tree = notifications[notifications.length - 1]?.message ?? "";
		expect(tree).toContain("── Tree ──");
		expect(tree).toContain("✓ #1 Epic");
		expect(tree).toContain("  ○ #2 Child");

		await pi.commands.get("todos").handler("--export markdown", { hasUI: true, ui });
		const exported = notifications[notifications.length - 1]?.message ?? "";
		expect(exported).toContain("- [x] #1 Epic");
		expect(exported).toContain("  - [ ] #2 Child ⛓ #1");
		expect(exported).toContain("Other");
	});

	test.serial("/todos persist controls project plan file and scope defers out-of-scope tasks", async () => {
		const { registerTodoTool, registerTodosCommand } = await loadTodoModule();
		const cwd = mkdtempSync(join(tmpdir(), "todo-persist-"));
		const planPath = join(cwd, ".pi", "todo-plan.json");
		const pi = new FakePi();
		const emitted: Array<{ channel: string; data: any }> = [];
		(pi.events as any).emit = (channel: string, data: any) => emitted.push({ channel, data });
		registerTodoTool(pi as any);
		registerTodosCommand(pi as any);
		expect(pi.commands.has("todos-persist")).toBe(true);
		expect(pi.commands.has("todos-scope")).toBe(true);
		expect(pi.commands.has("todos-clear")).toBe(true);
		expect(pi.commands.get("todos-persist").getArgumentCompletions("o").map((item: any) => item.value)).toContain("on");
		const notifications: Array<{ message: string; level: string }> = [];
		const ui = { notify: (message: string, level: string) => notifications.push({ message, level }) };
		const tool = pi.tools.get("todo");

		try {
			await tool.execute("call", { action: "create", subject: "Selected" }, undefined, undefined, { cwd });
			await tool.execute("call", { action: "create", subject: "Later" }, undefined, undefined, { cwd });
			expect(existsSync(planPath)).toBe(false);

			await pi.commands.get("todos-persist").handler("on", { cwd, hasUI: true, ui });
			expect(existsSync(planPath)).toBe(true);
			expect(notifications[notifications.length - 1]?.message).toContain("Todo persistence enabled");

			await pi.commands.get("todos-scope").handler("1", { cwd, hasUI: true, ui });
			const scoped = JSON.parse(readFileSync(planPath, "utf8"));
			expect(scoped.tasks.find((task: any) => task.id === 1).status).toBe("pending");
			expect(scoped.tasks.find((task: any) => task.id === 2).status).toBe("deferred");
			expect(emitted[emitted.length - 1]?.data.details.tasks.find((task: any) => task.id === 2).status).toBe("deferred");
			expect(pi.customEntries[pi.customEntries.length - 1]).toMatchObject({
				customType: "pi-tools-suite:todo-state",
				data: { action: "update", params: { command: "scope" }, tasks: [{ id: 1, status: "pending" }, { id: 2, status: "deferred" }], nextId: 3 },
			});
			expect(notifications[notifications.length - 1]?.message).toContain("Deferred out-of-scope active tasks: 1");

			await pi.commands.get("todos-persist").handler("status", { cwd, hasUI: true, ui });
			expect(notifications[notifications.length - 1]?.message).toContain("Todo persistence is on");

			await pi.commands.get("todos").handler("persist off", { cwd, hasUI: true, ui });
			expect(existsSync(planPath)).toBe(false);
		} finally {
			rmSync(cwd, { recursive: true, force: true });
		}
	});

	test.serial("/todos-clear and /todos clear reset todo state and persisted plans", async () => {
		const { getTodos, registerTodoTool, registerTodosCommand } = await loadTodoModule();
		const cwd = mkdtempSync(join(tmpdir(), "todo-clear-"));
		const planPath = join(cwd, ".pi", "todo-plan.json");
		const pi = new FakePi();
		const emitted: Array<{ channel: string; data: any }> = [];
		(pi.events as any).emit = (channel: string, data: any) => emitted.push({ channel, data });
		registerTodoTool(pi as any);
		registerTodosCommand(pi as any);
		const notifications: Array<{ message: string; level: string }> = [];
		const ui = { notify: (message: string, level: string) => notifications.push({ message, level }) };
		const tool = pi.tools.get("todo");

		try {
			await tool.execute("call", { action: "create", subject: "First" }, undefined, undefined, { cwd });
			await pi.commands.get("todos-persist").handler("on", { cwd, hasUI: true, ui });
			expect(existsSync(planPath)).toBe(true);

			await pi.commands.get("todos-clear").handler("", { cwd, hasUI: true, ui });
			expect(getTodos()).toHaveLength(0);
			expect(existsSync(planPath)).toBe(false);
			expect(pi.customEntries[pi.customEntries.length - 1]).toEqual({
				customType: "pi-tools-suite:todo-state",
				data: { action: "clear", params: { action: "clear" }, tasks: [], nextId: 1 },
			});
			expect(emitted[emitted.length - 1]?.data.details.action).toBe("clear");
			expect(notifications[notifications.length - 1]?.message).toContain("Cleared 1 todos.");

			await tool.execute("call", { action: "create", subject: "Second" }, undefined, undefined, { cwd });
			await pi.commands.get("todos").handler("clear", { cwd, hasUI: true, ui });
			expect(getTodos()).toHaveLength(0);
			expect(notifications[notifications.length - 1]?.message).toContain("Cleared 1 todos.");
		} finally {
			rmSync(cwd, { recursive: true, force: true });
		}
	});

	test.serial("todo tool autosaves while persistence is enabled and removes complete plans", async () => {
		const { registerTodoTool } = await loadTodoModule();
		const { savePersistedPlan, syncPersistedPlan } = await import("../src/todo/state/persistence.js");
		const cwd = mkdtempSync(join(tmpdir(), "todo-autosave-"));
		const planPath = join(cwd, ".pi", "todo-plan.json");
		const pi = new FakePi();
		registerTodoTool(pi as any, {
			afterCommit: (state: any, ctx: any) => { syncPersistedPlan(ctx.cwd, state); },
		});
		const tool = pi.tools.get("todo");

		try {
			savePersistedPlan(cwd, { tasks: [], nextId: 1 });
			await tool.execute("call", { action: "create", subject: "Persisted" }, undefined, undefined, { cwd });
			expect(JSON.parse(readFileSync(planPath, "utf8")).tasks[0].subject).toBe("Persisted");

			await tool.execute("call", { action: "update", id: 1, status: "completed" }, undefined, undefined, { cwd });
			expect(existsSync(planPath)).toBe(false);
		} finally {
			rmSync(cwd, { recursive: true, force: true });
		}
	});

});

describe.serial("todo extension lifecycle", () => {
	for (const action of ["update", "batch_update"] as const) test.serial(`completes ${action} without a knowledge-audit reminder in indexed projects`, async () => {
		const extension = (await import("../src/todo/index.js")).default;
		const { getTodos } = await import("../src/todo/todo.js");
		const pi = new FakePi();
		const cwd = mkdtempSync(join(tmpdir(), "todo-repo-finalization-"));
		mkdirSync(join(cwd, ".indexer-cli"));
		const ctx = {
			cwd,
			hasUI: false,
			model: { reasoning: true, thinkingLevelMap: {} },
			sessionManager: { getBranch: () => [] },
			isIdle: () => true,
			hasPendingMessages: () => false,
		};
		try {
			extension(pi as any);
			await pi.emit("session_start", {}, ctx);
			const tool = pi.tools.get("todo");
			await tool.execute("todo-1", { action: "batch_create", items: [
				{ subject: "Implement change" },
				{ subject: "Report results" },
			] }, undefined, undefined, ctx);
			await tool.execute("todo-2", { action: "update", id: 1, status: "in_progress", activeForm: "implementing" }, undefined, undefined, ctx);

			const params = action === "update"
				? { action, id: 1, status: "completed" }
				: { action, items: [{ id: 1, status: "completed" }] };
			const completed = await tool.execute("todo-3", params, undefined, undefined, ctx);
			expect(completed.isError).not.toBe(true);
			expect(completed.content[0].text).not.toMatch(/knowledge-auditor|knowledge audit|knowledge dirty|acknowledge|Before completing the final todo/i);
			expect(getTodos().find((task) => task.id === 1)?.status).toBe("completed");

			const final = await tool.execute("todo-4", { action: "update", id: 2, status: "completed" }, undefined, undefined, ctx);
			expect(final.isError).not.toBe(true);
			expect(getTodos()).toHaveLength(0);
		} finally {
			rmSync(cwd, { recursive: true, force: true });
		}
	});

	test.serial("does not add the repo knowledge finalization reminder outside repo-aware projects", async () => {
		const extension = (await import("../src/todo/index.js")).default;
		const pi = new FakePi();
		const cwd = mkdtempSync(join(tmpdir(), "todo-no-repo-finalization-"));
		const ctx = {
			cwd,
			hasUI: false,
			model: { reasoning: true, thinkingLevelMap: {} },
			sessionManager: { getBranch: () => [] },
			isIdle: () => true,
			hasPendingMessages: () => false,
		};
		try {
			extension(pi as any);
			await pi.emit("session_start", {}, ctx);
			const tool = pi.tools.get("todo");
			await tool.execute("todo-1", { action: "batch_create", items: [
				{ subject: "Implement change" },
				{ subject: "Report results" },
			] }, undefined, undefined, ctx);
			await tool.execute("todo-2", { action: "update", id: 1, status: "in_progress", activeForm: "implementing" }, undefined, undefined, ctx);

			const completed = await tool.execute("todo-3", { action: "update", id: 1, status: "completed" }, undefined, undefined, ctx);
			expect(completed.content[0].text).not.toContain("subagentType='knowledge-auditor'");
		} finally {
			rmSync(cwd, { recursive: true, force: true });
		}
	});

	test.serial("adds compact thinking prompt and switches/restores active task thinking", async () => {
		const previousEnv = process.env.PI_TOOLS_SUITE_TODO_THINKING;
		process.env.PI_TOOLS_SUITE_TODO_THINKING = "1";
		const extension = (await import("../src/todo/index.js")).default;
		const pi = new FakePi();
		const ctx = {
			cwd: mkdtempSync(join(tmpdir(), "todo-thinking-")),
			hasUI: false,
			model: { reasoning: true, thinkingLevelMap: { xhigh: null, max: null } },
			sessionManager: { getBranch: () => [] },
			isIdle: () => true,
			hasPendingMessages: () => false,
		};
		try {
			extension(pi as any);
			await pi.emit("session_start", {}, ctx);
			const tool = pi.tools.get("todo");
			expect(tool.promptSnippet).toContain("Set per-item thinking: off|minimal|low|medium|high");
			expect(tool.promptSnippet).not.toContain("xhigh");
			expect(tool.promptSnippet).not.toContain("max");
			const thinkingGuideline = tool.promptGuidelines.join("\n");
			expect(thinkingGuideline).toContain("set `thinking` on every planned task during create/batch_create");
			expect(thinkingGuideline).toContain("Default to medium.");
			expect(thinkingGuideline).toContain("Large or multi-file implementation alone is not hard.");
			expect(thinkingGuideline).toContain("Use low for mechanical steps, verification runs and the final report.");
			expect(thinkingGuideline).not.toContain("only when the user asks");

			await tool.execute("todo-1", { action: "create", subject: "Investigate", thinking: "high" }, undefined, undefined, ctx);
			await tool.execute("todo-2", { action: "update", id: 1, status: "in_progress", activeForm: "investigating" }, undefined, undefined, ctx);
			expect(pi.thinkingLevel).toBe("high");
			expect(pi.setThinkingLevelCalls).toEqual(["high"]);

			await tool.execute("todo-3", { action: "update", id: 1, status: "completed" }, undefined, undefined, ctx);
			expect(pi.thinkingLevel).toBe("off");
			expect(pi.setThinkingLevelCalls).toEqual(["high", "off"]);
		} finally {
			if (previousEnv === undefined) delete process.env.PI_TOOLS_SUITE_TODO_THINKING;
			else process.env.PI_TOOLS_SUITE_TODO_THINKING = previousEnv;
			rmSync(ctx.cwd, { recursive: true, force: true });
		}
	});

	for (const action of ["create", "batch_create"] as const) test.serial(`captures and restores thinking for initially active ${action}`, async () => {
		const previousEnv = process.env.PI_TOOLS_SUITE_TODO_THINKING;
		process.env.PI_TOOLS_SUITE_TODO_THINKING = "1";
		const extension = (await import("../src/todo/index.js")).default;
		const pi = new FakePi();
		pi.thinkingLevel = "medium";
		const ctx = {
			cwd: mkdtempSync(join(tmpdir(), "todo-initial-thinking-")), hasUI: false,
			model: { reasoning: true, thinkingLevelMap: { xhigh: null, max: null } },
			sessionManager: { getBranch: () => [] }, isIdle: () => true, hasPendingMessages: () => false,
		};
		try {
			extension(pi as any);
			await pi.emit("session_start", {}, ctx);
			const tool = pi.tools.get("todo");
			const item = { subject: "Investigate", status: "in_progress", thinking: "high" };
			await tool.execute("create", action === "create" ? { action, ...item } : { action, items: [item] }, undefined, undefined, ctx);
			expect(pi.thinkingLevel).toBe("high");
			await tool.execute("complete", { action: "update", id: 1, status: "completed" }, undefined, undefined, ctx);
			expect(pi.thinkingLevel).toBe("medium");
		} finally {
			if (previousEnv === undefined) delete process.env.PI_TOOLS_SUITE_TODO_THINKING;
			else process.env.PI_TOOLS_SUITE_TODO_THINKING = previousEnv;
			rmSync(ctx.cwd, { recursive: true, force: true });
		}
	});

	test.serial("restores the baseline thinking only after the last active todo completes", async () => {
		const previousEnv = process.env.PI_TOOLS_SUITE_TODO_THINKING;
		process.env.PI_TOOLS_SUITE_TODO_THINKING = "1";
		const extension = (await import("../src/todo/index.js")).default;
		const pi = new FakePi();
		pi.thinkingLevel = "medium";
		const ctx = {
			cwd: mkdtempSync(join(tmpdir(), "todo-thinking-overlap-")),
			hasUI: false,
			model: { reasoning: true, thinkingLevelMap: {} },
			sessionManager: { getBranch: () => [] },
			isIdle: () => true,
			hasPendingMessages: () => false,
		};
		try {
			extension(pi as any);
			await pi.emit("session_start", {}, ctx);
			const tool = pi.tools.get("todo");

			await tool.execute("todo-1", { action: "batch_create", items: [
				{ subject: "Investigate", thinking: "high" },
				{ subject: "Document", thinking: "low" },
			] }, undefined, undefined, ctx);
			await tool.execute("todo-2", { action: "update", id: 1, status: "in_progress", activeForm: "investigating" }, undefined, undefined, ctx);
			await tool.execute("todo-3", { action: "update", id: 2, status: "in_progress", activeForm: "documenting" }, undefined, undefined, ctx);
			expect(pi.thinkingLevel).toBe("low");

			await tool.execute("todo-4", { action: "update", id: 1, status: "completed" }, undefined, undefined, ctx);
			expect(pi.thinkingLevel).toBe("low");

			await tool.execute("todo-5", { action: "update", id: 2, status: "completed" }, undefined, undefined, ctx);
			expect(pi.thinkingLevel).toBe("medium");
			expect(pi.setThinkingLevelCalls).toEqual(["high", "low", "medium"]);
		} finally {
			if (previousEnv === undefined) delete process.env.PI_TOOLS_SUITE_TODO_THINKING;
			else process.env.PI_TOOLS_SUITE_TODO_THINKING = previousEnv;
			rmSync(ctx.cwd, { recursive: true, force: true });
		}
	});

	test.serial("forces the default GLM-5.4 todo thinking override to max", async () => {
		const previousEnv = process.env.PI_TOOLS_SUITE_TODO_THINKING;
		process.env.PI_TOOLS_SUITE_TODO_THINKING = "1";
		const extension = (await import("../src/todo/index.js")).default;
		const { getTodos } = await import("../src/todo/todo.js");
		const pi = new FakePi();
		pi.thinkingLevel = "high";
		const ctx = {
			cwd: mkdtempSync(join(tmpdir(), "todo-thinking-glm54-")),
			hasUI: false,
			model: {
				provider: "zai",
				id: "glm-5.4",
				reasoning: true,
				thinkingLevelMap: { off: null, minimal: null, medium: null, xhigh: null, max: "max" },
			},
			sessionManager: { getBranch: () => [] },
			isIdle: () => true,
			hasPendingMessages: () => false,
		};
		try {
			extension(pi as any);
			await pi.emit("session_start", {}, ctx);
			const tool = pi.tools.get("todo");
			expect(tool.promptSnippet).toContain("Set per-item thinking: low|high|max");
			expect(tool.promptSnippet).not.toContain("off|minimal");
			const schemaText = JSON.stringify(tool.parameters);
			expect(schemaText).toContain('"low"');
			expect(schemaText).toContain('"high"');
			expect(schemaText).toContain('"max"');
			expect(schemaText).not.toContain('"minimal"');
			expect(schemaText).not.toContain('"medium"');

			await tool.execute("todo-1", { action: "create", subject: "Implement", thinking: "medium" }, undefined, undefined, ctx);
			expect(getTodos()[0]?.thinking).toBe("max");
			await tool.execute("todo-2", { action: "update", id: 1, status: "in_progress", activeForm: "implementing" }, undefined, undefined, ctx);
			expect(pi.thinkingLevel).toBe("max");
			expect(pi.setThinkingLevelCalls).toEqual(["max"]);

			await tool.execute("todo-3", { action: "update", id: 1, status: "completed" }, undefined, undefined, ctx);
			expect(pi.thinkingLevel).toBe("high");
			expect(pi.setThinkingLevelCalls).toEqual(["max", "high"]);

			await tool.execute("todo-4", { action: "create", subject: "Mechanical", thinking: "off" }, undefined, undefined, ctx);
			expect(getTodos()[0]?.thinking).toBe("max");
		} finally {
			if (previousEnv === undefined) delete process.env.PI_TOOLS_SUITE_TODO_THINKING;
			else process.env.PI_TOOLS_SUITE_TODO_THINKING = previousEnv;
			rmSync(ctx.cwd, { recursive: true, force: true });
		}
	});

	test.serial("prefers exact provider/model todo overrides over wildcard and bare-model matches", async () => {
		const previousEnv = process.env.PI_TOOLS_SUITE_TODO_THINKING;
		const previousConfigDir = process.env.PI_CONFIG_DIR;
		const configDir = mkdtempSync(join(tmpdir(), "todo-thinking-overrides-"));
		mkdirSync(configDir, { recursive: true });
		writeFileSync(join(configDir, "pi-tools-suite.jsonc"), JSON.stringify({
			todoThinking: true,
			todoThinkingOverrides: {
				"glm-*": { min: "low", max: "low" },
				"zai/*": { min: "high", max: "high" },
				"zai/glm-5.2": { min: "max", max: "max" },
			},
		}));
		process.env.PI_CONFIG_DIR = configDir;
		delete process.env.PI_TOOLS_SUITE_TODO_THINKING;
		const extension = (await import("../src/todo/index.js")).default;
		const { getTodos } = await import("../src/todo/todo.js");
		const pi = new FakePi();
		const ctx = {
			cwd: mkdtempSync(join(tmpdir(), "todo-thinking-model-")),
			hasUI: false,
			model: { provider: "zai", id: "glm-5.2", reasoning: true, thinkingLevelMap: { max: "max" } },
			sessionManager: { getBranch: () => [] },
			isIdle: () => true,
			hasPendingMessages: () => false,
		};
		try {
			extension(pi as any);
			await pi.emit("session_start", {}, ctx);
			const tool = pi.tools.get("todo");
			await tool.execute("todo-exact", { action: "create", subject: "Exact", thinking: "off" }, undefined, undefined, ctx);
			expect(getTodos()[0]?.thinking).toBe("max");

			await tool.execute("todo-clear", { action: "clear" }, undefined, undefined, ctx);
			const otherModel = { ...ctx.model, provider: "other" };
			await pi.emit("model_select", { model: otherModel }, { ...ctx, model: otherModel });
			await pi.tools.get("todo").execute("todo-bare", { action: "create", subject: "Bare", thinking: "off" }, undefined, undefined, { ...ctx, model: otherModel });
			expect(getTodos()[0]?.thinking).toBe("low");
		} finally {
			if (previousEnv === undefined) delete process.env.PI_TOOLS_SUITE_TODO_THINKING;
			else process.env.PI_TOOLS_SUITE_TODO_THINKING = previousEnv;
			if (previousConfigDir === undefined) delete process.env.PI_CONFIG_DIR;
			else process.env.PI_CONFIG_DIR = previousConfigDir;
			rmSync(configDir, { recursive: true, force: true });
			rmSync(ctx.cwd, { recursive: true, force: true });
		}
	});

	test.serial("clamps todo ranges on all mutations, omitted values, and model changes without clamping restore", async () => {
		const previousEnv = process.env.PI_TOOLS_SUITE_TODO_THINKING;
		const previousConfigDir = process.env.PI_CONFIG_DIR;
		const configDir = mkdtempSync(join(tmpdir(), "todo-thinking-ranges-"));
		writeFileSync(join(configDir, "pi-tools-suite.jsonc"), JSON.stringify({
			todoThinking: true,
			todoThinkingOverrides: { "test/opus": { min: "low", max: "medium" } },
		}));
		process.env.PI_CONFIG_DIR = configDir;
		delete process.env.PI_TOOLS_SUITE_TODO_THINKING;
		const extension = (await import("../src/todo/index.js")).default;
		const { getTodos } = await import("../src/todo/todo.js");
		const pi = new FakePi();
		pi.thinkingLevel = "high";
		const ctx = {
			cwd: mkdtempSync(join(tmpdir(), "todo-thinking-ranges-state-")), hasUI: false,
			model: { provider: "test", id: "opus", reasoning: true, thinkingLevelMap: {} },
			sessionManager: { getBranch: () => [] }, isIdle: () => true, hasPendingMessages: () => false,
		};
		try {
			extension(pi as any);
			await pi.emit("session_start", {}, ctx);
			let tool = pi.tools.get("todo");
			await tool.execute("range-1", { action: "create", subject: "Omitted" }, undefined, undefined, ctx);
			expect(getTodos()[0]?.thinking).toBe("medium");
			await tool.execute("range-2", { action: "batch_create", items: [
				{ subject: "Floor", thinking: "off" }, { subject: "Inside", thinking: "medium" }, { subject: "Ceiling", thinking: "high" },
			] }, undefined, undefined, ctx);
			expect(getTodos().map((task) => task.thinking)).toEqual(["medium", "low", "medium", "medium"]);
			await tool.execute("range-3", { action: "update", id: 2, status: "in_progress" }, undefined, undefined, ctx);
			expect(pi.thinkingLevel).toBe("low");
			await tool.execute("range-4", { action: "batch_update", items: [{ id: 2, thinking: "high" }] }, undefined, undefined, ctx);
			expect(pi.thinkingLevel).toBe("medium");
			await tool.execute("range-5", { action: "update", id: 2, status: "completed" }, undefined, undefined, ctx);
			expect(pi.thinkingLevel).toBe("high");
			const otherCtx = { ...ctx, model: { ...ctx.model, id: "unrestricted" } };
			await pi.emit("model_select", { model: otherCtx.model }, otherCtx);
			tool = pi.tools.get("todo");
			await tool.execute("range-6", { action: "update", id: 1, thinking: "high", status: "in_progress" }, undefined, undefined, otherCtx);
			expect(pi.thinkingLevel).toBe("high");
			await pi.emit("model_select", { model: ctx.model }, ctx);
			expect(pi.thinkingLevel).toBe("medium");
			// Selection limits active thinking without eagerly rewriting the saved plan.
			expect(getTodos()[0]?.thinking).toBe("high");
			tool = pi.tools.get("todo");
			await tool.execute("range-7", { action: "update", id: 1, description: "Keep stored choice within policy" }, undefined, undefined, ctx);
			expect(getTodos()[0]?.thinking).toBe("medium");
			await tool.execute("range-8", { action: "update", id: 1, status: "completed" }, undefined, undefined, ctx);
			expect(pi.thinkingLevel).toBe("high");
		} finally {
			if (previousEnv === undefined) delete process.env.PI_TOOLS_SUITE_TODO_THINKING;
			else process.env.PI_TOOLS_SUITE_TODO_THINKING = previousEnv;
			if (previousConfigDir === undefined) delete process.env.PI_CONFIG_DIR;
			else process.env.PI_CONFIG_DIR = previousConfigDir;
			rmSync(configDir, { recursive: true, force: true });
			rmSync(ctx.cwd, { recursive: true, force: true });
		}
	});

	test.serial("restores original thinking after off final todo completion and plan replacement", async () => {
		const previousEnv = process.env.PI_TOOLS_SUITE_TODO_THINKING;
		process.env.PI_TOOLS_SUITE_TODO_THINKING = "1";
		const extension = (await import("../src/todo/index.js")).default;
		const pi = new FakePi();
		pi.thinkingLevel = "high";
		const ctx = {
			cwd: mkdtempSync(join(tmpdir(), "todo-thinking-restore-")),
			hasUI: false,
			model: { reasoning: true, thinkingLevelMap: {} },
			sessionManager: { getBranch: () => [] },
			isIdle: () => true,
			hasPendingMessages: () => false,
		};
		try {
			extension(pi as any);
			await pi.emit("session_start", {}, ctx);
			const tool = pi.tools.get("todo");

			await tool.execute("todo-1", { action: "create", subject: "Сформулировать финальный отчет пользователю", thinking: "off" }, undefined, undefined, ctx);
			await tool.execute("todo-2", { action: "update", id: 1, status: "in_progress", activeForm: "формулируя отчет" }, undefined, undefined, ctx);
			expect(pi.thinkingLevel).toBe("off");

			await tool.execute("todo-3", { action: "update", id: 1, status: "completed" }, undefined, undefined, ctx);
			expect(pi.thinkingLevel).toBe("high");

			await tool.execute("todo-4", { action: "create", subject: "Another final report", thinking: "off" }, undefined, undefined, ctx);
			await tool.execute("todo-5", { action: "update", id: 1, status: "in_progress", activeForm: "reporting" }, undefined, undefined, ctx);
			expect(pi.thinkingLevel).toBe("off");

			await tool.execute("todo-6", { action: "batch_create", replace: true, items: [{ subject: "Fresh plan" }] }, undefined, undefined, ctx);
			expect(pi.thinkingLevel).toBe("high");
			expect(pi.setThinkingLevelCalls).toEqual(["off", "high", "off", "high"]);
		} finally {
			if (previousEnv === undefined) delete process.env.PI_TOOLS_SUITE_TODO_THINKING;
			else process.env.PI_TOOLS_SUITE_TODO_THINKING = previousEnv;
			rmSync(ctx.cwd, { recursive: true, force: true });
		}
	});

	test.serial("restores original thinking from persisted task metadata when the in-memory map is gone", async () => {
		const previousEnv = process.env.PI_TOOLS_SUITE_TODO_THINKING;
		process.env.PI_TOOLS_SUITE_TODO_THINKING = "1";
		const extension = (await import("../src/todo/index.js")).default;
		const { getTodos } = await import("../src/todo/todo.js");
		const pi = new FakePi();
		pi.thinkingLevel = "off";
		const snapshot = {
			action: "update",
			params: {},
			tasks: [{
				id: 1,
				subject: "Report results to user",
				status: "in_progress",
				activeForm: "reporting results",
				thinking: "off",
				metadata: { __piTodoRestoreThinking: "high" },
			}],
			nextId: 2,
		};
		const ctx = {
			cwd: mkdtempSync(join(tmpdir(), "todo-thinking-resume-")),
			hasUI: false,
			model: { reasoning: true, thinkingLevelMap: {} },
			sessionManager: { getBranch: () => [{ type: "message", message: { role: "toolResult", toolName: "todo", details: snapshot } }] },
			isIdle: () => true,
			hasPendingMessages: () => false,
		};
		try {
			extension(pi as any);
			await pi.emit("session_start", {}, ctx);
			await pi.tools.get("todo").execute("todo-complete", { action: "update", id: 1, status: "completed" }, undefined, undefined, ctx);

			expect(getTodos()).toEqual([]);
			expect(pi.thinkingLevel).toBe("high");
			expect(pi.setThinkingLevelCalls).toEqual(["high"]);
		} finally {
			if (previousEnv === undefined) delete process.env.PI_TOOLS_SUITE_TODO_THINKING;
			else process.env.PI_TOOLS_SUITE_TODO_THINKING = previousEnv;
			rmSync(ctx.cwd, { recursive: true, force: true });
		}
	});

	test.serial("suppresses the agent_end auto-nudge caused by an internal todo thinking switch", async () => {
		const previousEnv = process.env.PI_TOOLS_SUITE_TODO_THINKING;
		process.env.PI_TOOLS_SUITE_TODO_THINKING = "1";
		const extension = (await import("../src/todo/index.js")).default;
		const pi = new FakePi();
		const ctx = {
			cwd: mkdtempSync(join(tmpdir(), "todo-thinking-nudge-")),
			hasUI: true,
			model: { reasoning: true, thinkingLevelMap: {} },
			sessionManager: { getBranch: () => [] },
			isIdle: () => true,
			hasPendingMessages: () => false,
		};
		const originalSetTimeout = globalThis.setTimeout;
		const originalClearTimeout = globalThis.clearTimeout;
		globalThis.setTimeout = ((callback: TimerHandler) => {
			if (typeof callback === "function") callback();
			return 1 as any;
		}) as any;
		globalThis.clearTimeout = (() => {}) as any;
		try {
			extension(pi as any);
			await pi.emit("session_start", {}, ctx);
			const tool = pi.tools.get("todo");

			await tool.execute("todo-1", { action: "create", subject: "Investigate", thinking: "high" }, undefined, undefined, ctx);
			await tool.execute("todo-2", { action: "update", id: 1, status: "in_progress", activeForm: "investigating" }, undefined, undefined, ctx);

			expect(pi.setThinkingLevelCalls).toEqual(["high"]);
			await pi.emit("agent_start", {}, ctx);
			await pi.emit("agent_end", {}, ctx);
			await pi.emit("agent_settled", {}, ctx);
			expect(pi.sentMessages).toHaveLength(0);

			await emitSuccessfulSettledRun(pi, ctx);
			expect(pi.sentMessages).toHaveLength(1);
			expect(pi.sentMessages[0]).toContain("#1 [in_progress] Investigate — investigating");
		} finally {
			globalThis.setTimeout = originalSetTimeout;
			globalThis.clearTimeout = originalClearTimeout;
			if (previousEnv === undefined) delete process.env.PI_TOOLS_SUITE_TODO_THINKING;
			else process.env.PI_TOOLS_SUITE_TODO_THINKING = previousEnv;
			rmSync(ctx.cwd, { recursive: true, force: true });
		}
	});

	test.serial("optimistically completes the current in-progress todo on agent_end when it was started this turn", async () => {
		const previousEnv = process.env.PI_TOOLS_SUITE_TODO_THINKING;
		process.env.PI_TOOLS_SUITE_TODO_THINKING = "1";
		const extension = (await import("../src/todo/index.js")).default;
		const { getTodos } = await import("../src/todo/todo.js");
		const pi = new FakePi();
		const ctx = {
			cwd: mkdtempSync(join(tmpdir(), "todo-final-report-")),
			hasUI: false,
			model: { reasoning: true, thinkingLevelMap: {} },
			sessionManager: { getBranch: () => [] },
			isIdle: () => true,
			hasPendingMessages: () => false,
		};
		const originalSetTimeout = globalThis.setTimeout;
		const originalClearTimeout = globalThis.clearTimeout;
		globalThis.setTimeout = ((callback: TimerHandler) => {
			if (typeof callback === "function") callback();
			return 1 as any;
		}) as any;
		globalThis.clearTimeout = (() => {}) as any;
		try {
			extension(pi as any);
			await pi.emit("session_start", {}, ctx);
			const tool = pi.tools.get("todo");

			await pi.emit("agent_start", {}, ctx);

			await tool.execute("todo-1", { action: "create", subject: "Report results to user", thinking: "high" }, undefined, undefined, ctx);
			await tool.execute("todo-2", { action: "update", id: 1, status: "in_progress", activeForm: "reporting results" }, undefined, undefined, ctx);
			expect(pi.setThinkingLevelCalls).toEqual(["high"]);

			await pi.emit("agent_end", { messages: [{ role: "assistant", stopReason: "stop", content: [{ type: "text", text: "Done. Changed files: x. Verification: y." }] }] }, ctx);

			expect(getTodos()).toEqual([]);
			expect(pi.thinkingLevel).toBe("off");
			expect(pi.setThinkingLevelCalls).toEqual(["high", "off"]);
			expect(pi.sentMessages).toHaveLength(0);
		} finally {
			globalThis.setTimeout = originalSetTimeout;
			globalThis.clearTimeout = originalClearTimeout;
			if (previousEnv === undefined) delete process.env.PI_TOOLS_SUITE_TODO_THINKING;
			else process.env.PI_TOOLS_SUITE_TODO_THINKING = previousEnv;
			rmSync(ctx.cwd, { recursive: true, force: true });
		}
	});

	test.serial("optimistically completes the current in-progress todo on assistant message_end before agent_end", async () => {
		const previousEnv = process.env.PI_TOOLS_SUITE_TODO_THINKING;
		process.env.PI_TOOLS_SUITE_TODO_THINKING = "1";
		const extension = (await import("../src/todo/index.js")).default;
		const { getTodos } = await import("../src/todo/todo.js");
		const { replayFromBranch } = await import("../src/todo/state/replay.js");
		const pi = new FakePi();
		const ctx = {
			cwd: mkdtempSync(join(tmpdir(), "todo-message-end-recovery-")),
			hasUI: false,
			model: { reasoning: true, thinkingLevelMap: {} },
			sessionManager: { getBranch: () => [] },
			isIdle: () => true,
			hasPendingMessages: () => false,
		};
		try {
			extension(pi as any);
			await pi.emit("session_start", {}, ctx);
			const tool = pi.tools.get("todo");

			await pi.emit("agent_start", {}, ctx);
			await tool.execute("todo-1", { action: "create", subject: "Ship fix", thinking: "high" }, undefined, undefined, ctx);
			await tool.execute("todo-2", { action: "update", id: 1, status: "in_progress", activeForm: "shipping fix" }, undefined, undefined, ctx);

			expect(pi.setThinkingLevelCalls).toEqual(["high"]);

			await pi.emit(
				"message_end",
				{ message: { role: "assistant", stopReason: "stop", content: [{ type: "text", text: "Done." }] } },
				ctx,
			);

			expect(getTodos()).toEqual([]);
			expect(pi.customEntries).toHaveLength(1);
			expect(pi.customEntries[0]).toEqual({
				customType: "pi-tools-suite:todo-state",
				data: {
					action: "update",
					params: { action: "update", id: 1, status: "completed" },
					tasks: [],
					nextId: 1,
				},
			});
			const priorInProgress = {
				type: "message",
				message: {
					role: "toolResult",
					toolName: "todo",
					details: {
						tasks: [{ id: 1, subject: "Ship fix", status: "in_progress", activeForm: "shipping fix", thinking: "high" }],
						nextId: 2,
					},
				},
			};
			expect(
				replayFromBranch({
					sessionManager: {
						getBranch: () => [priorInProgress, { type: "custom", ...pi.customEntries[0] }],
					},
				}),
			).toEqual({ tasks: [], nextId: 1 });
			expect(pi.thinkingLevel).toBe("off");
			expect(pi.setThinkingLevelCalls).toEqual(["high", "off"]);
			await pi.emit("agent_end", {}, ctx);
			expect(pi.sentMessages).toHaveLength(0);
		} finally {
			if (previousEnv === undefined) delete process.env.PI_TOOLS_SUITE_TODO_THINKING;
			else process.env.PI_TOOLS_SUITE_TODO_THINKING = previousEnv;
			rmSync(ctx.cwd, { recursive: true, force: true });
		}
	});

	test.serial("optimistically completes the current in-progress todo when the final assistant content is a plain string", async () => {
		const previousEnv = process.env.PI_TOOLS_SUITE_TODO_THINKING;
		process.env.PI_TOOLS_SUITE_TODO_THINKING = "1";
		const extension = (await import("../src/todo/index.js")).default;
		const { getTodos } = await import("../src/todo/todo.js");
		const pi = new FakePi();
		const ctx = {
			cwd: mkdtempSync(join(tmpdir(), "todo-string-final-report-")),
			hasUI: false,
			model: { reasoning: true, thinkingLevelMap: {} },
			sessionManager: { getBranch: () => [] },
			isIdle: () => true,
			hasPendingMessages: () => false,
		};
		try {
			extension(pi as any);
			await pi.emit("session_start", {}, ctx);
			const tool = pi.tools.get("todo");

			await pi.emit("agent_start", {}, ctx);
			await tool.execute("todo-1", { action: "create", subject: "Report results to user", thinking: "high" }, undefined, undefined, ctx);
			await tool.execute("todo-2", { action: "update", id: 1, status: "in_progress", activeForm: "reporting results" }, undefined, undefined, ctx);

			await pi.emit(
				"agent_end",
				{ messages: [{ role: "assistant", stopReason: "stop", content: "Done. Changed files: x. Verification: y." }] },
				ctx,
			);

			expect(getTodos()).toEqual([]);
			expect(pi.thinkingLevel).toBe("off");
			expect(pi.setThinkingLevelCalls).toEqual(["high", "off"]);
			expect(pi.sentMessages).toHaveLength(0);
		} finally {
			if (previousEnv === undefined) delete process.env.PI_TOOLS_SUITE_TODO_THINKING;
			else process.env.PI_TOOLS_SUITE_TODO_THINKING = previousEnv;
			rmSync(ctx.cwd, { recursive: true, force: true });
		}
	});

	test.serial("does not auto-complete or auto-nudge on tool-use assistant turns", async () => {
		const previousEnv = process.env.PI_TOOLS_SUITE_TODO_THINKING;
		process.env.PI_TOOLS_SUITE_TODO_THINKING = "1";
		const extension = (await import("../src/todo/index.js")).default;
		const { getTodos } = await import("../src/todo/todo.js");
		const pi = new FakePi();
		const ctx = {
			cwd: mkdtempSync(join(tmpdir(), "todo-tool-use-")),
			hasUI: false,
			model: { reasoning: true, thinkingLevelMap: {} },
			sessionManager: { getBranch: () => [] },
			isIdle: () => true,
			hasPendingMessages: () => false,
		};
		const originalSetTimeout = globalThis.setTimeout;
		const originalClearTimeout = globalThis.clearTimeout;
		globalThis.setTimeout = ((callback: TimerHandler) => {
			if (typeof callback === "function") callback();
			return 1 as any;
		}) as any;
		globalThis.clearTimeout = (() => {}) as any;
		try {
			extension(pi as any);
			await pi.emit("session_start", {}, ctx);
			const tool = pi.tools.get("todo");

			await pi.emit("agent_start", {}, ctx);
			await tool.execute("todo-1", { action: "create", subject: "Report results to user", thinking: "off" }, undefined, undefined, ctx);
			await tool.execute("todo-2", { action: "update", id: 1, status: "in_progress", activeForm: "reporting results" }, undefined, undefined, ctx);

			await pi.emit("agent_end", { messages: [{ role: "assistant", stopReason: "toolUse", content: [{ type: "toolCall", id: "call-1", name: "read", arguments: {} }] }] }, ctx);
			await pi.emit("agent_settled", {}, ctx);

			expect(getTodos()).toMatchObject([{ id: 1, status: "in_progress", subject: "Report results to user", thinking: "off" }]);
			expect(pi.thinkingLevel).toBe("off");
			expect(pi.sentMessages).toHaveLength(0);
		} finally {
			globalThis.setTimeout = originalSetTimeout;
			globalThis.clearTimeout = originalClearTimeout;
			if (previousEnv === undefined) delete process.env.PI_TOOLS_SUITE_TODO_THINKING;
			else process.env.PI_TOOLS_SUITE_TODO_THINKING = previousEnv;
			rmSync(ctx.cwd, { recursive: true, force: true });
		}
	});

	test.serial("does not auto-nudge after a terminal provider error", async () => {
		const extension = (await import("../src/todo/index.js")).default;
		const pi = new FakePi();
		const ctx = {
			cwd: mkdtempSync(join(tmpdir(), "todo-provider-error-")),
			hasUI: false,
			sessionManager: { getBranch: () => [] },
			isIdle: () => true,
			hasPendingMessages: () => false,
		};
		const originalSetTimeout = globalThis.setTimeout;
		const originalClearTimeout = globalThis.clearTimeout;
		globalThis.setTimeout = ((callback: TimerHandler) => {
			if (typeof callback === "function") callback();
			return 1 as any;
		}) as any;
		globalThis.clearTimeout = (() => {}) as any;
		try {
			extension(pi as any);
			await pi.emit("session_start", {}, ctx);
			await pi.tools.get("todo").execute("todo-1", { action: "create", subject: "Continue after recovery" }, undefined, undefined, ctx);

			await pi.emit(
				"agent_end",
				{ messages: [{ role: "assistant", stopReason: "error", content: [], errorMessage: "Unknown parameter: input[163].content" }] },
				ctx,
			);
			await pi.emit("agent_settled", {}, ctx);

			expect(pi.sentMessages).toHaveLength(0);
		} finally {
			globalThis.setTimeout = originalSetTimeout;
			globalThis.clearTimeout = originalClearTimeout;
			rmSync(ctx.cwd, { recursive: true, force: true });
		}
	});

	test.serial("does not auto-complete an in-progress todo that was already active before this turn", async () => {
		const extension = (await import("../src/todo/index.js")).default;
		const { getTodos } = await import("../src/todo/todo.js");
		const pi = new FakePi();
		const ctx = {
			cwd: mkdtempSync(join(tmpdir(), "todo-non-report-")),
			hasUI: true,
			sessionManager: { getBranch: () => [] },
			isIdle: () => true,
			hasPendingMessages: () => false,
		};
		const originalSetTimeout = globalThis.setTimeout;
		const originalClearTimeout = globalThis.clearTimeout;
		globalThis.setTimeout = ((callback: TimerHandler) => {
			if (typeof callback === "function") callback();
			return 1 as any;
		}) as any;
		globalThis.clearTimeout = (() => {}) as any;
		try {
			extension(pi as any);
			await pi.emit("session_start", {}, ctx);
			const tool = pi.tools.get("todo");

			await tool.execute("todo-1", { action: "create", subject: "Keep debugging" }, undefined, undefined, ctx);
			await tool.execute("todo-2", { action: "update", id: 1, status: "in_progress", activeForm: "debugging" }, undefined, undefined, ctx);
			await pi.emit("agent_start", {}, ctx);

			await pi.emit("agent_end", { messages: [{ role: "assistant", stopReason: "stop", content: [{ type: "text", text: "I still need to investigate further." }] }] }, ctx);
			await pi.emit("agent_settled", {}, ctx);

			expect(getTodos()).toMatchObject([{ id: 1, status: "in_progress", subject: "Keep debugging" }]);
			expect(pi.sentMessages).toHaveLength(1);
			expect(pi.sentMessages[0]).toContain("#1 [in_progress] Keep debugging — debugging");
		} finally {
			globalThis.setTimeout = originalSetTimeout;
			globalThis.clearTimeout = originalClearTimeout;
			rmSync(ctx.cwd, { recursive: true, force: true });
		}
	});

	test.serial("loads persisted plans on startup, prompts for scope, and suppresses duplicate auto-nudge", async () => {
		const extension = (await import("../src/todo/index.js")).default;
		const { savePersistedPlan } = await import("../src/todo/state/persistence.js");
		const cwd = mkdtempSync(join(tmpdir(), "todo-startup-"));
		const pi = new FakePi();
		const ctx = {
			cwd,
			hasUI: true,
			ui: {},
			sessionManager: { getBranch: () => [] },
			isIdle: () => true,
			hasPendingMessages: () => false,
		};
		const originalSetTimeout = globalThis.setTimeout;
		const originalClearTimeout = globalThis.clearTimeout;
		globalThis.setTimeout = ((callback: TimerHandler) => {
			if (typeof callback === "function") callback();
			return 1 as any;
		}) as any;
		globalThis.clearTimeout = (() => {}) as any;
		try {
			savePersistedPlan(cwd, {
				nextId: 3,
				tasks: [
					{ id: 1, subject: "Continue now", status: "pending" },
					{ id: 2, subject: "Later", status: "deferred" },
				],
			});
			extension(pi as any);
			await pi.emit("session_start", {}, ctx);
			expect(pi.sentMessages).toHaveLength(1);
			expect(pi.sentMessages[0]).toContain("Persisted todo plan loaded");
			expect(pi.sentMessages[0]).toContain("set out-of-scope active tasks to deferred with one todo batch_update");
			expect(pi.sentMessages[0]).not.toContain("run /todos scope");
			expect(pi.sentMessages[0]).toContain("synchronize the loaded plan");
			expect(pi.sentMessages[0]).toContain("#2 [deferred] Later");

			await emitSuccessfulSettledRun(pi, ctx);
			expect(pi.sentMessages).toHaveLength(1);
		} finally {
			globalThis.setTimeout = originalSetTimeout;
			globalThis.clearTimeout = originalClearTimeout;
			rmSync(cwd, { recursive: true, force: true });
		}
	});

	test.serial("auto-nudges unfinished tasks once per signature and resets after branch replay", async () => {
		const extension = (await import("../src/todo/index.js")).default;
		const pi = new FakePi();
		const snapshot = { action: "create", params: {}, tasks: [{ id: 1, subject: "Unfinished", status: "pending" }, { id: 2, subject: "Later", status: "deferred" }], nextId: 3 };
		const ctx = {
			hasUI: true,
			sessionManager: { getBranch: () => [{ type: "message", message: { role: "toolResult", toolName: "todo", details: snapshot } }] },
			isIdle: () => true,
			hasPendingMessages: () => false,
		};
		const originalSetTimeout = globalThis.setTimeout;
		const originalClearTimeout = globalThis.clearTimeout;
		globalThis.setTimeout = ((callback: TimerHandler) => {
			if (typeof callback === "function") callback();
			return 1 as any;
		}) as any;
		globalThis.clearTimeout = (() => {}) as any;
		try {
			extension(pi as any);
			await pi.emit("session_start", {}, ctx);
			await emitSuccessfulSettledRun(pi, ctx);
			expect(pi.sentMessages).toHaveLength(1);
			expect(pi.sentMessages[0]).toContain("#1 [pending] Unfinished");
			expect(pi.sentMessages[0]).toContain("synchronize todos first");
			expect(pi.sentMessages[0]).not.toContain("Later");

			await emitSuccessfulSettledRun(pi, ctx);
			expect(pi.sentMessages).toHaveLength(1);

			await pi.emit("session_start", {}, ctx);
			await emitSuccessfulSettledRun(pi, ctx);
			expect(pi.sentMessages).toHaveLength(2);
		} finally {
			globalThis.setTimeout = originalSetTimeout;
			globalThis.clearTimeout = originalClearTimeout;
		}
	});

	test.serial("schedules the first unfinished-todo nudge after agent_settled for older lingering work", async () => {
		const extension = (await import("../src/todo/index.js")).default;
		const pi = new FakePi();
		const snapshot = { action: "create", params: {}, tasks: [{ id: 1, subject: "Finalize reply", status: "in_progress", activeForm: "reporting" }], nextId: 2 };
		const ctx = {
			hasUI: true,
			sessionManager: { getBranch: () => [{ type: "message", message: { role: "toolResult", toolName: "todo", details: snapshot } }] },
			isIdle: () => true,
			hasPendingMessages: () => false,
		};
		const originalSetTimeout = globalThis.setTimeout;
		const originalClearTimeout = globalThis.clearTimeout;
		const delays: number[] = [];
		globalThis.setTimeout = ((callback: TimerHandler, delay?: number) => {
			delays.push(Number(delay ?? 0));
			if (typeof callback === "function") callback();
			return 1 as any;
		}) as any;
		globalThis.clearTimeout = (() => {}) as any;
		try {
			extension(pi as any);
			await pi.emit("session_start", {}, ctx);
			await pi.emit("agent_start", {}, ctx);
			await pi.emit("agent_end", { messages: successfulAssistantMessages }, ctx);
			expect(delays).toHaveLength(0);
			expect(pi.sentMessages).toHaveLength(0);
			await pi.emit("agent_settled", {}, ctx);

			expect(delays[0]).toBe(0);
			expect(pi.sentMessages).toHaveLength(1);
			expect(pi.sentMessages[0]).toContain("#1 [in_progress] Finalize reply — reporting");
		} finally {
			globalThis.setTimeout = originalSetTimeout;
			globalThis.clearTimeout = originalClearTimeout;
		}
	});

	test.serial("does not auto-nudge in print/JSON mode (no UI), so single-shot runs can exit", async () => {
		const extension = (await import("../src/todo/index.js")).default;
		const pi = new FakePi();
		const snapshot = { action: "create", params: {}, tasks: [{ id: 1, subject: "Finalize reply", status: "in_progress" }], nextId: 2 };
		const ctx = {
			hasUI: false,
			sessionManager: { getBranch: () => [{ type: "message", message: { role: "toolResult", toolName: "todo", details: snapshot } }] },
			isIdle: () => true,
			hasPendingMessages: () => false,
		};
		extension(pi as any);
		await pi.emit("session_start", {}, ctx);
		await pi.emit("agent_start", {}, ctx);
		await pi.emit("agent_end", { messages: successfulAssistantMessages }, ctx);
		await pi.emit("agent_settled", {}, ctx);
		await new Promise((resolve) => setTimeout(resolve, 20));
		expect(pi.sentMessages).toHaveLength(0);
	});

	test.serial("does not queue a pre-final todo reconciliation follow-up after todo mutations", async () => {
		const extension = (await import("../src/todo/index.js")).default;
		const pi = new FakePi();
		const ctx = { cwd: mkdtempSync(join(tmpdir(), "todo-final-guard-")) };
		try {
			extension(pi as any);
			await pi.emit("agent_start", {}, ctx);
			await pi.tools.get("todo").execute("todo-1", { action: "create", subject: "Finish guard" }, undefined, undefined, ctx);
			await pi.emit("message_end", { message: { role: "assistant", stopReason: "stop", content: [{ type: "text", text: "Done" }] } }, ctx);

			expect(pi.sentMessages).toHaveLength(0);
		} finally {
			rmSync(ctx.cwd, { recursive: true, force: true });
		}
	});

	test.serial("auto-nudge ignores active tasks whose blockers are incomplete", async () => {
		const extension = (await import("../src/todo/index.js")).default;
		const pi = new FakePi();
		let snapshot = {
			action: "create",
			params: {},
			tasks: [
				{ id: 1, subject: "Finish prerequisite", status: "pending" },
				{ id: 2, subject: "Blocked follow-up", status: "pending", blockedBy: [1] },
			],
			nextId: 3,
		};
		const ctx = {
			hasUI: true,
			sessionManager: { getBranch: () => [{ type: "message", message: { role: "toolResult", toolName: "todo", details: snapshot } }] },
			isIdle: () => true,
			hasPendingMessages: () => false,
		};
		const originalSetTimeout = globalThis.setTimeout;
		const originalClearTimeout = globalThis.clearTimeout;
		globalThis.setTimeout = ((callback: TimerHandler) => {
			if (typeof callback === "function") callback();
			return 1 as any;
		}) as any;
		globalThis.clearTimeout = (() => {}) as any;
		try {
			extension(pi as any);
			await pi.emit("session_start", {}, ctx);
			await emitSuccessfulSettledRun(pi, ctx);
			expect(pi.sentMessages).toHaveLength(1);
			expect(pi.sentMessages[0]).toContain("#1 [pending] Finish prerequisite");
			expect(pi.sentMessages[0]).not.toContain("Blocked follow-up");

			snapshot = {
				action: "update",
				params: {},
				tasks: [
					{ id: 1, subject: "Finish prerequisite", status: "completed" },
					{ id: 2, subject: "Blocked follow-up", status: "pending", blockedBy: [1] },
				],
				nextId: 3,
			};
			await pi.emit("session_start", {}, ctx);
			await emitSuccessfulSettledRun(pi, ctx);
			expect(pi.sentMessages).toHaveLength(2);
			expect(pi.sentMessages[1]).toContain("#2 [pending] Blocked follow-up");
		} finally {
			globalThis.setTimeout = originalSetTimeout;
			globalThis.clearTimeout = originalClearTimeout;
		}
	});

	test.serial("defers auto-nudge while ask_user is pending", async () => {
		const extension = (await import("../src/todo/index.js")).default;
		const pi = new FakePi();
		const snapshot = { action: "create", params: {}, tasks: [{ id: 1, subject: "Need answer", status: "in_progress", activeForm: "waiting" }], nextId: 2 };
		const ctx = {
			hasUI: true,
			sessionManager: { getBranch: () => [{ type: "message", message: { role: "toolResult", toolName: "todo", details: snapshot } }] },
			isIdle: () => true,
			hasPendingMessages: () => false,
		};
		const originalSetTimeout = globalThis.setTimeout;
		const originalClearTimeout = globalThis.clearTimeout;
		globalThis.setTimeout = ((callback: TimerHandler) => {
			if (typeof callback === "function") callback();
			return 1 as any;
		}) as any;
		globalThis.clearTimeout = (() => {}) as any;
		try {
			extension(pi as any);
			await pi.emit("session_start", {}, ctx);
			await pi.emit("agent_start", {}, ctx);
			await pi.emit("tool_execution_start", { toolName: "ask_user", toolCallId: "ask-1" }, ctx);
			await pi.emit("agent_end", { messages: successfulAssistantMessages }, ctx);
			await pi.emit("agent_settled", {}, ctx);
			expect(pi.sentMessages).toHaveLength(0);

			await pi.emit("tool_execution_end", { toolName: "ask_user", toolCallId: "ask-1", isError: false }, ctx);
			await emitSuccessfulSettledRun(pi, ctx);
			expect(pi.sentMessages).toHaveLength(1);
			expect(pi.sentMessages[0]).toContain("#1 [in_progress] Need answer — waiting");
		} finally {
			globalThis.setTimeout = originalSetTimeout;
			globalThis.clearTimeout = originalClearTimeout;
		}
	});

	test.serial("does not auto-nudge past a pix-actions checklist that ends the turn", async () => {
		const extension = (await import("../src/todo/index.js")).default;
		const pi = new FakePi();
		const snapshot = { action: "create", params: {}, tasks: [{ id: 1, subject: "Live run", status: "pending" }], nextId: 2 };
		const ctx = {
			hasUI: true,
			sessionManager: { getBranch: () => [{ type: "message", message: { role: "toolResult", toolName: "todo", details: snapshot } }] },
			isIdle: () => true,
			hasPendingMessages: () => false,
		};
		const originalSetTimeout = globalThis.setTimeout;
		const originalClearTimeout = globalThis.clearTimeout;
		globalThis.setTimeout = ((callback: TimerHandler) => {
			if (typeof callback === "function") callback();
			return 1 as any;
		}) as any;
		globalThis.clearTimeout = (() => {}) as any;
		try {
			extension(pi as any);
			await pi.emit("session_start", {}, ctx);
			await pi.emit("agent_start", {}, ctx);
			const offer = "Done.\n```pix-actions Next\n- [x] Export the rig\n- [ ] Live run\n```";
			await pi.emit("agent_end", { messages: [{ role: "assistant", stopReason: "stop", content: [{ type: "text", text: offer }] }] }, ctx);
			await pi.emit("agent_settled", {}, ctx);
			expect(pi.sentMessages).toHaveLength(0);

			// A later ordinary reply without a checklist nudges again.
			await emitSuccessfulSettledRun(pi, ctx);
			expect(pi.sentMessages).toHaveLength(1);
		} finally {
			globalThis.setTimeout = originalSetTimeout;
			globalThis.clearTimeout = originalClearTimeout;
		}
	});

	test("detects only a closed pix-actions fence in the final assistant reply", async () => {
		const { endsWithChoiceActions } = await import("../src/todo/index.js");
		const offer = (text: string) => [{ role: "assistant", content: [{ type: "text", text }] }];
		expect(endsWithChoiceActions(offer("```pix-actions Go\n- [x] A\n```"))).toBe(true);
		expect(endsWithChoiceActions(offer("~~~~pix-actions\n- [ ] A\n~~~~"))).toBe(true);
		expect(endsWithChoiceActions(offer("```pix-actions Go\n- [x] A"))).toBe(false);
		expect(endsWithChoiceActions(offer("```md\n- [x] A\n```"))).toBe(false);
		expect(endsWithChoiceActions([...offer("```pix-actions\n- [x] A\n```"), { role: "toolResult", content: "x" }, ...offer("plain")])).toBe(false);
	});
});
