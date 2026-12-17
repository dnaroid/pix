/**
 * Index of projects that hold library links, so a scope or project-key move
 * can find and repoint every affected project. Entries are only added; a moved
 * or deleted project is skipped when read. The index lock is a leaf: nothing
 * else is locked while holding it.
 */
import { randomUUID } from "node:crypto";
import { promises as fs } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { registryLinkIndexPath } from "./library/location.js";
import { withPathLock } from "./library/lock.js";

const INDEX_VERSION = 1;

export async function readLinkedProjects(libraryDir?: string): Promise<string[]> {
	const path = registryLinkIndexPath(libraryDir);
	let source: string;
	try { source = await fs.readFile(path, "utf8"); }
	catch (error) {
		if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
		throw error;
	}
	let parsed: { version?: unknown; projects?: unknown } | undefined;
	try { parsed = JSON.parse(source); }
	catch { parsed = undefined; }
	const projects = parsed?.projects;
	if (parsed?.version !== INDEX_VERSION || !Array.isArray(projects) || !projects.every((project) => typeof project === "string")) {
		throw new Error(`Invalid Registry link index ${path}; fix or remove it.`);
	}
	return projects;
}

/** Record a project before its first link is created. */
export function registerLinkedProject(cwd: string, libraryDir?: string): Promise<void> {
	const path = registryLinkIndexPath(libraryDir);
	const project = resolve(cwd);
	return withPathLock(path, async () => {
		const projects = await readLinkedProjects(libraryDir);
		if (projects.includes(project)) return;
		const temporary = join(dirname(path), `.projects.${randomUUID()}.tmp`);
		const body = `${JSON.stringify({ version: INDEX_VERSION, projects: [...projects, project].sort() }, null, 2)}\n`;
		try {
			await fs.writeFile(temporary, body, { encoding: "utf8", flag: "wx", mode: 0o600 });
			await fs.rename(temporary, path);
		} finally { await fs.rm(temporary, { force: true }); }
	});
}
