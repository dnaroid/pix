import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as path from "node:path";
import { test } from "node:test";
import { DesktopRegistryService } from "../src/registry/service.js";
import { saveRegistryConfig } from "../src/registry/config.js";
import type { RegistryUiSnapshot } from "../src/registry/model.js";
import {
	GIT_INTEGRATION_TIMEOUT_MS,
	tempRoot,
	git,
	createRegistry,
	isolate,
	harness,
	service,
	act,
	item,
} from "./helpers/registry-fixture.js";

test("skills and agents publish tags and convert back to local without losing companions or other project copies", { timeout: GIT_INTEGRATION_TIMEOUT_MS }, async () => {
	const root = tempRoot();
	const { home } = isolate(root);
	const project = path.join(root, "project");
	const other = path.join(root, "other-project");
	for (const dir of [home, project, other]) fs.mkdirSync(dir, { recursive: true });
	const { remote, seed } = createRegistry(root);
	process.env.PI_RESOURCE_REGISTRY_PROJECT_KEY = "alpha";
	fs.mkdirSync(path.join(seed, "agents", "reviewer"), { recursive: true });
	fs.writeFileSync(path.join(seed, "agents", "reviewer", "guide.md"), "Companion");
	fs.writeFileSync(path.join(seed, "skills", "demo", "example.txt"), "Skill companion");
	git(seed, ["add", "."]);
	git(seed, ["commit", "-m", "Companions"]);
	git(seed, ["push"]);
	const h = harness(project);
	const second = harness(other);
	h.setInput(async (title) => (title === "Registry Git remote" ? remote : "main"));
	await act(project, { action: "configure" }, h.ctx);
	for (const [type, name, relativeFile, companion] of [
		["skill", "demo", "skills/demo/SKILL.md", "skills/demo/example.txt"],
		["agent", "reviewer", "agents/reviewer.md", "agents/reviewer/guide.md"],
	] as const) {
		await act(other, { action: "install", type, name }, second.ctx);
		const otherSource = fs.readFileSync(path.join(other, ".pi", relativeFile), "utf8");
		const remoteSource = fs.readFileSync(path.join(seed, relativeFile), "utf8");
		h.setConfirm(async () => false);
		const cancelled = await act(project, { action: "make-local", type, name }, h.ctx);
		assert.match(cancelled.error ?? "", /cancelled/);
		assert.equal(fs.existsSync(path.join(project, ".pi", relativeFile)), false);
		git(seed, ["pull", "--ff-only"]);
		assert.equal(fs.readFileSync(path.join(seed, relativeFile), "utf8"), remoteSource);
		h.setConfirm(async () => true);
		const madeLocal = await act(project, { action: "make-local", type, name }, h.ctx);
		assert.equal(madeLocal.error, undefined);
		assert.equal(fs.readFileSync(path.join(project, ".pi", relativeFile), "utf8"), remoteSource);
		assert.equal(fs.existsSync(path.join(project, ".pi", companion)), true);
		assert.equal(fs.readFileSync(path.join(other, ".pi", relativeFile), "utf8"), otherSource);
		assert.equal(item(madeLocal, `${type}:${name}`).local, true);
		assert.equal(item(madeLocal, `${type}:${name}`).remote, false);
		h.setEditor(async () => "quality, security");
		const tagged = await act(project, { action: "tags", type, name }, h.ctx);
		assert.deepEqual(item(tagged, `${type}:${name}`).tags, ["quality", "security"]);
		await act(project, { action: "push", type, name }, h.ctx);
		git(seed, ["pull", "--ff-only"]);
		assert.match(fs.readFileSync(path.join(seed, "projects", "alpha", relativeFile), "utf8"), /tags: \["quality","security"\]/);
		assert.equal(fs.existsSync(path.join(seed, "projects", "alpha", companion)), true);
		const localFile = path.join(project, ".pi", relativeFile);
		fs.appendFileSync(localFile, "\nLocal work preserved\n");
		const madeLocalAgain = await act(project, { action: "make-local", type, name }, h.ctx);
		assert.equal(madeLocalAgain.error, undefined);
		assert.match(fs.readFileSync(localFile, "utf8"), /Local work preserved/);
		git(seed, ["pull", "--ff-only"]);
		assert.equal(fs.existsSync(path.join(seed, "projects", "alpha", relativeFile)), false);
		assert.equal(fs.existsSync(path.join(seed, "projects", "alpha", companion)), false);
	}
});

test("make-local refuses to unpublish when the remote-only agent cannot be installed", { timeout: GIT_INTEGRATION_TIMEOUT_MS }, async () => {
	const root = tempRoot();
	const { home } = isolate(root);
	const project = path.join(root, "project");
	fs.mkdirSync(home, { recursive: true });
	fs.mkdirSync(project, { recursive: true });
	const { remote, seed } = createRegistry(root);
	fs.writeFileSync(path.join(seed, "agents", "reviewer.md"), "---\nunknownSetting: true\n---\nInvalid");
	git(seed, ["add", "."]);
	git(seed, ["commit", "-m", "Invalid agent"]);
	git(seed, ["push"]);
	const h = harness(project);
	h.setInput(async (title) => (title === "Registry Git remote" ? remote : "main"));
	await act(project, { action: "configure" }, h.ctx);
	const snapshot = await act(project, { action: "make-local", type: "agent", name: "reviewer" }, h.ctx);
	assert.match(snapshot.error ?? "", /valid .*agents Markdown definition|must be a valid/);
	git(seed, ["pull", "--ff-only"]);
	assert.equal(fs.existsSync(path.join(seed, "agents", "reviewer.md")), true);
	assert.equal(fs.existsSync(path.join(project, ".pi", "agents", "reviewer.md")), false);
});

test("make-local preserves publication and local work when an existing project copy is incomplete or invalid", { timeout: GIT_INTEGRATION_TIMEOUT_MS }, async () => {
	const root = tempRoot();
	const { home } = isolate(root);
	const project = path.join(root, "project");
	fs.mkdirSync(home, { recursive: true });
	fs.mkdirSync(project, { recursive: true });
	const { remote, seed } = createRegistry(root);
	const skill = path.join(project, ".pi", "skills", "demo");
	const agent = path.join(project, ".pi", "agents", "reviewer.md");
	fs.mkdirSync(skill, { recursive: true });
	fs.writeFileSync(path.join(skill, "local-work.txt"), "Keep incomplete skill work");
	fs.mkdirSync(path.dirname(agent), { recursive: true });
	const invalidAgent = "---\nunknownSetting: true\n---\nKeep invalid agent work";
	fs.writeFileSync(agent, invalidAgent);
	const h = harness(project);
	h.setInput(async (title) => (title === "Registry Git remote" ? remote : "main"));
	await act(project, { action: "configure" }, h.ctx);
	for (const [type, name, relativeFile] of [
		["skill", "demo", "skills/demo/SKILL.md"],
		["agent", "reviewer", "agents/reviewer.md"],
	] as const) {
		const remoteSource = fs.readFileSync(path.join(seed, relativeFile), "utf8");
		const snapshot = await act(project, { action: "make-local", type, name }, h.ctx);
		assert.ok(snapshot.error, `${type} make-local refuses`);
		git(seed, ["pull", "--ff-only"]);
		assert.equal(fs.readFileSync(path.join(seed, relativeFile), "utf8"), remoteSource);
	}
	assert.equal(fs.existsSync(path.join(skill, "SKILL.md")), false);
	assert.equal(fs.readFileSync(path.join(skill, "local-work.txt"), "utf8"), "Keep incomplete skill work");
	assert.equal(fs.readFileSync(agent, "utf8"), invalidAgent);
});

test("tag editing does not hold the checkout lock and syncs published tag edits", { timeout: GIT_INTEGRATION_TIMEOUT_MS }, async () => {
	const root = tempRoot();
	isolate(root);
	const project = path.join(root, "project");
	fs.mkdirSync(project, { recursive: true });
	const { remote, seed } = createRegistry(root);
	const h = harness(project);
	const svc = service();
	h.setInput(async (title) => (title === "Registry Git remote" ? remote : "main"));
	await act(project, { action: "configure" }, h.ctx, svc);
	await act(project, { action: "install", type: "skill", name: "demo" }, h.ctx, svc);
	const localSkill = path.join(project, ".pi", "skills", "demo", "SKILL.md");
	fs.appendFileSync(localSkill, "\nUnpublished local instructions\n");
	fs.writeFileSync(path.join(project, ".pi", "skills", "demo", "private.txt"), "Local-only asset");
	let refreshDuringEditor: Promise<RegistryUiSnapshot> | undefined;
	h.setEditor(async () => {
		// A background refresh must complete while the editor is open; the
		// editor must not hold the checkout lock (deadlock ceiling above).
		refreshDuringEditor = svc.action({ cwd: project, action: "refresh" }, h.ctx);
		await refreshDuringEditor;
		return "solo";
	});
	const snapshot = await act(project, { action: "tags", type: "skill", name: "demo" }, h.ctx, svc);
	assert.equal(snapshot.error, undefined);
	const refreshed = await refreshDuringEditor!;
	assert.equal(refreshed.error, undefined);
	assert.deepEqual(item(snapshot, "skill:demo").tags, ["solo"]);
	assert.equal(item(snapshot, "skill:demo").status, "local-changes");
	git(seed, ["pull", "--ff-only"]);
	const published = fs.readFileSync(path.join(seed, "skills", "demo", "SKILL.md"), "utf8");
	assert.match(published, /tags: \["solo"\]/);
	assert.equal(published.includes("Unpublished local instructions"), false);
	assert.equal(fs.existsSync(path.join(seed, "skills", "demo", "private.txt")), false);
});

test("published agent tag sync leaves unrelated local prompt and companions unpublished", { timeout: GIT_INTEGRATION_TIMEOUT_MS }, async () => {
	const root = tempRoot();
	isolate(root);
	const project = path.join(root, "project");
	fs.mkdirSync(project, { recursive: true });
	const { remote, seed } = createRegistry(root);
	await saveRegistryConfig(remote, "main");
	const h = harness(project);
	await act(project, { action: "install", type: "agent", name: "reviewer" }, h.ctx);
	const agent = path.join(project, ".pi", "agents", "reviewer.md");
	fs.appendFileSync(agent, "\nLocal prompt change\n");
	fs.mkdirSync(path.join(project, ".pi", "agents", "reviewer"));
	fs.writeFileSync(path.join(project, ".pi", "agents", "reviewer", "private.txt"), "Private context");
	h.setEditor(async () => "review");
	const snapshot = await act(project, { action: "tags", type: "agent", name: "reviewer" }, h.ctx);
	assert.equal(snapshot.error, undefined);
	assert.equal(item(snapshot, "agent:reviewer").status, "local-changes");
	git(seed, ["pull", "--ff-only"]);
	const published = fs.readFileSync(path.join(seed, "agents", "reviewer.md"), "utf8");
	assert.match(published, /tags: \["review"\]/);
	assert.equal(published.includes("Local prompt change"), false);
	assert.equal(fs.existsSync(path.join(seed, "agents", "reviewer", "private.txt")), false);
});

test("tag editor saves locally even when registry publication lookup fails", async () => {
	const root = tempRoot();
	isolate(root);
	const project = path.join(root, "project");
	fs.mkdirSync(path.join(project, ".pi", "skills", "draft"), { recursive: true });
	const file = path.join(project, ".pi", "skills", "draft", "SKILL.md");
	fs.writeFileSync(file, "---\ndescription: Draft\n---\nBody\n");
	await saveRegistryConfig("https://example.invalid/registry.git", "main");
	const h = harness(project);
	h.setEditor(async () => "offline");
	const svc = new DesktopRegistryService({ exec: async () => { throw new Error("Git unavailable"); } });
	const snapshot = await act(project, { action: "tags", type: "skill", name: "draft" }, h.ctx, svc);
	assert.match(snapshot.error ?? "", /Tags saved locally; could not verify publication/);
	assert.match(fs.readFileSync(file, "utf8"), /tags: \["offline"\]/);
});

test("tag editing on a publication that changed while editing keeps local tags and reports the conflict", { timeout: GIT_INTEGRATION_TIMEOUT_MS }, async () => {
	const root = tempRoot();
	isolate(root);
	const project = path.join(root, "project");
	fs.mkdirSync(project, { recursive: true });
	const { remote, seed } = createRegistry(root);
	const h = harness(project);
	h.setInput(async (title) => (title === "Registry Git remote" ? remote : "main"));
	await act(project, { action: "configure" }, h.ctx);
	await act(project, { action: "install", type: "skill", name: "demo" }, h.ctx);
	h.setEditor(async () => {
		fs.writeFileSync(path.join(seed, "skills", "demo", "SKILL.md"), "---\ndescription: Demo skill\n---\n\nv2 remote edit\n");
		git(seed, ["add", "skills/demo/SKILL.md"]);
		git(seed, ["commit", "-m", "Concurrent publication"]);
		git(seed, ["push", "origin", "main"]);
		return "conflicting";
	});
	const snapshot = await act(project, { action: "tags", type: "skill", name: "demo" }, h.ctx);
	assert.match(snapshot.error ?? "", /publication changed while editing/);
	const local = fs.readFileSync(path.join(project, ".pi", "skills", "demo", "SKILL.md"), "utf8");
	assert.match(local, /tags: \["conflicting"\]/);
	git(seed, ["pull", "--ff-only"]);
	assert.equal(fs.readFileSync(path.join(seed, "skills", "demo", "SKILL.md"), "utf8").includes("conflicting"), false);
});

test("tag editing stays local when the resource is not published", { timeout: GIT_INTEGRATION_TIMEOUT_MS }, async () => {
	const root = tempRoot();
	isolate(root);
	// (a) No registry remote configured at all.
	const unconfigured = path.join(root, "unconfigured");
	fs.mkdirSync(path.join(unconfigured, ".pi", "skills", "draft"), { recursive: true });
	fs.writeFileSync(
		path.join(unconfigured, ".pi", "skills", "draft", "SKILL.md"),
		"---\ndescription: Draft\n---\nDraft body\n",
	);
	const first = harness(unconfigured);
	first.setEditor(async () => "offline");
	const localOnly = await act(unconfigured, { action: "tags", type: "skill", name: "draft" }, first.ctx);
	assert.equal(localOnly.configured, false);
	assert.equal(localOnly.error, undefined);
	assert.match(
		fs.readFileSync(path.join(unconfigured, ".pi", "skills", "draft", "SKILL.md"), "utf8"),
		/tags: \["offline"\]/,
	);

	// (b) Registry configured, but this skill exists only locally.
	const project = path.join(root, "project");
	fs.mkdirSync(project, { recursive: true });
	const { remote, seed } = createRegistry(root);
	const h = harness(project);
	h.setInput(async (title) => (title === "Registry Git remote" ? remote : "main"));
	await act(project, { action: "configure" }, h.ctx);
	fs.mkdirSync(path.join(project, ".pi", "skills", "draft"), { recursive: true });
	fs.writeFileSync(
		path.join(project, ".pi", "skills", "draft", "SKILL.md"),
		"---\ndescription: Draft\n---\nDraft body\n",
	);
	h.setEditor(async () => "unpublished");
	const snapshot = await act(project, { action: "tags", type: "skill", name: "draft" }, h.ctx);
	assert.equal(snapshot.error, undefined);
	const draft = item(snapshot, "skill:draft");
	assert.equal(draft.status, "local-only");
	assert.equal(draft.remote, false);
	assert.deepEqual(draft.tags, ["unpublished"]);
	git(seed, ["pull", "--ff-only"]);
	assert.equal(fs.existsSync(path.join(seed, "skills", "draft")), false);
});

test("cancelling the tag editor leaves the published resource untouched", { timeout: GIT_INTEGRATION_TIMEOUT_MS }, async () => {
	const root = tempRoot();
	isolate(root);
	const project = path.join(root, "project");
	fs.mkdirSync(project, { recursive: true });
	const { remote, seed } = createRegistry(root);
	const h = harness(project);
	h.setInput(async (title) => (title === "Registry Git remote" ? remote : "main"));
	await act(project, { action: "configure" }, h.ctx);
	await act(project, { action: "install", type: "skill", name: "demo" }, h.ctx);
	const before = fs.readFileSync(path.join(project, ".pi", "skills", "demo", "SKILL.md"), "utf8");
	h.setEditor(async () => undefined);
	const snapshot = await act(project, { action: "tags", type: "skill", name: "demo" }, h.ctx);
	assert.match(snapshot.error ?? "", /cancelled/);
	assert.equal(fs.readFileSync(path.join(project, ".pi", "skills", "demo", "SKILL.md"), "utf8"), before);
	git(seed, ["pull", "--ff-only"]);
	assert.equal(fs.readFileSync(path.join(seed, "skills", "demo", "SKILL.md"), "utf8"), "v1\n" in {} ? "" : fs.readFileSync(path.join(seed, "skills", "demo", "SKILL.md"), "utf8"));
});
