import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SidebarIndicatorService } from "./sidebar-indicator-service";
import type { SidebarIndicatorServiceState, WorkspaceSidebarIndicatorPoll } from "./sidebar-indicator-types";

const { invoke, listen } = vi.hoisted(() => ({ invoke: vi.fn(), listen: vi.fn() }));
vi.mock("@tauri-apps/api/core", () => ({ invoke }));
vi.mock("@tauri-apps/api/event", () => ({ listen }));

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => resolve = done);
  return { promise, resolve };
}
const poll: WorkspaceSidebarIndicatorPoll = {
  project: {}, git: { available: true, dirty: false, conflicted: false, detached: false, ahead: 0, behind: 0 },
  registry: { stable: true, localChanges: false }, scripts: { runningIds: [], failedIds: [] },
  settings: { errors: [] }, checkedAtMs: 1,
};
const services: SidebarIndicatorService[] = [];
let windowEvents: EventTarget;
let documentEvents: EventTarget;
const flush = async () => { for (let i = 0; i < 8; i += 1) await Promise.resolve(); };
const calls = (command: string) => invoke.mock.calls.filter(([name]) => name === command);
function service(onChange = vi.fn(), ci = vi.fn()) {
  const result = new SidebarIndicatorService("main", onChange, ci);
  services.push(result);
  return result;
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(100_000);
  windowEvents = new EventTarget();
  documentEvents = new EventTarget();
  vi.stubGlobal("window", { setTimeout, clearTimeout, addEventListener: windowEvents.addEventListener.bind(windowEvents), removeEventListener: windowEvents.removeEventListener.bind(windowEvents) });
  vi.stubGlobal("document", { visibilityState: "visible", hasFocus: () => true, addEventListener: documentEvents.addEventListener.bind(documentEvents), removeEventListener: documentEvents.removeEventListener.bind(documentEvents) });
  invoke.mockReset().mockImplementation((command: string) => Promise.resolve(command === "workspace_git_remote_update_probe" ? { hasUpdates: false, checkedAtMs: 1 } : poll));
  listen.mockReset().mockResolvedValue(vi.fn());
});
afterEach(() => {
  services.splice(0).forEach((value) => value.destroy());
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("sidebar polling lifecycle", () => {
  it("suspends event, Git and CI probes while hidden and coalesces return with focus", async () => {
    const ci = vi.fn();
    const value = service(vi.fn(), ci);
    value.start("/A");
    await flush();
    Object.assign(document, { visibilityState: "hidden" });
    documentEvents.dispatchEvent(new Event("visibilitychange"));
    value.invalidateFast();
    value.invalidateGitRemote(true);
    await vi.advanceTimersByTimeAsync(600_000);
    expect(invoke).toHaveBeenCalledTimes(2);
    expect(vi.getTimerCount()).toBe(0);
    Object.assign(document, { visibilityState: "visible" });
    documentEvents.dispatchEvent(new Event("visibilitychange"));
    windowEvents.dispatchEvent(new Event("focus"));
    await flush();
    expect(invoke).toHaveBeenCalledTimes(4);
    expect(ci).toHaveBeenCalledTimes(2);
  });

  it("coalesces a slow fast poll and rejects stale workspace results", async () => {
    const first = deferred<WorkspaceSidebarIndicatorPoll>();
    let count = 0;
    invoke.mockImplementation((command: string) => command === "workspace_sidebar_indicator_poll" ? (++count === 1 ? first.promise : Promise.resolve(poll)) : Promise.resolve({ hasUpdates: false }));
    const updates = vi.fn<(state: SidebarIndicatorServiceState) => void>();
    const value = service(updates);
    value.start("/one");
    value.invalidateFast(); value.invalidateFast();
    value.setWorkspace("/two");
    expect(calls("workspace_sidebar_indicator_poll")).toHaveLength(1);
    first.resolve({ ...poll, project: { error: "stale" } });
    await flush();
    expect(calls("workspace_sidebar_indicator_poll")).toHaveLength(2);
    expect(calls("workspace_sidebar_indicator_poll")[1]?.[1]?.workspace).toBe("/two");
    expect(updates.mock.calls.some(([state]) => state.poll?.project.error === "stale")).toBe(false);
  });

  it("unsubscribes late listeners and never publishes or schedules after destroy", async () => {
    const subscriptions = Array.from({ length: 2 }, () => deferred<() => void>());
    const stops = subscriptions.map(() => vi.fn());
    let index = 0;
    listen.mockImplementation(() => subscriptions[index++]!.promise);
    const pending = deferred<WorkspaceSidebarIndicatorPoll>();
    invoke.mockImplementation(() => pending.promise);
    const updates = vi.fn();
    const value = service(updates);
    value.start("/one");
    value.destroy();
    const published = updates.mock.calls.length;
    subscriptions.forEach((subscription, i) => subscription.resolve(stops[i]!));
    pending.resolve(poll);
    await flush();
    value.setWorkspace("/two"); value.setViewedTab("scripts");
    windowEvents.dispatchEvent(new Event("focus"));
    await vi.advanceTimersByTimeAsync(600_000);
    expect(stops.every((stop) => stop.mock.calls.length === 1)).toBe(true);
    expect(updates).toHaveBeenCalledTimes(published);
    expect(invoke).toHaveBeenCalledTimes(2);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("keeps sparse CI/remote cadence separate from fast work and refocus storms", async () => {
    const ci = vi.fn();
    const value = service(vi.fn(), ci);
    value.start("/one"); await flush();
    for (let i = 0; i < 10; i += 1) windowEvents.dispatchEvent(new Event("focus"));
    await flush();
    expect(ci).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(ci).toHaveBeenCalledTimes(2);
    expect(calls("workspace_sidebar_indicator_poll").length).toBeGreaterThan(10);
    expect(calls("workspace_git_remote_update_probe")).toHaveLength(2);
  });

  it("acknowledges only failures for the viewed runtime tab", async () => {
    invoke.mockImplementation((command: string) => Promise.resolve(command === "workspace_sidebar_indicator_poll" ? { ...poll, scripts: { runningIds: [], failedIds: ["s"] } } : { hasUpdates: false }));
    const updates = vi.fn<(state: SidebarIndicatorServiceState) => void>();
    const value = service(updates);
    value.setViewedTab("git"); value.start("/one"); await flush();
    expect(updates.mock.lastCall?.[0].unseenScriptFailureIds).toEqual(["s"]);
    value.setViewedTab("scripts"); await flush();
    expect(updates.mock.lastCall?.[0].unseenScriptFailureIds).toEqual([]);
  });
  it("does not republish identical polls but always delivers Registry project changes", async () => {
    let next: WorkspaceSidebarIndicatorPoll = poll;
    invoke.mockImplementation((command: string) => Promise.resolve(command === "workspace_sidebar_indicator_poll" ? { ...next, checkedAtMs: Date.now() } : { hasUpdates: false, checkedAtMs: Date.now() }));
    const updates = vi.fn<(state: SidebarIndicatorServiceState) => void>();
    const value = service(updates);
    value.start("/one"); await flush();
    const settled = updates.mock.calls.length;
    await vi.advanceTimersByTimeAsync(20_000);
    value.setViewedTab("git");
    expect(updates).toHaveBeenCalledTimes(settled);
    next = { ...poll, git: { ...poll.git, dirty: true } };
    await vi.advanceTimersByTimeAsync(5_000);
    expect(updates).toHaveBeenCalledTimes(settled + 1);
    next = { ...poll, registry: { stable: true, localChanges: true, projectChanges: ["tasks"] } };
    await vi.advanceTimersByTimeAsync(10_000);
    expect(updates).toHaveBeenCalledTimes(settled + 3);
  });

  it("coalesces owner invalidation bursts and foreground storms into single polls", async () => {
    const pending = deferred<WorkspaceSidebarIndicatorPoll>();
    let count = 0;
    invoke.mockImplementation((command: string) => command === "workspace_sidebar_indicator_poll" ? (++count === 1 ? pending.promise : Promise.resolve(poll)) : Promise.resolve({ hasUpdates: false }));
    const value = service();
    value.start("/one");
    windowEvents.dispatchEvent(new Event("focus"));
    documentEvents.dispatchEvent(new Event("visibilitychange"));
    pending.resolve(poll); await flush();
    expect(calls("workspace_sidebar_indicator_poll")).toHaveLength(1);
    for (let i = 0; i < 5; i += 1) value.invalidateFast();
    expect(calls("workspace_sidebar_indicator_poll")).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(200);
    expect(calls("workspace_sidebar_indicator_poll")).toHaveLength(2);
  });

  it("logs remote probe failures once per streak and again for a new workspace", async () => {
    let remoteFails = true;
    invoke.mockImplementation((command: string) => command === "workspace_git_remote_update_probe"
      ? (remoteFails ? Promise.reject(new Error("offline")) : Promise.resolve({ hasUpdates: false, checkedAtMs: 1 }))
      : Promise.resolve(poll));
    const warn = vi.fn();
    const value = new SidebarIndicatorService("main", vi.fn(), vi.fn(), warn);
    services.push(value);
    value.start("/one"); await flush();
    await vi.advanceTimersByTimeAsync(180_000);
    expect(calls("workspace_git_remote_update_probe").length).toBeGreaterThan(2);
    expect(warn.mock.calls).toEqual([["sidebar:git-remote-probe", expect.any(Error)]]);
    value.setWorkspace("/two"); await flush();
    expect(warn).toHaveBeenCalledTimes(2);
    remoteFails = false;
    await vi.advanceTimersByTimeAsync(60_000);
    remoteFails = true;
    await vi.advanceTimersByTimeAsync(60_000);
    expect(warn).toHaveBeenCalledTimes(3);
  });
});
