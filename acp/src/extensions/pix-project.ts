import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import {
  MAX_ICON_PROMPT, PIX_PROJECT_CONTROL_TITLE, parseProjectControlResponse,
  type ProjectChange, type ProjectControlAction,
} from "../acp/project-control-contract.js";
import { createProjectWiki } from "../knowledge/create-wiki.js";
import { createLogger } from "../logging.js";
import { DesktopRegistryService } from "../registry/service.js";
import { loadSemanticEmbeddingConfig } from "../search/semantic-config.js";
import {
  DEFAULT_LIMIT, MAX_INSTALL, MAX_LIMIT, TYPES,
  installRegistryResources, listRegistryResources, parseInstallRequest, parseListRequest,
  type InstallRequest, type ListRequest,
} from "./pix-project-registry.js";
import {
  MAX_COMMAND, MAX_COMMAND_NAME, MAX_COMMANDS, SOURCES,
  applySettings, isRecord, onlyKeys, parseSettings, type ProjectSettings,
} from "./pix-project-settings.js";
import { projectStatus } from "./pix-project-status.js";

/**
 * Agent tool that knows the Pix Desktop panels and sets them up for the current
 * project. Loaded on demand through tool_search; never activated by itself.
 */

export const PIX_PROJECT_TOOL = "pix_project";
/** Allowed parameters of each action. */
const ACTIONS = {
  "status": [],
  "configure": ["settings"],
  "init-wiki": [],
  "init-git": [],
  "generate-logo": ["prompt"],
  "registry-list": ["query", "type", "limit"],
  "registry-install": ["items"],
} as const;

export type PixProjectRequest =
  | { readonly action: "status" | "init-wiki" | "init-git" }
  | { readonly action: "configure"; readonly settings: ProjectSettings }
  | { readonly action: "generate-logo"; readonly prompt?: string }
  | ListRequest
  | InstallRequest;

export function parsePixProjectParams(value: unknown): PixProjectRequest {
  if (!isRecord(value)) throw new Error("pix_project expects an object.");
  const action = (value.action ?? "status") as keyof typeof ACTIONS;
  if (typeof action !== "string" || !Object.hasOwn(ACTIONS, action)) throw new Error(`action must be one of: ${Object.keys(ACTIONS).join(", ")}.`);
  onlyKeys(value, ["action", ...ACTIONS[action]], action);
  switch (action) {
    case "configure": return { action, settings: parseSettings(value.settings) };
    case "registry-list": return parseListRequest(value);
    case "registry-install": return parseInstallRequest(value);
    case "generate-logo": {
      const prompt = value.prompt ?? "";
      if (typeof prompt !== "string" || prompt.length > MAX_ICON_PROMPT) throw new Error(`prompt must be text of at most ${MAX_ICON_PROMPT} characters.`);
      return { action, ...(prompt.trim() ? { prompt: prompt.trim() } : {}) };
    }
    default: return { action };
  }
}

/** The RPC editor ignores signals, so cancellation is raced here. */
async function sendControl(ctx: ExtensionContext, action: ProjectControlAction, signal: AbortSignal): Promise<void> {
  signal.throwIfAborted();
  let onAbort!: () => void;
  const aborted = new Promise<never>((_resolve, reject) => {
    onAbort = () => reject(signal.reason);
    signal.addEventListener("abort", onAbort, { once: true });
  });
  try {
    const answer = await Promise.race([ctx.ui.editor(PIX_PROJECT_CONTROL_TITLE, JSON.stringify(action)), aborted]);
    const response = answer === undefined ? undefined : parseProjectControlResponse(JSON.parse(answer));
    if (!response) throw new Error("Pix Desktop did not answer.");
    if (!response.ok) throw new Error(response.error);
  } finally { signal.removeEventListener("abort", onAbort); }
}

const DECLINED = { status: "declined", note: "The user did not approve this; nothing was changed. Do not retry unless asked." };

export default function pixProjectExtension(pi: ExtensionAPI): void {
  const log = createLogger();
  const warn = (message: string) => log.warn(message, { module: "pix-project" });
  // Services of running calls: shutdown must release the cross-process library lock.
  const running = new Set<DesktopRegistryService>();
  pi.on("session_shutdown", async () => {
    await Promise.allSettled([...running].map(service => service.dispose()));
  });

  async function withRegistry<T>(run: (service: DesktopRegistryService) => Promise<T>): Promise<T> {
    const service = new DesktopRegistryService();
    running.add(service);
    try { return await run(service); }
    finally { running.delete(service); await service.dispose(); }
  }

  /** The change is already on disk, so a failed refresh is only worth a note. */
  async function refreshPanels(ctx: ExtensionContext, changed: readonly ProjectChange[], signal: AbortSignal): Promise<{ refreshNote?: string }> {
    try {
      await sendControl(ctx, { action: "settings-changed", changed }, signal);
      return {};
    } catch (error) {
      if (!signal.aborted) warn(`Panel refresh failed: ${error instanceof Error ? error.message : String(error)}`);
      return { refreshNote: "Saved, but open panels were not refreshed; reopen the project to see the change." };
    }
  }

  async function run(request: PixProjectRequest, ctx: ExtensionContext, signal: AbortSignal): Promise<{ result: object; failed?: boolean }> {
    const { cwd } = ctx;
    switch (request.action) {
      case "status":
        return { result: await projectStatus(cwd, await loadSemanticEmbeddingConfig()) };
      case "configure": {
        const outcome = await applySettings({
          cwd, settings: request.settings, embedding: await loadSemanticEmbeddingConfig(), signal,
          confirm: risks => ctx.ui.confirm("Change project settings?", risks.map(risk => `• ${risk}`).join("\n"), { signal }),
        });
        if (outcome.status === "declined") return { result: DECLINED };
        if (outcome.status === "unchanged") return { result: outcome };
        const tools = outcome.changed.includes("search") || outcome.changed.includes("projectTasks");
        return { result: {
          ...outcome,
          ...(tools ? { note: "Agent tools follow this change from the next user message." } : {}),
          ...await refreshPanels(ctx, outcome.changed, signal),
        } };
      }
      case "init-wiki": {
        const wiki = await createProjectWiki(cwd);
        return { result: { ...wiki, ...(wiki.created ? await refreshPanels(ctx, ["wiki"], signal) : {}) } };
      }
      case "init-git":
        await sendControl(ctx, { action: "init-git" }, signal);
        return { result: { status: "initialized", note: "The repository and default .gitignore entries are in place. Nothing was committed." } };
      case "generate-logo": {
        const approved = await ctx.ui.confirm("Generate a project logo?",
          `Sends the project name, a README excerpt${request.prompt ? " and this prompt" : ""} to OpenRouter, costs money and replaces the current logo.${request.prompt ? `\n\n${request.prompt}` : ""}`, { signal });
        signal.throwIfAborted();
        if (!approved) return { result: DECLINED };
        await sendControl(ctx, { action: "generate-icon", ...(request.prompt ? { prompt: request.prompt } : {}) }, signal);
        return { result: { status: "saved" } };
      }
      case "registry-list":
        return { result: await withRegistry(service => listRegistryResources(service, cwd, request, signal)) };
      case "registry-install": {
        const response = await withRegistry(service => installRegistryResources(service, cwd, request.items, signal));
        const failed = response.results.filter(item => item.status === "failed");
        for (const item of failed) warn(`Registry install of ${item.type} "${item.name}" failed: ${item.error}`);
        const installed = response.results.some(item => item.status === "installed");
        return {
          result: { ...response, ...(installed ? await refreshPanels(ctx, ["registry"], signal) : {}) },
          failed: failed.length === response.results.length,
        };
      }
    }
  }

  pi.registerTool({
    name: PIX_PROJECT_TOOL,
    label: "Pix project",
    description: "Set up this project in Pix Desktop: its panels (Project, Work, Wiki, Source Control, Search Indexes, Launch Commands, Registry). "
      + "status (default): every panel, its current state and how to set it up. configure: change color, Wiki, search sources, project tasks, launch commands. "
      + "init-wiki, init-git, generate-logo: create what is missing. "
      + "registry-list / registry-install: find and add skills and sub-agents from the user's Pix Registry; existing project files are never overwritten.",
    promptSnippet: "Set up Pix panels for the project; install skills and agents from the Pix Registry.",
    promptGuidelines: [
      "pix_project: change only what the user asked for or approved; call status first. Risky changes show the user a confirmation dialog, so do not ask separately. Do not edit .pi/workspace.jsonc by hand for these settings.",
      "pix_project registry-install: list first unless exact names are known. Installed agents can be spawned immediately. An installed skill enters the skill list only after /reload; until then read its returned SKILL.md path to use it.",
    ],
    exposure: "deferred",
    parameters: {
      type: "object",
      properties: {
        action: { type: "string", enum: Object.keys(ACTIONS) },
        settings: {
          type: "object", description: "configure: only the settings to change.", additionalProperties: false,
          properties: {
            color: { type: ["string", "null"], description: "Hex project color; null = automatic." },
            wiki: {
              type: "object", additionalProperties: false,
              properties: {
                path: { type: "string", description: "Wiki folder. Existing files are not moved." },
                index: { type: "string", description: "Home page inside the Wiki folder." },
                autoCheck: { type: "boolean", description: "Paid background contradiction checks." },
              },
            },
            searchSources: { type: "object", additionalProperties: false, properties: Object.fromEntries(SOURCES.map(source => [source, { type: "boolean" }])) },
            projectTasks: { type: "boolean", description: "Give agents the project_tasks tool." },
            launchCommands: {
              type: "object", additionalProperties: false,
              properties: {
                set: {
                  type: "array", maxItems: MAX_COMMANDS, description: "Add, or replace the command with the same name.",
                  items: {
                    type: "object", additionalProperties: false, required: ["name", "command"],
                    properties: { name: { type: "string", maxLength: MAX_COMMAND_NAME }, command: { type: "string", maxLength: MAX_COMMAND, description: "One-line shell command run in the project." } },
                  },
                },
                remove: { type: "array", maxItems: MAX_COMMANDS, items: { type: "string" }, description: "Names to remove." },
              },
            },
          },
        },
        prompt: { type: "string", maxLength: MAX_ICON_PROMPT, description: "generate-logo: optional wishes." },
        query: { type: "string", maxLength: 200, description: "registry-list: words from name, description or tags; omit to see everything." },
        type: { type: "string", enum: [...TYPES], description: "registry-list: only this type." },
        limit: { type: "integer", minimum: 1, maximum: MAX_LIMIT, description: `registry-list: default ${DEFAULT_LIMIT}.` },
        items: {
          type: "array", minItems: 1, maxItems: MAX_INSTALL, description: "registry-install: resources to add.",
          items: {
            type: "object",
            properties: { type: { type: "string", enum: [...TYPES] }, name: { type: "string", maxLength: 128 } },
            required: ["type", "name"],
            additionalProperties: false,
          },
        },
      },
      additionalProperties: false,
    },
    async execute(_id, params, signal, _update, ctx) {
      try {
        const { result, failed } = await run(parsePixProjectParams(params), ctx, signal ?? new AbortController().signal);
        return { content: [{ type: "text" as const, text: JSON.stringify(result) }], details: result, ...(failed ? { isError: true } : {}) };
      } catch (error) {
        const message = signal?.aborted ? "pix_project cancelled; check status before retrying." : error instanceof Error ? error.message : String(error);
        if (!signal?.aborted) warn(`pix_project failed: ${message}`);
        return { content: [{ type: "text" as const, text: message }], isError: true, details: { error: message } };
      }
    },
  });
}
