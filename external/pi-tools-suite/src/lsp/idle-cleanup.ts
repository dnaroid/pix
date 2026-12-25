export const LSP_IDLE_TIMEOUT_MS = 15 * 60 * 1000;
const MIN_IDLE_TIMEOUT_MS = 1_000;
// Node timers overflow above this and fire immediately, killing a busy server.
const MAX_IDLE_TIMEOUT_MS = 2 ** 31 - 1;

export function resolveIdleTimeoutMs(configured: number | undefined): number {
  if (configured === undefined || !Number.isFinite(configured)) return LSP_IDLE_TIMEOUT_MS;
  return Math.min(MAX_IDLE_TIMEOUT_MS, Math.max(MIN_IDLE_TIMEOUT_MS, configured));
}

export interface IdleCleanupOptions {
  schedule?: (callback: () => void, delayMs: number) => () => void;
}

interface Activity {
  active: number;
  cancel?: () => void;
}

function schedule(callback: () => void, delayMs: number): () => void {
  const timer = setTimeout(callback, delayMs);
  timer.unref?.();
  return () => clearTimeout(timer);
}

export class LspIdleCleanup<T extends object> {
  private readonly entries = new Map<T, Activity>();
  private readonly schedule: NonNullable<IdleCleanupOptions["schedule"]>;

  constructor(
    private readonly onIdle: (client: T) => void,
    options: IdleCleanupOptions = {},
    private readonly configuredTimeoutMs: (client: T) => number | undefined = () => undefined,
  ) {
    this.schedule = options.schedule ?? schedule;
  }

  begin(client: T): () => void {
    let activity = this.entries.get(client);
    if (!activity) {
      activity = { active: 0 };
      this.entries.set(client, activity);
    }
    activity.cancel?.();
    activity.cancel = undefined;
    activity.active += 1;
    let released = false;
    return () => {
      if (released) return;
      released = true;
      if (this.entries.get(client) !== activity || --activity.active !== 0) return;
      const cancel = this.schedule(() => {
        // A cancelled callback may already be queued; it must not retire new work.
        if (this.entries.get(client) !== activity || activity.active !== 0 || activity.cancel !== cancel) return;
        this.entries.delete(client);
        this.onIdle(client);
      }, resolveIdleTimeoutMs(this.configuredTimeoutMs(client)));
      activity.cancel = cancel;
    };
  }

  forget(client: T): void {
    this.entries.get(client)?.cancel?.();
    this.entries.delete(client);
  }

  clear(): void {
    for (const client of this.entries.keys()) this.forget(client);
  }
}
