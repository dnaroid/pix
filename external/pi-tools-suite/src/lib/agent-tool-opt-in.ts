import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { projectAgentTools } from "../project-search/source-policy.mjs";
import { diagnosticErrorType, suiteDiagnostics } from "./suite-diagnostics.js";

/** Project-gated agent tools: inactive and uncallable until the project enables a search source (project_search) or opts in via `agentTools` (project_tasks). */
export const OPT_IN_AGENT_TOOLS = ["project_search", "project_tasks"] as const;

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
	const text = name === "project_search"
		? "project_search is not enabled for this project: no search source is enabled. The user can enable sources in the Desktop search panel."
		: `${name} is not enabled for this project. The user can enable it in Project Settings → Agent tools.`;
	return { content: [{ type: "text" as const, text }], isError: true, details: { disabled: true } };
}

/**
 * Keep one opt-in tool in the active loadout only while the project selects it.
 * Deferred exposure alone is not a gate: execution must also call agentToolEnabled.
 */
export function gateAgentToolActivation(pi: ExtensionAPI, name: string, granted?: (cwd: string) => Promise<boolean>): void {
	// session_start covers startup and /reload so the loadout is right before the first prompt.
	const sync = async (_event: unknown, ctx: { cwd: string }) => {
		const enabled = await agentToolEnabled(ctx.cwd, name) || (granted ? await granted(ctx.cwd) : false);
		const active = pi.getActiveTools();
		const registered = pi.getAllTools().some(tool => tool.name === name);
		if (enabled && registered && !active.includes(name)) pi.setActiveTools([...active, name]);
		else if (!enabled && active.includes(name)) pi.setActiveTools(active.filter(tool => tool !== name));
	};
	pi.on("session_start", sync);
	pi.on("before_agent_start", sync);
}
