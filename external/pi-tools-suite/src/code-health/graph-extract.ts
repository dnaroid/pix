import type { Lexed } from "./lex.js";
import { lineIndex } from "./lex.js";
import type { GraphFacts, ImportRef, Lang } from "./types.js";

const MAX_IMPORTS = 2_000;
const MAX_EXPORTS = 2_000;

/** Read the original string literal starting at `quoteOffset` from the comment-free view. */
function literalAt(lexed: Lexed, quoteOffset: number): string | undefined {
	const quote = lexed.noComments[quoteOffset];
	if (quote !== '"' && quote !== "'" && quote !== "`") return undefined;
	const end = lexed.noComments.indexOf(quote, quoteOffset + 1);
	if (end < 0) return undefined;
	const value = lexed.noComments.slice(quoteOffset + 1, end);
	return value.includes("\n") || value.includes("${") ? undefined : value;
}

function parseNames(list: string): { names: string[]; aliases: string[]; typeOnly: boolean } {
	const names: string[] = [];
	const aliases: string[] = [];
	let valueNames = 0;
	for (const raw of list.split(",")) {
		const part = raw.trim();
		if (!part) continue;
		const isType = /^type\s+/u.test(part);
		const clean = part.replace(/^type\s+/u, "");
		const match = /^([\w$]+|"[^"]*"|'[^']*')(?:\s+as\s+([\w$]+))?$/u.exec(clean);
		if (!match) continue;
		const name = match[1]!.replace(/^["']|["']$/gu, "");
		names.push(name);
		aliases.push(match[2] ?? name);
		if (!isType) valueNames++;
	}
	return { names, aliases, typeOnly: names.length > 0 && valueNames === 0 };
}

/** Matches run on the `code` view (strings blanked, delimiters kept); literals are read back from `noComments`. */
const JS_IMPORT = /\bimport\s+(type\s+)?(?:([\w$]+)\s*(?:,\s*)?)?(?:\*\s*as\s+[\w$]+|\{([^}]*)\})?\s*from\s*(["'])|\bimport\s*(["'])/gu;
const JS_REEXPORT = /\bexport\s+(type\s+)?(?:\*\s*(?:as\s+([\w$]+)\s*)?|\{([^}]*)\}\s*)from\s*(["'])/gu;
const JS_DYNAMIC = /\b(?:import|require)\s*\(\s*(["'`])/gu;
const JS_EXPORT_DECL = /\bexport\s+(?:declare\s+)?(?:(default)\b|(?:async\s+)?function\*?\s+([\w$]+)|(?:abstract\s+)?class\s+([\w$]+)|(?:const|let|var)\s+([\w$]+)|(?:interface|type|enum|namespace)\s+([\w$]+)|const\s+enum\s+([\w$]+))/gu;
const JS_EXPORT_LIST = /\bexport\s+(type\s+)?\{([^}]*)\}(?!\s*from)/gu;
const RELATIVE_LITERAL = /(["'`])\.\.?\/[^"'`\n]*\1/gu;

function jsFacts(lexed: Lexed, line: (offset: number) => number, isComponent: boolean): GraphFacts {
	const { code } = lexed;
	const imports: ImportRef[] = [];
	const seenLiteral = new Set<number>();
	const push = (ref: ImportRef, quoteOffset: number) => {
		seenLiteral.add(quoteOffset);
		if (imports.length < MAX_IMPORTS) imports.push(ref);
	};

	for (const m of code.matchAll(JS_IMPORT)) {
		const quote = m.index! + m[0].length - 1;
		const spec = literalAt(lexed, quote);
		if (spec === undefined) continue;
		if (m[5]) { push({ spec, names: [], typeOnly: false, kind: "static", line: line(m.index!) }, quote); continue; }
		const names: string[] = [];
		if (m[2] && m[2] !== "type") names.push("default");
		if (/\*\s*as\s/u.test(m[0])) names.push("*");
		let typeOnly = Boolean(m[1]);
		if (m[3] !== undefined) {
			const parsed = parseNames(m[3]);
			names.push(...parsed.names);
			if (!m[2] && parsed.typeOnly) typeOnly = true;
		}
		push({ spec, names, typeOnly, kind: "static", line: line(m.index!) }, quote);
	}
	for (const m of code.matchAll(JS_REEXPORT)) {
		const quote = m.index! + m[0].length - 1;
		const spec = literalAt(lexed, quote);
		if (spec === undefined) continue;
		const typeOnly = Boolean(m[1]);
		if (m[3] !== undefined) {
			const parsed = parseNames(m[3]);
			push({ spec, names: parsed.names, reexported: parsed.aliases, typeOnly: typeOnly || parsed.typeOnly, kind: "reexport", line: line(m.index!) }, quote);
		} else if (m[2]) {
			push({ spec, names: ["*"], reexported: [m[2]], typeOnly, kind: "reexport", line: line(m.index!) }, quote);
		} else {
			push({ spec, names: ["*"], typeOnly, kind: "reexport-all", line: line(m.index!) }, quote);
		}
	}
	for (const m of code.matchAll(JS_DYNAMIC)) {
		const quote = m.index! + m[0].length - 1;
		const spec = literalAt(lexed, quote);
		if (spec !== undefined) push({ spec, names: ["*"], typeOnly: false, kind: "dynamic", line: line(m.index!) }, quote);
	}
	// Relative path strings (new URL("./worker.ts", import.meta.url), glob imports, route tables).
	for (const m of lexed.noComments.matchAll(RELATIVE_LITERAL)) {
		if (seenLiteral.has(m.index!)) continue;
		push({ spec: m[0].slice(1, -1), names: ["*"], typeOnly: false, kind: "reference", line: line(m.index!) }, m.index!);
	}

	const exports = new Set<string>();
	if (!isComponent) {
		for (const m of code.matchAll(JS_EXPORT_DECL)) {
			const name = m[1] ?? m[2] ?? m[3] ?? m[4] ?? m[5] ?? m[6];
			if (name) exports.add(name);
		}
		for (const m of code.matchAll(JS_EXPORT_LIST)) {
			for (const alias of parseNames(m[2]!).aliases) exports.add(alias);
		}
		for (const ref of imports) if (ref.kind === "reexport") for (const alias of ref.reexported ?? []) exports.add(alias);
		// CommonJS and `export =` modules expose an object whose members cannot be tracked by name.
		if (/\bmodule\.exports\b|\bexports\.[\w$]+\s*=|\bexport\s*=/u.test(code)) exports.clear();
	}
	return { imports, exports: [...exports].slice(0, MAX_EXPORTS), entry: lexed.noComments.startsWith("#!") };
}

const PY_IMPORT = /^([ \t]*)import[ \t]+([\w. \t,]+)$/gmu;
const PY_FROM = /^([ \t]*)from[ \t]+(\.*[\w.]*)[ \t]+import[ \t]+(\([^)]*\)|[^\n]+)$/gmu;

function pythonFacts(lexed: Lexed, line: (offset: number) => number): GraphFacts {
	const { code } = lexed;
	const imports: ImportRef[] = [];
	const push = (ref: ImportRef) => { if (imports.length < MAX_IMPORTS) imports.push(ref); };
	for (const m of code.matchAll(PY_IMPORT)) {
		const kind = m[1] ? "dynamic" : "static";
		for (const part of m[2]!.split(",")) {
			const spec = part.trim().split(/\s+as\s+/u)[0]!.trim();
			if (spec) push({ spec, names: ["*"], typeOnly: false, kind, line: line(m.index!) });
		}
	}
	for (const m of code.matchAll(PY_FROM)) {
		const kind = m[1] ? "dynamic" : "static";
		const names = m[3]!.replace(/[()\\]/gu, "").split(",").map((part) => part.trim().split(/\s+as\s+/u)[0]!.trim()).filter(Boolean);
		const typeOnly = /\bTYPE_CHECKING\b/u.test(code.slice(Math.max(0, m.index! - 200), m.index!)) && Boolean(m[1]);
		push({ spec: m[2]!, names, typeOnly, kind, line: line(m.index!) });
	}
	const entry = lexed.noComments.startsWith("#!") || /^if\s+__name__\s*==\s*["']__main__["']\s*:/mu.test(lexed.noComments);
	// Python has no export list; unused-export detection is limited to the JS family.
	return { imports, exports: [], entry };
}

export function extractGraph(text: string, lang: Lang, lexed: Lexed): GraphFacts | undefined {
	const line = lineIndex(text);
	if (lang === "py") return pythonFacts(lexed, line);
	if (lang === "ts" || lang === "js" || lang === "svelte" || lang === "vue") return jsFacts(lexed, line, lang === "svelte" || lang === "vue");
	return undefined;
}
