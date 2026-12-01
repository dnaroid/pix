import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

const builtinExecutions: Array<{ name: string; args: any; cwd: string }> = [];

function builtin(name: string) {
	return (cwd: string) => ({
		execute: async (_id: string, args: any) => {
			builtinExecutions.push({ name, args, cwd });
			return { content: [{ type: "text", text: `${name} ok` }], details: { args } };
		},
		renderCall: (args: any) => ({ text: `${name} ${JSON.stringify(args)}`, children: [] }),
		renderResult: (result: any) => ({ text: `${name} ${JSON.stringify(result)}`, children: [] }),
	});
}

const MODEL_TOOL_TEST_DEPENDENCIES = {
	createReadToolDefinition: builtin("read"),
	createEditToolDefinition: builtin("edit"),
	createWriteToolDefinition: builtin("write"),
	createBashToolDefinition: builtin("bash"),
	createGrepToolDefinition: builtin("grep"),
	createFindToolDefinition: builtin("find"),
	createLsToolDefinition: builtin("ls"),
};

class FakePi {
	tools = new Map<string, any>();
	commands = new Map<string, any>();
	handlers = new Map<string, any>();
	activeTools: string[] = ["read", "bash", "custom"];
	setCalls: string[][] = [];
	registerTool(tool: any) { this.tools.set(tool.name, tool); }
	registerCommand(name: string, command: any) { this.commands.set(name, command); }
	on(name: string, handler: any) { this.handlers.set(name, handler); }
	getActiveTools() { return this.activeTools; }
	setActiveTools(tools: string[]) { this.setCalls.push(tools); this.activeTools = tools; }
}

const tempDirs: string[] = [];
const originalPreserveSelection = process.env.PI_MODEL_SUITABLE_TOOLS_PRESERVE_SELECTION;
const originalLegacyPreserveSelection = process.env.MODEL_SUITABLE_TOOLS_PRESERVE_SELECTION;
function tempDir(): string {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), "model-tools-test-"));
	tempDirs.push(dir);
	return dir;
}

async function expectRejectsWithMessage(promise: Promise<unknown>, message: string): Promise<void> {
	try {
		await promise;
	} catch (error) {
		expect(error instanceof Error ? error.message : String(error)).toContain(message);
		return;
	}
	throw new Error(`Expected rejection containing ${message}`);
}

beforeEach(() => {
	delete process.env.PI_MODEL_SUITABLE_TOOLS_PRESERVE_SELECTION;
	delete process.env.MODEL_SUITABLE_TOOLS_PRESERVE_SELECTION;
});

afterEach(() => {
	builtinExecutions.length = 0;
	if (originalPreserveSelection === undefined) delete process.env.PI_MODEL_SUITABLE_TOOLS_PRESERVE_SELECTION;
	else process.env.PI_MODEL_SUITABLE_TOOLS_PRESERVE_SELECTION = originalPreserveSelection;
	if (originalLegacyPreserveSelection === undefined) delete process.env.MODEL_SUITABLE_TOOLS_PRESERVE_SELECTION;
	else process.env.MODEL_SUITABLE_TOOLS_PRESERVE_SELECTION = originalLegacyPreserveSelection;
	for (const dir of tempDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

describe.serial("model tools", () => {
	test.serial("exports argument adapters and model profile detection", async () => {
		const { detectModelProfile, prepareApplyPatchArgs, selectSuitableToolsForModel, toGrepArgs, toShellCommand } = await import("../src/model-tools/index.js");
		expect(detectModelProfile({ provider: "anthropic", id: "claude-4" })).toBe("claude");
		expect(detectModelProfile({ provider: "openai", id: "o4-mini" })).toBe("codex");
		expect(detectModelProfile("openai-codex/gpt-5.5")).toBe("codex");
		expect(detectModelProfile({ provider: "zai", id: "glm-5-turbo" })).toBe("claude");
		expect(detectModelProfile({ id: "other" })).toBe("claude");
		expect(detectModelProfile(undefined)).toBe("claude");
		expect(selectSuitableToolsForModel("zai/glm-5-turbo", ["read", "grep", "bash", "apply_patch"])).toEqual(["Read", "Grep", "Bash"]);
		expect(selectSuitableToolsForModel("openai-codex/gpt-5.5", ["Read", "Grep", "Edit", "Bash"])).toEqual(["read", "shell", "apply_patch"]);
		expect(toGrepArgs({ pattern: "x", case_sensitive: false, regex: true, before_context: 2, max_count: 5 })).toMatchObject({ pattern: "x", ignoreCase: true, literal: false, context: 2, limit: 5 });
		expect(toShellCommand({ command: "  echo hi  " })).toBe("echo hi");
		expect(prepareApplyPatchArgs("*** Begin Patch\n*** End Patch")).toEqual({ input: "*** Begin Patch\n*** End Patch" });
		expect(prepareApplyPatchArgs({ patch: "p" })).toEqual({ input: "p" });
	});

	test.serial("registers aliases, adapts executions, and switches active tools by model", async () => {
		const { default: register } = await import("../src/model-tools/index.js");
		const pi = new FakePi();
		register(pi as any, MODEL_TOOL_TEST_DEPENDENCIES as any);
		expect([...pi.tools.keys()].sort()).toEqual(["Bash", "Edit", "Glob", "Grep", "Read", "Write", "apply_patch", "shell"]);

		const cwd = tempDir();
		await pi.tools.get("Read").execute("call", { file_path: "a.ts", offset: 2 }, undefined, undefined, { cwd });
		expect(builtinExecutions[builtinExecutions.length - 1]).toMatchObject({ name: "read", args: { path: "a.ts", offset: 2 } });
		await pi.tools.get("Grep").execute("call", { pattern: "foo", path: "src", glob: "*.ts", regex: false }, undefined, undefined, { cwd });
		expect(builtinExecutions[builtinExecutions.length - 1]).toMatchObject({ name: "grep", args: { pattern: "foo", path: "src", glob: "*.ts", literal: true } });
		await expectRejectsWithMessage(pi.tools.get("Edit").execute("call", { file_path: "a", old_string: "x", new_string: "y", replace_all: true }, undefined, undefined, { cwd }), "replace_all");
		await expectRejectsWithMessage(pi.tools.get("Bash").execute("call", { command: "echo hi", run_in_background: true }, undefined, undefined, { cwd }), "run_in_background");
		await pi.tools.get("shell").execute("call", { command: "  echo hi  ", timeout_ms: 2500 }, undefined, undefined, { cwd });
		expect(builtinExecutions[builtinExecutions.length - 1]).toMatchObject({ name: "bash", args: { command: "echo hi", timeout: 3 } });

		pi.handlers.get("session_start")({}, { model: { id: "claude-sonnet" } });
		expect(pi.activeTools).toEqual(["custom", "Read", "Edit", "Write", "Bash", "Grep", "Glob"]);
		pi.handlers.get("model_select")({ model: { provider: "openai", id: "gpt-5" } });
		expect(pi.activeTools).toEqual(["custom", "read", "shell", "apply_patch"]);
		pi.handlers.get("model_select")({ model: { provider: "zai", id: "glm-5-turbo" } });
		expect(pi.activeTools).toEqual(["custom", "Read", "Edit", "Write", "Bash", "Grep", "Glob"]);
		pi.handlers.get("model_select")({ model: { id: "unknown" } });
		expect(pi.activeTools).toEqual(["custom", "Read", "Edit", "Write", "Bash", "Grep", "Glob"]);
	});

	test.serial("appends a one-line Read/Grep hint only to read-only shell commands", async () => {
		const { isReadOnlyFileShellCommand, SHELL_READ_HINT } = await import("../src/model-tools/shell-read-hint.js");
		for (const command of [
			"cat a.ts",
			"cd src && grep -n \"a\\|b\" x.ts | head -20; sed -n 1,40p y.ts",
			"ls src; wc -l a.ts && tail -5 b.ts 2>/dev/null",
			"rg -n 'a > b' src",
		]) expect(isReadOnlyFileShellCommand(command)).toBe(true);
		for (const command of [
			"ls src",
			"npm test",
			"grep -rn foo src | jq .",
			"cat a > b",
			"sed -i 's/a/b/' x",
			"find . -name '*.tmp' -delete",
			"echo $(cat a)",
			"git log | head",
		]) expect(isReadOnlyFileShellCommand(command)).toBe(false);

		const { default: register } = await import("../src/model-tools/index.js");
		const pi = new FakePi();
		register(pi as any, MODEL_TOOL_TEST_DEPENDENCIES as any);
		const cwd = tempDir();
		const read = await pi.tools.get("Bash").execute("call", { command: "cat a.ts | head" }, undefined, undefined, { cwd });
		expect(read.content[0].text).toBe(`bash ok\n\n${SHELL_READ_HINT}`);
		const build = await pi.tools.get("Bash").execute("call", { command: "npm test" }, undefined, undefined, { cwd });
		expect(build.content[0].text).toBe("bash ok");
		const shell = await pi.tools.get("shell").execute("call", { command: "sed -n 1,5p a.ts" }, undefined, undefined, { cwd });
		expect(shell.content[0].text).toContain(SHELL_READ_HINT);
		expect(SHELL_READ_HINT.length).toBeLessThanOrEqual(120);
	});

	test.serial("keeps project_search active across model profile changes", async () => {
		const { default: register } = await import("../src/model-tools/index.js");
		const pi = new FakePi();
		pi.activeTools = ["read", "custom", "project_search", "bash"];

		register(pi as any, MODEL_TOOL_TEST_DEPENDENCIES as any);
		pi.handlers.get("session_start")({}, { model: { id: "claude-sonnet" } });
		expect(pi.activeTools).toEqual(["custom", "project_search", "Read", "Edit", "Write", "Bash", "Grep", "Glob"]);

		pi.handlers.get("model_select")({ model: { provider: "openai", id: "gpt-5" } });
		expect(pi.activeTools).toEqual(["custom", "project_search", "read", "shell", "apply_patch"]);

		pi.handlers.get("model_select")({ model: { provider: "zai", id: "glm-5-turbo" } });
		expect(pi.activeTools).toEqual(["custom", "project_search", "Read", "Edit", "Write", "Bash", "Grep", "Glob"]);

		pi.handlers.get("model_select")({ model: { id: "unknown" } });
		expect(pi.activeTools).toEqual(["custom", "project_search", "Read", "Edit", "Write", "Bash", "Grep", "Glob"]);
	});

	test.serial("can preserve a narrowed managed tool selection while switching names for the model", async () => {
		process.env.PI_MODEL_SUITABLE_TOOLS_PRESERVE_SELECTION = "1";
		const { default: register } = await import("../src/model-tools/index.js");
		const pi = new FakePi();
		pi.activeTools = ["read", "grep", "custom"];
		register(pi as any, MODEL_TOOL_TEST_DEPENDENCIES as any);

		pi.handlers.get("session_start")({}, { model: { provider: "zai", id: "glm-5-turbo" } });
		expect(pi.activeTools).toEqual(["custom", "Read", "Grep"]);

		pi.activeTools = ["Read", "Grep", "Edit", "custom"];
		pi.handlers.get("model_select")({ model: { provider: "openai", id: "gpt-5" } });
		expect(pi.activeTools).toEqual(["custom", "read", "shell", "apply_patch"]);
	});

	test.serial("apply_patch creates, updates, moves, and deletes files", async () => {
		const { applyPatch, parseApplyPatch } = await import("../src/model-tools/index.js");
		const cwd = tempDir();
		const patch = `*** Begin Patch
*** Add File: a.txt
+hello
*** Update File: a.txt
@@
-hello
+hello world
*** Update File: a.txt
*** Move to: b.txt
@@
-hello world
+moved
*** Delete File: obsolete.txt
*** End Patch`;
		fs.writeFileSync(path.join(cwd, "obsolete.txt"), "old\n");
		expect(parseApplyPatch(patch)).toHaveLength(4);
		const result = await applyPatch(cwd, patch);
		expect(result.changedFiles.sort()).toEqual(["a.txt", "b.txt", "obsolete.txt"]);
		expect(fs.existsSync(path.join(cwd, "a.txt"))).toBe(false);
		expect(fs.readFileSync(path.join(cwd, "b.txt"), "utf8")).toBe("moved\n");
		expect(fs.existsSync(path.join(cwd, "obsolete.txt"))).toBe(false);
	});

	test.serial("apply_patch applies unified diffs", async () => {
		const { applyPatch } = await import("../src/model-tools/index.js");
		const cwd = tempDir();
		fs.writeFileSync(path.join(cwd, "unified.txt"), "before\nold\nafter\n");

		const result = await applyPatch(cwd, `diff --git a/unified.txt b/unified.txt
--- a/unified.txt
+++ b/unified.txt
@@ -1,3 +1,3 @@
 before
-old
+new
 after
`);

		expect(result.changedFiles).toEqual(["unified.txt"]);
		expect(result.summary).toContain("M unified.txt");
		expect(fs.readFileSync(path.join(cwd, "unified.txt"), "utf8").replace(/\r\n/g, "\n")).toBe("before\nnew\nafter\n");
	});
});
