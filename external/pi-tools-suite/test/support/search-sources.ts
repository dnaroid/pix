import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

/** Existing multi-source regression fixtures explicitly opt in to their tested domains and agent tools. */
export function enableSearchSources(root: string): void {
  mkdirSync(join(root, ".pi"), { recursive: true });
  writeFileSync(join(root, ".pi/workspace.jsonc"), JSON.stringify({ agentTools: { project_search: true, project_tasks: true }, search: { sources: { code: true, knowledge: true, tasks: true, sessions: true, commits: true } } }));
}

/** Opt one fixture project in to project-scoped agent tools without touching search sources. */
export function enableAgentTools(root: string, ...names: string[]): void {
  mkdirSync(join(root, ".pi"), { recursive: true });
  writeFileSync(join(root, ".pi/workspace.jsonc"), JSON.stringify({ agentTools: Object.fromEntries(names.map(name => [name, true])) }));
}
