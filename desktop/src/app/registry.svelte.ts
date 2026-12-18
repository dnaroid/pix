import { buildRecentProjects } from "../lib/recent-projects";
import type { AcpClient } from "../lib/acp-client";
import {
  registryDiffAvailable,
  registryPublicationScope,
  registryReviewRequest,
  registryReviewTarget,
  type RegistryDiffIntent,
  type RegistryDiffTarget,
  registrySnapshotFromSessionState,
  type RegistryActionRequest,
  type RegistryDiffState,
  type RegistryItem,
  type RegistrySnapshot,
} from "../lib/registry";
import type { SessionStateNotification } from "../lib/session-state";
import {
  RegistryBackgroundSyncCoordinator,
  type RegistryBackgroundSyncState,
  type RegistryProjectSyncScope,
  type RegistryResourceRef,
} from "../lib/registry-background-sync";
import { createRegistryProjectStorage } from "./registry-project-storage.svelte";
import { createDiagnosticLogger } from "../lib/diagnostic-logging";
import { RegistryUpdatePropagator, summarizeRegistryPropagation } from "../lib/registry-update-propagation";
import { MAX_PROPAGATION_PROJECTS } from "../../../acp/src/acp/registry-propagation-contract";
import { toasts } from "./toasts.svelte";

type RegistryStoreOptions = {
  client: () => AcpClient | null;
  operationRunning: () => boolean;
  workspace: () => string;
  sessionWorkspace: (sessionId: string) => string | undefined;
  setErrorMessage: (message: string | null) => void;
  loadProjectTasks: (workspace: string) => void | Promise<void>;
  loadProjectDocuments: (workspace: string) => void | Promise<void>;
  loadWorkspaceSettings?: (workspace: string) => void | Promise<void>;
  reportError: (error: unknown) => void;
  /** Known project roots that receive clean updates after a push (decision 0081). */
  knownProjects?: () => readonly string[];
};

export function createRegistryStore(options: RegistryStoreOptions) {
  let snapshot = $state<RegistrySnapshot | undefined>(undefined);
  let actionId = $state<string | null>(null);
  const diagnostics = createDiagnosticLogger(() => ({ workspace: options.workspace() }));
  let diff = $state<RegistryDiffState | undefined>(undefined);
  let diffGeneration = 0;
  let lifecycleGeneration = 0;
  let releaseWaitingAction: (() => void) | undefined;
  let waitingForSync = $state(false);
  let backgroundSyncState = $state<RegistryBackgroundSyncState>({
    phase: "idle",
    dirtyScopes: [],
  });

  // The last dry run belongs to this workspace and library, not a catalog generation.
  function updateCatalog(next: RegistrySnapshot): void {
    snapshot = snapshot?.migration && next.configured && next.remote === snapshot.remote
      && next.branch === snapshot.branch && next.projectKey === snapshot.projectKey
      ? { ...next, migration: snapshot.migration }
      : next;
  }

  const backgroundSync = new RegistryBackgroundSyncCoordinator({
    canSync: () => Boolean(
      snapshot?.configured
      && options.client()
      && options.workspace()
      && !options.operationRunning()
      && actionId === null
      && !storage.batchCleaning
    ),
    sync: async (scope) => {
      const requestClient = options.client();
      const workspace = options.workspace();
      const requestGeneration = lifecycleGeneration;
      if (!requestClient || !workspace) throw new Error("Registry background sync has no active workspace.");
      const next = await requestClient.registryAction(workspace, { action: "sync-project", scope });
      if (
        requestGeneration === lifecycleGeneration
        && options.workspace() === workspace
        && options.client() === requestClient
      ) {
        updateCatalog(next);
        if (next.error) throw new Error(next.error);
      }
    },
    onChange: (state) => { backgroundSyncState = state; releaseIfIdle(); },
    shouldRetryError: registryActionBusyError,
  });

  // After a successful push, apply clean updates in the other known projects
  // (decision 0081). Window-wide: it is not reset with the workspace.
  const propagator = new RegistryUpdatePropagator({
    run: async (resources) => {
      const requestClient = options.client();
      const workspace = options.workspace();
      if (!requestClient || !workspace) return { updated: [], conflicts: [], failures: [], unavailable: [] };
      // The open project first: a fetch or project open applies its clean updates too.
      const projects = [workspace, ...(options.knownProjects?.() ?? []).filter((path) => path !== workspace)]
        .slice(0, MAX_PROPAGATION_PROJECTS);
      return requestClient.registryPropagate({ cwd: workspace, projects, ...(resources ? { resources } : {}) });
    },
    onReport: (report) => {
      const workspace = options.workspace();
      // The open project's catalog changed on disk: show it at once.
      if (workspace && report.updated.some((entry) => entry.project === workspace)) {
        void runAction({ action: "refresh" }, "refresh", { background: true });
      }
      for (const failure of report.failures) {
        diagnostics.warn("registry:propagation-failed", new Error(`${failure.project}: ${failure.error}`));
      }
      const summary = summarizeRegistryPropagation(report);
      if (!summary) return;
      toasts[summary.level]({
        message: summary.message, source: "Registry", key: "registry-propagation",
        ...(summary.detail ? { detail: summary.detail } : {}),
        // The caller already logged failures above.
        log: false,
      });
    },
    onError: (error) => diagnostics.warn("registry:propagation-failed", error),
  });

  // Project-local disk housekeeping: independent of registry sync, but shares
  // the panel's action mutex so init/clean cannot overlap a registry action.
  const storage = createRegistryProjectStorage({
    workspace: options.workspace,
    busy: () => options.operationRunning() || actionId !== null || syncInFlight(),
    setActionId: (next) => { actionId = next; },
    setErrorMessage: options.setErrorMessage,
    loadProjectTasks: options.loadProjectTasks,
    loadProjectDocuments: options.loadProjectDocuments,
    reportError: options.reportError,
    // Re-read the catalog so the project row reflects the new .pi state at once.
    onChanged: () => { seedProjectSync(); void runAction({ action: "refresh" }, "refresh"); },
  });

  function handleSessionState(notification: SessionStateNotification): boolean {
    const next = registrySnapshotFromSessionState(notification);
    if (!next) return false;
    const sourceWorkspace = options.sessionWorkspace(notification.sessionId);
    if (sourceWorkspace && sourceWorkspace !== options.workspace()) return true;
    updateCatalog(next);
    seedProjectSync();
    return true;
  }

  function reloadLocalProjectState(scope: RegistryProjectSyncScope, workspace: string): void {
    if (scope === "workspace" || scope === "project") void options.loadWorkspaceSettings?.(workspace);
    if (scope === "tasks" || scope === "project") void options.loadProjectTasks(workspace);
    if (scope === "plans" || scope === "project") {
      void options.loadProjectDocuments(workspace);
    }
  }

  function syncInFlight(): boolean {
    return backgroundSyncState.phase === "syncing";
  }

  function releaseIfIdle(): void {
    if (syncInFlight()) return;
    const release = releaseWaitingAction;
    releaseWaitingAction = undefined;
    release?.();
  }

  let lastEvent = 0;
  let eventClient: ReturnType<typeof options.client>;
  let invalidated = $state(false);

  function libraryChanged(generation: number, skills: boolean) {
    const client = options.client();
    if (!client || (client === eventClient && generation <= lastEvent)) return;
    eventClient = client;
    lastEvent = generation;
    invalidated = true;
    toasts.info({ source: "Registry", key: skills ? "registry-skills" : "registry-library",
      message: skills ? "Skill library changed. Run /reload to refresh skills." : "Registry library changed." });
    refreshInvalidated();
  }

  function refreshInvalidated() {
    if (!invalidated || !options.client() || !options.workspace() || options.operationRunning()
      || actionId || storage.batchCleaning || syncInFlight()) return;
    invalidated = false;
    void runAction({ action: "snapshot" }, "snapshot", { background: true });
  }

  function publicationTarget(request: RegistryActionRequest): string {
    const item = "name" in request
      ? snapshot?.items.find((item) => item.type === request.type && item.name === request.name)
      : undefined;
    return JSON.stringify([snapshot?.configured, snapshot?.remote, snapshot?.branch, snapshot?.projectKey,
      item ? registryPublicationScope(item) : null]);
  }

  function queuedActionAvailable(request: RegistryActionRequest): boolean {
    if (request.action === "batch") return !invalidated && snapshot?.generation === request.generation;
    if (request.action === "merge-project" || request.action === "mark-merged-project") {
      const intent = request.action === "merge-project" ? "merge" : "mark-merged";
      return Boolean(snapshot?.items.some((item) => item.type === "project" && item.artifact === request.scope && item.actions.includes(intent)));
    }
    if (!("name" in request)) return true;
    const item = snapshot?.items.find((item) => item.type === request.type && item.name === request.name);
    if (!item) return false;
    if (request.action === "history" || request.action === "restore") return item.remote;
    if (request.action === "set-agent-model" || request.action === "reset-agent-model") return !!item.agentModel;
    if (request.action === "install-global") return registryPublicationScope(item) === "global" && item.actions.includes("install") && !item.local;
    return item.actions.includes(request.action);
  }

  /**
   * `background` actions (startup catalog load) are not user-initiated: their
   * failures go to the diagnostic log only, never to an error toast.
   */
  async function runAction(
    request: RegistryActionRequest,
    nextActionId: string,
    runOptions: { background?: boolean } = {},
  ): Promise<void> {
    const requestClient = options.client();
    const workspace = options.workspace();
    const requestGeneration = lifecycleGeneration;
    const current = () => requestGeneration === lifecycleGeneration
      && workspace === options.workspace()
      && requestClient === options.client();
    if (
      !requestClient
      || !workspace
      || options.operationRunning()
      || actionId !== null
      || storage.batchCleaning
    ) return;

    actionId = nextActionId;
    const target = publicationTarget(request);
    // Registry RPC uses the standalone workspace-scoped ACP service.
    // Keep exclusivity local to Registry; the global Desktop operation lock
    // would unnecessarily disable unrelated workbench UI while Git is running.
    options.setErrorMessage(null);
    try {
      if (syncInFlight()) {
        waitingForSync = true;
        // Reserve the foreground slot before yielding: no new background batch
        // may overtake the user's selection. Reset also releases this waiter.
        await new Promise<void>((resolve) => { releaseWaitingAction = resolve; });
        if (!current()) return;
        waitingForSync = false;
        if (options.operationRunning() || target !== publicationTarget(request) || !queuedActionAvailable(request)) {
          throw new Error("Registry changed while waiting. Review the resource and choose the action again.");
        }
      }
      if (request.action === "migration-preview") {
        const projects = buildRecentProjects(options.knownProjects?.() ?? [], workspace);
        const preview = await requestClient.registryAction(workspace, { action: request.action, projects });
        if (!current() || !snapshot) return;
        if (!preview.migration) throw new Error(preview.error ?? "Missing Registry migration report.");
        snapshot = { ...snapshot, migration: preview.migration };
        return;
      }
      const next = await requestClient.registryAction(workspace, request);
      if (!current()) return;
      updateCatalog(request.action === "snapshot" && snapshot?.batch ? { ...next, batch: snapshot.batch } : next);
      if (request.action === "batch" && request.items.some((i, index) => i.type === "skill"
        && ["link", "unlink"].includes(i.action) && next.batch?.[index] && !next.batch[index].error)) {
        toasts.info({ source: "Registry", key: "registry-skills", message: "Project skills changed. Run /reload to refresh skills." });
      }
      if (request.action === "push-project-resources") {
        const error = next.error ?? next.projectIssue;
        if (error) options.reportError(new Error(error));
      }
      if ((request.action === "pull-resources" || request.action === "push-resources") && next.error) {
        diagnostics.warn(`registry:action-failed:${request.action}`, new Error(next.error));
      }
      if (!next.error) {
        if (request.action === "push") propagator.request([{ type: request.type, name: request.name }]);
        else if (request.action === "push-resources" || request.action === "push-project-resources") propagator.request();
        // Refresh fetches the registry (project open, background refresh):
        // apply what it found clean everywhere (decision 0081).
        else if (request.action === "refresh") {
          const clean = cleanUpdates(next);
          if (clean.length) propagator.request(clean);
        }
      }
      if (request.action === "pull-project") reloadLocalProjectState(request.scope, workspace);
    } catch (error) {
      diagnostics.warn(`registry:action-failed:${request.action}`, error);
      if (current() && !runOptions.background) options.reportError(error);
    } finally {
      if (current()) {
        waitingForSync = false;
        actionId = null;
        backgroundSync.retry();
      }
    }
  }

  /**
   * On-demand read-only comparison of one resource's registry and local
   * copies. Diff is independent of mutating registry actions, but a late
   * response must never replace a newer selection, workspace or closed view.
   */
  /**
   * Opens a read-only diff. With an `intent`, the view is the review step of
   * Merge / Mark as merged on a diverged copy; nothing is written until
   * `confirmReview` runs the reviewed action.
   */
  function openDiff(item: RegistryItem, intent?: RegistryDiffIntent): void {
    let target: RegistryDiffTarget | undefined;
    if (intent) target = registryReviewTarget(item, intent);
    else if (item.type !== "project" && registryDiffAvailable(item)) target = { type: item.type, name: item.name };
    if (!target) return;
    const requestTarget = target;
    const requestClient = options.client();
    const workspace = options.workspace();
    const requestDiffGeneration = ++diffGeneration;
    const requestLifecycleGeneration = lifecycleGeneration;
    const current = () => requestDiffGeneration === diffGeneration
      && requestLifecycleGeneration === lifecycleGeneration
      && workspace === options.workspace()
      && requestClient === options.client();
    if (!requestClient || !workspace) {
      diff = { phase: "error", target, error: "Registry diff needs an active workspace connection." };
      return;
    }
    diff = { phase: "loading", target };
    void (async () => {
      try {
        const result = await requestClient.registryDiff(workspace, requestTarget);
        if (!current()) return;
        diff = { phase: "ready", target: requestTarget, files: result.files };
      } catch (error) {
        if (!current()) return;
        diff = {
          phase: "error",
          target: requestTarget,
          error: error instanceof Error ? error.message : String(error),
        };
      }
    })();
  }

  function closeDiff(): void {
    diffGeneration += 1;
    diff = undefined;
  }

  /** Runs the reviewed Merge / Mark as merged action and closes the review view. */
  function confirmReview(writeConflictMarkers = false): void {
    if (diff?.phase !== "ready") return;
    const target = diff.target;
    const request = registryReviewRequest(target, writeConflictMarkers);
    if (!request) return;
    const id = target.type === "project" ? `project:${target.artifact}` : `${target.type}:${target.name}`;
    closeDiff();
    void runAction(request, `${id}:${target.intent}`);
  }

  function refresh(refreshOptions: { background?: boolean } = {}): void {
    void storage.refresh();
    void runAction({ action: "refresh" }, "refresh", refreshOptions);
  }

  /**
   * A poll that still reports the same dirty content only re-observes sync
   * (a no-op while already dirty); local state is reloaded for new content.
   */
  function observeProjectChange(scope: RegistryProjectSyncScope, reload = true): void {
    const workspace = options.workspace();
    if (!workspace) return;
    if (reload) reloadLocalProjectState(scope, workspace);
    backgroundSync.observe(scope);
  }

  function seedProjectSync(): void {
    if (!snapshot?.configured) {
      // A poll must not mark an outstanding RPC idle and release its waiter.
      if (syncInFlight()) return;
      backgroundSync.reset();
      return;
    }
    if (backgroundSyncState.phase !== "syncing" && backgroundSyncState.phase !== "error") {
      // Skills/agents are never published in the background (library migration, plan phase 1).
      for (const item of snapshot.items) {
        if (item.type === "project" && item.artifact && item.local
          && (item.status === "local-only" || item.status === "local-changes")) {
          backgroundSync.observe(item.artifact);
        }
      }
    }
  }

  function reset(): void {
    lifecycleGeneration += 1;
    const release = releaseWaitingAction;
    releaseWaitingAction = undefined;
    release?.();
    waitingForSync = false;
    diffGeneration += 1;
    invalidated = false;
    eventClient = null;
    lastEvent = 0;
    snapshot = undefined;
    actionId = null;
    diff = undefined;
    backgroundSync.reset();
    storage.reset();
  }

  function scheduleProjectSync(scope: RegistryProjectSyncScope): void {
    backgroundSync.mark(scope);
  }

  return {
    libraryChanged,
    refreshInvalidated,
    get snapshot() { return snapshot; },
    get projectInitialized() { return storage.initialized; },
    get projectPiSizeBytes() { return storage.sizeBytes; },
    get projectPiCleanupBytes() { return storage.cleanupBytes; },
    get projectPiCleanupAvailable() { return storage.cleanupAvailable; },
    get projectPiStorageLoading() { return storage.loading; },
    get projectPiStorageError() { return storage.error; },
    get actionId() { return storage.batchCleaning ? "cleanup-known-projects" : actionId; },
    get activity() {
      if (storage.batchCleaning) return "Cleaning .pi in known projects…";
      if (waitingForSync) return "Action queued — waiting for background registry sync to finish.";
      if (actionId === "pull-resources") return "Pulling registry updates…";
      if (actionId === "push-resources") return "Pushing resource changes…";
      if (syncInFlight()) return "Registry is syncing in the background. Selected actions will wait for it to finish.";
      return null;
    },
    get backgroundSyncState() { return backgroundSyncState; },
    get diff() { return diff; },
    handleSessionState,
    refreshProjectInitialization: () => storage.refresh(),
    initializeProject: () => storage.initializeProject(),
    cleanProject: () => storage.cleanProject(),
    cleanKnownProjects: (recentProjects: () => readonly string[]) => storage.cleanKnownProjects(recentProjects),
    autoCleanProject: (workspace: string) => storage.autoCleanProject(workspace),
    runAction,
    openDiff,
    closeDiff,
    confirmReview,
    refresh,
    observeProjectChange,
    scheduleProjectSync,
    reset,
  };
}

function cleanUpdates(snapshot: RegistrySnapshot): RegistryResourceRef[] {
  if (!snapshot.configured) return [];
  return snapshot.items.flatMap((item) => item.type !== "project" && item.local && item.status === "update-available"
    ? [{ type: item.type, name: item.name }]
    : []);
}

function registryActionBusyError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return message.includes("registry actions are unavailable while the agent is running")
    || message.includes("registry actions are unavailable while the session is busy");
}
