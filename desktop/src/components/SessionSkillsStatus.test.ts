import { render } from "svelte/server";
import { expect, it, vi } from "vitest";
import SessionSkillsStatus from "./SessionSkillsStatus.svelte";

it("does not report an unavailable backend catalogue as an empty project", () => {
  const html = render(SessionSkillsStatus, { props: { unavailable: true } }).body;
  expect(html).toContain("Could not load skills from the Desktop backend.");
  expect(html).not.toContain("No skills available in this project.");
  expect(html).not.toContain("Loading skills");
});

it("renders the current runtime's skills as searchable switches without marking the draft skill as loaded", () => {
  const choose = vi.fn();
  const findSkills = vi.fn();
  const html = render(SessionSkillsStatus, { props: {
    sessionId: "a",
    findSkills,
    picker: { selected: ["demo"], options: [{ value: "demo", label: "demo", description: "Demo skill" }, { value: "other", label: "other", description: "Other" }], toggle: choose },
  } }).body;
  expect(html).toContain('aria-label="Skills in context"');
  expect(html).not.toMatch(/>(On|Off)</);
  expect(html).toContain('aria-label="Search skills"');
  expect(html).toContain('role="switch"');
  expect(html).toContain('aria-label="demo: in draft; remove from draft"');
  expect(html).toContain('aria-label="other: not loaded; add to draft"');
  expect(html).toContain('aria-checked="true"');
  expect(html).toContain('aria-checked="false"');
  expect(html).toContain("In draft");
  expect(html).not.toContain("title=");
  expect(choose).not.toHaveBeenCalled();
  expect(findSkills).not.toHaveBeenCalled();
});

it("renders selectable project skills in a new draft without a session-history scan", () => {
  const html = render(SessionSkillsStatus, { props: {
    picker: { options: [{ value: "demo", label: "demo", description: "Demo skill" }], toggle: vi.fn() },
  } }).body;
  expect(html).toContain('aria-label="Skills for new conversation"');
  expect(html).toMatch(/role="switch" aria-label="demo: not loaded; add to draft" aria-checked="false"\s*>/);
  expect(html).not.toContain("Searching session");
});
