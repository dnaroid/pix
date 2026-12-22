import { describe, expect, it } from "vitest";
import { createTranscriptMountWindow } from "./transcript-mount-window.svelte";

const entries = (count: number, from = 0) => Array.from({ length: count }, (_, i) => ({ id: String(from + i) }));

describe("transcript mount window", () => {
  it("mounts everything until a view begins", () => {
    const items = entries(100);
    expect(createTranscriptMountWindow(() => undefined).visible(items)).toBe(items);
  });

  it("starts with the tail and grows upward within the frame budget", () => {
    const window = createTranscriptMountWindow(() => undefined);
    const items = entries(100);
    window.begin();
    expect(window.visible(items)[0]!.id).toBe("70");
    let time = 0;
    window.grow(() => items, () => time += 5); // one more step fits the 8 ms budget
    expect(window.visible(items)[0]!.id).toBe("60");
    expect(window.visible(items).at(-1)!.id).toBe("99");
    window.grow(() => items, () => 0);
    expect(window.complete).toBe(true);
    expect(window.visible(items)).toBe(items);
  });

  it("covers the reading position and keeps its start when entries arrive on either side", () => {
    const window = createTranscriptMountWindow(() => "40");
    window.begin();
    expect(window.visible(entries(100))[0]!.id).toBe("30");
    let time = 0;
    window.grow(() => entries(100), () => time += 10);
    expect(window.visible(entries(100))[0]!.id).toBe("25");
    expect(window.visible(entries(130, -20))[0]!.id).toBe("25");
  });

  it("mounts all entries on demand and short chats at once", () => {
    const window = createTranscriptMountWindow(() => undefined);
    window.begin();
    expect(window.visible(entries(10))).toHaveLength(10);
    window.mountAll();
    expect(window.visible(entries(100))).toHaveLength(100);
  });
});
