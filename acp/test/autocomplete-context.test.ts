import assert from "node:assert/strict";
import { test } from "node:test";
import { AUTOCOMPLETE_SYSTEM_PROMPT, autocompleteConversation, buildAutocompletePrompt } from "../src/acp/autocomplete-context.js";
import { createAutocompleteGitReader, parseGitStatus } from "../src/acp/autocomplete-git.js";
import { autocompleteSuggestion } from "../src/acp/autocomplete-suggestion.js";
import type { PiAgentMessage } from "../src/pi/pi-rpc-client.js";

function user(text: string): PiAgentMessage {
	return { role: "user", content: text };
}

function assistant(text: string): PiAgentMessage {
	return { role: "assistant", content: [{ type: "text", text }] };
}

function todoResult(details: unknown): PiAgentMessage {
	return { role: "toolResult", toolName: "todo", content: [], details } as unknown as PiAgentMessage;
}

test("interim replies are dropped and older user messages become style samples", () => {
	const conversation = autocompleteConversation([
		user("закоммить и запушь"), assistant("Готово."),
		user("почини гонку"), assistant("Сначала посмотрю файл."), assistant("Исправил, typecheck не запускал."),
	], 2);
	assert.deepEqual(conversation.turns, [
		{ role: "user", text: "почини гонку" },
		{ role: "assistant", text: "Исправил, typecheck не запускал." },
	]);
	assert.deepEqual(conversation.userStyle, ["закоммить и запушь"]);
});

test("the last reply is kept nearly whole while older ones are clipped", () => {
	const long = "x".repeat(5_000);
	const { turns } = autocompleteConversation([user("a"), assistant(long), user("b"), assistant(long)], 6);
	assert.equal(turns[3]!.text.length, 5_000);
	assert.ok(turns[1]!.text.length <= 700);
});

test("open tasks come from the latest task snapshot", () => {
	const { openTasks } = autocompleteConversation([
		todoResult({ tasks: [{ id: 1, subject: "Old", status: "pending" }] }),
		todoResult({ tasks: [
			{ id: 1, subject: "Done step", status: "completed" },
			{ id: 2, subject: "Run typecheck", status: "in_progress" },
			{ id: 3, subject: "Write docs", status: "pending" },
		] }),
		todoResult({ error: "no snapshot" }),
	], 6);
	assert.deepEqual(openTasks, ["- Run typecheck", "- Write docs"]);
});

test("the prompt stays in budget and keeps the end of the last reply", () => {
	const conversation = autocompleteConversation([
		user("old request"), assistant("old reply"),
		user("fix it"), assistant(`${"details ".repeat(700)}Shall I commit?`),
	], 6);
	const maxPromptTokens = 1_000;
	const git = { branch: "main", changedFiles: ["a.ts"], changedCount: 1 };
	const prompt = buildAutocompletePrompt({ cwd: "/p", draft: "", conversation, git, maxPromptTokens });
	assert.ok(prompt.length + AUTOCOMPLETE_SYSTEM_PROMPT.length <= maxPromptTokens * 4);
	assert.match(prompt, /fix it/u);
	assert.match(prompt, /Shall I commit\?/u);
	assert.doesNotMatch(prompt, /old request/u);
});

test("the prompt carries branch, changed files and tasks", () => {
	const prompt = buildAutocompletePrompt({
		cwd: "/p",
		draft: "run ",
		conversation: { turns: [], userStyle: [], openTasks: ["- Run typecheck"] },
		git: { branch: "main", changedFiles: ["a.ts", "b.ts"], changedCount: 5 },
		maxPromptTokens: 4_000,
	});
	assert.match(prompt, /git branch: main\nuncommitted files \(5\): a\.ts, b\.ts, and 3 more/u);
	assert.match(prompt, /<open-tasks>\n- Run typecheck\n<\/open-tasks>/u);
});

test("git status parsing handles renames, upstreams, unborn and detached heads", () => {
	assert.deepEqual(parseGitStatus("## main...origin/main [ahead 1]\0 M a.ts\0R  new.ts\0old.ts\0?? c d.ts\0"), {
		branch: "main", changedFiles: ["a.ts", "new.ts", "c d.ts"], changedCount: 3,
	});
	assert.equal(parseGitStatus("## No commits yet on trunk\0").branch, "trunk");
	assert.equal(parseGitStatus("## HEAD (no branch)\0").branch, undefined);
});

test("slow git never holds a suggestion and concurrent requests share one process", async () => {
	let runs = 0;
	let finish: (output: string) => void = () => {};
	const read = createAutocompleteGitReader(() => {
		runs++;
		return new Promise((resolve) => { finish = resolve; });
	}, 5);
	assert.deepEqual(await Promise.all([read("/p"), read("/p")]), [undefined, undefined]);
	finish("## main\0");
	assert.equal((await read("/p"))?.branch, "main");
	assert.equal(runs, 1);
	const failing = createAutocompleteGitReader(async () => { throw new Error("not a repository"); });
	assert.equal(await failing("/p"), undefined);
});

test("implausible next messages are filtered out", () => {
	for (const output of [
		"<EMPTY>", "none", "[no suggestion]", "API error: overloaded", "Я сделаю это сейчас", "Let me run the tests",
		"Отлично!", "- запусти тесты", "Запусти тесты. Потом закоммить", "one\ntwo", "слово ".repeat(20),
	]) assert.equal(autocompleteSuggestion(output, "", 48), "", output);
	for (const output of ["закоммить и запушь", "давай второй вариант", "sure-fire fix for search.ts", "отлично, теперь закоммить"]) {
		assert.equal(autocompleteSuggestion(output, "", 48), output);
	}
	assert.equal(autocompleteSuggestion("«запусти тесты»", "", 48), "запусти тесты");
});

test("suffixes join the draft without repeated words, spaces or extra lines", () => {
	assert.equal(autocompleteSuggestion(" тесты", "запусти ", 48), "тесты");
	assert.equal(autocompleteSuggestion("typecheck", "запусти type", 48), "check");
	assert.equal(autocompleteSuggestion(" и закоммить\nещё строка", "запусти тесты", 48), " и закоммить");
	assert.equal(autocompleteSuggestion("(empty)", "верни ", 48), "(empty)");
});
