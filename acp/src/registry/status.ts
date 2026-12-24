import { createHash } from "node:crypto";
import { runGit } from "./git.js";
import { openRegistryLibrary } from "./library/open.js";
import { RegistryExecutor } from "./context.js";
import { ProjectContext, hasTrackableFiles, pathExists, projectArtifactDisplayName, projectArtifactLocalPath, projectArtifactRegistryPath, projectCwd, resourceKey } from "./paths.js";
import { PROJECT_DIR, SKILL_FILE, type ResourceEntry, ProjectArtifact, ProjectArtifactStatus, ProjectScope, ProjectStatusBundle, RegistryRuntime, RegistryStatus, RegistryStatusKind, RegistryUiAction, RegistryUiItem, RegistryUiSnapshot } from "./model.js";
import { hashResource, scanRegistry } from "./resource-files.js";
import { scanProjectResources } from "./linked-resources.js";
import { readProvenance } from "./provenance.js";
import { projectArtifactRevision, resolveProjectKey, resourceRevision } from "./git.js";
import { hashProjectArtifactLocal } from "./task-bundle.js";
import { loadRegistryConfig } from "./config-reader.js";
import { loadRuntimeConfig } from "./config.js";
import { resolvePublicationProjectKey, samePublication } from "./publication-location.js";
import { localTasksExist } from "./task-database.js";
import { readAgentModelOverrides, readAgentModelState } from "./agent-models.js";
import { join } from "node:path";

async function withAgentModels(cwd: string, statuses: RegistryStatus[], items: RegistryUiItem[]): Promise<RegistryUiItem[]> {
	const overrides = await readAgentModelOverrides(cwd);
	const paths = new Map(statuses.filter((status) => status.type === "agent" && status.local)
		.map((status) => [status.name, status.local!.path]));
	return Promise.all(items.map(async (item) => {
		const file = item.type === "agent" ? paths.get(item.name) : undefined;
		const agentModel = file ? await readAgentModelState(file, overrides[item.name]) : undefined;
		return agentModel ? { ...item, agentModel } : item;
	}));
}

export async function collectStatuses(executor: RegistryExecutor, project: ProjectContext, runtime: RegistryRuntime,
	preview?: { projectKey: string | undefined; hashes: Map<string, string> }): Promise<RegistryStatus[]> {
	const projectKey = preview ? preview.projectKey : await resolvePublicationProjectKey(executor, project);
	runtime = { ...runtime, ...(projectKey ? { projectKey } : {}) };
	const [remoteResources, { entries: localResources, linkIssues }, provenance] = await Promise.all([
		scanRegistry(runtime),
		scanProjectResources(project, runtime.libraryDir),
		readProvenance(project),
	]);
	const remoteMap = new Map(remoteResources.map((entry) => [resourceKey(entry.type, entry.name), entry]));
	const localMap = new Map(localResources.map((entry) => [resourceKey(entry.type, entry.name), entry]));
	const keys = new Set([...linkIssues.keys(), ...remoteMap.keys(), ...localMap.keys(), ...Object.keys(provenance.resources)]);
	const statuses: RegistryStatus[] = [];

	for (const key of [...keys].sort()) {
		const remote = remoteMap.get(key);
		const local = localMap.get(key);
		const issue = linkIssues.get(key);
		if (issue || local?.linkState) {
			const { type, name } = issue?.link ?? local!;
			const linkState = issue?.state ?? local!.linkState!;
			statuses.push({ type, name, local, remote, linkState, kind: linkState === "ok" ? "up-to-date" : "diverged" });
			continue;
		}
		const tracked = provenance.resources[key];
		const type = remote?.type ?? local?.type ?? tracked?.type;
		const name = remote?.name ?? local?.name ?? tracked?.name;
		if (!type || !name) continue;

		const resourceRuntime: RegistryRuntime = { ...runtime, publicationScope: remote?.publicationScope ?? tracked?.publicationScope ?? "global" };
		if (tracked && !samePublication(tracked, resourceRuntime)) {
			statuses.push({ type, name, kind: "registry-changed", local, remote, provenance: tracked });
			continue;
		}

		if (!local && !tracked) {
			statuses.push({ type, name, kind: "not-installed", remote });
			continue;
		}
		if (local && !tracked) {
			statuses.push({ type, name, kind: remote ? "untracked-local" : "local-only", local, remote });
			continue;
		}
		if (tracked && !local) {
			statuses.push({ type, name, kind: remote ? "missing-local" : "removed-remote", remote, provenance: tracked });
			continue;
		}
		if (!tracked || !local) continue;
		if (!remote) {
			statuses.push({ type, name, kind: "removed-remote", local, provenance: tracked });
			continue;
		}

		const [localHash, remoteRevision] = await Promise.all([
			hashResource(type, local.path),
			preview ? undefined : resourceRevision(executor, resourceRuntime, type, name),
		]);
		const localChanged = localHash !== tracked.hash;
		let remoteChanged = remoteRevision !== tracked.revision;
		let converged = false;
		if (preview || remoteChanged) {
			// A path revision also moves on content-neutral commits (scope moves in
			// another project). Only changed published bytes are a registry change.
			const remoteHash = await hashResource(type, remote.path);
			remoteChanged = remoteHash !== tracked.hash;
			converged = remoteHash === localHash;
			preview?.hashes.set(key, localHash);
		}
		const kind: RegistryStatusKind = converged
			? "up-to-date"
			: localChanged && remoteChanged
				? "diverged"
				: localChanged
					? "local-changes"
					: remoteChanged
						? "update-available"
						: "up-to-date";
		statuses.push({ type, name, kind, local, remote, provenance: tracked, remoteRevision });
	}

	return statuses;
}

export function projectArtifacts(scope: ProjectScope): ProjectArtifact[] {
	return scope === "project" ? ["tasks", "plans", "workspace"] : [scope];
}

export async function collectProjectStatuses(
	executor: RegistryExecutor,
	project: ProjectContext,
	runtime: RegistryRuntime,
): Promise<ProjectStatusBundle> {
	const cwd = projectCwd(project);
	// A catalog refresh must not create .pi before explicit project initialization.
	if (!await pathExists(join(cwd, PROJECT_DIR))) return { statuses: [] };
	let projectKey: string;
	try {
		projectKey = await resolveProjectKey(executor, cwd);
	} catch (error) {
		return { statuses: [], issue: error instanceof Error ? error.message : String(error) };
	}
	const provenance = await readProvenance(cwd);
	const statuses: ProjectArtifactStatus[] = [];
	for (const artifact of ["tasks", "plans", "workspace"] as const) {
		const localPath = projectArtifactLocalPath(cwd, artifact);
		const remotePath = projectArtifactRegistryPath(runtime.libraryDir, projectKey, artifact);
		const [localPathExists, remoteExists] = await Promise.all([
			artifact === "tasks" ? localTasksExist(cwd) : pathExists(localPath),
			pathExists(remotePath),
		]);
		const tracked = provenance.projectResources[artifact];
		const localExists = localPathExists && (
			artifact !== "plans"
			|| await hasTrackableFiles(localPath)
			|| Boolean(tracked)
		);
		if (!localExists && !remoteExists && !tracked) continue;
		if (tracked && (tracked.remote !== runtime.remote || tracked.branch !== runtime.branch || tracked.projectKey !== projectKey)) {
			statuses.push({ artifact, kind: "registry-changed", localExists, remoteExists, provenance: tracked });
			continue;
		}
		if (!localExists && !tracked) {
			statuses.push({ artifact, kind: "not-installed", localExists, remoteExists });
			continue;
		}
		if (localExists && !tracked) {
			statuses.push({ artifact, kind: remoteExists ? "untracked-local" : "local-only", localExists, remoteExists });
			continue;
		}
		if (tracked && !localExists) {
			statuses.push({ artifact, kind: remoteExists ? "missing-local" : "removed-remote", localExists, remoteExists, provenance: tracked });
			continue;
		}
		if (!tracked || !localExists) continue;
		if (!remoteExists) {
			statuses.push({ artifact, kind: "removed-remote", localExists, remoteExists, provenance: tracked });
			continue;
		}
		const [localHash, remoteRevision] = await Promise.all([
			hashProjectArtifactLocal(cwd, artifact),
			projectArtifactRevision(executor, runtime, projectKey, artifact),
		]);
		const localChanged = localHash !== tracked.hash;
		const remoteChanged = remoteRevision !== tracked.revision;
		const kind: RegistryStatusKind = localChanged && remoteChanged
			? "diverged"
			: localChanged
				? "local-changes"
				: remoteChanged
					? "update-available"
					: "up-to-date";
		statuses.push({ artifact, kind, localExists, remoteExists, provenance: tracked, remoteRevision });
	}
	return { projectKey, statuses };
}

export const STATUS_GROUP_ORDER: readonly RegistryStatusKind[] = [
	"diverged",
	"update-available",
	"local-changes",
	"missing-local",
	"registry-changed",
	"removed-remote",
	"untracked-local",
	"local-only",
	"not-installed",
	"up-to-date",
];

export function registryStatusRank(kind: RegistryStatusKind): number {
	const index = STATUS_GROUP_ORDER.indexOf(kind);
	return index < 0 ? Number.MAX_SAFE_INTEGER : index;
}

export function reusableUiActions(status: RegistryStatus, remoteConfigured = true): RegistryUiAction[] {
	if (status.linkState) {
		if (status.linkState !== "ok") return [];
		return remoteConfigured && status.remote?.path === status.local?.path
			? ["tags", "uninstall", "toggle-scope", "make-local"] : ["tags", "uninstall"];
	}
	const actions: RegistryUiAction[] = [];
	if (remoteConfigured) {
		switch (status.kind) {
			case "not-installed":
				actions.push("install");
				break;
			case "update-available":
			case "missing-local":
				actions.push("update");
				break;
			case "local-changes":
			case "local-only":
			case "untracked-local":
			case "removed-remote":
				actions.push("push");
				break;
			case "diverged":
				actions.push("merge", "mark-merged");
				break;
			case "up-to-date":
			case "registry-changed":
				break;
		}
	}
	if (status.local) actions.push("tags", "uninstall");
	if (remoteConfigured && status.remote) actions.push("toggle-scope", "make-local", "remove");
	return actions;
}

export function projectUiActions(status: ProjectArtifactStatus): RegistryUiAction[] {
	switch (status.kind) {
		case "not-installed":
		case "update-available":
		case "missing-local":
			return ["pull"];
		case "local-changes":
		case "local-only":
		case "removed-remote":
			return ["push"];
		case "untracked-local":
			return status.remoteExists ? ["push", "pull"] : ["push"];
		case "diverged":
			// The tasks database has no file-level merge; it can only adopt the registry baseline.
			return status.artifact === "tasks" ? ["mark-merged"] : ["merge", "mark-merged"];
		case "up-to-date":
		case "registry-changed":
			return [];
	}
}

function statusIcon(kind: RegistryStatusKind): string {
	switch (kind) {
		case "up-to-date": return "✓";
		case "update-available": return "↓";
		case "local-changes": return "↑";
		case "diverged": return "↕";
		case "not-installed": return "·";
		case "local-only": return "+";
		case "untracked-local": return "?";
		case "missing-local": return "!";
		case "removed-remote": return "×";
		case "registry-changed": return "!";
	}
}

function statusLabel(kind: RegistryStatusKind): string {
	switch (kind) {
		case "up-to-date": return "UP TO DATE";
		case "update-available": return "OUTDATED";
		case "local-changes": return "LOCAL CHANGES";
		case "diverged": return "CONFLICT";
		case "not-installed": return "NOT INSTALLED";
		case "local-only": return "LOCAL ONLY";
		case "untracked-local": return "UNTRACKED LOCAL";
		case "missing-local": return "MISSING LOCALLY";
		case "removed-remote": return "REMOVED FROM REGISTRY";
		case "registry-changed": return "OTHER REGISTRY";
	}
}

/** `path` is the copy the project uses; `originalPath` prefers the library publication. */
function definitionPaths({ local, remote }: RegistryStatus): Pick<RegistryUiItem, "path" | "originalPath"> {
	const file = (entry: ResourceEntry) => entry.type === "skill" ? join(entry.path, SKILL_FILE) : entry.path;
	const used = local ?? remote;
	const original = remote ?? local;
	return used && original ? { path: file(used), originalPath: file(original) } : {};
}

export function registryUiItems(
	statuses: RegistryStatus[],
	projectStatus?: ProjectStatusBundle,
	remoteConfigured = true,
): RegistryUiItem[] {
	const items: RegistryUiItem[] = [
		...statuses.map((status): RegistryUiItem => ({
			id: `${status.type}:${status.name}`,
			type: status.type,
			name: status.name,
			status: status.kind,
			statusLabel: status.linkState ? `LINK: ${status.linkState.toUpperCase()}` : statusLabel(status.kind),
			icon: statusIcon(status.kind),
			...(status.local?.description || status.remote?.description
				? { description: status.local?.description || status.remote?.description }
				: {}),
			local: Boolean(status.local),
			remote: Boolean(status.remote),
			...(status.remote ? { publicationScope: status.remote.publicationScope ?? "global" } : {}),
			tags: (status.local ?? status.remote)?.tags ?? [],
			...definitionPaths(status),
			actions: reusableUiActions(status, remoteConfigured),
		})),
		...(projectStatus?.statuses ?? []).map((status): RegistryUiItem => ({
			id: `project:${status.artifact}`,
			type: "project",
			name: projectArtifactDisplayName(status.artifact),
			artifact: status.artifact,
			status: status.kind,
			statusLabel: statusLabel(status.kind),
			icon: statusIcon(status.kind),
			local: status.localExists,
			remote: status.remoteExists,
			actions: projectUiActions(status),
		})),
	];
	return items.sort((left, right) => {
		const byStatus = registryStatusRank(left.status) - registryStatusRank(right.status);
		if (byStatus !== 0) return byStatus;
		const byName = left.name.localeCompare(right.name);
		return byName !== 0 ? byName : left.id.localeCompare(right.id);
	});
}

export async function collectLocalRegistryStatuses(project: ProjectContext): Promise<RegistryStatus[]> {
	const { entries, linkIssues } = await scanProjectResources(project);
	const statuses = entries.map((local): RegistryStatus => ({
		type: local.type, name: local.name, local,
		...(local.linkState ? { linkState: local.linkState, kind: local.linkState === "ok" ? "up-to-date" : "diverged" } : { kind: "local-only" }),
	}));
	for (const { link, state } of linkIssues.values()) {
		statuses.push({ type: link.type, name: link.name, kind: "diverged", linkState: state });
	}
	return statuses;
}

export async function catalogGeneration(executor: RegistryExecutor, cwd: string, runtime: RegistryRuntime, statuses: RegistryStatus[], key?: string) {
	const head = await runGit(executor, runtime.libraryDir, ["rev-parse", "--verify", "HEAD"], { allowFailure: true });
	const rows = [];
	for (const s of statuses) {
		rows.push([s.type, s.name, s.kind, s.linkState, s.remote?.publicationScope,
			s.kind === "local-only" && s.local ? await hashResource(s.type, s.local.path) : null]);
	}
	return createHash("sha256").update(JSON.stringify([cwd, runtime.remote, runtime.branch, key, head.stdout, rows])).digest("hex");
}

export async function collectRegistryUiSnapshot(
	executor: RegistryExecutor,
	project: ProjectContext,
	error?: string,
	options: { fetch?: boolean } = {},
): Promise<RegistryUiSnapshot> {
	const cwd = projectCwd(project);
	const config = loadRegistryConfig(cwd);
	const checkedAt = new Date().toISOString();
	if (!config.remote) {
		const statuses = await collectLocalRegistryStatuses(cwd);
		return {
			version: 1,
			configured: false,
			branch: config.branch,
			items: await withAgentModels(cwd, statuses, registryUiItems(statuses, undefined, false)),
			checkedAt,
			...(error ? { error } : {}),
		};
	}
	const runtime = loadRuntimeConfig(cwd);
	// Only an explicit Refresh goes to the network; other snapshots read the library.
	const state = await openRegistryLibrary(executor, runtime, options);
	const librarySync = state.diverged ? "Diverged · resolve before syncing"
		: state.offline ? "Offline" : state.behind ? `${state.behind} behind`
		: state.dirty ? "Local edits pending" : state.ahead ? `${state.ahead} awaiting push` : "Up to date";
	const [statuses, projectStatus] = await Promise.all([
		collectStatuses(executor, cwd, runtime),
		collectProjectStatuses(executor, cwd, runtime),
	]);
	// A missing project key only disables project-scoped artifacts, not resources.
	const snapshotError = error && error !== projectStatus.issue ? error : undefined;
	return {
		version: 1,
		configured: true,
		generation: await catalogGeneration(executor, cwd, runtime, statuses, projectStatus.projectKey),
		linksEnabled: config.linkPublications !== false,
		librarySync,
		remote: runtime.remote,
		branch: runtime.branch,
		...(projectStatus.projectKey ? { projectKey: projectStatus.projectKey } : {}),
		...(projectStatus.issue ? { projectIssue: projectStatus.issue } : {}),
		items: await withAgentModels(cwd, statuses, registryUiItems(statuses, projectStatus)),
		checkedAt,
		...(snapshotError ? { error: snapshotError } : {}),
	};
}
