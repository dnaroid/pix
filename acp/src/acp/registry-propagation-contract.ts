/**
 * Clean-update propagation to other known projects (decision 0081).
 * Dependency-free: Desktop imports it directly.
 */
export const PIX_REGISTRY_PROPAGATE_METHOD = "pix/registry/propagate";
export const MAX_PROPAGATION_PROJECTS = 100;
export const MAX_PROPAGATION_RESOURCES = 200;

const MAX_PATH = 32_768;
const SAFE_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

export type RegistryPropagationResource = { readonly type: "skill" | "agent"; readonly name: string };

export interface RegistryPropagateRequest {
	readonly cwd: string;
	/** Other known project roots; the source workspace is skipped. */
	readonly projects: readonly string[];
	/** Limit to these resources; omitted means every clean update. */
	readonly resources?: readonly RegistryPropagationResource[];
}

/** `local-changes`: the copy diverged; `local-edit-race`: it was edited during the apply. */
export type RegistryPropagationConflictReason = "local-changes" | "local-edit-race";

export interface RegistryPropagationReport {
	readonly updated: ReadonlyArray<RegistryPropagationResource & { readonly project: string }>;
	readonly conflicts: ReadonlyArray<RegistryPropagationResource & { readonly project: string; readonly reason: RegistryPropagationConflictReason }>;
	readonly failures: ReadonlyArray<{ readonly project: string; readonly error: string; readonly type?: "skill" | "agent"; readonly name?: string }>;
	/** Missing or unreadable project roots, skipped without failing the batch. */
	readonly unavailable: readonly string[];
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isPath(value: unknown): value is string {
	return typeof value === "string" && value.trim().length > 0 && value.length <= MAX_PATH;
}

function isResource(value: unknown): value is RegistryPropagationResource {
	return isRecord(value) && (value.type === "skill" || value.type === "agent")
		&& typeof value.name === "string" && SAFE_NAME.test(value.name) && !value.name.includes("..");
}

export function parseRegistryPropagateRequest(value: unknown): RegistryPropagateRequest | undefined {
	if (!isRecord(value) || !isPath(value.cwd) || !Array.isArray(value.projects)) return undefined;
	if (value.projects.length > MAX_PROPAGATION_PROJECTS || !value.projects.every(isPath)) return undefined;
	if (value.resources !== undefined) {
		if (!Array.isArray(value.resources) || value.resources.length > MAX_PROPAGATION_RESOURCES
			|| !value.resources.every(isResource)) return undefined;
	}
	return {
		cwd: value.cwd,
		projects: [...value.projects],
		...(value.resources ? { resources: value.resources.map(({ type, name }) => ({ type, name })) } : {}),
	};
}

export function parseRegistryPropagationReport(value: unknown): RegistryPropagationReport | undefined {
	if (!isRecord(value)) return undefined;
	const { updated, conflicts, failures, unavailable } = value;
	if (!Array.isArray(updated) || !Array.isArray(conflicts) || !Array.isArray(failures) || !Array.isArray(unavailable)) return undefined;
	if (!updated.every((entry) => isResource(entry) && isPath((entry as Record<string, unknown>).project))) return undefined;
	if (!conflicts.every((entry) => isResource(entry) && isPath((entry as Record<string, unknown>).project)
		&& ["local-changes", "local-edit-race"].includes(String((entry as Record<string, unknown>).reason)))) return undefined;
	if (!failures.every((entry) => isRecord(entry) && isPath(entry.project) && typeof entry.error === "string")) return undefined;
	if (!unavailable.every(isPath)) return undefined;
	return value as unknown as RegistryPropagationReport;
}
