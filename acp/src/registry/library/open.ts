import { randomUUID } from "node:crypto";
import { promises as fs } from "node:fs";
import { dirname, join } from "node:path";
import { acpFileLogger } from "../../logging.js";
import type { RegistryExecutor } from "../context.js";
import { runGit } from "../git.js";
import { REGISTRY_GIT_NETWORK_TIMEOUT_MS } from "../lock-timing.js";
import { pushLibrary } from "./safety.js";
import { ProtectedFileError, protectedName } from "../protected-files.js";
import { canonicalLibraryPath, type RegistryRuntime } from "../model.js";
import { pathExists } from "../paths.js";
import { readLinkedProjects } from "../link-index.js";
import { readProvenance } from "../provenance.js";
import { legacyRegistryCacheDir, registryBackupsDir } from "./location.js";
import { recoverPublishStaging } from "./publish-staging.js";
import { recoverInterruptedRestore } from "./restore-journal.js";

/** Library position relative to `origin/<branch>` after the last open. */
export type LibrarySyncState = {
	readonly ahead: number;
	readonly behind: number;
	readonly dirty: boolean;
	readonly diverged: boolean;
	readonly offline: boolean;
};

/** Libraries fetched at least once by this process; later reads stay offline. */
const fetched = new Set<string>();
const states = new Map<string, LibrarySyncState>();

/** Git states in which the legacy cache must not be adopted as the library. */
const IN_PROGRESS = ["MERGE_HEAD", "CHERRY_PICK_HEAD", "REVERT_HEAD", "rebase-merge", "rebase-apply", "index.lock"];

export function libraryState(dir: string): LibrarySyncState | undefined {
	return states.get(dir);
}

function warn(event: string, data: Record<string, unknown>): void {
	void acpFileLogger.log("warn", event, data).catch(() => undefined);
}

async function originOf(executor: RegistryExecutor, dir: string): Promise<string> {
	return (await runGit(executor, dir, ["remote", "get-url", "origin"], { allowFailure: true })).stdout.trim();
}

async function currentBranch(executor: RegistryExecutor, dir: string): Promise<string> {
	return (await runGit(executor, dir, ["symbolic-ref", "--quiet", "--short", "HEAD"], { allowFailure: true })).stdout.trim();
}

/** The remote/branch an existing library is bound to; undefined when unbound or detached. */
export async function libraryBinding(executor: RegistryExecutor, dir: string): Promise<{ remote: string; branch: string } | undefined> {
	if (!await pathExists(join(dir, ".git"))) return undefined;
	const remote = await originOf(executor, dir);
	const branch = await currentBranch(executor, dir);
	return remote && branch ? { remote, branch } : undefined;
}

async function refExists(executor: RegistryExecutor, dir: string, ref: string): Promise<boolean> {
	return (await runGit(executor, dir, ["rev-parse", "--verify", "--quiet", ref], { allowFailure: true })).code === 0;
}

/** Canonical (non-generated) paths with uncommitted changes, from one porcelain status. */
export async function dirtyLibraryPaths(executor: RegistryExecutor, dir: string): Promise<string[]> {
	const output = (await runGit(executor, dir, ["--no-optional-locks", "status", "--porcelain=v1", "-z", "--untracked-files=all"])).stdout;
	const tokens = output.split("\0");
	const paths: string[] = [];
	for (let index = 0; index < tokens.length; index += 1) {
		const token = tokens[index]!;
		if (token.length < 4) continue;
		// A staged rename/copy carries its source path as the next token.
		if (token[0] === "R" || token[0] === "C") index += 1;
		const path = token.slice(3);
		if (canonicalLibraryPath(path)) paths.push(path);
		else if (path.split("/").some(protectedName)) warn("registry:protected-path-skipped", {});
	}
	return paths;
}

/** A library bound to another remote/branch is moved aside, never deleted. */
async function retire(dir: string, reason: string): Promise<void> {
	// Reusing this absolute path for another checkout would silently retarget live links.
	for (const cwd of await readLinkedProjects(dir)) {
		const manifest = await readProvenance(cwd);
		if (manifest.pending || Object.keys(manifest.links).length) {
			throw new Error("Cannot replace the Registry library while projects have managed links. Check the remote and branch.");
		}
	}
	const backups = registryBackupsDir();
	const target = join(backups, `${new Date().toISOString().replace(/[:.]/g, "-")}-${randomUUID().slice(0, 8)}`);
	await fs.mkdir(backups, { recursive: true });
	await fs.rename(dir, target);
	warn("registry:library-retired", { reason, backup: target });
}

/**
 * Adopt the disposable pre-library checkout to avoid a full clone. Its
 * uncommitted or unpushed content was never published and is discarded,
 * exactly as the legacy checkout did on every operation.
 */
async function importLegacyCache(executor: RegistryExecutor, runtime: RegistryRuntime): Promise<boolean> {
	const legacy = legacyRegistryCacheDir();
	if (!await pathExists(join(legacy, ".git"))) return false;
	for (const name of IN_PROGRESS) if (await pathExists(join(legacy, ".git", name))) return false;
	if (await originOf(executor, legacy) !== runtime.remote) return false;
	await fs.mkdir(dirname(runtime.libraryDir), { recursive: true });
	try { await fs.rename(legacy, runtime.libraryDir); }
	catch (error) {
		if ((error as NodeJS.ErrnoException).code === "EXDEV") return false;
		throw error;
	}
	await runGit(executor, runtime.libraryDir, ["reset", "--hard"], { allowFailure: true });
	await runGit(executor, runtime.libraryDir, ["clean", "-fd"]);
	return true;
}

async function clone(executor: RegistryExecutor, runtime: RegistryRuntime): Promise<void> {
	await fs.mkdir(dirname(runtime.libraryDir), { recursive: true });
	// core.autocrlf=false applies to the initial checkout too, keeping bytes faithful.
	await runGit(executor, dirname(runtime.libraryDir), [
		"clone", "--origin", "origin", "--config", "core.autocrlf=false", runtime.remote, runtime.libraryDir,
	], { timeout: REGISTRY_GIT_NETWORK_TIMEOUT_MS });
}

/** Put a new library on the configured branch; an existing remote without it is a configuration error. */
async function checkoutConfiguredBranch(executor: RegistryExecutor, runtime: RegistryRuntime): Promise<void> {
	const dir = runtime.libraryDir;
	if (await refExists(executor, dir, `refs/remotes/origin/${runtime.branch}`)) {
		await runGit(executor, dir, ["checkout", "-B", runtime.branch, `origin/${runtime.branch}`]);
		return;
	}
	if (await refExists(executor, dir, "HEAD")) {
		await fs.rm(dir, { recursive: true, force: true }); // Our own fresh clone; nothing user-authored.
		throw new Error(`Registry branch "${runtime.branch}" does not exist on ${runtime.remote}. Configure the correct branch.`);
	}
	if (await currentBranch(executor, dir) !== runtime.branch) {
		await runGit(executor, dir, ["symbolic-ref", "HEAD", `refs/heads/${runtime.branch}`]);
	}
}

/**
 * Accept remote changes only by fast-forward of a clean library without
 * unpushed commits. Divergence stops synchronization without touching the tree.
 */
async function reconcile(executor: RegistryExecutor, runtime: RegistryRuntime, offline: boolean): Promise<LibrarySyncState> {
	const dir = runtime.libraryDir;
	const remoteRef = `refs/remotes/origin/${runtime.branch}`;
	const hasRemote = await refExists(executor, dir, remoteRef);
	const hasHead = await refExists(executor, dir, "HEAD");
	const dirtyPaths = await dirtyLibraryPaths(executor, dir);
	const dirty = dirtyPaths.length > 0;
	let ahead = 0;
	let behind = 0;
	if (hasRemote && hasHead) {
		const counts = (await runGit(executor, dir, ["rev-list", "--left-right", "--count", `HEAD...${remoteRef}`])).stdout.trim().split(/\s+/);
		ahead = Number(counts[0]) || 0;
		behind = Number(counts[1]) || 0;
	} else if (hasRemote) behind = 1;
	else if (hasHead) ahead = 1; // Nothing published yet (empty remote): everything local is pending.
	if (behind > 0 && ahead === 0 && !dirty) {
		if (hasHead) await runGit(executor, dir, ["merge", "--ff-only", remoteRef]);
		else await runGit(executor, dir, ["checkout", "-B", runtime.branch, remoteRef]);
		behind = 0;
	}
	const state: LibrarySyncState = { ahead, behind, dirty, diverged: ahead > 0 && behind > 0, offline };
	if (state.diverged && !states.get(dir)?.diverged) warn("registry:library-diverged", { ahead, behind, remote: runtime.remote });
	states.set(dir, state);
	return state;
}

/**
 * Open the shared library (`~/.pi/registry`), cloning or adopting the legacy
 * checkout on first use. The caller holds the library lock. `fetch` is
 * requested by explicit operations; the first open in a process also fetches.
 * A failed fetch leaves the library usable offline.
 */
export async function openRegistryLibrary(
	executor: RegistryExecutor,
	runtime: RegistryRuntime,
	options: { fetch?: boolean } = {},
): Promise<LibrarySyncState> {
	const dir = runtime.libraryDir;
	if (await pathExists(join(dir, ".git"))) {
		const origin = await originOf(executor, dir);
		const branch = await currentBranch(executor, dir);
		if (origin !== runtime.remote || branch !== runtime.branch) await retire(dir, `bound to ${origin || "no remote"} (${branch || "detached"})`);
	} else if (await pathExists(dir)) {
		await retire(dir, "not a Git repository");
	}

	let imported = false;
	let cloned = false;
	if (!await pathExists(join(dir, ".git"))) {
		imported = await importLegacyCache(executor, runtime);
		if (!imported) {
			await clone(executor, runtime);
			cloned = true;
		}
	}
	await runGit(executor, dir, ["config", "core.autocrlf", "false"]);
	// Before anything reads dirty paths: a half-applied restore is never an edit to commit.
	await recoverInterruptedRestore(executor, dir);
	await recoverPublishStaging(dir);

	const key = `${dir}\0${runtime.remote}\0${runtime.branch}`;
	let offline = false;
	if (!cloned && (options.fetch || imported || !fetched.has(key))) {
		try { await runGit(executor, dir, ["fetch", "origin", "--prune"], { timeout: REGISTRY_GIT_NETWORK_TIMEOUT_MS }); }
		catch (error) {
			if (imported) throw error;
			offline = true;
			warn("registry:library-fetch-failed", { remote: runtime.remote, error: error instanceof Error ? error.message : String(error) });
		}
	}
	fetched.add(key);
	if (cloned || imported) await checkoutConfiguredBranch(executor, runtime);
	const state = await reconcile(executor, runtime, offline);
	// Commits left unpushed by an earlier failure or crash are backed up on the next explicit sync.
	if (options.fetch && !offline && state.ahead > 0 && state.behind === 0) {
		try {
			await pushLibrary(executor, runtime);
			const pushed = { ...state, ahead: 0 };
			states.set(dir, pushed);
			return pushed;
		} catch (error) {
			warn("registry:library-push-failed", { remote: runtime.remote, ahead: state.ahead, error: error instanceof Error ? error.message : String(error) });
			if (error instanceof ProtectedFileError) throw error;
		}
	}
	return state;
}
