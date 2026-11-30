import { afterEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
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
	const sessionStarts: Function[] = [];
	let active = ["read"];
	register({
		registerTool: (tool: any) => { const index = tools.findIndex(entry => entry.name === tool.name); if (index < 0) tools.push(tool); else tools[index] = tool; },
		registerCommand: () => {},
		on: (event: string, handler: Function) => { if (event === "before_agent_start") starts.push(handler); else if (event === "session_start") sessionStarts.push(handler); },
		getAllTools: () => [{ name: "read" }, ...tools],
		getActiveTools: () => active,
		setActiveTools: (names: string[]) => { active = names; },
	} as never);
	return {
		active: () => active,
		start: (cwd: string) => Promise.all(starts.map(handler => handler({}, { cwd }))),
		// Other project_search session_start handlers need a full session context; only the loadout matters here.
		sessionStart: (cwd: string) => Promise.allSettled(sessionStarts.map(async handler => handler({ reason: "reload" }, { cwd }))),
		execute: (name: string, params: unknown, cwd: string) => tools.find(tool => tool.name === name)
			.execute("call", params, new AbortController().signal, undefined, { cwd, sessionManager: { getSessionId: () => "owner" } }),
	};
}

test("any enabled project search source implicitly enables project_search without agentTools", async () => {
	const cwd = root();
	const pi = host(projectSearch as never);
	mkdirSync(join(cwd, ".pi"), { recursive: true });
	writeFileSync(join(cwd, ".pi/workspace.jsonc"), JSON.stringify({ search: { sources: { commits: true } } }));
	await pi.sessionStart(cwd);
	expect(pi.active()).toEqual(["read", "project_search"]);
	await pi.start(cwd);
	expect(pi.active()).toEqual(["read", "project_search"]);
	writeFileSync(join(cwd, ".pi/workspace.jsonc"), JSON.stringify({ search: { sources: { commits: false } } }));
	await pi.start(cwd);
	expect(pi.active()).toEqual(["read"]);
	expect((await pi.execute("project_search", { query: "needle", indexMode: "lexical" }, cwd)).isError).toBe(true);
});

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
