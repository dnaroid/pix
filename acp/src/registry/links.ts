/**
 * Project links into the Registry library (manifest v2).
 *
 * A link is `.pi/skills/<name>` → library skill directory, or
 * `.pi/agents/<name>.md` → library agent file plus an optional companion
 * directory link. Link, companion and manifest change as one transaction: the
 * manifest journals it in `pending` before touching the filesystem, and
 * recovery finishes or undoes an interrupted one. Project copies replaced by a
 * link (adopt) or produced from it (materialize) pass through a hidden
 * `.registry-<id>` staging directory beside the link.
 * Only symlinks whose target equals the expected target are ever removed;
 * broken, foreign or replaced paths are reported, never overwritten.
 */
import { randomUUID } from "node:crypto";
import { promises as fs } from "node:fs";
import { basename, dirname, join, relative, resolve, sep } from "node:path";
import { acpFileLogger } from "../logging.js";
import { headlessRegistryContext, type RegistryContext, type RegistryExecutor } from "./context.js";
import { runGit } from "./git.js";
import { readLinkedProjects, registerLinkedProject } from "./link-index.js";
import { registryLibraryDir } from "./library/location.js";
import { PROJECT_AGENTS_DIR, PROJECT_DIR, PROJECT_SKILLS_DIR, SKILL_FILE, type LinkEntry, type LinkMove, type LinkPathState, type LinkTransaction, type Provenance, type PublicationScope, type ResourceType } from "./model.js";
import { projectResourcePath, registryResourceRelativePath, resourceKey, validateName, type PublicationLocation } from "./paths.js";
import { readProvenance, withProjectManifestLock, writeLinkManifest } from "./provenance.js";
import { assertSafeResource, assertValidAgentDefinition, agentCompanion, copyTree, hasCanonicalResourceFiles, hashResource } from "./resource-files.js";

export type { LinkPathState };

export type LinkPath = { path: string; target: string; directory: boolean };

export type LinkLocation = { scope: PublicationScope; projectKey?: string };

type EntryTransaction = Extract<LinkTransaction, { op: "link" | "unlink" }>;

/** Library-relative target derived from scope, key and name — never stored freely. */
export function expectedLinkTarget(type: ResourceType, name: string, location: LinkLocation): string {
	return registryResourceRelativePath(type, name, {
		publicationScope: location.scope,
		...(location.projectKey === undefined ? {} : { projectKey: location.projectKey }),
	});
}

export function linkLocationOf(publication: PublicationLocation): LinkLocation {
	const scope = publication.publicationScope ?? "global";
	return scope === "project" && publication.projectKey ? { scope, projectKey: publication.projectKey } : { scope };
}

function linkEntryAt(type: ResourceType, name: string, location: LinkLocation, companion: boolean): LinkEntry {
	return {
		type, name, scope: location.scope,
		...(location.scope === "project" && location.projectKey ? { projectKey: location.projectKey } : {}),
		target: expectedLinkTarget(type, name, location),
		...(companion ? { companion } : {}),
	};
}

function sameLink(a: LinkEntry, b: LinkEntry): boolean {
	return a.type === b.type && a.name === b.name && a.scope === b.scope && a.projectKey === b.projectKey
		&& a.target === b.target && Boolean(a.companion) === Boolean(b.companion);
}

/** Project symlink paths with their absolute expected targets. */
export function linkPaths(ctx: RegistryContext, entry: LinkEntry, libraryDir = registryLibraryDir()): LinkPath[] {
	const path = projectResourcePath(ctx, entry.type, entry.name);
	const target = join(libraryDir, ...entry.target.split("/"));
	const paths = [{ path, target, directory: entry.type === "skill" }];
	if (entry.type === "agent" && entry.companion) paths.push({ path: agentCompanion(path), target: agentCompanion(target), directory: true });
	return paths;
}

function stagingDir(ctx: RegistryContext, entry: LinkEntry, id: string): string {
	return join(dirname(projectResourcePath(ctx, entry.type, entry.name)), `.registry-${id}`);
}

const stagedPath = (staging: string, link: LinkPath) => join(staging, basename(link.path));

async function lstat(path: string) {
	try { return await fs.lstat(path); }
	catch (error) {
		if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
		throw error;
	}
}

/** Every component below `root` down to `path` exists and none is a symlink. */
async function realPathBelow(root: string, path: string): Promise<boolean> {
	if (!(await lstat(root))?.isDirectory()) return false;
	const parts = relative(root, path).split(sep);
	if (parts[0] === ".." || parts.includes("")) return false;
	let current = root;
	for (const part of parts) {
		current = join(current, part);
		const stat = await lstat(current);
		if (!stat || stat.isSymbolicLink()) return false;
	}
	return true;
}

async function safeProjectParent(ctx: RegistryContext, path: string): Promise<boolean> {
	for (const dir of [join(ctx.cwd, PROJECT_DIR), dirname(path)]) {
		const stat = await lstat(dir);
		if (stat && (stat.isSymbolicLink() || !stat.isDirectory())) return false;
	}
	return true;
}

/** Managed-link validator: real parent, exact target, target kind, no nested links. */
export async function inspectLinkPath(ctx: RegistryContext, link: LinkPath, libraryDir = registryLibraryDir()): Promise<LinkPathState> {
	if (!await safeProjectParent(ctx, link.path)) return "unsafe-parent";
	const stat = await lstat(link.path);
	if (!stat) return "missing";
	if (!stat.isSymbolicLink()) return "replaced";
	if (await fs.readlink(link.path) !== link.target) return "foreign";
	if (!await realPathBelow(libraryDir, link.target)) return "broken";
	const target = await fs.stat(link.target);
	return (link.directory ? target.isDirectory() : target.isFile()) ? "ok" : "broken";
}

async function plainTree(dir: string): Promise<boolean> {
	for (const item of await fs.readdir(dir, { withFileTypes: true })) {
		if (item.isDirectory() ? !await plainTree(join(dir, item.name)) : !item.isFile()) return false;
	}
	return true;
}

export async function inspectLink(ctx: RegistryContext, entry: LinkEntry, libraryDir = registryLibraryDir()): Promise<LinkPathState> {
	if (entry.target !== expectedLinkTarget(entry.type, entry.name, entry)) return "foreign";
	const paths = linkPaths(ctx, entry, libraryDir);
	for (const link of paths) {
		const state = await inspectLinkPath(ctx, link, libraryDir);
		if (state !== "ok") return state;
		if (link.directory && !await plainTree(link.target)) return "broken";
	}
	const main = paths[0]!;
	if (entry.type === "skill" && !(await lstat(join(main.target, SKILL_FILE)))?.isFile()) return "broken";
	if (entry.type === "agent" && !entry.companion && await lstat(agentCompanion(main.path))) return "foreign";
	return "ok";
}

async function isExactLink(link: LinkPath): Promise<boolean> {
	const stat = await lstat(link.path);
	return Boolean(stat?.isSymbolicLink()) && await fs.readlink(link.path) === link.target;
}

/** Removes the path only while it is exactly our link. */
async function removeExactLink(link: LinkPath): Promise<void> {
	if (await isExactLink(link)) await fs.unlink(link.path);
}

async function createMissingLink(link: LinkPath): Promise<void> {
	if (await lstat(link.path)) return;
	await fs.mkdir(dirname(link.path), { recursive: true });
	await fs.symlink(link.target, link.path, link.directory ? "dir" : "file");
}

/** Move staged copies into free project paths; a staging dir still holding data is kept and logged. */
async function restoreStaged(links: LinkPath[], staging: string): Promise<void> {
	for (const link of links) {
		const staged = stagedPath(staging, link);
		if (await lstat(staged) && !await lstat(link.path)) await fs.rename(staged, link.path);
	}
	try { await fs.rmdir(staging); }
	catch (error) {
		const code = (error as NodeJS.ErrnoException).code;
		if (code === "ENOENT") return;
		if (code !== "ENOTEMPTY" && code !== "EEXIST") throw error;
		void acpFileLogger.log("warn", "registry:link-staging-kept", { staging }).catch(() => undefined);
	}
}

/**
 * Refuse when the project path is tracked by Git or not ignored: a link
 * committed into the project repository would leak machine-local paths.
 * `.gitignore` is never changed automatically. Non-repositories pass.
 */
export async function assertLinkIgnoredByGit(executor: RegistryExecutor, ctx: RegistryContext, paths: string[]): Promise<void> {
	const inside = await runGit(executor, ctx.cwd, ["rev-parse", "--is-inside-work-tree"], { allowFailure: true });
	if (inside.code !== 0 || inside.stdout.trim() !== "true") return;
	const relativePaths = paths.map((path) => relative(ctx.cwd, path));
	const tracked = await runGit(executor, ctx.cwd, ["ls-files", "--", ...relativePaths]);
	if (tracked.stdout.trim()) {
		throw new Error(`Cannot link: ${tracked.stdout.trim().split("\n")[0]} is tracked by Git. Remove it from the repository and ignore .pi/${PROJECT_SKILLS_DIR} and .pi/${PROJECT_AGENTS_DIR} first.`);
	}
	for (const path of relativePaths) {
		const ignored = await runGit(executor, ctx.cwd, ["check-ignore", "-q", "--no-index", "--", path], { allowFailure: true });
		if (ignored.code === 1) throw new Error(`Cannot link: ${path} is not ignored by Git. Add .pi/${PROJECT_SKILLS_DIR} and .pi/${PROJECT_AGENTS_DIR} to .gitignore first.`);
		if (ignored.code !== 0) throw new Error(ignored.stderr.trim() || `git check-ignore failed for ${path}`);
	}
}

// Publication hashes omit hidden/generated files. Never discard such project-only data.
async function fullyPublished(source: string, target: string): Promise<boolean> {
	const local = await fs.lstat(source);
	const remote = await lstat(target);
	if (local.isFile() && remote?.isFile()) {
		return local.size === remote.size && (await fs.readFile(source)).equals(await fs.readFile(target));
	}
	if (!local.isDirectory() || !remote?.isDirectory()) return false;
	for (const name of await fs.readdir(source)) {
		if (!await fullyPublished(join(source, name), join(target, name))) return false;
	}
	return true;
}

/** Link: forward only when every link exists exactly; otherwise undo and restore an adopted copy. */
async function recoverLink(ctx: RegistryContext, manifest: Provenance, tx: EntryTransaction, libraryDir: string): Promise<void> {
	const links = linkPaths(ctx, tx.entry, libraryDir);
	const staging = stagingDir(ctx, tx.entry, tx.id);
	let complete = true;
	for (const link of links) if (!await isExactLink(link)) complete = false;
	if (complete && tx.staged && await lstat(staging)) {
		for (const link of links) {
			const copy = stagedPath(staging, link);
			if (await lstat(copy) && !await fullyPublished(copy, link.target)) complete = false;
		}
	}
	if (complete) {
		manifest.links[tx.key] = tx.entry;
		// The adopted copy matched the library byte for byte before it was staged.
		if (tx.staged) await fs.rm(staging, { recursive: true, force: true });
		return;
	}
	for (const link of [...links].reverse()) await removeExactLink(link);
	if (tx.staged) await restoreStaged(links, staging);
}

/**
 * Unlink: forward. A materialized copy is used only once complete (the
 * `.partial` directory was renamed); an incomplete one is discarded and, while
 * every link is intact, the link is kept.
 */
async function recoverUnlink(ctx: RegistryContext, manifest: Provenance, tx: EntryTransaction, libraryDir: string): Promise<void> {
	const links = linkPaths(ctx, tx.entry, libraryDir);
	if (tx.staged) {
		const staging = stagingDir(ctx, tx.entry, tx.id);
		if (await lstat(staging)) {
			for (const link of links) await removeExactLink(link);
			await restoreStaged(links, staging);
			delete manifest.links[tx.key];
			delete manifest.resources[tx.key];
			return;
		}
		await fs.rm(`${staging}.partial`, { recursive: true, force: true });
		let intact = true;
		for (const link of links) if (!await isExactLink(link)) intact = false;
		if (intact) return;
	}
	for (const link of [...links].reverse()) await removeExactLink(link);
	delete manifest.links[tx.key];
	delete manifest.resources[tx.key];
}

const sameLinkPath = (a: LinkPath, b: LinkPath) => a.path === b.path && a.target === b.target;

/**
 * Relink: direction follows the library — forward once every new target exists
 * and every target only the old entry used is gone (scope/key move, companion
 * added or removed by restore), else back. Links shared by both sides stay.
 */
async function recoverRelink(ctx: RegistryContext, manifest: Provenance, moves: LinkMove[], libraryDir: string): Promise<void> {
	let forward = true;
	for (const move of moves) {
		const next = linkPaths(ctx, move.to, libraryDir);
		for (const link of next) if (!await lstat(link.target)) forward = false;
		for (const link of linkPaths(ctx, move.from, libraryDir)) {
			if (!next.some((other) => sameLinkPath(link, other)) && await lstat(link.target)) forward = false;
		}
	}
	for (const move of moves) {
		const [from, to] = forward ? [move.from, move.to] : [move.to, move.from];
		const next = linkPaths(ctx, to, libraryDir);
		for (const link of linkPaths(ctx, from, libraryDir)) {
			if (!next.some((other) => sameLinkPath(link, other))) await removeExactLink(link);
		}
		for (const link of next) await createMissingLink(link);
		manifest.links[move.key] = to;
	}
}

/** Finish or undo an interrupted transaction. Caller holds the project manifest lock. */
async function recoverLocked(ctx: RegistryContext, libraryDir: string): Promise<Provenance> {
	const manifest = await readProvenance(ctx);
	const pending = manifest.pending;
	if (!pending) return manifest;
	for (const entry of pending.op === "relink" ? pending.moves.map(move => move.from) : [pending.entry]) {
		if (!await safeProjectParent(ctx, projectResourcePath(ctx, entry.type, entry.name))) {
			throw new Error("Cannot recover Registry transaction: unsafe-parent.");
		}
	}
	if (pending.op === "relink") await recoverRelink(ctx, manifest, pending.moves, libraryDir);
	else if (pending.op === "link") await recoverLink(ctx, manifest, pending, libraryDir);
	else await recoverUnlink(ctx, manifest, pending, libraryDir);
	delete manifest.pending;
	await writeLinkManifest(ctx, manifest);
	return manifest;
}

export function recoverLinkTransaction(ctx: RegistryContext, libraryDir = registryLibraryDir()): Promise<Provenance> {
	return withProjectManifestLock(ctx, () => recoverLocked(ctx, libraryDir));
}

/** The manifest link record for a resource, if this project links it. */
export async function linkedEntry(ctx: RegistryContext, type: ResourceType, name: string): Promise<LinkEntry | undefined> {
	return (await readProvenance(ctx)).links[resourceKey(type, name)];
}

/** Recover only when a transaction is journaled: never creates `.pi` or takes a lock otherwise. */
export async function recoverPendingLinkTransaction(ctx: RegistryContext, libraryDir = registryLibraryDir()): Promise<void> {
	if ((await readProvenance(ctx)).pending) await recoverLinkTransaction(ctx, libraryDir);
}

/**
 * Link a published resource into the project. Idempotent for an exact existing
 * link. `adopt` replaces a project copy that matches the library byte for byte
 * (publish); any other existing path is refused. Caller holds the library lock
 * so the target cannot move meanwhile.
 */
export async function linkResource(
	executor: RegistryExecutor,
	ctx: RegistryContext,
	type: ResourceType,
	name: string,
	location: LinkLocation,
	libraryDir = registryLibraryDir(),
	options: { adopt?: boolean; preflight?: boolean; signal?: AbortSignal } = {},
): Promise<LinkEntry> {
	validateName(name);
	if (location.scope === "project" && !location.projectKey) throw new Error("Project publication requires a project key.");
	const target = expectedLinkTarget(type, name, location);
	const absolute = join(libraryDir, ...target.split("/"));
	if (!await realPathBelow(libraryDir, absolute)) throw new Error(`${type} "${name}" is not published in the library.`);
	if (type === "skill" && !await realPathBelow(libraryDir, join(absolute, SKILL_FILE))) throw new Error(`Library skill "${name}" is missing ${SKILL_FILE}.`);
	await assertSafeResource(type, absolute);
	const companionStat = type === "agent" ? await lstat(agentCompanion(absolute)) : undefined;
	if (companionStat?.isSymbolicLink()) throw new Error(`Library agent "${name}" companion must be a regular directory.`);
	const companion = Boolean(companionStat?.isDirectory() && await hasCanonicalResourceFiles(agentCompanion(absolute)));
	const entry = linkEntryAt(type, name, location, companion);
	const key = resourceKey(type, name);
	const links = linkPaths(ctx, entry, libraryDir);
	for (const link of links) {
		const stat = await fs.lstat(link.target);
		if (link.directory ? !stat.isDirectory() || !await plainTree(link.target) : !stat.isFile()) {
			throw new Error(`Invalid library resource: ${link.target}`);
		}
	}
	if (type === "skill" && !(await fs.lstat(join(absolute, SKILL_FILE))).isFile()) throw new Error("Invalid SKILL.md");
	if (type === "agent") await assertValidAgentDefinition(absolute, name);
	// Before Git: pathspecs beyond a symlinked parent fail with an unclear error.
	for (const link of links) {
		if (!await safeProjectParent(ctx, link.path)) throw new Error(`Cannot link ${type} "${name}": ${relative(ctx.cwd, link.path)} is unsafe-parent. It was not overwritten.`);
	}
	await assertLinkIgnoredByGit(executor, ctx, links.map((link) => link.path));
	options.signal?.throwIfAborted();
	if (!options.preflight) await registerLinkedProject(ctx.cwd, libraryDir);

	return withProjectManifestLock(ctx, async () => {
		const manifest = await recoverLocked(ctx, libraryDir);
		if (type === "agent" && !companion && await lstat(agentCompanion(links[0]!.path))) {
			throw new Error("Cannot link: project-only agent companion.");
		}
		const recorded = manifest.links[key];
		const states = await Promise.all(links.map((link) => inspectLinkPath(ctx, link, libraryDir)));
		if (recorded && sameLink(recorded, entry) && states.every((state) => state === "ok")) return entry;
		const allowed: LinkPathState[] = options.adopt ? ["missing", "replaced"] : ["missing"];
		const blocked = states.findIndex((state) => !allowed.includes(state));
		if (blocked >= 0) throw new Error(`Cannot link ${type} "${name}": ${relative(ctx.cwd, links[blocked]!.path)} is ${states[blocked]}. It was not overwritten.`);
		if (recorded && !sameLink(recorded, entry)) throw new Error(`${type} "${name}" already has a different link record; unlink it first.`);
		const staged = states.includes("replaced");
		if (staged) await assertSafeResource(type, links[0]!.path);
		if (staged && await hashResource(type, links[0]!.path) !== await hashResource(type, absolute)) {
			throw new Error(`Cannot link ${type} "${name}": the project copy differs from the library. It was not replaced.`);
		}

		if (options.preflight) return entry;
		// Once journaled, finish the transaction even if the request is cancelled.
		options.signal?.throwIfAborted();
		const id = randomUUID();
		const staging = stagingDir(ctx, entry, id);
		manifest.pending = { id, op: "link", key, entry, ...(staged ? { staged } : {}) };
		await writeLinkManifest(ctx, manifest);
		try {
			if (staged) {
				await fs.mkdir(staging);
				for (const [index, link] of links.entries()) {
					if (states[index] !== "replaced") continue;
					const copy = stagedPath(staging, link);
					await fs.rename(link.path, copy);
					if (!await fullyPublished(copy, link.target)) throw new Error("Project copy contains unpublished files.");
				}
			}
			for (const link of links) {
				await fs.mkdir(dirname(link.path), { recursive: true });
				await fs.symlink(link.target, link.path, link.directory ? "dir" : "file");
			}
		} catch (error) {
			await recoverLocked(ctx, libraryDir); // Partial links → rolled back, adopted copy restored.
			throw error;
		}
		if (staged) await fs.rm(staging, { recursive: true, force: true });
		manifest.links[key] = entry;
		delete manifest.pending;
		await writeLinkManifest(ctx, manifest);
		return entry;
	});
}

/**
 * Remove a project link. Refuses when the path is no longer our exact link.
 * `materialize` replaces the link with a copy of the library resource (make local).
 */
export async function unlinkResource(
	ctx: RegistryContext,
	type: ResourceType,
	name: string,
	libraryDir = registryLibraryDir(),
	options: { materialize?: boolean } = {},
): Promise<void> {
	validateName(name);
	const key = resourceKey(type, name);
	await withProjectManifestLock(ctx, async () => {
		const manifest = await recoverLocked(ctx, libraryDir);
		const entry = manifest.links[key];
		if (!entry) throw new Error(`${type} "${name}" is not linked in this project.`);
		const links = linkPaths(ctx, entry, libraryDir);
		for (const link of links) {
			const state = await inspectLinkPath(ctx, link, libraryDir);
			if (state === "replaced" || state === "foreign" || state === "unsafe-parent" || (options.materialize && state === "broken")) {
				throw new Error(`Cannot unlink ${type} "${name}": ${relative(ctx.cwd, link.path)} is ${state}. Resolve it manually; nothing was removed.`);
			}
		}
		const id = randomUUID();
		manifest.pending = { id, op: "unlink", key, entry, ...(options.materialize ? { staged: true } : {}) };
		await writeLinkManifest(ctx, manifest);
		if (options.materialize) {
			const staging = stagingDir(ctx, entry, id);
			const partial = `${staging}.partial`;
			try {
				await fs.mkdir(partial);
				for (const link of links) await copyTree(link.target, stagedPath(partial, link));
				await fs.rename(partial, staging);
			} catch (error) {
				await recoverLocked(ctx, libraryDir); // Incomplete copy → discarded, link kept.
				throw error;
			}
			for (const link of links) {
				await removeExactLink(link);
				await fs.rename(stagedPath(staging, link), link.path);
			}
			await fs.rmdir(staging);
		} else {
			for (const link of [...links].reverse()) await removeExactLink(link);
		}
		delete manifest.links[key];
		delete manifest.resources[key];
		delete manifest.pending;
		await writeLinkManifest(ctx, manifest);
	});
}

/** Indexed projects (and `cwd`) whose manifest links the publication at `location`. */
export async function projectsLinking(cwd: string, type: ResourceType, name: string, location: LinkLocation, libraryDir = registryLibraryDir()): Promise<string[]> {
	const key = resourceKey(type, name);
	const target = expectedLinkTarget(type, name, location);
	const projects: string[] = [];
	for (const project of new Set([resolve(cwd), ...await readLinkedProjects(libraryDir)])) {
		const manifest = await readProvenance(project);
		const recorded = manifest.pending?.op === "link" && manifest.pending.key === key ? manifest.pending.entry : manifest.links[key];
		if (recorded?.target === target) projects.push(project);
	}
	return projects;
}

export type LinkMovePlan = Array<{ cwd: string; moves: LinkMove[] }>;

/**
 * Preflight of a scope/project-key move: every matching link in every indexed
 * project (and `cwd`) must be intact, otherwise the move is refused before
 * anything changes.
 */
export async function planLinkMoves(
	cwd: string,
	match: (entry: LinkEntry) => boolean,
	/** New location; `companion` overrides the entry's companion flag (restore). */
	destination: (entry: LinkEntry) => LinkLocation & { companion?: boolean },
	libraryDir = registryLibraryDir(),
): Promise<LinkMovePlan> {
	const plan: LinkMovePlan = [];
	for (const project of new Set([resolve(cwd), ...await readLinkedProjects(libraryDir)])) {
		const ctx = headlessRegistryContext(project);
		let manifest = await readProvenance(ctx);
		if (manifest.pending) manifest = await recoverLinkTransaction(ctx, libraryDir);
		const moves: LinkMove[] = [];
		for (const [key, entry] of Object.entries(manifest.links)) {
			if (!match(entry)) continue;
			const state = await inspectLink(ctx, entry, libraryDir);
			if (state !== "ok") throw new Error(`Cannot move ${entry.type} "${entry.name}": its link in ${project} is ${state}. Resolve it first; nothing was moved.`);
			const { companion, ...location } = destination(entry);
			moves.push({ key, from: entry, to: linkEntryAt(entry.type, entry.name, location, companion ?? Boolean(entry.companion)) });
		}
		if (moves.length) plan.push({ cwd: project, moves });
	}
	return plan;
}

/**
 * Journal every planned relink, run the library move, then settle each
 * project by library state (moved → new targets, not moved → old ones). A
 * crash at any point is settled the same way by the next recovery.
 */
export async function withLinkMoves<T>(plan: LinkMovePlan, task: () => Promise<T>, libraryDir = registryLibraryDir()): Promise<T> {
	const journaled: string[] = [];
	let outcome: { value: T } | { error: unknown };
	try {
		for (const { cwd, moves } of plan) {
			const ctx = headlessRegistryContext(cwd);
			await withProjectManifestLock(ctx, async () => {
				const manifest = await recoverLocked(ctx, libraryDir);
				manifest.pending = { id: randomUUID(), op: "relink", moves };
				await writeLinkManifest(ctx, manifest);
			});
			journaled.push(cwd);
		}
		outcome = { value: await task() };
	} catch (error) { outcome = { error }; }
	let settleError: unknown;
	for (const cwd of journaled) {
		try { await recoverLinkTransaction(headlessRegistryContext(cwd), libraryDir); }
		catch (error) {
			settleError ??= error;
			void acpFileLogger.log("warn", "registry:relink-failed", { project: cwd, error: error instanceof Error ? error.message : String(error) }).catch(() => undefined);
		}
	}
	if ("error" in outcome) throw outcome.error;
	if (settleError) throw settleError;
	return outcome.value;
}
