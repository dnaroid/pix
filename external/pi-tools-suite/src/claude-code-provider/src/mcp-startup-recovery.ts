import { createAssistantMessageEventStream } from "@earendil-works/pi-ai";
import type { AssistantMessageEvent, AssistantMessageEventStream, SimpleStreamOptions } from "@earendil-works/pi-ai";
import type { ImageReadAttempt } from "./image-read-recovery.ts";

/** Per-launch startup state handed to one Claude Code attempt. */
export interface McpStartupAttempt {
  /** True on the single automatic relaunch after a bridge readiness timeout. */
  retry: boolean;
  /**
   * Called synchronously as soon as the readiness wait times out, before the
   * process is terminated (termination itself may publish the terminal error).
   * Returns whether this attempt is eligible for the relaunch; while eligible,
   * its terminal events are held rather than published.
   */
  onStartupFailure: () => boolean;
  /** Called once process death is established, before the attempt settles. */
  confirmRetry: () => void;
}

/**
 * A bridge readiness timeout fails before the prompt is written, so nothing was
 * billed and no content was produced: relaunch once in a fresh process. Only a
 * bare `start` may precede that failure; anything else makes the attempt live
 * and it is never retried. An eligible attempt's terminal events are held until
 * it settles: if death of the failed process was confirmed, they are dropped
 * and the relaunch starts; otherwise they are published unchanged. The caller's
 * `onSettled` fires once, for the attempt whose result is published.
 */
export function recoverMcpStartup(
  launch: (attempt: ImageReadAttempt, startup: McpStartupAttempt) => AssistantMessageEventStream,
  attempt: ImageReadAttempt,
  options?: SimpleStreamOptions,
): AssistantMessageEventStream {
  const stream = createAssistantMessageEventStream();
  void (async () => {
    let outerSettled = false;
    const settleOuter = (): void => {
      if (outerSettled) return;
      outerSettled = true;
      attempt.onSettled();
    };
    try {
      for (let index = 0; index < 2; index++) {
        const retry = index > 0;
        let live = false;
        let candidate = false;
        let confirmed = false;
        let resolveSettled!: () => void;
        const settled = new Promise<void>((resolve) => { resolveSettled = resolve; });
        const source = launch(
          { ...attempt, onSettled: () => { resolveSettled(); if (!confirmed) settleOuter(); } },
          {
            retry,
            onStartupFailure: () => {
              candidate = !retry && !live && !options?.signal?.aborted && (attempt.remainingTimeoutMs() ?? Infinity) > 0;
              return candidate;
            },
            confirmRetry: () => { if (candidate && !options?.signal?.aborted) confirmed = true; },
          },
        );
        const held: AssistantMessageEvent[] = [];
        for await (const event of source) {
          if (live) { stream.push(event); continue; }
          if (event.type === "start" || (candidate && event.type === "error")) { held.push(event); continue; }
          live = true;
          for (const pending of held.splice(0)) stream.push(pending);
          stream.push(event);
        }
        if (candidate && !live) {
          await settled;
          if (confirmed) continue;
        }
        for (const pending of held) stream.push(pending);
        stream.end();
        return;
      }
    } catch (error) {
      // Normal provider failures are terminal events; an unexpected wrapper
      // failure must still settle the stream rather than leave Pi hanging.
      const reason = options?.signal?.aborted ? "aborted" : "error";
      stream.push({
        type: "error",
        reason,
        error: {
          role: "assistant", content: [], api: "pi-claude-code-provider-headless" as never,
          provider: "pi-claude-code-provider", model: "unknown", timestamp: Date.now(),
          usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0,
            cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
          stopReason: reason,
          errorMessage: `MCP startup recovery failed: ${error instanceof Error ? error.message : String(error)}`,
        },
      });
      stream.end();
      settleOuter();
    }
  })();
  return stream;
}
