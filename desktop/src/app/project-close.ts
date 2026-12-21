import { projectName } from "../lib/recent-projects";

export type ProjectCloseInspection = {
  /** A file, task or Registry write is in flight: refuse instead of dropping it. */
  saving: boolean;
  /** User-facing, stable labels; each one is a separate consent category. */
  concerns: readonly string[];
};

interface Options {
  path: string;
  inspect(): Promise<ProjectCloseInspection>;
  confirm(message: string): Promise<boolean>;
  /** Gate new commands and wait for an in-flight sleep or wake. */
  hold(): Promise<void>;
  unhold(): void;
  /** Stop only this project's terminals and sessions. */
  stop(): Promise<void>;
  current(): boolean;
  refuse(message: string): void;
  report(error: unknown): void;
}

export function projectCloseMessage(path: string, concerns: readonly string[]): string {
  return `“${projectName(path)}” has unfinished work:\n\n${concerns.map((concern) => `• ${concern}`).join("\n")}`
    + "\n\nClosing the project stops its runs and terminals and discards its unsaved changes. Other projects keep running.";
}

/** Cancel stops nothing. Consent covers only the listed work: anything that
 * appears while the dialog is open is shown again before stopping. */
export function createProjectClose(options: Options) {
  let pending: Promise<boolean> | undefined;

  async function run(): Promise<boolean> {
    const accepted = new Set<string>();
    let held = false;
    let closed = false;
    try {
      for (;;) {
        const { saving, concerns } = await options.inspect();
        if (!options.current()) return false;
        if (saving) {
          options.refuse("The project is saving changes. Close it when saving finishes.");
          return false;
        }
        const fresh = concerns.filter((concern) => !accepted.has(concern));
        if (held && !fresh.length) break;
        if (fresh.length && !await options.confirm(projectCloseMessage(options.path, concerns))) return false;
        if (!options.current()) return false;
        for (const concern of concerns) accepted.add(concern);
        if (!held) {
          held = true;
          await options.hold();
        }
      }
      await options.stop();
      closed = options.current();
      return closed;
    } catch (error) {
      if (options.current()) options.report(error);
      return false;
    } finally {
      if (held && !closed && options.current()) options.unhold();
    }
  }

  return {
    request(): Promise<boolean> {
      pending ??= run().finally(() => { pending = undefined; });
      return pending;
    },
  };
}
