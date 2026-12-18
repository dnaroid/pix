import { formatSkillsForPrompt, type ExtensionAPI, type Skill } from "@earendil-works/pi-coding-agent";

const SKILLS_SECTION = "skills";
const SDK_SKILL_READERS = ["read", "bash"] as const;
const ALIAS_SKILL_READERS = ["Read", "Bash"];
const SIMPLIFY_SKILL = "simplify";
/** Opus skips `simplify` when only its description says when to load it; a rule naming it works. */
export const SIMPLIFY_TIMING_RULE = "After adding a new function or multi-branch logic, or editing a file past ~400 lines, you must load the simplify skill right after the edit, before tests or the final report.";

type SkillsPromptOptions = {
	selectedTools: string[];
	hiddenTools?: string[];
	skills?: Skill[];
};

/**
 * The SDK adds the skills section only when lowercase `read` or `bash` is declared. The Claude
 * profile replaces them with `Read`/`Bash` aliases, so loaded skills would never reach the
 * prompt. Returns the section text in that case, otherwise undefined.
 */
export function aliasSkillsSection(options: SkillsPromptOptions): string | undefined {
	const hidden = new Set(options.hiddenTools ?? []);
	const declared = options.selectedTools.filter((name) => !hidden.has(name));
	if (SDK_SKILL_READERS.some((name) => declared.includes(name))) return undefined;
	if (!ALIAS_SKILL_READERS.some((name) => declared.includes(name))) return undefined;
	return withSimplifyRule(formatSkillsForPrompt(options.skills ?? [], "indirect").trim(), options.skills);
}

/**
 * The SDK skills section plus the simplify timing rule, when `simplify` is a visible skill and the
 * SDK would render the section itself. Mirrors the SDK reader choice so the text stays identical.
 */
export function sdkSkillsSectionWithRule(options: SkillsPromptOptions): string | undefined {
	if (!hasVisibleSimplify(options.skills)) return undefined;
	const hidden = new Set(options.hiddenTools ?? []);
	const declared = options.selectedTools.filter((name) => !hidden.has(name));
	const reader = SDK_SKILL_READERS.find((name) => declared.includes(name))
		?? (SDK_SKILL_READERS.some((name) => options.selectedTools.includes(name)) ? "indirect" : undefined);
	if (!reader) return undefined;
	return withSimplifyRule(formatSkillsForPrompt(options.skills ?? [], reader).trim(), options.skills);
}

function hasVisibleSimplify(skills: Skill[] | undefined): boolean {
	return (skills ?? []).some((skill) => skill.name === SIMPLIFY_SKILL && !skill.disableModelInvocation);
}

function withSimplifyRule(section: string, skills: Skill[] | undefined): string | undefined {
	if (!section) return undefined;
	if (!hasVisibleSimplify(skills)) return section;
	return section.replace("<available_skills>", `${SIMPLIFY_TIMING_RULE}\n<available_skills>`);
}

/**
 * Restore the skills section for alias-only tool profiles and add the simplify timing rule, as a
 * structured, persisted section. A custom section named `skills` replaces the SDK one in place.
 */
export function registerAliasSkillsPrompt(pi: ExtensionAPI): void {
	pi.on("before_agent_start", (event) => {
		const options = event.systemPromptOptions;
		const section = aliasSkillsSection(options) ?? sdkSkillsSectionWithRule(options);
		if (!section) return;
		options.sections[SKILLS_SECTION] = section;
		// An earlier handler forced an opaque prompt: the section is persisted in the transcript,
		// but the request carries the forced text, so append it there too.
		if (options.forceSystemPrompt === undefined || event.systemPrompt.includes("<available_skills>")) return;
		return { systemPrompt: `${event.systemPrompt}\n\n<${SKILLS_SECTION}>\n${section}\n</${SKILLS_SECTION}>` };
	});
}
