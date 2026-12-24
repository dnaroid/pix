import { describe, expect, it, vi } from "vitest";
import { sessionTabModelDisplayOptions } from "../lib/session-tab-model";
import { createModelConfigActions } from "./model-config-actions";
import type { ModelConfigOptions } from "./model-config-options";
import type { ModelDraftConfig } from "./model-draft-config.svelte";
import type { ModelPickerState } from "./model-picker-state.svelte";

function setup(refresh = async () => {}) {
  let active = false;
  let workspace = "/project";
  const focusComposer = vi.fn();
  const options = {
    workspace: () => workspace,
    draftSessionTabActive: () => active,
    openDraftSessionTab: async () => { active = true; },
    focusComposer,
  } as unknown as ModelConfigOptions;
  const applySelection = vi.fn();
  const draft = {
    autoRoutingAvailable: true,
    configOptions: [],
    refresh,
    applySelection,
  } as unknown as ModelDraftConfig;
  const picker = { draft: false, open: true, close: () => { picker.open = false; } };
  const actions = createModelConfigActions(options, draft, picker as unknown as ModelPickerState);
  return {
    actions, focusComposer, applySelection, picker,
    leaveDraft: () => { active = false; },
    changeWorkspace: () => { workspace = "/other"; },
  };
}

describe("direct thinking switch", () => {
  const config = (thinking: string) => sessionTabModelDisplayOptions({ modelRef: "provider/model", modelName: "Model", thinking });
  const thinkingOption = config("low")[1]!;

  function setupSwitch(draftActive: boolean) {
    let current = true;
    const rememberThinkingPreference = vi.fn(async () => {});
    const setConfigOption = vi.fn(async () => ({ configOptions: config("high") }));
    const client = { setConfigOption };
    const runtime = {
      configChangeInProgress: vi.fn(() => false), beginConfigChange: () => 1, endConfigChange: vi.fn(),
      isReady: () => true, configChangeIsCurrent: () => current, setConfigOptions: vi.fn(),
    };
    const reportError = vi.fn();
    const options = {
      client: () => client, draftSessionTabActive: () => draftActive,
      activeSessionId: () => draftActive ? null : "session", activeSessionRuntimeReady: () => true,
      preferences: { rememberThinkingPreference }, runtime, reportError,
    } as unknown as ModelConfigOptions;
    const draft = {
      configOptions: config("low"),
      applyConfigValue: vi.fn((_id: string, level: string) => { draft.configOptions = config(level); }),
    };
    const actions = createModelConfigActions(options, draft as unknown as ModelDraftConfig, {} as ModelPickerState);
    return { actions, draft, runtime, setConfigOption, rememberThinkingPreference, reportError, supersede: () => { current = false; } };
  }

  it("applies to the live session and remembers the level for its model", async () => {
    const state = setupSwitch(false);
    await state.actions.setConfig(thinkingOption, "high");
    expect(state.setConfigOption).toHaveBeenCalledWith("session", thinkingOption, "high");
    expect(state.runtime.setConfigOptions).toHaveBeenCalledWith("session", config("high"));
    expect(state.rememberThinkingPreference).toHaveBeenCalledWith("provider/model", "high");
    expect(state.runtime.endConfigChange).toHaveBeenCalledWith("session", 1);
  });

  it("stages the level on a draft without a live request", async () => {
    const state = setupSwitch(true);
    await state.actions.setConfig(thinkingOption, "high");
    expect(state.draft.applyConfigValue).toHaveBeenCalledWith("thought_level", "high");
    expect(state.setConfigOption).not.toHaveBeenCalled();
    expect(state.rememberThinkingPreference).toHaveBeenCalledWith("provider/model", "high");
  });

  it("drops a superseded completion", async () => {
    const state = setupSwitch(false);
    const pending = state.actions.setConfig(thinkingOption, "high");
    state.supersede();
    await pending;
    expect(state.runtime.setConfigOptions).not.toHaveBeenCalled();
    expect(state.rememberThinkingPreference).not.toHaveBeenCalled();
  });

  it("reports a failed change without remembering it", async () => {
    const state = setupSwitch(false);
    state.setConfigOption.mockRejectedValueOnce(new Error("rejected"));
    await state.actions.setConfig(thinkingOption, "high");
    expect(state.reportError).toHaveBeenCalledOnce();
    expect(state.rememberThinkingPreference).not.toHaveBeenCalled();
  });
});

describe("Auto model confirmation focus", () => {
  it("restores draft composer focus only after configuration is ready", async () => {
    let resolve!: () => void;
    const state = setup(() => new Promise<void>((done) => { resolve = done; }));
    const pending = state.actions.applySelection("pix:auto", "off");
    await Promise.resolve();
    expect(state.picker.open).toBe(false);
    expect(state.focusComposer).not.toHaveBeenCalled();
    resolve();
    await pending;
    expect(state.applySelection).toHaveBeenCalledWith("pix:auto", "off");
    expect(state.focusComposer).toHaveBeenCalledOnce();
    expect(state.applySelection.mock.invocationCallOrder[0]!).toBeLessThan(state.focusComposer.mock.invocationCallOrder[0]!);
  });

  it.each(["session", "workspace", "picker"])("ignores late completion after changing %s", async (destination) => {
    let resolve!: () => void;
    const state = setup(() => new Promise<void>((done) => { resolve = done; }));
    const pending = state.actions.applySelection("pix:auto", "off");
    await Promise.resolve();
    if (destination === "session") state.leaveDraft();
    if (destination === "workspace") state.changeWorkspace();
    if (destination === "picker") state.picker.open = true;
    resolve();
    await pending;
    expect(state.applySelection).not.toHaveBeenCalled();
    expect(state.focusComposer).not.toHaveBeenCalled();
  });

  it("does not focus on a failed configuration load", async () => {
    const state = setup(async () => { throw new Error("load failed"); });
    await expect(state.actions.applySelection("pix:auto", "off")).rejects.toThrow("load failed");
    expect(state.focusComposer).not.toHaveBeenCalled();
  });
});
