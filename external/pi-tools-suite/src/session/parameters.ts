import { Type } from "typebox";
import { Check } from "typebox/value";

import { SESSION_ACTION_FIELDS, type SessionAction } from "./actions.js";

export const SESSION_LIMITS = { bodyChars: 8_000, entries: 50, matches: 50, sections: 100, errors: 20, queryChars: 500 } as const;

type HistoryParams = { scope?: "active" | "all" };
export type SessionParams =
	| { action: "name"; name?: string }
	| (HistoryParams & { action: "overview"; cursor?: string; max_sections?: number })
	| (HistoryParams & { action: "read"; cursor?: string; section_id?: string; entry_id?: string; max_entries?: number; max_body_chars?: number })
	| (HistoryParams & { action: "search"; cursor?: string; query: string; case_sensitive?: boolean; limit?: number; max_body_chars?: number; include_thinking?: boolean })
	| (HistoryParams & { action: "recovery"; recent_error_limit?: number });

const properties = {
	action: { type: "string", enum: Object.keys(SESSION_ACTION_FIELDS) },
	name: { type: "string" },
	scope: { type: "string", enum: ["active", "all"] },
	cursor: { type: "string", maxLength: 2_000, description: "nextCursor from the same action and scope" },
	max_sections: { type: "number", minimum: 1, maximum: SESSION_LIMITS.sections },
	section_id: { type: "string", maxLength: 200, description: "read: from overview/search" },
	entry_id: { type: "string", maxLength: 200 },
	max_entries: { type: "number", minimum: 1, maximum: SESSION_LIMITS.entries },
	max_body_chars: { type: "number", minimum: 100, maximum: SESSION_LIMITS.bodyChars, description: "read: characters per entry; search: characters per snippet" },
	query: { type: "string", minLength: 1, maxLength: SESSION_LIMITS.queryChars, description: "search: literal substring" },
	case_sensitive: { type: "boolean" },
	include_thinking: { type: "boolean", description: "search: also match saved assistant thinking text (default false)" },
	limit: { type: "number", minimum: 1, maximum: SESSION_LIMITS.matches },
	recent_error_limit: { type: "number", minimum: 1, maximum: SESSION_LIMITS.errors },
} as const;

const schema = { type: "object", properties, required: ["action"], additionalProperties: false };
// Flat object schemas work across the SDK's providers and codemode discovery.
export const SESSION_PARAMETERS = Type.Unsafe<SessionParams>(schema);

export function sessionCommandHelp(): string {
	return `Valid session commands:\n${Object.entries(SESSION_ACTION_FIELDS)
		.map(([action, fields]) => `- action=${action}: ${fields.join(", ")}`)
		.join("\n")}`;
}

export function validateSessionParams(params: unknown): string | undefined {
	const valid: boolean = Check(schema, params);
	if (!valid) return "Invalid session parameters. Pass action: name, overview, read, search, or recovery and valid arguments.";
	const input = params as Record<string, unknown> & { action: SessionAction };
	const allowed: readonly string[] = SESSION_ACTION_FIELDS[input.action];
	const invalid = Object.keys(input).find((key) => key !== "action" && !allowed.includes(key));
	if (invalid) return `Parameter ${invalid} is not supported by session action ${input.action}.`;
	if (input.action === "search" && (typeof input.query !== "string" || !input.query.trim())) return "session action search requires a non-empty query.";
	return undefined;
}
