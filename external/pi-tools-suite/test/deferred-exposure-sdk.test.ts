import { expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createAgentSession, createToolSearchExtension, DefaultResourceLoader, SessionManager, SettingsManager } from "@earendil-works/pi-coding-agent";
import { createAssistantMessageEventStream, fauxAssistantMessage, fauxProvider, fauxToolCall, getCurrentSystemPrompt, getCurrentTools } from "@earendil-works/pi-ai";
import { prepareResponsesPrompt } from "@earendil-works/pi-ai/api/openai-responses-shared";
import { Type } from "typebox";
import { prepareRequestWithLimits } from "../src/claude-code-provider/src/context-serializer.ts";

// Gate A of .pi/plans/frontier-prompt-diet.md: a deferred tool must stay out of
// every provider payload until tool_search loads it, then reach the next call.
const PROBE = "deferred_probe";
const PROBE_DESCRIPTION = "Zebra quartz probe for deferred exposure checks";

/** Tool names in the Claude Code tools.json catalog and whether the system prompt mentions the probe. */
async function claudeRequest(context: any, root: string): Promise<{ catalog: string[]; promptMentionsProbe: boolean }> {
	const prepared = await prepareRequestWithLimits({
		systemPrompt: getCurrentSystemPrompt(context.messages) || undefined,
		tools: getCurrentTools(context.messages),
		messages: context.messages.filter((message: any) => message.role !== "system"),
	} as any, {}, root);
	try {
		const promptMentionsProbe = readFileSync(prepared.systemPromptPath, "utf8").includes(PROBE_DESCRIPTION);
		const catalog = prepared.catalogPath ? JSON.parse(readFileSync(prepared.catalogPath, "utf8")).map((tool: any) => tool.name) : [];
		return { catalog, promptMentionsProbe };
	} finally {
		rmSync(prepared.directory, { recursive: true, force: true });
	}
}

function codexPayload(context: any): string {
	const model = { id: "gpt-6.2-sol", api: "openai-codex-responses", provider: "openai-codex", input: ["text"], reasoning: true } as any;
	const { input, requestTools } = prepareResponsesPrompt(model, context, new Set(["openai-codex"]), {
		supportsMidConvoSystemMessages: true, supportsAdditionalTools: true, supportsToolSearch: true,
	} as any);
	return JSON.stringify({ input, requestTools });
}

test("deferred tools stay out of Claude Code and Codex payloads until tool_search loads them", async () => {
	const root = mkdtempSync(join(tmpdir(), "deferred-exposure-sdk-"));
	let session: Awaited<ReturnType<typeof createAgentSession>>["session"] | undefined;
	try {
		const settingsManager = SettingsManager.inMemory({ retry: { enabled: false }, compaction: { enabled: false } });
		const loader = new DefaultResourceLoader({
			cwd: root, agentDir: root, settingsManager, noExtensions: true, noSkills: true, noPromptTemplates: true, noThemes: true,
			extensionFactories: [createToolSearchExtension(), (pi) => {
				pi.registerTool({ name: PROBE, label: "Probe", description: PROBE_DESCRIPTION, promptSnippet: PROBE_DESCRIPTION,
					parameters: Type.Object({}), exposure: "deferred",
					execute: async () => ({ content: [{ type: "text", text: "probe ok" }], details: {} }) } as any);
				pi.on("session_start", () => { pi.setActiveTools([...pi.getActiveTools(), "tool_search"]); });
			}],
		});
		await loader.reload();
		expect(loader.getExtensions().errors).toEqual([]);
		const model = fauxProvider({ provider: "deferred-exposure" }).getModel();
		const contexts: any[] = [];
		const responses = [
			fauxAssistantMessage(fauxToolCall("tool_search", { query: "zebra quartz probe" }, { id: "search" }), { stopReason: "toolUse" }),
			fauxAssistantMessage(fauxToolCall(PROBE, {}, { id: "probe" }), { stopReason: "toolUse" }),
			fauxAssistantMessage("done"),
		];
		const modelRuntime = {
			streamSimple: (_model: unknown, context: unknown) => {
				contexts.push(structuredClone(context));
				const response = responses.shift()!;
				const stream = createAssistantMessageEventStream();
				queueMicrotask(() => { stream.push({ type: "done", reason: response.stopReason as "stop" | "toolUse", message: response }); stream.end(response); });
				return stream;
			},
			getModels: () => [model], getModel: () => model, getProviders: () => [],
			getAvailableSnapshot: () => [model], hasConfiguredAuth: () => true, isUsingOAuth: () => false,
		} as any;
		({ session } = await createAgentSession({ cwd: root, agentDir: root, resourceLoader: loader, settingsManager,
			sessionManager: SessionManager.inMemory(root), model, modelRuntime, thinkingLevel: "off" }));
		await session.bindExtensions({});
		await session.prompt("find the probe");
		expect(contexts).toHaveLength(3);

		const [before, afterLoad] = contexts;
		// Built-in default tools stay declared; only the probe/tool_search pair matters here.
		const names = (context: any) => getCurrentTools(context.messages).map((tool: any) => tool.name);
		expect(names(before)).toContain("tool_search");
		expect(names(before)).not.toContain(PROBE);
		const claudeBefore = await claudeRequest(before, root);
		// tools.json lists Pi names; the mcp__pi__ prefix exists only in the transport map.
		expect(claudeBefore.catalog).toContain("tool_search");
		expect(claudeBefore.catalog).not.toContain(PROBE);
		expect(claudeBefore.promptMentionsProbe).toBe(false);
		expect(codexPayload(before)).not.toContain(PROBE);
		expect(codexPayload(before)).not.toContain(PROBE_DESCRIPTION);

		expect(names(afterLoad)).toContain(PROBE);
		// Once loaded, the tool is declared and its promptSnippet joins the tools section.
		const claudeAfter = await claudeRequest(afterLoad, root);
		expect(claudeAfter.catalog).toContain(PROBE);
		expect(claudeAfter.promptMentionsProbe).toBe(true);
		expect(codexPayload(afterLoad)).toContain(PROBE_DESCRIPTION);
		const probeResult = contexts[2].messages.find((message: any) => message.role === "toolResult" && message.toolName === PROBE);
		expect(JSON.stringify(probeResult?.content)).toContain("probe ok");
	} finally {
		session?.dispose();
		rmSync(root, { recursive: true, force: true });
	}
});
