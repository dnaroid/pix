/** One uncached, single-attempt text request to a model-chain candidate. */

import { isRecord } from "../guards.js";
import type { ThinkingLevel } from "../types.js";
import type { ModelCandidate } from "./model-chain.js";

type Reasoning = Exclude<ThinkingLevel, "off">;

interface TextStreamEvent {
	readonly type: string;
	readonly delta?: string;
	readonly message?: unknown;
	readonly reason?: string;
	readonly error?: { readonly errorMessage?: string | undefined };
}

export interface TextModelRuntime<TModel> {
	streamSimple(
		model: TModel,
		context: { systemPrompt: string; messages: Array<{ role: "user"; content: string; timestamp: number }> },
		options: {
			signal: AbortSignal;
			reasoning?: Reasoning;
			cacheRetention: "none";
			maxRetryDelayMs: number;
			maxRetries: number;
			maxTokens: number;
			timeoutMs: number;
		},
	): AsyncIterable<TextStreamEvent>;
}

export interface ModelTextRequest {
	readonly systemPrompt: string;
	readonly prompt: string;
	readonly maxTokens: number;
	readonly timeoutMs: number;
	readonly signal: AbortSignal;
	/** Used when the model ref names no level or `off`; omitted means no reasoning. */
	readonly defaultReasoning?: Reasoning;
	readonly onDelta?: ((text: string) => Promise<void> | void) | undefined;
}

export async function generateModelText<TModel extends { maxTokens: number }>(
	runtime: TextModelRuntime<TModel>,
	{ model, thinkingLevel }: ModelCandidate<TModel>,
	request: ModelTextRequest,
): Promise<string> {
	const { signal, timeoutMs, onDelta } = request;
	const maxTokens = model.maxTokens > 0 ? Math.min(model.maxTokens, request.maxTokens) : request.maxTokens;
	const reasoning = thinkingLevel && thinkingLevel !== "off" ? thinkingLevel : request.defaultReasoning;
	const stream = runtime.streamSimple(
		{ ...model, maxTokens },
		{ systemPrompt: request.systemPrompt, messages: [{ role: "user", content: request.prompt, timestamp: Date.now() }] },
		{
			signal,
			...(reasoning ? { reasoning } : {}),
			cacheRetention: "none",
			maxRetryDelayMs: 0,
			maxRetries: 0,
			maxTokens,
			timeoutMs,
		},
	);
	let output = "";
	for await (const event of stream) {
		// A provider that ignores its signal must not stream into the next model's answer.
		signal.throwIfAborted();
		if (event.type === "text_delta" && event.delta) {
			output += event.delta;
			await onDelta?.(event.delta);
		} else if (event.type === "done" && !output) output = assistantText(event.message);
		else if (event.type === "error") throw new Error(event.error?.errorMessage ?? event.reason ?? "model stream failed");
	}
	return output;
}

function assistantText(message: unknown): string {
	if (!isRecord(message)) return "";
	if (typeof message.content === "string") return message.content;
	if (!Array.isArray(message.content)) return "";
	return message.content
		.flatMap((part: unknown) => isRecord(part) && part.type === "text" && typeof part.text === "string" ? [part.text] : [])
		.join("");
}
