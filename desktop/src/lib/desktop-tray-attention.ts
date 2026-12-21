import { invoke, isTauri } from "@tauri-apps/api/core";
import { getCurrentWebviewWindow } from "@tauri-apps/api/webviewWindow";
import { createFailureStreakReporter } from "./diagnostic-logging";

/** One project of the window with unseen or paused attention. */
export type TrayAttentionEntry = { workspace: string; sessionId: string | null; icon?: string };

type Options = {
  /** Replaces the window's whole attention snapshot; an empty list clears it. */
  publish?: (entries: TrayAttentionEntry[]) => Promise<unknown>;
  /** Opens the source of a clicked project icon after its mark was revalidated. */
  activate?: (workspace: string, sessionId: string | null) => void | Promise<void>;
  /** Handled publish failures; repeats are suppressed until the next success. */
  reportWarning?: (label: string, error: unknown) => void;
};

type ProjectOptions = {
  workspace: () => string;
  /** The conversation (or, for null, the project) is visible in a foreground window. */
  isSessionVisible: (sessionId: string | null) => boolean;
  /** Base64 PNG project badge shown as its own menu-bar icon while attention is active. */
  projectBadge?: () => Promise<string | undefined>;
};

/** First retry after a failed publish; doubles per failure up to the cap. */
export const TRAY_ATTENTION_RETRY_MS = 2_000;
export const TRAY_ATTENTION_RETRY_MAX_MS = 60_000;

// Null is project-only attention; undefined means there is no attention at all.
type Target = string | null | undefined;

type Scope = {
  options: ProjectOptions;
  unseen: Set<string | null>;
  paused: ReadonlySet<string>;
  revision: number;
  icon?: { revision: number; value: string | undefined };
};

export type DesktopTrayAttention = ReturnType<typeof createDesktopTrayAttention>;
export type ProjectTrayAttention = ReturnType<DesktopTrayAttention["project"]>;

/**
 * Window-owned attention, one scope per project of the window. The native host
 * keeps one snapshot per window, so a project never overwrites its neighbor.
 */
export function createDesktopTrayAttention(options: Options = {}) {
  const scopes = new Set<Scope>();
  const publish = options.publish ?? ((entries: TrayAttentionEntry[]) => isTauri()
    ? invoke("desktop_set_tray_attention", { entries })
    : Promise.resolve());
  let revisions = 0;
  // A reloaded webview can inherit native attention from its previous renderer.
  // Publish the initial snapshot, even when it is empty.
  let delivered: string | undefined;
  let flushing = false;
  let disposed = false;
  let unlisten: (() => void) | undefined;
  let retryTimer: ReturnType<typeof setTimeout> | undefined;
  let retryDelay = TRAY_ATTENTION_RETRY_MS;
  const failures = createFailureStreakReporter((error) => options.reportWarning?.("tray:publish", error));

  // Unseen entries retain priority; otherwise the first paused session owns the icon.
  function target(scope: Scope): Target {
    return scope.unseen.size ? scope.unseen.values().next().value : scope.paused.values().next().value;
  }

  function wanted() {
    return [...scopes].flatMap((scope) => {
      const sessionId = target(scope);
      return sessionId === undefined ? [] : [{ scope, workspace: scope.options.workspace(), sessionId, revision: scope.revision }];
    });
  }

  function keyOf(entries: ReturnType<typeof wanted>): string {
    return JSON.stringify(entries.map((entry) => [entry.workspace, entry.sessionId, entry.revision]));
  }

  async function badge(scope: Scope, revision: number): Promise<string | undefined> {
    if (!scope.options.projectBadge) return undefined;
    if (scope.icon?.revision === revision) return scope.icon.value;
    let value: string | undefined;
    try {
      value = await scope.options.projectBadge();
    } catch (error) {
      // The project badge is decoration; attention itself is still published.
      options.reportWarning?.("tray:project-badge", error);
    }
    scope.icon = { revision, value };
    return value;
  }

  function clearRetry(): void {
    if (retryTimer !== undefined) clearTimeout(retryTimer);
    retryTimer = undefined;
  }

  // Without a retry the badge stays wrong until some unrelated event changes
  // the snapshot. One timer at a time, backing off; never after disposal.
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
      for (;;) {
        const entries = wanted();
        const key = keyOf(entries);
        if (key === delivered) break;
        const payload: TrayAttentionEntry[] = [];
        for (const { scope, workspace, sessionId, revision } of entries) {
          // Without a badge source, publish synchronously within this flush.
          const icon = scope.options.projectBadge ? await badge(scope, revision) : undefined;
          payload.push(icon === undefined ? { workspace, sessionId } : { workspace, sessionId, icon });
        }
        // Drop a snapshot that changed while badges rendered.
        if (keyOf(wanted()) !== key) continue;
        await publish(payload);
        delivered = key;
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
    void flush();
  }

  function acknowledge(scope: Scope): void {
    for (const sessionId of scope.unseen) {
      if (scope.options.isSessionVisible(sessionId)) scope.unseen.delete(sessionId);
    }
  }

  // Focus acknowledges only what each project actually shows: hidden projects keep their marks.
  function acknowledgeVisible(): void {
    if (disposed) return;
    for (const scope of scopes) acknowledge(scope);
    update();
  }

  async function activate(workspace: string, sessionId: string | null): Promise<void> {
    // Focus, resume or project close may clear attention before the native click arrives.
    if (disposed) return;
    const scope = [...scopes].find((item) => item.options.workspace() === workspace);
    if (!scope || (!scope.unseen.has(sessionId) && !(sessionId !== null && scope.paused.has(sessionId)))) return;
    try {
      await options.activate?.(workspace, sessionId);
    } catch (error) {
      options.reportWarning?.("tray:activate", error);
    }
  }

  function dispose(): void {
    if (disposed) return;
    scopes.clear();
    update();
    disposed = true;
    clearRetry();
    unlisten?.();
    unlisten = undefined;
  }

  function project(projectOptions: ProjectOptions) {
    const scope: Scope = { options: projectOptions, unseen: new Set(), paused: new Set(), revision: ++revisions };
    if (!disposed) scopes.add(scope);
    const live = () => !disposed && scopes.has(scope);
    return {
      setPausedSessions(sessionIds: ReadonlySet<string>): void {
        if (!live()) return;
        scope.paused = sessionIds;
        update();
      },
      mark(sessionId: string | null): void {
        if (!live() || projectOptions.isSessionVisible(sessionId)) return;
        scope.unseen.add(sessionId);
        update();
      },
      clearSession(sessionId: string): void {
        if (!live()) return;
        scope.unseen.delete(sessionId);
        update();
      },
      acknowledgeVisible(): void {
        if (!live()) return;
        acknowledge(scope);
        update();
      },
      /** Republishes active attention after the project logo, color or path changes. */
      projectBadgeChanged(): void {
        if (!live()) return;
        scope.revision = ++revisions;
        if (target(scope) !== undefined) update();
      },
      reset(): void {
        if (!live()) return;
        scope.unseen.clear();
        scope.paused = new Set();
        update();
      },
      /** Removes the project from the window snapshot (close or teardown). */
      dispose(): void {
        if (!scopes.delete(scope) || disposed) return;
        update();
      },
    };
  }

  return {
    project,
    acknowledgeVisible,
    dispose,
    start(): () => void {
      if (disposed) return () => undefined;
      if (isTauri() && options.activate) {
        void getCurrentWebviewWindow().listen<{ workspace: string; sessionId: string | null }>(
          "desktop-tray-activated",
          ({ payload }) => void activate(payload.workspace, payload.sessionId),
        ).then((stop) => {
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
