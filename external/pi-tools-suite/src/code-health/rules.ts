import type { Lexed } from "./lex.js";
import { lineIndex } from "./lex.js";
import { JS_FAMILY } from "./languages.js";
import type { Finding, Lang, Severity } from "./types.js";

/** Rule ids, severities and one-line guidance shared by both engines and the report. */
export const RULES: Record<string, { severity: Severity; title: string; advice: string }> = {
	"size.file-large": { severity: "medium", title: "Large file", advice: "Split by responsibility instead of appending more behaviour." },
	"size.function-large": { severity: "medium", title: "Large function", advice: "Extract cohesive steps into named helpers." },
	"errors.empty-catch": { severity: "high", title: "Empty catch / ignored error", advice: "Handle, rethrow or log through the project logger with a reason." },
	"errors.log-only-catch": { severity: "medium", title: "Catch that only prints", advice: "Recover, rethrow or report through the diagnostic logger." },
	"errors.swallowed-promise": { severity: "medium", title: "Swallowed promise rejection", advice: "Handle the rejection or document why it is safe to drop." },
	"types.any": { severity: "low", title: "`any` type escape", advice: "Use a precise type, `unknown` plus narrowing, or a generic." },
	"types.double-cast": { severity: "medium", title: "Double cast through unknown", advice: "Fix the type mismatch instead of forcing it." },
	"lint.suppression": { severity: "low", title: "Type/lint suppression", advice: "Fix the reported problem; keep suppressions rare and justified." },
	"lint.file-suppression": { severity: "medium", title: "File-wide type/lint suppression", advice: "Remove the blanket suppression and fix individual problems." },
	"tests.focused": { severity: "high", title: "Focused test (.only)", advice: "Remove the focus; it silently disables the rest of the suite." },
	"tests.skipped": { severity: "medium", title: "Skipped test", advice: "Fix or delete the test instead of skipping it." },
	"stubs.not-implemented": { severity: "medium", title: "Stub / not implemented", advice: "Implement it or remove the unfinished path." },
	"naming.parallel-version": { severity: "medium", title: "Parallel version (V2/new/old/legacy)", advice: "Migrate callers and delete the old version; keep one implementation." },
	"junk.stray-file": { severity: "medium", title: "Stray session artifact", advice: "Delete it or move durable content into the documentation." },
	"duplicates.block": { severity: "medium", title: "Duplicated code block", advice: "Extract the shared logic into one helper." },
	"graph.cycle": { severity: "medium", title: "Import cycle", advice: "Move the shared part into a lower-level module to break the cycle." },
	"graph.unused-file": { severity: "low", title: "Unreferenced file", advice: "Delete it if dead, or wire it into its entrypoint." },
	"graph.unused-export": { severity: "low", title: "Unused export", advice: "Remove the export (or the code) if nothing uses it." },
};

/** Rules that the bundled ast-grep YAML implements per language; regex findings for these are replaced. */
export function astGrepCoveredRules(lang: Lang): ReadonlySet<string> {
	if (JS_FAMILY.has(lang)) {
		return new Set(["errors.empty-catch", "errors.log-only-catch", "errors.swallowed-promise", "tests.focused", "tests.skipped", "types.any", "types.double-cast", "size.function-large"]);
	}
	if (lang === "rb" || lang === "c") return new Set(["size.function-large"]);
	return new Set(["errors.empty-catch", "size.function-large"]);
}

const CONTROL_HEADER = /^(?:if|else|for|foreach|while|switch|catch|try|do|with|return|using|lock|synchronized|when|match|loop|unsafe|select|defer|go|case|default|finally|static|namespace|class|struct|enum|interface|impl|trait|module|extern|object|init|get|set|=|new\s+\w+\s*$)\b/u;
const FUNCTION_KEYWORD = /\b(?:function|func|fn|fun)\b/u;
const CALLABLE_HEADER = /[A-Za-z_$][\w$]*\s*(?:<[^<>]*(?:<[^<>]*>[^<>]*)*>)?\s*\((?:[^()]|\([^()]*\))*\)\s*(?:(?::|->|throws|const|noexcept|override|where)[^{}]*)?$/u;

interface Context {
	path: string;
	lang: Lang;
	text: string;
	lexed: Lexed;
	line: (offset: number) => number;
	maxFileLines: number;
	maxFunctionLines: number;
	isTest: boolean;
	/** Rules another engine (ast-grep) produces for this file; their regexes are not run. */
	skip?: ReadonlySet<string>;
	findings: Finding[];
}

function enabled(ctx: Context, rule: string): boolean {
	return !ctx.skip?.has(rule);
}

function add(ctx: Context, rule: string, offset: number, endOffset?: number, message?: string, severity?: Severity): void {
	const line = ctx.line(offset);
	const endLine = endOffset === undefined ? undefined : ctx.line(endOffset);
	ctx.findings.push({ rule, severity: severity ?? RULES[rule]!.severity, line, ...(endLine && endLine !== line ? { endLine } : {}), ...(message ? { message } : {}) });
}

function each(re: RegExp, text: string, visit: (match: RegExpExecArray) => void): void {
	const global = new RegExp(re.source, re.flags.includes("g") ? re.flags : `${re.flags}g`);
	for (let match = global.exec(text); match; match = global.exec(text)) {
		visit(match);
		if (match[0].length === 0) global.lastIndex++;
	}
}

/** True when the original text inside [from, to) carries a comment (an explained, intentional empty block). */
function hasComment(ctx: Context, from: number, to: number): boolean {
	return /\S/u.test(ctx.lexed.comments.slice(from, to));
}

/**
 * `except: pass` and `except Exception: pass` hide every error (high). Ignoring
 * one named exception (`except FileNotFoundError: pass`) is usually a deliberate
 * fallback, so it is reported as low.
 */
export function pythonExceptSeverity(clause: string): Severity {
	const caught = /^except\b\s*([^:]*):/u.exec(clause.trim())?.[1]?.replace(/\s+as\s+\w+\s*$/u, "").trim() ?? "";
	return !caught || /^\(?\s*(?:Exception|BaseException)\b/u.test(caught) ? "high" : "low";
}

function catchRules(ctx: Context): void {
	const { code } = ctx.lexed;
	if (ctx.lang === "py") {
		if (enabled(ctx, "errors.empty-catch")) each(/^[ \t]*except\b[^:\n]*:[ \t]*(?:\n[ \t]*)*?\n?[ \t]*pass[ \t]*$/mu, code, (m) => {
			if (hasComment(ctx, m.index, m.index + m[0].length)) return;
			const clause = m[0].trimStart();
			const severity = pythonExceptSeverity(clause);
			add(ctx, "errors.empty-catch", m.index + m[0].length - clause.length, undefined, severity === "high" ? "`except: pass`" : "specific exception ignored", severity);
		});
		return;
	}
	if (ctx.lang === "go") {
		if (enabled(ctx, "errors.empty-catch")) each(/\bif\s+\w+\s*!=\s*nil\s*\{\s*\}/u, code, (m) => {
			if (!hasComment(ctx, m.index, m.index + m[0].length)) add(ctx, "errors.empty-catch", m.index, undefined, "`if err != nil {}`");
		});
		return;
	}
	if (ctx.lang === "rs" || ctx.lang === "c" || ctx.lang === "rb" || ctx.lang === "gd") return;
	if (enabled(ctx, "errors.empty-catch")) each(/(?<![.\w$])catch\b[^{};]*\{\s*\}/u, code, (m) => {
		const body = m.index + m[0].lastIndexOf("{");
		if (!hasComment(ctx, body, m.index + m[0].length)) add(ctx, "errors.empty-catch", m.index);
	});
	if (!JS_FAMILY.has(ctx.lang)) return;
	if (enabled(ctx, "errors.log-only-catch")) each(/(?<![.\w$])catch\b[^{};]*\{\s*console\.(?:log|warn|error|debug|info)\([^;{}]*\)\s*;?\s*\}/u, code, (m) => add(ctx, "errors.log-only-catch", m.index));
	if (enabled(ctx, "errors.swallowed-promise")) each(/\.catch\(\s*(?:\([^()]*\)|[\w$]+)\s*=>\s*(?:\{\s*\}|undefined|null|void 0)\s*\)/u, code, (m) => {
		if (!hasComment(ctx, m.index, m.index + m[0].length)) add(ctx, "errors.swallowed-promise", m.index);
	});
}

function typeRules(ctx: Context): void {
	const { code, comments } = ctx.lexed;
	if (ctx.lang === "ts" || ctx.lang === "svelte" || ctx.lang === "vue") {
		if (enabled(ctx, "types.any")) each(/\bas\s+any\b|<any>\s*[\w$(]|:\s*any\b(?!\s*[\w$])/u, code, (m) => add(ctx, "types.any", m.index));
		if (enabled(ctx, "types.double-cast")) each(/\bas\s+unknown\s+as\b/u, code, (m) => add(ctx, "types.double-cast", m.index));
	}
	each(/\u0040ts-nocheck\b|^[ \t]*\/\*\s*eslint-disable\s*\*\/|^[ \t]*\/\*\s*eslint-disable(?!-)\s+[^*]*\*\/|#\s*(?:mypy|pyright):\s*ignore-errors\b|\bswiftlint:disable\b(?!:next|:this)|#\s*rubocop:disable\b|\/\/\s*nolint\s*$|#!\[allow\(/mu, comments, (m) => {
		add(ctx, "lint.file-suppression", m.index, undefined, m[0].trim().slice(0, 40));
	});
	each(/\u0040ts-ignore\b|\u0040ts-expect-error\b|eslint-disable-(?:next-)?line\b|biome-ignore\b|#\s*type:\s*ignore\b|#\s*noqa\b|#\s*pyright:\s*ignore\b|\/\/\s*nolint\b(?=\S|\s*:)|\u0040phpstan-ignore|swiftlint:disable:(?:next|this)\b|NOSONAR/u, comments, (m) => {
		add(ctx, "lint.suppression", m.index, undefined, m[0].trim());
	});
	if (ctx.lang === "java" || ctx.lang === "kt") each(/\u0040Suppress(?:Warnings)?\s*\(/u, code, (m) => add(ctx, "lint.suppression", m.index, undefined, "\u0040SuppressWarnings"));
	if (ctx.lang === "gd") each(/\u0040warning_ignore(?:_start|_restore)?\s*\(/u, code, (m) => add(ctx, "lint.suppression", m.index, undefined, "\u0040warning_ignore"));
	if (ctx.lang === "rs") each(/#\[allow\(/u, code, (m) => add(ctx, "lint.suppression", m.index, undefined, "#[allow]"));
	if (ctx.lang === "cs") each(/#pragma\s+warning\s+disable\b/u, code, (m) => add(ctx, "lint.suppression", m.index, undefined, "#pragma warning disable"));
}

function testRules(ctx: Context): void {
	const { code } = ctx.lexed;
	if (JS_FAMILY.has(ctx.lang)) {
		if (enabled(ctx, "tests.focused")) each(/\b(?:describe|it|test|context|suite)\.only\s*\(|\b(?:fdescribe|fit)\s*\(/u, code, (m) => add(ctx, "tests.focused", m.index, undefined, m[0].replace(/\s*\($/u, "")));
		if (enabled(ctx, "tests.skipped")) each(/\b(?:describe|it|test|context|suite)\.(?:skip|todo)\s*\(|\b(?:xdescribe|xit|xtest)\s*\(/u, code, (m) => add(ctx, "tests.skipped", m.index, undefined, m[0].replace(/\s*\($/u, "")));
		return;
	}
	const patterns: Partial<Record<Lang, RegExp>> = {
		py: /\u0040(?:pytest\.mark\.skip|unittest\.skip|pytest\.mark\.xfail)\b|\bpytest\.skip\s*\(|\bself\.skipTest\s*\(/u,
		go: /\bt\.Skip(?:f|Now)?\s*\(/u,
		rs: /#\[ignore\b/u,
		java: /\u0040(?:Disabled|Ignore)\b/u,
		kt: /\u0040(?:Disabled|Ignore)\b/u,
		cs: /\[(?:Fact|Theory|Test)\s*\(\s*Skip\s*=|\[Ignore\b/u,
		rb: /\b(?:xit|xdescribe|skip|pending)\b/u,
		gd: /\bpending\s*\(|\bskip_script\s*=/u,
		php: /->markTestSkipped\s*\(/u,
		swift: /\bthrow\s+XCTSkip\b/u,
	};
	const pattern = patterns[ctx.lang];
	if (pattern) each(pattern, code, (m) => add(ctx, "tests.skipped", m.index, undefined, m[0].trim()));
}

function stubRules(ctx: Context): void {
	const { noComments, code } = ctx.lexed;
	each(/\b(?:throw\s+new\s+\w*(?:Error|Exception)|raise\s+\w*(?:Error|Exception)|panic!?|fatalError)\s*\(\s*(?:[\w$]+\s*\(\s*)?[`"'][^`"'\n]{0,80}?\b(?:not\s+(?:yet\s+)?implemented|unimplemented|todo\b|stub\b)/iu, noComments, (m) => add(ctx, "stubs.not-implemented", m.index));
	if (ctx.lang === "rs") each(/\b(?:todo|unimplemented)!\s*\(/u, code, (m) => add(ctx, "stubs.not-implemented", m.index, undefined, m[0].replace(/\s*\($/u, "")));
	if (ctx.lang === "kt") each(/\bTODO\s*\(/u, code, (m) => add(ctx, "stubs.not-implemented", m.index, undefined, "TODO()"));
	if (ctx.lang === "java" || ctx.lang === "cs") each(/\bthrow\s+new\s+(?:UnsupportedOperationException|NotImplementedException)\s*\(\s*\)/u, code, (m) => add(ctx, "stubs.not-implemented", m.index));
	if (ctx.lang === "gd") each(/\b(?:push_error|assert)\s*\(\s*(?:false\s*,\s*)?["'][^"'\n]{0,80}?\b(?:not\s+(?:yet\s+)?implemented|unimplemented|todo\b|stub\b)/iu, ctx.lexed.noComments, (m) => add(ctx, "stubs.not-implemented", m.index));
	if (ctx.lang === "py") each(/^[ \t]+raise\s+NotImplementedError\b/mu, code, (m) => add(ctx, "stubs.not-implemented", m.index + m[0].length - m[0].trimStart().length, undefined, "NotImplementedError", "low"));
}

/** Files whose non-comment text is mostly string literals (translations, tables) are data, not logic. */
const DATA_FILE_STRING_SHARE = 0.5;

function nonSpace(text: string): number {
	let count = 0;
	for (let i = 0; i < text.length; i++) {
		const ch = text.charCodeAt(i);
		if (ch !== 32 && ch !== 9 && ch !== 10 && ch !== 13) count++;
	}
	return count;
}

/** Share of non-comment, non-space characters that sit inside string literals. */
export function stringShare(lexed: Lexed): number {
	const total = nonSpace(lexed.noComments);
	return total ? (total - nonSpace(lexed.code)) / total : 0;
}

function sizeRules(ctx: Context, lines: number): void {
	if (lines > ctx.maxFileLines) {
		const data = stringShare(ctx.lexed);
		const mostlyData = data >= DATA_FILE_STRING_SHARE;
		const severity: Severity = ctx.isTest || mostlyData ? "low" : lines > ctx.maxFileLines * 2 ? "high" : "medium";
		const note = mostlyData ? `, mostly data: ${Math.round(data * 100)}% string literals` : "";
		ctx.findings.push({ rule: "size.file-large", severity, line: 1, message: `${lines} lines (limit ${ctx.maxFileLines}${note})` });
	}
	if (ctx.isTest || !enabled(ctx, "size.function-large")) return;
	const report = (startOffset: number, endOffset: number) => {
		const start = ctx.line(startOffset);
		const end = ctx.line(endOffset);
		const length = end - start + 1;
		if (length <= ctx.maxFunctionLines) return;
		ctx.findings.push({
			rule: "size.function-large",
			severity: length > ctx.maxFunctionLines * 2 ? "high" : "medium",
			line: start,
			endLine: end,
			message: `${length} lines (limit ${ctx.maxFunctionLines})`,
		});
	};
	if (ctx.lang === "py" || ctx.lang === "gd") pythonFunctions(ctx.lexed.code, report);
	else if (ctx.lang !== "rb") braceFunctions(ctx.lexed.code, report);
}

/** Brace-language functions: a `{` whose header (since the previous `;{}`) looks callable. */
function braceFunctions(code: string, report: (start: number, end: number) => void): void {
	const stack: number[] = [];
	const close = new Map<number, number>();
	for (let i = 0; i < code.length; i++) {
		const ch = code.charCodeAt(i);
		if (ch === 123) stack.push(i);
		else if (ch === 125 && stack.length) close.set(stack.pop()!, i);
	}
	let boundary = -1;
	for (let i = 0; i < code.length; i++) {
		const ch = code[i];
		if (ch === ";" || ch === "}") { boundary = i; continue; }
		if (ch !== "{") continue;
		const header = code.slice(boundary + 1, i);
		boundary = i;
		const end = close.get(i);
		if (end === undefined) continue;
		const trimmed = header.trim().replace(/^(?:\u0040[\w.]+(?:\([^()]*\))?\s*)+/u, "");
		if (!trimmed) continue;
		const isArrow = /=>\s*$/u.test(trimmed);
		const isFunction = isArrow || FUNCTION_KEYWORD.test(trimmed) || (!CONTROL_HEADER.test(trimmed) && CALLABLE_HEADER.test(trimmed));
		if (!isFunction) continue;
		const start = boundary - header.length + (header.length - header.trimStart().length);
		report(isArrow ? i : start, end);
	}
}

function pythonFunctions(code: string, report: (start: number, end: number) => void): void {
	const lines = code.split("\n");
	const offsets: number[] = [];
	let offset = 0;
	for (const line of lines) { offsets.push(offset); offset += line.length + 1; }
	for (let i = 0; i < lines.length; i++) {
		const match = /^([ \t]*)(?:(?:async|static)\s+)?(?:def|func)\s+\w+/u.exec(lines[i]!);
		if (!match) continue;
		const indent = match[1]!.length;
		let last = i;
		let open = 0;
		for (let j = i; j < lines.length; j++) {
			const text = lines[j]!;
			if (j > i && open <= 0 && text.trim()) {
				const lead = text.length - text.trimStart().length;
				if (lead <= indent) break;
			}
			for (const ch of text) {
				if (ch === "(" || ch === "[" || ch === "{") open++;
				else if (ch === ")" || ch === "]" || ch === "}") open--;
			}
			if (text.trim()) last = j;
		}
		report(offsets[i]! + indent, offsets[last]!);
	}
}

/** Named declarations; `const` only at module level (column 0), so local variables like `pendingNew` are ignored. */
const DECLARATION = /\b(?:function\*?|class|interface|type|enum|def|fn|fun|struct|trait|func(?:\s*\([^)]*\))?)\s+([A-Za-z_$][\w$]*)|^(?:export\s+)?const\s+([A-Za-z_$][\w$]*)/gmu;
const VERSIONED_NAME = /^(?:(.*[a-z0-9])(?:V\d+|New|Old|Legacy|Backup|Fixed|Improved|Refactored)|(.+?)_(?:v\d+|new|old|legacy|backup|fixed|improved|refactored))$/u;

/** Base name of a versioned identifier (`parseV2` → `parse`), or undefined. */
export function versionedBase(name: string): string | undefined {
	const match = VERSIONED_NAME.exec(name);
	const base = match?.[1] ?? match?.[2];
	return base && base.length >= 3 ? base : undefined;
}

function declarations(ctx: Context): { symbols: string[]; versioned: [string, number][] } {
	const symbols = new Set<string>();
	const versioned: [string, number][] = [];
	for (const match of ctx.lexed.code.matchAll(DECLARATION)) {
		const name = (match[1] ?? match[2])!;
		if (symbols.size < 4_000) symbols.add(name);
		if (versionedBase(name)) versioned.push([name, ctx.line(match.index! + match[0].length - name.length)]);
	}
	return { symbols: [...symbols], versioned: versioned.slice(0, 200) };
}

export interface RegexAnalysis {
	findings: Finding[];
	symbols: string[];
	versioned: [string, number][];
}

/** Per-file regex rules over the lexed views; tests.* findings are kept only for test-like files. */
export function runRegexRules(path: string, lang: Lang, text: string, lexed: Lexed, lines: number, options: { maxFileLines: number; maxFunctionLines: number; isTest: boolean; skip?: ReadonlySet<string> }): RegexAnalysis {
	const ctx: Context = { path, lang, text, lexed, line: lineIndex(text), findings: [], ...options };
	sizeRules(ctx, lines);
	catchRules(ctx);
	typeRules(ctx);
	testRules(ctx);
	stubRules(ctx);
	return { findings: ctx.findings, ...declarations(ctx) };
}

const TEST_SOFTENED_RULES = new Set(["types.any", "types.double-cast"]);

/**
 * Type escapes in test files are mostly fixture/mocking casts: collapse each such
 * rule into one low finding per file (first line, total count) so tests do not
 * dominate totals and hotspots, while the file still shows up.
 */
export function softenTestFindings(findings: Finding[]): Finding[] {
	const kept: Finding[] = [];
	const collapsed = new Map<string, Finding & { count: number }>();
	for (const finding of findings) {
		if (!TEST_SOFTENED_RULES.has(finding.rule)) { kept.push(finding); continue; }
		const existing = collapsed.get(finding.rule);
		if (existing) existing.count++;
		else collapsed.set(finding.rule, { rule: finding.rule, severity: "low", ...(finding.line ? { line: finding.line } : {}), count: 1 });
	}
	for (const { count, ...finding } of collapsed.values()) kept.push({ ...finding, message: `${count} in test file` });
	return kept.sort((a, b) => (a.line ?? 0) - (b.line ?? 0));
}

/** Test rules only make sense in test-like files; `.skip(`/`.only(` elsewhere are ordinary methods. */
export function isTestLike(lexed: Lexed, isTestPath: boolean): boolean {
	return isTestPath || /\b(?:describe|it|test)\s*\(\s*["'`]/u.test(lexed.noComments.slice(0, 200_000));
}
