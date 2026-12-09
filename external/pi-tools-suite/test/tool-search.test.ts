import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createAgentSession, DefaultResourceLoader, SessionManager, SettingsManager, type ExtensionFactory } from "@earendil-works/pi-coding-agent";
import { createAssistantMessageEventStream, fauxAssistantMessage, fauxProvider, fauxToolCall, getCurrentTools } from "@earendil-works/pi-ai";

import { loadPiToolsSuiteConfig } from "../src/config.js";
import { MODULES } from "../src/index.js";
import { onDemandToolExposure, toolSearchEnabled } from "../src/lib/tool-search-exposure.js";
import projectSearch from "../src/project-search/index.js";
import sessionTools from "../src/session/index.js";
import audioAnalyze from "../src/audio-analyze/index.js";
import toolSearch from "../src/tool-search/index.js";
import webSearch from "../src/web-search/index.js";
import { removeDirsWithRetry } from "./support/fs-retry.js";

const SELECTION_KEYS = ["PI_MODEL_SUITABLE_TOOLS_PRESERVE_SELECTION", "MODEL_SUITABLE_TOOLS_PRESERVE_SELECTION"];
const ON_DEMAND = ["session", "web_search", "web_fetch"];
const cleanups: (() => void | Promise<void>)[] = [];
afterEach(async () => { for (const cleanup of cleanups.splice(0).reverse()) await cleanup(); });

/** Isolated HOME and cwd, optionally with a project config enabling the module. */
function workspace(enabled?: boolean): string {
	const root = mkdtempSync(join(tmpdir(), "suite-tool-search-"));
	const saved = { home: process.env.HOME, cwd: process.cwd(), selection: SELECTION_KEYS.map((key) => process.env[key]) };
	process.env.HOME = root;
	for (const key of SELECTION_KEYS) delete process.env[key];
	if (enabled !== undefined) {
		mkdirSync(join(root, ".pi"));
		writeFileSync(join(root, ".pi", "pi-tools-suite.jsonc"), JSON.stringify({ modules: { "tool-search": enabled } }));
	}
	process.chdir(root);
	cleanups.push(() => {
		process.chdir(saved.cwd);
		if (saved.home === undefined) delete process.env.HOME; else process.env.HOME = saved.home;
		SELECTION_KEYS.forEach((key, index) => {
			if (saved.selection[index] === undefined) delete process.env[key]; else process.env[key] = saved.selection[index];
		});
		return removeDirsWithRetry([root]);
	});
	return root;
}

async function sdkSession(root: string, extensions: ExtensionFactory[], responses: ReturnType<typeof fauxAssistantMessage>[]) {
	const settingsManager = SettingsManager.inMemory({ retry: { enabled: false }, compaction: { enabled: false } });
	const loader = new DefaultResourceLoader({
		cwd: root, agentDir: root, settingsManager, noExtensions: true, noSkills: true, noPromptTemplates: true, noThemes: true,
		extensionFactories: extensions,
	});
	await loader.reload();
	expect(loader.getExtensions().errors).toEqual([]);
	const model = fauxProvider({ provider: "suite-tool-search" }).getModel();
	const contexts: any[] = [];
	const modelRuntime = {
		streamSimple: (_model: unknown, context: unknown) => {
			contexts.push(structuredClone(context));
			const response = responses.shift();
			if (!response) throw new Error("unexpected provider call");
			const stream = createAssistantMessageEventStream();
			queueMicrotask(() => { stream.push({ type: "done", reason: response.stopReason as "stop" | "toolUse", message: response }); stream.end(response); });
			return stream;
		},
		getModels: () => [model], getModel: () => model, getProviders: () => [],
		getAvailableSnapshot: () => [model], hasConfiguredAuth: () => true, isUsingOAuth: () => false,
	} as any;
	const { session } = await createAgentSession({ cwd: root, agentDir: root, resourceLoader: loader, settingsManager,
		sessionManager: SessionManager.inMemory(root), model, modelRuntime, thinkingLevel: "off" });
	cleanups.push(() => session.dispose());
	await session.bindExtensions({});
	return { session, contexts };
}

const declared = (context: any) => getCurrentTools(context.messages).map((tool: any) => tool.name);

describe("tool-search module", () => {
	test("is opt-in and follows the same config layers as module loading", () => {
		const root = workspace();
		const names = MODULES.map((module) => module.name);
		expect(loadPiToolsSuiteConfig(names, { cwd: root, ensureUserConfig: false }).disabledModules).toContain("tool-search");
		expect(toolSearchEnabled()).toBe(false);
		expect(onDemandToolExposure()).toEqual({});
		mkdirSync(join(root, ".pi"));
		writeFileSync(join(root, ".pi", "pi-tools-suite.jsonc"), JSON.stringify({ modules: { "tool-search": true } }));
		expect(onDemandToolExposure()).toEqual({ exposure: "deferred" });
		expect(toolSearchEnabled({ env: { PI_TOOLS_SUITE_DISABLED_MODULES: "tool-search" } })).toBe(false);
		// Sub-agent children keep their explicit selection: direct tools, no tool_search.
		expect(onDemandToolExposure({ env: { PI_MODEL_SUITABLE_TOOLS_PRESERVE_SELECTION: "1" } })).toEqual({});
	});

	test("audio is default-on but its schema only appears after tool_search", async () => {
		const root = workspace(false);
		const { session, contexts } = await sdkSession(root, [audioAnalyze], [
			fauxAssistantMessage(fauxToolCall("tool_search", { query: "audio_analyze waveform spectrogram sound effects" }, { id: "audio-search" }), { stopReason: "toolUse" }),
			fauxAssistantMessage(fauxToolCall("audio_analyze", { operation: "status" }, { id: "audio-status" }), { stopReason: "toolUse" }),
			fauxAssistantMessage("done"),
		]);
		await session.prompt("Inspect sound effects.");
		expect(contexts).toHaveLength(3);
		expect(declared(contexts[0])).toContain("tool_search");
		expect(declared(contexts[0])).not.toContain("audio_analyze");
		expect(declared(contexts[1])).toContain("audio_analyze");
		expect(JSON.stringify(contexts[2].messages.find((m:any)=>m.role==="toolResult" && m.toolName==="audio_analyze")?.content)).toContain("gemini-2.5-flash-lite");
	});

	test("flag off: session and web tools stay directly declared without tool_search", async () => {
		const root = workspace(false);
		const { session, contexts } = await sdkSession(root, [sessionTools, webSearch], [fauxAssistantMessage("done")]);
		await session.prompt("hi");
		for (const name of ON_DEMAND) expect(declared(contexts[0])).toContain(name);
		expect(declared(contexts[0])).not.toContain("tool_search");
	});

	test("flag on: tools load through tool_search and stay callable", async () => {
		const root = workspace(true);
		const { session, contexts } = await sdkSession(root, [sessionTools, webSearch, toolSearch], [
			fauxAssistantMessage(fauxToolCall("tool_search", { query: "session", limit: 1 }, { id: "search" }), { stopReason: "toolUse" }),
			fauxAssistantMessage(fauxToolCall("session", { action: "name" }, { id: "name" }), { stopReason: "toolUse" }),
			fauxAssistantMessage("done"),
		]);
		expect(session.getAllTools().filter((tool) => ON_DEMAND.includes(tool.name)).map((tool) => tool.exposure)).toEqual(["deferred", "deferred", "deferred"]);
		await session.prompt("name?");
		expect(contexts).toHaveLength(3);
		expect(declared(contexts[0])).toContain("tool_search");
		for (const name of ON_DEMAND) expect(declared(contexts[0])).not.toContain(name);
		expect(declared(contexts[1])).toContain("session");
		expect(declared(contexts[1])).not.toContain("web_search");
		const result = session.messages.find((message: any) => message.role === "toolResult" && message.toolName === "session");
		expect(JSON.stringify(result)).toContain("session name");
	});

	test("flag on: project_search stays directly declared when a search source is enabled", async () => {
		const root = workspace(true);
		writeFileSync(join(root, ".pi", "workspace.jsonc"), JSON.stringify({ search: { sources: { code: true } } }));
		// session.dispose() does not emit session_shutdown; release the source-policy watcher explicitly.
		const shutdowns: Function[] = [];
		const trackedProjectSearch: ExtensionFactory = (pi) => projectSearch(new Proxy(pi, {
			get: (target, key, receiver) => key === "on"
				? (event: string, handler: Function) => {
					if (event === "session_shutdown") shutdowns.push(handler);
					return (target.on as Function).call(target, event, handler);
				}
				: Reflect.get(target, key, receiver),
		}));
		try {
			const { session, contexts } = await sdkSession(root, [trackedProjectSearch, sessionTools, toolSearch], [fauxAssistantMessage("done")]);
			await session.prompt("hi");
			expect(declared(contexts[0])).toContain("tool_search");
			expect(declared(contexts[0])).toContain("project_search");
			expect(declared(contexts[0])).not.toContain("session");
		} finally {
			for (const handler of shutdowns) await handler({ type: "session_shutdown" }, {});
		}
	});

	test("preserved child selections do not activate tool_search", async () => {
		const root = workspace(true);
		process.env.PI_MODEL_SUITABLE_TOOLS_PRESERVE_SELECTION = "1";
		const { session } = await sdkSession(root, [sessionTools, toolSearch], []);
		expect(session.getActiveToolNames()).not.toContain("tool_search");
		expect(session.getActiveToolNames()).toContain("session");
	});
});
