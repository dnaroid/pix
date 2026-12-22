import { flushSync } from "svelte";

type Entry = { readonly id: string };

const INITIAL_ENTRIES = 30;
const ENTRIES_ABOVE_ANCHOR = 10;
const STEP_ENTRIES = 5;
const FRAME_BUDGET_MS = 8;

/**
 * Which tail of the transcript is mounted. A fresh view starts with the entries
 * around the reading position and grows upward over the following frames.
 */
export function createTranscriptMountWindow(anchorId: () => string | undefined) {
  let complete = $state(true);
  let firstId = $state<string>();
  let initialAnchorId: string | undefined;

  function startIndex(items: readonly Entry[]): number {
    if (complete) return 0;
    const first = firstId === undefined ? -1 : items.findIndex((item) => item.id === firstId);
    if (first >= 0) return first;
    const tail = items.length - INITIAL_ENTRIES;
    const anchor = initialAnchorId === undefined ? -1 : items.findIndex((item) => item.id === initialAnchorId);
    return Math.max(0, anchor < 0 ? tail : Math.min(tail, anchor - ENTRIES_ABOVE_ANCHOR));
  }

  return {
    get complete() { return complete; },
    /** Entries stay contiguous to the end, so only the start is ever missing. */
    visible<T extends Entry>(items: readonly T[]): readonly T[] {
      const start = startIndex(items);
      return start ? items.slice(start) : items;
    },
    begin(): void {
      initialAnchorId = anchorId();
      firstId = undefined;
      complete = false;
    },
    /** Mount as many earlier entries as fit into one frame. */
    grow(items: () => readonly Entry[], now: () => number = () => performance.now()): void {
      const deadline = now() + FRAME_BUDGET_MS;
      do {
        const current = items();
        const start = Math.max(0, startIndex(current) - STEP_ENTRIES);
        if (start === 0) complete = true;
        else firstId = current[start]!.id;
        flushSync();
      } while (!complete && now() < deadline);
    },
    mountAll(): void {
      if (complete) return;
      complete = true;
      flushSync();
    },
  };
}

export type TranscriptMountWindow = ReturnType<typeof createTranscriptMountWindow>;
