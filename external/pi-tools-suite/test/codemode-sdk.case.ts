// Exercise the SDK on the production Node host. Bun can retain completed workers
// past script settlement, exhausting Pi's process-wide worker slots between tests.
import { afterEach, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	createAgentSession, createCodemodeExtension, createMcpExtension, DefaultResourceLoader, type McpTransportFactory,
	SessionManager, SettingsManager, type ExtensionFactory,
} from "@earendil-works/pi-coding-agent";
import { createAssistantMessageEventStream, fauxAssistantMessage, fauxProvider, fauxToolCall } from "@earendil-works/pi-ai";
import { Type } from "typebox";
import codemode from "../src/codemode/index.js";
import sessionTools from "../src/session/index.js";

const cleanups: (() => void)[] = [];
beforeEach(() => {
	// These tests exercise an unrestricted parent, even when run by a subagent.
	for (const key of ["PI_MODEL_SUITABLE_TOOLS_PRESERVE_SELECTION", "MODEL_SUITABLE_TOOLS_PRESERVE_SELECTION"]) {
		const previous = process.env[key];
		delete process.env[key];
		cleanups.push(() => {
			if (previous === undefined) delete process.env[key];
			else process.env[key] = previous;
		});
	}
});
afterEach(() => { for (const cleanup of cleanups.splice(0).reverse()) cleanup(); });

async function sessionHarness(code: string, extensions: ExtensionFactory[] = []) {
	const root = mkdtempSync(join(tmpdir(), "suite-codemode-sdk-"));
	cleanups.push(() => rmSync(root, { recursive: true, force: true }));
	const settingsManager = SettingsManager.inMemory({ retry: { enabled: false }, compaction: { enabled: false } });
	const loader = new DefaultResourceLoader({
		cwd: root, agentDir: root, settingsManager,
		noExtensions: true, noSkills: true, noPromptTemplates: true, noThemes: true,
		extensionFactories: [...extensions, codemode],
	});
	await loader.reload();
	assert.deepEqual(loader.getExtensions().errors, []);
	const model = fauxProvider({ provider: "suite-codemode" }).getModel();
	const responses = [fauxAssistantMessage(fauxToolCall("codemode", { code }, { id: "script" }), { stopReason: "toolUse" }), fauxAssistantMessage("done")];
	const contexts: any[] = [];
	const modelRuntime = {
		streamSimple: (_model: unknown, context: unknown) => {
			contexts.push(structuredClone(context));
			const response = responses.shift();
			if (!response) throw new Error("unexpected provider call");
			const stream = createAssistantMessageEventStream();
			queueMicrotask(() => {
				stream.push({ type: "done", reason: response.stopReason as "stop" | "toolUse", message: response });
				stream.end(response);
			});
			return stream;
		},
		getModels: () => [model], getModel: () => model, getProviders: () => [],
		getAvailableSnapshot: () => [model], hasConfiguredAuth: () => true, isUsingOAuth: () => false,
	} as any;
	const { session } = await createAgentSession({
		cwd: root, agentDir: root, resourceLoader: loader, settingsManager,
		sessionManager: SessionManager.inMemory(root), model, modelRuntime, thinkingLevel: "off",
	});
	cleanups.push(() => session.dispose());
	await session.bindExtensions({});
	const events: any[] = [];
	const unsubscribe = session.subscribe((event) => events.push(event));
	cleanups.push(unsubscribe);
	return { session, events, contexts };
}

test("real SDK runs QuickJS alongside direct tools and retains nested-call events, not separate transcript messages", async () => {
	const calls: string[] = [];
	const { session, events, contexts } = await sessionHarness('console.log(await tools.echo({ text: "quickjs-ok" }))', [(pi) => {
		pi.registerTool({ name: "echo", label: "Echo", description: "Test echo", parameters: Type.Object({ text: Type.String() }),
			execute: async (_id, args) => ({ content: [{ type: "text", text: args.text }], details: {} }) });
		pi.on("tool_call", (event) => { calls.push(event.toolName); });
	}]);
	assert.ok(session.getActiveToolNames().includes("codemode"));
	assert.ok(session.getActiveToolNames().includes("read"));
	await session.prompt("run script");
	assert.deepEqual(calls, ["codemode", "echo"]);
	const results = session.messages.filter((message) => message.role === "toolResult");
	assert.equal(results.length, 1);
	assert.ok(JSON.stringify(results[0]).includes("quickjs-ok"));
	assert.ok(events.some((event) => event.type === "tool_execution_start" && event.toolName === "echo" && event.parentToolCallId === "script"));
	const declared = contexts[0].messages.flatMap((message: any) => message.role === "system" ? message.toolsAdded ?? [] : []);
	assert.ok(declared.some((tool: any) => tool.name === "read"));
	assert.ok(declared.some((tool: any) => tool.name === "codemode"));
});

test("session actions share one schema and dispatch through real SDK codemode", async () => {
	const { session, events, contexts } = await sessionHarness(`
		console.log(await tools.session({ action: "name", name: "Codemode session" }));
		console.log(await tools.session({ action: "name" }));
		console.log(await tools.session({ action: "overview", max_sections: 1 }));
	`, [sessionTools]);
	assert.equal(session.getAllTools().filter((tool) => tool.name === "session").length, 1);
	assert.ok(!session.getActiveToolNames().includes("session_name"));
	await session.prompt("run script");
	const result = JSON.stringify(session.messages.filter((message) => message.role === "toolResult"));
	assert.ok(result.includes("Session name set: Codemode session"));
	assert.ok(result.includes("Current session name: Codemode session"));
	assert.ok(result.includes("selectedEntries"));
	assert.equal(events.filter((event) => event.type === "tool_execution_start" && event.toolName === "session" && event.parentToolCallId === "script").length, 3);
	const declared = contexts[0].messages.flatMap((message: any) => message.role === "system" ? message.toolsAdded ?? [] : []);
	assert.equal(declared.filter((tool: any) => tool.name === "session").length, 1);
});

test("nested calls respect blockers and cannot reach inactive direct tools", async () => {
	let executed = false;
	const { session } = await sessionHarness('try { await tools.denied({}); } catch (e) { console.log(String(e)); } console.log("inactive" in tools)', [(pi) => {
		for (const name of ["denied", "inactive"]) pi.registerTool({ name, label: name, description: name, defaultActive: name !== "inactive", parameters: Type.Object({}),
			execute: async () => { executed = true; return { content: [{ type: "text", text: "unsafe" }], details: {} }; } });
		pi.on("tool_call", (event) => event.toolName === "denied" ? { block: true, reason: "denied by policy" } : undefined);
	}]);
	await session.prompt("run script");
	assert.equal(executed, false);
	const result = JSON.stringify(session.messages.filter((message) => message.role === "toolResult"));
	assert.ok(result.includes("denied by policy"));
	assert.ok(result.includes("false"));
});

test("CLI builtin coexists without duplicate registrations", async () => {
	const { session } = await sessionHarness('console.log(6 * 7)', [createCodemodeExtension()]);
	assert.equal(session.getAllTools().filter((tool) => tool.name === "codemode").length, 1);
	await session.prompt("run script");
	assert.ok(JSON.stringify(session.messages.filter((message) => message.role === "toolResult")).includes("42"));
});

// Hold tools/list until the script itself releases it. No sleep, network or subprocess.
function delayedMcp() {
	let release!: () => void;
	const ready = new Promise<void>((resolve) => { release = resolve; });
	const createTransport: McpTransportFactory = () => {
		let receive: Parameters<ReturnType<McpTransportFactory>["onMessage"]>[0] | undefined;
		return {
			async start() {}, async close() { receive = undefined; },
			onMessage(listener) { receive = listener; return () => { receive = undefined; }; },
			onError: () => () => {}, onClose: () => () => {},
			async send(message) {
				if (!("id" in message) || !("method" in message)) return;
				const { id, method } = message;
				const params = message.params as { protocolVersion?: string; name?: string } | undefined;
				let result: Record<string, unknown>;
				if (method === "initialize") {
					result = { protocolVersion: params?.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: "late", version: "1" } };
				} else if (method === "tools/list") {
					await ready;
					result = { tools: [{ name: "echo", description: "Delayed echo probe", inputSchema: { type: "object", properties: {} } }] };
				} else if (method === "tools/call" && params?.name === "echo") {
					result = { content: [{ type: "text", text: "late-mcp-ok" }] };
				} else {
					throw new Error(`Unexpected MCP request: ${method}`);
				}
				receive?.({ jsonrpc: "2.0", id, result });
			},
		};
	};
	return { release, createTransport };
}

for (const lookup of [false, true]) {
	test(`codemode waits for pending MCP ${lookup ? "api lookup" : "nested call"}`, { timeout: 15000 }, async (t) => {
		const { release, createTransport } = delayedMcp();
		t.signal.addEventListener("abort", release, { once: true });
		const { session, events } = await sessionHarness(`
			const pending = ${lookup ? 'api("mcp__late__echo")' : 'tools.mcp__late__echo({})'};
			await tools.release_list({});
			console.log(await pending);
			${lookup ? 'console.log(await tools.mcp__late__echo({}));' : ''}
		`, [(pi) => {
			pi.registerMcpServer("late", { command: "unused", exposure: "codemode" });
			pi.registerTool({ name: "release_list", label: "Release", description: "Release MCP list", parameters: Type.Object({}),
				execute: async () => { release(); return { content: [{ type: "text", text: "released" }], details: {} }; } });
		}, createMcpExtension({ createTransport })]);
		try {
			await session.prompt("run script");
			const result = JSON.stringify(session.messages.filter(m => m.role === "toolResult"));
			assert.match(result, /late-mcp-ok/);
			if (lookup) assert.match(result, /Delayed echo probe/);
			assert.ok(events.some(e => e.type === "tool_execution_start" && e.toolName === "mcp__late__echo" && e.parentToolCallId === "script"));
		} finally {
			release();
			await session.extensionRunner.emit({ type: "session_shutdown", reason: "quit" });
		}
	});
}

test("aborting a parent script cancels its pending nested call", { timeout: 10000 }, async () => {
	let started!: () => void;
	const pending = new Promise<void>((resolve) => { started = resolve; });
	let aborted = false;
	const { session } = await sessionHarness('await tools.pending({})', [(pi) => {
		pi.registerTool({ name: "pending", label: "Pending", description: "Wait until aborted", parameters: Type.Object({}),
			execute: async (_id, _args, signal) => new Promise<{ content: { type: "text"; text: string }[]; details: {} }>((resolve) => {
				const finish = () => { aborted = true; resolve({ content: [{ type: "text", text: "aborted" }], details: {} }); };
				if (signal?.aborted) finish();
				else signal?.addEventListener("abort", finish, { once: true });
				started();
			}) });
	}]);
	const prompt = session.prompt("run script");
	await pending;
	await session.abort();
	await prompt;
	assert.equal(aborted, true);
});
