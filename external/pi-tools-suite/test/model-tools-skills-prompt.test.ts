import { describe, expect, test } from "bun:test";
import { aliasSkillsSection, registerAliasSkillsPrompt } from "../src/model-tools/skills-prompt.js";

const SKILLS = [
	{ name: "skill-creator", description: "Author and edit pi Agent-Skills.", filePath: "/skills/skill-creator/SKILL.md", baseDir: "/skills/skill-creator", sourceInfo: {} as any, disableModelInvocation: false },
	{ name: "hidden-skill", description: "Should not appear.", filePath: "/skills/hidden/SKILL.md", baseDir: "/skills/hidden", sourceInfo: {} as any, disableModelInvocation: true },
];

function handler() {
	let registered: any;
	registerAliasSkillsPrompt({ on: (_name: string, fn: any) => { registered = fn; } } as any);
	return registered as (event: any) => any;
}

function event(selectedTools: string[], extra: Record<string, unknown> = {}) {
	return {
		systemPrompt: "base prompt",
		systemPromptOptions: { selectedTools, hiddenTools: [], sections: {} as Record<string, string>, skills: SKILLS, ...extra },
	};
}

describe("alias skills prompt", () => {
	test("adds a structured skills section for the Claude alias profile", () => {
		const e = event(["custom", "Read", "Edit", "Bash"]);
		expect(handler()(e)).toBeUndefined();
		const section = e.systemPromptOptions.sections.skills;
		expect(section).toContain("<available_skills>");
		expect(section).toContain("<name>skill-creator</name>");
		expect(section).toContain("<location>/skills/skill-creator/SKILL.md</location>");
		expect(section).not.toContain("hidden-skill");
		expect(section).not.toContain("Use the read tool");
	});

	test("leaves the Codex profile and native tools to the SDK section", () => {
		expect(aliasSkillsSection({ selectedTools: ["read", "shell", "apply_patch"], skills: SKILLS })).toBeUndefined();
		expect(aliasSkillsSection({ selectedTools: ["Read", "bash"], skills: SKILLS })).toBeUndefined();
		const e = event(["read", "shell"]);
		expect(handler()(e)).toBeUndefined();
		expect(e.systemPromptOptions.sections.skills).toBeUndefined();
	});

	test("adds nothing without a reader, with only hidden readers, or without visible skills", () => {
		expect(aliasSkillsSection({ selectedTools: ["custom"], skills: SKILLS })).toBeUndefined();
		expect(aliasSkillsSection({ selectedTools: ["Read"], hiddenTools: ["Read"], skills: SKILLS })).toBeUndefined();
		expect(aliasSkillsSection({ selectedTools: ["Read"], skills: [SKILLS[1]] })).toBeUndefined();
		expect(aliasSkillsSection({ selectedTools: ["Read"], skills: [] })).toBeUndefined();
	});

	test("appends the section once to a prompt forced by an earlier handler", () => {
		const e = event(["Read"], { forceSystemPrompt: "forced" });
		const result = handler()(e);
		expect(result.systemPrompt.startsWith("base prompt\n\n<skills>\n")).toBe(true);
		expect((result.systemPrompt.match(/<available_skills>/g) ?? []).length).toBe(1);

		const again = { ...e, systemPrompt: result.systemPrompt };
		expect(handler()(again)).toBeUndefined();
	});
});
