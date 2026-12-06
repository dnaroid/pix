import { readFile, realpath, stat } from "node:fs/promises";
import path from "node:path";
import { detectAstGrep, runAstGrep } from "./astgrep.js";
import { FactsCache, cachePath, contentHash } from "./cache.js";
import type { CodeHealthConfig } from "./config.js";
import { findDuplicates, fingerprint } from "./duplicates.js";
import { SCAN_LIMITS, enumerateProject, readChurn } from "./enumerate.js";
import { analyzeGraph, collectReferences } from "./graph.js";
import { extractGraph } from "./graph-extract.js";
import { astGrepLanguageOf, countLines, isGenerated, isMinified, isTestPath, languageOf } from "./languages.js";
import { lex, scriptBlocksOnly } from "./lex.js";
import { parallelSymbols, pathRules } from "./paths.js";
import { astGrepCoveredRules, isTestLike, runRegexRules, softenTestFindings } from "./rules.js";
import type { Engine, FileFacts, Lang, ScanResult } from "./types.js";

const READ_CONCURRENCY = 32;
const REFERENCE_FILE = /(?:^|\/)(?:package\.json|[^/]*\.html?|Makefile|Dockerfile|Procfile|[^/]*\.toml|tsconfig[^/]*\.json|vite\.config\.[^/]+|\.github\/[^/]+\/[^/]+\.ya?ml)$/u;
const REFERENCE_BYTES = 256 * 1024;

export interface ScanOptions {
	cacheDir: string;
	signal?: AbortSignal;
	/** Ignore cached facts (they are still rewritten). */
	fresh?: boolean;
	now?: () => number;
}

interface Pending {
	name: string;
	lang: Lang;
	hash: string;
	/** Source text kept only when regex rules were skipped for ast-grep, for the fallback re-analysis. */
	text?: string;
	testLike: boolean;
	facts: FileFacts;
}

const MANIFEST = /(?:^|\/)(?:package\.json|pyproject\.toml|setup\.py|deno\.jsonc?)$/u;

function packageRoots(paths: readonly string[]): Set<string> {
	const roots = new Set<string>([""]);
	for (const name of paths) if (MANIFEST.test(name)) roots.add(name.includes("/") ? name.slice(0, name.lastIndexOf("/")) : "");
	return roots;
}

async function mapLimited<T>(items: readonly T[], limit: number, visit: (item: T) => Promise<void>): Promise<void> {
	let next = 0;
	const worker = async () => {
		while (next < items.length) await visit(items[next++]!);
	};
	await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
}

/**
 * Serialises CPU-bound work and yields to the event loop once a slice exceeds
 * its budget, so a cold scan does not stall the UI or input handling. Without
 * it, concurrent read completions chain analyses into one long event-loop turn.
 */
export class TimeSlicer {
	private sliceStart: number;
	private gate: Promise<void> = Promise.resolve();
	/** `now` is injectable so tests can drive slice boundaries without wall-clock timing. */
	constructor(private readonly budgetMs: number, private readonly now: () => number = () => performance.now()) {
		this.sliceStart = now();
	}

	run<T>(work: () => T): Promise<T> {
		const result = this.gate.then(async () => {
			if (this.now() - this.sliceStart >= this.budgetMs) {
				await new Promise<void>((resolve) => setImmediate(resolve));
				this.sliceStart = this.now();
			}
			return work();
		});
		this.gate = result.then(() => undefined, () => undefined);
		return result;
	}
}

const SLICE_BUDGET_MS = 12;

function analyzeText(name: string, lang: Lang, text: string, config: CodeHealthConfig, skip?: ReadonlySet<string>): { facts: FileFacts; testLike: boolean } {
	const lines = countLines(text);
	if (text.includes("\0")) return { facts: { lines, engine: "regex", skipped: "binary", findings: [] }, testLike: false };
	if (isGenerated(name, text)) return { facts: { lines, engine: "regex", skipped: "generated", findings: [] }, testLike: false };
	if (isMinified(text, lines)) return { facts: { lines, engine: "regex", skipped: "minified", findings: [] }, testLike: false };
	const source = lang === "svelte" || lang === "vue" ? scriptBlocksOnly(text) : text;
	const lexed = lex(source, lang);
	const testPath = isTestPath(name);
	const testLike = isTestLike(lexed, testPath);
	const analysis = runRegexRules(name, lang, source, lexed, lines, { maxFileLines: config.maxFileLines, maxFunctionLines: config.maxFunctionLines, isTest: testPath, ...(skip ? { skip } : {}) });
	const findings = testLike ? analysis.findings : analysis.findings.filter((finding) => !finding.rule.startsWith("tests."));
	const graph = extractGraph(source, lang, lexed);
	return {
		facts: {
			lines,
			engine: "regex",
			findings,
			fingerprints: fingerprint(lexed.code, config.duplicateMinTokens),
			...(graph ? { graph } : {}),
			...(analysis.symbols.length ? { symbols: analysis.symbols } : {}),
			...(analysis.versioned.length ? { versioned: analysis.versioned } : {}),
		},
		testLike,
	};
}

/** Whole-project scan: per-file facts (cached by content hash), then project-level duplicate, graph and naming analysis. */
export async function scanProject(cwd: string, config: CodeHealthConfig, options: ScanOptions): Promise<ScanResult> {
	const now = options.now ?? Date.now;
	const started = now();
	const deadline = started + SCAN_LIMITS.deadlineMs;
	const { signal } = options;
	const root = await realpath(cwd);

	const astGrepVersion = config.astGrep === "off" ? undefined : await detectAstGrep(config.astGrepPath);
	const engine: Engine = astGrepVersion ? "ast-grep" : "regex";
	const signature = JSON.stringify([config.maxFileLines, config.maxFunctionLines, config.duplicateMinTokens, engine, astGrepVersion ?? ""]);
	const cache = await FactsCache.load(cachePath(options.cacheDir, root), signature);

	const [listing, churn] = await Promise.all([
		enumerateProject(root, config.exclude, deadline, signal),
		readChurn(root, config.churnDays, signal),
	]);
	const notices = [...listing.notices];
	let complete = listing.complete;
	if (!astGrepVersion && config.astGrep !== "off") notices.push("ast-grep not found; using the built-in regex rules (install ast-grep for syntax-aware checks).");

	const codePaths = listing.paths.filter((name) => languageOf(name));
	if (codePaths.length > SCAN_LIMITS.codeFiles) {
		notices.push(`Code file limit reached: analysed the first ${SCAN_LIMITS.codeFiles} of ${codePaths.length}.`);
		codePaths.length = SCAN_LIMITS.codeFiles;
		complete = false;
	}

	const files = new Map<string, FileFacts>();
	const pending: Pending[] = [];
	let totalBytes = 0;
	let reused = 0;
	let skipped = 0;
	let budgetHit = false;
	const slicer = new TimeSlicer(SLICE_BUDGET_MS);
	await mapLimited(codePaths, READ_CONCURRENCY, async (name) => {
		signal?.throwIfAborted();
		if (budgetHit || now() >= deadline) { budgetHit = true; return; }
		const full = path.join(root, name);
		const info = await stat(full).catch(() => undefined);
		if (!info?.isFile()) return;
		if (info.size > SCAN_LIMITS.fileBytes) {
			files.set(name, { lines: 0, engine: "regex", skipped: "oversize", findings: [] });
			skipped++;
			return;
		}
		totalBytes += info.size;
		if (totalBytes > SCAN_LIMITS.totalBytes) { budgetHit = true; return; }
		const text = await readFile(full, "utf8").catch(() => undefined);
		if (text === undefined) return;
		const hash = contentHash(text);
		const cached = options.fresh ? undefined : cache.get(name, hash);
		if (cached) {
			files.set(name, cached);
			reused++;
			if (cached.skipped) skipped++;
			return;
		}
		const lang = languageOf(name)!;
		// ast-grep replaces these rules for its languages, so do not run their regexes.
		const astGrepFile = astGrepVersion !== undefined && astGrepLanguageOf(name) !== undefined;
		const { facts, testLike } = await slicer.run(() => {
			signal?.throwIfAborted();
			return analyzeText(name, lang, text, config, astGrepFile ? astGrepCoveredRules(lang) : undefined);
		});
		files.set(name, facts);
		if (facts.skipped) { skipped++; cache.set(name, hash, facts); return; }
		pending.push({ name, lang, hash, testLike, facts, ...(astGrepFile ? { text } : {}) });
	});
	if (budgetHit) {
		complete = false;
		notices.push("Scan stopped at its time or size budget; results are partial.");
	}

	if (astGrepVersion) {
		const targets = pending.filter((entry) => astGrepLanguageOf(entry.name)).map((entry) => entry.name).sort();
		const run = await runAstGrep(config.astGrepPath, root, targets, config.maxFunctionLines, signal);
		if (run.failedBatches) notices.push(`ast-grep failed on ${run.failedBatches} batch(es); those files use the regex rules.`);
		for (const entry of pending) {
			const astFindings = run.findings.get(entry.name);
			if (!astFindings) {
				// Failed batch: the skipped regex rules must run after all.
				if (entry.text !== undefined) {
					const { text } = entry;
					entry.facts = (await slicer.run(() => analyzeText(entry.name, entry.lang, text, config))).facts;
					files.set(entry.name, entry.facts);
				}
				continue;
			}
			const covered = astGrepCoveredRules(entry.lang);
			const kept = entry.facts.findings.filter((finding) => !covered.has(finding.rule));
			const added = astFindings.filter((finding) => entry.testLike || !finding.rule.startsWith("tests."))
				.filter((finding) => finding.rule !== "size.function-large" || !isTestPath(entry.name));
			entry.facts.findings = [...kept, ...added].sort((a, b) => (a.line ?? 0) - (b.line ?? 0));
			entry.facts.engine = "ast-grep";
		}
	}
	for (const entry of pending) {
		delete entry.text;
		if (isTestPath(entry.name)) entry.facts.findings = softenTestFindings(entry.facts.findings);
		cache.set(entry.name, entry.hash, entry.facts);
	}

	const referenced = new Set<string>();
	const allPaths = new Set(listing.paths);
	await mapLimited(listing.paths.filter((name) => REFERENCE_FILE.test(name)), READ_CONCURRENCY, async (name) => {
		const full = path.join(root, name);
		const info = await stat(full).catch(() => undefined);
		if (!info?.isFile() || info.size > REFERENCE_BYTES) return;
		const text = await readFile(full, "utf8").catch(() => undefined);
		if (text) collectReferences(name, text, allPaths, referenced);
	});

	const analysed = new Map([...files].filter(([, facts]) => !facts.skipped));
	const project = [
		...await slicer.run(() => findDuplicates(analysed, config.duplicateMinTokens)),
		...await slicer.run(() => analyzeGraph(analysed, { referenced, packageRoots: packageRoots(listing.paths) }, complete)),
		...await slicer.run(() => parallelSymbols(analysed)),
	];
	signal?.throwIfAborted();

	try {
		await cache.save();
	} catch {
		notices.push("Could not write the code-health cache; the next scan will re-analyse every file.");
	}

	return {
		root,
		files,
		pathFindings: pathRules(listing.paths),
		project,
		churn,
		engine: { name: engine, ...(astGrepVersion ? { version: astGrepVersion } : {}) },
		stats: {
			paths: listing.paths.length,
			codeFiles: codePaths.length,
			analyzed: files.size - reused,
			reused,
			skipped,
			durationMs: now() - started,
		},
		notices,
		complete,
	};
}
