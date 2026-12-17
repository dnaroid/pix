import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { promises as fs } from "node:fs";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import { parse } from "jsonc-parser";
import type { RegistryContext } from "../src/registry/context.js";
import { registryExecutor } from "../src/registry/executor.js";
import { expectedLinkTarget, inspectLink, linkPaths, linkResource, recoverLinkTransaction, unlinkResource } from "../src/registry/links.js";
import { scanProjectResources, verifiedLinkTarget } from "../src/registry/linked-resources.js";
import { scanProject, hashResource } from "../src/registry/resource-files.js";
import type { LinkEntry } from "../src/registry/model.js";
import { readProvenance, writeLinkManifest, writeProvenance } from "../src/registry/provenance.js";

const AGENT = "---\nname: helper\ndescription: Helper\n---\nBody\n";

async function fixture(t: TestContext) {
	const artifacts = new URL("../../.pi/artifacts/", import.meta.url);
	await fs.mkdir(artifacts, { recursive: true });
	const root = await fs.mkdtemp(fileURLToPath(new URL("registry-links-", artifacts)));
	t.after(() => fs.rm(root, { recursive: true, force: true }));
	const cwd = join(root, "project");
	const library = join(root, "library");
	await fs.mkdir(join(cwd, ".pi"), { recursive: true });
	await fs.mkdir(join(library, "skills/demo"), { recursive: true });
	await fs.writeFile(join(library, "skills/demo/SKILL.md"), "---\ndescription: Demo\n---\n");
	await fs.mkdir(join(library, "projects/pix/agents/helper"), { recursive: true });
	await fs.writeFile(join(library, "projects/pix/agents/helper.md"), AGENT);
	await fs.writeFile(join(library, "projects/pix/agents/helper/notes.md"), "notes");
	return { ctx: { cwd } as RegistryContext, cwd, library };
}

const manifestSource = async (cwd: string) => parse(await fs.readFile(join(cwd, ".pi/registry.jsonc"), "utf8"));

test("link and unlink a skill and an agent with companion as manifest v2", async (t) => {
	const { ctx, cwd, library } = await fixture(t);
	const skill = await linkResource(registryExecutor, ctx, "skill", "demo", { scope: "global" }, library);
	const agent = await linkResource(registryExecutor, ctx, "agent", "helper", { scope: "project", projectKey: "pix" }, library);
	assert.equal(agent.target, "projects/pix/agents/helper.md");
	assert.equal(agent.companion, true);
	assert.equal(await fs.readlink(join(cwd, ".pi/skills/demo")), join(library, "skills/demo"));
	assert.equal(await fs.readFile(join(cwd, ".pi/agents/helper/notes.md"), "utf8"), "notes");
	assert.equal(await inspectLink(ctx, skill, library), "ok");
	assert.equal(await inspectLink(ctx, agent, library), "ok");
	const saved = await manifestSource(cwd);
	assert.equal(saved.version, 2);
	assert.deepEqual(Object.keys(saved.links).sort(), ["agent:helper", "skill:demo"]);
	assert.equal(saved.pending, undefined);
	// Idempotent for an exact existing link.
	assert.deepEqual(await linkResource(registryExecutor, ctx, "skill", "demo", { scope: "global" }, library), skill);

	// Provenance writers keep links intact.
	const provenance = await readProvenance(ctx);
	provenance.links = {};
	await writeProvenance(ctx, provenance);
	assert.equal(Object.keys((await manifestSource(cwd)).links).length, 2);

	await unlinkResource(ctx, "agent", "helper", library);
	await unlinkResource(ctx, "skill", "demo", library);
	await assert.rejects(fs.lstat(join(cwd, ".pi/agents/helper.md")), { code: "ENOENT" });
	await assert.rejects(fs.lstat(join(cwd, ".pi/agents/helper")), { code: "ENOENT" });
	assert.equal(await fs.readFile(join(library, "projects/pix/agents/helper.md"), "utf8"), AGENT);
	const after = await manifestSource(cwd);
	assert.equal(after.version, 1);
	assert.equal(after.links, undefined);
});

test("project mode accepts only exact managed links; canonical mode never follows them", async (t) => {
	const { ctx, cwd, library } = await fixture(t);
	await linkResource(registryExecutor, ctx, "skill", "demo", { scope: "global" }, library);
	const file = join(library, "skills/demo/SKILL.md");
	assert.deepEqual(await scanProject(cwd), []);
	await assert.rejects(hashResource("skill", join(cwd, ".pi/skills/demo")), /symbolic/);
	assert.equal((await scanProjectResources(cwd, library)).entries[0]?.description, "Demo");
	await fs.unlink(file);
	await fs.symlink(join(library, "projects/pix/agents/helper.md"), file);
	assert.equal((await scanProjectResources(cwd, library)).linkIssues.get("skill:demo")?.state, "broken");
	await assert.rejects(verifiedLinkTarget(cwd, "skill", "demo", library), /broken/);
	const data = await manifestSource(cwd);
	data.links["skill:demo"].target = "../other";
	await fs.writeFile(join(cwd, ".pi/registry.jsonc"), JSON.stringify(data));
	await assert.rejects(readProvenance(cwd), /Invalid Registry/);
});

test("foreign, replaced and broken paths are reported and never overwritten", async (t) => {
	const { ctx, cwd, library } = await fixture(t);
	await fs.mkdir(join(cwd, ".pi/skills/demo"), { recursive: true });
	await fs.writeFile(join(cwd, ".pi/skills/demo/SKILL.md"), "local");
	await assert.rejects(linkResource(registryExecutor, ctx, "skill", "demo", { scope: "global" }, library), /is replaced/);
	assert.equal(await fs.readFile(join(cwd, ".pi/skills/demo/SKILL.md"), "utf8"), "local");
	await fs.rm(join(cwd, ".pi/skills/demo"), { recursive: true });
	await fs.symlink(join(cwd, "elsewhere"), join(cwd, ".pi/skills/demo"));
	await assert.rejects(linkResource(registryExecutor, ctx, "skill", "demo", { scope: "global" }, library), /is foreign/);
	await fs.unlink(join(cwd, ".pi/skills/demo"));

	const entry = await linkResource(registryExecutor, ctx, "agent", "helper", { scope: "project", projectKey: "pix" }, library);
	// Editor atomic save replaces the link with a regular file: unlink refuses and keeps the edit.
	await fs.unlink(join(cwd, ".pi/agents/helper.md"));
	await fs.writeFile(join(cwd, ".pi/agents/helper.md"), "edited");
	assert.equal(await inspectLink(ctx, entry, library), "replaced");
	await assert.rejects(unlinkResource(ctx, "agent", "helper", library), /is replaced/);
	assert.equal(await fs.readFile(join(cwd, ".pi/agents/helper.md"), "utf8"), "edited");

	// A broken exact link (library target gone) can still be unlinked.
	await fs.rm(join(cwd, ".pi/agents/helper.md"));
	await fs.symlink(join(library, "projects/pix/agents/helper.md"), join(cwd, ".pi/agents/helper.md"));
	await fs.rm(join(library, "projects/pix/agents/helper.md"));
	assert.equal(await inspectLink(ctx, entry, library), "broken");
	await unlinkResource(ctx, "agent", "helper", library);
	assert.deepEqual((await readProvenance(ctx)).links, {});
});

test("a symlinked .pi/skills parent is unsafe", async (t) => {
	const { ctx, cwd, library } = await fixture(t);
	await fs.mkdir(join(cwd, "real-skills"));
	await fs.symlink(join(cwd, "real-skills"), join(cwd, ".pi/skills"));
	await assert.rejects(linkResource(registryExecutor, ctx, "skill", "demo", { scope: "global" }, library), /unsafe-parent/);
	assert.deepEqual(await fs.readdir(join(cwd, "real-skills")), []);
});

test("crash recovery rolls a partial link back and a complete link forward", async (t) => {
	const { ctx, cwd, library } = await fixture(t);
	const entry: LinkEntry = { type: "agent", name: "helper", scope: "project", projectKey: "pix", target: expectedLinkTarget("agent", "helper", { scope: "project", projectKey: "pix" }), companion: true };
	const [file, companion] = linkPaths(ctx, entry, library);
	await fs.mkdir(join(cwd, ".pi/agents"), { recursive: true });

	// Crash after the journal and the first symlink only.
	const manifest = await readProvenance(ctx);
	manifest.pending = { id: "t1", op: "link", key: "agent:helper", entry };
	await writeLinkManifest(ctx, manifest);
	await fs.symlink(file!.target, file!.path);
	const rolledBack = await recoverLinkTransaction(ctx, library);
	assert.deepEqual(rolledBack.links, {});
	assert.equal(rolledBack.pending, undefined);
	await assert.rejects(fs.lstat(file!.path), { code: "ENOENT" });
	assert.equal((await manifestSource(cwd)).version, 1);

	// Crash after both symlinks but before the final manifest write.
	manifest.pending = { id: "t2", op: "link", key: "agent:helper", entry };
	await writeLinkManifest(ctx, manifest);
	await fs.symlink(file!.target, file!.path);
	await fs.symlink(companion!.target, companion!.path);
	const forward = await recoverLinkTransaction(ctx, library);
	assert.deepEqual(forward.links["agent:helper"], entry);
	assert.equal(await inspectLink(ctx, entry, library), "ok");

	// Crash during unlink after one removal: unlink always rolls forward.
	const linked = await readProvenance(ctx);
	linked.pending = { id: "t3", op: "unlink", key: "agent:helper", entry };
	await writeLinkManifest(ctx, linked);
	await fs.unlink(companion!.path);
	const unlinked = await recoverLinkTransaction(ctx, library);
	assert.deepEqual(unlinked.links, {});
	await assert.rejects(fs.lstat(file!.path), { code: "ENOENT" });
});

async function writeLocalSkill(cwd: string, body: string): Promise<string> {
	const dir = join(cwd, ".pi/skills/demo");
	await fs.mkdir(dir, { recursive: true });
	await fs.writeFile(join(dir, "SKILL.md"), body);
	return dir;
}

test("crash during adopt (publish) restores the staged copy or completes the link", async (t) => {
	const { ctx, cwd, library } = await fixture(t);
	const libraryBody = await fs.readFile(join(library, "skills/demo/SKILL.md"), "utf8");
	const entry: LinkEntry = { type: "skill", name: "demo", scope: "global", target: "skills/demo" };
	const [link] = linkPaths(ctx, entry, library);
	const journal = async (id: string) => {
		const manifest = await readProvenance(ctx);
		manifest.pending = { id, op: "link", key: "skill:demo", entry, staged: true };
		await writeLinkManifest(ctx, manifest);
		return join(cwd, `.pi/skills/.registry-${id}`);
	};

	// Crash after the copy moved into staging, before the symlink: roll back, copy returns.
	const dir = await writeLocalSkill(cwd, libraryBody);
	const staging = await journal("a1");
	await fs.mkdir(staging);
	await fs.rename(dir, join(staging, "demo"));
	const rolledBack = await recoverLinkTransaction(ctx, library);
	assert.deepEqual(rolledBack.links, {});
	assert.equal((await fs.lstat(dir)).isDirectory(), true);
	assert.equal(await fs.readFile(join(dir, "SKILL.md"), "utf8"), libraryBody);
	await assert.rejects(fs.lstat(staging), { code: "ENOENT" });

	// Crash after the symlink, before the final manifest write: roll forward, staging discarded.
	const staging2 = await journal("a2");
	await fs.mkdir(staging2);
	await fs.rename(dir, join(staging2, "demo"));
	await fs.symlink(link!.target, link!.path);
	const forward = await recoverLinkTransaction(ctx, library);
	assert.deepEqual(forward.links["skill:demo"], entry);
	assert.equal(await inspectLink(ctx, entry, library), "ok");
	await assert.rejects(fs.lstat(staging2), { code: "ENOENT" });
	assert.equal((await manifestSource(cwd)).pending, undefined);
});

test("crash during materialize (make local) keeps the link or finishes the copy", async (t) => {
	const { ctx, cwd, library } = await fixture(t);
	const entry = await linkResource(registryExecutor, ctx, "agent", "helper", { scope: "project", projectKey: "pix" }, library);
	const [file, companion] = linkPaths(ctx, entry, library);
	const journal = async (id: string) => {
		const manifest = await readProvenance(ctx);
		manifest.pending = { id, op: "unlink", key: "agent:helper", entry, staged: true };
		await writeLinkManifest(ctx, manifest);
		return join(cwd, `.pi/agents/.registry-${id}`);
	};

	// Crash while copying into `.partial`: the incomplete copy is discarded and the link kept.
	const partial = `${await journal("m1")}.partial`;
	await fs.mkdir(partial);
	await fs.writeFile(join(partial, "helper.md"), "half");
	const kept = await recoverLinkTransaction(ctx, library);
	assert.deepEqual(kept.links["agent:helper"], entry);
	assert.equal(await inspectLink(ctx, entry, library), "ok");
	await assert.rejects(fs.lstat(partial), { code: "ENOENT" });

	// Crash after the file link was replaced but the companion was still a link: finish forward.
	const staging = await journal("m2");
	await fs.mkdir(staging);
	await fs.writeFile(join(staging, "helper.md"), AGENT);
	await fs.mkdir(join(staging, "helper"));
	await fs.writeFile(join(staging, "helper/notes.md"), "notes");
	await fs.unlink(file!.path);
	await fs.rename(join(staging, "helper.md"), file!.path);
	const finished = await recoverLinkTransaction(ctx, library);
	assert.deepEqual(finished.links, {});
	assert.equal(finished.pending, undefined);
	for (const path of [file!.path, companion!.path]) assert.equal((await fs.lstat(path)).isSymbolicLink(), false);
	assert.equal(await fs.readFile(file!.path, "utf8"), AGENT);
	assert.equal(await fs.readFile(join(companion!.path, "notes.md"), "utf8"), "notes");
	await assert.rejects(fs.lstat(staging), { code: "ENOENT" });
	assert.equal(await fs.readFile(join(library, "projects/pix/agents/helper.md"), "utf8"), AGENT, "library untouched");
});

test("recovery never removes a path that is not the exact link", async (t) => {
	const { ctx, cwd, library } = await fixture(t);
	const entry: LinkEntry = { type: "skill", name: "demo", scope: "global", target: "skills/demo" };
	const manifest = await readProvenance(ctx);
	manifest.pending = { id: "t", op: "link", key: "skill:demo", entry };
	await writeLinkManifest(ctx, manifest);
	await fs.mkdir(join(cwd, ".pi/skills/demo"), { recursive: true });
	await fs.writeFile(join(cwd, ".pi/skills/demo/SKILL.md"), "user");
	const recovered = await recoverLinkTransaction(ctx, library);
	assert.deepEqual(recovered.links, {});
	assert.equal(await fs.readFile(join(cwd, ".pi/skills/demo/SKILL.md"), "utf8"), "user");
});

test("linking refuses project paths that Git tracks or does not ignore", async (t) => {
	const { ctx, cwd, library } = await fixture(t);
	const git = (...args: string[]) => execFileSync("git", args, { cwd, stdio: "ignore" });
	git("init", "-q");
	await assert.rejects(linkResource(registryExecutor, ctx, "skill", "demo", { scope: "global" }, library), /not ignored by Git/);
	await fs.writeFile(join(cwd, ".gitignore"), ".pi/skills/\n");
	await fs.mkdir(join(cwd, ".pi/agents"), { recursive: true });
	await fs.writeFile(join(cwd, ".pi/agents/helper.md"), AGENT);
	git("add", "-f", ".pi/agents/helper.md");
	await fs.rm(join(cwd, ".pi/agents/helper.md"));
	await assert.rejects(linkResource(registryExecutor, ctx, "agent", "helper", { scope: "project", projectKey: "pix" }, library), /tracked by Git/);
	await linkResource(registryExecutor, ctx, "skill", "demo", { scope: "global" }, library);
	assert.equal(await fs.readlink(join(cwd, ".pi/skills/demo")), join(library, "skills/demo"));
});
