import { describe, expect, it, vi } from "vitest";
import { createPromptComposerHistoryController } from "./prompt-composer-history-controller.svelte";

type Options = Parameters<typeof createPromptComposerHistoryController>[0];

function setup(history: readonly string[] = ["newest", "middle", "oldest"], overrides: Partial<Options> = {}) {
  let text = "";
  let context: string | undefined = "session-1";
  const load = vi.fn(async () => history);
  const controller = createPromptComposerHistoryController({
    promptText: () => text,
    contextKey: () => context,
    enabled: () => true,
    load,
    replacePromptText: async (value) => { text = value; },
    ...overrides,
  });
  const press = async (key: "ArrowUp" | "ArrowDown", caret = key === "ArrowUp" ? 0 : text.length) => {
    const event = { key, preventDefault: vi.fn(), shiftKey: false, ctrlKey: false, altKey: false, metaKey: false, isComposing: false } as unknown as KeyboardEvent;
    const handled = controller.handleKeydown(event, { selectionStart: caret, selectionEnd: caret } as HTMLTextAreaElement);
    await Promise.resolve();
    await Promise.resolve();
    return handled;
  };
  return {
    controller, load, press,
    get text() { return text; },
    set text(value: string) { text = value; },
    setContext(value: string | undefined) { context = value; },
  };
}

describe("composer shell-like prompt history", () => {
  it("walks older with Up and back to the draft with Down", async () => {
    const ctx = setup();
    expect(await ctx.press("ArrowUp")).toBe(true);
    expect(ctx.text).toBe("newest");
    await ctx.press("ArrowUp");
    await ctx.press("ArrowUp");
    expect(ctx.text).toBe("oldest");
    await ctx.press("ArrowUp");
    expect(ctx.text).toBe("oldest");
    await ctx.press("ArrowDown");
    expect(ctx.text).toBe("middle");
    await ctx.press("ArrowDown");
    await ctx.press("ArrowDown");
    expect(ctx.text).toBe("");
    expect(ctx.controller.navigating).toBe(false);
  });

  it("restores a typed draft when recall started with the caret at the start", async () => {
    const ctx = setup();
    ctx.text = "draft";
    expect(await ctx.press("ArrowUp", 3)).toBe(false);
    await ctx.press("ArrowUp", 0);
    expect(ctx.text).toBe("newest");
    await ctx.press("ArrowDown");
    expect(ctx.text).toBe("draft");
  });

  it("ignores Down outside navigation and stops navigating after an edit", async () => {
    const ctx = setup();
    expect(await ctx.press("ArrowDown")).toBe(false);
    await ctx.press("ArrowUp");
    ctx.text = "newest!";
    expect(await ctx.press("ArrowDown")).toBe(false);
    expect(ctx.text).toBe("newest!");
  });

  it("lets arrows move the caret inside a multi-line recalled entry", async () => {
    const ctx = setup(["line 1\nline 2", "older"]);
    await ctx.press("ArrowUp");
    expect(ctx.text).toBe("line 1\nline 2");
    expect(await ctx.press("ArrowUp", ctx.text.length)).toBe(false);
    expect(await ctx.press("ArrowUp", 2)).toBe(true);
    expect(ctx.text).toBe("older");
  });

  it("drops a stale load after the conversation changes", async () => {
    let resolve!: (entries: string[]) => void;
    const ctx = setup([], { load: () => new Promise((done) => { resolve = done; }) });
    await ctx.press("ArrowUp");
    ctx.setContext("session-2");
    resolve(["newest"]);
    await Promise.resolve();
    await Promise.resolve();
    expect(ctx.text).toBe("");
  });
});
