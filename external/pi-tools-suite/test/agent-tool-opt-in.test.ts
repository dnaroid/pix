import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import projectSearch from "../src/project-search/index.js";
import projectTasks from "../src/project-tasks/index.js";
import subagentRepoDiscovery from "../src/repo-discovery/subagent.js";
import { enableAgentTools, enableSearchSources } from "./support/search-sources.js";
import { removeDirsWithRetry } from "./support/fs-retry.js";

const roots: string[] = [];
afterEach(async () => { await removeDirsWithRetry(roots); });
function root(): string {
	const dir = mkdtempSync(join(tmpdir(), "pix-agent-tools-"));
	roots.push(dir);
	return dir;
}
function host(register: (pi: never) => void) {
	const tools: any[] = [];
	const starts: Function[] = [];
	let active = ["read"];
	register({
		registerTool: (tool: any) => { const index = tools.findIndex(entry => entry.name === tool.name); if (index < 0) tools.push(tool); else tools[index] = tool; },
		registerCommand: () => {},
		on: (event: string, handler: Function) => { if (event === "before_agent_start") starts.push(handler); },
		getAllTools: () => [{ name: "read" }, ...tools],
		getActiveTools: () => active,
		setActiveTools: (names: string[]) => { active = names; },
	} as never);
	return {
		active: () => active,
		start: (cwd: string) => Promise.all(starts.map(handler => handler({}, { cwd }))),
		execute: (name: string, params: unknown, cwd: string) => tools.find(tool => tool.name === name)
			.execute("call", params, new AbortController().signal, undefined, { cwd, sessionManager: { getSessionId: () => "owner" } }),
	};
}

for (const [name, register, params] of [
	["project_search", projectSearch, { query: "needle", indexMode: "lexical" }],
	["project_search", subagentRepoDiscovery, { query: "needle", indexMode: "lexical" }],
	["project_tasks", projectTasks, { op: "list" }],
] as const) {
	test(`${name} (${register.name}) stays inactive and refuses execution until the project opts in`, async () => {
		const cwd = root();
		const pi = host(register as never);
		await pi.start(cwd);
		expect(pi.active()).toEqual(["read"]);
		const refused = await pi.execute(name, params, cwd);
		expect(refused.isError).toBe(true);
		expect(refused.content[0].text).toContain("not enabled for this project");

		if (name === "project_search") enableSearchSources(cwd); else enableAgentTools(cwd, name);
		await pi.start(cwd);
		expect(pi.active()).toEqual(["read", name]);
		expect((await pi.execute(name, params, cwd)).isError).toBeUndefined();

		writeFileSync(join(cwd, ".pi/workspace.jsonc"), "{ invalid");
		await pi.start(cwd);
		expect(pi.active()).toEqual(["read"]);
		expect((await pi.execute(name, params, cwd)).isError).toBe(true);
	});
}
