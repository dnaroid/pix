import {
  mergeRestoredSessionTabs,
  replaceSessionTab,
  restoreDesktopSessionTabs,
  serializeActiveSessionIds,
  serializeSessionTabIds,
} from "../lib/session-tabs";
import { windowLayoutKey } from "../lib/window-layout-storage";
import { SvelteMap } from "svelte/reactivity";
import { createSessionTabModelState } from "./session-tab-model-state.svelte";

export type SessionSelectorMode = "open" | "delete";

/** The three persisted maps are window-wide. Each project owns only its live selection. */
export function createWindowTabStorage() {
  const activeStorageKey = windowLayoutKey("activeSessions");
  const tabsStorageKey = windowLayoutKey("sessionTabs");
  const models = createSessionTabModelState();
  let activeSessionIds = $state.raw(new SvelteMap<string, string>());
  let persistedSessionTabIds = $state.raw(new SvelteMap<string, string[]>());

  function setActiveSessionIds(value: ReadonlyMap<string, string>): void {
    activeSessionIds = new SvelteMap(value);
  }

  function setSessionTabIds(value: ReadonlyMap<string, readonly string[]>): void {
    persistedSessionTabIds = new SvelteMap(
      [...value].map(([workspace, ids]) => [workspace, [...ids]]),
    );
  }

  function activeForProject(projectPath: string): string | null {
    return activeSessionIds.get(projectPath) ?? null;
  }

  function persistActiveSessionIds(): void {
    try {
      localStorage.setItem(activeStorageKey, serializeActiveSessionIds(activeSessionIds));
    } catch {
      // Persistence failure should not prevent sessions from working for this run.
    }
  }

  function rememberActive(projectPath: string, sessionId: string): void {
    activeSessionIds.set(projectPath, sessionId);
    persistActiveSessionIds();
  }

  function forgetActive(projectPath: string): void {
    if (!activeSessionIds.delete(projectPath)) return;
    persistActiveSessionIds();
  }

  /** Moves path-keyed tab state to a renamed project path; the old path's state wins. */
  function relocateWorkspace(from: string, to: string): void {
    const active = activeSessionIds.get(from);
    if (active !== undefined) {
      activeSessionIds.set(to, active);
      activeSessionIds.delete(from);
      persistActiveSessionIds();
    }
    const tabs = persistedSessionTabIds.get(from);
    if (tabs !== undefined) {
      persistedSessionTabIds.set(to, tabs);
      persistedSessionTabIds.delete(from);
      persistSessionTabIds();
    }
    models.relocate(from, to);
  }

  function sessionTabsForProject(projectPath: string): string[] | null {
    const value = persistedSessionTabIds.get(projectPath);
    return value === undefined ? null : [...value];
  }

  function persistSessionTabIds(): void {
    try {
      localStorage.setItem(tabsStorageKey, serializeSessionTabIds(persistedSessionTabIds));
    } catch {
      // Persistence failure should not prevent sessions from working for this run.
    }
  }

  return {
    models, setActiveSessionIds, setSessionTabIds, activeForProject, sessionTabsForProject,
    rememberActive, forgetActive, relocateWorkspace,
    saveTabs(workspace: string, ids: string[]) {
      persistedSessionTabIds.set(workspace, ids);
      models.retain(workspace, ids);
      persistSessionTabIds();
    },
  };
}

export function createSessionTabsState(storage = createWindowTabStorage()) {
  const { saveTabs, ...shared } = storage;
  let restoredWorkspace: string | null = null;
  let restoredIds = $state<string[] | null>(null);
  let locallyOpenedIds = $state<string[]>([]);
  let closedIds = $state<string[]>([]);
  let selectorOpen = $state(false);
  let selectorQuery = $state("");
  let selectorMode = $state<SessionSelectorMode>("open");

  function currentVisibleIds(): string[] | null {
    if (restoredIds === null) return null;
    const closed = new Set(closedIds);
    const result: string[] = [];
    const seen = new Set<string>();
    for (const sessionId of [...restoredIds, ...locallyOpenedIds]) {
      if (closed.has(sessionId) || seen.has(sessionId)) continue;
      seen.add(sessionId);
      result.push(sessionId);
    }
    return result;
  }

  function persistCurrentTabs(): void {
    if (!restoredWorkspace) return;
    const current = currentVisibleIds();
    if (current === null) return;
    saveTabs(restoredWorkspace, current);
  }

  function mergeRestored(
    projectPath: string,
    incomingIds: readonly string[] | null,
    availableIds: readonly string[],
  ): void {
    if (restoredWorkspace !== projectPath) {
      restoredWorkspace = projectPath;
      const initial = restoreDesktopSessionTabs(
        shared.sessionTabsForProject(projectPath),
        incomingIds,
        availableIds,
      );
      restoredIds = initial.restoredIds;
      locallyOpenedIds = initial.locallyOpenedIds;
      closedIds = initial.closedIds;
      persistCurrentTabs();
      return;
    }

    restoredIds = mergeRestoredSessionTabs(
      restoredIds,
      incomingIds,
      locallyOpenedIds,
      closedIds,
    );
    const available = new Set(availableIds);
    restoredIds = restoredIds?.filter((sessionId) => available.has(sessionId)) ?? restoredIds;
    locallyOpenedIds = locallyOpenedIds.filter((sessionId) => available.has(sessionId));
    closedIds = closedIds.filter((sessionId) => available.has(sessionId));
    persistCurrentTabs();
  }

  function replace(sourceSessionId: string | null, targetSessionId: string): void {
    const next = replaceSessionTab(
      restoredIds,
      locallyOpenedIds,
      closedIds,
      sourceSessionId,
      targetSessionId,
    );
    restoredIds = next.restoredIds;
    locallyOpenedIds = next.locallyOpenedIds;
    closedIds = next.closedIds;
    persistCurrentTabs();
  }

  function show(sessionId: string, insertAfterId?: string): void {
    const visibleIds = currentVisibleIds();
    const wasVisible = visibleIds?.includes(sessionId) ?? false;
    closedIds = closedIds.filter((closedId) => closedId !== sessionId);
    if (!wasVisible && visibleIds && insertAfterId && insertAfterId !== sessionId) {
      const anchorIndex = visibleIds.indexOf(insertAfterId);
      if (anchorIndex >= 0) {
        visibleIds.splice(anchorIndex + 1, 0, sessionId);
        restoredIds = visibleIds;
      }
    }
    // Selecting an already restored/TUI-discovered tab also claims Desktop
    // ownership; visibility alone must not leave it subject to TUI removal.
    if (!locallyOpenedIds.includes(sessionId)) {
      locallyOpenedIds = [...locallyOpenedIds, sessionId];
    }
    persistCurrentTabs();
  }

  function markClosed(sessionId: string): void {
    // Repeated close/reopen cycles must not accumulate duplicate ids.
    if (!closedIds.includes(sessionId)) closedIds = [...closedIds, sessionId];
    locallyOpenedIds = locallyOpenedIds.filter((openId) => openId !== sessionId);
    persistCurrentTabs();
  }

  function markClosedUnique(sessionId: string): void {
    closedIds = [...new Set([...closedIds, sessionId])];
    locallyOpenedIds = locallyOpenedIds.filter((openId) => openId !== sessionId);
    persistCurrentTabs();
  }

  function remove(sessionId: string): void {
    restoredIds = restoredIds?.filter((id) => id !== sessionId) ?? restoredIds;
    locallyOpenedIds = locallyOpenedIds.filter((id) => id !== sessionId);
    closedIds = [...new Set([...closedIds, sessionId])];
    persistCurrentTabs();
  }

  function resetTabs(): void {
    restoredIds = null;
    locallyOpenedIds = [];
    closedIds = [];
    restoredWorkspace = null;
  }

  function openSelector(query = "", mode: SessionSelectorMode = "open"): void {
    selectorQuery = query;
    selectorMode = mode;
    selectorOpen = true;
  }

  function closeSelector(): void {
    selectorOpen = false;
    selectorQuery = "";
    selectorMode = "open";
  }

  return {
    ...shared,
    get restoredIds() { return restoredIds; },
    get locallyOpenedIds() { return locallyOpenedIds; },
    get closedIds() { return closedIds; },
    get selectorOpen() { return selectorOpen; },
    get selectorQuery() { return selectorQuery; },
    get selectorMode() { return selectorMode; },
    mergeRestored,
    replace,
    show,
    markClosed,
    markClosedUnique,
    remove,
    resetTabs,
    openSelector,
    closeSelector,
  };
}
