import { createHash } from "node:crypto";

import { diagnosticErrorType, suiteDiagnostics } from "../lib/suite-diagnostics.js";
import { SESSION_LIMITS, type SessionParams } from "../session/parameters.js";
import { isDcpContinuityRead, readDcpContinuity } from "./dcp-continuity.js";
import { scanSearchFile } from "./search-file.js";

type Scope = "active" | "all";
type UnknownRecord = Record<string, unknown>;

type SessionManagerLike = {
	getBranch?: () => unknown;
	getEntries?: () => unknown;
	getHeader?: () => unknown;
	getSessionFile?: () => unknown;
	getSessionId?: () => unknown;
	getLeafId?: () => unknown;
	getSessionName?: () => unknown;
};

type EntryLike = UnknownRecord & {
	id: string;
	type: string;
	parentId?: string | null;
	timestamp?: string;
};

type ToolCallLike = {
	id: string;
	name: string;
	arguments: unknown;
	entryId: string;
};

type FileEvidence = {
	readFiles: string[];
	modifiedFiles: string[];
};

type Section = {
	id: string;
	startEntryId: string;
	endEntryId: string;
	entries: EntryLike[];
	label: string;
};

type RecoveryCursor =
	| { version: 1; kind: "overview"; scope: Scope; afterSectionId: string }
	| { version: 1; kind: "search"; scope: Scope; query?: string; queryHash?: string; caseSensitive: boolean; includeThinking?: boolean; afterEntryId: string }
	| { version: 1; kind: "read"; scope: Scope; sectionId?: string; entryId: string; offset: number };

const MAX_OUTPUT_CHARS = 30_000;
const DEFAULT_BODY_CHARS = 2_000;
const MAX_BODY_CHARS = SESSION_LIMITS.bodyChars;
const DEFAULT_SECTION_ENTRIES = 20;
const MAX_SECTION_ENTRIES = SESSION_LIMITS.entries;
const DEFAULT_SEARCH_RESULTS = 20;
const MAX_SEARCH_RESULTS = SESSION_LIMITS.matches;
const DEFAULT_OVERVIEW_SECTIONS = 20;
const MAX_OVERVIEW_SECTIONS = SESSION_LIMITS.sections;
const DEFAULT_RECENT_ERRORS = 5;
const MAX_RECENT_ERRORS = SESSION_LIMITS.errors;
const MAX_RECOVERY_FILES = 200;
const MAX_PENDING_TOOL_CALLS = 50;
const MAX_SEARCH_QUERY_CHARS = SESSION_LIMITS.queryChars;
const CURSOR_VERSION = 1;
const DCP_CONTROL_CUSTOM_TYPES = new Set(["dcp-journal", "dcp-nudge"]);

const READ_TOOL_NAMES = new Set([
	"read",
	"grep",
	"glob",
	"find",
	"ls",
	"ast_grep",
	"repo_inspect",
	// Persisted sessions can still contain pre-consolidation tool calls.
	"repo_architecture",
	"repo_structure",
	"repo_ast",
	"repo_explain",
	"repo_deps",
	"project_search",
	"repo_context",
	"repo_audit",
]);

const MUTATING_TOOL_NAMES = new Set(["write", "edit", "apply_patch", "ast_apply"]);

function isRecord(value: unknown): value is UnknownRecord {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isEntry(value: unknown): value is EntryLike {
	return isRecord(value) && typeof value.id === "string" && value.id.length > 0
		&& typeof value.type === "string" && value.type.length > 0;
}

function isDcpControlEntry(entry: EntryLike): boolean {
	return entry.type === "custom" && typeof entry.customType === "string" && DCP_CONTROL_CUSTOM_TYPES.has(entry.customType);
}

function clampInteger(value: unknown, fallback: number, minimum: number, maximum: number): number {
	if (typeof value !== "number" || !Number.isFinite(value)) return fallback;
	return Math.min(maximum, Math.max(minimum, Math.floor(value)));
}

function scopeFrom(value: unknown): Scope {
	return value === "all" ? "all" : "active";
}

function callSafely<T>(operation: (() => unknown) | undefined, fallback: T): T {
	if (!operation) return fallback;
	try {
		return operation() as T;
	} catch {
		return fallback;
	}
}

function sessionManagerFrom(context: unknown): SessionManagerLike | undefined {
	if (!isRecord(context) || !isRecord(context.sessionManager)) return undefined;
	return context.sessionManager as SessionManagerLike;
}

function entriesFor(manager: SessionManagerLike | undefined, scope: Scope): EntryLike[] {
	if (!manager) return [];
	const raw = callSafely<unknown>(
		scope === "all"
			? () => manager.getEntries?.()
			: () => manager.getBranch?.(),
		[],
	);
	return Array.isArray(raw) ? raw.filter(isEntry).filter((entry) => !isDcpControlEntry(entry)) : [];
}

function encodeCursor(cursor: RecoveryCursor): string {
	return Buffer.from(JSON.stringify(cursor), "utf8").toString("base64url");
}

function decodeCursor(value: unknown): RecoveryCursor | undefined {
	if (typeof value !== "string" || value.length === 0 || value.length > 2_000) return undefined;
	try {
		const parsed = JSON.parse(Buffer.from(value, "base64url").toString("utf8"));
		if (!isRecord(parsed) || parsed.version !== CURSOR_VERSION || typeof parsed.kind !== "string") return undefined;
		if (parsed.scope !== "active" && parsed.scope !== "all") return undefined;
		if (parsed.kind === "overview" && typeof parsed.afterSectionId === "string") {
			return parsed as RecoveryCursor;
		}
		if (
			parsed.kind === "search" && (typeof parsed.query === "string" || typeof parsed.queryHash === "string")
			&& typeof parsed.caseSensitive === "boolean"
			&& (parsed.includeThinking === undefined || typeof parsed.includeThinking === "boolean")
			&& typeof parsed.afterEntryId === "string"
		) {
			return parsed as RecoveryCursor;
		}
		if (
			parsed.kind === "read" && typeof parsed.entryId === "string" && typeof parsed.offset === "number"
			&& Number.isInteger(parsed.offset) && parsed.offset >= 0
			&& (parsed.sectionId === undefined || typeof parsed.sectionId === "string")
		) {
			return parsed as RecoveryCursor;
		}
	} catch {
		return undefined;
	}
	return undefined;
}

function messageFrom(entry: EntryLike): UnknownRecord | undefined {
	return entry.type === "message" && isRecord(entry.message) ? entry.message : undefined;
}

function messageRole(entry: EntryLike): string | undefined {
	const role = messageFrom(entry)?.role;
	return typeof role === "string" ? role : undefined;
}

function textFromContent(content: unknown): string {
	if (typeof content === "string") return content;
	if (!Array.isArray(content)) return "";

	return content
		.filter((part) => isRecord(part) && part.type === "text" && typeof part.text === "string")
		.map((part) => (part as UnknownRecord).text as string)
		.join("\n");
}

function toolCallsFrom(entry: EntryLike): ToolCallLike[] {
	const message = messageFrom(entry);
	if (!message || !Array.isArray(message.content)) return [];

	const calls: ToolCallLike[] = [];
	for (const part of message.content) {
		if (!isRecord(part) || part.type !== "toolCall" || typeof part.id !== "string" || typeof part.name !== "string") continue;
		calls.push({ id: part.id, name: part.name, arguments: part.arguments, entryId: entry.id });
	}
	return calls;
}

function toolResultFrom(entry: EntryLike): UnknownRecord | undefined {
	const message = messageFrom(entry);
	return message?.role === "toolResult" ? message : undefined;
}

function summaryFrom(entry: EntryLike): string {
	if ((entry.type === "compaction" || entry.type === "branch_summary") && typeof entry.summary === "string") {
		return entry.summary;
	}
	return "";
}

function entryText(entry: EntryLike): string {
	const message = messageFrom(entry);
	const chunks: string[] = [];

	if (message) {
		const text = textFromContent(message.content);
		if (text) chunks.push(text);
		for (const call of toolCallsFrom(entry)) {
			chunks.push(call.name, serializeJson(call.arguments));
		}
		if (message.role === "toolResult") {
			const toolName = typeof message.toolName === "string" ? message.toolName : "unknown";
			const callId = typeof message.toolCallId === "string" ? message.toolCallId : "unknown";
			chunks.push(`tool_result ${toolName}#${callId}`);
		}
	} else if (entry.type === "custom_message") {
		const text = textFromContent(entry.content);
		if (text) chunks.push(text);
	}

	const summary = summaryFrom(entry);
	if (summary) chunks.push(summary);
	return chunks.join("\n");
}

function preview(value: string, maximum = 120): string {
	const singleLine = value.replace(/\s+/g, " ").trim();
	if (singleLine.length <= maximum) return singleLine;
	return `${singleLine.slice(0, Math.max(0, maximum - 1))}…`;
}

function truncate(value: string, maximum: number): string {
	if (value.length <= maximum) return value;
	return `${value.slice(0, Math.max(0, maximum - 20))}\n…[truncated]`;
}

function safeJson(value: unknown, maximum = 2_000): string {
	return truncate(serializeJson(value), maximum);
}

function serializeJson(value: unknown): string {
	try {
		const json = JSON.stringify(value);
		return json ?? String(value);
	} catch {
		return "[unserializable]";
	}
}

function sectionLabel(entry: EntryLike): string {
	const role = messageRole(entry);
	const text = entryText(entry);
	if (role === "user") return preview(text) || "User message";
	if (entry.type === "compaction") return `Compaction: ${preview(text) || entry.id}`;
	if (entry.type === "branch_summary") return `Branch summary: ${preview(text) || entry.id}`;
	return preview(text) || `${entry.type} ${entry.id}`;
}

function isSectionStart(entry: EntryLike, index: number): boolean {
	return index === 0 || messageRole(entry) === "user" || entry.type === "compaction" || entry.type === "branch_summary";
}

function buildSections(entries: EntryLike[]): Section[] {
	const sections: Section[] = [];
	for (let index = 0; index < entries.length; index += 1) {
		const entry = entries[index]!;
		if (isSectionStart(entry, index)) {
			sections.push({
				id: `section:${entry.id}`,
				startEntryId: entry.id,
				endEntryId: entry.id,
				entries: [entry],
				label: sectionLabel(entry),
			});
			continue;
		}

		const section = sections[sections.length - 1]!;
		section.entries.push(entry);
		section.endEntryId = entry.id;
	}
	return sections;
}

function stringValues(value: unknown): string[] {
	if (typeof value === "string") return value.trim() ? [value.trim()] : [];
	if (!Array.isArray(value)) return [];
	return value.filter((item): item is string => typeof item === "string" && item.trim().length > 0).map((item) => item.trim());
}

function pathsFromArguments(argumentsValue: unknown): string[] {
	if (!isRecord(argumentsValue)) return [];
	const paths = [
		...stringValues(argumentsValue.path),
		...stringValues(argumentsValue.file_path),
		...stringValues(argumentsValue.paths),
	];
	return [...new Set(paths)];
}

function patchPaths(argumentsValue: unknown): string[] {
	if (!isRecord(argumentsValue)) return [];
	let patch = "";
	if (typeof argumentsValue.input === "string") patch = argumentsValue.input;
	else if (typeof argumentsValue.patch === "string") patch = argumentsValue.patch;
	if (!patch) return [];

	const paths: string[] = [];
	for (const line of patch.split(/\r?\n/)) {
		const piHeader = line.match(/^\*\*\* (?:Add|Update|Delete) File: (.+)$/) ?? line.match(/^\*\*\* Move to: (.+)$/);
		const unifiedHeader = line.match(/^\+\+\+ (?:b\/)?(.+)$/);
		const candidate = piHeader?.[1] ?? unifiedHeader?.[1];
		if (candidate && candidate !== "/dev/null") paths.push(candidate.trim());
	}
	return [...new Set(paths.filter(Boolean))];
}

function evidenceFromEntries(entries: EntryLike[]): FileEvidence {
	const readFiles = new Set<string>();
	const modifiedFiles = new Set<string>();

	for (const entry of entries) {
		for (const call of toolCallsFrom(entry)) {
			const normalizedName = call.name.toLowerCase();
			if (READ_TOOL_NAMES.has(normalizedName)) {
				for (const file of pathsFromArguments(call.arguments)) readFiles.add(file);
			}
			if (MUTATING_TOOL_NAMES.has(normalizedName)) {
				for (const file of pathsFromArguments(call.arguments)) modifiedFiles.add(file);
				if (normalizedName === "apply_patch") {
					for (const file of patchPaths(call.arguments)) modifiedFiles.add(file);
				}
			}
		}

		if ((entry.type === "compaction" || entry.type === "branch_summary") && isRecord(entry.details)) {
			for (const file of stringValues(entry.details.readFiles)) readFiles.add(file);
			for (const file of stringValues(entry.details.modifiedFiles)) modifiedFiles.add(file);
		}
	}

	return { readFiles: [...readFiles], modifiedFiles: [...modifiedFiles] };
}

function sectionSummary(section: Section): UnknownRecord {
	const roles: Record<string, number> = {};
	let toolCalls = 0;
	let toolResults = 0;
	let errors = 0;

	for (const entry of section.entries) {
		const role = messageRole(entry);
		if (role) roles[role] = (roles[role] ?? 0) + 1;
		toolCalls += toolCallsFrom(entry).length;
		const result = toolResultFrom(entry);
		if (result) {
			toolResults += 1;
			if (result.isError === true) errors += 1;
		}
	}

	const files = evidenceFromEntries(section.entries);
	return {
		id: section.id,
		label: section.label,
		startEntryId: section.startEntryId,
		endEntryId: section.endEntryId,
		entryCount: section.entries.length,
		roles,
		toolCalls,
		toolResults,
		errors,
		readFileCount: files.readFiles.length,
		modifiedFileCount: files.modifiedFiles.length,
	};
}

function boundedHeadAndTail<T>(values: T[], maximum: number): { values: T[]; omitted: number } {
	if (values.length <= maximum) return { values, omitted: 0 };
	const headCount = Math.ceil(maximum / 2);
	const tailCount = Math.floor(maximum / 2);
	return {
		values: [...values.slice(0, headCount), ...values.slice(values.length - tailCount)],
		omitted: values.length - maximum,
	};
}

function leafCount(entries: EntryLike[]): number {
	if (entries.length === 0) return 0;
	const ids = new Set(entries.map((entry) => entry.id));
	const parents = new Set(
		entries
			.map((entry) => entry.parentId)
			.filter((parentId): parentId is string => typeof parentId === "string" && ids.has(parentId)),
	);
	return entries.reduce((count, entry) => count + (parents.has(entry.id) ? 0 : 1), 0);
}

function renderEntryFull(entry: EntryLike): string {
	const heading = [`[${entry.id}]`, entry.timestamp, entry.type, messageRole(entry)].filter(Boolean).join(" ");
	const lines = [heading];
	const message = messageFrom(entry);

	if (message) {
		const text = textFromContent(message.content);
		if (text) lines.push(text);
		for (const call of toolCallsFrom(entry)) {
			lines.push(`tool_call ${call.name}#${call.id} ${serializeJson(call.arguments)}`);
		}
		if (message.role === "toolResult") {
			const toolName = typeof message.toolName === "string" ? message.toolName : "unknown";
			const callId = typeof message.toolCallId === "string" ? message.toolCallId : "unknown";
			lines.push(`tool_result ${toolName}#${callId}${message.isError === true ? " error" : ""}`);
		}
	} else if (entry.type === "compaction") {
		lines.push(summaryFrom(entry));
		if (typeof entry.firstKeptEntryId === "string") lines.push(`firstKeptEntryId: ${entry.firstKeptEntryId}`);
		if (typeof entry.tokensBefore === "number") lines.push(`tokensBefore: ${entry.tokensBefore}`);
	} else if (entry.type === "branch_summary") {
		lines.push(summaryFrom(entry));
		if (typeof entry.fromId === "string") lines.push(`fromId: ${entry.fromId}`);
	} else if (entry.type === "custom_message") {
		const text = textFromContent(entry.content);
		if (text) lines.push(text);
	} else {
		const fields = Object.fromEntries(
			Object.entries(entry).filter(([key]) => !["id", "parentId", "timestamp", "type"].includes(key)),
		);
		if (Object.keys(fields).length > 0) lines.push(safeJson(fields, MAX_BODY_CHARS));
	}

	return lines.join("\n");
}

function renderEntry(entry: EntryLike, bodyChars: number): string {
	return truncate(renderEntryFull(entry), bodyChars);
}

function readEntryChunk(entry: EntryLike, offset: number, bodyChars: number): { text: string; nextOffset?: number } {
	const rendered = renderEntryFull(entry);
	const start = Math.min(Math.max(0, offset), rendered.length);
	const end = Math.min(rendered.length, start + bodyChars);
	return {
		text: rendered.slice(start, end),
		...(end < rendered.length ? { nextOffset: end } : {}),
	};
}

function contentResult(payload: unknown, details: UnknownRecord): { content: Array<{ type: "text"; text: string }>; details: UnknownRecord } {
	const serialized = typeof payload === "string" ? payload : JSON.stringify(payload, null, 2);
	return {
		content: [{ type: "text", text: truncate(serialized, MAX_OUTPUT_CHARS) }],
		details,
	};
}

function emptyResult(scope: Scope): ReturnType<typeof contentResult> {
	return contentResult(
		`No raw session entries are available for scope ${scope}. The session may be new, ephemeral, or unavailable in this context.`,
		{ scope, entryCount: 0 },
	);
}

function sectionIdByEntry(sections: Section[]): Map<string, string> {
	const map = new Map<string, string>();
	for (const section of sections) {
		for (const entry of section.entries) map.set(entry.id, section.id);
	}
	return map;
}

function savedThinkingFrom(entry: EntryLike): string[] {
	const message = messageFrom(entry);
	if (message?.role !== "assistant" || !Array.isArray(message.content)) return [];
	return message.content.flatMap((part) =>
		isRecord(part) && part.type === "thinking" && part.redacted !== true && typeof part.thinking === "string" ? [part.thinking] : [],
	);
}

function searchSnippet(text: string, index: number, matchLength: number, maximum: number): string {
	if (text.length <= maximum) return text.replace(/\s+/g, " ").trim();
	const room = maximum - 2; // Reserve space for both truncation marks.
	const start = Math.min(text.length - room, Math.max(0, index - Math.floor(Math.max(0, room - matchLength) / 2)));
	const end = start + room;
	return `${start > 0 ? "…" : ""}${text.slice(start, end).replace(/\s+/g, " ").trim()}${end < text.length ? "…" : ""}`;
}

function meaningfulAction(entry: EntryLike, excludedToolCallId: string): UnknownRecord | undefined {
	const role = messageRole(entry);
	const calls = toolCallsFrom(entry).filter((call) => call.id !== excludedToolCallId);
	const message = messageFrom(entry);
	const messageText = message ? textFromContent(message.content) : "";
	const text = messageText || summaryFrom(entry) || (entry.type === "custom_message" ? textFromContent(entry.content) : "");
	if (!text && calls.length === 0 && entry.type !== "compaction" && entry.type !== "branch_summary") return undefined;
	return {
		entryId: entry.id,
		type: entry.type,
		...(role ? { role } : {}),
		...(text ? { preview: preview(text, 300) } : {}),
		...(calls.length > 0 ? { toolCalls: calls.map((call) => ({ id: call.id, name: call.name })) } : {}),
	};
}

export function createRecoveryHandlers() {
	const overview = async (_toolCallId: string, params: { scope?: Scope; cursor?: string; max_sections?: number }, _signal: AbortSignal | undefined, _onUpdate: unknown, ctx: unknown) => {
		const scope = scopeFrom(params.scope);
		const cursor = params.cursor ? decodeCursor(params.cursor) : undefined;
		if (params.cursor && (!cursor || cursor.kind !== "overview" || cursor.scope !== scope)) {
			return contentResult("Invalid or stale session action=overview cursor for this scope.", { scope, cursorValid: false });
		}
		const manager = sessionManagerFrom(ctx);
		const entries = entriesFor(manager, scope);
		if (entries.length === 0) return emptyResult(scope);

		const activeEntries = entriesFor(manager, "active");
		const allEntries = entriesFor(manager, "all");
		const sections = buildSections(entries);
		const maximum = clampInteger(params.max_sections, DEFAULT_OVERVIEW_SECTIONS, 1, MAX_OVERVIEW_SECTIONS);
		let startIndex = 0;
		if (cursor?.kind === "overview") {
			const index = sections.findIndex((section) => section.id === cursor.afterSectionId);
			if (index < 0) {
				return contentResult("The session changed and the overview cursor no longer resolves on this branch.", { scope, cursorValid: false });
			}
			startIndex = index + 1;
		}
		const selected = sections.slice(startIndex, startIndex + maximum);
		const hasMore = startIndex + selected.length < sections.length;
		const nextCursor = hasMore && selected.length > 0
			? encodeCursor({ version: CURSOR_VERSION, kind: "overview", scope, afterSectionId: selected[selected.length - 1]!.id })
			: undefined;
		const allLeaves = leafCount(allEntries);
		const header = callSafely<unknown>(() => manager?.getHeader?.(), undefined);
		const sessionId = callSafely<unknown>(() => manager?.getSessionId?.(), undefined);
		const sessionName = callSafely<unknown>(() => manager?.getSessionName?.(), undefined);
		const sessionFile = callSafely<unknown>(() => manager?.getSessionFile?.(), undefined);
		const payload = {
			scope,
			session: {
				id: typeof sessionId === "string" ? sessionId : null,
				name: typeof sessionName === "string" ? sessionName : null,
				persisted: typeof sessionFile === "string" && sessionFile.length > 0,
				hasParentSession: isRecord(header) && header.parentSession != null,
			},
			counts: {
				selectedEntries: entries.length,
				activeEntries: activeEntries.length,
				allEntries: allEntries.length,
				sections: sections.length,
				compactions: entries.filter((entry) => entry.type === "compaction").length,
				leaves: allLeaves,
				otherBranches: Math.max(0, allLeaves - (activeEntries.length > 0 ? 1 : 0)),
			},
			sections: selected.map(sectionSummary),
			hasMore,
			nextCursor: nextCursor ?? null,
		};
		return contentResult(payload, { scope, entryCount: entries.length, sectionCount: sections.length, returnedSections: selected.length, hasMore, nextCursor });
	};

	const readSection = async (_toolCallId: string, params: { section_id?: string; entry_id?: string; cursor?: string; scope?: Scope; max_entries?: number; max_body_chars?: number }, _signal: AbortSignal | undefined, _onUpdate: unknown, ctx: unknown) => {
		if (isDcpContinuityRead(params)) return readDcpContinuity(params, ctx);
		const scope = scopeFrom(params.scope);
		if (!params.cursor && Boolean(params.section_id) === Boolean(params.entry_id)) {
			return contentResult("Pass exactly one of section_id or entry_id, or continue with cursor.", { scope, found: false });
		}
		const cursor = params.cursor ? decodeCursor(params.cursor) : undefined;
		if (params.cursor && (!cursor || cursor.kind !== "read" || cursor.scope !== scope)) {
			return contentResult("Invalid or stale session action=read cursor for this scope.", { scope, cursorValid: false, sourceAvailable: false });
		}
		const entries = entriesFor(sessionManagerFrom(ctx), scope);
		if (entries.length === 0) return emptyResult(scope);
		const sections = buildSections(entries);
		const requestedSectionId = cursor?.kind === "read" ? cursor.sectionId : params.section_id;
		const requestedEntryId = cursor?.kind === "read" ? cursor.entryId : params.entry_id;
		const offset = cursor?.kind === "read" ? cursor.offset : 0;
		const section = requestedSectionId ? sections.find((candidate) => candidate.id === requestedSectionId) : undefined;
		if (requestedSectionId && !section) {
			return contentResult(
				`Section ${requestedSectionId} was not found in scope ${scope}. Run session action=overview with the same scope to refresh section IDs.`,
				{ scope, sectionId: requestedSectionId, found: false, sourceAvailable: false },
			);
		}

		const maximum = clampInteger(params.max_entries, DEFAULT_SECTION_ENTRIES, 1, MAX_SECTION_ENTRIES);
		const bodyChars = clampInteger(params.max_body_chars, DEFAULT_BODY_CHARS, 100, MAX_BODY_CHARS);
		const candidates = section ? section.entries : entries;
		let startIndex = requestedEntryId ? candidates.findIndex((entry) => entry.id === requestedEntryId) : 0;
		if (startIndex < 0) {
			return contentResult(
				`Entry ${requestedEntryId} was not found in scope ${scope}${section ? ` within ${section.id}` : ""}.`,
				{ scope, sectionId: section?.id, entryId: requestedEntryId, found: false, sourceAvailable: false },
			);
		}
		const rendered: string[] = [];
		let renderedChars = 0;
		let nextCursor: string | undefined;
		let renderedCount = 0;
		for (let index = startIndex; index < candidates.length && renderedCount < maximum; index += 1) {
			const entry = candidates[index]!;
			const entryOffset = index === startIndex ? offset : 0;
			const chunk = readEntryChunk(entry, entryOffset, bodyChars);
			const heading = entryOffset > 0 ? `[${entry.id}] continuation @${entryOffset}` : undefined;
			const next = [heading, chunk.text].filter(Boolean).join("\n");
			if (renderedChars + next.length + 2 > MAX_OUTPUT_CHARS - 1_000) break;
			rendered.push(next);
			renderedChars += next.length + 2;
			renderedCount += 1;
			if (chunk.nextOffset !== undefined) {
				nextCursor = encodeCursor({ version: CURSOR_VERSION, kind: "read", scope, sectionId: section?.id, entryId: entry.id, offset: chunk.nextOffset });
				break;
			}
			const nextEntry = candidates[index + 1];
			if (nextEntry && (renderedCount >= maximum || renderedChars >= MAX_OUTPUT_CHARS - 1_000)) {
				nextCursor = encodeCursor({ version: CURSOR_VERSION, kind: "read", scope, sectionId: section?.id, entryId: nextEntry.id, offset: 0 });
				break;
			}
		}
		if (!nextCursor) {
			const lastRendered = renderedCount > 0 ? startIndex + renderedCount - 1 : startIndex - 1;
			const nextEntry = candidates[lastRendered + 1];
			if (nextEntry) nextCursor = encodeCursor({ version: CURSOR_VERSION, kind: "read", scope, sectionId: section?.id, entryId: nextEntry.id, offset: 0 });
		}
		const hasMore = nextCursor !== undefined;
		const title = section ? `Section ${section.id}: ${section.label}` : `Entry ${requestedEntryId}`;
		return contentResult(
			[title, ...rendered, hasMore ? "… more available; continue with next_cursor" : ""].filter(Boolean).join("\n\n"),
			{
				scope,
				sectionId: section?.id,
				entryId: requestedEntryId,
				entryCount: candidates.length,
				renderedCount,
				found: true,
				sourceAvailable: true,
				hasMore,
				truncated: hasMore,
				nextCursor,
			},
		);
	};

	const search = async (_toolCallId: string, params: Omit<Extract<SessionParams, { action: "search" }>, "action">, signal: AbortSignal | undefined, _onUpdate: unknown, ctx: unknown) => {
		const scope = scopeFrom(params.scope);
		const manager = sessionManagerFrom(ctx);
		const query = params.query.trim().slice(0, MAX_SEARCH_QUERY_CHARS);
		if (!query) return contentResult("Search query must not be empty.", { scope, query, matchCount: 0 });
		const queryHash = createHash("sha256").update(query).digest("hex");

		const caseSensitive = params.case_sensitive === true;
		const includeThinking = params.include_thinking === true;
		const cursor = params.cursor ? decodeCursor(params.cursor) : undefined;
		if (
			params.cursor && (!cursor || cursor.kind !== "search" || cursor.scope !== scope
				|| (cursor.queryHash !== undefined ? cursor.queryHash !== queryHash : cursor.query !== query)
				|| cursor.caseSensitive !== caseSensitive || (cursor.includeThinking ?? false) !== includeThinking)
		) {
			return contentResult("Invalid or stale session action=search cursor for this scope/query.", { scope, query, cursorValid: false });
		}
		const needle = caseSensitive ? query : query.toLocaleLowerCase();
		const limit = clampInteger(params.limit, DEFAULT_SEARCH_RESULTS, 1, MAX_SEARCH_RESULTS);
		const snippetChars = clampInteger(params.max_body_chars, 360, 100, MAX_BODY_CHARS);
		const matches: Array<UnknownRecord & { entryId: string }> = [];
		let totalMatches = 0;
		const afterEntryId = cursor?.kind === "search" ? cursor.afterEntryId : undefined;
		let startIndex = afterEntryId ? undefined : 0;
		const matchIndex = (text: string) => (caseSensitive ? text : text.toLocaleLowerCase()).indexOf(needle);

		function visit(entry: EntryLike, sectionId: string) {
			let text = entryText(entry);
			let index = matchIndex(text);
			let thinking = false;
			if (index < 0 && includeThinking) {
				for (const part of savedThinkingFrom(entry)) {
					index = matchIndex(part);
					if (index >= 0) { text = part; thinking = true; break; }
				}
			}
			if (index < 0) return;
			totalMatches++;
			if (startIndex === undefined) {
				if (afterEntryId === entry.id) startIndex = totalMatches;
				return;
			}
			if (matches.length >= limit) return;
			let snippet = searchSnippet(text, index, needle.length, snippetChars);
			// Heavily escaped text can exceed the page budget even as a single match.
			if (JSON.stringify(snippet).length > MAX_OUTPUT_CHARS - 6_000) {
				snippet = searchSnippet(text, index, needle.length, 360);
			}
			matches.push({
				entryId: entry.id,
				sectionId,
				type: entry.type,
				...(messageRole(entry) ? { role: messageRole(entry) } : {}),
				timestamp: entry.timestamp ?? null,
				...(thinking ? { source: "thinking" } : {}),
				snippet,
			});
		}
		const path = manager?.getSessionFile?.();
		const sessionId = manager?.getSessionId?.();
		const leafId = manager?.getLeafId?.();
		let searchedFile = false;
		if (typeof path === "string" && typeof sessionId === "string" && (leafId === null || typeof leafId === "string")) {
			try {
				searchedFile = await scanSearchFile({ path, sessionId, leafId }, scope, query, caseSensitive, (entry, sectionId) => {
					if (isEntry(entry)) visit(entry, sectionId);
				}, signal);
				if (sessionManagerFrom(ctx) !== manager || manager?.getSessionFile?.() !== path || manager?.getSessionId?.() !== sessionId) {
					throw new Error("Current session changed during search");
				}
			} catch (error) {
				signal?.throwIfAborted();
				suiteDiagnostics.report("warn", "session", "session:search-file-failed", isRecord(ctx) && typeof ctx.cwd === "string" ? ctx.cwd : undefined, { errorType: diagnosticErrorType(error) });
				return { ...contentResult("Could not read a consistent session file snapshot. Retry session search.", { scope, query, sourceAvailable: false }), isError: true };
			}
		}
		if (!searchedFile) {
			const entries = entriesFor(manager, scope);
			if (entries.length === 0) return emptyResult(scope);
			let sectionId = "";
			for (const [index, entry] of entries.entries()) {
				signal?.throwIfAborted();
				if (isSectionStart(entry, index)) sectionId = `section:${entry.id}`;
				visit(entry, sectionId);
			}
		}

		if (startIndex === undefined) {
			return contentResult("The session changed and the search cursor no longer resolves on this branch.", { scope, query, cursorValid: false });
		}
		const pageStart = startIndex;
		const page = () => {
			const hasMore = pageStart + matches.length < totalMatches;
			const lastEntryId = matches[matches.length - 1]?.entryId;
			const nextCursor = hasMore && lastEntryId
				? encodeCursor({ version: CURSOR_VERSION, kind: "search", scope, queryHash, caseSensitive, includeThinking, afterEntryId: lastEntryId })
				: null;
			return { scope, query, caseSensitive, includeThinking, totalMatches, returnedMatches: matches.length, hasMore, nextCursor, matches };
		};
		let payload = page();
		while (matches.length > 1 && JSON.stringify(payload, null, 2).length > MAX_OUTPUT_CHARS) {
			matches.pop();
			payload = page();
		}
		const { hasMore, nextCursor } = payload;
		return contentResult(payload, { scope, query, matchCount: totalMatches, returnedCount: matches.length, hasMore, truncated: hasMore, nextCursor: nextCursor ?? undefined });
	};

	const recoveryContext = async (toolCallId: string, params: { scope?: Scope; recent_error_limit?: number }, _signal: AbortSignal | undefined, _onUpdate: unknown, ctx: unknown) => {
		const scope = scopeFrom(params.scope);
		const entries = entriesFor(sessionManagerFrom(ctx), scope);
		if (entries.length === 0) return emptyResult(scope);

		const sections = buildSections(entries);
		const entrySections = sectionIdByEntry(sections);
		const userEntries = entries.filter((entry) => messageRole(entry) === "user" && entryText(entry).trim().length > 0);
		const pending = new Map<string, ToolCallLike>();
		const errors: UnknownRecord[] = [];

		for (const entry of entries) {
			for (const call of toolCallsFrom(entry)) pending.set(call.id, call);
			const result = toolResultFrom(entry);
			if (!result) continue;
			if (typeof result.toolCallId === "string") pending.delete(result.toolCallId);
			if (result.isError === true) {
				errors.push({
					entryId: entry.id,
					sectionId: entrySections.get(entry.id),
					toolCallId: typeof result.toolCallId === "string" ? result.toolCallId : null,
					toolName: typeof result.toolName === "string" ? result.toolName : null,
					message: preview(textFromContent(result.content), 500),
				});
			}
		}
		pending.delete(toolCallId);

		const errorLimit = clampInteger(params.recent_error_limit, DEFAULT_RECENT_ERRORS, 1, MAX_RECENT_ERRORS);
		const firstUser = userEntries[0];
		const latestUser = userEntries[userEntries.length - 1];
		const files = evidenceFromEntries(entries);
		const readFiles = boundedHeadAndTail(files.readFiles, MAX_RECOVERY_FILES);
		const modifiedFiles = boundedHeadAndTail(files.modifiedFiles, MAX_RECOVERY_FILES);
		const pendingCalls = boundedHeadAndTail([...pending.values()], MAX_PENDING_TOOL_CALLS);
		const lastAction = [...entries].reverse().map((entry) => meaningfulAction(entry, toolCallId)).find(Boolean) ?? null;
		const payload = {
			scope,
			originalUserRequest: firstUser ? {
				entryId: firstUser.id,
				sectionId: entrySections.get(firstUser.id),
				text: truncate(entryText(firstUser), DEFAULT_BODY_CHARS),
			} : null,
			latestUserInstruction: latestUser ? {
				entryId: latestUser.id,
				sectionId: entrySections.get(latestUser.id),
				text: truncate(entryText(latestUser), DEFAULT_BODY_CHARS),
			} : null,
			readFiles: readFiles.values,
			modifiedFiles: modifiedFiles.values,
			omittedReadFiles: readFiles.omitted,
			omittedModifiedFiles: modifiedFiles.omitted,
			recentErrors: errors.slice(-errorLimit),
			pendingToolCalls: pendingCalls.values.map((call) => ({
				id: call.id,
				name: call.name,
				entryId: call.entryId,
				sectionId: entrySections.get(call.entryId),
			})),
			omittedPendingToolCalls: pendingCalls.omitted,
			lastMeaningfulAction: lastAction,
			compactionCount: entries.filter((entry) => entry.type === "compaction").length,
			entryCount: entries.length,
			sectionCount: sections.length,
		};
		return contentResult(payload, {
			scope,
			entryCount: entries.length,
			sectionCount: sections.length,
			recentErrorCount: payload.recentErrors.length,
			pendingToolCallCount: payload.pendingToolCalls.length,
		});
	};
	return { overview, read: readSection, search, recovery: recoveryContext };
}
