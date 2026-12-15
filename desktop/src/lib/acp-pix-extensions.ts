import type { ContentBlock, SessionConfigOption, SessionUpdate } from "@agentclientprotocol/sdk";
import { REGISTRY_GIT_NETWORK_TIMEOUT_MS, REGISTRY_LOCK_STALE_MS } from "../../../acp/src/registry/lock-timing";
import { BTW_METHOD, parseBtwCommand, parseBtwState, type BtwCommand, type BtwState } from "../../../acp/src/btw/contract";
import { isAgentControlState, isStopReason, type AgentControlAction } from "./agent-control";
import {
  parseRegistryDiff,
  parseRegistrySnapshot,
  type RegistryActionRequest,
  type RegistryDiff,
  type RegistryDiffTarget,
  type RegistryResourceType,
  type RegistrySnapshot,
} from "./registry";
import {
  PIX_REGISTRY_PROPAGATE_METHOD,
  parseRegistryPropagationReport,
  type RegistryPropagateRequest,
  type RegistryPropagationReport,
} from "../../../acp/src/acp/registry-propagation-contract";
import { PIX_USAGE_STATS_METHOD, type UsageSourceId, type UsageStatsResponse } from "../../../acp/src/acp/usage-stats-contract";
import { parseUsageStatsResponse } from "./usage-stats-parser";
import {
  PIX_PLAN_LAUNCHES_METHOD,
  parsePlanLaunchesResponse,
  type PlanLaunches,
  type PlanLaunchesRequest,
} from "../../../acp/src/acp/plan-launches-contract";
import {
  PIX_SUPERVISOR_HANDOVER_METHOD,
  PIX_SUPERVISOR_MANDATE_METHOD,
  PIX_SUPERVISOR_OPEN_METHOD,
  parseSupervisorHandoverResponse,
  parseSupervisorMandateResponse,
  parseSupervisorOpenResponse,
  type SupervisorHandoverResponse,
  type SupervisorMandatePatch,
  type SupervisorMandateResponse,
  type SupervisorOpenResponse,
} from "../../../acp/src/acp/supervisor-contract";
import {
  PIX_SUBAGENT_FORK_SESSION_METHOD,
  PIX_SUBAGENT_OPEN_SESSION_METHOD,
  PIX_SUBAGENT_SESSION_STATE_METHOD,
} from "../../../acp/src/acp/subagent-sessions-contract";
import { parseSubagentSessionState, subagentSessionLink, type SubagentSessionLink, type SubagentSessionState } from "./session-subagent-link";
import { isRecord, parseClaudeQuotaRefresh, parseLspSnapshot, parseModelUsageStatus, parseQueueState, parseQueuedUserMessage, parseRuntimeStatus, parseSessionUsageStatus } from "./acp-response-parsers";
import type {
  AgentControlStatus,
  AutocompleteSettings,
  ClaudeQuotaRefreshStatus,
  DcpStatsStatus,
  DraftSessionConfig,
  ForkMessage,
  LazySessionHistory,
  LazySessionImage,
  LspAction,
  LspSnapshot,
  PromptFileImage,
  QueuedUserMessage,
  QueueAction,
  QueueItem,
  QueueState,
  RuntimeStatus,
  SessionUsageStatus,
  UserMessageAction,
  UserMessageActionResult,
} from "./acp-client-types";

export const SELECTION_ASSIST_DELTA_METHOD = "pix/selection/assist_delta";
export const FILE_ANNOTATE_PROGRESS_METHOD = "pix/file/annotate_progress";
export interface FileAnnotationProgress {
  readonly summary?: string;
  /** Notes of the part that just finished. */
  readonly annotations?: readonly FileAnnotation[];
  readonly completedParts: number;
  readonly totalParts: number;
}
export type SelectionAssistDelta = { readonly text: string } | { readonly reset: true };
export interface SelectionAssistRequest {
  readonly requestId?: string;
  readonly cwd: string;
  readonly action: "explain" | "translate";
  readonly text: string;
  readonly context?: string;
  readonly path?: string;
}
export interface FileAnnotateRequest {
  readonly cwd: string;
  readonly text: string;
  readonly path?: string;
  /** Skip ACP's `.pi/explanations` caches and explain again. */
  readonly refresh?: boolean;
  readonly requestId?: string;
}
export interface FileAnnotation { readonly line: number; readonly text: string }
export interface FileAnnotations {
  /** Module summary shown above the first line. */
  readonly summary: string;
  readonly annotations: readonly FileAnnotation[];
  readonly language: string;
  /** Lines the model saw; a very large file is annotated from its beginning. */
  readonly annotatedLines: number;
  readonly totalLines: number;
  /** Large files are explained in parallel parts; failed parts leave gaps. */
  readonly parts: number;
  readonly failedParts: number;
  /** Served from the project cache for this exact source. */
  readonly cached: boolean;
}
export interface DocumentTranslateRequest {
  readonly requestId?: string;
  readonly cwd: string;
  readonly text: string;
  readonly path?: string;
  /** Ignore cached chunks and translate everything again. */
  readonly refresh?: boolean;
}
export interface DocumentTranslation {
  readonly text: string;
  readonly language: string;
  readonly chunks: number;
  readonly cachedChunks: number;
}
export interface ModelSetupRoles { readonly main: string; readonly fast: string; readonly strong: string }
export interface ModelSetupStatus {
  readonly configured: boolean;
  readonly models: readonly { ref: string; label: string; vision: boolean; audio?: boolean }[];
  readonly suggested: ModelSetupRoles | undefined;
  readonly current: ModelSetupRoles | undefined;
  readonly slots: readonly ModelSetupSlot[];
  readonly currentSlots: Readonly<Record<string, string>>;
  readonly currentLists: Readonly<Record<string, readonly string[]>>;
  readonly currentThinking: Readonly<Record<string, string>>;
  readonly currentSearch: ModelSetupSearch | undefined;
}
export interface ModelSetupSlot {
  readonly id: string; readonly label: string; readonly group: string; readonly role: keyof ModelSetupRoles;
  readonly file?: "pix" | "suite" | "desktop";
  readonly optional?: boolean; readonly vision?: boolean; readonly audio?: boolean;
  readonly parent?: string; readonly list?: boolean; readonly thinking?: boolean; readonly openrouter?: boolean;
  readonly emptyLabel?: string; readonly thinkingDefaultLabel?: string;
}
export interface ModelSetupSearch {
  readonly provider: "openrouter" | "ollama"; readonly model: string; readonly vectorSize: number;
  readonly knowledgeModel?: string; readonly reranker?: string;
}

export type AcpRequest = <Response>(
  method: string,
  params: unknown,
  timeoutMs?: number | null,
  signal?: AbortSignal,
) => Promise<Response>;

export class AcpPixExtensions {
  constructor(private readonly request: AcpRequest) {}

  async btw(sessionId: string, command: BtwCommand): Promise<BtwState> {
    return parseBtwState(await this.request<unknown>(BTW_METHOD, { ...parseBtwCommand(command), sessionId }));
  }

  async draftConfig(
    cwd: string,
    selection?: DraftSessionConfig,
    refreshModelUsage = false,
    includeUsageCache = false,
    includeSkills = false,
  ): Promise<{
    configOptions: SessionConfigOption[];
    skills?: { name: string; description: string }[];
    modelUsageRefresh: RuntimeStatus["modelUsageRefresh"];
    modelUsage?: RuntimeStatus["modelUsage"];
    modelUsageCredentialPending?: true;
    usageCache?: { scope: string; routeScopes?: Record<string, string>; snapshots: NonNullable<RuntimeStatus["modelUsage"]>[] };
    usageCacheInvalidated?: true;
    usageCacheScope?: string;
    modelRoutingEnabled: boolean;
    modelRoutingDefault: boolean;
  }> {
    const response = await this.request<unknown>("pix/session/draft_config", {
      cwd,
      ...(selection ? {
        modelRef: selection.modelRef,
        ...(selection.thinkingLevel ? { thinkingLevel: selection.thinkingLevel } : {}),
      } : {}),
      ...(refreshModelUsage ? { refreshModelUsage: true } : {}),
      ...(includeUsageCache ? { includeUsageCache: true } : {}),
      ...(includeSkills ? { includeSkills: true } : {}),
    });
    if (!isRecord(response) || !Array.isArray(response.configOptions)) {
      throw new Error("pix/session/draft_config returned an invalid response");
    }
    const runtime = parseRuntimeStatus({
      ...response,
      sessionId: "draft",
      modelUsageRefresh: response.modelUsageRefresh ?? "skipped",
    });
    let usageCache: { scope: string; routeScopes?: Record<string, string>; snapshots: NonNullable<RuntimeStatus["modelUsage"]>[] } | undefined;
    if (response.usageCache !== undefined) {
      const cache = response.usageCache;
      if (!isRecord(cache) || typeof cache.scope !== "string" || !/^[a-f0-9]{64}$/.test(cache.scope)
        || !Array.isArray(cache.snapshots) || cache.snapshots.length > 2048) throw new Error("invalid Pix usage cache");
      const snapshots = cache.snapshots.map(parseModelUsageStatus);
      if (snapshots.some((snapshot) => snapshot.stale !== true)) throw new Error("invalid Pix usage cache freshness");
      if (cache.routeScopes !== undefined && (!isRecord(cache.routeScopes) || Object.keys(cache.routeScopes).length > 128
        || Object.values(cache.routeScopes).some((scope) => typeof scope !== "string" || !/^[a-f0-9]{64}$/.test(scope)))) throw new Error("invalid Pix usage cache routes");
      usageCache = { scope: cache.scope, snapshots, ...(cache.routeScopes ? { routeScopes: cache.routeScopes as Record<string, string> } : {}) };
    }
    if (response.usageCacheInvalidated !== undefined && response.usageCacheInvalidated !== true) throw new Error("invalid Pix usage cache invalidation");
    if (response.usageCacheScope !== undefined && (typeof response.usageCacheScope !== "string" || !/^[a-f0-9]{64}$/.test(response.usageCacheScope))) throw new Error("invalid Pix usage cache scope");
    if (response.skills !== undefined && (!Array.isArray(response.skills) || !response.skills.every((skill) =>
      isRecord(skill) && typeof skill.name === "string" && typeof skill.description === "string"))) {
      throw new Error("invalid Pix draft skill catalogue");
    }
    return {
      configOptions: response.configOptions as SessionConfigOption[],
      ...(Array.isArray(response.skills) ? { skills: response.skills as { name: string; description: string }[] } : {}),
      modelUsageRefresh: runtime.modelUsageRefresh,
      ...(runtime.modelUsage ? { modelUsage: runtime.modelUsage } : {}),
      ...(runtime.modelUsageCredentialPending ? { modelUsageCredentialPending: true } : {}),
      ...(usageCache ? { usageCache } : {}),
      ...(response.usageCacheInvalidated === true ? { usageCacheInvalidated: true } : {}),
      ...(typeof response.usageCacheScope === "string" ? { usageCacheScope: response.usageCacheScope } : {}),
      modelRoutingEnabled: response.modelRoutingEnabled === true,
      modelRoutingDefault: response.modelRoutingDefault === true,
    };
  }

  async routeModel(
    cwd: string,
    prompt: string,
    attachmentCount: number,
    signal?: AbortSignal,
  ): Promise<{ tierId: string; modelRef: string; thinkingLevel: string; fallback: boolean; routerModelRef?: string }> {
    const response = await this.request<unknown>(
      "pix/model/route",
      { cwd, prompt, attachmentCount },
      null,
      signal,
    );
    if (
      !isRecord(response)
      || typeof response.tierId !== "string"
      || typeof response.modelRef !== "string"
      || typeof response.thinkingLevel !== "string"
      || typeof response.fallback !== "boolean"
    ) {
      throw new Error("pix/model/route returned an invalid response");
    }
    return {
      tierId: response.tierId,
      modelRef: response.modelRef,
      thinkingLevel: response.thinkingLevel,
      fallback: response.fallback,
      ...(typeof response.routerModelRef === "string" ? { routerModelRef: response.routerModelRef } : {}),
    };
  }

  async modelRoutingStatus(cwd: string): Promise<{ enabled: boolean; default: boolean }> {
    const response = await this.request<unknown>("pix/model/routing_status", { cwd });
    if (!isRecord(response) || typeof response.enabled !== "boolean" || typeof response.default !== "boolean") {
      throw new Error("pix/model/routing_status returned an invalid response");
    }
    return { enabled: response.enabled, default: response.default };
  }

  async sessionHistory(sessionId: string, full = false, cursor?: string): Promise<LazySessionHistory> {
    let params: { sessionId: string; full?: true; cursor?: string } = { sessionId };
    if (full) params = { sessionId, full: true };
    else if (cursor) params = { sessionId, cursor };
    const response = await this.request<unknown>(
      "pix/session/history",
      params,
      null,
    );
    if (!isRecord(response) || !Array.isArray(response.updates) || !Array.isArray(response.deferredToolCallIds)) {
      throw new Error("pix/session/history returned an invalid response");
    }
    const updates: SessionUpdate[] = [];
    for (const update of response.updates) {
      if (!isRecord(update) || typeof update.sessionUpdate !== "string") {
        throw new Error("pix/session/history returned an invalid update");
      }
      updates.push(update as unknown as SessionUpdate);
    }
    const deferredToolCallIds: string[] = [];
    for (const toolCallId of response.deferredToolCallIds) {
      if (typeof toolCallId !== "string") throw new Error("pix/session/history returned an invalid deferred tool id");
      deferredToolCallIds.push(toolCallId);
    }
    if (response.cursor !== undefined && typeof response.cursor !== "string") {
      throw new Error("pix/session/history returned an invalid cursor");
    }
    return {
      updates,
      deferredToolCallIds,
      ...(typeof response.cursor === "string" ? { cursor: response.cursor } : {}),
    };
  }

  async sessionSkillReads(sessionId: string, signal: AbortSignal): Promise<string[] | null> {
    const response = await this.request<unknown>("pix/session/skill_reads", { sessionId }, null, signal);
    if (response === null) return null;
    if (!Array.isArray(response) || response.some((name) => typeof name !== "string")) {
      throw new Error("pix/session/skill_reads returned an invalid response");
    }
    return response;
  }

  async toolResult(sessionId: string, toolCallId: string): Promise<SessionUpdate> {
    const response = await this.request<unknown>("pix/session/tool_result", { sessionId, toolCallId }, null);
    if (!isRecord(response) || !isRecord(response.update) || typeof response.update.sessionUpdate !== "string") {
      throw new Error("pix/session/tool_result returned an invalid response");
    }
    return response.update as unknown as SessionUpdate;
  }

  async sessionImage(sessionId: string, imageId: string): Promise<LazySessionImage> {
    const response = await this.request<unknown>("pix/session/image", { sessionId, imageId }, null);
    if (!isRecord(response) || typeof response.data !== "string" || typeof response.mimeType !== "string") {
      throw new Error("pix/session/image returned an invalid response");
    }
    return { data: response.data, mimeType: response.mimeType };
  }

  async forkMessages(sessionId: string): Promise<ForkMessage[]> {
    return this.messageList("pix/session/fork_messages", sessionId);
  }

  async branchUserMessages(sessionId: string): Promise<ForkMessage[]> {
    return this.messageList("pix/session/branch_user_messages", sessionId, null);
  }

  async agentControl(sessionId: string, action: AgentControlAction): Promise<AgentControlStatus> {
    const response = await this.request<unknown>("pix/session/agent_control", { sessionId, action }, null);
    if (!isRecord(response) || typeof response.sessionId !== "string" || !isAgentControlState(response.state)) {
      throw new Error("pix/session/agent_control returned an invalid response");
    }
    const stopReason = response.stopReason;
    if (stopReason !== undefined && !isStopReason(stopReason)) {
      throw new Error("pix/session/agent_control returned an invalid stop reason");
    }
    return {
      sessionId: response.sessionId,
      state: response.state,
      ...(stopReason === undefined ? {} : { stopReason }),
    };
  }

  async runtimeStatus(sessionId: string, refreshModelUsage = false): Promise<RuntimeStatus> {
    return parseRuntimeStatus(await this.request<unknown>("pix/session/runtime_status", { sessionId, refreshModelUsage }));
  }

  async dcpStats(sessionId: string): Promise<DcpStatsStatus> {
    const response = await this.request<unknown>("pix/session/dcp_stats", { sessionId });
    if (!isRecord(response) || typeof response.sessionId !== "string" || (response.dcpStats !== undefined && typeof response.dcpStats !== "string")) {
      throw new Error("pix/session/dcp_stats returned an invalid response");
    }
    return { sessionId: response.sessionId, ...(typeof response.dcpStats === "string" ? { dcpStats: response.dcpStats } : {}) };
  }

  /** Retained per-source usage snapshots; collection continues in the background. */
  async usageStats(cwd: string, options: { sources?: readonly UsageSourceId[]; refresh?: boolean } = {}): Promise<UsageStatsResponse> {
    return parseUsageStatsResponse(await this.request<unknown>(PIX_USAGE_STATS_METHOD, {
      cwd,
      ...(options.sources ? { sources: [...options.sources] } : {}),
      ...(options.refresh ? { refresh: true } : {}),
    }));
  }

  /** Register (or reuse) a read-only viewer for a sub-agent of `sessionId`. */
  async openSubagentSession(sessionId: string, runDir: string, agentId: string): Promise<SubagentSessionState & { sessionId: string; link: SubagentSessionLink }> {
    const response = await this.request<unknown>(PIX_SUBAGENT_OPEN_SESSION_METHOD, { sessionId, runDir, agentId });
    const state = parseSubagentSessionState(response, PIX_SUBAGENT_OPEN_SESSION_METHOD);
    const link = isRecord(response) ? subagentSessionLink({ "pix.subagent": response.link }) : undefined;
    if (!isRecord(response) || typeof response.sessionId !== "string" || !response.sessionId || !link) {
      throw new Error(`${PIX_SUBAGENT_OPEN_SESSION_METHOD} returned an invalid response`);
    }
    return { sessionId: response.sessionId, link, ...state };
  }

  async subagentSessionState(sessionId: string): Promise<SubagentSessionState> {
    return parseSubagentSessionState(
      await this.request<unknown>(PIX_SUBAGENT_SESSION_STATE_METHOD, { sessionId }),
      PIX_SUBAGENT_SESSION_STATE_METHOD,
    );
  }

  /** Continue a viewer in a new ordinary session forked from a snapshot. */
  async forkSubagentSession(sessionId: string): Promise<string> {
    const response = await this.request<unknown>(PIX_SUBAGENT_FORK_SESSION_METHOD, { sessionId }, 120_000);
    if (!isRecord(response) || typeof response.sessionId !== "string" || !response.sessionId) {
      throw new Error(`${PIX_SUBAGENT_FORK_SESSION_METHOD} returned an invalid response`);
    }
    return response.sessionId;
  }

  async sessionUsage(sessionId: string): Promise<SessionUsageStatus> {
    return parseSessionUsageStatus(await this.request<unknown>("pix/session/usage", { sessionId }, null));
  }

  /**
   * Manual Claude Code quota refresh. Must outlive the bounded headless
   * Claude CLI child plus the credential reread and quota query that follow.
   */
  async claudeQuotaRefresh(sessionId: string): Promise<ClaudeQuotaRefreshStatus> {
    return parseClaudeQuotaRefresh(await this.request<unknown>("pix/session/claude_quota_refresh", { sessionId }, 180_000));
  }

  async lspControl(
    sessionId: string,
    action: LspAction = "status",
    id?: string,
    root?: string,
  ): Promise<LspSnapshot> {
    return parseLspSnapshot(await this.request<unknown>("pix/session/lsp_control", {
      sessionId,
      action,
      ...(id === undefined ? {} : { id }),
      ...(root === undefined ? {} : { root }),
    }, null));
  }

  async bash(
    sessionId: string,
    command: string,
    excludeFromContext: boolean,
    displayText: string,
  ): Promise<void> {
    await this.request("pix/session/bash", {
      sessionId,
      command,
      excludeFromContext,
      displayText,
    }, null);
  }

  async clearTodos(sessionId: string): Promise<void> {
    await this.request("pix/session/clear_todos", { sessionId }, null);
  }

  async userMessageAction(sessionId: string, entryId: string, action: UserMessageAction): Promise<UserMessageActionResult> {
    const response = await this.request<unknown>("pix/session/user_message_action", { sessionId, entryId, action }, null);
    if (!isRecord(response) || (response.status !== "ok" && response.status !== "warning" && response.status !== "cancelled")) {
      throw new Error("pix/session/user_message_action returned an invalid response");
    }
    return {
      status: response.status,
      ...(typeof response.editorText === "string" ? { editorText: response.editorText } : {}),
      ...(typeof response.revertedChanges === "number" ? { revertedChanges: response.revertedChanges } : {}),
      ...(typeof response.changedFiles === "number" ? { changedFiles: response.changedFiles } : {}),
      ...(typeof response.warning === "string" ? { warning: response.warning } : {}),
    };
  }

  reloadSession(sessionId: string): Promise<{ configOptions: SessionConfigOption[] }> {
    return this.configOptions("pix/session/reload", { sessionId });
  }

  async enhancePrompt(sessionId: string, draft: string): Promise<string> {
    const response = await this.request<unknown>("pix/prompt/enhance", { sessionId, draft }, null);
    if (!isRecord(response) || typeof response.prompt !== "string" || response.prompt.trim().length === 0) {
      throw new Error("pix/prompt/enhance returned an invalid response");
    }
    return response.prompt;
  }

  async fileMentions(cwd: string, query: string, signal?: AbortSignal): Promise<import("../../../src/file-mentions").FileMentionMatch[]> {
    const response = await this.request<unknown>("pix/files/complete", { cwd, query }, null, signal);
    if (!isRecord(response) || !Array.isArray(response.matches) || response.matches.some((item: unknown) => !isRecord(item) || typeof item.path !== "string" || typeof item.directory !== "boolean")) {
      throw new Error("pix/files/complete returned an invalid response");
    }
    return response.matches as import("../../../src/file-mentions").FileMentionMatch[];
  }

  async selectionAssist(request: SelectionAssistRequest, signal?: AbortSignal): Promise<string> {
    const response = await this.request<unknown>("pix/selection/assist", { ...request }, 90_000, signal);
    if (!isRecord(response) || typeof response.text !== "string" || response.text.trim().length === 0) {
      throw new Error("pix/selection/assist returned an invalid response");
    }
    return response.text;
  }

  async annotateFile(request: FileAnnotateRequest, signal?: AbortSignal): Promise<FileAnnotations> {
    const response = await this.request<unknown>("pix/file/annotate", { ...request }, null, signal);
    if (
      !isRecord(response) || typeof response.summary !== "string" || !Array.isArray(response.annotations) || typeof response.language !== "string"
      || typeof response.cached !== "boolean"
      || typeof response.annotatedLines !== "number" || typeof response.totalLines !== "number"
      || typeof response.parts !== "number" || typeof response.failedParts !== "number"
      || response.annotations.some((item: unknown) => !isRecord(item) || !Number.isInteger(item.line) || typeof item.text !== "string")
    ) {
      throw new Error("pix/file/annotate returned an invalid response");
    }
    return {
      summary: response.summary,
      annotations: (response.annotations as Record<string, unknown>[]).map((item) => ({ line: item.line as number, text: item.text as string })),
      language: response.language, annotatedLines: response.annotatedLines, totalLines: response.totalLines,
      parts: response.parts, failedParts: response.failedParts, cached: response.cached,
    };
  }

  async translateDocument(request: DocumentTranslateRequest, signal?: AbortSignal): Promise<DocumentTranslation> {
    // Long documents translate chunk by chunk; the caller cancels, so no fixed timeout.
    const response = await this.request<unknown>("pix/document/translate", { ...request }, null, signal);
    if (
      !isRecord(response) || typeof response.text !== "string" || typeof response.language !== "string"
      || typeof response.chunks !== "number" || typeof response.cachedChunks !== "number"
    ) {
      throw new Error("pix/document/translate returned an invalid response");
    }
    return { text: response.text, language: response.language, chunks: response.chunks, cachedChunks: response.cachedChunks };
  }

  async gitAssist(cwd: string, kind: "review" | "commit-message", diff: string): Promise<string> {
    const response = await this.request<unknown>("pix/git/assist", { cwd, kind, diff }, null);
    if (!isRecord(response) || typeof response.text !== "string" || response.text.trim().length === 0) {
      throw new Error("pix/git/assist returned an invalid response");
    }
    return response.text;
  }

  importSession(sessionId: string, path: string): Promise<{ configOptions: SessionConfigOption[] }> {
    return this.configOptions("pix/session/import", { sessionId, path });
  }

  async requestHistory(sessionId: string): Promise<string[]> {
    const response = await this.request<unknown>("pix/request-history", { sessionId }, null);
    if (!isRecord(response) || !Array.isArray(response.entries) || response.entries.some((entry) => typeof entry !== "string")) {
      throw new Error("pix/request-history returned an invalid response");
    }
    return response.entries as string[];
  }

  /** ACP-owned plan-launch records; every response is the full project snapshot. */
  async planLaunches(request: PlanLaunchesRequest): Promise<PlanLaunches> {
    return parsePlanLaunchesResponse(await this.request<unknown>(PIX_PLAN_LAUNCHES_METHOD, request));
  }

  /** Open (or create on first use) the project's single supervisor session (0077). */
  async openSupervisor(cwd: string, fresh = false): Promise<SupervisorOpenResponse> {
    return parseSupervisorOpenResponse(await this.request<unknown>(PIX_SUPERVISOR_OPEN_METHOD, { cwd, ...(fresh ? { fresh } : {}) }, 120_000));
  }

  /** Hand a session over to the project supervisor (`managed` mode) or take it back. */
  async supervisorHandover(cwd: string, sessionId: string, supervised: boolean): Promise<SupervisorHandoverResponse> {
    return parseSupervisorHandoverResponse(await this.request<unknown>(PIX_SUPERVISOR_HANDOVER_METHOD, { cwd, sessionId, supervised }));
  }

  /** Read (no patch) or change the saved supervisor mandate; returns the mandate and live counters. */
  async supervisorMandate(cwd: string, patch?: SupervisorMandatePatch): Promise<SupervisorMandateResponse> {
    return parseSupervisorMandateResponse(await this.request<unknown>(PIX_SUPERVISOR_MANDATE_METHOD, patch ? { cwd, patch } : { cwd }));
  }

  async queueState(sessionId: string): Promise<QueueState> {
    return parseQueueState(await this.request<unknown>("pix/session/queue_state", { sessionId }, null));
  }

  async registryAction(cwd: string, action: RegistryActionRequest, signal?: AbortSignal): Promise<RegistrySnapshot> {
    const response = await this.request<unknown>("pix/registry/action", { cwd, ...action }, registryActionTimeoutMs(action), signal);
    if (!isRecord(response)) throw new Error("pix/registry/action returned an invalid response");
    const snapshot = parseRegistrySnapshot(response.snapshot);
    if (!snapshot) throw new Error("pix/registry/action returned an invalid registry snapshot");
    return snapshot;
  }

  /** Applies clean registry updates in other known projects (decision 0081). */
  async registryPropagate(request: RegistryPropagateRequest, signal?: AbortSignal): Promise<RegistryPropagationReport> {
    const report = parseRegistryPropagationReport(
      await this.request<unknown>(PIX_REGISTRY_PROPAGATE_METHOD, request, REGISTRY_MUTATION_TIMEOUT_MS, signal));
    if (!report) throw new Error(`${PIX_REGISTRY_PROPAGATE_METHOD} returned an invalid report`);
    return report;
  }

  /**
   * Read-only file-by-file review. Compare (default): registry copy (old side)
   * against the local project copy (new side). A `merge` intent previews the
   * three-way merge: local copy (old side) against the merge result. Never
   * writes either side.
   */
  async registryDiff(cwd: string, target: RegistryDiffTarget): Promise<RegistryDiff> {
    const mode = target.intent === "merge" ? "merge" : "compare";
    const params = target.type === "project"
      ? { cwd, mode, type: "project", artifact: target.artifact }
      : { cwd, mode, type: target.type, name: target.name };
    const response = await this.request<unknown>("pix/registry/diff", params, null);
    if (!isRecord(response)) throw new Error("pix/registry/diff returned an invalid response");
    const diff = parseRegistryDiff(response);
    if (!diff) throw new Error("pix/registry/diff returned an invalid registry diff");
    return diff;
  }

  async queueMessage(
    sessionId: string,
    prompt: readonly ContentBlock[],
    displayText: string,
    fileImages: readonly PromptFileImage[] = [],
    restoreSupervisorDigest?: string,
  ): Promise<{ disposition: "steering" | "auto"; itemId: string }> {
    const response = await this.request<unknown>("pix/session/queue_message", {
      sessionId,
      prompt,
      displayText,
      ...(fileImages.length || restoreSupervisorDigest ? { _meta: {
        ...(fileImages.length ? { "pix.fileImages": fileImages } : {}),
        ...(restoreSupervisorDigest ? { "pix.restoreSupervisorDigest": restoreSupervisorDigest } : {}),
      } } : {}),
    }, null);
    if (!isRecord(response) || !["steering", "auto"].includes(String(response.disposition)) || typeof response.itemId !== "string") {
      throw new Error("pix/session/queue_message returned an invalid response");
    }
    return { disposition: response.disposition as "steering" | "auto", itemId: response.itemId };
  }

  async deferMessage(
    sessionId: string,
    prompt: readonly ContentBlock[],
    displayText: string,
    fileImages: readonly PromptFileImage[] = [],
  ): Promise<{ itemId: string }> {
    const response = await this.request<unknown>("pix/session/defer_message", {
      sessionId,
      prompt,
      displayText,
      ...(fileImages.length > 0 ? { _meta: { "pix.fileImages": fileImages } } : {}),
    }, null);
    if (!isRecord(response) || response.disposition !== "deferred" || typeof response.itemId !== "string") {
      throw new Error("pix/session/defer_message returned an invalid response");
    }
    return { itemId: response.itemId };
  }

  async forkMessage(
    sessionId: string,
    prompt: readonly ContentBlock[],
    displayText: string,
    fileImages: readonly PromptFileImage[] = [],
  ): Promise<{ itemId: string }> {
    const response = await this.request<unknown>("pix/session/fork_message", {
      sessionId, prompt, displayText,
      ...(fileImages.length > 0 ? { _meta: { "pix.fileImages": fileImages } } : {}),
    }, null);
    if (!isRecord(response) || response.disposition !== "fork" || typeof response.itemId !== "string") {
      throw new Error("pix/session/fork_message returned an invalid response");
    }
    return { itemId: response.itemId };
  }

  async queueAction(sessionId: string, item: QueueItem, action: QueueAction): Promise<{
    message?: QueuedUserMessage;
    interruptRequired: boolean;
  }> {
    const response = await this.request<unknown>("pix/session/queue_action", {
      sessionId,
      source: item.source,
      index: item.index,
      text: item.text,
      action,
    }, null);
    if (!isRecord(response)) throw new Error("pix/session/queue_action returned an invalid response");
    const queued = response.message === undefined ? undefined : parseQueuedUserMessage(response.message);
    if (response.message !== undefined && !queued) throw new Error("pix/session/queue_action returned an invalid message");
    return {
      ...(queued ? { message: queued } : {}),
      interruptRequired: response.interruptRequired === true,
    };
  }

  async takeAutoMessage(sessionId: string): Promise<QueuedUserMessage | undefined> {
    const response = await this.request<unknown>("pix/session/take_auto_message", { sessionId }, null);
    if (!isRecord(response)) throw new Error("pix/session/take_auto_message returned an invalid response");
    if (response.message === undefined) return undefined;
    const queued = parseQueuedUserMessage(response.message);
    if (!queued) throw new Error("pix/session/take_auto_message returned an invalid message");
    return queued;
  }

  resumeSessionPath(sessionId: string, path: string): Promise<{ configOptions: SessionConfigOption[] }> {
    return this.configOptions("pix/session/resume_path", { sessionId, path });
  }

  async autocomplete(sessionId: string, draft: string, signal?: AbortSignal): Promise<string> {
    const response = await this.request<unknown>("pix/autocomplete", { sessionId, draft }, 30_000, signal);
    if (!isRecord(response) || typeof response.completion !== "string") {
      throw new Error("pix/autocomplete returned an invalid response");
    }
    return response.completion;
  }

  async autocompleteSettings(sessionId: string): Promise<AutocompleteSettings> {
    const response = await this.request<unknown>("pix/autocomplete/config", { sessionId });
    if (
      !isRecord(response)
      || typeof response.enabled !== "boolean"
      || typeof response.debounceMs !== "number"
      || !Number.isFinite(response.debounceMs)
    ) {
      throw new Error("pix/autocomplete/config returned an invalid response");
    }
    return { enabled: response.enabled, debounceMs: response.debounceMs };
  }

  async modelSetupStatus(): Promise<ModelSetupStatus> {
    const response = await this.request<unknown>("pix/setup/models", {}, 60_000);
    if (!isRecord(response) || typeof response.configured !== "boolean" || !Array.isArray(response.models)) {
      throw new Error("pix/setup/models returned an invalid response");
    }
    const models = response.models.flatMap((m) => isRecord(m) && typeof m.ref === "string" && typeof m.label === "string" ? [{ ref: m.ref, label: m.label, vision: m.vision === true, ...(m.audio === true ? { audio: true } : {}) }] : []);
    const s = response.suggested;
    const suggested = isRecord(s) && typeof s.main === "string" && typeof s.fast === "string" && typeof s.strong === "string"
      ? { main: s.main, fast: s.fast, strong: s.strong } : undefined;
    const c = response.current;
    const current = isRecord(c) && typeof c.main === "string" && typeof c.fast === "string" && typeof c.strong === "string"
      ? { main: c.main, fast: c.fast, strong: c.strong } : undefined;
    const slots = Array.isArray(response.slots)
      ? response.slots.flatMap((x) => isRecord(x) && typeof x.id === "string" && typeof x.label === "string" && typeof x.group === "string"
        && (x.role === "main" || x.role === "fast" || x.role === "strong")
        ? [{ id: x.id, label: x.label, group: x.group, role: x.role, ...(x.optional === true ? { optional: true } : {}), ...(x.vision === true ? { vision: true } : {}), ...(x.audio === true ? { audio: true } : {}), ...(typeof x.parent === "string" ? { parent: x.parent } : {}), ...(x.list === true ? { list: true } : {}), ...(x.thinking === true ? { thinking: true } : {}), ...(x.openrouter === true ? { openrouter: true } : {}), ...(typeof x.emptyLabel === "string" ? { emptyLabel: x.emptyLabel } : {}), ...(typeof x.thinkingDefaultLabel === "string" ? { thinkingDefaultLabel: x.thinkingDefaultLabel } : {}) } as ModelSetupSlot] : [])
      : [];
    const currentSlots: Record<string, string> = {};
    if (isRecord(response.currentSlots)) {
      for (const [k, v] of Object.entries(response.currentSlots)) if (typeof v === "string") currentSlots[k] = v;
    }
    const currentThinking: Record<string, string> = {};
    if (isRecord(response.currentThinking)) {
      for (const [k, v] of Object.entries(response.currentThinking)) if (typeof v === "string") currentThinking[k] = v;
    }
    const currentLists: Record<string, string[]> = {};
    if (isRecord(response.currentLists)) {
      for (const [k, v] of Object.entries(response.currentLists)) if (Array.isArray(v)) currentLists[k] = v.filter((e): e is string => typeof e === "string");
    }
    const cs = response.currentSearch;
    const currentSearch = isRecord(cs) && (cs.provider === "openrouter" || cs.provider === "ollama") && typeof cs.model === "string" && typeof cs.vectorSize === "number"
      ? { provider: cs.provider, model: cs.model, vectorSize: cs.vectorSize,
          ...(typeof cs.knowledgeModel === "string" ? { knowledgeModel: cs.knowledgeModel } : {}),
          ...(typeof cs.reranker === "string" ? { reranker: cs.reranker } : {}) } as ModelSetupSearch
      : undefined;
    return { configured: response.configured, models, suggested, current, slots, currentSlots, currentLists, currentThinking, currentSearch };
  }

  async applyModelSetup(roles: ModelSetupRoles, overrides: Readonly<Record<string, string | readonly string[]>> = {}, search?: ModelSetupSearch): Promise<void> {
    await this.request<unknown>("pix/setup/models/apply", { ...roles, overrides, ...(search ? { search } : {}) }, 30_000);
  }

  private async messageList(method: string, sessionId: string, timeoutMs: number | null = 30_000): Promise<ForkMessage[]> {
    const response = await this.request<unknown>(method, { sessionId }, timeoutMs);
    if (!isRecord(response) || !Array.isArray(response.messages)) {
      throw new Error(`${method} returned an invalid response`);
    }
    return response.messages.map((message) => {
      if (!isRecord(message) || typeof message.entryId !== "string" || typeof message.text !== "string") {
        throw new Error(`${method} returned an invalid response`);
      }
      return { entryId: message.entryId, text: message.text };
    });
  }

  private async configOptions(method: string, params: unknown): Promise<{ configOptions: SessionConfigOption[] }> {
    const response = await this.request<unknown>(method, params, null);
    if (!isRecord(response)) throw new Error(`${method} returned an invalid response`);
    return {
      configOptions: Array.isArray(response.configOptions)
        ? response.configOptions as SessionConfigOption[]
        : [],
    };
  }
}

/**
 * Read-only catalog refresh must not spin indefinitely, but it must outlast
 * reclaiming a lock left by a killed ACP (stale window) plus one fetch;
 * otherwise every open project reports a timeout after an unclean restart.
 */
export const REGISTRY_REFRESH_TIMEOUT_MS = REGISTRY_LOCK_STALE_MS + REGISTRY_GIT_NETWORK_TIMEOUT_MS + 30_000;
/** Mutations may wait for the shared registry lock and a Git push (180s). */
export const REGISTRY_MUTATION_TIMEOUT_MS = 15 * 60_000;

/**
 * Registry RPCs must always settle so the panel spinner/action mutex is
 * released. Only actions that wait on user dialogs stay unbounded.
 */
export function registryActionTimeoutMs(action: RegistryActionRequest): number | null {
  switch (action.action) {
    case "configure":
    case "project-key":
    case "tags":
      return null;
    case "refresh":
      return REGISTRY_REFRESH_TIMEOUT_MS;
    default:
      return REGISTRY_MUTATION_TIMEOUT_MS;
  }
}
