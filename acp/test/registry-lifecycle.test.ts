import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as path from "node:path";
import { test } from "node:test";
import {
	GIT_INTEGRATION_TIMEOUT_MS,
	tempRoot,
	git,
	createRegistry,
	isolate,
	savedTask,
	writeTasksSqlite,
	sqliteTaskIds,
	linkTaskAttachment,
	harness,
	act,
	item,
} from "./helpers/registry-fixture.js";

test("installs, detects updates, updates, and pushes skills/agents through Git", { timeout: GIT_INTEGRATION_TIMEOUT_MS }, async () => {
	const root = tempRoot();
	const { home } = isolate(root);
	const project = path.join(root, "project");
	fs.mkdirSync(home, { recursive: true });
	fs.mkdirSync(project, { recursive: true });
	const { remote, seed } = createRegistry(root);
	const h = harness(project);
	h.setInput(async (title) => (title === "Registry Git remote" ? remote : "main"));
	await act(project, { action: "configure" }, h.ctx);
	await act(project, { action: "install", type: "skill", name: "demo" }, h.ctx);
	await act(project, { action: "install", type: "agent", name: "reviewer" }, h.ctx);

	assert.match(fs.readFileSync(path.join(project, ".pi", "skills", "demo", "SKILL.md"), "utf8"), /v1/);
	assert.match(fs.readFileSync(path.join(project, ".pi", "agents", "reviewer.md"), "utf8"), /Review carefully/);
	assert.equal(fs.existsSync(path.join(project, ".pi", "registry.jsonc")), true);

	fs.writeFileSync(path.join(seed, "skills", "demo", "SKILL.md"), "---\ndescription: Demo skill\n---\n\nv2\n");
	git(seed, ["add", "skills/demo/SKILL.md"]);
	git(seed, ["commit", "-m", "Update demo"]);
	git(seed, ["push", "origin", "main"]);

	const status = await act(project, { action: "refresh" }, h.ctx);
	assert.equal(item(status, "skill:demo").status, "update-available");
	assert.equal(item(status, "agent:reviewer").status, "up-to-date");

	await act(project, { action: "update", type: "skill", name: "demo" }, h.ctx);
	assert.match(fs.readFileSync(path.join(project, ".pi", "skills", "demo", "SKILL.md"), "utf8"), /v2/);

	fs.mkdirSync(path.join(project, ".pi", "agents"), { recursive: true });
	fs.writeFileSync(
		path.join(project, ".pi", "agents", "architect.md"),
		"---\ndescription: Architecture review\nmodels: [test/model]\n---\n\nReview architecture.\n",
	);
	process.env.PI_RESOURCE_REGISTRY_PROJECT_KEY = "alpha";
	await act(project, { action: "push", type: "agent", name: "architect" }, h.ctx);
	assert.match(git(seed, ["pull", "--ff-only", "origin", "main"]), /Updating/);
	assert.match(fs.readFileSync(path.join(seed, "projects", "alpha", "agents", "architect.md"), "utf8"), /Architecture review/);
	assert.match(h.notices.at(-1)?.message ?? "", /Pushed agent "architect"/);
});

test("syncs an agent's same-named companion directory across its full lifecycle", { timeout: GIT_INTEGRATION_TIMEOUT_MS }, async () => {
	const root = tempRoot();
	isolate(root);
	const project = path.join(root, "project");
	fs.mkdirSync(project, { recursive: true });
	const { remote, seed } = createRegistry(root);
	const remoteDir = path.join(seed, "agents", "reviewer");
	fs.mkdirSync(path.join(remoteDir, "guides"), { recursive: true });
	fs.writeFileSync(path.join(remoteDir, "guides", "review.md"), "first guide");
	git(seed, ["add", "agents/reviewer"]);
	git(seed, ["commit", "-m", "Add reviewer assets"]);
	git(seed, ["push", "origin", "main"]);
	const h = harness(project);
	h.setInput(async (title) => (title === "Registry Git remote" ? remote : "main"));
	await act(project, { action: "configure" }, h.ctx);
	await act(project, { action: "install", type: "agent", name: "reviewer" }, h.ctx);
	const localDir = path.join(project, ".pi", "agents", "reviewer");
	const localGuide = path.join(localDir, "guides", "review.md");
	assert.equal(fs.readFileSync(localGuide, "utf8"), "first guide");

	fs.writeFileSync(localGuide, "local guide");
	let snapshot = await act(project, { action: "refresh" }, h.ctx);
	assert.equal(item(snapshot, "agent:reviewer").status, "local-changes");
	await act(project, { action: "push", type: "agent", name: "reviewer" }, h.ctx);
	git(seed, ["pull", "--ff-only", "origin", "main"]);
	assert.equal(fs.readFileSync(path.join(remoteDir, "guides", "review.md"), "utf8"), "local guide");

	fs.writeFileSync(path.join(remoteDir, "guides", "review.md"), "remote guide");
	git(seed, ["add", "agents/reviewer"]);
	git(seed, ["commit", "-m", "Update reviewer guide only"]);
	git(seed, ["push", "origin", "main"]);
	snapshot = await act(project, { action: "refresh" }, h.ctx);
	assert.equal(item(snapshot, "agent:reviewer").status, "update-available");
	await act(project, { action: "update", type: "agent", name: "reviewer" }, h.ctx);
	assert.equal(fs.readFileSync(localGuide, "utf8"), "remote guide");
	fs.rmSync(remoteDir, { recursive: true });
	git(seed, ["add", "-A", "agents/reviewer"]);
	git(seed, ["commit", "-m", "Remove reviewer assets only"]);
	git(seed, ["push", "origin", "main"]);
	snapshot = await act(project, { action: "refresh" }, h.ctx);
	assert.equal(item(snapshot, "agent:reviewer").status, "update-available");
	await act(project, { action: "update", type: "agent", name: "reviewer" }, h.ctx);
	assert.equal(fs.existsSync(localDir), false);

	fs.mkdirSync(path.join(localDir, "guides"), { recursive: true });
	fs.writeFileSync(localGuide, "local only");
	snapshot = await act(project, { action: "refresh" }, h.ctx);
	assert.equal(item(snapshot, "agent:reviewer").status, "local-changes");
	fs.rmSync(localDir, { recursive: true });
	await act(project, { action: "push", type: "agent", name: "reviewer" }, h.ctx);
	git(seed, ["pull", "--ff-only", "origin", "main"]);
	assert.equal(fs.existsSync(remoteDir), false);
	await act(project, { action: "uninstall", type: "agent", name: "reviewer" }, h.ctx);
	assert.equal(fs.existsSync(path.join(project, ".pi", "agents", "reviewer.md")), false);
	fs.mkdirSync(localDir, { recursive: true });
	fs.writeFileSync(path.join(project, ".pi", "agents", "reviewer.md"), "---\ndescription: Review code\nmodels: [test/model]\n---\n\nReview.\n");
	fs.writeFileSync(path.join(localDir, "asset.txt"), "asset");
	await act(project, { action: "push", type: "agent", name: "reviewer" }, h.ctx);
	await act(project, { action: "remove", type: "agent", name: "reviewer" }, h.ctx);
	assert.equal(fs.existsSync(localDir), true);
	await act(project, { action: "uninstall", type: "agent", name: "reviewer" }, h.ctx);
	assert.equal(fs.existsSync(localDir), false);
	git(seed, ["pull", "--ff-only", "origin", "main"]);
	assert.equal(fs.existsSync(remoteDir), false);
});

test("syncs canonical project state while ignoring local and legacy remote TODO files", { timeout: GIT_INTEGRATION_TIMEOUT_MS }, async () => {
	const root = tempRoot();
	isolate(root);
	const project = path.join(root, "project");
	fs.mkdirSync(project, { recursive: true });
	fs.mkdirSync(path.join(project, ".pi", "plans"), { recursive: true });
	const { remote, seed } = createRegistry(root);
	const h = harness(project);
	h.setInput(async (title) => (title === "Registry Git remote" ? remote : "main"));
	await act(project, { action: "configure" }, h.ctx);
	h.setInput(async () => "project-alpha");
	await act(project, { action: "project-key" }, h.ctx);
	writeTasksSqlite(path.join(project, ".pi"), [savedTask("local-v1")]);
	const ignoredLegacy = path.join(project, ".pi", "tasks.jsonc");
	fs.writeFileSync(ignoredLegacy, "ignored legacy task data (not imported)\n");
	fs.writeFileSync(path.join(project, ".pi", "plans", "roadmap.md"), "local plan v1\n");
	fs.writeFileSync(path.join(project, ".pi", "TODO.md"), "# TODO\n\n- local todo v1\n");
	fs.writeFileSync(path.join(project, ".pi", "workspace.jsonc"), '{"workspace":"local-v1"}\n');

	await act(project, { action: "push-project", scope: "project" }, h.ctx);
	git(seed, ["pull", "--ff-only", "origin", "main"]);
	assert.deepEqual(sqliteTaskIds(path.join(seed, "projects", "project-alpha", "tasks.sqlite")), ["local-v1"]);
	assert.equal(fs.readFileSync(ignoredLegacy, "utf8"), "ignored legacy task data (not imported)\n");
	assert.match(fs.readFileSync(path.join(seed, "projects", "project-alpha", "plans", "roadmap.md"), "utf8"), /local plan v1/);
	assert.equal(fs.existsSync(path.join(seed, "projects", "project-alpha", "TODO.md")), false);
	assert.match(fs.readFileSync(path.join(seed, "projects", "project-alpha", "workspace.jsonc"), "utf8"), /local-v1/);
	assert.equal(fs.existsSync(path.join(seed, "skills", "demo", "SKILL.md")), true);

	writeTasksSqlite(path.join(seed, "projects", "project-alpha"), [savedTask("remote-v2")]);
	fs.writeFileSync(path.join(seed, "projects", "project-alpha", "plans", "roadmap.md"), "remote plan v2\n");
	fs.writeFileSync(path.join(seed, "projects", "project-alpha", "TODO.md"), "# TODO\n\n- remote todo v2\n");
	fs.writeFileSync(path.join(seed, "projects", "project-alpha", "workspace.jsonc"), '{"workspace":"remote-v2"}\n');
	git(seed, ["add", "projects/project-alpha"]);
	git(seed, ["commit", "-m", "Update project state"]);
	git(seed, ["push", "origin", "main"]);

	const updateStatus = await act(project, { action: "refresh" }, h.ctx);
	assert.equal(updateStatus.items.some((entry) => entry.id === "project:todo"), false);
	for (const artifact of ["tasks", "plans", "workspace"]) {
		assert.equal(item(updateStatus, `project:${artifact}`).status, "update-available", `${artifact} is outdated`);
	}

	await act(project, { action: "pull-project", scope: "project" }, h.ctx);
	assert.deepEqual(sqliteTaskIds(path.join(project, ".pi", "tasks.sqlite")), ["remote-v2"]);
	assert.equal(fs.readFileSync(ignoredLegacy, "utf8"), "ignored legacy task data (not imported)\n");
	assert.match(fs.readFileSync(path.join(project, ".pi", "plans", "roadmap.md"), "utf8"), /remote plan v2/);
	assert.match(fs.readFileSync(path.join(project, ".pi", "TODO.md"), "utf8"), /local todo v1/);
	assert.match(fs.readFileSync(path.join(project, ".pi", "workspace.jsonc"), "utf8"), /remote-v2/);

	const localWorkspace = path.join(project, ".pi", "workspace.jsonc");
	const remoteWorkspace = path.join(seed, "projects", "project-alpha", "workspace.jsonc");
	fs.writeFileSync(localWorkspace, '{"workspace":"local-diverged"}\n');
	fs.writeFileSync(remoteWorkspace, '{"workspace":"remote-diverged"}\n');
	git(seed, ["add", "projects/project-alpha/workspace.jsonc"]);
	git(seed, ["commit", "-m", "Diverge workspace state"]);
	git(seed, ["push", "origin", "main"]);

	const diverged = await act(project, { action: "refresh" }, h.ctx);
	assert.equal(item(diverged, "project:workspace").status, "diverged");
	const localBeforeConflictActions = fs.readFileSync(localWorkspace, "utf8");
	const remoteBeforeConflictActions = fs.readFileSync(remoteWorkspace, "utf8");
	const pushConflict = await act(project, { action: "push-project", scope: "workspace" }, h.ctx);
	assert.match(pushConflict.error ?? "", /changed in the registry/);
	assert.equal(fs.readFileSync(remoteWorkspace, "utf8"), remoteBeforeConflictActions);
	const pullConflict = await act(project, { action: "pull-project", scope: "workspace" }, h.ctx);
	assert.match(pullConflict.error ?? "", /has local changes/);
	assert.equal(fs.readFileSync(localWorkspace, "utf8"), localBeforeConflictActions);

	writeTasksSqlite(path.join(project, ".pi"), [savedTask("local change")]);
	writeTasksSqlite(path.join(seed, "projects", "project-alpha"), [savedTask("remote-v3")]);
	git(seed, ["add", "projects/project-alpha/tasks.sqlite"]);
	git(seed, ["commit", "-m", "Update tasks again"]);
	git(seed, ["push", "origin", "main"]);

	const tasksConflict = await act(project, { action: "pull-project", scope: "tasks" }, h.ctx);
	assert.match(tasksConflict.error ?? "", /has local changes/);
	assert.deepEqual(sqliteTaskIds(path.join(project, ".pi", "tasks.sqlite")), ["local change"]);
});

test("syncs task attachments as a portable project bundle and tracks attachment changes", { timeout: GIT_INTEGRATION_TIMEOUT_MS }, async () => {
	const root = tempRoot();
	isolate(root);
	const project = path.join(root, "project");
	const attachments = path.join(project, ".pi", "task-attachments");
	fs.mkdirSync(attachments, { recursive: true });
	const { remote, seed } = createRegistry(root);
	const h = harness(project);
	h.setInput(async (title) => (title === "Registry Git remote" ? remote : "main"));
	await act(project, { action: "configure" }, h.ctx);
	h.setInput(async () => "task-assets");
	await act(project, { action: "project-key" }, h.ctx);
	writeTasksSqlite(path.join(project, ".pi"), [savedTask("task-1")]);
	const attachmentName = "shot.png";
	const bytes = Buffer.from([1, 2, 3, 4]);
	const hash = linkTaskAttachment(path.join(project, ".pi"), "task-1", attachmentName, bytes);

	await act(project, { action: "push-project", scope: "tasks" }, h.ctx);
	git(seed, ["pull", "--ff-only", "origin", "main"]);
	const remoteDb = path.join(seed, "projects", "task-assets", "tasks.sqlite");
	assert.deepEqual(sqliteTaskIds(remoteDb), ["task-1"]);
	assert.deepEqual(
		fs.readFileSync(path.join(seed, "projects", "task-assets", "task-attachments", hash)),
		bytes,
	);

	fs.rmSync(path.join(project, ".pi", "tasks.sqlite"));
	fs.rmSync(attachments, { recursive: true, force: true });
	await act(project, { action: "pull-project", scope: "tasks" }, h.ctx);
	const pulledAttachment = path.join(project, ".pi", "task-attachments", hash);
	assert.deepEqual(sqliteTaskIds(path.join(project, ".pi", "tasks.sqlite")), ["task-1"]);
	assert.deepEqual(fs.readFileSync(pulledAttachment), bytes);

	writeTasksSqlite(path.join(project, ".pi"), [savedTask("local-v2")]);
	const changed = await act(project, { action: "refresh" }, h.ctx);
	assert.equal(item(changed, "project:tasks").status, "local-changes");

	await act(project, { action: "push-project", scope: "tasks" }, h.ctx);
	git(seed, ["pull", "--ff-only", "origin", "main"]);
	assert.deepEqual(sqliteTaskIds(path.join(seed, "projects", "task-assets", "tasks.sqlite")), ["local-v2"]);
	const remoteAttachments = path.join(seed, "projects", "task-assets", "task-attachments");
	assert.equal(fs.existsSync(remoteAttachments) ? fs.readdirSync(remoteAttachments).length : 0, 0);
});

test("treats an empty plans directory as removal of registry plans", { timeout: GIT_INTEGRATION_TIMEOUT_MS }, async () => {
	const root = tempRoot();
	isolate(root);
	const project = path.join(root, "project");
	fs.mkdirSync(path.join(project, ".pi", "plans"), { recursive: true });
	writeTasksSqlite(path.join(project, ".pi"), [savedTask("only")]);
	const { remote, seed } = createRegistry(root);
	const h = harness(project);
	h.setInput(async (title) => (title === "Registry Git remote" ? remote : "main"));
	await act(project, { action: "configure" }, h.ctx);
	h.setInput(async () => "empty-plans");
	await act(project, { action: "project-key" }, h.ctx);
	await act(project, { action: "push-project", scope: "project" }, h.ctx);
	git(seed, ["pull", "--ff-only", "origin", "main"]);
	assert.equal(fs.existsSync(path.join(seed, "projects", "empty-plans", "tasks.sqlite")), true);
	assert.equal(fs.existsSync(path.join(seed, "projects", "empty-plans", "plans")), false);

	h.notices.length = 0;
	await act(project, { action: "push-project", scope: "plans" }, h.ctx);
	assert.notEqual(h.notices.at(-1)?.type, "error");
	assert.match(h.notices.at(-1)?.message ?? "", /already has no plans\//);

	const localPlan = path.join(project, ".pi", "plans", "roadmap.md");
	fs.writeFileSync(localPlan, "roadmap v1\n");
	await act(project, { action: "push-project", scope: "plans" }, h.ctx);
	git(seed, ["pull", "--ff-only", "origin", "main"]);
	const remotePlan = fs.readFileSync(path.join(seed, "projects", "empty-plans", "plans", "roadmap.md"), "utf8");
	assert.equal(remotePlan.replace(/\r\n/g, "\n"), "roadmap v1\n");

	fs.rmSync(localPlan);
	h.notices.length = 0;
	await act(project, { action: "push-project", scope: "plans" }, h.ctx);
	git(seed, ["pull", "--ff-only", "origin", "main"]);
	assert.equal(fs.existsSync(path.join(seed, "projects", "empty-plans", "plans")), false);
	assert.notEqual(h.notices.at(-1)?.type, "error");

	const provenance = JSON.parse(fs.readFileSync(path.join(project, ".pi", "registry.jsonc"), "utf8"));
	assert.equal(provenance.projectResources.plans, undefined);
	const snapshot = await act(project, { action: "refresh" }, h.ctx);
	assert.equal(snapshot.items.some((entry) => entry.id === "project:plans"), false);
});

test("removes a single remote resource, keeps the project copy, and reports removed-remote status", { timeout: GIT_INTEGRATION_TIMEOUT_MS }, async () => {
	const root = tempRoot();
	isolate(root);
	const project = path.join(root, "project");
	fs.mkdirSync(project, { recursive: true });
	const { remote, seed } = createRegistry(root);
	const h = harness(project);
	h.setInput(async (title) => (title === "Registry Git remote" ? remote : "main"));
	await act(project, { action: "configure" }, h.ctx);
	await act(project, { action: "install", type: "skill", name: "demo" }, h.ctx);
	const projectSkill = path.join(project, ".pi", "skills", "demo", "SKILL.md");
	assert.equal(fs.existsSync(projectSkill), true);

	await act(project, { action: "remove", type: "skill", name: "demo" }, h.ctx);
	git(seed, ["pull", "--ff-only", "origin", "main"]);
	assert.equal(fs.existsSync(path.join(seed, "skills", "demo")), false);
	assert.equal(fs.existsSync(projectSkill), true);
	assert.match(h.notices.at(-1)?.message ?? "", /Project copies were kept/);

	const snapshot = await act(project, { action: "refresh" }, h.ctx);
	assert.equal(item(snapshot, "skill:demo").status, "removed-remote");
});

test("uninstalls a local resource, keeps the registry copy, and clears provenance", { timeout: GIT_INTEGRATION_TIMEOUT_MS }, async () => {
	const root = tempRoot();
	isolate(root);
	const project = path.join(root, "project");
	fs.mkdirSync(project, { recursive: true });
	const { remote, seed } = createRegistry(root);
	const h = harness(project);
	h.setInput(async (title) => (title === "Registry Git remote" ? remote : "main"));
	await act(project, { action: "configure" }, h.ctx);
	await act(project, { action: "install", type: "skill", name: "demo" }, h.ctx);

	await act(project, { action: "uninstall", type: "skill", name: "demo" }, h.ctx);
	assert.equal(fs.existsSync(path.join(project, ".pi", "skills", "demo")), false);
	assert.equal(fs.existsSync(path.join(seed, "skills", "demo", "SKILL.md")), true);
	assert.match(h.notices.at(-1)?.message ?? "", /Registry copy was kept/);

	const provenance = JSON.parse(fs.readFileSync(path.join(project, ".pi", "registry.jsonc"), "utf8"));
	assert.equal(provenance.resources["skill:demo"], undefined);

	const snapshot = await act(project, { action: "refresh" }, h.ctx);
	assert.equal(item(snapshot, "skill:demo").status, "not-installed");
});

test("bootstraps the configured branch when the private registry repository is empty", { timeout: GIT_INTEGRATION_TIMEOUT_MS }, async () => {
	const root = tempRoot();
	isolate(root);
	const project = path.join(root, "project");
	const remote = path.join(root, "empty-registry.git");
	fs.mkdirSync(path.join(project, ".pi", "skills", "first"), { recursive: true });
	fs.writeFileSync(
		path.join(project, ".pi", "skills", "first", "SKILL.md"),
		"---\ndescription: First resource\n---\n\nBootstrap.\n",
	);
	git(root, ["init", "--bare", remote]);
	process.env.PI_RESOURCE_REGISTRY_PROJECT_KEY = "alpha";
	const h = harness(project);
	h.setInput(async (title) => (title === "Registry Git remote" ? remote : "main"));
	await act(project, { action: "configure" }, h.ctx);
	const snapshot = await act(project, { action: "push", type: "skill", name: "first" }, h.ctx);
	assert.equal(snapshot.error, undefined);
	assert.match(git(root, ["--git-dir", remote, "show", "main:projects/alpha/skills/first/SKILL.md"]), /Bootstrap/);
	assert.match(h.notices.at(-1)?.message ?? "", /Pushed skill "first"/);
});
