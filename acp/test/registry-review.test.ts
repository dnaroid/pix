import assert from "node:assert/strict";
import * as fs from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { withRegistryLibrary } from "../src/registry/library/lock.js";
import { DesktopRegistryService } from "../src/registry/service.js";
import { ctx, fixture, library, TIMEOUT_MS, writeSkill } from "./helpers/registry-link-fixture.js";

const skill = { type: "skill", name: "demo" } as const;

test("confirmation releases the library and refuses even hidden file changes before uninstall", { timeout: TIMEOUT_MS }, async () => {
	const { project: cwd } = await fixture();
	const context = ctx(cwd);
	const dir = writeSkill(cwd, skill.name);
	const extra = join(dir, ".draft");
	if (process.platform !== "win32") {
		const bin = join(dir, "node_modules", ".bin");
		fs.mkdirSync(bin, { recursive: true });
		fs.symlinkSync("missing-target", join(bin, "tool"));
	}
	let prompts = 0;
	context.ui.confirm = async () => {
		prompts++;
		await withRegistryLibrary(async () => fs.writeFileSync(extra, "new work"));
		return true;
	};
	const result = await new DesktopRegistryService().action({ cwd, action: "uninstall", ...skill }, context);
	assert.match(result.error ?? "", /changed during confirmation/);
	assert.equal(prompts, 1);
	assert.equal(fs.readFileSync(extra, "utf8"), "new work");
});

test("a disappeared overwrite conflict cannot turn a declined push into a publish", { timeout: TIMEOUT_MS }, async () => {
	const { project: cwd } = await fixture();
	const context = ctx(cwd);
	const dir = writeSkill(cwd, skill.name);
	context.ui.confirm = async () => {
		fs.copyFileSync(library("skills", "demo", "SKILL.md"), join(dir, "SKILL.md"));
		return false;
	};
	const result = await new DesktopRegistryService().action({ cwd, action: "push", ...skill }, context);
	assert.match(result.error ?? "", /changed during confirmation/);
	assert.ok(fs.lstatSync(dir).isDirectory());
	assert.ok(!fs.existsSync(join(cwd, ".pi", "registry.jsonc")));
});

test("dispose settles an unanswered confirmation even if the UI ignores cancellation", { timeout: TIMEOUT_MS }, async () => {
	const { project: cwd } = await fixture();
	const context = ctx(cwd);
	const dir = writeSkill(cwd, skill.name);
	const service = new DesktopRegistryService();
	let opened!: () => void;
	const ready = new Promise<void>(resolve => { opened = resolve; });
	let dialogSignal: AbortSignal | undefined;
	context.ui.confirm = (_, __, signal) => {
		dialogSignal = signal;
		opened();
		return new Promise(() => {});
	};
	const action = service.action({ cwd, action: "uninstall", ...skill }, context);
	await ready;
	await Promise.all([assert.rejects(action, /shutting down/), service.dispose()]);
	assert.ok(dialogSignal?.aborted);
	assert.ok(fs.existsSync(dir));
});
