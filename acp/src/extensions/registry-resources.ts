import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { createLogger } from "../logging.js";
import { DesktopRegistryService } from "../registry/service.js";
import {
  ACTIONS, DEFAULT_LIMIT, MAX_INSTALL, MAX_LIMIT, TYPES,
  installRegistryResources, listRegistryResources, parseRegistryResourcesParams,
} from "./registry-resources-actions.js";

/**
 * Agent tool that finds and installs Registry skills and agents in the current
 * project. Loaded on demand through tool_search; never activated by itself.
 */

export const REGISTRY_RESOURCES_TOOL = "registry_resources";

export default function registryResourcesExtension(pi: ExtensionAPI): void {
  const log = createLogger();
  // Services of running calls: shutdown must release the cross-process library lock.
  const running = new Set<DesktopRegistryService>();
  pi.on("session_shutdown", async () => {
    await Promise.allSettled([...running].map(service => service.dispose()));
  });
  pi.registerTool({
    name: REGISTRY_RESOURCES_TOOL,
    label: "Registry resources",
    description: "Find and install skills and sub-agents from the user's Pix Registry into this project. "
      + "list (default): catalog with descriptions and installed state; query ranks by matching words, omit it to see everything. "
      + "install: add the named items to the project; existing project files are never overwritten.",
    promptSnippet: "Find and install skills and agents from the Pix Registry.",
    promptGuidelines: [
      "registry_resources: install only what the user asked for or approved; list first unless exact names are known. Installed agents can be spawned immediately. An installed skill enters the skill list only after /reload; until then read its returned SKILL.md path to use it.",
    ],
    exposure: "deferred",
    parameters: {
      type: "object",
      properties: {
        action: { type: "string", enum: [...ACTIONS] },
        query: { type: "string", maxLength: 200, description: "list: words from name, description or tags." },
        type: { type: "string", enum: [...TYPES], description: "list: only this type." },
        limit: { type: "integer", minimum: 1, maximum: MAX_LIMIT, description: `list: default ${DEFAULT_LIMIT}.` },
        items: {
          type: "array", minItems: 1, maxItems: MAX_INSTALL, description: "install: resources to add.",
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
      const service = new DesktopRegistryService();
      running.add(service);
      try {
        const request = parseRegistryResourcesParams(params);
        const owned = signal ?? new AbortController().signal;
        if (request.action === "list") {
          const response = await listRegistryResources(service, ctx.cwd, request, owned);
          return { content: [{ type: "text" as const, text: JSON.stringify(response) }], details: response };
        }
        const response = await installRegistryResources(service, ctx.cwd, request.items, owned);
        const failed = response.results.filter(item => item.status === "failed");
        for (const item of failed) log.warn(`Registry install of ${item.type} "${item.name}" failed: ${item.error}`, { module: "registry-resources" });
        return {
          content: [{ type: "text" as const, text: JSON.stringify(response) }], details: response,
          ...(failed.length === response.results.length ? { isError: true } : {}),
        };
      } catch (error) {
        const message = signal?.aborted ? "registry_resources cancelled." : error instanceof Error ? error.message : String(error);
        if (!signal?.aborted) log.warn(`registry_resources failed: ${message}`, { module: "registry-resources" });
        return { content: [{ type: "text" as const, text: message }], isError: true, details: { error: message } };
      } finally {
        running.delete(service);
        await service.dispose();
      }
    },
  });
}
