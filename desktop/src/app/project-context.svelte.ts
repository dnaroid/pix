import type { Attachment } from "../lib/attachments";
import type { WorkbenchTabId } from "../lib/workbench-tabs";
import { createActiveSessionState } from "./active-session-state.svelte";
import { createComposerDraftStore } from "./composer-drafts";
import { createDesktopInteractionServices } from "./desktop-interaction-services.svelte";
import { createDesktopProjectServices } from "./desktop-project-services";
import { createDesktopSessionServices } from "./desktop-session-services";
import { ProjectViewMemory } from "./project-view-memory";
import { createWorkbenchTerminalState } from "./workbench-terminal.svelte";
import { createWorkbenchWikiConflictsState } from "./workbench-wiki-conflicts.svelte";
import type { WindowProject } from "./window-projects.svelte";

type ContextOptions = Pick<Parameters<typeof createDesktopSessionServices>[0],
  "tabStorage" | "client" | "statusReady" | "refreshQueueState" | "recoverUnavailableSession" | "onActivityChanged"
  | "promptRunning" | "scheduleScrollToLatest" | "reportError"
> & Pick<Parameters<typeof createDesktopProjectServices>[0],
  "recent" | "revealProjectEntry" | "openKnowledgeChecks" | "prepareAttachment" | "activeConversationWorkbenchTabId"
  | "setErrorMessage" | "clearError"
> & Pick<Parameters<typeof createDesktopInteractionServices>[0],
  "draftSessionTabActive" | "sessionMutationRunning" | "attachmentDraftKey" | "onPendingElicitation"
> & { revealWikiConflicts: () => void | Promise<void> };

/** Only the legacy single-project path reuses services after a full workspace reset. */
export function createSingleProjectContext(workspace: () => string, options: ContextOptions) {
  return createContext(workspace, options);
}

/** Pin asynchronous operations to this opening, never to the window's current selection. */
export function createProjectContext(owner: WindowProject, options: ContextOptions) {
  return { owner, ...createContext(() => owner.path, options) };
}

// Construct in the window owner's effect scope, never in the removable pane.
function createContext(path: () => string, options: ContextOptions) {
  let disposed = false;
  const workspace = () => disposed ? "" : path();
  const client = () => disposed ? null : options.client();
  const state = createActiveSessionState();
  const view = new ProjectViewMemory();
  const ui = $state({
    promptText: "",
    promptAttachments: [] as Attachment[],
    operationRunning: false,
    activeWorkbenchTabId: null as WorkbenchTabId | null,
  });
  const operationRunning = () => ui.operationRunning;
  let sequence = 0;
  const workbench = {
    activeWorkbenchTabId: () => ui.activeWorkbenchTabId,
    setActiveWorkbenchTabId: (id: WorkbenchTabId | null) => ui.activeWorkbenchTabId = id,
    nextWorkbenchAuxOrder: () => ++sequence,
  };
  const terminal = createWorkbenchTerminalState(workbench);
  const wikiConflicts = createWorkbenchWikiConflictsState({
    ...workbench,
    snapshot: () => project.wikiConsistency.wikiPath() ? project.wikiConsistency.findings() : null,
    revealList: options.revealWikiConflicts,
  });
  const sessions = createDesktopSessionServices({
    workspace, client, state, operationRunning, tabStorage: options.tabStorage,
    statusReady: options.statusReady,
    refreshQueueState: options.refreshQueueState,
    scheduleScrollToLatest: options.scheduleScrollToLatest,
    recoverUnavailableSession: options.recoverUnavailableSession,
    onActivityChanged: options.onActivityChanged,
    promptRunning: options.promptRunning,
    reportError: options.reportError,
  });
  const project = createDesktopProjectServices({
    ...workbench, workspace, client, operationRunning, recent: options.recent,
    sessionWorkspace: (id) => sessions.catalog.sessions.find((session) => session.sessionId === id)?.cwd,
    transcript: () => state.transcript,
    revealProjectEntry: options.revealProjectEntry,
    openKnowledgeChecks: options.openKnowledgeChecks,
    openWikiConflicts: (input) => wikiConflicts.show(input),
    knowledgeBackgroundReady: () => options.statusReady() && Boolean(client()),
    backendReady: options.statusReady,
    prepareAttachment: options.prepareAttachment,
    activeConversationWorkbenchTabId: options.activeConversationWorkbenchTabId,
    setErrorMessage: options.setErrorMessage,
    clearError: options.clearError,
    reportError: options.reportError,
  });
  const interactions = createDesktopInteractionServices({
    workspace, state, operationRunning,
    draftSessionTabActive: options.draftSessionTabActive,
    sessionMutationRunning: options.sessionMutationRunning,
    attachmentDraftKey: options.attachmentDraftKey,
    promptAttachments: () => ui.promptAttachments,
    setPromptAttachments: (attachments) => { ui.promptAttachments = attachments; },
    activateAttachment: project.preview.activateAttachment,
    onPendingElicitation: options.onPendingElicitation,
    setErrorMessage: options.setErrorMessage,
    reportError: options.reportError,
  });
  const composerDrafts = createComposerDraftStore({
    workspace,
    promptText: () => ui.promptText,
    promptAttachments: () => ui.promptAttachments,
    setPromptText: (text) => ui.promptText = text,
    replacePromptAttachments: interactions.attachments.replaceDraftAttachments,
  });

  function resetWorkbench(): void {
    view.clear();
    terminal.reset();
    wikiConflicts.reset();
    ui.activeWorkbenchTabId = null;
    sequence = 0;
  }

  function dispose(): void {
    if (disposed) return;
    disposed = true;
    for (const release of [
      interactions.elicitation.cancelAll, interactions.attachments.invalidate, composerDrafts.reset,
      sessions.history.cancel, sessions.catalog.invalidate, sessions.runtime.reset,
      sessions.metadata.reset, sessions.activity.resetAfterDisconnect, sessions.tabs.resetTabs,
      state.clearActiveSession, state.clearSessionTranscripts,
      project.previewEditor.dispose, project.gitCi.dispose, project.wikiConflictsRecheck.dispose, project.wikiConsistency.dispose,
      project.documents.dispose, project.planLaunches.dispose, project.registry.reset, project.tasks.reset,
      project.preview.close, project.git.reset, resetWorkbench,
    ]) {
      try { release(); } catch (error) { options.reportError(error); }
    }
  }

  return {
    state, ui, view, sessions, project, interactions, composerDrafts, terminal, wikiConflicts,
    nextWorkbenchAuxOrder: workbench.nextWorkbenchAuxOrder, resetWorkbench, dispose,
  };
}
