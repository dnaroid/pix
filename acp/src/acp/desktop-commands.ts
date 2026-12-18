import { validBatch, type RegistryBatch } from "./registry-batch-contract.js";
import { parseBtwCommand, type BtwCommand } from "../btw/contract.js";
import {
	RequestError,
	type ContentBlock,
	type SessionConfigOption,
	type SessionUpdate,
	type StopReason,
} from "@agentclientprotocol/sdk";

const ERROR_INVALID_PARAMS = -32602;

export const PIX_FORK_MESSAGES_METHOD = "pix/session/fork_messages";
export const PIX_ENHANCE_PROMPT_METHOD = "pix/prompt/enhance";
export const PIX_IMPORT_SESSION_METHOD = "pix/session/import";
export const PIX_RELOAD_SESSION_METHOD = "pix/session/reload";
export const PIX_REQUEST_HISTORY_METHOD = "pix/request-history";
export const PIX_RESUME_PATH_METHOD = "pix/session/resume_path";
export const PIX_SESSION_HISTORY_METHOD = "pix/session/history";
export const PIX_SESSION_SKILL_READS_METHOD = "pix/session/skill_reads";
export const PIX_TOOL_RESULT_METHOD = "pix/session/tool_result";
export const PIX_SESSION_IMAGE_METHOD = "pix/session/image";
export const PIX_QUEUE_STATE_METHOD = "pix/session/queue_state";
export const PIX_QUEUE_MESSAGE_METHOD = "pix/session/queue_message";
export const PIX_DEFER_MESSAGE_METHOD = "pix/session/defer_message";
export const PIX_QUEUE_ACTION_METHOD = "pix/session/queue_action";
export const PIX_FORK_MESSAGE_METHOD = "pix/session/fork_message";
export const PIX_FORK_READY_METHOD = "pix/session/fork_ready";
export const PIX_TAKE_AUTO_MESSAGE_METHOD = "pix/session/take_auto_message";
export const PIX_QUEUE_CONSUMED_METHOD = "pix/session/queue_consumed";
export const PIX_REGISTRY_ACTION_METHOD = "pix/registry/action";
export const PIX_REGISTRY_DIFF_METHOD = "pix/registry/diff";
export const PIX_GIT_ASSIST_METHOD = "pix/git/assist";
export const PIX_SELECTION_ASSIST_METHOD = "pix/selection/assist";
/** Streamed selection-assistant output: { requestId, text } appends, { requestId, reset: true } clears. */
export const PIX_SELECTION_ASSIST_DELTA_METHOD = "pix/selection/assist_delta";
/** Whole-document Markdown translation; progress reuses `pix/selection/assist_delta` keyed by requestId. */
export const PIX_DOCUMENT_TRANSLATE_METHOD = "pix/document/translate";
/** Inline commentary for a Preview source file: `{ annotations: [{ line, text }] }`. */
export const PIX_FILE_ANNOTATE_METHOD = "pix/file/annotate";
/** Explain progress: `{ requestId, summary?, annotations?, completedParts, totalParts }`. */
export const PIX_FILE_ANNOTATE_PROGRESS_METHOD = "pix/file/annotate_progress";
export const PIX_BRANCH_USER_MESSAGES_METHOD = "pix/session/branch_user_messages";
export const PIX_USER_MESSAGE_ACTION_METHOD = "pix/session/user_message_action";
export const PIX_AGENT_CONTROL_METHOD = "pix/session/agent_control";
export const PIX_RUNTIME_STATUS_METHOD = "pix/session/runtime_status";
export const PIX_DCP_STATS_METHOD = "pix/session/dcp_stats";
export const PIX_SESSION_USAGE_METHOD = "pix/session/usage";
export const PIX_CLAUDE_QUOTA_REFRESH_METHOD = "pix/session/claude_quota_refresh";
export const PIX_DRAFT_CONFIG_METHOD = "pix/session/draft_config";
export const PIX_MODEL_ROUTING_STATUS_METHOD = "pix/model/routing_status";
export const PIX_MODEL_ROUTE_METHOD = "pix/model/route";
export const PIX_BASH_METHOD = "pix/session/bash";
export const PIX_CLEAR_TODOS_METHOD = "pix/session/clear_todos";
export const PIX_LSP_CONTROL_METHOD = "pix/session/lsp_control";
export const BTW_METHOD = "pix/session/btw";

export interface DesktopSessionRequest {
	readonly sessionId: string;
}

export interface DesktopDraftConfigRequest {
	readonly cwd: string;
	readonly modelRef?: string;
	readonly thinkingLevel?: string;
	readonly refreshModelUsage?: boolean;
	readonly includeUsageCache?: boolean;
	readonly includeSkills?: boolean;
}

export interface DesktopDraftConfigResponse {
	readonly configOptions: SessionConfigOption[];
	readonly skills?: readonly { name: string; description: string }[];
	readonly modelUsageRefresh: DesktopModelUsageRefresh;
	readonly modelUsage?: DesktopModelUsageStatus;
	/** Account-verified, stale quota snapshots; never an instruction to fetch. */
	readonly usageCache?: { readonly scope: string; readonly routeScopes?: Readonly<Record<string, string>>; readonly snapshots: readonly DesktopModelUsageStatus[] };
	readonly usageCacheInvalidated?: true;
	readonly usageCacheScope?: string;
	/**
	 * True when the Claude Code quota refresh was unavailable only because no
	 * usable Claude Code credential exists locally. A client retry then costs
	 * local credential reads only (no provider network) until Claude Code
	 * refreshes its login. The response may additionally carry the route's
	 * last successful windows as a `stale` `modelUsage` snapshot.
	 */
	readonly modelUsageCredentialPending?: true;
	readonly modelRoutingEnabled?: boolean;
	readonly modelRoutingDefault?: boolean;
}

export interface DesktopModelRouteRequest {
	readonly cwd: string;
	readonly prompt: string;
	readonly attachmentCount: number;
}

export interface DesktopModelRoutingStatusRequest {
	readonly cwd: string;
}

export interface DesktopModelRoutingStatusResponse {
	readonly enabled: boolean;
	readonly default: boolean;
}

export interface DesktopModelRouteResponse {
	readonly tierId: string;
	readonly modelRef: string;
	readonly thinkingLevel: string;
	readonly fallback: boolean;
	readonly routerModelRef?: string;
}

export interface DesktopBashRequest extends DesktopSessionRequest {
	readonly command: string;
	readonly excludeFromContext: boolean;
	readonly displayText: string;
}

export interface DesktopBtwRequest extends DesktopSessionRequest {
	readonly command: BtwCommand;
}

export type DesktopLspControlAction = "status";
export interface DesktopLspServerSnapshot {
	readonly id: string;
	readonly root: string;
	readonly state: "stopped" | "starting" | "running" | "stopping" | "failed";
	readonly pid?: number;
	readonly error?: string;
}
export interface DesktopLspControlRequest extends DesktopSessionRequest {
	readonly action: DesktopLspControlAction;
	readonly id?: string;
	readonly root?: string;
}
export interface DesktopLspControlResponse {
	readonly servers: readonly DesktopLspServerSnapshot[];
	readonly warnings: readonly string[];
	readonly trustRequired?: boolean;
}

export type DesktopAgentControlAction = "state" | "pause" | "cancel-pause" | "continue";
export type DesktopAgentControlState = "idle" | "running" | "pause-requested" | "paused" | "resuming" | "continuable";

export interface DesktopAgentControlRequest extends DesktopSessionRequest {
	readonly action: DesktopAgentControlAction;
}

export interface DesktopAgentControlResponse {
	readonly sessionId: string;
	readonly state: DesktopAgentControlState;
	readonly stopReason?: StopReason;
}

export interface DesktopRuntimeStatusRequest extends DesktopSessionRequest {
	readonly refreshModelUsage?: boolean;
}

export interface DesktopContextUsage {
	readonly tokens: number | null;
	readonly contextWindow: number;
	readonly percent: number | null;
}

export interface DesktopModelUsageLimitWindow {
	readonly remainingPercent: number;
	readonly resetAt: number;
	readonly windowSeconds: number;
	readonly hasKnownWindowDuration?: boolean;
	/** Short display label for header-derived windows, e.g. `RPM`/`TPM`. */
	readonly label?: string;
}

export interface DesktopModelUsageResetCredit {
	readonly title: string;
	readonly count?: number;
	readonly expiresAt?: number;
}

export interface DesktopModelUsageStatus {
	readonly modelKey: string;
	readonly provider: "openai" | "zhipu" | "google-antigravity" | "anthropic";
	readonly updatedAt: number;
	readonly accountEmail?: string;
	readonly weekly?: DesktopModelUsageLimitWindow;
	readonly hourly?: DesktopModelUsageLimitWindow;
	/** Banked account-level resets; independent from quota-window resets. */
	readonly resetCredits?: readonly DesktopModelUsageResetCredit[];
	readonly resetCreditsAvailableCount?: number;
	/** Provider response-header windows (Anthropic RPM/TPM or OAuth unified quota). */
	readonly rateWindows?: readonly DesktopModelUsageLimitWindow[];
	/**
	 * Cached (not current) quota: the last successful Claude Code windows
	 * re-sent through a transiently absent credential. Each window survives
	 * only until its own reset and clients must display it as stale.
	 */
	readonly stale?: true;
}

export type DesktopModelUsageRefresh = "skipped" | "ready" | "unavailable" | "failed";

export interface DesktopRuntimeStatusResponse {
	readonly sessionId: string;
	readonly context?: DesktopContextUsage;
	readonly dcpTokensSaved?: number;
	readonly dcpContextMap: DesktopDcpContextMap | null;
	readonly modelUsageRefresh: DesktopModelUsageRefresh;
	readonly modelUsage?: DesktopModelUsageStatus;
	/**
	 * Anthropic API-key usage parsed from provider response headers recorded
	 * for this session's current model. Purely observational: it never
	 * triggers a provider request and is kept separate from quota
	 * `modelUsage` so header pushes and quota refreshes cannot clobber
	 * each other.
	 */
	readonly headerUsage?: DesktopModelUsageStatus;
	/**
	 * True when the Claude Code quota refresh was unavailable only because no
	 * usable Claude Code credential exists locally. A client retry then costs
	 * local credential reads only (no provider network) until Claude Code
	 * refreshes its login. The response may additionally carry the route's
	 * last successful windows as a `stale` `modelUsage` snapshot.
	 */
	readonly modelUsageCredentialPending?: true;
}

/**
 * Manual Claude Code quota refresh for the session-usage popover: the agent
 * briefly launches the Claude CLI headless (best-effort login nudge; output
 * is never captured), then rereads the local credential and queries the
 * normal Pix quota endpoint. Available only while the session's active model
 * routes through `pi-claude-code-provider`.
 */
export interface DesktopClaudeQuotaRefreshResponse {
	readonly sessionId: string;
	/** Whether the Claude CLI child could be launched at all. */
	readonly launched: boolean;
	readonly refresh: Exclude<DesktopModelUsageRefresh, "skipped">;
	/** Fresh quota for `ready`; the cached `stale` snapshot for credential-pending `unavailable`. */
	readonly modelUsage?: DesktopModelUsageStatus;
	/** See `DesktopRuntimeStatusResponse.modelUsageCredentialPending`. */
	readonly modelUsageCredentialPending?: true;
}

export interface DesktopDcpContextMap {
	readonly revision: number;
	readonly sessionEpoch: number;
	readonly generatedAt: number;
	readonly tokenEstimates: {
		readonly candidate: number;
		readonly protected: number;
		readonly compressed: number;
		readonly retained: number;
	};
}

export interface DesktopDcpStatsResponse {
	readonly sessionId: string;
	readonly dcpStats?: string;
}

export interface DesktopSessionUsageTotals {
	readonly costEstimated?: boolean;
	readonly input: number;
	readonly output: number;
	readonly cacheRead: number;
	readonly cacheWrite: number;
	readonly totalTokens: number;
	readonly cost: number;
}

export interface DesktopSessionUsageProvider {
	readonly provider: string;
	readonly totals: DesktopSessionUsageTotals;
	readonly models: readonly DesktopSessionUsageModel[];
}

export interface DesktopSessionUsageModel {
	readonly model: string;
	readonly totals: DesktopSessionUsageTotals;
}

export interface DesktopSessionUsageReport {
	readonly totals: DesktopSessionUsageTotals;
	readonly providers: readonly DesktopSessionUsageProvider[];
	readonly unattributed: DesktopSessionUsageTotals;
	readonly subagents?: DesktopSessionSubagentUsageReport;
}

export interface DesktopSessionSubagentUsage {
	key: string;
	agentId: string;
	runDir?: string;
	task?: string;
	scope?: string;
	subagentType?: string;
	icon?: string;
	configuredModel?: string;
	status?: string;
	totals: DesktopSessionUsageTotals;
	usageRecorded: boolean;
	tools?: { name: string; count: number }[];
	models: { provider: string; model: string; totals: DesktopSessionUsageTotals }[];
}

export interface DesktopSessionSubagentUsageReport {
	main: DesktopSessionUsageTotals;
	other: DesktopSessionUsageTotals;
	totals: DesktopSessionUsageTotals;
	unattributed: DesktopSessionUsageTotals;
	agents: DesktopSessionSubagentUsage[];
	changes?: {
		files: { path: string; operation: "write" | "edit" | "create" | "delete" | "move" | "modify"; previousPath?: string }[];
		gaps: string[];
	};
}

export interface DesktopSessionUsageResponse {
	readonly sessionId: string;
	readonly usage: DesktopSessionUsageReport;
}

export interface DesktopSessionHistoryRequest extends DesktopSessionRequest {
	readonly full?: boolean;
	readonly cursor?: string;
}

export interface DesktopResumePathRequest extends DesktopSessionRequest {
	readonly path: string;
}

export interface DesktopEnhancePromptRequest extends DesktopSessionRequest {
	readonly draft: string;
}

export interface DesktopEnhancePromptResponse {
	readonly prompt: string;
}

export type DesktopGitAssistantKind = "review" | "commit-message";

export interface DesktopGitAssistantRequest {
	readonly cwd: string;
	readonly kind: DesktopGitAssistantKind;
	readonly diff: string;
}

export interface DesktopGitAssistantResponse {
	readonly text: string;
}

export type DesktopSelectionAssistAction = "explain" | "translate";

export interface DesktopSelectionAssistRequest {
	readonly cwd: string;
	readonly action: DesktopSelectionAssistAction;
	readonly text: string;
	readonly context?: string;
	readonly path?: string;
	/** Correlates streamed delta notifications; omitted means no streaming. */
	readonly requestId?: string;
}

export interface DesktopSelectionAssistResponse {
	readonly text: string;
}

export interface DesktopFileAnnotateRequest {
	readonly cwd: string;
	readonly text: string;
	readonly path?: string;
	readonly refresh?: boolean;
	/** Correlates progress notifications; omitted means no progress. */
	readonly requestId?: string;
}

export interface DesktopFileAnnotateResponse {
	readonly summary: string;
	readonly annotations: readonly { readonly line: number; readonly text: string }[];
	readonly language: string;
	readonly annotatedLines: number;
	readonly totalLines: number;
	readonly parts: number;
	readonly failedParts: number;
	readonly cached: boolean;
}

export interface DesktopDocumentTranslateRequest {
	readonly cwd: string;
	readonly text: string;
	readonly path?: string;
	/** Bypass cached chunks and translate again. */
	readonly refresh?: boolean;
	readonly requestId?: string;
}

export interface DesktopDocumentTranslateResponse {
	readonly text: string;
	readonly language: string;
	readonly chunks: number;
	readonly cachedChunks: number;
}

export interface DesktopImportSessionRequest extends DesktopSessionRequest {
	readonly path: string;
}

export interface DesktopRequestHistoryResponse {
	readonly entries: readonly string[];
}

export interface ForkMessage {
	readonly entryId: string;
	readonly text: string;
}

export interface ForkMessagesResponse {
	readonly messages: readonly ForkMessage[];
}

export type DesktopUserMessageAction = "copy" | "undo" | "rewind";

export interface DesktopUserMessageActionRequest extends DesktopSessionRequest {
	readonly entryId: string;
	readonly action: DesktopUserMessageAction;
}

export interface DesktopUserMessageActionResponse {
	readonly status: "ok" | "warning" | "cancelled";
	readonly editorText?: string;
	readonly revertedChanges?: number;
	readonly changedFiles?: number;
	readonly warning?: string;
}

export interface DesktopSessionHistoryResponse {
	readonly updates: readonly SessionUpdate[];
	readonly deferredToolCallIds: readonly string[];
	readonly cursor?: string;
}

export interface DesktopToolResultRequest extends DesktopSessionRequest {
	readonly toolCallId: string;
}

export interface DesktopToolResultResponse {
	readonly update: SessionUpdate;
}

export interface DesktopSessionImageRequest extends DesktopSessionRequest {
	readonly imageId: string;
}

export interface DesktopSessionImageResponse {
	readonly data: string;
	readonly mimeType: string;
}

export type DesktopQueueSource = "sdk-steering" | "sdk-follow-up" | "auto" | "deferred" | "fork";
export type DesktopQueueAction = "cancel" | "edit" | "send-now";

export interface DesktopQueuedImage {
	readonly type: "image";
	readonly data: string;
	readonly mimeType: string;
}

export interface DesktopQueuedUserMessage {
	readonly id: string;
	readonly promptText: string;
	readonly displayText: string;
	readonly images: readonly DesktopQueuedImage[];
}

export interface DesktopQueuedForkMessage extends DesktopQueuedUserMessage {
	readonly error?: string;
}

export interface DesktopForkReadyNotification {
	readonly sourceSessionId: string;
	readonly sessionId: string;
	readonly cwd: string;
}

export interface DesktopQueueItem {
	readonly id: string;
	readonly source: DesktopQueueSource;
	readonly mode: "steering" | "follow-up" | "fork";
	readonly index: number;
	readonly text: string;
	readonly message?: DesktopQueuedUserMessage;
	readonly error?: string;
}

export interface DesktopQueueStateResponse {
	readonly sessionId: string;
	readonly items: readonly DesktopQueueItem[];
}

export interface DesktopQueueSubmitRequest extends DesktopSessionRequest {
	readonly prompt: readonly ContentBlock[];
	readonly displayText: string;
	readonly _meta?: Record<string, unknown> | null;
}

export interface DesktopQueueSubmitResponse {
	readonly disposition: "steering" | "auto" | "deferred" | "fork";
	readonly itemId: string;
}

export interface DesktopQueueActionRequest extends DesktopSessionRequest {
	readonly source: DesktopQueueSource;
	readonly index: number;
	readonly text: string;
	readonly action: DesktopQueueAction;
}

export interface DesktopQueueActionResponse {
	readonly message?: DesktopQueuedUserMessage;
	readonly interruptRequired?: boolean;
}

export interface DesktopQueueConsumedNotification {
	readonly sessionId: string;
	readonly message: DesktopQueuedUserMessage;
}

export type DesktopRegistryResourceType = "skill" | "agent";
export type DesktopRegistryProjectArtifact = "tasks" | "plans" | "workspace";
export type DesktopRegistryProjectScope = DesktopRegistryProjectArtifact | "project";

export type DesktopRegistryActionRequest = { readonly cwd: string } & (
	| { action: "migration-preview"; projects: string[] }
	| RegistryBatch | { action: "snapshot" }
	| { readonly action: "set-agent-model"; readonly type: "agent"; readonly name: string; readonly model: string }
	| { readonly action: "reset-agent-model"; readonly type: "agent"; readonly name: string }
	| { readonly action: "refresh" | "configure" | "project-key" | "push-project-resources" | "keep-project-key" | "migrate-project-key" }
	| { readonly action: "pull-resources" | "push-resources" }
	| {
		readonly action: "install" | "install-global" | "update" | "push" | "uninstall" | "remove" | "make-local" | "tags" | "toggle-scope" | "mark-merged";
		readonly type: DesktopRegistryResourceType;
		readonly name: string;
	}
	| {
		readonly action: "history";
		readonly type: DesktopRegistryResourceType;
		readonly name: string;
		readonly revision?: string;
		readonly generation?: string;
	}
	| {
		readonly generation?: string;
		/** Restore a publication to an earlier library commit (new commit, branch not reset). */
		readonly action: "restore";
		readonly type: DesktopRegistryResourceType;
		readonly name: string;
		readonly revision: string;
	}
	| {
		readonly action: "merge";
		readonly type: DesktopRegistryResourceType;
		readonly name: string;
		/** Explicit user confirmation to write conflict markers for manual resolution. */
		readonly writeConflictMarkers?: boolean;
	}
	| {
		readonly action: "push-project" | "pull-project" | "sync-project";
		readonly scope: DesktopRegistryProjectScope;
	}
	| {
		readonly action: "merge-project" | "mark-merged-project";
		readonly scope: DesktopRegistryProjectArtifact;
		readonly writeConflictMarkers?: boolean;
	}
);

export interface DesktopRegistryActionResponse {
	readonly snapshot: unknown;
}

export type DesktopRegistryDiffResourceType = "skill" | "agent";

/**
 * `compare` (default) is Registry → Local; `merge` previews a three-way merge
 * as Local → merge result. Project artifacts use `type: "project"`.
 */
export type DesktopRegistryDiffMode = "compare" | "merge";

export type DesktopRegistryDiffRequest = { readonly cwd: string; readonly mode: DesktopRegistryDiffMode } & (
	| { readonly type: DesktopRegistryDiffResourceType; readonly name: string }
	| { readonly type: "project"; readonly artifact: DesktopRegistryProjectArtifact }
);

/**
 * One changed file of a read-only Registry resource diff. `oldText` is the
 * registry (remote cached) copy and `newText` the project-local copy; null
 * means absent on that side. A notice replaces both texts for binary or
 * oversized files.
 */
export interface DesktopRegistryDiffFile {
	readonly path: string;
	readonly oldText: string | null;
	readonly newText: string | null;
	readonly notice?: string;
	/** Merge preview only: both sides changed the file and it needs manual resolution. */
	readonly conflict?: boolean;
}

export interface DesktopRegistryDiffResponse {
	readonly files: readonly DesktopRegistryDiffFile[];
}

export function parseDesktopSessionRequest(value: unknown): DesktopSessionRequest {
	if (!isRecord(value) || typeof value.sessionId !== "string" || value.sessionId.length === 0) {
		throw new RequestError(ERROR_INVALID_PARAMS, "request requires a non-empty string sessionId field");
	}
	return { sessionId: value.sessionId };
}

export function parseDesktopAgentControlRequest(value: unknown): DesktopAgentControlRequest {
	const session = parseDesktopSessionRequest(value);
	if (!isRecord(value) || (value.action !== "state" && value.action !== "pause" && value.action !== "cancel-pause" && value.action !== "continue")) {
		throw new RequestError(ERROR_INVALID_PARAMS, "agent control request requires action state, pause, cancel-pause, or continue");
	}
	return { ...session, action: value.action };
}

export function parseDesktopBashRequest(value: unknown): DesktopBashRequest {
	const session = parseDesktopSessionRequest(value);
	if (
		!isRecord(value)
		|| typeof value.command !== "string"
		|| value.command.trim().length === 0
		|| typeof value.excludeFromContext !== "boolean"
		|| typeof value.displayText !== "string"
		|| value.displayText.trim().length === 0
	) {
		throw new RequestError(
			ERROR_INVALID_PARAMS,
			"pix/session/bash requires command, excludeFromContext, and displayText",
		);
	}
	return {
		...session,
		command: value.command.trim(),
		excludeFromContext: value.excludeFromContext,
		displayText: value.displayText,
	};
}

export function parseDesktopBtwRequest(value: unknown): DesktopBtwRequest {
	const session = parseDesktopSessionRequest(value);
	if (!isRecord(value)) throw new RequestError(ERROR_INVALID_PARAMS, "BTW request requires command");
	try {
		return { ...session, command: parseBtwCommand(value.command) };
	} catch (error) {
		throw new RequestError(ERROR_INVALID_PARAMS, error instanceof Error ? error.message : "Invalid BTW request");
	}
}

export function parseDesktopLspControlRequest(value: unknown): DesktopLspControlRequest {
	const session = parseDesktopSessionRequest(value);
  if (!isRecord(value) || value.action !== "status") {
    throw new RequestError(ERROR_INVALID_PARAMS, "LSP monitoring only supports status");
	}
	if ((value.id !== undefined && (typeof value.id !== "string" || value.id.trim().length === 0))
		|| (value.root !== undefined && (typeof value.root !== "string" || value.root.trim().length === 0))) {
		throw new RequestError(ERROR_INVALID_PARAMS, "LSP control id and root must be non-empty strings when provided");
	}
	return { ...session, action: value.action as DesktopLspControlAction,
		...(value.id === undefined ? {} : { id: value.id as string }),
		...(value.root === undefined ? {} : { root: value.root as string }) };
}

export function parseDesktopRuntimeStatusRequest(value: unknown): DesktopRuntimeStatusRequest {
	const session = parseDesktopSessionRequest(value);
	if (!isRecord(value) || (value.refreshModelUsage !== undefined && typeof value.refreshModelUsage !== "boolean")) {
		throw new RequestError(ERROR_INVALID_PARAMS, "runtime status refreshModelUsage must be a boolean when provided");
	}
	return value.refreshModelUsage === undefined ? session : { ...session, refreshModelUsage: value.refreshModelUsage };
}

export function parseDesktopSessionHistoryRequest(value: unknown): DesktopSessionHistoryRequest {
	const session = parseDesktopSessionRequest(value);
	if (
		!isRecord(value)
		|| (value.full !== undefined && typeof value.full !== "boolean")
		|| (value.cursor !== undefined && (typeof value.cursor !== "string" || !/^\d+$/u.test(value.cursor)))
		|| (value.full === true && value.cursor !== undefined)
	) {
		throw new RequestError(ERROR_INVALID_PARAMS, "pix/session/history accepts either full=true or a numeric history cursor");
	}
	return {
		...session,
		...(value.full === undefined ? {} : { full: value.full }),
		...(value.cursor === undefined ? {} : { cursor: value.cursor }),
	};
}

export function parseDesktopDraftConfigRequest(value: unknown): DesktopDraftConfigRequest {
	if (
		!isRecord(value)
		|| typeof value.cwd !== "string"
		|| value.cwd.trim().length === 0
		|| (value.modelRef !== undefined && (typeof value.modelRef !== "string" || value.modelRef.trim().length === 0))
		|| (value.thinkingLevel !== undefined && (typeof value.thinkingLevel !== "string" || value.thinkingLevel.trim().length === 0))
		|| (value.refreshModelUsage !== undefined && typeof value.refreshModelUsage !== "boolean")
		|| (value.includeUsageCache !== undefined && typeof value.includeUsageCache !== "boolean")
		|| (value.includeSkills !== undefined && typeof value.includeSkills !== "boolean")
	) {
		throw new RequestError(
			ERROR_INVALID_PARAMS,
			"pix/session/draft_config requires cwd and optional modelRef, thinkingLevel, refreshModelUsage, includeUsageCache, and includeSkills",
		);
	}
	return {
		cwd: value.cwd,
		...(value.modelRef === undefined ? {} : { modelRef: value.modelRef }),
		...(value.thinkingLevel === undefined ? {} : { thinkingLevel: value.thinkingLevel }),
		...(value.refreshModelUsage === undefined ? {} : { refreshModelUsage: value.refreshModelUsage }),
		...(value.includeUsageCache === undefined ? {} : { includeUsageCache: value.includeUsageCache }),
		...(value.includeSkills === undefined ? {} : { includeSkills: value.includeSkills }),
	};
}

export function parseDesktopModelRouteRequest(value: unknown): DesktopModelRouteRequest {
	if (
		!isRecord(value)
		|| typeof value.cwd !== "string"
		|| value.cwd.trim().length === 0
		|| typeof value.prompt !== "string"
		|| typeof value.attachmentCount !== "number"
		|| !Number.isFinite(value.attachmentCount)
		|| value.attachmentCount < 0
	) {
		throw new RequestError(
			ERROR_INVALID_PARAMS,
			"pix/model/route requires cwd, prompt, and a non-negative attachmentCount",
		);
	}
	return {
		cwd: value.cwd,
		prompt: value.prompt,
		attachmentCount: Math.floor(value.attachmentCount),
	};
}

export function parseDesktopModelRoutingStatusRequest(value: unknown): DesktopModelRoutingStatusRequest {
	if (!isRecord(value) || typeof value.cwd !== "string" || value.cwd.trim().length === 0) {
		throw new RequestError(ERROR_INVALID_PARAMS, "pix/model/routing_status requires cwd");
	}
	return { cwd: value.cwd };
}

export function parseDesktopResumePathRequest(value: unknown): DesktopResumePathRequest {
	const session = parseDesktopSessionRequest(value);
	if (!isRecord(value) || typeof value.path !== "string" || value.path.trim().length === 0) {
		throw new RequestError(ERROR_INVALID_PARAMS, "request requires a non-empty string path field");
	}
	return { ...session, path: value.path };
}

export function parseDesktopEnhancePromptRequest(value: unknown): DesktopEnhancePromptRequest {
	const session = parseDesktopSessionRequest(value);
	if (!isRecord(value) || typeof value.draft !== "string" || value.draft.trim().length < 3) {
		throw new RequestError(ERROR_INVALID_PARAMS, "pix/prompt/enhance requires a draft with at least 3 characters");
	}
	return { ...session, draft: value.draft };
}

export function parseDesktopGitAssistantRequest(value: unknown): DesktopGitAssistantRequest {
	if (
		!isRecord(value)
		|| typeof value.cwd !== "string"
		|| value.cwd.trim().length === 0
		|| (value.kind !== "review" && value.kind !== "commit-message")
		|| typeof value.diff !== "string"
		|| value.diff.trim().length === 0
		|| value.diff.length > 200_000
	) {
		throw new RequestError(ERROR_INVALID_PARAMS, "pix/git/assist requires cwd, kind and a non-empty diff up to 200000 characters");
	}
	return { cwd: value.cwd, kind: value.kind, diff: value.diff };
}

export const SELECTION_ASSIST_MAX_TEXT = 20_000;
/** A Preview file sent for annotation; ACP lists at most its first 120,000 characters to the model. */
export const FILE_ANNOTATE_MAX_TEXT = 2_000_000;
export const DOCUMENT_TRANSLATE_MAX_TEXT = 400_000;

export function parseDesktopSelectionAssistRequest(value: unknown): DesktopSelectionAssistRequest {
	if (
		!isRecord(value)
		|| typeof value.cwd !== "string"
		|| value.cwd.trim().length === 0
		|| (value.action !== "explain" && value.action !== "translate")
		|| typeof value.text !== "string"
		|| value.text.trim().length === 0
		|| value.text.length > SELECTION_ASSIST_MAX_TEXT
		|| (value.context !== undefined && (typeof value.context !== "string" || value.context.length > 40_000))
		|| (value.path !== undefined && (typeof value.path !== "string" || value.path.length > 4_096))
		|| (value.requestId !== undefined && (typeof value.requestId !== "string" || value.requestId.length === 0 || value.requestId.length > 128))
	) {
		throw new RequestError(ERROR_INVALID_PARAMS, "pix/selection/assist requires cwd, action and non-empty text up to 20000 characters");
	}
	return {
		cwd: value.cwd, action: value.action, text: value.text,
		...(typeof value.context === "string" && value.context ? { context: value.context } : {}),
		...(typeof value.path === "string" && value.path ? { path: value.path } : {}),
		...(typeof value.requestId === "string" ? { requestId: value.requestId } : {}),
	};
}

export function parseDesktopFileAnnotateRequest(value: unknown): DesktopFileAnnotateRequest {
	if (
		!isRecord(value)
		|| typeof value.cwd !== "string"
		|| value.cwd.trim().length === 0
		|| typeof value.text !== "string"
		|| value.text.trim().length === 0
		|| value.text.length > FILE_ANNOTATE_MAX_TEXT
		|| (value.path !== undefined && (typeof value.path !== "string" || value.path.length > 4_096))
		|| (value.refresh !== undefined && typeof value.refresh !== "boolean")
		|| (value.requestId !== undefined && (typeof value.requestId !== "string" || value.requestId.length === 0 || value.requestId.length > 128))
	) {
		throw new RequestError(ERROR_INVALID_PARAMS, "pix/file/annotate requires cwd and non-empty file text");
	}
	return {
		cwd: value.cwd, text: value.text,
		...(typeof value.path === "string" && value.path ? { path: value.path } : {}),
		...(value.refresh === true ? { refresh: true } : {}),
		...(typeof value.requestId === "string" ? { requestId: value.requestId } : {}),
	};
}

export function parseDesktopDocumentTranslateRequest(value: unknown): DesktopDocumentTranslateRequest {
	if (
		!isRecord(value)
		|| typeof value.cwd !== "string"
		|| value.cwd.trim().length === 0
		|| typeof value.text !== "string"
		|| value.text.trim().length === 0
		|| value.text.length > DOCUMENT_TRANSLATE_MAX_TEXT
		|| (value.path !== undefined && (typeof value.path !== "string" || value.path.length > 4_096))
		|| (value.refresh !== undefined && typeof value.refresh !== "boolean")
		|| (value.requestId !== undefined && (typeof value.requestId !== "string" || value.requestId.length === 0 || value.requestId.length > 128))
	) {
		throw new RequestError(ERROR_INVALID_PARAMS, `pix/document/translate requires cwd and non-empty text up to ${DOCUMENT_TRANSLATE_MAX_TEXT} characters`);
	}
	return {
		cwd: value.cwd, text: value.text,
		...(typeof value.path === "string" && value.path ? { path: value.path } : {}),
		...(value.refresh === true ? { refresh: true } : {}),
		...(typeof value.requestId === "string" ? { requestId: value.requestId } : {}),
	};
}

export function parseDesktopUserMessageActionRequest(value: unknown): DesktopUserMessageActionRequest {
	const session = parseDesktopSessionRequest(value);
	if (
		!isRecord(value)
		|| typeof value.entryId !== "string"
		|| value.entryId.length === 0
		|| (value.action !== "copy" && value.action !== "undo" && value.action !== "rewind")
	) {
		throw new RequestError(ERROR_INVALID_PARAMS, "user-message action requires entryId and action copy|undo|rewind");
	}
	return { ...session, entryId: value.entryId, action: value.action };
}

export function parseDesktopImportSessionRequest(value: unknown): DesktopImportSessionRequest {
	const session = parseDesktopSessionRequest(value);
	if (!isRecord(value) || typeof value.path !== "string" || value.path.trim().length === 0) {
		throw new RequestError(ERROR_INVALID_PARAMS, "pix/session/import requires a non-empty string path field");
	}
	return { ...session, path: value.path };
}

export function parseDesktopToolResultRequest(value: unknown): DesktopToolResultRequest {
	const session = parseDesktopSessionRequest(value);
	if (!isRecord(value) || typeof value.toolCallId !== "string" || value.toolCallId.length === 0) {
		throw new RequestError(ERROR_INVALID_PARAMS, "request requires a non-empty string toolCallId field");
	}
	return { ...session, toolCallId: value.toolCallId };
}

export function parseDesktopSessionImageRequest(value: unknown): DesktopSessionImageRequest {
	const session = parseDesktopSessionRequest(value);
	if (!isRecord(value) || typeof value.imageId !== "string" || value.imageId.length === 0) {
		throw new RequestError(ERROR_INVALID_PARAMS, "request requires a non-empty string imageId field");
	}
	return { ...session, imageId: value.imageId };
}

export function parseDesktopQueueSubmitRequest(value: unknown): DesktopQueueSubmitRequest {
	const session = parseDesktopSessionRequest(value);
	if (!isRecord(value) || !Array.isArray(value.prompt) || typeof value.displayText !== "string") {
		throw new RequestError(ERROR_INVALID_PARAMS, "queue message requires prompt blocks and displayText");
	}
	return {
		...session,
		prompt: value.prompt as ContentBlock[],
		displayText: value.displayText,
		...(isRecord(value._meta) ? { _meta: value._meta } : {}),
	};
}

export function parseDesktopQueueActionRequest(value: unknown): DesktopQueueActionRequest {
	const session = parseDesktopSessionRequest(value);
	if (
		!isRecord(value)
		|| !["sdk-steering", "sdk-follow-up", "auto", "deferred", "fork"].includes(String(value.source))
		|| !Number.isSafeInteger(value.index)
		|| Number(value.index) < 0
		|| typeof value.text !== "string"
		|| !["cancel", "edit", "send-now"].includes(String(value.action))
	) {
		throw new RequestError(ERROR_INVALID_PARAMS, "invalid queue action request");
	}
	return {
		...session,
		source: value.source as DesktopQueueSource,
		index: Number(value.index),
		text: value.text,
		action: value.action as DesktopQueueAction,
	};
}

export function parseDesktopRegistryActionRequest(value: unknown): DesktopRegistryActionRequest {
	if (!isRecord(value) || typeof value.cwd !== "string" || value.cwd.trim().length === 0 || typeof value.action !== "string") {
		throw new RequestError(ERROR_INVALID_PARAMS, "registry action request requires an action");
	}
	const workspace = { cwd: value.cwd };
	if (value.action === "snapshot") return { ...workspace, action: "snapshot" };
	if (value.action === "migration-preview") {
		if (!Array.isArray(value.projects) || value.projects.length > 100 || !value.projects.every(p =>
			typeof p === "string" && p.startsWith("/") && p.length <= 32768 && !p.includes("\0"))) {
			throw new RequestError(ERROR_INVALID_PARAMS, "invalid migration projects");
		}
		return { ...workspace, action: "migration-preview", projects: value.projects };
	}
	if (value.action === "batch") {
		if (!validBatch(value)) throw new RequestError(ERROR_INVALID_PARAMS, "invalid registry batch");
		const batch = value as RegistryBatch;
		return { ...workspace, action: "batch", generation: batch.generation, items: batch.items };
	}
	if (value.action === "set-agent-model" || value.action === "reset-agent-model") {
		if (value.type !== "agent" || typeof value.name !== "string"
			|| !/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(value.name) || value.name.includes("..")) {
			throw new RequestError(ERROR_INVALID_PARAMS, "invalid agent model action request");
		}
		if (value.action === "reset-agent-model") return { ...workspace, action: value.action, type: "agent", name: value.name };
		if (typeof value.model !== "string" || value.model.length > 512
			|| !/^[^\s/:]+\/[^\s:]+(?::(?:off|minimal|low|medium|high|xhigh|max))?$/.test(value.model)) {
			throw new RequestError(ERROR_INVALID_PARAMS, "invalid agent model reference");
		}
		return { ...workspace, action: value.action, type: "agent", name: value.name, model: value.model };
	}
	if (value.action === "refresh" || value.action === "configure" || value.action === "project-key" || value.action === "push-project-resources" || value.action === "keep-project-key" || value.action === "migrate-project-key" || value.action === "pull-resources" || value.action === "push-resources") {
		return { ...workspace, action: value.action };
	}
	if (value.action === "install" || value.action === "install-global" || value.action === "update" || value.action === "push"
		|| value.action === "uninstall" || value.action === "remove" || value.action === "make-local" || value.action === "tags" || value.action === "toggle-scope"
		|| value.action === "merge" || value.action === "mark-merged" || value.action === "restore" || value.action === "history") {
		if (
			(value.type !== "skill" && value.type !== "agent")
			|| typeof value.name !== "string"
			|| !/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(value.name)
			|| value.name.includes("..")
		) {
			throw new RequestError(ERROR_INVALID_PARAMS, "invalid registry resource action request");
		}
		if (value.action === "restore" || value.action === "history") {
			if (value.action === "history" && value.revision === undefined && value.generation === undefined) {
				return { ...workspace, action: "history", type: value.type, name: value.name };
			}
			if ((value.action === "history" || value.generation !== undefined)
				&& (typeof value.generation !== "string" || !/^[a-f0-9]{64}$/.test(value.generation))) {
				throw new RequestError(ERROR_INVALID_PARAMS, "invalid registry history generation");
			}
			if (typeof value.revision !== "string" || !/^[0-9a-f]{7,64}$/i.test(value.revision)) {
				throw new RequestError(ERROR_INVALID_PARAMS, "invalid registry restore revision");
			}
			return { ...workspace, action: value.action, type: value.type, name: value.name, revision: value.revision, ...(typeof value.generation === "string" ? { generation: value.generation } : {}) };
		}
		if (value.action === "merge") {
			if (value.writeConflictMarkers !== undefined && typeof value.writeConflictMarkers !== "boolean") {
				throw new RequestError(ERROR_INVALID_PARAMS, "invalid registry merge request");
			}
			return { ...workspace, action: value.action, type: value.type, name: value.name, ...(value.writeConflictMarkers ? { writeConflictMarkers: true } : {}) };
		}
		return {
			...workspace,
			action: value.action,
			type: value.type,
			name: value.name,
		};
	}
	if (value.action === "merge-project" || value.action === "mark-merged-project") {
		if (!["tasks", "plans", "workspace"].includes(String(value.scope))
			|| (value.writeConflictMarkers !== undefined && typeof value.writeConflictMarkers !== "boolean")) {
			throw new RequestError(ERROR_INVALID_PARAMS, "invalid registry project merge request");
		}
		return {
			...workspace,
			action: value.action,
			scope: value.scope as DesktopRegistryProjectArtifact,
			...(value.action === "merge-project" && value.writeConflictMarkers ? { writeConflictMarkers: true } : {}),
		};
	}
	if (value.action === "push-project" || value.action === "pull-project" || value.action === "sync-project") {
		if (!["tasks", "plans", "workspace", "project"].includes(String(value.scope))) {
			throw new RequestError(ERROR_INVALID_PARAMS, "invalid registry project scope");
		}
		return {
			...workspace,
			action: value.action,
			scope: value.scope as DesktopRegistryProjectScope,
		};
	}
	throw new RequestError(ERROR_INVALID_PARAMS, `unsupported registry action: ${value.action}`);
}

export function parseDesktopRegistryDiffRequest(value: unknown): DesktopRegistryDiffRequest {
	const invalid = (): never => {
		throw new RequestError(
			ERROR_INVALID_PARAMS,
			"registry diff request requires cwd, type skill|agent with a valid resource name or type project with an artifact, and mode compare|merge",
		);
	};
	if (!isRecord(value) || typeof value.cwd !== "string" || value.cwd.trim().length === 0) return invalid();
	if (value.mode !== undefined && value.mode !== "compare" && value.mode !== "merge") return invalid();
	const mode: DesktopRegistryDiffMode = value.mode === "merge" ? "merge" : "compare";
	if (value.type === "project") {
		if (!["tasks", "plans", "workspace"].includes(String(value.artifact))) return invalid();
		return { cwd: value.cwd, mode, type: "project", artifact: value.artifact as DesktopRegistryProjectArtifact };
	}
	if (
		(value.type !== "skill" && value.type !== "agent")
		|| typeof value.name !== "string"
		|| !/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(value.name)
		|| value.name.includes("..")
	) return invalid();
	return { cwd: value.cwd, mode, type: value.type, name: value.name };
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}
