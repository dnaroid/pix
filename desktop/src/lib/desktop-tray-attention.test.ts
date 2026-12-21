import { afterEach, describe, expect, it, vi } from "vitest";
import { clearMocks, mockIPC, mockWindows } from "@tauri-apps/api/mocks";
import {
  createDesktopTrayAttention,
  TRAY_ATTENTION_RETRY_MAX_MS,
  TRAY_ATTENTION_RETRY_MS,
  type TrayAttentionEntry,
} from "./desktop-tray-attention";

afterEach(() => {
  if (typeof window !== "undefined") clearMocks();
  vi.unstubAllGlobals();
});

type Publish = ReturnType<typeof publisher>;

function publisher() {
  return vi.fn(async (_entries: TrayAttentionEntry[]): Promise<void> => undefined);
}

/** Single-project view of published snapshots: [attention, sessionId, icon?]. */
function calls(publish: Publish) {
  return publish.mock.calls.map(([entries]) => {
    const entry = entries[0];
    if (!entry) return [false, null];
    return entry.icon === undefined ? [true, entry.sessionId] : [true, entry.sessionId, entry.icon];
  });
}

function harness() {
  const visible = new Set<string | null>();
  const publish = publisher();
  const tray = createDesktopTrayAttention({ publish });
  const attention = tray.project({ workspace: () => "/p", isSessionVisible: (id) => visible.has(id) });
  return { tray, attention, publish, visible };
}

async function settle() {
  await Promise.resolve();
  await Promise.resolve();
}

describe("desktop tray unseen attention", () => {
  it("keeps visible paused sessions in the tray until the last one resumes", async () => {
    const { attention, publish, visible } = harness();
    visible.add("a");
    attention.setPausedSessions(new Set(["a", "b"]));
    await settle();
    attention.acknowledgeVisible();
    attention.clearSession("a"); // Clearing an unseen event is not a resume.
    await settle();
    expect(calls(publish)).toEqual([[true, "a"]]);
    attention.setPausedSessions(new Set(["b"]));
    await settle();
    attention.setPausedSessions(new Set());
    await settle();
    expect(calls(publish)).toEqual([[true, "a"], [true, "b"], [false, null]]);
  });

  it("keeps unseen entries ahead of pauses, including project-level attention", async () => {
    const { attention, publish, visible } = harness();
    attention.mark(null);
    attention.setPausedSessions(new Set(["a"]));
    await settle();
    expect(calls(publish)).toEqual([[true, null]]);
    visible.add(null);
    attention.acknowledgeVisible();
    await settle();
    attention.reset();
    await settle();
    expect(calls(publish)).toEqual([[true, null], [true, "a"], [false, null]]);
  });

  it("retains background tabs and acknowledges only visible conversations", async () => {
    const { attention, publish, visible } = harness();
    visible.add("current");
    attention.mark("current");
    expect(publish).not.toHaveBeenCalled();
    attention.mark("other");
    attention.mark("third");
    await settle();
    expect(calls(publish)).toEqual([[true, "other"]]);
    visible.add("other");
    attention.acknowledgeVisible();
    await settle();
    expect(calls(publish)).toEqual([[true, "other"], [true, "third"]]);
    visible.add("third");
    attention.acknowledgeVisible();
    await settle();
    expect(calls(publish)).toEqual([[true, "other"], [true, "third"], [false, null]]);
  });

  it("clears only the requested session and resets project-level questions", async () => {
    const { attention, publish } = harness();
    attention.mark("a");
    attention.mark(null);
    await settle();
    attention.clearSession("a");
    await settle();
    expect(calls(publish)).toEqual([[true, "a"], [true, null]]);
    attention.reset();
    await settle();
    expect(calls(publish)).toEqual([[true, "a"], [true, null], [false, null]]);
  });

  it("serializes transport so a late true is followed by the latest false", async () => {
    const { attention, publish, visible } = harness();
    let release!: () => void;
    publish.mockImplementationOnce(() => new Promise<void>((resolve) => { release = resolve; }));
    attention.mark("a");
    visible.add("a");
    attention.acknowledgeVisible();
    expect(calls(publish)).toEqual([[true, "a"]]);
    release();
    await settle();
    expect(calls(publish)).toEqual([[true, "a"], [false, null]]);
  });

  it("coalesces rapid changes without publishing a stale intermediate snapshot", async () => {
    const { attention, publish, visible } = harness();
    let release!: () => void;
    publish.mockImplementationOnce(() => new Promise<void>((resolve) => { release = resolve; }));
    attention.mark("a");
    visible.add("a");
    attention.acknowledgeVisible();
    attention.mark("b");
    release();
    await settle();
    expect(calls(publish)).toEqual([[true, "a"], [true, "b"]]);
    attention.dispose();
    await settle();
    expect(calls(publish)).toEqual([[true, "a"], [true, "b"], [false, null]]);
  });

  it("retries failures on subsequent updates without blocking or polling", async () => {
    const { attention, publish } = harness();
    publish.mockRejectedValueOnce(new Error("host unavailable"));
    attention.mark("a");
    await settle();
    attention.acknowledgeVisible();
    await settle();
    expect(calls(publish)).toEqual([[true, "a"], [true, "a"]]);
    attention.clearSession("a");
    await settle();
    expect(calls(publish)).toEqual([[true, "a"], [true, "a"], [false, null]]);
  });

  it("keeps each project's marks in one window snapshot and acknowledges only the visible one", async () => {
    const publish = publisher();
    const tray = createDesktopTrayAttention({ publish });
    let shown = "/a";
    const scope = (path: string) => tray.project({ workspace: () => path, isSessionVisible: () => shown === path });
    const a = scope("/a");
    const b = scope("/b");
    shown = "";
    a.mark("question-a");
    b.mark("question-b");
    await settle();
    expect(publish.mock.calls.at(-1)?.[0]).toEqual([
      { workspace: "/a", sessionId: "question-a" },
      { workspace: "/b", sessionId: "question-b" },
    ]);
    // Focus while A is shown clears only A; B keeps its mark.
    shown = "/a";
    tray.acknowledgeVisible();
    await settle();
    expect(publish.mock.calls.at(-1)?.[0]).toEqual([{ workspace: "/b", sessionId: "question-b" }]);
    // Closing B removes it without touching other projects.
    b.dispose();
    await settle();
    expect(publish.mock.calls.at(-1)?.[0]).toEqual([]);
    b.mark("late");
    await settle();
    expect(publish.mock.calls.at(-1)?.[0]).toEqual([]);
  });

  it("publishes the initial empty snapshot and cleans up focus/visibility listeners", async () => {
    const { tray, attention, publish, visible } = harness();
    const windowTarget = new EventTarget();
    const documentTarget = new EventTarget();
    vi.stubGlobal("window", windowTarget);
    vi.stubGlobal("document", documentTarget);
    const removeWindow = vi.spyOn(windowTarget, "removeEventListener");
    const removeDocument = vi.spyOn(documentTarget, "removeEventListener");
    const stop = tray.start();
    await settle();
    expect(calls(publish)).toEqual([[false, null]]);
    attention.mark("a");
    await settle();
    visible.add("a");
    windowTarget.dispatchEvent(new Event("focus"));
    await settle();
    expect(calls(publish)).toEqual([[false, null], [true, "a"], [false, null]]);
    attention.mark("b");
    await settle();
    visible.add("b");
    documentTarget.dispatchEvent(new Event("visibilitychange"));
    await settle();
    expect(calls(publish)).toEqual([[false, null], [true, "a"], [false, null], [true, "b"], [false, null]]);
    stop();
    stop();
    expect(removeWindow).toHaveBeenCalledWith("focus", expect.any(Function));
    expect(removeDocument).toHaveBeenCalledWith("visibilitychange", expect.any(Function));
    const count = publish.mock.calls.length;
    attention.mark("c");
    tray.start()();
    attention.reset();
    await settle();
    expect(publish).toHaveBeenCalledTimes(count);
  });

  it("clears a late in-flight update during teardown and ignores later events", async () => {
    const { attention, publish } = harness();
    let release!: () => void;
    publish.mockImplementationOnce(() => new Promise<void>((resolve) => { release = resolve; }));
    attention.mark("a");
    attention.dispose();
    attention.mark("b");
    release();
    await settle();
    expect(calls(publish)).toEqual([[true, "a"], [false, null]]);
  });

  it("retries a failed publish with backoff and logs once per failure streak", async () => {
    vi.useFakeTimers();
    try {
      const publish = publisher();
      const reportWarning = vi.fn();
      const tray = createDesktopTrayAttention({ publish, reportWarning });
      const attention = tray.project({ workspace: () => "/p", isSessionVisible: () => false });
      publish.mockRejectedValueOnce(new Error("ipc down")).mockRejectedValueOnce(new Error("ipc down"));
      attention.mark("a");
      await settle();
      expect(publish).toHaveBeenCalledTimes(1);
      expect(vi.getTimerCount()).toBe(1);
      await vi.advanceTimersByTimeAsync(TRAY_ATTENTION_RETRY_MS);
      expect(publish).toHaveBeenCalledTimes(2);
      expect(reportWarning).toHaveBeenCalledOnce();
      expect(reportWarning).toHaveBeenCalledWith("tray:publish", expect.any(Error));
      await vi.advanceTimersByTimeAsync(TRAY_ATTENTION_RETRY_MS * 2);
      expect(calls(publish)).toEqual([[true, "a"], [true, "a"], [true, "a"]]);
      expect(vi.getTimerCount()).toBe(0);
      publish.mockRejectedValueOnce(new Error("again"));
      attention.clearSession("a");
      await settle();
      expect(reportWarning).toHaveBeenCalledTimes(2); // new streak after success
      tray.dispose();
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it("does not retry after teardown", async () => {
    vi.useFakeTimers();
    try {
      const publish = vi.fn(async (_entries: TrayAttentionEntry[]): Promise<void> => { throw new Error("down"); });
      const tray = createDesktopTrayAttention({ publish });
      tray.project({ workspace: () => "/p", isSessionVisible: () => false }).mark("a");
      tray.dispose();
      await vi.advanceTimersByTimeAsync(TRAY_ATTENTION_RETRY_MAX_MS * 2);
      expect(publish).toHaveBeenCalledTimes(1);
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it("attaches the project badge only to active attention and republishes on badge changes", async () => {
    const publish = publisher();
    let badge = "badge-1";
    const projectBadge = vi.fn(async () => badge);
    const attention = createDesktopTrayAttention({ publish })
      .project({ workspace: () => "/p", isSessionVisible: () => false, projectBadge });
    attention.projectBadgeChanged();
    await settle();
    expect(publish).not.toHaveBeenCalled();
    attention.mark("a");
    await settle(); await settle();
    expect(calls(publish)).toEqual([[true, "a", "badge-1"]]);
    badge = "badge-2";
    attention.projectBadgeChanged();
    await settle(); await settle();
    expect(calls(publish)).toEqual([[true, "a", "badge-1"], [true, "a", "badge-2"]]);
    attention.reset();
    await settle(); await settle();
    expect(calls(publish).at(-1)).toEqual([false, null]);
    expect(projectBadge).toHaveBeenCalledTimes(2);
  });

  it("publishes attention without a badge when rendering fails", async () => {
    const publish = publisher();
    const reportWarning = vi.fn();
    const attention = createDesktopTrayAttention({ publish, reportWarning }).project({
      workspace: () => "/p", isSessionVisible: () => false,
      projectBadge: async () => { throw new Error("canvas"); },
    });
    attention.mark("a");
    await settle(); await settle();
    expect(calls(publish)).toEqual([[true, "a"]]);
    expect(reportWarning).toHaveBeenCalledWith("tray:project-badge", expect.any(Error));
  });

  it("publishes the window snapshot to the window-owned command without notification permission", async () => {
    vi.stubGlobal("window", { crypto: globalThis.crypto, isTauri: true });
    vi.stubGlobal("isTauri", true);
    const host = vi.fn((_command: string, _args: unknown) => undefined);
    mockIPC((command, args) => host(command, args));
    const tray = createDesktopTrayAttention();
    tray.project({ workspace: () => "/p", isSessionVisible: () => false }).mark("session-a");
    await settle();
    expect(host).toHaveBeenCalledWith("desktop_set_tray_attention", {
      entries: [{ workspace: "/p", sessionId: "session-a" }],
    });
    tray.dispose();
    await settle();
    expect(host).toHaveBeenCalledWith("desktop_set_tray_attention", { entries: [] });
  });

  it("drops a badge rendered for an obsolete project identity", async () => {
    const publish = publisher();
    let release!: (icon: string) => void;
    const projectBadge = vi.fn(async () => "current")
      .mockImplementationOnce(() => new Promise<string>((resolve) => { release = resolve; }));
    const attention = createDesktopTrayAttention({ publish })
      .project({ workspace: () => "/p", isSessionVisible: () => false, projectBadge });
    attention.mark("a");
    attention.projectBadgeChanged();
    release("obsolete");
    await settle(); await settle();
    expect(calls(publish)).toEqual([[true, "a", "current"]]);
  });

  it("routes project icon clicks only to a marked source in the owning webview", async () => {
    const target = Object.assign(new EventTarget(), { crypto: globalThis.crypto });
    vi.stubGlobal("window", target);
    vi.stubGlobal("document", new EventTarget());
    vi.stubGlobal("isTauri", true);
    const host = vi.fn((command: string, _args: unknown) => command === "plugin:event|listen" ? 42 : undefined);
    mockIPC((command, args) => host(command, args));
    mockWindows("project-test");
    const activate = vi.fn();
    const tray = createDesktopTrayAttention({ activate });
    const attention = tray.project({ workspace: () => "/p", isSessionVisible: () => false });
    const stop = tray.start();
    try {
      attention.mark("first");
      attention.mark("second");
      await settle();
      const listen = host.mock.calls.find(([command]) => command === "plugin:event|listen")?.[1] as { handler: number };
      expect(listen).toEqual({
        event: "desktop-tray-activated",
        target: { kind: "WebviewWindow", label: "project-test" },
        handler: expect.any(Number),
      });
      const { __TAURI_INTERNALS__: internals } = target as unknown as {
        __TAURI_INTERNALS__: { runCallback: (id: number, event: unknown) => void };
      };
      const click = (sessionId: string, workspace = "/p") => internals.runCallback(listen.handler, {
        event: "desktop-tray-activated", id: 42, payload: { workspace, sessionId },
      });
      click("first");
      attention.clearSession("first");
      click("first"); // A click already queued before native learned of the clear.
      click("second", "/closed"); // Another project of the window: not this mark.
      click("second");
      attention.clearSession("second");
      attention.setPausedSessions(new Set(["paused"]));
      await settle();
      click("paused");
      attention.setPausedSessions(new Set());
      click("paused"); // The session resumed before a queued click was handled.
      expect(activate.mock.calls).toEqual([["/p", "first"], ["/p", "second"], ["/p", "paused"]]);
    } finally {
      stop();
    }
    await vi.waitFor(() => expect(host).toHaveBeenCalledWith("plugin:event|unlisten", {
      event: "desktop-tray-activated", eventId: 42,
    }));
  });
});
