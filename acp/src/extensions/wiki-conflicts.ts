import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { createLogger } from "../logging.js";
import { initializedProjectWiki } from "../knowledge/wiki-findings-scan.js";
import {
  ACTIONS, DECIDE_VERDICTS, DEFAULT_LIMIT, KINDS, MAX_IDS, MAX_LIMIT, MIN_ID_PREFIX, STATUSES,
  decideWikiConflict, defaultWikiPageCheck, listWikiConflicts, parseWikiConflictsParams, recheckWikiPage,
  type WikiPageCheck,
} from "./wiki-conflicts-actions.js";

/**
 * Agent tool over saved Wiki contradiction reports. Loaded on demand; active and executable only while the project Wiki is initialized.
 */

export const WIKI_CONFLICTS_TOOL = "wiki_conflicts";
export { compactWikiFinding, parseWikiConflictsParams } from "./wiki-conflicts-actions.js";

export interface WikiConflictsExtensionOptions {
  /** Test seam for `recheck`; defaults to the Desktop knowledge-check service. */
  readonly check?: () => Promise<WikiPageCheck>;
}

export function createWikiConflictsExtension(options: WikiConflictsExtensionOptions = {}) {
  return function wikiConflictsExtension(pi: ExtensionAPI): void {
    const log = createLogger();
    // No config key: the tool follows the initialized project Wiki.
    const enabled = async (cwd: string): Promise<boolean> => {
      try {
        return Boolean(await initializedProjectWiki(cwd));
      } catch (error) {
        log.warn(`Project Wiki for wiki_conflicts unavailable: ${error instanceof Error ? error.message : String(error)}`, { module: "project-tools" });
        return false;
      }
    };
    // session_start covers startup and /reload so the loadout is right before the first prompt.
    const sync = async (_event: unknown, ctx: { cwd: string }) => {
      const on = await enabled(ctx.cwd);
      const active = pi.getActiveTools();
      const registered = pi.getAllTools().some(tool => tool.name === WIKI_CONFLICTS_TOOL);
      if (on && registered && !active.includes(WIKI_CONFLICTS_TOOL)) pi.setActiveTools([...active, WIKI_CONFLICTS_TOOL]);
      else if (!on && active.includes(WIKI_CONFLICTS_TOOL)) pi.setActiveTools(active.filter(name => name !== WIKI_CONFLICTS_TOOL));
    };
    pi.on("session_start", sync);
    pi.on("before_agent_start", sync);
    pi.registerTool({
      name: WIKI_CONFLICTS_TOOL,
      label: "Wiki conflicts",
      description: "Saved Pix Wiki consistency findings. list (default): findings with sides a/b (path, lines, quote), quoteChanged, status "
        + "(open, fix-pending, decided, stale), decision; filter by status/kind/path/ids. "
        + "decide: set a verdict on one id (side-a/side-b = that side is correct, the other was fixed; different-scope; false-positive needs note; deferred; clear). "
        + "recheck: paid model check of one page (path), saves its report.",
      promptSnippet: "View, decide and recheck project Wiki contradictions.",
      promptGuidelines: [
        "wiki_conflicts: never edit `<!-- pix:wiki-report/check ... -->` metadata lines. Decide side-a/side-b/different-scope only after the fix is written; false-positive/deferred only on the user's explicit decision. Recheck once per page after its fixes; a fix is confirmed only when recheck no longer reports it.",
      ],
      exposure: "deferred",
      parameters: {
        type: "object",
        properties: {
          action: { type: "string", enum: [...ACTIONS] },
          status: { type: "string", enum: [...STATUSES], description: "Default open (with ids: all)." },
          kind: { type: "string", enum: [...KINDS] },
          path: { type: "string", maxLength: 1024, description: "list: Wiki path prefix; recheck: page." },
          ids: { type: "array", items: { type: "string" }, minItems: 1, maxItems: MAX_IDS, description: `Ids or hex prefixes ≥${MIN_ID_PREFIX} chars.` },
          limit: { type: "integer", minimum: 1, maximum: MAX_LIMIT, description: `Default ${DEFAULT_LIMIT}.` },
          id: { type: "string", maxLength: 64 },
          verdict: { type: "string", enum: [...DECIDE_VERDICTS] },
          note: { type: "string", maxLength: 1000 },
        },
        additionalProperties: false,
      },
      async execute(_id, params, signal, _update, ctx) {
        try {
          const request = parseWikiConflictsParams(params);
          const wiki = await initializedProjectWiki(ctx.cwd);
          if (!wiki) throw new Error("The project Wiki is not initialized.");
          const owned = signal ?? new AbortController().signal;
          const response = request.action === "decide" ? await decideWikiConflict(wiki, request, owned)
            : request.action === "recheck" ? await recheckWikiPage(wiki, request, await (options.check ?? defaultWikiPageCheck)(), owned)
              : await listWikiConflicts(wiki, request, owned);
          return { content: [{ type: "text" as const, text: JSON.stringify(response) }], details: response };
        } catch (error) {
          const message = signal?.aborted ? "wiki_conflicts cancelled." : error instanceof Error ? error.message : "wiki_conflicts failed.";
          return { content: [{ type: "text" as const, text: message }], isError: true, details: { error: message } };
        }
      },
    });

  };
}

export default createWikiConflictsExtension();
