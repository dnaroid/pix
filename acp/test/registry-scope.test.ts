import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as path from "node:path";
import { test } from "node:test";
import {
	GIT_INTEGRATION_TIMEOUT_MS,
	git,
	harness,
	service,
	scopeFixture,
	act,
	item,
} from "./helpers/registry-fixture.js";

test("moves publication scope without publishing local edits, hides it from other projects, and syncs only scoped tags", { timeout: GIT_INTEGRATION_TIMEOUT_MS }, async () => {
	const { root, project, seed, h } = await scopeFixture();
	assert.equal((await act(project, { action: "install", type: "skill", name: "demo" }, h.ctx)).error, undefined);
	const local = path.join(project, ".pi", "skills", "demo", "SKILL.md");
	fs.appendFileSync(local, "Private local body\n");
	const before = fs.readFileSync(local, "utf8");
	const moved = await act(project, { action: "toggle-scope", type: "skill", name: "demo" }, h.ctx);
	assert.equal(moved.error, undefined);
	assert.equal(item(moved, "skill:demo").publicationScope, "project");
	assert.equal(item(moved, "skill:demo").status, "local-changes");
	assert.equal(fs.readFileSync(local, "utf8"), before);
	git(seed, ["pull", "--ff-only", "origin", "main"]);
	const scoped = path.join(seed, "projects", "alpha", "skills", "demo", "SKILL.md");
	assert.equal(fs.existsSync(path.join(seed, "skills", "demo")), false);
	assert.equal(fs.readFileSync(scoped, "utf8").includes("Private local body"), false);

	const other = path.join(root, "other");
	fs.mkdirSync(other);
	process.env.PI_RESOURCE_REGISTRY_PROJECT_KEY = "beta";
	const hidden = await act(other, { action: "refresh" }, harness(other).ctx);
	assert.equal(hidden.error, undefined);
	assert.equal(hidden.items.some((entry) => entry.id === "skill:demo"), false);
	process.env.PI_RESOURCE_REGISTRY_PROJECT_KEY = "alpha";
	h.setEditor(async () => "scoped, searchable");
	const tagged = await act(project, { action: "tags", type: "skill", name: "demo" }, h.ctx);
	assert.equal(tagged.error, undefined);
	assert.equal(item(tagged, "skill:demo").status, "local-changes");
	git(seed, ["pull", "--ff-only", "origin", "main"]);
	assert.match(fs.readFileSync(scoped, "utf8"), /scoped/);
	assert.equal(fs.readFileSync(scoped, "utf8").includes("Private local body"), false);

	const localAfterTags = fs.readFileSync(local, "utf8");
	const promoted = await act(project, { action: "toggle-scope", type: "skill", name: "demo" }, h.ctx);
	assert.equal(promoted.error, undefined);
	assert.equal(item(promoted, "skill:demo").publicationScope, "global");
	assert.equal(item(promoted, "skill:demo").status, "local-changes");
	assert.equal(fs.readFileSync(local, "utf8"), localAfterTags);
	git(seed, ["pull", "--ff-only", "origin", "main"]);
	assert.equal(fs.existsSync(scoped), false);
	assert.equal(fs.readFileSync(path.join(seed, "skills", "demo", "SKILL.md"), "utf8").includes("Private local body"), false);
});

test("routes scoped body pushes and ignores incidental files during global promotion", { timeout: GIT_INTEGRATION_TIMEOUT_MS }, async () => {
	const { project, seed, h } = await scopeFixture();
	fs.mkdirSync(path.join(seed, "projects"), { recursive: true });
	fs.writeFileSync(path.join(seed, "projects", "README.md"), "Project namespaces\n");
	fs.writeFileSync(path.join(seed, "projects", ".DS_Store"), "incidental file");
	git(seed, ["add", "."]);
	git(seed, ["commit", "-m", "Project namespace documentation"]);
	git(seed, ["push", "origin", "main"]);
	assert.equal((await act(project, { action: "install", type: "skill", name: "demo" }, h.ctx)).error, undefined);
	assert.equal((await act(project, { action: "toggle-scope", type: "skill", name: "demo" }, h.ctx)).error, undefined);
	const local = path.join(project, ".pi", "skills", "demo", "SKILL.md");
	fs.appendFileSync(local, "Explicitly published body\n");
	const pushed = await act(project, { action: "push", type: "skill", name: "demo" }, h.ctx);
	assert.equal(pushed.error, undefined);
	assert.equal(item(pushed, "skill:demo").publicationScope, "project");
	assert.equal(item(pushed, "skill:demo").status, "up-to-date");
	git(seed, ["pull", "--ff-only", "origin", "main"]);
	const scoped = path.join(seed, "projects", "alpha", "skills", "demo", "SKILL.md");
	assert.equal(fs.readFileSync(scoped, "utf8"), fs.readFileSync(local, "utf8"));
	assert.equal(fs.existsSync(path.join(seed, "skills", "demo")), false);
	const promoted = await act(project, { action: "toggle-scope", type: "skill", name: "demo" }, h.ctx);
	assert.equal(promoted.error, undefined);
	assert.equal(item(promoted, "skill:demo").publicationScope, "global");
	git(seed, ["pull", "--ff-only", "origin", "main"]);
	assert.equal(fs.readFileSync(path.join(seed, "skills", "demo", "SKILL.md"), "utf8"), fs.readFileSync(local, "utf8"));
	assert.equal(fs.existsSync(scoped), false);
	assert.equal(fs.readFileSync(path.join(seed, "projects", "README.md"), "utf8"), "Project namespaces\n");
});

test("moves agent companions atomically and routes scoped install/update/diff/make-local", { timeout: GIT_INTEGRATION_TIMEOUT_MS }, async () => {
	const { project, seed, h } = await scopeFixture();
	const asset = path.join(seed, "agents", "reviewer", "rules.md");
	fs.mkdirSync(path.dirname(asset), { recursive: true });
	fs.writeFileSync(asset, "Published rules v1\n");
	git(seed, ["add", "."]);
	git(seed, ["commit", "-m", "Agent companions"]);
	git(seed, ["push", "origin", "main"]);
	const moved = await act(project, { action: "toggle-scope", type: "agent", name: "reviewer" }, h.ctx);
	assert.equal(moved.error, undefined);
	assert.equal(item(moved, "agent:reviewer").status, "not-installed");
	git(seed, ["pull", "--ff-only", "origin", "main"]);
	const remoteAsset = path.join(seed, "projects", "alpha", "agents", "reviewer", "rules.md");
	assert.equal(fs.readFileSync(remoteAsset, "utf8"), "Published rules v1\n");
	assert.equal(fs.existsSync(asset), false);
	assert.equal(fs.existsSync(path.join(seed, "agents", "reviewer.md")), false);
	assert.equal(git(seed, ["log", "-1", "--format=%s"]), "Move agent reviewer to project scope");

	assert.equal((await act(project, { action: "install", type: "agent", name: "reviewer" }, h.ctx)).error, undefined);
	const localAsset = path.join(project, ".pi", "agents", "reviewer", "rules.md");
	assert.equal(fs.readFileSync(localAsset, "utf8"), "Published rules v1\n");
	fs.writeFileSync(remoteAsset, "Published rules v2\n");
	git(seed, ["add", "."]);
	git(seed, ["commit", "-m", "Scoped companion update"]);
	git(seed, ["push", "origin", "main"]);
	const updated = await act(project, { action: "update", type: "agent", name: "reviewer" }, h.ctx);
	assert.equal(updated.error, undefined);
	assert.equal(item(updated, "agent:reviewer").status, "up-to-date");
	assert.equal(fs.readFileSync(localAsset, "utf8"), "Published rules v2\n");
	fs.writeFileSync(localAsset, "Private rules\n");
	const diff = await service().diff({ cwd: project, type: "agent", name: "reviewer" });
	assert.equal(diff.error, undefined);
	assert.ok(JSON.stringify(diff).includes("Private rules"));
	const localized = await act(project, { action: "make-local", type: "agent", name: "reviewer" }, h.ctx);
	assert.equal(localized.error, undefined);
	assert.equal(item(localized, "agent:reviewer").remote, false);
	assert.equal(item(localized, "agent:reviewer").local, true);
	assert.equal(item(localized, "agent:reviewer").status, "removed-remote");
	assert.equal(fs.readFileSync(localAsset, "utf8"), "Private rules\n");
	git(seed, ["pull", "--ff-only", "origin", "main"]);
	assert.equal(fs.existsSync(remoteAsset), false);
	assert.equal(fs.existsSync(path.join(seed, "projects", "alpha", "agents", "reviewer.md")), false);
});

test("scope moves preserve a pending remote update and legacy global provenance", { timeout: GIT_INTEGRATION_TIMEOUT_MS }, async () => {
	const { project, seed, h } = await scopeFixture();
	await act(project, { action: "install", type: "skill", name: "demo" }, h.ctx);
	const provenanceFile = path.join(project, ".pi", "registry.jsonc");
	const provenance = JSON.parse(fs.readFileSync(provenanceFile, "utf8"));
	delete provenance.resources["skill:demo"].publicationScope;
	fs.writeFileSync(provenanceFile, JSON.stringify(provenance));
	fs.appendFileSync(path.join(seed, "skills", "demo", "SKILL.md"), "Remote update\n");
	git(seed, ["add", "."]);
	git(seed, ["commit", "-m", "Pending update"]);
	git(seed, ["push", "origin", "main"]);
	const moved = await act(project, { action: "toggle-scope", type: "skill", name: "demo" }, h.ctx);
	assert.equal(moved.error, undefined);
	assert.equal(item(moved, "skill:demo").status, "update-available");
	const updated = await act(project, { action: "update", type: "skill", name: "demo" }, h.ctx);
	assert.equal(updated.error, undefined);
	assert.equal(item(updated, "skill:demo").status, "up-to-date");
	assert.match(fs.readFileSync(path.join(project, ".pi", "skills", "demo", "SKILL.md"), "utf8"), /Remote update/);
});

test("content-neutral scope moves in another project are not registry changes; matching copies converge", { timeout: GIT_INTEGRATION_TIMEOUT_MS }, async () => {
	const { root, project, seed, h } = await scopeFixture();
	const other = path.join(root, "other");
	const sibling = path.join(root, "sibling");
	fs.mkdirSync(other);
	fs.mkdirSync(sibling);
	const otherH = harness(other);
	const siblingH = harness(sibling);
	process.env.PI_RESOURCE_REGISTRY_PROJECT_KEY = "beta";
	assert.equal((await act(other, { action: "install", type: "skill", name: "demo" }, otherH.ctx)).error, undefined);
	process.env.PI_RESOURCE_REGISTRY_PROJECT_KEY = "gamma";
	assert.equal((await act(sibling, { action: "install", type: "skill", name: "demo" }, siblingH.ctx)).error, undefined);

	// Project alpha moves the publication to Project scope and back: same bytes, new path revision.
	process.env.PI_RESOURCE_REGISTRY_PROJECT_KEY = "alpha";
	assert.equal((await act(project, { action: "toggle-scope", type: "skill", name: "demo" }, h.ctx)).error, undefined);
	assert.equal((await act(project, { action: "toggle-scope", type: "skill", name: "demo" }, h.ctx)).error, undefined);

	process.env.PI_RESOURCE_REGISTRY_PROJECT_KEY = "beta";
	const otherSkill = path.join(other, ".pi", "skills", "demo", "SKILL.md");
	fs.appendFileSync(otherSkill, "Local edit\n");
	const edited = await act(other, { action: "refresh" }, otherH.ctx);
	assert.equal(item(edited, "skill:demo").status, "local-changes");
	const pushed = await act(other, { action: "push", type: "skill", name: "demo" }, otherH.ctx);
	assert.equal(pushed.error, undefined);
	assert.equal(item(pushed, "skill:demo").status, "up-to-date");
	git(seed, ["pull", "--ff-only", "origin", "main"]);
	const published = path.join(seed, "skills", "demo", "SKILL.md");
	assert.match(fs.readFileSync(published, "utf8"), /Local edit/);

	// An unchanged copy sees the real update; a copy already matching it converges.
	process.env.PI_RESOURCE_REGISTRY_PROJECT_KEY = "gamma";
	const siblingSkill = path.join(sibling, ".pi", "skills", "demo", "SKILL.md");
	assert.equal(item(await act(sibling, { action: "refresh" }, siblingH.ctx), "skill:demo").status, "update-available");
	fs.copyFileSync(published, siblingSkill);
	assert.equal(item(await act(sibling, { action: "refresh" }, siblingH.ctx), "skill:demo").status, "up-to-date");
	const adopted = await act(sibling, { action: "update", type: "skill", name: "demo" }, siblingH.ctx);
	assert.equal(adopted.error, undefined);
	assert.equal(item(adopted, "skill:demo").status, "up-to-date");
	const provenance = JSON.parse(fs.readFileSync(path.join(sibling, ".pi", "registry.jsonc"), "utf8"));
	assert.equal(provenance.resources["skill:demo"].revision, git(seed, ["log", "-1", "--format=%H", "--", "skills/demo"]));
});

test("refuses global/project name collisions and global promotion or creation over another project", { timeout: GIT_INTEGRATION_TIMEOUT_MS }, async () => {
	const { project, seed, h } = await scopeFixture();
	const scoped = path.join(seed, "projects", "alpha", "skills", "demo");
	fs.mkdirSync(scoped, { recursive: true });
	fs.writeFileSync(path.join(scoped, "SKILL.md"), "---\ndescription: scoped\n---\nScoped bytes\n");
	git(seed, ["add", "."]);
	git(seed, ["commit", "-m", "Conflicting namespace"]);
	git(seed, ["push", "origin", "main"]);
	const before = git(seed, ["rev-parse", "HEAD"]);
	const collision = await act(project, { action: "refresh" }, h.ctx);
	assert.match(collision.error ?? "", /collision/i);
	const refused = await act(project, { action: "toggle-scope", type: "skill", name: "demo" }, h.ctx);
	assert.match(refused.error ?? "", /collision/i);
	assert.equal(git(seed, ["ls-remote", "origin", "refs/heads/main"]).split(/\s/)[0], before);

	fs.rmSync(path.join(seed, "skills", "demo"), { recursive: true });
	const other = path.join(seed, "projects", "beta", "skills", "demo");
	fs.mkdirSync(other, { recursive: true });
	fs.writeFileSync(path.join(other, "SKILL.md"), "---\ndescription: other\n---\nOther project\n");
	git(seed, ["add", "-A"]);
	git(seed, ["commit", "-m", "Another project definition"]);
	git(seed, ["push", "origin", "main"]);
	const promotion = await act(project, { action: "toggle-scope", type: "skill", name: "demo" }, h.ctx);
	assert.match(promotion.error ?? "", /collision/i);
	process.env.PI_RESOURCE_REGISTRY_PROJECT_KEY = "gamma";
	const local = path.join(project, ".pi", "skills", "demo");
	fs.mkdirSync(local, { recursive: true });
	fs.writeFileSync(path.join(local, "SKILL.md"), "---\ndescription: private\n---\nLocal\n");
	const creation = await act(project, { action: "push", type: "skill", name: "demo" }, h.ctx);
	assert.equal(creation.error, undefined);
	assert.equal(item(creation, "skill:demo").publicationScope, "project");
	const globalCreation = await act(project, { action: "toggle-scope", type: "skill", name: "demo" }, h.ctx);
	assert.match(globalCreation.error ?? "", /collision/i);
	assert.equal(fs.existsSync(path.join(seed, "skills", "demo")), false);
});

test("scope toggle generates a project identity, supports cancel and rejects symlink namespace ancestors", { timeout: GIT_INTEGRATION_TIMEOUT_MS }, async () => {
	const { project, seed, h } = await scopeFixture();
	fs.mkdirSync(path.join(project, ".pi"), { recursive: true });
	delete process.env.PI_RESOURCE_REGISTRY_PROJECT_KEY;
	h.setConfirm(async () => false);
	const autoKey = await act(project, { action: "toggle-scope", type: "skill", name: "demo" }, h.ctx);
	assert.equal(autoKey.error, undefined);
	assert.match(autoKey.projectKey ?? "", /^local-[0-9a-f]{32}$/);
	assert.equal(item(autoKey, "skill:demo").publicationScope, "global");
	process.env.PI_RESOURCE_REGISTRY_PROJECT_KEY = "alpha";
	const cancelled = await act(project, { action: "toggle-scope", type: "skill", name: "demo" }, h.ctx);
	assert.equal(cancelled.error, undefined);
	assert.equal(item(cancelled, "skill:demo").publicationScope, "global");
	fs.symlinkSync("skills", path.join(seed, "projects"));
	git(seed, ["add", "."]);
	git(seed, ["commit", "-m", "Symlink namespace"]);
	git(seed, ["push", "origin", "main"]);
	h.setConfirm(async () => true);
	const unsafe = await act(project, { action: "toggle-scope", type: "skill", name: "demo" }, h.ctx);
	assert.match(unsafe.error ?? "", /symbolic link/i);
	assert.equal(fs.existsSync(path.join(seed, "skills", "demo", "SKILL.md")), true);
});
