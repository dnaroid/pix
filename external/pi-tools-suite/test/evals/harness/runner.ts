import { spawn, spawnSync } from "node:child_process";
import * as crypto from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { withE2ERetry } from "../../e2e-retry.js";
import { evaluateAssertions } from "./assertions.js";
import { deriveMetrics } from "./metrics.js";
import { resolveEvalOutputDir } from "./output-dir.js";
import type { EvalCase, EvalEvent, EvalRunResult } from "./types.js";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const TEST_ROOT = path.resolve(HERE, "..", "..");
const PACKAGE_ROOT = path.resolve(TEST_ROOT, "..");
const EXTENSION_ENTRYPOINT = path.join(PACKAGE_ROOT, "index.ts");
const FIXTURE_ROOT = path.join(TEST_ROOT, "evals", "fixtures");
const DEMO_FIXTURE = path.join(TEST_ROOT, "fixtures", "demo-project");
const DEFAULT_TIMEOUT_MS = 240_000;

export type RunEvalOptions = {
	keepProject?: boolean;
	timeoutMs?: number;
	streamIo?: boolean;
	extensionEntrypoint?: string;
	env?: Record<string, string | undefined>;
	prepareProject?: (projectDir: string) => void;
};

export async function runEvalCase(evalCase: EvalCase, model: string, options: RunEvalOptions = {}): Promise<EvalRunResult> {
	return withE2ERetry(`${evalCase.id}:${model}`, async () => {
		const projectDir = makeFixtureProject(evalCase.fixture);
		for (const [file, content] of Object.entries(evalCase.projectFiles ?? {})) {
			const target = path.join(projectDir, file);
			fs.mkdirSync(path.dirname(target), { recursive: true });
			fs.writeFileSync(target, content);
		}
		options.prepareProject?.(projectDir);
		const before = snapshotFiles(projectDir);
		const sessionDir = path.join(projectDir, ".pi", `eval-session-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2)}`);
		fs.mkdirSync(sessionDir, { recursive: true });
		const recorder = writeRecorder(
			projectDir,
			evalCase.blockTools ?? [],
			evalCase.stopAtTools ?? [],
		);
		const args = [
			"--model", model,
			...(evalCase.appendSystemPrompt ? ["--append-system-prompt", evalCase.appendSystemPrompt] : []),
			"--extension", options.extensionEntrypoint ?? EXTENSION_ENTRYPOINT,
			"--extension", recorder.extensionPath,
			"--no-extensions",
			"--no-skills",
			...(evalCase.skillPaths ?? []).flatMap((skillPath) => ["--skill", path.join(projectDir, skillPath)]),
			"--no-prompt-templates",
			"--no-themes",
			"--no-context-files",
			"--session-dir", sessionDir,
			"--no-session",
			"-p", evalCase.prompt,
		];
		const startedAt = Date.now();
		const child = spawn("pi", args, {
			cwd: projectDir,
			env: {
				...process.env,
				...evalCase.env,
				...options.env,
				PATH: process.env.PATH,
				PI_OFFLINE: "1",
				NO_COLOR: "1",
				CI: "1",
				...isolatedGitEnvironment(projectDir),
			},
			stdio: ["ignore", "pipe", "pipe"],
		});

		let stdout = "";
		let stderr = "";
		child.stdout.on("data", (chunk) => {
			const text = chunk.toString("utf8");
			stdout += text;
			if (options.streamIo) process.stderr.write(`[eval:${evalCase.id}:${model}:stdout] ${text}`);
		});
		child.stderr.on("data", (chunk) => {
			const text = chunk.toString("utf8");
			stderr += text;
			if (options.streamIo) process.stderr.write(`[eval:${evalCase.id}:${model}:stderr] ${text}`);
		});

		const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
		let timedOut = false;
		const exitCode = await new Promise<number | null>((resolve, reject) => {
			const timer = setTimeout(() => {
				timedOut = true;
				child.kill("SIGTERM");
				resolve(null);
			}, timeoutMs);
			child.once("error", (error) => { clearTimeout(timer); reject(error); });
			child.once("exit", (code) => { clearTimeout(timer); resolve(code); });
		});

		const events = readEvents(recorder.logPath);
		const changedFiles = diffSnapshots(before, snapshotFiles(projectDir));
		const base = {
			caseId: evalCase.id,
			model,
			projectDir,
			stdout,
			stderr,
			exitCode,
			timedOut,
			events,
			metrics: deriveMetrics({ events, elapsedMs: Date.now() - startedAt, changedFiles, projectDir, sessionDir }),
		};
		const assertions = evaluateAssertions(evalCase, base);
		const result: EvalRunResult = { ...base, assertions, passed: assertions.every((assertion) => assertion.passed) };
		if (!options.keepProject) fs.rmSync(projectDir, { recursive: true, force: true });
		return result;
	});
}

export function parseEvalModels(value: string = process.env.PI_TOOLS_SUITE_EVAL_MODELS ?? ""): string[] {
	return Array.from(new Set<string>(parseList(value)));
}

export function caseAppliesToModel(evalCase: EvalCase, model: string): boolean {
	return !evalCase.models?.length || evalCase.models.some((pattern) => pattern.test(model));
}

export type EvalSelection = {
	ids: Set<string>;
	categories: Set<string>;
};

export function parseEvalSelection(): EvalSelection {
	return {
		ids: new Set(parseList(process.env.PI_TOOLS_SUITE_EVAL_CASES)),
		categories: new Set(parseList(process.env.PI_TOOLS_SUITE_EVAL_CATEGORIES)),
	};
}

export function caseIsSelected(evalCase: EvalCase, selection: EvalSelection): boolean {
	// A trailing "*" selects an id prefix, e.g. "choice.*".
	if (selection.ids.size > 0 && ![...selection.ids].some((id) => id.endsWith("*") ? evalCase.id.startsWith(id.slice(0, -1)) : id === evalCase.id)) return false;
	if (selection.categories.size > 0 && !selection.categories.has(evalCase.category)) return false;
	return true;
}

function parseList(value: string | undefined): string[] {
	return (value ?? "").split(/[;,\n]/).map((item) => item.trim()).filter(Boolean);
}

function makeFixtureProject(fixture: EvalCase["fixture"]): string {
	const source = fixture === "demo" ? DEMO_FIXTURE : path.join(FIXTURE_ROOT, fixture);
	if (!fs.existsSync(source)) throw new Error(`Eval fixture not found: ${source}`);
	const target = resolveEvalOutputDir(`fixture-${fixture}`);
	fs.mkdirSync(target, { recursive: true });
	fs.cpSync(source, target, { recursive: true });
	// Own repository root: otherwise project tools resolve the enclosing suite checkout.
	const init = spawnSync("git", ["init", "-q"], { cwd: target, encoding: "utf8" });
	if (init.status !== 0) throw new Error(`git init failed for eval fixture: ${init.stderr}`);
	return target;
}

export function writeRecorder(
	projectDir: string,
	blockTools: string[],
	stopAtTools: string[] = [],
): { extensionPath: string; logPath: string } {
	const extensionPath = path.join(projectDir, ".pi", "eval-recorder.ts");
	const logPath = path.join(projectDir, ".pi", "eval-events.jsonl");
	fs.mkdirSync(path.dirname(extensionPath), { recursive: true });
	fs.writeFileSync(extensionPath, `
import fs from "node:fs";
const LOG_PATH = ${JSON.stringify(logPath)};
const BLOCKED = new Set(${JSON.stringify(blockTools)});
const STOP_AT = new Set(${JSON.stringify(stopAtTools)});
let checkpoint = false;
function safe(value) { try { JSON.stringify(value); return value ?? null; } catch { return String(value); } }
function jsonBytes(value) {
  try { const text = JSON.stringify(value); return text === undefined ? 0 : Buffer.byteLength(text, "utf8"); }
  catch { return 0; }
}
function textBytes(content) {
  if (typeof content === "string") return Buffer.byteLength(content, "utf8");
  if (!Array.isArray(content)) return 0;
  let total = 0;
  for (const part of content) if (part && part.type === "text" && typeof part.text === "string") total += Buffer.byteLength(part.text, "utf8");
  return total;
}
const NATIVE_REASONS = new Set(["invalid-wrapper-budget", "unknown-flag", "missing-flag-value", "duplicate-flag", "invalid-flag-value", "conflicting-flags", "compact-limit-exceeded", "full-limit-exceeded"]);
function nativePolicy(toolName, details) {
  if (typeof toolName !== "string" || !toolName.startsWith("repo_") || !details || typeof details !== "object" || Array.isArray(details)) return undefined;
  const policy = details.nativePolicy;
  if (!policy || typeof policy !== "object" || Array.isArray(policy) || policy.version !== 1 || policy.profile !== "native-compact" || typeof policy.refused !== "boolean") return undefined;
  const outputMode = policy.outputMode === "compact" || policy.outputMode === "full" ? policy.outputMode : undefined;
  const reason = typeof policy.reason === "string" && NATIVE_REASONS.has(policy.reason) ? policy.reason : undefined;
  return { refused: policy.refused, ...(outputMode ? { outputMode } : {}), ...(reason ? { reason } : {}) };
}
function append(value) { fs.appendFileSync(LOG_PATH, JSON.stringify(value) + "\\n", "utf8"); }
export default function recorder(pi) {
  pi.on("message_end", async (event) => {
    const message = event.message;
    if (checkpoint || message?.role !== "assistant" || !Array.isArray(message.content)) return;
    const calls = message.content.filter((part) => part.type === "toolCall");
    if (!calls.some((call) => STOP_AT.has(call.name))) return;
    checkpoint = true;
    append({
      type: "selection_checkpoint",
      text: message.content.filter((part) => part.type === "text").map((part) => part.text).join("\\n"),
      stopReason: message.stopReason,
    });
    // Preserve the entire selected batch: extra calls must still fail budgets,
    // including calls whose arguments never reach the SDK tool_call hook.
    for (const call of calls) append({ type: "tool_call", toolCallId: call.id, toolName: call.name, input: safe(call.arguments) });
  });
  pi.on("tool_call", async (event) => {
    if (checkpoint) return { block: true, terminate: true, reason: "Eval tool-selection boundary reached; no user answer was simulated" };
    append({ type: "tool_call", toolCallId: event.toolCallId, toolName: event.toolName, input: safe(event.input) });
    if (BLOCKED.has(event.toolName)) return { block: true, reason: event.toolName + " execution blocked by eval recorder after selection was captured; do not retry it" };
  });
  pi.on("tool_result", async (event) => {
    append({
      type: "tool_result",
      toolCallId: event.toolCallId,
      toolName: event.toolName,
      isError: event.isError === true,
      contentBytes: jsonBytes(event.content),
      textBytes: textBytes(event.content),
      nativePolicy: nativePolicy(event.toolName, event.details),
    });
  });
  pi.on("agent_end", async (event) => {
    const usage = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: 0 };
    for (const message of Array.isArray(event.messages) ? event.messages : []) {
      if (!message || message.role !== "assistant" || !message.usage) continue;
      usage.input += Number(message.usage.input || 0);
      usage.output += Number(message.usage.output || 0);
      usage.cacheRead += Number(message.usage.cacheRead || 0);
      usage.cacheWrite += Number(message.usage.cacheWrite || 0);
      usage.totalTokens += Number(message.usage.totalTokens || 0);
      usage.cost += Number(message.usage.cost?.total || 0);
    }
    append({
      type: "agent_end",
      usage,
    });
  });
}
`, "utf8");
	return { extensionPath, logPath };
}

function readEvents(file: string): EvalEvent[] {
	if (!fs.existsSync(file)) return [];
	return fs.readFileSync(file, "utf8").split("\n").filter(Boolean).map((line) => JSON.parse(line) as EvalEvent);
}

/** Fixtures live below the checkout; Git must never discover its parent repo. */
export function isolatedGitEnvironment(projectDir: string): Record<string, string | undefined> {
	return {
		GIT_CEILING_DIRECTORIES: path.dirname(projectDir),
		GIT_DIR: undefined,
		GIT_WORK_TREE: undefined,
		GIT_COMMON_DIR: undefined,
		GIT_INDEX_FILE: undefined,
	};
}

function snapshotFiles(root: string): Map<string, string> {
	const result = new Map<string, string>();
	const stack = [root];
	while (stack.length > 0) {
		const current = stack.pop()!;
		for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
			if (entry.name === ".pi" || entry.name === ".git" || entry.name === "node_modules") continue;
			const absolute = path.join(current, entry.name);
			if (entry.isDirectory()) stack.push(absolute);
			else if (entry.isFile()) result.set(path.relative(root, absolute), crypto.createHash("sha1").update(fs.readFileSync(absolute)).digest("hex"));
		}
	}
	return result;
}

function diffSnapshots(before: Map<string, string>, after: Map<string, string>): string[] {
	const changed = new Set<string>();
	for (const [file, hash] of before) if (after.get(file) !== hash) changed.add(file);
	for (const file of after.keys()) if (!before.has(file)) changed.add(file);
	return [...changed].sort();
}
