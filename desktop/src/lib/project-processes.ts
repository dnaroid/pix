import type { BackgroundJob } from "./background-jobs";

/** Mirrors `ProcessSource` in src-tauri/src/project_processes.rs. */
export type ProcessSource = "app" | "backend" | "lsp" | "terminal" | "agent" | "helper" | "other";

export interface ProjectProcess {
  readonly pid: number;
  readonly ppid: number;
  readonly source: ProcessSource;
  readonly name: string;
  readonly command: string;
  readonly cwd?: string;
  /** Application bundle the executable belongs to. */
  readonly appPath?: string;
  readonly startedAtMs: number;
  readonly cpuTimeMs?: number;
  readonly memoryBytes?: number;
  readonly ports: readonly number[];
  readonly terminalId?: string;
  /** An external process that `project_process_stop` accepts. */
  readonly stoppable: boolean;
}

export interface ProjectProcessesSnapshot {
  readonly checkedAtMs: number;
  readonly processes: readonly ProjectProcess[];
  readonly omitted: number;
}

/** A live agent background job of one of the project's open sessions. */
export interface ProjectBackgroundJob {
  readonly sessionId: string;
  readonly sessionTitle: string;
  readonly job: BackgroundJob;
  /** The owning session can accept the stop command now. */
  readonly canStop: boolean;
  readonly stopping: boolean;
}

export interface ProcessRow {
  readonly key: string;
  readonly depth: number;
  /** Rows of the whole subtree, which directly follow this row. */
  readonly descendants: number;
  readonly process: ProjectProcess;
  /** Percent of one CPU core; undefined until two samples exist. */
  readonly cpuPercent?: number;
  /** Set only on the job's root process. */
  readonly job?: ProjectBackgroundJob;
}

export interface ProcessGroups {
  readonly pix: readonly ProcessRow[];
  readonly other: readonly ProcessRow[];
}

const SOURCE_LABELS: Record<ProcessSource, string> = {
  app: "Pix app",
  backend: "Pix backend",
  lsp: "Language server",
  terminal: "Terminal",
  agent: "Agent",
  helper: "Pix helper",
  other: "External",
};

/** Shorter windows make the CPU estimate too noisy. */
const MIN_CPU_WINDOW_MS = 200;

export function processSourceLabel(row: ProcessRow): string {
  return row.job ? "Background job" : SOURCE_LABELS[row.process.source];
}

/** PIDs are reused, so identity also includes the start time. */
export function processKey(process: ProjectProcess): string {
  return `${process.pid}:${process.startedAtMs}`;
}

/** Split a snapshot into both panel groups, children directly below parents. */
export function processGroups(
  snapshot: ProjectProcessesSnapshot,
  previous: ProjectProcessesSnapshot | undefined,
  jobs: readonly ProjectBackgroundJob[],
): ProcessGroups {
  const jobByPid = new Map(jobs.flatMap((item) => (item.job.pid === undefined ? [] : [[item.job.pid, item] as const])));
  const previousCpu = new Map(previous?.processes.map((process) => [processKey(process), process.cpuTimeMs]));
  const elapsed = previous ? snapshot.checkedAtMs - previous.checkedAtMs : 0;

  function cpuPercent(process: ProjectProcess): number | undefined {
    const before = previousCpu.get(processKey(process));
    if (before === undefined || process.cpuTimeMs === undefined || elapsed < MIN_CPU_WINDOW_MS) return undefined;
    return Math.max(0, ((process.cpuTimeMs - before) / elapsed) * 100);
  }

  function rows(processes: readonly ProjectProcess[]): ProcessRow[] {
    const pids = new Set(processes.map(({ pid }) => pid));
    const children = new Map<number, ProjectProcess[]>();
    for (const process of processes) {
      const parent = pids.has(process.ppid) && process.ppid !== process.pid ? process.ppid : 0;
      const siblings = children.get(parent);
      if (siblings) siblings.push(process);
      else children.set(parent, [process]);
    }
    const result: ProcessRow[] = [];
    const visited = new Set<number>();
    function visit(process: ProjectProcess, depth: number): void {
      if (visited.has(process.pid)) return;
      visited.add(process.pid);
      const job = process.source === "agent" ? jobByPid.get(process.pid) : undefined;
      const cpu = cpuPercent(process);
      const index = result.length;
      const row: ProcessRow = {
        key: processKey(process), depth, descendants: 0, process,
        ...(cpu === undefined ? {} : { cpuPercent: cpu }),
        ...(job ? { job } : {}),
      };
      result.push(row);
      for (const child of children.get(process.pid) ?? []) visit(child, depth + 1);
      result[index] = { ...row, descendants: result.length - index - 1 };
    }
    for (const root of children.get(0) ?? []) visit(root, 0);
    // An inconsistent sample can contain a parent cycle; still list its members.
    for (const process of processes) visit(process, 0);
    return result;
  }

  return {
    pix: rows(snapshot.processes.filter(({ source }) => source !== "other")),
    other: rows(snapshot.processes.filter(({ source }) => source === "other")),
  };
}

/** Rows left after hiding the subtrees of collapsed rows, given by row key. */
export function visibleProcessRows(rows: readonly ProcessRow[], collapsed: ReadonlySet<string>): ProcessRow[] {
  const visible: ProcessRow[] = [];
  for (let index = 0; index < rows.length; index += 1) {
    const row = rows[index]!;
    visible.push(row);
    if (collapsed.has(row.key)) index += row.descendants;
  }
  return visible;
}

export function formatUptime(durationMs: number): string {
  const seconds = Math.max(0, Math.floor(durationMs / 1000));
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h ${minutes % 60}m`;
  return `${Math.floor(hours / 24)}d ${hours % 24}h`;
}
