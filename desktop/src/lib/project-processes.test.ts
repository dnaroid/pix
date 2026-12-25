import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  formatUptime, processGroups, processSourceLabel, visibleProcessRows,
  type ProjectBackgroundJob, type ProjectProcess, type ProjectProcessesSnapshot,
} from "./project-processes";
import { PROCESS_POLL_MS, startProcessPoller } from "./project-processes-poller";

function process(pid: number, ppid: number, extra: Partial<ProjectProcess> = {}): ProjectProcess {
  return { pid, ppid, source: "other", name: `p${pid}`, command: `p${pid}`, startedAtMs: 1, ports: [], stoppable: false, ...extra };
}
function snapshot(processes: ProjectProcess[], checkedAtMs = 1_000): ProjectProcessesSnapshot {
  return { checkedAtMs, processes, omitted: 0 };
}
function job(pid: number): ProjectBackgroundJob {
  return {
    sessionId: "s", sessionTitle: "Session", canStop: true, stopping: false,
    job: { id: "bg-1", command: "sleep", status: "running", pid, startedAt: 1, logPath: "/l", tail: "" },
  };
}

describe("processGroups", () => {
  it("splits both groups and places children below their parents", () => {
    const groups = processGroups(snapshot([
      process(1, 0, { source: "terminal" }), process(5, 0, { source: "backend" }),
      process(2, 1, { source: "terminal" }), process(9, 1),
    ]), undefined, []);
    expect(groups.pix.map((row) => [row.process.pid, row.depth])).toEqual([[1, 0], [2, 1], [5, 0]]);
    expect(groups.other.map((row) => [row.process.pid, row.depth])).toEqual([[9, 0]]);
  });

  it("lists every member of a parent cycle once", () => {
    const { other } = processGroups(snapshot([process(1, 2), process(2, 1)]), undefined, []);
    expect(other.map((row) => row.process.pid)).toEqual([1, 2]);
  });

  it("hides only the subtree of a collapsed process, and not after its PID is reused", () => {
    const { other } = processGroups(snapshot([
      process(1, 0), process(2, 1), process(3, 2), process(4, 1), process(5, 0),
    ]), undefined, []);
    const pids = (...collapsed: string[]) => visibleProcessRows(other, new Set(collapsed)).map((row) => row.process.pid);
    expect(other.map((row) => row.descendants)).toEqual([3, 1, 0, 0, 0]);
    expect(pids()).toEqual([1, 2, 3, 4, 5]);
    expect(pids("2:1")).toEqual([1, 2, 4, 5]);
    expect(pids("1:1", "2:1")).toEqual([1, 5]);
    expect(pids("1:99")).toEqual([1, 2, 3, 4, 5]);
  });

  it("attaches a job only to an agent process, never to a reused PID", () => {
    const agent = processGroups(snapshot([process(7, 0, { source: "agent" })]), undefined, [job(7)]).pix[0]!;
    expect(agent.job?.job.id).toBe("bg-1");
    expect(processSourceLabel(agent)).toBe("Background job");
    expect(processGroups(snapshot([process(7, 0)]), undefined, [job(7)]).other[0]!.job).toBeUndefined();
  });

  it("derives CPU load from two samples of the same process", () => {
    const before = snapshot([process(1, 0, { cpuTimeMs: 100 }), process(2, 0, { cpuTimeMs: 900 })], 1_000);
    const after = snapshot([process(1, 0, { cpuTimeMs: 600 }), process(2, 0, { cpuTimeMs: 5, startedAtMs: 2 })], 2_000);
    expect(processGroups(after, before, []).other.map((row) => row.cpuPercent)).toEqual([50, undefined]);
    expect(processGroups(after, undefined, []).other[0]!.cpuPercent).toBeUndefined();
  });
});

it("formats uptime", () => {
  expect([-5, 59_000, 60_000, 3_660_000, 90_000_000].map(formatUptime)).toEqual(["0s", "59s", "1m", "1h 1m", "1d 1h"]);
});

describe("startProcessPoller", () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });

  function fixture() {
    const requests: { resolve: (value: ProjectProcessesSnapshot) => void; reject: (error: unknown) => void }[] = [];
    let visible = true;
    const onSnapshot = vi.fn();
    const onError = vi.fn();
    const poller = startProcessPoller({
      load: () => new Promise((resolve, reject) => { requests.push({ resolve, reject }); }),
      visible: () => visible, onSnapshot, onError,
    });
    return { poller, requests, onSnapshot, onError, setVisible: (value: boolean) => { visible = value; } };
  }

  it("never overlaps requests and coalesces refreshes made while loading", async () => {
    const f = fixture();
    await vi.advanceTimersByTimeAsync(PROCESS_POLL_MS * 3);
    expect(f.requests).toHaveLength(1);
    f.poller.refresh(); f.poller.refresh();
    f.requests[0]!.resolve(snapshot([]));
    await vi.advanceTimersByTimeAsync(0);
    expect(f.requests).toHaveLength(2);
    f.requests[1]!.resolve(snapshot([]));
    await vi.advanceTimersByTimeAsync(PROCESS_POLL_MS);
    expect(f.requests).toHaveLength(3);
    f.poller.stop();
  });

  it("continues after a failure and pauses while hidden", async () => {
    const f = fixture();
    f.requests[0]!.reject(new Error("no"));
    f.setVisible(false);
    await vi.advanceTimersByTimeAsync(PROCESS_POLL_MS * 2);
    expect(f.onError).toHaveBeenCalledOnce();
    expect(f.requests).toHaveLength(1);
    f.setVisible(true);
    await vi.advanceTimersByTimeAsync(PROCESS_POLL_MS);
    expect(f.requests).toHaveLength(2);
    f.poller.stop();
  });

  it("drops a late result and leaves no timer after stop", async () => {
    const f = fixture();
    f.poller.refresh();
    f.poller.stop();
    f.requests[0]!.resolve(snapshot([]));
    await vi.advanceTimersByTimeAsync(PROCESS_POLL_MS * 2);
    expect(f.onSnapshot).not.toHaveBeenCalled();
    expect(f.requests).toHaveLength(1);
    expect(vi.getTimerCount()).toBe(0);
  });
});
