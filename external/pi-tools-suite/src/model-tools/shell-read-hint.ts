/**
 * One-line runtime nudge for shell commands that only read/search files, which
 * the Read/Grep/Glob tools do with bounded, structured output.
 */
export const SHELL_READ_HINT = "[hint] Use Read/Grep/Glob, not shell cat/sed/grep/find; batch lookups in parallel calls or codemode.";

const READ_VERBS = new Set(["cat", "head", "tail", "sed", "grep", "egrep", "rg", "find", "ls", "wc", "nl"]);
const FILE_VERBS = new Set(["cat", "head", "tail", "sed", "grep", "egrep", "rg", "find", "nl"]);

/** True when every command segment is a plain file read/search (optionally after `cd`). */
export function isReadOnlyFileShellCommand(command: string): boolean {
	// Mask quoted arguments so patterns like "a\|b" or '>' do not split or block.
	const masked = command.replace(/'[^']*'|"(?:\\.|[^"\\])*"/g, "Q").replace(/\d?>\s*\/dev\/null/g, "");
	// Redirections, substitutions and subshells may write or compute: never hint.
	if (/[>`]|\$\(|<\(/.test(masked)) return false;
	const segments = masked.split(/&&|\|\||[;|\n]/).map((segment) => segment.trim()).filter(Boolean);
	let readsFiles = false;
	for (const segment of segments) {
		const words = segment.split(/\s+/);
		const verb = words[0] ?? "";
		if (verb === "cd") continue;
		if (!READ_VERBS.has(verb)) return false;
		if (verb === "sed" && words.some((word) => /^-[a-zA-Z]*i/.test(word))) return false;
		if (verb === "find" && words.some((word) => /^-(exec|execdir|delete|ok)$/.test(word))) return false;
		if (FILE_VERBS.has(verb)) readsFiles = true;
	}
	return readsFiles;
}

/** Appends the hint to the last text block of a successful read-only shell result. */
export function withShellReadHint<T>(command: string, result: T): T {
	if (!isReadOnlyFileShellCommand(command)) return result;
	const content = (result as { content?: Array<{ type?: string; text?: string }> } | undefined)?.content;
	if (!Array.isArray(content)) return result;
	const last = [...content].reverse().find((block) => block?.type === "text" && typeof block.text === "string");
	if (!last) return { ...(result as object), content: [...content, { type: "text", text: SHELL_READ_HINT }] } as T;
	const blocks = content.map((block) => (block === last ? { ...block, text: `${block.text}\n\n${SHELL_READ_HINT}` } : block));
	return { ...(result as object), content: blocks } as T;
}
