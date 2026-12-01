import { describe, expect, it } from "vitest";
import { expandedSkillNames, loadedSessionSkills, sessionSkillOptions, sessionSkillRows, skillCommandText } from "./session-skills";
import type { MessageItem, ToolItem } from "./transcript-types";

function tool(skillName: string | undefined, status: ToolItem["status"]): ToolItem {
  return {
    type: "tool", id: "tool", toolCallId: "tool", title: "Read", kind: "read",
    skillName, status, content: "", diffs: [], attachments: [],
  };
}

function user(text: string, localOnly = false): MessageItem {
  return { type: "message", id: "user", role: "user", text, localOnly, attachments: [] };
}

it("lists only distinct skill commands advertised by the session", () => {
  const skill = (name: string, description: string) => ({ name, description, _meta: { "pix.commandSource": "skill" } });
  expect(sessionSkillOptions([
    skill("skill:zeta", "second"),
    skill("/skill:alpha", "first"),
    skill("skill:alpha", "duplicate"),
    skill("skill:alpha argument", "malformed"),
    { name: "skill:shadow", description: "extension", _meta: { "pix.commandSource": "extension" } },
  ])).toEqual([
    { value: "alpha", label: "alpha", description: "first" },
    { value: "zeta", label: "zeta", description: "second" },
  ]);
});

it("marks loaded skills once, keeps history-only names and filters the unified list", () => {
  const catalog = [
    { value: "alpha", label: "alpha", description: "First" },
    { value: "beta", label: "beta", description: "Second" },
  ];
  const history = ["alpha", "legacy", "alpha"];
  expect(sessionSkillRows(catalog, history, "").map(({ name, loaded }) => [name, loaded])).toEqual([
    ["alpha", true], ["legacy", true], ["beta", false],
  ]);
  expect(sessionSkillRows(catalog, history, " SECOND ").map(({ name }) => name)).toEqual(["beta"]);
  expect(sessionSkillRows(catalog, history, "leg").map(({ name }) => name)).toEqual(["legacy"]);
});

describe("loadedSessionSkills", () => {
  const expanded = '<skill name="demo" location="/skills/demo/SKILL.md">\nInstructions\n</skill>\n\nUser request';

  it("lists successful reads and expanded commands once, in transcript order", () => {
    expect(loadedSessionSkills([
      tool("first", "completed"), user(expanded), tool("demo", "completed"),
      tool("first", "completed"), tool("last", "completed"),
    ])).toEqual(["first", "demo", "last"]);
  });

  it("ignores pending or failed reads, unexpanded commands, and locally queued text", () => {
    expect(loadedSessionSkills([
      tool("pending", "pending"), tool("running", "in_progress"), tool("failed", "failed"),
      tool(undefined, "completed"), user("/skill:demo"), user(expanded, true),
      user(expanded.slice(0, expanded.indexOf("\n</skill>"))), { ...user(expanded), role: "assistant" },
    ])).toEqual([]);
  });
});

it("builds leading /skill: commands for several staged skills", () => {
  expect(skillCommandText(["a", "b"], "Do it", false)).toBe("/skill:a /skill:b Do it");
  expect(skillCommandText(["a", "b"], "", false)).toBe("/skill:a /skill:b");
  expect(skillCommandText(["a"], "", true)).toBe("/skill:a ");
});

it("reads every consecutive expanded skill block", () => {
  const block = (name: string) => `<skill name="${name}" location="/s/${name}/SKILL.md">\nBody\n</skill>`;
  expect(expandedSkillNames(`${block("a")}\n\n${block("b")}\n\nRequest`)).toEqual(["a", "b"]);
  expect(expandedSkillNames(`${block("a")}\n\nRequest ${block("b")}`)).toEqual(["a"]);
});
