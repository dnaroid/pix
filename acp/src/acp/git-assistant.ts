import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import type { ModelRuntime } from "@earendil-works/pi-coding-agent";
import { parse as parseJsonc } from "jsonc-parser";
import type { Logger } from "../logging.js";
import { createHelperModels } from "./helper-models.js";
import { pixProjectConfigPath, pixUserConfigPath } from "./pix-config-paths.js";

/** Limits for each model in the chain. */
const GIT_REVIEW_TIMEOUT_MS = 120_000;
const GIT_COMMIT_MESSAGE_TIMEOUT_MS = 45_000;
const GIT_REVIEW_MAX_TOKENS = 4_096;
const GIT_COMMIT_MESSAGE_MAX_TOKENS = 768;
const DEFAULT_GIT_REVIEW_MODEL = "";
const DEFAULT_GIT_COMMIT_MESSAGE_MODEL = "";

type GitAssistantModelConfig = {
	modelRef: string;
	fallbackModels: string[];
};

const REVIEW_SYSTEM_PROMPT = `You review Git diffs as a senior software engineer.

Focus on correctness, regressions, edge cases, security, data loss, concurrency, and missing tests.
Report concrete findings in descending severity and include file/line context when the diff provides it.
Do not invent problems or request unrelated refactors.
Do not flag a deletion merely because code or functionality was removed. Report a deletion only when the diff gives concrete evidence of a surviving broken reference, violated contract, unintended data loss/security impact, or another specific regression.
If there are no significant findings, say that clearly and briefly.
Return concise Markdown suitable for a code-review panel.`;

const COMMIT_MESSAGE_SYSTEM_PROMPT = `You write Git commit messages from staged diffs.

Write an imperative subject line no longer than 72 characters.
Add a short body only when it materially improves understanding.
Describe what changed and why, not implementation trivia.
Output only the final commit message. Do not use Markdown fences or commentary.`;

export type GitAssistantKind = "review" | "commit-message";

export interface GitAssistantInput {
	readonly cwd: string;
	readonly kind: GitAssistantKind;
	readonly diff: string;
	readonly signal: AbortSignal;
}

export type GitAssistant = (input: GitAssistantInput) => Promise<string>;

interface CreateGitAssistantOptions {
	readonly logger: Logger;
	readonly createModelRuntime?: () => Promise<ModelRuntime>;
	readonly loadModelRef?: (cwd: string, kind: GitAssistantKind) => string;
	readonly timeoutMs?: number;
}

export function createGitAssistant(options: CreateGitAssistantOptions): GitAssistant {
	const run = createHelperModels({
		label: "Git assistant",
		logger: options.logger,
		onDemand: true,
		createModelRuntime: options.createModelRuntime,
	});

	return async ({ cwd, kind, diff, signal }) => {
		const normalizedDiff = diff.trim();
		if (!normalizedDiff) throw new Error("Git diff is empty");
		const isReview = kind === "review";
		return run({
			refs: options.loadModelRef ? [options.loadModelRef(cwd, kind)] : loadGitAssistantModelRefs(cwd, kind),
			timeoutMs: options.timeoutMs ?? (isReview ? GIT_REVIEW_TIMEOUT_MS : GIT_COMMIT_MESSAGE_TIMEOUT_MS),
			signal,
			attempt: async (generate) => {
				const cleaned = cleanupOutput(await generate({
					systemPrompt: isReview ? REVIEW_SYSTEM_PROMPT : COMMIT_MESSAGE_SYSTEM_PROMPT,
					prompt: [
						isReview ? "Review this diff." : "Write a commit message for this staged diff.",
						"<git-diff>",
						normalizedDiff,
						"</git-diff>",
					].join("\n"),
					maxTokens: isReview ? GIT_REVIEW_MAX_TOKENS : GIT_COMMIT_MESSAGE_MAX_TOKENS,
					defaultReasoning: "minimal",
				}));
				if (!cleaned) throw new Error("Git assistant returned an empty response");
				return cleaned;
			},
		});
	};
}

export function loadGitAssistantModelRef(
	cwd: string,
	kind: GitAssistantKind,
	homeDir = homedir(),
): string {
	return loadGitAssistantModelRefs(cwd, kind, homeDir)[0]
		?? (kind === "review" ? DEFAULT_GIT_REVIEW_MODEL : DEFAULT_GIT_COMMIT_MESSAGE_MODEL);
}

export function loadGitAssistantModelRefs(
	cwd: string,
	kind: GitAssistantKind,
	homeDir = homedir(),
): string[] {
	const globalPath = pixUserConfigPath(homeDir);
	const projectPath = pixProjectConfigPath(cwd);
	const defaults: GitAssistantModelConfig = {
		modelRef: kind === "review" ? DEFAULT_GIT_REVIEW_MODEL : DEFAULT_GIT_COMMIT_MESSAGE_MODEL,
		fallbackModels: [],
	};
	const globalConfig = { ...defaults, ...readGitAssistantModelConfig(globalPath, kind) };
	const resolved = { ...globalConfig, ...readGitAssistantModelConfig(projectPath, kind) };
	return [...new Set([resolved.modelRef, ...resolved.fallbackModels].map((ref) => ref.trim()).filter(Boolean))];
}

function readGitAssistantModelConfig(path: string, kind: GitAssistantKind): Partial<GitAssistantModelConfig> | undefined {
	if (!existsSync(path)) return undefined;
	try {
		const parsed = parseJsonc(readFileSync(path, "utf8")) as unknown;
		if (!isRecord(parsed) || !isRecord(parsed.desktop) || !isRecord(parsed.desktop.git)) return undefined;
		const value = kind === "review"
			? parsed.desktop.git.reviewModelRef
			: parsed.desktop.git.commitMessageModelRef;
		const fallbackValue = kind === "review"
			? parsed.desktop.git.reviewFallbackModels
			: parsed.desktop.git.commitMessageFallbackModels;
		const modelRef = typeof value === "string" && value.trim() ? value.trim() : undefined;
		const hasFallbackModels = Object.prototype.hasOwnProperty.call(
			parsed.desktop.git,
			kind === "review" ? "reviewFallbackModels" : "commitMessageFallbackModels",
		);
		return {
			...(modelRef ? { modelRef } : {}),
			...(hasFallbackModels ? { fallbackModels: modelFallbackList(fallbackValue) } : {}),
		};
	} catch {
		return undefined;
	}
}

function modelFallbackList(value: unknown): string[] {
	if (!Array.isArray(value)) return [];
	return [...new Set(value
		.filter((entry): entry is string => typeof entry === "string")
		.map((entry) => entry.trim())
		.filter(Boolean))];
}

function cleanupOutput(value: string): string {
	let text = value.replace(/\r\n/gu, "\n").trim();
	const fenced = /^```[^\n`]*\n([\s\S]*?)\n```$/u.exec(text);
	if (fenced) text = fenced[1]!.trim();
	return text;
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}
