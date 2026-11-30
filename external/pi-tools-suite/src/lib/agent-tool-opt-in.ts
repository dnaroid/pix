import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { projectAgentTools } from "../project-search/source-policy.mjs";
import { diagnosticErrorType, suiteDiagnostics } from "./suite-diagnostics.js";

/** Project-scoped agent tools that stay inactive and uncallable until `.pi/workspace.jsonc` `agentTools` opts in. */
export const OPT_IN_AGENT_TOOLS = ["project_search", "project_tasks", "wiki_conflicts"] as const;

/** Invalid or unreadable configuration fails closed and is reported. */
export async function optedInAgentTools(cwd: string): Promise<string[]> {
	try {
		return await projectAgentTools(cwd);
	} catch (error) {
		suiteDiagnostics.report("warn", "project-tools", "project-tools:selection-invalid", cwd, { errorType: diagnosticErrorType(error) });
		return [];
	}
}

export async function agentToolEnabled(cwd: string, name: string): Promise<boolean> {
	return (await optedInAgentTools(cwd)).includes(name);
}

export function disabledAgentToolResult(name: string) {
	const text = `${name} is not enabled for this project. The user can enable it in Project Settings → Agent tools.`;
	return { content: [{ type: "text" as const, text }], isError: true, details: { disabled: true } };
}

/**
 * Keep one opt-in tool in the active loadout only while the project selects it.
 * Deferred exposure alone is not a gate: execution must also call agentToolEnabled.
 */
export function gateAgentToolActivation(pi: ExtensionAPI, name: string, granted?: (cwd: string) => Promise<boolean>): void {
	pi.on("before_agent_start", async (_event, ctx) => {
		const enabled = await agentToolEnabled(ctx.cwd, name) || (granted ? await granted(ctx.cwd) : false);
		const active = pi.getActiveTools();
		const registered = pi.getAllTools().some(tool => tool.name === name);
		if (enabled && registered && !active.includes(name)) pi.setActiveTools([...active, name]);
		else if (!enabled && active.includes(name)) pi.setActiveTools(active.filter(tool => tool !== name));
	});
}
