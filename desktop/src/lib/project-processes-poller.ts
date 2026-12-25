import type { ProjectProcessesSnapshot } from "./project-processes";

export const PROCESS_POLL_MS = 2_000;

interface PollerOptions {
  readonly load: () => Promise<ProjectProcessesSnapshot>;
  /** Hidden windows skip sampling but keep the schedule. */
  readonly visible: () => boolean;
  readonly onSnapshot: (snapshot: ProjectProcessesSnapshot) => void;
  readonly onError: (error: unknown) => void;
}

/**
 * Samples one project until stopped. Requests never overlap: the next delay
 * starts after the previous sample settles, and late results are dropped.
 */
export function startProcessPoller(options: PollerOptions) {
  let stopped = false;
  let loading = false;
  let refreshQueued = false;
  let timer: ReturnType<typeof setTimeout> | undefined;

  async function sample(): Promise<void> {
    timer = undefined;
    loading = true;
    try {
      const snapshot = await options.load();
      if (!stopped) options.onSnapshot(snapshot);
    } catch (error) {
      if (!stopped) options.onError(error);
    } finally {
      loading = false;
      if (refreshQueued && !stopped) {
        refreshQueued = false;
        void sample();
      } else schedule();
    }
  }

  function schedule(): void {
    if (stopped) return;
    timer = setTimeout(() => {
      if (options.visible()) void sample();
      else schedule();
    }, PROCESS_POLL_MS);
  }

  function refresh(): void {
    if (stopped) return;
    if (loading) {
      refreshQueued = true;
      return;
    }
    clearTimeout(timer);
    void sample();
  }

  void sample();
  return {
    refresh,
    stop(): void {
      stopped = true;
      clearTimeout(timer);
    },
  };
}
