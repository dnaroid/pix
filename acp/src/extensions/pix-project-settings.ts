import { randomUUID } from "node:crypto";
import { applyEdits, modify, parse, type JSONPath, type ModificationOptions } from "jsonc-parser";
import type { ProjectChange } from "../acp/project-control-contract.js";
import { wikiConfigPath } from "../knowledge/wiki-findings-scan.js";
import type { SemanticEmbeddingConfig } from "../search/semantic-config.js";
import { editWorkspaceConfig, readWorkspaceConfig } from "../search/source-policy.js";

/** `configure` action of the `pix_project` tool: panel settings in `.pi/workspace.jsonc`. */

export const SOURCES = ["code", "knowledge", "sessions", "tasks", "commits"] as const;
export const MAX_COMMANDS = 20;
export const MAX_COMMAND_NAME = 100;
export const MAX_COMMAND = 2000;
const HEX_COLOR = /^#(?:[0-9a-f]{3}|[0-9a-f]{4}|[0-9a-f]{6}|[0-9a-f]{8})$/iu;
const SCHEMA_URL = "https://unpkg.com/pi-ui-extend/schemas/workspace.json";

type Source = (typeof SOURCES)[number];
interface Command { readonly name: string; readonly command: string }

export interface ProjectSettings {
  /** `null` restores the automatic color. */
  readonly color?: string | null;
  readonly wiki?: { readonly path?: string; readonly index?: string; readonly autoCheck?: boolean };
  readonly searchSources?: Partial<Record<Source, boolean>>;
  readonly projectTasks?: boolean;
  readonly launchCommands?: { readonly set: readonly Command[]; readonly remove: readonly string[] };
}

export interface SettingsPlan {
  readonly content: string;
  readonly changed: readonly ProjectChange[];
  /** User-facing reasons to ask first; empty when the change is safe. */
  readonly risks: readonly string[];
}

export const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);

export function onlyKeys(value: Record<string, unknown>, allowed: readonly string[], owner: string): void {
  const extra = Object.keys(value).find(key => value[key] !== undefined && !allowed.includes(key));
  if (extra) throw new Error(`${extra} is not supported by ${owner}. Allowed: ${allowed.join(", ") || "nothing"}.`);
}

function section(value: unknown, allowed: readonly string[], owner: string): Record<string, unknown> {
  if (!isRecord(value)) throw new Error(`${owner} must be an object.`);
  onlyKeys(value, allowed, owner);
  return value;
}

function flag(value: unknown, field: string): boolean {
  if (typeof value !== "boolean") throw new Error(`${field} must be true or false.`);
  return value;
}

/** Hidden or control characters could make the confirmation show something else than what runs. */
function line(value: unknown, field: string, max: number): string {
  const text = typeof value === "string" ? value.trim() : "";
  if (!text || text.length > max || /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(text)) throw new Error(`${field} must be one visible line of 1-${max} characters.`);
  return text;
}

export function parseSettings(value: unknown): ProjectSettings {
  const input = section(value, ["color", "wiki", "searchSources", "projectTasks", "launchCommands"], "settings");
  const { color } = input;
  if (color !== undefined && color !== null && (typeof color !== "string" || !HEX_COLOR.test(color))) throw new Error("color must be a hex color such as #3b82f6, or null.");
  return {
    ...(color !== undefined ? { color } : {}),
    ...(input.wiki !== undefined ? { wiki: parseWiki(input.wiki) } : {}),
    ...(input.searchSources !== undefined ? { searchSources: parseSources(input.searchSources) } : {}),
    ...(input.projectTasks !== undefined ? { projectTasks: flag(input.projectTasks, "projectTasks") } : {}),
    ...(input.launchCommands !== undefined ? { launchCommands: parseCommands(input.launchCommands) } : {}),
  };
}

function parseWiki(value: unknown): NonNullable<ProjectSettings["wiki"]> {
  const { path, index, autoCheck } = section(value, ["path", "index", "autoCheck"], "wiki");
  const home = index === undefined ? undefined : wikiConfigPath(index, "wiki.index");
  if (home && !/\.(?:md|markdown)$/iu.test(home)) throw new Error("wiki.index must be a Markdown file.");
  return {
    ...(path !== undefined ? { path: wikiConfigPath(path, "wiki.path") } : {}),
    ...(home ? { index: home } : {}),
    ...(autoCheck !== undefined ? { autoCheck: flag(autoCheck, "wiki.autoCheck") } : {}),
  };
}

function parseSources(value: unknown): Partial<Record<Source, boolean>> {
  const input = section(value, SOURCES, "searchSources");
  return Object.fromEntries(SOURCES.filter(source => input[source] !== undefined).map(source => [source, flag(input[source], source)]));
}

function parseCommands(value: unknown): NonNullable<ProjectSettings["launchCommands"]> {
  const { set = [], remove = [] } = section(value, ["set", "remove"], "launchCommands");
  if (!Array.isArray(set) || !Array.isArray(remove) || set.length > MAX_COMMANDS || remove.length > MAX_COMMANDS) {
    throw new Error(`launchCommands.set and remove must be lists of at most ${MAX_COMMANDS} entries.`);
  }
  const commands = (set as unknown[]).map(item => {
    const { name, command } = section(item, ["name", "command"], "launchCommands.set");
    return { name: line(name, "Launch command name", MAX_COMMAND_NAME), command: line(command, "Launch command", MAX_COMMAND) };
  });
  const names = (remove as unknown[]).map(name => {
    if (typeof name !== "string" || !name.trim()) throw new Error("launchCommands.remove must list command names.");
    return name.trim();
  });
  const all = [...commands.map(item => item.name), ...names];
  if (new Set(all).size !== all.length) throw new Error("Each launch command name may appear only once.");
  return { set: commands, remove: names };
}

/** The document is validated by source-policy before it gets here. */
export function readSettings(content: string) {
  const config = parse(content, [], { allowTrailingComma: true }) as Record<string, unknown>;
  const child = (key: string) => isRecord(config[key]) ? config[key] : {};
  const wiki = child("wiki"), search = child("search");
  const sources = isRecord(search.sources) ? search.sources : {};
  const commands = config.launchCommands ?? [];
  if (!Array.isArray(commands) || commands.some(item => !isRecord(item) || typeof item.name !== "string" || typeof item.command !== "string")) {
    throw new Error(".pi/workspace.jsonc has an invalid launchCommands field; fix it first.");
  }
  return {
    empty: Object.keys(config).length === 0,
    color: typeof config.color === "string" ? config.color : null,
    icon: typeof config.icon === "string" ? config.icon : null,
    wiki: { path: wiki.path, index: wiki.index, autoCheck: wiki.autoCheck === true },
    searchSources: Object.fromEntries(SOURCES.map(source => [source, sources[source] === true])) as Record<Source, boolean>,
    projectTasks: child("agentTools").project_tasks === true,
    launchCommands: commands as readonly Command[],
  };
}

/** Embedding text stays on this machine only with a loopback Ollama. */
export function embeddingDestination(embedding: SemanticEmbeddingConfig | undefined): string | undefined {
  if (!embedding) return undefined;
  const { hostname, host } = new URL(embedding.baseUrl);
  return embedding.provider === "ollama" && /^(?:localhost|127(?:\.\d+){3}|\[::1\])$/u.test(hostname) ? undefined : host;
}

export function planSettings(current: string, settings: ProjectSettings, embedding: SemanticEmbeddingConfig | undefined): SettingsPlan {
  const before = readSettings(current);
  const changed = new Set<ProjectChange>();
  const risks: string[] = [];
  let content = current;
  const edit = (change: ProjectChange, path: JSONPath, value: unknown, options: ModificationOptions = {}) => {
    const formattingOptions = { insertSpaces: true, tabSize: 2, eol: current.includes("\r\n") ? "\r\n" : "\n" };
    content = applyEdits(content, modify(content, path, value, { ...options, formattingOptions }));
    changed.add(change);
  };

  if (settings.color !== undefined && settings.color !== before.color) edit("color", ["color"], settings.color ?? undefined);
  if (settings.projectTasks !== undefined && settings.projectTasks !== before.projectTasks) edit("projectTasks", ["agentTools", "project_tasks"], settings.projectTasks);

  const { path, index, autoCheck } = settings.wiki ?? {};
  if (path !== undefined && path !== (before.wiki.path ?? "wiki")) edit("wiki", ["wiki", "path"], path);
  if (index !== undefined && index !== (before.wiki.index ?? "index.md")) edit("wiki", ["wiki", "index"], index);
  if (autoCheck !== undefined && autoCheck !== before.wiki.autoCheck) {
    edit("wiki", ["wiki", "autoCheck"], autoCheck);
    if (autoCheck) {
      edit("wiki", ["wiki", "autoCheckRunId"], randomUUID());
      risks.push("Check Wiki pages in the background: sends their text to the configured judge model and may cost money.");
    }
  }

  const sources = SOURCES.filter(source => settings.searchSources?.[source] !== undefined && settings.searchSources[source] !== before.searchSources[source]);
  for (const source of sources) edit("search", ["search", "sources", source], settings.searchSources![source]);
  if (sources.length) edit("search", ["search", "revision"], randomUUID());
  const enabled = sources.filter(source => settings.searchSources![source]);
  const destination = embeddingDestination(embedding);
  if (enabled.length && destination) risks.push(`Index ${enabled.join(", ")}: sends project text to ${destination} for embeddings and may cost money.`);

  if (settings.launchCommands) {
    const names = before.launchCommands.map(item => item.name.trim());
    const { set, remove } = settings.launchCommands;
    const missing = remove.find(name => !names.includes(name));
    if (missing) throw new Error(`There is no launch command "${missing}".`);
    // Additions go last and removals run from the end, so earlier indexes stay valid.
    for (const { name, command } of set) {
      const position = names.indexOf(name);
      if (position < 0) edit("launchCommands", ["launchCommands", names.push(name) - 1], { id: randomUUID(), name, command }, { isArrayInsertion: true });
      else if (before.launchCommands[position]!.command === command) continue;
      else edit("launchCommands", ["launchCommands", position, "command"], command);
      risks.push(`${position < 0 ? "Add" : "Change"} launch command "${name}": ${command}`);
    }
    for (let position = names.length - 1; position >= 0; position--) {
      if (remove.includes(names[position]!)) edit("launchCommands", ["launchCommands", position], undefined);
    }
  }
  if (before.empty && changed.size) {
    content = applyEdits(content, modify(content, ["$schema"], SCHEMA_URL, { getInsertionIndex: () => 0, formattingOptions: { insertSpaces: true, tabSize: 2, eol: "\n" } }));
  }
  return { content, changed: [...changed], risks };
}

/** Asks about risks first, then recomputes under the write lock so only approved ones are saved. */
export async function applySettings(options: {
  readonly cwd: string;
  readonly settings: ProjectSettings;
  readonly embedding: SemanticEmbeddingConfig | undefined;
  readonly confirm: (risks: readonly string[]) => Promise<boolean>;
  readonly signal: AbortSignal;
}): Promise<{ status: "saved" | "unchanged" | "declined"; changed: readonly ProjectChange[] }> {
  const { cwd, settings, embedding, signal } = options;
  const { risks: approved } = planSettings(await readWorkspaceConfig(cwd), settings, embedding);
  if (approved.length && !await options.confirm(approved)) return { status: "declined", changed: [] };
  signal.throwIfAborted();
  const changed = await editWorkspaceConfig<readonly ProjectChange[]>(cwd, current => {
    const plan = planSettings(current, settings, embedding);
    if (plan.risks.some(risk => !approved.includes(risk))) throw new Error("Project settings changed while waiting for confirmation; try again.");
    return [plan.content, plan.changed];
  }, async () => signal.throwIfAborted());
  return { status: changed.length ? "saved" : "unchanged", changed };
}
