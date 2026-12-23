import { flushSync } from "svelte";

type Entry = { readonly id: string };

const INITIAL_ENTRIES = 30;
const ENTRIES_ABOVE_ANCHOR = 10;
const STEP_ENTRIES = 5;
const FRAME_BUDGET_MS = 8;

/**
 * Which contiguous slice of the transcript is mounted. A fresh view starts with
 * the entries around the reading position, or the newest ones without it, and
 * grows in both directions over the following frames.
 */
export function createTranscriptMountWindow(anchorId: () => string | undefined) {
  let complete = $state(true);
  let reachesEnd = $state(true);
  let firstId = $state<string>();
  let lastId = $state<string>();
  let initialAnchorId: string | undefined;
  let growDown = true;

  function range(items: readonly Entry[]): { start: number; end: number } {
    if (complete) return { start: 0, end: items.length };
    const indexOf = (id: string | undefined) => id === undefined ? -1 : items.findIndex((item) => item.id === id);
    const first = indexOf(firstId);
    const last = reachesEnd ? -1 : indexOf(lastId);
    const anchor = first >= 0 && (reachesEnd || last >= 0) ? -1 : indexOf(initialAnchorId);
    let end = items.length;
    if (last >= 0) end = last + 1;
    else if (!reachesEnd && anchor >= 0) end = Math.min(end, anchor - ENTRIES_ABOVE_ANCHOR + INITIAL_ENTRIES);
    if (first >= 0 && first < end) return { start: first, end };
    const tail = end - INITIAL_ENTRIES;
    return { start: Math.max(0, anchor < 0 ? tail : Math.min(tail, anchor - ENTRIES_ABOVE_ANCHOR)), end };
  }

  return {
    get complete() { return complete; },
    /** False while newer entries are missing, so the mounted bottom is not the live edge. */
    get reachesEnd() { return reachesEnd; },
    visible<T extends Entry>(items: readonly T[]): readonly T[] {
      const { start, end } = range(items);
      return start > 0 || end < items.length ? items.slice(start, end) : items;
    },
    begin(): void {
      initialAnchorId = anchorId();
      firstId = undefined;
      lastId = undefined;
      growDown = true;
      reachesEnd = initialAnchorId === undefined;
      complete = false;
    },
    /** Mount as many missing entries as fit into one frame, alternating sides. */
    grow(items: () => readonly Entry[], now: () => number = () => performance.now()): void {
      const deadline = now() + FRAME_BUDGET_MS;
      do {
        const current = items();
        let { start, end } = range(current);
        const down = end < current.length && (growDown || start === 0);
        if (down) end = Math.min(current.length, end + STEP_ENTRIES);
        else start = Math.max(0, start - STEP_ENTRIES);
        growDown = !down;
        firstId = current[start]?.id;
        lastId = current[end - 1]?.id;
        reachesEnd = end === current.length;
        complete = reachesEnd && start === 0;
        flushSync();
      } while (!complete && now() < deadline);
    },
    mountAll(): void {
      if (complete) return;
      reachesEnd = true;
      complete = true;
      flushSync();
    },
  };
}

export type TranscriptMountWindow = ReturnType<typeof createTranscriptMountWindow>;
