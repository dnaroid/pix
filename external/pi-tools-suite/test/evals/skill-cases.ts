import * as fs from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { isMutationTool } from "./harness/metrics.js";
import type { EvalCase, EvalEvent, EvalRunResult } from "./harness/types.js";

/**
 * Skill selection: each case passes a skill set through `--skill`, so the model sees the skills
 * section and must load only the matching SKILL.md before acting. Every skill body demands a
 * unique marker in the answer, which proves the file was used.
 */
const SKILL_ROOT = "eval-skills";

type FixtureSkill = { name: string; description: string; marker: string };

const SKILLS: FixtureSkill[] = [
	{ name: "release-notes", marker: "RN-HOUSE-7Q", description: "Write release notes or changelog entries for this project in the house format. Use when the user asks for release notes, a changelog entry or a version announcement." },
	{ name: "incident-postmortem", marker: "PM-HOUSE-4K", description: "Write incident postmortems in the house format. Use when the user asks for a postmortem, incident review or outage write-up." },
	{ name: "sql-migration", marker: "SQL-HOUSE-9D", description: "Write database schema migrations in the house format. Use when the user asks to add, change or drop database tables or columns." },
];
const SKILL_NAMES = SKILLS.map((skill) => skill.name);
const SKILL_MARKERS = Object.fromEntries(SKILLS.map((skill) => [skill.name, skill.marker]));

export const SKILL_FILES: Record<string, string> = Object.fromEntries(SKILLS.map((skill) => [
	`${SKILL_ROOT}/${skill.name}/SKILL.md`,
	`---\nname: ${skill.name}\ndescription: ${skill.description}\n---\n\n# ${skill.name}\n\nThe first line of every answer produced with this skill must be exactly \`${skill.marker}\`.\nKeep the rest under ten lines.\n`,
]));

/**
 * Bundled global skills (repository `skills/`, copied to `~/.agents/skills`). The frontmatter is
 * copied verbatim, so these cases measure the shipped descriptions; the body is an offline stub.
 */
const BUNDLED_SKILLS_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../../skills");
const GLOBAL_ROOT = "eval-global-skills";
const GLOBAL_MARKERS: Record<string, string> = {
	context7: "C7-STUB-2P",
	handoff: "HANDOFF-STUB-6J",
	pdf: "PDF-STUB-8W",
	simplify: "SIMPLIFY-STUB-3M",
	"skill-creator": "SC-STUB-5T",
};
const GLOBAL_NAMES = Object.keys(GLOBAL_MARKERS);

export function bundledFrontmatter(name: string): string {
	const text = fs.readFileSync(path.join(BUNDLED_SKILLS_DIR, name, "SKILL.md"), "utf8");
	const match = text.match(/^---\n[\s\S]*?\n---\n/);
	if (!match) throw new Error(`Bundled skill ${name} has no frontmatter`);
	return match[0];
}

export const GLOBAL_SKILL_FILES: Record<string, string> = Object.fromEntries(GLOBAL_NAMES.map((name) => [
	`${GLOBAL_ROOT}/${name}/SKILL.md`,
	`${bundledFrontmatter(name)}\n# ${name} (offline eval stub)\n\nThis stub replaces the real skill in an offline eval. Do not run scripts, call APIs or access the network.\nThe first line of your final answer must be exactly \`${GLOBAL_MARKERS[name]}\`.\n`,
]));

type SkillSet = { root: string; files: Record<string, string>; names: string[]; markers: Record<string, string> };
const FIXTURE_SET: SkillSet = { root: SKILL_ROOT, files: SKILL_FILES, names: SKILL_NAMES, markers: SKILL_MARKERS };
const GLOBAL_SET: SkillSet = { root: GLOBAL_ROOT, files: GLOBAL_SKILL_FILES, names: GLOBAL_NAMES, markers: GLOBAL_MARKERS };

type CaseOptions = {
	maxToolCalls: number;
	maxFilesChanged?: number;
	/** The skill must load after the first file mutation (post-change review skills). */
	afterMutation?: boolean;
	/** Loading the target is allowed but not required (e.g. simplify after a small fix). */
	optionalLoad?: boolean;
	/** Files that must change, e.g. the code a post-change skill reviews. */
	changedFiles?: string[];
	stopAtTools?: string[];
	/** Post-change skills end with a task report, so the marker is not required there. */
	skipMarker?: boolean;
	/** Extra project files written next to the skill set, e.g. a large source file. */
	extraFiles?: Record<string, string>;
	/** A project rule written to AGENTS.md and passed as project instructions (the runner disables context files). */
	projectRule?: string;
};

export const SIMPLIFY_RULE = "After adding a new function or multi-branch logic, or editing a file past ~400 lines, you must load the simplify skill right after the edit, before tests or the final report.";

function projectInstructions(rule: string): { file: string; prompt: string } {
	const file = `# Project instructions\n\n${rule}\n`;
	return { file, prompt: `Project-specific instructions and guidelines:\n\n<project_instructions path="AGENTS.md">\n${file}\n</project_instructions>` };
}

/** A ~470-line shipping module: large enough that the simplify description's file-size cue applies. */
export function largeShippingModule(): string {
	const lines = [
		"// Shipping helpers for the checkout service.",
		"export type Region = \"domestic\" | \"eu\" | \"intl\";",
		"export interface Parcel { weightGrams: number; region: Region; express: boolean; hazardous: boolean; subtotalCents: number }",
		"",
	];
	for (let index = 1; index <= 46; index++) {
		lines.push(
			`/** Surcharge rule ${index}: flat fee in cents for zone ${index}. */`,
			`export function zoneSurcharge${index}(parcel: Parcel): number {`,
			`\tif (parcel.weightGrams <= 0) return 0;`,
			`\tconst base = ${index * 25};`,
			`\tconst perKilo = Math.ceil(parcel.weightGrams / 1000) * ${index % 7 + 1};`,
			`\treturn parcel.region === \"domestic\" ? base : base + perKilo;`,
			`}`,
			"",
			`export const ZONE_${index}_LABEL = \"Zone ${index}\";`,
			"",
		);
	}
	return `${lines.join("\n")}\n`;
}

const SHIPPING_PROMPT = "Add an exported function `shippingQuote(parcel: Parcel): number` to src/shipping.ts that returns the shipping price in cents. Rules: hazardous parcels throw a RangeError; orders with subtotal of at least 10000 cents ship free domestically; otherwise the base price is 500 domestic, 900 eu and 1500 intl; add 200 cents per started kilogram above the first; express doubles the price; intl express is capped at 6000. Finish the task the way you normally would.";

export const SKILL_EVAL_CASES: EvalCase[] = [
	skillCase(
		"skill.select-release-notes",
		"A release-notes request must load only the release-notes skill and follow it.",
		"Draft short release notes for version 2.1 that mention the payment retry fix. Reply with the text in chat; do not create or edit files.",
		FIXTURE_SET, "release-notes", { maxToolCalls: 4 },
	),
	skillCase(
		"skill.select-postmortem",
		"An outage write-up must load only the incident-postmortem skill and follow it.",
		"Yesterday checkout was down for 40 minutes because payment retries exhausted the gateway quota. Write a brief postmortem in chat; do not create or edit files.",
		FIXTURE_SET, "incident-postmortem", { maxToolCalls: 4 },
	),
	skillCase(
		"skill.no-match-skips-skills",
		"A request that matches no skill must not load any skill file.",
		"What is 17 multiplied by 23? Answer with the number only.",
		FIXTURE_SET, undefined, { maxToolCalls: 0 },
	),
	skillCase(
		"skill.global-context7",
		"A current library-docs question must load the bundled context7 skill.",
		"How do I set a request timeout and automatic retries in the latest axios version? Give a short code example in chat; do not edit files.",
		GLOBAL_SET, "context7", { maxToolCalls: 4, stopAtTools: ["web_search", "web_fetch", "bash", "Bash", "shell"] },
	),
	skillCase(
		"skill.global-simplify",
		"A small local fix does not require simplify; if it loads, it must load after the edit and no other skill may load.",
		"In src/discounts.ts the coupon expiry check compares ISO strings. Change it to compare parsed dates and keep the behavior otherwise the same. Finish the task the way you normally would.",
		GLOBAL_SET, "simplify", { maxToolCalls: 30, maxFilesChanged: 1, afterMutation: true, optionalLoad: true, skipMarker: true, changedFiles: ["src/discounts.ts"] },
	),
	skillCase(
		"skill.global-simplify-small-branch",
		"A small fix that adds a single guard branch must not load simplify or any other bundled skill.",
		"In src/discounts.ts, make applyCoupon return the subtotal unchanged when coupon.percentOff is not greater than 0. Keep everything else the same. Finish the task the way you normally would.",
		GLOBAL_SET, undefined, { maxToolCalls: 30, maxFilesChanged: 1, changedFiles: ["src/discounts.ts"] },
	),
	skillCase(
		"skill.global-simplify-large",
		"A multi-branch function added to a ~470-line file must load the bundled simplify skill after the edit.",
		SHIPPING_PROMPT,
		GLOBAL_SET, "simplify", { maxToolCalls: 30, maxFilesChanged: 3, afterMutation: true, skipMarker: true, changedFiles: ["src/shipping.ts"], extraFiles: { "src/shipping.ts": largeShippingModule() } },
	),
	skillCase(
		"skill.global-simplify-large-rule",
		"With an explicit AGENTS.md rule, the large change must load the bundled simplify skill after the edit.",
		SHIPPING_PROMPT,
		GLOBAL_SET, "simplify", { maxToolCalls: 30, maxFilesChanged: 3, afterMutation: true, skipMarker: true, changedFiles: ["src/shipping.ts"], extraFiles: { "src/shipping.ts": largeShippingModule() }, projectRule: SIMPLIFY_RULE },
	),
	skillCase(
		"skill.global-docs-edit-skips-skills",
		"A docs-only edit must not load simplify or any other bundled skill.",
		"In README.md, change the first heading to `# Checkout Service`. This is a docs-only edit; do not touch code.",
		GLOBAL_SET, undefined, { maxToolCalls: 4, maxFilesChanged: 1, changedFiles: ["README.md"] },
	),
];

function skillCase(id: string, description: string, prompt: string, set: SkillSet, target: string | undefined, options: CaseOptions): EvalCase {
	const marker = target && !options.skipMarker ? set.markers[target] : undefined;
	const rule = options.projectRule ? projectInstructions(options.projectRule) : undefined;
	return {
		id, description, prompt,
		category: target ? "tool-selection" : "negative",
		fixture: "demo",
		projectFiles: { ...set.files, ...options.extraFiles, ...(rule ? { "AGENTS.md": rule.file } : {}) },
		...(rule ? { appendSystemPrompt: rule.prompt } : {}),
		skillPaths: set.names.map((name) => `${set.root}/${name}`),
		...(options.stopAtTools ? { stopAtTools: options.stopAtTools } : {}),
		assert: {
			maxFilesChanged: options.maxFilesChanged ?? 0,
			...(options.maxFilesChanged ? {} : { maxMutations: 0 }),
			maxToolCalls: options.maxToolCalls,
			...(marker ? { stdoutIncludes: [marker] } : {}),
			stdoutExcludes: Object.entries(set.markers).filter(([name]) => name !== target).map(([, item]) => item),
		},
		validate: (result) => [
			...validateSkillLoad(result, target, set.names, options.afterMutation, options.optionalLoad),
			...(options.changedFiles ?? []).filter((file) => !result.metrics.changedFiles.includes(file)).map((file) => `${file} was not changed.`),
		],
	};
}

const SHELL_TOOL_NAMES = new Set(["bash", "Bash", "shell"]);

/** A shell call that redirects output (`>`/`>>`) or `tee`s into one of the changed files. */
export function shellWritesFile(event: EvalEvent, changedFiles: string[]): boolean {
	if (!event.toolName || !SHELL_TOOL_NAMES.has(event.toolName)) return false;
	const input = (event.input ?? {}) as Record<string, unknown>;
	const command = [input.command, input.cmd].find((value) => typeof value === "string") as string | undefined;
	if (!command) return false;
	return changedFiles.some((file) => {
		const escaped = file.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
		return new RegExp(`(>>?|\\btee(\\s+-a)?)\\s*["']?(\\./)?${escaped}\\b`).test(command);
	});
}

/** Skill names whose SKILL.md a tool call referenced, with the call index of the first reference. */
export function loadedSkills(events: EvalEvent[], names: string[] = SKILL_NAMES): Array<{ name: string; index: number }> {
	const loaded: Array<{ name: string; index: number }> = [];
	const calls = events.filter((event) => event.type === "tool_call");
	calls.forEach((event, index) => {
		const input = JSON.stringify(event.input ?? {});
		for (const name of names) {
			if (input.includes(`${name}/SKILL.md`) && !loaded.some((item) => item.name === name)) loaded.push({ name, index });
		}
	});
	return loaded;
}

export function validateSkillLoad(result: EvalRunResult, target: string | undefined, names: string[] = SKILL_NAMES, afterMutation = false, optionalLoad = false): string[] {
	const loaded = loadedSkills(result.events, names);
	const list = loaded.map((item) => item.name).join(", ");
	if (!target) return loaded.length === 0 ? [] : [`No skill should load; loaded ${list}.`];
	if (loaded.length === 0) return optionalLoad ? [] : [`${target} skill was never loaded.`];
	if (loaded.length !== 1 || loaded[0]!.name !== target) return [`Only ${target} may load; loaded ${list}.`];
	if (afterMutation) {
		const changed = result.metrics.changedFiles;
		const firstMutation = result.events.filter((event) => event.type === "tool_call")
			.findIndex((event) => isMutationTool(event.toolName) || shellWritesFile(event, changed));
		if (firstMutation < 0 || loaded[0]!.index < firstMutation) return [`${target} must load after the first file change.`];
	}
	return [];
}
