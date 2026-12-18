import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import * as fs from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { promisify } from "node:util";
import { restoreJournalPath } from "../src/registry/library/restore-journal.js";
import { act, fixture, git, isLink, library, TIMEOUT_MS, writeSkill } from "./helpers/registry-link-fixture.js";

const names = ["first", "second"];
const items = names.map(name => ({ name, action: "publish", scope: "project", projectKey: "alpha", type: "skill" }));

// Kill the actual lock owner between Git commands. Neither catch nor finally
// runs in this process. No timers or polling to hit the intended boundary.
async function interrupt(cwd: string, generation: string, phase: string) {
	const script = `
		import { registryExecutor } from "./src/registry/executor.ts";
		import { DesktopRegistryService } from "./src/registry/service.ts";
		import { headlessRegistryContext } from "./src/registry/context.ts";
		const phase = process.argv[1];
		const request = JSON.parse(process.argv[2]);
		const ctx = headlessRegistryContext(request.cwd);
		ctx.hasUI = true;
		ctx.ui.confirm = async () => true;
		const service = new DesktopRegistryService({
			async exec(command, args, options) {
				if (phase === "adopt" && args[0] === "push") process.kill(process.pid, "SIGKILL");
				const result = await registryExecutor.exec(command, args, options);
				if (!result.code && (args[0] === phase || (phase === "add" && args[1] === "add"))) {
					process.kill(process.pid, "SIGKILL");
				}
				return result;
			}
		});
		throw new Error(JSON.stringify(await service.action(request, ctx)));
	`;
	const request = { cwd, action: "batch", generation, items };
	await assert.rejects(promisify(execFile)(process.execPath, [
		"--import", "tsx", "--input-type=module", "-e", script, phase, JSON.stringify(request),
	], { cwd: new URL("../", import.meta.url), timeout: TIMEOUT_MS / 2 }), { signal: "SIGKILL" });
}

for (const phase of ["add", "restore", "commit", "adopt"]) {
	test("batch publish recovers after SIGKILL after " + phase, { timeout: TIMEOUT_MS, skip: process.platform === "win32" }, async () => {
		const { project: cwd, remote } = await fixture();
		const dirs = names.map(name => writeSkill(cwd, name, "original " + name));
		const start = await act(cwd, { action: "refresh" });
		const local = (...args: string[]) => git(library(), args);
		const head = () => local("rev-parse", "HEAD");
		const backup = () => git(remote, ["rev-parse", "main"]);
		const base = head();
		const committed = phase === "commit" || phase === "adopt";
		const journal = restoreJournalPath(library());
		const foreign = library(".git", "pi-registry-publish-ABCDEF");
		fs.mkdirSync(foreign);
		const scratch = () => fs.readdirSync(library(".git")).filter(name => name.startsWith("pi-registry-publish-"));
		await interrupt(cwd, start.generation!, phase);
		assert.equal(scratch().length, 2);
		assert.equal(backup(), base);
		assert.equal(head() !== base, committed);
		assert.equal(fs.existsSync(journal), phase !== "adopt");
		assert.equal(dirs.every(isLink), phase === "adopt");
		// Expire the dead owner's heartbeat without sleeping for two minutes.
		fs.utimesSync(library() + ".lock", 1, 1);
		const reopened = await act(cwd, { action: "refresh" });
		assert.ifError(reopened.error);
		assert.deepEqual(scratch(), ["pi-registry-publish-ABCDEF"]);
		assert.equal(fs.existsSync(journal), false);
		assert.equal(local("status", "--porcelain"), "");
		assert.equal(local("rev-list", "--count", base + "..HEAD"), committed ? "1" : "0");
		assert.equal(backup(), head());
		for (const [i, name] of names.entries()) {
			const source = join(dirs[i]!, "SKILL.md");
			assert.equal(isLink(dirs[i]!), phase === "adopt");
			assert.match(fs.readFileSync(source, "utf8"), new RegExp("original " + name));
			const target = "projects/alpha/skills/" + name + "/SKILL.md";
			assert.equal(fs.existsSync(library(target)), committed);
			if (committed) assert.equal(local("show", "HEAD:" + target), fs.readFileSync(source, "utf8").trim());
			const status = reopened.items.find(item => item.name === name)?.status;
			assert.equal(status, phase === "adopt" ? "up-to-date" : committed ? "untracked-local" : "local-only");
		}
	});
}
