import { invoke } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { open } from "@tauri-apps/plugin-dialog";
import { confirmDesktopAction } from "../lib/confirm-action";
import {
  isAbsoluteProjectPath,
  projectWindowUrl,
  workspaceFromLocation,
  WORKSPACE_QUERY_PARAM,
  WORKSPACE_STORAGE_KEY,
} from "../lib/recent-projects";
import type { ProjectRelocation, ProjectSelectionPlan } from "./project-relocation";
import { MAX_WINDOW_PROJECTS, type WindowProject, type WindowProjects } from "./window-projects.svelte";

type WorkspaceControllerOptions = {
  projects: WindowProjects;
  /** Present only when each opening owns an independent runtime. */
  switchProject?: (path: string) => void;
  blocked: () => boolean;
  previewDirty: () => boolean;
  closeSessionSelector: () => void;
  rememberProject: (path: string) => void;
  loadDesktopPreferences: (path: string) => void | Promise<void>;
  closeWorkspaceSessions: () => Promise<void>;
  releaseWorkspaceView: () => void;
  resetForWorkspace: (selected: string) => void;
  loadWorkspace: (selected: string) => Promise<void>;
  setOperationRunning: (running: boolean) => void;
  setErrorMessage: (message: string | null) => void;
  reportError: (error: unknown) => void;
  /** Multi-project: remove an open project from the window; false keeps it. */
  detachProject?: (owner: WindowProject) => Promise<boolean>;
  /** Renamed/moved project detection and path-keyed state relocation. */
  relocation?: Pick<ProjectRelocation, "plan" | "relocate" | "record">;
};

export function createWorkspaceController(options: WorkspaceControllerOptions) {
  const { projects } = options;
  let disposed = false;
  let committing = false;
  let selection = 0;
  let persistence = Promise.resolve();
  let pending: { path: string; task: Promise<void> } | undefined;
  // localStorage is shared by all windows: only the unrouted window owns its key.
  const ownsStorage = !routedWindow();

  async function choose(): Promise<void> {
    if (disposed || committing || (!options.switchProject && options.blocked())) return;
    const workspace = projects.workspace;
    const version = projects.viewVersion;
    const intent = selection;
    const selected = await open({
      directory: true,
      multiple: false,
      canCreateDirectories: true,
      title: "Choose or create a Pix project folder",
      ...(workspace ? { defaultPath: workspace } : {}),
    });
    if (typeof selected !== "string" || projects.viewVersion !== version || intent !== selection) return;
    await select(selected);
  }

  async function chooseInNewWindow(): Promise<void> {
    const workspace = projects.workspace;
    const selected = await open({
      directory: true,
      multiple: false,
      canCreateDirectories: true,
      title: "Choose or create a Pix project folder for a new window",
      ...(workspace ? { defaultPath: workspace } : {}),
    });
    if (typeof selected !== "string") return;
    openInNewWindow(selected);
  }

  /** A routed window owns its URL (even when emptied); the legacy window owns the storage key. */
  function routedWindow(): boolean {
    try { return new URL(window.location.href).searchParams.has(WORKSPACE_QUERY_PARAM); }
    catch { return false; }
  }

  /** Multi-project windows publish their ordered set; the native side keeps the selection compatible. */
  function nativeProjection(selected: string): { workspace: string; projects?: string[] } {
    return options.switchProject
      ? { workspace: selected, projects: projects.projects.map((item) => item.path) }
      : { workspace: selected };
  }

  /** Reload restores the same ordered membership the native snapshot keeps. */
  function membershipUrl(href: string, selected: string): string {
    const url = new URL(href);
    url.searchParams.delete("project");
    url.searchParams.set(WORKSPACE_QUERY_PARAM, selected);
    url.searchParams.set("restoreWindow", "1");
    for (const item of projects.projects) url.searchParams.append("project", item.path);
    url.hash = "";
    return url.toString();
  }

  async function persist(selected: string): Promise<void> {
    await invoke("desktop_window_workspace", nativeProjection(selected)).catch(options.reportError);
    if (disposed || (options.switchProject && projects.workspace !== selected)) return;
    try {
      if (options.switchProject) {
        window.history.replaceState(null, "", membershipUrl(window.location.href, selected));
        if (!ownsStorage) return;
        if (selected) localStorage.setItem(WORKSPACE_STORAGE_KEY, selected);
        else localStorage.removeItem(WORKSPACE_STORAGE_KEY);
      } else if (workspaceFromLocation(window.location.href)) {
        window.history.replaceState(null, "", projectWindowUrl(window.location.href, selected));
      } else {
        localStorage.setItem(WORKSPACE_STORAGE_KEY, selected);
      }
    } catch (error) {
      options.reportError(error);
    }
  }

  function openInNewWindow(selected: string): void {
    if (disposed || !isAbsoluteProjectPath(selected)) return;
    options.rememberProject(selected);
    const label = `project-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
    void invoke("desktop_open_project_window", { label, workspace: selected }).catch(options.reportError);
  }

  function recordIdentity(path: string): void {
    void options.relocation?.record(path).catch(options.reportError);
  }

  async function planSelection(selected: string, current: () => boolean): Promise<ProjectSelectionPlan> {
    if (!options.relocation) return { target: selected };
    try {
      return await options.relocation.plan(selected, current);
    } catch (error) {
      // Detection is advisory; an unexpected failure must not block opening.
      if (!current()) return null;
      options.reportError(error);
      return { target: selected };
    }
  }

  function select(selected: string): Promise<void> {
    return request(selected, false);
  }

  function reconcile(): Promise<void> {
    if (!projects.workspace || !options.relocation || pending) return Promise.resolve();
    return request(projects.workspace, true);
  }

  // Only preflight is supersedable. Once shutdown starts no other selection
  // may interleave with session teardown, relocation, persistence or startup.
  function request(selected: string, restoring: boolean): Promise<void> {
    if (pending?.path === selected) return pending.task;
    if (disposed || committing || (!options.switchProject && options.blocked())) return Promise.resolve();
    if (!isAbsoluteProjectPath(selected)) {
      options.setErrorMessage("The selected project path is not absolute.");
      return Promise.resolve();
    }
    if (!restoring && !options.switchProject) options.closeSessionSelector();
    const version = projects.viewVersion;
    const intent = ++selection;
    const current = () => !disposed && intent === selection && projects.viewVersion === version;
    const task: Promise<void> = prepare(selected, restoring, current).catch((error) => {
      if (pending?.task === task) options.reportError(error);
    }).finally(() => {
      if (pending?.task === task) pending = undefined;
    });
    pending = { path: selected, task };
    return task;
  }

  async function prepare(selected: string, restoring: boolean, current: () => boolean): Promise<void> {
    if (options.switchProject && !restoring && projects.projects.some((item) => item.path === selected)) {
      if (projects.workspace !== selected) show(selected);
      return;
    }
    const plan = await planSelection(selected, current);
    if (!plan || !current() || (!options.switchProject && options.blocked())) return;
    const { target, relocateFrom } = plan;
    if (!isAbsoluteProjectPath(target) || await invoke("local_path_kind", { path: target }) !== "directory") {
      if (current()) throw new Error(`Project folder is unavailable: ${target}`);
      return;
    }
    if (!current() || (!options.switchProject && options.blocked())) return;
    if (options.switchProject) {
      // A restored project whose folder moved: re-home it, keeping it until that succeeds.
      if (relocateFrom && relocateFrom === projects.workspace && restoring && projects.active) return rehome(projects.active, target);
      if (!projects.projects.some((item) => item.path === target) && projects.projects.length >= MAX_WINDOW_PROJECTS) {
        throw new Error(`A window keeps up to ${MAX_WINDOW_PROJECTS} projects open. Close one first.`);
      }
      if (relocateFrom && options.relocation) {
        if (projects.projects.some((item) => item.path === relocateFrom || item.path === target)) {
          throw new Error("Close the open project before relocating it.");
        }
        committing = true;
        try { await options.relocation.relocate(relocateFrom, target); }
        finally { committing = false; }
        if (!current()) return;
      }
      if (target !== projects.workspace) show(target);
      recordIdentity(target);
      return;
    }
    if (target === projects.workspace && !relocateFrom) {
      if (!restoring) {
        options.rememberProject(target);
        void options.loadDesktopPreferences(target);
      }
      recordIdentity(target);
      return;
    }
    if (options.previewDirty() && !await confirmDesktopAction("Discard unsaved Preview changes and switch projects?")) return;
    if (!current() || options.blocked()) return;
    committing = true;
    try {
      await apply(projects.workspace, target, relocateFrom);
    } finally {
      committing = false;
    }
  }

  async function rehome(owner: WindowProject, target: string): Promise<void> {
    if (!options.relocation || !options.detachProject) return;
    const from = owner.path;
    if (projects.projects.some((item) => item.path === target)) throw new Error("The located folder is already open in this window.");
    committing = true;
    try {
      // Stop the old opening first: its sessions must not append to state being moved.
      // A declined close leaves the window unchanged.
      if (!await options.detachProject(owner) || disposed) return;
      let relocated = true;
      try { await options.relocation.relocate(from, target); }
      catch (error) {
        // Still open the folder; the identity stays unrecorded so the move is offered again.
        relocated = false;
        options.reportError(error);
      }
      if (disposed) return;
      show(target);
      if (relocated) recordIdentity(target);
    } finally { committing = false; }
  }

  /** Locate an open project's missing folder. Nothing changes unless relocation succeeds. */
  async function locate(owner: WindowProject): Promise<void> {
    const path = owner.path;
    const open = () => !disposed && projects.projects.includes(owner);
    if (committing || !options.relocation || !open()) return;
    const plan = await options.relocation.plan(path, open);
    if (!plan || plan.relocateFrom !== path || !open()) return;
    if (!isAbsoluteProjectPath(plan.target) || await invoke("local_path_kind", { path: plan.target }) !== "directory") {
      throw new Error(`Project folder is unavailable: ${plan.target}`);
    }
    if (!open()) return;
    await rehome(owner, plan.target);
  }

  function show(path: string): void {
    options.switchProject!(path);
    options.rememberProject(path);
    // Keep the native projection ordered without delaying the next click on I/O.
    persistence = persistence.then(() => {
      if (!disposed && projects.workspace === path) return persist(path);
    }).catch(options.reportError);
  }

  async function apply(workspace: string, selected: string, relocateFrom?: string): Promise<void> {
    options.setOperationRunning(true);
    options.setErrorMessage(null);
    try {
      if (workspace) {
        const windowLabel = getCurrentWindow().label;
        await invoke("package_terminal_stop_workspace", { windowLabel, workspace }).catch(options.reportError);
      }
      if (disposed) return;
      await options.closeWorkspaceSessions();
      if (disposed) return;
      let relocated = true;
      if (relocateFrom && options.relocation) {
        try {
          await options.relocation.relocate(relocateFrom, selected);
        } catch (error) {
          // Still open the folder; the identity stays unrecorded so the move is offered again.
          relocated = false;
          options.reportError(error);
        }
      }
      if (disposed) return;
      await persist(selected);
      if (disposed) return;
      options.releaseWorkspaceView();
      projects.open(selected, { replaceActive: true, ...(relocated && relocateFrom ? { relocateFrom } : {}) });
      options.resetForWorkspace(selected);
      options.rememberProject(selected);
      await options.loadWorkspace(selected);
      if (relocated && !disposed) recordIdentity(selected);
    } finally {
      options.setOperationRunning(false);
    }
  }

  /** After closing a project, persist the newly shown one or the empty window. */
  function persistSelection(): void {
    const path = projects.workspace;
    persistence = persistence.then(() => {
      if (!disposed && projects.workspace === path) return persist(path);
    }).catch(options.reportError);
  }

  return {
    persistSelection,
    get keepsProjectsOpen() { return Boolean(options.switchProject); },
    dispose: () => { disposed = true; pending = undefined; },
    choose,
    chooseInNewWindow,
    openInNewWindow,
    locate,
    reconcile,
    select,
  };
}
