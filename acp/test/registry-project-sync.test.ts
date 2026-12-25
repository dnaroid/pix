import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as path from "node:path";
import { test } from "node:test";
import type { RegistryExecutor } from "../src/registry/context.js";
import { registryExecutor } from "../src/registry/executor.js";
import { DesktopRegistryService } from "../src/registry/service.js";
import { saveRegistryConfig } from "../src/registry/config.js";
import {
	GIT_INTEGRATION_TIMEOUT_MS,
	tempRoot,
	git,
	createRegistry,
	isolate,
	writeTasksSqlite,
	harness,
	scopeFixture,
	act,
	item,
} from "./helpers/registry-fixture.js";

test("background project sync silently saves Local-only skills/agents under the project and refuses untracked overwrite", { timeout: GIT_INTEGRATION_TIMEOUT_MS }, async () => {
	const root = tempRoot();
	isolate(root);
	const { remote } = createRegistry(root);
	const project = path.join(root, "project");
	fs.mkdirSync(path.join(project, ".pi", "plans"), { recursive: true });
	fs.mkdirSync(path.join(project, ".pi", "skills", "draft"), { recursive: true });
	fs.mkdirSync(path.join(project, ".pi", "agents"), { recursive: true });
	writeTasksSqlite(path.join(project, ".pi"), []);
	fs.writeFileSync(path.join(project, ".pi", "workspace.jsonc"), '{"version":1}\n');
	fs.writeFileSync(path.join(project, ".pi", "TODO.md"), "Task list\n");
	fs.writeFileSync(path.join(project, ".pi", "plans", "plan.md"), "Plan\n");
	fs.writeFileSync(path.join(project, ".pi", "skills", "draft", "SKILL.md"), "---\ndescription: Draft\n---\nDraft\n");
	fs.writeFileSync(path.join(project, ".pi", "agents", "draft.md"), "---\ndescription: Draft\nmodels: [test/model]\n---\nDraft\n");
	const h = harness(project);
	await saveRegistryConfig(remote, "main");
	h.setInput(async () => "background-project");
	await act(project, { action: "project-key" }, h.ctx);
	h.notices.length = 0;
	h.confirmations.length = 0;
	const snapshot = await act(project, { action: "sync-project", scope: "project" }, h.ctx);
	assert.equal(snapshot.error, undefined);
	assert.ok(snapshot.items.filter((entry) => entry.type === "project").every((entry) => entry.status === "up-to-date"));
	const files = git(root, ["--git-dir", remote, "ls-tree", "-r", "--name-only", "main"]);
	for (const file of ["tasks.sqlite", "workspace.jsonc", "plans/plan.md"]) {
		assert.ok(files.includes(`projects/background-project/${file}`), `registry tracks ${file}`);
	}
	assert.ok(!files.includes("TODO.md"), "TODO is not published");
	// Background sync never publishes skills/agents (library migration, plan phase 1).
	assert.equal(files.split("\n").some((file) => file.includes("skills/draft") || file.includes("agents/draft")), false);
	assert.equal(item(snapshot, "skill:draft").status, "local-only");
	assert.equal(item(snapshot, "agent:draft").status, "local-only");
	assert.deepEqual(h.notices, []);
	assert.equal(h.confirmations.length, 0);

	const other = path.join(root, "other");
	fs.mkdirSync(path.join(other, ".pi"), { recursive: true });
	fs.writeFileSync(path.join(other, ".pi", "workspace.jsonc"), '{"unrelated":true}\n');
	const second = harness(other);
	await saveRegistryConfig(remote, "main");
	second.setInput(async () => "background-project");
	await act(other, { action: "project-key" }, second.ctx);
	second.notices.length = 0;
	second.confirmations.length = 0;
	const refused = await act(other, { action: "sync-project", scope: "workspace" }, second.ctx);
	assert.match(refused.error ?? "", /untracked remote state/);
	assert.deepEqual(second.notices, []);
	assert.equal(second.confirmations.length, 0);
	assert.equal(git(root, ["--git-dir", remote, "show", "main:projects/background-project/workspace.jsonc"]), '{"version":1}');
});

test("project auto-sync publishes canonical files only and does not react to service-file churn", { timeout: GIT_INTEGRATION_TIMEOUT_MS }, async () => {
	const { root, project, remote, h } = await scopeFixture();
	const plans = path.join(project, ".pi", "plans");
	const skill = path.join(project, ".pi", "skills", "draft");
	const agents = path.join(project, ".pi", "agents");
	fs.mkdirSync(plans, { recursive: true });
	fs.mkdirSync(skill, { recursive: true });
	fs.mkdirSync(agents, { recursive: true });
	fs.writeFileSync(path.join(plans, "roadmap.md"), "# Roadmap\n");
	fs.writeFileSync(path.join(plans, "roadmap.md.bak"), "old roadmap\n");
	fs.writeFileSync(path.join(plans, "session.log"), "generated\n");
	fs.mkdirSync(path.join(plans, "artifacts"));
	fs.writeFileSync(path.join(plans, "artifacts", "report.md"), "generated report\n");
	fs.writeFileSync(path.join(skill, "SKILL.md"), "---\ndescription: Draft skill\n---\nAuthored\n");
	fs.mkdirSync(path.join(skill, "node_modules"));
	fs.writeFileSync(path.join(skill, "node_modules", "generated.js"), "dependency\n");
	fs.writeFileSync(path.join(skill, "SKILL.md.bak"), "old skill\n");
	fs.writeFileSync(path.join(agents, "README.md"), "# This is not an agent\n");
	fs.writeFileSync(path.join(agents, "draft.md"), "---\nname: draft\n---\nAgent\n");

	assert.equal((await act(project, { action: "push", type: "skill", name: "draft" }, h.ctx)).error, undefined);
	assert.equal((await act(project, { action: "push", type: "agent", name: "draft" }, h.ctx)).error, undefined);
	const initial = await act(project, { action: "sync-project", scope: "project" }, h.ctx);
	assert.equal(initial.error, undefined);
	assert.equal(item(initial, "project:plans").status, "up-to-date");
	assert.equal(item(initial, "skill:draft").status, "up-to-date");
	assert.equal(item(initial, "agent:draft").status, "up-to-date");
	assert.equal(initial.items.some((entry) => entry.id === "agent:README"), false);
	const published = git(root, ["--git-dir", remote, "ls-tree", "-r", "--name-only", "main"]).split("\n");
	assert.ok(published.includes("projects/alpha/plans/roadmap.md"));
	assert.ok(published.includes("projects/alpha/skills/draft/SKILL.md"));
	assert.ok(published.includes("projects/alpha/agents/draft.md"));
	assert.equal(published.some((name) => name.includes("roadmap.md.bak") || name.includes("session.log")
		|| name.includes("artifacts/") || name.includes("node_modules/") || name.includes("SKILL.md.bak")
		|| name.includes("agents/README.md")), false);

	const revision = git(root, ["--git-dir", remote, "rev-parse", "main"]);
	fs.writeFileSync(path.join(plans, "roadmap.md.bak"), "another backup\n");
	fs.writeFileSync(path.join(skill, "node_modules", "generated.js"), "updated dependency\n");
	fs.writeFileSync(path.join(plans, "artifacts", "report.md"), "another generated report\n");
	const refreshed = await act(project, { action: "refresh" }, h.ctx);
	assert.equal(refreshed.error, undefined);
	assert.equal(item(refreshed, "project:plans").status, "up-to-date");
	assert.equal(item(refreshed, "skill:draft").status, "up-to-date");
	assert.equal(item(refreshed, "agent:draft").status, "up-to-date");
	const repeated = await act(project, { action: "sync-project", scope: "project" }, h.ctx);
	assert.equal(repeated.error, undefined);
	assert.equal(git(root, ["--git-dir", remote, "rev-parse", "main"]), revision);

	const pull = await act(project, { action: "pull-project", scope: "plans" }, h.ctx);
	assert.equal(pull.error, undefined);
	assert.equal(fs.readFileSync(path.join(plans, "roadmap.md.bak"), "utf8"), "another backup\n");
	assert.equal(fs.readFileSync(path.join(plans, "artifacts", "report.md"), "utf8"), "another generated report\n");
	assert.equal(fs.readFileSync(path.join(plans, "roadmap.md"), "utf8"), "# Roadmap\n");

	fs.writeFileSync(path.join(plans, "roadmap.md"), "# Updated roadmap\n");
	const canonicalEdit = await act(project, { action: "refresh" }, h.ctx);
	assert.equal(item(canonicalEdit, "project:plans").status, "local-changes");

	const scratchOnlyProject = path.join(root, "scratch-only-project");
	const scratchPlans = path.join(scratchOnlyProject, ".pi", "plans");
	fs.mkdirSync(scratchPlans, { recursive: true });
	fs.writeFileSync(path.join(scratchPlans, "backup.md.bak"), "not a plan\n");
	const scratchHarness = harness(scratchOnlyProject);
	const scratchSnapshot = await act(scratchOnlyProject, { action: "refresh" }, scratchHarness.ctx);
	assert.equal(item(scratchSnapshot, "project:plans").status, "not-installed");
	const noOp = await act(scratchOnlyProject, { action: "sync-project", scope: "project" }, scratchHarness.ctx);
	assert.equal(noOp.error, undefined);
	assert.equal(git(root, ["--git-dir", remote, "rev-parse", "main"]), revision);
	assert.equal(git(root, ["--git-dir", remote, "show", "main:projects/alpha/plans/roadmap.md"]), "# Roadmap");
});

test("resource background saving preserves companions, private edits, scope toggle, explicit removal and concurrent calls", { timeout: GIT_INTEGRATION_TIMEOUT_MS }, async () => {
	const { root, project, remote, seed, h } = await scopeFixture();
	const localSkill = path.join(project, ".pi", "skills", "draft");
	const localAgent = path.join(project, ".pi", "agents", "author");
	fs.mkdirSync(localSkill, { recursive: true });
	fs.mkdirSync(localAgent, { recursive: true });
	fs.writeFileSync(path.join(localSkill, "SKILL.md"), "---\ndescription: Draft\n---\nProject draft\n");
	fs.writeFileSync(path.join(localSkill, "example.txt"), "Skill asset\n");
	fs.writeFileSync(`${localAgent}.md`, "---\ndescription: Author\nmodels: [test/model]\n---\nAuthor\n");
	fs.writeFileSync(path.join(localAgent, "rules.md"), "Agent asset\n");
	const snapshots = [
		await act(project, { action: "push", type: "skill", name: "draft" }, h.ctx),
		await act(project, { action: "push", type: "agent", name: "author" }, h.ctx),
	];
	assert.ok(snapshots.every((snapshot) => snapshot.error === undefined));
	assert.deepEqual(h.confirmations, []);
	assert.equal(git(root, ["--git-dir", remote, "show", "main:projects/alpha/skills/draft/example.txt"]), "Skill asset");
	assert.equal(git(root, ["--git-dir", remote, "show", "main:projects/alpha/agents/author/rules.md"]), "Agent asset");
	const before = git(root, ["--git-dir", remote, "rev-parse", "main"]);
	fs.appendFileSync(path.join(localSkill, "SKILL.md"), "Unpublished edit\n");
	assert.equal((await act(project, { action: "sync-project", scope: "project" }, h.ctx)).error, undefined);
	assert.equal(git(root, ["--git-dir", remote, "rev-parse", "main"]), before);
	const promoted = await act(project, { action: "toggle-scope", type: "skill", name: "draft" }, h.ctx);
	assert.equal(promoted.error, undefined);
	assert.equal(item(promoted, "skill:draft").publicationScope, "global");
	assert.equal(git(root, ["--git-dir", remote, "show", "main:skills/draft/SKILL.md"]).includes("Unpublished edit"), false);
	const demoted = await act(project, { action: "toggle-scope", type: "skill", name: "draft" }, h.ctx);
	assert.equal(demoted.error, undefined);
	assert.equal((await act(project, { action: "sync-project", scope: "project" }, h.ctx)).error, undefined);
	assert.equal(git(root, ["--git-dir", remote, "show", "main:projects/alpha/skills/draft/SKILL.md"]).includes("Unpublished edit"), false);
	assert.equal((await act(project, { action: "make-local", type: "skill", name: "draft" }, h.ctx)).error, undefined);
	assert.equal((await act(project, { action: "remove", type: "agent", name: "author" }, h.ctx)).error, undefined);
	const removed = await act(project, { action: "sync-project", scope: "project" }, h.ctx);
	assert.equal(removed.error, undefined);
	assert.equal(item(removed, "skill:draft").remote, false);
	assert.equal(item(removed, "agent:author").remote, false);
	assert.match(fs.readFileSync(path.join(localSkill, "SKILL.md"), "utf8"), /Unpublished edit/);
	git(seed, ["pull", "--ff-only", "origin", "main"]);
	assert.equal(fs.existsSync(path.join(seed, "projects", "alpha", "skills", "draft")), false);
	assert.equal(fs.existsSync(path.join(seed, "projects", "alpha", "agents", "author.md")), false);
});

test("Installed bulk actions pull and push existing Global and Project publications without touching conflicts or missing copies", { timeout: GIT_INTEGRATION_TIMEOUT_MS }, async () => {
	const { root, project, remote, seed, h } = await scopeFixture();
	const local = (file: string) => path.join(project, ".pi", file);
	const scopedSkill = "skills/scoped/SKILL.md";
	fs.mkdirSync(path.dirname(local(scopedSkill)), { recursive: true });
	fs.writeFileSync(local(scopedSkill), "---\ndescription: Scoped\n---\nOriginal\n");
	assert.equal((await act(project, { action: "push", type: "skill", name: "scoped" }, h.ctx)).error, undefined);
	assert.equal((await act(project, { action: "install", type: "skill", name: "demo" }, h.ctx)).error, undefined);
	git(seed, ["pull", "--ff-only", "origin", "main"]);
	const globalSkill = "skills/demo/SKILL.md";
	const projectSkill = `projects/alpha/${scopedSkill}`;
	for (const file of [globalSkill, projectSkill]) fs.appendFileSync(path.join(seed, file), "Remote update\n");
	git(seed, ["commit", "-am", "Update both publications"]);
	git(seed, ["push"]);
	const pulled = await act(project, { action: "pull-resources" }, h.ctx);
	assert.equal(pulled.error, undefined);
	for (const file of [globalSkill, scopedSkill]) {
		assert.match(fs.readFileSync(local(file), "utf8"), /Remote update/);
		fs.appendFileSync(local(file), "Local update\n");
	}
	assert.equal(fs.existsSync(local("agents/reviewer.md")), false);
	const pushed = await act(project, { action: "push-resources" }, h.ctx);
	assert.equal(pushed.error, undefined);
	for (const file of [globalSkill, projectSkill]) {
		assert.match(git(root, ["--git-dir", remote, "show", `main:${file}`]), /Local update/);
	}
	git(seed, ["pull", "--ff-only", "origin", "main"]);
	fs.appendFileSync(path.join(seed, globalSkill), "Conflicting remote edit\n");
	git(seed, ["commit", "-am", "Conflicting remote edit"]);
	git(seed, ["push"]);
	fs.appendFileSync(local(globalSkill), "Conflicting local edit\n");
	fs.rmSync(path.dirname(local(scopedSkill)), { recursive: true });
	for (const action of ["pull-resources", "push-resources"] as const) {
		const snapshot = await act(project, { action }, h.ctx);
		assert.equal(snapshot.error, undefined);
		assert.equal(item(snapshot, "skill:demo").status, "diverged");
		assert.equal(item(snapshot, "skill:scoped").status, "missing-local");
	}
	assert.deepEqual(h.confirmations, []);
});

test("bulk push syncs only changed Project publications, preserving Global, conflicts, unpublished and project state", { timeout: GIT_INTEGRATION_TIMEOUT_MS }, async () => {
	const { root, project, remote, seed, h } = await scopeFixture();
	const skills = path.join(project, ".pi", "skills");
	for (const name of ["draft", "unchanged", "conflict"]) {
		fs.mkdirSync(path.join(skills, name), { recursive: true });
		fs.writeFileSync(path.join(skills, name, "SKILL.md"), `---\ndescription: ${name}\n---\nOriginal\n`);
	}
	const agents = path.join(project, ".pi", "agents");
	fs.mkdirSync(path.join(agents, "author"), { recursive: true });
	fs.writeFileSync(path.join(agents, "author.md"), "---\ndescription: Author\nmodels: [test/model]\n---\nOriginal\n");
	fs.writeFileSync(path.join(agents, "author", "guide.md"), "Original asset\n");
	for (const name of ["draft", "unchanged", "conflict"]) assert.equal((await act(project, { action: "push", type: "skill", name }, h.ctx)).error, undefined);
	assert.equal((await act(project, { action: "push", type: "agent", name: "author" }, h.ctx)).error, undefined);
	await act(project, { action: "install", type: "skill", name: "demo" }, h.ctx);
	fs.appendFileSync(path.join(skills, "demo", "SKILL.md"), "Global local edit\n");
	fs.appendFileSync(path.join(skills, "draft", "SKILL.md"), "Project local edit\n");
	fs.appendFileSync(path.join(skills, "conflict", "SKILL.md"), "Conflicting local edit\n");
	fs.appendFileSync(path.join(agents, "author.md"), "Agent local edit\n");
	fs.writeFileSync(path.join(agents, "author", "guide.md"), "Edited asset\n");
	fs.mkdirSync(path.join(skills, "unpublished"), { recursive: true });
	fs.writeFileSync(path.join(skills, "unpublished", "SKILL.md"), "---\ndescription: Private\n---\nPrivate\n");
	fs.writeFileSync(path.join(project, ".pi", "TODO.md"), "Do not push project state\n");
	git(seed, ["pull", "--ff-only", "origin", "main"]);
	fs.appendFileSync(path.join(seed, "projects", "alpha", "skills", "conflict", "SKILL.md"), "Remote edit\n");
	git(seed, ["add", "."]);
	git(seed, ["commit", "-m", "Remote conflict"]);
	git(seed, ["push"]);
	h.confirmations.length = 0;
	const batchBase = git(root, ["--git-dir", remote, "rev-parse", "main"]);
	const concurrent = await Promise.all([
		act(project, { action: "push-project-resources" }, h.ctx),
		act(project, { action: "push-project-resources" }, h.ctx),
	]);
	assert.ok(concurrent.every((entry) => entry.error === undefined));
	assert.equal(git(root, ["--git-dir", remote, "rev-list", "--count", `${batchBase}..main`]), "2");
	const snapshot = concurrent[0]!;
	assert.equal(snapshot.error, undefined);
	for (const id of ["skill:draft", "agent:author", "skill:unchanged"]) assert.equal(item(snapshot, id).status, "up-to-date");
	assert.equal(item(snapshot, "skill:demo").status, "local-changes");
	assert.equal(item(snapshot, "skill:conflict").status, "diverged");
	assert.equal(item(snapshot, "skill:unpublished").status, "local-only");
	assert.match(git(root, ["--git-dir", remote, "show", "main:projects/alpha/skills/draft/SKILL.md"]), /Project local edit/);
	assert.match(git(root, ["--git-dir", remote, "show", "main:projects/alpha/agents/author.md"]), /Agent local edit/);
	assert.equal(git(root, ["--git-dir", remote, "show", "main:projects/alpha/agents/author/guide.md"]), "Edited asset");
	assert.doesNotMatch(git(root, ["--git-dir", remote, "show", "main:skills/demo/SKILL.md"]), /Global local edit/);
	assert.doesNotMatch(git(root, ["--git-dir", remote, "show", "main:projects/alpha/skills/conflict/SKILL.md"]), /Conflicting local edit/);
	const files = git(root, ["--git-dir", remote, "ls-tree", "-r", "--name-only", "main"]);
	assert.doesNotMatch(files, /unpublished|TODO.md/);
	assert.deepEqual(h.confirmations, []);
	const before = git(root, ["--git-dir", remote, "rev-parse", "main"]);
	assert.equal((await act(project, { action: "push-project-resources" }, h.ctx)).error, undefined);
	assert.equal(git(root, ["--git-dir", remote, "rev-parse", "main"]), before);
});

test("bulk project push stops on failure and retry retains earlier published resources", { timeout: GIT_INTEGRATION_TIMEOUT_MS }, async () => {
	const { root, project, remote, h } = await scopeFixture();
	for (const name of ["a", "b", "c"]) {
		const dir = path.join(project, ".pi", "skills", name);
		fs.mkdirSync(dir, { recursive: true });
		fs.writeFileSync(path.join(dir, "SKILL.md"), `---\ndescription: ${name}\n---\nOriginal\n`);
	}
	for (const name of ["a", "b", "c"]) await act(project, { action: "push", type: "skill", name }, h.ctx);
	for (const name of ["a", "b", "c"]) fs.appendFileSync(path.join(project, ".pi", "skills", name, "SKILL.md"), "Edited\n");
	let pushes = 0;
	const executor: RegistryExecutor = { exec: async (command, args, options) => {
		if (args[0] === "push" && ++pushes === 2) return { stdout: "", stderr: "Injected push failure", code: 1 };
		return registryExecutor.exec(command, args, options);
	} };
	const failed = await act(project, { action: "push-project-resources" }, h.ctx, new DesktopRegistryService(executor));
	assert.match(failed.error ?? "", /Injected push failure/);
	assert.equal(pushes, 2);
	assert.equal(item(failed, "skill:a").status, "up-to-date");
	for (const name of ["b", "c"]) {
		assert.doesNotMatch(git(root, ["--git-dir", remote, "show", `main:projects/alpha/skills/${name}/SKILL.md`]), /Edited/);
		assert.match(fs.readFileSync(path.join(project, ".pi", "skills", name, "SKILL.md"), "utf8"), /Edited/);
	}
	const retried = await act(project, { action: "push-project-resources" }, h.ctx);
	assert.equal(retried.error, undefined);
	for (const name of ["a", "b", "c"]) assert.equal(item(retried, `skill:${name}`).status, "up-to-date");
});

test("Local-only resource publication uses the automatic project key and skips untracked Global collisions", { timeout: GIT_INTEGRATION_TIMEOUT_MS }, async () => {
	const { root, project, remote, h } = await scopeFixture();
	const local = path.join(project, ".pi", "skills", "draft");
	fs.mkdirSync(local, { recursive: true });
	fs.writeFileSync(path.join(local, "SKILL.md"), "---\ndescription: Draft\n---\nDraft\n");
	delete process.env.PI_RESOURCE_REGISTRY_PROJECT_KEY;
	fs.writeFileSync(path.join(project, ".pi", "pi-tools-suite.jsonc"), JSON.stringify({ resourceRegistry: { projectKey: null } }));
	const published = await act(project, { action: "push", type: "skill", name: "draft" }, h.ctx);
	assert.equal(published.error, undefined);
	assert.match(published.projectKey ?? "", /^local-[0-9a-f]{32}$/);
	assert.equal(item(published, "skill:draft").publicationScope, "project");
	assert.equal(item(published, "skill:draft").status, "up-to-date");
	assert.ok(git(root, ["--git-dir", remote, "ls-tree", "-r", "--name-only", "main"])
		.includes(`projects/${published.projectKey}/skills/draft/SKILL.md`));
	assert.equal((await act(project, { action: "push", type: "skill", name: "draft" }, h.ctx)).error, undefined);
	assert.equal((await act(project, { action: "push-project-resources" }, h.ctx)).error, undefined);
	const before = git(root, ["--git-dir", remote, "rev-parse", "main"]);
	process.env.PI_RESOURCE_REGISTRY_PROJECT_KEY = "alpha";
	fs.rmSync(local, { recursive: true });
	const collision = path.join(project, ".pi", "skills", "demo");
	fs.mkdirSync(collision, { recursive: true });
	fs.writeFileSync(path.join(collision, "SKILL.md"), "---\ndescription: Private\n---\nPrivate\n");
	const skipped = await act(project, { action: "sync-project", scope: "project" }, h.ctx);
	assert.equal(skipped.error, undefined);
	assert.equal(item(skipped, "skill:demo").status, "untracked-local");
	assert.equal(git(root, ["--git-dir", remote, "rev-parse", "main"]), before);
	assert.deepEqual(h.confirmations, []);
});
