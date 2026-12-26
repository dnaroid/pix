import { beforeEach, describe, expect, it, vi } from "vitest";
import lifecycleServicesSource from "./desktop-lifecycle-services.ts?raw";

const tauri = vi.hoisted(() => ({ invoke: vi.fn() }));
vi.mock("@tauri-apps/api/core", () => ({ invoke: tauri.invoke, isTauri: () => false }));
import {
  RECENT_PROJECTS_STORAGE_KEY,
  WORKSPACE_STORAGE_KEY,
} from "../lib/recent-projects";
import { windowLayoutKey } from "../lib/window-layout-storage";
import { createProjectWorkspaceStore, restoreProjectWorkspace } from "./project-workspace.svelte";

beforeEach(() => { tauri.invoke.mockReset(); });

describe("project shortcut actions", () => {
  it.each([true, false])("keeps late identity reads only for the active removed project (active=%s)", async (active) => {
    vi.stubGlobal("localStorage", { setItem: vi.fn() });
    try {
      let resolveRead!: (preview: { content: string }) => void;
      tauri.invoke.mockImplementation(() => new Promise((resolve) => { resolveRead = resolve; }));
      const store = createProjectWorkspaceStore({ workspace: () => active ? "/removed" : "", reportError: vi.fn() });
      store.remember("/removed");
      if (!active) store.refreshColors(["/removed"]);
      store.forget("/removed");
      resolveRead({ content: '{"color":"#abc"}' });
      // Flush the invoke catch and the awaiting color read deterministically.
      await Promise.resolve();
      await Promise.resolve();
      expect(store.recentProjects).toEqual([]);
      expect(store.projectColors.get("/removed")).toBe(active ? "#abc" : undefined);
    } finally { vi.unstubAllGlobals(); }
  });

  it("persists removal without closing the workspace or deleting files", () => {
    const setItem = vi.fn();
    vi.stubGlobal("localStorage", { setItem });
    try {
      const store = createProjectWorkspaceStore({ workspace: () => "/active", reportError: vi.fn() });
      store.remember("/other");
      store.remember("/removed");
      tauri.invoke.mockClear();
      store.forget("/removed");
      expect(store.recentProjects).toEqual(["/other"]);
      expect(setItem).toHaveBeenLastCalledWith(RECENT_PROJECTS_STORAGE_KEY, '["/other"]');
      expect(tauri.invoke).not.toHaveBeenCalled();
      store.forget("/other");
      expect(store.recentProjects).toEqual([]);
    } finally { vi.unstubAllGlobals(); }
  });

  it("reports storage failure while keeping the removal in memory", () => {
    const error = new Error("storage unavailable");
    const reportError = vi.fn();
    vi.stubGlobal("localStorage", { setItem: () => { throw error; } });
    try {
      const store = createProjectWorkspaceStore({ workspace: () => "", reportError });
      store.remember("/removed");
      store.forget("/removed");
      expect(store.recentProjects).toEqual([]);
      expect(reportError).toHaveBeenCalledWith(error);
    } finally { vi.unstubAllGlobals(); }
  });

  it("opens the selected project root in Finder and reports launch failures", async () => {
    const reportError = vi.fn();
    const store = createProjectWorkspaceStore({ workspace: () => "/active", reportError });
    tauri.invoke.mockResolvedValue(undefined);
    await store.openInFinder("/other project");
    expect(tauri.invoke).toHaveBeenCalledWith("reveal_project_entry", { workspace: "/other project", path: null });
    const error = new Error("missing directory");
    tauri.invoke.mockRejectedValueOnce(error);
    await store.openInFinder("/missing");
    expect(reportError).toHaveBeenCalledWith(error);
  });

  it("selects an absolute file outside the project in Finder and reports failures", async () => {
    const reportError = vi.fn();
    const store = createProjectWorkspaceStore({ workspace: () => "/active", reportError });
    tauri.invoke.mockResolvedValue(undefined);
    await store.revealFile("/library/pdf/SKILL.md");
    expect(tauri.invoke).toHaveBeenCalledWith("preview_file_action", { path: "/library/pdf/SKILL.md", action: "reveal" });
    const error = new Error("missing file");
    tauri.invoke.mockRejectedValueOnce(error);
    await store.revealFile("/missing");
    expect(reportError).toHaveBeenCalledWith(error);
  });
});

describe("project workspace startup restore", () => {
  it("restores the ordered project set only from a native route that includes the selection", () => {
    const storage = { getItem: () => null };
    const route = "http://localhost/?restoreWindow=1&workspace=%2Fb&project=%2Fa&project=%2Fb&project=rel&project=%2Fa";
    expect(restoreProjectWorkspace(route, storage).projects).toEqual(["/a", "/b"]);
    // An explicit URL without a restore marker opens only its project.
    expect(restoreProjectWorkspace("http://localhost/?workspace=%2Fb&project=%2Fa", storage).projects).toEqual(["/b"]);
    // A list that does not contain the selection is ignored.
    expect(restoreProjectWorkspace("http://localhost/?restoreWindow=1&workspace=%2Fc&project=%2Fa", storage).projects)
      .toEqual(["/c"]);
    expect(restoreProjectWorkspace("http://localhost/?restoreWindow=1&workspace=", storage).projects).toEqual([]);
  });

  it("keeps an explicitly restored empty window empty instead of opening another window's last project", () => {
    const restored = restoreProjectWorkspace("http://localhost/?restoreWindow=1&workspace=", {
      getItem: (key) => key === WORKSPACE_STORAGE_KEY ? "/another-window" : null,
    });
    expect(restored.workspace).toBe("");
  });

  it("registers the restored workspace with the native window owner", () => {
    vi.stubGlobal("window", { location: { href: "http://localhost/?workspace=%2Fwindow-project" } });
    vi.stubGlobal("localStorage", { getItem: () => null });
    tauri.invoke.mockResolvedValue(undefined);
    try {
      const store = createProjectWorkspaceStore({ workspace: () => "", reportError: vi.fn() });
      expect(store.restore().workspace).toBe("/window-project");
      expect(tauri.invoke).toHaveBeenCalledWith("desktop_window_workspace", { workspace: "/window-project" });
    } finally { vi.unstubAllGlobals(); }
  });

  it("gives an encoded URL workspace precedence over stale localStorage", () => {
    const restored = restoreProjectWorkspace(
      "http://127.0.0.1:1420/?workspace=%2Fqa%2Fproject%20with%20spaces",
      {
        getItem(key) {
          if (key === WORKSPACE_STORAGE_KEY) return "/stale/project";
          if (key === RECENT_PROJECTS_STORAGE_KEY) return JSON.stringify(["/stale/project"]);
          return null;
        },
      },
    );

    expect(restored.workspace).toBe("/qa/project with spaces");
    expect(restored.recentProjects).toEqual(["/qa/project with spaces", "/stale/project"]);
  });

  it("preserves a valid URL workspace when localStorage is unavailable", () => {
    const restored = restoreProjectWorkspace("http://127.0.0.1:1420/?workspace=%2Fqa%2Fproject", {
      getItem() {
        throw new Error("storage disabled");
      },
    });

    expect(restored.workspace).toBe("/qa/project");
    expect(restored.recentProjects).toEqual(["/qa/project"]);
    expect(restored.activeSessionIds).toEqual(new Map());
    expect(restored.sessionTabIds).toEqual(new Map());
  });

  it("restores the Desktop-owned session-tab snapshot independently of the workspace URL", () => {
    const restored = restoreProjectWorkspace("http://127.0.0.1:1420/?workspace=%2Fqa%2Fproject", {
      getItem(key) {
        if (key === windowLayoutKey("sessionTabs")) {
          return JSON.stringify({ "/qa/project": ["session-b", "session-a"] });
        }
        return null;
      },
    });

    expect(restored.sessionTabIds).toEqual(new Map([
      ["/qa/project", ["session-b", "session-a"]],
    ]));
  });
});

describe("project color loading", () => {
  it("refreshes only the active project at startup, not every restored recent project", () => {
    expect(lifecycleServicesSource).toContain("refreshColors([options.workspace()])");
    expect(lifecycleServicesSource).not.toContain("refreshColors(\n      options.projectServices.workspace.recentProjects");
  });

  it("reads only the newly remembered project and loads other colors when explicitly requested", () => {
    vi.stubGlobal("localStorage", { setItem: vi.fn() });
    try {
      tauri.invoke.mockResolvedValue(undefined);
      const store = createProjectWorkspaceStore({ workspace: () => "/active", reportError: vi.fn() });
      store.remember("/inactive");
      expect(tauri.invoke).not.toHaveBeenCalled();
      tauri.invoke.mockClear();

      store.remember("/active");
      expect(tauri.invoke).toHaveBeenCalledTimes(1);
      expect(tauri.invoke).toHaveBeenCalledWith("read_project_file", {
        workspace: "/active", path: ".pi/workspace.jsonc",
      });

      store.refreshColors(store.recentProjects);
      expect(tauri.invoke).toHaveBeenCalledTimes(3);
      expect(tauri.invoke).toHaveBeenCalledWith("read_project_file", {
        workspace: "/inactive", path: ".pi/workspace.jsonc",
      });
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("keeps cached recent colors when refreshing only the active project", async () => {
    vi.stubGlobal("localStorage", { setItem: vi.fn() });
    try {
      tauri.invoke.mockImplementation(async (_command: string, args?: { workspace: string }) =>
        args?.workspace === "/inactive" ? { content: '{"color":"#abc"}' } : undefined);
      const store = createProjectWorkspaceStore({ workspace: () => "/active", reportError: vi.fn() });
      store.remember("/inactive");
      store.refreshColors(store.recentProjects);
      await vi.waitFor(() => expect(store.projectColors.get("/inactive")).toBe("#abc"));

      store.remember("/active");
      expect(store.projectColors.get("/inactive")).toBe("#abc");
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("remembering an inactive project does not cancel the active project's pending color", async () => {
    vi.stubGlobal("localStorage", { setItem: vi.fn() });
    try {
      let resolveActive!: (preview: { content: string }) => void;
      tauri.invoke.mockImplementation((command: string) => command === "read_project_file"
        ? new Promise((resolve) => { resolveActive = resolve; })
        : Promise.resolve(undefined));
      const store = createProjectWorkspaceStore({ workspace: () => "/active", reportError: vi.fn() });
      store.remember("/active");
      store.remember("/other-window");
      expect(tauri.invoke).toHaveBeenCalledWith("read_project_file", {
        workspace: "/active", path: ".pi/workspace.jsonc",
      });
      expect(tauri.invoke).not.toHaveBeenCalledWith("read_project_file", {
        workspace: "/other-window", path: ".pi/workspace.jsonc",
      });

      resolveActive({ content: '{"color":"#abc"}' });
      await vi.waitFor(() => expect(store.projectColors.get("/active")).toBe("#abc"));
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("does not wait for color IO and discards a stale result after switching projects", async () => {
    vi.stubGlobal("localStorage", { setItem: vi.fn() });
    try {
      let resolveOld!: (preview: { content: string }) => void;
      tauri.invoke.mockImplementation((_command: string, args?: { workspace: string }) =>
        args?.workspace === "/inactive"
          ? new Promise((resolve) => { resolveOld = resolve; })
          : Promise.resolve({ content: '{"color":"#123"}' }));
      let workspace = "/inactive";
      const store = createProjectWorkspaceStore({ workspace: () => workspace, reportError: vi.fn() });
      store.remember("/inactive");
      expect(store.recentProjects).toEqual(["/inactive"]);

      workspace = "/active";
      store.remember("/active");
      expect(store.recentProjects).toEqual(["/active", "/inactive"]);
      await vi.waitFor(() => expect(store.projectColors.get("/active")).toBe("#123"));

      resolveOld({ content: '{"color":"#abc"}' });
      await Promise.resolve();
      expect(store.projectColors.get("/inactive")).toBeUndefined();
      expect(store.projectColors.get("/active")).toBe("#123");
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("does not let a pre-save color read repaint the saved override", async () => {
    vi.stubGlobal("localStorage", { setItem: vi.fn() });
    try {
      let resolveOld!: (preview: { content: string }) => void;
      let reads = 0;
      tauri.invoke.mockImplementation((command: string) => {
        if (command === "read_project_file") {
          reads += 1;
          return reads === 1
            ? new Promise((resolve) => { resolveOld = resolve; })
            : Promise.resolve({ content: '{"color":"#abc"}' });
        }
        if (command === "project_file_exists") return Promise.resolve(false);
        if (command === "write_project_workspace_config_if_unchanged") {
          return Promise.resolve({ written: true, document: { content: '{"color":"#abc"}' } });
        }
        return Promise.resolve(undefined);
      });
      const store = createProjectWorkspaceStore({ workspace: () => "/active", reportError: vi.fn() });
      store.remember("/active");
      expect(await store.saveColor("#abc")).toBeUndefined();
      expect(store.projectColors.get("/active")).toBe("#abc");

      resolveOld({ content: '{"color":"#def"}' });
      await Promise.resolve();
      expect(store.projectColors.get("/active")).toBe("#abc");
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("saves the logo image before referencing it in workspace config", async () => {
    vi.stubGlobal("localStorage", { setItem: vi.fn() });
    try {
      const calls: string[] = [];
      let written = "";
      tauri.invoke.mockImplementation((command: string, args?: { content?: string }) => {
        calls.push(command);
        if (command === "save_project_icon") return Promise.resolve(".pi/project-icon.png");
        if (command === "project_file_exists") return Promise.resolve(written !== "");
        if (command === "write_project_workspace_config_if_unchanged") {
          written = args?.content ?? "";
          return Promise.resolve({ written: true, document: { content: written } });
        }
        if (command === "read_project_file") return Promise.resolve({ content: written });
        if (command === "read_project_icon") return Promise.resolve({ mimeType: "image/png", dataBase64: "AAA" });
        return Promise.resolve(undefined);
      });
      const store = createProjectWorkspaceStore({ workspace: () => "/active", reportError: vi.fn() });
      store.remember("/active");
      expect(await store.saveSettings({
        color: undefined,
        icon: { kind: "image", image: { mimeType: "image/png", dataBase64: "AAA" } },
      })).toBeUndefined();
      expect(calls.indexOf("save_project_icon")).toBeLessThan(calls.indexOf("write_project_workspace_config_if_unchanged"));
      expect(written).toContain('"icon": ".pi/project-icon.png"');
      expect(store.projectIcons.get("/active")).toBe("data:image/png;base64,AAA");

      expect(await store.saveColor("#abc")).toBeUndefined();
      expect(await store.saveSettings({ icon: { kind: "none" } })).toBeUndefined();
      expect(written).toContain('"color": "#abc"');
      expect(written).not.toContain('"icon"');
      expect(store.projectIcons.get("/active")).toBeUndefined();
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
