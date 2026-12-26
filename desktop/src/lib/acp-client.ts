import { PROTOCOL_VERSION } from "@agentclientprotocol/sdk";
import { PIX_SESSION_CATALOG_CHANGED_METHOD } from "../../../acp/src/acp/session-catalog-contract";
import { PIX_PROJECT_CONTROL_CAPABILITY, PIX_PROJECT_CONTROL_METHOD } from "../../../acp/src/acp/project-control-contract";
import { PIX_USAGE_STATS_CHANGED_METHOD, type UsageSourceId, type UsageStatsResponse } from "../../../acp/src/acp/usage-stats-contract";
import { parseUsageStatsChangedNotification } from "./usage-stats-parser";
import type {
  ContentBlock,
  CreateElicitationRequest,
  InitializeResponse,
  ListSessionsResponse,
  LoadSessionResponse,
  NewSessionResponse,
  PromptResponse,
  SessionConfigOption,
  SessionNotification,
  SessionUpdate,
  SetSessionConfigOptionResponse,
} from "@agentclientprotocol/sdk";
import type { BtwCommand, BtwState } from "../../../acp/src/btw/contract";
import {
  PIX_SESSION_STATE_METHOD,
  parseSessionStateNotification,
} from "./session-state";
import type { RegistryActionRequest, RegistryDiff, RegistryDiffTarget, RegistryResourceType, RegistrySnapshot } from "./registry";
import type { PlanLaunches, PlanLaunchesRequest } from "../../../acp/src/acp/plan-launches-contract";
import type { RegistryPropagateRequest, RegistryPropagationReport } from "../../../acp/src/acp/registry-propagation-contract";
import type { AgentControlAction } from "./agent-control";
import { isRecord, parseQueueState, parseQueuedUserMessage } from "./acp-response-parsers";
import { AcpIncomingRequestError, AcpJsonRpcConnection } from "./acp-json-rpc";
import { AcpProjectRoutes, type RequestRoute } from "./acp-project-routes";
import { AcpPixExtensions, type ModelSetupRoles, type ModelSetupSearch, type SelectionAssistRequest, type SelectionAssistDelta, type DocumentTranslateRequest, type DocumentTranslation, type FileAnnotateRequest, type FileAnnotations, type FileAnnotationProgress, SELECTION_ASSIST_DELTA_METHOD, FILE_ANNOTATE_PROGRESS_METHOD } from "./acp-pix-extensions";
import { SEARCH_CONFIG_METHOD, SEARCH_QUERY_METHOD, SEARCH_SYNC_METHOD, SEARCH_COMMITS_METHOD, SEARCH_INTENT_METHOD, SEARCH_TASKS_METHOD, type SearchIntentRequest, type SearchIntentResponse, type SearchConfigRequest, type SearchSyncRequest, type SearchStatus, type SearchQueryRequest, type SearchQueryResponse, type SemanticTasksRequest, type SemanticTasksResponse } from "../../../acp/src/search/contract";
import { SEARCH_RAG_METHOD, SEARCH_RAG_DELTA_METHOD, type RagRequest, type RagResponse, type RagProgress } from "../../../acp/src/search/rag-contract";
import { KNOWLEDGE_CHECK_METHOD, isKnowledgeCheckResult, type KnowledgeCheckRequest, type KnowledgeCheckResult } from "../../../acp/src/knowledge/contract";
import { TASK_TYPE_CLASSIFY_METHOD, isClassifiedTaskType, type TaskTypeClassifyRequest, type TaskTypeClassifyResponse } from "../../../acp/src/tasks/type-classification-contract";
import type { CommitSearchRequest, CommitSearchResponse } from "../../../acp/src/search/contract";
import { SEARCH_INDEX_METHOD, type SearchIndexRequest, type SearchIndexResponse } from "../../../acp/src/search/contract";
import type {
  AcpClientHandlers,
  AcpProjectHandlers,
  AcpTransport,
  AgentControlStatus,
  AutocompleteSettings,
  ClaudeQuotaRefreshStatus,
  DcpStatsStatus,
  DraftSessionConfig,
  ForkMessage,
  ForkSessionResult,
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

export { AcpRequestError } from "./acp-json-rpc";

export type {
  AcpClientHandlers,
  AcpExit,
  AcpTransport,
  AcpTransportHandlers,
  AgentControlStatus,
  AutocompleteSettings,
  ClaudeQuotaRefreshStatus,
  ContextUsageStatus,
  DcpStatsStatus,
  DraftSessionConfig,
  ForkMessage,
  ForkSessionResult,
  LazySessionHistory,
  LazySessionImage,
  LspAction,
  LspSnapshot,
  ModelUsageLimitWindow,
  ModelUsageRefresh,
  ModelUsageResetCredit,
  ModelUsageStatus,
  PromptFileImage,
  QueuedImage,
  QueuedUserMessage,
  QueueAction,
  QueueItem,
  QueueSource,
  QueueState,
  RuntimeStatus,
  SessionUsageProvider,
  SessionUsageReport,
  SessionUsageStatus,
  SessionUsageTotals,
  UserMessageAction,
  UserMessageActionResult,
} from "./acp-client-types";

export class AcpClient {
  private readonly rpc: AcpJsonRpcConnection<RequestRoute>;
  private readonly routes: AcpProjectRoutes;
  private readonly pix: AcpPixExtensions;
  private readonly ragUpdates = new Map<string, (update: RagProgress) => void>();
  private readonly annotateUpdates = new Map<string, (progress: FileAnnotationProgress) => void>();
  private readonly selectionUpdates = new Map<string, (delta: SelectionAssistDelta) => void>();
  private readonly promptUpdates = new Map<string, Set<() => void>>();

  constructor(
    transport: AcpTransport,
    private readonly handlers: AcpClientHandlers,
  ) {
    this.routes = new AcpProjectRoutes(handlers, (id) => this.promptUpdates.delete(id));
    this.rpc = new AcpJsonRpcConnection<RequestRoute>(transport, {
      onNotification: (method, params) => this.handleNotification(method, params),
      onRequest: (method, params) => this.handleIncomingRequest(method, params),
      onDiagnostic: (message) => this.handlers.onDiagnostic?.(message),
      onExit: (exit) => {
        this.routes.dispose();
        this.handlers.onExit?.(exit);
      },
    });
    this.pix = new AcpPixExtensions((method, params, timeoutMs, signal) => (
      this.request(method, params, timeoutMs, signal)
    ));
  }

  async start(): Promise<InitializeResponse> {
    await this.rpc.start();
    return this.request<InitializeResponse>("initialize", {
      protocolVersion: PROTOCOL_VERSION,
      clientCapabilities: {
        elicitation: { form: {} },
        session: { configOptions: { boolean: {} } },
        _meta: { [PIX_PROJECT_CONTROL_CAPABILITY]: true },
      },
      clientInfo: { name: "pix-desktop", version: "0.1.0" },
    });
  }

  listSessions(cwd: string, options?: { waitForDiscovery?: boolean }): Promise<ListSessionsResponse> {
    return this.request("session/list", {
      cwd,
      ...(options?.waitForDiscovery ? { _meta: { "pix.waitForDiscovery": true } } : {}),
    });
  }

  async newSession(cwd: string, draftConfig?: DraftSessionConfig): Promise<NewSessionResponse> {
    return this.routes.create(cwd, (owner) => this.request<NewSessionResponse>("session/new", {
        cwd,
        mcpServers: [],
        _meta: {
          "pix.lazyRuntime": true,
          ...(owner ? { "pix.activityOwner": owner } : {}),
          ...(draftConfig ? {
            "pix.draftModel": draftConfig.modelRef,
            ...(draftConfig.thinkingLevel ? { "pix.draftThinking": draftConfig.thinkingLevel } : {}),
          } : {}),
        },
      }), (id) => this.closeSession(id));
  }

  draftConfig(cwd: string, selection?: DraftSessionConfig, refreshModelUsage = false, includeUsageCache = false, includeSkills = false) {
    return this.pix.draftConfig(cwd, selection, refreshModelUsage, includeUsageCache, includeSkills);
  }

  routeModel(cwd: string, prompt: string, attachmentCount: number, signal?: AbortSignal) {
    return this.pix.routeModel(cwd, prompt, attachmentCount, signal);
  }

  modelRoutingStatus(cwd: string) {
    return this.pix.modelRoutingStatus(cwd);
  }

  loadSession(sessionId: string, cwd: string): Promise<LoadSessionResponse> {
    return this.routes.load(sessionId, cwd, (owner) => this.request<LoadSessionResponse>("session/load", {
      sessionId,
      cwd,
      mcpServers: [],
      _meta: {
        "pix.lazyHistory": true,
        ...(owner ? { "pix.activityOwner": owner } : {}),
      },
    // The backend owns bounded RPC readiness and fallback cleanup. A competing
    // 30s timer here hides its actionable startup error behind session/load.
    // Keep a longer backstop for hung local lifecycle/file-I/O waits.
    }, 120_000));
  }

  sessionHistory(sessionId: string, full = false, cursor?: string): Promise<LazySessionHistory> {
    return this.pix.sessionHistory(sessionId, full, cursor);
  }

  sessionSkillReads(sessionId: string, signal: AbortSignal): Promise<string[] | null> {
    return this.pix.sessionSkillReads(sessionId, signal);
  }

  toolResult(sessionId: string, toolCallId: string): Promise<SessionUpdate> {
    return this.pix.toolResult(sessionId, toolCallId);
  }

  sessionImage(sessionId: string, imageId: string): Promise<LazySessionImage> {
    return this.pix.sessionImage(sessionId, imageId);
  }

  forkMessages(sessionId: string): Promise<ForkMessage[]> {
    return this.pix.forkMessages(sessionId);
  }

  branchUserMessages(sessionId: string): Promise<ForkMessage[]> {
    return this.pix.branchUserMessages(sessionId);
  }

  agentControl(sessionId: string, action: AgentControlAction): Promise<AgentControlStatus> {
    return this.pix.agentControl(sessionId, action);
  }

  runtimeStatus(sessionId: string, refreshModelUsage = false): Promise<RuntimeStatus> {
    return this.pix.runtimeStatus(sessionId, refreshModelUsage);
  }

  dcpStats(sessionId: string): Promise<DcpStatsStatus> {
    return this.pix.dcpStats(sessionId);
  }

  bash(sessionId: string, command: string, excludeFromContext: boolean, displayText: string): Promise<void> {
    return this.pix.bash(sessionId, command, excludeFromContext, displayText);
  }

  clearTodos(sessionId: string): Promise<void> {
    return this.pix.clearTodos(sessionId);
  }

  btw(sessionId: string, command: BtwCommand): Promise<BtwState> {
    return this.pix.btw(sessionId, command);
  }

  userMessageAction(
    sessionId: string,
    entryId: string,
    action: UserMessageAction,
  ): Promise<UserMessageActionResult> {
    return this.pix.userMessageAction(sessionId, entryId, action);
  }

  async forkSession(sessionId: string, cwd: string, entryId: string): Promise<ForkSessionResult> {
    return this.routes.create(cwd, async (owner) => {
      const response = await this.request<unknown>("session/fork", {
        sessionId,
        cwd,
        mcpServers: [],
        _meta: { "pix.entryId": entryId, ...(owner ? { "pix.activityOwner": owner } : {}) },
      });
      if (!isRecord(response) || typeof response.sessionId !== "string") {
        throw new Error("session/fork returned an invalid response");
      }
      const configOptions = Array.isArray(response.configOptions)
        ? response.configOptions as SessionConfigOption[]
        : [];
      const meta = isRecord(response._meta) ? response._meta : undefined;
      const selectedText = typeof meta?.["pix.selectedText"] === "string"
        ? meta["pix.selectedText"]
        : undefined;
      return { sessionId: response.sessionId, configOptions, ...(selectedText === undefined ? {} : { selectedText }) };
    }, (id) => this.closeSession(id));
  }

  reloadSession(sessionId: string): Promise<{ configOptions: SessionConfigOption[] }> {
    return this.pix.reloadSession(sessionId);
  }

  enhancePrompt(sessionId: string, draft: string): Promise<string> {
    return this.pix.enhancePrompt(sessionId, draft);
  }

  async selectionAssist(request: SelectionAssistRequest, signal?: AbortSignal, onDelta?: (delta: SelectionAssistDelta) => void): Promise<string> {
    if (!onDelta) return this.pix.selectionAssist(request, signal);
    const requestId = crypto.randomUUID();
    this.selectionUpdates.set(requestId, onDelta);
    try {
      return await this.pix.selectionAssist({ ...request, requestId }, signal);
    } finally {
      this.selectionUpdates.delete(requestId);
    }
  }

  async annotateFile(request: FileAnnotateRequest, signal?: AbortSignal, onProgress?: (progress: FileAnnotationProgress) => void): Promise<FileAnnotations> {
    if (!onProgress) return this.pix.annotateFile(request, signal);
    const requestId = crypto.randomUUID();
    this.annotateUpdates.set(requestId, onProgress);
    try {
      return await this.pix.annotateFile({ ...request, requestId }, signal);
    } finally {
      this.annotateUpdates.delete(requestId);
    }
  }

  /** Progress shares the selection-assist delta channel, keyed by a per-call request id. */
  async translateDocument(request: DocumentTranslateRequest, signal?: AbortSignal, onDelta?: (delta: SelectionAssistDelta) => void): Promise<DocumentTranslation> {
    if (!onDelta) return this.pix.translateDocument(request, signal);
    const requestId = crypto.randomUUID();
    this.selectionUpdates.set(requestId, onDelta);
    try {
      return await this.pix.translateDocument({ ...request, requestId }, signal);
    } finally {
      this.selectionUpdates.delete(requestId);
    }
  }

  gitAssist(cwd: string, kind: "review" | "commit-message", diff: string): Promise<string> {
    return this.pix.gitAssist(cwd, kind, diff);
  }

  importSession(sessionId: string, path: string): Promise<{ configOptions: SessionConfigOption[] }> {
    return this.pix.importSession(sessionId, path);
  }

  requestHistory(sessionId: string): Promise<string[]> {
    return this.pix.requestHistory(sessionId);
  }

  queueState(sessionId: string): Promise<QueueState> {
    return this.pix.queueState(sessionId);
  }

  registryAction(cwd: string, action: RegistryActionRequest, signal?: AbortSignal): Promise<RegistrySnapshot> {
    return this.pix.registryAction(cwd, action, signal);
  }

  registryPropagate(request: RegistryPropagateRequest, signal?: AbortSignal): Promise<RegistryPropagationReport> {
    return this.pix.registryPropagate(request, signal);
  }

  registryDiff(cwd: string, target: RegistryDiffTarget): Promise<RegistryDiff> {
    return this.pix.registryDiff(cwd, target);
  }

  planLaunches(request: PlanLaunchesRequest): Promise<PlanLaunches> {
    return this.pix.planLaunches(request);
  }

  queueMessage(
    sessionId: string,
    prompt: readonly ContentBlock[],
    displayText: string,
    fileImages: readonly PromptFileImage[] = [],
  ): Promise<{ disposition: "steering" | "auto"; itemId: string }> {
    return this.pix.queueMessage(sessionId, prompt, displayText, fileImages);
  }

  deferMessage(
    sessionId: string,
    prompt: readonly ContentBlock[],
    displayText: string,
    fileImages: readonly PromptFileImage[] = [],
  ): Promise<{ itemId: string }> {
    return this.pix.deferMessage(sessionId, prompt, displayText, fileImages);
  }

  forkMessage(
    sessionId: string,
    prompt: readonly ContentBlock[],
    displayText: string,
    fileImages: readonly PromptFileImage[] = [],
  ): Promise<{ itemId: string }> {
    return this.pix.forkMessage(sessionId, prompt, displayText, fileImages);
  }

  queueAction(sessionId: string, item: QueueItem, action: QueueAction): Promise<{
    message?: QueuedUserMessage;
    interruptRequired: boolean;
  }> {
    return this.pix.queueAction(sessionId, item, action);
  }

  takeAutoMessage(sessionId: string): Promise<QueuedUserMessage | undefined> {
    return this.pix.takeAutoMessage(sessionId);
  }

  resumeSessionPath(sessionId: string, path: string): Promise<{ configOptions: SessionConfigOption[] }> {
    return this.pix.resumeSessionPath(sessionId, path);
  }

  deleteSession(sessionId: string): Promise<Record<string, never>> {
    return this.retireSession("session/delete", sessionId);
  }

  closeSession(sessionId: string): Promise<Record<string, never>> {
    return this.retireSession("session/close", sessionId);
  }

  private retireSession(method: string, sessionId: string): Promise<Record<string, never>> {
    return this.routes.close(sessionId, () => this.request<Record<string, never>>(method, { sessionId }));
  }

  async releaseWorkspace(cwd: string, project: AcpProjectHandlers) {
    if (!this.handlers.projectForWorkspace || this.routes.project(cwd) !== project) throw new Error("Project closed");
    const result = await this.request<unknown>("pix/releaseWorkspace", { cwd }, 120_000);
    if (!isRecord(result) || typeof result.released !== "boolean" || !Array.isArray(result.releasedSessionIds)
      || !result.releasedSessionIds.every((id): id is string => typeof id === "string" && !!id)) {
      throw new Error("Invalid workspace release response");
    }
    const ids: string[] = result.releasedSessionIds;
    this.routes.retireReleased(project, ids);
    return { released: result.released, releasedSessionIds: ids, reason: result.reason };
  }

  /** Retire every ACP session of one opening. The caller has consent to stop its runs. */
  async closeProject(cwd: string, project: AcpProjectHandlers): Promise<unknown[]> {
    if (!this.handlers.projectForWorkspace || this.routes.project(cwd) !== project) throw new Error("Project closed");
    const results = await Promise.allSettled(this.routes.closeProject(project).map((id) => this.closeSession(id)));
    return results.flatMap((result) => result.status === "rejected" ? [result.reason] : []);
  }

  releaseProject(project: AcpProjectHandlers): void {
    this.routes.release(project);
  }

  async prompt(
    sessionId: string,
    prompt: ContentBlock[],
    fileImages: readonly PromptFileImage[] = [],
    onUpdate?: () => void,
  ): Promise<PromptResponse> {
    const listeners = this.promptUpdates.get(sessionId) ?? new Set<() => void>();
    if (onUpdate) {
      listeners.add(onUpdate);
      this.promptUpdates.set(sessionId, listeners);
    }
    try {
      return await this.request<PromptResponse>(
        "session/prompt",
        {
          sessionId,
          prompt,
          ...(fileImages.length > 0 ? { _meta: { "pix.fileImages": fileImages } } : {}),
        },
        null,
      );
    } finally {
      if (onUpdate) listeners.delete(onUpdate);
      if (listeners.size === 0 && this.promptUpdates.get(sessionId) === listeners) {
        this.promptUpdates.delete(sessionId);
      }
    }
  }

  autocomplete(sessionId: string, draft: string, signal?: AbortSignal): Promise<string> {
    return this.pix.autocomplete(sessionId, draft, signal);
  }

  fileMentions(cwd: string, query: string, signal?: AbortSignal) {
    return this.pix.fileMentions(cwd, query, signal);
  }

  modelSetupStatus() {
    return this.pix.modelSetupStatus();
  }

  applyModelSetup(roles: ModelSetupRoles, overrides: Readonly<Record<string, string | readonly string[]>> = {}, search?: ModelSetupSearch) {
    return this.pix.applyModelSetup(roles, overrides, search);
  }

  autocompleteSettings(sessionId: string): Promise<AutocompleteSettings> {
    return this.pix.autocompleteSettings(sessionId);
  }

  searchCommits(request: CommitSearchRequest, signal?: AbortSignal): Promise<CommitSearchResponse> {
    return this.request(SEARCH_COMMITS_METHOD, request, null, signal);
  }

  async searchIntent(request: SearchIntentRequest, signal?: AbortSignal): Promise<SearchIntentResponse> {
    const response = await this.request<unknown>(SEARCH_INTENT_METHOD, request, null, signal);
    if (!response || typeof response !== "object" || !("intent" in response) || !("fallback" in response)
      || (response.intent !== "search" && response.intent !== "ask") || typeof response.fallback !== "boolean"
      || (response.fallback && response.intent !== "search")) {
      throw new Error("Invalid search intent response");
    }
    return { intent: response.intent, fallback: response.fallback };
  }

  async classifyTaskType(request: TaskTypeClassifyRequest, signal?: AbortSignal): Promise<TaskTypeClassifyResponse> {
    const response = await this.request<unknown>(TASK_TYPE_CLASSIFY_METHOD, request, null, signal);
    if (!response || typeof response !== "object" || !("type" in response) || !("fallback" in response)
      || !isClassifiedTaskType(response.type) || typeof response.fallback !== "boolean"
      || (response.fallback && response.type !== "feature")) {
      throw new Error("Invalid task classification response");
    }
    return { type: response.type, fallback: response.fallback };
  }

  async checkKnowledge(request: KnowledgeCheckRequest, signal?: AbortSignal): Promise<KnowledgeCheckResult> {
    const response = await this.request<unknown>(KNOWLEDGE_CHECK_METHOD, request, null, signal);
    if (!isKnowledgeCheckResult(response) || response.path !== request.path) throw new Error("Invalid Wiki contradiction-check response");
    return response;
  }

  async searchRag(request: RagRequest, onUpdate: (update: RagProgress) => void, signal?: AbortSignal): Promise<RagResponse> {
    if (this.ragUpdates.has(request.requestId)) throw new Error("Duplicate RAG request");
    this.ragUpdates.set(request.requestId, onUpdate);
    try {
      const response = await this.request<unknown>(SEARCH_RAG_METHOD, request, null, signal);
      if (!isRecord(response) || typeof response.answer !== "string" || typeof response.modelRef !== "string"
        || !Array.isArray(response.sourceIds) || response.sourceIds.some(id => typeof id !== "string")) {
        throw new Error("Invalid RAG response");
      }
      return { answer: response.answer, modelRef: response.modelRef, sourceIds: response.sourceIds as string[] };
    } finally {
      this.ragUpdates.delete(request.requestId);
    }
  }

  searchQuery(request: SearchQueryRequest, signal?: AbortSignal): Promise<SearchQueryResponse> {
    return this.request(SEARCH_QUERY_METHOD, request, null, signal);
  }

  searchSync(request: SearchSyncRequest, signal?: AbortSignal): Promise<SearchStatus> {
    return this.request(SEARCH_SYNC_METHOD, request, undefined, signal);
  }

  searchIndex(request: SearchIndexRequest, signal?: AbortSignal): Promise<SearchIndexResponse> {
    return this.request(SEARCH_INDEX_METHOD, request, null, signal);
  }

  searchSemanticTasks(request: SemanticTasksRequest, signal?: AbortSignal): Promise<SemanticTasksResponse> {
    return this.request(SEARCH_TASKS_METHOD, request, null, signal);
  }

  searchConfig(cwd: string, changes: Omit<SearchConfigRequest, "cwd"> = {}, signal?: AbortSignal): Promise<SearchStatus> {
    return this.request(SEARCH_CONFIG_METHOD, { cwd, ...changes }, undefined, signal);
  }

  sessionUsage(sessionId: string): Promise<SessionUsageStatus> {
    return this.pix.sessionUsage(sessionId);
  }

  openSubagentSession(sessionId: string, runDir: string, agentId: string) {
    return this.pix.openSubagentSession(sessionId, runDir, agentId);
  }

  subagentSessionState(sessionId: string) {
    return this.pix.subagentSessionState(sessionId);
  }

  forkSubagentSession(sessionId: string): Promise<string> {
    return this.pix.forkSubagentSession(sessionId);
  }

  usageStats(cwd: string, options: { sources?: readonly UsageSourceId[]; refresh?: boolean } = {}): Promise<UsageStatsResponse> {
    return this.pix.usageStats(cwd, options);
  }

  claudeQuotaRefresh(sessionId: string): Promise<ClaudeQuotaRefreshStatus> {
    return this.pix.claudeQuotaRefresh(sessionId);
  }

  lspControl(sessionId: string, action: LspAction = "status", id?: string, root?: string): Promise<LspSnapshot> {
    return this.pix.lspControl(sessionId, action, id, root);
  }

  cancel(sessionId: string): Promise<void> {
    return this.notify("session/cancel", { sessionId });
  }

  setConfigOption(
    sessionId: string,
    option: SessionConfigOption,
    value: string | boolean,
  ): Promise<SetSessionConfigOptionResponse> {
    const params = option.type === "boolean"
      ? { sessionId, configId: option.id, type: "boolean" as const, value: Boolean(value) }
      : { sessionId, configId: option.id, value: String(value) };
    return this.request("session/set_config_option", params);
  }

  async dispose(): Promise<void> {
    this.routes.dispose();
    this.ragUpdates.clear();
    this.annotateUpdates.clear();
    this.selectionUpdates.clear();
    this.promptUpdates.clear();
    await this.rpc.dispose();
  }

  private request<Response>(
    method: string,
    params: unknown,
    timeoutMs: number | null = 30_000,
    signal?: AbortSignal,
  ): Promise<Response> {
    if (method === "pix/registry/action" && this.handlers.projectForWorkspace && isRecord(params) && typeof params.cwd === "string") {
      const owner = this.routes.registryRequest(params.cwd);
      const lifetime = signal ? AbortSignal.any([signal, owner.signal]) : owner.signal;
      return this.rpc.request<Response>(method, params, timeoutMs, lifetime, owner).finally(owner.abort);
    }
    return this.rpc.request(method, params, timeoutMs, signal);
  }

  private notify(method: string, params: unknown): Promise<void> {
    return this.rpc.notify(method, params);
  }

  private handleNotification(method: string, params: unknown): void {
    if (method === FILE_ANNOTATE_PROGRESS_METHOD && isRecord(params)) {
      const listener = typeof params.requestId === "string" ? this.annotateUpdates.get(params.requestId) : undefined;
      const progress = listener ? parseFileAnnotationProgress(params) : undefined;
      if (listener && progress) listener(progress);
      return;
    }
    if (method === SELECTION_ASSIST_DELTA_METHOD && isRecord(params)) {
      const listener = typeof params.requestId === "string" ? this.selectionUpdates.get(params.requestId) : undefined;
      if (!listener) return;
      if (params.reset === true) listener({ reset: true });
      else if (typeof params.text === "string" && params.text.length <= 4000) listener({ text: params.text });
      return;
    }
    if (method === SEARCH_RAG_DELTA_METHOD && isRecord(params)) {
      const listener = typeof params.requestId === "string" ? this.ragUpdates.get(params.requestId) : undefined;
      if (!listener) return;
      if (typeof params.text === "string" && params.text.length <= 1500) listener({ text: params.text });
      else if (Array.isArray(params.sourceIds) && params.sourceIds.length <= 12
        && params.sourceIds.every(id => typeof id === "string" && id.length <= 512)) listener({ sourceIds: params.sourceIds as string[] });
    } else if (method === "session/update" && isRecord(params)) {
      const project = this.routes.event(params);
      if (!project) return;
      project.onSessionUpdate(params as SessionNotification);
      if (typeof params.sessionId === "string") {
        for (const listener of this.promptUpdates.get(params.sessionId) ?? []) listener();
      }
    } else if (method === "pix/registry/changed" && isRecord(params)) {
      if (typeof params.generation === "number" && Number.isSafeInteger(params.generation) && typeof params.skills === "boolean")
        this.handlers.onRegistryChanged?.(params.generation, params.skills);
    } else if (method === PIX_SESSION_CATALOG_CHANGED_METHOD && isRecord(params)) {
      if (typeof params.cwd === "string" && params.cwd.length > 0) {
        this.routes.project(params.cwd)?.onSessionCatalogChanged?.(params.cwd);
      }
    } else if (method === PIX_USAGE_STATS_CHANGED_METHOD) {
      const notification = parseUsageStatsChangedNotification(params);
      if (notification) this.handlers.onUsageStatsChanged?.(notification);
    } else if (method === PIX_SESSION_STATE_METHOD) {
      const notification = parseSessionStateNotification(params);
      if (notification) this.routes.event(params)?.onSessionState?.(notification);
    } else if (method === "pix/session/queue_state") {
      try {
        this.routes.event(params)?.onQueueState?.(parseQueueState(params));
      } catch (error) {
        this.handlers.onDiagnostic?.(`ignored invalid queue state: ${toError(error).message}`);
      }
    } else if (method === "pix/session/fork_ready" && isRecord(params)) {
      if (typeof params.sourceSessionId === "string" && typeof params.sessionId === "string"
        && typeof params.cwd === "string" && params.sessionId !== params.sourceSessionId) {
        this.routes.event(params, true)?.onForkReady?.({ sourceSessionId: params.sourceSessionId, sessionId: params.sessionId, cwd: params.cwd });
      }
    } else if (method === "pix/session/queue_consumed" && isRecord(params)) {
      const queued = parseQueuedUserMessage(params.message);
      if (typeof params.sessionId === "string" && queued) {
        this.routes.event(params)?.onQueueConsumed?.(params.sessionId, queued);
      }
    }
  }

  private async handleIncomingRequest(method: string, params: unknown): Promise<unknown> {
    if (method === PIX_PROJECT_CONTROL_METHOD) return this.routes.control(params);
    if (method !== "elicitation/create" || !isRecord(params)) {
      throw new AcpIncomingRequestError(-32601, `unsupported client method: ${method}`);
    }
    const parent = isRecord(params._meta) ? this.rpc.pendingOwner(params._meta["pix.parentRequestId"]) : undefined;
    return this.routes.ask(params as CreateElicitationRequest, parent);
  }


}

function toError(value: unknown): Error {
  return value instanceof Error ? value : new Error(String(value));
}

/** Bounded validation of an Explain progress notification. */
function parseFileAnnotationProgress(params: Record<string, unknown>): FileAnnotationProgress | undefined {
  const { completedParts, totalParts, summary, annotations } = params;
  if (!Number.isInteger(completedParts) || !Number.isInteger(totalParts)) return undefined;
  if (summary !== undefined && (typeof summary !== "string" || summary.length > 4_000)) return undefined;
  if (annotations !== undefined && (!Array.isArray(annotations) || annotations.length > 100
    || annotations.some((note: unknown) => !isRecord(note) || !Number.isInteger(note.line) || typeof note.text !== "string" || note.text.length > 2_000))) return undefined;
  return {
    completedParts: completedParts as number, totalParts: totalParts as number,
    ...(typeof summary === "string" ? { summary } : {}),
    ...(Array.isArray(annotations) ? { annotations: (annotations as Record<string, unknown>[]).map((note) => ({ line: note.line as number, text: note.text as string })) } : {}),
  };
}
