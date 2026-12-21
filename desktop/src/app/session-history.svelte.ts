import type { AcpClient } from "../lib/acp-client";
import type { LazySessionHistory } from "../lib/acp-client-types";
import { mergeTranscriptHistory, supersedeLiveTranscript } from "../lib/transcript-history";
import {
  applyDeferredToolResult,
  applySessionUpdates,
  emptyTranscript,
  markDeferredToolResults,
  setToolResultLoading,
  type TranscriptState,
} from "../lib/transcript";
import type { ActiveSessionState } from "./active-session-state.svelte";

type SessionHistoryOptions = {
  client: () => AcpClient | null;
  state: ActiveSessionState;
  workspace: () => string;
  ensureRuntime: (client: AcpClient, sessionId: string, workspace: string) => Promise<void>;
  runtimeReady: (sessionId: string) => boolean;
  scheduleScrollToLatest: () => void;
  recoverUnavailableSession: (
    client: AcpClient,
    sessionId: string,
    workspace: string,
  ) => void | Promise<void>;
  reportError: (error: unknown) => void;
  /**
   * Whether a prompt is running in the session. When provided and idle, a
   * never-hydrated live cache is superseded by history instead of merged.
   */
  promptRunning?: (sessionId: string) => boolean;
};

type HistoryRequestOwner = { client: AcpClient; workspace: string; generation: number };

export function createSessionHistory(options: SessionHistoryOptions) {
  let loading = $state(false);
  let generation = 0;
  const loadingToolResults = new Map<string, HistoryRequestOwner>();
  const olderCursorBySessionId = new Map<string, string>();
  const loadingOlderSessionIds = new Map<string, HistoryRequestOwner>();
  const hydrationBySessionId = new Map<string, { promise: Promise<void>; generation: number }>();
  const retainedHydrationBySessionId = new Map<string, number>();
  // Tracked positively: live updates and queued messages create caches for
  // any session, so only these sessions hold their complete history.
  const hydratedSessionIds = new Set<string>();
  const backgroundOwners = new Map<string, object>();

  // Page provenance follows immutable rows, never timestamps or live IDs.
  const pages = new WeakMap<TranscriptState["items"][number], { cursor: string; count: number; tail: boolean }>();

  function rememberPage(transcript: TranscriptState, cursor?: string, tail = true) {
    if (!cursor) return;
    const page = { cursor, count: transcript.items.length, tail };
    for (const item of transcript.items) pages.set(item, page);
  }

  function releaseOlderPages(): void {
    const id = options.state.sessionId;
    if (!id || loading || loadingOlderSessionIds.has(id) || hydrationBySessionId.has(id)) return;
    const { items } = options.state.transcript;
    let offset = 0;
    let cursor: string | undefined;
    while (offset < items.length) {
      const page = pages.get(items[offset]!);
      if (!page || offset + page.count > items.length) break;
      // Keep a useful snapshot. Never split the live turn from the persisted
      // part of the same turn; a late chunk could otherwise create a second row.
      if (page.tail && (items.length - offset - page.count < 32
        || !items.slice(offset + page.count).some(row => row.type === "message" && row.role === "user"))) break;
      // An expanded result or a late update invalidates this entire page.
      if (!items.slice(offset, offset + page.count).every(item => pages.get(item) === page)) break;
      offset += page.count;
      cursor = page.cursor;
    }
    if (!cursor) return;
    olderCursorBySessionId.set(id, cursor);
    options.state.setTranscriptFor(id, { items: items.slice(offset) });
  }

  function needsHydration(sessionId: string): boolean {
    // A cache may contain only the loading placeholder or live updates.
    // Do not replace hydration retained by an accepted send on tab re-entry.
    const pending = hydrationBySessionId.get(sessionId);
    const retained = pending && retainedHydrationBySessionId.get(sessionId) === pending.generation;
    return !hydratedSessionIds.has(sessionId) && !retained;
  }

  function begin(): number {
    loading = true;
    return ++generation;
  }

  function cancel(): void {
    generation += 1;
    loading = false;
    loadingToolResults.clear();
    loadingOlderSessionIds.clear();
  }

  function isCurrent(
    requestClient: AcpClient,
    sessionId: string,
    requestWorkspace: string,
    requestGeneration: number,
  ): boolean {
    return requestClient === options.client()
      && sessionId === options.state.sessionId
      && requestWorkspace === options.workspace()
      && requestGeneration === generation;
  }

  function hydrate(
    requestClient: AcpClient,
    sessionId: string,
    requestWorkspace: string,
    requestGeneration: number,
  ): Promise<void> {
    hydratedSessionIds.delete(sessionId);
    retainedHydrationBySessionId.delete(sessionId);
    const pending = hydrateRequest(requestClient, sessionId, requestWorkspace, requestGeneration)
      .finally(() => {
        if (hydrationBySessionId.get(sessionId)?.promise !== pending) return;
        hydrationBySessionId.delete(sessionId);
        retainedHydrationBySessionId.delete(sessionId);
      });
    hydrationBySessionId.set(sessionId, { promise: pending, generation: requestGeneration });
    return pending;
  }

  function isHydrationCurrent(
    requestClient: AcpClient,
    sessionId: string,
    requestWorkspace: string,
    requestGeneration: number,
  ): boolean {
    if (isCurrent(requestClient, sessionId, requestWorkspace, requestGeneration)) return true;
    return requestClient === options.client()
      && requestWorkspace === options.workspace()
      && retainedHydrationBySessionId.get(sessionId) === requestGeneration
      && hydrationBySessionId.get(sessionId)?.generation === requestGeneration;
  }

  function waitForHydration(sessionId: string): Promise<void> {
    const pending = hydrationBySessionId.get(sessionId);
    if (!pending) return Promise.resolve();
    // A captured submit owns this hydration even after another tab is selected.
    // Close/reset/replacement still invalidate it; only selection may outlive it.
    retainedHydrationBySessionId.set(sessionId, pending.generation);
    return pending.promise;
  }

  async function hydrateRequest(
    requestClient: AcpClient,
    sessionId: string,
    requestWorkspace: string,
    requestGeneration: number,
  ): Promise<void> {
    olderCursorBySessionId.delete(sessionId);
    // An idle session's cached live items (e.g. a queued prompt run in a
    // background tab) are already persisted when this request starts.
    const persistedLiveItems = options.promptRunning && !options.promptRunning(sessionId)
      ? options.state.transcriptFor(sessionId)?.items ?? []
      : null;
    try {
      const history = await requestClient.sessionHistory(sessionId);
      if (!isHydrationCurrent(requestClient, sessionId, requestWorkspace, requestGeneration)) return;
      let loadedTranscript = applySessionUpdates(emptyTranscript, history.updates);
      loadedTranscript = markDeferredToolResults(loadedTranscript, history.deferredToolCallIds);
      if (history.cursor) olderCursorBySessionId.set(sessionId, history.cursor);
      else olderCursorBySessionId.delete(sessionId);

      rememberPage(loadedTranscript, history.endCursor);
      const currentTranscript = options.state.transcriptFor(sessionId) ?? emptyTranscript;
      const nextTranscript = persistedLiveItems
        ? supersedeLiveTranscript(loadedTranscript, currentTranscript, persistedLiveItems)
        : mergeTranscriptHistory(loadedTranscript, currentTranscript);
      options.state.setTranscriptFor(sessionId, nextTranscript);
      hydratedSessionIds.add(sessionId);
      if (options.state.sessionId === sessionId) options.scheduleScrollToLatest();
    } catch (error) {
      if (!isCurrent(requestClient, sessionId, requestWorkspace, requestGeneration)) return;
      const message = error instanceof Error ? error.message : String(error);
      if (message.includes(`session history ${sessionId} is unavailable`)) {
        await options.ensureRuntime(requestClient, sessionId, requestWorkspace);
        if (!isCurrent(requestClient, sessionId, requestWorkspace, requestGeneration)) return;
        if (options.runtimeReady(sessionId)) {
          // Input accepted during startup is not history and must survive an
          // empty/unavailable persisted history response.
          options.state.setSessionTranscript(sessionId, options.state.transcript);
          hydratedSessionIds.add(sessionId);
          loading = false;
          return;
        }

        cancel();
        await options.recoverUnavailableSession(requestClient, sessionId, requestWorkspace);
        return;
      }
      options.reportError(error);
    } finally {
      if (isCurrent(requestClient, sessionId, requestWorkspace, requestGeneration)) loading = false;
    }
  }

  /** Prime an unopened background fork without disturbing active hydration. */
  async function primeBackground(requestClient: AcpClient, sessionId: string, requestWorkspace: string): Promise<boolean> {
    const owner = {};
    backgroundOwners.set(sessionId, owner);
    try {
      const history = await requestClient.sessionHistory(sessionId);
      if (requestClient !== options.client() || requestWorkspace !== options.workspace()
        || backgroundOwners.get(sessionId) !== owner) return false;
      if (!options.state.sessionTranscript(sessionId)) {
        let transcript = applySessionUpdates(emptyTranscript, history.updates);
        transcript = markDeferredToolResults(transcript, history.deferredToolCallIds);
        rememberPage(transcript, history.endCursor);
        if (history.cursor) olderCursorBySessionId.set(sessionId, history.cursor);
        options.state.setSessionTranscript(sessionId, transcript);
        hydratedSessionIds.add(sessionId);
      }
      return true;
    } finally {
      if (backgroundOwners.get(sessionId) === owner) backgroundOwners.delete(sessionId);
    }
  }

  /**
   * Replace a read-only viewer transcript with freshly persisted history.
   * Unlike hydrate it does not merge with cached items (they came from the
   * same file) and does not toggle the loading state.
   */
  async function refreshViewer(requestClient: AcpClient, sessionId: string, requestWorkspace: string): Promise<boolean> {
    const requestGeneration = generation;
    if (loading || hydrationBySessionId.has(sessionId)) return false;
    const history = await requestClient.sessionHistory(sessionId);
    if (!isCurrent(requestClient, sessionId, requestWorkspace, requestGeneration)
      || loading || hydrationBySessionId.has(sessionId)) return false;
    let transcript = applySessionUpdates(emptyTranscript, history.updates);
    transcript = markDeferredToolResults(transcript, history.deferredToolCallIds);
    rememberPage(transcript, history.endCursor);
    if (history.cursor) olderCursorBySessionId.set(sessionId, history.cursor);
    else olderCursorBySessionId.delete(sessionId);
    options.state.setTranscriptFor(sessionId, transcript);
    hydratedSessionIds.add(sessionId);
    return true;
  }

  async function loadOlder(): Promise<boolean> {
    const requestClient = options.client();
    const sessionId = options.state.sessionId;
    const requestWorkspace = options.workspace();
    const requestGeneration = generation;
    if (!requestClient || !sessionId || loading) return false;
    const pending = loadingOlderSessionIds.get(sessionId);
    if (pending && isCurrent(pending.client, sessionId, pending.workspace, pending.generation)) return false;

    let cursor: string | undefined = olderCursorBySessionId.get(sessionId);
    if (!cursor) return false;
    const owner = { client: requestClient, workspace: requestWorkspace, generation: requestGeneration };
    loadingOlderSessionIds.set(sessionId, owner);
    try {
      while (cursor) {
        const history: LazySessionHistory = await requestClient.sessionHistory(sessionId, false, cursor);
        if (!isCurrent(requestClient, sessionId, requestWorkspace, requestGeneration)) return false;

        const previousCursor: string = cursor;
        cursor = history.cursor;
        if (cursor) olderCursorBySessionId.set(sessionId, cursor);
        else olderCursorBySessionId.delete(sessionId);

        let olderTranscript = applySessionUpdates(emptyTranscript, history.updates);
        olderTranscript = markDeferredToolResults(olderTranscript, history.deferredToolCallIds);
        if (olderTranscript.items.length === 0) {
          if (!cursor || cursor === previousCursor) return false;
          continue;
        }

        const currentTranscript = options.state.transcript;
        const nextTranscript = mergeTranscriptHistory(olderTranscript, currentTranscript);
        const count = olderTranscript.items.length;
        if (nextTranscript.items.length === count + currentTranscript.items.length) {
          rememberPage(olderTranscript, previousCursor, false);
        }
        options.state.setTranscript(nextTranscript);
        options.state.setSessionTranscript(sessionId, nextTranscript);
        return true;
      }
      return false;
    } catch (error) {
      if (isCurrent(requestClient, sessionId, requestWorkspace, requestGeneration)) options.reportError(error);
      return false;
    } finally {
      if (loadingOlderSessionIds.get(sessionId) === owner) loadingOlderSessionIds.delete(sessionId);
    }
  }

  async function loadDeferredToolResult(toolCallId: string): Promise<void> {
    const requestClient = options.client();
    const sessionId = options.state.sessionId;
    const requestWorkspace = options.workspace();
    const requestGeneration = generation;
    if (!requestClient || !sessionId) return;
    const tool = options.state.transcript.items.find((item) => item.type === "tool" && item.toolCallId === toolCallId);
    if (tool?.type !== "tool" || !tool.deferredResult) return;
    const key = `${sessionId}\0${toolCallId}`;
    const pending = loadingToolResults.get(key);
    if (pending && isCurrent(pending.client, sessionId, pending.workspace, pending.generation)) return;
    const owner = { client: requestClient, workspace: requestWorkspace, generation: requestGeneration };
    loadingToolResults.set(key, owner);
    options.state.setTranscript(setToolResultLoading(options.state.transcript, toolCallId, true));
    try {
      const update = await requestClient.toolResult(sessionId, toolCallId);
      if (!isCurrent(requestClient, sessionId, requestWorkspace, requestGeneration)) {
        // The tab was left meanwhile: settle the cached copy, which still
        // carries the loading flag, instead of leaving it stuck.
        settleStaleToolResult(requestClient, sessionId, requestWorkspace, key, owner, toolCallId,
          (cached) => applyDeferredToolResult(cached, update));
        return;
      }
      const nextTranscript = applyDeferredToolResult(options.state.transcript, update);
      options.state.setTranscript(nextTranscript);
      options.state.setSessionTranscript(sessionId, nextTranscript);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (isCurrent(requestClient, sessionId, requestWorkspace, requestGeneration)) {
        options.state.setTranscript(setToolResultLoading(options.state.transcript, toolCallId, false, message));
      } else {
        settleStaleToolResult(requestClient, sessionId, requestWorkspace, key, owner, toolCallId,
          (cached) => setToolResultLoading(cached, toolCallId, false, message));
      }
    } finally {
      // Cancellation may already have installed a new request with the same key.
      if (loadingToolResults.get(key) === owner) loadingToolResults.delete(key);
    }
  }

  /**
   * Settle a tool result whose tab was left before it arrived: the cached
   * copy still carries the loading flag. A newer request for the same tool,
   * an already loaded body, or a closed/reset session (no cache) wins.
   */
  function settleStaleToolResult(
    requestClient: AcpClient,
    sessionId: string,
    requestWorkspace: string,
    key: string,
    owner: HistoryRequestOwner,
    toolCallId: string,
    update: (cached: TranscriptState) => TranscriptState,
  ): void {
    if (requestClient !== options.client() || requestWorkspace !== options.workspace()) return;
    const newer = loadingToolResults.get(key);
    if (newer && newer !== owner) return;
    const cached = options.state.transcriptFor(sessionId);
    const tool = cached?.items.find((item) => item.type === "tool" && item.toolCallId === toolCallId);
    if (!cached || tool?.type !== "tool" || !tool.deferredResult) return;
    options.state.setTranscriptFor(sessionId, update(cached));
  }

  function markFullyLoaded(sessionId = options.state.sessionId): void {
    if (sessionId) {
      olderCursorBySessionId.delete(sessionId);
      hydratedSessionIds.add(sessionId);
    }
  }

  function captureRollback(sessionId: string): () => void {
    const hydrated = hydratedSessionIds.has(sessionId);
    const cursor = olderCursorBySessionId.get(sessionId);
    return () => {
      if (hydrated) hydratedSessionIds.add(sessionId);
      if (cursor) olderCursorBySessionId.set(sessionId, cursor);
    };
  }

  function forget(sessionId: string): void {
    hydratedSessionIds.delete(sessionId);
    backgroundOwners.delete(sessionId);
    retainedHydrationBySessionId.delete(sessionId);
    olderCursorBySessionId.delete(sessionId);
    loadingOlderSessionIds.delete(sessionId);
    for (const key of loadingToolResults.keys()) {
      if (key.startsWith(`${sessionId}\0`)) loadingToolResults.delete(key);
    }
    // Invalidate an active history request even if this ID is reopened before
    // its previous page or hydration completes.
    if (options.state.sessionId === sessionId) cancel();
  }

  function reset(): void {
    hydratedSessionIds.clear();
    backgroundOwners.clear();
    cancel();
    retainedHydrationBySessionId.clear();
    hydrationBySessionId.clear();
    olderCursorBySessionId.clear();
  }

  return {
    get olderCursorCount() { return olderCursorBySessionId.size; },
    get loading() { return loading; },
    get generation() { return generation; },
    begin,
    cancel,
    isCurrent,
    needsHydration,
    hydrate,
    primeBackground,
    refreshViewer,
    waitForHydration,
    loadOlder,
    releaseOlderPages,
    loadDeferredToolResult,
    markFullyLoaded,
    captureRollback,
    forget,
    reset,
  };
}
