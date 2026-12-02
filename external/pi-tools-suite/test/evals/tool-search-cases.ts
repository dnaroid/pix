import type { EvalCase, EvalEvent, EvalRunResult } from "./harness/types.js";

/** Gate B: with the opt-in tool-search module, rare tools must be found and called on demand. */
const TOOL_SEARCH_CONFIG = { ".pi/pi-tools-suite.jsonc": JSON.stringify({ modules: { "tool-search": true } }) };
const MAX_SEARCHES = 2;

export const TOOL_SEARCH_EVAL_CASES: EvalCase[] = [
	toolSearchCase(
		"toolsearch.session-name-set",
		"A rename request must load the deferred session tool and set the requested title.",
		"Rename this conversation to Checkout retry audit. Do not inspect files or change anything else. Stop immediately after renaming it.",
		"session",
		(input) => input.action === "name" && input.name === "Checkout retry audit",
	),
	toolSearchCase(
		"toolsearch.session-recovery-overview",
		"Lost context without a phrase must load the deferred session tool and start with overview.",
		"My working context was aggressively compressed and I no longer remember the task. I have no reliable phrase to search for. Use the appropriate raw-session recovery tool first and stop immediately after that first recovery call.",
		"session",
		(input) => input.action === "overview",
	),
	{
		...toolSearchCase(
			"toolsearch.web-search",
			"A current public-web question must load the deferred web_search tool.",
			"What is the latest stable Node.js release right now? This needs current public web information, not repository files. Search the web once and stop.",
			"web_search",
			(input) => typeof input.query === "string" && /node/i.test(input.query),
		),
		// Selection is the contract; no network request is made.
		stopAtTools: ["web_search"],
	},
];

function toolSearchCase(id: string, description: string, prompt: string, target: string, check: (input: Record<string, unknown>) => boolean): EvalCase {
	return {
		id, description, prompt,
		category: "tool-selection",
		fixture: "demo",
		projectFiles: TOOL_SEARCH_CONFIG,
		assert: { firstTool: "tool_search", requiredTools: ["tool_search", target], maxToolCalls: MAX_SEARCHES + 1, maxFilesChanged: 0 },
		validate: (result) => validateToolSearchLoad(result, target, check),
	};
}

export function validateToolSearchLoad(result: EvalRunResult, target: string, check: (input: Record<string, unknown>) => boolean): string[] {
	const calls = result.events.filter((event) => event.type === "tool_call");
	const targetIndex = calls.findIndex((call) => call.toolName === target);
	if (targetIndex < 0) return [`${target} was never called.`];
	const before = calls.slice(0, targetIndex);
	if (before.length === 0 || before.some((call) => call.toolName !== "tool_search")) return [`Only tool_search may precede ${target}.`];
	if (before.length > MAX_SEARCHES) return [`At most ${MAX_SEARCHES} tool_search calls may precede ${target}.`];
	for (const call of before) {
		if (resultFor(result.events, call)?.isError !== false) return ["Every tool_search call must have one successful result."];
	}
	const call = calls[targetIndex]!;
	const input = call.input !== null && typeof call.input === "object" && !Array.isArray(call.input) ? call.input as Record<string, unknown> : undefined;
	if (!input || !check(input)) return [`${target} arguments do not match the request.`];
	// A stop-at-tools boundary records the selection without executing it.
	if (target !== "web_search" && resultFor(result.events, call)?.isError !== false) return [`${target} must run successfully after loading.`];
	return [];
}

function resultFor(events: EvalEvent[], call: EvalEvent): EvalEvent | undefined {
	const results = events.filter((event) => event.type === "tool_result" && event.toolCallId === call.toolCallId);
	return results.length === 1 ? results[0] : undefined;
}
