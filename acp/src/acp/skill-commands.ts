import { readFile } from "node:fs/promises";
import { stripFrontmatter } from "@earendil-works/pi-coding-agent";

type SkillCommand = { readonly name: string; readonly source: string; readonly sourceInfo?: unknown };

/** Where a skill was discovered: "user" skills are available in every project. */
export function skillCommandScope(command: SkillCommand): string | undefined {
	if (command.source !== "skill") return undefined;
	const scope = (command.sourceInfo as { scope?: unknown } | null | undefined)?.scope;
	return typeof scope === "string" ? scope : undefined;
}

/** Absolute SKILL.md path of a discovered skill. */
export function skillCommandPath(command: SkillCommand): string | undefined {
	if (command.source !== "skill") return undefined;
	const path = (command.sourceInfo as { path?: unknown } | null | undefined)?.path;
	return typeof path === "string" && path ? path : undefined;
}

/** Leading `/skill:<name>` tokens; returns null for fewer than two (Pi expands one natively). */
export function leadingSkillCommands(text: string): { names: string[]; args: string } | null {
	const names: string[] = [];
	let rest = text;
	for (;;) {
		const match = /^\/skill:([^\s]+)(?: |$)/u.exec(rest);
		if (!match) break;
		names.push(match[1]!);
		rest = rest.slice(match[0].length);
	}
	return names.length > 1 ? { names, args: rest.trim() } : null;
}

/**
 * Expand several leading `/skill:` commands in Pi's own block format. Pi's
 * native expansion handles only the first command and would pass the others
 * through as literal arguments.
 */
export async function expandSkillCommands(text: string, commands: readonly SkillCommand[]): Promise<string> {
	const parsed = leadingSkillCommands(text);
	if (!parsed) return text;
	const blocks: string[] = [];
	for (const name of parsed.names) {
		const command = commands.find((entry) => entry.source === "skill" && entry.name.replace(/^\/?skill:/u, "") === name);
		const info = command?.sourceInfo as { path?: unknown; baseDir?: unknown } | undefined;
		if (typeof info?.path !== "string") throw new Error(`Skill '${name}' is not available in this session`);
		const body = stripFrontmatter(await readFile(info.path, "utf8")).trim();
		const baseDir = typeof info.baseDir === "string" ? info.baseDir : info.path.replace(/[\\/][^\\/]+$/u, "");
		blocks.push(`<skill name="${name}" location="${info.path}">\nReferences are relative to ${baseDir}.\n\n${body}\n</skill>`);
	}
	return [...blocks, ...(parsed.args ? [parsed.args] : [])].join("\n\n");
}
