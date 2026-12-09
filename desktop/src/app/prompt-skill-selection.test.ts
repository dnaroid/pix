import { expect, it } from "vitest";
import { createPromptSkillSelection } from "./prompt-skill-selection.svelte";

it("keeps selections on the open draft only, across tab switches but not across draft instances", () => {
  let sessionId: string | null = null;
  let owner = "draft-1";
  const skills = createPromptSkillSelection({
    draftKey: () => sessionId ?? "draft",
    sessionId: () => sessionId,
    commands: () => [],
    draftSkills: () => [{ name: "demo", description: "Project skill" }],
    openDraftOwner: () => owner,
  });
  expect(skills.toggle(null, "demo")).toBe(true);
  expect(skills.current?.names).toEqual(["demo"]);
  sessionId = "saved";
  expect(skills.current).toBeUndefined();
  expect(skills.toggle(null, "demo")).toBe(false);
  sessionId = null;
  expect(skills.current?.names).toEqual(["demo"]);
  owner = "draft-2";
  expect(skills.current).toBeUndefined();
});
