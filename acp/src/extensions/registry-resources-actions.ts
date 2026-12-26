import { headlessRegistryContext } from "../registry/context.js";
import type { RegistryUiItem, RegistryUiSnapshot, ResourceType } from "../registry/model.js";
import type { DesktopRegistryService } from "../registry/service.js";

/** Actions of the `registry_resources` tool: search the catalog, install into the project. */

export const ACTIONS = ["list", "install"] as const;
export const TYPES = ["skill", "agent"] as const;
export const DEFAULT_LIMIT = 50;
export const MAX_LIMIT = 200;
export const MAX_INSTALL = 20;
const MAX_DESCRIPTION = 300;

type Service = Pick<DesktopRegistryService, "action">;
type ResourceItem = RegistryUiItem & { readonly type: ResourceType };

export interface ResourceRef { readonly type: ResourceType; readonly name: string }
export interface ListRequest { readonly action: "list"; readonly query: string; readonly type?: ResourceType; readonly limit: number }
export type RegistryResourcesRequest = ListRequest | { readonly action: "install"; readonly items: readonly ResourceRef[] };

export interface InstallResult extends ResourceRef {
  readonly status: "installed" | "already-installed" | "failed";
  /** Definition file the project now uses. */
  readonly path?: string;
  readonly error?: string;
}

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);
const isType = (value: unknown): value is ResourceType => TYPES.some(type => type === value);

export function parseRegistryResourcesParams(value: unknown): RegistryResourcesRequest {
  if (!isRecord(value)) throw new Error("registry_resources expects an object.");
  const action = value.action ?? "list";
  if (action !== "list" && action !== "install") throw new Error(`action must be one of: ${ACTIONS.join(", ")}.`);
  const allowed = action === "list" ? ["action", "query", "type", "limit"] : ["action", "items"];
  const extra = Object.keys(value).find(key => value[key] !== undefined && !allowed.includes(key));
  if (extra) throw new Error(`${extra} is not supported by ${action}.`);

  if (action === "install") {
    if (!Array.isArray(value.items) || value.items.length < 1 || value.items.length > MAX_INSTALL) {
      throw new Error(`install requires 1-${MAX_INSTALL} items.`);
    }
    const items = new Map<string, ResourceRef>();
    for (const item of value.items as unknown[]) {
      if (!isRecord(item) || !isType(item.type) || typeof item.name !== "string" || !item.name.trim()) {
        throw new Error("Each item needs type (skill or agent) and name.");
      }
      const name = item.name.trim();
      items.set(`${item.type}:${name}`, { type: item.type, name });
    }
    return { action, items: [...items.values()] };
  }

  const { query = "", type, limit = DEFAULT_LIMIT } = value;
  if (typeof query !== "string") throw new Error("query must be a string.");
  if (type !== undefined && !isType(type)) throw new Error(`type must be one of: ${TYPES.join(", ")}.`);
  if (typeof limit !== "number" || !Number.isInteger(limit) || limit < 1 || limit > MAX_LIMIT) throw new Error(`limit must be 1-${MAX_LIMIT}.`);
  return { action, query, limit, ...(type ? { type } : {}) };
}

/** Fetches the library and returns the catalog, or throws when there is none to use. */
async function catalog(service: Service, cwd: string, signal: AbortSignal): Promise<{ snapshot: RegistryUiSnapshot; items: ResourceItem[] }> {
  const snapshot = await service.action({ cwd, action: "refresh" }, headlessRegistryContext(cwd), signal);
  if (!snapshot.configured) throw new Error("The Registry is not configured. Ask the user to set its Git remote in Pix Desktop → Registry.");
  if (snapshot.error) throw new Error(snapshot.error);
  return { snapshot, items: snapshot.items.filter((item): item is ResourceItem => item.type !== "project" && item.remote) };
}

export async function listRegistryResources(service: Service, cwd: string, request: ListRequest, signal: AbortSignal) {
  const { snapshot, items } = await catalog(service, cwd, signal);
  const words = request.query.toLowerCase().split(/\s+/u).filter(Boolean);
  const matched = items
    .filter(item => !request.type || item.type === request.type)
    .map(item => {
      const text = [item.name, item.description ?? "", ...(item.tags ?? [])].join(" ").toLowerCase();
      return { item, score: words.filter(word => text.includes(word)).length };
    })
    .filter(({ score }) => words.length === 0 || score > 0)
    .sort((a, b) => b.score - a.score || a.item.name.localeCompare(b.item.name));
  return {
    total: items.length,
    matched: matched.length,
    ...(snapshot.librarySync ? { librarySync: snapshot.librarySync } : {}),
    items: matched.slice(0, request.limit).map(({ item }) => ({
      type: item.type,
      name: item.name,
      installed: item.local,
      ...(item.publicationScope ? { scope: item.publicationScope } : {}),
      ...(item.description ? { description: item.description.slice(0, MAX_DESCRIPTION) } : {}),
      ...(item.tags?.length ? { tags: item.tags } : {}),
    })),
  };
}

/**
 * Installs one by one, so a refused item does not block the rest and a
 * cancellation still reports what was already added. The headless context
 * declines every overwrite confirmation.
 */
export async function installRegistryResources(service: Service, cwd: string, refs: readonly ResourceRef[], signal: AbortSignal) {
  const { items } = await catalog(service, cwd, signal);
  const results: InstallResult[] = [];
  for (const ref of refs) results.push(await installOne(service, cwd, ref, items, signal));
  const installedSkill = results.some(item => item.type === "skill" && item.status === "installed");
  return {
    results,
    ...(installedSkill ? { note: "New skills join the skill list after /reload; until then read the SKILL.md at path." } : {}),
  };
}

async function installOne(service: Service, cwd: string, ref: ResourceRef, items: readonly ResourceItem[], signal: AbortSignal): Promise<InstallResult> {
  const find = (candidates: readonly RegistryUiItem[]) => candidates.find(item => item.type === ref.type && item.name === ref.name);
  const withPath = (item: RegistryUiItem | undefined) => item?.path ? { path: item.path } : {};
  const known = find(items);
  if (!known) return { ...ref, status: "failed", error: "Not found in the Registry; use list to see available names." };
  if (known.local) return { ...ref, status: "already-installed", ...withPath(known) };
  try {
    const snapshot = await service.action({ cwd, action: "install", ...ref }, headlessRegistryContext(cwd), signal);
    if (snapshot.error) return { ...ref, status: "failed", error: snapshot.error };
    return { ...ref, status: "installed", ...withPath(find(snapshot.items)) };
  } catch (error) {
    const message = signal.aborted ? "Cancelled; check with list before retrying." : error instanceof Error ? error.message : String(error);
    return { ...ref, status: "failed", error: message };
  }
}
