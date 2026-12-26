import { existsSync, readFileSync } from "node:fs";
import { RequestError } from "@agentclientprotocol/sdk";
import type { ModelRuntime } from "@earendil-works/pi-coding-agent";
import { parse as parseJsonc } from "jsonc-parser";
import type { Logger } from "../logging.js";
import type { PiAgentMessage } from "../pi/pi-rpc-client.js";
import {
	AUTOCOMPLETE_SYSTEM_PROMPT,
	EMPTY_AUTOCOMPLETE_CONVERSATION,
	autocompleteConversation,
	buildAutocompletePrompt,
	type AutocompleteConversation,
} from "./autocomplete-context.js";
import { createAutocompleteGitReader, type AutocompleteGitReader } from "./autocomplete-git.js";
import { createAutocompleteModels, type AutocompleteCandidate } from "./autocomplete-models.js";
import { failureMessage, withDeadline } from "./autocomplete-signal.js";
import { autocompleteSuggestion } from "./autocomplete-suggestion.js";
import { pixProjectConfigPath, pixUserConfigPath } from "./pix-config-paths.js";

const ERROR_INVALID_PARAMS = -32602;
const NEXT_MESSAGE_MIN_HISTORY = 6;
/** A typed draft is still useful without history, so it does not wait long for a slow read. */
const TYPED_DRAFT_HISTORY_WAIT_MS = 1_000;
const DEFAULT_AUTOCOMPLETE_CONFIG: AutocompleteConfig = {
	modelRef: "",
	fallbackModels: [],
	debounceMs: 350,
	timeoutMs: 3_000,
	maxTokens: 48,
	maxPromptTokens: 4_000,
	includeRecentMessages: 6,
};

export interface AutocompleteRequest {
	readonly sessionId: string;
	readonly draft: string;
}

export interface AutocompleteResponse {
	readonly completion: string;
}

export interface AutocompleteSettingsRequest {
	readonly sessionId: string;
}

export interface AutocompleteSettingsResponse {
	readonly enabled: boolean;
	readonly debounceMs: number;
}

export interface AutocompleteConfig {
	readonly modelRef: string;
	readonly fallbackModels: readonly string[];
	readonly debounceMs: number;
	readonly timeoutMs: number;
	readonly maxTokens: number;
	readonly maxPromptTokens: number;
	readonly includeRecentMessages: number;
}

export interface AutocompleteCompleterInput {
	readonly cwd: string;
	readonly draft: string;
	readonly signal: AbortSignal;
	readonly getMessages: () => Promise<readonly PiAgentMessage[]>;
	/** Lets repeated requests reuse the digest while `owner` keeps the same history revision. */
	readonly history?: { readonly owner: object; readonly revision: number };
}

export type AutocompleteCompleter = (input: AutocompleteCompleterInput) => Promise<string>;

interface CreateAutocompleteCompleterOptions {
	readonly logger: Logger;
	readonly loadConfig?: (cwd: string) => AutocompleteConfig;
	readonly createModelRuntime?: () => Promise<ModelRuntime>;
	readonly readGitState?: AutocompleteGitReader;
}

export function parseAutocompleteRequest(value: unknown): AutocompleteRequest {
	if (!isRecord(value) || typeof value.sessionId !== "string" || typeof value.draft !== "string") {
		throw new RequestError(ERROR_INVALID_PARAMS, "pix/autocomplete requires string sessionId and draft fields");
	}
	return { sessionId: value.sessionId, draft: value.draft };
}

export function parseAutocompleteSettingsRequest(value: unknown): AutocompleteSettingsRequest {
	if (!isRecord(value) || typeof value.sessionId !== "string") {
		throw new RequestError(ERROR_INVALID_PARAMS, "pix/autocomplete/config requires a string sessionId field");
	}
	return { sessionId: value.sessionId };
}

export function autocompleteSettings(config: AutocompleteConfig): AutocompleteSettingsResponse {
	return { enabled: config.modelRef.trim().length > 0, debounceMs: config.debounceMs };
}

export function createAutocompleteCompleter(options: CreateAutocompleteCompleterOptions): AutocompleteCompleter {
	const { logger } = options;
	const loadConfig = options.loadConfig ?? loadAutocompleteConfig;
	const readGitState = options.readGitState ?? createAutocompleteGitReader();
	const readConversation = createConversationReader();
	const models = createAutocompleteModels(logger, options.createModelRuntime);

	return async (input) => {
		const { cwd, draft, signal } = input;
		const config = loadConfig(cwd);
		if (!isEligibleDraft(draft) || !config.modelRef.trim()) return "";

		// Next-message prediction needs context even when typed-prefix completion does not.
		const isNextMessage = draft.length === 0;
		const maxTurns = isNextMessage
			? Math.max(config.includeRecentMessages, NEXT_MESSAGE_MIN_HISTORY)
			: config.includeRecentMessages;
		const historyWaitMs = isNextMessage ? config.timeoutMs : Math.min(config.timeoutMs, TYPED_DRAFT_HISTORY_WAIT_MS);
		const [conversation, git] = await Promise.all([
			withDeadline(signal, historyWaitMs, () => readConversation(input, maxTurns)).catch((error: unknown) => {
				if (signal.aborted) throw error;
				logger.warn(`autocomplete history unavailable: ${failureMessage(error)}`);
				return EMPTY_AUTOCOMPLETE_CONVERSATION;
			}),
			readGitState(cwd),
		]);
		const prompt = buildAutocompletePrompt({ cwd, draft, conversation, git, maxPromptTokens: config.maxPromptTokens });
		if (!prompt) return "";

		const { runtime, candidates } = await models.resolve(configuredModelRefs(config.modelRef, config.fallbackModels), signal);
		let lastError: unknown = new Error("No configured autocomplete model is available");
		for (const candidate of candidates) {
			signal.throwIfAborted();
			try {
				const output = await withDeadline(signal, config.timeoutMs, (candidateSignal) =>
					generate(runtime, candidate, prompt, config, candidateSignal));
				models.reportSuccess(candidate.ref);
				return autocompleteSuggestion(output, draft, config.maxTokens);
			} catch (error) {
				if (signal.aborted) throw signal.reason ?? error;
				models.reportFailure(candidate.ref, error);
				lastError = error;
			}
		}
		throw lastError;
	};
}

async function generate(
	runtime: ModelRuntime,
	{ model, thinkingLevel }: AutocompleteCandidate,
	prompt: string,
	config: AutocompleteConfig,
	signal: AbortSignal,
): Promise<string> {
	const maxTokens = model.maxTokens > 0 ? Math.min(model.maxTokens, config.maxTokens) : config.maxTokens;
	const stream = runtime.streamSimple(
		{ ...model, maxTokens },
		{
			systemPrompt: AUTOCOMPLETE_SYSTEM_PROMPT,
			messages: [{ role: "user", content: prompt, timestamp: Date.now() }],
		},
		{
			signal,
			...(thinkingLevel && thinkingLevel !== "off" ? { reasoning: thinkingLevel } : {}),
			cacheRetention: "none",
			maxRetryDelayMs: 0,
			maxRetries: 0,
			maxTokens,
			timeoutMs: config.timeoutMs,
		},
	);
	let output = "";
	for await (const event of stream) {
		if (event.type === "text_delta") output += event.delta;
		else if (event.type === "done" && !output) output = extractAssistantText(event.message);
		else if (event.type === "error") throw new Error(event.error.errorMessage ?? event.reason);
	}
	return output;
}

type ConversationReader = (input: AutocompleteCompleterInput, maxTurns: number) => Promise<AutocompleteConversation>;

/**
 * Reading history copies the whole session over RPC, so its digest is kept per
 * owner until the revision changes. A read outlives the request that started it:
 * the next typing pause reuses it.
 */
function createConversationReader(): ConversationReader {
	const cache = new WeakMap<object, { revision: number; maxTurns: number; conversation: Promise<AutocompleteConversation> }>();
	return async ({ getMessages, history }, maxTurns) => {
		if (maxTurns === 0) return EMPTY_AUTOCOMPLETE_CONVERSATION;
		const cached = history && cache.get(history.owner);
		if (cached && cached.revision === history.revision && cached.maxTurns === maxTurns) return cached.conversation;

		const conversation = getMessages().then((messages) => autocompleteConversation(messages, maxTurns));
		if (history) {
			const entry = { revision: history.revision, maxTurns, conversation };
			cache.set(history.owner, entry);
			void conversation.catch(() => {
				if (cache.get(history.owner) === entry) cache.delete(history.owner);
			});
		}
		return conversation;
	};
}

export function loadAutocompleteConfig(cwd: string): AutocompleteConfig {
	const globalPath = pixUserConfigPath();
	const projectPath = pixProjectConfigPath(cwd);
	const globalConfig = readAutocompleteConfig(globalPath, DEFAULT_AUTOCOMPLETE_CONFIG);
	return readAutocompleteConfig(projectPath, globalConfig);
}

function readAutocompleteConfig(path: string, fallback: AutocompleteConfig): AutocompleteConfig {
	if (!existsSync(path)) return fallback;
	try {
		const raw = parseJsonc(readFileSync(path, "utf8")) as unknown;
		return autocompleteConfigFromParsed(raw, fallback);
	} catch {
		return fallback;
	}
}

export function autocompleteConfigFromParsed(raw: unknown, fallback: AutocompleteConfig): AutocompleteConfig {
	if (!isRecord(raw)) return fallback;
	const autocomplete = raw.autocomplete ?? raw.autoComplete;
	if (typeof autocomplete === "string") {
		return { ...DEFAULT_AUTOCOMPLETE_CONFIG, fallbackModels: [], modelRef: autocomplete.trim() };
	}
	if (!isRecord(autocomplete)) return fallback;
	const modelRef = typeof autocomplete.modelRef === "string"
		? autocomplete.modelRef.trim()
		: typeof autocomplete.model === "string"
			? autocomplete.model.trim()
			: DEFAULT_AUTOCOMPLETE_CONFIG.modelRef;
	return {
		modelRef,
		fallbackModels: modelFallbackList(autocomplete.fallbackModels),
		debounceMs: numberInRange(autocomplete.debounceMs, DEFAULT_AUTOCOMPLETE_CONFIG.debounceMs, 100, 2_000),
		timeoutMs: numberInRange(autocomplete.timeoutMs, DEFAULT_AUTOCOMPLETE_CONFIG.timeoutMs, 250, 10_000),
		maxTokens: numberInRange(autocomplete.maxTokens, DEFAULT_AUTOCOMPLETE_CONFIG.maxTokens, 8, 256),
		maxPromptTokens: numberInRange(
			autocomplete.maxPromptTokens,
			DEFAULT_AUTOCOMPLETE_CONFIG.maxPromptTokens,
			256,
			16_000,
		),
		includeRecentMessages: numberInRange(
			autocomplete.includeRecentMessages ?? autocomplete.recentMessages,
			DEFAULT_AUTOCOMPLETE_CONFIG.includeRecentMessages,
			0,
			20,
		),
	};
}

function configuredModelRefs(primary: string, fallbacks: readonly string[] | undefined): string[] {
	return [...new Set([primary, ...(fallbacks ?? [])].map((ref) => ref.trim()).filter(Boolean))];
}

function modelFallbackList(value: unknown): string[] {
	if (!Array.isArray(value)) return [];
	return [...new Set(value
		.filter((entry): entry is string => typeof entry === "string")
		.map((entry) => entry.trim())
		.filter(Boolean))];
}

function extractAssistantText(message: unknown): string {
	if (!isRecord(message) || !Array.isArray(message.content)) return "";
	return message.content
		.filter((part): part is Record<string, unknown> => isRecord(part))
		.filter((part) => part.type === "text" && typeof part.text === "string")
		.map((part) => String(part.text))
		.join("");
}

function isEligibleDraft(draft: string): boolean {
	return (draft.length === 0 || draft.trim().length >= 3) && !draft.startsWith("/") && !draft.startsWith("!");
}

function numberInRange(value: unknown, fallback: number, min: number, max: number): number {
	if (typeof value !== "number" || !Number.isFinite(value)) return fallback;
	return Math.min(max, Math.max(min, Math.round(value)));
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}
