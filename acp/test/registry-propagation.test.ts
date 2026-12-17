import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import type { RegistryContext } from "../src/registry/context.js";
import { DesktopRegistryService } from "../src/registry/service.js";
import { saveRegistryConfig } from "../src/registry/config.js";
import { parseRegistryPropagateRequest } from "../src/acp/registry-propagation-contract.js";

// Deadlock ceiling for real Git/filesystem scenarios, not a performance bound.
const GIT_INTEGRATION_TIMEOUT_MS = 60_000;
const ENV_KEYS = ["HOME", "XDG_CACHE_HOME", "PI_CONFIG_DIR", "PI_RESOURCE_REGISTRY_REMOTE", "PI_RESOURCE_REGISTRY_BRANCH",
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

function git(cwd: string, args: string[]): string {
	const result = spawnSync("git", args, { cwd, encoding: "utf8", env: process.env });
	if (result.status !== 0) throw new Error(result.stderr || result.stdout || `git ${args[0]} failed`);
	return (result.stdout ?? "").trim();
}

function ctx(cwd: string): RegistryContext {
	return { cwd, hasUI: false, ui: { confirm: async () => false, input: async () => undefined, editor: async () => undefined, notify: () => undefined } };
}

const skillFile = (project: string) => path.join(project, ".pi", "skills", "demo", "SKILL.md");

/** Global skill `demo` installed in source + targets; source then publishes v2. */
async function fixture(targetNames: string[]) {
	const root = fs.mkdtempSync(path.join(os.tmpdir(), "acp-registry-propagation-"));
	roots.push(root);
	const home = path.join(root, "home");
	fs.mkdirSync(home, { recursive: true });
	fs.writeFileSync(path.join(home, ".gitconfig"), "[core]\n\tautocrlf = false\n");
	Object.assign(process.env, {
		HOME: home, XDG_CACHE_HOME: path.join(root, "cache"), GIT_CONFIG_GLOBAL: path.join(home, ".gitconfig"),
		GIT_AUTHOR_NAME: "Registry Test", GIT_AUTHOR_EMAIL: "registry@example.test",
		GIT_COMMITTER_NAME: "Registry Test", GIT_COMMITTER_EMAIL: "registry@example.test",
	});
	for (const key of ["PI_CONFIG_DIR", "PI_RESOURCE_REGISTRY_REMOTE", "PI_RESOURCE_REGISTRY_BRANCH", "PI_RESOURCE_REGISTRY_PROJECT_KEY"]) delete process.env[key];
	// These v1 lifecycle scenarios require independent project copies after push.
	process.env.PI_CONFIG_DIR = path.join(home, "copy-config");
	fs.mkdirSync(process.env.PI_CONFIG_DIR, { recursive: true });
	fs.writeFileSync(path.join(process.env.PI_CONFIG_DIR, "pi-tools-suite.jsonc"), JSON.stringify({ resourceRegistry: { linkPublications: false } }));
	const seed = path.join(root, "seed");
	const remote = path.join(root, "registry.git");
	fs.mkdirSync(path.join(seed, "skills", "demo"), { recursive: true });
	fs.writeFileSync(path.join(seed, "skills", "demo", "SKILL.md"), "---\ndescription: Demo skill\n---\n\nv1\n");
	git(seed, ["init"]);
	git(seed, ["add", "."]);
	git(seed, ["commit", "-m", "Initial"]);
	git(seed, ["branch", "-M", "main"]);
	git(root, ["init", "--bare", remote]);
	git(seed, ["remote", "add", "origin", remote]);
	git(seed, ["push", "-u", "origin", "main"]);
	await saveRegistryConfig(remote, "main");
	process.env.PI_RESOURCE_REGISTRY_PROJECT_KEY = "alpha";

	const svc = new DesktopRegistryService();
	const source = path.join(root, "source");
	const targets = targetNames.map((name) => path.join(root, name));
	for (const project of [source, ...targets]) {
		fs.mkdirSync(project, { recursive: true });
		const snapshot = await svc.action({ cwd: project, action: "install", type: "skill", name: "demo" }, ctx(project));
		assert.equal(snapshot.error, undefined);
	}
	return {
		root, svc, source, targets,
		async publishV2() {
			fs.writeFileSync(skillFile(source), "---\ndescription: Demo skill\n---\n\nv2\n");
			const pushed = await svc.action({ cwd: source, action: "push", type: "skill", name: "demo" }, ctx(source));
			assert.equal(pushed.error, undefined);
		},
	};
}

test("propagation applies clean updates, skips diverged, opted-out and missing projects", { timeout: GIT_INTEGRATION_TIMEOUT_MS }, async () => {
	const f = await fixture(["clean", "diverged", "opted-out"]);
	const [clean, diverged, optedOut] = f.targets as [string, string, string];
	fs.appendFileSync(skillFile(diverged), "local edit\n");
	fs.writeFileSync(path.join(optedOut, ".pi", "pi-tools-suite.jsonc"), "{ \"resourceRegistry\": { \"autoApplyUpdates\": false } }\n");
	const divergedBefore = fs.readFileSync(skillFile(diverged), "utf8");
	await f.publishV2();
	const missing = path.join(f.root, "unmounted");

	const report = await f.svc.propagate({ cwd: f.source, projects: [f.source, clean, diverged, optedOut, missing] });

	assert.deepEqual(report.updated, [{ project: clean, type: "skill", name: "demo" }]);
	assert.deepEqual(report.conflicts, [{ project: diverged, type: "skill", name: "demo", reason: "local-changes" }]);
	assert.deepEqual(report.failures, []);
	assert.deepEqual(report.unavailable, [missing]);
	assert.match(fs.readFileSync(skillFile(clean), "utf8"), /v2/);
	assert.equal(fs.readFileSync(skillFile(diverged), "utf8"), divergedBefore, "diverged copy is never touched");
	assert.match(fs.readFileSync(skillFile(optedOut), "utf8"), /v1/);
	const after = await f.svc.action({ cwd: clean, action: "refresh" }, ctx(clean));
	assert.equal(after.items.find((item) => item.id === "skill:demo")?.status, "up-to-date");
});

test("a local edit made during apply wins and is reported as a race", { timeout: GIT_INTEGRATION_TIMEOUT_MS }, async () => {
	const f = await fixture(["racer"]);
	const [racer] = f.targets as [string];
	await f.publishV2();
	const userEdit = "---\ndescription: Demo skill\n---\n\nv1 edited by the user\n";

	const report = await f.svc.propagate({ cwd: f.source, projects: [racer] }, undefined, {
		// Deterministic interleaving: the user saves after selection, before the write.
		beforeWrite: async (project) => { if (project === racer) fs.writeFileSync(skillFile(racer), userEdit); },
	});

	assert.deepEqual(report.updated, []);
	assert.deepEqual(report.conflicts, [{ project: racer, type: "skill", name: "demo", reason: "local-edit-race" }]);
	assert.equal(fs.readFileSync(skillFile(racer), "utf8"), userEdit);
	const status = await f.svc.action({ cwd: racer, action: "refresh" }, ctx(racer));
	assert.equal(status.items.find((item) => item.id === "skill:demo")?.status, "diverged", "baseline was not advanced");
});

test("resource filter limits propagation; request parser rejects unsafe input", { timeout: GIT_INTEGRATION_TIMEOUT_MS }, async () => {
	const f = await fixture(["target"]);
	const [target] = f.targets as [string];
	await f.publishV2();
	const filtered = await f.svc.propagate({ cwd: f.source, projects: [target], resources: [{ type: "agent", name: "demo" }] });
	assert.deepEqual(filtered.updated, []);
	assert.match(fs.readFileSync(skillFile(target), "utf8"), /v1/);

	assert.equal(parseRegistryPropagateRequest({ cwd: "/p", projects: ["/q"], resources: [{ type: "skill", name: "../x" }] }), undefined);
	assert.equal(parseRegistryPropagateRequest({ cwd: "/p", projects: "/q" }), undefined);
	assert.deepEqual(parseRegistryPropagateRequest({ cwd: "/p", projects: ["/q"] }), { cwd: "/p", projects: ["/q"] });
});
