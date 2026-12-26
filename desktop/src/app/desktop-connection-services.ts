import type {
  CreateElicitationRequest,
  CreateElicitationResponse,
  SessionNotification,
} from "@agentclientprotocol/sdk";
import type { QueueState, QueuedUserMessage } from "../lib/acp-client";
import type { AcpClientHandlers, AcpProjectHandlers, ForkReadyNotification } from "../lib/acp-client-types";
import type { SessionStateNotification } from "../lib/session-state";
import { createConnectionStore } from "./connection.svelte";
import type { DesktopDiagnosticEvent } from "../lib/diagnostic-logging";

type SessionCoordinatorBridge = {
  handleUpdate: (notification: SessionNotification) => void;
  handleState: (notification: SessionStateNotification) => void;
  resetAfterDisconnect: () => void;
  openActivity: (sessionId: string, attachment?: string) => string;
  beginActivityRequest: (owner: string) => void;
  completeActivityRequest: (owner: string, sessionId: string) => void;
  cancelActivityRequest: (owner: string) => void;
};

type PromptRuntimeBridge = {
  handleQueueState: (state: QueueState) => void;
  handleQueueConsumed: (sessionId: string, message: QueuedUserMessage) => void;
};

type WorkspaceSessionStartupBridge = {
  open: () => Promise<void>;
};

type DesktopConnectionServicesOptions = {
  onDisconnect?: () => void;
  openWorkspaceSession?: () => Promise<void>;
  projectForWorkspace?: AcpClientHandlers["projectForWorkspace"];
  workspace: () => string;
  onRegistryChanged?: (generation: number, skills: boolean) => void;
  onSessionCatalogChanged?: (cwd: string) => void;
  sessionCoordinator: () => SessionCoordinatorBridge;
  promptRuntime: () => PromptRuntimeBridge;
  workspaceSessionStartup: () => WorkspaceSessionStartupBridge;
  onForkReady?: (notification: ForkReadyNotification) => void;
  requestElicitation: (request: CreateElicitationRequest, signal?: AbortSignal) => Promise<CreateElicitationResponse>;
  onProjectControl?: AcpProjectHandlers["onProjectControl"];
  setErrorMessage: (message: string | null) => void;
  reportError: (error: unknown) => void;
  recordDiagnostic?: (event: DesktopDiagnosticEvent) => void;
};

export function createProjectEventHandlers(options: Pick<DesktopConnectionServicesOptions,
  "onSessionCatalogChanged" | "sessionCoordinator" | "promptRuntime" | "onForkReady" | "requestElicitation" | "onProjectControl"
>) {
  return {
    onSessionCatalogChanged: options.onSessionCatalogChanged,
    onSessionUpdate: (notification) => options.sessionCoordinator().handleUpdate(notification),
    onSessionState: (notification) => options.sessionCoordinator().handleState(notification),
    onOpenActivity: (sessionId, attachment?: string) => options.sessionCoordinator().openActivity(sessionId, attachment),
    onBeginActivityRequest: (owner) => options.sessionCoordinator().beginActivityRequest(owner),
    onCompleteActivityRequest: (owner, sessionId) => options.sessionCoordinator().completeActivityRequest(owner, sessionId),
    onCancelActivityRequest: (owner) => options.sessionCoordinator().cancelActivityRequest(owner),
    onQueueState: (state) => options.promptRuntime().handleQueueState(state),
    onQueueConsumed: (sessionId, message) => options.promptRuntime().handleQueueConsumed(sessionId, message),
    onForkReady: options.onForkReady,
    onElicitation: options.requestElicitation,
    onProjectControl: options.onProjectControl,
  } satisfies AcpProjectHandlers;
}

export function createDesktopConnectionServices(options: DesktopConnectionServicesOptions) {
  return createConnectionStore({
    ...createProjectEventHandlers(options),
    projectForWorkspace: options.projectForWorkspace,
    workspace: options.workspace,
    onRegistryChanged: options.onRegistryChanged,
    onDisconnect: options.onDisconnect ?? (() => options.sessionCoordinator().resetAfterDisconnect()),
    openWorkspaceSession: options.openWorkspaceSession ?? (() => options.workspaceSessionStartup().open()),
    setErrorMessage: options.setErrorMessage,
    reportError: options.reportError,
    recordDiagnostic: options.recordDiagnostic,
  });
}
