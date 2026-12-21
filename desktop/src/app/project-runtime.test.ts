// @vitest-environment client-runes
import { afterEach, expect, it, vi } from "vitest";
import { flushSync } from "svelte";
import { invoke } from "@tauri-apps/api/core";
// @ts-expect-error Svelte's client runtime has no public declarations.
import { proxy } from "svelte/internal/client";
import { createDesktopNotificationService } from "../lib/desktop-notifications";
import { createDesktopTrayAttention } from "../lib/desktop-tray-attention";
import { createWindowTabStorage } from "./session-tabs-state.svelte";
import { WindowRecentProjects } from "./project-workspace.svelte";
import { createProjectRuntime } from "./project-runtime.svelte";
import { createWindowProjectRuntimes } from "./window-project-runtimes.svelte";
import { WindowProjects } from "./window-projects.svelte";

// Node's public Svelte entry supplies SSR no-ops even for client-transformed modules.
vi.mock("svelte", async () => {
  const client = await vi.importActual<typeof import("svelte") & { flush: typeof flushSync }>("svelte/internal/client");
  return { flushSync: client.flush, tick: client.tick, untrack: client.untrack };
});

vi.mock("@tauri-apps/api/core", async (original) => ({
  ...await original<typeof import("@tauri-apps/api/core")>(), invoke: vi.fn(async () => null),
}));

function fixture() {
  vi.stubGlobal("localStorage", { setItem: vi.fn(), getItem: vi.fn() });
  const projects = new WindowProjects();
  const options = {
    projects, desktopShortcutPlatform: "mac", dragActive: () => false,
    workspaceController: { choose: vi.fn() },
    connection: proxy({ client: null, status: "starting", reconnect: vi.fn() }),
    tabStorage: createWindowTabStorage(), recent: new WindowRecentProjects(),
    trayAttention: createDesktopTrayAttention(),
    desktopNotifications: createDesktopNotificationService({ enabled: () => false }),
  } as unknown as Parameters<typeof createProjectRuntime>[1];
  const runtimes = createWindowProjectRuntimes(projects, (owner) => createProjectRuntime(owner, options));
  return { projects, runtimes, options };
}

vi.mock("@tauri-apps/api/window", () => ({ getCurrentWindow: () => ({ label: "main" }) }));
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.mocked(invoke).mockReset();
});

it("retains two real project roots through fast A → B → A without keeping hidden panes", () => {
  const { runtimes } = fixture();
  try {
    const a = runtimes.open("/A").runtime;
    flushSync();
    a.projectContext.ui.promptText = "draft A";
    a.projectContext.state.setSessionId("chat-a");
    a.sessionServices.tabs.show("chat-a");
    a.panes.transcriptContent = {} as HTMLDivElement;
    const b = runtimes.open("/B").runtime;
    expect(runtimes.active().runtime.panes.transcriptContent).toBeNull();
    b.projectContext.ui.promptText = "draft B";
    expect(runtimes.open("/A").runtime).toBe(a);
    flushSync();
    expect(runtimes.active().runtime.workspace).toBe("/A");
    expect(a.projectContext.ui.promptText).toBe("draft A");
    expect(a.sessionServices.tabs.locallyOpenedIds).toContain("chat-a");
    expect(b.projectContext.ui.promptText).toBe("draft B");
    expect(b.projectContext.state.sessionId).toBeNull();
    expect(runtimes.all()).toHaveLength(2);
    runtimes.dispose();
    expect(a.panes.transcriptContent).toBeNull();
    expect(a.workspace).toBe("");
    expect(b.workspace).toBe("");
    expect(runtimes.all()).toEqual([]);
  } finally { runtimes.dispose(); }
});

it("allows workspace.choose during a mutation for independent roots", async () => {
  const { runtimes, options } = fixture();
  try {
    runtimes.open("/A");
    const { runtime } = runtimes.active();
    runtime.projectContext.ui.operationRunning = true;
    flushSync();
    expect(runtime.blocked).toBe(true);
    await runtime.desktopCommands.execute("workspace.choose");
    expect(options.workspaceController.choose).toHaveBeenCalledTimes(1);
  } finally { runtimes.dispose(); }
});

function pendingRelease() {
  type Reply = { released: boolean; releasedSessionIds: string[] };
  let resolve!: (value: Reply) => void;
  const promise = new Promise<Reply>(done => { resolve = done; });
  return { promise, resolve };
}

function sleepFixture() {
  vi.useFakeTimers();
  const { projects, runtimes, options } = fixture();
  const releaseWorkspace = vi.fn(async (_cwd: string): Promise<{ released: boolean; releasedSessionIds: string[]; reason?: string }> =>
    ({ released: true, releasedSessionIds: ["A"] }));
  const client = { ...replacementClient(), releaseWorkspace };
  Object.assign(options.connection, { client, status: "ready" });
  vi.mocked(invoke).mockImplementation(async command => {
    if (command === "project_pi_storage") return { totalBytes: 0, cleanupBytes: 0, cleanupAvailable: false };
    return command === "package_terminal_activity" ? [] : null;
  });
  const a = runtimes.open("/A").runtime;
  const owner = projects.active!;
  const state = a.projectContext.state;
  state.setSessionId("A");
  a.sessionServices.runtime.markReady("A", []);
  a.projectContext.ui.promptText = "unsent draft";
  flushSync();
  const open = (path: string) => { runtimes.open(path); flushSync(); };
  open("/B");
  return { projects, runtimes, a, owner, client, state, open };
}

it("keeps the most recent idle project for one minute, then wakes once without replaying or losing its draft", async () => {
  const { projects, runtimes, owner, client, state, a, open } = sleepFixture();
  try {
    await vi.advanceTimersByTimeAsync(59_999);
    expect(client.releaseWorkspace).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(projects.isSuspended(owner)).toBe(true);
    expect(state.runtimeReady).toBe(false);
    await vi.advanceTimersByTimeAsync(180_000);
    expect(client.releaseWorkspace).toHaveBeenCalledOnce();
    open("/A");
    expect(a.presentationState.canUseSession).toBe(false);
    await vi.advanceTimersByTimeAsync(0);
    expect(client.loadSession).toHaveBeenCalledExactlyOnceWith("A", "/A");
    expect(client.sessionHistory).not.toHaveBeenCalled();
    expect(state.runtimeReady).toBe(true);
    expect(a.projectContext.ui.promptText).toBe("unsent draft");
  } finally { runtimes.dispose(); }
});

it("checks writes and live PTYs, including idle shells, before attempting release", async () => {
  const { runtimes, a, client, open } = sleepFixture();
  try {
    const done = await a.projectServices.documents.prepareFileMutation();
    open("/C");
    await vi.advanceTimersByTimeAsync(1);
    expect(client.releaseWorkspace).not.toHaveBeenCalled();
    vi.mocked(invoke).mockImplementation(async command => command === "package_terminal_activity" ? [{ busy: false }] : null);
    done();
    flushSync();
    await vi.advanceTimersByTimeAsync(1);
    expect(invoke).toHaveBeenCalledWith("package_terminal_activity", { workspace: "/A", windowLabel: "main" });
    expect(client.releaseWorkspace).not.toHaveBeenCalled();
  } finally { runtimes.dispose(); }
});

it("waits for partial retirement on fast return and never publishes stale sleep", async () => {
  const { projects, runtimes, owner, a, state, client, open } = sleepFixture();
  try {
    const pending = pendingRelease();
    client.releaseWorkspace.mockReturnValueOnce(pending.promise);
    open("/C");
    await vi.advanceTimersByTimeAsync(1);
    expect(client.releaseWorkspace).toHaveBeenCalledWith("/A", a.handlers);
    open("/A");
    expect(a.presentationState.canUseSession).toBe(false);
    expect(client.loadSession).not.toHaveBeenCalled();
    pending.resolve({ released: false, releasedSessionIds: ["A"] });
    await vi.advanceTimersByTimeAsync(1);
    expect(projects.isSuspended(owner)).toBe(false);
    expect(client.loadSession).toHaveBeenCalledExactlyOnceWith("A", "/A");
    expect(state.runtimeReady).toBe(true);
  } finally { runtimes.dispose(); }
});

it.each(["transport", "failed"])("reconciles an uncertain release once without a hidden retry loop (%s)", async mode => {
  const { runtimes, projects, owner, client, state, open } = sleepFixture();
  try {
    if (mode === "transport") client.releaseWorkspace.mockRejectedValue(new Error("lost reply"));
    else client.releaseWorkspace.mockResolvedValue({ released: false, releasedSessionIds: [], reason: "failed" });
    open("/C");
    await vi.advanceTimersByTimeAsync(50);
    expect(projects.isSuspended(owner)).toBe(false);
    expect(client.releaseWorkspace).toHaveBeenCalledOnce();
    expect(client.loadSession).toHaveBeenCalledExactlyOnceWith("A", "/A");
    expect(state.runtimeReady).toBe(true);
    expect(client.sessionHistory).not.toHaveBeenCalled();
  } finally { runtimes.dispose(); }
});

it("invalidates a pending PTY probe on return before requesting release", async () => {
  const { runtimes, projects, owner, client, open } = sleepFixture();
  try {
    let finish!: (value: unknown[]) => void;
    const pending = new Promise<unknown[]>(resolve => { finish = resolve; });
    vi.mocked(invoke).mockImplementation(async command => command === "package_terminal_activity" ? pending : null);
    open("/C");
    await vi.advanceTimersByTimeAsync(1);
    expect(invoke).toHaveBeenCalledWith("package_terminal_activity", { workspace: "/A", windowLabel: "main" });
    open("/A");
    finish([]);
    await vi.advanceTimersByTimeAsync(1);
    expect(client.releaseWorkspace.mock.calls.map(([path]) => path)).toEqual(["/B"]);
    expect(projects.isSuspended(owner)).toBe(false);
  } finally { runtimes.dispose(); }
});

it("ignores an old reply after project disposal", async () => {
  const { runtimes, projects, owner, client, open } = sleepFixture();
  const pending = pendingRelease();
  client.releaseWorkspace.mockReturnValueOnce(pending.promise);
  open("/C");
  await vi.advanceTimersByTimeAsync(1);
  expect(client.releaseWorkspace).toHaveBeenCalledOnce();
  runtimes.dispose();
  pending.resolve({ released: true, releasedSessionIds: ["A"] });
  await vi.advanceTimersByTimeAsync(1);
  expect(projects.isSuspended(owner)).toBe(false);
  expect(client.loadSession).not.toHaveBeenCalled();
});

function replacementClient() {
  const client = {
    listSessions: vi.fn(async (cwd: string) => ({ sessions: [{ sessionId: cwd.slice(1), cwd }] })),
    loadSession: vi.fn(async () => ({ configOptions: [] })),
    sessionHistory: vi.fn(async () => ({ updates: [], deferredToolCallIds: [] })),
    queueState: vi.fn(async (sessionId: string) => ({ sessionId, items: [] })),
    takeAutoMessage: vi.fn(), releaseProject: vi.fn(),
    autocompleteSettings: vi.fn(async () => ({ enabled: false })),
    runtimeStatus: vi.fn(async () => ({})),
  };
  vi.stubGlobal("requestAnimationFrame", vi.fn(() => 1));
  vi.stubGlobal("cancelAnimationFrame", vi.fn());
  return client;
}

it("restores unfinished startup on the new client without overriding a new draft or accepting a late listing", async () => {
  const { runtimes, options } = fixture();
  const client = replacementClient();
  const old = replacementClient();
  let resolve!: (value: { sessions: { sessionId: string; cwd: string }[] }) => void;
  old.listSessions.mockImplementationOnce(() => new Promise((done) => { resolve = done; }));
  try {
    options.tabStorage.setSessionTabIds(new Map([["/A", ["A"]], ["/B", ["B"]]]));
    const a = runtimes.open("/A").runtime;
    const b = runtimes.open("/B").runtime;
    Object.assign(options.connection, { client: old, status: "ready" });
    const listing = a.connect();
    expect(old.listSessions).toHaveBeenCalledOnce();
    b.projectContext.ui.promptText = "just typed";
    Object.assign(options.connection, { client: null, status: "starting" });
    a.disconnect();
    b.disconnect();
    Object.assign(options.connection, { client, status: "ready" });
    await Promise.all([a.connect(), b.connect()]);
    resolve({ sessions: [{ sessionId: "stale", cwd: "/A" }] });
    await listing;
    expect(a.projectContext.state.sessionId).toBe("A");
    expect(a.sessionServices.catalog.sessions.map(s => s.sessionId)).toEqual(["A"]);
    expect(client.loadSession).toHaveBeenCalledExactlyOnceWith("A", "/A");
    expect(b.projectContext.state.sessionId).toBeNull();
    expect(b.projectContext.ui.promptText).toBe("just typed");
    expect(client.takeAutoMessage).not.toHaveBeenCalled();
    expect(old.loadSession).not.toHaveBeenCalled();
  } finally { runtimes.dispose(); }
});

it("reconciles A and B on one replacement client without resending queued work or clearing unsent input", async () => {
  const { runtimes, options } = fixture();
  const client = replacementClient();
  try {
    for (const id of ["A", "B"]) {
      const { runtime } = runtimes.open("/" + id);
      runtime.projectContext.state.setSessionId(id);
      runtime.projectContext.state.setRuntimeReady(true);
      runtime.projectContext.ui.promptText = "draft " + id;
      runtime.projectContext.ui.promptAttachments = [{ id, name: id, kind: "file", mimeType: "text/plain" }];
    }
    flushSync();
    for (const { runtime } of runtimes.all()) {
      runtime.disconnect();
      runtime.setConnectionError("Connection lost");
      expect(runtime.errors.message).toMatch(/Connection lost/);
      if (runtime.workspace === "/B") runtime.errors.set("Save failed");
      expect(runtime.projectContext.state.runtimeReady).toBe(false);
    }
    Object.assign(options.connection, { client, status: "ready" });
    await Promise.all(runtimes.all().map(({ runtime }) => runtime.connect()));
    for (const { runtime } of runtimes.all()) {
      const id = runtime.workspace.slice(1);
      expect(runtime.errors.message).toBe(id === "B" ? "Save failed" : null);
      expect(runtime.projectContext.state.sessionId).toBe(id);
      expect(runtime.projectContext.ui.promptText).toBe("draft " + id);
      expect(runtime.projectContext.ui.promptAttachments[0]?.id).toBe(id);
      expect(runtime.projectContext.state.runtimeReady).toBe(true);
      expect(client.loadSession).toHaveBeenCalledWith(id, runtime.workspace);
      expect(client.queueState).toHaveBeenCalledWith(id);
    }
    expect(client.takeAutoMessage).not.toHaveBeenCalled();
    expect(runtimes.active().runtime.workspace).toBe("/B");
  } finally { runtimes.dispose(); }
});

it("closes an idle project, stopping only its terminals and sessions, then shows the neighbor", async () => {
  const { projects, runtimes, options } = fixture();
  const client = {
    ...replacementClient(),
    closeProject: vi.fn(async () => []),
    releaseWorkspace: vi.fn(async () => ({ released: true, releasedSessionIds: [] })),
  };
  Object.assign(options.connection, { client, status: "ready" });
  vi.mocked(invoke).mockImplementation(async command => command === "package_terminal_activity" ? [] : null);
  try {
    const a = runtimes.open("/A").runtime;
    const ownerA = projects.active!;
    const b = runtimes.open("/B").runtime;
    flushSync();
    expect(await b.close()).toBe(true);
    expect(invoke).toHaveBeenCalledWith("package_terminal_stop_workspace", { windowLabel: "main", workspace: "/B" });
    expect(invoke).not.toHaveBeenCalledWith("package_terminal_stop_workspace", expect.objectContaining({ workspace: "/A" }));
    expect(client.closeProject).toHaveBeenCalledExactlyOnceWith("/B", b.handlers);
    expect(runtimes.close(projects.active!)).toBe(true);
    flushSync();
    expect(projects.active).toBe(ownerA);
    expect(runtimes.active().runtime).toBe(a);
    expect(b.workspace).toBe("");
    expect(runtimes.all()).toEqual([a].map(() => runtimes.active()));
  } finally { runtimes.dispose(); }
});

it("keeps a project open when a session cannot be stopped", async () => {
  const { projects, runtimes, options } = fixture();
  const client = { ...replacementClient(), closeProject: vi.fn(async () => [new Error("busy")]), releaseWorkspace: vi.fn() };
  Object.assign(options.connection, { client, status: "ready" });
  vi.mocked(invoke).mockImplementation(async command => command === "package_terminal_activity" ? [] : null);
  try {
    const a = runtimes.open("/A").runtime;
    expect(await a.close()).toBe(false);
    expect(client.releaseWorkspace).not.toHaveBeenCalled();
    expect(projects.projects).toHaveLength(1);
    expect(a.errors.message).toMatch(/could not be stopped/);
    // A refused close releases its hold: the project stays usable.
    expect(a.presentationState.canUseSession).toBe(true);
  } finally { runtimes.dispose(); }
});
