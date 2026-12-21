import { untrack } from "svelte";
import type { AcpClient } from "../lib/acp-client";
import type { WindowProject, WindowProjects } from "./window-projects.svelte";

interface Options {
  projects: WindowProjects;
  owner: WindowProject;
  ready(): AcpClient | null;
  busy(): boolean;
  terminals(): Promise<boolean>;
  release(client: AcpClient): Promise<Awaited<ReturnType<AcpClient["releaseWorkspace"]>>>;
  forget(ids?: readonly string[]): void;
  suspend(value: boolean): void;
  wake(client: AcpClient): Promise<void>;
  warn(cause: unknown): void;
}

/** One attempt per idle edge, not a poll. A refused release leaves the project warm.
 * Once the RPC is sent it owns the outcome, even if the user switches back. */
export function createProjectSleep(options: Options) {
  const { owner, projects } = options;
  let phase = $state<"awake" | "releasing" | "asleep" | "waking">("awake");
  let generation = 0;
  let disposed = false;
  let held = $state(false);
  let operation: Promise<void> | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const current = (client: AcpClient) => !disposed && options.ready() === client && projects.projects.includes(owner);
  const idle = () => !held && projects.active !== owner && !options.busy();
  const delay = $derived(!options.ready() || !idle() ? null : projects.lastHidden === owner ? 60_000 : 0);

  function cancel() {
    generation++;
    clearTimeout(timer);
    timer = undefined;
  }

  function track(task: Promise<void>) {
    operation = task;
    void task.finally(() => { if (operation === task) operation = undefined; });
  }

  async function wake(client: AcpClient) {
    phase = "waking";
    try { await options.wake(client); }
    catch (error) { if (current(client)) options.warn(error); }
    finally {
      if (current(client)) {
        phase = "awake";
        options.suspend(false);
      }
    }
  }

  async function attempt(client: AcpClient, token: number) {
    const valid = () => token === generation && current(client) && idle();
    if (!valid()) return;
    try {
      if (await options.terminals() || !valid()) return;
    } catch (error) {
      if (valid()) options.warn(error);
      return;
    }
    phase = "releasing";
    options.suspend(true);
    try {
      const result = await options.release(client);
      if (!current(client)) return;
      // A failed exchange can also leave an unacknowledged retirement.
      options.forget(result.reason === "failed" ? undefined : result.releasedSessionIds);
      if (result.released && valid() && projects.suspend(owner)) {
        phase = "asleep";
        return;
      }
      if (!result.released) options.warn(result.reason ?? "Release refused");
    } catch (error) {
      if (!current(client)) return;
      options.warn(error);
      // A transport failure may conceal a partial release. Reconcile cached
      // readiness through session/load, never send a prompt or force a reload.
      options.forget();
    }
    await wake(client);
  }

  $effect(() => {
    const ms = delay;
    const client = options.ready();
    untrack(() => {
      cancel();
      if (client && ms !== null && phase === "awake") {
        const token = generation;
        timer = setTimeout(() => track(attempt(client, token)), ms);
      }
    });
    return cancel;
  });

  function show() {
    cancel();
    const client = options.ready();
    if (phase === "asleep" && client && !held) track(wake(client));
  }

  return {
    get blocked() { return phase !== "awake"; },
    show,
    disconnect() {
      cancel();
      projects.resume(owner);
      phase = "awake";
      options.suspend(false);
    },
    /** Serialize project close after an in-flight release or wake; no new attempt starts. */
    async hold() {
      held = true;
      cancel();
      while (operation) await operation;
    },
    /** A cancelled close resumes the idle policy and wakes a project shown meanwhile. */
    unhold() {
      held = false;
      if (projects.active === owner) show();
    },
    dispose() { disposed = true; cancel(); },
  };
}
