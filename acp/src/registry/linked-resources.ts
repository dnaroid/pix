/**
 * Project-link scan mode. `scanProject`/`scanRegistry` stay canonical: they
 * skip symlinks and hashing refuses them. Here a symlink counts only when the
 * manifest records it and the managed-link validator accepts it; the entry then
 * points at the verified library target, so status hashes library bytes and a
 * linked resource converges with its publication. A link replaced by a regular
 * copy (editor atomic save) is reported as that copy with `linkState:
 * "replaced"`; any other link state has no readable local entry.
 */
import { join } from "node:path";
import { headlessRegistryContext } from "./context.js";
import { registryLibraryDir } from "./library/location.js";
import { inspectLink, linkPaths } from "./links.js";
import { SKILL_FILE, type LinkEntry, type LinkPathState, type ResourceEntry, type ResourceType } from "./model.js";
import { projectCwd, resourceKey, type ProjectContext } from "./paths.js";
import { readProvenance } from "./provenance.js";
import { readDescription, scanProject, validAgentDefinition } from "./resource-files.js";
import { readResourceTagsFile } from "./metadata.js";

export type ProjectResourceScan = {
	entries: ResourceEntry[];
	/** Recorded links with no usable local entry (missing, broken, foreign, unsafe parent). */
	linkIssues: Map<string, { link: LinkEntry; state: LinkPathState }>;
};

/**
 * Canonical library file behind a project link, for edits that must not go
 * through the symlink (tags, agent model state). `undefined`: not linked.
 * A recorded link that fails validation is refused, never followed.
 */
export async function verifiedLinkTarget(cwd: string, type: ResourceType, name: string, libraryDir = registryLibraryDir()): Promise<string | undefined> {
	const link = (await readProvenance(cwd)).links[resourceKey(type, name)];
	if (!link) return undefined;
	const ctx = headlessRegistryContext(cwd);
	const state = await inspectLink(ctx, link, libraryDir);
	if (state !== "ok") throw new Error(`${type} "${name}" is linked to the library, but its link is ${state}. Resolve the link first.`);
	return linkPaths(ctx, link, libraryDir)[0]!.target;
}

export async function scanProjectResources(project: ProjectContext, libraryDir = registryLibraryDir()): Promise<ProjectResourceScan> {
	const cwd = projectCwd(project);
	const [entries, { links }] = await Promise.all([scanProject(cwd), readProvenance(cwd)]);
	const linkIssues = new Map<string, { link: LinkEntry; state: LinkPathState }>();
	if (!Object.keys(links).length) return { entries, linkIssues };
	const byKey = new Map(entries.map((entry) => [resourceKey(entry.type, entry.name), entry]));
	const ctx = headlessRegistryContext(cwd);
	for (const [key, link] of Object.entries(links)) {
		const state = await inspectLink(ctx, link, libraryDir);
		const local = byKey.get(key);
		if (state === "replaced" && local) {
			byKey.set(key, { ...local, linkState: state });
			continue;
		}
		const target = linkPaths(ctx, link, libraryDir)[0]!.target;
		const file = link.type === "skill" ? join(target, SKILL_FILE) : target;
		if (state === "ok" && (link.type === "skill" || await validAgentDefinition(target, link.name))) {
			byKey.set(key, {
				type: link.type, name: link.name, path: target, linkState: state,
				description: await readDescription(file), tags: await readResourceTagsFile(file),
			});
			continue;
		}
		byKey.delete(key);
		linkIssues.set(key, { link, state: state === "ok" ? "broken" : state });
	}
	return { entries: [...byKey.values()].sort((a, b) => a.type.localeCompare(b.type) || a.name.localeCompare(b.name)), linkIssues };
}
