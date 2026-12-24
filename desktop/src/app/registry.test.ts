import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createRegistryStore } from "./registry.svelte";
import type { RegistryItem } from "../lib/registry";

const { invoke, confirmDesktopDeletion, warningToast, successToast } = vi.hoisted(() => ({
  invoke: vi.fn(), confirmDesktopDeletion: vi.fn(), warningToast: vi.fn(), successToast: vi.fn(),
}));
vi.mock("@tauri-apps/api/core", () => ({ invoke }));
vi.mock("../lib/confirm-deletion", () => ({ confirmDesktopDeletion }));
vi.mock("./toasts.svelte", () => ({ toasts: { warning: warningToast, success: successToast } }));

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(done => { resolve = done; });
  return { promise, resolve };
}

function fixture() {
  let workspace = "/project";
  const loadProjectTasks = vi.fn(async () => {});
  const loadProjectDocuments = vi.fn(async () => {});
  const reportError = vi.fn();
  const store = createRegistryStore({
    client: () => null,
    operationRunning: () => false,
    workspace: () => workspace,
    sessionWorkspace: () => undefined,
    setErrorMessage: vi.fn(),
    loadProjectTasks,
    loadProjectDocuments,
    reportError,
  });
  return {
    store,
    loadProjectTasks,
    loadProjectDocuments,
    reportError,
    setWorkspace(value: string) {
      workspace = value;
      store.reset();
    },
  };
}

beforeEach(() => {
  invoke.mockReset();
  confirmDesktopDeletion.mockReset();
  warningToast.mockReset();
  successToast.mockReset();
});
afterEach(() => vi.useRealTimers());

describe("Registry cleanup of known projects", () => {
  it("only sends the confirmed list, keeps its lock across project switches, and reports partial failure", async () => {
    const { store, setWorkspace } = fixture();
    const batch = deferred<unknown>();
    const started = deferred<void>();
    confirmDesktopDeletion.mockResolvedValue(true);
    invoke.mockImplementation(async (command: string) => {
      if (command === "clean_known_projects_pi") { started.resolve(); return batch.promise; }
      if (command === "project_pi_initialized") return true;
      if (command === "project_pi_storage") return { totalBytes: 120, cleanupBytes: 0, cleanupAvailable: false };
    });

    const cleanup = store.cleanKnownProjects(() => ["/different/other", "/project", "relative"]);
    await started.promise;
    expect(confirmDesktopDeletion).toHaveBeenCalledWith(expect.stringMatching(/\n\nproject, other$/), expect.anything());
    expect(invoke).toHaveBeenCalledWith("clean_known_projects_pi", { workspaces: ["/project", "/different/other"] });
    setWorkspace("/third");
    expect(store.actionId).toBe("cleanup-known-projects");
    await expect(store.cleanProject()).resolves.toBe(false);
    await store.cleanKnownProjects(() => []);
    expect(confirmDesktopDeletion).toHaveBeenCalledTimes(1);

    batch.resolve({ processed: 1, skipped: 0, removedBytes: 1536, failures: [{ workspace: "/different/other", error: "denied" }] });
    await cleanup;
    expect(store.actionId).toBeNull();
    expect(invoke).toHaveBeenCalledWith("project_pi_storage", { workspace: "/third" });
    expect(invoke).toHaveBeenCalledWith("log_desktop_diagnostic", expect.objectContaining({
      diagnostic: "registry:known-project-cleanup: /different/other: denied",
    }));
    expect(warningToast).toHaveBeenCalledWith(expect.objectContaining({
      message: ".pi cleanup: 1.50 KiB removed, 1 processed, 0 skipped, 1 failed.",
      detail: "other: denied",
    }));
  });

  it("adds the parent folder only to same-named projects in the confirmation", async () => {
    const { store } = fixture();
    confirmDesktopDeletion.mockResolvedValue(false);
    await store.cleanKnownProjects(() => ["/a/app", "/b/app"]);
    expect(confirmDesktopDeletion).toHaveBeenCalledWith(expect.stringMatching(/\n\nproject, app \(\/a\), app \(\/b\)$/), expect.anything());
  });

  it("reports the total removed size on success", async () => {
    const { store } = fixture();
    confirmDesktopDeletion.mockResolvedValue(true);
    invoke.mockImplementation(async (command: string) => {
      if (command === "clean_known_projects_pi") return { processed: 2, skipped: 1, removedBytes: 5 * 1024 ** 2, failures: [] };
      if (command === "project_pi_storage") return { totalBytes: 0, cleanupBytes: 0, cleanupAvailable: false };
    });
    await store.cleanKnownProjects(() => ["/other"]);
    expect(successToast).toHaveBeenCalledWith({
      message: ".pi cleanup: 5.00 MiB removed, 2 processed, 1 skipped, 0 failed.",
      source: "Registry",
    });
  });

  it.each(["cancel", "workspace change", "history change"])("does not start cleanup after %s", async (reason) => {
    const { store, setWorkspace } = fixture();
    const decision = deferred<boolean>();
    confirmDesktopDeletion.mockReturnValue(decision.promise);
    let known = ["/other"];
    const cleanup = store.cleanKnownProjects(() => known);
    if (reason === "workspace change") setWorkspace("/third");
    if (reason === "history change") known = ["/third"];
    decision.resolve(reason !== "cancel");
    await cleanup;
    expect(invoke).not.toHaveBeenCalled();
  });
});

describe("Registry project initialization", () => {
  it("checks .pi locally without requiring a ready ACP session", async () => {
    const { store } = fixture();
    invoke.mockImplementation(async (command: string) => {
      if (command === "project_pi_initialized") return false;
      if (command === "project_pi_storage") {
        return { totalBytes: null, cleanupBytes: 0, cleanupAvailable: false };
      }
      return undefined;
    });

    await store.refreshProjectInitialization();

    expect(invoke).toHaveBeenCalledWith("project_pi_initialized", { workspace: "/project" });
    expect(invoke).toHaveBeenCalledWith("project_pi_storage", { workspace: "/project" });
    expect(store.projectInitialized).toBe(false);
    expect(store.projectPiSizeBytes).toBeNull();
    expect(store.projectPiCleanupBytes).toBe(0);
    expect(store.projectPiCleanupAvailable).toBe(false);
  });

  it("keeps the initialization result when .pi size inspection fails", async () => {
    const { store, reportError } = fixture();
    invoke.mockImplementation(async (command: string) => {
      if (command === "project_pi_initialized") return true;
      if (command === "project_pi_storage") throw new Error("permission denied");
      return undefined;
    });

    await store.refreshProjectInitialization();

    expect(store.projectInitialized).toBe(true);
    expect(store.projectPiSizeBytes).toBeUndefined();
    expect(store.projectPiStorageLoading).toBe(false);
    expect(store.projectPiStorageError).toBe("Storage meter unavailable");
    expect(reportError).not.toHaveBeenCalled();
    expect(invoke).toHaveBeenCalledWith("log_desktop_diagnostic", expect.objectContaining({
      event: "frontend:warning",
      workspace: "/project",
      diagnostic: expect.stringContaining("registry:storage-inspection"),
    }));
  });

  it("bounds a stalled .pi storage inspection instead of remaining in loading forever", async () => {
    vi.useFakeTimers();
    const { store } = fixture();
    let stalled = true;
    invoke.mockImplementation(async (command: string) => {
      if (command === "project_pi_initialized") return true;
      if (command === "project_pi_storage") {
        return stalled
          ? new Promise(() => {})
          : { totalBytes: 2048, cleanupBytes: 128, cleanupAvailable: true };
      }
      return undefined;
    });

    const pending = store.refreshProjectInitialization();
    expect(store.projectPiStorageLoading).toBe(true);
    await vi.advanceTimersByTimeAsync(5_000);
    await pending;

    expect(store.projectInitialized).toBe(true);
    expect(store.projectPiStorageLoading).toBe(false);
    expect(store.projectPiStorageError).toBe("Storage meter timed out");

    stalled = false;
    await store.refreshProjectInitialization();
    expect(store.projectPiStorageError).toBeNull();
    expect(store.projectPiSizeBytes).toBe(2048);
    expect(store.projectPiCleanupBytes).toBe(128);
    expect(store.projectPiCleanupAvailable).toBe(true);
  });

  it("creates the local project skeleton and reloads project state", async () => {
    const {
      store,
      loadProjectTasks,
      loadProjectDocuments,
    } = fixture();
    let initialized = false;
    invoke.mockImplementation(async (command: string) => {
      if (command === "initialize_project_pi") {
        initialized = true;
        return undefined;
      }
      if (command === "project_pi_initialized") return initialized;
      if (command === "project_pi_storage") {
        return {
          totalBytes: initialized ? 1536 : null,
          cleanupBytes: 0,
          cleanupAvailable: false,
        };
      }
      return undefined;
    });

    await store.refreshProjectInitialization();
    expect(store.projectInitialized).toBe(false);
    await expect(store.initializeProject()).resolves.toBe(true);

    expect(loadProjectTasks).toHaveBeenCalledWith("/project");
    expect(loadProjectDocuments).toHaveBeenCalledWith("/project");
    await vi.waitFor(() => expect(store.projectInitialized).toBe(true));
    await vi.waitFor(() => expect(store.projectPiSizeBytes).toBe(1536));
  });

  it("can clean after a meter timeout and ignores the late pre-clean estimate", async () => {
    vi.useFakeTimers();
    const { store } = fixture();
    let finishInspection!: (value: unknown) => void;
    let inspected = false;
    invoke.mockImplementation(async (command: string) => {
      if (command === "project_pi_initialized") return true;
      if (command === "project_pi_storage") {
        if (!inspected) {
          inspected = true;
          return new Promise((resolve) => { finishInspection = resolve; });
        }
        return { totalBytes: 1024, cleanupBytes: 0, cleanupAvailable: false };
      }
      if (command === "clean_project_pi") return 512;
      return undefined;
    });

    const pending = store.refreshProjectInitialization();
    await vi.advanceTimersByTimeAsync(5_000);
    await pending;
    expect(store.projectPiStorageError).toBe("Storage meter timed out");

    await expect(store.cleanProject()).resolves.toBe(true);
    expect(invoke).toHaveBeenCalledWith("clean_project_pi", { workspace: "/project" });
    finishInspection({ totalBytes: 1536, cleanupBytes: 512, cleanupAvailable: true });
    await vi.advanceTimersByTimeAsync(0);

    expect(store.projectPiStorageError).toBeNull();
    expect(store.projectPiSizeBytes).toBe(1024);
    expect(store.projectPiCleanupBytes).toBe(0);
    expect(store.projectPiCleanupAvailable).toBe(false);
    expect(store.actionId).toBeNull();
  });

  it("logs storage failures once per streak and resumes reporting after recovery", async () => {
    const { store } = fixture();
    let failing = true;
    invoke.mockImplementation(async (command: string) => {
      if (command === "project_pi_initialized") return true;
      if (command === "project_pi_storage") {
        if (failing) throw new Error("permission denied");
        return { totalBytes: 1024, cleanupBytes: 0, cleanupAvailable: false };
      }
      return undefined;
    });
    const warningCount = () => invoke.mock.calls.filter(([command]) => command === "log_desktop_diagnostic").length;

    await store.refreshProjectInitialization();
    await store.refreshProjectInitialization();
    expect(warningCount()).toBe(1);
    failing = false;
    await store.refreshProjectInitialization();
    failing = true;
    await store.refreshProjectInitialization();
    expect(warningCount()).toBe(2);
  });

  it("cleans only reclaimable .pi garbage and keeps project state initialized", async () => {
    const {
      store,
      loadProjectTasks,
      loadProjectDocuments,
    } = fixture();
    let cleanupBytes = 512;
    let totalBytes = 4096;
    invoke.mockImplementation(async (command: string) => {
      if (command === "project_pi_initialized") return true;
      if (command === "project_pi_storage") {
        return { totalBytes, cleanupBytes, cleanupAvailable: cleanupBytes > 0 };
      }
      if (command === "clean_project_pi") {
        totalBytes -= cleanupBytes;
        const removed = cleanupBytes;
        cleanupBytes = 0;
        return removed;
      }
      return undefined;
    });

    await store.refreshProjectInitialization();
    expect(store.projectPiSizeBytes).toBe(4096);
    expect(store.projectPiCleanupBytes).toBe(512);
    expect(store.projectPiCleanupAvailable).toBe(true);
    expect(store.projectPiStorageError).toBeNull();
    expect(store.projectPiStorageLoading).toBe(false);

    await expect(store.cleanProject()).resolves.toBe(true);

    expect(invoke).toHaveBeenCalledWith("clean_project_pi", { workspace: "/project" });
    expect(loadProjectTasks).not.toHaveBeenCalled();
    expect(loadProjectDocuments).not.toHaveBeenCalled();
    expect(store.projectInitialized).toBe(true);
    expect(store.projectPiSizeBytes).toBe(3584);
    expect(store.projectPiCleanupBytes).toBe(0);
    expect(store.projectPiCleanupAvailable).toBe(false);
  });

  it("runs TTL auto-clean without the foreground operation lock and refreshes current storage", async () => {
    const { store } = fixture();
    let totalBytes = 4096;
    let cleanupBytes = 512;
    invoke.mockImplementation(async (command: string) => {
      if (command === "auto_clean_project_pi") {
        totalBytes -= 256;
        cleanupBytes -= 256;
        return 256;
      }
      if (command === "project_pi_initialized") return true;
      if (command === "project_pi_storage") {
        return {
          totalBytes,
          cleanupBytes,
          cleanupAvailable: cleanupBytes > 0,
        };
      }
      return undefined;
    });

    await store.autoCleanProject("/project");

    expect(invoke).toHaveBeenCalledWith("auto_clean_project_pi", { workspace: "/project" });
    expect(store.projectPiSizeBytes).toBe(3840);
    expect(store.projectPiCleanupBytes).toBe(256);
    expect(store.projectPiCleanupAvailable).toBe(true);
  });

  it("does not refresh another workspace after stale background auto-clean completes", async () => {
    const { store, setWorkspace } = fixture();
    let finish!: () => void;
    invoke.mockImplementation((command: string) => {
      if (command === "auto_clean_project_pi") {
        return new Promise<number>((resolve) => {
          finish = () => resolve(0);
        });
      }
      return Promise.resolve(undefined);
    });

    const pending = store.autoCleanProject("/project");
    setWorkspace("/other");
    finish();
    await pending;

    expect(invoke).toHaveBeenCalledTimes(1);
    expect(invoke).toHaveBeenCalledWith("auto_clean_project_pi", { workspace: "/project" });
    expect(store.projectPiSizeBytes).toBeUndefined();
  });

  it("ignores an initialization completion after the workspace lifecycle changes", async () => {
    const { store, setWorkspace, loadProjectTasks } = fixture();
    let finish!: () => void;
    invoke.mockImplementationOnce(
      () => new Promise<void>((resolve) => { finish = resolve; }),
    );

    const pending = store.initializeProject();
    setWorkspace("/other");
    finish();

    await expect(pending).resolves.toBe(false);
    expect(store.projectInitialized).toBeUndefined();
    expect(loadProjectTasks).not.toHaveBeenCalled();
  });
});

describe("Registry workspace actions", () => {
  it("refreshes through the workspace without requiring a conversation session", async () => {
    const snapshot = { version: 1 as const, configured: true, branch: "main", items: [], checkedAt: "now" };
    const registryAction = vi.fn(async () => snapshot);
    const client = { registryAction } as any;
    const store = createRegistryStore({
      client: () => client,
      operationRunning: () => false,
      workspace: () => "/project",
      sessionWorkspace: () => undefined,
      setErrorMessage: vi.fn(),
      loadProjectTasks: vi.fn(),
      loadProjectDocuments: vi.fn(),
      reportError: vi.fn(),
    });

    await store.runAction({ action: "refresh" }, "refresh");

    expect(registryAction).toHaveBeenCalledWith("/project", { action: "refresh" });
    expect(store.snapshot).toEqual(snapshot);
  });
});

describe("Registry resource diff", () => {
  async function settle(): Promise<void> {
    await new Promise((resolve) => setTimeout(resolve, 0));
  }

  function diffFixture(registryDiffImpl?: (cwd: string, target: any) => Promise<unknown>) {
    let workspace = "/project";
    const registryDiff = vi.fn(registryDiffImpl ?? (async () => ({ files: [] })));
    const client = { registryDiff } as any;
    const store = createRegistryStore({
      client: () => client,
      operationRunning: () => false,
      workspace: () => workspace,
      sessionWorkspace: () => undefined,
      setErrorMessage: vi.fn(),
      loadProjectTasks: vi.fn(),
      loadProjectDocuments: vi.fn(),
      reportError: vi.fn(),
    });
    return {
      store,
      registryDiff,
      setWorkspace(value: string) {
        workspace = value;
        store.reset();
      },
    };
  }

  const agentItem = (overrides: Partial<RegistryItem> = {}): RegistryItem => ({
    id: `agent:${overrides.name ?? "researcher"}`,
    type: "agent",
    name: "researcher",
    status: "diverged",
    statusLabel: "DIVERGED",
    icon: "!",
    local: true,
    remote: true,
    actions: ["push", "pull"],
    ...overrides,
  });

  it("loads a two-sided diff on demand without running a mutating registry action", async () => {
    const files = [{ path: "agents/researcher.md", oldText: "old\n", newText: "new\n" }];
    const { store, registryDiff } = diffFixture(async () => ({ files }));

    store.openDiff(agentItem());

    expect(store.diff).toMatchObject({ phase: "loading", target: { type: "agent", name: "researcher" } });
    await vi.waitFor(() => expect(store.diff?.phase).toBe("ready"));
    expect(registryDiff).toHaveBeenCalledWith("/project", { type: "agent", name: "researcher" });
    expect(store.diff).toMatchObject({ phase: "ready", files });
    expect(store.actionId).toBeNull();
  });

  it("does not open a diff for one-sided or synced resources", () => {
    const { store, registryDiff } = diffFixture();

    store.openDiff(agentItem({ status: "up-to-date" }));
    store.openDiff(agentItem({ status: "local-only", remote: false }));
    store.openDiff(agentItem({ name: "todo", type: "project" }));

    expect(store.diff).toBeUndefined();
    expect(registryDiff).not.toHaveBeenCalled();
  });

  it("surfaces read errors instead of an empty diff", async () => {
    const { store } = diffFixture(async () => {
      throw new Error("registry data unavailable");
    });

    store.openDiff(agentItem());
    await vi.waitFor(() => expect(store.diff?.phase).toBe("error"));

    expect(store.diff).toMatchObject({
      phase: "error",
      target: { name: "researcher" },
      error: "registry data unavailable",
    });
  });

  it("replaces the view when another resource diff is opened before the first resolves", async () => {
    let finishFirst!: (value: { files: unknown[] }) => void;
    const { store, registryDiff } = diffFixture((_cwd: string, target: any) => {
      const name = target.name;
      if (name === "researcher") {
        return new Promise((resolve) => {
          finishFirst = resolve;
        });
      }
      return Promise.resolve({ files: [{ path: "skills/pdf/SKILL.md", oldText: null, newText: "new\n" }] });
    });

    store.openDiff(agentItem());
    store.openDiff(agentItem({ name: "pdf", type: "skill", status: "local-changes" }));
    await vi.waitFor(() => expect(store.diff?.phase).toBe("ready"));
    finishFirst({ files: [{ path: "agents/researcher.md", oldText: "old\n", newText: "older\n" }] });
    await settle();

    expect(store.diff).toMatchObject({
      phase: "ready",
      target: { type: "skill", name: "pdf" },
    });
    expect(registryDiff).toHaveBeenCalledTimes(2);
  });

  it("ignores a late response after the diff is closed", async () => {
    let finish!: (value: { files: unknown[] }) => void;
    const { store } = diffFixture(() => new Promise((resolve) => {
      finish = resolve;
    }));

    store.openDiff(agentItem());
    store.closeDiff();
    finish({ files: [{ path: "agents/researcher.md", oldText: null, newText: "late\n" }] });
    await settle();

    expect(store.diff).toBeUndefined();
  });

  it("drops the diff on workspace reset and ignores its late response", async () => {
    let finish!: (value: { files: unknown[] }) => void;
    const { store, setWorkspace } = diffFixture(() => new Promise((resolve) => {
      finish = resolve;
    }));

    store.openDiff(agentItem());
    setWorkspace("/other");
    finish({ files: [{ path: "agents/researcher.md", oldText: null, newText: "late\n" }] });
    await settle();

    expect(store.diff).toBeUndefined();
  });
  it("opens a merge review for a diverged copy and runs the reviewed action only on confirm", async () => {
    const files = [{ path: "skills/demo/notes.md", oldText: "v1\n", newText: "v2\n" }];
    const registryDiff = vi.fn(async () => ({ files }));
    const snapshot = { configured: true, items: [], checkedAt: "now" };
    const registryAction = vi.fn(async () => snapshot);
    const client = { registryDiff, registryAction } as any;
    const store = createRegistryStore({
      client: () => client,
      operationRunning: () => false,
      workspace: () => "/project",
      sessionWorkspace: () => undefined,
      setErrorMessage: vi.fn(),
      loadProjectTasks: vi.fn(),
      loadProjectDocuments: vi.fn(),
      reportError: vi.fn(),
    });
    const diverged = agentItem({ id: "skill:demo", type: "skill", name: "demo", actions: ["merge", "mark-merged"] });

    store.openDiff(agentItem({ status: "local-changes", actions: ["push"] }), "merge");
    expect(store.diff).toBeUndefined();

    store.openDiff(diverged, "merge");
    await vi.waitFor(() => expect(store.diff?.phase).toBe("ready"));
    expect(registryDiff).toHaveBeenCalledWith("/project", { type: "skill", name: "demo", intent: "merge" });
    expect(registryAction).not.toHaveBeenCalled();

    store.confirmReview(true);
    expect(store.diff).toBeUndefined();
    await vi.waitFor(() => expect(registryAction).toHaveBeenCalledWith("/project", {
      action: "merge", type: "skill", name: "demo", writeConflictMarkers: true,
    }));
  });
});
