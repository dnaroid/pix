import { describe, expect, it } from "vitest";
import { WindowProjects } from "./window-projects.svelte";

describe("WindowProjects", () => {
  it("seeds only the restored project and keeps activation independent of order", () => {
    const window = new WindowProjects();
    window.restore("");
    expect(window.workspace).toBe("");
    expect(() => window.open("relative")).toThrow();
    window.restore("/one/app");
    const a = window.active!;
    const firstView = window.viewVersion;
    expect(window.open(a.path)).toBe(a);
    expect(window.viewVersion).toBe(firstView);
    const b = window.open("/two/app");
    expect(window.open(a.path)).toBe(a);
    expect(window.projects).toEqual([a, b]);
    expect(window.viewVersion).toBe(firstView + 2);
  });

  it("adds restored background projects without showing them or duplicating paths", () => {
    const window = new WindowProjects();
    const a = window.open("/a");
    const version = window.viewVersion;
    const prepared: string[] = [];
    const b = window.add("/b", (owner) => prepared.push(owner.path))!;
    expect(window.add("/a", () => prepared.push("dup"))).toBeNull();
    expect(window.add("rel", () => prepared.push("rel"))).toBeNull();
    expect(prepared).toEqual(["/b"]);
    expect(window.projects).toEqual([a, b]);
    expect(window.active).toBe(a);
    expect(window.viewVersion).toBe(version);
  });

  it("only suspends background projects and forgets closed handles", () => {
    const window = new WindowProjects();
    const a = window.open("/a");
    const b = window.open("/b");
    expect(window.suspend(b)).toBe(false);
    expect(window.suspend(a)).toBe(true);
    expect(window.isSuspended(a)).toBe(true);
    expect(window.activate(a)).toBe(true);
    expect(window.isSuspended(a)).toBe(false);
    window.suspend(b);
    window.close(b);
    expect(window.isSuspended(b)).toBe(false);
    const reopened = window.open(b.path);
    expect(reopened.openVersion).not.toBe(b.openVersion);
    expect(window.close(b)).toBe(false);
    expect(window.activate(b)).toBe(false);
    expect(window.suspend(b)).toBe(false);
    expect(window.resume(b)).toBe(false);
    expect(window.active).toBe(reopened);
  });

  it("selects a neighbor on close, then empties the window", () => {
    const window = new WindowProjects();
    const a = window.open("/a");
    const b = window.open("/b");
    const c = window.open("/c");
    window.activate(b);
    window.close(b);
    expect(window.active).toBe(c);
    window.close(c);
    expect(window.active).toBe(a);
    window.close(a);
    expect(window.workspace).toBe("");
    expect(window.projects).toEqual([]);
  });

  it("does not accept an equivalent handle from another window or a replaced opening", () => {
    const window = new WindowProjects();
    const a = window.open("/a");
    expect(window.activate(new WindowProjects().open("/a"))).toBe(false);
    const moved = window.open("/moved", { replaceActive: true, relocateFrom: a.path });
    expect(moved.id).toBe(a.id);
    expect(moved.openVersion).not.toBe(a.openVersion);
    expect(window.activate(a)).toBe(false);
    const next = window.open("/next", { replaceActive: true });
    expect(next.id).not.toBe(moved.id);
    expect(window.projects).toEqual([next]);
  });
});
