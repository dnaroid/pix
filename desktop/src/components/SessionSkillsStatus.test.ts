import { render } from "svelte/server";
import { expect, it, vi } from "vitest";
import SessionSkillsStatus from "./SessionSkillsStatus.svelte";

it("keeps the load history alongside a picker for the current runtime's skills", () => {
  const choose = vi.fn();
  const findSkills = vi.fn();
  const html = render(SessionSkillsStatus, { props: {
    sessionId: "a",
    findSkills,
    picker: { selected: "demo", options: [{ value: "demo", label: "demo", description: "Demo skill" }], choose },
  } }).body;
  expect(html).toContain('aria-label="Session skills"');
  expect(html).toContain("Available skills");
  expect(html).toContain('aria-label="Skill for next message"');
  expect(html).toContain(">demo</span>");
  expect(html).toContain("Loaded skills");
  expect(html).not.toContain("title=");
  expect(choose).not.toHaveBeenCalled();
  expect(findSkills).not.toHaveBeenCalled();
});
