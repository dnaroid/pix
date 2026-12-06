import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import codeHealth, { writeReportFile } from "../src/code-health/index.ts";
import { detectAstGrep } from "../src/code-health/astgrep.ts";
import { DEFAULT_CODE_HEALTH_CONFIG, loadCodeHealthConfig, type CodeHealthConfig } from "../src/code-health/config.ts";
import { lex } from "../src/code-health/lex.ts";
import { pathRules } from "../src/code-health/paths.ts";
import { formatReport, summarize } from "../src/code-health/report.ts";
import { pythonExceptSeverity, runRegexRules, softenTestFindings } from "../src/code-health/rules.ts";
import { TimeSlicer, scanProject } from "../src/code-health/scan.ts";
import type { ScanResult } from "../src/code-health/types.ts";

const dirs: string[] = [];
afterEach(() => {
	for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function tempDir(): string {
	const dir = mkdtempSync(join(tmpdir(), "code-health-test-"));
	dirs.push(dir);
	return dir;
}

function project(files: Record<string, string>): string {
	const root = tempDir();
	for (const [name, text] of Object.entries(files)) {
		mkdirSync(dirname(join(root, name)), { recursive: true });
		writeFileSync(join(root, name), text);
	}
	return root;
}

function config(overrides: Partial<CodeHealthConfig> = {}): CodeHealthConfig {
	return { ...DEFAULT_CODE_HEALTH_CONFIG, exclude: [], astGrep: "off", ...overrides };
}

function rulesOf(path: string, text: string, lang: "ts" | "py" | "go" | "gd" = "ts", options = { maxFileLines: 500, maxFunctionLines: 80, isTest: false }): string[] {
	return runRegexRules(path, lang, text, lex(text, lang), text.split("\n").length, options).findings.map((finding) => finding.rule);
}

function allFindings(result: ScanResult): { rule: string; path: string }[] {
	const out: { rule: string; path: string }[] = [];
	for (const [path, facts] of result.files) for (const finding of facts.findings) out.push({ rule: finding.rule, path });
	for (const [path, findings] of result.pathFindings) for (const finding of findings) out.push({ rule: finding.rule, path });
	for (const finding of result.project) for (const location of finding.locations) out.push({ rule: finding.rule, path: location.path });
	return out;
}

describe("code-health lexer", () => {
	test("blanks comments and string contents but keeps line structure", () => {
		const text = "const a = \"catch {}\"; // catch {}\n/* as any */ const b = `x ${y} z`;\n";
		const lexed = lex(text, "ts");
		expect(lexed.code.length).toBe(text.length);
		expect(lexed.code).not.toContain("catch");
		expect(lexed.code).not.toContain("any");
		expect(lexed.code).toContain("y");
		expect(lexed.code.split("\n").length).toBe(text.split("\n").length);
		expect(lexed.comments).toContain("catch {}");
		expect(lexed.noComments).toContain("\"catch {}\"");
	});

	test("treats regex literals as strings", () => {
		const lexed = lex("const re = /catch {}/u;\n", "ts");
		expect(lexed.code).not.toContain("catch");
	});
});

describe("code-health regex rules", () => {
	test("flags empty catch, swallowed promise and type escapes", () => {
		const rules = rulesOf("src/a.ts", [
			"try { run(); } catch {}",
			"promise.catch(() => {});",
			"const x = y as any;",
			"const z = w as unknown as Foo;",
			"// \u0040ts-ignore",
			"call();",
		].join("\n"));
		expect(rules).toContain("errors.empty-catch");
		expect(rules).toContain("errors.swallowed-promise");
		expect(rules).toContain("types.any");
		expect(rules).toContain("types.double-cast");
		expect(rules).toContain("lint.suppression");
		expect(rules.filter((rule) => rule === "errors.empty-catch")).toHaveLength(1);
	});

	test("an explained empty catch is not reported", () => {
		expect(rulesOf("src/a.ts", "try { run(); } catch { /* best effort cleanup */ }\n")).not.toContain("errors.empty-catch");
	});

	test("flags python except-pass, go ignored errors and stubs", () => {
		expect(rulesOf("a.py", "try:\n    run()\nexcept Exception:\n    pass\n", "py")).toContain("errors.empty-catch");
		expect(rulesOf("a.go", "func f() {\n\tif err != nil {}\n}\n", "go")).toContain("errors.empty-catch");
		expect(rulesOf("src/a.ts", "function f() { throw new Error(\"not implemented\"); }\n")).toContain("stubs.not-implemented");
	});

	test("analyses GDScript: large funcs, suppressions, stubs, comments ignored", () => {
		const body = Array.from({ length: 30 }, (_, i) => `\tvar v${i} = ${i}`).join("\n");
		const src = `extends Node\n# func commented():\n@warning_ignore("unused_variable")\nfunc big():\n${body}\n\nfunc todo():\n\tpush_error("not implemented")\n`;
		const rules = rulesOf("scripts/player.gd", src, "gd", { maxFileLines: 1000, maxFunctionLines: 10, isTest: false });
		expect(rules).toContain("size.function-large");
		expect(rules).toContain("lint.suppression");
		expect(rules).toContain("stubs.not-implemented");
	});

	test("narrow python except-pass is low, bare or Exception is high", () => {
		expect(pythonExceptSeverity("except:\n    pass")).toBe("high");
		expect(pythonExceptSeverity("except Exception as e:\n    pass")).toBe("high");
		expect(pythonExceptSeverity("except (BaseException, ValueError):\n    pass")).toBe("high");
		expect(pythonExceptSeverity("except FileNotFoundError:\n    pass")).toBe("low");
		const text = "try:\n    a()\nexcept FileNotFoundError:\n    pass\n";
		const findings = runRegexRules("a.py", "py", text, lex(text, "py"), 4, { maxFileLines: 500, maxFunctionLines: 80, isTest: false }).findings;
		expect(findings).toEqual([expect.objectContaining({ rule: "errors.empty-catch", severity: "low" })]);
	});

	test("large files that are mostly string literals are low severity", () => {
		const data = `var T = {\n${Array.from({ length: 1200 }, (_, i) => `\t"key_${i}": "some translated text number ${i}",`).join("\n")}\n}\n`;
		const finding = runRegexRules("i18n.gd", "gd", data, lex(data, "gd"), data.split("\n").length, { maxFileLines: 500, maxFunctionLines: 80, isTest: false }).findings.find((f) => f.rule === "size.file-large");
		expect(finding).toMatchObject({ severity: "low" });
		expect(finding?.message).toContain("mostly data");
	});

	test("reports large files and functions against the thresholds", () => {
		const body = Array.from({ length: 30 }, (_, i) => `\tconst v${i} = ${i};`).join("\n");
		const rules = rulesOf("src/a.ts", `export function big() {\n${body}\n}\n`, "ts", { maxFileLines: 20, maxFunctionLines: 10, isTest: false });
		expect(rules).toContain("size.file-large");
		expect(rules).toContain("size.function-large");
	});

	test("file-suppression rule stays linear on long files and still matches indented blanket disables", () => {
		const body = Array.from({ length: 20_000 }, (_, i) => `const v${i} = ${i};`).join("\n");
		const started = performance.now();
		const rules = rulesOf("src/a.ts", `${body}\n  /* eslint-disable */\n`);
		expect(performance.now() - started).toBeLessThan(2_000);
		expect(rules).toContain("lint.file-suppression");
	});

	test("time slicer runs work in order and yields to the event loop between over-budget slices", async () => {
		// Fake clock: each work item "takes" 3 ms, budget 1 ms. Wall-clock timing made
		// the first slice yield whenever >1 ms passed before it started (load, GC),
		// letting the tick run first.
		let clock = 0;
		const slicer = new TimeSlicer(1, () => clock);
		const order: string[] = [];
		const busy = (label: string) => () => {
			clock += 3;
			order.push(label);
			return label;
		};
		setImmediate(() => order.push("tick"));
		const results = await Promise.all([slicer.run(busy("a")), slicer.run(busy("b")), slicer.run(busy("c"))]);
		expect(results).toEqual(["a", "b", "c"]);
		// "a" fits the fresh slice; "b" exceeds the budget and yields, so the queued tick runs first.
		expect(order).toEqual(["a", "tick", "b", "c"]);
	});

	test("writes each report to a unique file under .pi/artifacts/code-health", async () => {
		const root = mkdtempSync(join(tmpdir(), "ch-report-"));
		try {
			const now = new Date("2026-12-06T10:00:00Z");
			const a = await writeReportFile(root, "# A", now);
			const b = await writeReportFile(root, "# B", now);
			expect(a).not.toBe(b);
			expect(a.startsWith(join(root, ".pi", "artifacts", "code-health"))).toBe(true);
			expect(await Bun.file(a).text()).toBe("# A");
		} finally {
			rmSync(root, { recursive: true, force: true });
		}
	});

	test("time slicer keeps running after a failed slice", async () => {
		const slicer = new TimeSlicer(12);
		const failed = slicer.run(() => { throw new Error("boom"); });
		await expect(failed).rejects.toThrow("boom");
		expect(await slicer.run(() => 1)).toBe(1);
	});

	test("collapses type escapes in test files into one low finding per rule", () => {
		const softened = softenTestFindings([
			{ rule: "types.double-cast", severity: "medium", line: 4 },
			{ rule: "types.double-cast", severity: "medium", line: 9 },
			{ rule: "types.any", severity: "low", line: 2 },
			{ rule: "tests.focused", severity: "high", line: 7 },
		]);
		expect(softened).toEqual([
			{ rule: "types.any", severity: "low", line: 2, message: "1 in test file" },
			{ rule: "types.double-cast", severity: "low", line: 4, message: "2 in test file" },
			{ rule: "tests.focused", severity: "high", line: 7 },
		]);
	});
});

describe("code-health path rules", () => {
	test("detects parallel versions and stray files", () => {
		const findings = pathRules(["src/parser.ts", "src/parserV2.ts", "src/util.ts.bak", "IMPLEMENTATION_SUMMARY.md", "docs/SUMMARY.md", "src/debug-log.ts"]);
		expect(findings.get("src/parserV2.ts")?.[0]).toMatchObject({ rule: "naming.parallel-version", severity: "high" });
		expect(findings.get("src/util.ts.bak")?.[0]?.rule).toBe("junk.stray-file");
		expect(findings.get("IMPLEMENTATION_SUMMARY.md")?.[0]?.rule).toBe("junk.stray-file");
		expect(findings.has("docs/SUMMARY.md")).toBe(false);
		expect(findings.has("src/debug-log.ts")).toBe(false);
		expect(findings.has("src/parser.ts")).toBe(false);
	});
});

describe("code-health project scan", () => {
	const shared = Array.from({ length: 12 }, (_, i) => `\tif (input.kind === "k${i}") total += compute${i}(input.value, ${i}) * factor;`).join("\n");

	function fixture(): string {
		return project({
			"package.json": JSON.stringify({ name: "fixture", main: "src/index.ts" }),
			"src/index.ts": "import { a } from \"./a\";\nimport { b } from \"./b\";\nexport const run = () => a() + b();\n",
			"src/a.ts": `import { b } from "./b";\nexport function a() {\n\tlet total = 0;\n${shared}\n\treturn total + b();\n}\nexport const unusedThing = 1;\n`,
			"src/b.ts": `import { a } from "./a";\nexport function b() {\n\tlet total = 0;\n${shared}\n\treturn total + a();\n}\n`,
			"src/orphan.ts": "export const lonely = 1;\n",
			"test/a.test.ts": "import { a } from \"../src/a\";\ndescribe.only(\"a\", () => { it.skip(\"works\", () => a()); });\n",
		});
	}

	test("finds duplicates, cycles, unused files/exports and test focus", async () => {
		const root = fixture();
		const result = await scanProject(root, config({ duplicateMinTokens: 40 }), { cacheDir: tempDir() });
		const findings = allFindings(result);
		const has = (rule: string, path: string) => findings.some((finding) => finding.rule === rule && finding.path === path);
		expect(result.engine.name).toBe("regex");
		expect(has("duplicates.block", "src/a.ts")).toBe(true);
		expect(has("duplicates.block", "src/b.ts")).toBe(true);
		expect(has("graph.cycle", "src/a.ts")).toBe(true);
		expect(has("graph.unused-file", "src/orphan.ts")).toBe(true);
		expect(has("graph.unused-file", "src/index.ts")).toBe(false);
		expect(result.project.find((finding) => finding.rule === "graph.unused-export")?.message).toContain("unusedThing");
		expect(has("tests.focused", "test/a.test.ts")).toBe(true);
		expect(has("tests.skipped", "test/a.test.ts")).toBe(true);
	});

	test("reuses cached facts by content hash and re-analyses changed files", async () => {
		const root = fixture();
		const cacheDir = tempDir();
		const first = await scanProject(root, config(), { cacheDir });
		expect(first.stats.reused).toBe(0);
		const second = await scanProject(root, config(), { cacheDir });
		expect(second.stats.reused).toBe(second.stats.codeFiles);
		writeFileSync(join(root, "src/orphan.ts"), "export const lonely = 2;\n");
		const third = await scanProject(root, config(), { cacheDir });
		expect(third.stats.analyzed).toBe(1);
		const changedThreshold = await scanProject(root, config({ maxFunctionLines: 40 }), { cacheDir });
		expect(changedThreshold.stats.reused).toBe(0);
	});

	test("honours configured and built-in exclusions and skips generated files", async () => {
		const root = project({
			"src/keep.ts": "export const keep = 1;\n",
			"src/skip/x.ts": "try { a(); } catch {}\n",
			"node_modules/pkg/index.js": "try { a(); } catch {}\n",
			"src/gen.ts": "// \u0040generated by tool\ntry { a(); } catch {}\n",
		});
		const result = await scanProject(root, config({ exclude: ["src/skip/"] }), { cacheDir: tempDir() });
		expect([...result.files.keys()].sort()).toEqual(["src/gen.ts", "src/keep.ts"]);
		expect(result.files.get("src/gen.ts")?.skipped).toBe("generated");
	});

	test("report lists hotspots and rule groups", async () => {
		const result = await scanProject(fixture(), config({ duplicateMinTokens: 40 }), { cacheDir: tempDir() });
		const report = formatReport(result, summarize(result, 5));
		expect(report).toContain("## Code health");
		expect(report).toContain("### Hotspots");
		expect(report).toContain("graph.cycle");
		expect(report).toContain("engine: regex");
		// Per-rule severity breakdown sums to the header totals.
		const summary = summarize(result, 5);
		for (const severity of ["high", "medium", "low"] as const) {
			expect(summary.rules.reduce((sum, rule) => sum + rule.bySeverity[severity], 0)).toBe(summary.totals[severity]);
		}
	});

	test("ast-grep engine, when installed, agrees on core rules", async () => {
		if (!(await detectAstGrep("ast-grep"))) return;
		const root = project({
			"src/a.ts": "export function f() {\n\ttry { g(); } catch {}\n\tconst x = y as any;\n}\nexport function g() {}\n",
			"src/index.ts": "import { f } from \"./a\";\nf();\n",
		});
		const result = await scanProject(root, config({ astGrep: "auto" }), { cacheDir: tempDir() });
		expect(result.engine.name).toBe("ast-grep");
		const facts = result.files.get("src/a.ts")!;
		expect(facts.engine).toBe("ast-grep");
		expect(facts.findings.map((finding) => finding.rule)).toEqual(expect.arrayContaining(["errors.empty-catch", "types.any"]));
	});
});

describe("code-health config and command", () => {
	test("project config overrides user config and concatenates exclusions", () => {
		const home = tempDir();
		const root = project({});
		mkdirSync(join(home, ".config", "pi"), { recursive: true });
		writeFileSync(join(home, ".config", "pi", "pi-tools-suite.jsonc"), "{ \"codeHealth\": { \"maxFileLines\": 800, \"exclude\": [\"a/\"] } }");
		mkdirSync(join(root, ".pi"));
		writeFileSync(join(root, ".pi", "pi-tools-suite.jsonc"), "{ // comment\n \"codeHealth\": { \"maxFileLines\": 300, \"topN\": 9999, \"exclude\": [\"b/\"] } }");
		const loaded = loadCodeHealthConfig(root, {}, home);
		expect(loaded.maxFileLines).toBe(300);
		expect(loaded.topN).toBe(DEFAULT_CODE_HEALTH_CONFIG.topN);
		expect(loaded.exclude).toEqual(["a/", "b/"]);
	});

	test("/health is registered and posts a report message", async () => {
		const commands = new Map<string, { handler: (args: string, ctx: unknown) => Promise<void> }>();
		const messages: { customType: string; content: string }[] = [];
		const fakePi = {
			on: () => undefined,
			registerCommand: (name: string, command: { handler: (args: string, ctx: unknown) => Promise<void> }) => commands.set(name, command),
			sendMessage: (message: { customType: string; content: string }) => messages.push(message),
		};
		const home = tempDir();
		const previousHome = process.env.HOME;
		const previousAgentDir = process.env.PI_CODING_AGENT_DIR;
		process.env.HOME = home;
		process.env.PI_CODING_AGENT_DIR = join(home, "agent");
		try {
			codeHealth(fakePi as never);
			const root = project({ "src/a.ts": "try { a(); } catch {}\n", ".pi/pi-tools-suite.jsonc": "{ \"codeHealth\": { \"astGrep\": \"off\" } }" });
			const notices: string[] = [];
			const ctx = { cwd: root, hasUI: true, ui: { notify: (text: string) => notices.push(text), setStatus: () => undefined } };
			await commands.get("health")!.handler("", ctx);
			expect(messages).toHaveLength(1);
			expect(messages[0]!.customType).toBe("code-health-report");
			expect(messages[0]!.content).toContain("errors.empty-catch");
			expect(notices.some((text) => text.includes("1 high"))).toBe(true);
		} finally {
			process.env.HOME = previousHome;
			if (previousAgentDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
			else process.env.PI_CODING_AGENT_DIR = previousAgentDir;
		}
	});
});
