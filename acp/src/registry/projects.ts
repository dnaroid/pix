import { commitLibraryPaths } from "./library/writer.js";
import { openRegistryLibrary } from "./library/open.js";
import { RegistryContext, RegistryExecutor, confirmOverwrite, notify } from "./context.js";
import { PROJECT_PLANS_DIR, PROJECT_TASKS_FILE, PROJECT_WORKSPACE_FILE, ProjectArtifact, ProjectScope } from "./model.js";
import { loadRuntimeConfig } from "./config.js";
import { projectArtifactRevision, resolveProjectKey, runGit } from "./git.js";
import { projectArtifacts } from "./status.js";
import { clearProjectProvenanceEntries, readProvenance, recordProjectProvenance } from "./provenance.js";
import { projectArtifactRelativePaths, hasTrackableFiles, pathExists, projectArtifactDisplayName, projectArtifactLocalPath, projectArtifactRegistryPath } from "./paths.js";
import { hashProjectArtifactLocal, hashProjectArtifactRemote, replaceLocalTaskBundle, replaceRemoteTaskBundle } from "./task-bundle.js";
import { assertSafeTree } from "./protected-files.js";
import { promises as fs } from "node:fs";
import { replaceLocalPlans, replaceResource } from "./resource-files.js";
import { localTasksExist } from "./task-database.js";
import { replaceLocalWorkspace } from "./workspace-file.js";
import { DIVERGED_GUIDANCE } from "./merge.js";

export async function pushProjectState(executor: RegistryExecutor, ctx: RegistryContext, scope: ProjectScope, silent = false): Promise<void> {
	const runtime = loadRuntimeConfig(ctx.cwd);
	await openRegistryLibrary(executor, runtime, { fetch: true });
	const projectKey = await resolveProjectKey(executor, ctx.cwd);
	const requested = projectArtifacts(scope);
	const provenance = await readProvenance(ctx);
	const targets: Array<{ artifact: ProjectArtifact; deleteRemote: boolean }> = [];
	const alreadyAbsent: ProjectArtifact[] = [];
	for (const artifact of requested) {
		const localPath = projectArtifactLocalPath(ctx.cwd, artifact);
		if (artifact === "tasks" ? await localTasksExist(ctx.cwd) : await pathExists(localPath)) {
			if (artifact === "plans" && !(await hasTrackableFiles(localPath))) {
				const tracked = provenance.projectResources[artifact];
				if (tracked && (tracked.remote !== runtime.remote || tracked.branch !== runtime.branch || tracked.projectKey !== projectKey)) {
					throw new Error(`${artifact} state is tracked under another registry/branch/project key. Check Registry before pushing.`);
				}
				// Only a previously tracked plan set can be deleted by an empty
				// canonical plan directory. A scratch-only scaffold must not
				// delete an unrelated remote publication on background sync.
				if (tracked && await pathExists(projectArtifactRegistryPath(runtime.libraryDir, projectKey, artifact))) {
					targets.push({ artifact, deleteRemote: true });
				} else {
					alreadyAbsent.push(artifact);
				}
				continue;
			}
			targets.push({ artifact, deleteRemote: false });
		} else if (scope !== "project") {
			throw new Error(`Project .pi/${projectArtifactDisplayName(artifact)} does not exist.`);
		}
	}
	if (targets.length === 0) {
		ctx.review?.beforeWrite();
		await clearProjectProvenanceEntries(ctx, alreadyAbsent);
		if (silent) return;
		if (scope === "plans" && alreadyAbsent.includes("plans")) {
			notify(ctx, `Project registry already has no ${PROJECT_PLANS_DIR}/ state for ${projectKey}.`);
		} else {
			notify(ctx, `No .pi/${PROJECT_TASKS_FILE}, .pi/${PROJECT_PLANS_DIR}/, or .pi/${PROJECT_WORKSPACE_FILE} state exists to push.`);
		}
		return;
	}

	const localHashes = new Map<ProjectArtifact, string>();
	const revisions = new Map<ProjectArtifact, string | undefined>();
	const overwriteConflicts: ProjectArtifact[] = [];
	for (const { artifact, deleteRemote } of targets) {
		const remotePath = projectArtifactRegistryPath(runtime.libraryDir, projectKey, artifact);
		const tracked = provenance.projectResources[artifact];
		if (tracked && (tracked.remote !== runtime.remote || tracked.branch !== runtime.branch || tracked.projectKey !== projectKey)) {
			throw new Error(`${artifact} state is tracked under another registry/branch/project key. Check Registry before pushing.`);
		}
		const remoteExists = await pathExists(remotePath);
		const remoteRevision = remoteExists
			? await projectArtifactRevision(executor, runtime, projectKey, artifact)
			: undefined;
		revisions.set(artifact, remoteRevision);
		if (tracked && remoteRevision && remoteRevision !== tracked.revision) {
			throw new Error(`${artifact} state changed in the registry since revision ${tracked.revision.slice(0, 8)}. ${artifact === "tasks"
				? "Pull it, or choose Mark as merged to keep the local tasks."
				: DIVERGED_GUIDANCE}`);
		}
		const localHash = await hashProjectArtifactLocal(ctx.cwd, artifact);
		if (!tracked && remoteExists && (deleteRemote || await hashProjectArtifactRemote(runtime, projectKey, artifact) !== localHash)) {
			overwriteConflicts.push(artifact);
		}
		localHashes.set(artifact, localHash);
	}

	if (overwriteConflicts.length > 0) {
		const names = overwriteConflicts.join(", ");
		if (silent) throw new Error(`Project state needs review: untracked remote state exists for ${names}. Pull or resolve it before syncing.`);
		const confirmed = await confirmOverwrite(
			ctx,
			"Project state already exists in registry",
			`Overwrite untracked remote project state for: ${names}?`,
			[runtime, projectKey, targets, alreadyAbsent, [...localHashes], [...revisions], provenance.projectResources,
				await Promise.all(targets.map(async ({ artifact }) => await pathExists(projectArtifactRegistryPath(runtime.libraryDir, projectKey, artifact))
					? hashProjectArtifactRemote(runtime, projectKey, artifact) : null))],
		);
		if (!confirmed) throw new Error(`Project state push cancelled because remote state already exists for: ${names}.`);
	}

	ctx.review?.beforeWrite();
	for (const { artifact, deleteRemote } of targets) {
		const localPath = projectArtifactLocalPath(ctx.cwd, artifact);
		const remotePath = projectArtifactRegistryPath(runtime.libraryDir, projectKey, artifact);
		if (deleteRemote) await assertSafeTree(remotePath);
		if (deleteRemote) await fs.rm(remotePath, { recursive: true, force: true });
		else if (artifact === "tasks") await replaceRemoteTaskBundle(ctx.cwd, runtime, projectKey, localHashes.get(artifact));
		else await replaceResource(localPath, remotePath, artifact === "plans" ? "plans" : "resource");
	}
	const roots = targets.flatMap(({ artifact }) => projectArtifactRelativePaths(projectKey, artifact));
	const status = await runGit(executor, runtime.libraryDir, ["status", "--porcelain", "-z", "--no-renames", "--untracked-files=all", "--", ...roots]);
	const changed = status.stdout.split("\0").filter(Boolean).map(row => row.slice(3));
	if (changed.length) {
		await runGit(executor, runtime.libraryDir, ["add", "-A", "--", ...changed]);
		await commitLibraryPaths(executor, runtime, changed, `Sync project state ${projectKey}`);
	}

	const removedArtifacts = [...alreadyAbsent];
	for (const { artifact, deleteRemote } of targets) {
		if (deleteRemote) {
			removedArtifacts.push(artifact);
			continue;
		}
		const revision = await projectArtifactRevision(executor, runtime, projectKey, artifact);
		if (!revision) throw new Error(`Cannot determine registry revision for project ${artifact} state.`);
		await recordProjectProvenance(ctx, runtime, projectKey, artifact, revision, localHashes.get(artifact)!);
	}
	await clearProjectProvenanceEntries(ctx, removedArtifacts);
	const targetNames = targets.map(({ artifact }) => artifact);
	if (!silent) notify(ctx, `${changed.length ? "Pushed" : "Project registry already matches"} ${targetNames.join(" + ")} for ${projectKey}.`);
}

export async function pullProjectState(executor: RegistryExecutor, ctx: RegistryContext, scope: ProjectScope): Promise<void> {
	const runtime = loadRuntimeConfig(ctx.cwd);
	await openRegistryLibrary(executor, runtime, { fetch: true });
	const projectKey = await resolveProjectKey(executor, ctx.cwd);
	const requested = projectArtifacts(scope);
	const targets: ProjectArtifact[] = [];
	for (const artifact of requested) {
		if (await pathExists(projectArtifactRegistryPath(runtime.libraryDir, projectKey, artifact))) targets.push(artifact);
		else if (scope !== "project") throw new Error(`Registry has no ${artifact} state for project ${projectKey}.`);
	}
	if (targets.length === 0) {
		notify(ctx, `Registry has no ${PROJECT_TASKS_FILE}, ${PROJECT_PLANS_DIR}/, or ${PROJECT_WORKSPACE_FILE} state for project ${projectKey}.`);
		return;
	}

	const provenance = await readProvenance(ctx);
	const metadata = new Map<ProjectArtifact, { remoteRevision: string; remoteHash: string }>();
	const observedLocalHashes = new Map<ProjectArtifact, string>();
	const overwriteConflicts: ProjectArtifact[] = [];
	for (const artifact of targets) {
		const localPath = projectArtifactLocalPath(ctx.cwd, artifact);
		const tracked = provenance.projectResources[artifact];
		if (tracked && (tracked.remote !== runtime.remote || tracked.branch !== runtime.branch || tracked.projectKey !== projectKey)) {
			throw new Error(`${artifact} state is tracked under another registry/branch/project key. Check Registry before pulling.`);
		}
		const remoteRevision = await projectArtifactRevision(executor, runtime, projectKey, artifact);
		if (!remoteRevision) throw new Error(`Cannot determine registry revision for project ${artifact} state.`);
		const remoteHash = await hashProjectArtifactRemote(runtime, projectKey, artifact);
		if (artifact === "tasks" ? await localTasksExist(ctx.cwd) : await pathExists(localPath)) {
			const localHash = await hashProjectArtifactLocal(ctx.cwd, artifact);
			observedLocalHashes.set(artifact, localHash);
			if (tracked && localHash !== tracked.hash) {
				throw new Error(`Project ${artifact} state has local changes. ${remoteRevision === tracked.revision
					? "Push them before pulling."
					: artifact === "tasks" ? "Choose Mark as merged to keep the local tasks, then Push." : DIVERGED_GUIDANCE}`);
			}
			if (!tracked && localHash !== remoteHash) overwriteConflicts.push(artifact);
		}
		metadata.set(artifact, { remoteRevision, remoteHash });
	}

	if (overwriteConflicts.length > 0) {
		const names = overwriteConflicts.join(", ");
		const confirmed = await confirmOverwrite(
			ctx,
			"Local project state already exists",
			`Overwrite untracked local project state from the registry for: ${names}?`,
			[runtime, projectKey, [...metadata], [...observedLocalHashes], provenance.projectResources],
		);
		if (!confirmed) throw new Error(`Project state pull cancelled because local state already exists for: ${names}.`);
	}

	ctx.review?.beforeWrite();
	for (const artifact of targets) {
		const localPath = projectArtifactLocalPath(ctx.cwd, artifact);
		const remotePath = projectArtifactRegistryPath(runtime.libraryDir, projectKey, artifact);
		let installedWorkspaceHash: string | undefined;
		if (artifact === "tasks") await replaceLocalTaskBundle(ctx.cwd, runtime, projectKey,
			observedLocalHashes.get(artifact), metadata.get(artifact)?.remoteHash);
		else if (artifact === "plans") await replaceLocalPlans(remotePath, localPath);
		else installedWorkspaceHash = await replaceLocalWorkspace(ctx.cwd, remotePath, observedLocalHashes.get(artifact));
		const item = metadata.get(artifact)!;
		const localHash = installedWorkspaceHash ?? await hashProjectArtifactLocal(ctx.cwd, artifact);
		await recordProjectProvenance(ctx, runtime, projectKey, artifact, item.remoteRevision, localHash);
	}
	notify(ctx, `Pulled ${targets.join(" + ")} for ${projectKey}. Reloading project state…`);
}
