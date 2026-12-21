import { afterEach, describe, expect, it, vi } from "vitest";
import { createProjectGitRefresh } from "./project-git-refresh";

afterEach(() => vi.useRealTimers());

describe("Project Explorer local Git refresh", () => {
  it("does not rearm on a hidden completion or queue duplicate work on return", async () => {
    vi.useFakeTimers();
    const refresh = vi.fn().mockResolvedValue(undefined);
    const controller = createProjectGitRefresh(refresh, 5000, () => true);
    const first = controller.request();
    controller.setVisible(false);
    await first;
    await controller.request();
    await vi.advanceTimersByTimeAsync(600_000);
    expect(refresh).toHaveBeenCalledTimes(1);
    controller.setVisible(true);
    controller.setVisible(true);
    expect(refresh).toHaveBeenCalledTimes(2);
    controller.dispose();
  });

  it("slows unfocused windows and refreshes immediately on refocus", async () => {
    vi.useFakeTimers();
    let foreground = false;
    const refresh = vi.fn().mockResolvedValue(undefined);
    const controller = createProjectGitRefresh(refresh, 5_000, () => foreground);
    try {
      await controller.request();
      await vi.advanceTimersByTimeAsync(29_999);
      expect(refresh).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(1);
      expect(refresh).toHaveBeenCalledTimes(2);
      foreground = true;
      await controller.request(); // ProjectExplorer's window focus callback.
      expect(refresh).toHaveBeenCalledTimes(3);
      await vi.advanceTimersByTimeAsync(5_000);
      expect(refresh).toHaveBeenCalledTimes(4);
      controller.dispose();
      await vi.advanceTimersByTimeAsync(60_000);
      expect(refresh).toHaveBeenCalledTimes(4);
    } finally { controller.dispose(); }
  });

  it("polls after completion and stops on disposal", async () => {
    vi.useFakeTimers();
    const refresh = vi.fn().mockResolvedValue(undefined);
    const controller = createProjectGitRefresh(refresh);
    await controller.request();
    expect(refresh).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(5_000);
    expect(refresh).toHaveBeenCalledTimes(2);
    controller.dispose();
    await vi.advanceTimersByTimeAsync(10_000);
    await controller.request();
    expect(refresh).toHaveBeenCalledTimes(2);
  });

  it("coalesces refresh/focus/mutation triggers while a request is in flight", async () => {
    vi.useFakeTimers();
    let resolve!: () => void;
    const refresh = vi.fn().mockImplementationOnce(() => new Promise<void>((done) => { resolve = done; }))
      .mockResolvedValue(undefined);
    const controller = createProjectGitRefresh(refresh);
    const first = controller.request();
    await controller.request();
    await controller.request();
    await vi.advanceTimersByTimeAsync(20_000);
    expect(refresh).toHaveBeenCalledTimes(1);
    resolve();
    await first;
    expect(refresh).toHaveBeenCalledTimes(2);
    controller.dispose();
  });

  it("does not restart from a stale completion after teardown", async () => {
    vi.useFakeTimers();
    let resolve!: () => void;
    const refresh = vi.fn(() => new Promise<void>((done) => { resolve = done; }));
    const controller = createProjectGitRefresh(refresh);
    const request = controller.request();
    await controller.request();
    controller.dispose();
    resolve();
    await request;
    await vi.advanceTimersByTimeAsync(20_000);
    expect(refresh).toHaveBeenCalledTimes(1);
  });

  it("retries failed/non-repository reads without failing file browsing", async () => {
    vi.useFakeTimers();
    const refresh = vi.fn().mockRejectedValue(new Error("Not a Git repository"));
    const controller = createProjectGitRefresh(refresh);
    await controller.request();
    await vi.advanceTimersByTimeAsync(5_000);
    expect(refresh).toHaveBeenCalledTimes(2);
    controller.dispose();
  });

  it("reports the first failure of each streak only", async () => {
    vi.useFakeTimers();
    const refresh = vi.fn().mockRejectedValue(new Error("Not a Git repository"));
    const reportFailure = vi.fn();
    const controller = createProjectGitRefresh(refresh, 5_000, () => true, reportFailure);
    await controller.request();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(refresh).toHaveBeenCalledTimes(3);
    expect(reportFailure).toHaveBeenCalledOnce();
    refresh.mockResolvedValueOnce(undefined);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(reportFailure).toHaveBeenCalledTimes(2);
    controller.dispose();
  });
});
