import { execFile } from "node:child_process";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { RULES, pythonExceptSeverity } from "./rules.js";
import type { Finding } from "./types.js";

const exec = promisify(execFile);
const BUNDLED_RULES_DIR = fileURLToPath(new URL("./ast-grep-rules/", import.meta.url));
const BATCH_SIZE = 400;
const OUTPUT_BYTES = 64 * 1024 * 1024;

/** Function-like node kinds per ast-grep language, used for the generated size rules. */
const FUNCTION_KINDS: Record<string, string[]> = {
	TypeScript: ["function_declaration", "generator_function_declaration", "function_expression", "method_definition", "arrow_function"],
	Tsx: ["function_declaration", "generator_function_declaration", "function_expression", "method_definition", "arrow_function"],
	Python: ["function_definition"],
	Rust: ["function_item"],
	Go: ["function_declaration", "method_declaration", "func_literal"],
	Java: ["method_declaration", "constructor_declaration", "lambda_expression"],
	Kotlin: ["function_declaration"],
	Swift: ["function_declaration"],
	CSharp: ["method_declaration", "constructor_declaration", "local_function_statement"],
	Ruby: ["method", "singleton_method"],
	C: ["function_definition"],
	Cpp: ["function_definition"],
	Php: ["function_definition", "method_declaration"],
};

const LANGUAGE_GLOBS = `languageGlobs:
  TypeScript: ["*.js", "*.mjs", "*.cjs", "*.mts", "*.cts"]
  Tsx: ["*.jsx"]
`;

const detected = new Map<string, Promise<string | undefined>>();

/** ast-grep version for `binary`, or undefined when it is not installed; memoised per binary. */
export function detectAstGrep(binary: string): Promise<string | undefined> {
	let pending = detected.get(binary);
	if (!pending) {
		pending = exec(binary, ["--version"], { timeout: 5_000, maxBuffer: 16_384, encoding: "utf8" })
			.then(({ stdout }) => /^ast-grep\s+(\S+)/mu.exec(stdout)?.[1])
			.catch(() => undefined);
		detected.set(binary, pending);
	}
	return pending;
}

export function __resetAstGrepDetectionForTests(): void {
	detected.clear();
}

function sizeRules(maxFunctionLines: number): string {
	// A node spanning more than N lines contains at least N newlines.
	const regex = JSON.stringify(`^(?:[^\\n]*\\n){${maxFunctionLines},}`);
	return Object.entries(FUNCTION_KINDS).map(([language, kinds]) => [
		`id: size-${language.toLowerCase()}`,
		`language: ${language}`,
		"severity: hint",
		"metadata: { rule: size.function-large }",
		"rule:",
		`  any: [${kinds.map((kind) => `{ kind: ${kind} }`).join(", ")}]`,
		`  regex: ${regex}`,
	].join("\n")).join("\n---\n") + "\n";
}

interface RawMatch {
	file?: string;
	text?: string;
	range?: { start?: { line?: number }; end?: { line?: number } };
	metadata?: { rule?: unknown };
}

function toFinding(match: RawMatch, maxFunctionLines: number): Finding | undefined {
	const rule = typeof match.metadata?.rule === "string" ? match.metadata.rule : undefined;
	const start = match.range?.start?.line;
	const end = match.range?.end?.line;
	if (!rule || !RULES[rule] || typeof start !== "number") return undefined;
	const line = start + 1;
	const endLine = typeof end === "number" ? end + 1 : line;
	if (rule === "size.function-large") {
		const length = endLine - line + 1;
		if (length <= maxFunctionLines) return undefined;
		return { rule, severity: length > maxFunctionLines * 2 ? "high" : "medium", line, endLine, message: `${length} lines (limit ${maxFunctionLines})` };
	}
	if (rule === "errors.empty-catch" && match.file?.endsWith(".py") && typeof match.text === "string") {
		const severity = pythonExceptSeverity(match.text);
		if (severity !== "high") return { rule, severity, line, ...(endLine !== line ? { endLine } : {}), message: "specific exception ignored" };
	}
	return { rule, severity: RULES[rule].severity, line, ...(endLine !== line ? { endLine } : {}) };
}

export interface AstGrepRun {
	/** Findings per root-relative path, for every path of a batch that ran successfully. */
	findings: Map<string, Finding[]>;
	failedBatches: number;
}

/**
 * Run the bundled rules plus generated function-size rules over `paths`
 * (root-relative). A failed batch leaves its paths out of the result, so the
 * caller keeps their regex findings.
 */
export async function runAstGrep(binary: string, root: string, paths: readonly string[], maxFunctionLines: number, signal?: AbortSignal): Promise<AstGrepRun> {
	const result: AstGrepRun = { findings: new Map(), failedBatches: 0 };
	if (!paths.length) return result;
	const dir = await mkdtemp(path.join(tmpdir(), "pi-code-health-"));
	try {
		await mkdir(path.join(dir, "rules"));
		await writeFile(path.join(dir, "rules", "size.yml"), sizeRules(maxFunctionLines));
		const config = path.join(dir, "sgconfig.yml");
		await writeFile(config, `ruleDirs:\n  - ${JSON.stringify(BUNDLED_RULES_DIR)}\n  - ${JSON.stringify(path.join(dir, "rules"))}\n${LANGUAGE_GLOBS}`);
		for (let start = 0; start < paths.length; start += BATCH_SIZE) {
			signal?.throwIfAborted();
			const batch = paths.slice(start, start + BATCH_SIZE);
			let stdout: string;
			try {
				({ stdout } = await exec(binary, ["scan", "-c", config, "--include-metadata", "--json=stream", "--", ...batch], {
					cwd: root, signal, timeout: 60_000, maxBuffer: OUTPUT_BYTES, encoding: "utf8",
				}));
			} catch {
				signal?.throwIfAborted();
				result.failedBatches++;
				continue;
			}
			for (const file of batch) result.findings.set(file, []);
			for (const line of stdout.split("\n")) {
				if (!line.trim()) continue;
				let match: RawMatch;
				try {
					match = JSON.parse(line) as RawMatch;
				} catch {
					continue;
				}
				const file = match.file?.split(path.sep).join("/");
				const finding = file ? toFinding(match, maxFunctionLines) : undefined;
				if (file && finding) result.findings.get(file)?.push(finding);
			}
		}
	} finally {
		await rm(dir, { recursive: true, force: true });
	}
	return result;
}
