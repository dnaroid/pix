import { formatSkillsForPrompt, type ExtensionAPI, type Skill } from "@earendil-works/pi-coding-agent";

const SKILLS_SECTION = "skills";
const SDK_SKILL_READERS = ["read", "bash"];
const ALIAS_SKILL_READERS = ["Read", "Bash"];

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
	const section = formatSkillsForPrompt(options.skills ?? [], "indirect").trim();
	return section || undefined;
}

/** Restore the skills section for alias-only tool profiles as a structured, persisted section. */
export function registerAliasSkillsPrompt(pi: ExtensionAPI): void {
	pi.on("before_agent_start", (event) => {
		const options = event.systemPromptOptions;
		const section = aliasSkillsSection(options);
		if (!section) return;
		options.sections[SKILLS_SECTION] = section;
		// An earlier handler forced an opaque prompt: the section is persisted in the transcript,
		// but the request carries the forced text, so append it there too.
		if (options.forceSystemPrompt === undefined || event.systemPrompt.includes("<available_skills>")) return;
		return { systemPrompt: `${event.systemPrompt}\n\n<${SKILLS_SECTION}>\n${section}\n</${SKILLS_SECTION}>` };
	});
}
