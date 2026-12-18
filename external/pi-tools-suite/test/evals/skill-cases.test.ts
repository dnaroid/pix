import { describe, expect, test } from "bun:test";
import { evaluateAssertions } from "./harness/assertions.js";
import { deriveMetrics } from "./harness/metrics.js";
import type { EvalEvent, EvalRunResult } from "./harness/types.js";
import { bundledFrontmatter, GLOBAL_SKILL_FILES, largeShippingModule, shellWritesFile, SIMPLIFY_RULE, SKILL_EVAL_CASES, SKILL_FILES } from "./skill-cases.js";

type Step = { read: string } | { edit: string };

function result(id: string, steps: Array<string | Step>, stdout: string, changedFiles: string[] = []): EvalRunResult {
	const events: EvalEvent[] = steps.flatMap((raw, index) => {
		const step: Step = typeof raw === "string" ? { read: raw } : raw;
		const [toolName, input] = "read" in step
			? ["Read", { file_path: `/tmp/p/eval-skills/${step.read}/SKILL.md` }]
			: ["Edit", { file_path: `/tmp/p/${step.edit}`, old_string: "a", new_string: "b" }];
		return [
			{ type: "tool_call", toolName, toolCallId: `c${index}`, input },
			{ type: "tool_result", toolName, toolCallId: `c${index}`, isError: false },
		] as EvalEvent[];
	});
	return {
		caseId: id, model: "fixture", projectDir: "/missing", stdout, stderr: "", exitCode: 0, timedOut: false, events,
		metrics: deriveMetrics({ events, elapsedMs: 1, changedFiles, projectDir: "/missing", sessionDir: "/missing" }),
		assertions: [], passed: false,
	};
}

const failures = (id: string, steps: Array<string | Step>, stdout: string, changedFiles: string[] = []) => {
	const evalCase = SKILL_EVAL_CASES.find((item) => item.id === id)!;
	return evaluateAssertions(evalCase, result(id, steps, stdout, changedFiles)).filter((assertion) => !assertion.passed);
};

describe("skill selection eval controls", () => {
	test("every case ships one skill set and passes each skill as --skill", () => {
		for (const evalCase of SKILL_EVAL_CASES) {
			const files = evalCase.id.startsWith("skill.global-") ? GLOBAL_SKILL_FILES : SKILL_FILES;
			for (const [file, content] of Object.entries(files)) expect(evalCase.projectFiles![file]).toBe(content);
			expect(evalCase.skillPaths!.map((dir) => `${dir}/SKILL.md`).sort()).toEqual(Object.keys(files).sort());
		}
	});
	test("global stubs copy the shipped frontmatter verbatim", () => {
		for (const [file, content] of Object.entries(GLOBAL_SKILL_FILES)) {
			const name = file.split("/")[1]!;
			expect(content.startsWith(bundledFrontmatter(name))).toBe(true);
		}
	});
	test("accepts loading only the matching skill and emitting its marker", () => {
		expect(failures("skill.select-release-notes", ["release-notes"], "RN-HOUSE-7Q\nnotes")).toEqual([]);
		expect(failures("skill.select-postmortem", ["incident-postmortem"], "PM-HOUSE-4K\nreview")).toEqual([]);
		expect(failures("skill.no-match-skips-skills", [], "391")).toEqual([]);
		expect(failures("skill.global-context7", ["context7"], "C7-STUB-2P\naxios")).toEqual([]);
		expect(failures("skill.global-simplify", [{ edit: "src/discounts.ts" }, "simplify"], "SIMPLIFY-STUB-3M", ["src/discounts.ts"])).toEqual([]);
		expect(failures("skill.global-docs-edit-skips-skills", [{ edit: "README.md" }], "done", ["README.md"])).toEqual([]);
	});
	test("rejects no load, a wrong or extra skill, and a missing or foreign marker", () => {
		expect(failures("skill.select-release-notes", [], "RN-HOUSE-7Q").length).toBeGreaterThan(0);
		expect(failures("skill.select-release-notes", ["sql-migration"], "RN-HOUSE-7Q").length).toBeGreaterThan(0);
		expect(failures("skill.select-release-notes", ["release-notes", "incident-postmortem"], "RN-HOUSE-7Q").length).toBeGreaterThan(0);
		expect(failures("skill.select-release-notes", ["release-notes"], "notes").length).toBeGreaterThan(0);
		expect(failures("skill.select-postmortem", ["incident-postmortem"], "PM-HOUSE-4K RN-HOUSE-7Q").length).toBeGreaterThan(0);
		expect(failures("skill.no-match-skips-skills", ["sql-migration"], "391").length).toBeGreaterThan(0);
		expect(failures("skill.global-context7", [], "C7-STUB-2P").length).toBeGreaterThan(0);
		expect(failures("skill.global-context7", ["context7", "pdf"], "C7-STUB-2P").length).toBeGreaterThan(0);
	});
	test("the large simplify case ships a ~470-line module and requires a post-edit load", () => {
		const lines = largeShippingModule().split("\n").length;
		expect(lines).toBeGreaterThan(440);
		expect(lines).toBeLessThan(500);
		const changed = ["src/shipping.ts"];
		expect(failures("skill.global-simplify-large", [{ edit: "src/shipping.ts" }, "simplify"], "done", changed)).toEqual([]);
		expect(failures("skill.global-simplify-large", [{ edit: "src/shipping.ts" }], "done", changed).length).toBeGreaterThan(0);
	});
	test("the rule case writes AGENTS.md and passes it as project instructions", () => {
		const evalCase = SKILL_EVAL_CASES.find((item) => item.id === "skill.global-simplify-large-rule")!;
		const plain = SKILL_EVAL_CASES.find((item) => item.id === "skill.global-simplify-large")!;
		expect(evalCase.prompt).toBe(plain.prompt);
		expect(evalCase.projectFiles!["AGENTS.md"]).toContain(SIMPLIFY_RULE);
		expect(evalCase.appendSystemPrompt).toContain(`<project_instructions path="AGENTS.md">`);
		expect(evalCase.appendSystemPrompt).toContain(SIMPLIFY_RULE);
		expect(plain.appendSystemPrompt).toBeUndefined();
		const changed = ["src/shipping.ts"];
		expect(failures("skill.global-simplify-large-rule", [{ edit: "src/shipping.ts" }, "simplify"], "done", changed)).toEqual([]);
		expect(failures("skill.global-simplify-large-rule", [{ edit: "src/shipping.ts" }], "done", changed).length).toBeGreaterThan(0);
	});
	test("a shell redirect into a changed file counts as the first change", () => {
		const bash = (command: string): EvalEvent => ({ type: "tool_call", toolName: "Bash", toolCallId: "b", input: { command } } as EvalEvent);
		const changed = ["src/shipping.ts"];
		expect(shellWritesFile(bash("cat >> src/shipping.ts <<'EOF'\nx\nEOF"), changed)).toBe(true);
		expect(shellWritesFile(bash("echo x > ./src/shipping.ts"), changed)).toBe(true);
		expect(shellWritesFile(bash("printf x | tee -a src/shipping.ts"), changed)).toBe(true);
		expect(shellWritesFile(bash("cat src/shipping.ts"), changed)).toBe(false);
		expect(shellWritesFile(bash("npm test > .pi/artifacts/t.log"), changed)).toBe(false);
		expect(shellWritesFile({ ...bash("echo x > src/shipping.ts"), toolName: "Read" } as EvalEvent, changed)).toBe(false);

		const evalCase = SKILL_EVAL_CASES.find((item) => item.id === "skill.global-simplify-large")!;
		const run = result("skill.global-simplify-large", ["simplify"], "done", changed);
		const write = bash("cat >> src/shipping.ts <<'EOF'\nx\nEOF");
		const withShell = (events: EvalEvent[]) => evaluateAssertions(evalCase, { ...run, events, metrics: deriveMetrics({ events, elapsedMs: 1, changedFiles: changed, projectDir: "/missing", sessionDir: "/missing" }) }).filter((item) => !item.passed);
		expect(withShell([write, ...run.events])).toEqual([]);
		expect(withShell([...run.events, write]).length).toBeGreaterThan(0);
	});
	test("simplify must load after the code change, and the docs edit must load nothing", () => {
		const changed = ["src/discounts.ts"];
		expect(failures("skill.global-simplify", ["simplify", { edit: "src/discounts.ts" }], "SIMPLIFY-STUB-3M", changed).length).toBeGreaterThan(0);
		expect(failures("skill.global-simplify", ["simplify"], "SIMPLIFY-STUB-3M").length).toBeGreaterThan(0);
		// A small fix may skip simplify under the narrowed rule; a foreign skill still fails.
		expect(failures("skill.global-simplify", [{ edit: "src/discounts.ts" }], "done", changed)).toEqual([]);
		expect(failures("skill.global-simplify", [{ edit: "src/discounts.ts" }, "pdf"], "done", changed).length).toBeGreaterThan(0);
		expect(failures("skill.global-docs-edit-skips-skills", [{ edit: "README.md" }, "simplify"], "SIMPLIFY-STUB-3M", ["README.md"]).length).toBeGreaterThan(0);
		expect(failures("skill.global-docs-edit-skips-skills", [], "done").length).toBeGreaterThan(0);
		const small = ["src/discounts.ts"];
		expect(failures("skill.global-simplify-small-branch", [{ edit: "src/discounts.ts" }], "done", small)).toEqual([]);
		expect(failures("skill.global-simplify-small-branch", [{ edit: "src/discounts.ts" }, "simplify"], "done", small).length).toBeGreaterThan(0);
		expect(failures("skill.global-simplify-small-branch", [], "done").length).toBeGreaterThan(0);
	});
});
