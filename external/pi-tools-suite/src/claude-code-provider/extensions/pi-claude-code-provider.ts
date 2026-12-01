import type { AssistantMessage } from "@earendil-works/pi-ai";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { VERSION, getAgentDir } from "@earendil-works/pi-coding-agent";
import { join } from "node:path";
import { inspectClaudeInstallation, resolveClaudeExecutable } from "../src/auth.ts";
import { cachedClaudeInstallation, inspectAndRecordClaudeInstallation, type PreflightCacheOptions } from "../src/preflight-cache.ts";
import { loadClaudeCodeProviderSettings } from "../src/provider-settings.ts";
import { providerModels as catalogModels } from "../src/catalog.ts";
import { bridgeArgv } from "../src/claude-args.ts";
import { readClaudeModelAliases } from "../src/claude-models.ts";
import { MINIMUM_VERSIONS, VERIFIED_VERSIONS, platformStatus, startupPlatformWarning, versionStatus } from "../src/compatibility.ts";
import { writeDiagnosticReport } from "../src/diagnostics.ts";
import { errorCode, errorText, normalizeClaudeOverflow } from "../src/errors.ts";
import { formatDoctorSummary, probeBridge } from "../src/doctor.ts";
import { flushMetricsLog, getLastRequestMetrics, getLastSearchMetrics, getMetricsLogError } from "../src/metrics.ts";
import { createLoginRefresher } from "../src/login-refresh.ts";
import { createClaudeStream } from "../src/provider.ts";
import { cleanupStaleRuntimeDirectories } from "../src/runtime-directories.ts";
import { SessionImageStore } from "../src/session-image-store.ts";
import { resolveSession, sessionRegistry, type SessionEntry } from "../src/session-registry.ts";
import type { RateLimitNotice, RateLimitNoticeSink, RateLimitWindowsSink } from "../src/claude-protocol.ts";
import type { RuntimeCleanupResult } from "../src/runtime-directories.ts";
import { diagnosticErrorType, suiteDiagnostics } from "../../lib/suite-diagnostics.js";
import type { ClaudeInstallation } from "../src/types.ts";

const PROVIDER = "pi-claude-code-provider";
const API = "pi-claude-code-provider-headless";
const NOTICE_PREFIX = "[pi-claude-code-provider]";
const MAX_TRACKED_RATE_LIMIT_NOTICES = 64;

/**
 * Preflight and doctor inspect Claude Code's ordinary subscription login.
 * Startup reuses a recent successful preflight from any Pi process; the doctor
 * always runs a fresh one. `PI_CLAUDE_CODE_PROVIDER_PREFLIGHT_CACHE=off` disables it.
 */
function preflightCacheOptions(): PreflightCacheOptions {
  return {
    path: join(getAgentDir(), "cache", "claude-code-provider-preflight.json"),
    inspect: inspectClaudeInstallation,
    resolveExecutable: resolveClaudeExecutable,
    onRevalidationError: (error) => suiteDiagnostics.report("warn", "auth", "preflight-revalidation-failed", undefined,
      { errorType: diagnosticErrorType(error) }),
  };
}

function preflightCacheEnabled(): boolean {
  return process.env.PI_CLAUDE_CODE_PROVIDER_PREFLIGHT_CACHE?.trim() !== "off";
}

function inspectConfiguredClaudeInstallation(): Promise<ClaudeInstallation> {
  return preflightCacheEnabled() ? inspectAndRecordClaudeInstallation(preflightCacheOptions()) : inspectClaudeInstallation();
}

function startupClaudeInstallation(): Promise<ClaudeInstallation> {
  return preflightCacheEnabled() ? cachedClaudeInstallation(preflightCacheOptions()) : inspectClaudeInstallation();
}

export default async function piClaudeCodeProvider(pi: ExtensionAPI): Promise<void> {
  // Recovery of abandoned runtime directories scans the whole temporary root, which
  // can take hundreds of milliseconds; it only removes old directories of dead
  // owners, so it need not delay startup. The doctor awaits its result.
  const runtimeCleanup = cleanupStaleRuntimeDirectories().catch((): RuntimeCleanupResult => ({ removed: 0, failures: 1 }));
  registerDoctorCommand(pi, runtimeCleanup);

  let installation: ClaudeInstallation;
  let showRateLimitWarnings = false;
  try {
    showRateLimitWarnings = loadClaudeCodeProviderSettings().showRateLimitWarnings === true;
    installation = await startupClaudeInstallation();
  } catch (error) {
    // The suite enables this optional adapter by default, including on clean
    // machines. An absent CLI is not a broken setup unless a path was explicit.
    // Keep the doctor available, and don't hide auth/capability/preflight errors.
    if (errorCode(error) !== "executable_missing" || process.env.PI_CLAUDE_CODE_PROVIDER_PATH?.trim()) {
      suiteDiagnostics.report("warn", "auth", "provider-unavailable", undefined,
        { errorType: diagnosticErrorType(error) });
      registerUnavailableNotice(pi, errorText(error));
    }
    return;
  }
  const providerModels = catalogModels();
  const currentPlatform = platformStatus();
  const imageStore = new SessionImageStore();
  let activeRateLimitNotify: RateLimitNoticeSink | undefined;
  // Sessions are registered process-wide, not in this closure: Pi re-runs this
  // factory for every new, resumed, forked or cloned session, and a host can hold
  // several live sessions that share these instances. A request must resolve its
  // own session's directory, image store and notifier, never the last to register,
  // because Pi's model runtime keeps only the newest provider.
  const sessions = sessionRegistry();
  let ownSessionId: string | undefined;
  let ownSessionEntry: SessionEntry | undefined;
  const releaseRegistration = (): void => {
    // Workspace replacement starts the candidate before shutting down its
    // predecessor, retaining the same session ID. Only remove our own record.
    if (ownSessionId !== undefined && sessions.get(ownSessionId) === ownSessionEntry) {
      sessions.delete(ownSessionId);
    }
    ownSessionId = undefined;
    ownSessionEntry = undefined;
  };

  const streamSimple = createClaudeStream(installation, {
    resolveSession: (request) => resolveSession(sessions, {
      ...request,
      allowBorrowSoleDirectory: process.env.PI_CLAUDE_CODE_PROVIDER_BORROW_SOLE_DIRECTORY?.trim() === "on",
    }),
    // `off` disables the preflight (tests and hosts that manage Claude's login themselves).
    loginRefresh: process.env.PI_CLAUDE_CODE_PROVIDER_LOGIN_REFRESH?.trim() === "off"
      ? undefined
      : createLoginRefresher(installation.executable, {
        onFailure: (error) => suiteDiagnostics.report("warn", "auth", "login-refresh-failed", undefined,
          { errorType: diagnosticErrorType(error) }),
      }),
  });
  pi.registerProvider(PROVIDER, {
    name: "Claude Code Subscription",
    baseUrl: "pi-claude-code-provider://local",
    apiKey: "pi-claude-code-provider-subscription",
    api: API,
    models: providerModels,
    streamSimple,
  });
  // Pi's own registerProvider populates its model runtime only. Pi-AI's
  // completeSimple and stream resolve the model's api in Pi-AI's registry
  // instead, and Pi's provider composer falls back to that registry too, so a
  // miss threw "No API provider registered", which Pi's unawaited loop turns into
  // an unhandled rejection that exits it. Side requests pass their own prompt and
  // tools, but a tool-bearing direct Agent must also identify its cwd; its own
  // tools run outside Claude and may use another directory.
  //
  // Loaded rather than imported: Pi-AI declares this entrypoint temporary and
  // slated for deletion, and a static import would take the whole extension down
  // with it, because resolution fails before this factory runs and even the
  // unavailable notice never reports. Without it the user keeps the provider and
  // loses only side requests from other extensions.
  const compat = await import("@earendil-works/pi-ai/compat").catch(() => undefined);
  const serveApiRegistry = (): void => {
    if (!compat || compat.getApiProvider(API)) return;
    compat.registerApiProvider({ api: API, stream: streamSimple, streamSimple }, PROVIDER);
  };
  serveApiRegistry();

  pi.on("session_start", (_event, ctx) => {
    imageStore.open();
    // Another session reloading clears Pi-AI's registry for every extension in
    // the process, so ownership is re-asserted rather than claimed once.
    serveApiRegistry();
    // The provider starts a process per tool round-trip; session scope prevents
    // Claude's repeated notice from surfacing throughout one Pi turn.
    const notifyRateLimit = createRateLimitNotifier((message) => ctx.ui.notify(message, "warning"));
    const sessionId = ctx.sessionManager.getSessionId();
    const publishQuota = (sample: Record<string, unknown>): void => {
      // Telemetry is advisory and must never terminate paid model traffic.
      try { pi.events.emit("pix:claude-code:rate-limit", sample); } catch { /* Optional host. */ }
      if (ctx.mode === "rpc") {
        try { ctx.ui.setWidget("pix.session-state", ["pix:claude-code:rate-limit", JSON.stringify(sample)]); } catch { /* Optional UI. */ }
      }
    };
    const rateLimitNotify: RateLimitNoticeSink = (notice, modelRef) => {
      if (activeRateLimitNotify !== rateLimitNotify) return;
      // Publish quota telemetry even when warnings are disabled or deduplicated.
      // Only subscription windows describe the quota popup.
      const route = modelRef;
      if (route && (notice.rateLimitType === "five_hour" || notice.rateLimitType === "seven_day")
          && notice.resetsAt !== undefined
          && (notice.status === "rejected" || notice.utilization !== undefined)) {
        publishQuota({ version: 1, sessionId, modelRef: route, status: notice.status,
          rateLimitType: notice.rateLimitType, ...(notice.utilization === undefined ? {} : { utilization: notice.utilization }),
          resetsAt: notice.resetsAt, observedAt: Date.now() });
      }
      if (notice.status === "rejected" || showRateLimitWarnings) notifyRateLimit(notice);
    };
    activeRateLimitNotify = rateLimitNotify;
    // Unconstrained consumption arrives on every request; it updates the quota
    // display only and never produces a user-visible warning.
    const rateLimitWindows: RateLimitWindowsSink = (windows, modelRef) => {
      if (activeRateLimitNotify !== rateLimitNotify || !modelRef) return;
      const observedAt = Date.now();
      for (const window of windows) {
        publishQuota({ version: 1, sessionId, modelRef, status: "allowed", rateLimitType: window.rateLimitType,
          utilization: window.utilization, resetsAt: window.resetsAt, observedAt });
      }
    };
    // Pi's session directory, not process.cwd(): a resumed session takes its cwd
    // from the session file, and Pi's tools resolve paths against that one.
    //
    // Every step of this handler is idempotent, because Pi's RPC mode binds
    // extensions twice for one session: its runtime rebinds on a new, resumed,
    // forked or cloned session and the command handler then rebinds again, so
    // `session_start` arrives twice with no shutdown between. Dropping the earlier
    // id is what keeps that second bind from orphaning the first one's entry.
    releaseRegistration();
    ownSessionId = ctx.sessionManager.getSessionId();
    ownSessionEntry = {
      cwd: ctx.cwd,
      imageStore,
      onRateLimitNotice: rateLimitNotify,
      onRateLimitWindows: rateLimitWindows,
    };
    sessions.set(ownSessionId, ownSessionEntry);
    const platformWarning = startupPlatformWarning(currentPlatform);
    if (platformWarning) {
      suiteDiagnostics.report("warn", "auth", "platform-warning", ctx.cwd);
      ctx.ui.notify(`${NOTICE_PREFIX} ${platformWarning}`, "warning");
    }
  });

  pi.on("session_shutdown", async () => {
    activeRateLimitNotify = undefined;
    // Only this instance's own entry: another instance's sessions stay live.
    releaseRegistration();
    // The registration is shared, so it outlives whichever instance made it and
    // is withdrawn only once no session is left to serve.
    if (sessions.size === 0) compat?.unregisterApiProviders(PROVIDER);
    try {
      await imageStore.close();
    } finally {
      await flushMetricsLog();
    }
  });

  pi.on("message_end", (event, ctx) => {
    const message = event.message;
    if (message.role !== "assistant" || message.stopReason !== "error") return;
    const assistant = message as AssistantMessage;
    if (assistant.provider !== PROVIDER && ctx.model?.provider !== PROVIDER) return;
    const errorMessage = assistant.errorMessage ?? "";
    const normalized = normalizeClaudeOverflow(errorMessage);
    if (normalized === errorMessage) return;
    return { message: { ...assistant, errorMessage: normalized } };
  });
}

function registerDoctorCommand(pi: ExtensionAPI, runtimeCleanupResult: Promise<RuntimeCleanupResult>): void {
  pi.registerCommand("pi-claude-code-provider-doctor", {
    description: "Check Claude Code compatibility or write a diagnostic report",
    handler: async (args, ctx) => {
      try {
        const command = args.trim();
        if (command && command !== "report") {
          ctx.ui.notify("Usage: /pi-claude-code-provider-doctor [report]", "error");
          return;
        }
        const runtimeCleanup = await runtimeCleanupResult;
        const currentPlatform = platformStatus();
        const piStatus = versionStatus("Pi", VERSION, VERIFIED_VERSIONS.pi, MINIMUM_VERSIONS.pi);
        // Version and path checks can pass even when the proposal bridge cannot
        // start, so prove it with a real dependency-free handshake.
        const bridgeProbe = await probeBridge().catch((error: unknown) => ({
          ok: false,
          argv: bridgeArgv(),
          detail: errorText(error),
        }));
        if (command === "report") {
          let current: ClaudeInstallation | undefined;
          let preflightError: unknown;
          try { current = await inspectConfiguredClaudeInstallation(); } catch (error) { preflightError = error; }
          const modelVersions = current ? await readClaudeModelAliases(current).catch(() => undefined) : undefined;
          const path = await writeDiagnosticReport({
            platformStatus: currentPlatform,
            piStatus,
            claudeStatus: current ? versionStatus("Claude Code", current.version, VERIFIED_VERSIONS.claudeCode, MINIMUM_VERSIONS.claudeCode) : undefined,
            installation: current,
            modelVersions,
            preflightError,
            metrics: getLastRequestMetrics(),
            searchMetrics: getLastSearchMetrics(),
            metricsLogError: getMetricsLogError(),
            runtimeCleanup,
            bridgeProbe,
          });
          ctx.ui.notify(
            `Claude Code diagnostic report written to ${path}${preflightError ? "; preflight failed, so installation details may be incomplete" : ""}`,
            preflightError ? "warning" : "info",
          );
          return;
        }
        const current = await inspectConfiguredClaudeInstallation();
        const claudeStatus = versionStatus("Claude Code", current.version, VERIFIED_VERSIONS.claudeCode, MINIMUM_VERSIONS.claudeCode);
        ctx.ui.notify(formatDoctorSummary({
          platformStatus: currentPlatform,
          piStatus,
          claudeStatus,
          installation: current,
          modelIds: catalogModels().map((model) => model.id),
          // Diagnostic only, and fail-soft: a doctor run must never fail
          // because Claude Code moved an undocumented internal table.
          modelVersions: await readClaudeModelAliases(current).catch(() => undefined),
          metrics: getLastRequestMetrics(),
          metricsLogError: getMetricsLogError(),
          runtimeCleanup,
          bridgeProbe,
        }), bridgeProbe.ok && claudeStatus.isVerified && piStatus.isVerified && currentPlatform.isVerified ? "info" : "warning");
      } catch (error) {
        suiteDiagnostics.report("warn", "auth", "doctor-failed", ctx.cwd,
          { errorType: diagnosticErrorType(error) });
        ctx.ui.notify(errorText(error), "error");
      }
    },
  });
}

function createRateLimitNotifier(notify: (message: string) => void): (notice: RateLimitNotice) => void {
  const emitted = new Set<string>();
  return (notice) => {
    // Key on the displayed text: utilization arrives as a fraction that changes
    // between events while the notice shows whole percent, so keying on the raw
    // notice would repeat an identical-looking warning on every round trip.
    const message = formatRateLimitNotice(notice);
    if (emitted.has(message)) return;
    if (emitted.size >= MAX_TRACKED_RATE_LIMIT_NOTICES) {
      const [oldest] = emitted;
      if (oldest !== undefined) emitted.delete(oldest);
    }
    emitted.add(message);
    notify(message);
  };
}

/**
 * Claude reports an absolute reset instant, and windows run as long as seven
 * days, so a bare wall-clock time is ambiguous rather than merely terse.
 */
function formatResetInstant(resetsAt: number): string {
  return new Date(resetsAt).toLocaleString();
}

function formatRateLimitNotice(notice: RateLimitNotice): string {
  const reset = notice.resetsAt === undefined
    ? ""
    : `; resets at ${formatResetInstant(notice.resetsAt)}`;
  // An overage-typed notice reports the overage reset as its primary reset, so
  // the mapper never supplies a separate overage reset in that case.
  const overageReset = notice.overageResetsAt === undefined
    ? ""
    : `; overage resets at ${formatResetInstant(notice.overageResetsAt)}`;
  const overage = notice.overageStatus === undefined
    ? ""
    : `; overage ${notice.overageStatus}${notice.overageDisabledReason ? ` (${notice.overageDisabledReason})` : ""}`;
  const usingOverage = notice.isUsingOverage ? "; using overage" : "";
  if (notice.status === "rejected") {
    return `${NOTICE_PREFIX} Claude rate limited (${notice.rateLimitType})${reset}${overageReset}${overage}${usingOverage}`;
  }
  const usage = notice.utilization === undefined
    ? "usage is approaching the limit"
    : `${Math.floor(notice.utilization * 100)}% used`;
  // Match Claude Code's current whole-percent display while preserving the
  // fractional utilization in the protocol mapper for future consumers.
  return `${NOTICE_PREFIX} Claude rate limit warning: ${usage} (${notice.rateLimitType})${reset}${overageReset}${overage}${usingOverage}`;
}

function registerUnavailableNotice(pi: ExtensionAPI, reason: string): void {
  let notifiedSessionId: string | undefined;
  const notify = (ctx: ExtensionContext, provider: string | undefined): void => {
    // This optional adapter is loaded in every session, not only Claude ones.
    // Do not consume the notice until this session actually selects it.
    if (provider !== PROVIDER) return;
    // RPC can bind extensions twice for the same session.
    const sessionId = ctx.sessionManager.getSessionId();
    if (notifiedSessionId === sessionId) return;
    notifiedSessionId = sessionId;
    ctx.ui.notify(
      `${NOTICE_PREFIX} Claude Code provider is unavailable: ${reason}. Run /pi-claude-code-provider-doctor, then /reload after correcting the problem.`,
      "error",
    );
  };
  pi.on("session_start", (_event, ctx) => notify(ctx, ctx.model?.provider));
  pi.on("model_select", (event, ctx) => notify(ctx, event.model.provider));
}
