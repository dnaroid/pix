import { describe, expect, it, vi } from "vitest";
import { renderMarkdown } from "./markdown";
import { createMarkdownRenderCache, renderMarkdownCached } from "./markdown-render-cache";

describe("Markdown render cache", () => {
  const setup = (limit?: number) => {
    const render = vi.fn((text: string) => `<${text}>`);
    return { render, cache: createMarkdownRenderCache(limit, render) };
  };

  it("returns the same HTML as the uncached renderer", () => {
    const text = "# Title\n\nSee `src/a.ts` and **bold**.";
    expect(renderMarkdownCached(text)).toBe(renderMarkdown(text));
    expect(renderMarkdownCached(text, { headingAnchors: true })).toBe(renderMarkdown(text, { headingAnchors: true }));
  });

  it("renders once per text and option set", () => {
    const { render, cache } = setup();
    cache.render("a"); cache.render("a"); cache.render("a", { remoteImages: false });
    expect(render).toHaveBeenCalledTimes(1);
    for (const options of [{ remoteImages: true }, { headingAnchors: true }, { sourceLineRanges: true }, { documentPath: "wiki/a.md" }]) {
      cache.render("a", options);
    }
    expect(render).toHaveBeenCalledTimes(5);
  });

  it("keeps one entry for a growing streamed reply", () => {
    const { cache } = setup();
    cache.render("settled");
    for (const text of ["H", "He", "Hel", "Hello"]) cache.render(text);
    expect(cache.size).toBe(2);
  });

  it("evicts the least recently used entries and skips oversized ones", () => {
    const { render, cache } = setup(400);
    const text = (name: string) => name.repeat(30);
    const names = ["a", "b", "c", "d", "e", "f"];
    cache.render(text("a"));
    for (const name of names.slice(1)) { cache.render(text(name)); cache.render(text("a")); }
    expect(cache.size).toBeLessThan(names.length);
    render.mockClear();
    cache.render(text("a"));
    expect(render).not.toHaveBeenCalled();
    cache.render(text("b"));
    expect(render).toHaveBeenCalledTimes(1);
    const size = cache.size;
    cache.render("z".repeat(500));
    expect(cache.size).toBe(size);
  });
});
