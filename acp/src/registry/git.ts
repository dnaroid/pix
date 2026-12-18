import { RegistryExecutor } from "./context.js";
import { loadRegistryConfig } from "./config-reader.js";
import { projectArtifactRelativePaths, projectKeyFromGitRemote, registryResourceRelativePath, validateName } from "./paths.js";
import { PROJECT_DIR, ProjectArtifact, RegistryRuntime, ResourceType } from "./model.js";
import { join } from "node:path";
import { promises as fs } from "node:fs";
import { randomUUID } from "node:crypto";
import { lock } from "proper-lockfile";
import { libraryRevision } from "./library/revisions.js";

const AUTO_PROJECT_KEY_FILE = "registry-project-key";
const AUTO_PROJECT_KEY_PATTERN = /^local-[0-9a-f]{32}$/;

async function savedProjectKey(file: string): Promise<string | undefined> {
	try {
		const stat = await fs.lstat(file);
		if (!stat.isFile()) throw new Error(`Invalid generated Registry key file: ${file}`);
		const saved = (await fs.readFile(file, "utf8")).trim();
		if (!AUTO_PROJECT_KEY_PATTERN.test(saved)) throw new Error(`Invalid generated Registry key in ${file}`);
		return saved;
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
	}
}

/** A stable, project-local fallback. Kept separate from explicit projectKey so Git origin can supersede it. */
async function autoProjectKey(cwd: string): Promise<string> {
	const projectDir = join(cwd, PROJECT_DIR);
	const directory = await fs.lstat(projectDir);
	if (!directory.isDirectory() || directory.isSymbolicLink()) throw new Error("Project .pi must be a directory to store its Registry key.");
	const file = join(projectDir, AUTO_PROJECT_KEY_FILE);
	// The lock also protects concurrent ACP processes; publishing via rename means
	// readers never see a half-written key, even after an interrupted process.
	const unlock = await lock(file, {
		realpath: false,
		stale: 60_000,
		update: 10_000,
		retries: { retries: 30, factor: 1, minTimeout: 100, maxTimeout: 100 },
	});
	try {
		const saved = await savedProjectKey(file);
		if (saved) return saved;
		const generated = `local-${randomUUID().replace(/-/g, "")}`;
		const temporary = join(projectDir, `.${AUTO_PROJECT_KEY_FILE}.${randomUUID()}.tmp`);
		try {
			await fs.writeFile(temporary, `${generated}\n`, { flag: "wx", mode: 0o600 });
			await fs.rename(temporary, file);
		} finally {
			await fs.rm(temporary, { force: true });
		}
		return generated;
	} finally {
		await unlock();
	}
}

export async function runGit(
	executor: RegistryExecutor,
	cwd: string,
	args: string[],
	options: { allowFailure?: boolean; timeout?: number } = {},
): Promise<{ stdout: string; stderr: string; code: number }> {
	const result = await executor.exec("git", args, { cwd, timeout: options.timeout ?? 120_000 });
	const code = result.code ?? 0;
	const stdout = result.stdout ?? "";
	const stderr = result.stderr ?? "";
	if (code !== 0 && !options.allowFailure) {
		throw new Error(stderr.trim() || stdout.trim() || `git ${args[0] ?? "command"} failed with exit code ${code}`);
	}
	return { stdout, stderr, code };
}

async function configuredOrDerivedKey(executor: RegistryExecutor, cwd: string): Promise<string | undefined> {
	const configured = loadRegistryConfig(cwd).projectKey?.trim();
	if (configured) {
		validateName(configured);
		return configured;
	}
	const origin = (await runGit(executor, cwd, ["remote", "get-url", "origin"], { allowFailure: true })).stdout.trim();
	return projectKeyFromGitRemote(origin);
}

export async function existingProjectKey(executor: RegistryExecutor, cwd: string): Promise<string | undefined> {
	const key = await configuredOrDerivedKey(executor, cwd);
	if (key) return key;
	const dir = join(cwd, PROJECT_DIR);
	if (!(await fs.lstat(dir)).isDirectory()) throw new Error("Project .pi must be a directory.");
	return savedProjectKey(join(dir, AUTO_PROJECT_KEY_FILE));
}

export async function resolveProjectKey(executor: RegistryExecutor, cwd: string): Promise<string> {
	return (await configuredOrDerivedKey(executor, cwd)) ?? autoProjectKey(cwd);
}

/** Newest library commit touching `rel` (served from the in-process revision index). */
export async function pathRevision(executor: RegistryExecutor, runtime: RegistryRuntime, rel: string): Promise<string | undefined> {
	return libraryRevision(executor, runtime.libraryDir, [rel]);
}

export async function projectArtifactRevision(
	executor: RegistryExecutor,
	runtime: RegistryRuntime,
	projectKey: string,
	artifact: ProjectArtifact,
): Promise<string | undefined> {
	return libraryRevision(executor, runtime.libraryDir, projectArtifactRelativePaths(projectKey, artifact));
}

export async function resourceRevision(executor: RegistryExecutor, runtime: RegistryRuntime, type: ResourceType, name: string): Promise<string | undefined> {
	const file = registryResourceRelativePath(type, name, runtime);
	return libraryRevision(executor, runtime.libraryDir, type === "agent" ? [file, file.slice(0, -3)] : [file]);
}
