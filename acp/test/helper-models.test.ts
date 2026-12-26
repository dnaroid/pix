import "./isolated-env.js";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import type { ModelRuntime } from "@earendil-works/pi-coding-agent";
import { createAssistModelRunner, type AssistDelta } from "../src/acp/assist-model-runner.js";
import { createHelperModels } from "../src/acp/helper-models.js";
import { pixProjectConfigPath } from "../src/acp/pix-config-paths.js";
import { createPromptEnhancer } from "../src/acp/prompt-enhancer.js";

type Stream = () => AsyncIterable<unknown>;

const reply = (text: string): Stream => async function* () { yield { type: "text_delta", delta: text }; };

function fixture(models: Record<string, Stream>) {
	const warnings: string[] = [];
	const state = { refreshes: 0 };
	const runtime = {
		getModel: (provider: string, id: string) => models[`${provider}/${id}`] ? { provider, id, maxTokens: 0 } : undefined,
		refresh: async () => { state.refreshes++; },
		streamSimple: (model: { provider: string; id: string }) => models[`${model.provider}/${model.id}`]!(),
	} as unknown as ModelRuntime;
	const logger = { debug: () => {}, info: () => {}, warn: (message: string) => { warnings.push(message); }, error: () => {} };
	return { runtime, logger, warnings, state };
}

test("runtime creation is retried after a failure and survives a cancelled request", async () => {
	const { runtime, logger } = fixture({ "p/ok": reply("answer") });
	let creations = 0;
	let release!: () => void;
	const ready = new Promise<void>((resolve) => { release = resolve; });
	const run = createHelperModels({
		label: "test",
		logger,
		createModelRuntime: async () => {
			if (++creations === 1) throw new Error("locked");
			await ready;
			return runtime;
		},
	});
	const ask = (signal = new AbortController().signal) => run({
		refs: ["p/ok"], timeoutMs: 1_000, signal,
		attempt: (generate) => generate({ systemPrompt: "s", prompt: "p", maxTokens: 10 }),
	});

	await assert.rejects(ask(), /locked/u);
	const controller = new AbortController();
	const cancelled = assert.rejects(ask(controller.signal), /cancelled/u);
	controller.abort(new Error("cancelled"));
	await cancelled;
	release();
	assert.equal(await ask(), "answer");
	assert.equal(creations, 2);
});

test("a timed-out assistant model cannot stream into the fallback answer", async () => {
	let resume!: () => void;
	const resumed = new Promise<void>((resolve) => { resume = resolve; });
	const { runtime, logger, warnings } = fixture({
		"p/slow": async function* () {
			yield { type: "text_delta", delta: "partial" };
			await resumed;
			yield { type: "text_delta", delta: "late" };
		},
		"p/ok": async function* () {
			resume();
			await new Promise((resolve) => setImmediate(resolve));
			yield { type: "text_delta", delta: "answer" };
		},
	});
	const deltas: AssistDelta[] = [];
	const result = await createAssistModelRunner(logger, async () => runtime)({
		modelRefs: ["p/slow", "p/ok"], systemPrompt: "s", prompt: "p", maxTokens: 10, timeoutMs: 30,
		signal: new AbortController().signal, onDelta: (delta) => { deltas.push(delta); },
	});
	assert.equal(result, "answer");
	assert.deepEqual(deltas, [{ text: "partial" }, { reset: true }, { text: "answer" }]);
	assert.deepEqual(warnings, ["assistant model p/slow failed: timed out after 30 ms"]);
});

test("prompt enhancer uses the configured chain and logs the models it skips", async () => {
	const cwd = mkdtempSync(join(tmpdir(), "pix-prompt-enhancer-"));
	const path = pixProjectConfigPath(cwd);
	await mkdir(dirname(path), { recursive: true });
	await writeFile(path, JSON.stringify({ promptEnhancer: { modelRef: "p/gone", fallbackModels: ["p/empty", "p/ok"] } }), "utf8");
	const { runtime, logger, warnings, state } = fixture({ "p/empty": reply("  "), "p/ok": reply("```text\nBetter prompt\n```") });
	const enhance = createPromptEnhancer({ logger, createModelRuntime: async () => runtime });
	const input = { cwd, draft: "fix the bug", signal: new AbortController().signal };

	assert.equal(await enhance(input), "Better prompt");
	assert.equal(await enhance(input), "Better prompt");
	assert.equal(state.refreshes, 1);
	assert.deepEqual(warnings, [
		"prompt enhancer model p/gone is not in the model catalog; skipping it",
		"prompt enhancer model p/empty failed: Prompt enhancer returned an empty prompt",
	]);
	await assert.rejects(enhance({ ...input, draft: "x" }), /at least 3 characters/u);
});
