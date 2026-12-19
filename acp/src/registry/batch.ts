import { promises as fs } from "node:fs";
import { join } from "node:path";
import { type BatchItem, type BatchResult, type RegistryBatch, validBatch } from "../acp/registry-batch-contract.js";
import { acpFileLogger } from "../logging.js";
import { loadRuntimeConfig } from "./config.js";
import { loadRegistryConfig } from "./config-reader.js";
import { Confirmation, confirmOverwrite, type RegistryContext, type RegistryExecutor } from "./context.js";
import { runGit } from "./git.js";
import { openRegistryLibrary } from "./library/open.js";
import { createPublishStaging } from "./library/publish-staging.js";
import { withRestoreJournal } from "./library/restore-journal.js";
import { commitLibraryPaths, pushLibrary } from "./library/writer.js";
import { linkLocationOf, linkResource, planLinkMoves, recoverPendingLinkTransaction, unlinkResource, withLinkMoves } from "./links.js";
import type { RegistryRuntime } from "./model.js";
import { projectResourcePath, registryResourceRelativePath } from "./paths.js";
import { recordProvenance } from "./provenance.js";
import { installLinkedResource } from "./resources.js";
import { assertPublicationDirectories, resolvePublicationProjectKey } from "./publication-location.js";
import { assertSafeResource, agentCompanion, agentCompanionStat, assertValidAgentDefinition, copyTree, hashResource } from "./resource-files.js";
import { filesAt, historyGeneration, resourceHistory } from "./resource-restore.js";
import { catalogGeneration, collectStatuses } from "./status.js";

const message = (e: unknown) => e instanceof Error ? e.message : String(e);
const id = (i: BatchItem) => i.type + ":" + i.name;
const stale = "Registry changed. Review the selection again.";

async function absent(path: string) {
	try { await fs.lstat(path); }
	catch (e) { if ((e as NodeJS.ErrnoException).code === "ENOENT") return; throw e; }
	throw new Error("Publication path already exists: " + path);
}

/** One library lock. Reject the entire selection on preflight failure; independent
 * project transactions can fail individually after preflight. */
export async function registryBatch(executor: RegistryExecutor, ctx: RegistryContext, batch: RegistryBatch): Promise<BatchResult[]> {
	if (!validBatch(batch)) throw new Error("Invalid Registry batch.");
	const { cwd } = ctx;
	const results: BatchResult[] = batch.items.map(i => ({ id: id(i) }));
	const action = batch.items[0]!.action;
	const writes = action === "restore" || action === "publish";
	const runtime = loadRuntimeConfig(cwd);
	const dir = runtime.libraryDir;
	const git = (args: string[]) => runGit(executor, dir, args);
	let temporary: string | undefined;
	let committed = false;
	try {
		const state = await openRegistryLibrary(executor, runtime, { fetch: writes });
		if (writes && state.diverged) throw new Error("Resolve library divergence before publishing.");
		await recoverPendingLinkTransaction(ctx, dir);
		const key = await resolvePublicationProjectKey(executor, cwd);
		const statuses = await collectStatuses(executor, cwd, runtime);
		if (batch.generation !== await catalogGeneration(executor, cwd, runtime, statuses, key)) throw new Error(stale);
		const linksEnabled = loadRegistryConfig(cwd).linkPublications !== false;
		if (action === "publish") temporary = await createPublishStaging(dir);
		const plans: { item: BatchItem; result: BatchResult; location: RegistryRuntime; paths: string[]; hash?: string }[] = [];
		const companions = new Map<string, boolean>();
		for (const [index, item] of batch.items.entries()) {
			const { type, name, scope, projectKey, revision } = item;
			const result = results[index]!;
			try {
				const s = statuses.find(s => s.name === name && s.type === type);
				const location = { ...runtime, publicationScope: scope, ...(key ? { projectKey: key } : {}) };
				if (!s || (scope === "project" && key !== projectKey)
					|| (action === "publish" ? scope !== "project" || s.kind !== "local-only"
						: !s.remote || scope !== (s.remote.publicationScope ?? "global"))) throw new Error(stale);
				const rel = registryResourceRelativePath(type, name, location);
				const paths = [rel];
				const companion = rel.slice(0, -3);
				let hash: string | undefined;
				if (action === "link") {
					if (!linksEnabled || !["not-installed", "missing-local"].includes(s.kind)) throw new Error(stale);
					await installLinkedResource(executor, ctx, location, type, name, { preflight: true });
				} else if (action === "unlink") {
					if (s.linkState !== "ok" || s.local?.path !== s.remote?.path) throw new Error(stale);
				} else if (action === "publish") {
					await assertPublicationDirectories(location);
					const source = projectResourcePath(ctx, type, name);
					await assertSafeResource(type, source);
					const dest = join(temporary!, rel);
					if (type === "agent") {
						await assertValidAgentDefinition(source, name);
						await absent(join(dir, companion));
						if (await agentCompanionStat(source)) {
							await copyTree(agentCompanion(source), agentCompanion(dest), "", "new-resource");
							paths.push(companion);
						}
					}
					await absent(join(dir, rel));
					await copyTree(source, dest, "", "new-resource");
					hash = await hashResource(type, dest);
				} else {
					await assertSafeResource(type, join(dir, rel));
					const history = await resourceHistory(executor, ctx, type, name, revision, item.generation);
					if (history.path !== rel || !history.preview?.diff) throw new Error(stale);
					if (type === "agent") {
						const then = (await filesAt(executor, location, revision!, companion)).length > 0;
						companions.set(rel, then);
						if (then || (await git(["ls-files", "--", companion])).stdout) paths.push(companion);
					}
					const tree = (await git(["ls-tree", "-r", revision!, "--", ...paths])).stdout;
					if (/^(120000|160000) /m.test(tree)) throw new Error("Unsafe restore target.");
				}
				plans.push({ item, result, location, paths, ...(hash ? { hash } : {}) });
			} catch (e) { result.error = message(e); }
		}
		if (plans.length !== results.length) throw new Error("Skipped: another selection failed preflight.");
		if (!writes) {
			for (const { item: { type, name }, result, location } of plans) {
				try {
					if (action === "link") await installLinkedResource(executor, ctx, location, type, name);
					else await unlinkResource(ctx, type, name, dir);
				} catch (e) { result.error = message(e); }
			}
			return results;
		}

		const moves = companions.size ? await planLinkMoves(cwd,
			e => companions.has(e.target) && Boolean(e.companion) !== companions.get(e.target),
			e => ({ ...e, companion: companions.get(e.target)! }), dir) : [];
		const title = (temporary ? "Publish " : "Restore ") + plans.length + " resources";
		const summary = plans.map(({ item }) => id(item) + (item.revision ? " → " + item.revision.slice(0, 8) : " → Project")).join("\n");
		if (!await confirmOverwrite(ctx, title, summary, [batch.generation, plans, linksEnabled, moves])) {
			throw new Error("Batch cancelled.");
		}
		const paths = plans.flatMap(p => p.paths);
		if ((await git(["status", "--porcelain", "--untracked-files=all", "--", ...paths])).stdout) throw new Error(stale);
		for (const { item, paths, hash, location } of plans) {
			if (temporary) {
				for (const path of paths) await absent(join(dir, path));
				if (hash !== await hashResource(item.type, projectResourcePath(ctx, item.type, item.name))) throw new Error(stale);
			} else if (item.generation !== await historyGeneration(executor, location,
				item.type === "agent" ? [paths[0]!, paths[0]!.slice(0,-3)] : paths)) throw new Error(stale);
		}
		const sha = await withLinkMoves(moves, () => withRestoreJournal(executor, dir, paths, async () => {
			if (temporary) {
				// Index the whole private copy first. Recovery never sees a half-copied untracked tree.
				await git(["--work-tree=" + temporary, "add", "-f", "--", ...paths]);
				await git(["restore", "--worktree", "--", ...paths]);
			} else {
				for (const p of plans) await git(["restore", "--source", p.item.revision!, "--staged", "--worktree", "--", ...p.paths]);
			}
			const revision = await commitLibraryPaths(executor, runtime, paths, title, { push: false });
			committed = true;
			return revision;
		}), dir);
		if (temporary) for (const { item: { type, name }, result, location, hash } of plans) {
			try {
				await recordProvenance(ctx, location, type, name, sha, hash!);
				if (linksEnabled) await linkResource(executor, ctx, type, name, linkLocationOf(location), dir, { adopt: true });
			} catch (e) { result.error = "Published; project update failed: " + message(e); }
		}
		await pushLibrary(executor, runtime);
	} catch (e) {
		if (e instanceof Confirmation) throw e;
		for (const result of results) result.error ??= (committed ? "Committed locally; " : "") + message(e);
	} finally {
		if (temporary) await fs.rm(temporary, { recursive: true, force: true });
		const errors = results.filter(r => r.error);
		if (errors.length) void acpFileLogger.log("warn", "registry:batch-errors", { errors }).catch(() => undefined);
	}
	return results;
}
