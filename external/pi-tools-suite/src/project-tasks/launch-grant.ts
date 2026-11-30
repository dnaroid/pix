import { realpath } from "node:fs/promises";
import path from "node:path";
import { readTaskStore } from "./storage.js";
import { diagnosticErrorType, suiteDiagnostics } from "../lib/suite-diagnostics.js";

/** Desktop ACP session id of this runtime; Pix Desktop saves it as the launched task's sessionId. */
export const DESKTOP_SESSION_ENV = "PIX_ACP_SESSION_ID";
const FINAL_STATUSES = new Set(["done", "failed"]);

/**
 * A Desktop task launch implicitly grants its own session narrow project_tasks
 * access even when the project has not opted in: read the linked task and set
 * its final status. The grant is derived from durable task storage, so it
 * survives runtime restarts and never applies to subagents or other sessions.
 */
export async function launchedTaskId(cwd: string, signal?: AbortSignal): Promise<string | undefined> {
	const sessionId = process.env[DESKTOP_SESSION_ENV]?.trim();
	if (!sessionId || process.env.PI_SUBAGENT_AGENT_DIR) return undefined;
	try {
		const { document } = await readTaskStore(path.join(await realpath(cwd), ".pi"), signal);
		const linked = document.tasks.filter(task => task.sessionId === sessionId);
		return linked.length === 1 ? linked[0]!.id : undefined;
	} catch (error) {
		if (!signal?.aborted) suiteDiagnostics.report("warn", "project-tasks", "project-tasks:launch-grant-unavailable", cwd, { errorType: diagnosticErrorType(error) });
		return undefined;
	}
}

/** Only `get` and a final done/failed status `update` for the launched task. */
export function launchGrantAllows(params: unknown, taskId: string): boolean {
	if (!params || typeof params !== "object" || Array.isArray(params)) return false;
	const input = params as Record<string, unknown>;
	if (input.id !== taskId) return false;
	const keys = Object.keys(input);
	if (input.op === "get") return keys.every(key => key === "op" || key === "id");
	return input.op === "update" && FINAL_STATUSES.has(input.status as string)
		&& keys.every(key => key === "op" || key === "id" || key === "status");
}

export function launchGrantDeniedResult(taskId: string) {
	const text = `project_tasks is not enabled for this project. This task launch only allows op get and op update with status done or failed for task id ${JSON.stringify(taskId)}.`;
	return { content: [{ type: "text" as const, text }], isError: true, details: { disabled: true, launchedTaskId: taskId } };
}
