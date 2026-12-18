import { afterEach, describe, expect, it, vi } from "vitest";
import type { AcpClient } from "../lib/acp-client";
import { REGISTRY_STATE_CHANNEL } from "../lib/registry";
import { createRegistryStore } from "./registry.svelte";

afterEach(() => vi.useRealTimers());

describe("registry background project sync", () => {
  it("does not reload the next workspace after a stale pull finishes", async () => {
    let finishPull!: () => void;
    const registryAction = vi.fn(() => new Promise<any>((resolve) => {
      finishPull = () => resolve({ version: 1, configured: true, branch: "main", items: [], checkedAt: "now" });
    }));
    const client = { registryAction } as unknown as AcpClient;
    let workspace = "/one";
    const loadWorkspaceSettings = vi.fn();
    const loadProjectTasks = vi.fn();
    const loadProjectDocuments = vi.fn();
    const store = createRegistryStore({
      client: () => client,
      operationRunning: () => false,
      workspace: () => workspace,
      sessionWorkspace: () => workspace,
      setErrorMessage: vi.fn(),
      loadWorkspaceSettings,
      loadProjectTasks,
      loadProjectDocuments,
      reportError: vi.fn(),
    });

    const pending = store.runAction({ action: "pull-project", scope: "project" }, "pull-old");
    workspace = "/two";
    store.reset();
    finishPull();
    await pending;

    expect(loadWorkspaceSettings).not.toHaveBeenCalled();
    expect(loadProjectTasks).not.toHaveBeenCalled();
    expect(loadProjectDocuments).not.toHaveBeenCalled();
  });

  it("keeps Registry update busy state local to the Registry store", async () => {
    let finishUpdate!: () => void;
    const registryAction = vi.fn(() => new Promise<any>((resolve) => {
      finishUpdate = () => resolve({
        version: 1,
        configured: true,
        branch: "main",
        items: [],
        checkedAt: "now",
      });
    }));
    const client = { registryAction } as unknown as AcpClient;
    const store = createRegistryStore({
      client: () => client,
      operationRunning: () => false,
      workspace: () => "/project",
      sessionWorkspace: () => "/project",
      setErrorMessage: vi.fn(),
      loadProjectTasks: vi.fn(),
      loadProjectDocuments: vi.fn(),
      reportError: vi.fn(),
    });

    const pending = store.runAction(
      { action: "update", type: "skill", name: "pdf" },
      "skill:pdf:update",
    );

    expect(store.actionId).toBe("skill:pdf:update");
    expect(registryAction).toHaveBeenCalledWith("/project", {
      action: "update",
      type: "skill",
      name: "pdf",
    });

    finishUpdate();
    await pending;

    expect(store.actionId).toBeNull();
  });

  it("pushes a debounced project artifact without taking the foreground operation lock", async () => {
    vi.useFakeTimers();
    const registryAction = vi.fn(async () => ({
      version: 1 as const,
      configured: true,
      branch: "main",
      items: [],
      checkedAt: "now",
    }));
    const client = { registryAction } as unknown as AcpClient;
    const store = createRegistryStore({
      client: () => client,
      operationRunning: () => false,
      workspace: () => "/project",
      sessionWorkspace: () => "/project",
      setErrorMessage: vi.fn(),
      loadProjectTasks: vi.fn(),
      loadProjectDocuments: vi.fn(),
      reportError: vi.fn(),
    });
    store.handleSessionState({
      sessionId: "session-1",
      channel: REGISTRY_STATE_CHANNEL,
      data: {
        version: 1,
        configured: true,
        branch: "main",
        checkedAt: "2026-09-13T12:00:00Z",
        items: [],
      },
    });

    store.scheduleProjectSync("tasks");
    expect(store.backgroundSyncState.phase).toBe("pending");
    await vi.advanceTimersByTimeAsync(900);

    expect(registryAction).toHaveBeenCalledWith("/project", {
      action: "sync-project",
      scope: "tasks",
    });
    expect(store.backgroundSyncState.phase).toBe("idle");
  });

  it("reloads project documents when an external plans change is observed", () => {
    vi.useFakeTimers();
    const loadProjectTasks = vi.fn();
    const loadProjectDocuments = vi.fn();
    const store = createRegistryStore({
      client: () => null,
      operationRunning: () => false,
      workspace: () => "/project",
      sessionWorkspace: () => "/project",
      setErrorMessage: vi.fn(),
      loadProjectTasks,
      loadProjectDocuments,
      reportError: vi.fn(),
    });

    store.observeProjectChange("plans");

    expect(loadProjectDocuments).toHaveBeenCalledOnce();
    expect(loadProjectDocuments).toHaveBeenCalledWith("/project");
    expect(loadProjectTasks).not.toHaveBeenCalled();
    expect(store.backgroundSyncState).toMatchObject({
      phase: "pending",
      dirtyScopes: ["plans"],
    });
    store.reset();
  });

  it("re-observes unchanged dirty content without reloading local state", () => {
    vi.useFakeTimers();
    const loadProjectDocuments = vi.fn();
    const store = createRegistryStore({
      client: () => null,
      operationRunning: () => false,
      workspace: () => "/project",
      sessionWorkspace: () => "/project",
      setErrorMessage: vi.fn(),
      loadProjectTasks: vi.fn(),
      loadProjectDocuments,
      reportError: vi.fn(),
    });

    store.observeProjectChange("plans", false);

    expect(loadProjectDocuments).not.toHaveBeenCalled();
    expect(store.backgroundSyncState).toMatchObject({ phase: "pending", dirtyScopes: ["plans"] });
    store.reset();
  });

  it("reloads externally changed plans even while another registry sync is pending", () => {
    vi.useFakeTimers();
    const loadProjectDocuments = vi.fn();
    const store = createRegistryStore({
      client: () => null,
      operationRunning: () => false,
      workspace: () => "/project",
      sessionWorkspace: () => "/project",
      setErrorMessage: vi.fn(),
      loadProjectTasks: vi.fn(),
      loadProjectDocuments,
      reportError: vi.fn(),
    });
    store.scheduleProjectSync("tasks");

    store.observeProjectChange("plans");

    expect(loadProjectDocuments).toHaveBeenCalledWith("/project");
    expect(store.backgroundSyncState).toMatchObject({
      phase: "pending",
      dirtyScopes: ["tasks", "plans"],
    });
    store.reset();
  });
});

function syncFixture(registryAction: ReturnType<typeof vi.fn>) {
  const client = { registryAction } as unknown as AcpClient;
  let workspace = "/project";
  const reportError = vi.fn();
  const store = createRegistryStore({
    client: () => client,
    operationRunning: () => false,
    workspace: () => workspace,
    sessionWorkspace: () => workspace,
    setErrorMessage: vi.fn(),
    loadWorkspaceSettings: vi.fn(),
    loadProjectTasks: vi.fn(),
    loadProjectDocuments: vi.fn(),
    reportError,
  });
  const snapshot = { version: 1, configured: true, branch: "main", checkedAt: "now", items: [] };
  const publish = (data: unknown = snapshot) => store.handleSessionState({
    sessionId: "session", channel: REGISTRY_STATE_CHANNEL, data,
  });
  publish();
  return { store, snapshot, publish, reportError, switchWorkspace: () => { workspace = "/next"; store.reset(); publish(); } };
}

it("requests a migration dry run without replacing the current catalog", async () => {
  const action = vi.fn(async () => ({ migration: "Preview", branch: "other", items: [] }));
  const f = syncFixture(action);
  await f.store.runAction({ action: "migration-preview", projects: [] }, "migration-preview");
  expect(action).toHaveBeenCalledWith("/project", { action: "migration-preview", projects: ["/project"] });
  expect(f.store.snapshot).toMatchObject({ migration: "Preview", branch: "main" });
  f.switchWorkspace();
  expect(f.store.snapshot?.migration).toBeUndefined();
  f.store.reset();
});

it("keeps the last preview through sync, session updates and catalog refresh, but not a library change", async () => {
  vi.useFakeTimers();
  const action = vi.fn().mockResolvedValueOnce({ migration: "Preview" });
  const f = syncFixture(action);
  await f.store.runAction({ action: "migration-preview", projects: [] }, "migration-preview");
  action.mockResolvedValueOnce({ ...f.snapshot, checkedAt: "synced" });
  f.store.scheduleProjectSync("tasks");
  await vi.advanceTimersByTimeAsync(900);
  expect(f.store.snapshot).toMatchObject({ checkedAt: "synced", migration: "Preview" });
  f.publish({ ...f.snapshot, checkedAt: "session" });
  expect(f.store.snapshot).toMatchObject({ checkedAt: "session", migration: "Preview" });
  action.mockResolvedValueOnce({ ...f.snapshot, checkedAt: "refreshed" });
  await f.store.runAction({ action: "refresh" }, "refresh");
  expect(f.store.snapshot).toMatchObject({ checkedAt: "refreshed", migration: "Preview" });
  f.publish({ ...f.snapshot, branch: "other" });
  expect(f.store.snapshot?.migration).toBeUndefined();
  f.store.reset();
});

describe("manual bulk project resource sync", () => {
  it.each(["error", "projectIssue"])("serializes one workspace RPC and reports snapshot %s", async (field) => {
    let finish!: (value: unknown) => void;
    const registryAction = vi.fn(() => new Promise((resolve) => { finish = resolve; }));
    const f = syncFixture(registryAction);
    const pending = f.store.runAction({ action: "push-project-resources" }, "push-project-resources");
    expect(f.store.actionId).toBe("push-project-resources");
    await f.store.runAction({ action: "push-project-resources" }, "duplicate");
    expect(registryAction).toHaveBeenCalledExactlyOnceWith("/project", { action: "push-project-resources" });
    finish({ ...f.snapshot, [field]: "push failed" });
    await pending;
    expect(f.reportError).toHaveBeenCalledWith(new Error("push failed"));
    expect(f.store.actionId).toBeNull();
    f.store.reset();
  });

  it("drops late batch results when switching projects", async () => {
    let finish!: (value: unknown) => void;
    const f = syncFixture(vi.fn(() => new Promise(resolve => { finish = resolve; })));
    const pending = f.store.runAction({ action: "batch", generation: "old", items: [
      { type: "skill", name: "demo", action: "link", scope: "global" },
    ] }, "batch");
    f.switchWorkspace();
    finish({ ...f.snapshot, batch: [{ id: "skill:demo" }] });
    await pending;
    expect(f.store.snapshot?.batch).toBeUndefined();
    expect(f.store.actionId).toBeNull();
    f.store.reset();
  });

  it("coalesces older library events and drops late offline snapshots", async () => {
    const call = vi.fn().mockResolvedValue({ version: 1, configured: true, branch: "main", items: [], checkedAt: "changed" });
    const f = syncFixture(call);
    f.store.libraryChanged(2, false);
    await Promise.resolve();
    f.store.libraryChanged(1, true);
    expect(call).toHaveBeenCalledExactlyOnceWith("/project", { action: "snapshot" });
    f.store.libraryChanged(3, true);
    f.switchWorkspace();
    await Promise.resolve();
    expect(f.store.snapshot?.checkedAt).toBe("now");
    f.store.reset();
  });

  it("discards late history and preview after switching projects", async () => {
    let finish!: (value: unknown) => void;
    const f = syncFixture(vi.fn(() => new Promise(resolve => { finish = resolve; })));
    const pending = f.store.runAction({ action: "history", type: "skill", name: "demo" }, "skill:demo:history");
    f.switchWorkspace();
    finish({ ...f.snapshot, history: { id: "skill:demo", preview: { diff: "old project" } } });
    await pending;
    expect(f.store.snapshot?.history).toBeUndefined();
    expect(f.store.actionId).toBeNull();
    f.store.reset();
  });

  it("discards a bulk sync completion after switching projects", async () => {
    let finish!: (value: unknown) => void;
    const registryAction = vi.fn(() => new Promise((resolve) => { finish = resolve; }));
    const f = syncFixture(registryAction);
    const pending = f.store.runAction({ action: "push-project-resources" }, "push-project-resources");
    f.switchWorkspace();
    finish({ ...f.snapshot, error: "old project failed" });
    await pending;
    expect(f.store.snapshot?.error).toBeUndefined();
    expect(f.reportError).not.toHaveBeenCalled();
    expect(f.store.actionId).toBeNull();
    f.store.reset();
  });

  it("queues manual sync behind automatic project sync", async () => {
    vi.useFakeTimers();
    let finish!: (value: unknown) => void;
    const registryAction = vi.fn().mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }))
      .mockImplementation(async () => f.snapshot);
    const f = syncFixture(registryAction);
    f.store.scheduleProjectSync("tasks");
    await vi.advanceTimersByTimeAsync(900);
    expect(f.store.backgroundSyncState.phase).toBe("syncing");
    expect(f.store.actionId).toBeNull();
    expect(f.store.activity).toContain("background");
    const pending = f.store.runAction({ action: "push-project-resources" }, "push-project-resources");
    expect(f.store.actionId).toBe("push-project-resources");
    expect(f.store.activity).toContain("queued");
    expect(registryAction).toHaveBeenCalledTimes(1);
    finish(f.snapshot);
    await pending;
    expect(registryAction).toHaveBeenLastCalledWith("/project", { action: "push-project-resources" });
    expect(f.store.actionId).toBeNull();
    expect(f.store.activity).toBeNull();
    f.store.reset();
  });
});

describe("automatic project sync recovery", () => {
  it("syncs dirty workspace state but never publishes Local-only skills on snapshot ingestion", async () => {
    vi.useFakeTimers();
    const registryAction = vi.fn(async () => fixture.snapshot);
    const fixture = syncFixture(registryAction);
    const item = { id: "project:workspace", type: "project", artifact: "workspace", name: "workspace.jsonc",
      status: "local-changes", statusLabel: "LOCAL CHANGES", icon: "!", local: true, remote: true, actions: ["push", "pull"] };
    fixture.publish({ ...fixture.snapshot, items: [item,
      { ...item, id: "skill:draft", type: "skill", artifact: undefined, name: "draft", status: "local-only" },
      { ...item, id: "project:workspace", artifact: "workspace", status: "diverged" }] });
    await vi.advanceTimersByTimeAsync(899);
    expect(registryAction).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(registryAction).toHaveBeenCalledExactlyOnceWith("/project", { action: "sync-project", scope: "workspace" });
    fixture.store.reset();
  });

  it("retains snapshot errors and dirty scopes instead of reporting successful sync or poll retrying", async () => {
    vi.useFakeTimers();
    const registryAction = vi.fn(async () => ({ ...fixture.snapshot, error: "remote changed" }));
    const fixture = syncFixture(registryAction);
    fixture.store.scheduleProjectSync("tasks");
    await vi.advanceTimersByTimeAsync(900);
    expect(fixture.store.backgroundSyncState).toMatchObject({ phase: "error", error: "remote changed", dirtyScopes: ["tasks"] });
    fixture.store.observeProjectChange("plans");
    fixture.publish();
    await vi.advanceTimersByTimeAsync(3000);
    expect(registryAction).toHaveBeenCalledTimes(1);
    expect(fixture.store.backgroundSyncState.dirtyScopes).toEqual(["tasks", "plans"]);
    fixture.store.reset();
  });

  it("keeps an external workspace change observed during an in-flight tasks sync", async () => {
    vi.useFakeTimers();
    let finish!: (value: unknown) => void;
    const registryAction = vi.fn().mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }))
      .mockImplementation(async () => fixture.snapshot);
    const fixture = syncFixture(registryAction);
    fixture.store.scheduleProjectSync("tasks");
    await vi.advanceTimersByTimeAsync(900);
    fixture.store.observeProjectChange("workspace");
    finish(fixture.snapshot);
    await vi.advanceTimersByTimeAsync(900);
    expect(registryAction.mock.calls).toEqual([
      ["/project", { action: "sync-project", scope: "tasks" }],
      ["/project", { action: "sync-project", scope: "workspace" }],
    ]);
    fixture.store.reset();
  });

  it("ignores an old workspace's error completion after reset", async () => {
    vi.useFakeTimers();
    let finish!: (value: unknown) => void;
    const registryAction = vi.fn().mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }))
      .mockImplementation(async () => fixture.snapshot);
    const fixture = syncFixture(registryAction);
    fixture.store.scheduleProjectSync("tasks");
    await vi.advanceTimersByTimeAsync(900);
    fixture.switchWorkspace();
    fixture.store.scheduleProjectSync("workspace");
    finish({ ...fixture.snapshot, error: "old error" });
    await vi.advanceTimersByTimeAsync(900);
    expect(fixture.store.snapshot?.error).toBeUndefined();
    expect(fixture.store.backgroundSyncState.phase).toBe("idle");
    expect(registryAction.mock.calls[1]).toEqual(["/next", { action: "sync-project", scope: "workspace" }]);
    fixture.store.reset();
  });

  it("does not auto-push a project-scope skill with local changes", async () => {
    vi.useFakeTimers();
    const registryAction = vi.fn(async () => fixture.snapshot);
    const fixture = syncFixture(registryAction);
    const item = {
      id: "skill:pdf", type: "skill", name: "pdf", status: "local-changes", statusLabel: "LOCAL CHANGES",
      icon: "!", local: true, remote: true, publicationScope: "project", actions: ["push"],
    };
    fixture.publish({ ...fixture.snapshot, items: [item] });
    await vi.advanceTimersByTimeAsync(3000);
    expect(registryAction).not.toHaveBeenCalled();
    fixture.store.reset();
  });

  it("propagates clean updates found by refresh to the open and known projects", async () => {
    const item = {
      id: "skill:pdf", type: "skill", name: "pdf", status: "update-available", statusLabel: "UPDATE",
      icon: "↓", local: true, remote: true, publicationScope: "global", actions: ["update"],
    };
    const withUpdate = { version: 1, configured: true, branch: "main", items: [item], checkedAt: "now" };
    const current = { ...withUpdate, items: [{ ...item, status: "up-to-date" }] };
    const registryAction = vi.fn()
      .mockResolvedValueOnce(withUpdate)
      .mockResolvedValue(current);
    const registryPropagate = vi.fn(async () => ({
      updated: [{ project: "/project", type: "skill", name: "pdf" }], conflicts: [], failures: [], unavailable: [],
    }));
    const client = { registryAction, registryPropagate } as unknown as AcpClient;
    const store = createRegistryStore({
      client: () => client,
      operationRunning: () => false,
      workspace: () => "/project",
      sessionWorkspace: () => "/project",
      setErrorMessage: vi.fn(),
      loadProjectTasks: vi.fn(),
      loadProjectDocuments: vi.fn(),
      reportError: vi.fn(),
      knownProjects: () => ["/other", "/project"],
    });

    await store.runAction({ action: "refresh" }, "refresh", { background: true });

    await vi.waitFor(() => expect(registryPropagate).toHaveBeenCalledExactlyOnceWith({
      cwd: "/project", projects: ["/project", "/other"], resources: [{ type: "skill", name: "pdf" }],
    }));
    // The open project changed on disk: its catalog is re-read, and the fresh
    // snapshot has nothing clean left, so propagation does not loop.
    await vi.waitFor(() => expect(registryAction).toHaveBeenCalledTimes(2));
    expect(store.snapshot?.items[0]?.status).toBe("up-to-date");
    expect(registryPropagate).toHaveBeenCalledOnce();
    store.reset();
  });

  it("does not auto-push a global-scope skill with local changes", async () => {
    vi.useFakeTimers();
    const registryAction = vi.fn(async () => fixture.snapshot);
    const fixture = syncFixture(registryAction);
    const item = {
      id: "skill:pdf", type: "skill", name: "pdf", status: "local-changes", statusLabel: "LOCAL CHANGES",
      icon: "!", local: true, remote: true, publicationScope: "global", actions: ["push"],
    };
    fixture.publish({ ...fixture.snapshot, items: [item] });
    await vi.advanceTimersByTimeAsync(3000);
    expect(registryAction).not.toHaveBeenCalled();
    fixture.store.reset();
  });
});
