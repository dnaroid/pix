import type { createActiveSessionState } from "./active-session-state.svelte";
import type { createDesktopConnectionServices } from "./desktop-connection-services";
import { createDesktopLifecycle } from "./desktop-lifecycle";
import type { createDesktopProjectServices } from "./desktop-project-services";
import type { createDesktopSessionServices } from "./desktop-session-services";
import type { createQuestionImageController } from "./question-images";

type ActiveSessionState = ReturnType<typeof createActiveSessionState>;
type ConnectionServices = ReturnType<typeof createDesktopConnectionServices>;
type ProjectServices = ReturnType<typeof createDesktopProjectServices>;
type SessionServices = ReturnType<typeof createDesktopSessionServices>;
type QuestionImages = ReturnType<typeof createQuestionImageController>;

type PromptComposerHandle = {
  insertPaths: (paths: readonly string[]) => Promise<void>;
};

type DesktopLifecycleServicesOptions = {
  state: ActiveSessionState;
  workspace: () => string;
  setWorkspace: (workspace: string, projects: readonly string[]) => void;
  setDragActive: (active: boolean) => void;
  draftSessionTabActive: () => boolean;
  sessionMutationRunning: () => boolean;
  activePendingElicitationKind: () => string | undefined;
  promptComposer: () => PromptComposerHandle | null;
  sessionServices: SessionServices;
  projectServices: ProjectServices;
  questionImages: QuestionImages;
  connection: ConnectionServices;
  resetAfterDisconnect: () => void;
  disposeProject: () => void;
  /** Startup check of the restored workspace (renamed/moved project detection). */
  reconcileWorkspace?: () => Promise<void>;
  reportError: (error: unknown) => void;
};

export function createDesktopLifecycleServices(options: DesktopLifecycleServicesOptions) {
  return createDesktopLifecycle({
    activeSessionId: () => options.state.sessionId,
    activeSessionRuntimeReady: () => options.state.runtimeReady,
    refreshRuntimeStatus: (id, force) => options.sessionServices.runtime.refreshStatus(id, force),
    disposeProject: options.disposeProject,
    restoreProjects: () => {
      const restored = options.projectServices.workspace.restore();
      options.setWorkspace(restored.workspace, restored.projects);
      options.sessionServices.tabs.setActiveSessionIds(restored.activeSessionIds);
      options.sessionServices.tabs.setSessionTabIds(restored.sessionTabIds);
      options.sessionServices.tabs.models.restore(restored.sessionTabModels);
    },
    refreshProjectColors: () => options.projectServices.workspace.refreshColors([options.workspace()]),
    workspace: options.workspace,
    loadWorkspaceData: (workspace) => {
      void options.projectServices.tasks.load(workspace);
      void options.projectServices.loadDocuments(workspace);
      void options.projectServices.planLaunches.load(workspace);
      void options.projectServices.workspace.loadPreferences(workspace);
      void options.projectServices.registry.refreshProjectInitialization();
      void options.projectServices.registry.autoCleanProject(workspace);
    },
    canAcceptDroppedAttachments: () => options.questionImages.canAcceptDroppedAttachments(),
    setDragActive: options.setDragActive,
    activeCustomQuestionId: () => options.questionImages.activeCustomQuestionId(),
    addQuestionImagePaths: (id, paths) => options.questionImages.addQuestionImagePaths(id, paths),
    canInsertPromptAttachments: () => (
      (Boolean(options.state.sessionId) || options.draftSessionTabActive())
      && !options.sessionMutationRunning()
      && options.activePendingElicitationKind() !== "question"
    ),
    insertPromptPaths: (paths) => options.promptComposer()?.insertPaths(paths),
    connect: options.connection.connect,
    afterConnect: options.reconcileWorkspace,
    disposeConnection: options.connection.dispose,
    resetAfterDisconnect: options.resetAfterDisconnect,
    reportError: options.reportError,
  });
}
