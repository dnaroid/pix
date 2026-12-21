import { untrack } from "svelte";
import type { WindowProject, WindowProjects } from "./window-projects.svelte";

type Runtime = { hide(): void; show?(): void; dispose(): void };

/** The empty picker and legacy window have no fixed owner. No component owns a runtime. */
export function createWindowProjectRuntimes<T extends Runtime>(
  projects: WindowProjects, create: (owner: WindowProject | null) => T,
) {
  const runtimes = new Map<WindowProject, T>();
  let initial: T | undefined = untrack(() => create(null));
  let disposed = false;

  function active(): T {
    const owner = projects.active;
    if (!owner) return initial!;
    return runtimes.get(owner)!;
  }

  function all(): T[] {
    if (disposed) return [];
    const owners = projects.projects;
    return initial ? [initial] : owners.map((owner) => runtimes.get(owner)!);
  }

  function open(path: string): T {
    if (disposed) throw new Error("Project switching is unavailable");
    const previous = active();
    const owner = projects.open(path, { prepare: (owner) => {
      runtimes.set(owner, untrack(() => create(owner)));
    } });
    const next = runtimes.get(owner)!;
    if (previous !== next) {
      previous.hide();
      next.show?.();
    }
    if (initial) {
      initial.dispose();
      initial = undefined;
    }
    return next;
  }

  /** Seed the selection first, then the other projects in saved order as hidden runtimes. */
  function restore(paths: readonly string[], selected: string): { owner: WindowProject; runtime: T }[] {
    if (disposed || !paths.includes(selected)) return [];
    open(selected);
    const added = paths.flatMap((path) => {
      const owner = projects.add(path, (owner) => runtimes.set(owner, untrack(() => create(owner))));
      return owner ? [{ owner, runtime: runtimes.get(owner)! }] : [];
    });
    const active = projects.active;
    if (active) projects.move(active, paths.indexOf(selected));
    return added;
  }

  /** The owner has confirmed shutdown. Shows the neighbor, or the empty picker. */
  function close(owner: WindowProject): boolean {
    const runtime = runtimes.get(owner);
    if (disposed || !runtime) return false;
    const shown = projects.active === owner;
    if (!projects.close(owner)) return false;
    runtimes.delete(owner);
    if (!projects.projects.length) initial = untrack(() => create(null));
    if (shown) active().show?.();
    runtime.dispose();
    return true;
  }

  function dispose() {
    if (disposed) return;
    const current = all();
    disposed = true;
    for (const runtime of current) runtime.dispose();
    runtimes.clear();
    initial = undefined;
  }

  return {
    active, all, open, restore, close, dispose,
    forWorkspace(path: string) {
      const owner = projects.projects.find((item) => item.path === path);
      return owner && runtimes.get(owner);
    },
  };
}
