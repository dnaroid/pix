import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, test } from "node:test";
import type { RegistryExecutor } from "../src/registry/context.js";
import { registryExecutor } from "../src/registry/executor.js";
import { openRegistryLibrary } from "../src/registry/library/open.js";
import { pushLibrary, assertSafeCommit } from "../src/registry/library/safety.js";
import { LibrarySync } from "../src/registry/library/sync.js";
import type { RegistryRuntime } from "../src/registry/model.js";

const ENV_KEYS = ["HOME", "XDG_CACHE_HOME", "GIT_CONFIG_GLOBAL", "GIT_AUTHOR_NAME", "GIT_AUTHOR_EMAIL", "GIT_COMMITTER_NAME", "GIT_COMMITTER_EMAIL"] as const;
const saved = new Map<string, string | undefined>();
const syncs: LibrarySync[] = [];
let root: string;
// LibrarySync unrefs its debounce/retry timers and watcher so they never hold the
// ACP process open. A test awaiting only those would let the event loop drain and
// node:test cancel the file, so each test owns a ref'd keep-alive handle.
let keepAlive: NodeJS.Timeout | undefined;

function git(cwd: string, args: string[]): string {
	return execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
}

beforeEach(() => {
	keepAlive = setInterval(() => {}, 1_000);
	for (const key of ENV_KEYS) saved.set(key, process.env[key]);
	root = fs.mkdtempSync(path.join(os.tmpdir(), "acp-registry-sync-"));
	const home = path.join(root, "home");
	fs.mkdirSync(home, { recursive: true });
	fs.writeFileSync(path.join(home, ".gitconfig"), "[core]\n\tautocrlf = false\n[init]\n\tdefaultBranch = main\n");
	Object.assign(process.env, {
		HOME: home, XDG_CACHE_HOME: path.join(root, "cache"), GIT_CONFIG_GLOBAL: path.join(home, ".gitconfig"),
		GIT_AUTHOR_NAME: "T", GIT_AUTHOR_EMAIL: "t@example.test", GIT_COMMITTER_NAME: "T", GIT_COMMITTER_EMAIL: "t@example.test",
	});
});

afterEach(async () => {
	await Promise.all(syncs.splice(0).map((sync) => sync.dispose()));
	for (const [key, value] of saved) {
		if (value === undefined) delete process.env[key];
		else process.env[key] = value;
	}
	fs.rmSync(root, { recursive: true, force: true });
	clearInterval(keepAlive);
	keepAlive = undefined;
});

/** A bare remote with `skills/demo`, a seed clone, and the opened library. */
async function setup(): Promise<{ remote: string; seed: string; rt: RegistryRuntime }> {
	const remote = path.join(root, "registry.git");
	const seed = path.join(root, "seed");
	git(root, ["init", "--bare", "-b", "main", remote]);
	git(root, ["clone", remote, seed]);
	fs.mkdirSync(path.join(seed, "skills", "demo"), { recursive: true });
	fs.writeFileSync(path.join(seed, "skills", "demo", "SKILL.md"), "v1\n");
	git(seed, ["add", "."]);
	git(seed, ["commit", "-m", "seed"]);
	git(seed, ["push", "origin", "main"]);
	const rt: RegistryRuntime = { remote, branch: "main", libraryDir: path.join(process.env.HOME!, ".pi", "registry") };
	await openRegistryLibrary(registryExecutor, rt);
	return { remote, seed, rt };
}

function sync(executor: RegistryExecutor = registryExecutor, options: ConstructorParameters<typeof LibrarySync>[1] = {}): LibrarySync {
	const created = new LibrarySync(executor, { watch: false, ...options });
	syncs.push(created);
	return created;
}

function counting(counts: Map<string, number>, base: RegistryExecutor = registryExecutor): RegistryExecutor {
	return {
		exec(command, args, options) {
			counts.set(args[0] ?? "", (counts.get(args[0] ?? "") ?? 0) + 1);
			return base.exec(command, args, options);
		},
	};
}

const remoteHead = (remote: string) => git(root, ["--git-dir", remote, "rev-parse", "main"]);
const status = (dir: string) => git(dir, ["status", "--porcelain"]);

async function waitFor(condition: () => boolean, timeoutMs = 5_000): Promise<void> {
	const deadline = Date.now() + timeoutMs;
	while (!condition()) {
		if (Date.now() > deadline) throw new Error("Timed out waiting for condition");
		await new Promise((resolve) => setTimeout(resolve, 20));
	}
}

test("a credential added only by a merge is blocked even with log.diffMerges off", async () => {
	const { remote, rt } = await setup();
	const before = remoteHead(remote);
	const dir = rt.libraryDir;
	git(dir, ["config", "log.diffMerges", "off"]);
	git(dir, ["checkout", "-b", "side"]);
	git(dir, ["commit", "--allow-empty", "-m", "side"]);
	git(dir, ["checkout", "main"]);
	git(dir, ["merge", "--no-ff", "--no-commit", "side"]);
	fs.writeFileSync(path.join(dir, "config.env"), "dummy");
	git(dir, ["add", "config.env"]);
	git(dir, ["commit", "-m", "merge"]);
	await assert.rejects(pushLibrary(registryExecutor, rt), /credential/);
	assert.equal(remoteHead(remote), before);
});

test("credential changes cannot be committed or pushed even after a later deletion", async () => {
	const { remote, rt } = await setup();
	const before = remoteHead(remote);
	const file = "clickup.token";
	fs.writeFileSync(path.join(rt.libraryDir, file), "dummy");
	git(rt.libraryDir, ["add", file]);
	await assert.rejects(assertSafeCommit(registryExecutor, rt.libraryDir), /credential/);
	git(rt.libraryDir, ["commit", "-m", "unsafe"]);
	git(rt.libraryDir, ["rm", file]);
	git(rt.libraryDir, ["commit", "-m", "removed"]);
	await assert.rejects(pushLibrary(registryExecutor, rt), /credential/);
	assert.equal(remoteHead(remote), before);
});

test("direct edits are committed and pushed; project state is committed separately", async () => {
	const { remote, rt } = await setup();
	fs.writeFileSync(path.join(rt.libraryDir, "skills/demo/SKILL.md"), "edited\n");
	fs.mkdirSync(path.join(rt.libraryDir, "projects/key/plans"), { recursive: true });
	fs.writeFileSync(path.join(rt.libraryDir, "projects/key/plans/p.md"), "plan\n");
	fs.writeFileSync(path.join(rt.libraryDir, "skills/demo/draft.tmp"), "scratch\n");
	const s = sync();
	await s.flush();
	assert.equal(remoteHead(remote), git(rt.libraryDir, ["rev-parse", "HEAD"]));
	assert.deepEqual(git(rt.libraryDir, ["log", "-2", "--format=%s"]).split("\n").sort(), ["Edit skills/demo/SKILL.md", "Sync project state key"]);
	assert.equal(status(rt.libraryDir), "?? skills/demo/draft.tmp", "generated scratch is never committed");
	assert.deepEqual({ ahead: s.state?.ahead, retry: s.retryPending }, { ahead: 0, retry: false });
});

test("requests are debounced into one pass; a request during a pass schedules one more", async () => {
	const { rt } = await setup();
	const counts = new Map<string, number>();
	let release!: () => void;
	const gate = new Promise<void>((resolve) => { release = resolve; });
	let entered!: () => void;
	const passStarted = new Promise<void>((resolve) => { entered = resolve; });
	const gated: RegistryExecutor = {
		async exec(command, args, options) {
			if (args[0] === "reset" && counts.get("reset") === 1) { entered(); await gate; }
			return registryExecutor.exec(command, args, options);
		},
	};
	const s = sync(counting(counts, gated), { debounceMs: 30 });
	for (let i = 0; i < 5; i += 1) s.request();
	await passStarted;
	fs.writeFileSync(path.join(rt.libraryDir, "skills/demo/SKILL.md"), "during pass\n");
	s.request();
	s.request();
	release();
	await waitFor(() => (counts.get("reset") ?? 0) >= 2 && status(rt.libraryDir) === "");
	await new Promise((resolve) => setTimeout(resolve, 150));
	assert.equal(counts.get("reset"), 2, "five requests → one pass, requests during it → exactly one rerun");
	assert.equal(git(rt.libraryDir, ["log", "-1", "--format=%s"]), "Edit skills/demo/SKILL.md");
});

test("an edit made during staging is not lost: the staged snapshot commits, the edit gets its own commit", async () => {
	const { remote, rt } = await setup();
	const file = path.join(rt.libraryDir, "skills/demo/SKILL.md");
	fs.writeFileSync(file, "staged\n");
	let edited = false;
	const editing: RegistryExecutor = {
		exec(command, args, options) {
			if (args[0] === "commit" && !edited) { edited = true; fs.writeFileSync(file, "after staging\n"); }
			return registryExecutor.exec(command, args, options);
		},
	};
	await sync(editing).flush();
	assert.equal(git(rt.libraryDir, ["show", "HEAD~1:skills/demo/SKILL.md"]), "staged");
	assert.equal(git(rt.libraryDir, ["show", "HEAD:skills/demo/SKILL.md"]), "after staging");
	assert.equal(status(rt.libraryDir), "");
	assert.equal(remoteHead(remote), git(rt.libraryDir, ["rev-parse", "HEAD"]));
});

test("an offline backup retries with backoff; a restarted sync pushes the ahead commit", async () => {
	const { remote, rt } = await setup();
	const before = remoteHead(remote);
	const counts = new Map<string, number>();
	const offline: RegistryExecutor = counting(counts, {
		exec: async (command, args, options) => args[0] === "push" || args[0] === "fetch"
			? { stdout: "", stderr: "Could not resolve host", code: 128 }
			: registryExecutor.exec(command, args, options),
	});
	fs.writeFileSync(path.join(rt.libraryDir, "skills/demo/SKILL.md"), "offline edit\n");
	const first = sync(offline, { retryMinMs: 20, retryMaxMs: 40 });
	await first.flush();
	assert.equal(first.retryPending, true);
	assert.equal(first.state?.offline, true);
	assert.equal(status(rt.libraryDir), "", "the edit is committed locally while offline");
	await waitFor(() => (counts.get("fetch") ?? 0) >= 3);
	await first.dispose(); // Simulated process exit with an unpushed commit.
	assert.equal(first.retryPending, false);
	assert.equal(remoteHead(remote), before);

	const restarted = sync();
	await restarted.flush();
	assert.equal(remoteHead(remote), git(rt.libraryDir, ["rev-parse", "HEAD"]));
	assert.deepEqual({ ahead: restarted.state?.ahead, retry: restarted.retryPending }, { ahead: 0, retry: false });
});

test("a non-fast-forward remote stops sync without touching the tree or the remote", async () => {
	const { remote, seed, rt } = await setup();
	fs.writeFileSync(path.join(seed, "skills/demo/SKILL.md"), "remote\n");
	git(seed, ["commit", "-am", "remote edit"]);
	git(seed, ["push", "origin", "main"]);
	const remoteBefore = remoteHead(remote);
	fs.writeFileSync(path.join(rt.libraryDir, "skills/demo/SKILL.md"), "local\n");
	const s = sync();
	await s.flush();
	assert.equal(s.state?.diverged, true);
	assert.equal(s.retryPending, false, "divergence waits for explicit resolution, not backoff");
	assert.equal(remoteHead(remote), remoteBefore);
	assert.equal(fs.readFileSync(path.join(rt.libraryDir, "skills/demo/SKILL.md"), "utf8"), "local\n");
	assert.equal(git(rt.libraryDir, ["log", "-1", "--format=%s"]), "Edit skills/demo/SKILL.md");
});

test("the watcher starts a pass for a direct edit", { timeout: 15_000 }, async () => {
	const { remote, rt } = await setup();
	const s = sync(registryExecutor, { watch: true, debounceMs: 50 });
	s.start();
	// `state` is published mid-pass; only an attached watcher proves the edit
	// below cannot be absorbed by the initial pass or land before watching.
	await waitFor(() => s.watching, 10_000);
	await new Promise((resolve) => setTimeout(resolve, 100)); // FSEvents stream start-up.
	const events: number[] = [];
	s.onChange = (generation, skills) => { if (skills) events.push(generation); };
	fs.writeFileSync(path.join(rt.libraryDir, "skills/demo/SKILL.md"), "watched\n");
	await waitFor(() => { try { return git(root, ["--git-dir", remote, "show", "main:skills/demo/SKILL.md"]) === "watched"; } catch { return false; } }, 10_000);
	await waitFor(() => events.length > 0, 3000);
	assert.ok(events[0]! > 0);
});

test("two ACP processes syncing the same library serialize through the library lock", { timeout: 60_000 }, async () => {
	const { remote, rt } = await setup();
	const syncUrl = new URL("../src/registry/library/sync.ts", import.meta.url).href;
	const executorUrl = new URL("../src/registry/executor.ts", import.meta.url).href;
	const run = (name: string) => new Promise<{ code: number | null; stderr: string }>((resolve) => {
		const child = spawn(process.execPath, ["--import", "tsx", "--input-type=module", "-e", `
			import { promises as fs } from "node:fs";
			import { LibrarySync } from ${JSON.stringify(syncUrl)};
			import { registryExecutor } from ${JSON.stringify(executorUrl)};
			const dir = ${JSON.stringify(rt.libraryDir)};
			const sync = new LibrarySync(registryExecutor, { watch: false });
			for (let i = 0; i < 3; i += 1) {
				await fs.mkdir(dir + "/skills/${name}", { recursive: true });
				await fs.writeFile(dir + "/skills/${name}/SKILL.md", "${name} " + i + "\\n");
				await sync.flush();
				if (sync.retryPending || sync.state?.diverged) throw new Error("sync failed: " + JSON.stringify(sync.state));
			}
			await sync.dispose();
		`], { cwd: path.resolve(path.dirname(fileURLToPath(import.meta.url)), ".."), env: { ...process.env }, stdio: ["ignore", "ignore", "pipe"] });
		let stderr = "";
		child.stderr.on("data", (chunk) => { stderr += String(chunk); });
		child.on("exit", (code) => resolve({ code, stderr }));
	});
	const results = await Promise.all([run("alpha"), run("beta")]);
	for (const result of results) assert.equal(result.code, 0, result.stderr);
	assert.equal(status(rt.libraryDir), "");
	assert.equal(remoteHead(remote), git(rt.libraryDir, ["rev-parse", "HEAD"]));
	assert.equal(git(rt.libraryDir, ["show", "HEAD:skills/alpha/SKILL.md"]), "alpha 2");
	assert.equal(git(rt.libraryDir, ["show", "HEAD:skills/beta/SKILL.md"]), "beta 2");
	assert.ok(!fs.existsSync(path.join(rt.libraryDir, ".git", "index.lock")));
});
