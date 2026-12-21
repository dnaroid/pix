import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createWorkspaceController } from "./workspace-controller";
import { WindowProjects } from "./window-projects.svelte";
import { open } from "@tauri-apps/plugin-dialog";

const native = vi.hoisted(() => ({ invoke: vi.fn() }));
vi.mock("@tauri-apps/api/core", () => native);
vi.mock("@tauri-apps/api/window", () => ({ getCurrentWindow: () => ({ label: "main" }) }));
vi.mock("@tauri-apps/plugin-dialog", () => ({ open: vi.fn() }));

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => { resolve = done; });
  return { promise, resolve };
}

function options(initial = "") {
  const projects = new WindowProjects();
  projects.restore(initial);
  return {
    projects,
    blocked: () => false,
    previewDirty: () => false,
    closeSessionSelector: vi.fn(),
    rememberProject: vi.fn(),
    loadDesktopPreferences: vi.fn(),
    closeWorkspaceSessions: vi.fn().mockResolvedValue(undefined),
    releaseWorkspaceView: vi.fn(),
    resetForWorkspace: vi.fn(),
    loadWorkspace: vi.fn().mockResolvedValue(undefined),
    setOperationRunning: vi.fn(),
    setErrorMessage: vi.fn(),
    reportError: vi.fn(),
  };
}

describe("native project window persistence", () => {
  beforeEach(() => {
    native.invoke.mockReset().mockImplementation(async (command) => command === "local_path_kind" ? "directory" : undefined);
    vi.stubGlobal("window", { location: { href: "http://localhost/" }, history: { replaceState: vi.fn() } });
    vi.stubGlobal("localStorage", { setItem: vi.fn(), removeItem: vi.fn() });
  });
  afterEach(() => vi.unstubAllGlobals());

  it("switches during a run with dirty preview, without shutdown or waiting for the previous write", async () => {
    const state = options("/A");
    const write = deferred<void>();
    const started = deferred<void>();
    const writes: string[] = [];
    native.invoke.mockImplementation(async (command, args) => {
      if (command === "local_path_kind") return "directory";
      if (command !== "desktop_window_workspace") throw new Error(command);
      writes.push(args.workspace);
      if (args.workspace === "/B") { started.resolve(); await write.promise; }
    });
    const control = createWorkspaceController({
      ...state, blocked: () => true, previewDirty: () => true,
      switchProject: (path) => { state.projects.open(path); },
    });
    const a = state.projects.active;
    await control.select("/B");
    await started.promise;
    expect(state.projects.workspace).toBe("/B");
    const switching = control.select("/A");
    expect(state.projects.active).toBe(a);
    await switching;
    expect(writes).toEqual(["/B"]);
    write.resolve();
    await vi.waitFor(() => expect(writes).toEqual(["/B", "/A"]));
    expect(localStorage.setItem).toHaveBeenCalledOnce();
    expect(state.closeWorkspaceSessions).not.toHaveBeenCalled();
    expect(state.releaseWorkspaceView).not.toHaveBeenCalled();
    expect(state.resetForWorkspace).not.toHaveBeenCalled();
    expect(native.invoke.mock.calls.map(([name]) => name)).toEqual([
      "local_path_kind", "desktop_window_workspace", "desktop_window_workspace",
    ]);
    expect(state.reportError).not.toHaveBeenCalled();
  });

  it("leaves A active on a failed opening or stale preflight and refuses to relocate a live root", async () => {
    const state = options("/A");
    const a = state.projects.active;
    const slow = deferred<{ target: string }>();
    const relocation = {
      plan: vi.fn().mockReturnValueOnce(slow.promise)
        .mockResolvedValueOnce({ target: "/C", relocateFrom: "/A" })
        .mockResolvedValueOnce({ target: "/missing" }),
      relocate: vi.fn(), record: vi.fn(),
    };
    const control = createWorkspaceController({
      ...state, relocation, switchProject: (path) => { state.projects.open(path); },
    });
    const preparing = control.select("/B");
    await control.select("/A");
    slow.resolve({ target: "/B" });
    await preparing;
    await control.select("/C");
    expect(relocation.relocate).not.toHaveBeenCalled();
    native.invoke.mockResolvedValueOnce("missing");
    await control.select("/missing");
    expect(state.reportError).toHaveBeenCalledTimes(2);
    expect(state.projects.active).toBe(a);
    expect(state.projects.projects).toEqual([a]);
    expect(state.rememberProject).not.toHaveBeenCalled();
  });

  it("rewrites ordered membership in the URL so reload restores exactly the open projects", async () => {
    const replaceState = vi.fn();
    vi.stubGlobal("window", { location: { href: "http://localhost/?workspace=%2FA&project=%2Fstale" }, history: { replaceState } });
    const state = options("/A");
    const control = createWorkspaceController({ ...state, switchProject: (path) => { state.projects.open(path); } });
    await control.select("/B");
    await vi.waitFor(() => expect(replaceState).toHaveBeenCalled());
    const url = new URL(replaceState.mock.calls.at(-1)![2]);
    expect(url.searchParams.get("workspace")).toBe("/B");
    expect(url.searchParams.getAll("project")).toEqual(["/A", "/B"]);
    expect(native.invoke).toHaveBeenCalledWith("desktop_window_workspace", { workspace: "/B", projects: ["/A", "/B"] });
    expect(localStorage.setItem).not.toHaveBeenCalled();
  });

  it("locates a missing open project only after its old opening was closed, and keeps it when declined", async () => {
    vi.stubGlobal("window", { location: { href: "http://localhost/?workspace=%2Fold" }, history: { replaceState: vi.fn() } });
    const state = options("/old");
    const order: string[] = [];
    let allow = false;
    const relocation = {
      plan: vi.fn().mockResolvedValue({ target: "/new", relocateFrom: "/old" }),
      relocate: vi.fn(async () => { order.push("relocate"); return { movedSessions: 0, conflicts: [], skipped: [], tabSnapshotMoved: false }; }), record: vi.fn().mockResolvedValue(undefined),
    };
    const control = createWorkspaceController({
      ...state, relocation,
      switchProject: (path) => { order.push(`show ${path}`); state.projects.open(path); },
      detachProject: async (owner) => {
        order.push(`detach ${owner.path}`);
        if (!allow) return false;
        return state.projects.close(owner);
      },
    });
    const old = state.projects.projects[0]!;
    await control.locate(old);
    expect(relocation.relocate).not.toHaveBeenCalled();
    expect(state.projects.projects.map((item) => item.path)).toEqual(["/old"]);
    allow = true;
    order.length = 0;
    await control.locate(old);
    expect(order).toEqual(["detach /old", "relocate", "show /new"]);
    expect(state.projects.projects.map((item) => item.path)).toEqual(["/new"]);
    expect(state.reportError).not.toHaveBeenCalled();
  });

  it("ignores Locate from a stale handle after the project was closed", async () => {
    vi.stubGlobal("window", { location: { href: "http://localhost/?workspace=%2Fold" }, history: { replaceState: vi.fn() } });
    const state = options("/old");
    const relocation = {
      plan: vi.fn().mockResolvedValue({ target: "/new", relocateFrom: "/old" }),
      relocate: vi.fn(), record: vi.fn().mockResolvedValue(undefined),
    };
    const detachProject = vi.fn(async () => true);
    const control = createWorkspaceController({ ...state, relocation, switchProject: (path) => state.projects.open(path), detachProject });
    const stale = state.projects.projects[0]!;
    state.projects.close(stale);
    state.projects.open("/old");
    await control.locate(stale);
    expect(relocation.plan).not.toHaveBeenCalled();
    expect(detachProject).not.toHaveBeenCalled();
    expect(state.projects.projects.map((item) => item.path)).toEqual(["/old"]);
  });

  it("refuses a 33rd project before opening it", async () => {
    vi.stubGlobal("window", { location: { href: "http://localhost/?workspace=" }, history: { replaceState: vi.fn() } });
    const state = options();
    for (let i = 0; i < 32; i++) state.projects.open(`/p${i}`);
    const switchProject = vi.fn();
    await createWorkspaceController({ ...state, switchProject }).select("/extra");
    expect(switchProject).not.toHaveBeenCalled();
    expect(state.reportError).toHaveBeenCalledWith(expect.objectContaining({ message: expect.stringContaining("32") }));
    expect(() => state.projects.open("/extra")).toThrow();
  });

  it("opens a native window with a stable restorable label and reports creation failure", async () => {
    const state = options();
    const error = new Error("creation failed");
    native.invoke.mockRejectedValue(error);
    createWorkspaceController(state).openInNewWindow("/project");
    expect(native.invoke).toHaveBeenCalledWith("desktop_open_project_window", {
      label: expect.stringMatching(/^project-[0-9]+-[a-z0-9]+$/), workspace: "/project",
    });
    await Promise.resolve();
    expect(state.reportError).toHaveBeenCalledWith(error);
  });

  it("does not create a window for a relative path", () => {
    createWorkspaceController(options()).openInNewWindow("relative");
    expect(native.invoke).not.toHaveBeenCalled();
  });

  it("waits for native workspace acknowledgement before exposing the project switch", async () => {
    const state = options();
    let acknowledge!: () => void;
    const started = deferred<void>();
    native.invoke.mockResolvedValueOnce("directory").mockImplementation(() => new Promise<void>((resolve) => {
      acknowledge = resolve;
      started.resolve();
    }));
    const switching = createWorkspaceController(state).select("/new");
    await started.promise;
    expect(native.invoke).toHaveBeenCalledWith("desktop_window_workspace", { workspace: "/new" });
    expect(state.resetForWorkspace).not.toHaveBeenCalled();
    expect(state.projects.active).toBeNull();
    acknowledge();
    await switching;
    expect(state.resetForWorkspace).toHaveBeenCalledWith("/new");
    expect(state.projects.workspace).toBe("/new");
  });

  it("relocates a moved project after closing sessions and before loading it", async () => {
    const order: string[] = [];
    const state = {
      ...options("/old"),
      closeWorkspaceSessions: vi.fn(async () => { order.push("close"); }),
      loadWorkspace: vi.fn(async () => { order.push("load"); }),
    };
    const relocation = {
      plan: vi.fn().mockResolvedValue({ target: "/new", relocateFrom: "/old" }),
      relocate: vi.fn(async () => { order.push("relocate"); return { movedSessions: 1, conflicts: [], skipped: [], tabSnapshotMoved: false }; }),
      record: vi.fn().mockResolvedValue(undefined),
    };
    const previous = state.projects.active!;
    await createWorkspaceController({ ...state, relocation }).select("/old");
    expect(state.projects.projects).toEqual([{ id: previous.id, path: "/new", openVersion: previous.openVersion + 1 }]);
    expect(order).toEqual(["close", "relocate", "load"]);
    expect(relocation.relocate).toHaveBeenCalledWith("/old", "/new");
    expect(state.resetForWorkspace).toHaveBeenCalledWith("/new");
    expect(relocation.record).toHaveBeenCalledWith("/new");
  });

  it("cancels the switch when relocation planning is cancelled", async () => {
    const state = options();
    const relocation = { plan: vi.fn().mockResolvedValue(null), relocate: vi.fn(), record: vi.fn() };
    await createWorkspaceController({ ...state, relocation }).select("/missing");
    expect(state.closeWorkspaceSessions).not.toHaveBeenCalled();
    expect(state.loadWorkspace).not.toHaveBeenCalled();
  });

  it("still opens the folder but does not record identity when relocation fails", async () => {
    const state = options();
    const error = new Error("relocate failed");
    const relocation = {
      plan: vi.fn().mockResolvedValue({ target: "/new", relocateFrom: "/old" }),
      relocate: vi.fn().mockRejectedValue(error),
      record: vi.fn().mockResolvedValue(undefined),
    };
    await createWorkspaceController({ ...state, relocation }).select("/old");
    expect(state.reportError).toHaveBeenCalledWith(error);
    expect(state.loadWorkspace).toHaveBeenCalledWith("/new");
    expect(relocation.record).not.toHaveBeenCalled();
  });

  it("reconcile only records identity for an unchanged restored workspace", async () => {
    const state = options("/p");
    const relocation = {
      plan: vi.fn().mockResolvedValue({ target: "/p" }),
      relocate: vi.fn(),
      record: vi.fn().mockResolvedValue(undefined),
    };
    await createWorkspaceController({ ...state, relocation }).reconcile();
    expect(relocation.record).toHaveBeenCalledWith("/p");
    expect(state.closeWorkspaceSessions).not.toHaveBeenCalled();
  });

  it("keeps native workspace persistence when localStorage fails", async () => {
    const state = options();
    vi.stubGlobal("localStorage", { setItem: () => { throw new Error("unavailable"); } });
    await createWorkspaceController(state).select("/new");
    expect(native.invoke).toHaveBeenCalledWith("desktop_window_workspace", { workspace: "/new" });
    expect(state.loadWorkspace).toHaveBeenCalledWith("/new");
    expect(state.reportError).toHaveBeenCalledWith(expect.objectContaining({ message: "unavailable" }));
  });

  it("coalesces repeated clicks through commit and rejects a conflicting switch during teardown", async () => {
    const state = options("/old");
    const started = deferred<void>();
    const closing = deferred<void>();
    state.closeWorkspaceSessions.mockImplementation(() => { started.resolve(); return closing.promise; });
    const controller = createWorkspaceController(state);
    const switching = controller.select("/new");
    expect(controller.select("/new")).toBe(switching);
    await started.promise;
    expect(controller.select("/new")).toBe(switching);
    await controller.select("/conflict");
    expect(state.projects.workspace).toBe("/old");
    closing.resolve();
    await switching;
    const handle = state.projects.active;
    await controller.select("/new");
    expect(state.projects.active).toBe(handle);
    expect(state.projects.projects.map((p) => p.path)).toEqual(["/new"]);
    expect(state.loadWorkspace).toHaveBeenCalledTimes(1);
    expect(state.closeWorkspaceSessions).toHaveBeenCalledTimes(1);
    expect(state.releaseWorkspaceView).toHaveBeenCalledTimes(1);
    expect(state.loadDesktopPreferences).toHaveBeenCalledWith("/new");
  });

  it("keeps the previous view, processes and persistence if the relocation target vanished", async () => {
    const state = options("/old");
    const relocation = { plan: vi.fn().mockResolvedValue({ target: "/gone", relocateFrom: "/old" }), relocate: vi.fn(), record: vi.fn() };
    native.invoke.mockResolvedValueOnce(null);
    await createWorkspaceController({ ...state, relocation }).select("/old");
    expect(native.invoke.mock.calls).toEqual([["local_path_kind", { path: "/gone" }]]);
    expect(state.reportError).toHaveBeenCalledOnce();
    expect(state.projects.workspace).toBe("/old");
    expect(state.closeWorkspaceSessions).not.toHaveBeenCalled();
    expect(relocation.relocate).not.toHaveBeenCalled();
    expect(localStorage.setItem).not.toHaveBeenCalled();
  });

  it("drops a late startup relocation when a user opens another folder", async () => {
    const state = options("/old");
    const late = deferred<{ target: string; relocateFrom: string }>();
    const relocation = {
      plan: vi.fn().mockReturnValueOnce(late.promise).mockResolvedValue({ target: "/new" }),
      relocate: vi.fn(), record: vi.fn().mockResolvedValue(undefined),
    };
    const controller = createWorkspaceController({ ...state, relocation });
    const startup = controller.reconcile();
    await controller.select("/new");
    late.resolve({ target: "/moved", relocateFrom: "/old" });
    await startup;
    expect(relocation.relocate).not.toHaveBeenCalled();
    expect(state.projects.workspace).toBe("/new");
    expect(state.loadWorkspace).toHaveBeenCalledTimes(1);
  });

  it("ignores a superseded check even when the new request selects the original path", async () => {
    const state = options("/old");
    const checked = deferred<string>();
    native.invoke.mockReturnValueOnce(checked.promise);
    const controller = createWorkspaceController(state);
    const first = controller.select("/new");
    await Promise.resolve();
    await controller.select("/old");
    checked.resolve("directory");
    await first;
    expect(state.projects.workspace).toBe("/old");
    expect(state.closeWorkspaceSessions).not.toHaveBeenCalled();
  });

  it("drops an old picker result even when a newer selection is still checking the path", async () => {
    const state = options("/old");
    const picker = deferred<string>();
    vi.mocked(open).mockReturnValueOnce(picker.promise);
    const checked = deferred<string>();
    native.invoke.mockReturnValueOnce(checked.promise);
    const controller = createWorkspaceController(state);
    const choosing = controller.choose();
    const switching = controller.select("/new");
    picker.resolve("/stale");
    await choosing;
    checked.resolve("directory");
    await switching;
    expect(state.projects.workspace).toBe("/new");
    expect(state.loadWorkspace).toHaveBeenCalledOnce();
  });

  it("does not start a project after teardown during native persistence", async () => {
    const state = options();
    const started = deferred<void>();
    const ack = deferred<void>();
    native.invoke.mockResolvedValueOnce("directory").mockImplementation(() => { started.resolve(); return ack.promise; });
    const controller = createWorkspaceController(state);
    const opening = controller.select("/new");
    await started.promise;
    controller.dispose();
    ack.resolve();
    await opening;
    expect(state.projects.active).toBeNull();
    expect(state.loadWorkspace).not.toHaveBeenCalled();
    expect(localStorage.setItem).not.toHaveBeenCalled();
  });
});
