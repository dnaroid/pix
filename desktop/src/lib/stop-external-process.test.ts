import { expect, it, vi } from "vitest";
import type { ProjectProcess } from "./project-processes";
import { stopExternalProcess, type StopOutcome } from "./stop-external-process";

const target: ProjectProcess = {
  pid: 42, ppid: 1, source: "other", name: "node", command: "node server.js", startedAtMs: 7, ports: [], stoppable: true,
};

function fixture(answers: boolean[], outcomes: StopOutcome[], current: () => boolean = () => true) {
  const confirm = vi.fn(async (_message: string, _options: { title: string; okLabel: string }) => answers.shift() ?? false);
  const stop = vi.fn(async (_force: boolean) => outcomes.shift() ?? "exited");
  return { confirm, stop, run: () => stopExternalProcess(target, { confirm, stop, isCurrent: current }) };
}

it("does nothing without confirmation", async () => {
  const f = fixture([false], []);
  await f.run();
  expect(f.stop).not.toHaveBeenCalled();
  expect(f.confirm.mock.calls[0]![0]).toContain("node (PID 42)\nnode server.js");
});

it("stops once when the process exits", async () => {
  const f = fixture([true], ["exited"]);
  await f.run();
  expect(f.stop.mock.calls).toEqual([[false]]);
  expect(f.confirm).toHaveBeenCalledOnce();
});

it("forces only after a second confirmation", async () => {
  const declined = fixture([true, false], ["running"]);
  await declined.run();
  expect(declined.stop.mock.calls).toEqual([[false]]);

  const accepted = fixture([true, true], ["running", "exited"]);
  await accepted.run();
  expect(accepted.stop.mock.calls).toEqual([[false], [true]]);

  await expect(fixture([true, true], ["running", "running"]).run()).rejects.toThrow("still running");
});

it("drops the request when the panel moved on while a dialog or a stop was pending", async () => {
  const closed = fixture([true], [], () => false);
  await closed.run();
  expect(closed.stop).not.toHaveBeenCalled();

  let checks = 0;
  const switched = fixture([true, true], ["running"], () => ++checks === 1);
  await switched.run();
  expect(switched.stop.mock.calls).toEqual([[false]]);
  expect(switched.confirm).toHaveBeenCalledOnce();
});
