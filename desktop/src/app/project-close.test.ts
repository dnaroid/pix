import { describe, expect, it, vi } from "vitest";
import { createProjectClose, projectCloseMessage, type ProjectCloseInspection } from "./project-close";

function fixture(inspections: ProjectCloseInspection[], answers: boolean[] = []) {
  const calls: string[] = [];
  const options = {
    path: "/work/app",
    inspect: vi.fn(async () => inspections.shift() ?? { saving: false, concerns: [] }),
    confirm: vi.fn(async (message: string) => { calls.push("confirm"); void message; return answers.shift() ?? false; }),
    hold: vi.fn(async () => { calls.push("hold"); }),
    unhold: vi.fn(() => { calls.push("unhold"); }),
    stop: vi.fn(async () => { calls.push("stop"); }),
    current: vi.fn(() => true),
    refuse: vi.fn(),
    report: vi.fn(),
  };
  return { options, calls, close: createProjectClose(options) };
}

describe("project close", () => {
  it("closes an idle project without a dialog", async () => {
    const { close, options, calls } = fixture([{ saving: false, concerns: [] }]);
    expect(await close.request()).toBe(true);
    expect(options.confirm).not.toHaveBeenCalled();
    expect(calls).toEqual(["hold", "stop"]);
  });

  it("stops nothing and resumes the idle policy on Cancel", async () => {
    const { close, calls } = fixture([{ saving: false, concerns: ["Conversations are running"] }], [false]);
    expect(await close.request()).toBe(false);
    expect(calls).toEqual(["confirm"]);
  });

  it("asks again for work that appeared while the dialog was open", async () => {
    const { close, options, calls } = fixture([
      { saving: false, concerns: ["Conversations are running"] },
      { saving: false, concerns: ["Conversations are running", "Terminal commands are running"] },
      { saving: false, concerns: ["Conversations are running", "Terminal commands are running"] },
    ], [true, false]);
    expect(await close.request()).toBe(false);
    expect(options.stop).not.toHaveBeenCalled();
    expect(calls).toEqual(["confirm", "hold", "confirm", "unhold"]);
  });

  it("refuses during a save and never drops the write", async () => {
    const { close, options } = fixture([{ saving: true, concerns: ["Preview has unsaved changes"] }]);
    expect(await close.request()).toBe(false);
    expect(options.refuse).toHaveBeenCalledOnce();
    expect(options.confirm).not.toHaveBeenCalled();
    expect(options.stop).not.toHaveBeenCalled();
  });

  it("keeps the project open and reports a failed stop", async () => {
    const { close, options, calls } = fixture([{ saving: false, concerns: [] }]);
    options.stop.mockRejectedValueOnce(new Error("Some conversations could not be stopped."));
    expect(await close.request()).toBe(false);
    expect(options.report).toHaveBeenCalledOnce();
    expect(calls).toEqual(["hold", "unhold"]);
  });

  it("coalesces repeated requests and ignores a project closed meanwhile", async () => {
    const { close, options } = fixture([{ saving: false, concerns: ["Conversations are running"] }]);
    let answer!: (value: boolean) => void;
    options.confirm.mockImplementationOnce(() => new Promise(resolve => { answer = resolve; }));
    const first = close.request();
    expect(close.request()).toBe(first);
    await vi.waitFor(() => expect(options.confirm).toHaveBeenCalledOnce());
    options.current.mockReturnValue(false);
    answer(true);
    expect(await first).toBe(false);
    expect(options.hold).not.toHaveBeenCalled();
    expect(options.stop).not.toHaveBeenCalled();
  });

  it("names the project and every category in the warning", () => {
    expect(projectCloseMessage("/work/app", ["A", "B"])).toMatch(/“app”[\s\S]*• A\n• B[\s\S]*Other projects keep running/);
  });
});
