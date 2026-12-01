import assert from "node:assert/strict";
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { expandSkillCommands, leadingSkillCommands } from "../src/acp/skill-commands.js";

test("leaves a single skill command to Pi's native expansion", () => {
	assert.equal(leadingSkillCommands("/skill:a do it"), null);
	assert.deepEqual(leadingSkillCommands("/skill:a /skill:b do it"), { names: ["a", "b"], args: "do it" });
});

test("expands several leading skill commands in Pi's block format", async () => {
	const dir = await mkdtemp(join(tmpdir(), "skill-commands-"));
	const a = join(dir, "a.md");
	const b = join(dir, "b.md");
	await writeFile(a, "---\nname: a\n---\nBody A\n");
	await writeFile(b, "Body B\n");
	const commands = [
		{ name: "skill:a", source: "skill", sourceInfo: { path: a, baseDir: dir } },
		{ name: "skill:b", source: "skill", sourceInfo: { path: b, baseDir: dir } },
	];
	assert.equal(await expandSkillCommands("/skill:a /skill:b Go", commands),
		`<skill name="a" location="${a}">\nReferences are relative to ${dir}.\n\nBody A\n</skill>\n\n`
		+ `<skill name="b" location="${b}">\nReferences are relative to ${dir}.\n\nBody B\n</skill>\n\nGo`);
	await assert.rejects(expandSkillCommands("/skill:a /skill:missing", commands), /missing/);
});
