import { afterEach, describe, expect, it, vi } from "vitest";
import { clearMocks, mockIPC, mockWindows } from "@tauri-apps/api/mocks";
import { createDesktopTrayAttention, TRAY_ATTENTION_RETRY_MAX_MS, TRAY_ATTENTION_RETRY_MS } from "./desktop-tray-attention";

afterEach(() => {
  if (typeof window !== "undefined") clearMocks();
  vi.unstubAllGlobals();
});

function harness() {
  const visible = new Set<string | null>();
  const publish = vi.fn(async (_attention: boolean, _sessionId: string | null): Promise<void> => undefined);
  const attention = createDesktopTrayAttention({ isSessionVisible: (id) => visible.has(id), publish });
  return { attention, publish, visible };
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
    expect(publish.mock.calls).toEqual([[true, "a"]]);
    attention.setPausedSessions(new Set(["b"]));
    await settle();
    attention.setPausedSessions(new Set());
    await settle();
    expect(publish.mock.calls).toEqual([[true, "a"], [true, "b"], [false, null]]);
  });

  it("keeps unseen entries ahead of pauses, including window-level attention", async () => {
    const { attention, publish, visible } = harness();
    attention.mark(null);
    attention.setPausedSessions(new Set(["a"]));
    await settle();
    expect(publish.mock.calls).toEqual([[true, null]]);
    visible.add(null);
    attention.acknowledgeVisible();
    await settle();
    attention.reset();
    await settle();
    expect(publish.mock.calls).toEqual([[true, null], [true, "a"], [false, null]]);
  });

  it("retains background tabs and acknowledges only visible conversations", async () => {
    const { attention, publish, visible } = harness();
    visible.add("current");
    attention.mark("current");
    expect(publish).not.toHaveBeenCalled();
    attention.mark("other");
    attention.mark("third");
    await settle();
    expect(publish.mock.calls).toEqual([[true, "other"]]);
    visible.add("other");
    attention.acknowledgeVisible();
    await settle();
    expect(publish.mock.calls).toEqual([[true, "other"], [true, "third"]]);
    visible.add("third");
    attention.acknowledgeVisible();
    await settle();
    expect(publish.mock.calls).toEqual([[true, "other"], [true, "third"], [false, null]]);
  });

  it("clears only the requested session and resets window-level questions", async () => {
    const { attention, publish } = harness();
    attention.mark("a");
    attention.mark(null);
    await settle();
    attention.clearSession("a");
    await settle();
    expect(publish.mock.calls).toEqual([[true, "a"], [true, null]]);
    attention.reset();
    await settle();
    expect(publish.mock.calls).toEqual([[true, "a"], [true, null], [false, null]]);
  });

  it("serializes transport so a late true is followed by the latest false", async () => {
    const { attention, publish, visible } = harness();
    let release!: () => void;
    publish.mockImplementationOnce(() => new Promise<void>((resolve) => { release = resolve; }));
    attention.mark("a");
    visible.add("a");
    attention.acknowledgeVisible();
    expect(publish.mock.calls).toEqual([[true, "a"]]);
    release();
    await settle();
    expect(publish.mock.calls).toEqual([[true, "a"], [false, null]]);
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
    expect(publish.mock.calls).toEqual([[true, "a"], [true, "b"]]);
    attention.dispose();
    await settle();
    expect(publish.mock.calls).toEqual([[true, "a"], [true, "b"], [false, null]]);
  });

  it("retries failures on subsequent updates without blocking or polling", async () => {
    const { attention, publish } = harness();
    publish.mockRejectedValueOnce(new Error("host unavailable"));
    attention.mark("a");
    await settle();
    attention.acknowledgeVisible();
    await settle();
    expect(publish.mock.calls).toEqual([[true, "a"], [true, "a"]]);
    attention.clearSession("a");
    await settle();
    expect(publish.mock.calls).toEqual([[true, "a"], [true, "a"], [false, null]]);
  });

  it("publishes the initial empty snapshot and cleans up focus/visibility listeners", async () => {
    const { attention, publish, visible } = harness();
    const windowTarget = new EventTarget();
    const documentTarget = new EventTarget();
    vi.stubGlobal("window", windowTarget);
    vi.stubGlobal("document", documentTarget);
    const removeWindow = vi.spyOn(windowTarget, "removeEventListener");
    const removeDocument = vi.spyOn(documentTarget, "removeEventListener");
    const stop = attention.start();
    await settle();
    expect(publish.mock.calls).toEqual([[false, null]]);
    attention.mark("a");
    await settle();
    visible.add("a");
    windowTarget.dispatchEvent(new Event("focus"));
    await settle();
    expect(publish.mock.calls).toEqual([[false, null], [true, "a"], [false, null]]);
    attention.mark("b");
    await settle();
    visible.add("b");
    documentTarget.dispatchEvent(new Event("visibilitychange"));
    await settle();
    expect(publish.mock.calls).toEqual([[false, null], [true, "a"], [false, null], [true, "b"], [false, null]]);
    stop();
    stop();
    expect(removeWindow).toHaveBeenCalledWith("focus", expect.any(Function));
    expect(removeDocument).toHaveBeenCalledWith("visibilitychange", expect.any(Function));
    const count = publish.mock.calls.length;
    attention.mark("c");
    attention.start()();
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
    expect(publish.mock.calls).toEqual([[true, "a"], [false, null]]);
  });

  it("retries a failed publish with backoff and logs once per failure streak", async () => {
    vi.useFakeTimers();
    try {
      const publish = vi.fn(async (_attention: boolean, _sessionId: string | null): Promise<void> => undefined);
      const reportWarning = vi.fn();
      const attention = createDesktopTrayAttention({ isSessionVisible: () => false, publish, reportWarning });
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
      expect(publish.mock.calls).toEqual([[true, "a"], [true, "a"], [true, "a"]]);
      expect(vi.getTimerCount()).toBe(0);
      publish.mockRejectedValueOnce(new Error("again"));
      attention.clearSession("a");
      await settle();
      expect(reportWarning).toHaveBeenCalledTimes(2); // new streak after success
      attention.dispose();
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it("does not retry after teardown", async () => {
    vi.useFakeTimers();
    try {
      const publish = vi.fn(async (_attention: boolean): Promise<void> => { throw new Error("down"); });
      const attention = createDesktopTrayAttention({ isSessionVisible: () => false, publish });
      attention.mark("a");
      attention.dispose();
      await vi.advanceTimersByTimeAsync(TRAY_ATTENTION_RETRY_MAX_MS * 2);
      expect(publish).toHaveBeenCalledTimes(1);
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it("attaches the project badge only to active attention and republishes on badge changes", async () => {
    const publish = vi.fn(async (_attention: boolean, _sessionId: string | null, _icon?: string): Promise<void> => undefined);
    let badge = "badge-1";
    const projectBadge = vi.fn(async () => badge);
    const attention = createDesktopTrayAttention({ isSessionVisible: () => false, publish, projectBadge });
    attention.projectBadgeChanged();
    await settle();
    expect(publish).not.toHaveBeenCalled();
    attention.mark("a");
    await settle(); await settle();
    expect(publish.mock.calls).toEqual([[true, "a", "badge-1"]]);
    badge = "badge-2";
    attention.projectBadgeChanged();
    await settle(); await settle();
    expect(publish.mock.calls).toEqual([[true, "a", "badge-1"], [true, "a", "badge-2"]]);
    attention.reset();
    await settle(); await settle();
    expect(publish.mock.calls.at(-1)).toEqual([false, null]);
    expect(projectBadge).toHaveBeenCalledTimes(2);
  });

  it("publishes attention without a badge when rendering fails", async () => {
    const publish = vi.fn(async (_attention: boolean, _sessionId: string | null, _icon?: string): Promise<void> => undefined);
    const reportWarning = vi.fn();
    const attention = createDesktopTrayAttention({
      isSessionVisible: () => false, publish, reportWarning,
      projectBadge: async () => { throw new Error("canvas"); },
    });
    attention.mark("a");
    await settle(); await settle();
    expect(publish.mock.calls).toEqual([[true, "a"]]);
    expect(reportWarning).toHaveBeenCalledWith("tray:project-badge", expect.any(Error));
  });

  it("publishes its session to the window-owned command without notification permission", async () => {
    vi.stubGlobal("window", { crypto: globalThis.crypto, isTauri: true });
    vi.stubGlobal("isTauri", true);
    const host = vi.fn((_command: string, _args: unknown) => undefined);
    mockIPC((command, args) => host(command, args));
    const attention = createDesktopTrayAttention({ isSessionVisible: () => false });
    attention.mark("session-a");
    await settle();
    expect(host).toHaveBeenCalledWith("desktop_set_tray_attention", { attention: true, sessionId: "session-a", icon: undefined });
    attention.dispose();
    await settle();
    expect(host).toHaveBeenCalledWith("desktop_set_tray_attention", { attention: false, sessionId: null, icon: undefined });
  });

  it("drops an obsolete badge render before publishing the replacement target", async () => {
    const publish = vi.fn();
    let release!: (icon: string) => void;
    const projectBadge = vi.fn(async () => "current")
      .mockImplementationOnce(() => new Promise<string>((resolve) => { release = resolve; }));
    const attention = createDesktopTrayAttention({ isSessionVisible: () => false, publish, projectBadge });
    attention.mark("a");
    attention.mark("b");
    attention.clearSession("a");
    release("obsolete");
    await settle(); await settle();
    expect(publish.mock.calls).toEqual([[true, "b", "current"]]);
  });

  it("routes project icon clicks only to an unseen or paused session in the owning webview", async () => {
    const target = Object.assign(new EventTarget(), { crypto: globalThis.crypto });
    vi.stubGlobal("window", target);
    vi.stubGlobal("document", new EventTarget());
    vi.stubGlobal("isTauri", true);
    const host = vi.fn((command: string, _args: unknown) => command === "plugin:event|listen" ? 42 : undefined);
    mockIPC((command, args) => host(command, args));
    mockWindows("project-test");
    const activateSession = vi.fn();
    const attention = createDesktopTrayAttention({ isSessionVisible: () => false, activateSession });
    const stop = attention.start();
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
      const click = (payload: string) => internals.runCallback(listen.handler, {
        event: "desktop-tray-activated", id: 42, payload,
      });
      click("first");
      attention.clearSession("first");
      click("first"); // A click already queued before native learned of the clear.
      click("second");
      attention.clearSession("second");
      attention.setPausedSessions(new Set(["paused"]));
      await settle();
      click("paused");
      attention.setPausedSessions(new Set());
      click("paused"); // The session resumed before a queued click was handled.
      expect(activateSession.mock.calls).toEqual([["first"], ["second"], ["paused"]]);
    } finally {
      stop();
    }
    await vi.waitFor(() => expect(host).toHaveBeenCalledWith("plugin:event|unlisten", {
      event: "desktop-tray-activated", eventId: 42,
    }));
  });
});
