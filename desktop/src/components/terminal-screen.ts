import type { Terminal } from "@xterm/xterm";
import type { FitAddon } from "@xterm/addon-fit";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { createDiagnosticLogger } from "../lib/diagnostic-logging";
import { TerminalSnapshotInbox, TerminalReplay } from "../lib/terminal-replay";
import {
  PACKAGE_TERMINAL_OUTPUT_EVENT, PACKAGE_TERMINAL_EXIT_EVENT,
  type PackageTerminalOutputEvent, type PackageTerminalExitEvent, type PackageTerminalSnapshot,
} from "../lib/package-scripts";

// A surface owns a parser, not a component. The detached xterm continues
// parsing cursor movement, partial escape sequences and alternate buffers.
// Only completed PTYs can be evicted (native retains twelve per window).
type Screen = {
  terminal: Terminal;
  fit: FitAddon;
  attached: boolean;
  lease?: object;
  failed?: boolean;
  ended: boolean;
  dispose: () => void;
};
const screens = new Map<object, Map<string, Screen>>();
const completed = new Set<Screen>();

function trim() {
  for (const screen of completed) {
    if (completed.size <= 12) break;
    if (!screen.attached) screen.dispose();
  }
}

export function forgetScreen(id: string) {
  for (const group of screens.values()) group.get(id)?.dispose();
}

export function clearScreens(owner: object) {
  for (const screen of screens.get(owner)?.values() ?? []) screen.dispose();
}

export function attachScreen(owner: object, workspace: string, id: string, create: () => Pick<Screen, "terminal" | "fit">) {
  const group = screens.get(owner) ?? new Map<string, Screen>();
  let screen = group.get(id);
  if (!screen) {
    screen = startScreen(workspace, id, create(), () => {
      group.delete(id);
      if (!group.size) screens.delete(owner);
    });
    screens.set(owner, group);
    group.set(id, screen);
  }
  const lease = {};
  screen.lease = lease;
  screen.attached = true;
  screen.terminal.options.cursorBlink = true;
  return {
    terminal: screen.terminal, fit: screen.fit,
    detach() {
      if (screen.lease !== lease) return;
      screen.lease = undefined;
      screen.attached = false;
      if (screen.failed) return screen.dispose();
      screen.terminal.blur();
      screen.terminal.options.cursorBlink = false;
      screen.terminal.element?.remove();
      trim();
    },
  };
}

function startScreen(workspace: string, id: string, pair: Pick<Screen, "terminal" | "fit">, remove: () => void): Screen {
  const logger = createDiagnosticLogger(() => ({ workspace }));
  const subscriber = crypto.randomUUID();
  const off: Array<() => void> = [];
  let inbox: TerminalSnapshotInbox | undefined = new TerminalSnapshotInbox();
  let replay: TerminalReplay | undefined;
  let disposed = false;
  let subscribed = false;
  function stop() {
    for (const unlisten of off.splice(0)) unlisten();
    inbox = undefined;
    replay = undefined;
    if (!subscribed) return;
    subscribed = false;
    void invoke("package_terminal_unsubscribe", { subscriber })
      .catch(error => logger.warn("terminal:screen-unsubscribe", error));
  }
  const screen: Screen = {
    ...pair, attached: true, ended: false,
    dispose() {
      if (disposed) return;
      disposed = true;
      screen.lease = undefined;
      stop();
      remove();
      completed.delete(screen);
      pair.terminal.dispose();
    },
  };
  function end() {
    stop();
    screen.ended = true;
    completed.add(screen);
    trim();
  }
  function failed(error: unknown) {
    if (disposed || screen.ended) return;
    logger.warn("terminal:screen", error);
    pair.terminal.write("\r\n[pix] Terminal stream interrupted. Reopen this terminal.\r\n");
    screen.failed = true;
    end();
    if (!screen.attached) screen.dispose();
  }
  function write(text: string) { if (text) pair.terminal.write(text); }
  async function connect() {
    const output = await listen<PackageTerminalOutputEvent>(PACKAGE_TERMINAL_OUTPUT_EVENT, ({ payload }) => {
      if (payload.terminalId !== id || disposed) return;
      if (inbox) return inbox.accept(payload);
      try { write(replay?.append(payload) ?? ""); } catch (error) { failed(error); }
    });
    if (disposed) return output();
    off.push(output);
    const exit = await listen<PackageTerminalExitEvent>(PACKAGE_TERMINAL_EXIT_EVENT, ({ payload }) => {
      if (payload.terminalId !== id || disposed) return;
      if (inbox) return inbox.accept(payload);
      write(replay?.finish() ?? "");
      end();
    });
    if (disposed) return exit();
    off.push(exit);
    let snapshot: PackageTerminalSnapshot;
    try {
      snapshot = await invoke<PackageTerminalSnapshot>("package_terminal_screen", { terminalId: id, subscriber });
    } finally {
      subscribed = true;
      if (disposed) stop();
    }
    if (disposed || !inbox) return;
    const streams = new Map<string, TerminalReplay>();
    const view = inbox.restore(snapshot, streams);
    inbox = undefined;
    replay = streams.get(id);
    write(view.output);
    if (view.status !== "running") end();
  }
  void connect().catch(failed);
  return screen;
}
