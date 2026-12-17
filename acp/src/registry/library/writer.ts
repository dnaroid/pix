import type { RegistryExecutor } from "../context.js";
import { runGit } from "../git.js";
import { REGISTRY_GIT_NETWORK_TIMEOUT_MS } from "../lock-timing.js";
import type { RegistryRuntime } from "../model.js";
import { libraryState } from "./open.js";

/** Stage exact pathspecs; true when any of them differs from HEAD. */
export async function stageLibraryPaths(executor: RegistryExecutor, runtime: RegistryRuntime, paths: readonly string[], options: { all?: boolean } = {}): Promise<boolean> {
	await runGit(executor, runtime.libraryDir, ["add", ...(options.all === false ? [] : ["-A"]), "--", ...paths]);
	return Boolean((await runGit(executor, runtime.libraryDir, ["status", "--porcelain", "--", ...paths])).stdout.trim());
}

export async function pushLibrary(executor: RegistryExecutor, runtime: RegistryRuntime): Promise<void> {
	await runGit(executor, runtime.libraryDir, ["push", "-u", "origin", runtime.branch], { timeout: REGISTRY_GIT_NETWORK_TIMEOUT_MS });
}

/**
 * Commit exactly `paths` and back the library up to the remote. A diverged
 * library refuses before committing. A failed push keeps the commit in the
 * library (the source of truth); the next explicit sync pushes it.
 */
export async function commitLibraryPaths(
	executor: RegistryExecutor, runtime: RegistryRuntime, paths: readonly string[], message: string,
	options: { push?: boolean } = {},
): Promise<string> {
	if (libraryState(runtime.libraryDir)?.diverged) {
		throw new Error("The Registry library and its remote have diverged; nothing was published. Resolve the divergence before publishing.");
	}
	await runGit(executor, runtime.libraryDir, ["commit", "-m", message, "--", ...paths]);
	// An intermediate commit (restore checkpoint) is pushed together with the final one.
	if (options.push !== false) {
		try { await pushLibrary(executor, runtime); }
		catch (error) {
			throw new Error(`The change was committed to the Registry library, but pushing it to the remote failed; the next sync retries it. ${error instanceof Error ? error.message : String(error)}`);
		}
	}
	return (await runGit(executor, runtime.libraryDir, ["rev-parse", "HEAD"])).stdout.trim();
}
