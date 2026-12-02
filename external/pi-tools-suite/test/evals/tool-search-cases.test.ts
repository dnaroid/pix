import { describe, expect, test } from "bun:test";
import { evaluateAssertions } from "./harness/assertions.js";
import { deriveMetrics } from "./harness/metrics.js";
import type { EvalEvent, EvalRunResult } from "./harness/types.js";
import { TOOL_SEARCH_EVAL_CASES } from "./tool-search-cases.js";

const TARGET_INPUT: Record<string, [string, Record<string, unknown>]> = {
	"toolsearch.session-name-set": ["session", { action: "name", name: "Checkout retry audit" }],
	"toolsearch.session-recovery-overview": ["session", { action: "overview" }],
	"toolsearch.web-search": ["web_search", { query: "latest Node.js release" }],
};

function makeResult(id: string, searches = 1): EvalRunResult {
	const [target, input] = TARGET_INPUT[id]!;
	const events: EvalEvent[] = [];
	for (let index = 0; index < searches; index++) events.push(
		{ type: "tool_call", toolName: "tool_search", toolCallId: `search-${index}`, input: { query: target } },
		{ type: "tool_result", toolName: "tool_search", toolCallId: `search-${index}`, isError: false },
	);
	events.push({ type: "tool_call", toolName: target, toolCallId: "target", input });
	if (target !== "web_search") events.push({ type: "tool_result", toolName: target, toolCallId: "target", isError: false });
	return {
		caseId: id, model: "fixture", projectDir: "/missing", stdout: "", stderr: "", exitCode: 0, timedOut: false, events,
		metrics: deriveMetrics({ events, elapsedMs: 1, changedFiles: [], projectDir: "/missing", sessionDir: "/missing" }),
		assertions: [], passed: false,
	};
}

describe("tool-search live eval controls", () => {
	test("every case enables the module through project config", () => {
		expect(TOOL_SEARCH_EVAL_CASES.map((evalCase) => evalCase.id).sort()).toEqual(Object.keys(TARGET_INPUT).sort());
		for (const evalCase of TOOL_SEARCH_EVAL_CASES) {
			expect(JSON.parse(evalCase.projectFiles![".pi/pi-tools-suite.jsonc"]!)).toEqual({ modules: { "tool-search": true } });
		}
	});
	for (const evalCase of TOOL_SEARCH_EVAL_CASES) {
		test(`${evalCase.id}: accepts load then call`, () => {
			expect(evaluateAssertions(evalCase, makeResult(evalCase.id)).filter((assertion) => !assertion.passed)).toEqual([]);
		});
		test(`${evalCase.id}: rejects a direct call, extra searches, other tools, failed loads and wrong arguments`, () => {
			const direct = makeResult(evalCase.id, 0);
			expect(evalCase.validate!(direct).length).toBeGreaterThan(0);
			expect(evalCase.validate!(makeResult(evalCase.id, 3)).length).toBeGreaterThan(0);
			const other = makeResult(evalCase.id);
			other.events.unshift({ type: "tool_call", toolName: "read", toolCallId: "read", input: {} });
			expect(evalCase.validate!(other).length).toBeGreaterThan(0);
			const failed = makeResult(evalCase.id);
			failed.events[1]!.isError = true;
			expect(evalCase.validate!(failed).length).toBeGreaterThan(0);
			const wrong = makeResult(evalCase.id);
			wrong.events[2]!.input = { action: "search", query: "x" };
			expect(evalCase.validate!(wrong).length).toBeGreaterThan(0);
			expect(evalCase.validate!({ ...makeResult(evalCase.id), events: [] }).length).toBeGreaterThan(0);
		});
	}
});
