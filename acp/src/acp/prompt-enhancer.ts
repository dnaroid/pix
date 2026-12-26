import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import type { ModelRuntime } from "@earendil-works/pi-coding-agent";
import { parse as parseJsonc } from "jsonc-parser";
import type { Logger } from "../logging.js";
import { createHelperModels } from "./helper-models.js";
import { pixProjectConfigPath, pixUserConfigPath } from "./pix-config-paths.js";

const DEFAULT_PROMPT_ENHANCER_CONFIG = {
	modelRef: "",
	fallbackModels: [] as string[],
};
/** Limit for each model in the chain. */
const PROMPT_ENHANCER_TIMEOUT_MS = 30_000;
const PROMPT_ENHANCER_MAX_TOKENS = 4_096;

const PROMPT_ENHANCER_SYSTEM_PROMPT = `You improve prompts for a coding agent.

Rewrite the user's draft into a clearer, more actionable prompt.
Preserve the user's intent and language.
Do not solve the task.
Do not add unsupported assumptions.
Add useful constraints, acceptance criteria, and context requests when helpful.
Output only the improved prompt. No commentary, no markdown fences.`;

export interface PromptEnhancerInput {
	readonly cwd: string;
	readonly draft: string;
	readonly signal: AbortSignal;
}

export type PromptEnhancer = (input: PromptEnhancerInput) => Promise<string>;

interface CreatePromptEnhancerOptions {
	readonly logger: Logger;
	readonly createModelRuntime?: () => Promise<ModelRuntime>;
	readonly loadModelRef?: (cwd: string) => string;
}

export function createPromptEnhancer(options: CreatePromptEnhancerOptions): PromptEnhancer {
	const run = createHelperModels({
		label: "prompt enhancer",
		logger: options.logger,
		onDemand: true,
		createModelRuntime: options.createModelRuntime,
	});

	return async ({ cwd, draft, signal }) => {
		const normalizedDraft = draft.trim();
		if (normalizedDraft.length < 3) throw new Error("Type at least 3 characters to enhance");
		return run({
			refs: options.loadModelRef ? [options.loadModelRef(cwd)] : loadPromptEnhancerModelRefs(cwd),
			timeoutMs: PROMPT_ENHANCER_TIMEOUT_MS,
			signal,
			attempt: async (generate) => {
				const cleaned = cleanupEnhancedPrompt(await generate({
					systemPrompt: PROMPT_ENHANCER_SYSTEM_PROMPT,
					prompt: buildEnhancerPrompt(normalizedDraft),
					maxTokens: PROMPT_ENHANCER_MAX_TOKENS,
					defaultReasoning: "minimal",
				}));
				if (!cleaned) throw new Error("Prompt enhancer returned an empty prompt");
				return cleaned;
			},
		});
	};
}

export function loadPromptEnhancerModelRef(cwd: string, homeDir = homedir()): string {
	return loadPromptEnhancerModelRefs(cwd, homeDir)[0] ?? DEFAULT_PROMPT_ENHANCER_CONFIG.modelRef;
}

export function loadPromptEnhancerModelRefs(cwd: string, homeDir = homedir()): string[] {
	const globalPath = pixUserConfigPath(homeDir);
	const projectPath = pixProjectConfigPath(cwd);
	const globalConfig = { ...DEFAULT_PROMPT_ENHANCER_CONFIG, ...readPromptEnhancerConfig(globalPath) };
	const resolved = { ...globalConfig, ...readPromptEnhancerConfig(projectPath) };
	return configuredModelRefs(resolved.modelRef, resolved.fallbackModels);
}

function readPromptEnhancerConfig(path: string): { modelRef?: string; fallbackModels?: string[] } | undefined {
	if (!existsSync(path)) return undefined;
	try {
		const parsed = parseJsonc(readFileSync(path, "utf8")) as unknown;
		if (!isRecord(parsed) || !isRecord(parsed.promptEnhancer)) return undefined;
		const value = parsed.promptEnhancer.modelRef ?? parsed.promptEnhancer.model;
		const modelRef = typeof value === "string" && value.trim() ? value.trim() : undefined;
		const fallbackModels = modelFallbackList(parsed.promptEnhancer.fallbackModels);
		return {
			...(modelRef ? { modelRef } : {}),
			...(Object.prototype.hasOwnProperty.call(parsed.promptEnhancer, "fallbackModels") ? { fallbackModels } : {}),
		};
	} catch {
		return undefined;
	}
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

function buildEnhancerPrompt(draft: string): string {
	return [
		"Rewrite this draft prompt. Output only the improved prompt.",
		"<draft>",
		draft,
		"</draft>",
	].join("\n");
}

function cleanupEnhancedPrompt(value: string): string {
	let text = value.replace(/\r\n/gu, "\n").trim();
	const fenced = /^```[^\n`]*\n([\s\S]*?)\n```$/u.exec(text);
	if (fenced) text = fenced[1]!.trim();
	return text;
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}
