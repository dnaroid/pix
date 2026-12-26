import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createProjectControl } from "./project-control";

const tauri = vi.hoisted(() => ({ invoke: vi.fn() }));
vi.mock("@tauri-apps/api/core", () => tauri);

const image = { mimeType: "image/png", dataBase64: "AAA" };

function fixture() {
  let workspace = "/a";
  const options = {
    workspace: () => workspace,
    refreshColors: vi.fn(), refreshLaunchCommands: vi.fn(), refreshProjectSetup: vi.fn(), scheduleSettingsSync: vi.fn(),
    generateIcon: vi.fn(async (_prompt?: string) => image),
    replaceIcon: vi.fn(async (): Promise<string | undefined> => undefined),
    warn: vi.fn(),
  };
  return { options, control: createProjectControl(options), close: () => { workspace = ""; } };
}

describe("project control", () => {
  const dispatchEvent = vi.fn();
  beforeEach(() => { vi.stubGlobal("window", { dispatchEvent }); tauri.invoke.mockReset(); dispatchEvent.mockReset(); });
  afterEach(() => vi.unstubAllGlobals());

  it("refreshes only the panels whose settings changed", async () => {
    const { options, control } = fixture();
    expect(await control({ action: "settings-changed", changed: ["color", "search"] })).toEqual({ ok: true });
    expect(options.refreshColors).toHaveBeenCalledExactlyOnceWith(["/a"]);
    expect(dispatchEvent.mock.calls[0]![0].detail).toEqual({ workspace: "/a", global: false });
    expect(options.scheduleSettingsSync).toHaveBeenCalledOnce();
    expect(options.refreshLaunchCommands).not.toHaveBeenCalled();
    expect(options.refreshProjectSetup).not.toHaveBeenCalled();

    await control({ action: "settings-changed", changed: ["registry"] });
    expect(options.refreshProjectSetup).toHaveBeenCalledExactlyOnceWith("/a");
    expect(options.scheduleSettingsSync).toHaveBeenCalledOnce();
  });

  it("initializes Git and reports a refusal", async () => {
    const { options, control } = fixture();
    expect(await control({ action: "init-git" })).toEqual({ ok: true });
    expect(tauri.invoke).toHaveBeenCalledExactlyOnceWith("git_initialize", { workspace: "/a", ensureIgnores: true });
    expect(options.refreshProjectSetup).toHaveBeenCalledOnce();
    tauri.invoke.mockRejectedValueOnce("nested repository");
    expect(await control({ action: "init-git" })).toEqual({ ok: false, error: "nested repository" });
    expect(options.warn).toHaveBeenCalledOnce();
  });

  it("does not save a logo after the project closed or the session ended", async () => {
    const { options, control, close } = fixture();
    expect(await control({ action: "generate-icon", prompt: "fox" })).toEqual({ ok: true });
    expect(options.generateIcon).toHaveBeenCalledWith("fox");
    expect(options.replaceIcon).toHaveBeenCalledExactlyOnceWith(image);

    const owner = new AbortController();
    options.generateIcon.mockImplementationOnce(async () => { owner.abort(); return image; });
    expect((await control({ action: "generate-icon" }, owner.signal)).ok).toBe(false);
    options.generateIcon.mockImplementationOnce(async () => { close(); return image; });
    expect((await control({ action: "generate-icon" })).ok).toBe(false);
    expect(options.replaceIcon).toHaveBeenCalledOnce();
  });
});
