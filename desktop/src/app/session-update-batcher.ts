import type { SessionNotification, SessionUpdate } from "@agentclientprotocol/sdk";
import {
  applySessionUpdates,
  emptyTranscript,
  finalizeTranscriptActivity,
} from "../lib/transcript";
import type { ActiveSessionState } from "./active-session-state.svelte";

type SessionUpdateBatcherOptions = {
  state: Pick<ActiveSessionState, "sessionId" | "transcript" | "sessionTranscript" | "setSessionTranscript" | "setTranscript">;
  promptEndedAt: (sessionId: string) => number | undefined;
  promptRunning: (sessionId: string) => boolean;
  promptCancellation?: (sessionId: string) => { readonly requested: boolean } | undefined;
  clearPromptEndedAt: (sessionId: string) => void;
  followsLatest: () => boolean;
  scheduleScrollToLatest: () => void;
};

type PendingSessionUpdate = {
  sessionId: string;
  update: SessionUpdate;
  occurredAtMs: number;
  /** Keep the original run's token even if another run starts before paint. */
  cancellation?: { readonly requested: boolean };
};

// A suspended/background window can accumulate much more than one IPC batch.
// Keep replay work bounded so input and painting can run between chunks.
const MAX_UPDATES_PER_FRAME = 128;
// WebKit stops animation frames for hidden/occluded windows. Without a timer
// fallback, background chat state froze until the window was foregrounded.
const BACKGROUND_FLUSH_MS = 250;

export function createSessionUpdateBatcher(options: SessionUpdateBatcherOptions) {
  let pending: PendingSessionUpdate[] = [];
  const pendingCounts = new Map<string, number>();
  let pendingOffset = 0;
  let frame: number | null = null;
  let fallbackTimer: ReturnType<typeof setTimeout> | null = null;
  let generation = 0;
  let disposed = false;
  let visible = true;

  function enqueue(notification: SessionNotification): void {
    if (disposed) return;
    pending.push({
      sessionId: notification.sessionId,
      update: notification.update,
      occurredAtMs: Date.now(),
      cancellation: options.promptCancellation?.(notification.sessionId),
    });
    pendingCounts.set(notification.sessionId, (pendingCounts.get(notification.sessionId) ?? 0) + 1);
    // A throttled WebView must not retain an unbounded queue of raw
    // notifications. Reduce one ordinary batch at the high-water mark;
    // never discard events that might not yet be persisted by ACP.
    if (!visible && pending.length - pendingOffset >= MAX_UPDATES_PER_FRAME * 2) flush();
    else schedule();
  }

  function setVisible(value: boolean): void {
    if (disposed || visible === value) return;
    visible = value;
    cancelScheduled();
    schedule();
  }

  function schedule(): void {
    if (fallbackTimer !== null || pendingOffset === pending.length || disposed) return;
    const scheduledGeneration = generation;
    const run = () => {
      if (scheduledGeneration !== generation || disposed) return;
      flush();
    };
    if (visible) frame = requestAnimationFrame(run);
    fallbackTimer = setTimeout(run, BACKGROUND_FLUSH_MS);
  }

  function cancelScheduled(): void {
    generation++;
    if (frame !== null) cancelAnimationFrame(frame);
    if (fallbackTimer !== null) clearTimeout(fallbackTimer);
    frame = null;
    fallbackTimer = null;
  }

  function flush(): void {
    cancelScheduled();
    const end = Math.min(pendingOffset + MAX_UPDATES_PER_FRAME, pending.length);
    const queued = pending.slice(pendingOffset, end);
    pendingOffset = end;
    if (pendingOffset === pending.length) {
      pending = [];
      pendingOffset = 0;
    } else if ((pendingOffset >= 1024 || !visible) && pendingOffset >= pending.length / 2) {
      // Compact occasionally, not once per frame (which would copy the backlog quadratically).
      pending = pending.slice(pendingOffset);
      pendingOffset = 0;
    }
    if (queued.length === 0) return;

    const activeId = options.state.sessionId;
    const updatesBySession = new Map<string, Array<{ update: SessionUpdate; occurredAtMs: number }>>();
    for (const entry of queued) {
      const remaining = (pendingCounts.get(entry.sessionId) ?? 1) - 1;
      if (remaining > 0) pendingCounts.set(entry.sessionId, remaining);
      else pendingCounts.delete(entry.sessionId);
      // Check at paint time, not admission: Stop also cuts off buffered chunks.
      const update = entry.update;
      if (entry.cancellation?.requested
        && (update.sessionUpdate === "agent_message_chunk" || update.sessionUpdate === "agent_thought_chunk")
        && !update.messageId?.startsWith("pix-system:")) {
        continue;
      }
      const updates = updatesBySession.get(entry.sessionId);
      if (updates) updates.push({ update: entry.update, occurredAtMs: entry.occurredAtMs });
      else updatesBySession.set(entry.sessionId, [{ update: entry.update, occurredAtMs: entry.occurredAtMs }]);
    }

    for (const [sessionId, entries] of updatesBySession) {
      const current = sessionId === activeId
        ? options.state.transcript
        : options.state.sessionTranscript(sessionId) ?? emptyTranscript;
      let next = applySessionUpdates(
        current,
        entries.map((entry) => entry.update),
        entries.map((entry) => entry.occurredAtMs),
      );
      const promptEndedAtMs = options.promptEndedAt(sessionId);
      if (promptEndedAtMs !== undefined && !options.promptRunning(sessionId)) {
        next = finalizeTranscriptActivity(next, promptEndedAtMs);
        // Keep the completion boundary until every queued chunk has been finalized.
        if (!pendingCounts.has(sessionId)) options.clearPromptEndedAt(sessionId);
      }
      options.state.setSessionTranscript(sessionId, next);
      if (sessionId === activeId) options.state.setTranscript(next);
    }

    if (visible && activeId && updatesBySession.has(activeId) && options.followsLatest()) options.scheduleScrollToLatest();
    schedule();
  }

  function reset(): void {
    cancelScheduled();
    pending = [];
    pendingOffset = 0;
    pendingCounts.clear();
  }

  function discardSession(sessionId: string): void {
    pending = pending.slice(pendingOffset).filter((entry) => entry.sessionId !== sessionId);
    pendingOffset = 0;
    pendingCounts.delete(sessionId);
    if (pending.length === 0) reset();
  }

  function dispose(): void {
    disposed = true;
    reset();
  }

  return { setVisible, enqueue, reset, discardSession, dispose };
}
