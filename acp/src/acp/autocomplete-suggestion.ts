/** Turns raw model output into a ghost-text suggestion, or "" when it is not worth showing. */

import { AUTOCOMPLETE_EMPTY_SENTINEL } from "./autocomplete-context.js";

const MAX_SUFFIX_CHARS = 320;
const MAX_NEXT_MESSAGE_CHARS = 120;
const MAX_NEXT_MESSAGE_WORDS = 14;
const MIN_REPEATED_WORD_CHARS = 3;

// `\b` is ASCII-only, so word ends are checked against Unicode letters.
const PROVIDER_ERROR = /^(?:api error|error:|request (?:failed|timed out)|rate limit|ошибка (?:api|запроса))/iu;
const PLACEHOLDER = /^(?:\[[^\]]*\]|\([^)]*\)|<[^>]*>|\*[^*]*\*)$/u;
const NO_SUGGESTION = /^(?:empty|none|n\/a|no (?:suggestion|prediction|clear next \p{L}+)|нет (?:подсказки|продолжения))[.!]?$/iu;
const ASSISTANT_VOICE = /^(?:i'll|i’ll|i will|i've|i’ve|i can|let me|here's|here’s|here is|here are|sure|certainly|of course|конечно|готово|я (?:сделаю|исправлю|проверю|добавлю|запущу|обновлю|могу))(?![\p{L}-])/iu;
const PRAISE_ONLY = /^(?:looks good|great(?: (?:job|work))?|thanks|thank you|perfect|nice(?: work)?|awesome|отлично|спасибо|супер|класс|круто|молодец)[\s.!]*$/iu;
const FORMATTING = /^(?:[-*•#>]|\d+[.)])\s|```|\*\*/u;
const SEVERAL_SENTENCES = /[.!?…]\s+\p{Lu}/u;

export function autocompleteSuggestion(raw: string, draft: string, maxTokens: number): string {
	const text = stripWrapping(raw, draft);
	const trimmed = text.trim();
	if (!trimmed || trimmed.toUpperCase().includes(AUTOCOMPLETE_EMPTY_SENTINEL)) return "";
	if (draft.length === 0) return isPlausibleNextMessage(trimmed) ? trimmed : "";
	return suffixFor(text, draft).slice(0, Math.min(MAX_SUFFIX_CHARS, maxTokens * 8));
}

function stripWrapping(raw: string, draft: string): string {
	let text = raw.replace(/\r\n/gu, "\n").trimEnd();
	const fenced = /^```[^\n`]*\n([\s\S]*?)\n```$/u.exec(text.trim());
	if (fenced) text = fenced[1]!.trimEnd();
	if (draft && text.startsWith(draft)) text = text.slice(draft.length);
	text = text
		.replace(/^<cursor>/iu, "")
		.replace(/^\s*(?:completion|suffix|autocomplete|next message|продолжение|следующее сообщение)\s*:\s*/iu, "")
		.replace(/^\n+/u, "");
	const quoted = draft.length === 0 ? /^(?:"([^"]+)"|«([^»]+)»|“([^”]+)”)$/u.exec(text.trim()) : null;
	return quoted ? (quoted[1] ?? quoted[2] ?? quoted[3])! : text;
}

function isPlausibleNextMessage(text: string): boolean {
	return text.length <= MAX_NEXT_MESSAGE_CHARS
		&& text.split(/\s+/u).length <= MAX_NEXT_MESSAGE_WORDS
		&& !text.includes("\n")
		&& !PLACEHOLDER.test(text)
		&& !NO_SUGGESTION.test(text)
		&& !PROVIDER_ERROR.test(text)
		&& !FORMATTING.test(text)
		&& !SEVERAL_SENTENCES.test(text)
		&& !PRAISE_ONLY.test(text)
		&& !ASSISTANT_VOICE.test(text);
}

/** Models often restart the word being typed or repeat the space before the cursor. */
function suffixFor(text: string, draft: string): string {
	const line = text.split("\n", 1)[0]!.trimEnd();
	if (/\s$/u.test(draft)) return line.trimStart();
	const lastWord = /\S+$/u.exec(draft)?.[0] ?? "";
	return lastWord.length >= MIN_REPEATED_WORD_CHARS && line.startsWith(lastWord) ? line.slice(lastWord.length) : line;
}
