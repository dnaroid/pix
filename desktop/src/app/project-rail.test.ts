import { expect, it, vi } from "vitest";
import { WindowProjects } from "./window-projects.svelte";
import { navigateToolbar, projectRailLayout, projectSignals, type ProjectSummary } from "./project-rail";

function fixture(count: number) {
  const projects = new WindowProjects();
  for (let i = 0; i < count; i++) projects.open(`/root-${i}/same`);
  const items = projects.projects.map((owner, i): ProjectSummary => ({
    owner, selected: owner === projects.active, waiting: i === 0, error: false, running: false, completed: false,
  }));
  return { projects, items };
}

it.each([480, 720, 1440])("keeps the active project, order, hidden questions and room for tabs at titlebar width %i", width => {
  for (const count of [1, 5, 15]) {
    const { items } = fixture(count);
    const { visible, attention, running, overflow } = projectRailLayout(items, width);
    expect(visible.at(-1)).toBe(items.at(-1));
    expect(visible).toEqual(items.slice(-visible.length));
    expect(visible.length * 36 + 37).toBeLessThanOrEqual(width / 3);
    expect(visible).toHaveLength(Math.min(count, width === 480 ? 3 : width === 720 ? 5 : 12));
    expect(overflow).toBe(count > visible.length);
    expect(attention).toBe(overflow ? "input" : undefined);
    expect(running).toBe(false);
  }
});

it.each(["horizontal", "vertical"] as const)("navigates the %s toolbar independently", orientation => {
  const focus = vi.fn();
  const elements = [0, 1, 2].map(id => ({ focus: () => focus(id), scrollIntoView: vi.fn() })) as unknown as HTMLElement[];
  for (const key of ["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown", "Home", "End", "Enter", " "]) {
    navigateToolbar(elements, { currentTarget: elements[0], key, preventDefault: vi.fn() } as unknown as KeyboardEvent, orientation);
  }
  expect(focus.mock.calls.flat()).toEqual([2, 1, 0, 2]);
});

it("retains all reasons, prioritizes questions, and distinguishes matching names", () => {
  const { items } = fixture(2);
  const item = { ...items[0]!, error: true, running: true, completed: true };
  expect(projectSignals(item)).toEqual({ attention: "input", label: "same — /root-0/same — Needs input, Error, Working, Finished, unread" });
  expect(projectSignals({ ...item, waiting: false }).attention).toBe("finished");
  expect(projectSignals({ ...item, waiting: false, selected: true }).attention).toBeUndefined();
  expect(projectSignals({ ...item, waiting: false, completed: false }).attention).toBeUndefined();
  expect(projectSignals(items[1]!).label).toContain("/root-1/same");
});

it("opens the session behind the shown attention", () => {
  const { items } = fixture(2);
  const item = { ...items[0]!, question: "asks", finished: "done", completed: true };
  expect(projectSignals(item).session).toBe("asks");
  expect(projectSignals({ ...item, question: undefined }).session).toBeUndefined();
  expect(projectSignals({ ...item, waiting: false }).session).toBe("done");
  expect(projectSignals({ ...item, waiting: false, selected: true }).session).toBeUndefined();
  expect(projectSignals(items[1]!).session).toBeUndefined();
});

it("reports work and the strongest attention of overflowed projects only", () => {
  const { items } = fixture(5);
  const idle = items.map(item => ({ ...item, waiting: false }));
  const layout = (changes: Partial<ProjectSummary>[]) => projectRailLayout(idle.map((item, i) => ({ ...item, ...changes[i] })), 480);
  expect(layout([{}, {}, {}, { running: true, waiting: true }])).toMatchObject({ attention: undefined, running: false });
  expect(layout([{ completed: true }, { running: true }])).toMatchObject({ attention: "finished", running: true });
  expect(layout([{ completed: true }, { waiting: true }])).toMatchObject({ attention: "input", running: false });
});

it("reorders only live owners without changing selection or view version", () => {
  const { projects, items } = fixture(3);
  const [a, b, c] = items.map(i => i.owner);
  const version = projects.viewVersion;
  projects.move(a!, 2);
  expect(projects.projects).toEqual([b, c, a]);
  expect(projects.active).toBe(c);
  expect(projects.viewVersion).toBe(version);
  projects.close(a!);
  const reopened = projects.open(a!.path);
  projects.move(a!, 0);
  expect(projects.projects).toEqual([b, c, reopened]);
});
