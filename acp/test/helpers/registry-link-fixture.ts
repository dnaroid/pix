import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import { fileURLToPath } from "node:url";
import * as path from "node:path";
import { afterEach, beforeEach } from "node:test";

import type { RegistryContext } from "../../src/registry/context.js";
import { saveRegistryConfig } from "../../src/registry/config.js";
import { registryLibraryDir } from "../../src/registry/library/location.js";
import { DesktopRegistryService } from "../../src/registry/service.js";

// Real Git/filesystem scenarios: deadlock ceiling, not a performance assertion.
export const TIMEOUT_MS = 60_000;
const ENV_KEYS = ["GIT_CEILING_DIRECTORIES", "HOME", "XDG_CACHE_HOME", "PI_CONFIG_DIR", "PI_RESOURCE_REGISTRY_REMOTE", "PI_RESOURCE_REGISTRY_BRANCH",
	"PI_RESOURCE_REGISTRY_PROJECT_KEY", "GIT_AUTHOR_NAME", "GIT_AUTHOR_EMAIL", "GIT_COMMITTER_NAME", "GIT_COMMITTER_EMAIL", "GIT_CONFIG_GLOBAL"] as const;
const originalEnv: Record<string, string | undefined> = {};
const roots: string[] = [];

beforeEach(() => { for (const key of ENV_KEYS) originalEnv[key] = process.env[key]; });
afterEach(() => {
	for (const key of ENV_KEYS) {
		if (originalEnv[key] === undefined) delete process.env[key];
		else process.env[key] = originalEnv[key];
	}
	for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true });
});

export function git(cwd: string, args: string[]): string {
	const result = spawnSync("git", args, { cwd, encoding: "utf8" });
	if (result.status !== 0) throw new Error(result.stderr || result.stdout || `git ${args[0]} failed`);
	return (result.stdout ?? "").trim();
}

/** Isolated HOME with a seeded bare registry; use production defaults. */
export async function fixture(projectKey: string | null = "alpha") {
	const artifacts = fileURLToPath(new URL("../../../.pi/artifacts/", import.meta.url));
	fs.mkdirSync(artifacts, { recursive: true });
	const root = fs.mkdtempSync(path.join(artifacts, "registry-link-actions-"));
	process.env.GIT_CEILING_DIRECTORIES = fs.realpathSync(root);
	roots.push(root);
	const home = path.join(root, "home");
	fs.mkdirSync(home, { recursive: true });
	const gitConfig = path.join(home, ".gitconfig");
	fs.writeFileSync(gitConfig, "[core]\n\tautocrlf = false\n");
	Object.assign(process.env, {
		GIT_CONFIG_GLOBAL: gitConfig, HOME: home, XDG_CACHE_HOME: path.join(root, "cache"),
		GIT_AUTHOR_NAME: "Registry Test", GIT_AUTHOR_EMAIL: "registry@example.test",
		GIT_COMMITTER_NAME: "Registry Test", GIT_COMMITTER_EMAIL: "registry@example.test",
	});
	for (const key of ["PI_CONFIG_DIR", "PI_RESOURCE_REGISTRY_REMOTE", "PI_RESOURCE_REGISTRY_BRANCH", "PI_RESOURCE_REGISTRY_PROJECT_KEY"]) delete process.env[key];
	if (projectKey) process.env.PI_RESOURCE_REGISTRY_PROJECT_KEY = projectKey;
	const seed = path.join(root, "seed");
	const remote = path.join(root, "registry.git");
	fs.mkdirSync(path.join(seed, "skills", "demo"), { recursive: true });
	fs.writeFileSync(path.join(seed, "skills", "demo", "SKILL.md"), "---\ndescription: Demo skill\n---\n\nv1\n");
	git(seed, ["init", "-b", "main"]);
	git(seed, ["add", "."]);
	git(seed, ["commit", "-m", "Initial resources"]);
	git(root, ["init", "--bare", remote]);
	git(seed, ["remote", "add", "origin", remote]);
	git(seed, ["push", "-u", "origin", "main"]);
	await saveRegistryConfig(remote, "main");
	return { root, remote, project: project(root, "project") };
}

export function project(root: string, name: string, linkPublications?: boolean): string {
	const cwd = path.join(root, name);
	fs.mkdirSync(path.join(cwd, ".pi"), { recursive: true });
	fs.writeFileSync(path.join(cwd, ".pi", "pi-tools-suite.jsonc"), JSON.stringify({ resourceRegistry: { linkPublications } }));
	return cwd;
}

export function writeSkill(cwd: string, name: string, body = "local body\n"): string {
	const dir = path.join(cwd, ".pi", "skills", name);
	fs.mkdirSync(dir, { recursive: true });
	fs.writeFileSync(path.join(dir, "SKILL.md"), `---\ndescription: ${name}\n---\n\n${body}`);
	return dir;
}

export function ctx(cwd: string): RegistryContext & { notices: string[] } {
	const notices: string[] = [];
	return { cwd, hasUI: true, notices, ui: {
		confirm: async () => true, input: async () => undefined, editor: async () => undefined,
		notify: (message: string) => { notices.push(message); },
	} } as RegistryContext & { notices: string[] };
}

export function act(cwd: string, request: Record<string, unknown>) {
	return new DesktopRegistryService().action({ cwd, ...request } as Parameters<DesktopRegistryService["action"]>[0], ctx(cwd));
}

export function manifest(cwd: string) {
	return JSON.parse(fs.readFileSync(path.join(cwd, ".pi", "registry.jsonc"), "utf8"));
}

export const library = (...parts: string[]) => path.join(registryLibraryDir(), ...parts);
export const isLink = (file: string) => fs.lstatSync(file).isSymbolicLink();
