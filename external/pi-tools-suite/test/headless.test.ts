import { describe, expect, test } from "bun:test";
import { mkdtemp, mkdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { CHATGPT_HEADLESS_MODEL, assertHeadlessSubagentSpawn, createHeadlessToolApi, headlessSubagentsDescription, needsHeadlessModelRegistry, createHeadlessModelRegistry } from "../src/headless/api.js";
import { TODO_TOOL_DESCRIPTION } from "../src/tool-descriptions.js";

async function workspace(run: (root: string, outside: string) => Promise<void>): Promise<void> {
	const scratch = await mkdtemp(path.join(tmpdir(), "pix-headless-test-"));
	const root = path.join(scratch, "project");
	const outside = path.join(scratch, "outside.ts");
	try {
		await mkdir(path.join(root, ".pi"), { recursive: true });
		await writeFile(path.join(root, ".pi", "workspace.jsonc"), JSON.stringify({ agentTools: { project_tasks: true }, search: { sources: { code: true } } }));
		await writeFile(path.join(root, "test.ts"), "function hello() { return 42; }\n");
		await writeFile(outside, "function secret() { return 1; }\n");
		await symlink(outside, path.join(root, "linked.ts"));
		await run(root, outside);
	} finally {
		await rm(scratch, { recursive: true, force: true });
	}
}

describe("headless Pix tool API", () => {
	test("loads model availability for visual spawns only, without a parent Pi agent", async () => {
		expect(needsHeadlessModelRegistry("subagents", { action: "spawn", tasks: [
			{ task: "Visual QA", subagentType: "ui-qa" },
		] })).toBe(true);
		expect(needsHeadlessModelRegistry("subagents", { action: "spawn", tasks: [
			{ task: "Inspect image", subagentType: "research", imagePaths: ["test.png"] },
		] })).toBe(true);
		expect(needsHeadlessModelRegistry("subagents", { action: "spawn", tasks: [
			{ task: "Investigate", subagentType: "research" },
		] })).toBe(false);
		expect(needsHeadlessModelRegistry("subagents", { action: "status", tasks: [
			{ subagentType: "ui-qa" },
		] })).toBe(false);
		expect(needsHeadlessModelRegistry("todo", { action: "create", tasks: [
			{ subagentType: "ui-qa" },
		] })).toBe(false);
		const controller = new AbortController();
		controller.abort();
		await expect(createHeadlessModelRegistry(controller.signal)).rejects.toThrow();
	});

	test("publishes original Pix descriptions, with only headless subagent caveats adapted", async () => workspace(async (root) => {
		const api = await createHeadlessToolApi({ cwd: root, readOnly: false });
		const inventory = api.inventory();
		expect("instructions" in inventory).toBe(false);
		const descriptions = new Map(inventory.tools.map((tool) => [tool.name, tool.description]));
		expect(descriptions.get("todo")).toBe(TODO_TOOL_DESCRIPTION.description);
		const subagents = inventory.tools.find((tool) => tool.name === "subagents");
		expect((subagents?.inputSchema.properties as any).tasks.items.required)
			.toContain("subagentType");
		const roleDescription = (subagents?.inputSchema.properties as any).tasks.items.properties.subagentType.description;
		expect(roleDescription).toContain("Required for headless spawn");
		expect(roleDescription).not.toContain("Omit subagentType only");
		const delegated = descriptions.get("subagents") ?? "";
		expect(delegated).toContain("every spawn task must include an explicit subagentType from subagents_catalog");
		expect(delegated).toContain("automatic LLM role routing are unavailable");
		expect(delegated).toContain("ChatGPT MCP receives no automatic sub-agent completion follow-ups");
		expect(delegated).toContain("use a separate wait call");
		expect(delegated).not.toContain("Omit subagentType only when unsure");
		expect(delegated).not.toContain("the LLM router handles omissions only");
		expect(delegated).not.toContain("Parent sessions receive completion/failure follow-ups");
		expect(() => headlessSubagentsDescription("Upstream contract changed")).toThrow(
			"description changed; audit its headless guidance",
		);
		expect(() => assertHeadlessSubagentSpawn({
			action: "spawn", tasks: [{ id: "missing-role", task: "Do not launch anything" }],
		})).toThrow("tasks[0].subagentType");
		await expect(api.execute("subagents", {
			action: "spawn", tasks: [{ id: "missing-role", task: "Do not launch anything" }],
		})).rejects.toThrow("tasks[0].subagentType");
		expect(() => assertHeadlessSubagentSpawn({ action: "status" })).not.toThrow();
	}));

	test("models ChatGPT as GPT/Codex, not as the default Claude profile", async () => workspace(async (root) => {
		const api = await createHeadlessToolApi({ cwd: root });
		const inventory = api.inventory();
		expect(inventory.model).toEqual(CHATGPT_HEADLESS_MODEL);
		expect(inventory.profile).toBe("codex");
		expect(inventory.nativeTools).toEqual(["read", "shell", "apply_patch"]);
		expect(inventory.tools.map((tool) => tool.name)).toEqual([
			"project_search", "project_tasks", "todo", "subagents_catalog", "read",
		]);
		expect(inventory.tools.every((tool) => tool.readOnly)).toBe(true);
		expect(inventory.tools.find((tool) => tool.name === "project_tasks")?.inputSchema.properties?.op.enum)
			.toEqual(["list", "get"]);
		expect((await api.execute("read", { path: "test.ts" })).content[0]).toMatchObject({
			type: "text", text: expect.stringContaining("hello"),
		});
		// macOS can supply an equivalent absolute /var path while cwd has been
		// canonicalized to /private/var. Both must resolve to the selected root.
		expect((await api.execute("read", { path: path.join(root, "test.ts") })).content[0]).toMatchObject({
			type: "text", text: expect.stringContaining("hello"),
		});
		await expect(api.execute("read", { path: "../outside.ts" }))
			.rejects.toThrow("escapes selected workspace");
		await expect(api.execute("read", { path: "linked.ts" }))
			.rejects.toThrow("escapes selected workspace");
		await expect(api.execute("shell", { command: "echo hi" }))
			.rejects.toThrow("not available");
		const claude = await createHeadlessToolApi({ cwd: root, model: { provider: "anthropic", id: "claude-sonnet" } });
		expect(claude.inventory().profile).toBe("claude");
		expect(claude.inventory().nativeTools).toContain("Read");
		expect(claude.inventory().nativeTools).toContain("Bash");
		expect(claude.inventory().nativeTools).not.toContain("shell");
	}));

	test("enforces read-only restrictions and exposes no AST tools", async () => workspace(async (root) => {
		const api = await createHeadlessToolApi({ cwd: root });
		for (const name of ["ast_grep", "ast_apply"]) {
			await expect(api.execute(name, { pattern: "return 42", lang: "ts" })).rejects.toThrow("not available");
		}
		await expect(api.execute("project_tasks", { op: "create", type: "todo", title: "no" }))
			.rejects.toThrow("read-only");
		expect(await readFile(path.join(root, "test.ts"), "utf8")).toContain("return 42");
	}));

	test("executes Pix's actual GPT shell/apply_patch tools with the selected cwd", async () => workspace(async (root, outside) => {
		const api = await createHeadlessToolApi({ cwd: root, readOnly: false });
		expect(api.inventory().tools.map((tool) => tool.name)).toEqual([
			"project_search", "project_tasks", "audio_analyze", "todo", "subagents", "subagents_catalog",
			"read", "shell", "apply_patch",
		]);
		const shell = await api.execute("shell", { command: 'node -p "require(\'node:fs\').readFileSync(\'test.ts\', \'utf8\')"' });
		expect(shell.isError).not.toBe(true);
		expect(shell.content[0]).toMatchObject({ type: "text", text: expect.stringContaining("function hello() { return 42; }") });
		const patch = await api.execute("apply_patch", { input: [
			"*** Begin Patch", "*** Update File: test.ts", "@@",
			"-function hello() { return 42; }", "+function hello() { return 43; }",
			"*** End Patch",
		].join("\n") });
		expect(patch.isError).not.toBe(true);
		expect(await readFile(path.join(root, "test.ts"), "utf8")).toContain("return 43");
		await expect(api.execute("apply_patch", { input: [
			"*** Begin Patch", "*** Update File: linked.ts", "@@",
			"-function secret() { return 1; }", "+function secret() { return 2; }",
			"*** End Patch",
		].join("\n") })).rejects.toThrow("escapes selected workspace");
		await expect(api.execute("apply_patch", { input: [
			"--- a/../outside.ts", "+++ b/../outside.ts", "@@ -1 +1 @@",
			"-function secret() { return 1; }", "+function secret() { return 2; }",
		].join("\n") })).rejects.toThrow("escapes selected workspace");
		expect(await readFile(outside, "utf8")).toContain("return 1");
		await expect(api.execute("project_tasks", { op: "update", id: "123", status: "done" }))
			.rejects.toThrow("read-only");
	}));

	test("project_search cannot escape workspace through projectPath", async () => workspace(async (root) => {
		const api = await createHeadlessToolApi({ cwd: root });
		await expect(api.execute("project_search", { query: "hello", projectPath: "..", indexMode: "lexical" }))
			.rejects.toThrow("projectPath is disabled");
		const tasks = await api.execute("project_tasks", { op: "list" });
		expect(tasks.content[0]?.text).toContain('"op":"list"');
	}));
});

test("headless audio is original Pix tool, scoped to selected root, without microphone or implicit uploads", async () => workspace(async (root, outside) => {
	const api = await createHeadlessToolApi({ cwd: root, readOnly: false });
	const spec = api.listTools().find(tool => tool.name === "audio_analyze");
	expect(spec?.readOnly).toBe(false);
	expect(spec?.description).toContain("Headless Code");
	expect(JSON.stringify(spec?.inputSchema)).not.toContain('"microphone"');
	const status = await api.execute("audio_analyze", { operation: "status" });
	expect(JSON.parse((status.content[0] as {text:string}).text).microphone).toBe(false);
	await expect(api.execute("audio_analyze",{operation:"inspect",path:outside})).rejects.toThrow("inside the current project");
	await expect(api.execute("audio_analyze",{operation:"inspect",path:"linked.ts"})).rejects.toThrow("inside the current project");
	await expect(api.execute("audio_analyze",{operation:"microphone"})).rejects.toThrow("Invalid audio_analyze");
	await expect((await createHeadlessToolApi({cwd:root})).execute("audio_analyze",{operation:"status"})).rejects.toThrow("not available");
	// Real WAV, no provider call. Scratch root has no Git marker.
	const { wavFromPcm } = await import("../src/audio-analyze/inspect.js");
	const pcm = Buffer.alloc(16000*2);
	for(let i=0;i<16000;i++) pcm.writeInt16LE(Math.round(16384*Math.sin(2*Math.PI*440*i/16000)),i*2);
	await writeFile(path.join(root,"tone.wav"),wavFromPcm(pcm,16000,1));
	const state=JSON.parse((status.content[0] as {text:string}).text);
	if (state.ready) {
		const result=await api.execute("audio_analyze",{operation:"inspect",path:"tone.wav"});
		const report=JSON.parse((result.content[0] as {text:string}).text);
		expect(report.metrics.durationSeconds).toBe(1);
		expect(report.semantic.status).toBe("not_requested");
		expect(result.content.some(part=>part.type==="image" && part.mimeType==="image/png")).toBe(true);
		expect(report.spectrogramPath.startsWith(".pi/artifacts/")).toBe(true);
	}
	const previous=process.env.PIX_AUDIO_ANALYZE_ALLOW_UPLOAD;
	delete process.env.PIX_AUDIO_ANALYZE_ALLOW_UPLOAD;
	try { await expect(api.execute("audio_analyze",{operation:"semantic",path:"tone.wav"})).rejects.toThrow(/user consent|offline mode/); }
	finally { if(previous!==undefined) process.env.PIX_AUDIO_ANALYZE_ALLOW_UPLOAD=previous; }
}));

test("catalog inventory lists potential opt-ins without granting their execution", async () => workspace(async (root) => {
	await rm(path.join(root,".pi","workspace.jsonc"));
	const api = await createHeadlessToolApi({cwd:root,readOnly:true,catalogInventory:true});
	expect(api.listTools().map(tool=>tool.name)).toContain("project_search");
	expect(api.listTools().map(tool=>tool.name)).toContain("project_tasks");
	expect(api.listTools().map(tool=>tool.name)).not.toContain("audio_analyze");
	await expect(api.execute("project_search",{query:"test",indexMode:"lexical"})).rejects.toThrow("not available");
	await expect(api.execute("project_tasks",{op:"list"})).rejects.toThrow("not available");
	const ordinary = await createHeadlessToolApi({cwd:root});
	expect(ordinary.listTools().map(tool=>tool.name)).not.toContain("project_search");
}));
test("headless todo restores the exact session-manager scope on each call", async () => workspace(async (root) => {
	const todoSession = {key:"a".repeat(64),directory:path.join(root,".pi","todo-fixture")};
	const first = await createHeadlessToolApi({cwd:root,readOnly:false,todoSession});
	await first.execute("todo",{action:"create",subject:"Persistent test task"});
	const reopened = await createHeadlessToolApi({cwd:root,readOnly:false,todoSession});
	expect((await reopened.execute("todo",{action:"list"})).content[0]).toMatchObject({text:expect.stringContaining("Persistent test task")});
	const other = await createHeadlessToolApi({cwd:root,readOnly:false,todoSession:{...todoSession,key:"b".repeat(64)}});
	expect((await other.execute("todo",{action:"list"})).content[0]).toMatchObject({text:"No tasks"});
}));
