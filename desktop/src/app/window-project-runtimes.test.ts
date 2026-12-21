import { describe, expect, it, vi } from "vitest";
import { createWindowProjectRuntimes } from "./window-project-runtimes.svelte";
import { WindowProjects } from "./window-projects.svelte";

describe("window project runtimes restore", () => {
  it("creates the selection first, keeps saved order and shows only the selection", () => {
    const projects = new WindowProjects();
    const created: (string | null)[] = [];
    const shown: string[] = [];
    const runtimes = createWindowProjectRuntimes(projects, (owner) => {
      created.push(owner?.path ?? null);
      return { hide: vi.fn(), show: () => { if (owner) shown.push(owner.path); }, dispose: vi.fn() };
    });
    const added = runtimes.restore(["/a", "/b", "/c"], "/b");
    expect(created).toEqual([null, "/b", "/a", "/c"]);
    expect(added.map(({ owner }) => owner.path)).toEqual(["/a", "/c"]);
    expect(projects.projects.map((item) => item.path)).toEqual(["/a", "/b", "/c"]);
    expect(projects.workspace).toBe("/b");
    expect(shown).toEqual(["/b"]);
    expect(runtimes.restore(["/x"], "/y")).toEqual([]);
  });
});
