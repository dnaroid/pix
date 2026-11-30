import { applyEdits, modify, parse, type ParseError } from "jsonc-parser";
import type { AgentToolSelection } from "./project-agent-tools";
import { withWorkspaceSchema } from "./workspace-config-schema";

export const WORKSPACE_CONFIG_PATH = ".pi/workspace.jsonc";

const HEX_COLOR = /^#(?:[0-9a-f]{3}|[0-9a-f]{4}|[0-9a-f]{6}|[0-9a-f]{8})$/iu;

export function normalizeProjectColor(value: string | undefined): string | undefined {
  if (typeof value !== "string") return undefined;
  const color = value.trim();
  return HEX_COLOR.test(color) ? color : undefined;
}

/**
 * Read the optional project identity color from a workspace-local JSONC file.
 * Invalid or unsupported values deliberately fall back to the deterministic
 * project color instead of surfacing a blocking workspace error.
 */
export function projectColorFromWorkspaceConfig(source: string | undefined): string | undefined {
  if (!source) return undefined;
  const errors: ParseError[] = [];
  const parsed = parse(source, errors, { allowTrailingComma: true, disallowComments: false }) as unknown;
  if (errors.length > 0 || !isRecord(parsed) || typeof parsed.color !== "string") return undefined;
  return normalizeProjectColor(parsed.color);
}

/** Canonical project logo files written by Desktop under `.pi/`. */
const PROJECT_ICON_PATH = /^\.pi\/project-icon\.(?:png|jpg|webp|gif|svg)$/u;

export function normalizeProjectIconPath(value: unknown): string | undefined {
  return typeof value === "string" && PROJECT_ICON_PATH.test(value) ? value : undefined;
}

/** Read the optional canonical project logo path; anything else uses initials. */
export function projectIconPathFromWorkspaceConfig(source: string | undefined): string | undefined {
  if (!source) return undefined;
  const errors: ParseError[] = [];
  const parsed = parse(source, errors, { allowTrailingComma: true, disallowComments: false }) as unknown;
  if (errors.length > 0 || !isRecord(parsed)) return undefined;
  return normalizeProjectIconPath(parsed.icon);
}

/** Update only the color property while retaining comments and future fields. */
export function workspaceConfigWithProjectColor(source: string | undefined, color: string | undefined): string {
  return workspaceConfigWithProjectSettings(source, { color });
}

/**
 * Update only the identity fields present in `settings`.
 * Explicit `undefined` removes a field; omission preserves it.
 */
export function workspaceConfigWithProjectSettings(
  source: string | undefined,
  settings: { agentTools?: AgentToolSelection; color?: string | undefined; icon?: string | undefined },
): string {
  const base = source?.trim() ? source : "{}\n";
  const errors: ParseError[] = [];
  const parsed = parse(base, errors, { allowTrailingComma: true, disallowComments: false }) as unknown;
  if (errors.length > 0 || !isRecord(parsed)) {
    throw new Error(".pi/workspace.jsonc is malformed; fix it before saving project settings.");
  }
  const { color } = settings;
  const normalized = color === undefined ? undefined : normalizeProjectColor(color);
  if (color !== undefined && !normalized) throw new Error("Project color must be a hex color.");
  const formattingOptions = { insertSpaces: true, tabSize: 2, eol: "\n" } as const;
  let next = "color" in settings ? applyEdits(base, modify(base, ["color"], normalized, { formattingOptions })) : base;
  if ("icon" in settings) {
    const icon = settings.icon === undefined ? undefined : normalizeProjectIconPath(settings.icon);
    if (settings.icon !== undefined && !icon) throw new Error("Project logo must be a canonical .pi/project-icon file.");
    next = applyEdits(next, modify(next, ["icon"], icon, { formattingOptions }));
  }
  for (const [name, enabled] of Object.entries(settings.agentTools ?? {})) {
    next = applyEdits(next, modify(next, ["agentTools", name], enabled, { formattingOptions }));
  }
  return withWorkspaceSchema(next);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
