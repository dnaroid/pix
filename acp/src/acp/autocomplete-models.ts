/** Model lookup for autocomplete: one shared runtime and rate-limited catalog refreshes. */

import { ModelRuntime } from "@earendil-works/pi-coding-agent";
import type { Logger } from "../logging.js";
import { failureMessage, raceWithSignal } from "./autocomplete-signal.js";

const REFRESH_INTERVAL_MS = 10 * 60_000;
const REFRESH_TIMEOUT_MS = 10_000;
const THINKING_LEVELS = ["off", "minimal", "low", "medium", "high", "xhigh", "max"] as const;
type ThinkingLevel = (typeof THINKING_LEVELS)[number];
type RuntimeModel = NonNullable<ReturnType<ModelRuntime["getModel"]>>;

export interface AutocompleteCandidate {
	readonly ref: string;
	readonly model: RuntimeModel;
	readonly thinkingLevel?: ThinkingLevel;
}

export interface AutocompleteModels {
	/** Configured models present in the catalog, in order. */
	resolve(refs: readonly string[], signal: AbortSignal): Promise<{ runtime: ModelRuntime; candidates: AutocompleteCandidate[] }>;
	reportFailure(ref: string, error: unknown): void;
	reportSuccess(ref: string): void;
}

export function createAutocompleteModels(
	logger: Logger,
	createModelRuntime: () => Promise<ModelRuntime> = () => ModelRuntime.create(),
	now: () => number = Date.now,
): AutocompleteModels {
	let runtimePromise: Promise<ModelRuntime> | undefined;
	let refreshing: Promise<void> | undefined;
	let lastRefreshAt = Number.NEGATIVE_INFINITY;
	// Requests run at every typing pause: report each problem once until it clears.
	const reported = new Set<string>();

	async function getRuntime(): Promise<ModelRuntime> {
		runtimePromise ??= createModelRuntime();
		try {
			return await runtimePromise;
		} catch (error) {
			runtimePromise = undefined;
			throw error;
		}
	}

	function warnOnce(key: string, message: string): void {
		if (reported.has(key)) return;
		reported.add(key);
		logger.warn(message);
	}

	function lookUp(runtime: ModelRuntime, refs: readonly string[]): { candidates: AutocompleteCandidate[]; missing: string[] } {
		const candidates: AutocompleteCandidate[] = [];
		const missing: string[] = [];
		for (const ref of refs) {
			let parsed: ReturnType<typeof parseModelRef>;
			try {
				parsed = parseModelRef(ref);
			} catch (error) {
				warnOnce(`invalid:${ref}`, `autocomplete model ref ${ref} is invalid: ${failureMessage(error)}`);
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

	function refreshIfDue(runtime: ModelRuntime): void {
		if (refreshing || now() - lastRefreshAt < REFRESH_INTERVAL_MS) return;
		lastRefreshAt = now();
		refreshing = Promise.resolve()
			.then(() => runtime.refresh({ signal: AbortSignal.timeout(REFRESH_TIMEOUT_MS) }))
			.then(() => undefined, (error: unknown) => {
				logger.warn(`autocomplete model catalog refresh failed: ${failureMessage(error)}`);
			})
			.finally(() => { refreshing = undefined; });
	}

	return {
		async resolve(refs, signal) {
			const runtime = await raceWithSignal(getRuntime(), signal);
			let found = lookUp(runtime, refs);
			if (found.missing.length > 0) refreshIfDue(runtime);
			// A usable fallback answers now; only a chain with no usable model waits for the refresh.
			if (found.candidates.length === 0 && refreshing) {
				await raceWithSignal(refreshing, signal);
				found = lookUp(runtime, refs);
			}
			for (const ref of found.missing) {
				warnOnce(`missing:${ref}`, `autocomplete model ${ref} is not in the model catalog; skipping it`);
			}
			return { runtime, candidates: found.candidates };
		},
		reportFailure: (ref, error) => warnOnce(`failed:${ref}`, `autocomplete model ${ref} failed: ${failureMessage(error)}`),
		reportSuccess: (ref) => { reported.delete(`failed:${ref}`); },
	};
}

function parseModelRef(value: string): { provider: string; modelId: string; thinkingLevel?: ThinkingLevel } {
	const [modelPart, thinkingPart] = value.trim().split(":", 2);
	const slashIndex = modelPart?.indexOf("/") ?? -1;
	if (!modelPart || slashIndex <= 0 || slashIndex === modelPart.length - 1) {
		throw new Error("Autocomplete model must use provider/model format");
	}
	const thinkingLevel = THINKING_LEVELS.find((level) => level === thinkingPart);
	if (thinkingPart && !thinkingLevel) throw new Error(`Unknown autocomplete thinking level: ${thinkingPart}`);
	return {
		provider: modelPart.slice(0, slashIndex),
		modelId: modelPart.slice(slashIndex + 1),
		...(thinkingLevel ? { thinkingLevel } : {}),
	};
}
