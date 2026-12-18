import type { RegistryExecutor } from "../context.js";
import { runGit } from "../git.js";
import { REGISTRY_GIT_NETWORK_TIMEOUT_MS } from "../lock-timing.js";
import type { RegistryRuntime } from "../model.js";
import { assertSafePaths } from "../protected-files.js";

const changes = ["--name-only", "-z", "--no-renames", "--diff-filter=ACMRT"];

export async function assertSafeCommit(executor: RegistryExecutor, dir: string, paths?: readonly string[]): Promise<void> {
	// commit -- paths also reads unstaged edits. Plain commit only reads the index.
	for (const flags of paths ? [["--cached"], []] : [["--cached"]]) {
		const result = await runGit(executor, dir, ["diff", ...flags, ...changes, "--", ...(paths ?? [])]);
		assertSafePaths(result.stdout.split("\0"));
	}
}

export async function assertSafeRevision(executor: RegistryExecutor, dir: string, revision: string, paths: readonly string[]): Promise<void> {
	const result = await runGit(executor, dir, ["ls-tree", "-r", "-z", "--name-only", revision, "--", ...paths]);
	assertSafePaths(result.stdout.split("\0"));
}

export async function pushLibrary(executor: RegistryExecutor, runtime: RegistryRuntime): Promise<void> {
	const { libraryDir: dir, branch } = runtime;
	const sha = (await runGit(executor, dir, ["rev-parse", "--verify", "refs/heads/" + branch])).stdout.trim();
	const remote = "refs/remotes/origin/" + branch;
	const exists = await runGit(executor, dir, ["rev-parse", "--verify", "--quiet", remote], { allowFailure: true });
	// A net diff would miss a credential added and removed between backups.
	const log = await runGit(executor, dir, ["-c", "log.diffMerges=separate", "log", "--format=", "--root", "-m", ...changes, exists.code ? sha : remote + ".." + sha, "--"]);
	assertSafePaths(log.stdout.split("\0"));
	await runGit(executor, dir, ["push", "--no-follow-tags", "origin", sha + ":refs/heads/" + branch], { timeout: REGISTRY_GIT_NETWORK_TIMEOUT_MS });
}
