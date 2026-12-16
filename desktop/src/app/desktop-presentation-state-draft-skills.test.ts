import { describe, expect, it } from "vitest";
import { createDesktopPresentationState } from "./desktop-presentation-state.svelte";

describe("draft tab slash commands", () => {
  it("offers draft skills as /skill: commands only while the draft tab is active", () => {
    const draft = { active: true, materializing: false, open: true };
    const presentation = createDesktopPresentationState({
      statusReady: () => true, workspace: () => "/project", operationRunning: () => false, draft,
      draftSkills: () => [{ name: "demo", description: "Demo skill" }],
      state: { sessionId: null },
      sessions: { catalog: { sessions: [] }, metadata: { slashCommandsBySession: new Map([
        ["a", [{ name: "session-only", description: "", _meta: {} }]],
      ]) } },
    } as never);
    const names = () => presentation.activeSlashCommands.map((command) => command.name);
    expect(names()).toContain("skill:demo");
    expect(presentation.activeSlashCommands.find((command) => command.name === "skill:demo")?._meta)
      .toEqual({ "pix.commandSource": "skill" });
    draft.active = false;
    expect(names()).not.toContain("skill:demo");
  });
});
