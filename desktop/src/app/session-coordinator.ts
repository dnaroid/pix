import type { SessionNotification } from "@agentclientprotocol/sdk";
import { agentControlStateFromSessionState, agentControlStopReasonFromSessionState } from "../lib/agent-control";
import type { SessionStateNotification } from "../lib/session-state";
import type { ActiveSessionState } from "./active-session-state.svelte";
import type { createDcpCompression } from "./dcp-compression.svelte";
import type { createGitWorkspaceStore } from "./git-workspace.svelte";
import type { createPromptRuntime } from "./prompt-runtime.svelte";
import type { createRegistryStore } from "./registry.svelte";
import type { createSessionActivityStore } from "./session-activity.svelte";
import type { createSessionHistory } from "./session-history.svelte";
import type { createSessionMetadataStore } from "./session-metadata.svelte";
import type { createSessionRuntimeStore } from "./session-runtime.svelte";
import type { createSessionUpdateBatcher } from "./session-update-batcher";
import type { LspOnboardingStore } from "./lsp-onboarding.svelte";
import type { QuotaWaitStore } from "./quota-wait.svelte";
import type { HeadsUpStore } from "./heads-up.svelte";
import type { BtwStore } from "./btw.svelte";
import type { BackgroundJobsStore } from "./background-jobs.svelte";

type DcpCompression = ReturnType<typeof createDcpCompression>;
type GitWorkspace = ReturnType<typeof createGitWorkspaceStore>;
type PromptRuntime = ReturnType<typeof createPromptRuntime>;
type RegistryStore = ReturnType<typeof createRegistryStore>;
type SessionActivity = ReturnType<typeof createSessionActivityStore>;
type SessionMetadata = ReturnType<typeof createSessionMetadataStore>;
type SessionRuntime = ReturnType<typeof createSessionRuntimeStore>;
type SessionUpdates = ReturnType<typeof createSessionUpdateBatcher>;

type SessionCoordinatorOptions = {
  state: ActiveSessionState;
  closeProjectSelector: () => void;
  closeSessionSelector: () => void;
  clearCommandPicker: () => void;
  cancelAllPendingElicitations: () => void;
  cancelPendingElicitationForSession: (sessionId: string) => void;
  setOperationRunning: (running: boolean) => void;
  runtime: SessionRuntime;
  activity: SessionActivity;
  history: ReturnType<typeof createSessionHistory>;
  registry: RegistryStore;
  git: GitWorkspace;
  metadata: SessionMetadata;
  prompts: PromptRuntime;
  lspOnboarding: LspOnboardingStore;
  dcp: DcpCompression;
  updates: SessionUpdates;
  quotaWait: QuotaWaitStore;
  headsUp?: HeadsUpStore;
  btw?: BtwStore;
  backgroundJobs?: BackgroundJobsStore;
};

export function createSessionCoordinator(options: SessionCoordinatorOptions) {
  function resetAfterDisconnect(keepSelection = false): void {
    options.updates.reset();
    options.history.reset();
    options.closeProjectSelector();
    options.closeSessionSelector();
    options.clearCommandPicker();
    options.cancelAllPendingElicitations();
    if (!keepSelection) options.state.setSessionId(null);
    else options.state.setRuntimeReady(false);
    options.runtime.reset();
    options.state.clearSessionTranscripts();
    options.activity.resetAfterDisconnect();
    options.registry.reset();
    options.git.setResolveRunning(false);
    options.metadata.reset();
    options.prompts.reset();
    options.lspOnboarding.reset();
    options.dcp.reset();
    options.quotaWait.reset();
    options.headsUp?.reset();
    options.btw?.reset();
    options.backgroundJobs?.reset();
    if (!keepSelection) options.state.resetContent();
    options.setOperationRunning(false);
  }

  function handleUpdate(notification: SessionNotification): void {
    if (options.activity.isForgotten(notification.sessionId)) return;
    if (options.metadata.handle(notification)) return;
    options.updates.enqueue(notification);
  }

  function handleState(notification: SessionStateNotification): void {
    if (options.btw?.handleSessionState(notification)) return;
    if (options.headsUp?.handleSessionState(notification)) return;
    if (options.backgroundJobs?.handleSessionState(notification)) return;
    if (options.quotaWait.handleSessionState(notification)) return;
    if (options.runtime.handleSessionState(notification)) return;
    const agentControlState = agentControlStateFromSessionState(notification);
    if (agentControlState) {
      options.prompts.handleAgentControlStatePush(notification.sessionId, agentControlState,
        agentControlStopReasonFromSessionState(notification));
      return;
    }
    if (options.registry.handleSessionState(notification)) return;
    if (options.lspOnboarding.handleSessionState(notification)) return;
    options.activity.handle(notification);
  }

  function refreshActiveModelUsage(): void {
    const sessionId = options.state.sessionId;
    if (sessionId) void options.runtime.refreshStatus(sessionId, true);
  }

  async function refreshActiveDcpStats(): Promise<void> {
    const sessionId = options.state.sessionId;
    if (sessionId) await options.runtime.refreshDcpStats(sessionId);
  }

  async function refreshActiveSessionUsage(): Promise<void> {
    const sessionId = options.state.sessionId;
    if (sessionId) await options.runtime.refreshSessionUsage(sessionId);
  }

  async function refreshActiveClaudeLimits(): Promise<void> {
    const sessionId = options.state.sessionId;
    if (sessionId) await options.runtime.refreshClaudeLimits(sessionId);
  }

  function clearActivity(sessionId: string): void {
    options.activity.clear(sessionId);
    options.metadata.clear(sessionId);
    options.prompts.clearSession(sessionId);
    options.lspOnboarding.clearSession(sessionId);
  }

  function forgetRuntime(sessionId: string): void {
    options.updates.discardSession(sessionId);
    options.history.forget(sessionId);
    options.activity.markForgotten(sessionId);
    options.cancelPendingElicitationForSession(sessionId);
    options.runtime.forget(sessionId);
    options.dcp.clear(sessionId);
    options.quotaWait.clearSession(sessionId);
    options.headsUp?.clearSession(sessionId);
    options.btw?.clearSession(sessionId);
    options.backgroundJobs?.clearSession(sessionId);
  }

  return {
    resetAfterDisconnect,
    handleUpdate,
    handleState,
    refreshActiveModelUsage,
    refreshActiveDcpStats,
    refreshActiveSessionUsage,
    refreshActiveClaudeLimits,
    clearActivity,
    resetActivity: options.activity.reset,
    openActivity: options.activity.open,
    beginActivityRequest: options.activity.beginRequest,
    completeActivityRequest: options.activity.completeRequest,
    cancelActivityRequest: options.activity.cancelRequest,
    forgetRuntime,
  };
}
