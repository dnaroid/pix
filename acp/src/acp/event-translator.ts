/**
 * Translation of pi `JsonAgentSessionEvent`s into ACP `session/update`
 * notifications (roadmap step 2 of wiki/architecture/acp.md).
 *
 * Mapping (pi → ACP):
 * - `message_update` + `text_delta`     → `agent_message_chunk` (text)
 * - `message_update` + `thinking_delta` → `agent_thought_chunk` (text)
 * - `tool_execution_start`              → `tool_call` (title/kind/locations from args)
 * - `tool_execution_update`             → `tool_call_update` (streamed content)
 * - `tool_execution_end`                → `tool_call_update` (status + content + diffs)
 *
 * The translator is stateful per pi session: tool call arguments recorded at
 * `tool_execution_start` are reused at `tool_execution_end` (pi does not
 * repeat them there) to build structured diffs and locations.
 *
 * Lifecycle events (`agent_start`/`agent_end`/`agent_settled`) are consumed by
 * the prompt runner in `pix-acp-agent.ts`, not by this translator.
 */

import type { JsonAgentSessionEvent } from "@earendil-works/pi-coding-agent";
import type {
	Diff,
	SessionNotification,
	SessionUpdate,
	ToolCallContent,
	ToolCallLocation,
	ToolKind,
} from "@agentclientprotocol/sdk";
import { assistantFailureUpdate } from "./assistant-failure-update.js";
import { customMessageUpdate } from "./custom-message-update.js";

/** The JSON wire shape of a pi `message_update` event. */
type JsonMessageUpdateEvent = Extract<JsonAgentSessionEvent, { type: "message_update" }>;
type AssistantMessageEvent = JsonMessageUpdateEvent["assistantMessageEvent"];

export interface TranslateContext {
	/** ACP session id the notifications belong to. */
	readonly sessionId: string;
	/** Session cwd; used to resolve relative tool paths for locations/diffs. */
	readonly cwd: string;
}

interface RecordedToolCall {
	readonly toolName: string;
	readonly args: unknown;
}

export class EventTranslator {
	private readonly toolCalls = new Map<string, RecordedToolCall>();
	private readonly assistantBlocks = new Map<string, string>();

	constructor(private readonly context: TranslateContext) {}

	translate(event: JsonAgentSessionEvent, cancellationRequested = false): SessionNotification[] {
		const updates = this.eventToUpdates(event, cancellationRequested);
		return updates.map((update) => ({ sessionId: this.context.sessionId, update }));
	}

	private eventToUpdates(event: JsonAgentSessionEvent, cancellationRequested: boolean): SessionUpdate[] {
		switch (event.type) {
			case "message_update":
				if (cancellationRequested) {
					this.assistantBlocks.clear();
					return [];
				}
				return this.messageUpdateToUpdates(event.assistantMessageEvent);
			case "message_end": {
				const update = assistantFailureUpdate(event.message, "unknown", cancellationRequested)
					?? customMessageUpdate(event.message);
				return update ? [update] : [];
			}
			case "tool_execution_start":
				return [this.toolExecutionStartToUpdate(event)];
			case "tool_execution_update":
				return toolExecutionUpdateToUpdate(event);
			case "tool_execution_end":
				return [this.toolExecutionEndToUpdate(event)];
			default:
				// Lifecycle events are handled by the prompt runner; bash output
				// streaming and bookkeeping events have no ACP mapping yet.
				return [];
		}
	}

	private messageUpdateToUpdates(event: AssistantMessageEvent): SessionUpdate[] {
		switch (event.type) {
			case "start":
				this.assistantBlocks.clear();
				return [];
			case "text_start":
				this.assistantBlocks.set(blockKey("text", event.contentIndex), "");
				return [];
			case "text_delta":
				this.appendAssistantBlock("text", event.contentIndex, event.delta);
				return [chunk("agent_message_chunk", event.delta)];
			case "text_end":
				return this.authoritativeBlockSuffix("text", event.contentIndex, event.content, "agent_message_chunk");
			case "thinking_start":
				this.assistantBlocks.set(blockKey("thinking", event.contentIndex), "");
				// Some providers expose opaque/redacted reasoning with no deltas.
				// Emit a zero-width marker so Desktop still keeps the compact
				// "thinking" activity row even when there is no visible body.
				return [chunk("agent_thought_chunk", "\u200B")];
			case "thinking_delta":
				this.appendAssistantBlock("thinking", event.contentIndex, event.delta);
				return [chunk("agent_thought_chunk", event.delta)];
			case "thinking_end":
				return this.authoritativeBlockSuffix("thinking", event.contentIndex, event.content, "agent_thought_chunk");
			case "done":
			case "error":
				this.assistantBlocks.clear();
				return [];
			default:
				// Tool-call frame events are represented by the separate
				// tool_execution_* session events used below.
				return [];
		}
	}

	private appendAssistantBlock(kind: "text" | "thinking", contentIndex: number, delta: string): void {
		const key = blockKey(kind, contentIndex);
		this.assistantBlocks.set(key, `${this.assistantBlocks.get(key) ?? ""}${delta}`);
	}

	private authoritativeBlockSuffix(
		kind: "text" | "thinking",
		contentIndex: number,
		authoritative: string,
		sessionUpdate: "agent_message_chunk" | "agent_thought_chunk",
	): SessionUpdate[] {
		const key = blockKey(kind, contentIndex);
		const streamed = this.assistantBlocks.get(key) ?? "";
		this.assistantBlocks.delete(key);
		if (!authoritative || authoritative === streamed) return [];
		if (!authoritative.startsWith(streamed)) return [];
		const suffix = authoritative.slice(streamed.length);
		return suffix ? [chunk(sessionUpdate, suffix)] : [];
	}

	private toolExecutionStartToUpdate(event: Extract<JsonAgentSessionEvent, { type: "tool_execution_start" }>): SessionUpdate {
		this.toolCalls.set(event.toolCallId, { toolName: event.toolName, args: event.args });
		const args = asRecord(event.args);
		// Tool names are matched case-insensitively: the pix tools suite
		// exposes capitalized aliases (Write/Edit/Read/...) of the pi tools.
		const name = event.toolName.toLowerCase();
		return {
			sessionUpdate: "tool_call",
			toolCallId: event.toolCallId,
			name: event.toolName,
			title: toolTitle(name, args),
			kind: toolKind(name),
			status: "in_progress",
			rawInput: event.args ?? undefined,
			locations: toolLocations(this.context, name, args),
		} as SessionUpdate;
	}

	private toolExecutionEndToUpdate(event: Extract<JsonAgentSessionEvent, { type: "tool_execution_end" }>): SessionUpdate {
		const recorded = this.toolCalls.get(event.toolCallId);
		const name = (recorded?.toolName ?? event.toolName).toLowerCase();
		const result = asRecord(event.result);
		const content = [...toolResultContent(result), ...toolResultDiffs(this.context, name, recorded?.args, event.isError)];
		this.toolCalls.delete(event.toolCallId);
		const update: Record<string, unknown> = {
			sessionUpdate: "tool_call_update",
			toolCallId: event.toolCallId,
			status: event.isError ? "failed" : "completed",
		};
		if (content.length > 0) update.content = content;
		const details = result?.["details"];
		if (details !== undefined) update.rawOutput = details;
		return update as SessionUpdate;
	}
}

function blockKey(kind: "text" | "thinking", contentIndex: number): string {
	return `${kind}:${contentIndex}`;
}

function chunk(sessionUpdate: "agent_message_chunk" | "agent_thought_chunk", text: string): SessionUpdate {
	return {
		sessionUpdate,
		content: { type: "text", text },
	} as SessionUpdate;
}

function toolExecutionUpdateToUpdate(event: Extract<JsonAgentSessionEvent, { type: "tool_execution_update" }>): SessionUpdate[] {
	const content = toolResultContent(asRecord(event.partialResult));
	if (content.length === 0) return [];
	return [
		{
			sessionUpdate: "tool_call_update",
			toolCallId: event.toolCallId,
			content,
		} as SessionUpdate,
	];
}

/** Map pi tool result content blocks (text/image) to ACP tool call content. */
function toolResultContent(result: Record<string, unknown> | undefined): ToolCallContent[] {
	const blocks = result?.["content"];
	if (!Array.isArray(blocks)) return [];
	const content: ToolCallContent[] = [];
	for (const block of blocks) {
		const record = asRecord(block);
		if (!record) continue;
		if (record["type"] === "text" && typeof record["text"] === "string") {
			content.push({ type: "content", content: { type: "text", text: record["text"] } });
		} else if (record["type"] === "image" && typeof record["data"] === "string" && typeof record["mimeType"] === "string") {
			content.push({
				type: "content",
				content: { type: "image", data: record["data"], mimeType: record["mimeType"] },
			});
		}
	}
	return content;
}

/**
 * Structured diffs for file-mutating tools, computed from the recorded tool
 * call arguments (the source Zed needs to render an inline diff view).
 */
function toolResultDiffs(context: TranslateContext, toolName: string, args: unknown, isError: boolean): ToolCallContent[] {
	if (isError) return [];
	const record = asRecord(args);
	if (!record) return [];
	if (toolName === "edit") {
		const path = toolPath(record);
		if (!path) return [];
		const edits = record["edits"];
		if (!Array.isArray(edits)) return [];
		const diffs: ToolCallContent[] = [];
		for (const edit of edits) {
			const e = asRecord(edit);
			if (!e || typeof e["oldText"] !== "string" || typeof e["newText"] !== "string") continue;
			diffs.push(diffContent(context, path, e["oldText"], e["newText"]));
		}
		return diffs;
	}
	if (toolName === "write") {
		const path = toolPath(record);
		const text = record["content"];
		if (!path || typeof text !== "string") return [];
		return [diffContent(context, path, null, text)];
	}
	return [];
}

function diffContent(context: TranslateContext, path: string, oldText: string | null, newText: string): ToolCallContent {
	const diff: Diff = { path: resolveToolPath(context, path), newText };
	if (oldText !== null) diff.oldText = oldText;
	return { type: "diff", ...diff };
}

const TOOL_KINDS: Record<string, ToolKind> = {
	read: "read",
	ls: "read",
	edit: "edit",
	write: "edit",
	apply_patch: "edit",
	ast_apply: "edit",
	multiedit: "edit",
	find: "search",
	grep: "search",
	bash: "execute",
};

export function toolKind(toolName: string): ToolKind {
	return TOOL_KINDS[toolName] ?? "other";
}

export function toolTitle(toolName: string, args: Record<string, unknown> | undefined): string {
	const path = args ? toolPath(args) : undefined;
	switch (toolName) {
		case "read":
		case "edit":
		case "write":
		case "ls":
			return path ? `${cap(toolName)} ${path}` : cap(toolName);
		case "find":
		case "grep": {
			const pattern = args?.["pattern"];
			return typeof pattern === "string" ? `${cap(toolName)} ${pattern}` : cap(toolName);
		}
		case "bash": {
			const command = args?.["command"];
			if (typeof command !== "string" || command.length === 0) return "Bash";
			const firstLine = command.split("\n")[0]!.trim();
			// Cap the whole title at 80 chars: "Bash: " (6) + command + ellipsis.
			const budget = 80 - "Bash: ".length - 1;
			return firstLine.length > 80 - "Bash: ".length
				? `Bash: ${firstLine.slice(0, budget)}…`
				: `Bash: ${firstLine}`;
		}
		default:
			return toolName;
	}
}

export function toolLocations(context: TranslateContext, toolName: string, args: Record<string, unknown> | undefined): ToolCallLocation[] | undefined {
	const path = args ? toolPath(args) : undefined;
	if (!path) return undefined;
	switch (toolName) {
		case "read":
		case "edit":
		case "write":
		case "ls":
			return [{ path: resolveToolPath(context, path) }];
		default:
			return undefined;
	}
}

function toolPath(args: Record<string, unknown>): string | undefined {
	const path = args["file_path"] ?? args["path"];
	return typeof path === "string" && path.length > 0 ? path : undefined;
}

function resolveToolPath(context: TranslateContext, path: string): string {
	if (path.startsWith("/")) return path;
	return `${context.cwd.replace(/\/+$/, "")}/${path}`;
}

function cap(name: string): string {
	return name.charAt(0).toUpperCase() + name.slice(1);
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
	return typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined;
}
