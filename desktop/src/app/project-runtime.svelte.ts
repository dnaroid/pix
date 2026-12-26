import { createComposerMessageEdit } from "./composer-message-edit.svelte";
import { hasRestartBlockingRun } from "./window-run-activity";
import { createSessionRename } from "./session-rename.svelte";
import type { DesktopShortcutPlatform } from "../lib/desktop-commands";
import { createSearchNavigation } from "./search-navigation";
import { parseTaskDocument } from "../lib/project-tasks";
import { workbenchSessionTabId } from "../lib/workbench-tabs";
import { createTranscriptAttachmentController } from "./transcript-attachments";
import { createTranscriptScrollController } from "./transcript-scroll.svelte";
import { createErrorState } from "./error-state.svelte";
import { createDiagnosticLogger } from "../lib/diagnostic-logging";
import { createProjectContext, createSingleProjectContext } from "./project-context.svelte";
import { createProjectEventHandlers, type createDesktopConnectionServices } from "./desktop-connection-services";
import { createProjectControl } from "./project-control";
import { createBackgroundForkController } from "./background-fork";
import { createDesktopSessionOrchestration } from "./desktop-session-orchestration";
import { createDesktopPromptServices } from "./desktop-prompt-services";
import type { DesktopWorkspaceServices } from "./desktop-workspace-services";
import { createDesktopWorkspaceSessionStartup } from "./desktop-workspace-session-startup";
import { createDesktopSessionTransitionServices } from "./desktop-session-transition-services";
import { createDesktopProjectActionServices } from "./desktop-project-action-services";
import { createDesktopPromptActionServices } from "./desktop-prompt-action-services";
import { createDesktopConversationServices } from "./desktop-conversation-services";
import { createDesktopWorkbenchGitServices } from "./desktop-workbench-git-services";
import { createDesktopModelServices } from "./desktop-model-services";
import { createDesktopCommandServices } from "./desktop-command-services";
import { createDesktopPresentationState } from "./desktop-presentation-state.svelte";
import { createDesktopRootEffects } from "./desktop-root-effects.svelte";
import { createSessionTabAttentionStore } from "./session-tab-attention.svelte";
import type { createDesktopTrayAttention } from "../lib/desktop-tray-attention";
import { planLaunchOutcome } from "../lib/plan-launches";
import { createDesktopViewModelServices } from "./desktop-view-model-services";
import {
  createDesktopAgentNotificationCoordinator,
  desktopWindowForeground,
  type createDesktopNotificationService,
} from "../lib/desktop-notifications";
import { renderTrayProjectBadge } from "../lib/desktop-tray-project-badge";
import { projectAbbreviation, projectFolderHue } from "../lib/recent-projects";
import { createLspOnboardingStore } from "./lsp-onboarding.svelte";
import { createQuotaWaitStore } from "./quota-wait.svelte";
import { createHeadsUpStore } from "./heads-up.svelte";
import { createBackgroundJobsStore } from "./background-jobs.svelte";
import { createBtwStore } from "./btw.svelte";
import { btwDiscussionDraft, canInsertBtwDraft } from "./btw-draft";
import { tick, untrack } from "svelte";
import { invoke } from "@tauri-apps/api/core";
import type { WindowProjects, WindowProject } from "./window-projects.svelte";
import type { createWindowTabStorage } from "./session-tabs-state.svelte";
import type { WindowRecentProjects } from "./project-workspace.svelte";
import { createWorkspaceSearchIndexOwner } from "../lib/workspace-search-index-owner.svelte";
import { ProjectPanes } from "./project-panes.svelte";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { createProjectSleep } from "./project-sleep.svelte";
import { createProjectClose } from "./project-close";
import { confirmDesktopAction } from "../lib/confirm-action";
import { toasts } from "./toasts.svelte";

type RuntimeOptions = {
  projects: WindowProjects;
  connection: ReturnType<typeof createDesktopConnectionServices>;
  workspaceController: DesktopWorkspaceServices["controller"];
  desktopShortcutPlatform: DesktopShortcutPlatform;
  trayAttention: ReturnType<typeof createDesktopTrayAttention>;
  desktopNotifications: ReturnType<typeof createDesktopNotificationService>;
  tabStorage: ReturnType<typeof createWindowTabStorage>;
  recent: WindowRecentProjects;
  windowVisible?: () => boolean;
  dragActive: () => boolean;
};

/** Construct once per opening, not on each mount of ProjectView. */
export function createProjectRuntime(owner: WindowProject | null, options: RuntimeOptions) {
  let runtime!: ReturnType<typeof setup>;
  const destroy = $effect.root(() => { runtime = setup(owner, options); });
  // Release stores while their derived inputs are still live.
  function dispose() {
    try { runtime.dispose(); } finally { destroy(); }
  }
  return { runtime, dispose, hide: runtime.hide, show: runtime.show };
}

export type ProjectRuntime = ReturnType<typeof createProjectRuntime>["runtime"];

function setup(owner: WindowProject | null, options: RuntimeOptions) {
  const { connection, workspaceController, desktopShortcutPlatform, trayAttention, desktopNotifications } = options;
  let disposed = $state(false);
  // A new connection does not authorize replay. Each chat stays guarded until
  // an explicit prompt starts there, even after its history was reconciled.
  let interrupted = false;
  let connectionError: string | null = null;
  const resumed = new Set<string>();
  // Async callbacks must see retirement even after Svelte destroys the root.
  const visible = () => !disposed && (!owner || options.projects.active === owner);
  let sleep: ReturnType<typeof createProjectSleep> | undefined;
  /** Consent was given: session commands wait until close finishes or is refused. */
  let closing = $state(false);
  /** Restored background projects stay dormant (no release/wake RPC) until first connected. */
  let opened = $state(true);
  const presented = () => visible() && !sleep?.blocked && (options.windowVisible?.() ?? true);
  const workspace = () => disposed ? "" : owner?.path ?? options.projects.workspace;
  const client = () => disposed ? null : connection.client;
  const searchIndexes = options.windowVisible
    ? createWorkspaceSearchIndexOwner({ workspace: () => sleep?.blocked ? "" : workspace(), client, visible: presented, selected: visible })
    : undefined;
  const panes = new ProjectPanes();
  const sidebar = () => visible() ? panes.workspaceSidebar : null;
  const focusComposer = () => visible() ? panes.promptComposer?.focus() : undefined;
  let localMessageId = 0;
  let onSessionActivityChanged = (_sessionId: string): void => {};

  const diagnosticLogger = createDiagnosticLogger(() => ({ workspace: workspace(), sessionId: disposed ? null : activeSessionId }));
  const errors = createErrorState(diagnosticLogger.report);
  const reportError = errors.report;
  const transcriptScroll = createTranscriptScrollController({
    activeSessionId: () => activeSessionId,
    pane: () => panes.transcriptPane,
    content: () => panes.transcriptContent,
    openSessionIds: () => tabSessions.map((session) => session.sessionId),
  });
  const transcriptFollowsLatest = $derived(transcriptScroll.followsLatest);
  const scheduleScrollToLatest = transcriptScroll.scheduleScrollToLatest;
  const scrollToLatest = transcriptScroll.scrollToLatest;
  const scrollToTranscriptEntry = transcriptScroll.scrollToEntry;
  const status = $derived(sleep?.blocked || closing ? "starting" : connection.status);
  const imagePromptSupported = $derived(connection.imagePromptSupported);
  const reconnect = connection.reconnect;

  const quotaWait = createQuotaWaitStore({
    client,
    runtimeReady: (sessionId) => sessionServices.runtime.isReady(sessionId),
    reportError,
  });
  const backgroundFork = createBackgroundForkController({
    client,
    workspace,
    get sessions() { return sessionServices; },
    reportError,
  });
  const contextOptions: Parameters<typeof createProjectContext>[1] = {
    tabStorage: options.tabStorage,
    recent: options.recent,
    client,
    statusReady: () => status === "ready",
    refreshQueueState: (sessionId) => promptRuntime.refreshQueueState(sessionId),
    scheduleScrollToLatest,
    recoverUnavailableSession: (requestClient, sessionId, requestWorkspace) => {
      if (interrupted && !resumed.has(sessionId)) {
        reportError(new Error("Session history unavailable after disconnect. Reopen the session to retry."));
        return;
      }
      errors.clear();
      sessionServices.tabs.forgetActive(requestWorkspace);
      sessionServices.catalog.remove(sessionId);
      sessionServices.tabs.remove(sessionId);
      activeSessionState.clearActiveSession();
      sessionCoordinator.forgetRuntime(sessionId);
      activateDraftSessionTab({ resetComposer: true });
      void requestClient.deleteSession(sessionId).catch(() => undefined);
    },
    onActivityChanged: (sessionId) => onSessionActivityChanged(sessionId),
    promptRunning: (sessionId) => promptRuntime.isRunning(sessionId),
    revealProjectEntry: async (path) => { await sidebar()?.revealProjectEntry(path); },
    openKnowledgeChecks: () => sidebar()?.openWikiChecks(),
    revealWikiConflicts: () => sidebar()?.openWikiConflicts(),
    prepareAttachment: (attachment) => transcriptAttachments.prepare(attachment),
    activeConversationWorkbenchTabId: () => activeConversationWorkbenchTabId,
    draftSessionTabActive: () => draftSession.active,
    sessionMutationRunning: () => sessionMutationRunning,
    attachmentDraftKey: () => attachmentDraftKey,
    onPendingElicitation: (pending) => agentNotifications.needsInput(pending.sessionId, pending.message),
    setErrorMessage: errors.set,
    clearError: errors.clear,
    reportError,
  };
  const projectContext = owner ? createProjectContext(owner, contextOptions) : createSingleProjectContext(workspace, contextOptions);
  const {
    state: activeSessionState, ui, sessions: sessionServices, project: projectServices,
    interactions: interactionServices, terminal: workbenchTerminal, wikiConflicts: workbenchWikiConflicts,
  } = projectContext;
  const activeSessionId = $derived(activeSessionState.sessionId);
  const configOptions = $derived(activeSessionState.configOptions);
  const activeSessionRuntimeReady = $derived(activeSessionState.runtimeReady);
  const sessionActivity = sessionServices.activity;
  const headsUp = createHeadsUpStore({
    client,
    runtimeReady: (sessionId) => sessionServices.runtime.isReady(sessionId),
    commandAvailable: (sessionId) => sessionServices.metadata.slashCommandsBySession.get(sessionId)?.some((command) => command.name === "heads-up") ?? false,
    reportError,
  });

  const backgroundJobs = createBackgroundJobsStore({
    client,
    runtimeReady: (sessionId) => sessionServices.runtime.isReady(sessionId),
    reportError,
  });

  const btw = createBtwStore({
    command: (sessionId, command) => {
      const requestClient = client();
      if (!requestClient) return Promise.reject(new Error("Desktop is disconnected"));
      return requestClient.btw(sessionId, command);
    },
    runtimeReady: (sessionId) => sessionServices.runtime.isReady(sessionId),
  });
  async function openBtw(sessionId: string, question?: string): Promise<void> {
    await btw.open(sessionId);
    const snapshot = btw.state(sessionId);
    if (!snapshot) throw new Error("Could not open BTW. Update or reconnect the Desktop runtime.");
    if (question && snapshot.draft && snapshot.draft !== question) {
      throw new Error("BTW has an unsent draft. Send or clear it before using /btw with another question.");
    }
    if (activeSessionId === sessionId) {
      await tick();
      if (visible() && activeSessionId === sessionId) panes.btwDock?.focus();
    }
    if (question) { btw.setDraft(sessionId, question); await btw.send(sessionId); }
  }

  function insertBtwAnswer(sessionId: string, text: string): boolean {
    if (!canInsertBtwDraft(sessionId, activeSessionId, activeSessionRuntimeReady,
      sessionMutationRunning || !!activePendingElicitation, ui.promptText, ui.promptAttachments)) return false;
    ui.promptText = btwDiscussionDraft(text);
    void focusComposer();
    return true;
  }


  const sessionTabsState = sessionServices.tabs;
  const sessionSelectorOpen = $derived(sessionTabsState.selectorOpen);
  const sessionCatalog = sessionServices.catalog;
  const sessionTabAttention = createSessionTabAttentionStore();
  // Attention and notifications stay addressed to this project, so a hidden
  // project keeps its marks and a click returns to it, not to the visible one.
  const attention = trayAttention.project({
    workspace,
    isSessionVisible: (sessionId) => desktopWindowForeground() && visible()
      && (sessionId === null || ui.activeWorkbenchTabId === workbenchSessionTabId(sessionId)),
    projectBadge: () => {
      const path = workspace();
      if (!path) return Promise.resolve(undefined);
      const identity = projectServices.workspace;
      return renderTrayProjectBadge({
        iconUrl: identity.projectIcons.get(path),
        color: identity.projectColors.get(path) ?? `hsl(${projectFolderHue(path)} 55% 48%)`,
        abbreviation: projectAbbreviation(path),
      });
    },
  });
  const agentNotifications = createDesktopAgentNotificationCoordinator({
    notifications: desktopNotifications.project(workspace),
    attention,
    sessionTitle: (sessionId) => sessionCatalog.sessions.find((session) => session.sessionId === sessionId)?.title ?? undefined,
    agentState: (sessionId) => promptRuntime.agentState(sessionId),
    isPromptRunning: (sessionId) => promptRuntime.isRunning(sessionId),
    activeSubagents: (sessionId) => sessionActivity.summaries.get(sessionId)?.activeSubagents ?? 0,
    subagentCompletionPending: (sessionId) => sessionActivity.subagents.get(sessionId)?.completionPending === true,
    onCompleted: (sessionId) => sessionTabAttention.markCompleted(
      sessionId,
      visible() && ui.activeWorkbenchTabId === workbenchSessionTabId(sessionId),
    ),
  });

  const sessionRuntime = sessionServices.runtime;
  $effect(() => {
    const shown = presented();
    untrack(() => {
      sessionRuntime.setVisible(shown);
      projectServices.gitCi.setVisible(shown);
      promptServices.updates.setVisible(shown);
    });
  });
  const changingConfig = $derived(
    activeSessionId ? sessionRuntime.changingConfig.get(activeSessionId) ?? null : null,
  );
  const refreshRuntimeStatus = sessionRuntime.refreshStatus;

  const sessionHistory = sessionServices.history;
  const sessionHistoryLoading = $derived(sessionHistory.loading);
  const promptServices = createDesktopPromptServices({
    client,
    state: activeSessionState,
    sessionRuntime,
    operationRunning: () => ui.operationRunning,
    sessionHistoryLoading: () => sessionHistoryLoading,
    followsLatest: () => transcriptFollowsLatest,
    scheduleScrollToLatest,
    nextAttachmentId: () => attachmentDrafts.nextAttachmentId(),
    bumpAttachmentGeneration: () => attachmentDrafts.bumpGeneration(),
    setPromptText: (text) => ui.promptText = text,
    setPromptAttachments: (attachments) => { ui.promptAttachments = attachments; },
    setErrorMessage: errors.set,
    reportError,
    onPromptStarted: (sessionId) => {
      if (interrupted) resumed.add(sessionId);
      sessionTabAttention.clear(sessionId);
      agentNotifications.promptStarted(sessionId);
      projectServices.planLaunches.started(sessionId);
    },
    onPromptSettled: (sessionId, stopReason) => {
      agentNotifications.promptSettled(sessionId, stopReason);
      projectServices.planLaunches.settle(sessionId, planLaunchOutcome(stopReason));
    },
    shouldNotifyExtensionRun: (sessionId) => sessionActivity.subagents.get(sessionId)?.completionPending === true,
    onPromptError: (sessionId, error) => {
      agentNotifications.promptError(sessionId, error);
      projectServices.planLaunches.settle(sessionId, "failed");
    },
    onAgentPaused: agentNotifications.paused,
    onSessionCleared: (sessionId) => {
      resumed.delete(sessionId);
      sessionTabAttention.clear(sessionId);
      agentNotifications.clearSession(sessionId);
    },
    onReset: () => {
      sessionTabAttention.reset();
      agentNotifications.reset();
    },
    suppressAutoQueue: (sessionId) => quotaWait.waiting(sessionId) || (interrupted && !resumed.has(sessionId)),
  });
  const promptRuntime = promptServices.runtime;
  onSessionActivityChanged = (sessionId) => {
    promptRuntime.handleSessionActivityChanged(sessionId);
    agentNotifications.sessionActivityChanged(sessionId);
  };
  const refreshQueueState = promptRuntime.refreshQueueState;
  const lspOnboarding = createLspOnboardingStore({
    workspace,
    activeSessionId: () => activeSessionId,
    promptRunning: promptRuntime.isRunning,
    agentState: promptRuntime.agentState,
    pauseActiveAgent: promptRuntime.pauseActiveAgent,
    setActiveWorkbenchTabId: (id) => ui.activeWorkbenchTabId = id,
    nextWorkbenchAuxOrder: projectContext.nextWorkbenchAuxOrder,
  });

  function refreshProjectSetup(target: string): void {
    if (workspace() !== target) return;
    sidebar()?.refreshProjectSetup();
    void projectServices.git.refreshExplorer();
    void projectServices.loadDocuments(target);
    projectServices.registry.refresh({ background: true });
  }

  $effect(() => { if (!sleep?.blocked) projectServices.registry.refreshInvalidated(); });
  const projectTasks = projectServices.tasks;
  const tasksSaving = $derived(projectTasks.saving);
  const chooseWorkspace = workspaceController.choose;
  const conversationServices = createDesktopConversationServices({
    client,
    refreshPromptSessionEntry: promptRuntime.refreshPromptSessionEntry,
    state: activeSessionState,
    workspace,
    operationRunning: () => ui.operationRunning,
    setOperationRunning: (running) => ui.operationRunning = running,
    promptRunning: () => {
      const id = activeSessionState.sessionId;
      return Boolean(id && userMessagePromptRunning(id));
    },
    sessionHistoryLoading: () => sessionHistoryLoading,
    sessions: sessionServices,
    sessionTabs: () => sessionTabController,
    sessionCoordinator: () => sessionCoordinator,
    closeProjectSelector: () => sidebar()?.closeProjectSwitcher(),
    clearCommandPicker: () => desktopCommands.setPicker(null),
    setCommandPicker: (picker) => desktopCommands.setPicker(picker),
    requestLocalTextInput: (message, title) => elicitationStore.requestLocalTextInput(message, title),
    beginMessageEdit: (entryId, message) => messageEdit.begin(entryId, message),
    promptText: () => ui.promptText,
    setPromptText: (text) => ui.promptText = text,
    setPromptAttachments: (attachments) => { ui.promptAttachments = attachments; },
    switchComposerDraft: (sourceId, targetId) => sessionTransitions.composerDrafts.switchTo(sourceId, targetId),
    invalidateAttachmentDraft: () => attachmentDrafts.invalidate(),
    nextLocalMessageId: () => `local:${++localMessageId}`,
    scrollToLatest,
    scrollToEntry: scrollToTranscriptEntry,
    scheduleScrollToLatest,
    platform: desktopShortcutPlatform,
    setErrorMessage: errors.set,
    reportError,
  });
  const conversationActions = conversationServices.actions;
  const reloadResources = conversationActions.reloadResources;
  const branchActions = conversationServices.branches;
  const forkConversation = branchActions.forkConversation;
  const modelServices = createDesktopModelServices({
    client,
    workspace,
    statusReady: () => status === "ready",
    operationRunning: () => ui.operationRunning,
    changingConfig: () => changingConfig,
    state: activeSessionState,
    sessions: sessionServices,
    draftSession: () => draftSession,
    closeCommandPicker: () => desktopCommands.setPicker(null),
    focusComposer,
    reloadResources,
    reportError,
  });
  const modelConfig = modelServices.config;
  const draftConfigOptions = $derived(modelConfig.draftConfigOptions);
  const refreshDraftConfig = modelConfig.refreshDraftConfig;
  const conversationNavigation = conversationServices.navigation;

  const workspaceBlocked = () => anyPromptRunning || sessionMutationRunning || tasksSaving || taskActionId !== null;
  const commandServices = createDesktopCommandServices({
    platform: desktopShortcutPlatform,
    activeFormElicitation: () => activePendingElicitation?.kind === "form",
    canChooseWorkspace: () => !!owner || !workspaceBlocked(),
    sessionMutationRunning: () => sessionMutationRunning,
    activeConversationWorkbenchTabId: () => activeConversationWorkbenchTabId,
    activeWorkbenchTabId: () => ui.activeWorkbenchTabId,
    activeWorkbenchTabKind: () => activeWorkbenchTab?.kind,
    workbenchTabs: () => workbenchTabs,
    previewOpen: () => !!activePreview,
    gitDiffOpen: () => !!gitDiffPreview,
    canUseSession: () => canUseSession,
    statusReady: () => status === "ready",
    workspace,
    clientAvailable: () => !!client(),
    state: activeSessionState,
    draftSession: () => draftSession,
    changingConfig: () => changingConfig,
    sessionSelectorOpen: () => sessionSelectorOpen,
    closeProjectSelector: () => sidebar()?.closeProjectSwitcher(),
    sessionTabs: () => sessionTabController,
    model: modelServices,
    chooseWorkspace,
    workbenchController: () => workbenchController,
    conversation: conversationServices,
    focusComposer,
    setPromptText: (text) => ui.promptText = text,
  });
  const desktopCommands = commandServices.controller;
  const attachmentDrafts = interactionServices.attachments;
  const invalidateAttachmentDraft = attachmentDrafts.invalidate;
  const sessionTransitions = createDesktopSessionTransitionServices({
    client,
    workspace,
    statusReady: () => status === "ready",
    operationRunning: () => ui.operationRunning,
    setOperationRunning: (running) => ui.operationRunning = running,
    canUseSession: () => canUseSession,
    sessionMutationRunning: () => sessionMutationRunning,
    state: activeSessionState,
    sessions: sessionServices,
    closeProjectSelector: () => sidebar()?.closeProjectSwitcher(),
    resetModelDraft: modelConfig.resetDraft,
    draftConfigAvailable: () => draftConfigOptions.length > 0
      && (modelConfig.draftSkills !== undefined || modelConfig.draftSkillsUnavailable),
    refreshDraftConfig,
    draftModelOverride: () => modelConfig.draftModelOverride,
    routeDraftModel: modelConfig.routeDraftModel,
    clearPrompt: () => ui.promptText = "",
    invalidateAttachmentDraft,
    composerDrafts: projectContext.composerDrafts,
    setPromptText: (text) => ui.promptText = text,
    replacePromptAttachments: attachmentDrafts.replaceDraftAttachments,
    focusComposer,
    sessionCoordinator: () => sessionCoordinator,
    workbenchController: () => workbenchController,
    retargetAttachmentDraftKey: (requestWorkspace, sessionId) =>
      rootEffects.retargetAttachmentDraftKey(requestWorkspace, sessionId),
    promptRunning: promptRuntime.isRunning,
    tabSessionIds: () => tabSessions.map((session) => session.sessionId),
    refreshQueueState,
    setErrorMessage: errors.set,
    reportError,
  });
  const draftSession = sessionTransitions.draft;
  const sessionTabController = sessionTransitions.sessionTabs;
  const draftSessionTabActive = $derived(draftSession.active);
  const draftSessionMaterializing = $derived(draftSession.materializing);
  const activateDraftSessionTab = draftSession.activate;

  /** Startup restoration may replace the active session; plan runs wait for it. */
  let workspaceOpening = $state(false);
  const workspaceSessionStartup = createDesktopWorkspaceSessionStartup({
    client,
    workspace,
    sessions: sessionServices,
    draft: draftSession,
    state: activeSessionState,
    setErrorMessage: errors.set,
    reportError,
    onOpeningChange: (opening) => workspaceOpening = opening,
    promptText: () => ui.promptText,
    promptAttachments: () => ui.promptAttachments,
  });

  const transcriptAttachments = createTranscriptAttachmentController({
    client,
    state: activeSessionState,
  });
  const projectActionServices = createDesktopProjectActionServices({
    client,
    workspace,
    workspaceOpening: () => workspaceOpening,
    canUseSession: () => canUseSession,
    sessionMutationRunning: () => sessionMutationRunning,
    state: activeSessionState,
    sessions: sessionServices,
    transitions: sessionTransitions,
    project: projectServices,
    prompt: promptServices,
    attachmentDraftKey: () => attachmentDraftKey,
    attachmentGeneration: () => attachmentDrafts.generation,
    waitForAttachmentDraftSettled: attachmentDrafts.waitForSettled,
    promptText: () => ui.promptText,
    promptAttachments: () => ui.promptAttachments,
    setPromptText: (text) => ui.promptText = text,
    invalidateAttachmentDraft,
    openTasksPanel: (taskId) => sidebar()?.openTasksPanel(taskId),
    closeProjectSelector: () => sidebar()?.closeProjectSwitcher(),
    setOperationRunning: (running) => ui.operationRunning = running,
    setErrorMessage: errors.set,
    forgetRuntime: (sessionId) => sessionCoordinator.forgetRuntime(sessionId),
    prepareTranscriptAttachment: transcriptAttachments.prepare,
    imagePromptSupported: () => imagePromptSupported,
    nextLocalMessageId: () => `local:${++localMessageId}`,
    scrollToLatest,
    reportError,
  });
  const projectActions = projectActionServices.actions;
  const taskActionId = $derived(projectActions.actionId);

  const promptActionServices = createDesktopPromptActionServices({
    handoffAllowed: () => status === "ready" && !activePendingElicitation,
    retargetSessionAnchors: (sourceId, targetId) => workbenchController.retargetSessionAnchors(sourceId, targetId),
    submitMessageEdit: () => messageEdit.submit(),
    messageEditActive: () => messageEdit.active,
    cancelMessageEdit: () => messageEdit.cancel(),
    openBtw,
    workspace,
    client,
    state: activeSessionState,
    sessions: sessionServices,
    transitions: sessionTransitions,
    prompt: promptServices,
    attachments: attachmentDrafts,
    sessionMutationRunning: () => sessionMutationRunning,
    attachmentDraftKey: () => attachmentDraftKey,
    promptText: () => ui.promptText,
    promptAttachments: () => ui.promptAttachments,
    setPromptText: (text) => ui.promptText = text,
    setPromptAttachments: (attachments) => { ui.promptAttachments = attachments; },
    imagePromptSupported: () => imagePromptSupported,
    focusComposer,
    conversation: conversationActions,
    requestLocalTextInput: (message, title) => elicitationStore.requestLocalTextInput(message, title),
    navigation: conversationNavigation,
    forkConversation,
    openInteractiveTerminal,
    closeProjectSelector: () => sidebar()?.closeProjectSwitcher(),
    applyModelSlashCommand: modelConfig.applyModelSlashCommand,
    applyThinkingSlashCommand: modelConfig.applyThinkingSlashCommand,
    draftSkills: () => modelConfig.draftSkills,
    setCommandPicker: desktopCommands.setPicker,
    displayedConfigOptions: () => displayedConfigOptions,
    nextLocalMessageId: () => `local:${++localMessageId}`,
    scrollToLatest,
    setErrorMessage: errors.set,
    reportError,
  });
  async function openInteractiveTerminal(command: string): Promise<void> {
    const owner = workspace();
    if (!owner) throw new Error("Open a project before starting a terminal.");
    workbenchTerminal.show();
    await tick();
    if (workspace() !== owner) throw new Error("Project changed before the terminal opened. Try again.");
    const pane = visible() ? panes.workbenchTerminalPane : null;
    if (!pane) throw new Error("Terminal workbench is unavailable.");
    await pane.openTerminal(command);
  }

  const previewStore = projectServices.preview;
  const activePreview = $derived(previewStore.active);

  const gitWorkspace = projectServices.git;
  const gitDiffPreview = $derived(gitWorkspace.diffPreview);

  const workbenchGitServices = createDesktopWorkbenchGitServices({
    client,
    state: activeSessionState,
    workspace,
    operationRunning: () => ui.operationRunning,
    statusReady: () => status === "ready",
    sessions: sessionServices,
    transitions: sessionTransitions,
    project: projectServices,
    prompt: promptServices,
    sessionCoordinator: () => sessionCoordinator,
    tabs: () => workbenchTabs,
    activeTabId: () => ui.activeWorkbenchTabId,
    activeConversationTabId: () => activeConversationWorkbenchTabId,
    setActiveTabId: (id) => ui.activeWorkbenchTabId = id,
    previewPane: () => visible() ? panes.previewPane : null,
    closeTerminal: workbenchTerminal.close,
    closeWikiConflicts: workbenchWikiConflicts.close,
    nextLocalMessageId: () => `local:${++localMessageId}`,
    scrollToLatest,
    reportError,
    lspOnboarding,
  });
  const workbenchController = workbenchGitServices.workbench;

  async function activateAttentionSession(sessionId: string): Promise<void> {
    const owner = workspace();
    await sessionTabController.loadSession(sessionId);
    if (workspace() !== owner || activeSessionId !== sessionId) return;
    sessionTabAttention.clear(sessionId);
    ui.activeWorkbenchTabId = workbenchSessionTabId(sessionId);
  }
  const searchNavigation = createSearchNavigation({
    workspace,
    connection: client,
    activeSession: () => activeSessionId,
    openSetting: async (section, fieldId) => {
      const workspaceSidebar = sidebar();
      if (!workspaceSidebar) throw new Error("Settings are unavailable.");
      await workspaceSidebar.openSettingsField(section, fieldId);
    },
    taskExists: async (taskId) => {
      if (projectTasks.saving) throw new Error("Tasks are being saved. Try again shortly.");
      const document = parseTaskDocument(await invoke<unknown>("read_project_tasks", { workspace: workspace() }));
      return document.tasks.some(task => task.id === taskId);
    },
    openTask: async (taskId, isCurrent) => {
      const workspaceSidebar = sidebar();
      if (!workspaceSidebar) throw new Error("Tasks are unavailable.");
      if (!projectTasks.document.tasks.some(task => task.id === taskId)) throw new Error("Refresh the Tasks panel and try again.");
      await workspaceSidebar.openTasksPanel(taskId, isCurrent);
    },
    loadSession: sessionTabController.loadSession,
    activateSession: (id) => { ui.activeWorkbenchTabId = workbenchSessionTabId(id); },
    hydrate: sessionHistory.waitForHydration,
    openPlan: (path) => previewStore.openProjectFile(path, "push"),
    fileExists: async (path) => Boolean(await previewStore.validateProjectFile(path)),
    openFile: (path, range) => previewStore.openProjectFile(path, "push", range),
    openCommit: async (hit, isCurrent) => {
      const workspaceSidebar = sidebar();
      if (!workspaceSidebar) throw new Error("Source Control is unavailable.");
      if (await gitWorkspace.openCommitDiff(hit.hash, isCurrent) && isCurrent()) {
        workspaceSidebar.openGitPanel(isCurrent);
      }
    },
  });
  const elicitationStore = interactionServices.elicitation;
  const cancelAllPendingElicitations = elicitationStore.cancelAll;
  const requestElicitation = elicitationStore.request;
  const cancelPendingElicitationForSession = elicitationStore.cancelForSession;
  const presentationState = createDesktopPresentationState({
    workspace,
    statusReady: () => status === "ready",
    operationRunning: () => ui.operationRunning,
    activeWorkbenchTabId: () => ui.activeWorkbenchTabId,
    state: activeSessionState,
    sessions: sessionServices,
    prompt: promptServices,
    project: projectServices,
    interactions: interactionServices,
    draft: draftSession,
    draftSkills: () => modelConfig.draftSkills,
    tabAttention: sessionTabAttention,
    lspOnboarding,
    workbenchTerminal,
    workbenchWikiConflicts,
  });
  $effect(() => {
    const paused = presentationState.pausedSessionIds;
    untrack(() => attention.setPausedSessions(paused));
  });
  $effect(() => {
    // Redraw an active project badge when this project's identity changes.
    const path = workspace();
    void projectServices.workspace.projectIcons.get(path);
    void projectServices.workspace.projectColors.get(path);
    untrack(attention.projectBadgeChanged);
  });
  const sessionMutationRunning = $derived(presentationState.sessionMutationRunning);
  const canUseSession = $derived(presentationState.canUseSession);
  const anyPromptRunning = $derived(presentationState.anyPromptRunning);
  const tabSessions = $derived(presentationState.tabSessions);
  const activeConversationWorkbenchTabId = $derived(presentationState.activeConversationWorkbenchTabId);
  const attachmentDraftKey = $derived(presentationState.attachmentDraftKey);
  function userMessagePromptRunning(sessionId: string): boolean {
    return promptRuntime.isRunning(sessionId)
      || Boolean(promptRuntime.queueItemsBySession.get(sessionId)?.some((item) => item.source === "auto" || item.source === "deferred"));
  }
  $effect(() => {
    const currentClient = client();
    const openDraftKeys = tabSessions.map((session) => `${workspace()}\0${session.sessionId}`);
    untrack(() => messageEdit.prune(currentClient, openDraftKeys));
  });
  const messageEdit = createComposerMessageEdit({
    client,
    state: activeSessionState,
    draftKey: () => attachmentDraftKey,
    promptText: () => ui.promptText,
    promptAttachments: () => ui.promptAttachments,
    setPromptText: (text) => ui.promptText = text,
    setPromptAttachments: (attachments) => { ui.promptAttachments = attachments; },
    invalidateAttachments: attachmentDrafts.invalidate,
    operationRunning: () => sessionMutationRunning,
    promptRunning: userMessagePromptRunning,
    historyLoading: () => sessionServices.history.loading,
    setOperationRunning: (value) => ui.operationRunning = value,
    prepare: promptActionServices.prepareEditedMessage,
    markHistoryFullyLoaded: sessionServices.history.markFullyLoaded,
    focus: focusComposer,
    reportError,
  });
  const activePendingElicitation = $derived(presentationState.activePendingElicitation);
  const workbenchTabs = $derived(presentationState.workbenchTabs);
  const activeWorkbenchTab = $derived(presentationState.activeWorkbenchTab);
  $effect.pre(() => {
    const sessionId = activeSessionId;
    const positions = projectContext.view.transcript;
    const showTranscript = visible() && activeWorkbenchTab?.kind === "session";
    untrack(() => {
      transcriptScroll.setVisible(showTranscript);
      transcriptScroll.activateSession(sessionId, positions);
    });
  });
  const dcpCompressionAvailable = $derived(presentationState.dcpCompressionAvailable);
  const sessionOrchestration = createDesktopSessionOrchestration({
    client,
    activeSessionId: () => activeSessionId,
    operationRunning: () => ui.operationRunning,
    sessionHistoryLoading: () => sessionHistoryLoading,
    dcpCompressionAvailable: () => dcpCompressionAvailable,
    state: activeSessionState,
    closeProjectSelector: () => sidebar()?.closeProjectSwitcher(),
    closeSessionSelector: () => sessionTabController.closeSessionSelector(),
    clearCommandPicker: () => desktopCommands.setPicker(null),
    cancelAllPendingElicitations,
    cancelPendingElicitationForSession,
    setOperationRunning: (running) => ui.operationRunning = running,
    sessionServices,
    projectServices,
    promptServices,
    lspOnboarding,
    quotaWait,
    headsUp,
    btw,
    backgroundJobs,
    reportError,
  });
  const sessionCoordinator = sessionOrchestration.coordinator;
  const displayedConfigOptions = $derived(draftSessionTabActive ? draftConfigOptions : configOptions);
  const rootEffects = createDesktopRootEffects({
    visible: presented,
    statusReady: () => status === "ready",
    registryStartupState: () => ({
      ready: presented() && status === "ready",
      client: client(),
      workspace: workspace(),
      blocked: ui.operationRunning || projectServices.registry.actionId !== null
        || projectServices.registry.backgroundSyncState.phase === "syncing",
    }),
    // Startup load is background work: failures are logged, not toasted.
    refreshRegistry: () => void projectServices.registry.refresh({ background: true }),
    activeSessionId: () => activeSessionId,
    activeSessionRuntimeReady: () => activeSessionRuntimeReady,
    configOptions: () => configOptions,
    refreshRuntimeStatus,
    attachmentDraftKey: () => attachmentDraftKey,
    workspace,
    invalidateAttachmentDraft,
    bumpAttachmentGeneration: attachmentDrafts.bumpGeneration,
    invalidatePreviewFileLoads: previewStore.invalidateFileLoads,
    resetPreviewForWorkspaceChange: previewStore.resetForWorkspaceChange,
    activeConversationWorkbenchTabId: () => activeConversationWorkbenchTabId,
    activeWorkbenchTabId: () => ui.activeWorkbenchTabId,
    setActiveWorkbenchTabId: (id) => ui.activeWorkbenchTabId = id,
    workbenchTabs: () => workbenchTabs,
    markSessionTabViewed: (sessionId) => {
      sessionTabAttention.clear(sessionId);
      attention.acknowledgeVisible();
    },
  });
  const viewModels = createDesktopViewModelServices({
    openBtw: (sessionId) => openBtw(sessionId).catch(reportError),
    focusComposer,
    platform: desktopShortcutPlatform,
    workspace,
    status: () => status,
    clientAvailable: () => Boolean(client()),
    client,
    workspaceOpening: () => workspaceOpening,
    operationRunning: () => ui.operationRunning,
    dragActive: options.dragActive,
    activeWorkbenchTabId: () => ui.activeWorkbenchTabId,
    promptText: () => ui.promptText,
    setPromptText: (text) => ui.promptText = text,
    promptAttachments: () => ui.promptAttachments,
    changingConfig: () => changingConfig,
    displayedConfigOptions: () => displayedConfigOptions,
    reconnect,
    state: activeSessionState,
    errors,
    sessions: sessionServices,
    project: projectServices,
    prompt: promptServices,
    transitions: sessionTransitions,
    conversation: conversationServices,
    promptActions: promptActionServices,
    projectActions: projectActionServices,
    workbenchGit: workbenchGitServices,
    model: modelServices,
    commands: commandServices,
    interactions: interactionServices,
    presentation: presentationState,
    workspaceController,
    transcriptScroll,
    transcriptAttachments,
    orchestration: sessionOrchestration,
    lspOnboarding,
    workbenchWikiConflicts,
    quotaWait,
    headsUp,
    backgroundJobs,
    openObserverSettings: () => void sidebar()?.openSettingsSection("desktop-observer"),
    openProjectSettings: () => sidebar()?.openProjectSettings(),
    openTasksPanel: (taskId) => sidebar()?.openTasksPanel(taskId),
    openClaudeLoginTerminal: openInteractiveTerminal,
  });
  const sessionRename = createSessionRename({
    client,
    workspace,
    sessions: () => sessionCatalog.sessions,
    isOpen: (id) => tabSessions.some((session) => session.sessionId === id),
    isBusy: (id) => promptRuntime.runningSessionIds.has(id),
    ensureRuntime: sessionServices.runtime.ensure,
    runtimeReady: sessionServices.runtime.isReady,
    refreshSessions: sessionCatalog.refresh,
    reportError,
  });
  $effect(() => sessionRename.reconcile());

  const handlers = createProjectEventHandlers({
    sessionCoordinator: () => sessionCoordinator,
    promptRuntime: () => promptRuntime,
    requestElicitation,
    onSessionCatalogChanged: sessionCatalog.nativeCatalogChanged,
    onForkReady: (notification) => { void backgroundFork.handleReady(notification); },
    onProjectControl: createProjectControl({
      workspace,
      refreshColors: projectServices.workspace.refreshColors,
      refreshLaunchCommands: () => sidebar()?.refreshLaunchCommands(),
      refreshProjectSetup,
      scheduleSettingsSync: () => projectServices.registry.scheduleProjectSync("workspace"),
      generateIcon: projectServices.workspace.generateIcon,
      replaceIcon: (image) => projectServices.workspace.saveSettings({ icon: { kind: "image", image } }),
      warn: cause => diagnosticLogger.warn("project:control", cause),
    }),
  });

  if (owner) sleep = createProjectSleep({
    owner, projects: options.projects,
    ready: () => opened && connection.status === "ready" ? client() : null,
    busy: () => workspaceOpening || workspaceBlocked() || sessionHistoryLoading || sessionRuntime.pendingLoadCount > 0
      || sessionRuntime.changingConfig.size > 0 || messageEdit.active || previewStore.dirty
      || !!elicitationStore.pendingUnscoped || elicitationStore.pendingBySession.size > 0
      || [...promptRuntime.agentControlStates.values()].some(state => state !== "idle")
      || [...promptRuntime.queueItemsBySession.values()].some(items => items.length > 0)
      || [...sessionActivity.summaries.values()].some(summary => summary.activeSubagents > 0)
      || [...sessionActivity.subagents.values()].some(state => state.completionPending)
      || projectServices.documents.busy || projectServices.registry.actionId !== null
      || projectServices.registry.backgroundSyncState.phase === "syncing"
      || Object.values(searchIndexes?.view.actions ?? {}).some(action => action?.running),
    async terminals() {
      const view = projectContext.view;
      if (view.sidebarTerminal.starting || view.workbenchTerminal.starting) return true;
      const activity = await invoke<unknown>("package_terminal_activity", {
        workspace: owner.path, windowLabel: getCurrentWindow().label,
      });
      if (!Array.isArray(activity)) throw new Error("Cannot verify terminal activity");
      return activity.length > 0;
    },
    release: requestClient => requestClient.releaseWorkspace(owner.path, handlers),
    forget(ids) {
      if (!ids) sessionRuntime.reset();
      else for (const id of ids) sessionRuntime.forget(id);
    },
    suspend(value) {
      projectServices.documents.setSuspended(value);
      projectServices.wikiConsistency.setSuspended(value);
    },
    async wake(requestClient) {
      const id = activeSessionId;
      if (id && !sessionRuntime.isReady(id)) await sessionRuntime.ensure(requestClient, id, owner.path);
    },
    warn: cause => diagnosticLogger.warn("project:sleep", cause),
  });

  const projectClose = owner ? createProjectClose({
    path: owner.path,
    async inspect() {
      const view = projectContext.view;
      const terminals = await invoke<unknown>("package_terminal_activity", {
        workspace: owner.path, windowLabel: getCurrentWindow().label,
      });
      if (!Array.isArray(terminals)) throw new Error("Cannot verify terminal activity");
      const concerns = [
        (promptRuntime.runningSessionIds.size > 0 || draftSessionMaterializing
          || [...promptRuntime.agentControlStates.values()].some(state => state !== "idle")) && "Conversations are running",
        [...promptRuntime.queueItemsBySession.values()].some(items => items.length > 0) && "Queued messages are not sent yet",
        (!!elicitationStore.pendingUnscoped || elicitationStore.pendingBySession.size > 0) && "Questions are waiting for an answer",
        ([...sessionActivity.summaries.values()].some(summary => summary.activeSubagents > 0)
          || [...sessionActivity.subagents.values()].some(state => state.completionPending)) && "Sub-agents are running",
        backgroundJobs.running && "Background shell jobs are running",
        (view.sidebarTerminal.starting || view.workbenchTerminal.starting
          || terminals.some(item => (item as { busy?: unknown } | null)?.busy === true)) && "Terminal commands are running",
        previewStore.dirty && "Preview has unsaved changes",
        messageEdit.active && "A message edit is not sent",
        (!!ui.promptText.trim() || ui.promptAttachments.length > 0) && "A message draft is not sent",
      ].filter((concern): concern is string => !!concern);
      const saving = workspaceOpening || sessionMutationRunning || tasksSaving || taskActionId !== null
        || projectServices.documents.busy || projectServices.registry.actionId !== null;
      return { saving, concerns };
    },
    confirm: message => confirmDesktopAction(message, { title: "Close project with unfinished work?", okLabel: "Close project" }),
    async hold() { closing = true; await sleep?.hold(); },
    unhold() { closing = false; sleep?.unhold(); },
    async stop() {
      await invoke("package_terminal_stop_workspace", { windowLabel: getCurrentWindow().label, workspace: owner.path });
      const requestClient = client();
      if (!requestClient) return;
      const failures = await requestClient.closeProject(owner.path, handlers);
      if (failures.length) {
        for (const failure of failures) diagnosticLogger.warn("project:close", failure);
        // Routes of the attempted sessions are already retired: reconcile through session/load.
        sessionRuntime.reset();
        throw new Error("Some conversations could not be stopped. The project stays open.");
      }
      // Watchers and caches of an index with manual pins stay with the transport until window close.
      const released = await requestClient.releaseWorkspace(owner.path, handlers)
        .catch((error: unknown) => { diagnosticLogger.warn("project:close", error); return null; });
      if (released && !released.released) diagnosticLogger.warn("project:close", `Workspace resources kept: ${released.reason ?? "busy"}`);
    },
    current: () => !disposed && options.projects.projects.includes(owner),
    refuse: message => toasts.warning({ message, source: "Projects" }),
    report: reportError,
  }) : undefined;

  function hide() {
    searchNavigation.cancel();
    // Message edits validate the original transcript by identity on submit.
    if (owner && !messageEdit.active && transcriptScroll.followsLatest) sessionHistory.releaseOlderPages();
    transcriptScroll.setVisible(false);
  }

  function setConnectionError(message: string | null) {
    if (!owner || message || errors.message === connectionError) errors.set(message);
    connectionError = message;
  }

  function disconnect() {
    sleep?.disconnect();
    interrupted = Boolean(owner);
    resumed.clear();
    sessionCatalog.invalidate();
    sessionCoordinator.resetAfterDisconnect(interrupted);
  }

  async function connect() {
    const requestClient = client();
    const path = workspace();
    if (!requestClient || !path || status !== "ready") return;
    opened = true;
    if (connectionError) setConnectionError(null);
    const id = activeSessionId;
    // The old client may have exited before initial selection. Retry that
    // listing only if startup cannot overwrite a chat or unsent input.
    if (!interrupted || (!id && !draftSession.open && !ui.promptText && !ui.promptAttachments.length)) {
      return workspaceSessionStartup.open();
    }
    const listing = await sessionCatalog.listNow();
    if (disposed || !listing || client() !== requestClient || !id || id !== activeSessionId) return;
    if (!listing.sessions.some((session) => session.sessionId === id)) {
      errors.set("The previous session was not found after reconnect. Your draft is still here.");
      return;
    }
    void sessionHistory.hydrate(requestClient, id, path, sessionHistory.begin());
    await sessionRuntime.ensure(requestClient, id, path);
  }

  function dispose() {
    if (disposed) return;
    disposed = true;
    attention.dispose();
    sleep?.dispose();
    connection.client?.releaseProject(handlers);
    for (const release of [hide, () => panes.clear(), messageEdit.dispose, sessionCoordinator.resetAfterDisconnect,
      promptServices.updates.dispose, transcriptScroll.dispose, projectContext.dispose]) {
      try { release(); } catch (error) { diagnosticLogger.warn("project:dispose", error); }
    }
  }

  return {
    panes, errors, searchIndexes, projectContext, projectServices, sessionServices, promptServices, sessionTabController,
    sessionCoordinator, handlers, workspaceSessionStartup, projectActions, draftSession, presentationState,
    modelServices, btw, viewModels, desktopCommands, searchNavigation, sessionRename,
    openInteractiveTerminal, activateAttentionSession, insertBtwAnswer, refreshProjectSetup,
    get workspace() { return workspace(); },
    get displayedConfigOptions() { return displayedConfigOptions; },
    get blocked() { return workspaceBlocked(); },
    get running() { return promptRuntime.runningSessionIds.size > 0 || draftSessionMaterializing; },
    get projectSummary() {
      if (!owner) return null;
      const identity = projectServices.workspace;
      return {
        owner, selected: visible(), icon: identity.projectIcons.get(owner.path), color: identity.projectColors.get(owner.path),
        question: elicitationStore.pendingBySession.keys().next().value,
        waiting: !!elicitationStore.pendingUnscoped || elicitationStore.pendingBySession.size > 0,
        running: promptRuntime.runningSessionIds.size > 0 || draftSessionMaterializing,
        completed: sessionTabAttention.unseenCompletedSessionIds.size > 0,
        finished: sessionTabAttention.unseenCompletedSessionIds.values().next().value,
        error: !!errors.message,
      };
    },
    get restartBlocking() {
      return hasRestartBlockingRun(
        promptRuntime.runningSessionIds, elicitationStore.pendingBySession, elicitationStore.pendingUnscoped,
        activeSessionId, draftSessionMaterializing,
      );
    },
    get unsaved() { return previewStore.dirty; },
    /** Resolves true only after consent and confirmed shutdown of this project's work. */
    close: () => projectClose?.request() ?? Promise.resolve(false),
    resetWorkbench() {
      projectContext.resetWorkbench();
      rootEffects.resetWorkbenchTracking();
    },
    connect, disconnect, setConnectionError, hide, show: () => sleep?.show(), dispose,
    /** Restored background project: no sleep RPCs until the first connect opens it. */
    markDormant() { opened = false; },
  };
}
