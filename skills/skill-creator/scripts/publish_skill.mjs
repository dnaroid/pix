#!/usr/bin/env node
/**
 * Publish a project skill to the Pix Registry library and leave a symlink in the project.
 *
 *   node publish_skill.mjs <skill-name> [--project <dir>] [--global]
 *
 * Runs the same Registry action as Pix Desktop's "Save to project registry":
 * copy to the library, commit, push, then replace the project copy with a link
 * recorded in .pi/registry.jsonc. Conflicts are refused, never overwritten.
 * --global lists the skill in the shared library; projects still install it one by one.
 */
import { existsSync, lstatSync, readFileSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { delimiter, dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseArgs } from "node:util";

const SERVICE = join("acp", "dist", "registry", "service.js");
const SCOPE_PROMPT = "Change publication scope";

function fail(message) {
	console.error(`ERROR: ${message}`);
	process.exit(1);
}

/** Pix checkout: PIX_ROOT, the checkout containing this script, or the one behind `pix` on PATH. */
function findService() {
	const roots = [process.env.PIX_ROOT, resolve(dirname(fileURLToPath(import.meta.url)), "../../..")];
	for (const dir of (process.env.PATH ?? "").split(delimiter)) {
		const bin = join(dir, "pix");
		if (dir && existsSync(bin)) roots.push(resolve(dirname(realpathSync(bin)), ".."));
	}
	return roots.filter(Boolean).map((root) => join(root, SERVICE)).find((file) => existsSync(file));
}

const { values, positionals } = parseArgs({
	allowPositionals: true,
	options: { project: { type: "string", default: process.cwd() }, global: { type: "boolean", default: false } },
});
const name = positionals[0];
if (!name || positionals.length > 1) fail("usage: publish_skill.mjs <skill-name> [--project <dir>] [--global]");

const cwd = resolve(values.project);
const skillPath = join(cwd, ".pi", "skills", name);
if (!existsSync(join(skillPath, "SKILL.md"))) fail(`${skillPath}/SKILL.md does not exist.`);

const serviceFile = findService();
if (!serviceFile) fail(`Pix Registry service (${SERVICE}) not found. Set PIX_ROOT to a built Pix checkout, or use Registry → "Save to project registry" in Pix Desktop.`);
const { DesktopRegistryService } = await import(pathToFileURL(serviceFile).href);

const service = new DesktopRegistryService();
const context = {
	cwd,
	hasUI: true,
	ui: {
		// Only the scope move requested by --global is approved; overwrites are refused.
		confirm: async (title) => values.global && title === SCOPE_PROMPT,
		input: async () => undefined,
		editor: async () => undefined,
		notify: (message, type = "info") => console.log(type === "info" ? message : `${type.toUpperCase()}: ${message}`),
	},
};

async function run(action) {
	const snapshot = await service.action({ cwd, action, type: "skill", name }, context);
	if (snapshot.error) throw new Error(snapshot.error);
}

function linkedScope() {
	if (!lstatSync(skillPath).isSymbolicLink()) return undefined;
	return JSON.parse(readFileSync(join(cwd, ".pi", "registry.jsonc"), "utf8")).links?.[`skill:${name}`]?.scope;
}

/** Skills in these user directories load in every project, bypassing per-project installs. */
function alwaysLoadedCopies() {
	return [join(homedir(), ".agents", "skills", name), join(homedir(), ".pi", "agent", "skills", name)]
		.filter((path) => lstatSync(path, { throwIfNoEntry: false }));
}

try {
	await run("push");
	// The Registry action is a toggle, so run it only from Project scope.
	if (values.global && linkedScope() === "project") await run("toggle-scope");
	const scope = linkedScope();
	if (!scope) throw new Error(`${skillPath} is not a managed Registry link; see the messages above.`);
	if (values.global && scope !== "global") throw new Error(`"${name}" is published, but only in Project scope.`);
	for (const path of alwaysLoadedCopies()) console.warn(`WARNING: ${path} loads "${name}" in every project. Ask the user before removing it.`);
	console.log(`OK (${scope}): ${skillPath} -> ${realpathSync(skillPath)}`);
} catch (error) {
	console.error(`ERROR: ${error instanceof Error ? error.message : String(error)}`);
	process.exitCode = 1;
} finally {
	await service.dispose();
}
