import type { ProjectProcess } from "./project-processes";

/** Mirrors `StopOutcome` in src-tauri/src/project_processes.rs. */
export type StopOutcome = "exited" | "running";

export interface StopExternalProcessOptions {
  readonly confirm: (message: string, options: { title: string; okLabel: string }) => Promise<boolean>;
  readonly stop: (force: boolean) => Promise<StopOutcome>;
  /** False once the panel closed or shows another project. */
  readonly isCurrent: () => boolean;
}

const MAX_COMMAND_CHARS = 300;

function describeProcess(process: ProjectProcess): string {
  const command = process.command.length > MAX_COMMAND_CHARS
    ? `${process.command.slice(0, MAX_COMMAND_CHARS)}…`
    : process.command;
  return `${process.name} (PID ${process.pid})\n${command}`;
}

/** Ask, stop, and ask again before forcing a process that ignored the request. */
export async function stopExternalProcess(
  process: ProjectProcess,
  { confirm, stop, isCurrent }: StopExternalProcessOptions,
): Promise<void> {
  const description = describeProcess(process);
  const confirmed = await confirm(
    `${description}\n\nPix did not start this process. Unsaved work in it may be lost. Its child processes are not stopped.`,
    { title: "Stop external process?", okLabel: "Stop" },
  );
  if (!confirmed || !isCurrent()) return;
  if (await stop(false) === "exited" || !isCurrent()) return;
  const forced = await confirm(
    `${description}\n\nThe process is still running after the stop request. Force stop ends it immediately, without letting it clean up.`,
    { title: "Force stop process?", okLabel: "Force stop" },
  );
  if (!forced || !isCurrent()) return;
  if (await stop(true) === "running") throw new Error(`Process ${process.pid} is still running after a force stop`);
}
