import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as path from "node:path";
import { test } from "node:test";

import type { RegistryExecutor } from "../src/registry/context.js";
import { registryExecutor } from "../src/registry/executor.js";
import { registryLibraryDir } from "../src/registry/library/location.js";
import { restoreJournalPath } from "../src/registry/library/restore-journal.js";
import { linkResource } from "../src/registry/links.js";
import { DesktopRegistryService } from "../src/registry/service.js";

import { act, ctx, fixture, git, isLink, library, manifest, project, TIMEOUT_MS, writeSkill } from "./helpers/registry-link-fixture.js";

test("Install and onboarding link global skills and agents, retry safely and respect scope", { timeout: TIMEOUT_MS }, async () => {
	const { root, project: cwd } = await fixture();
	const seed = path.join(root, "seed");
	fs.mkdirSync(path.join(seed, "agents/helper"), { recursive: true });
	fs.writeFileSync(path.join(seed, "agents/helper.md"), "---\nname: helper\ndescription: Helper\n---\nBody\n");
	fs.writeFileSync(path.join(seed, "agents/helper/notes.md"), "notes");
	fs.cpSync(path.join(seed, "skills/demo"), path.join(seed, "projects/alpha/skills/private"), { recursive: true });
	git(seed, ["add", "."]);
	git(seed, ["commit", "-m", "Add agent and scoped skill"]);
	git(seed, ["push"]);
	git(cwd, ["init"]);
	fs.writeFileSync(path.join(cwd, ".gitignore"), "/.pi/\n");
	for (const action of ["install-global", "install"]) {
		const dir = action === "install-global" ? cwd : project(root, "manual");
		for (const [type, name] of [["skill", "demo"], ["agent", "helper"]] as const) {
			const result = await act(dir, { action, type, name });
			assert.equal(result.error, undefined);
			assert.equal(result.items.find(i => i.id === `${type}:${name}`)?.statusLabel, "LINK: OK");
		}
		assert.equal((await act(dir, { action, type: "agent", name: "helper" })).error, undefined);
		for (const file of ["skills/demo", "agents/helper.md", "agents/helper"]) {
			assert.equal(fs.readlinkSync(path.join(dir, ".pi", file)), library(file));
		}
		assert.equal(manifest(dir).version, 2);
		assert.deepEqual(manifest(dir).resources, {});
		assert.equal(manifest(dir).pending, undefined);
		assert.equal(manifest(dir).links["agent:helper"].companion, true);
	}
	const scoped = { type: "skill", name: "private" };
	assert.match((await act(cwd, { action: "install-global", ...scoped })).error ?? "", /no longer available/);
	assert.equal((await act(cwd, { action: "install", ...scoped })).error, undefined);
	assert.equal(fs.readlinkSync(path.join(cwd, ".pi/skills/private")), library("projects/alpha/skills/private"));
	assert.equal(manifest(cwd).resources["skill:private"].projectKey, "alpha");
});

test("Install refuses unsafe Git paths and existing copies without fallback", { timeout: TIMEOUT_MS }, async () => {
	const { project: cwd } = await fixture();
	git(cwd, ["init"]);
	const skill = { type: "skill", name: "demo" };
	assert.match((await act(cwd, { action: "install", ...skill })).error ?? "", /not ignored/);
	assert.ok(!fs.existsSync(path.join(cwd, ".pi/skills/demo")));
	fs.writeFileSync(path.join(cwd, ".gitignore"), "/.pi/\n");
	const local = writeSkill(cwd, "demo", "keep me");
	for (const action of ["install", "install-global"]) {
		assert.match((await act(cwd, { action, ...skill })).error ?? "", /not overwritten/);
		assert.match(fs.readFileSync(path.join(local, "SKILL.md"), "utf8"), /keep me/);
	}
});

test("migration preview groups variants, never creates keys or replaces copies", { timeout: TIMEOUT_MS }, async () => {
	const { root, project: cwd } = await fixture(null);
	const other = project(root, "other");
	const source = project(root, "source", false);
	await act(source, { action: "install", type: "skill", name: "demo" });
	for (const dir of [cwd, other]) {
		for (const part of ["registry.jsonc", "skills"]) {
			fs.cpSync(path.join(source, ".pi", part), path.join(dir, ".pi", part), { recursive: true });
		}
	}
	const preview = async (...projects: string[]) => (await act(cwd, { action: "migration-preview", projects })).migration!;
	const before = fs.readFileSync(path.join(cwd, ".pi/registry.jsonc"), "utf8");
	assert.match(await preview(), /up-to-date → Link/);
	writeSkill(cwd, "demo", "edited");
	assert.match(await preview(), /local-changes → Publish only after confirmation/);
	writeSkill(other, "demo", "another");
	const report = await preview(other, cwd, path.join(root, "missing"));
	assert.match(report, /2\/3 projects/);
	assert.equal(report.match(/Review · multiple copies/g)?.length, 2);
	assert.equal(fs.existsSync(path.join(cwd, ".pi/registry-project-key")), false);
	assert.equal(fs.readFileSync(path.join(cwd, ".pi/registry.jsonc"), "utf8"), before);
	assert.equal(isLink(path.join(cwd, ".pi/skills/demo")), false);
	assert.doesNotMatch(fs.readFileSync(library("skills/demo/SKILL.md"), "utf8"), /edited/);
});

test("batch links ten global skills without a commit", { timeout: TIMEOUT_MS }, async () => {
	const { project: cwd } = await fixture();
	await act(cwd, { action: "refresh" });
	const items = Array.from({ length: 10 }, (_, n) => ({
		type: "skill", name: "shared-" + n, action: "link", scope: "global",
	}));
	for (const { name } of items) {
		const dir = library("skills", name);
		fs.mkdirSync(dir);
		fs.writeFileSync(path.join(dir, "SKILL.md"), `---\nname: ${name}\ndescription: Example\n---\n`);
	}
	git(registryLibraryDir(), ["add", "skills"]);
	git(registryLibraryDir(), ["commit", "-m", "Shared skills"]);
	const head = () => git(registryLibraryDir(), ["rev-parse", "HEAD"]);
	const before = head();
	const { generation } = await act(cwd, { action: "snapshot" });
	const result = await act(cwd, { action: "batch", generation, items });
	assert.deepEqual(result.batch, items.map(i => ({ id: "skill:" + i.name })));
	assert.equal(head(), before);
	for (const { name } of items) assert.ok(isLink(path.join(cwd, ".pi", "skills", name)));
});

test("batch: stale guard, one publish, zero link commits and one reviewed restore", { timeout: TIMEOUT_MS }, async () => {
	const { project: cwd } = await fixture();
	const names = ["first", "second"];
	const dirs = names.map(name => writeSkill(cwd, name));
	const start = await act(cwd, { action: "refresh" });
	const count = () => Number(git(registryLibraryDir(), ["rev-list", "--count", "HEAD"]));
	const items = (action: string) => names.map(name => ({ name, action, scope: "project", projectKey: "alpha", type: "skill" }));
	const batch = async (generation: string | undefined, selection: unknown[]) => {
		const next = await act(cwd, { action: "batch", generation, items: selection });
		assert.deepEqual(next.batch, names.map(name => ({ id: "skill:" + name })), JSON.stringify(next));
		return next;
	};
	const published = await batch(start.generation, items("publish"));
	assert.equal(count(), 2);
	const revision = git(registryLibraryDir(), ["rev-parse","HEAD"]);
	assert.ok(dirs.every(isLink));
	const stale = await act(cwd, { action: "batch", generation: start.generation, items: items("unlink") });
	assert.ok(stale.batch?.every(r => r.error));
	assert.ok(dirs.every(isLink));
	const removed = await batch(published.generation, items("unlink"));
	assert.deepEqual(manifest(cwd).resources, {});
	assert.equal(removed.items.find(i => i.name === "first")?.status, "not-installed");
	const update = await act(cwd, { action: "update", type: "skill", name: "first" });
	assert.match(update.error ?? "", /not tracked/);
	fs.mkdirSync(dirs[1]!);
	const denied = await act(cwd, { action: "batch", generation: removed.generation, items: items("link") });
	assert.ok(denied.batch?.every(r => r.error));
	assert.ok(!fs.existsSync(dirs[0]!));
	fs.rmdirSync(dirs[1]!);
	await batch(removed.generation, items("link"));
	for (const name of names) assert.equal(manifest(cwd).resources["skill:" + name].projectKey, "alpha");
	assert.equal((await act(cwd, { action: "keep-project-key" })).error, undefined);
	assert.equal(count(), 2);
	for (const dir of dirs) fs.appendFileSync(path.join(dir,"SKILL.md"), "edited");
	git(registryLibraryDir(), ["commit","-am","Edit both"]);
	const restore = [];
	let generation;
	for (const item of items("restore")) {
		const next = await act(cwd, { ...item, action: "history" });
		generation = next.generation;
		restore.push({ ...item, revision, generation: next.history?.generation });
	}
	await batch(generation, restore);
	assert.equal(count(), 4);
	for (const dir of dirs) assert.doesNotMatch(fs.readFileSync(path.join(dir,"SKILL.md"),"utf8"), /edited/);
});

test("publish never drops hidden local files excluded from the canonical hash", { timeout: TIMEOUT_MS }, async () => {
	const { project: cwd } = await fixture();
	const dir = writeSkill(cwd, "fresh");
	fs.writeFileSync(path.join(dir, ".private"), "local only");
	assert.equal((await act(cwd, { action: "push", type: "skill", name: "fresh" })).error, undefined);
	assert.equal(isLink(dir), false);
	assert.equal(fs.readFileSync(path.join(dir, ".private"), "utf8"), "local only");
	assert.equal(fs.existsSync(library("projects", "alpha", "skills", "fresh", ".private")), false);
});

test("default publish replaces the copy with a link; make-local materializes it and keeps the publication", { timeout: TIMEOUT_MS }, async () => {
	const { project: cwd } = await fixture();
	const dir = writeSkill(cwd, "fresh");
	assert.equal((await act(cwd, { action: "push", type: "skill", name: "fresh" })).error, undefined);
	const published = library("projects", "alpha", "skills", "fresh");
	assert.ok(isLink(dir), "project copy became a link");
	assert.equal(fs.readlinkSync(dir), published);
	assert.equal(fs.readFileSync(path.join(dir, "SKILL.md"), "utf8"), fs.readFileSync(path.join(published, "SKILL.md"), "utf8"));
	assert.deepEqual(manifest(cwd).links["skill:fresh"], { type: "skill", name: "fresh", scope: "project", projectKey: "alpha", target: "projects/alpha/skills/fresh" });
	assert.equal(manifest(cwd).version, 2);
	assert.equal(fs.readdirSync(path.dirname(dir)).some((entry: string) => entry.startsWith(".registry-")), false, "staging removed");

	process.env.PI_RESOURCE_REGISTRY_BRANCH = "another";
	assert.match((await act(cwd, { action: "refresh" })).error ?? "", /while projects have managed links/);
	delete process.env.PI_RESOURCE_REGISTRY_BRANCH;
	assert.ok(fs.existsSync(path.join(dir, "SKILL.md")));

	// Pushing a linked resource is a no-op: library sync owns edits through the link.
	assert.equal((await act(cwd, { action: "push", type: "skill", name: "fresh" })).error, undefined);
	assert.ok(isLink(dir));

	// Removing a publication still linked somewhere is refused.
	assert.match((await act(cwd, { action: "remove", type: "skill", name: "fresh" })).error ?? "", /linked by 1 project/);
	assert.ok(fs.existsSync(published));

	assert.equal((await act(cwd, { action: "make-local", type: "skill", name: "fresh" })).error, undefined);
	assert.equal(isLink(dir), false, "link replaced by a real copy");
	assert.match(fs.readFileSync(path.join(dir, "SKILL.md"), "utf8"), /local body/);
	assert.ok(fs.existsSync(path.join(published, "SKILL.md")), "publication kept");
	assert.equal(manifest(cwd).links, undefined, "v1 manifest has no links");
	assert.equal(manifest(cwd).version, 1);
});

test("opt-out publish keeps copies; uninstall of a linked resource removes only the link", { timeout: TIMEOUT_MS }, async () => {
	const { root, project: cwd } = await fixture();
	const plain = project(root, "plain", false);
	const plainDir = writeSkill(plain, "plain-skill");
	assert.equal((await act(plain, { action: "push", type: "skill", name: "plain-skill" })).error, undefined);
	assert.equal(isLink(plainDir), false, "flag off: copy model unchanged");

	const dir = writeSkill(cwd, "fresh");
	assert.equal((await act(cwd, { action: "push", type: "skill", name: "fresh" })).error, undefined);
	assert.ok(isLink(dir));
	assert.equal((await act(cwd, { action: "uninstall", type: "skill", name: "fresh" })).error, undefined);
	assert.equal(fs.existsSync(dir), false);
	assert.ok(fs.existsSync(library("projects", "alpha", "skills", "fresh", "SKILL.md")), "library content kept");
	assert.equal(manifest(cwd).links, undefined, "back to a v1 manifest");
});

test("publish keeps the copy and warns when the Git guard refuses the link", { timeout: TIMEOUT_MS }, async () => {
	const { project: cwd } = await fixture();
	git(cwd, ["init"]); // .pi/skills is untracked and not ignored
	const dir = writeSkill(cwd, "fresh");
	const context = ctx(cwd);
	const result = await new DesktopRegistryService().action({ cwd, action: "push", type: "skill", name: "fresh" }, context);
	assert.equal(result.error, undefined, "publish itself succeeded");
	assert.equal(isLink(dir), false);
	assert.ok(context.notices.some((notice) => /kept the project copy: .*not ignored by Git/.test(notice)));
	assert.ok(fs.existsSync(library("projects", "alpha", "skills", "fresh", "SKILL.md")));
});

test("toggle-scope relinks every linking project; a failed library move leaves links on the old target", { timeout: TIMEOUT_MS }, async (t: import("node:test").TestContext) => {
	const { root, project: cwd } = await fixture();
	const other = project(root, "other");
	// Global `demo` linked into two projects.
	await act(cwd, { action: "refresh" }); // opens the library
	for (const p of [cwd, other]) await linkResource(registryExecutor, ctx(p), "skill", "demo", { scope: "global" });
	const links = [cwd, other].map((p) => path.join(p, ".pi", "skills", "demo"));

	const rename = fs.promises.rename;
	const fail = t.mock.method(fs.promises, "rename", async (source: fs.PathLike, destination: fs.PathLike) => {
		if (String(source) === library("skills", "demo")) throw new Error("library move failed");
		return rename(source, destination);
	});
	try {
		assert.match((await act(cwd, { action: "toggle-scope", type: "skill", name: "demo" })).error ?? "", /library move failed/);
	} finally { fail.mock.restore(); }
	for (const [index, link] of links.entries()) {
		assert.equal(fs.readlinkSync(link), library("skills", "demo"));
		const recorded = manifest([cwd, other][index]!);
		assert.equal(recorded.pending, undefined);
		assert.equal(recorded.links["skill:demo"].target, "skills/demo");
	}

	assert.equal((await act(cwd, { action: "toggle-scope", type: "skill", name: "demo" })).error, undefined);
	for (const [index, link] of links.entries()) {
		assert.equal(fs.readlinkSync(link), library("projects", "alpha", "skills", "demo"));
		assert.ok(fs.existsSync(path.join(link, "SKILL.md")));
		assert.deepEqual(manifest([cwd, other][index]!).links["skill:demo"], { type: "skill", name: "demo", scope: "project", projectKey: "alpha", target: "projects/alpha/skills/demo" });
	}
});

test("toggle-scope refuses before moving when any linking project has a broken-down link", { timeout: TIMEOUT_MS }, async () => {
	const { root, project: cwd } = await fixture();
	const other = project(root, "other");
	await act(cwd, { action: "refresh" });
	for (const p of [cwd, other]) await linkResource(registryExecutor, ctx(p), "skill", "demo", { scope: "global" });
	const replaced = path.join(other, ".pi", "skills", "demo");
	fs.rmSync(replaced);
	writeSkill(other, "demo", "editor atomic save\n");
	assert.match((await act(cwd, { action: "toggle-scope", type: "skill", name: "demo" })).error ?? "", /is replaced\. Resolve it first; nothing was moved/);
	assert.ok(fs.existsSync(library("skills", "demo", "SKILL.md")), "library not moved");
	assert.equal(fs.readlinkSync(path.join(cwd, ".pi", "skills", "demo")), library("skills", "demo"));
});

test("migrate-project-key moves links of project-scoped publications to the new key", { timeout: TIMEOUT_MS }, async () => {
	const { project: cwd } = await fixture(null);
	const dir = writeSkill(cwd, "fresh");
	const pushed = await act(cwd, { action: "push", type: "skill", name: "fresh" });
	assert.equal(pushed.error, undefined);
	const previousKey = pushed.projectKey!;
	assert.equal(fs.readlinkSync(dir), library("projects", previousKey, "skills", "fresh"));
	git(cwd, ["init"]);
	git(cwd, ["remote", "add", "origin", "https://github.com/example/new-name.git"]);
	const migrated = await act(cwd, { action: "migrate-project-key" });
	assert.equal(migrated.error, undefined);
	const target = "github.com__example__new-name";
	assert.equal(fs.readlinkSync(dir), library("projects", target, "skills", "fresh"));
	assert.ok(fs.existsSync(path.join(dir, "SKILL.md")));
	assert.deepEqual(manifest(cwd).links["skill:fresh"], { type: "skill", name: "fresh", scope: "project", projectKey: target, target: `projects/${target}/skills/fresh` });
	assert.equal(manifest(cwd).pending, undefined);
});

const libraryGit = (...args: string[]) => git(registryLibraryDir(), args);
const remoteHead = (remote: string) => git(path.dirname(remote), ["--git-dir", remote, "rev-parse", "main"]);

test("restore brings a skill back to a verified revision with a checkpoint and a new commit", { timeout: TIMEOUT_MS }, async () => {
	const { remote, project: cwd } = await fixture();
	const dir = writeSkill(cwd, "fresh", "v1\n");
	assert.equal((await act(cwd, { action: "push", type: "skill", name: "fresh" })).error, undefined);
	const v1 = libraryGit("rev-parse", "HEAD");
	const v1Body = fs.readFileSync(path.join(dir, "SKILL.md"), "utf8");
	// Uncommitted edits through the link, including a file added later.
	fs.writeFileSync(path.join(dir, "SKILL.md"), "---\ndescription: fresh\n---\n\nv2\n");
	fs.writeFileSync(path.join(dir, "extra.md"), "added later\n");

	assert.equal((await act(cwd, { action: "restore", type: "skill", name: "fresh", revision: v1.slice(0, 12) })).error, undefined);
	assert.equal(fs.readFileSync(path.join(dir, "SKILL.md"), "utf8"), v1Body);
	assert.equal(fs.existsSync(path.join(dir, "extra.md")), false, "files added after the revision are removed");
	assert.ok(fs.lstatSync(dir).isSymbolicLink(), "the link is untouched");
	const subjects = libraryGit("log", "--format=%s", `${v1}..HEAD`).split("\n");
	assert.deepEqual(subjects, [`Restore skill fresh to ${v1.slice(0, 8)}`, "Checkpoint skill fresh before restore"]);
	assert.match(libraryGit("show", "HEAD~1:projects/alpha/skills/fresh/extra.md"), /added later/, "checkpoint keeps the edits in history");
	assert.equal(libraryGit("merge-base", "--is-ancestor", v1, "HEAD"), "", "branch moved forward, not reset");
	assert.equal(remoteHead(remote), libraryGit("rev-parse", "HEAD"), "checkpoint and restore pushed");
	assert.equal(libraryGit("status", "--porcelain"), "");

	const target = { type: "skill", name: "fresh" };
	const history = (await act(cwd, { action: "history", ...target })).history!;
	assert.equal(history.entries.length, 3);
	const review = { ...target, revision: history.entries[1]!.revision, generation: history.generation };
	const preview = await act(cwd, { action: "history", ...review });
	assert.match(preview.history!.preview!.diff, /added later/);
	fs.appendFileSync(path.join(dir, "SKILL.md"), "new edit");
	assert.match((await act(cwd, { action: "restore", ...review })).error ?? "", /edits pending/);
	assert.match(fs.readFileSync(path.join(dir, "SKILL.md"), "utf8"), /new edit/);
	fs.writeFileSync(path.join(dir, "SKILL.md"), v1Body);
	// Restoring to the current content is a no-op without commits.
	const head = libraryGit("rev-parse", "HEAD");
	assert.equal((await act(cwd, { action: "restore", type: "skill", name: "fresh", revision: v1 })).error, undefined);
	assert.equal(libraryGit("rev-parse", "HEAD"), head);
	fs.appendFileSync(path.join(dir, "SKILL.md"), "new commit");
	libraryGit("commit", "-am", "Edit after preview");
	assert.match((await act(cwd, { action: "history", ...review })).error ?? "", /Publication changed/);
	assert.match((await act(cwd, { action: "restore", ...review })).error ?? "", /Publication changed/);
	assert.match(fs.readFileSync(path.join(dir, "SKILL.md"), "utf8"), /new commit/);
});

test("restore refuses unknown, unrelated and pre-publication revisions without changes", { timeout: TIMEOUT_MS }, async () => {
	const { project: cwd } = await fixture();
	await act(cwd, { action: "refresh" }); // opens the library
	const initial = libraryGit("rev-parse", "HEAD");
	writeSkill(cwd, "fresh");
	assert.equal((await act(cwd, { action: "push", type: "skill", name: "fresh" })).error, undefined);
	const head = libraryGit("rev-parse", "HEAD");
	const unrelated = libraryGit("commit-tree", "HEAD^{tree}", "-m", "side");
	const restore = (revision: string) => act(cwd, { action: "restore", type: "skill", name: "fresh", revision });
	assert.match((await restore("0123456789abcdef")).error ?? "", /not in the Registry library history/);
	assert.match((await restore(unrelated)).error ?? "", /not part of the main history/);
	assert.match((await restore(initial)).error ?? "", /did not exist at projects\/alpha\/skills\/fresh/);
	assert.equal(libraryGit("rev-parse", "HEAD"), head);
	assert.equal(libraryGit("status", "--porcelain"), "");
});

test("restore of an agent removes and re-adds its companion and relinks every project", { timeout: TIMEOUT_MS }, async () => {
	const { root, project: cwd } = await fixture();
	const other = project(root, "other");
	const agents = path.join(cwd, ".pi", "agents");
	fs.mkdirSync(agents, { recursive: true });
	fs.writeFileSync(path.join(agents, "helper.md"), "---\nname: helper\ndescription: Helper\n---\nBody\n");
	assert.equal((await act(cwd, { action: "push", type: "agent", name: "helper" })).error, undefined);
	const withoutCompanion = libraryGit("rev-parse", "HEAD");
	// A companion added in the library later.
	const companion = library("projects", "alpha", "agents", "helper");
	fs.mkdirSync(companion);
	fs.writeFileSync(path.join(companion, "notes.md"), "notes\n");
	libraryGit("add", "-A", "--", "projects/alpha/agents/helper");
	libraryGit("commit", "-m", "Add helper notes");
	const withCompanion = libraryGit("rev-parse", "HEAD");
	assert.equal((await act(cwd, { action: "uninstall", type: "agent", name: "helper" })).error, undefined);
	for (const p of [cwd, other]) {
		const entry = await linkResource(registryExecutor, ctx(p), "agent", "helper", { scope: "project", projectKey: "alpha" });
		assert.equal(entry.companion, true);
	}
	const companionLinks = [cwd, other].map((p) => path.join(p, ".pi", "agents", "helper"));

	assert.equal((await act(cwd, { action: "restore", type: "agent", name: "helper", revision: withoutCompanion })).error, undefined);
	assert.equal(fs.existsSync(companion), false);
	for (const [index, p] of [cwd, other].entries()) {
		assert.equal(fs.existsSync(companionLinks[index]!), false, "companion link removed");
		assert.ok(fs.lstatSync(path.join(p, ".pi", "agents", "helper.md")).isSymbolicLink());
		assert.equal(manifest(p).links["agent:helper"].companion, undefined);
		assert.equal(manifest(p).pending, undefined);
	}

	assert.equal((await act(cwd, { action: "restore", type: "agent", name: "helper", revision: withCompanion })).error, undefined);
	for (const [index, p] of [cwd, other].entries()) {
		assert.equal(fs.readlinkSync(companionLinks[index]!), companion);
		assert.equal(fs.readFileSync(path.join(companionLinks[index]!, "notes.md"), "utf8"), "notes\n");
		assert.equal(manifest(p).links["agent:helper"].companion, true);
	}
});

type FailWhen = "before" | "after" | undefined;

/** Real Git, except one injected failure before or after the matching command. */
function failingExecutor(fail: (args: string[]) => FailWhen): RegistryExecutor {
	return {
		async exec(command, args, options) {
			const when = command === "git" ? fail(args) : undefined;
			if (when === "before") throw new Error("injected failure");
			const result = await registryExecutor.exec(command, args, options);
			if (when === "after") throw new Error("injected failure");
			return result;
		},
	};
}

const restoreFrom = (args: string[]) => args[0] === "restore" && args[2] !== "HEAD";
const restoreCommit = (args: string[]) => args[0] === "commit" && String(args[2]).startsWith("Restore ");
const SKILL_REL = "projects/alpha/skills/fresh";

/** Published `fresh` at v1, then uncommitted v2 edits plus a later file through the link. */
async function skillWithEdits(cwd: string) {
	const dir = writeSkill(cwd, "fresh", "v1\n");
	assert.equal((await act(cwd, { action: "push", type: "skill", name: "fresh" })).error, undefined);
	const v1 = libraryGit("rev-parse", "HEAD");
	const v1Body = fs.readFileSync(path.join(dir, "SKILL.md"), "utf8");
	const v2Body = "---\ndescription: fresh\n---\n\nv2\n";
	fs.writeFileSync(path.join(dir, "SKILL.md"), v2Body);
	fs.writeFileSync(path.join(dir, "extra.md"), "added later\n");
	return { dir, v1, v1Body, v2Body };
}

function assertAtCheckpoint(dir: string, v2Body: string): void {
	assert.equal(libraryGit("log", "-1", "--format=%s"), "Checkpoint skill fresh before restore");
	assert.equal(fs.readFileSync(path.join(dir, "SKILL.md"), "utf8"), v2Body);
	assert.ok(fs.existsSync(path.join(dir, "extra.md")));
	assert.equal(libraryGit("status", "--porcelain"), "");
	assert.equal(fs.existsSync(restoreJournalPath(registryLibraryDir())), false, "journal removed");
	assert.ok(isLink(dir));
}

for (const [label, fail] of [
	["after the checkpoint, before git restore", (args: string[]): FailWhen => restoreFrom(args) ? "before" : undefined],
	["during git restore", (args: string[]): FailWhen => restoreFrom(args) ? "after" : undefined],
	["during the restore commit", (args: string[]): FailWhen => restoreCommit(args) ? "before" : undefined],
] as const) {
	test(`restore failing ${label} rolls the resource back to the checkpoint`, { timeout: TIMEOUT_MS }, async () => {
		const { remote, project: cwd } = await fixture();
		const { dir, v1, v1Body, v2Body } = await skillWithEdits(cwd);
		const failed = await new DesktopRegistryService(failingExecutor(fail))
			.action({ cwd, action: "restore", type: "skill", name: "fresh", revision: v1 }, ctx(cwd));
		assert.match(failed.error ?? "", /injected failure/);
		assertAtCheckpoint(dir, v2Body);

		// A retry restores normally and pushes the kept checkpoint with it.
		assert.equal((await act(cwd, { action: "restore", type: "skill", name: "fresh", revision: v1 })).error, undefined);
		assert.equal(fs.readFileSync(path.join(dir, "SKILL.md"), "utf8"), v1Body);
		assert.equal(remoteHead(remote), libraryGit("rev-parse", "HEAD"));
		assert.equal(libraryGit("log", "-1", "--skip=1", "--format=%s"), "Checkpoint skill fresh before restore");
	});
}

test("restore failing after its commit landed keeps the restore", { timeout: TIMEOUT_MS }, async () => {
	const { project: cwd } = await fixture();
	const { dir, v1, v1Body } = await skillWithEdits(cwd);
	const failed = await new DesktopRegistryService(failingExecutor((args) => restoreCommit(args) ? "after" : undefined))
		.action({ cwd, action: "restore", type: "skill", name: "fresh", revision: v1 }, ctx(cwd));
	assert.match(failed.error ?? "", /injected failure/);
	assert.equal(libraryGit("log", "-1", "--format=%s"), `Restore skill fresh to ${v1.slice(0, 8)}`);
	assert.equal(fs.readFileSync(path.join(dir, "SKILL.md"), "utf8"), v1Body);
	assert.equal(fs.existsSync(path.join(dir, "extra.md")), false);
	assert.equal(libraryGit("status", "--porcelain"), "");
	assert.equal(fs.existsSync(restoreJournalPath(registryLibraryDir())), false);
});

test("a crashed restore left mid-way is rolled back, a committed one kept, on the next library open", { timeout: TIMEOUT_MS }, async () => {
	const { project: cwd } = await fixture();
	const { dir, v1, v1Body, v2Body } = await skillWithEdits(cwd);
	const journal = restoreJournalPath(registryLibraryDir());
	fs.writeFileSync(journal, "invalid");
	assert.match((await act(cwd, { action: "refresh" })).error ?? "", /Invalid Registry restore journal/);
	assert.equal(fs.readFileSync(journal, "utf8"), "invalid");
	fs.unlinkSync(journal);
	const crashAfterCheckpoint = () => {
		libraryGit("add", "-A", "--", SKILL_REL);
		libraryGit("commit", "-m", "Checkpoint skill fresh before restore");
		fs.writeFileSync(journal, JSON.stringify({ version: 1, base: libraryGit("rev-parse", "HEAD"), paths: [SKILL_REL] }));
		libraryGit("restore", "--source", v1, "--staged", "--worktree", "--", SKILL_REL);
	};

	// Killed before the commit, with Git's index lock still held.
	crashAfterCheckpoint();
	const partial = path.join(dir, "partial.txt");
	fs.writeFileSync(partial, "not indexed");
	assert.match((await act(cwd, { action: "refresh" })).error ?? "", /Untracked files/);
	assert.ok(fs.existsSync(journal));
	assert.equal(fs.readFileSync(partial, "utf8"), "not indexed");
	fs.unlinkSync(partial);
	fs.writeFileSync(path.join(registryLibraryDir(), ".git", "index.lock"), "");
	assert.equal((await act(cwd, { action: "refresh" })).error, undefined);
	assertAtCheckpoint(dir, v2Body);
	assert.equal(fs.existsSync(path.join(registryLibraryDir(), ".git", "index.lock")), false);

	// Killed after the commit, before the journal was removed.
	fs.writeFileSync(path.join(dir, "SKILL.md"), "---\ndescription: fresh\n---\n\nv3\n");
	crashAfterCheckpoint();
	libraryGit("commit", "-m", `Restore skill fresh to ${v1.slice(0, 8)}`);
	assert.equal((await act(cwd, { action: "refresh" })).error, undefined);
	assert.equal(libraryGit("log", "-1", "--format=%s"), `Restore skill fresh to ${v1.slice(0, 8)}`);
	assert.equal(fs.readFileSync(path.join(dir, "SKILL.md"), "utf8"), v1Body);
	assert.equal(libraryGit("status", "--porcelain"), "");
	assert.equal(fs.existsSync(journal), false);
});

test("an agent restore failing at commit keeps the companion and every project's companion link", { timeout: TIMEOUT_MS }, async () => {
	const { root, project: cwd } = await fixture();
	const other = project(root, "other");
	const agents = path.join(cwd, ".pi", "agents");
	fs.mkdirSync(agents, { recursive: true });
	fs.writeFileSync(path.join(agents, "helper.md"), "---\nname: helper\ndescription: Helper\n---\nBody\n");
	assert.equal((await act(cwd, { action: "push", type: "agent", name: "helper" })).error, undefined);
	const withoutCompanion = libraryGit("rev-parse", "HEAD");
	const companion = library("projects", "alpha", "agents", "helper");
	fs.mkdirSync(companion);
	fs.writeFileSync(path.join(companion, "notes.md"), "notes\n");
	libraryGit("add", "-A", "--", "projects/alpha/agents/helper");
	libraryGit("commit", "-m", "Add helper notes");
	assert.equal((await act(cwd, { action: "uninstall", type: "agent", name: "helper" })).error, undefined);
	for (const p of [cwd, other]) await linkResource(registryExecutor, ctx(p), "agent", "helper", { scope: "project", projectKey: "alpha" });

	const failed = await new DesktopRegistryService(failingExecutor((args) => args[0] === "commit" && String(args[2]).startsWith("Restore ") ? "before" : undefined))
		.action({ cwd, action: "restore", type: "agent", name: "helper", revision: withoutCompanion }, ctx(cwd));
	assert.match(failed.error ?? "", /injected failure/);
	assert.equal(fs.readFileSync(path.join(companion, "notes.md"), "utf8"), "notes\n", "companion rolled back");
	assert.equal(libraryGit("status", "--porcelain"), "");
	for (const p of [cwd, other]) {
		assert.equal(fs.readlinkSync(path.join(p, ".pi", "agents", "helper")), companion);
		assert.equal(manifest(p).links["agent:helper"].companion, true);
		assert.equal(manifest(p).pending, undefined);
	}
});

test("migrate-project-key moves the links of every project linking the old key", { timeout: TIMEOUT_MS }, async () => {
	const { root, project: cwd } = await fixture(null);
	const other = project(root, "other");
	const dir = writeSkill(cwd, "fresh");
	const pushed = await act(cwd, { action: "push", type: "skill", name: "fresh" });
	assert.equal(pushed.error, undefined);
	const previousKey = pushed.projectKey!;
	await linkResource(registryExecutor, ctx(other), "skill", "fresh", { scope: "project", projectKey: previousKey });
	const otherDir = path.join(other, ".pi", "skills", "fresh");
	git(cwd, ["init"]);
	git(cwd, ["remote", "add", "origin", "https://github.com/example/new-name.git"]);
	fs.writeFileSync(path.join(cwd, ".gitignore"), ".pi/\n");
	assert.equal((await act(cwd, { action: "migrate-project-key" })).error, undefined);
	const target = "github.com__example__new-name";
	for (const [p, link] of [[cwd, dir], [other, otherDir]] as const) {
		assert.equal(fs.readlinkSync(link), library("projects", target, "skills", "fresh"));
		assert.ok(fs.existsSync(path.join(link, "SKILL.md")));
		assert.equal(manifest(p).links["skill:fresh"].target, `projects/${target}/skills/fresh`);
		assert.equal(manifest(p).pending, undefined);
	}
});

test("linked model overrides stay local; tags revalidate after the editor", { timeout: TIMEOUT_MS }, async () => {
	const { project: cwd } = await fixture();
	const dir = path.join(cwd, ".pi/agents");
	fs.mkdirSync(dir);
	const file = path.join(dir, "helper.md");
	const source = "---\nname: helper\ndescription: Helper\nmodel: vendor/original\n---\nBody\n";
	fs.writeFileSync(file, source);
	const resource = { type: "agent", name: "helper" } as const;
	const result = await act(cwd, { ...resource, action: "push" });
	assert.equal(result.error, undefined);
	assert.equal(result.items.find(i => i.id === "agent:helper")?.status, "up-to-date");
	const target = fs.readlinkSync(file);
	assert.equal((await act(cwd, { ...resource, action: "set-agent-model", model: "vendor/custom" })).error, undefined);
	assert.match(fs.readFileSync(path.join(cwd, ".pi/agent-model-overrides.json"), "utf8"), /vendor\/custom/);
	assert.equal(fs.readFileSync(target, "utf8"), source);
	const context = ctx(cwd);
	const edit = () => new DesktopRegistryService().action({ cwd, ...resource, action: "tags" }, context);
	context.ui.editor = async () => "added";
	assert.equal((await edit()).error, undefined);
	const saved = fs.readFileSync(target, "utf8");
	assert.match(saved, /added/);
	context.ui.editor = async () => {
		fs.unlinkSync(file);
		fs.writeFileSync(file, source);
		return "stale";
	};
	assert.match((await edit()).error ?? "", /replaced/);
	assert.equal(fs.readFileSync(target, "utf8"), saved);
	assert.equal(fs.readFileSync(file, "utf8"), source);
	const item = (await act(cwd, { action: "refresh" })).items.find(i => i.id === "agent:helper");
	assert.equal(item?.status, "diverged");
	assert.deepEqual(item?.actions, []);
});
