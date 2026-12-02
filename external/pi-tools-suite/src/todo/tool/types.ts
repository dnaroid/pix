import { StringEnum } from "../../lib/string-enum.js";
import { type Static, Type } from "typebox";
import { TODO_THINKING_LEVELS } from "../thinking-policy.js";

// ---------------------------------------------------------------------------
// Tool / command identity — verbatim string boundaries.
// Tool name "todo" is the persistence key for branch replay (filtering
// `toolResult.toolName === "todo"`) AND the permissions entry at
// `templates/pi-permissions.jsonc:26`. DO NOT rename.
// ---------------------------------------------------------------------------

export const TOOL_NAME = "todo";
export const TOOL_LABEL = "Todo";
export const COMMAND_NAME = "todos";

// ---------------------------------------------------------------------------
// User-facing strings (kept stable for /todos UX parity).
// ---------------------------------------------------------------------------

export const ERR_REQUIRES_INTERACTIVE = "/todos requires interactive mode";
export const MSG_NO_TODOS = "No todos yet. Ask the agent to add some!";

// ---------------------------------------------------------------------------
// Public domain types
// ---------------------------------------------------------------------------

export type TaskStatus = "pending" | "in_progress" | "deferred" | "completed" | "deleted";
export const TODO_THINKING_LEVEL_VALUES = TODO_THINKING_LEVELS;
export type TodoThinkingLevel = (typeof TODO_THINKING_LEVEL_VALUES)[number];

export type TaskAction = "create" | "update" | "batch_create" | "batch_update" | "list" | "get" | "delete" | "clear" | "export" | "import";

export interface Task {
	id: number;
	subject: string;
	description?: string;
	activeForm?: string;
	status: TaskStatus;
	thinking?: TodoThinkingLevel;
	parentId?: number;
	blockedBy?: number[];
	owner?: string;
	metadata?: Record<string, unknown>;
}

/**
 * Persistence + replay snapshot. Every successful `todo` tool call returns this
 * shape under `details`; `state/replay.ts` reads the latest one from the branch
 * to reconstruct module state. Field order and field names are pinned by
 * cross-version replay compatibility.
 */
export interface TaskDetails {
	action: TaskAction;
	params: Record<string, unknown>;
	tasks: Task[];
	nextId: number;
	error?: string;
}

/**
 * Open-shape input bag the reducer accepts. Stays an interface so the index
 * signature (`[key: string]: unknown`) lets the runtime pass through TypeBox
 * `Static<typeof TodoParamsSchema>` without `as` casts.
 */
export interface TaskMutationParams {
	[key: string]: unknown;
	subject?: string;
	description?: string;
	activeForm?: string;
	status?: TaskStatus;
	thinking?: TodoThinkingLevel;
	parentId?: number | null;
	clearParent?: boolean;
	blockedBy?: number[];
	addBlockedBy?: number[];
	removeBlockedBy?: number[];
	owner?: string;
	metadata?: Record<string, unknown>;
	id?: number;
	includeDeleted?: boolean;
	blockedOnly?: boolean;
	items?: TaskMutationParams[];
	format?: "json" | "markdown";
	content?: string;
	replace?: boolean;
}

// ---------------------------------------------------------------------------
// TypeBox parameter schema — every `description` doubles as LLM-facing prompt
// copy. Field order and wording are pinned by registration tests and the
// pre-refactor schema at `packages/rpiv-todo/todo.ts:512-573`.
// ---------------------------------------------------------------------------

export const TodoParamsSchema = Type.Object({
	action: StringEnum(["create", "update", "batch_create", "batch_update", "list", "get", "delete", "clear", "export", "import"] as const),
	subject: Type.Optional(Type.String({ description: "Short action phrase" })),
	description: Type.Optional(Type.String({ description: "1–2 short sentences; normally omit on completion" })),
	activeForm: Type.Optional(Type.String({ description: "not a progress report" })),
	status: Type.Optional(StringEnum(["pending", "in_progress", "deferred", "completed", "deleted"] as const)),
	thinking: Type.Optional(StringEnum(TODO_THINKING_LEVEL_VALUES)),
	parentId: Type.Optional(Type.Number()),
	clearParent: Type.Optional(Type.Boolean()),
	blockedBy: Type.Optional(Type.Array(Type.Number())),
	addBlockedBy: Type.Optional(Type.Array(Type.Number())),
	removeBlockedBy: Type.Optional(Type.Array(Type.Number())),
	owner: Type.Optional(Type.String()),
	metadata: Type.Optional(Type.Record(Type.String(), Type.Unknown())),
	id: Type.Optional(Type.Number()),
	includeDeleted: Type.Optional(Type.Boolean()),
	blockedOnly: Type.Optional(Type.Boolean()),
	items: Type.Optional(Type.Array(Type.Record(Type.String(), Type.Unknown()))),
	format: Type.Optional(StringEnum(["json", "markdown"] as const)),
	content: Type.Optional(Type.String()),
	replace: Type.Optional(Type.Boolean()),
});

export function todoParamsSchemaForThinkingLevels(levels: readonly TodoThinkingLevel[]): typeof TodoParamsSchema {
	const supported = TODO_THINKING_LEVEL_VALUES.filter((level) => levels.includes(level));
	const effective = supported.length > 0 ? supported : ["off"];
	return {
		...TodoParamsSchema,
		properties: {
			...TodoParamsSchema.properties,
			thinking: Type.Optional(
				StringEnum(effective as unknown as typeof TODO_THINKING_LEVEL_VALUES),
			),
		},
	} as typeof TodoParamsSchema;
}

export type TodoParams = Static<typeof TodoParamsSchema>;
