import * as fs from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { parse, type ParseError } from "jsonc-parser";

const safe = (value: unknown): value is string => typeof value === "string" && /^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(value) && !value.includes("..");

function plainTree(dir: string): boolean {
	return fs.readdirSync(dir, { withFileTypes: true }).every(item =>
		item.isDirectory() ? plainTree(join(dir, item.name)) : item.isFile());
}

/** Only return canonical paths. Never open a definition through a project symlink. */
export function projectDefinitionPaths(dir: string): string[] {
	const pi = dirname(dir);
	if (!fs.lstatSync(pi).isDirectory() || !fs.lstatSync(dir).isDirectory()) return [];
	const manifest = ["registry.jsonc", "registry.json"].map(name => join(pi, name))
		.find(file => fs.lstatSync(file, { throwIfNoEntry: false }));
	const managed = new Map<string, string>();
	if (manifest && fs.lstatSync(manifest).isFile()) {
		const errors: ParseError[] = [];
		const data = parse(fs.readFileSync(manifest, "utf8"), errors, { allowTrailingComma: true });
		if (!errors.length && data?.version === 2) {
			for (const [key, link] of Object.entries(data.links ?? {})) {
				if (!key.startsWith("agent:")) continue;
				const name = key.slice(6);
				if (!safe(name)) continue;
				managed.set(`${name}.md`, data.pending ? "" : verifiedAgent(dir, name, link));
			}
		}
	}
	return fs.readdirSync(dir, { withFileTypes: true })
		.filter(item => item.name.endsWith(".md") && !item.name.startsWith("."))
		.sort((a, b) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0)
		.map(item => managed.get(item.name) ?? (item.isFile() ? join(dir, item.name) : ""))
		.filter(Boolean);
}

function verifiedAgent(dir: string, name: string, link: unknown): string {
	if (!link || typeof link !== "object") return "";
	const { type, name: declared, scope, projectKey, target, companion } = link as Record<string, unknown>;
	if (type !== "agent" || declared !== name || (companion !== undefined && typeof companion !== "boolean")) return "";
	const parts = scope === "global" && projectKey === undefined ? ["agents"]
		: scope === "project" && safe(projectKey) ? ["projects", projectKey, "agents"] : undefined;
	if (!parts || target !== [...parts, `${name}.md`].join("/")) return "";
	try {
		let base = join(process.env.HOME?.trim() || homedir(), ".pi");
		for (const part of ["registry", ...parts]) {
			base = join(base, part);
			if (!fs.lstatSync(base).isDirectory()) return "";
		}
		const file = join(base, `${name}.md`);
		if (!fs.lstatSync(file).isFile() || fs.readlinkSync(join(dir, `${name}.md`)) !== file) return "";
		const local = join(dir, name);
		const folder = join(base, name);
		if (companion) {
			if (fs.readlinkSync(local) !== folder || !fs.lstatSync(folder).isDirectory() || !plainTree(folder)) return "";
		} else if (fs.lstatSync(local, { throwIfNoEntry: false })) return "";
		return file;
	} catch { return ""; } // Missing or replaced during discovery: never fall back to the project path.
}
