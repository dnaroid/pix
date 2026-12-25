import { expect, it } from "vitest";
import { render } from "svelte/server";
import source from "./ProcessesPanel.svelte?raw";
import ProcessesPanel from "./ProcessesPanel.svelte";

const callbacks = { onOpenTerminal: () => {}, onStopJob: () => {}, onOpenJobLog: () => {} };

it("asks for a project when none is open", () => {
  const { body } = render(ProcessesPanel, { props: { workspace: "", ...callbacks } });
  expect(body).toContain("Open a project to see its processes");
});

it("offers Stop only through owners or for processes the backend marks stoppable", () => {
  expect(source).toContain("{#if terminalId}");
  expect(source).toContain("{:else if job}");
  expect(source).toContain("{:else if process.stoppable}");
  expect(source.match(/<Square /g)).toHaveLength(3);
  expect(source.match(/invoke(?:<\w+>)?\("(\w+)"/g)).toEqual([
    'invoke<ProjectProcessesSnapshot>("project_processes"', 'invoke("package_terminal_stop"',
    'invoke<StopOutcome>("project_process_stop"',
  ]);
});

it("confirms an external stop and identifies the process by PID and start time", () => {
  expect(source).toContain("confirm: confirmDesktopDeletion");
  expect(source).toContain("pid: process.pid, startedAtMs: process.startedAtMs, force");
});

it("shows an icon in every row", () => {
  expect(source).toContain("<ProcessIcon source={process.source} appPath={process.appPath} />");
});

it("collapses branches through a labelled chevron button", () => {
  expect(source).toContain("visibleProcessRows(rows, collapsed)");
  expect(source).toContain("aria-expanded={!isCollapsed}");
  expect(source).toContain('!isCollapsed && "rotate-90"');
});

it("stops sampling on teardown", () => {
  expect(source).toContain("active.stop();");
});
