import { parse, type ParseError } from "jsonc-parser";

export const agentToolNames = ["project_search", "project_tasks", "wiki_conflicts"] as const;
export type AgentToolSelection = Partial<Record<typeof agentToolNames[number], boolean>>;
export function readAgentTools(source?: string): AgentToolSelection {
  const errors: ParseError[] = [];
  const config = parse(source ?? "{}", errors, { allowTrailingComma: true });
  if (errors.length || !config || typeof config !== "object" || Array.isArray(config)) throw new Error("Invalid workspace configuration.");
  return Object.fromEntries(agentToolNames.map(name => [name, config.agentTools?.[name] === true]));
}
