import { describe, expect, test } from "bun:test";
import { aliasSkillsSection, registerAliasSkillsPrompt, sdkSkillsSectionWithRule, SIMPLIFY_TIMING_RULE } from "../src/model-tools/skills-prompt.js";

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
		// Without simplify the SDK renders its own section.
		expect(e.systemPromptOptions.sections.skills).toBeUndefined();
	});

	test("adds nothing without a reader, with only hidden readers, or without visible skills", () => {
		expect(aliasSkillsSection({ selectedTools: ["custom"], skills: SKILLS })).toBeUndefined();
		expect(aliasSkillsSection({ selectedTools: ["Read"], hiddenTools: ["Read"], skills: SKILLS })).toBeUndefined();
		expect(aliasSkillsSection({ selectedTools: ["Read"], skills: [SKILLS[1]] })).toBeUndefined();
		expect(aliasSkillsSection({ selectedTools: ["Read"], skills: [] })).toBeUndefined();
	});

	test("adds the simplify timing rule to both profiles only when simplify is a visible skill", () => {
		const simplify = { ...SKILLS[0], name: "simplify", description: "Review changed code.", filePath: "/skills/simplify/SKILL.md", baseDir: "/skills/simplify" };
		const withSimplify = [...SKILLS, simplify];

		const alias = event(["Read", "Edit", "Bash"], { skills: withSimplify });
		handler()(alias);
		expect(alias.systemPromptOptions.sections.skills).toContain(`${SIMPLIFY_TIMING_RULE}\n<available_skills>`);
		expect(alias.systemPromptOptions.sections.skills).toContain("<name>simplify</name>");

		const codex = event(["read", "shell", "apply_patch"], { skills: withSimplify });
		expect(handler()(codex)).toBeUndefined();
		const section = codex.systemPromptOptions.sections.skills;
		expect(section).toContain("Use the read tool to load a skill's file");
		expect(section).toContain(`${SIMPLIFY_TIMING_RULE}\n<available_skills>`);
		expect(section.split(SIMPLIFY_TIMING_RULE).length).toBe(2);

		expect(aliasSkillsSection({ selectedTools: ["Read"], skills: SKILLS })).not.toContain(SIMPLIFY_TIMING_RULE);
		expect(sdkSkillsSectionWithRule({ selectedTools: ["read"], skills: SKILLS })).toBeUndefined();
		const hidden = [...SKILLS, { ...simplify, disableModelInvocation: true }];
		expect(sdkSkillsSectionWithRule({ selectedTools: ["read"], skills: hidden })).toBeUndefined();
		expect(aliasSkillsSection({ selectedTools: ["Read"], skills: hidden })).not.toContain(SIMPLIFY_TIMING_RULE);
		expect(sdkSkillsSectionWithRule({ selectedTools: ["custom"], skills: withSimplify })).toBeUndefined();
		expect(sdkSkillsSectionWithRule({ selectedTools: ["read"], hiddenTools: ["read"], skills: withSimplify })).toContain("Load a skill's file when");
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
