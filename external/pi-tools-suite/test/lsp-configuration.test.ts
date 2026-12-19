import { expect, test } from "bun:test";
import { workspaceConfiguration } from "../src/lsp/configuration";

test("Roslyn design-time binlogs stay disabled in a mixed configuration request", () => {
  const items = [{ section: "editor" }, { section: "projects.dotnet_binary_log_path" }, {}];
  expect(workspaceConfiguration({ items }, undefined)).toEqual([{}, null, {}]);
  const settings = { format: true };
  expect(workspaceConfiguration({ items }, settings)).toEqual([settings, null, settings]);
});
