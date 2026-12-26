import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { createModelChain, NoModelAvailableError, type ModelChainOptions } from "../src/app/model/model-chain.js";
import { generateModelText } from "../src/app/model/model-text.js";

type Model = { id: string };

function setup(models: string[], options: Partial<ModelChainOptions> & { refresh?: () => Promise<unknown> } = {}) {
	const catalog = new Set(models);
	const warnings: string[] = [];
	const state = { refreshes: 0 };
	const { refresh = async () => {}, ...chainOptions } = options;
	const runtime = {
		getModel: (provider: string, id: string): Model | undefined => catalog.has(`${provider}/${id}`) ? { id } : undefined,
		refresh: () => { state.refreshes++; return refresh(); },
	};
	const chain = createModelChain({ label: "test", warn: (message) => { warnings.push(message); }, ...chainOptions });
	const run = (refs: string[], attempt: (id: string, signal: AbortSignal) => Promise<string> = async (id) => id, signal?: AbortSignal, timeoutMs = 1_000) =>
		chain.run({ runtime, refs, timeoutMs, signal, attempt: (candidate, candidateSignal) => attempt(candidate.model.id, candidateSignal) });
	return { run, catalog, warnings, state };
}

describe("model chain", () => {
	it("answers with a usable fallback while the refresh for a missing primary is still running", async () => {
		const test = setup(["p/ok"], { onDemand: true, refresh: () => new Promise(() => {}) });
		assert.equal(await test.run(["p/gone", "p/ok"]), "ok");
		assert.equal(await test.run(["p/gone", "p/ok"]), "ok");
		assert.equal(test.state.refreshes, 1);
		assert.deepEqual(test.warnings, ["test model p/gone is not in the model catalog; skipping it"]);
	});

	it("waits for the refresh when no model is usable, and shares it between requests", async () => {
		const test: ReturnType<typeof setup> = setup([], { refresh: async () => { test.catalog.add("p/new"); } });
		assert.deepEqual(await Promise.all([test.run(["p/new"]), test.run(["p/new"])]), ["new", "new"]);
		assert.equal(test.state.refreshes, 1);
		assert.deepEqual(test.warnings, []);
	});

	it("limits background refreshes by interval but always retries on-demand requests", async () => {
		let time = 0;
		const background = setup([], { now: () => time });
		await assert.rejects(background.run(["p/gone"]), NoModelAvailableError);
		await assert.rejects(background.run(["p/gone"]), /No configured test model is available: p\/gone/u);
		assert.equal(background.state.refreshes, 1);
		time = 10 * 60_000;
		await assert.rejects(background.run(["p/gone"]));
		assert.equal(background.state.refreshes, 2);

		const onDemand = setup([], { now: () => 0, onDemand: true });
		await assert.rejects(onDemand.run(["p/gone"]));
		await assert.rejects(onDemand.run(["p/gone"]));
		assert.equal(onDemand.state.refreshes, 2);
	});

	it("gives each model its own time limit", async () => {
		const test = setup(["p/slow", "p/ok"]);
		const signals: AbortSignal[] = [];
		const result = await test.run(["p/slow", "p/ok"], (id, signal) => {
			signals.push(signal);
			return id === "slow" ? new Promise(() => {}) : Promise.resolve(id);
		}, undefined, 20);
		assert.equal(result, "ok");
		assert.deepEqual(signals.map((signal) => signal.aborted), [true, false]);
		assert.deepEqual(test.warnings, ["test model p/slow failed: timed out after 20 ms"]);
	});

	it("treats cancellation as final, during an attempt and during a refresh", async () => {
		const attempting = new AbortController();
		const test = setup(["p/a", "p/b"]);
		const tried: string[] = [];
		await assert.rejects(test.run(["p/a", "p/b"], (id) => {
			tried.push(id);
			attempting.abort(new Error("cancelled"));
			return new Promise(() => {});
		}, attempting.signal), /cancelled/u);
		assert.deepEqual(tried, ["a"]);

		const refreshing = new AbortController();
		const waiting = setup([], { refresh: () => new Promise(() => {}) });
		const rejected = assert.rejects(waiting.run(["p/gone"], undefined, refreshing.signal), /cancelled/u);
		refreshing.abort(new Error("cancelled"));
		await rejected;
		assert.deepEqual([...test.warnings, ...waiting.warnings], []);
	});

	it("reports a failed refresh, an invalid ref and an empty configuration", async () => {
		const test = setup([], { refresh: async () => { throw new Error("offline"); } });
		await assert.rejects(test.run(["broken", "p/gone"]), NoModelAvailableError);
		assert.deepEqual(test.warnings, [
			"test model ref broken is invalid: use provider/model[:thinking]",
			"test model catalog refresh failed: offline",
			"test model p/gone is not in the model catalog; skipping it",
		]);
		await assert.rejects(test.run([" "]), /No test models are configured/u);
	});

	it("separates a thinking level from a model id that contains a colon", async () => {
		const seen: unknown[] = [];
		const chain = createModelChain({ label: "test", warn: () => {} });
		await chain.run({
			runtime: { getModel: (_provider: string, id: string) => ({ id }), refresh: async () => {} },
			refs: ["openrouter/vendor/model:free:low"],
			timeoutMs: 1_000,
			attempt: async ({ model, thinkingLevel }) => { seen.push([model.id, thinkingLevel]); },
		});
		assert.deepEqual(seen, [["vendor/model:free", "low"]]);
	});
});

describe("model text", () => {
	const request = { systemPrompt: "s", prompt: "p", maxTokens: 100, timeoutMs: 1_000 };

	it("caps tokens and uses the default reasoning when the ref names none", async () => {
		const seen: unknown[] = [];
		const runtime = {
			streamSimple: (model: { maxTokens: number }, _context: unknown, options: { reasoning?: string }) => {
				seen.push([model.maxTokens, options.reasoning]);
				return (async function* () { yield { type: "done", message: { content: [{ type: "text", text: "final" }] } }; })();
			},
		};
		const signal = new AbortController().signal;
		assert.equal(await generateModelText(runtime, { ref: "p/m", model: { maxTokens: 50 } }, { ...request, signal, defaultReasoning: "minimal" }), "final");
		await generateModelText(runtime, { ref: "p/m:high", model: { maxTokens: 0 }, thinkingLevel: "high" }, { ...request, signal, defaultReasoning: "minimal" });
		await generateModelText(runtime, { ref: "p/m:off", model: { maxTokens: 0 }, thinkingLevel: "off" }, { ...request, signal });
		assert.deepEqual(seen, [[50, "minimal"], [100, "high"], [100, undefined]]);
	});

	it("drops output that arrives after the request was aborted", async () => {
		const controller = new AbortController();
		const deltas: string[] = [];
		const runtime = {
			streamSimple: () => (async function* () {
				yield { type: "text_delta", delta: "early" };
				controller.abort(new Error("timed out"));
				yield { type: "text_delta", delta: "late" };
			})(),
		};
		await assert.rejects(generateModelText(runtime, { ref: "p/m", model: { maxTokens: 0 } }, {
			...request, signal: controller.signal, onDelta: (text) => { deltas.push(text); },
		}), /timed out/u);
		assert.deepEqual(deltas, ["early"]);
	});
});
