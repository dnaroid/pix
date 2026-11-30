import { parse, type ParseError } from "jsonc-parser";

/** Only project_tasks is opt-in; project_search and wiki_conflicts follow search sources / the Wiki. */
export const agentToolNames = ["project_tasks"] as const;
export type AgentToolSelection = Partial<Record<typeof agentToolNames[number], boolean>>;
export function readAgentTools(source?: string): AgentToolSelection {
  const errors: ParseError[] = [];
  const config = parse(source ?? "{}", errors, { allowTrailingComma: true });
  if (errors.length || !config || typeof config !== "object" || Array.isArray(config)) throw new Error("Invalid workspace configuration.");
  return Object.fromEntries(agentToolNames.map(name => [name, config.agentTools?.[name] === true]));
}
