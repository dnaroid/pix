import assert from "node:assert/strict";
import { test } from "node:test";
import type { ModelRuntime } from "@earendil-works/pi-coding-agent";
import { createAutocompleteCompleter, type AutocompleteCompleterInput } from "../src/acp/autocomplete.js";
import type { PiAgentMessage } from "../src/pi/pi-rpc-client.js";

type StreamEvents = AsyncIterable<unknown>;

interface FixtureOptions {
	readonly refs: readonly string[];
	/** Behavior per catalog model; models absent here are missing from the catalog. */
	readonly models: Record<string, (signal: AbortSignal) => StreamEvents>;
	readonly refresh?: (models: FixtureOptions["models"]) => Promise<void>;
	readonly timeoutMs?: number;
}

async function* reply(text: string): StreamEvents {
	yield { type: "text_delta", delta: text };
}

/** A provider that never answers and ignores its abort signal. */
async function* hang(): StreamEvents {
	await new Promise(() => {});
}

function fixture(options: FixtureOptions) {
	const warnings: string[] = [];
	const calls: string[] = [];
	const prompts: string[] = [];
	let refreshes = 0;
	const runtime = {
		getModel: (provider: string, id: string) => options.models[`${provider}/${id}`]
			? { provider, id, maxTokens: 4_096 }
			: undefined,
		refresh: () => {
			refreshes++;
			return options.refresh?.(options.models) ?? Promise.resolve();
		},
		streamSimple: (
			model: { provider: string; id: string },
			context: { messages: Array<{ content: string }> },
			{ signal }: { signal: AbortSignal },
		) => {
			const ref = `${model.provider}/${model.id}`;
			calls.push(ref);
			prompts.push(context.messages[0]!.content);
			return options.models[ref]!(signal);
		},
	} as unknown as ModelRuntime;
	const completer = createAutocompleteCompleter({
		logger: { debug: () => {}, info: () => {}, warn: (message) => { warnings.push(message); }, error: () => {} },
		loadConfig: () => ({
			modelRef: options.refs[0]!,
			fallbackModels: options.refs.slice(1),
			debounceMs: 350,
			timeoutMs: options.timeoutMs ?? 1_000,
			maxTokens: 48,
			maxPromptTokens: 4_000,
			includeRecentMessages: 6,
		}),
		createModelRuntime: async () => runtime,
		readGitState: async () => undefined,
	});
	const complete = (input: Partial<AutocompleteCompleterInput> = {}) => completer({
		cwd: "/tmp/project",
		draft: "run the ",
		signal: new AbortController().signal,
		getMessages: async () => [],
		...input,
	});
	return { complete, warnings, calls, prompts, get refreshes() { return refreshes; } };
}

test("a missing primary neither delays the fallback nor refreshes the catalog on every request", async () => {
	const setup = fixture({
		refs: ["gone/model", "ok/model"],
		models: { "ok/model": () => reply("tests") },
		refresh: () => new Promise(() => {}),
	});
	assert.equal(await setup.complete(), "tests");
	assert.equal(await setup.complete(), "tests");
	assert.equal(setup.refreshes, 1);
	assert.deepEqual(setup.warnings, ["autocomplete model gone/model is not in the model catalog; skipping it"]);
});

test("a chain with no usable model waits for the refresh and then uses it", async () => {
	const setup = fixture({
		refs: ["new/model"],
		models: {},
		refresh: async (models) => { models["new/model"] = () => reply("tests"); },
	});
	assert.equal(await setup.complete(), "tests");
	assert.deepEqual(setup.warnings, []);
});

test("a chain with no usable model fails without repeated refreshes", async () => {
	const setup = fixture({ refs: ["gone/model"], models: {} });
	await assert.rejects(setup.complete(), /No configured autocomplete model is available/u);
	await assert.rejects(setup.complete(), /No configured autocomplete model is available/u);
	assert.equal(setup.refreshes, 1);
	assert.equal(setup.warnings.length, 1);
});

test("a hanging primary uses only its own timeout", async () => {
	const signals: AbortSignal[] = [];
	const setup = fixture({
		refs: ["slow/model", "ok/model"],
		timeoutMs: 30,
		models: {
			"slow/model": (signal) => { signals.push(signal); return hang(); },
			"ok/model": (signal) => { signals.push(signal); return reply("tests"); },
		},
	});
	assert.equal(await setup.complete(), "tests");
	assert.equal(signals[0]?.aborted, true);
	assert.equal(signals[1]?.aborted, false);
	assert.deepEqual(setup.warnings, ["autocomplete model slow/model failed: timed out after 30 ms"]);
});

test("a failing model is reported once until it succeeds again", async () => {
	let failing = true;
	const setup = fixture({
		refs: ["flaky/model", "ok/model"],
		models: {
			"flaky/model": async function* () {
				if (failing) yield { type: "error", reason: "error", error: { errorMessage: "overloaded" } };
				else yield* reply("suite");
			},
			"ok/model": () => reply("tests"),
		},
	});
	assert.equal(await setup.complete(), "tests");
	assert.equal(await setup.complete(), "tests");
	assert.equal(setup.warnings.length, 1);
	failing = false;
	assert.equal(await setup.complete(), "suite");
	failing = true;
	assert.equal(await setup.complete(), "tests");
	assert.equal(setup.warnings.length, 2);
});

test("cancellation stops the chain without reporting a model failure", async () => {
	const controller = new AbortController();
	const setup = fixture({
		refs: ["slow/model", "ok/model"],
		models: {
			"slow/model": () => { queueMicrotask(() => controller.abort()); return hang(); },
			"ok/model": () => reply("tests"),
		},
	});
	await assert.rejects(setup.complete({ signal: controller.signal }));
	assert.deepEqual(setup.calls, ["slow/model"]);
	assert.deepEqual(setup.warnings, []);
});

test("history is read once per revision, and a failed read is retried", async () => {
	const setup = fixture({ refs: ["ok/model"], models: { "ok/model": () => reply("tests") } });
	const owner = {};
	let reads = 0;
	let failing = true;
	const getMessages = async (): Promise<PiAgentMessage[]> => {
		reads++;
		if (failing) throw new Error("rpc closed");
		return [{ role: "user", content: `read-${reads}` }];
	};
	await setup.complete({ getMessages, history: { owner, revision: 1 } });
	failing = false;
	await setup.complete({ getMessages, history: { owner, revision: 1 } });
	await setup.complete({ getMessages, history: { owner, revision: 1 } });
	assert.equal(reads, 2);
	await setup.complete({ getMessages, history: { owner, revision: 2 } });
	assert.equal(reads, 3);
	assert.match(setup.prompts.at(-1)!, /read-3/u);
	assert.deepEqual(setup.warnings, ["autocomplete history unavailable: rpc closed"]);
});
