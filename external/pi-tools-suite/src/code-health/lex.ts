import type { Lang } from "./types.js";

/**
 * Three same-length views of a source file; newlines are always preserved so
 * offsets and line numbers stay aligned with the original text.
 * - code: comments and string contents blanked (string delimiters kept)
 * - noComments: comments blanked, string contents kept (import specifiers)
 * - comments: only comment text kept
 */
export interface Lexed {
	code: string;
	noComments: string;
	comments: string;
}

interface Syntax {
	lineComments: string[];
	blockComments: boolean;
	singleQuoteStrings: boolean;
	/** `'x'` is a char literal only when it closes immediately (Rust lifetimes, C chars). */
	charLiterals: boolean;
	tripleQuotes: string[];
	templates: boolean;
	rawBackticks: boolean;
	regexLiterals: boolean;
}

const C_LIKE: Syntax = { lineComments: ["//"], blockComments: true, singleQuoteStrings: false, charLiterals: true, tripleQuotes: [], templates: false, rawBackticks: false, regexLiterals: false };
const JS: Syntax = { ...C_LIKE, singleQuoteStrings: true, charLiterals: false, templates: true, regexLiterals: true };

const SYNTAX: Record<Lang, Syntax> = {
	ts: JS, js: JS, svelte: JS, vue: JS,
	go: { ...C_LIKE, rawBackticks: true },
	rs: C_LIKE, java: C_LIKE, c: C_LIKE, cpp: C_LIKE,
	kt: { ...C_LIKE, tripleQuotes: ['"""'] },
	swift: { ...C_LIKE, tripleQuotes: ['"""'] },
	cs: { ...C_LIKE, tripleQuotes: ['"""'] },
	php: { ...C_LIKE, lineComments: ["//", "#"], singleQuoteStrings: true, charLiterals: false },
	py: { lineComments: ["#"], blockComments: false, singleQuoteStrings: true, charLiterals: false, tripleQuotes: ['"""', "'''"], templates: false, rawBackticks: false, regexLiterals: false },
	gd: { lineComments: ["#"], blockComments: false, singleQuoteStrings: true, charLiterals: false, tripleQuotes: ['"""', "'''"], templates: false, rawBackticks: false, regexLiterals: false },
	rb: { lineComments: ["#"], blockComments: false, singleQuoteStrings: true, charLiterals: false, tripleQuotes: [], templates: false, rawBackticks: false, regexLiterals: false },
};

const CODE = 0, COMMENT = 1, STRING = 2;
const CHAR_LITERAL = /'(?:\\[^\n]{1,10}?|[^'\\\n])'/y;
const REGEX_PREFIX_CHARS = new Set("(,=:[!&|?{};+-*%<>~^".split(""));
const REGEX_PREFIX_WORDS = new Set(["return", "typeof", "case", "do", "else", "in", "of", "yield", "await", "void", "delete", "throw", "new", "instanceof"]);

/** Keep only `<script>` bodies of single-file components; markup prose breaks code lexing. */
export function scriptBlocksOnly(text: string): string {
	let output = "";
	let cursor = 0;
	const open = /<script\b[^>]*>/giu;
	for (let match = open.exec(text); match; match = open.exec(text)) {
		const bodyStart = match.index + match[0].length;
		const close = text.toLowerCase().indexOf("</script>", bodyStart);
		const bodyEnd = close < 0 ? text.length : close;
		output += blankKeepingNewlines(text.slice(cursor, bodyStart)) + text.slice(bodyStart, bodyEnd);
		cursor = bodyEnd;
		open.lastIndex = bodyEnd;
	}
	return output + blankKeepingNewlines(text.slice(cursor));
}

function blankKeepingNewlines(text: string): string {
	return text.replace(/[^\n]/gu, " ");
}

export function lex(text: string, lang: Lang): Lexed {
	const syntax = SYNTAX[lang];
	const n = text.length;
	const kind = new Uint8Array(n);
	/** Brace depth inside each open `${` template interpolation. */
	const templateStack: number[] = [];
	let lastSignificant = "";
	let lastWordEnd = -1;
	let i = 0;

	const mark = (from: number, to: number, value: number) => kind.fill(value, Math.max(0, from), Math.min(n, to));

	/** Scan template text from `from`; returns the index to resume code at. */
	const scanTemplate = (from: number): number => {
		let j = from;
		while (j < n) {
			const ch = text[j];
			if (ch === "\\") { j += 2; continue; }
			if (ch === "`") { mark(from, j, STRING); return j + 1; }
			if (ch === "$" && text[j + 1] === "{") { mark(from, j, STRING); templateStack.push(0); return j + 2; }
			j++;
		}
		mark(from, n, STRING);
		return n;
	};

	/** Index of the closing quote, or of the newline/end where an unterminated string stops. */
	const scanString = (from: number, quote: string, multiline: boolean): number => {
		let j = from + 1;
		while (j < n) {
			const ch = text[j];
			if (ch === "\\") { j += 2; continue; }
			if (ch === quote) return j;
			if (ch === "\n" && !multiline) return j;
			j++;
		}
		return n;
	};

	const scanRegex = (from: number): number => {
		let j = from + 1;
		let inClass = false;
		while (j < n) {
			const ch = text[j];
			if (ch === "\n") return -1;
			if (ch === "\\") { j += 2; continue; }
			if (ch === "[") inClass = true;
			else if (ch === "]") inClass = false;
			else if (ch === "/" && !inClass) return j;
			j++;
		}
		return -1;
	};

	const regexAllowed = (): boolean => {
		if (!lastSignificant) return true;
		if (REGEX_PREFIX_CHARS.has(lastSignificant)) return true;
		if (/[\w$]/u.test(lastSignificant) && lastWordEnd >= 0) {
			let start = lastWordEnd;
			while (start > 0 && /[\w$]/u.test(text[start - 1]!)) start--;
			return REGEX_PREFIX_WORDS.has(text.slice(start, lastWordEnd + 1));
		}
		return false;
	};

	while (i < n) {
		const ch = text[i]!;
		if (syntax.templates && templateStack.length > 0) {
			const top = templateStack.length - 1;
			if (ch === "{") templateStack[top]!++;
			else if (ch === "}") {
				if (templateStack[top] === 0) {
					templateStack.pop();
					i = scanTemplate(i + 1);
					lastSignificant = "`";
					continue;
				}
				templateStack[top]!--;
			}
		}
		const lineComment = syntax.lineComments.find((marker) => text.startsWith(marker, i));
		if (lineComment && !(lineComment === "#" && lang === "php" && text[i + 1] === "[")) {
			const end = text.indexOf("\n", i);
			const stop = end < 0 ? n : end;
			mark(i, stop, COMMENT);
			i = stop;
			continue;
		}
		if (syntax.blockComments && ch === "/" && text[i + 1] === "*") {
			const end = text.indexOf("*/", i + 2);
			const stop = end < 0 ? n : end + 2;
			mark(i, stop, COMMENT);
			i = stop;
			continue;
		}
		const triple = syntax.tripleQuotes.find((quote) => text.startsWith(quote, i));
		if (triple) {
			const end = text.indexOf(triple, i + 3);
			const stop = end < 0 ? n : end;
			mark(i + 3, stop, STRING);
			i = Math.min(n, stop + 3);
			lastSignificant = '"';
			continue;
		}
		if (ch === '"' || (ch === "'" && syntax.singleQuoteStrings)) {
			const end = scanString(i, ch, lang === "php" || lang === "rb");
			mark(i + 1, end, STRING);
			i = end < n && text[end] === ch ? end + 1 : end;
			lastSignificant = ch;
			continue;
		}
		if (ch === "'" && syntax.charLiterals) {
			CHAR_LITERAL.lastIndex = i;
			const match = CHAR_LITERAL.exec(text);
			if (match) {
				mark(i + 1, i + match[0].length - 1, STRING);
				i += match[0].length;
				lastSignificant = "'";
				continue;
			}
		}
		if (ch === "`" && syntax.rawBackticks) {
			const end = text.indexOf("`", i + 1);
			const stop = end < 0 ? n : end;
			mark(i + 1, stop, STRING);
			i = Math.min(n, stop + 1);
			lastSignificant = "`";
			continue;
		}
		if (ch === "`" && syntax.templates) {
			i = scanTemplate(i + 1);
			lastSignificant = "`";
			continue;
		}
		if (ch === "/" && syntax.regexLiterals && regexAllowed()) {
			const end = scanRegex(i);
			if (end > 0) {
				mark(i + 1, end, STRING);
				i = end + 1;
				lastSignificant = "/";
				continue;
			}
		}
		if (ch !== " " && ch !== "\t" && ch !== "\n" && ch !== "\r") {
			lastSignificant = ch;
			if (/[\w$]/u.test(ch)) lastWordEnd = i;
		}
		i++;
	}

	return {
		code: project(text, kind, (k) => k === CODE),
		noComments: project(text, kind, (k) => k !== COMMENT),
		comments: project(text, kind, (k) => k === COMMENT),
	};
}

function project(text: string, kind: Uint8Array, keep: (k: number) => boolean): string {
	const parts: string[] = [];
	let runStart = 0;
	let runKeep = kind.length > 0 ? keep(kind[0]!) : true;
	const flush = (end: number) => {
		const slice = text.slice(runStart, end);
		parts.push(runKeep ? slice : blankKeepingNewlines(slice));
	};
	for (let i = 1; i < kind.length; i++) {
		const next = keep(kind[i]!);
		if (next !== runKeep) {
			flush(i);
			runStart = i;
			runKeep = next;
		}
	}
	flush(kind.length);
	return parts.join("");
}

/** 1-based line number for each offset lookup, built once per text. */
export function lineIndex(text: string): (offset: number) => number {
	const starts = [0];
	for (let i = 0; i < text.length; i++) if (text.charCodeAt(i) === 10) starts.push(i + 1);
	return (offset: number) => {
		let lo = 0, hi = starts.length - 1;
		while (lo < hi) {
			const mid = (lo + hi + 1) >> 1;
			if (starts[mid]! <= offset) lo = mid;
			else hi = mid - 1;
		}
		return lo + 1;
	};
}
