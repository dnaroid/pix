/**
 * Restore one published resource (and its agent companion) to an earlier
 * library revision. The revision must be a commit on the current branch
 * history. Uncommitted library edits are first committed as a checkpoint, the
 * resource is restored exactly (files added later are removed) and recorded as
 * a new commit; the branch is never reset. A restore journal guarantees the
 * library ends with the restore committed or the paths back at the checkpoint,
 * even after a crash. Project links follow a companion that appears or
 * disappears through the relink journal.
 */
import { createHash } from "node:crypto";
import { join } from "node:path";
import type { RegistryHistory } from "./model.js";
import { confirmOverwrite, notify, type RegistryContext, type RegistryExecutor } from "./context.js";
import { loadRuntimeConfig } from "./config.js";
import { resourceRevision, runGit } from "./git.js";
import { reviewResource } from "./resource-files.js";
import { openRegistryLibrary } from "./library/open.js";
import { withRestoreJournal } from "./library/restore-journal.js";
import { assertSafeRevision } from "./library/safety.js";
import { assertSafeTree } from "./protected-files.js";
import { commitLibraryPaths, pushLibrary, stageLibraryPaths } from "./library/writer.js";
import { linkLocationOf, planLinkMoves, withLinkMoves, type LinkMovePlan } from "./links.js";
import { SKILL_FILE, type RegistryRuntime, type ResourceType } from "./model.js";
import { pathExists, registryResourceRelativePath, validateName } from "./paths.js";
import { selectPublicationRuntime } from "./publication-location.js";

const REVISION_PATTERN = /^[0-9a-f]{7,64}$/i;

export function isRevision(value: unknown): value is string {
	return typeof value === "string" && REVISION_PATTERN.test(value);
}

/** Full SHA of `revision`, refused unless it is a commit reachable from the library HEAD. */
async function verifiedRevision(executor: RegistryExecutor, runtime: RegistryRuntime, revision: string): Promise<string> {
	if (!isRevision(revision)) throw new Error(`Invalid revision "${revision}".`);
	const resolved = await runGit(executor, runtime.libraryDir, ["rev-parse", "--verify", "--quiet", `${revision}^{commit}`], { allowFailure: true });
	const sha = resolved.stdout.trim();
	if (resolved.code !== 0 || !sha) throw new Error(`Revision ${revision.slice(0, 8)} is not in the Registry library history; nothing was restored.`);
	const ancestor = await runGit(executor, runtime.libraryDir, ["merge-base", "--is-ancestor", sha, "HEAD"], { allowFailure: true });
	if (ancestor.code !== 0) throw new Error(`Revision ${sha.slice(0, 8)} is not part of the ${runtime.branch} history; nothing was restored.`);
	return sha;
}

export async function filesAt(executor: RegistryExecutor, runtime: RegistryRuntime, revision: string, path: string): Promise<string[]> {
	return (await runGit(executor, runtime.libraryDir, ["ls-tree", "-r", "--name-only", revision, "--", path])).stdout
		.split("\n").map((line) => line.trim()).filter(Boolean);
}

async function tracked(executor: RegistryExecutor, runtime: RegistryRuntime, path: string): Promise<boolean> {
	return Boolean((await runGit(executor, runtime.libraryDir, ["ls-files", "--", path])).stdout.trim());
}

/** Pathspecs that exist on disk or in the index, so `git add` never fails on an absent path. */
async function presentPaths(executor: RegistryExecutor, runtime: RegistryRuntime, paths: readonly string[]): Promise<string[]> {
	const present: string[] = [];
	for (const path of paths) {
		if (await pathExists(join(runtime.libraryDir, ...path.split("/"))) || await tracked(executor, runtime, path)) present.push(path);
	}
	return present;
}

export async function historyGeneration(executor: RegistryExecutor, runtime: RegistryRuntime, paths: string[]): Promise<string> {
	const dirty = await runGit(executor, runtime.libraryDir, ["status", "--porcelain", "--untracked-files=all", "--", ...paths]);
	if (dirty.stdout) throw new Error("Library edits pending. Wait for sync and reopen history.");
	const head = await runGit(executor, runtime.libraryDir, ["log", "-1", "--format=%H", "--", ...paths]);
	return createHash("sha256").update(JSON.stringify([runtime.remote, runtime.branch, paths, head.stdout])).digest("hex");
}

const stale = "Publication changed. Reopen history and review the diff again.";

export async function resourceHistory(executor: RegistryExecutor, ctx: RegistryContext, type: ResourceType, name: string, revision?: string, expected?: string): Promise<RegistryHistory> {
	validateName(name);
	const base = loadRuntimeConfig(ctx.cwd);
	await openRegistryLibrary(executor, base);
	const runtime = await selectPublicationRuntime(executor, ctx, base, type, name);
	const rel = registryResourceRelativePath(type, name, runtime);
	const paths = type === "agent" ? [rel, rel.slice(0, -3)] : [rel];
	const generation = await historyGeneration(executor, runtime, paths);
	if (expected && generation !== expected) throw new Error(stale);
	const log = await runGit(executor, runtime.libraryDir, ["log", "-30", "--format=%H%x09%cs%x09%s", "--", ...paths]);
	const entries = log.stdout.trim().split("\n").filter(Boolean).map(line => {
		const [sha, date, ...subject] = line.split("\t");
		return { revision: sha!, date: date!, subject: subject.join(" ").slice(0, 200) };
	});
	const history: RegistryHistory = { id: `${type}:${name}`, generation, path: rel, entries };
	if (revision) {
		if (!entries.some(entry => entry.revision === revision)) throw new Error(stale);
		if (!(await filesAt(executor, runtime, revision, type === "skill" ? `${rel}/${SKILL_FILE}` : rel)).length) {
			throw new Error("Publication absent at that revision.");
		}
		for (const ref of ["HEAD", revision]) await assertSafeRevision(executor, runtime.libraryDir, ref, paths);
		const diff = await runGit(executor, runtime.libraryDir, ["diff", "--no-ext-diff", "--no-textconv", "--no-color", "HEAD", revision, "--", ...paths]);
		if (diff.stdout.length > 200000) throw new Error("Diff too large for Restore preview.");
		history.preview = { revision, diff: diff.stdout };
	}
	return history;
}

export async function restoreResource(executor: RegistryExecutor, ctx: RegistryContext, type: ResourceType, name: string, revision: string, generation?: string): Promise<void> {
	validateName(name);
	let runtime = loadRuntimeConfig(ctx.cwd);
	await openRegistryLibrary(executor, runtime, { fetch: true });
	runtime = await selectPublicationRuntime(executor, ctx, runtime, type, name);
	const sha = await verifiedRevision(executor, runtime, revision);
	const short = sha.slice(0, 8);
	const rel = registryResourceRelativePath(type, name, runtime);
	const companionRel = rel.slice(0, -3);
	const definition = await filesAt(executor, runtime, sha, type === "skill" ? `${rel}/${SKILL_FILE}` : rel);
	if (!definition.length) throw new Error(`${type} "${name}" did not exist at ${rel} in revision ${short}; nothing was restored.`);
	const companionThen = type === "agent" && (await filesAt(executor, runtime, sha, companionRel)).length > 0;

	// Preflight before confirming: links whose companion appears/disappears must be intact.
	const plan: LinkMovePlan = type === "agent"
		? await planLinkMoves(ctx.cwd,
			(entry) => entry.type === type && entry.name === name && entry.target === rel && Boolean(entry.companion) !== companionThen,
			() => ({ ...linkLocationOf(runtime), companion: companionThen }), runtime.libraryDir)
		: [];
	if (!await confirmOverwrite(ctx, "Restore resource", `Restore ${type} "${name}" to revision ${short}? Current library edits are kept in history as a checkpoint commit; the branch is not reset.`,
		[runtime, sha, plan, await resourceRevision(executor, runtime, type, name), await reviewResource(type, join(runtime.libraryDir, rel))])) {
		throw new Error("Restore cancelled.");
	}

	const candidates = type === "agent" ? [rel, companionRel] : [rel];
	if (generation && generation !== await historyGeneration(executor, runtime, candidates)) throw new Error(stale);
	await assertSafeRevision(executor, runtime.libraryDir, sha, candidates);
	for (const path of candidates) await assertSafeTree(join(runtime.libraryDir, path));
	const current = await presentPaths(executor, runtime, candidates);
	let checkpoint = false;
	if (current.length && await stageLibraryPaths(executor, runtime, current)) {
		await commitLibraryPaths(executor, runtime, current, `Checkpoint ${type} ${name} before restore`, { push: false });
		checkpoint = true;
	}
	// No-overlay restore of the index and worktree: files absent at the revision are removed.
	const pathspecs = [rel, ...(type === "agent" && (companionThen || await tracked(executor, runtime, companionRel)) ? [companionRel] : [])];
	let restored: string | undefined;
	// The library settles first (restore committed or rolled back), then the links follow it.
	await withLinkMoves(plan, () => withRestoreJournal(executor, runtime.libraryDir, pathspecs, async () => {
		await runGit(executor, runtime.libraryDir, ["restore", "--source", sha, "--staged", "--worktree", "--", ...pathspecs]);
		if (!(await runGit(executor, runtime.libraryDir, ["status", "--porcelain", "--", ...pathspecs])).stdout.trim()) return;
		restored = await commitLibraryPaths(executor, runtime, pathspecs, `Restore ${type} ${name} to ${short}`);
	}), runtime.libraryDir);
	if (!restored) {
		if (checkpoint) await pushLibrary(executor, runtime);
		notify(ctx, `${type} "${name}" already matches revision ${short}.`);
		return;
	}
	notify(ctx, `Restored ${type} "${name}" to revision ${short} as ${restored.slice(0, 8)}.`);
}
