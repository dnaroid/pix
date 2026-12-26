/**
 * Ordered model fallback for short helper requests, shared by the TUI and the ACP adapter.
 *
 * Types are structural: the adapter has its own SDK install, whose `ModelRuntime`
 * class is not assignable to the root one.
 */

import { raceWithSignal, withDeadline } from "../deadline.js";
import type { ThinkingLevel } from "../types.js";
import { parseScopedModelRef } from "./model-ref.js";

const CATALOG_REFRESH_INTERVAL_MS = 10 * 60_000;
const CATALOG_REFRESH_TIMEOUT_MS = 10_000;

export interface ModelCatalog<TModel> {
	getModel(provider: string, modelId: string): TModel | undefined;
	refresh(options: { signal: AbortSignal }): Promise<unknown>;
}

export interface ModelCandidate<TModel> {
	readonly ref: string;
	readonly model: TModel;
	readonly thinkingLevel?: ThinkingLevel;
}

export interface ModelChainRequest<TModel, TResult> {
	readonly runtime: ModelCatalog<TModel>;
	/** Model refs in order of preference; blanks and duplicates are ignored. */
	readonly refs: readonly string[];
	/** Limit for each model, not for the whole chain. */
	readonly timeoutMs: number;
	/** Cancellation is terminal: it never advances the chain. */
	readonly signal?: AbortSignal | undefined;
	readonly attempt: (candidate: ModelCandidate<TModel>, signal: AbortSignal) => Promise<TResult>;
}

export interface ModelChain {
	run<TModel, TResult>(request: ModelChainRequest<TModel, TResult>): Promise<TResult>;
}

export interface ModelChainOptions {
	/** Names the feature in warnings and errors. */
	readonly label: string;
	readonly warn: (message: string) => void;
	/**
	 * For actions the user starts: with no usable model, refresh the catalog again even
	 * inside the refresh interval, so a provider connected a moment ago is found.
	 */
	readonly onDemand?: boolean;
	readonly now?: () => number;
}

export class NoModelAvailableError extends Error {
	constructor(label: string, readonly refs: readonly string[]) {
		super(`No configured ${label} model is available: ${refs.join(", ")}`);
		this.name = "NoModelAvailableError";
	}
}

export function createModelChain({ label, warn, onDemand = false, now = Date.now }: ModelChainOptions): ModelChain {
	const refreshes = new WeakMap<object, { startedAt: number; running: Promise<void> | undefined }>();
	// Autocomplete runs at every typing pause: report each problem once until it clears.
	const reported = new Set<string>();

	function warnOnce(key: string, message: string): void {
		if (reported.has(key)) return;
		reported.add(key);
		warn(message);
	}

	function lookUp<TModel>(runtime: ModelCatalog<TModel>, refs: readonly string[]): { candidates: ModelCandidate<TModel>[]; missing: string[] } {
		const candidates: ModelCandidate<TModel>[] = [];
		const missing: string[] = [];
		for (const ref of refs) {
			const parsed = parseScopedModelRef(ref);
			if (!parsed) {
				warnOnce(`invalid:${ref}`, `${label} model ref ${ref} is invalid: use provider/model[:thinking]`);
				continue;
			}
			const model = runtime.getModel(parsed.provider, parsed.modelId);
			if (!model) {
				missing.push(ref);
				continue;
			}
			reported.delete(`missing:${ref}`);
			candidates.push({ ref, model, ...(parsed.thinkingLevel ? { thinkingLevel: parsed.thinkingLevel } : {}) });
		}
		return { candidates, missing };
	}

	/** Joins a running refresh or starts one when due; resolves even if the refresh fails. */
	function refreshCatalog(runtime: ModelCatalog<unknown>, force: boolean): Promise<void> | undefined {
		const last = refreshes.get(runtime);
		if (last?.running) return last.running;
		if (last && !force && now() - last.startedAt < CATALOG_REFRESH_INTERVAL_MS) return undefined;

		const timeout = AbortSignal.timeout(CATALOG_REFRESH_TIMEOUT_MS);
		const state: { startedAt: number; running: Promise<void> | undefined } = { startedAt: now(), running: undefined };
		refreshes.set(runtime, state);
		state.running = Promise.resolve()
			.then(() => raceWithSignal(runtime.refresh({ signal: timeout }), timeout))
			.then(() => undefined, (error: unknown) => { warn(`${label} model catalog refresh failed: ${failureMessage(error)}`); })
			.finally(() => { state.running = undefined; });
		return state.running;
	}

	async function resolveCandidates<TModel>(runtime: ModelCatalog<TModel>, refs: readonly string[], signal: AbortSignal): Promise<ModelCandidate<TModel>[]> {
		let found = lookUp(runtime, refs);
		if (found.missing.length > 0) {
			const unusable = found.candidates.length === 0;
			const refreshing = refreshCatalog(runtime, unusable && onDemand);
			// A usable fallback answers now; only a chain with no usable model waits for the refresh.
			if (unusable && refreshing) {
				await raceWithSignal(refreshing, signal);
				found = lookUp(runtime, refs);
			}
		}
		for (const ref of found.missing) {
			warnOnce(`missing:${ref}`, `${label} model ${ref} is not in the model catalog; skipping it`);
		}
		return found.candidates;
	}

	return {
		async run({ runtime, refs: configured, timeoutMs, signal = new AbortController().signal, attempt }) {
			const refs = [...new Set(configured.map((ref) => ref.trim()).filter(Boolean))];
			if (refs.length === 0) throw new Error(`No ${label} models are configured`);

			signal.throwIfAborted();
			const candidates = await resolveCandidates(runtime, refs, signal);
			let lastError: unknown = new NoModelAvailableError(label, refs);
			for (const candidate of candidates) {
				signal.throwIfAborted();
				try {
					const result = await withDeadline(signal, timeoutMs, (candidateSignal) => attempt(candidate, candidateSignal));
					reported.delete(`failed:${candidate.ref}`);
					return result;
				} catch (error) {
					if (signal.aborted) throw signal.reason;
					warnOnce(`failed:${candidate.ref}`, `${label} model ${candidate.ref} failed: ${failureMessage(error)}`);
					lastError = error;
				}
			}
			throw lastError;
		},
	};
}

/** One log line: stacks of expected timeouts and provider errors are noise. */
export function failureMessage(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}
