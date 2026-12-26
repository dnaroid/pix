import type { ModelRuntime } from "@earendil-works/pi-coding-agent";
import type { Logger } from "../logging.js";
import { createHelperModels } from "./helper-models.js";

/** Streamed output: `reset` discards text from a failed fallback candidate. */
export type AssistDelta = { readonly text: string } | { readonly reset: true };

export interface AssistModelRequest {
	readonly modelRefs: readonly string[];
	readonly systemPrompt: string;
	readonly prompt: string;
	readonly maxTokens: number;
	/** Limit for each model in the chain. */
	readonly timeoutMs: number;
	readonly signal: AbortSignal;
	readonly onDelta?: (delta: AssistDelta) => Promise<void> | void;
}

/** Runs one prompt over an ordered model chain; cancellation is terminal and never advances the chain. */
export type AssistModelRunner = (request: AssistModelRequest) => Promise<string>;

export function createAssistModelRunner(logger: Logger, createModelRuntime?: () => Promise<ModelRuntime>): AssistModelRunner {
	const run = createHelperModels({ label: "assistant", logger, onDemand: true, createModelRuntime });

	return async ({ modelRefs, systemPrompt, prompt, maxTokens, timeoutMs, signal, onDelta }) => {
		let streamed = false;
		return run({
			refs: modelRefs,
			timeoutMs,
			signal,
			attempt: async (generate) => {
				if (streamed) { await onDelta?.({ reset: true }); streamed = false; }
				// Like autocomplete: no reasoning unless the ref carries an explicit suffix.
				const output = await generate({
					systemPrompt,
					prompt,
					maxTokens,
					onDelta: onDelta && ((text) => { streamed = true; return onDelta({ text }); }),
				});
				const cleaned = output.replace(/\r\n/gu, "\n").trim();
				if (!cleaned) throw new Error("Assistant returned an empty answer");
				return cleaned;
			},
		});
	};
}
