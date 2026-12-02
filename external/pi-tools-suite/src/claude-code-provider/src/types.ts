import type { AssistantMessage, Context, Tool } from "@earendil-works/pi-ai";
import type { SessionResolution } from "./session-registry.ts";
import type { ApiRetryNotice } from "./api-retry.ts";

export type ClaudeSubscriptionType = "pro" | "max" | "team" | "enterprise";

export interface ClaudeInstallation {
  executable: string;
  version: string;
  subscriptionType: ClaudeSubscriptionType;
}

export interface ClaudeAuthStatus {
  loggedIn?: boolean;
  authMethod?: string;
  apiProvider?: string;
  subscriptionType?: string;
}

export interface NativeImageAttachment {
  /** Correlation with image_attachment records; not an @file reference. */
  attachment: string;
  source: { type: "base64"; media_type: string; data: string };
}

export interface PreparedRequest {
  directory: string;
  imageStoreDirectory?: string;
  transcriptBlocks: string[];
  attachmentPaths: string[];
  nativeImages: NativeImageAttachment[];
  systemPromptPath: string;
  catalogPath?: string;
  violationPath?: string;
  readyPath?: string;
  bunConfigPath?: string;
  toolNames: Map<string, string>;
  transcriptBytes: number;
  catalogBytes: number;
  /** Image content blocks, which is what the per-request image limit counts. */
  imageCount: number;
  /** Bytes actually written, so identical images are counted once. */
  imageBytes: number;
}

export interface RequestMetrics {
  /** 5 changed `imageCount` from written attachments to image content blocks. */
  schemaVersion: 5;
  timestamp: string;
  platform: NodeJS.Platform;
  architecture: string;
  nodeVersion: string;
  claudeVersion: string;
  /** Identifies this maintained adapter rather than a separately installed npm copy. */
  adapterSource?: "pi-tools-suite-vendored";
  requestedModel: string;
  resolvedModel?: string;
  effort: string;
  messageCount: number;
  toolCount: number;
  /** Where this request's working directory came from; absent when no session was resolved. */
  sessionResolution?: SessionResolution;
  /** Image content blocks, matching what an `image_count` rejection counted. */
  imageCount: number;
  transcriptBytes: number;
  catalogBytes: number;
  imageBytes: number;
  estimatedInputTokens: number;
  servedContextWindow?: number;
  servedMaxOutputTokens?: number;
  cacheRead: number;
  cacheWrite: number;
  cacheHitPercent?: number;
  inputTokens: number;
  outputTokens: number;
  durationMs?: number;
  lastPhase: string;
  cleanupComplete: boolean;
  stopReason?: string;
  errorCategory?: string;
  /** Bounded, content-free detail for a rejected tool name. No arguments or paths. */
  toolNameMismatch?: ToolNameMismatch;
  /** Bare names normalized at proposal start, including requests that later fail. */
  toolNameNormalizationCount?: number;
  /** Advisory retries after validated init and before message_start, per attempt. */
  preStreamRetries?: { count: number; last: ApiRetryNotice };
  /** This attempt's MCP readiness timeout triggered the single automatic relaunch. */
  mcpStartupRetried?: boolean;
  /** This attempt is that relaunch. */
  mcpStartupRetry?: boolean;
  exitCode?: number | null;
  exitSignal?: NodeJS.Signals | null;
  terminationExpected: boolean;
  /** Content-free launch budgets; original caller value precedes recovery reductions. */
  timeouts?: {
    callerTotalMs?: number;
    configuredTotalMs: number;
    totalSource: "environment" | "default";
    requestBudgetMs: number;
    effectiveTotalMs: number;
    effectiveIdleMs: number;
    effectiveReadyMs: number;
    recoveryAttempt: boolean;
  };
}

export interface ToolNameMismatch {
  proposedName: string;
  classification: "unqualified_active" | "unknown_qualified" | "unrecognized";
  expectedTransportName?: string;
  catalogSize: number;
  catalogFingerprint: string;
  initializationValidated: boolean;
}

export interface SearchMetrics {
  schemaVersion: 1;
  timestamp: string;
  platform: NodeJS.Platform;
  architecture: string;
  nodeVersion: string;
  claudeVersion: string;
  requestBytes: number;
  capturedBytes: number;
  resultBytes: number;
  durationMs: number;
  lastPhase: string;
  initialized: boolean;
  cleanupComplete: boolean;
  errorCategory?: string;
  exitCode?: number | null;
  exitSignal?: NodeJS.Signals | null;
}

export interface LogicalProviderPayload {
  systemPrompt?: string;
  messages: Context["messages"];
  tools?: Tool[];
}

/** The assistant message a provider request builds up and publishes. */
export type MutableOutput = AssistantMessage;
