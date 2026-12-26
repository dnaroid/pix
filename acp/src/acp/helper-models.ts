/** Model access for one-shot Desktop helpers: a lazily created runtime plus the shared fallback chain. */

import { ModelRuntime } from "@earendil-works/pi-coding-agent";
import { raceWithSignal } from "../../../dist/app/deadline.js";
import { createModelChain, type ModelCandidate } from "../../../dist/app/model/model-chain.js";
import { generateModelText, type ModelTextRequest } from "../../../dist/app/model/model-text.js";
import type { Logger } from "../logging.js";

const RUNTIME_CREATE_TIMEOUT_MS = 30_000;

type RuntimeModel = NonNullable<ReturnType<ModelRuntime["getModel"]>>;
type TextRequest = Omit<ModelTextRequest, "signal" | "timeoutMs">;

export interface HelperModelRequest {
	readonly refs: readonly string[];
	/** Limit for each model, not for the whole chain. */
	readonly timeoutMs: number;
	readonly signal: AbortSignal;
	/** Generates text with one candidate; throwing moves on to the next model. */
	readonly attempt: (generate: (request: TextRequest) => Promise<string>) => Promise<string>;
}

export type HelperModels = (request: HelperModelRequest) => Promise<string>;

export interface HelperModelsOptions {
	/** Names the feature in warnings and errors. */
	readonly label: string;
	readonly logger: Logger;
	/** The user starts the request; see `ModelChainOptions.onDemand`. */
	readonly onDemand?: boolean;
	readonly createModelRuntime?: (() => Promise<ModelRuntime>) | undefined;
}

export function createHelperModels(options: HelperModelsOptions): HelperModels {
	const { label, logger, onDemand = false, createModelRuntime = () => ModelRuntime.create() } = options;
	const chain = createModelChain({ label, onDemand, warn: (message) => logger.warn(message) });
	let runtimePromise: Promise<ModelRuntime> | undefined;

	/** Creation outlives a cancelled request; a failed or stuck one is retried by the next request. */
	function getRuntime(): Promise<ModelRuntime> {
		if (runtimePromise) return runtimePromise;
		const created = raceWithSignal(createModelRuntime(), AbortSignal.timeout(RUNTIME_CREATE_TIMEOUT_MS));
		runtimePromise = created;
		void created.catch(() => { if (runtimePromise === created) runtimePromise = undefined; });
		return created;
	}

	return async ({ refs, timeoutMs, signal, attempt }) => {
		const runtime = await raceWithSignal(getRuntime(), signal);
		return chain.run({
			runtime,
			refs,
			timeoutMs,
			signal,
			attempt: (candidate: ModelCandidate<RuntimeModel>, candidateSignal) =>
				attempt((request) => generateModelText(runtime, candidate, { ...request, timeoutMs, signal: candidateSignal })),
		});
	};
}
