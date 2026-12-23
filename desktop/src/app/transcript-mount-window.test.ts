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

  const bounds = (items: readonly { id: string }[]) => [items[0]!.id, items.at(-1)!.id];

  it("starts around the reading position and grows down and up in turn", () => {
    const window = createTranscriptMountWindow(() => "40");
    const items = entries(100);
    let time = 0;
    const growOnce = () => window.grow(() => items, () => time += 10);
    window.begin();
    expect(bounds(window.visible(items))).toEqual(["30", "59"]);
    expect(window.reachesEnd).toBe(false);
    growOnce();
    expect(bounds(window.visible(items))).toEqual(["30", "64"]);
    growOnce();
    expect(bounds(window.visible(items))).toEqual(["25", "64"]);
    // Entries arriving on either side stay outside until their turn.
    expect(bounds(window.visible(entries(130, -20)))).toEqual(["25", "64"]);
    window.grow(() => items, () => 0);
    expect(window.complete).toBe(true);
    expect(window.reachesEnd).toBe(true);
    expect(window.visible(items)).toBe(items);
  });

  it("shows appended entries once the end is mounted", () => {
    const window = createTranscriptMountWindow(() => "95");
    let time = 0;
    window.begin();
    expect(bounds(window.visible(entries(100)))).toEqual(["70", "99"]);
    window.grow(() => entries(100), () => time += 10);
    expect(window.reachesEnd).toBe(true);
    expect(bounds(window.visible(entries(103)))).toEqual(["65", "102"]);
  });

  it("falls back to the newest entries when the remembered ones are gone", () => {
    const window = createTranscriptMountWindow(() => "40");
    let time = 0;
    window.begin();
    window.grow(() => entries(100), () => time += 10);
    expect(bounds(window.visible(entries(100, 200)))).toEqual(["270", "299"]);
  });

  it("mounts all entries on demand and short chats at once", () => {
    const window = createTranscriptMountWindow(() => undefined);
    window.begin();
    expect(window.visible(entries(10))).toHaveLength(10);
    window.mountAll();
    expect(window.visible(entries(100))).toHaveLength(100);
  });
});
