import { isAbsoluteProjectPath } from "../lib/recent-projects";

/** Matches the native snapshot and tray attention bounds. */
export const MAX_WINDOW_PROJECTS = 32;

/** A handle is valid for one opening. Moving a project preserves its ID, not its old handle. */
export type WindowProject = Readonly<{
  id: number;
  openVersion: number;
  path: string;
}>;

/** Window-local metadata only. Never retain a view, transcript or runtime here. */
export class WindowProjects {
  #projects = $state.raw<readonly WindowProject[]>([]);
  #active = $state.raw<WindowProject | null>(null);
  #viewVersion = $state(0);
  #lastHidden = $state.raw<WindowProject | null>(null);
  get lastHidden() { return this.#lastHidden; }
  #sleeping = $state.raw<ReadonlySet<WindowProject>>(new Set());
  #nextId = 0;
  #nextVersion = 0;

  get projects() { return this.#projects; }
  get active() { return this.#active; }
  get workspace() { return this.#active?.path ?? ""; }
  get viewVersion() { return this.#viewVersion; }

  /** Seed the existing URL/storage selection synchronously; reconcile after connect. */
  restore(path: string): void {
    if (path && !this.#projects.length) this.open(path);
  }

  /** Commit a checked selection. In single-project mode the old project has already shut down. */
  open(path: string, options: {
    replaceActive?: boolean;
    relocateFrom?: string;
    prepare?: (owner: WindowProject) => void;
  } = {}): WindowProject {
    if (!isAbsoluteProjectPath(path)) throw new Error("Project path must be absolute.");
    const existing = this.#projects.find((item) => item.path === path);
    if (existing) {
      this.activate(existing);
      return existing;
    }
    const previous = options.replaceActive ? this.#active : null;
    if (!previous && this.#projects.length >= MAX_WINDOW_PROJECTS) {
      throw new Error(`A window keeps up to ${MAX_WINDOW_PROJECTS} projects open. Close one first.`);
    }
    const project = Object.freeze({
      id: previous && previous.path === options.relocateFrom ? previous.id : ++this.#nextId,
      openVersion: ++this.#nextVersion,
      path,
    });
    options.prepare?.(project);
    this.#projects = previous
      ? this.#projects.map((item) => item === previous ? project : item)
      : [...this.#projects, project];
    this.#show(project);
    return project;
  }

  /** Restore a background project after the selection, without showing it. */
  add(path: string, prepare: (owner: WindowProject) => void): WindowProject | null {
    if (!isAbsoluteProjectPath(path) || this.#projects.some((item) => item.path === path)
      || this.#projects.length >= MAX_WINDOW_PROJECTS) return null;
    const project = Object.freeze({ id: ++this.#nextId, openVersion: ++this.#nextVersion, path });
    prepare(project);
    this.#projects = [...this.#projects, project];
    return project;
  }

  #show(project: WindowProject | null): void {
    if (project === this.#active) return;
    this.#lastHidden = this.#active && this.#projects.includes(this.#active) ? this.#active : null;
    this.#active = project;
    this.#viewVersion++;
  }

  activate(project: WindowProject): boolean {
    if (!this.resume(project)) return false;
    this.#show(project);
    return true;
  }

  isSuspended(project: WindowProject): boolean {
    return this.#sleeping.has(project);
  }

  /** Commit lifecycle changes only after the resource owner has confirmed them. */
  suspend(project: WindowProject): boolean {
    if (project === this.#active || !this.#projects.includes(project)) return false;
    if (!this.isSuspended(project)) this.#sleeping = new Set(this.#sleeping).add(project);
    return true;
  }

  resume(project: WindowProject): boolean {
    if (!this.#projects.includes(project)) return false;
    if (this.isSuspended(project)) {
      const sleeping = new Set(this.#sleeping);
      sleeping.delete(project);
      this.#sleeping = sleeping;
    }
    return true;
  }

  move(project: WindowProject, index: number): void {
    const from = this.#projects.indexOf(project);
    if (from < 0 || !Number.isInteger(index) || index < 0 || index >= this.#projects.length || from === index) return;
    const reordered = [...this.#projects];
    reordered.splice(from, 1);
    reordered.splice(index, 0, project);
    this.#projects = reordered;
  }

  close(project: WindowProject): boolean {
    const index = this.#projects.indexOf(project);
    if (index < 0) return false;
    this.resume(project);
    if (this.#lastHidden === project) this.#lastHidden = null;
    this.#projects = this.#projects.filter((item) => item !== project);
    if (this.#active === project) {
      const neighbor = this.#projects[index] ?? this.#projects[index - 1];
      if (neighbor) this.activate(neighbor);
      else this.#show(null);
    }
    return true;
  }
}
