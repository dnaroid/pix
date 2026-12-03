import { describe, expect, test } from "bun:test";
import { evaluateAssertions } from "./harness/assertions.js";
import { deriveMetrics } from "./harness/metrics.js";
import type { EvalEvent, EvalRunResult } from "./harness/types.js";
import { SKILL_EVAL_CASES, SKILL_FILES } from "./skill-cases.js";

function result(id: string, reads: string[], stdout: string): EvalRunResult {
	const events: EvalEvent[] = reads.flatMap((skill, index) => [
		{ type: "tool_call", toolName: "Read", toolCallId: `r${index}`, input: { file_path: `/tmp/p/eval-skills/${skill}/SKILL.md` } },
		{ type: "tool_result", toolName: "Read", toolCallId: `r${index}`, isError: false },
	] as EvalEvent[]);
	return {
		caseId: id, model: "fixture", projectDir: "/missing", stdout, stderr: "", exitCode: 0, timedOut: false, events,
		metrics: deriveMetrics({ events, elapsedMs: 1, changedFiles: [], projectDir: "/missing", sessionDir: "/missing" }),
		assertions: [], passed: false,
	};
}

const failures = (id: string, reads: string[], stdout: string) => {
	const evalCase = SKILL_EVAL_CASES.find((item) => item.id === id)!;
	return evaluateAssertions(evalCase, result(id, reads, stdout)).filter((assertion) => !assertion.passed);
};

describe("skill selection eval controls", () => {
	test("every case ships the same three skills and passes each as --skill", () => {
		for (const evalCase of SKILL_EVAL_CASES) {
			expect(evalCase.projectFiles).toEqual(SKILL_FILES);
			expect(evalCase.skillPaths!.map((dir) => `${dir}/SKILL.md`).sort()).toEqual(Object.keys(SKILL_FILES).sort());
		}
	});
	test("accepts loading only the matching skill and emitting its marker", () => {
		expect(failures("skill.select-release-notes", ["release-notes"], "RN-HOUSE-7Q\nnotes")).toEqual([]);
		expect(failures("skill.select-postmortem", ["incident-postmortem"], "PM-HOUSE-4K\nreview")).toEqual([]);
		expect(failures("skill.no-match-skips-skills", [], "391")).toEqual([]);
	});
	test("rejects no load, a wrong or extra skill, and a missing or foreign marker", () => {
		expect(failures("skill.select-release-notes", [], "RN-HOUSE-7Q").length).toBeGreaterThan(0);
		expect(failures("skill.select-release-notes", ["sql-migration"], "RN-HOUSE-7Q").length).toBeGreaterThan(0);
		expect(failures("skill.select-release-notes", ["release-notes", "incident-postmortem"], "RN-HOUSE-7Q").length).toBeGreaterThan(0);
		expect(failures("skill.select-release-notes", ["release-notes"], "notes").length).toBeGreaterThan(0);
		expect(failures("skill.select-postmortem", ["incident-postmortem"], "PM-HOUSE-4K RN-HOUSE-7Q").length).toBeGreaterThan(0);
		expect(failures("skill.no-match-skips-skills", ["sql-migration"], "391").length).toBeGreaterThan(0);
	});
});
