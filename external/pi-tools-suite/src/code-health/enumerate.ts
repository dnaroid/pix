import { execFile } from "node:child_process";
import { lstat, opendir, readFile, realpath } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import ignore, { type Ignore } from "ignore";

const exec = promisify(execFile);

export const SCAN_LIMITS = Object.freeze({
	paths: 200_000,
	codeFiles: 20_000,
	fileBytes: 1024 * 1024,
	totalBytes: 192 * 1024 * 1024,
	deadlineMs: 120_000,
	gitBytes: 32 * 1024 * 1024,
});

/** Dependency, build, cache and tool-state directories never hold project-owned code. */
export const EXCLUDED_DIRS: ReadonlySet<string> = new Set([
	".pi", ".git", ".hg", ".svn", ".godot", ".idea", ".vscode", "node_modules", "bower_components", "jspm_packages",
	"dist", "build", "target", "coverage", ".nyc_output", ".next", ".nuxt", ".svelte-kit", ".output", "out", ".turbo",
	".parcel-cache", ".cache", ".artifacts", "vendor", "Pods", "Carthage", "DerivedData", "__pycache__", ".pytest_cache",
	".mypy_cache", ".ruff_cache", ".venv", "venv", ".tox", ".eggs", ".gradle", "obj", "bin", ".dart_tool", ".expo",
	".angular", ".vercel", ".serverless", "storybook-static", "site-packages",
]);

export interface Enumeration {
	paths: string[];
	complete: boolean;
	notices: string[];
	viaGit: boolean;
}

function gitEnv(root: string): NodeJS.ProcessEnv {
	const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith("GIT_")));
	// Never inherit an enclosing checkout's ignore rules for an independent project root.
	env.GIT_CEILING_DIRECTORIES = path.dirname(root);
	env.GIT_OPTIONAL_LOCKS = "0";
	env.GIT_TERMINAL_PROMPT = "0";
	return env;
}

export function gitOptions(): string[] {
	return ["-c", "core.fsmonitor=false", "-c", "core.untrackedCache=false", "-c", "core.quotePath=false"];
}

async function isGitRoot(root: string, signal?: AbortSignal): Promise<boolean> {
	try {
		const { stdout } = await exec("git", [...gitOptions(), "rev-parse", "--show-toplevel"], { cwd: root, env: gitEnv(root), signal, timeout: 5_000, maxBuffer: 16_384 });
		const top = await realpath(stdout.trim());
		return top === root || root.startsWith(top + path.sep);
	} catch {
		return false;
	}
}

export async function runGit(root: string, args: string[], signal?: AbortSignal, timeout = 15_000): Promise<string> {
	const { stdout } = await exec("git", [...gitOptions(), ...args], { cwd: root, env: gitEnv(root), signal, timeout, maxBuffer: SCAN_LIMITS.gitBytes, encoding: "utf8" });
	return stdout;
}

function excludedPath(name: string, extra: Ignore): boolean {
	const parts = name.split("/");
	for (let i = 0; i < parts.length - 1; i++) if (EXCLUDED_DIRS.has(parts[i]!)) return true;
	return extra.ignores(name);
}

/**
 * Lists project files relative to `root` (POSIX separators): Git tracked plus
 * untracked-not-ignored files when the root is inside a worktree, otherwise a
 * bounded walk honouring nested .gitignore files. Symlinks are never followed.
 */
export async function enumerateProject(root: string, exclude: readonly string[], deadline: number, signal?: AbortSignal): Promise<Enumeration> {
	const extra = ignore().add([...exclude]);
	const notices: string[] = [];
	if (await isGitRoot(root, signal)) {
		try {
			const out = await runGit(root, ["ls-files", "--cached", "--others", "--exclude-standard", "-z", "--", "."], signal, Math.max(1_000, deadline - Date.now()));
			const all = [...new Set(out.split("\0").filter(Boolean))];
			const paths = all.filter((name) => !name.includes("\\") && !excludedPath(name, extra)).sort();
			const complete = paths.length <= SCAN_LIMITS.paths;
			if (!complete) notices.push(`Path limit reached: only the first ${SCAN_LIMITS.paths} paths were considered.`);
			return { paths: paths.slice(0, SCAN_LIMITS.paths), complete, notices, viaGit: true };
		} catch {
			signal?.throwIfAborted();
			notices.push("Git file listing failed; fell back to a filesystem walk.");
		}
	}
	return walkProject(root, extra, deadline, notices, signal);
}

async function walkProject(root: string, extra: Ignore, deadline: number, notices: string[], signal?: AbortSignal): Promise<Enumeration> {
	const paths: string[] = [];
	let complete = true;
	const bounded = () => {
		signal?.throwIfAborted();
		if (Date.now() >= deadline || paths.length >= SCAN_LIMITS.paths) { complete = false; return false; }
		return true;
	};

	async function walk(dir: string, relative: string, rules: { base: string; matcher: Ignore }[], depth: number): Promise<void> {
		if (!bounded()) return;
		if (depth > 48) { complete = false; return; }
		const scoped = [...rules];
		try {
			const text = await readFile(path.join(dir, ".gitignore"), "utf8");
			scoped.push({ base: relative, matcher: ignore().add(text) });
		} catch { /* No ignore file at this level. */ }
		let handle;
		try {
			handle = await opendir(dir);
		} catch {
			complete = false;
			return;
		}
		const subdirs: string[] = [];
		for await (const entry of handle) {
			if (!bounded()) break;
			if (entry.isSymbolicLink() || EXCLUDED_DIRS.has(entry.name) && entry.isDirectory()) continue;
			const name = relative ? `${relative}/${entry.name}` : entry.name;
			const asDir = entry.isDirectory();
			let ignored = extra.ignores(asDir ? `${name}/` : name);
			for (const rule of scoped) {
				const local = rule.base ? name.slice(rule.base.length + 1) : name;
				const result = rule.matcher.test(asDir ? `${local}/` : local);
				if (result.ignored) ignored = true;
				if (result.unignored) ignored = false;
			}
			if (ignored) continue;
			if (asDir) subdirs.push(entry.name);
			else if (entry.isFile()) paths.push(name);
		}
		for (const sub of subdirs.sort()) {
			const name = relative ? `${relative}/${sub}` : sub;
			const info = await lstat(path.join(root, name)).catch(() => undefined);
			if (info?.isDirectory() && !info.isSymbolicLink()) await walk(path.join(root, name), name, scoped, depth + 1);
		}
	}

	await walk(root, "", [], 0);
	if (!complete) notices.push("Filesystem walk stopped at its time or path limit.");
	return { paths: paths.sort(), complete, notices, viaGit: false };
}

/** Commit counts per path over the last `days` days; empty outside Git or on failure. */
export async function readChurn(root: string, days: number, signal?: AbortSignal): Promise<Map<string, number>> {
	const churn = new Map<string, number>();
	try {
		const out = await runGit(root, ["log", `--since=${days}.days.ago`, "--no-renames", "--relative", "--format=", "--name-only", "--", "."], signal, 20_000);
		for (const line of out.split("\n")) {
			const name = line.trim();
			if (name) churn.set(name, (churn.get(name) ?? 0) + 1);
		}
	} catch {
		signal?.throwIfAborted();
	}
	return churn;
}
