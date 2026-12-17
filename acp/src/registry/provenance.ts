import { ProjectContext, resourceKey, registryResourceRelativePath } from "./paths.js";
import { LEGACY_PROVENANCE_FILE, LINKS_MANIFEST_VERSION, PROVENANCE_VERSION, REGISTRY_SCHEMA_URL, LinkEntry, LinkTransaction, ProjectArtifact, Provenance, RegistryRuntime, ResourceEntry, ResourceType } from "./model.js";
import { promises as fs } from "node:fs";
import { provenancePath } from "./config.js";
import { RegistryContext } from "./context.js";
import { dirname, join } from "node:path";
import { randomUUID } from "node:crypto";
import { applyEdits, modify, parse, type ParseError } from "jsonc-parser";
import { acpFileLogger } from "../logging.js";
import { withPathLock } from "./library/lock.js";

async function readDocument(project: ProjectContext): Promise<{ source: string; path: string; provenance: Provenance }> {
	const canonical = provenancePath(project);
	for (const path of [canonical, join(dirname(canonical), LEGACY_PROVENANCE_FILE)]) {
		let source: string;
		try {
			source = await fs.readFile(path, "utf8");
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code === "ENOENT") continue;
			throw error;
		}
		const errors: ParseError[] = [];
		const parsed: unknown = parse(source, errors, { allowTrailingComma: true });
		const version = isRecord(parsed) ? parsed.version : undefined;
		if (errors.length || !isRecord(parsed) || (version !== PROVENANCE_VERSION && version !== LINKS_MANIFEST_VERSION)
			|| !isRecord(parsed.resources)
			|| (parsed.projectResources !== undefined && !isRecord(parsed.projectResources))
			|| !validLinks(version, parsed.links, parsed.pending)) {
			throw new Error(`Invalid Registry provenance in ${path}; fix it before syncing.`);
		}
		return { source, path, provenance: {
			version: version as Provenance["version"],
			resources: parsed.resources as Provenance["resources"],
			projectResources: (parsed.projectResources ?? {}) as Provenance["projectResources"],
			links: (parsed.links ?? {}) as Provenance["links"],
			...(parsed.pending === undefined ? {} : { pending: parsed.pending as LinkTransaction }),
		} };
	}
	return { source: "{}\n", path: canonical, provenance: emptyProvenance() };
}

function emptyProvenance(): Provenance {
	return { version: PROVENANCE_VERSION, resources: {}, projectResources: {}, links: {} };
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

function validLinkEntry(key: string, value: unknown): value is LinkEntry {
	if (!entryShape(value) || key !== resourceKey(value.type, value.name)
		|| (value.scope === "global" && value.projectKey !== undefined)
		|| (value.type !== "agent" && value.companion)) return false;
	try {
		return value.target === registryResourceRelativePath(value.type, value.name, {
			publicationScope: value.scope, ...(value.projectKey === undefined ? {} : { projectKey: value.projectKey }),
		});
	} catch { return false; }
}

function entryShape(value: unknown): value is LinkEntry {
	return isRecord(value) && (value.type === "skill" || value.type === "agent") && typeof value.name === "string"
		&& (value.scope === "global" || value.scope === "project") && typeof value.target === "string"
		&& (value.projectKey === undefined || typeof value.projectKey === "string")
		&& (value.companion === undefined || typeof value.companion === "boolean");
}

/** Version 1 never carries links; version 2 always carries a well-formed links record. */
function validLinks(version: unknown, links: unknown, pending: unknown): boolean {
	if (version === PROVENANCE_VERSION) return links === undefined && pending === undefined;
	if (!isRecord(links) || !Object.entries(links).every(([key, entry]) => validLinkEntry(key, entry))) return false;
	return pending === undefined || validPending(pending);
}

function validPending(pending: unknown): boolean {
	// The id names staging paths, so it must stay a plain path segment.
	if (!isRecord(pending) || typeof pending.id !== "string" || !/^[A-Za-z0-9-]+$/.test(pending.id)) return false;
	if (pending.op === "relink") {
		return Array.isArray(pending.moves) && pending.moves.every((move) => isRecord(move) && typeof move.key === "string"
			&& validLinkEntry(move.key, move.from) && validLinkEntry(move.key, move.to));
	}
	return (pending.op === "link" || pending.op === "unlink") && typeof pending.key === "string" && validLinkEntry(pending.key, pending.entry)
		&& (pending.staged === undefined || typeof pending.staged === "boolean");
}

/** Version 2 exactly when the manifest records links or an unfinished link transaction. */
function manifestVersion(provenance: Pick<Provenance, "links" | "pending">): Provenance["version"] {
	return Object.keys(provenance.links).length > 0 || provenance.pending ? LINKS_MANIFEST_VERSION : PROVENANCE_VERSION;
}

export async function readProvenance(project: ProjectContext): Promise<Provenance> {
	const provenance = (await readDocument(project)).provenance;
	// Retired project state is ignored even in pre-existing provenance.
	delete (provenance.projectResources as Record<string, unknown>).todo;
	return provenance;
}

/**
 * Caller holds the Registry operation lock. Writes synchronization provenance
 * only: links and the link journal on disk are preserved (only the link
 * transaction under the project manifest lock changes them).
 */
export function writeProvenance(ctx: RegistryContext, provenance: Provenance): Promise<void> {
	return withProjectManifestLock(ctx, () => writeManifest(ctx, provenance, false));
}

/**
 * Level-2 lock (after the library lock) over `.pi/registry.jsonc` and its links:
 * `.pi/registry.jsonc.lock`. Not re-entrant.
 */
export function withProjectManifestLock<T>(project: ProjectContext, task: () => Promise<T>): Promise<T> {
	return withPathLock(provenancePath(project), task);
}

/** Link transaction writer: the caller holds the project manifest lock. */
export function writeLinkManifest(ctx: RegistryContext, provenance: Provenance): Promise<void> {
	return writeManifest(ctx, provenance, true);
}

/** Publish complete JSONC before removing legacy state. */
async function writeManifest(ctx: RegistryContext, provenance: Provenance, withLinks: boolean): Promise<void> {
	const filePath = provenancePath(ctx);
	const document = await readDocument(ctx);
	let source = document.source;
	const formattingOptions = { insertSpaces: true, tabSize: 2, eol: "\n" };
	const set = (path: string[], value: unknown): void => {
		source = applyEdits(source, modify(source, path, value, { formattingOptions }));
	};
	const linkState = withLinks ? provenance : document.provenance;
	if (parse(source).$schema === undefined) set(["$schema"], REGISTRY_SCHEMA_URL);
	const version = manifestVersion(linkState);
	set(["version"], version);
	if (withLinks) {
		set(["links"], version === LINKS_MANIFEST_VERSION ? linkState.links : undefined);
		set(["pending"], linkState.pending);
	}
	for (const field of ["resources", "projectResources"] as const) {
		const before: Readonly<Record<string, unknown>> = document.provenance[field];
		const after: Readonly<Record<string, unknown>> = provenance[field];
		if (parse(source)[field] === undefined) set([field], {});
		for (const key of new Set([...Object.keys(before), ...Object.keys(after)])) {
			if (field === "projectResources" && key === "todo") {
				set([field, key], undefined);
				continue;
			}
			if (JSON.stringify(before[key]) !== JSON.stringify(after[key])) {
				set([field, key], after[key]);
			}
		}
	}
	await fs.mkdir(dirname(filePath), { recursive: true });
	const temporary = join(dirname(filePath), `.registry.jsonc.${randomUUID()}.tmp`);
	try {
		await fs.writeFile(temporary, source.endsWith("\n") ? source : `${source}\n`, { encoding: "utf8", flag: "wx", mode: 0o600 });
		if (document.path !== filePath) {
			// Never overwrite a canonical file created while reading the legacy document.
			await fs.link(temporary, filePath);
			try {
				if (await fs.readFile(document.path, "utf8") === document.source) await fs.unlink(document.path);
			} catch (error) {
				if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
					// Canonical state is committed; a legacy backup must not turn success into failure.
					try {
						await acpFileLogger.log("warn", "registry:legacy-cleanup-failed", { code: (error as NodeJS.ErrnoException).code });
					} catch { /* Diagnostics never change the committed operation. */ }
				}
			}
		} else {
			await fs.rename(temporary, filePath);
		}
	} finally {
		await fs.rm(temporary, { force: true });
	}
}

export async function recordProvenance(
	ctx: RegistryContext,
	runtime: RegistryRuntime,
	type: ResourceType,
	name: string,
	revision: string,
	hash: string,
): Promise<void> {
	const provenance = await readProvenance(ctx);
	provenance.resources[resourceKey(type, name)] = {
		type,
		name,
		remote: runtime.remote,
		branch: runtime.branch,
		revision,
		hash,
		publicationScope: runtime.publicationScope ?? "global",
		...(runtime.publicationScope === "project" && runtime.projectKey ? { projectKey: runtime.projectKey } : {}),
	};
	await writeProvenance(ctx, provenance);
}

export async function clearResourceProvenance(ctx: RegistryContext, type: ResourceType, name: string): Promise<void> {
	const provenance = await readProvenance(ctx);
	const key = resourceKey(type, name);
	if (!(key in provenance.resources)) return;
	delete provenance.resources[key];
	await writeProvenance(ctx, provenance);
}

export async function clearResourceProvenanceEntries(ctx: RegistryContext, entries: ResourceEntry[]): Promise<void> {
	const provenance = await readProvenance(ctx);
	let changed = false;
	for (const entry of entries) {
		const key = resourceKey(entry.type, entry.name);
		if (!(key in provenance.resources)) continue;
		delete provenance.resources[key];
		changed = true;
	}
	if (changed) await writeProvenance(ctx, provenance);
}

export async function clearProjectProvenanceEntries(ctx: RegistryContext, artifacts: ProjectArtifact[]): Promise<void> {
	if (artifacts.length === 0) return;
	const provenance = await readProvenance(ctx);
	let changed = false;
	for (const artifact of artifacts) {
		if (!(artifact in provenance.projectResources)) continue;
		delete provenance.projectResources[artifact];
		changed = true;
	}
	if (changed) await writeProvenance(ctx, provenance);
}

export async function recordProjectProvenance(
	ctx: RegistryContext,
	runtime: RegistryRuntime,
	projectKey: string,
	artifact: ProjectArtifact,
	revision: string,
	hash: string,
): Promise<void> {
	const provenance = await readProvenance(ctx);
	provenance.projectResources[artifact] = {
		artifact,
		projectKey,
		remote: runtime.remote,
		branch: runtime.branch,
		revision,
		hash,
	};
	await writeProvenance(ctx, provenance);
}
