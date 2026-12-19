import { commitLibraryPaths } from "./library/writer.js";
import { openRegistryLibrary } from "./library/open.js";
import { RegistryContext, RegistryExecutor, confirmOverwrite, notify } from "./context.js";
import { RegistryRuntime, ResourceType, SKILL_FILE } from "./model.js";
import { pathExists, projectResourcePath, registryResourcePath, registryResourceRelativePath, resourceKey, validateName } from "./paths.js";
import { dirname, join, relative } from "node:path";
import { assertSafeResource, agentCompanion, agentCompanionStat, agentGitPaths, assertValidAgentDefinition, copyTree, hashResource, replaceAgent, replaceResource, reviewResource } from "./resource-files.js";
import { resourceRevision, runGit } from "./git.js";
import { clearResourceProvenance, readProvenance, recordProvenance } from "./provenance.js";
import { loadRuntimeConfig } from "./config.js";
import { promises as fs } from "node:fs";
import { assertOtherProjectsAbsent, samePublication, selectPublicationRuntime } from "./publication-location.js";
import { acpFileLogger } from "../logging.js";
import { DIVERGED_GUIDANCE } from "./merge.js";
import { loadRegistryConfig } from "./config-reader.js";
import { inspectLink, linkLocationOf, linkResource, linkedEntry, projectsLinking, recoverPendingLinkTransaction, unlinkResource } from "./links.js";

/** Explicit false keeps copies on install and publish. */
function linkPublications(cwd: string): boolean {
	return loadRegistryConfig(cwd).linkPublications !== false;
}

export async function installResourceWithRuntime(
	executor: RegistryExecutor,
	ctx: RegistryContext,
	runtime: RegistryRuntime,
	type: ResourceType,
	name: string,
	beforeWrite?: () => Promise<void>,
	allowOverwrite = true,
): Promise<void> {
	validateName(name);
	if (await linkedEntry(ctx, type, name)) throw new Error("Cannot overwrite a managed link. Resolve or unlink it first.");
	const source = registryResourcePath(runtime.libraryDir, type, name, runtime);
	if (!(await pathExists(source))) throw new Error(`${type} "${name}" does not exist in the registry.`);
	if (type === "skill" && !(await pathExists(join(source, SKILL_FILE)))) throw new Error(`Registry skill "${name}" is missing ${SKILL_FILE}.`);
	if (type === "agent") await assertValidAgentDefinition(source, name);
	const destination = projectResourcePath(ctx, type, name);
	const revision = await resourceRevision(executor, runtime, type, name);
	if (allowOverwrite && await pathExists(destination)) {
		const confirmed = await confirmOverwrite(ctx, "Resource already exists", `Overwrite project ${type} "${name}" from the registry?`,
			[runtime, revision, await hashResource(type, source), await reviewResource(type, destination)]);
		if (!confirmed) throw new Error(`Project ${type} "${name}" already exists; install cancelled.`);
	}
	ctx.review?.beforeWrite();
	if (!revision) throw new Error(`Cannot determine registry revision for ${type} "${name}".`);
	if (beforeWrite) await beforeWrite();
	if (!allowOverwrite) {
		await hashResource(type, source);
		const parent = dirname(destination);
		for (const directory of [dirname(parent), parent]) {
			try { await fs.mkdir(directory); }
			catch (error) { if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error; }
			if (!(await fs.lstat(directory)).isDirectory()) throw new Error(`Registry destination must be a real directory: ${directory}`);
		}
		const tracked = (await readProvenance(ctx)).resources[resourceKey(type, name)];
		if (tracked && samePublication(tracked, runtime) && await pathExists(destination)
			&& tracked.hash === await hashResource(type, destination)) return;
		for (const path of type === "agent" ? [destination, agentCompanion(destination)] : [destination]) {
			try { await fs.lstat(path); }
			catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") continue; throw error; }
			throw new Error(`Project ${type} "${name}" already exists; setup cannot replace it.`);
		}
		const created: Array<{ path: string; directory: boolean }> = [];
		const recordCreated = (path: string, directory: boolean) => { created.push({ path, directory }); };
		try {
			await beforeWrite?.();
			await copyTree(source, destination, "", "new-resource", recordCreated);
			if (type === "agent" && await agentCompanionStat(source)) {
				await copyTree(agentCompanion(source), agentCompanion(destination), "", "new-resource", recordCreated);
			}
			await recordProvenance(ctx, runtime, type, name, revision, await hashResource(type, destination));
		} catch (error) {
			for (const entry of created.reverse()) {
				try {
					if (entry.directory) await fs.rmdir(entry.path);
					else await fs.unlink(entry.path);
				} catch (cleanupError) {
					const code = (cleanupError as NodeJS.ErrnoException).code;
					if (code !== "ENOENT") {
						try { await acpFileLogger.log("warn", "registry:install-rollback-failed", { code }); } catch { /* Keep the original error. */ }
					}
				}
			}
			throw error;
		}
		return;
	}
	if (type === "agent") await replaceAgent(source, destination);
	else await replaceResource(source, destination);
	await recordProvenance(ctx, runtime, type, name, revision, await hashResource(type, destination));
}

/** Both single and batch installs require a published revision and bind Project links to their key. */
export async function installLinkedResource(
	executor: RegistryExecutor, ctx: RegistryContext, runtime: RegistryRuntime, type: ResourceType, name: string,
	options: { preflight?: boolean; signal?: AbortSignal } = {},
): Promise<void> {
	const revision = await resourceRevision(executor, runtime, type, name);
	if (!revision) throw new Error(`Cannot determine registry revision for ${type} "${name}".`);
	await linkResource(executor, ctx, type, name, linkLocationOf(runtime), runtime.libraryDir, options);
	if (!options.preflight && runtime.publicationScope === "project") {
		const source = registryResourcePath(runtime.libraryDir, type, name, runtime);
		await recordProvenance(ctx, runtime, type, name, revision, await hashResource(type, source));
	}
}

export async function installResource(
	executor: RegistryExecutor, ctx: RegistryContext, type: ResourceType, name: string,
	action: "install" | "install-global", signal: AbortSignal,
): Promise<void> {
	validateName(name);
	let runtime = loadRuntimeConfig(ctx.cwd);
	await openRegistryLibrary(executor, runtime, { fetch: true });
	await recoverPendingLinkTransaction(ctx, runtime.libraryDir);
	runtime = await selectPublicationRuntime(executor, ctx, runtime, type, name);
	const globalOnly = action === "install-global";
	if (globalOnly && runtime.publicationScope !== "global") throw new Error(`Global ${type} "${name}" is no longer available.`);
	if (linkPublications(ctx.cwd)) {
		ctx.review?.beforeWrite();
		await installLinkedResource(executor, ctx, runtime, type, name, { signal });
		notify(ctx, `Linked ${type} "${name}" to the Registry library.`);
		return;
	}
	await installResourceWithRuntime(executor, ctx, runtime, type, name, async () => signal.throwIfAborted(), !globalOnly);
	const destination = projectResourcePath(ctx, type, name);
	notify(ctx, `Installed ${type} "${name}" → ${relative(ctx.cwd, destination)}.`);
}

export async function updateResourceWithRuntime(
	executor: RegistryExecutor,
	ctx: RegistryContext,
	runtime: RegistryRuntime,
	type: ResourceType,
	name: string,
	beforeWrite?: () => Promise<void>,
): Promise<"updated" | "current"> {
	validateName(name);
	const provenance = await readProvenance(ctx);
	if (provenance.links[resourceKey(type, name)]) throw new Error("Cannot update a managed link as a project copy.");
	const tracked = provenance.resources[resourceKey(type, name)];
	if (!tracked) throw new Error(`${type} "${name}" is not tracked by the registry. Install it first.`);
	if (!samePublication(tracked, runtime)) {
		throw new Error(`${type} "${name}" was installed from ${tracked.remote} (${tracked.branch}); current registry is ${runtime.remote} (${runtime.branch}).`);
	}
	const source = registryResourcePath(runtime.libraryDir, type, name, runtime);
	if (!(await pathExists(source))) throw new Error(`${type} "${name}" was removed from the registry.`);
	const remoteRevision = await resourceRevision(executor, runtime, type, name);
	if (!remoteRevision) throw new Error(`Cannot determine registry revision for ${type} "${name}".`);
	const destination = projectResourcePath(ctx, type, name);
	if (await pathExists(destination)) {
		const localHash = await hashResource(type, destination);
		if (localHash !== tracked.hash) {
			// Local edits that already match the publication: adopt it as the baseline.
			if (localHash === await hashResource(type, source)) {
				if (beforeWrite) await beforeWrite();
				await recordProvenance(ctx, runtime, type, name, remoteRevision, localHash);
				return "current";
			}
			throw new Error(`${type} "${name}" has local changes and the registry copy also changed. ${DIVERGED_GUIDANCE}`);
		}
	}
	if (remoteRevision === tracked.revision && await pathExists(destination)) return "current";
	if (beforeWrite) await beforeWrite();
	if (type === "agent") await replaceAgent(source, destination);
	else await replaceResource(source, destination);
	await recordProvenance(ctx, runtime, type, name, remoteRevision, await hashResource(type, destination));
	return "updated";
}

export async function updateResource(executor: RegistryExecutor, ctx: RegistryContext, type: ResourceType, name: string): Promise<"updated" | "current"> {
	let runtime = loadRuntimeConfig(ctx.cwd);
	await openRegistryLibrary(executor, runtime, { fetch: true });
	runtime = await selectPublicationRuntime(executor, ctx, runtime, type, name);
	return updateResourceWithRuntime(executor, ctx, runtime, type, name);
}

export async function pushResourceWithRuntime(
	executor: RegistryExecutor,
	ctx: RegistryContext,
	runtime: RegistryRuntime,
	type: ResourceType,
	name: string,
): Promise<{ changed: boolean; revision?: string | undefined }> {
	validateName(name);
	const source = projectResourcePath(ctx, type, name);
	if (!(await pathExists(source))) throw new Error(`Project ${type} "${name}" does not exist.`);
	if (type === "skill" && !(await pathExists(join(source, SKILL_FILE)))) throw new Error(`Project skill "${name}" is missing ${SKILL_FILE}.`);
	if (type === "agent") await assertValidAgentDefinition(source, name);
	const destination = registryResourcePath(runtime.libraryDir, type, name, runtime);
	const provenance = await readProvenance(ctx);
	const tracked = provenance.resources[resourceKey(type, name)];
	const remoteExists = await pathExists(destination);
	if (!remoteExists && runtime.publicationScope !== "project") await assertOtherProjectsAbsent(runtime, type, name);
	const remoteRevision = remoteExists ? await resourceRevision(executor, runtime, type, name) : undefined;

	// A moved path revision alone (e.g. a scope move from another project) is not
	// a registry change; refuse only when the published bytes left the baseline.
	if (tracked && samePublication(tracked, runtime) && remoteRevision && remoteRevision !== tracked.revision
		&& await hashResource(type, destination) !== tracked.hash) {
		const localChangedSinceBaseline = await hashResource(type, source) !== tracked.hash;
		throw new Error(`${type} "${name}" changed in the registry since revision ${tracked.revision.slice(0, 8)}. ${localChangedSinceBaseline ? DIVERGED_GUIDANCE : "Update it before pushing."}`);
	}

	await assertSafeResource(type, source);
	const localHash = await hashResource(type, source);
	if ((!tracked || !samePublication(tracked, runtime)) && remoteExists) {
		const remoteHash = await hashResource(type, destination);
		if (remoteHash !== localHash) {
			const confirmed = await confirmOverwrite(ctx, "Registry resource already exists", `Overwrite registry ${type} "${name}" with this project's untracked copy?`,
				[runtime, remoteRevision, localHash, await reviewResource(type, destination), linkPublications(ctx.cwd)]);
			if (!confirmed) throw new Error(`Registry ${type} "${name}" already exists; push cancelled.`);
		}
	}

	ctx.review?.beforeWrite();
	if (type === "agent") await replaceAgent(source, destination);
	else await replaceResource(source, destination);
	const rel = registryResourceRelativePath(type, name, runtime);
	const paths = type === "agent" ? await agentGitPaths(executor, runtime, name) : [rel];
	await runGit(executor, runtime.libraryDir, ["add", "-A", "--", ...paths]);
	const changed = (await runGit(executor, runtime.libraryDir, ["status", "--porcelain", "--", ...paths])).stdout.trim();
	if (!changed) {
		const revision = remoteRevision ?? await resourceRevision(executor, runtime, type, name);
		if (revision) await recordProvenance(ctx, runtime, type, name, revision, localHash);
		return { changed: false, revision };
	}

	const verb = remoteExists ? "Update" : "Add";
	const revision = await commitLibraryPaths(executor, runtime, paths, `${verb} ${type} ${name}`);
	await recordProvenance(ctx, runtime, type, name, revision, localHash);
	return { changed: true, revision };
}

export async function pushResource(executor: RegistryExecutor, ctx: RegistryContext, type: ResourceType, name: string): Promise<void> {
	let runtime = loadRuntimeConfig(ctx.cwd);
	await openRegistryLibrary(executor, runtime, { fetch: true });
	await recoverPendingLinkTransaction(ctx, runtime.libraryDir);
	const link = await linkedEntry(ctx, type, name);
	if (link) {
		const state = await inspectLink(ctx, link, runtime.libraryDir);
		if (state !== "ok") throw new Error(`Cannot publish: managed link is ${state}. Resolve the conflict first.`);
		notify(ctx, `${type} "${name}" is linked to the library; edits through the link are committed by library sync.`);
		return;
	}
	runtime = await selectPublicationRuntime(executor, ctx, runtime, type, name, "project");
	const result = await pushResourceWithRuntime(executor, ctx, runtime, type, name);
	const linked = linkPublications(ctx.cwd) && await adoptPublishedCopy(executor, ctx, runtime, type, name);
	const suffix = linked ? " The project copy is now a library link." : "";
	if (!result.changed) {
		notify(ctx, `${type} "${name}" already matches the registry.${suffix}`);
		return;
	}
	const revision = result.revision;
	if (!revision) throw new Error(`Cannot determine pushed registry revision for ${type} "${name}".`);
	notify(ctx, `Pushed ${type} "${name}" to ${runtime.remote} (${runtime.branch}) at ${revision.slice(0, 8)}.${suffix}`);
}

/**
 * Replace the just-published project copy with a library link. The publish
 * itself already succeeded, so a refusal (hash drift, Git guard, foreign path)
 * keeps the copy and is reported as a warning rather than failing the push.
 */
async function adoptPublishedCopy(executor: RegistryExecutor, ctx: RegistryContext, runtime: RegistryRuntime, type: ResourceType, name: string): Promise<boolean> {
	try {
		await linkResource(executor, ctx, type, name, linkLocationOf(runtime), runtime.libraryDir, { adopt: true });
		return true;
	} catch (error) {
		const message = error instanceof Error ? error.message : String(error);
		void acpFileLogger.log("warn", "registry:link-after-publish-failed", { type, name, error: message }).catch(() => undefined);
		if (ctx.hasUI) ctx.ui.notify(`Published ${type} "${name}", but kept the project copy: ${message}`, "warning");
		return false;
	}
}

export async function removeResourceWithRuntime(
	executor: RegistryExecutor,
	ctx: RegistryContext,
	runtime: RegistryRuntime,
	type: ResourceType,
	name: string,
	options: { confirm?: boolean } = {},
): Promise<string> {
	validateName(name);
	const target = registryResourcePath(runtime.libraryDir, type, name, runtime);
	if (!(await pathExists(target))) throw new Error(`Registry ${type} "${name}" does not exist.`);
	if (options.confirm !== false && ctx.hasUI) {
		const confirmed = await confirmOverwrite(
			ctx,
			"Remove registry resource",
			`Remove ${type} "${name}" from the registry? The project copy, if any, will be kept.`,
			[runtime, await resourceRevision(executor, runtime, type, name), await reviewResource(type, target)],
		);
		if (!confirmed) throw new Error(`Registry ${type} "${name}" removal cancelled.`);
	}

	// Removing a linked publication would leave broken links in other projects.
	const linking = await projectsLinking(ctx.cwd, type, name, linkLocationOf(runtime), runtime.libraryDir);
	if (linking.length) {
		throw new Error(`Registry ${type} "${name}" is linked by ${linking.length} project(s) (${linking.join(", ")}). Make it local or uninstall it there first; nothing was removed.`);
	}
	const rel = registryResourceRelativePath(type, name, runtime);
	const paths = type === "agent" ? await agentGitPaths(executor, runtime, name) : [rel];
	await assertSafeResource(type, target);
	await fs.rm(target, { recursive: type === "skill", force: false });
	if (type === "agent") await fs.rm(agentCompanion(target), { recursive: true, force: true });
	await runGit(executor, runtime.libraryDir, ["add", "-A", "--", ...paths]);
	const changed = (await runGit(executor, runtime.libraryDir, ["status", "--porcelain", "--", ...paths])).stdout.trim();
	if (!changed) throw new Error(`Registry ${type} "${name}" could not be staged for removal.`);
	return commitLibraryPaths(executor, runtime, paths, `Remove ${type} ${name}`);
}

export async function removeResource(executor: RegistryExecutor, ctx: RegistryContext, type: ResourceType, name: string): Promise<void> {
	let runtime = loadRuntimeConfig(ctx.cwd);
	await openRegistryLibrary(executor, runtime, { fetch: true });
	runtime = await selectPublicationRuntime(executor, ctx, runtime, type, name);
	const revision = await removeResourceWithRuntime(executor, ctx, runtime, type, name);
	notify(ctx, `Removed ${type} "${name}" from ${runtime.remote} (${runtime.branch}) at ${revision.slice(0, 8)}. Project copies were kept.`);
}

export async function makeResourceLocal(executor: RegistryExecutor, ctx: RegistryContext, type: ResourceType, name: string): Promise<void> {
	validateName(name);
	let runtime = loadRuntimeConfig(ctx.cwd);
	await openRegistryLibrary(executor, runtime, { fetch: true });
	runtime = await selectPublicationRuntime(executor, ctx, runtime, type, name);
	if (!(await pathExists(registryResourcePath(runtime.libraryDir, type, name, runtime)))) throw new Error(`${type} "${name}" is not published.`);
	await recoverPendingLinkTransaction(ctx, runtime.libraryDir);
	const entry = await linkedEntry(ctx, type, name);
	const publication = registryResourcePath(runtime.libraryDir, type, name, runtime);
	const evidence = [runtime, await resourceRevision(executor, runtime, type, name), await reviewResource(type, publication)];
	if (entry) {
		if (entry.target !== registryResourceRelativePath(type, name, runtime)) throw new Error("Publication changed. Review the link first.");
		if (!await confirmOverwrite(ctx, "Make resource local", `Replace the library link for ${type} "${name}" with a project copy? The publication stays in the library.`,
			[...evidence, entry, await inspectLink(ctx, entry, runtime.libraryDir)])) throw new Error("Make local cancelled.");
		await unlinkResource(ctx, type, name, runtime.libraryDir, { materialize: true });
		notify(ctx, `Made ${type} "${name}" local. The library publication was kept.`);
		return;
	}
	const confirmed = await confirmOverwrite(ctx, "Make resource local", `Unpublish ${type} "${name}" from the shared Git registry? A copy will be kept in this project. Other project copies are unchanged.`,
		[...evidence, await reviewResource(type, projectResourcePath(ctx, type, name))]);
	if (!confirmed) throw new Error("Make local cancelled.");
	// Never remove the last copy: install first if this project has none.
	const local = projectResourcePath(ctx, type, name);
	if (!(await pathExists(local))) await installResourceWithRuntime(executor, ctx, runtime, type, name);
	// An existing broken copy must not cause the usable registry copy to be lost.
	// Refuse rather than repairing it implicitly and overwriting local work.
	if (type === "skill" && !(await pathExists(join(local, SKILL_FILE)))) {
		throw new Error(`Project skill "${name}" is missing ${SKILL_FILE}; publication was kept. Repair the local copy before making it local.`);
	}
	if (type === "agent") await assertValidAgentDefinition(local, name);
	const revision = await removeResourceWithRuntime(executor, ctx, runtime, type, name, { confirm: false });
	// Retain an explicit removal marker so background sync cannot republish it.
	await recordProvenance(ctx, runtime, type, name, revision, await hashResource(type, local));
	notify(ctx, `Made ${type} "${name}" local. Project copies were kept.`);
}

export async function uninstallResource(
	ctx: RegistryContext,
	type: ResourceType,
	name: string,
	options: { confirm?: boolean } = {},
): Promise<void> {
	validateName(name);
	const target = projectResourcePath(ctx, type, name);
	await recoverPendingLinkTransaction(ctx);
	const entry = await linkedEntry(ctx, type, name);
	if (entry) {
		if (options.confirm !== false && ctx.hasUI
			&& !await confirmOverwrite(ctx, "Uninstall local resource", `Remove the library link for ${type} "${name}" from this project? The library copy will be kept.`,
				[entry, await inspectLink(ctx, entry)])) {
			throw new Error(`Local ${type} "${name}" uninstall cancelled.`);
		}
		await unlinkResource(ctx, type, name); // Removes only exact links, never library content.
		notify(ctx, `Uninstalled linked ${type} "${name}". Registry copy was kept.`);
		return;
	}
	if (!(await pathExists(target))) throw new Error(`Project ${type} "${name}" is not installed locally.`);
	if (options.confirm !== false && ctx.hasUI) {
		const confirmed = await confirmOverwrite(
			ctx,
			"Uninstall local resource",
			`Remove local ${type} "${name}" from ${relative(ctx.cwd, target)}? The registry copy will be kept.`,
			[await reviewResource(type, target)],
		);
		if (!confirmed) throw new Error(`Local ${type} "${name}" uninstall cancelled.`);
	}
	await assertSafeResource(type, target);
	await fs.rm(target, { recursive: type === "skill", force: false });
	if (type === "agent") await fs.rm(agentCompanion(target), { recursive: true, force: true });
	await clearResourceProvenance(ctx, type, name);
	notify(ctx, `Uninstalled local ${type} "${name}". Registry copy was kept.`);
}
