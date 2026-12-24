import type { SessionStateNotification } from "./session-state";
import { fuzzySearch } from "./fuzzy";
import type { AvailableCommand } from "@agentclientprotocol/sdk";

export const REGISTRY_STATE_CHANNEL = "pi-tools-suite:resource-registry:state";

export type RegistryResourceType = "skill" | "agent" | "project";
export type RegistryCatalogSection = "installed" | "available";
export type RegistryProjectArtifact = "tasks" | "plans" | "workspace";
export type RegistryPublicationScope = "global" | "project";
export type RegistryStatus =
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

export type RegistryItemAction = "install" | "update" | "push" | "pull" | "uninstall" | "remove" | "make-local" | "tags" | "toggle-scope" | "merge" | "mark-merged";

/** Read-only access to a definition file: in-app Preview or selection in Finder. */
export type RegistryFileAction = "view" | "reveal";

export interface RegistryItem {
  readonly agentModel?: { readonly original: string; readonly override?: string; readonly parentAware: boolean };
  readonly id: string;
  readonly type: RegistryResourceType;
  readonly name: string;
  readonly artifact?: RegistryProjectArtifact;
  readonly status: RegistryStatus;
  readonly statusLabel: string;
  readonly icon: string;
  readonly description?: string;
  readonly tags?: readonly string[];
  readonly local: boolean;
  readonly inContext?: boolean;
  /** Global user skill: available in every project without a project copy. */
  readonly alwaysLoaded?: boolean;
  readonly remote: boolean;
  readonly publicationScope?: RegistryPublicationScope;
  /** Absolute definition file (SKILL.md or agent Markdown) in use here. */
  readonly path?: string;
  /** Absolute definition file in the library, or `path` when unpublished. */
  readonly originalPath?: string;
  readonly actions: RegistryItemAction[];
}

export interface RegistryHistory {
  id: string;
  generation: string;
  path: string;
  entries: { revision: string; date: string; subject: string }[];
  preview?: { revision: string; diff: string };
}

export type RegistryBatchItem = import("../../../acp/src/acp/registry-batch-contract").BatchItem;

export interface RegistrySnapshot {
  generation?: string;
  linksEnabled?: boolean;
  batch?: { id: string; error?: string }[];
  readonly history?: RegistryHistory;
  readonly librarySync?: string;
  readonly version: 1;
  readonly configured: boolean;
  readonly remote?: string;
  readonly branch: string;
  readonly projectKey?: string;
  readonly projectIssue?: string;
  readonly items: RegistryItem[];
  readonly checkedAt: string;
  readonly error?: string;
}

export interface RegistryDiffFile {
  readonly path: string;
  readonly oldText: string | null;
  readonly newText: string | null;
  readonly notice?: string;
  /** Merge preview only: both sides changed the file and it needs manual resolution. */
  readonly conflict?: boolean;
}

export interface RegistryDiff {
  readonly files: readonly RegistryDiffFile[];
}

/**
 * Diverged-copy review step: `merge` previews the three-way merge result,
 * `mark-merged` shows Registry → Local before adopting the registry baseline.
 */
export type RegistryDiffIntent = "merge" | "mark-merged";

export type RegistryDiffTarget = {
  readonly type: RegistryResourceType;
  readonly name: string;
  /** Project artifact for `type: "project"` targets. */
  readonly artifact?: RegistryProjectArtifact;
  readonly intent?: RegistryDiffIntent;
};

export type RegistryDiffState =
  | { readonly phase: "loading"; readonly target: RegistryDiffTarget }
  | { readonly phase: "ready"; readonly target: RegistryDiffTarget; readonly files: readonly RegistryDiffFile[] }
  | { readonly phase: "error"; readonly target: RegistryDiffTarget; readonly error: string };

export type RegistryActionRequest =
  | { action: "batch"; generation: string; items: RegistryBatchItem[] }
  | { action: "snapshot" }
  | { action: "history"; type: "skill" | "agent"; name: string; revision?: string; generation?: string }
  | { action: "restore"; type: "skill" | "agent"; name: string; revision: string; generation: string }
  | { readonly action: "set-agent-model"; readonly type: "agent"; readonly name: string; readonly model: string }
  | { readonly action: "reset-agent-model"; readonly type: "agent"; readonly name: string }
  | { readonly action: "refresh" | "configure" | "project-key" | "push-project-resources" | "keep-project-key" | "migrate-project-key" }
  | { readonly action: "pull-resources" | "push-resources" }
  | {
      readonly action: "install" | "install-global" | "update" | "push" | "uninstall" | "remove" | "make-local" | "tags" | "toggle-scope" | "mark-merged";
      readonly type: "skill" | "agent";
      readonly name: string;
    }
  | {
      readonly action: "merge";
      readonly type: "skill" | "agent";
      readonly name: string;
      readonly writeConflictMarkers?: boolean;
    }
  | {
      readonly action: "merge-project" | "mark-merged-project";
      readonly scope: RegistryProjectArtifact;
      readonly writeConflictMarkers?: boolean;
    }
  | {
      readonly action: "push-project" | "pull-project" | "sync-project";
      readonly scope: RegistryProjectArtifact | "project";
    };

const RESOURCE_TYPES = new Set<RegistryResourceType>(["skill", "agent", "project"]);
const PROJECT_ARTIFACTS = new Set<RegistryProjectArtifact>(["tasks", "plans", "workspace"]);
const PUBLICATION_SCOPES = new Set<RegistryPublicationScope>(["global", "project"]);
const STATUSES = new Set<RegistryStatus>([
  "up-to-date",
  "update-available",
  "local-changes",
  "diverged",
  "not-installed",
  "local-only",
  "untracked-local",
  "missing-local",
  "removed-remote",
  "registry-changed",
]);
const ACTIONS = new Set<RegistryItemAction>(["install", "update", "push", "pull", "uninstall", "remove", "make-local", "tags", "toggle-scope", "merge", "mark-merged"]);
const DIFFABLE_STATUSES = new Set<RegistryStatus>([
  "local-changes",
  "update-available",
  "diverged",
  "untracked-local",
  "registry-changed",
]);

export function registrySnapshotFromSessionState(
  notification: SessionStateNotification,
): RegistrySnapshot | undefined {
  if (notification.channel !== REGISTRY_STATE_CHANNEL) return undefined;
  return parseRegistrySnapshot(notification.data);
}

function itemNeedsAttention(item: RegistryItem): boolean {
  return item.status === "update-available"
    || item.status === "missing-local"
    || item.status === "diverged"
    || item.status === "registry-changed";
}

export function registryHasAttention(snapshot: RegistrySnapshot | undefined): boolean {
  if (!snapshot) return false;
  return snapshot.items.some(itemNeedsAttention);
}

/** Count of items in a catalog list (e.g. Installed) whose status needs user attention. */
export function registryAttentionCount(items: readonly RegistryItem[]): number {
  return items.filter(itemNeedsAttention).length;
}

export function registryCatalogSection(item: RegistryItem): RegistryCatalogSection | undefined {
  if (item.type === "project") return undefined;
  if (item.local || item.inContext || item.statusLabel.startsWith("LINK:")) return "installed";
  if (item.remote) return "available";
  return undefined;
}

function isUserSkill(command: AvailableCommand | undefined): boolean {
  return command?._meta?.["pix.skillScope"] === "user";
}

function skillPath(command: AvailableCommand | undefined): string | undefined {
  const path = command?._meta?.["pix.skillPath"];
  return typeof path === "string" && path ? path : undefined;
}

/** Merge all session skills, including those with no Registry-managed copy. */
export function registryItemsWithContext(
  items: readonly RegistryItem[],
  commands: readonly AvailableCommand[],
): RegistryItem[] {
  const skills = new Map<string, AvailableCommand>();
  for (const command of commands) {
    if (command._meta?.["pix.commandSource"] !== "skill") continue;
    const name = command.name.replace(/^\/+/, "").replace(/^skill:/, "");
    if (name && !skills.has(name)) skills.set(name, command);
  }
  const catalog: RegistryItem[] = items.map((item) => {
    const inContext = item.type === "skill" && skills.has(item.name);
    // Without a project copy the session uses its own file, not the publication.
    const sessionPath = inContext && !item.local ? skillPath(skills.get(item.name)) : undefined;
    return {
      ...item,
      inContext,
      ...(sessionPath ? { path: sessionPath, originalPath: item.originalPath ?? sessionPath } : {}),
      ...(inContext && !item.local && !item.statusLabel.startsWith("LINK:") && isUserSkill(skills.get(item.name))
        ? { alwaysLoaded: true } : {}),
      actions: inContext ? item.actions.filter((action) =>
        action !== "install" && (item.local || (action !== "update" && action !== "make-local"))
      ) : item.actions,
    };
  });
  const catalogSkills = new Set(items.filter((item) => item.type === "skill").map((item) => item.name));
  for (const [name, command] of skills) {
    if (catalogSkills.has(name)) continue;
    const path = skillPath(command);
    catalog.push({
      id: `skill:${name}`,
      type: "skill",
      name,
      description: command.description,
      status: "not-installed",
      statusLabel: "IN CONTEXT",
      icon: "✓",
      local: false,
      remote: false,
      inContext: true,
      ...(path ? { path, originalPath: path } : {}),
      ...(isUserSkill(command) ? { alwaysLoaded: true } : {}),
      actions: [],
    });
  }
  return catalog;
}

/** Shared status→color mapping for both project-sync rows and catalog cards. */
export function registryStatusTone(status: RegistryStatus, synced = false): string {
  if (status === "up-to-date" || synced) return "text-tool-success";
  if (status === "update-available" || status === "missing-local") return "text-tool-warning";
  if (status === "diverged" || status === "registry-changed" || status === "removed-remote") return "text-tool-error";
  if (status === "local-changes" || status === "local-only" || status === "untracked-local") return "text-tool-info";
  return "text-muted-foreground";
}

export function registryCatalogItems(
  items: readonly RegistryItem[],
  section: RegistryCatalogSection,
): RegistryItem[] {
  return items.filter((item) => registryCatalogSection(item) === section);
}

export function registryPrimaryAction(item: RegistryItem): RegistryItemAction | undefined {
  return item.actions.find((action) =>
    action !== "uninstall" && action !== "remove" && action !== "tags" && action !== "make-local" && action !== "toggle-scope"
  );
}

/** Published resources default to global visibility when the backend omits the scope. */
export function registryPublicationScope(item: RegistryItem): RegistryPublicationScope {
  return item.publicationScope === "project" ? "project" : "global";
}

/** The visibility toggle always moves the publication to the opposite scope. */
export function registryScopeToggleDestination(item: RegistryItem): RegistryPublicationScope {
  return registryPublicationScope(item) === "project" ? "global" : "project";
}

/** Footer badge text: publication plus its visibility scope for published rows. */
export function registryPublicationBadge(item: RegistryItem): string {
  if (!item.remote) return "Local";
  return registryPublicationScope(item) === "project" ? "Published · Project" : "Published · Global";
}

/**
 * A two-sided Diff needs both a local project copy and a registry copy that
 * differ since the last sync. One-sided or synced resources have nothing to
 * compare, and project-sync artifacts use their own review flow.
 */
export function registryDiffAvailable(item: RegistryItem): boolean {
  if (item.statusLabel.startsWith("LINK:")) return false;
  return item.type !== "project"
    && item.local
    && item.remote
    && DIFFABLE_STATUSES.has(item.status);
}

/** The review target for a diverged-copy action; `undefined` when the item cannot be reviewed. */
export function registryReviewTarget(item: RegistryItem, intent: RegistryDiffIntent): RegistryDiffTarget | undefined {
  if (!item.local || !item.remote || item.status !== "diverged" || !item.actions.includes(intent)) return undefined;
  if (item.type !== "project") return { type: item.type, name: item.name, intent };
  // The tasks database has no file comparison; Mark as merged confirms without a diff.
  if (!item.artifact || item.artifact === "tasks") return undefined;
  return { type: "project", name: item.name, artifact: item.artifact, intent };
}

/** The mutating request a reviewed diverged-copy action finally runs. */
export function registryReviewRequest(target: RegistryDiffTarget, writeConflictMarkers = false): RegistryActionRequest | undefined {
  if (!target.intent) return undefined;
  if (target.type === "project") {
    if (!target.artifact) return undefined;
    return target.intent === "merge"
      ? { action: "merge-project", scope: target.artifact, ...(writeConflictMarkers ? { writeConflictMarkers: true } : {}) }
      : { action: "mark-merged-project", scope: target.artifact };
  }
  return target.intent === "merge"
    ? { action: "merge", type: target.type, name: target.name, ...(writeConflictMarkers ? { writeConflictMarkers: true } : {}) }
    : { action: "mark-merged", type: target.type, name: target.name };
}

export function registryActionLabel(action: RegistryItemAction): string {
  switch (action) {
    case "install": return "Install";
    case "update": return "Update";
    case "push": return "Push";
    case "pull": return "Pull";
    case "uninstall": return "Uninstall local";
    case "remove": return "Remove from registry";
    case "make-local": return "Make local (unpublish)";
    case "tags": return "Edit tags";
    case "toggle-scope": return "Change visibility";
    case "merge": return "Merge…";
    case "mark-merged": return "Mark as merged…";
  }
}

export function registryFriendlyStatusLabel(item: RegistryItem): string {
  if (item.statusLabel.startsWith("LINK:")) {
    if (item.statusLabel === "LINK: OK") return "Installed";
    if (item.statusLabel === "LINK: BROKEN") return "Broken link";
    return "Link conflict";
  }
  if (item.alwaysLoaded) return "Always loaded";
  if (item.inContext && !item.local) return "Loaded";
  switch (item.status) {
    case "up-to-date": return item.type === "project" ? "Synced" : "Installed";
    case "update-available": return "Update available";
    case "local-changes": return "Local changes";
    case "diverged": return "Conflict";
    case "not-installed": return item.type === "project" ? "Remote only" : "Available";
    case "local-only": return "Local only";
    case "untracked-local": return "Needs review";
    case "missing-local": return "Missing locally";
    case "removed-remote": return "Not in registry";
    case "registry-changed": return "Different registry";
  }
}

/** The Installed / Available tab already says this, so catalog cards omit it. */
export function registryStatusImpliedByTab(item: RegistryItem): boolean {
  return ["Installed", "Available"].includes(registryFriendlyStatusLabel(item));
}

export function registryFriendlyStatusDescription(item: RegistryItem): string {
  if (item.statusLabel.startsWith("LINK:")) return item.statusLabel === "LINK: OK"
    ? "Linked to the shared library: edits change it for every linked project. Reload skills with /reload; agents update on next spawn."
    : `${item.statusLabel}. Check the project path. Registry will not overwrite a conflicting link.`;
  if (item.alwaysLoaded) return `Global user skill, available in every project.${item.remote ? "" : " Not managed by Registry."}`;
  if (item.inContext && !item.local) return "Available to the active session; no project installation is needed.";
  switch (item.status) {
    case "up-to-date": return "Installed here and matches the registry.";
    case "update-available": return "Installed here; a newer registry version is available.";
    case "local-changes": return "Installed here; local changes are not in the registry yet.";
    case "diverged": return "Local and registry copies both changed.";
    case "not-installed": return item.type === "project"
      ? "Exists in the registry, but not in this project."
      : "Available in the registry, but not installed in this project.";
    case "local-only": return "Only in this project; pending project-scoped registry sync.";
    case "untracked-local": return "Exists both here and in the registry, but the copies are not linked.";
    case "missing-local": return "Tracked for this project, but the local copy is missing.";
    case "removed-remote": return "Installed here, but its registry copy was removed.";
    case "registry-changed": return "This local copy is linked to a different registry or project key.";
  }
}

export function registryFriendlyActionLabel(item: RegistryItem, action: RegistryItemAction): string {
  if (item.statusLabel === "LINK: OK") {
    if (action === "make-local") return "Make local copy (keep publication)";
    if (action === "uninstall") return "Unlink from project";
  }
  if (item.type !== "project" && action === "push" && !item.remote) return "Save to project registry";
  if (action === "toggle-scope") {
    return registryPublicationScope(item) === "project" ? "Make global" : "Make project";
  }
  if (item.status === "untracked-local" && action === "push") return "Keep local version";
  if (item.status === "untracked-local" && action === "pull") return "Keep registry version";
  if (item.status === "removed-remote" && action === "push") return "Restore in registry";
  if (item.status === "local-only" && action === "push") return "Add to registry";
  if (item.status === "local-changes" && action === "push") return "Sync to registry";
  if (action === "install") return "Install here";
  if (action === "update" || action === "pull") return "Update local";
  if (action === "push") return item.remote ? "Sync to registry" : "Add to registry";
  return registryActionLabel(action);
}

export function compareRegistryItems(left: RegistryItem, right: RegistryItem): number {
  if (left.type === "project" && right.type !== "project") return 1;
  if (right.type === "project" && left.type !== "project") return -1;
  if (left.type !== "project" && right.type !== "project" && left.local !== right.local) {
    return left.local ? -1 : 1;
  }
  const byAttention = registryStatusRank(left.status) - registryStatusRank(right.status);
  if (byAttention !== 0) return byAttention;
  const byType = left.type.localeCompare(right.type);
  return byType !== 0 ? byType : left.name.localeCompare(right.name);
}

export function searchRegistryItems(items: readonly RegistryItem[], query: string): RegistryItem[] {
  const ordered = [...items].sort(compareRegistryItems);
  const matches = !query.trim() ? ordered : fuzzySearch(
    ordered.map((item) => ({
      value: item,
      label: item.name,
      aliases: [...(item.description ? [item.description] : []), ...(item.tags ?? [])],
    })),
    query,
    {
      includeEmptyQuery: false,
      minScorePerCharacter: 14,
    },
  ).map((match) => match.value);

  // Keep the existing status/search order within each resource type.
  return matches.sort((left, right) => Number(right.type === "skill") - Number(left.type === "skill"));
}

function registryStatusRank(status: RegistryStatus): number {
  switch (status) {
    case "diverged": return 0;
    case "registry-changed": return 1;
    case "untracked-local": return 2;
    case "local-changes": return 3;
    case "update-available": return 4;
    case "missing-local": return 5;
    case "removed-remote": return 6;
    case "local-only": return 7;
    case "up-to-date": return 8;
    case "not-installed": return 9;
  }
}

function validHistory(h: unknown): h is RegistryHistory {
  return isRecord(h) && typeof h.id === "string" && typeof h.path === "string"
    && typeof h.generation === "string" && /^[a-f0-9]{64}$/.test(h.generation)
    && Array.isArray(h.entries) && h.entries.every(e => isRecord(e)
      && typeof e.revision === "string" && /^[a-f0-9]{40,64}$/.test(e.revision)
      && typeof e.date === "string" && typeof e.subject === "string")
    && (h.preview === undefined || (isRecord(h.preview) && typeof h.preview.diff === "string"
      && typeof h.preview.revision === "string"));
}

export function parseRegistrySnapshot(value: unknown): RegistrySnapshot | undefined {
  if (!isRecord(value) || value.version !== 1 || typeof value.configured !== "boolean") return undefined;
  if (typeof value.branch !== "string" || !Array.isArray(value.items) || typeof value.checkedAt !== "string") return undefined;
  if (value.remote !== undefined && typeof value.remote !== "string") return undefined;
  if (value.projectKey !== undefined && typeof value.projectKey !== "string") return undefined;
  if (value.projectIssue !== undefined && typeof value.projectIssue !== "string") return undefined;
  if (value.error !== undefined && typeof value.error !== "string") return undefined;

  if (value.history !== undefined && !validHistory(value.history)) return undefined;
  if (value.batch !== undefined && (!Array.isArray(value.batch) || !value.batch.every(r => isRecord(r)
    && typeof r.id === "string" && (r.error === undefined || typeof r.error === "string")))) return undefined;
  const items: RegistryItem[] = [];
  for (const candidate of value.items) {
    const item = parseRegistryItem(candidate);
    if (!item) return undefined;
    items.push(item);
  }
  return {
    version: 1,
    configured: value.configured,
    ...(typeof value.generation === "string" ? { generation: value.generation } : {}),
    ...(typeof value.linksEnabled === "boolean" ? { linksEnabled: value.linksEnabled } : {}),
    ...(Array.isArray(value.batch) ? { batch: value.batch } : {}),
    ...(value.history ? { history: value.history } : {}),
    ...(typeof value.librarySync === "string" ? { librarySync: value.librarySync } : {}),
    ...(typeof value.remote === "string" ? { remote: value.remote } : {}),
    branch: value.branch,
    ...(typeof value.projectKey === "string" ? { projectKey: value.projectKey } : {}),
    ...(typeof value.projectIssue === "string" ? { projectIssue: value.projectIssue } : {}),
    items,
    checkedAt: value.checkedAt,
    ...(typeof value.error === "string" ? { error: value.error } : {}),
  };
}

/** Parse the `pix/registry/diff` payload. `oldText` is the registry copy, `newText` the local one. */
export function parseRegistryDiff(value: unknown): RegistryDiff | undefined {
  if (!isRecord(value) || !Array.isArray(value.files)) return undefined;
  const files: RegistryDiffFile[] = [];
  for (const candidate of value.files) {
    if (!isRecord(candidate)) return undefined;
    if (typeof candidate.path !== "string" || !candidate.path) return undefined;
    if (candidate.oldText !== null && typeof candidate.oldText !== "string") return undefined;
    if (candidate.newText !== null && typeof candidate.newText !== "string") return undefined;
    if (candidate.notice !== undefined && typeof candidate.notice !== "string") return undefined;
    if (candidate.conflict !== undefined && candidate.conflict !== true) return undefined;
    files.push({
      path: candidate.path,
      oldText: candidate.oldText,
      newText: candidate.newText,
      ...(typeof candidate.notice === "string" ? { notice: candidate.notice } : {}),
      ...(candidate.conflict === true ? { conflict: true } : {}),
    });
  }
  return { files };
}

function parseRegistryItem(value: unknown): RegistryItem | undefined {
  if (!isRecord(value)) return undefined;
  if (typeof value.id !== "string" || !value.id) return undefined;
  if (typeof value.type !== "string" || !RESOURCE_TYPES.has(value.type as RegistryResourceType)) return undefined;
  if (typeof value.name !== "string" || !value.name) return undefined;
  if (typeof value.status !== "string" || !STATUSES.has(value.status as RegistryStatus)) return undefined;
  if (typeof value.statusLabel !== "string" || typeof value.icon !== "string") return undefined;
  if (typeof value.local !== "boolean" || typeof value.remote !== "boolean" || !Array.isArray(value.actions)) return undefined;
  if (value.description !== undefined && typeof value.description !== "string") return undefined;
  if (value.agentModel !== undefined && (!isRecord(value.agentModel)
    || value.type !== "agent" || !value.local
    || typeof value.agentModel.original !== "string" || !value.agentModel.original.trim()
    || typeof value.agentModel.parentAware !== "boolean"
    || (value.agentModel.override !== undefined && (typeof value.agentModel.override !== "string" || !value.agentModel.override.trim())))) {
    return undefined;
  }
  if (value.tags !== undefined && (!Array.isArray(value.tags) || value.tags.some((tag) => typeof tag !== "string"))) return undefined;
  if (value.publicationScope !== undefined
    && (typeof value.publicationScope !== "string" || !PUBLICATION_SCOPES.has(value.publicationScope as RegistryPublicationScope))) {
    return undefined;
  }
  if ([value.path, value.originalPath].some((path) => path !== undefined && (typeof path !== "string" || !path))) return undefined;
  if (value.artifact !== undefined && (typeof value.artifact !== "string" || !PROJECT_ARTIFACTS.has(value.artifact as RegistryProjectArtifact))) {
    return undefined;
  }
  const actions: RegistryItemAction[] = [];
  for (const action of value.actions) {
    if (typeof action !== "string" || !ACTIONS.has(action as RegistryItemAction)) return undefined;
    actions.push(action as RegistryItemAction);
  }
  return {
    id: value.id,
    type: value.type as RegistryResourceType,
    name: value.name,
    ...(typeof value.artifact === "string" ? { artifact: value.artifact as RegistryProjectArtifact } : {}),
    status: value.status as RegistryStatus,
    statusLabel: value.statusLabel,
    icon: value.icon,
    ...(typeof value.description === "string" ? { description: value.description } : {}),
    ...(isRecord(value.agentModel) ? { agentModel: {
      original: value.agentModel.original as string,
      parentAware: value.agentModel.parentAware as boolean,
      ...(typeof value.agentModel.override === "string" ? { override: value.agentModel.override } : {}),
    } } : {}),
    ...(Array.isArray(value.tags) ? { tags: value.tags as string[] } : {}),
    local: value.local,
    remote: value.remote,
    ...(typeof value.publicationScope === "string" ? { publicationScope: value.publicationScope as RegistryPublicationScope } : {}),
    ...(typeof value.path === "string" ? { path: value.path } : {}),
    ...(typeof value.originalPath === "string" ? { originalPath: value.originalPath } : {}),
    actions,
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
