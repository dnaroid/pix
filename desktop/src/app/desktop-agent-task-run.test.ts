import { describe, expect, it, vi } from "vitest";
import { createDesktopProjectActionServices } from "./desktop-project-action-services";
import type { ProjectTask } from "../lib/project-tasks";
import { SUPERVISOR_WORKER_PREAMBLE, type SupervisorStartRequest } from "../../../acp/src/acp/supervisor-contract";

const actions = vi.hoisted(() => ({ actionId: null as string | null, runTaskFromAgent: vi.fn(), startFromAgent: vi.fn() }));
const native = vi.hoisted(() => ({ invoke: vi.fn() }));
vi.mock("@tauri-apps/api/core", () => ({ invoke: native.invoke }));
vi.mock("./project-actions.svelte", () => ({ createProjectActions: () => actions }));

function fixture() {
  let workspace = "/project";
  let client = {};
  const task = { id: "saved-task", title: "Updated by agent" } as ProjectTask;
  const configOptions = [{ id: "model", type: "select", currentValue: "provider/hidden", options: [
    { value: "provider/favorite", name: "Favorite", _meta: { "pix.thinkingLevels": ["off", "high"] } },
    { value: "provider/hidden", name: "Hidden" }, { value: "pix:auto", name: "Auto" },
  ] }];
  native.invoke.mockReset().mockResolvedValue({ content: '{"visibleModels":["provider/favorite","provider/unavailable"]}' });
  const tasks = { saving: false, loading: false, loadFailed: false,
    document: { version: 1, tasks: [] as unknown[] },
    load: vi.fn(async () => { tasks.document.tasks = [task]; }),
  };
  const state = { sessionId: "sup" as string | null };
  const draft = { active: false };
  const loadSession = vi.fn(async (_sessionId: string) => {});
  const reportError = vi.fn();
  const services = createDesktopProjectActionServices({
    client: () => client, workspace: () => workspace, canUseSession: () => true, state, reportError,
    sessions: { runtime: { getConfigOptions: () => configOptions }, catalog: {} },
    transitions: { sessionTabs: { loadSession }, draft }, project: { tasks },
  } as any);
  actions.runTaskFromAgent.mockReset().mockResolvedValue({ sessionId: "child", outcome: "started" });
  actions.startFromAgent.mockReset().mockResolvedValue("worker");
  actions.actionId = null;
  return { services, tasks, task, state, draft, loadSession, setWorkspace: (value: string) => { workspace = value; },
    replaceClient: () => { client = {}; } };
}

describe("supervisor start boundary", () => {
  const prefix = `${SUPERVISOR_WORKER_PREAMBLE}\n\n`;
  const start = (item: SupervisorStartRequest["item"], extra: Partial<SupervisorStartRequest> = {}): SupervisorStartRequest =>
    ({ requestId: "s1", cwd: "/project", sourceSessionId: "sup", item, ...extra });

  it("launches plans and prompts with the worker rules and the requested model", async () => {
    const { services } = fixture();
    const signal = new AbortController().signal;
    await expect(services.startFromSupervisor(start({ kind: "plan", path: ".pi/plans/p.md" }, { modelRef: "p/m" }), signal))
      .resolves.toEqual({ sessionId: "worker" });
    expect(actions.startFromAgent).toHaveBeenCalledWith({ kind: "plan", path: ".pi/plans/p.md" }, signal, prefix, "p/m");
    await services.startFromSupervisor(start({ kind: "prompt", text: "fix it" }), signal);
    expect(actions.startFromAgent).toHaveBeenLastCalledWith({ kind: "prompt", text: "fix it" }, signal, prefix, undefined);
  });

  it("runs a fresh saved task with the worker rules and refuses one already linked to a session", async () => {
    const { services, tasks, task } = fixture();
    const signal = new AbortController().signal;
    await expect(services.startFromSupervisor(start({ kind: "task", taskId: task.id }), signal)).resolves.toEqual({ sessionId: "child" });
    expect(tasks.load).toHaveBeenCalledWith("/project");
    expect(actions.runTaskFromAgent).toHaveBeenCalledWith(task, signal, undefined, prefix);
    task.sessionId = "old";
    await expect(services.startFromSupervisor(start({ kind: "task", taskId: task.id }), signal)).rejects.toThrow("already has session old");
    await expect(services.startFromSupervisor(start({ kind: "task", taskId: "missing" }), signal)).rejects.toThrow("Unknown project task id");
    expect(actions.runTaskFromAgent).toHaveBeenCalledOnce();
  });

  it("uses the supervisor suggestion only for tasks without a saved model", async () => {
    const { services, task } = fixture();
    const signal = new AbortController().signal;
    const request = start({ kind: "task", taskId: task.id }, { modelRef: "provider/simple:low" });
    await services.startFromSupervisor(request, signal);
    expect(actions.runTaskFromAgent).toHaveBeenLastCalledWith(task, signal, "provider/simple:low", prefix);
    task.modelRef = "provider/saved:high";
    await services.startFromSupervisor(request, signal);
    expect(actions.runTaskFromAgent).toHaveBeenLastCalledWith(task, signal, undefined, prefix);
    expect(task.modelRef).toBe("provider/saved:high");
  });

  it.each(["task", "prompt"] as const)("returns focus to the origin tab after a %s worker is dispatched", async (kind) => {
    const { services, state, task, loadSession } = fixture();
    const launched = kind === "task" ? "child" : "worker";
    const launch = kind === "task" ? actions.runTaskFromAgent : actions.startFromAgent;
    const result = kind === "task" ? { sessionId: launched, outcome: "started" } : launched;
    launch.mockImplementationOnce(async () => { state.sessionId = launched; return result; });
    const item: SupervisorStartRequest["item"] = kind === "task" ? { kind: "task", taskId: task.id } : { kind: "prompt", text: "x" };
    await expect(services.startFromSupervisor(start(item), new AbortController().signal)).resolves.toEqual({ sessionId: launched });
    expect(loadSession).toHaveBeenCalledExactlyOnceWith("sup");
  });

  it.each(["navigated", "draft origin", "workspace"])("keeps the current tab when the %s", async (reason) => {
    const harness = fixture();
    if (reason === "draft origin") harness.draft.active = true;
    actions.startFromAgent.mockImplementationOnce(async () => {
      // The worker tab was activated, then the user (or a project switch) moved on.
      harness.state.sessionId = reason === "navigated" ? "other" : "worker";
      if (reason === "workspace") harness.setWorkspace("/elsewhere");
      return "worker";
    });
    await harness.services.startFromSupervisor(start({ kind: "prompt", text: "x" }), new AbortController().signal);
    expect(harness.loadSession).not.toHaveBeenCalled();
  });

  it.each(["workspace", "busy", "aborted"])("refuses to launch when the window is %s", async (reason) => {
    const { services } = fixture();
    const controller = new AbortController();
    if (reason === "aborted") controller.abort();
    if (reason === "busy") actions.actionId = "other-task";
    const request = start({ kind: "prompt", text: "x" }, reason === "workspace" ? { cwd: "/elsewhere" } : {});
    await expect(services.startFromSupervisor(request, controller.signal)).rejects.toThrow("busy or showing another project");
    expect(actions.startFromAgent).not.toHaveBeenCalled();
  });
});
