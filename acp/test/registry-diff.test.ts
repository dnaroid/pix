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
	harness,
	service,
	act,
	item,
} from "./helpers/registry-fixture.js";

test("status marks simultaneous local and remote edits as diverged and update refuses to overwrite", { timeout: GIT_INTEGRATION_TIMEOUT_MS }, async () => {
	const root = tempRoot();
	isolate(root);
	const project = path.join(root, "project");
	fs.mkdirSync(project, { recursive: true });
	const { remote, seed } = createRegistry(root);
	const h = harness(project);
	h.setInput(async (title) => (title === "Registry Git remote" ? remote : "main"));
	await act(project, { action: "configure" }, h.ctx);
	await act(project, { action: "install", type: "skill", name: "demo" }, h.ctx);
	fs.appendFileSync(path.join(project, ".pi", "skills", "demo", "SKILL.md"), "local change\n");
	fs.appendFileSync(path.join(seed, "skills", "demo", "SKILL.md"), "remote change\n");
	git(seed, ["add", "skills/demo/SKILL.md"]);
	git(seed, ["commit", "-m", "Remote change"]);
	git(seed, ["push", "origin", "main"]);

	const snapshot = await act(project, { action: "refresh" }, h.ctx);
	assert.equal(item(snapshot, "skill:demo").status, "diverged");
	const update = await act(project, { action: "update", type: "skill", name: "demo" }, h.ctx);
	assert.match(update.error ?? "", /has local changes/);
	assert.match(fs.readFileSync(path.join(project, ".pi", "skills", "demo", "SKILL.md"), "utf8"), /local change/);
});

test("diffs changed skill trees and agent companions read-only against the fetched registry copy", { timeout: GIT_INTEGRATION_TIMEOUT_MS }, async () => {
	const root = tempRoot();
	isolate(root);
	const project = path.join(root, "project");
	fs.mkdirSync(project, { recursive: true });
	const { remote, seed } = createRegistry(root);
	fs.mkdirSync(path.join(seed, "skills", "demo", "assets"), { recursive: true });
	fs.writeFileSync(path.join(seed, "skills", "demo", "assets", "shared.txt"), "shared v1\n");
	fs.mkdirSync(path.join(seed, "agents", "reviewer", "guides"), { recursive: true });
	fs.writeFileSync(path.join(seed, "agents", "reviewer", "guides", "review.md"), "first guide\n");
	fs.writeFileSync(path.join(seed, "agents", "reviewer", "stable.txt"), "stable\n");
	git(seed, ["add", "."]);
	git(seed, ["commit", "-m", "Add resource assets"]);
	git(seed, ["push", "origin", "main"]);
	const h = harness(project);
	const svc = service();
	h.setInput(async (title) => (title === "Registry Git remote" ? remote : "main"));
	await act(project, { action: "configure" }, h.ctx, svc);
	await act(project, { action: "install", type: "skill", name: "demo" }, h.ctx, svc);
	await act(project, { action: "install", type: "agent", name: "reviewer" }, h.ctx, svc);

	const filesByPath = async (type: "skill" | "agent", name: string) => {
		const payload = await svc.diff({ cwd: project, type, name });
		assert.equal(payload.version, 1);
		assert.equal(payload.type, type);
		assert.equal(payload.name, name);
		return new Map(payload.files.map((file) => [file.path, file]));
	};

	assert.deepEqual([...await filesByPath("skill", "demo")].length, 0);

	const localSkill = path.join(project, ".pi", "skills", "demo");
	fs.writeFileSync(path.join(localSkill, "SKILL.md"), "---\ndescription: Demo skill\n---\n\nlocal skill v3\n");
	fs.writeFileSync(path.join(localSkill, "extra.md"), "extra local\n");
	fs.rmSync(path.join(localSkill, "assets", "shared.txt"));
	fs.writeFileSync(path.join(seed, "skills", "demo", "SKILL.md"), "---\ndescription: Demo skill\n---\n\nremote v2\n");
	git(seed, ["add", "skills/demo/SKILL.md"]);
	git(seed, ["commit", "-m", "Remote skill v2"]);
	git(seed, ["push", "origin", "main"]);

	const skillFiles = await filesByPath("skill", "demo");
	assert.deepEqual([...skillFiles.keys()].sort(), [
		"skills/demo/SKILL.md",
		"skills/demo/assets/shared.txt",
		"skills/demo/extra.md",
	]);
	assert.match(String(skillFiles.get("skills/demo/SKILL.md")?.oldText), /remote v2/);
	assert.match(String(skillFiles.get("skills/demo/SKILL.md")?.newText), /local skill v3/);
	assert.deepEqual(skillFiles.get("skills/demo/assets/shared.txt"), {
		path: "skills/demo/assets/shared.txt",
		oldText: "shared v1\n",
		newText: null,
	});
	assert.deepEqual(skillFiles.get("skills/demo/extra.md"), {
		path: "skills/demo/extra.md",
		oldText: null,
		newText: "extra local\n",
	});

	fs.writeFileSync(
		path.join(project, ".pi", "agents", "reviewer.md"),
		"---\ndescription: Review code\nmodels: [test/model]\n---\n\nLocal review body.\n",
	);
	fs.rmSync(path.join(project, ".pi", "agents", "reviewer", "guides", "review.md"));
	fs.writeFileSync(path.join(project, ".pi", "agents", "reviewer", "notes.md"), "local note\n");

	const agentFiles = await filesByPath("agent", "reviewer");
	assert.deepEqual([...agentFiles.keys()].sort(), [
		"agents/reviewer.md",
		"agents/reviewer/guides/review.md",
		"agents/reviewer/notes.md",
	]);
	assert.match(String(agentFiles.get("agents/reviewer.md")?.oldText), /Review carefully/);
	assert.match(String(agentFiles.get("agents/reviewer.md")?.newText), /Local review body/);
	assert.deepEqual(agentFiles.get("agents/reviewer/guides/review.md"), {
		path: "agents/reviewer/guides/review.md",
		oldText: "first guide\n",
		newText: null,
	});
	assert.deepEqual(agentFiles.get("agents/reviewer/notes.md"), {
		path: "agents/reviewer/notes.md",
		oldText: null,
		newText: "local note\n",
	});

	// The comparison is read-only: neither the project copies nor the registry
	// remote changed because of the diff.
	assert.match(fs.readFileSync(path.join(localSkill, "SKILL.md"), "utf8"), /local skill v3/);
	assert.match(fs.readFileSync(path.join(seed, "skills", "demo", "SKILL.md"), "utf8"), /remote v2/);
	assert.equal(fs.existsSync(path.join(seed, "agents", "reviewer", "guides", "review.md")), true);
});

test("registry diff validates targets, requires both copies, and rejects traversal", { timeout: GIT_INTEGRATION_TIMEOUT_MS }, async () => {
	const root = tempRoot();
	isolate(root);
	const project = path.join(root, "project");
	fs.mkdirSync(project, { recursive: true });
	const { remote } = createRegistry(root);
	const h = harness(project);
	h.setInput(async (title) => (title === "Registry Git remote" ? remote : "main"));
	await act(project, { action: "configure" }, h.ctx);
	const svc = service();

	await assert.rejects(svc.diff({ cwd: project, type: "skill", name: "../etc" as never }), /Invalid resource name/);
	await assert.rejects(svc.diff({ cwd: project, type: "skill", name: "missing" }), /skill "missing" does not exist in the registry\./);
	await assert.rejects(svc.diff({ cwd: project, type: "skill", name: "demo" }), /Project skill "demo" does not exist\./);
	await assert.rejects(svc.diff({ cwd: project, type: "agent", name: "demo" }), /agent "demo" does not exist in the registry\./);
});

test("registry diff reports binary and oversized files as notices instead of skipping them", { timeout: GIT_INTEGRATION_TIMEOUT_MS }, async () => {
	const root = tempRoot();
	isolate(root);
	const project = path.join(root, "project");
	fs.mkdirSync(project, { recursive: true });
	const { remote } = createRegistry(root);
	const h = harness(project);
	h.setInput(async (title) => (title === "Registry Git remote" ? remote : "main"));
	await act(project, { action: "configure" }, h.ctx);
	await act(project, { action: "install", type: "skill", name: "demo" }, h.ctx);
	const svc = service();
	const localSkill = path.join(project, ".pi", "skills", "demo");
	fs.writeFileSync(path.join(localSkill, "image.bin"), Buffer.from([0x00, 0x01, 0x02, 0x03]));
	fs.writeFileSync(path.join(localSkill, "big.txt"), "x".repeat(1_000_001));

	const first = await svc.diff({ cwd: project, type: "skill", name: "demo" });
	const firstByPath = new Map(first.files.map((file) => [file.path, file]));
	assert.deepEqual(firstByPath.get("skills/demo/image.bin"), {
		path: "skills/demo/image.bin",
		oldText: null,
		newText: null,
		notice: "Project copy is binary",
	});
	assert.equal(firstByPath.get("skills/demo/big.txt")?.notice?.includes("per-file diff limit"), true);

	await act(project, { action: "push", type: "skill", name: "demo" }, h.ctx);
	fs.writeFileSync(path.join(localSkill, "invalid.txt"), Buffer.from([0xff, 0xfe]));
	fs.writeFileSync(path.join(localSkill, "image.bin"), "now text\n");
	fs.writeFileSync(path.join(localSkill, "long.txt"), "line\n".repeat(2_100));
	const next = await svc.diff({ cwd: project, type: "skill", name: "demo" });
	assert.ok(next.files.some((file) =>
		file.path === "skills/demo/image.bin" && file.oldText === null && file.newText === null && file.notice === "Registry copy is binary",
	));
	assert.ok(next.files.some((file) =>
		file.path === "skills/demo/invalid.txt" && file.notice === "Project copy is binary",
	));
	assert.ok(next.files.some((file) =>
		file.path === "skills/demo/long.txt" && file.notice?.includes("line display limit"),
	));
	assert.equal(next.files.some((file) => file.path === "skills/demo/big.txt"), false);
});

test("registry diff rejects symbolic links instead of following them", { timeout: GIT_INTEGRATION_TIMEOUT_MS }, async () => {
	const root = tempRoot();
	isolate(root);
	const project = path.join(root, "project");
	fs.mkdirSync(project, { recursive: true });
	const { remote } = createRegistry(root);
	const h = harness(project);
	h.setInput(async (title) => (title === "Registry Git remote" ? remote : "main"));
	await act(project, { action: "configure" }, h.ctx);
	await act(project, { action: "install", type: "skill", name: "demo" }, h.ctx);
	const secret = path.join(root, "secret.txt");
	fs.writeFileSync(secret, "outside the resource\n");
	fs.symlinkSync(secret, path.join(project, ".pi", "skills", "demo", "leaked.md"));

	await assert.rejects(
		service().diff({ cwd: project, type: "skill", name: "demo" }),
		/Registry diff cannot traverse symbolic links: skills\/demo\/leaked\.md/,
	);
	assert.equal(fs.readFileSync(secret, "utf8"), "outside the resource\n");
});
