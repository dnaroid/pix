import { openRegistryLibrary } from "./library/open.js";
import { promises as fs } from "node:fs";
import { resolve } from "node:path";
import type { RegistryPropagateRequest, RegistryPropagationReport } from "../acp/registry-propagation-contract.js";
import { acpFileLogger } from "../logging.js";
import { loadRegistryConfig } from "./config-reader.js";
import { loadRuntimeConfig } from "./config.js";
import { headlessRegistryContext, type RegistryExecutor } from "./context.js";

import type { ResourceType } from "./model.js";
import { projectResourcePath } from "./paths.js";
import { hashResource } from "./resource-files.js";
import { updateResourceWithRuntime } from "./resources.js";
import { collectStatuses } from "./status.js";

export type PropagationReport = RegistryPropagationReport;

/** Test seams; production passes none. */
export interface PropagationHooks {
	/** Runs after selection, immediately before the pre-write hash recheck. */
	beforeWrite?(project: string, type: ResourceType, name: string): Promise<void>;
}

class LocalEditRace extends Error {}

type Mutable<T> = { -readonly [K in keyof T]: T[K] extends ReadonlyArray<infer U> ? U[] : T[K] };

async function isDirectory(path: string): Promise<boolean> {
	try { return (await fs.stat(path)).isDirectory(); }
	catch { return false; }
}

function warn(event: string, data: Record<string, unknown>): void {
	void acpFileLogger.log("warn", event, data).catch(() => undefined);
}

/**
 * Applies only clean `update-available` publications in other known projects
 * (decision 0081). Diverged copies are reported, never touched. Each project is
 * independent: a missing root or failure never stops the batch.
 * The caller holds the Registry checkout lock.
 */
export async function propagateCleanUpdates(
	executor: RegistryExecutor,
	request: RegistryPropagateRequest,
	hooks: PropagationHooks = {},
): Promise<PropagationReport> {
	const report: Mutable<PropagationReport> = { updated: [], conflicts: [], failures: [], unavailable: [] };
	const source = loadRuntimeConfig(request.cwd);
	await openRegistryLibrary(executor, source);
	const wanted = request.resources
		? new Set(request.resources.map(({ type, name }) => `${type}:${name}`))
		: undefined;
	// `cwd` only selects the registry binding; it is a target like any other
	// (project open / fetch apply clean updates to the opened project itself).
	const seen = new Set<string>();

	for (const candidate of request.projects) {
		const project = resolve(candidate);
		if (seen.has(project)) continue;
		seen.add(project);
		if (!await isDirectory(project)) {
			report.unavailable.push(project);
			continue;
		}
		try {
			const config = loadRegistryConfig(project);
			// Opted out, or bound to another registry: not ours to change.
			if (config.autoApplyUpdates === false || config.remote !== source.remote || config.branch !== source.branch) continue;
			const statuses = await collectStatuses(executor, project, source);
			for (const { type, name, kind, local, remote, provenance } of statuses) {
				if (!local || !remote || !provenance) continue;
				if (wanted && !wanted.has(`${type}:${name}`)) continue;
				if (kind === "diverged") {
					report.conflicts.push({ project, type, name, reason: "local-changes" });
					continue;
				}
				if (kind !== "update-available") continue;
				const runtime = {
					...source,
					publicationScope: remote.publicationScope ?? "global" as const,
					...(remote.projectKey ? { projectKey: remote.projectKey } : {}),
				};
				const ctx = headlessRegistryContext(project);
				const destination = projectResourcePath(ctx, type, name);
				try {
					await updateResourceWithRuntime(executor, ctx, runtime, type, name, async () => {
						await hooks.beforeWrite?.(project, type, name);
						// A user edit since selection wins: never overwrite it.
						if (await hashResource(type, destination) !== provenance.hash) throw new LocalEditRace();
					});
					report.updated.push({ project, type, name });
				} catch (error) {
					// Any refusal while the copy no longer matches its baseline is a user edit, not a failure.
					if (error instanceof LocalEditRace || await hashResource(type, destination).catch(() => undefined) !== provenance.hash) {
						report.conflicts.push({ project, type, name, reason: "local-edit-race" });
						continue;
					}
					const message = error instanceof Error ? error.message : String(error);
					report.failures.push({ project, type, name, error: message });
					warn("registry:propagation-resource-failed", { type, name, error: message });
				}
			}
		} catch (error) {
			const message = error instanceof Error ? error.message : String(error);
			report.failures.push({ project, error: message });
			warn("registry:propagation-project-failed", { error: message });
		}
	}
	return report;
}
