import { describe, expect, it, vi } from "vitest";
import type { Terminal } from "@xterm/xterm";
import type { FitAddon } from "@xterm/addon-fit";
import { attachScreen, clearScreens, forgetScreen } from "./terminal-screen";
import { PACKAGE_TERMINAL_OUTPUT_EVENT as output, PACKAGE_TERMINAL_EXIT_EVENT as exit } from "../lib/package-scripts";

const bridge = vi.hoisted(() => ({
  listeners: new Map<string, Set<(event: { payload: unknown }) => void>>(),
  invoke: vi.fn(),
}));
vi.mock("@tauri-apps/api/core", () => ({ invoke: bridge.invoke }));
vi.mock("@tauri-apps/api/event", () => ({
  listen: async (name: string, callback: (event: { payload: unknown }) => void) => {
    const set = bridge.listeners.get(name) ?? new Set();
    bridge.listeners.set(name, set);
    set.add(callback);
    return () => set.delete(callback);
  },
}));
vi.mock("../lib/diagnostic-logging", () => ({ createDiagnosticLogger: () => ({ warn: vi.fn() }) }));
function emit(name: string, payload: unknown) {
  for (const listener of bridge.listeners.get(name) ?? []) listener({ payload });
}
function pair() {
  const terminal = { options: {}, write: vi.fn(), blur: vi.fn(), dispose: vi.fn(), element: { remove: vi.fn() } };
  return { terminal: terminal as unknown as Terminal, fit: {} as FitAddon };
}
function start(create = pair) {
  const owner = {};
  let snapshot!: (value: unknown) => void;
  let ready!: () => void;
  const started = new Promise<void>(resolve => ready = resolve);
  bridge.invoke.mockReset().mockResolvedValue(undefined).mockImplementationOnce(() => {
    ready();
    return new Promise(resolve => snapshot = resolve);
  });
  const first = attachScreen(owner, "/a", "a", create);
  return { first, owner, started, resolve: (text: string) => snapshot({
    id: "a", status: "running", outputPosition: text.length, outputBase64: btoa(text),
  }) };
}
describe("project terminal screens", () => {
  it("preserves xterm's real alternate buffer and a split CSI across reattachment", async () => {
    const { Terminal } = await import("@xterm/xterm");
    const terminal = new Terminal({ cols: 40, rows: 10 });
    const { owner, first, started, resolve } = start(() => ({ ...pair(), terminal }));
    try {
      await started;
      const prefix = "shell\x1b[?1049h\x1b[2;3Heditor\x1b[";
      resolve(prefix);
      await Promise.resolve();
      first.detach();
      const push = (s: string, offset: number) => emit(output, {
        terminalId: "a", dataBase64: btoa(s), outputPosition: offset + s.length,
      });
      const suffix = "3;4Hchanged";
      push(suffix, prefix.length);
      const second = attachScreen(owner, "/a", "a", pair);
      await new Promise<void>(done => second.terminal.write("", done));
      expect(terminal.buffer.active.type).toBe("alternate");
      expect(terminal.buffer.active.getLine(1)?.translateToString(true)).toBe("  editor");
      expect(terminal.buffer.active.getLine(2)?.translateToString(true)).toBe("   changed");
      push("\x1b[?1049l", prefix.length + suffix.length);
      await new Promise<void>(done => terminal.write("", done));
      expect(terminal.buffer.active.type).toBe("normal");
      expect(terminal.buffer.active.getLine(0)?.translateToString(true)).toBe("shell");
    } finally { clearScreens(owner); }
  });
  it("keeps the original alternate screen across detach, ring overflow, and an exit", async () => {
    const { owner, first, started, resolve } = start();
    await started;
    const prefix = "\x1b[?1049h";
    resolve(prefix);
    await Promise.resolve();
    first.detach();
    const chunk = "z".repeat(65536);
    for (let i = 1; i <= 9; i++) {
      emit(output, { terminalId: "a", dataBase64: btoa(chunk), outputPosition: prefix.length + chunk.length * i });
    }
    emit(output, { terminalId: "b", dataBase64: btoa("wrong"), outputPosition: 5 });
    const second = attachScreen(owner, "/a", "a", pair);
    expect(second.terminal).toBe(first.terminal);
    expect(second.terminal.options.cursorBlink).toBe(true);
    expect(second.terminal.write).toHaveBeenCalledTimes(10);
    expect(second.terminal.write).toHaveBeenNthCalledWith(1, prefix);
    emit(exit, { terminalId: "a", status: "exited" });
    expect(bridge.listeners.get(output)?.size).toBe(0);
    forgetScreen("a");
    second.detach();
    clearScreens(owner);
    expect(second.terminal.dispose).toHaveBeenCalledOnce();
  });
  it("removes late native subscriptions and never revives a cleared project", async () => {
    const { owner, first, started, resolve } = start();
    await started;
    clearScreens(owner);
    resolve("old");
    await Promise.resolve();
    expect(bridge.invoke).toHaveBeenLastCalledWith("package_terminal_unsubscribe", { subscriber: bridge.invoke.mock.calls[0]![1].subscriber });
    expect(bridge.listeners.get(exit)?.size).toBe(0);
    expect(first.terminal.write).not.toHaveBeenCalled();
  });
  it("handles exit and overlapping output during initial subscribe exactly once", async () => {
    const { owner, first, started, resolve } = start();
    await started;
    emit(output, { terminalId: "a", dataBase64: btoa("bc"), outputPosition: 3 });
    emit(exit, { terminalId: "a", status: "exited" });
    resolve("ab");
    await Promise.resolve();
    expect(first.terminal.write).toHaveBeenCalledExactlyOnceWith("abc");
    expect(bridge.listeners.get(output)?.size).toBe(0);
    clearScreens(owner);
  });
});
