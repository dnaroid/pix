<script lang="ts">
  import { invoke } from "@tauri-apps/api/core";
  import { getCurrentWindow } from "@tauri-apps/api/window";
  import { untrack } from "svelte";
  import ChevronRight from "@lucide/svelte/icons/chevron-right";
  import ScrollText from "@lucide/svelte/icons/scroll-text";
  import Square from "@lucide/svelte/icons/square";
  import SquareTerminal from "@lucide/svelte/icons/square-terminal";
  import TriangleAlert from "@lucide/svelte/icons/triangle-alert";
  import { confirmDesktopDeletion } from "../lib/confirm-deletion";
  import { createDiagnosticLogger, createFailureStreakReporter } from "../lib/diagnostic-logging";
  import { formatBytes } from "../lib/format-bytes";
  import { iconButtonClass } from "../lib/icon-button";
  import { startProcessPoller } from "../lib/project-processes-poller";
  import {
    formatUptime, processGroups, processSourceLabel, visibleProcessRows,
    type ProcessRow, type ProjectBackgroundJob, type ProjectProcess, type ProjectProcessesSnapshot,
  } from "../lib/project-processes";
  import { stopExternalProcess, type StopOutcome } from "../lib/stop-external-process";
  import { countBadgeClass, emptyStateClass } from "../lib/status-text";
  import ProcessIcon from "./ProcessIcon.svelte";

  let { workspace, jobs = [], onOpenTerminal, onStopJob, onOpenJobLog }: {
    workspace: string;
    jobs?: readonly ProjectBackgroundJob[];
    onOpenTerminal: (terminalId: string) => void;
    onStopJob: (sessionId: string, jobId: string) => void | Promise<void>;
    onOpenJobLog: (path: string) => void;
  } = $props();

  let samples = $state.raw<{ current?: ProjectProcessesSnapshot; previous?: ProjectProcessesSnapshot }>({});
  let loadError = $state<string | null>(null);
  let stopError = $state<string | null>(null);
  /** Row keys whose stop request is in flight. */
  let stopping = $state.raw<ReadonlySet<string>>(new Set());
  /** Row keys whose child processes are hidden. */
  let collapsed = $state.raw<ReadonlySet<string>>(new Set());
  let poller: ReturnType<typeof startProcessPoller> | undefined;

  const target = $derived(workspace);
  const groups = $derived(samples.current ? processGroups(samples.current, samples.previous, jobs) : undefined);

  function message(error: unknown): string {
    return error instanceof Error ? error.message : String(error);
  }

  $effect(() => {
    const requestWorkspace = target;
    samples = {};
    loadError = null;
    stopError = null;
    if (!requestWorkspace) return;
    const logger = createDiagnosticLogger(() => ({ workspace: requestWorkspace }));
    const failures = createFailureStreakReporter((error) => logger.warn("frontend:processes", error));
    const active = untrack(() => startProcessPoller({
      load: () => invoke<ProjectProcessesSnapshot>("project_processes", {
        workspace: requestWorkspace,
        jobPids: jobs.flatMap(({ job }) => job.pid ?? []),
      }),
      visible: () => !document.hidden,
      onSnapshot: (current) => {
        failures.success();
        samples = { current, previous: samples.current };
        loadError = null;
      },
      onError: (error) => {
        failures.failure(error);
        loadError = message(error);
      },
    }));
    poller = active;
    return () => {
      active.stop();
      if (poller === active) poller = undefined;
    };
  });

  export function refresh(): void {
    poller?.refresh();
  }

  function toggleChildren(key: string): void {
    const next = new Set(collapsed);
    if (!next.delete(key)) next.add(key);
    collapsed = next;
  }

  async function whileStopping<T>(key: string, request: () => Promise<T>): Promise<T> {
    const owner = poller;
    stopping = new Set(stopping).add(key);
    try {
      return await request();
    } finally {
      const next = new Set(stopping);
      next.delete(key);
      stopping = next;
      if (poller === owner) owner?.refresh();
    }
  }

  async function runStop(key: string, action: (isCurrent: () => boolean) => Promise<void>): Promise<void> {
    if (stopping.has(key)) return;
    const owner = poller;
    const requestWorkspace = workspace;
    const isCurrent = () => poller === owner;
    stopError = null;
    try {
      await action(isCurrent);
    } catch (error) {
      createDiagnosticLogger(() => ({ workspace: requestWorkspace })).warn("frontend:processes-stop", error);
      if (isCurrent()) stopError = message(error);
    }
  }

  function stopTerminal(key: string, terminalId: string): Promise<void> {
    return runStop(key, () => whileStopping(key, () =>
      invoke("package_terminal_stop", { windowLabel: getCurrentWindow().label, terminalId })));
  }

  function stopExternal(key: string, process: ProjectProcess): Promise<void> {
    const requestWorkspace = workspace;
    return runStop(key, (isCurrent) => stopExternalProcess(process, {
      confirm: confirmDesktopDeletion,
      isCurrent,
      // The row stays enabled during a dialog, so focus can return to its button.
      stop: (force) => whileStopping(key, () => invoke<StopOutcome>("project_process_stop", {
        workspace: requestWorkspace, pid: process.pid, startedAtMs: process.startedAtMs, force,
      })),
    }));
  }

  async function stopJob(item: ProjectBackgroundJob): Promise<void> {
    const owner = poller;
    await onStopJob(item.sessionId, item.job.id);
    if (poller === owner) owner?.refresh();
  }

  function stats(row: ProcessRow): string {
    const { process, cpuPercent } = row;
    return [
      `PID ${process.pid}`,
      // Before the other values, so a narrow panel does not cut the ports off.
      process.ports.length ? process.ports.map((port) => `:${port}`).join(" ") : undefined,
      formatUptime((samples.current?.checkedAtMs ?? process.startedAtMs) - process.startedAtMs),
      cpuPercent === undefined ? undefined : `${cpuPercent.toFixed(1)}% CPU`,
      process.memoryBytes === undefined ? undefined : formatBytes(process.memoryBytes),
    ].filter(Boolean).join(" · ");
  }
</script>

{#snippet processRow(row: ProcessRow)}
  {@const process = row.process}
  {@const job = row.job}
  {@const terminalId = process.terminalId}
  {@const isCollapsed = row.descendants > 0 && collapsed.has(row.key)}
  <li
    class="flex min-w-0 items-start gap-1 border-b border-border py-1.5 pr-2 last:border-b-0 hover:bg-panel-hover"
    style:padding-left={`${4 + Math.min(row.depth, 5) * 12}px`}
    data-process={process.pid}
  >
    {#if row.descendants}
      <button class={iconButtonClass("sm", "panel", { extra: "-my-1" })} type="button" title={isCollapsed ? "Show child processes" : "Hide child processes"} aria-label={`Child processes of ${process.name}, PID ${process.pid}`} aria-expanded={!isCollapsed} onclick={() => toggleChildren(row.key)}><ChevronRight class={["h-3.5 w-3.5 transition-transform motion-reduce:transition-none", !isCollapsed && "rotate-90"]} aria-hidden="true" /></button>
    {:else}
      <span class="w-6 shrink-0" aria-hidden="true"></span>
    {/if}
    <ProcessIcon source={process.source} appPath={process.appPath} />
    <div class="ml-1 min-w-0 flex-1">
      <div class="flex min-w-0 items-baseline gap-2 text-xs">
        <span class="min-w-0 truncate font-medium" title={process.cwd}>{job?.job.description ?? process.name}</span>
        <span class="shrink-0 text-muted-foreground">{processSourceLabel(row)}</span>
        {#if isCollapsed}<span class="shrink-0 text-muted-foreground tabular-nums" title={`Hidden child processes: ${row.descendants}`}>+{row.descendants}</span>{/if}
      </div>
      <p class="truncate font-mono text-xs text-muted-foreground" title={process.command}>{process.command}</p>
      <p class="truncate font-mono text-xs text-muted-foreground tabular-nums" title={stats(row)}>{stats(row)}</p>
      {#if job}<p class="truncate text-xs text-muted-foreground" title={job.sessionTitle}>{job.sessionTitle}</p>{/if}
    </div>
    {#if terminalId}
      <button class={iconButtonClass("sm", "panel")} type="button" title="Open terminal" aria-label={`Open terminal of ${process.name}`} onclick={() => onOpenTerminal(terminalId)}><SquareTerminal class="h-3.5 w-3.5" aria-hidden="true" /></button>
      <button class={iconButtonClass("sm", "panel", { tone: "danger" })} type="button" title="Stop terminal" aria-label={`Stop terminal ${process.name}`} disabled={stopping.has(row.key)} onclick={() => void stopTerminal(row.key, terminalId)}><Square class="h-3.5 w-3.5" aria-hidden="true" /></button>
    {:else if job}
      <button class={iconButtonClass("sm", "panel")} type="button" title="Open log" aria-label={`Open log of background job ${job.job.id}`} onclick={() => onOpenJobLog(job.job.logPath)}><ScrollText class="h-3.5 w-3.5" aria-hidden="true" /></button>
      <button class={iconButtonClass("sm", "panel", { tone: "danger" })} type="button" title={job.canStop ? "Stop background job" : "Session is not ready"} aria-label={`Stop background job ${job.job.id}`} disabled={!job.canStop || job.stopping} onclick={() => void stopJob(job)}><Square class="h-3.5 w-3.5" aria-hidden="true" /></button>
    {:else if process.stoppable}
      <button class={iconButtonClass("sm", "panel", { tone: "danger" })} type="button" title="Stop process…" aria-label={`Stop process ${process.name}, PID ${process.pid}`} disabled={stopping.has(row.key)} onclick={() => void stopExternal(row.key, process)}><Square class="h-3.5 w-3.5" aria-hidden="true" /></button>
    {/if}
  </li>
{/snippet}

{#snippet processGroup(title: string, rows: readonly ProcessRow[], empty: string)}
  <section aria-label={title}>
    <h3 class="sticky top-0 z-10 flex h-8 items-center gap-2 border-b border-border bg-panel px-3 text-xs font-semibold text-muted-foreground">
      <span class="min-w-0 truncate">{title}</span><span class={countBadgeClass}>{rows.length}</span>
    </h3>
    {#if rows.length}
      <ul>{#each visibleProcessRows(rows, collapsed) as row (row.key)}{@render processRow(row)}{/each}</ul>
    {:else}
      <p class={emptyStateClass}>{empty}</p>
    {/if}
  </section>
{/snippet}

<div class="min-h-0 min-w-0 overflow-x-hidden overflow-y-auto bg-panel">
  {#each [loadError, stopError] as error}
    {#if error}
      <div class="flex items-start gap-2 border-b border-border px-3 py-2 text-xs text-tool-error" role="alert">
        <TriangleAlert class="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" /><span class="min-w-0 break-words">{error}</span>
      </div>
    {/if}
  {/each}
  {#if !workspace}
    <p class={emptyStateClass}>Open a project to see its processes.</p>
  {:else if groups}
    {@render processGroup("Started by Pix", groups.pix, "Pix has not started any processes for this project.")}
    {@render processGroup("Other processes in project folder", groups.other, "No other processes run in this project folder.")}
    {#if samples.current?.omitted}
      <p class="px-3 py-2 text-xs text-muted-foreground">{samples.current.omitted} more processes are not shown.</p>
    {/if}
  {:else if !loadError}
    <p class={emptyStateClass}>Loading processes…</p>
  {/if}
</div>
