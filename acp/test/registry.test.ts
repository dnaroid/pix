import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as path from "node:path";
import { test } from "node:test";
import type { RegistryExecutor } from "../src/registry/context.js";
import { registryExecutor } from "../src/registry/executor.js";
import { DesktopRegistryService } from "../src/registry/service.js";
import { loadRuntimeConfig, saveRegistryConfig } from "../src/registry/config.js";
import { loadRegistryConfig } from "../src/registry/config-reader.js";
import { resolveProjectKey } from "../src/registry/git.js";
import { projectKeyFromGitRemote } from "../src/registry/paths.js";
import { collectRegistryUiSnapshot } from "../src/registry/status.js";
import {
	GIT_INTEGRATION_TIMEOUT_MS,
	tempRoot,
	git,
	createRegistry,
	isolate,
	harness,
	service,
	scopeFixture,
	act,
	item,
} from "./helpers/registry-fixture.js";

test("onboarding Registry install only uses global publications and never replaces local copies", { timeout: GIT_INTEGRATION_TIMEOUT_MS }, async t => {
	const { project, seed, h } = await scopeFixture();
	const svc = service();
	const scoped = path.join(seed, "projects", "alpha", "skills", "scoped");
	fs.mkdirSync(scoped, { recursive: true });
	fs.writeFileSync(path.join(scoped, "SKILL.md"), "Project-only skill\n");
	git(seed, ["add", "."]);
	git(seed, ["commit", "-m", "Add project-only skill"]);
	git(seed, ["push"]);
	const install = (name: string) => svc.action({ cwd: project, action: "install-global", type: "skill", name }, h.ctx);
	assert.match((await install("scoped")).error ?? "", /no longer available/);
	const file = path.join(project, ".pi", "skills", "demo", "SKILL.md");
	const rename = fs.promises.rename;
	const fail = t.mock.method(fs.promises, "rename", async (source, destination) => {
		if (destination === path.join(project, ".pi", "registry.jsonc")) {
			assert.ok(fs.existsSync(file), "copy finished before the simulated provenance failure");
			throw new Error("provenance write failed");
		}
		return rename(source, destination);
	});
	try {
		assert.match((await install("demo")).error ?? "", /provenance write failed/);
		assert.equal(fs.existsSync(path.dirname(file)), false, "rollback removes only the failed install");
	} finally {
		fail.mock.restore();
	}
	assert.equal((await install("demo")).error, undefined);
	assert.equal((await install("demo")).error, undefined, "identical completed install can be retried");
	fs.writeFileSync(file, "Local edits\n");
	assert.match((await install("demo")).error ?? "", /cannot replace it/);
	assert.equal(fs.readFileSync(file, "utf8"), "Local edits\n");
	assert.equal(h.confirmations.length, 0);
});

test("installed agent model choices are isolated from authored files and publication, and reset uses current original", { timeout: GIT_INTEGRATION_TIMEOUT_MS }, async () => {
	const { project, seed, h } = await scopeFixture();
	const svc = service();
	const installed = await act(project, { action: "install", type: "agent", name: "reviewer" }, h.ctx, svc);
	assert.equal(installed.error, undefined);
	assert.deepEqual(item(installed, "agent:reviewer").agentModel, { original: "test/model", parentAware: false });
	const file = path.join(project, ".pi", "agents", "reviewer.md");
	const authored = fs.readFileSync(file, "utf8");
	const published = git(seed, ["rev-parse", "HEAD"]);
	const changed = await svc.action({ cwd: project, action: "set-agent-model", type: "agent", name: "reviewer", model: "chosen/model:high" }, h.ctx);
	assert.equal(changed.error, undefined);
	assert.equal(item(changed, "agent:reviewer").status, "up-to-date");
	assert.equal(item(changed, "agent:reviewer").agentModel?.override, "chosen/model:high");
	assert.equal(fs.readFileSync(file, "utf8"), authored);
	assert.equal(git(seed, ["rev-parse", "HEAD"]), published);
	assert.equal(item(await act(project, { action: "refresh" }, h.ctx, service()), "agent:reviewer").agentModel?.override, "chosen/model:high");
	const independent = path.join(project, "other");
	fs.mkdirSync(independent);
	assert.equal((await act(independent, { action: "refresh" }, { ...h.ctx, cwd: independent }, service())).items.some((entry) => entry.agentModel?.override), false);
	fs.writeFileSync(file, authored.replace("test/model", "updated/model"));
	const reset = await svc.action({ cwd: project, action: "reset-agent-model", type: "agent", name: "reviewer" }, h.ctx);
	assert.equal(reset.error, undefined);
	assert.deepEqual(item(reset, "agent:reviewer").agentModel, { original: "updated/model", parentAware: false });
	assert.deepEqual(JSON.parse(fs.readFileSync(path.join(project, ".pi", "agent-model-overrides.json"), "utf8")).models, {});
});

test("model metadata hides automatic and uninstalled agents; serialized writes preserve separate choices", { timeout: GIT_INTEGRATION_TIMEOUT_MS }, async () => {
	const root = tempRoot();
	isolate(root);
	const project = path.join(root, "project");
	const agents = path.join(project, ".pi", "agents");
	fs.mkdirSync(agents, { recursive: true });
	for (const [name, config] of Object.entries({ first: "models: [test/first]", second: "model: test/second", auto: "description: Automatic", frontier: "modelSelection: frontier" })) {
		fs.writeFileSync(path.join(agents, `${name}.md`), `---\n${config}\n---\nAgent\n`);
	}
	const svc = service();
	const h = harness(project);
	const initial = await act(project, { action: "refresh" }, h.ctx, svc);
	assert.equal(item(initial, "agent:auto").agentModel, undefined);
	assert.equal(item(initial, "agent:frontier").agentModel, undefined);
	const results = await Promise.all(["first", "second"].map((name) => svc.action({ cwd: project, action: "set-agent-model", type: "agent", name, model: `chosen/${name}` }, h.ctx)));
	assert.ok(results.every((result) => !result.error));
	const models = JSON.parse(fs.readFileSync(path.join(project, ".pi", "agent-model-overrides.json"), "utf8")).models;
	assert.deepEqual(models, { first: "chosen/first", second: "chosen/second" });
	for (const name of ["auto", "frontier", "missing", "../bad"]) {
		assert.ok((await svc.action({ cwd: project, action: "set-agent-model", type: "agent", name, model: "chosen/primary" }, h.ctx)).error);
	}
	assert.ok((await svc.action({ cwd: project, action: "set-agent-model", type: "agent", name: "first", model: "pix:auto" }, h.ctx)).error);
});

test("derives the same project key from SSH and HTTPS GitHub remotes", () => {
	assert.equal(projectKeyFromGitRemote("git@github.com:dnaroid/pi-ui-extend.git"), "github.com__dnaroid__pi-ui-extend");
	assert.equal(projectKeyFromGitRemote("https://github.com/dnaroid/pi-ui-extend.git"), "github.com__dnaroid__pi-ui-extend");
});

test("publishes installed local resources before a Marketplace remote is configured", async () => {
	const root = tempRoot();
	isolate(root);
	const project = path.join(root, "project");
	fs.mkdirSync(path.join(project, ".pi", "skills", "local-skill"), { recursive: true });
	fs.mkdirSync(path.join(project, ".pi", "agents"), { recursive: true });
	fs.writeFileSync(
		path.join(project, ".pi", "skills", "local-skill", "SKILL.md"),
		"---\ndescription: Local skill\n---\n\nLocal skill body.\n",
	);
	fs.writeFileSync(
		path.join(project, ".pi", "agents", "local-agent.md"),
		"---\ndescription: Local agent\nmodels: [test/model]\n---\n\nLocal agent body.\n",
	);
	const snapshot = await service().action({ cwd: project, action: "refresh" }, harness(project).ctx);
	assert.equal(snapshot.configured, false);
	assert.equal(snapshot.remote, undefined);
	assert.deepEqual(snapshot.items.map((entry) => entry.id), ["agent:local-agent", "skill:local-skill"]);
	for (const entry of snapshot.items) {
		assert.equal(entry.status, "local-only");
		assert.equal(entry.local, true);
		assert.equal(entry.remote, false);
		assert.deepEqual(entry.actions, ["tags", "uninstall"]);
		assert.ok(entry.path && fs.statSync(entry.path).isFile());
		assert.equal(path.basename(entry.path), entry.type === "skill" ? "SKILL.md" : "local-agent.md");
		assert.equal(entry.originalPath, entry.path);
	}
});

test("Registry catalog refresh does not initialize missing .pi or demand a project key", { timeout: GIT_INTEGRATION_TIMEOUT_MS }, async () => {
	const root = tempRoot();
	isolate(root);
	const project = path.join(root, "plain-project");
	fs.mkdirSync(project, { recursive: true });
	const { remote } = createRegistry(root);
	await saveRegistryConfig(remote, "main");
	const snapshot = await service().action({ cwd: project, action: "refresh" }, harness(project).ctx);
	assert.equal(snapshot.configured, true);
	assert.equal(snapshot.projectKey, undefined);
	assert.equal(snapshot.projectIssue, undefined);
	assert.equal(snapshot.error, undefined);
	const published = snapshot.items.find((entry) => entry.type === "skill" && entry.name === "demo");
	assert.ok(published?.originalPath && fs.statSync(published.originalPath).isFile());
	assert.equal(published.path, published.originalPath);
	assert.equal(fs.existsSync(path.join(project, ".pi")), false);
	const afterRefresh = await collectRegistryUiSnapshot(registryExecutor, project);
	assert.equal(afterRefresh.projectIssue, undefined);
	assert.equal(fs.existsSync(path.join(project, ".pi")), false);
});

test("automatically generated project key persists, is unique, yields to origin and respects explicit overrides", { timeout: GIT_INTEGRATION_TIMEOUT_MS }, async () => {
	const root = tempRoot();
	isolate(root);
	const project = path.join(root, "smart-clock");
	const other = path.join(root, "another-project");
	fs.mkdirSync(path.join(project, ".pi"), { recursive: true });
	fs.mkdirSync(path.join(other, ".pi"), { recursive: true });
	const { remote } = createRegistry(root);
	await saveRegistryConfig(remote, "main");
	const h = harness(project);
	const initial = await act(project, { action: "refresh" }, h.ctx);
	const fallback = initial.projectKey!;
	assert.match(fallback, /^local-[0-9a-f]{32}$/);
	assert.equal(initial.projectIssue, undefined);
	assert.equal(initial.error, undefined);
	assert.equal(h.prompts.length, 0);
	assert.equal(fs.readFileSync(path.join(project, ".pi", "registry-project-key"), "utf8").trim(), fallback);
	assert.equal(loadRegistryConfig(project).projectKey, undefined, "generated identity must not become a manual override");
	assert.equal((await act(project, { action: "refresh" }, h.ctx, service())).projectKey, fallback);
	const parallelKeys = await Promise.all(Array.from({ length: 12 }, () => resolveProjectKey(registryExecutor, other)));
	assert.equal(new Set(parallelKeys).size, 1, "concurrent resolutions must persist a single identity");
	assert.notEqual(parallelKeys[0], fallback, "independent projects get distinct keys");

	git(project, ["init"]);
	assert.equal((await act(project, { action: "refresh" }, h.ctx)).projectKey, fallback, "git init alone does not change the key");
	git(project, ["remote", "add", "origin", "git@github.com:example/smart-clock.git"]);
	assert.equal((await act(project, { action: "refresh" }, h.ctx)).projectKey, "github.com__example__smart-clock");
	assert.equal(fs.readFileSync(path.join(project, ".pi", "registry-project-key"), "utf8").trim(), fallback);
	git(project, ["remote", "remove", "origin"]);
	assert.equal((await act(project, { action: "refresh" }, h.ctx)).projectKey, fallback);

	h.setInput(async () => "my-manual-project-key");
	const manual = await act(project, { action: "project-key" }, h.ctx);
	assert.match(h.prompts.at(-1)?.title ?? "", /empty uses Git origin or automatic key/);
	assert.equal(h.prompts.at(-1)?.prefill, "", "the auto key must not prefill the manual override");
	assert.equal(manual.projectKey, "my-manual-project-key");
	git(project, ["remote", "add", "origin", "https://github.com/example/smart-clock.git"]);
	assert.equal((await act(project, { action: "refresh" }, h.ctx)).projectKey, "my-manual-project-key");
});

test("switching to Git origin never silently overwrites previously published fallback state", { timeout: GIT_INTEGRATION_TIMEOUT_MS }, async () => {
	const root = tempRoot();
	isolate(root);
	const project = path.join(root, "project");
	fs.mkdirSync(path.join(project, ".pi"), { recursive: true });
	fs.writeFileSync(path.join(project, ".pi", "workspace.jsonc"), '{"local":true}\n');
	const { remote } = createRegistry(root);
	await saveRegistryConfig(remote, "main");
	const h = harness(project);
	const published = await act(project, { action: "push-project", scope: "workspace" }, h.ctx);
	assert.equal(published.error, undefined);
	const previousKey = published.projectKey!;
	const before = git(root, ["--git-dir", remote, "rev-parse", "main"]);
	git(project, ["init"]);
	git(project, ["remote", "add", "origin", "https://github.com/example/new-name.git"]);
	const refreshed = await act(project, { action: "refresh" }, h.ctx);
	assert.equal(refreshed.projectKey, "github.com__example__new-name");
	assert.equal(item(refreshed, "project:workspace").status, "registry-changed");
	const blocked = await act(project, { action: "sync-project", scope: "workspace" }, h.ctx);
	assert.match(blocked.error ?? "", /tracked under another registry\/branch\/project key/);
	assert.equal(git(root, ["--git-dir", remote, "rev-parse", "main"]), before);
	assert.equal(git(root, ["--git-dir", remote, "show", `main:projects/${previousKey}/workspace.jsonc`]), '{"local":true}');
});

async function publishedThenOrigin(): Promise<{ root: string; project: string; remote: string; previousKey: string; h: ReturnType<typeof harness> }> {
	const root = tempRoot();
	isolate(root);
	const project = path.join(root, "project");
	fs.mkdirSync(path.join(project, ".pi"), { recursive: true });
	fs.writeFileSync(path.join(project, ".pi", "workspace.jsonc"), '{"local":true}\n');
	const { remote } = createRegistry(root);
	await saveRegistryConfig(remote, "main");
	const h = harness(project);
	const published = await act(project, { action: "push-project", scope: "workspace" }, h.ctx);
	assert.equal(published.error, undefined);
	git(project, ["init"]);
	git(project, ["remote", "add", "origin", "https://github.com/example/new-name.git"]);
	const refreshed = await act(project, { action: "refresh" }, h.ctx);
	assert.equal(item(refreshed, "project:workspace").status, "registry-changed");
	return { root, project, remote, previousKey: published.projectKey!, h };
}

test("keep-project-key pins the published key so sync resumes", { timeout: GIT_INTEGRATION_TIMEOUT_MS }, async () => {
	const { project, previousKey, h } = await publishedThenOrigin();
	const kept = await act(project, { action: "keep-project-key" }, h.ctx);
	assert.equal(kept.error, undefined);
	assert.equal(kept.projectKey, previousKey);
	assert.equal(item(kept, "project:workspace").status, "up-to-date");
});

test("migrate-project-key moves published state to the Git origin key", { timeout: GIT_INTEGRATION_TIMEOUT_MS }, async () => {
	const { root, project, remote, previousKey, h } = await publishedThenOrigin();
	const migrated = await act(project, { action: "migrate-project-key" }, h.ctx);
	assert.equal(migrated.error, undefined);
	assert.equal(migrated.projectKey, "github.com__example__new-name");
	assert.equal(item(migrated, "project:workspace").status, "up-to-date");
	assert.equal(git(root, ["--git-dir", remote, "show", "main:projects/github.com__example__new-name/workspace.jsonc"]), '{"local":true}');
	assert.throws(() => git(root, ["--git-dir", remote, "show", `main:projects/${previousKey}/workspace.jsonc`]));
});

test("interactive remote setup prompts for remote and branch and cancelling saves nothing", async () => {
	const root = tempRoot();
	isolate(root);
	const project = path.join(root, "project");
	fs.mkdirSync(project, { recursive: true });
	const h = harness(project);
	h.setInput(async () => undefined);
	await act(project, { action: "configure" }, h.ctx);
	assert.deepEqual(h.prompts.map((prompt) => prompt.title), ["Registry Git remote"]);
	assert.equal(loadRegistryConfig(project).remote, undefined);

	const { remote } = createRegistry(root);
	const answers = [remote, "main"];
	h.setInput(async () => answers.shift());
	const snapshot = await act(project, { action: "configure" }, h.ctx);
	assert.deepEqual(h.prompts.map((prompt) => prompt.title), ["Registry Git remote", "Registry Git remote", "Registry branch"]);
	assert.equal(snapshot.configured, true);
	const savedConfig = JSON.parse(
		fs.readFileSync(path.join(process.env.HOME!, ".config", "pi", "pi-tools-suite.jsonc"), "utf8"),
	);
	assert.deepEqual(savedConfig.resourceRegistry, { remote, branch: "main" });
});

test("the default async Node Git executor bounds spawned commands and identifies timeouts", async () => {
	const root = tempRoot();
	const cwd = fs.mkdirSync(path.join(root, "cwd"), { recursive: true });
	const version = await registryExecutor.exec("git", ["--version"], { cwd, timeout: 10_000 });
	assert.equal(version.code, 0);
	assert.match(version.stdout, /git version/);
	const command = [process.execPath, "-e", "setTimeout(() => {}, 60_000)"];
	await assert.rejects(
		registryExecutor.exec(command[0], command.slice(1), { cwd, timeout: 60 }),
		(error: Error & { killed?: boolean }) => error.killed === true || error.message.includes("60"),
	);
});

test("reports an actionable error for a configured local registry that no longer exists", () => {
	const root = tempRoot();
	const home = path.join(root, "home");
	const project = path.join(root, "project");
	fs.mkdirSync(path.join(home, ".config", "pi"), { recursive: true });
	fs.mkdirSync(project, { recursive: true });
	process.env.HOME = home;
	const missingRemote = path.join(root, "deleted-registry.git");
	fs.writeFileSync(
		path.join(home, ".config", "pi", "pi-tools-suite.jsonc"),
		JSON.stringify({ resourceRegistry: { remote: missingRemote, branch: "main" } }),
	);
	assert.throws(() => loadRuntimeConfig(project), (error: Error) =>
		error.message.includes(`Configured resource registry remote does not exist: ${missingRemote}`)
		&& error.message.includes("Configure the Git remote in Desktop Registry"));
});

test("publishes structured registry snapshots for the Desktop manager", { timeout: GIT_INTEGRATION_TIMEOUT_MS }, async () => {
	const root = tempRoot();
	const { home } = isolate(root);
	process.env.PI_RESOURCE_REGISTRY_PROJECT_KEY = "alpha";
	const project = path.join(root, "project");
	fs.mkdirSync(home, { recursive: true });
	fs.mkdirSync(project, { recursive: true });
	const { remote, seed } = createRegistry(root);
	const h = harness(project);
	h.setInput(async (title) => (title === "Registry Git remote" ? remote : "main"));
	await act(project, { action: "configure" }, h.ctx);

	const refreshed = await act(project, { action: "refresh" }, h.ctx);
	assert.equal(refreshed.configured, true);
	assert.equal(refreshed.remote, remote);
	assert.equal(refreshed.branch, "main");
	const notInstalled = item(refreshed, "skill:demo");
	assert.equal(notInstalled.status, "not-installed");
	assert.equal(notInstalled.statusLabel, "NOT INSTALLED");
	assert.equal(notInstalled.local, false);
	assert.equal(notInstalled.remote, true);
	assert.deepEqual(notInstalled.actions, ["install", "toggle-scope", "make-local", "remove"]);

	const installed = await act(project, { action: "install", type: "skill", name: "demo" }, h.ctx);
	const upToDate = item(installed, "skill:demo");
	assert.equal(upToDate.status, "up-to-date");
	assert.equal(upToDate.statusLabel, "UP TO DATE");
	assert.equal(upToDate.local, true);
	assert.equal(upToDate.remote, true);
	assert.deepEqual(upToDate.actions, ["tags", "uninstall", "toggle-scope", "make-local", "remove"]);

	fs.mkdirSync(path.join(project, ".pi", "agents"), { recursive: true });
	fs.writeFileSync(
		path.join(project, ".pi", "agents", "architect.md"),
		"---\ndescription: Architecture review\nmodels: [test/model]\n---\n\nReview architecture.\n",
	);
	const pushed = await act(project, { action: "push", type: "agent", name: "architect" }, h.ctx);
	assert.equal(item(pushed, "agent:architect").status, "up-to-date");
	git(seed, ["pull", "--ff-only", "origin", "main"]);
	assert.match(fs.readFileSync(path.join(seed, "projects", "alpha", "agents", "architect.md"), "utf8"), /Architecture review/);
});

test("serializes concurrent service calls on the shared checkout cache", { timeout: GIT_INTEGRATION_TIMEOUT_MS }, async () => {
	const root = tempRoot();
	isolate(root);
	const project = path.join(root, "project");
	fs.mkdirSync(project, { recursive: true });
	const { remote } = createRegistry(root);
	await saveRegistryConfig(remote, "main");
	const h = harness(project);
	let active = 0;
	let maxActive = 0;
	const counting: RegistryExecutor = {
		exec: async (command, args, options) => {
			// Project-key Git reads may run in parallel. Only shared checkout
			// access must be serialized; project reads cannot mutate the cache.
			const checkoutAccess = options?.cwd !== project;
			if (checkoutAccess) {
				active += 1;
				maxActive = Math.max(maxActive, active);
			}
			try {
				return await registryExecutor.exec(command, args, options);
			} finally {
				if (checkoutAccess) active -= 1;
			}
		},
	};
	const svc = new DesktopRegistryService(counting);
	const snapshots = await Promise.all([
		svc.action({ cwd: project, action: "refresh" }, h.ctx),
		svc.action({ cwd: project, action: "refresh" }, h.ctx),
		svc.action({ cwd: project, action: "refresh" }, h.ctx),
	]);
	assert.equal(maxActive, 1);
	assert.ok(snapshots.every((snapshot) => snapshot.configured === true && snapshot.error === undefined));
});
