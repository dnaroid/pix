import { invoke, isTauri } from "@tauri-apps/api/core";
import { getCurrentWebviewWindow } from "@tauri-apps/api/webviewWindow";
import { createFailureStreakReporter } from "./diagnostic-logging";

type Options = {
  isSessionVisible: (sessionId: string | null) => boolean;
  publish?: (attention: boolean, sessionId: string | null, icon?: string) => Promise<unknown>;
  activateSession?: (sessionId: string) => void | Promise<void>;
  /** Base64 PNG project badge shown as its own menu-bar icon while attention is active. */
  projectBadge?: () => Promise<string | undefined>;
  /** Handled publish failures; repeats are suppressed until the next success. */
  reportWarning?: (label: string, error: unknown) => void;
};

/** First retry after a failed publish; doubles per failure up to the cap. */
export const TRAY_ATTENTION_RETRY_MS = 2_000;
export const TRAY_ATTENTION_RETRY_MAX_MS = 60_000;

/** Window-owned unseen events and pause state; the native host combines all live windows. */
export function createDesktopTrayAttention(options: Options) {
  const unseen = new Set<string | null>();
  let paused: ReadonlySet<string> = new Set();
  const publish = options.publish ?? ((attention: boolean, sessionId: string | null, icon?: string) => isTauri()
    ? invoke("desktop_set_tray_attention", { attention, sessionId, icon })
    : Promise.resolve());

  async function badge(): Promise<string | undefined> {
    try {
      return await options.projectBadge?.();
    } catch (error) {
      // The project badge is decoration; attention itself is still published.
      options.reportWarning?.("tray:project-badge", error);
      return undefined;
    }
  }
  // Unseen entries retain priority; otherwise the first paused session owns the icon.
  // Null is window-only attention; undefined means there is no attention at all.
  type Target = string | null | undefined;
  let desired: Target;
  let badgeRevision = 0;
  // A reloaded webview can inherit native attention from its previous renderer.
  // Publish the initial snapshot, even when it is empty.
  let delivered: { target: Target; revision: number } | undefined;
  let flushing = false;
  let disposed = false;
  let unlisten: (() => void) | undefined;
  let retryTimer: ReturnType<typeof setTimeout> | undefined;
  let retryDelay = TRAY_ATTENTION_RETRY_MS;
  const failures = createFailureStreakReporter((error) => options.reportWarning?.("tray:publish", error));

  function clearRetry(): void {
    if (retryTimer !== undefined) clearTimeout(retryTimer);
    retryTimer = undefined;
  }

  // Without a retry the badge stays wrong until some unrelated event changes
  // `desired`. One timer at a time, backing off; never after disposal.
  function scheduleRetry(): void {
    if (disposed || retryTimer !== undefined) return;
    const delay = retryDelay;
    retryDelay = Math.min(retryDelay * 2, TRAY_ATTENTION_RETRY_MAX_MS);
    retryTimer = setTimeout(() => {
      retryTimer = undefined;
      if (!disposed) void flush();
    }, delay);
  }

  async function flush(): Promise<void> {
    if (flushing) return;
    flushing = true;
    try {
      while (!delivered || desired !== delivered.target || badgeRevision !== delivered.revision) {
        const target = desired;
        const revision = badgeRevision;
        const attention = target !== undefined;
        // Without a badge source, publish synchronously within this flush.
        const icon = attention && options.projectBadge ? await badge() : undefined;
        if (target !== desired || revision !== badgeRevision) continue;
        await (icon === undefined ? publish(attention, target ?? null) : publish(attention, target ?? null, icon));
        delivered = { target, revision };
      }
      failures.success();
      retryDelay = TRAY_ATTENTION_RETRY_MS;
      clearRetry();
    } catch (error) {
      // Best effort; never block agent work.
      failures.failure(error);
      scheduleRetry();
    } finally {
      flushing = false;
    }
  }

  function update(): void {
    desired = unseen.size ? unseen.values().next().value : paused.values().next().value;
    void flush();
  }

  function acknowledgeVisible(): void {
    if (disposed) return;
    for (const sessionId of unseen) {
      if (options.isSessionVisible(sessionId)) unseen.delete(sessionId);
    }
    update();
  }

  function reset(): void {
    if (disposed) return;
    unseen.clear();
    paused = new Set();
    update();
  }

  /** Republishes active attention after the project logo, color or path changes. */
  function projectBadgeChanged(): void {
    if (disposed || desired === undefined) return;
    badgeRevision++;
    void flush();
  }

  function dispose(): void {
    if (disposed) return;
    reset();
    disposed = true;
    clearRetry();
    unlisten?.();
    unlisten = undefined;
  }

  async function activate(sessionId: string): Promise<void> {
    // Focus, resume or workspace changes may clear attention before the native click arrives.
    if (disposed || (!unseen.has(sessionId) && !paused.has(sessionId))) return;
    try {
      await options.activateSession?.(sessionId);
    } catch (error) {
      options.reportWarning?.("tray:activate", error);
    }
  }

  return {
    setPausedSessions(sessionIds: ReadonlySet<string>): void {
      if (disposed) return;
      paused = sessionIds;
      update();
    },
    mark(sessionId: string | null): void {
      if (disposed || options.isSessionVisible(sessionId)) return;
      unseen.add(sessionId);
      update();
    },
    clearSession(sessionId: string): void {
      if (disposed) return;
      unseen.delete(sessionId);
      update();
    },
    acknowledgeVisible,
    projectBadgeChanged,
    reset,
    dispose,
    start(): () => void {
      if (disposed) return () => undefined;
      if (isTauri() && options.activateSession) {
        void getCurrentWebviewWindow().listen<string>("desktop-tray-activated", ({ payload }) => {
          void activate(payload);
        }).then((stop) => {
          if (disposed) stop();
          else unlisten = stop;
        }).catch((error) => options.reportWarning?.("tray:listen", error));
      }
      window.addEventListener("focus", acknowledgeVisible);
      document.addEventListener("visibilitychange", acknowledgeVisible);
      acknowledgeVisible();
      return () => {
        window.removeEventListener("focus", acknowledgeVisible);
        document.removeEventListener("visibilitychange", acknowledgeVisible);
        dispose();
      };
    },
  };
}
