import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { registerSemanticConsentCommand } from "./semantic-command.js";
import { registerSavedTaskEmbeddingSync } from "./semantic-task-sync.js";
import { registerSessionChunkSync } from "./semantic-session-chunks.js";
import { registerSearchIndexCommand } from "./index-command.js";
import { readSourcePolicy, watchSourcePolicy } from "./source-policy.mjs";
import { findProjectRoot } from "../lib/project.js";
import { suiteDiagnostics } from "../lib/suite-diagnostics.js";
import { agentToolEnabled, disabledAgentToolResult, gateAgentToolActivation } from "../lib/agent-tool-opt-in.js";
import type { ProjectSearchSource } from "./engine.js";
import { formatProjectSearch, INDEX_SEARCH_MODES, parseProjectSearchParams, PROJECT_SEARCH_SOURCES, searchProject } from "./engine.js";

const SOURCE_LABELS: Record<ProjectSearchSource, string> = {
  code: "code", knowledge: "docs", sessions: "past sessions", tasks: "tasks", commits: "commits",
};

/** Names only the project's enabled sources so the model knows what the tool covers. */
function searchScope(available: ProjectSearchSource[]): string {
  if (!available.length) return "Semantic project search (no sources enabled; do not call)";
  const labels = available.map(source => SOURCE_LABELS[source]);
  const list = labels.length > 1 ? `${labels.slice(0, -1).join(", ")} and ${labels[labels.length - 1]}` : labels[0];
  return `Semantic search over project ${list}`;
}

/** Register the original search tool without interactive session watchers. */
export function registerProjectSearchTool(pi: ExtensionAPI, available: ProjectSearchSource[]): void {
  pi.registerTool({
    name: "project_search",
    exposure: "deferred",
    label: "Project Search",
    description: `${searchScope(available)}: ranked pointers within 60 s. hybrid/semantic may send chunks and queries to the global embedding provider; lexical does not. Read-only.`,
    promptSnippet: "Start focused lookup with project_search using only enabled sources. First pass maxFiles=3, no includeContent; then read returned ranges. No second LLM.",
    promptGuidelines: [
      "Global embedding configuration authorizes uploads but does not override the project selection. Never configure providers on the user’s behalf.",
      ...(available.includes("sessions") ? ["Sessions index after one hour idle, never while their agent runs; manual indexing bypasses this delay. Cite session IDs."] : []),
      "Narrow with pathPrefix/dedupeFile; includeContent only for a narrow follow-up (maxFiles=1). Exact identifiers: available Grep/grep or shell with rg. Stop broad search once the owning file is located.",
    ],
    parameters: {
      type: "object",
      properties: {
        query: { type: "string", ...(available.includes("commits") ? { description: "patch:<literal> searches Git changed lines; cite commit IDs." } : {}) },
        ...(available.length ? { sources: { type: "array", items: { type: "string", enum: available } } } : {}),
        limit: { type: "integer", maximum: 20, default: 10 },
        indexMode: { type: "string", enum: [...INDEX_SEARCH_MODES], default: "hybrid" },
        pathPrefix: { type: "string" },
        maxFiles: { type: "integer", maximum: 50 },
        includeContent: { type: "boolean", default: false },
        dedupeFile: { type: "boolean" },
        excludeTests: { type: "boolean" },
        includeTests: { type: "boolean" },
        projectPath: { type: "string", description: "Only for a user-named other project." },
      },
      required: ["query"],
      additionalProperties: false,
    },
    async execute(_id, params, signal, _update, ctx) {
      if (!await agentToolEnabled(ctx.cwd, "project_search")) return disabledAgentToolResult("project_search");
      const parsed = parseProjectSearchParams(params);
      if (!parsed.params) return {
        content: [{ type: "text" as const, text: parsed.error ?? "Invalid project_search request" }],
        isError: true, details: { valid: false },
      };
      try {
        const response = await searchProject(ctx.cwd, parsed.params, {},
          signal ?? new AbortController().signal);
        return {
          content: [{ type: "text" as const, text: formatProjectSearch(response) }],
          details: { projectRoot: response.projectRoot, query: response.query,
            sources: response.sources, results: response.hits, notices: response.notices },
        };
      } catch {
        if (!signal?.aborted) suiteDiagnostics.report("warn", "search", "query-failed", ctx.cwd);
        return {
          content: [{ type: "text" as const, text: signal?.aborted
            ? "project_search cancelled." : "project_search unavailable: check the project path and retry." }],
          isError: true, details: { cancelled: signal?.aborted ?? false },
        };
      }
    },
  });
}

/**
 * Available in ordinary Pi, Pix Desktop and TUI without a separate indexing CLI.
 * The hosting agent synthesizes answers; this tool never invokes Jev or another LLM.
 */
export default function projectSearch(pi: ExtensionAPI): void {
  const refreshTasks = registerSavedTaskEmbeddingSync(pi);
  registerSessionChunkSync(pi);
  registerSemanticConsentCommand(pi, refreshTasks);
  registerSearchIndexCommand(pi);
  // Stays active even with the tool-search module: live evals showed models never load it on demand.
  gateAgentToolActivation(pi, "project_search");
  let unwatch: (() => void) | undefined;
  let revision = 0;
  const register = (available: ProjectSearchSource[]) => registerProjectSearchTool(pi, available);
  register([]);
  pi.on("session_start", async (_event, ctx) => {
    unwatch?.();
    const current = ++revision;
    const root = findProjectRoot(ctx.cwd);
    let refreshRevision = 0;
    const refresh = async () => {
      const request = ++refreshRevision;
      const policy = await readSourcePolicy(root);
      if (current === revision && request === refreshRevision) register(PROJECT_SEARCH_SOURCES.filter(source => policy.enabled[source]));
    };
    unwatch = watchSourcePolicy(root, () => { void refresh(); });
    await refresh();
  });
  pi.on("session_shutdown", async () => { revision++; unwatch?.(); unwatch = undefined; });
}
