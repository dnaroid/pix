<script lang="ts">
  import { modelThinkingConfigState } from "./lib/model-thinking";
  import { PROJECT_RAIL, type ProjectRail } from "./app/project-rail";
  import { onDestroy, onMount, setContext, tick, untrack } from "svelte";
  import { invoke, isTauri } from "@tauri-apps/api/core";
  import { createWindowRunActivitySync } from "./app/window-run-activity";
  import { installDesktopContextMenu } from "./lib/desktop-context-menu";
  import { createSelectionAssistStore } from "./app/selection-assist.svelte";
  import SelectionAssistPopover from "./components/SelectionAssistPopover.svelte";
  import type { DesktopShortcutPlatform } from "./lib/desktop-commands";
  import UniversalSearch from "./components/UniversalSearch.svelte";
  import { SearchDialogMemory } from "./lib/search-dialog-memory";
  import DesktopUpdateBanner from "./components/DesktopUpdateBanner.svelte";
  import ToastViewport from "./components/ToastViewport.svelte";
  import { toasts } from "./app/toasts.svelte";
  import DesktopBootstrapDialog from "./components/DesktopBootstrapDialog.svelte";
  import ProjectOnboardingDialog from "./components/ProjectOnboardingDialog.svelte";
  import DeleteConfirmationHost from "./components/DeleteConfirmationHost.svelte";
  import ModelSetupDialog from "./components/ModelSetupDialog.svelte";
  import { workbenchSessionTabId } from "./lib/workbench-tabs";
  import { createDiagnosticLogger } from "./lib/diagnostic-logging";
  import { createDesktopConnectionServices } from "./app/desktop-connection-services";
  import { createDesktopLifecycleServices } from "./app/desktop-lifecycle-services";
  import { createDesktopWorkspaceServices } from "./app/desktop-workspace-services";
  import { WindowProjects, type WindowProject } from "./app/window-projects.svelte";
  import { projectName } from "./lib/recent-projects";
  import { createDesktopTrayAttention } from "./lib/desktop-tray-attention";
  import {
    desktopWindowForeground,
    createDesktopNotificationService,
  } from "./lib/desktop-notifications";
  import { resolveDesktopPreferences } from "./lib/desktop-config";
  import { createDesktopUpdater } from "./app/desktop-updater.svelte";
  import { createDesktopWatchRestart } from "./app/desktop-watch-restart.svelte";
  import { startThemePreference } from "./lib/theme-preference";
  import ProjectView from "./ProjectView.svelte";
  import { createProjectRuntime, type ProjectRuntime } from "./app/project-runtime.svelte";
  import { createWindowProjectRuntimes } from "./app/window-project-runtimes.svelte";
  import { createWindowTabStorage } from "./app/session-tabs-state.svelte";
  import { WindowRecentProjects } from "./app/project-workspace.svelte";

  const isMacOS = /Macintosh|Mac OS X/.test(navigator.userAgent);
  const desktopShortcutPlatform: DesktopShortcutPlatform = isMacOS ? "mac" : "other";
  const desktopUpdaterEnabled = import.meta.env.VITE_PIX_DESKTOP_UPDATER === "1";

  const windowProjects = new WindowProjects();
  const workspace = $derived(windowProjects.workspace);
  let bootstrapReady = $state(false);
  let searchOpen = $state(false);
  const searchMemory = new SearchDialogMemory();
  let windowVisible = $state(typeof document === "undefined" || !document.hidden);
  onMount(() => {
    const sync = () => windowVisible = !document.hidden;
    document.addEventListener("visibilitychange", sync);
    sync();
    return () => document.removeEventListener("visibilitychange", sync);
  });
  let dragActive = $state(false);
  const tabStorage = createWindowTabStorage();
  const recent = new WindowRecentProjects();
  function active(): ProjectRuntime { return runtimes.active().runtime; }
  let disposed = false;
  const diagnosticLogger = createDiagnosticLogger(() => disposed
    ? { workspace: "", sessionId: null }
    : { workspace, sessionId: current?.projectContext.state.sessionId });
  function reportError(error: unknown) {
    if (disposed) diagnosticLogger.warn("window:teardown", error);
    else active().errors.report(error);
  }
  const updater = createDesktopUpdater(undefined, diagnosticLogger.record);
  const desktopWatchRestart = createDesktopWatchRestart();

  /**
   * Opens the source of a notification or tray click: its own project, then its
   * conversation. A closed project or a conversation it no longer lists is not
   * redirected to another project or chat.
   */
  async function activateAttention(sessionId: string | null, source: string): Promise<void> {
    const target = source
      ? runtimes.forWorkspace(source)?.runtime
      : active();
    if (!target) return;
    if (target !== active()) await workspaceController.select(target.workspace);
    if (target !== active() || !sessionId) return;
    if (source && !target.sessionServices.catalog.sessions.some((s) => s.sessionId === sessionId)) return;
    return target.activateAttentionSession(sessionId);
  }
  const trayAttention = createDesktopTrayAttention({
    reportWarning: diagnosticLogger.warn,
    activate: (source, sessionId) => activateAttention(sessionId, source),
  });

  let pixSoundErrorReported = false;
  const desktopNotifications = createDesktopNotificationService({
    preferences: async (source) => {
      const notificationWorkspace = source || workspace;
      const [globalConfig, projectConfig] = await Promise.all([
        invoke<{ content: string }>("read_user_config", { kind: "desktop" }).catch(() => undefined),
        notificationWorkspace
          ? invoke<{ content: string }>("read_project_file", {
              workspace: notificationWorkspace,
              path: ".pi/pix-desktop.jsonc",
            }).catch(() => undefined)
          : Promise.resolve(undefined),
      ]);
      return resolveDesktopPreferences(globalConfig?.content, projectConfig?.content);
    },
    isActiveSession: (sessionId, source) => sessionId !== null
      && (!source || source === workspace)
      && current.projectContext.ui.activeWorkbenchTabId === workbenchSessionTabId(sessionId),
    reportWarning: diagnosticLogger.warn,
    playPixSound: async () => {
      if (!isTauri()) return;
      try {
        await invoke("desktop_play_notification_sound");
      } catch (error) {
        if (!pixSoundErrorReported) {
          pixSoundErrorReported = true;
          diagnosticLogger.warn("notification:sound", error);
        }
      }
    },
  });
  desktopNotifications.setActivationHandler(activateAttention);
  const connection = createDesktopConnectionServices({
    workspace: () => workspace,
    projectForWorkspace: (cwd) => runtimes.forWorkspace(cwd)?.runtime.handlers,
    onRegistryChanged: (generation, skills) => {
      for (const { runtime } of runtimes.all()) runtime.projectServices.registry.libraryChanged(generation, skills);
    },
    onSessionCatalogChanged: (cwd) => active().handlers.onSessionCatalogChanged?.(cwd),
    sessionCoordinator: () => active().sessionCoordinator,
    promptRuntime: () => active().promptServices.runtime,
    workspaceSessionStartup: () => active().workspaceSessionStartup,
    onForkReady: (notification) => active().handlers.onForkReady?.(notification),
    requestElicitation: (request, signal) => active().handlers.onElicitation(request, signal),
    setErrorMessage: (message) => {
      for (const { runtime } of runtimes.all()) {
        if (message) runtime.setConnectionError(message);
      }
    },
    onDisconnect: () => { for (const { runtime } of runtimes.all()) runtime.disconnect(); },
    openWorkspaceSession: async () => {
      await Promise.all(runtimes.all().filter(({ runtime }) => !dormant.has(runtime.workspace))
        .map(({ runtime }) => runtime.connect().catch(runtime.errors.report)));
    },
    reportError,
    recordDiagnostic: diagnosticLogger.record,
  });
  const client = $derived(connection.client);
  const reconnect = connection.reconnect;

  /** Restored background projects: icons only, no pi session until first shown. */
  const dormant = new Set<string>();

  function switchProject(path: string) {
    const existing = runtimes.forWorkspace(path);
    const { runtime } = runtimes.open(path);
    if (!existing || dormant.delete(path)) start(runtime, path);
  }

  /** Closing the shown project can reveal a dormant neighbor: open it like a selection. */
  function startShownDormant() {
    const path = windowProjects.workspace;
    const entry = path && dormant.delete(path) ? runtimes.forWorkspace(path) : undefined;
    if (entry) start(entry.runtime, path);
  }

  /** Remove a project from the window; dormant ones have no pi work to stop. */
  async function detachProject(owner: WindowProject): Promise<boolean> {
    // A stale handle (closed, moved or reopened since) must not detach the newer opening.
    if (disposed || !windowProjects.projects.includes(owner)) return false;
    const path = owner.path;
    const entry = runtimes.forWorkspace(path);
    if (!entry) return false;
    if (!dormant.has(path) && !await entry.runtime.close()) return false;
    if (disposed || !windowProjects.projects.includes(owner) || !runtimes.close(owner)) return false;
    dormant.delete(path);
    startShownDormant();
    workspaceController.persistSelection();
    return true;
  }

  function start(runtime: ProjectRuntime, path: string) {
    const project = runtime.projectServices;
    void project.registry.autoCleanProject(path);
    void Promise.all([
      runtime.connect(), project.tasks.load(path), project.loadDocuments(path), project.planLaunches.load(path),
      project.workspace.loadPreferences(path), project.registry.refreshProjectInitialization(),
    ]).catch(runtime.errors.report);
  }

  const { controller: workspaceController } = createDesktopWorkspaceServices({
    projects: windowProjects,
    switchProject,
    detachProject,
    blocked: () => active().blocked,
    get state() { return active().projectContext.state; },
    get sessions() { return active().sessionServices; },
    get project() { return active().projectServices; },
    sessionTabs: () => active().sessionTabController,
    projectActions: () => active().projectActions,
    startup: () => active().workspaceSessionStartup,
    resetWorkbench: () => active().resetWorkbench(),
    setOperationRunning: (running) => active().projectContext.ui.operationRunning = running,
    setErrorMessage: (message) => active().errors.set(message),
    reportError,
  });
  onDestroy(workspaceController.dispose);
  const runtimes = createWindowProjectRuntimes(windowProjects, (owner) => createProjectRuntime(owner, {
    connection, workspaceController, projects: windowProjects, tabStorage, recent,
    desktopShortcutPlatform, trayAttention, desktopNotifications, windowVisible: () => windowVisible, dragActive: () => dragActive,
  }));
  setContext<ProjectRail>(PROJECT_RAIL, {
    get items() { return runtimes.all().flatMap(({ runtime }) => runtime.projectSummary ?? []); },
    add: (trigger) => {
      if (workspace && active().panes.titlebar) active().panes.titlebar?.openProjects(trigger);
      else void workspaceController.choose();
    },
    move: (owner, index) => {
      windowProjects.move(owner, index);
      workspaceController.persistSelection();
    },
    close(owner) {
      void detachProject(owner).then((closed) => {
        if (!closed) return;
        void tick().then(() => {
          if (disposed) return;
          (document.querySelector<HTMLButtonElement>("[data-project-item][aria-pressed=true]")
            ?? document.querySelector<HTMLButtonElement>("[data-project-item]"))?.focus();
        });
      }).catch(reportError);
    },
    customize(owner) {
      if (!windowProjects.projects.includes(owner)) return;
      // A switch remounts ProjectView; open the dialog once its sidebar is bound.
      void workspaceController.select(owner.path).then(async () => {
        await tick();
        await tick();
        if (!disposed && windowProjects.active === owner) active().panes.workspaceSidebar?.openProjectSettings();
      }).catch(reportError);
    },
    select(owner, session, keyboard) {
      if (!windowProjects.projects.includes(owner)) return;
      void workspaceController.select(owner.path);
      if (windowProjects.active !== owner) return;
      if (session) {
        const runtime = active();
        if (runtime.projectContext.interactions.elicitation.pendingBySession.has(session)
          || runtime.projectSummary?.finished === session) {
          void runtime.activateAttentionSession(session).catch(runtime.errors.report);
        }
      }
      if (keyboard) {
        void tick().then(() => {
          if (!disposed && windowProjects.active === owner) {
            document.querySelector<HTMLButtonElement>("[data-project-item][aria-pressed=true]")?.focus();
          }
        });
      }
    },
  });
  /** A missing background folder is offered for locating or removal; the others still open. */
  async function checkRestoredProject(owner: WindowProject): Promise<void> {
    const kind = await invoke<string | null>("local_path_kind", { path: owner.path }).catch(() => null);
    if (kind === "directory" || disposed || !dormant.has(owner.path)) return;
    toasts.warning({
      message: `Project folder is unavailable: ${projectName(owner.path)}`,
      detail: owner.path, source: "Projects", key: `missing-project:${owner.path}`, durationMs: null,
      actions: [
        { label: "Locate…", run: () => workspaceController.locate(owner).catch(reportError) },
        { label: "Remove", run: () => { void detachProject(owner).catch(reportError); } },
      ],
    });
  }

  const current = $derived(active());
  const workspaceSidebar = $derived(current.panes.workspaceSidebar);
  const projectServices = $derived(current.projectServices);
  const displayedConfigOptions = $derived(current.displayedConfigOptions);

  const desktopLifecycle = createDesktopLifecycleServices({
    get state() { return current.projectContext.state; },
    workspace: () => workspace,
    setWorkspace: (path, paths) => {
      if (!path) return windowProjects.restore(path);
      const restored = runtimes.restore(paths, path);
      for (const { owner, runtime } of restored) {
        dormant.add(owner.path);
        runtime.runtime.markDormant();
        // The rail shows dormant projects too: load their color and logo without starting pi.
        runtime.runtime.projectServices.workspace.refreshColors([owner.path]);
      }
      for (const { owner } of restored) void checkRestoredProject(owner);
    },
    setDragActive: (active) => dragActive = active,
    draftSessionTabActive: () => current.draftSession.active,
    sessionMutationRunning: () => current.presentationState.sessionMutationRunning,
    activePendingElicitationKind: () => current.presentationState.activePendingElicitation?.kind,
    promptComposer: () => current.panes.promptComposer,
    get sessionServices() { return current.sessionServices; },
    get projectServices() { return current.projectServices; },
    get questionImages() { return current.projectContext.interactions.questionImages; },
    connection,
    resetAfterDisconnect: () => { for (const { runtime } of runtimes.all()) runtime.disconnect(); },
    disposeProject: () => { disposed = true; runtimes.dispose(); },
    reconcileWorkspace: workspaceController.reconcile,
    reportError,
  });

  const searchNavigation = $derived(current.searchNavigation);
  function closeSearch() { searchNavigation.cancel(); searchOpen = false; }
  function handleWindowKeydown(event: KeyboardEvent) {
    if (!event.defaultPrevented && !event.isComposing && (isMacOS ? event.metaKey : event.ctrlKey)
      && event.shiftKey && !event.altKey && event.key.toLowerCase() === "f" && workspace) {
      event.preventDefault();
      searchOpen = true;
      return;
    }
    current.desktopCommands.handleKeydown(event);
  }
  $effect(() => {
    workspace; client;
    untrack(() => { searchMemory.resetFor(workspace, client); closeSearch(); });
  });
  const selectionAssist = createSelectionAssistStore({ client: () => client, workspace: () => workspace, report: (error, label) => diagnosticLogger.warn(label ?? "frontend:selection-assist", error) });
  $effect(() => { void workspace; return () => selectionAssist.close(); });
  onDestroy(selectionAssist.close);
  onMount(() => installDesktopContextMenu({
    reportError, workspace: () => workspace,
    selectionAssist: (target) => void selectionAssist.run(target),
    sessionActions: {
      canRename: (id) => current.sessionRename.canRename(id),
      open: (id) => current.sessionRename.open(id),
    },
    revealProjectEntry: async (path) => { await workspaceSidebar?.revealProjectEntry(path); },
  }));
  onMount(desktopLifecycle.start);
  onMount(diagnosticLogger.start);
  onMount(() => toasts.setReporter(diagnosticLogger.report));
  onMount(() => startThemePreference((error) => diagnosticLogger.warn("frontend:theme-preference", error)));
  onMount(desktopNotifications.start);
  onMount(trayAttention.start);
  onMount(() => desktopUpdaterEnabled ? updater.start() : updater.dispose);
  onMount(desktopWatchRestart.start);

  const windowRunActivity = createWindowRunActivitySync(
    (running, restartBlocking, unsaved) => invoke("desktop_set_running_activity", { running, restartBlocking, unsaved }),
    reportError,
  );
  $effect(() => {
    if (isTauri()) {
      const projects = runtimes.all();
      // Independent roots also guard unsaved Preview edits.
      windowRunActivity.update(
        projects.some(({ runtime }) => runtime.running),
        projects.some(({ runtime }) => runtime.restartBlocking),
        projects.some(({ runtime }) => runtime.unsaved),
      );
    }
  });
  onMount(() => windowRunActivity.dispose);

</script>

<svelte:window onkeydown={handleWindowKeydown} />
<svelte:head><title>Pix Desktop</title></svelte:head>

{#key current}
  <ProjectView project={current} {isMacOS} {desktopWatchRestart} onSearch={() => searchOpen = true} />
{/key}

<!-- Outside the app shell so its clipping/stacking never cuts the popover. -->
<SelectionAssistPopover store={selectionAssist} />
{#if searchOpen}
  <UniversalSearch {workspace} {client} memory={searchMemory} onSelect={searchNavigation.open}
    onClose={closeSearch}
    onPreferences={() => {
      closeSearch();
      void workspaceSidebar?.openSettingsField("desktop-assistant", "rag-answer-model").catch(reportError);
    }} />
{/if}
<DesktopBootstrapDialog
  onReady={() => bootstrapReady = true}
  onCredentialsChanged={reconnect}
  onOpenClaudeLoginTerminal={workspace ? current.openInteractiveTerminal : undefined}
  onError={reportError}
/>
{#if bootstrapReady && workspace}
  {#key workspace}
    <ProjectOnboardingDialog {workspace} {client}
      pickIcon={projectServices.workspace.pickIcon} generateIcon={projectServices.workspace.generateIcon}
      saveIcon={projectServices.workspace.saveOnboardingIcon} onChanged={current.refreshProjectSetup} />
  {/key}
{/if}
<DeleteConfirmationHost />
<ModelSetupDialog client={client ?? undefined} onApplied={reconnect} catalog={modelThinkingConfigState(displayedConfigOptions).models} />
<DesktopUpdateBanner {updater} />
<ToastViewport />
