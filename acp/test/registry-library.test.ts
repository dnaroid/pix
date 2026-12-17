import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import type { RegistryExecutor } from "../src/registry/context.js";
import { registryExecutor } from "../src/registry/executor.js";
import { libraryState, openRegistryLibrary } from "../src/registry/library/open.js";
import { libraryRevision } from "../src/registry/library/revisions.js";
import { commitLibraryPaths } from "../src/registry/library/writer.js";
import type { RegistryRuntime } from "../src/registry/model.js";

const ENV_KEYS = ["HOME", "XDG_CACHE_HOME", "GIT_CONFIG_GLOBAL", "GIT_AUTHOR_NAME", "GIT_AUTHOR_EMAIL", "GIT_COMMITTER_NAME", "GIT_COMMITTER_EMAIL"] as const;
const saved = new Map<string, string | undefined>();
let root: string;

function git(cwd: string, args: string[]): string {
	return execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
}

beforeEach(() => {
	for (const key of ENV_KEYS) saved.set(key, process.env[key]);
	root = fs.mkdtempSync(path.join(os.tmpdir(), "acp-registry-library-"));
	const home = path.join(root, "home");
	fs.mkdirSync(home, { recursive: true });
	fs.writeFileSync(path.join(home, ".gitconfig"), "[core]\n\tautocrlf = false\n[init]\n\tdefaultBranch = main\n");
	Object.assign(process.env, {
		HOME: home, XDG_CACHE_HOME: path.join(root, "cache"), GIT_CONFIG_GLOBAL: path.join(home, ".gitconfig"),
		GIT_AUTHOR_NAME: "T", GIT_AUTHOR_EMAIL: "t@example.test", GIT_COMMITTER_NAME: "T", GIT_COMMITTER_EMAIL: "t@example.test",
	});
});

afterEach(() => {
	for (const [key, value] of saved) {
		if (value === undefined) delete process.env[key];
		else process.env[key] = value;
	}
	fs.rmSync(root, { recursive: true, force: true });
});

/** A bare remote seeded with `skills/<name>/SKILL.md` for each name, plus a seed clone. */
function createRemote(names: readonly string[] = ["demo"]): { remote: string; seed: string } {
	const remote = path.join(root, "registry.git");
	const seed = path.join(root, "seed");
	git(root, ["init", "--bare", "-b", "main", remote]);
	git(root, ["clone", remote, seed]);
	for (const name of names) {
		fs.mkdirSync(path.join(seed, "skills", name), { recursive: true });
		fs.writeFileSync(path.join(seed, "skills", name, "SKILL.md"), `---\ndescription: ${name}\n---\nv1\n`);
	}
	git(seed, ["add", "."]);
	git(seed, ["commit", "-m", "seed"]);
	git(seed, ["push", "origin", "main"]);
	return { remote, seed };
}

function runtime(remote: string): RegistryRuntime {
	return { remote, branch: "main", libraryDir: path.join(process.env.HOME!, ".pi", "registry") };
}

function remoteEdit(seed: string, content: string): void {
	fs.writeFileSync(path.join(seed, "skills", "demo", "SKILL.md"), content);
	git(seed, ["commit", "-am", "remote edit"]);
	git(seed, ["push", "origin", "main"]);
}

test("first open clones into ~/.pi/registry and fast-forwards clean remote changes", async () => {
	const { remote, seed } = createRemote();
	const rt = runtime(remote);
	assert.equal((await openRegistryLibrary(registryExecutor, rt)).behind, 0);
	assert.match(fs.readFileSync(path.join(rt.libraryDir, "skills/demo/SKILL.md"), "utf8"), /v1/);
	remoteEdit(seed, "v2\n");
	// Without fetch the library stays as is (snapshots never go to the network).
	await openRegistryLibrary(registryExecutor, rt);
	assert.match(fs.readFileSync(path.join(rt.libraryDir, "skills/demo/SKILL.md"), "utf8"), /v1/);
	const state = await openRegistryLibrary(registryExecutor, rt, { fetch: true });
	assert.deepEqual({ ahead: state.ahead, behind: state.behind, diverged: state.diverged }, { ahead: 0, behind: 0, diverged: false });
	assert.equal(fs.readFileSync(path.join(rt.libraryDir, "skills/demo/SKILL.md"), "utf8"), "v2\n");
});

test("divergence stops without touching the tree and refuses to publish", async () => {
	const { remote, seed } = createRemote();
	const rt = runtime(remote);
	await openRegistryLibrary(registryExecutor, rt);
	remoteEdit(seed, "remote\n");
	// A local commit the remote does not have; the push is rejected (non-ff).
	fs.writeFileSync(path.join(rt.libraryDir, "skills/demo/notes.md"), "local\n");
	git(rt.libraryDir, ["add", "skills/demo/notes.md"]);
	git(rt.libraryDir, ["commit", "-m", "local"]);
	const head = git(rt.libraryDir, ["rev-parse", "HEAD"]);
	const state = await openRegistryLibrary(registryExecutor, rt, { fetch: true });
	assert.equal(state.diverged, true);
	assert.equal(git(rt.libraryDir, ["rev-parse", "HEAD"]), head);
	assert.match(fs.readFileSync(path.join(rt.libraryDir, "skills/demo/SKILL.md"), "utf8"), /v1/);
	fs.writeFileSync(path.join(rt.libraryDir, "skills/demo/more.md"), "x\n");
	git(rt.libraryDir, ["add", "skills/demo/more.md"]);
	await assert.rejects(commitLibraryPaths(registryExecutor, rt, ["skills/demo/more.md"], "blocked"), /diverged/);
	assert.equal(git(rt.libraryDir, ["rev-parse", "HEAD"]), head);
});

test("a dirty library is never fast-forwarded", async () => {
	const { remote, seed } = createRemote();
	const rt = runtime(remote);
	await openRegistryLibrary(registryExecutor, rt);
	remoteEdit(seed, "remote\n");
	fs.writeFileSync(path.join(rt.libraryDir, "skills/demo/SKILL.md"), "uncommitted\n");
	const state = await openRegistryLibrary(registryExecutor, rt, { fetch: true });
	assert.equal(state.dirty, true);
	assert.equal(state.behind, 1);
	assert.equal(fs.readFileSync(path.join(rt.libraryDir, "skills/demo/SKILL.md"), "utf8"), "uncommitted\n");
});

test("a failed push keeps the commit; the next explicit sync (e.g. after restart) pushes it", async () => {
	const { remote } = createRemote();
	const rt = runtime(remote);
	await openRegistryLibrary(registryExecutor, rt);
	const failingPush: RegistryExecutor = {
		exec: async (command, args, options) => args[0] === "push"
			? { stdout: "", stderr: "Injected offline push", code: 1 }
			: registryExecutor.exec(command, args, options),
	};
	fs.writeFileSync(path.join(rt.libraryDir, "skills/demo/SKILL.md"), "local v2\n");
	git(rt.libraryDir, ["add", "skills/demo/SKILL.md"]);
	await assert.rejects(commitLibraryPaths(failingPush, rt, ["skills/demo/SKILL.md"], "edit"), /committed to the Registry library/);
	const local = git(rt.libraryDir, ["rev-parse", "HEAD"]);
	assert.notEqual(git(root, ["--git-dir", remote, "rev-parse", "main"]), local);
	assert.equal((await openRegistryLibrary(registryExecutor, rt, { fetch: true })).ahead, 0);
	assert.equal(git(root, ["--git-dir", remote, "rev-parse", "main"]), local);
});

test("an unreachable remote leaves the existing library usable offline", async () => {
	const { remote } = createRemote();
	const rt = runtime(remote);
	await openRegistryLibrary(registryExecutor, rt);
	const offline: RegistryExecutor = {
		exec: async (command, args, options) => args[0] === "fetch"
			? { stdout: "", stderr: "Could not resolve host", code: 128 }
			: registryExecutor.exec(command, args, options),
	};
	const state = await openRegistryLibrary(offline, rt, { fetch: true });
	assert.equal(state.offline, true);
	assert.equal(libraryState(rt.libraryDir)?.offline, true);
	assert.ok(fs.existsSync(path.join(rt.libraryDir, "skills/demo/SKILL.md")));
});

test("a library bound to another remote is moved to registry-backups, never deleted", async () => {
	const { remote } = createRemote();
	const rt = runtime(remote);
	await openRegistryLibrary(registryExecutor, rt);
	fs.writeFileSync(path.join(rt.libraryDir, "marker"), "keep\n");
	const other = path.join(root, "other.git");
	git(root, ["clone", "--bare", remote, other]);
	await openRegistryLibrary(registryExecutor, { ...rt, remote: other });
	const backups = path.join(process.env.HOME!, ".pi", "registry-backups");
	const [backup] = fs.readdirSync(backups);
	assert.equal(fs.readFileSync(path.join(backups, backup!, "marker"), "utf8"), "keep\n");
	assert.equal(git(rt.libraryDir, ["remote", "get-url", "origin"]), other);
});

test("the legacy disposable checkout is adopted instead of cloning when its origin matches", async () => {
	const { remote } = createRemote();
	const legacy = path.join(process.env.XDG_CACHE_HOME!, "pi", "resource-registry-desktop");
	fs.mkdirSync(path.dirname(legacy), { recursive: true });
	git(root, ["clone", remote, legacy]);
	fs.writeFileSync(path.join(legacy, "stray.tmp"), "dropped\n");
	const rt = runtime(remote);
	await openRegistryLibrary(registryExecutor, rt);
	assert.equal(fs.existsSync(legacy), false);
	assert.equal(fs.existsSync(path.join(rt.libraryDir, "stray.tmp")), false);
	assert.ok(fs.existsSync(path.join(rt.libraryDir, "skills/demo/SKILL.md")));
});

test("revision index matches git log -1 and is fast for 100+ resources", async () => {
	const names = Array.from({ length: 120 }, (_, index) => `skill-${index}`);
	const { remote, seed } = createRemote(names);
	for (const name of names.slice(0, 30)) {
		fs.appendFileSync(path.join(seed, "skills", name, "SKILL.md"), "edit\n");
		git(seed, ["commit", "-am", `edit ${name}`]);
	}
	git(seed, ["push", "origin", "main"]);
	const rt = runtime(remote);
	await openRegistryLibrary(registryExecutor, rt);
	const started = performance.now();
	const revisions = await Promise.all(names.map((name) => libraryRevision(registryExecutor, rt.libraryDir, [`skills/${name}`])));
	const elapsed = performance.now() - started;
	for (const [index, name] of names.entries()) {
		if (index % 17 !== 0) continue;
		assert.equal(revisions[index], git(rt.libraryDir, ["log", "-1", "--format=%H", "--", `skills/${name}`]));
	}
	assert.ok(elapsed < 1000, `revision lookups took ${elapsed.toFixed(0)} ms`);
	// Incremental update after a new commit.
	fs.appendFileSync(path.join(rt.libraryDir, "skills", "skill-99", "SKILL.md"), "more\n");
	git(rt.libraryDir, ["commit", "-am", "local"]);
	assert.equal(await libraryRevision(registryExecutor, rt.libraryDir, ["skills/skill-99", "skills/skill-1"]), git(rt.libraryDir, ["rev-parse", "HEAD"]));
});
