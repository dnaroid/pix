import { describe, expect, it } from "vitest";
import source from "./ModelSetupDialog.svelte?raw";

describe("ModelSetupDialog", () => {
  it("filters audio choices using capability metadata and includes the Audio group", () => {
    expect(source).toContain("slot.audio ? audioOptions");
    expect(source).toContain("m.audio && m.ref.startsWith");
    expect(source).toContain('["Frontier", "Sub-agents", "Context", "Vision", "Audio"]');
  });
  it("uses the Pix listbox, never a native select, and persists dismissal", () => {
    expect(source).toContain("SettingsModelSelect");
    expect(source).not.toContain("<select");
    expect(source).toContain("DISMISSED_KEY");
    expect(source).toContain("next.configured");
  });
});
