import { tick } from "svelte";
import {
  restoreTranscriptViewportAnchor,
  transcriptViewportAnchor,
  type TranscriptViewportAnchor,
} from "../lib/transcript-viewport-anchor";
import type { TranscriptPositions } from "./project-view-memory";
import { createTranscriptMountWindow } from "./transcript-mount-window.svelte";

const BOTTOM_THRESHOLD_PX = 24;

type TranscriptScrollOptions = {
  activeSessionId: () => string | null;
  pane: () => HTMLDivElement | null;
  content: () => HTMLDivElement | null;
  /** Open session tabs; saved positions for closed tabs are dropped on activation. */
  openSessionIds?: () => Iterable<string>;
};

type ScrollMetrics = Pick<HTMLDivElement, "clientHeight" | "scrollHeight" | "scrollTop">;

export function reconcileTranscriptResize(
  followsLatest: boolean,
  pane: ScrollMetrics,
): { followsLatest: boolean; scrollToLatest: boolean } {
  // display:none has no useful scroll geometry. In particular, a hidden pane
  // must not make a reader who scrolled up appear to be at the bottom.
  if (pane.clientHeight === 0) return { followsLatest, scrollToLatest: false };
  // Preserve follow mode across content growth: the resize has already moved
  // the bottom, so recomputing from the old scrollTop would turn it off before
  // the scheduled scroll can catch up.
  if (followsLatest) return { followsLatest: true, scrollToLatest: true };

  // A collapsed tool block can clamp scrollTop to the bottom (including zero
  // when overflow disappears) without emitting a scroll event.
  const isNearBottom = pane.scrollHeight - pane.scrollTop - pane.clientHeight <= BOTTOM_THRESHOLD_PX;
  return { followsLatest: isNearBottom, scrollToLatest: false };
}

export function createTranscriptScrollController(options: TranscriptScrollOptions) {
  let followsLatest = $state(true);
  let frame = 0;
  let visible = true;
  let restorePending = $state(false);
  let savedScrollTop = 0;
  // Heights of entries never shown in a new view are estimates, so an entry is
  // a more exact reading position than the offset, which stays as a fallback.
  let savedAnchor: TranscriptViewportAnchor | undefined;
  const mountWindow = createTranscriptMountWindow(() => followsLatest ? undefined : savedAnchor?.id);
  // The entry kept in place while heights above it change, until the reader scrolls.
  let held: { pane: HTMLDivElement; anchor: TranscriptViewportAnchor; scrollTop: number } | undefined;
  let activatedSessionId: string | null | undefined;
  let scrollRevision = 0;
  let latestPendingRevision: number | undefined;
  let sessionPositions: TranscriptPositions = new Map();
  let lastScroll = snapshotScroll();

  function snapshotScroll() {
    const pane = options.pane();
    return pane ? {
      pane,
      clientHeight: pane.clientHeight,
      scrollHeight: pane.scrollHeight,
      scrollTop: pane.scrollTop,
    } : undefined;
  }

  function saveReadingPosition(): void {
    const pane = options.pane();
    if (!visible || restorePending || !pane?.clientHeight) return;
    savedScrollTop = pane.scrollTop;
    savedAnchor = followsLatest ? undefined : readingAnchor(pane);
  }

  /** Reuse the held entry while nobody scrolled, so corrections never accumulate. */
  function readingAnchor(pane: HTMLDivElement): TranscriptViewportAnchor | undefined {
    if (held?.pane === pane && held.scrollTop === pane.scrollTop) return held.anchor;
    return transcriptViewportAnchor(pane);
  }

  function restoreAnchor(pane: HTMLDivElement, anchor: TranscriptViewportAnchor | undefined): boolean {
    const restored = anchor !== undefined && restoreTranscriptViewportAnchor(pane, anchor);
    held = restored ? { pane, anchor, scrollTop: pane.scrollTop } : undefined;
    return restored;
  }

  /**
   * Keep the live edge or the reader's entry in place across a content change.
   * WebKit has no scroll anchoring. Recording the write in `lastScroll` keeps
   * handleScroll able to tell a following reader's upward scroll from it.
   */
  function holdPosition(change?: () => void): void {
    const pane = options.pane();
    if (!pane?.clientHeight || !visible || restorePending) {
      change?.();
      return;
    }
    const anchor = followsLatest ? undefined : readingAnchor(pane);
    change?.();
    if (followsLatest) pane.scrollTop = pane.scrollHeight;
    else restoreAnchor(pane, anchor);
    lastScroll = snapshotScroll();
  }

  /** Mount one frame's worth of the entries still missing around the mounted ones. */
  function mountMissing(items: () => readonly { readonly id: string }[]): void {
    holdPosition(() => mountWindow.grow(items));
  }

  /** Navigation needs its target in the DOM now. */
  function mountAllEntries(): void {
    if (!mountWindow.complete) holdPosition(mountWindow.mountAll);
  }

  /** Follow the live edge; newer entries may still be missing below the reader. */
  function followLatest(): void {
    followsLatest = true;
    if (!mountWindow.reachesEnd) mountWindow.begin();
  }

  function isNearBottom(): boolean {
    const pane = options.pane();
    if (!pane) return true;
    if (!mountWindow.reachesEnd) return false;
    return pane.scrollHeight - pane.scrollTop - pane.clientHeight <= BOTTOM_THRESHOLD_PX;
  }

  function handleScroll(): void {
    // Sending clears the composer and appends an attachment preview in the
    // same render. Its layout/queued scrolls must not cancel explicit follow
    // before tick completes, or later image decoding will no longer follow.
    if (!visible || restorePending || !options.pane()?.clientHeight) return;
    if (latestPendingRevision === scrollRevision) return;
    const current = snapshotScroll()!;
    const previous = lastScroll?.pane === current.pane ? lastScroll : undefined;
    const geometryChanged = previous !== undefined
      && (previous.clientHeight !== current.clientHeight || previous.scrollHeight !== current.scrollHeight);
    // Composer growth reduces the viewport before ResizeObserver's follow
    // frame. A layout scroll event at the old offset is not a reader moving
    // upward. Keep following, but still honor an actual upward scroll.
    const layoutMovedBottom = geometryChanged && current.scrollTop >= previous!.scrollTop;
    const waitingAtSameOffset = frame !== 0 && current.scrollTop === previous?.scrollTop;
    if (followsLatest && (layoutMovedBottom || waitingAtSameOffset)) {
      scheduleScrollToLatest();
    } else {
      followsLatest = isNearBottom();
    }
    lastScroll = current;
  }

  // Called before the workbench changes display:none, while the old pane still
  // has valid geometry. Ignore hide/show scroll events until restoration runs.
  function setVisible(nextVisible: boolean): void {
    if (visible === nextVisible) return;
    if (!nextVisible) {
      saveReadingPosition();
      held = undefined;
      lastScroll = undefined;
      clearHighlight();
      if (frame) cancelAnimationFrame(frame);
      frame = 0;
    }
    visible = nextVisible;
    restorePending = true;
    if (visible) scheduleScrollToLatest();
  }

  // Session tabs share one pane. Save the outgoing reader state before DOM
  // replacement, never overwriting it with hidden or not-yet-restored geometry.
  function activateSession(sessionId: string | null, positions = sessionPositions): void {
    if (activatedSessionId === sessionId && positions === sessionPositions) return;
    if (activatedSessionId !== undefined) {
      saveReadingPosition();
      sessionPositions.set(activatedSessionId, { followsLatest, scrollTop: savedScrollTop, anchor: savedAnchor });
    }
    clearHighlight();
    held = undefined;
    lastScroll = undefined;
    sessionPositions = positions;
    activatedSessionId = sessionId;
    pruneClosedSessionPositions(sessionId);
    scrollRevision += 1;
    if (frame) cancelAnimationFrame(frame);
    frame = 0;
    const position = sessionPositions.get(sessionId);
    followsLatest = position?.followsLatest ?? true;
    savedScrollTop = position?.scrollTop ?? 0;
    savedAnchor = position?.anchor;
    mountWindow.begin();
    restorePending = true;
    scheduleScrollToLatest();
  }

  // Every activation runs after tab close/workspace switches settle, so the map
  // stays bounded by open tabs instead of every session visited this run.
  function pruneClosedSessionPositions(incoming: string | null): void {
    if (!options.openSessionIds) return;
    const open = new Set<string | null>(options.openSessionIds());
    open.add(incoming);
    for (const id of sessionPositions.keys()) {
      if (!open.has(id)) sessionPositions.delete(id);
    }
  }

  function jumpToLatest(): void {
    scrollRevision += 1;
    followLatest();
    scheduleScrollToLatest();
  }

  function applyScrollPosition(pane: HTMLDivElement): void {
    if (followsLatest) pane.scrollTop = pane.scrollHeight;
    else if (!restoreAnchor(pane, savedAnchor)) pane.scrollTop = savedScrollTop;
    lastScroll = snapshotScroll();
    restorePending = false;
    // content-visibility and media layout can expose taller content during
    // the write itself. Do not assume the estimated bottom was the live edge:
    // keep a follow frame pending so its queued, stationary scroll event cannot
    // disable following before ResizeObserver has a chance to catch up.
    if (followsLatest && !isNearBottom()) scheduleScrollToLatest();
  }

  function scheduleScrollToLatest(): void {
    // Coalesce stream/resize notifications without moving a pending scroll to
    // the next frame. Otherwise continuous updates can starve the live edge.
    if (!visible || (!followsLatest && !restorePending) || frame) return;
    const sessionId = options.activeSessionId();
    frame = requestAnimationFrame(() => {
      frame = 0;
      if (sessionId !== options.activeSessionId()) return;
      if (!visible || (!followsLatest && !restorePending)) return;
      const pane = options.pane();
      // A show frame can run before layout is usable; ResizeObserver retries.
      if (!pane?.clientHeight) return;
      applyScrollPosition(pane);
    });
  }

  async function scrollToLatest(): Promise<void> {
    // Calls to this method come from explicit user/application actions such as
    // sending a prompt. Those actions should bring the conversation back to the
    // live edge even when the user had previously scrolled up.
    followLatest();
    const sessionId = options.activeSessionId();
    const revision = ++scrollRevision;
    latestPendingRevision = revision;
    await tick();
    if (latestPendingRevision === revision) latestPendingRevision = undefined;
    if (revision !== scrollRevision || sessionId !== options.activeSessionId()) return;
    const pane = options.pane();
    if (visible && pane?.clientHeight) {
      applyScrollPosition(pane);
    }
  }

  function scrollElementIntoView(target: HTMLElement): void {
    scrollRevision += 1;
    followsLatest = false;
    restorePending = false;
    held = undefined; // a correction would interrupt the smooth scroll below
    if (frame) {
      cancelAnimationFrame(frame);
      frame = 0;
    }
    target.scrollIntoView({ behavior: "smooth", block: "center" });
  }

  const HIGHLIGHT_MS = 1600;
  let highlighted: HTMLElement | undefined;
  let highlightTimer: ReturnType<typeof setTimeout> | undefined;

  function clearHighlight(): void {
    if (highlightTimer) clearTimeout(highlightTimer);
    highlightTimer = undefined;
    highlighted?.removeAttribute("data-transcript-highlight");
    highlighted = undefined;
  }

  /** Briefly mark a revealed entry so the reader finds it after scrolling. */
  function highlightElement(target: HTMLElement): void {
    clearHighlight();
    highlighted = target;
    target.setAttribute("data-transcript-highlight", "");
    highlightTimer = setTimeout(clearHighlight, HIGHLIGHT_MS);
  }

  function scrollToEntry(entryId: string): void {
    mountAllEntries();
    const target = options.pane()?.querySelector<HTMLElement>(
      `[data-transcript-entry-id="${CSS.escape(entryId)}"]`,
    );
    if (target) scrollElementIntoView(target);
  }

  /**
   * Expand a collapsed activity group and scroll to one entry inside it.
   * Resolves false when the pane, session or group changed or is missing.
   */
  async function revealActivityEntry(groupId: string, entryId: string): Promise<boolean> {
    mountAllEntries();
    const revision = scrollRevision;
    const pane = options.pane();
    const sessionId = options.activeSessionId();
    const group = pane?.querySelector<HTMLElement>(`[data-transcript-entry-id="${CSS.escape(groupId)}"]`);
    if (!pane || !group) return false;
    if (group instanceof HTMLDetailsElement && !group.open) {
      // bind:open updates on the toggle event; entries render after that.
      await new Promise<void>((resolve) => {
        const done = () => { clearTimeout(timer); group.removeEventListener("toggle", done); resolve(); };
        const timer = setTimeout(done, 250);
        group.addEventListener("toggle", done);
        group.open = true;
      });
      await tick();
    }
    if (revision !== scrollRevision || pane !== options.pane() || sessionId !== options.activeSessionId() || !group.isConnected) return false;
    const entry = group.querySelector<HTMLElement>(`[data-activity-entry-id="${CSS.escape(entryId)}"]`);
    const target = entry ?? group;
    scrollElementIntoView(target);
    highlightElement(target);
    return true;
  }

  $effect(() => {
    const pane = options.pane();
    const content = options.content();
    if (!pane || typeof ResizeObserver === "undefined") return;
    if (lastScroll?.pane !== pane) lastScroll = snapshotScroll();
    let connected = true;
    const observer = new ResizeObserver(() => {
      if (!connected || !visible || pane !== options.pane() || !pane.clientHeight) return;
      if (restorePending) {
        scheduleScrollToLatest();
        return;
      }
      const reconciliation = reconcileTranscriptResize(followsLatest, pane);
      followsLatest = reconciliation.followsLatest && (followsLatest || mountWindow.reachesEnd);
      if (reconciliation.scrollToLatest) scheduleScrollToLatest();
      // Entries above take their real height only once laid out, before paint.
      else if (held && !followsLatest) holdPosition();
    });
    observer.observe(pane);
    if (content) observer.observe(content);
    return () => {
      connected = false;
      observer.disconnect();
    };
  });

  function dispose(): void {
    clearHighlight();
    held = undefined;
    scrollRevision += 1;
    sessionPositions.clear();
    if (!frame) return;
    cancelAnimationFrame(frame);
    frame = 0;
  }

  return {
    get savedSessionCount() { return sessionPositions.size; },
    get followsLatest() { return followsLatest; },
    get restoring() { return restorePending; },
    mountWindow,
    mountMissing,
    activateSession,
    setVisible,
    handleScroll,
    jumpToLatest,
    scheduleScrollToLatest,
    scrollToLatest,
    scrollToEntry,
    revealActivityEntry,
    dispose,
  };
}
