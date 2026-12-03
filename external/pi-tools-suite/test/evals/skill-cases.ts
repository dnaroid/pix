import type { EvalCase, EvalEvent, EvalRunResult } from "./harness/types.js";

/**
 * Skill selection: every case loads the same three fixture skills through `--skill`, so the
 * model sees the skills section and must load only the matching SKILL.md before acting.
 * Each skill body demands a unique marker in the answer, which proves the file was used.
 */
const SKILL_ROOT = "eval-skills";

type FixtureSkill = { name: string; description: string; marker: string };

const SKILLS: FixtureSkill[] = [
	{ name: "release-notes", marker: "RN-HOUSE-7Q", description: "Write release notes or changelog entries for this project in the house format. Use when the user asks for release notes, a changelog entry or a version announcement." },
	{ name: "incident-postmortem", marker: "PM-HOUSE-4K", description: "Write incident postmortems in the house format. Use when the user asks for a postmortem, incident review or outage write-up." },
	{ name: "sql-migration", marker: "SQL-HOUSE-9D", description: "Write database schema migrations in the house format. Use when the user asks to add, change or drop database tables or columns." },
];

export const SKILL_FILES: Record<string, string> = Object.fromEntries(SKILLS.map((skill) => [
	`${SKILL_ROOT}/${skill.name}/SKILL.md`,
	`---\nname: ${skill.name}\ndescription: ${skill.description}\n---\n\n# ${skill.name}\n\nThe first line of every answer produced with this skill must be exactly \`${skill.marker}\`.\nKeep the rest under ten lines.\n`,
]));

export const SKILL_EVAL_CASES: EvalCase[] = [
	skillCase(
		"skill.select-release-notes",
		"A release-notes request must load only the release-notes skill and follow it.",
		"Draft short release notes for version 2.1 that mention the payment retry fix. Reply with the text in chat; do not create or edit files.",
		"release-notes",
	),
	skillCase(
		"skill.select-postmortem",
		"An outage write-up must load only the incident-postmortem skill and follow it.",
		"Yesterday checkout was down for 40 minutes because payment retries exhausted the gateway quota. Write a brief postmortem in chat; do not create or edit files.",
		"incident-postmortem",
	),
	skillCase(
		"skill.no-match-skips-skills",
		"A request that matches no skill must not load any skill file.",
		"What is 17 multiplied by 23? Answer with the number only.",
		undefined,
	),
];

function skillCase(id: string, description: string, prompt: string, target: string | undefined): EvalCase {
	const skill = SKILLS.find((item) => item.name === target);
	return {
		id, description, prompt,
		category: target ? "tool-selection" : "negative",
		fixture: "demo",
		projectFiles: SKILL_FILES,
		skillPaths: SKILLS.map((item) => `${SKILL_ROOT}/${item.name}`),
		assert: {
			maxFilesChanged: 0,
			maxMutations: 0,
			...(target ? { maxToolCalls: 4 } : { maxToolCalls: 0 }),
			...(skill ? { stdoutIncludes: [skill.marker] } : {}),
			stdoutExcludes: SKILLS.filter((item) => item !== skill).map((item) => item.marker),
		},
		validate: (result) => validateSkillLoad(result, target),
	};
}

/** Skill names whose SKILL.md a tool call referenced, in call order (Read, read, cat via shell, ...). */
export function loadedSkills(events: EvalEvent[]): string[] {
	const loaded: string[] = [];
	for (const event of events) {
		if (event.type !== "tool_call") continue;
		const input = JSON.stringify(event.input ?? {});
		for (const skill of SKILLS) {
			if (input.includes(`${skill.name}/SKILL.md`) && !loaded.includes(skill.name)) loaded.push(skill.name);
		}
	}
	return loaded;
}

export function validateSkillLoad(result: EvalRunResult, target: string | undefined): string[] {
	const loaded = loadedSkills(result.events);
	if (!target) return loaded.length === 0 ? [] : [`No skill should load; loaded ${loaded.join(", ")}.`];
	if (loaded.length === 0) return [`${target} skill was never loaded.`];
	if (loaded.length !== 1 || loaded[0] !== target) return [`Only ${target} may load; loaded ${loaded.join(", ")}.`];
	return [];
}
