/**
 * Requests from the `pix_project` agent tool to Pix Desktop. The tool runs in
 * the pi process, so it sends them through a reserved `ctx.ui.editor` title that
 * ACP forwards as PIX_PROJECT_CONTROL_METHOD. Browser-safe: Desktop imports it.
 */
export const PIX_PROJECT_CONTROL_METHOD = "pix/project/control";
export const PIX_PROJECT_CONTROL_TITLE = "__pix_project_control_v1__";
/** `clientCapabilities._meta` key of clients that serve PIX_PROJECT_CONTROL_METHOD. */
export const PIX_PROJECT_CONTROL_CAPABILITY = "pix.projectControl";
export const MAX_ICON_PROMPT = 1000;

export const PROJECT_CHANGES = ["color", "wiki", "search", "projectTasks", "launchCommands", "registry"] as const;
export type ProjectChange = (typeof PROJECT_CHANGES)[number];

export type ProjectControlAction =
  | { readonly action: "settings-changed"; readonly changed: readonly ProjectChange[] }
  | { readonly action: "init-git" }
  | { readonly action: "generate-icon"; readonly prompt?: string };

export type ProjectControlRequest = ProjectControlAction & { readonly sessionId: string };
export type ProjectControlResponse = { readonly ok: true } | { readonly ok: false; readonly error: string };

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);

export function parseProjectControlAction(value: unknown): ProjectControlAction | undefined {
  if (!isRecord(value)) return undefined;
  if (value.action === "init-git") return { action: "init-git" };
  if (value.action === "generate-icon") {
    const { prompt } = value;
    if (prompt === undefined) return { action: "generate-icon" };
    return typeof prompt === "string" && prompt.length <= MAX_ICON_PROMPT ? { action: "generate-icon", prompt } : undefined;
  }
  if (value.action !== "settings-changed" || !Array.isArray(value.changed)) return undefined;
  const changed = PROJECT_CHANGES.filter(name => (value.changed as unknown[]).includes(name));
  return changed.length === value.changed.length ? { action: "settings-changed", changed } : undefined;
}

export function parseProjectControlResponse(value: unknown): ProjectControlResponse | undefined {
  if (!isRecord(value)) return undefined;
  if (value.ok === true) return { ok: true };
  return value.ok === false && typeof value.error === "string" ? { ok: false, error: value.error } : undefined;
}
