import { linearFocusIndex } from "../lib/keyboard-navigation";
import { projectName } from "../lib/recent-projects";
import type { WindowProject } from "./window-projects.svelte";

export const PROJECT_RAIL = Symbol("project-rail");
/** The activity rail widens in multi-project mode so 28px project icons fit. */
export const PROJECT_RAIL_WIDTH = 40;

export type ProjectSummary = {
  owner: WindowProject;
  selected: boolean;
  icon?: string;
  color?: string;
  /** Session of the first pending question. */
  question?: string;
  /** Session that finished first among those not viewed yet. */
  finished?: string;
  waiting: boolean;
  error: boolean;
  running: boolean;
  completed: boolean;
};

export interface ProjectRail {
  readonly items: readonly ProjectSummary[];
  /** Shows the project and, when given, the session that needs attention. */
  select: (project: WindowProject, session?: string, keyboard?: boolean) => void;
  add: (trigger: HTMLElement) => void;
  move: (project: WindowProject, index: number) => void;
  /** Asks for consent when the project has unfinished work; Cancel stops nothing. */
  close: (project: WindowProject) => void;
  /** Shows the project and opens its icon/color settings. */
  customize: (project: WindowProject) => void;
}

/** A pending question outranks unread finished work. */
export type ProjectAttention = "input" | "finished" | undefined;

function projectAttention(item: ProjectSummary): ProjectAttention {
  if (item.waiting) return "input";
  // Unread finished work counts only in projects you are not looking at; its session tab marks it in the shown one.
  return item.completed && !item.selected ? "finished" : undefined;
}

export function projectSignals(item: ProjectSummary) {
  const reasons = [
    item.waiting && "Needs input", item.error && "Error",
    item.running && "Working", item.completed && "Finished, unread",
  ].filter(Boolean);
  const attention = projectAttention(item);
  return {
    attention,
    /** The session a click opens; undefined keeps the project's current tab. */
    session: attention && (attention === "input" ? item.question : item.finished),
    label: [projectName(item.owner.path), item.owner.path, reasons.join(", ") || "Idle"].join(" — "),
  };
}

// Reserve a 36px action, 5px divider and at least one 36px project.
export function projectRailLayout(items: readonly ProjectSummary[], height: number) {
  const capacity = Math.max(1, Math.floor(((height - 12) / 3 - 41) / 36));
  const active = items.findIndex(item => item.selected);
  const start = Math.max(0, active - capacity + 1);
  const visible = items.slice(start, start + capacity);
  const overflow = items.length > visible.length;
  const hidden = items.filter(item => !visible.includes(item));
  const signals = hidden.map(projectAttention);
  const attention: ProjectAttention = signals.includes("input") ? "input" : signals.find(Boolean);
  return { visible, overflow, attention, running: hidden.some(item => item.running) };
}

export function toolbarOrder(visible: readonly ProjectSummary[] | undefined, panels: readonly string[]) {
  return visible ? [...visible.map(item => String(item.owner.id)), "add", ...panels] : panels;
}

export function navigateToolbar(elements: readonly HTMLElement[], event: KeyboardEvent) {
  const index = elements.indexOf(event.currentTarget as HTMLElement);
  const next = linearFocusIndex(index, event.key, elements.length, "vertical", true);
  if (next === null) return;
  event.preventDefault();
  elements[next]?.focus({ preventScroll: true });
  elements[next]?.scrollIntoView({ block: "nearest", inline: "nearest" });
}
