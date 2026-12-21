import type { AcpClient } from "../lib/acp-client";
import { createSessionRuntimeConfigState } from "./session-runtime-config.svelte";
import { createSessionRuntimeLoading } from "./session-runtime-loading";
import type { SessionRuntimeStoreOptions } from "./session-runtime-options";
import { createSessionRuntimeStatus } from "./session-runtime-status.svelte";

export function createSessionRuntimeStore(options: SessionRuntimeStoreOptions) {
  const loading = createSessionRuntimeLoading(options);
  const config = createSessionRuntimeConfigState();
  const status = createSessionRuntimeStatus({
    client: options.client,
    isReady: loading.isReady,
  });

  function forget(sessionId: string): void {
    loading.forget(sessionId);
    config.forget(sessionId);
    status.forget(sessionId);
    if (sessionId === options.activeSessionId()) options.setActiveReady(false);
  }

  function reset(): void {
    loading.reset();
    status.reset();
    config.reset();
    options.setActiveReady(false);
  }

  function reload(client: AcpClient, sessionId: string, workspace: string): Promise<void> {
    config.forget(sessionId);
    status.forget(sessionId);
    return loading.reload(client, sessionId, workspace);
  }

  return {
    get pendingLoadCount() { return loading.pendingLoadCount; },
    get statuses() { return status.statuses; },
    get modelUsageRefreshing() { return status.modelUsageRefreshing; },
    get dcpStatsRefreshing() { return status.dcpStatsRefreshing; },
    get sessionUsageBySession() { return status.sessionUsageBySession; },
    get sessionUsageRefreshing() { return status.sessionUsageRefreshing; },
    get sessionUsageFailed() { return status.sessionUsageFailed; },
    get claudeLimitsRefreshing() { return status.claudeLimitsRefreshing; },
    get claudeLimitsFailed() { return status.claudeLimitsFailed; },
    get changingConfig() { return config.changingConfig; },
    isReady: loading.isReady,
    isLoading: loading.isLoading,
    getConfigOptions: loading.getConfigOptions,
    setConfigOptions: loading.setConfigOptions,
    ensure: loading.ensure,
    reload,
    captureOwnership: loading.captureOwnership,
    markReady: loading.markReady,
    forget,
    setVisible(value: boolean) {
      loading.setVisible(value);
      status.setVisible(value);
    },
    invalidatePrewarm: loading.invalidatePrewarm,
    schedulePrewarm: loading.schedulePrewarm,
    handleSessionState: status.handleSessionState,
    refreshStatus: status.refreshStatus,
    refreshDcpStats: status.refreshDcpStats,
    refreshSessionUsage: status.refreshSessionUsage,
    refreshClaudeLimits: status.refreshClaudeLimits,
    configChangeInProgress: config.configChangeInProgress,
    beginConfigChange: config.beginConfigChange,
    endConfigChange: config.endConfigChange,
    configChangeIsCurrent: config.configChangeIsCurrent,
    reset,
  };
}
