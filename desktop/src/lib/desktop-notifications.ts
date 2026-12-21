import type { StopReason } from "@agentclientprotocol/sdk";
import { invoke } from "@tauri-apps/api/core";
import {
  isPermissionGranted,
  requestPermission,
} from "@tauri-apps/plugin-notification";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { getCurrentWebviewWindow } from "@tauri-apps/api/webviewWindow";
import type { AgentControlState } from "./agent-control";
import { createFailureStreakReporter } from "./diagnostic-logging";

type NotificationPreferences = {
  notificationsEnabled: boolean;
  soundOnlyEnabled: boolean;
};

type NativeNotificationApi = {
  isPermissionGranted: () => Promise<boolean>;
  requestPermission: () => Promise<NotificationPermission>;
  sendNotification: (options: { title: string; body?: string; sessionId: string | null; workspace: string }) => Promise<void>;
  listenActivation: (handler: (sessionId: string | null, workspace: string) => void) => Promise<() => void>;
  focusWindow: () => Promise<void>;
};

type DesktopNotificationServiceOptions = {
  isForeground?: () => boolean;
  enabled?: () => boolean | Promise<boolean>;
  /** Preferences of the project that produced the notification ("" outside a project). */
  preferences?: (workspace: string) => NotificationPreferences | Promise<NotificationPreferences>;
  isActiveSession?: (sessionId: string | null, workspace: string) => boolean;
  playPixSound?: () => void | Promise<void>;
  api?: NativeNotificationApi;
  /** Handled native failures; repeats are suppressed until the next success. */
  reportWarning?: (label: string, error: unknown) => void;
  now?: () => number;
};

/**
 * A denial is re-checked (never re-prompted) at most this often, so granting
 * permission later in System Settings takes effect without a restart.
 */
export const NOTIFICATION_PERMISSION_RECHECK_MS = 30_000;

export type DesktopNotificationService = ReturnType<typeof createDesktopNotificationService>;
/** Notifications already addressed to one project of the window. */
export type ProjectNotifications = {
  completed: (sessionId: string, sessionTitle: string) => Promise<void>;
  question: (sessionId: string | null, sessionTitle: string, message: string) => Promise<void>;
  paused: (sessionId: string, sessionTitle: string) => Promise<void>;
  error: (sessionId: string, sessionTitle: string, message: string) => Promise<void>;
};
type ActivationHandler = (sessionId: string | null, workspace: string) => void | Promise<void>;

const NATIVE_NOTIFICATION_API: NativeNotificationApi = {
  isPermissionGranted,
  requestPermission,
  sendNotification(options) {
    // The plugin's Notification polyfill is fire-and-forget, not an EventTarget.
    return invoke<void>("desktop_send_notification", options);
  },
  listenActivation(handler) {
    // Match the native bridge's EventTarget::webview_window, not Window.
    return getCurrentWebviewWindow().listen<{ sessionId: string | null; workspace?: string }>(
      "desktop-notification-activated",
      ({ payload }) => handler(payload.sessionId, payload.workspace ?? ""),
    );
  },
  async focusWindow() {
    const appWindow = getCurrentWindow();
    for (const activate of [
      () => appWindow.unminimize(),
      () => appWindow.show(),
      () => appWindow.setFocus(),
    ]) {
      try {
        await activate();
      } catch {
        // Window activation is best effort; session navigation should still run.
      }
    }
  },
};

export function desktopWindowForeground(): boolean {
  return document.visibilityState === "visible" && document.hasFocus();
}

function compactBody(value: string, maxLength = 240): string {
  const normalized = value.replace(/\s+/gu, " ").trim();
  if (normalized.length <= maxLength) return normalized;
  return `${normalized.slice(0, Math.max(0, maxLength - 1)).trimEnd()}…`;
}

export function createDesktopNotificationService(options: DesktopNotificationServiceOptions = {}) {
  const api = options.api ?? NATIVE_NOTIFICATION_API;
  const isForeground = options.isForeground ?? desktopWindowForeground;
  const enabled = options.enabled ?? (() => true);
  const now = options.now ?? Date.now;
  const permissionFailures = createFailureStreakReporter((error) => options.reportWarning?.("notification:permission", error));
  const deliveryFailures = createFailureStreakReporter((error) => options.reportWarning?.("notification:delivery", error));
  // Only a grant is cached: macOS lets the user grant later in System Settings.
  let permissionGranted = false;
  let permissionPrompted = false;
  let permissionDeniedAt: number | undefined;
  let permissionRequest: Promise<boolean> | null = null;
  let activationHandler: ActivationHandler | null = null;
  let activationSubscription: Promise<void> | null = null;
  let unlistenActivation: (() => void) | null = null;
  let disposed = false;

  function ensureActivationListener(): Promise<void> {
    if (disposed) return Promise.resolve();
    if (activationSubscription) return activationSubscription;
    activationSubscription = api.listenActivation((sessionId, workspace) => {
      if (!disposed) void activate(sessionId, workspace);
    }).then((unlisten) => {
      if (disposed) unlisten();
      else unlistenActivation = unlisten;
    }).catch((error) => {
      activationSubscription = null;
      throw error;
    });
    return activationSubscription;
  }

  function dispose(): void {
    disposed = true;
    activationHandler = null;
    unlistenActivation?.();
    unlistenActivation = null;
  }

  async function ensurePermission(): Promise<boolean> {
    if (permissionGranted) return true;
    if (permissionRequest) return permissionRequest;
    if (permissionDeniedAt !== undefined && now() - permissionDeniedAt < NOTIFICATION_PERMISSION_RECHECK_MS) return false;
    permissionRequest = (async () => {
      try {
        const granted = await api.isPermissionGranted();
        permissionFailures.success();
        if (granted) return true;
        // Prompt at most once per run; later checks only observe Settings.
        if (permissionPrompted) return false;
        permissionPrompted = true;
        return (await api.requestPermission()) === "granted";
      } catch (error) {
        permissionFailures.failure(error);
        return false;
      }
    })().then((granted) => {
      permissionRequest = null;
      permissionGranted = granted;
      permissionDeniedAt = granted ? undefined : now();
      return granted;
    });
    return permissionRequest;
  }

  async function activate(sessionId: string | null, workspace: string): Promise<void> {
    try {
      await api.focusWindow();
    } catch {
      // Native window activation is best effort.
    }
    // A project-level notification still selects its source project.
    if (disposed || (!sessionId && !workspace) || !activationHandler) return;
    try {
      await activationHandler(sessionId, workspace);
    } catch {
      // Notification activation must not surface as an unhandled UI failure.
    }
  }

  async function notify(title: string, body: string, sessionId: string | null, workspace: string): Promise<void> {
    const active = () => options.isActiveSession?.(sessionId, workspace) ?? true;
    if (disposed || (isForeground() && active())) return;
    let preferences: NotificationPreferences;
    try {
      preferences = options.preferences
        ? await options.preferences(workspace)
        : { notificationsEnabled: await enabled(), soundOnlyEnabled: false };
    } catch {
      return;
    }
    if (disposed || !preferences.notificationsEnabled) return;
    if (preferences.soundOnlyEnabled) {
      if (isForeground() && active()) return;
      try {
        await options.playPixSound?.();
      } catch {
        // Audio is best effort and must not affect the agent run.
      }
      return;
    }
    if (isForeground() || !(await ensurePermission()) || isForeground()) return;
    try {
      // Subscribe before delivery so even an immediate native click is retained.
      await ensureActivationListener();
      if (disposed || isForeground()) return;
      // The user may switch to sound-only mode while permissions are pending.
      if (options.preferences) {
        const latest = await options.preferences(workspace);
        if (disposed || !latest.notificationsEnabled || latest.soundOnlyEnabled || isForeground()) return;
      }
      await api.sendNotification({ title, body: compactBody(body), sessionId, workspace });
      deliveryFailures.success();
    } catch (error) {
      // Native notifications are best effort and must never fail the agent flow.
      deliveryFailures.failure(error);
    }
  }

  function addressed(workspace: () => string): ProjectNotifications {
    return {
      completed: (sessionId: string, sessionTitle: string) =>
        notify("Pix — Completed", sessionTitle, sessionId, workspace()),
      question: (sessionId: string | null, sessionTitle: string, message: string) =>
        notify("Pix — Question", `${sessionTitle}: ${message}`, sessionId, workspace()),
      paused: (sessionId: string, sessionTitle: string) =>
        notify("Pix — Paused", sessionTitle, sessionId, workspace()),
      error: (sessionId: string, sessionTitle: string, message: string) =>
        notify("Pix — Error", `${sessionTitle}: ${message}`, sessionId, workspace()),
    };
  }
  const windowLevel = addressed(() => "");

  return {
    /** Notifications whose click returns to this project and conversation. */
    project: addressed,
    start(): () => void {
      void ensureActivationListener().catch(() => {
        // A later notification retries subscription if host setup failed.
      });
      return dispose;
    },
    dispose,
    setActivationHandler(handler: ActivationHandler): void {
      activationHandler = handler;
    },
    ...windowLevel,
  };
}

type DesktopAgentNotificationCoordinatorOptions = {
  notifications: ProjectNotifications;
  sessionTitle: (sessionId: string) => string | undefined;
  agentState: (sessionId: string) => AgentControlState;
  isPromptRunning: (sessionId: string) => boolean;
  activeSubagents: (sessionId: string) => number;
  subagentCompletionPending?: (sessionId: string) => boolean;
  onCompleted?: (sessionId: string) => void;
  attention?: {
    mark: (sessionId: string | null) => void;
    clearSession: (sessionId: string) => void;
    reset: () => void;
  };
};

function stopReasonMessage(reason: Exclude<StopReason, "end_turn" | "cancelled">): string {
  switch (reason) {
    case "max_tokens":
      return "Agent stopped after reaching the model token limit.";
    case "max_turn_requests":
      return "Agent stopped after reaching the turn/request limit.";
    case "refusal":
      // ACP 1.4 also uses refusal for provider/transport errors; don't misattribute those to the model.
      return "Agent stopped before completing the request. Check the conversation for details.";
  }
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function createDesktopAgentNotificationCoordinator(options: DesktopAgentNotificationCoordinatorOptions) {
  const pendingCompletions = new Set<string>();

  function title(sessionId: string | null): string {
    if (!sessionId) return "Pix Desktop";
    return options.sessionTitle(sessionId)?.trim() || "Untitled conversation";
  }

  function flushCompletion(sessionId: string): void {
    if (!pendingCompletions.has(sessionId)) return;
    if (options.isPromptRunning(sessionId)) return;
    if (options.agentState(sessionId) !== "idle") return;
    if (options.activeSubagents(sessionId) > 0) return;
    if (options.subagentCompletionPending?.(sessionId)) return;
    pendingCompletions.delete(sessionId);
    options.attention?.mark(sessionId);
    try {
      options.onCompleted?.(sessionId);
    } catch {
      // In-app attention chrome is best effort and must not block native notification delivery.
    }
    void options.notifications.completed(sessionId, title(sessionId));
  }

  function promptStarted(sessionId: string): void {
    pendingCompletions.delete(sessionId);
    options.attention?.clearSession(sessionId);
  }

  function promptSettled(sessionId: string, stopReason: StopReason): void {
    pendingCompletions.delete(sessionId);
    if (stopReason === "cancelled") return;
    if (stopReason !== "end_turn") {
      options.attention?.mark(sessionId);
      void options.notifications.error(sessionId, title(sessionId), stopReasonMessage(stopReason));
      return;
    }
    pendingCompletions.add(sessionId);
    flushCompletion(sessionId);
  }

  function promptError(sessionId: string, error: unknown): void {
    pendingCompletions.delete(sessionId);
    options.attention?.mark(sessionId);
    void options.notifications.error(sessionId, title(sessionId), errorMessage(error));
  }

  function needsInput(sessionId: string | null, message: string): void {
    options.attention?.mark(sessionId);
    void options.notifications.question(sessionId, title(sessionId), message || "Agent is waiting for your input.");
  }

  function paused(sessionId: string): void {
    void options.notifications.paused(sessionId, title(sessionId));
  }

  function sessionActivityChanged(sessionId: string): void {
    flushCompletion(sessionId);
  }

  function clearSession(sessionId: string): void {
    pendingCompletions.delete(sessionId);
    options.attention?.clearSession(sessionId);
  }

  function reset(): void {
    pendingCompletions.clear();
    options.attention?.reset();
  }

  return {
    promptStarted,
    promptSettled,
    promptError,
    needsInput,
    paused,
    sessionActivityChanged,
    clearSession,
    reset,
  };
}
