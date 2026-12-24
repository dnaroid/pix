import { protectedName } from "./protected-files.js";

export const PROJECT_DIR = ".pi";

export const PROJECT_SKILLS_DIR = "skills";

export const PROJECT_AGENTS_DIR = "agents";

export const REGISTRY_SKILLS_DIR = "skills";

export const REGISTRY_AGENTS_DIR = "agents";

export const REGISTRY_PROJECTS_DIR = "projects";

export const SKILL_FILE = "SKILL.md";

export const PROJECT_TASKS_FILE = "tasks.sqlite";

export const PROJECT_TASK_ATTACHMENTS_DIR = "task-attachments";

export const PROJECT_PLANS_DIR = "plans";

export const PROJECT_WORKSPACE_FILE = "workspace.jsonc";

export const REGISTRY_TASK_ATTACHMENT_SCHEME = "pix-task-attachment:";

export const PROVENANCE_FILE = "registry.jsonc";

export const LEGACY_PROVENANCE_FILE = "registry.json";

export const REGISTRY_SCHEMA_URL = "https://unpkg.com/pi-ui-extend/schemas/registry.json";

export const PROVENANCE_VERSION = 1;

/** Manifest version used exactly when `.pi/registry.jsonc` records library links. */
export const LINKS_MANIFEST_VERSION = 2;

export const DESC_MAX = 90;

export const SAFE_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

export const SAFE_BRANCH = /^[A-Za-z0-9][A-Za-z0-9._/-]*$/;

export const SKIP_NAMES = new Set([".DS_Store"]);

/** Registry payloads contain authored project content, never generated scratch.
 * Keep this identical to Desktop's native Registry indicator filter.
 * A skill/agent package itself is canonical; only its non-service entries count.
 */
const SERVICE_DIRECTORIES = new Set(["node_modules", "__pycache__", "artifacts", "cache", "tmp", "temp", "coverage", "build", "dist", "out", "target", "venv"]);
const SERVICE_FILENAMES = new Set(["thumbs.db", "desktop.ini"]);

export function canonicalChild(parent: string, name: string, plans = false): boolean {
	return canonicalRegistryEntryName(name) || (!plans && parent.toLowerCase() === "vendor" && /^(build|dist)$/i.test(name));
}

export function canonicalLibraryPath(path: string): boolean {
	const parts = path.split(/[\\/]/);
	const plans = parts[0] === REGISTRY_PROJECTS_DIR && parts[2] === PROJECT_PLANS_DIR;
	return parts.every((name, i) => canonicalChild(parts[i - 1] ?? "", name, plans));
}

export function canonicalRegistryEntryName(name: string): boolean {
	return Boolean(name) && !protectedName(name)
		&& !name.startsWith(".")
		&& !name.endsWith("~")
		&& !/\.(?:tmp|temp|bak|backup|lock|swp|swo|orig|log|pid|pyc|pyo)$/i.test(name)
		&& !/-(?:wal|shm|journal)$/i.test(name)
		&& !SERVICE_FILENAMES.has(name.toLowerCase())
		&& !SERVICE_DIRECTORIES.has(name.toLowerCase());
}

/** Plans are the Markdown documents exposed in the Desktop plan manager. */
export function canonicalPlanFileName(name: string): boolean {
	return canonicalRegistryEntryName(name) && name.toLowerCase().endsWith(".md");
}

export type ResourceType = "skill" | "agent";
export type PublicationScope = "global" | "project";

export type ResourceScope = ResourceType | "all";

export type ProjectArtifact = "tasks" | "plans" | "workspace";

export type ProjectScope = ProjectArtifact | "project";

export type RegistryAction = "install" | "push" | "pull" | "remove" | "uninstall" | "status" | "update" | "configure" | "remote" | "project-key" | "make-local" | "tags";

export type LinkPathState =
	| "ok"
	/** Nothing at the project path. */
	| "missing"
	/** Exact link, but the library target is absent or of the wrong kind. */
	| "broken"
	/** A symlink to anything other than the expected target. */
	| "foreign"
	/** A regular file/directory, e.g. after an editor's atomic save. */
	| "replaced"
	/** `.pi`, `.pi/skills` or `.pi/agents` is itself a symlink. */
	| "unsafe-parent";

export type ResourceEntry = {
	type: ResourceType;
	name: string;
	path: string;
	description: string;
	tags: string[];
	publicationScope?: PublicationScope;
	projectKey?: string;
	/**
	 * Project entries recorded as library links. `ok`: `path` is the verified
	 * canonical library target; `replaced`: `path` is the project copy that
	 * replaced the link; any other state has no readable `path`.
	 */
	linkState?: LinkPathState;
};

export type ProvenanceEntry = {
	type: ResourceType;
	name: string;
	remote: string;
	branch: string;
	revision: string;
	hash: string;
	publicationScope?: PublicationScope;
	projectKey?: string;
};

/**
 * A project symlink into the Registry library. `target` is library-relative and
 * must equal the path derived from scope, project key and name.
 */
export type LinkEntry = {
	type: ResourceType;
	name: string;
	scope: PublicationScope;
	projectKey?: string;
	target: string;
	/** Agent companion directory linked by its own symlink. */
	companion?: boolean;
};

/** One link moved to a new library target by a scope or project-key change. */
export type LinkMove = { key: string; from: LinkEntry; to: LinkEntry };

/**
 * Recovery journal of an unfinished link transaction, stored in the manifest
 * itself. `staged`: project copies sit in `.registry-<id>/` beside the link —
 * the adopted copy (link; restored on rollback, discarded on completion) or
 * the materialized copy (unlink; moved into place).
 */
export type LinkTransaction =
	| { id: string; op: "link" | "unlink"; key: string; entry: LinkEntry; staged?: boolean }
	| { id: string; op: "relink"; moves: LinkMove[] };

/** Manifest `.pi/registry.jsonc`; version 2 exactly when it records links or a pending transaction. */
export type Provenance = {
	version: 1 | 2;
	resources: Record<string, ProvenanceEntry>;
	projectResources: Partial<Record<ProjectArtifact, ProjectProvenanceEntry>>;
	links: Record<string, LinkEntry>;
	pending?: LinkTransaction;
};

export type ProjectProvenanceEntry = {
	artifact: ProjectArtifact;
	projectKey: string;
	remote: string;
	branch: string;
	revision: string;
	hash: string;
};

export type RegistryStatusKind =
	| "up-to-date"
	| "update-available"
	| "local-changes"
	| "diverged"
	| "not-installed"
	| "local-only"
	| "untracked-local"
	| "missing-local"
	| "removed-remote"
	| "registry-changed";

export type RegistryStatus = {
	linkState?: LinkPathState;
	type: ResourceType;
	name: string;
	kind: RegistryStatusKind;
	local?: ResourceEntry | undefined;
	remote?: ResourceEntry | undefined;
	provenance?: ProvenanceEntry;
	remoteRevision?: string | undefined;
};

export type RegistryRuntime = {
	remote: string;
	branch: string;
	libraryDir: string;
	projectKey?: string;
	publicationScope?: PublicationScope;
};

export type ProjectArtifactStatus = {
	artifact: ProjectArtifact;
	kind: RegistryStatusKind;
	localExists: boolean;
	remoteExists: boolean;
	provenance?: ProjectProvenanceEntry;
	remoteRevision?: string | undefined;
};

export type ProjectStatusBundle = {
	projectKey?: string;
	statuses: ProjectArtifactStatus[];
	issue?: string;
};

export type RegistryUiAction = "install" | "update" | "push" | "pull" | "uninstall" | "remove" | "make-local" | "tags" | "toggle-scope" | "merge" | "mark-merged";

export interface RegistryUiItem {
	agentModel?: { original: string; override?: string; parentAware: boolean };
	readonly id: string;
	readonly type: ResourceType | "project";
	readonly name: string;
	readonly artifact?: ProjectArtifact;
	readonly status: RegistryStatusKind;
	readonly statusLabel: string;
	readonly icon: string;
	readonly description?: string | undefined;
	readonly tags?: readonly string[];
	readonly local: boolean;
	readonly remote: boolean;
	readonly publicationScope?: PublicationScope;
	/** Absolute definition file (SKILL.md or agent Markdown) the project uses. */
	readonly path?: string;
	/** Absolute definition file in the library, or the project copy when unpublished. */
	readonly originalPath?: string;
	readonly actions: readonly RegistryUiAction[];
}

export interface RegistryHistory {
	id: string;
	generation: string;
	path: string;
	entries: { revision: string; date: string; subject: string }[];
	preview?: { revision: string; diff: string };
}

export interface RegistryUiSnapshot {
	readonly generation?: string;
	readonly batch?: import("../acp/registry-batch-contract.js").BatchResult[];
	readonly linksEnabled?: boolean;
	readonly history?: RegistryHistory;
	readonly librarySync?: string;
	readonly version: 1;
	readonly configured: boolean;
	readonly remote?: string;
	readonly branch: string;
	readonly projectKey?: string;
	readonly projectIssue?: string;
	readonly items: readonly RegistryUiItem[];
	readonly checkedAt: string;
	readonly error?: string;
}
