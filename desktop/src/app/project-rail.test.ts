import { expect, it, vi } from "vitest";
import { WindowProjects } from "./window-projects.svelte";
import { navigateToolbar, projectRailLayout, projectSignals, toolbarOrder, type ProjectSummary } from "./project-rail";

function fixture(count: number) {
  const projects = new WindowProjects();
  for (let i = 0; i < count; i++) projects.open(`/root-${i}/same`);
  const items = projects.projects.map((owner, i): ProjectSummary => ({
    owner, selected: owner === projects.active, waiting: i === 0, error: false, running: false, completed: false,
  }));
  return { projects, items };
}

it.each([380, 820])("keeps the active project, order, hidden questions and one toolbar at window height %i", height => {
  for (const count of [1, 5, 15]) {
    const { items } = fixture(count);
    const available = height - 36 - 28;
    const { visible, waiting, overflow } = projectRailLayout(items, available);
    expect(visible.at(-1)).toBe(items.at(-1));
    expect(visible).toEqual(items.slice(-visible.length));
    expect(visible.length * 36 + 41).toBeLessThanOrEqual((available - 12) / 3);
    expect(visible).toHaveLength(Math.min(count, height === 380 ? 1 : 5));
    expect(overflow).toBe(count > visible.length);
    expect(waiting).toBe(overflow);
    for (const logs of [false, true]) {
      const panels = ["project", "wiki", ...(logs ? ["logs"] : []), "settings"];
      const order = toolbarOrder(visible, panels);
      const focus = vi.fn();
      const scroll = vi.fn();
      const elements = order.map(id => ({ focus: () => focus(id), scrollIntoView: scroll })) as unknown as HTMLElement[];
      const key = (id: string, key: string) => navigateToolbar(elements, {
        currentTarget: elements[order.indexOf(id)], key, preventDefault: vi.fn(),
      } as unknown as KeyboardEvent);
      key("project", "ArrowUp");
      key("add", "ArrowDown");
      key("add", "End");
      key("settings", "ArrowUp");
      key("settings", "Home");
      key("wiki", "Enter");
      key("wiki", " ");
      expect(focus.mock.calls.flat()).toEqual(["add", "project", "settings", logs ? "logs" : "wiki", String(visible[0]!.owner.id)]);
      expect(scroll).toHaveBeenCalledTimes(5);
    }
  }
});

it("retains all reasons, prioritizes questions, and distinguishes matching names", () => {
  const { items } = fixture(2);
  const item = { ...items[0]!, error: true, running: true, completed: true };
  expect(projectSignals(item)).toEqual({ attention: true, label: "same — /root-0/same — Needs input, Error, Working, Finished, unread" });
  expect(projectSignals({ ...item, waiting: false }).attention).toBe(true);
  expect(projectSignals({ ...item, waiting: false, selected: true }).attention).toBe(false);
  expect(projectSignals({ ...item, waiting: false, completed: false }).attention).toBe(false);
  expect(projectSignals(items[1]!).label).toContain("/root-1/same");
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
