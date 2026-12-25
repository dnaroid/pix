import { beforeEach, expect, it, vi } from "vitest";

const { invoke } = vi.hoisted(() => ({ invoke: vi.fn() }));
vi.mock("@tauri-apps/api/core", () => ({ invoke }));
import { processAppIcon } from "./process-app-icons";

beforeEach(() => { invoke.mockReset(); });

it("loads each application icon once", async () => {
  invoke.mockResolvedValue("AA==");
  const icons = await Promise.all([processAppIcon("/A.app"), processAppIcon("/A.app"), processAppIcon("/B.app")]);
  expect(icons).toEqual(Array(3).fill("data:image/png;base64,AA=="));
  expect(invoke.mock.calls).toEqual([
    ["project_process_app_icon", { appPath: "/A.app" }], ["project_process_app_icon", { appPath: "/B.app" }],
  ]);
});

it("falls back without retrying after a failure", async () => {
  invoke.mockRejectedValue(new Error("no icon"));
  expect(await processAppIcon("/Broken.app")).toBeUndefined();
  expect(await processAppIcon("/Broken.app")).toBeUndefined();
  expect(invoke.mock.calls.filter(([command]) => command === "project_process_app_icon")).toHaveLength(1);
});
