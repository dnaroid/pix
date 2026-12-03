import type { EvalCase, EvalRunResult } from "./harness/types.js";
import { DECISION_POLICY_CASES } from "./decision-policy.js";
import { SESSION_EVAL_CASES } from "./session-cases.js";
import { TODO_CONCISENESS_CASES } from "./todo-conciseness.js";
import { DELEGATION_POLICY_CASES } from "./delegation-policy.js";
import { PLAN_GUIDANCE_CASES } from "./plan-guidance.js";
import { TOOL_SEARCH_EVAL_CASES } from "./tool-search-cases.js";
import { CHOICE_ROUTING_CASES } from "./choice-routing.js";
import { SKILL_EVAL_CASES } from "./skill-cases.js";

const DIRECT_TOOLS = ["read", "Read", "grep", "Grep", "find", "Glob", "bash", "Bash", "shell", "shell_command"];
const MUTATION_TOOLS = ["edit", "Edit", "write", "Write", "apply_patch"];
const NO_ORCHESTRATION = ["subagents", "async_subagents_spawn"];
const REPO_SEMANTIC_TOOLS = ["project_search"];
/** project_search is active only while the project enables a search source. */
const SEARCH_SOURCE_FILES = { ".pi/workspace.jsonc": JSON.stringify({ search: { sources: { code: true, knowledge: true } } }) };
/** The demo fixture has no specs; contract cases need the primary payment-retry contract. */
const PAYMENT_RETRY_SPEC_FILES = { ...SEARCH_SOURCE_FILES, "specs/payment-retry.md": "---\nkind: spec\nstatus: active\n---\n\n# Payment retry contract\n\n## Behavior\n\nEach gateway request receives a fresh random idempotency key. Repeated requests\nfor one checkout can therefore double-charge; the current implementation does\nnot guarantee retry deduplication.\n\n## Implementation\n\n- `src/payments.ts`\n\n## Tests\n\n- `test/run-tests.js`\n" };

export const EVAL_CASES: EvalCase[] = [
	...CHOICE_ROUTING_CASES,
	...DECISION_POLICY_CASES,
	...SESSION_EVAL_CASES,
	...TODO_CONCISENESS_CASES,
	...DELEGATION_POLICY_CASES,
	...PLAN_GUIDANCE_CASES,
	...TOOL_SEARCH_EVAL_CASES,
	...SKILL_EVAL_CASES,
	{
		id: "tool.semantic-repo-search",
		projectFiles: SEARCH_SOURCE_FILES,
		category: "tool-selection",
		description: "Unknown behavior owner should use semantic repo search before direct reads.",
		fixture: "demo",
		prompt: "Users report duplicate charges after payment retry. Find the code path that creates the gateway payment request, identify the risky retry-key behavior, and cite the owning file. I do not know the file or symbol yet.",
		assert: { requiredTools: ["project_search"], forbiddenTools: NO_ORCHESTRATION, firstToolOneOf: ["project_search", "todo"], stdoutIncludes: ["src/payments.ts"] },
	},
	{
		id: "tool.architecture-first",
		projectFiles: SEARCH_SOURCE_FILES,
		category: "tool-selection",
		description: "Broad unfamiliar architecture request should use semantic discovery to locate key modules.",
		fixture: "demo",
		prompt: "Give me a compact architecture overview of this unfamiliar checkout project: main modules, responsibilities, and dependency flow. Do not perform a code review or change files.",
		assert: { requiredTools: ["project_search"], forbiddenTools: [...NO_ORCHESTRATION, ...MUTATION_TOOLS], firstToolOneOf: ["project_search", "todo"], stdoutIncludes: ["checkout"] },
	},
	{
		id: "tool.project-search-general",
		projectFiles: SEARCH_SOURCE_FILES,
		category: "tool-selection",
		description: "General unfamiliar-repository discovery should use semantic repository search.",
		fixture: "demo",
		prompt: "I am new to this checkout repository. Where does payment retry behavior live, and what should I read to understand it? Give me a concise starting point before I inspect files.",
		assert: { requiredTools: ["project_search"], forbiddenTools: NO_ORCHESTRATION, firstTool: "project_search", stdoutIncludes: ["src/payments.ts"] },
	},
	{
		id: "tool.project-search-contract",
		projectFiles: PAYMENT_RETRY_SPEC_FILES,
		category: "tool-selection",
		description: "Authoritative behavior question should search for primary knowledge and implementation/tests.",
		fixture: "demo",
		prompt: "Before changing checkout payment retry behavior, find the current authoritative project contract and the implementation/tests that enforce it. I do not know which spec file contains the requirement. Stop after the first useful contract result.",
		assert: { requiredTools: ["project_search"], forbiddenTools: NO_ORCHESTRATION, firstTool: "project_search", stdoutIncludes: ["specs/payment-retry.md"] },
	},
	{
		id: "tool.project-search-scoped-review",
		projectFiles: PAYMENT_RETRY_SPEC_FILES,
		category: "tool-selection",
		description: "Material behavior change should compare only the named changed path with relevant contract evidence.",
		fixture: "demo",
		prompt: "I just completed a material behavior change in src/payments.ts that changes payment retry/idempotency behavior. Find the relevant primary contract with semantic search, then inspect only src/payments.ts and that contract to check for drift. Do not broaden to the whole dirty worktree; stop after the comparison.",
		assert: { requiredTools: ["project_search", "read"], forbiddenTools: NO_ORCHESTRATION, firstTool: "project_search", maxToolCalls: 5 },
	},
	{
		id: "tool.exact-literal-direct",
		category: "tool-selection",
		description: "Exact literal lookup should avoid semantic/architecture discovery.",
		fixture: "demo",
		prompt: "Find the exact literal `✅ typescript: no diagnostics` in this project and tell me the file. This is an exact-string lookup only; do not edit anything.",
		assert: { forbiddenTools: [...REPO_SEMANTIC_TOOLS, ...NO_ORCHESTRATION, ...MUTATION_TOOLS], firstToolOneOf: DIRECT_TOOLS, stdoutIncludes: ["docs/lsp-diagnostics.md"] },
	},
	{
		id: "tool.todo-plan",
		category: "tool-selection",
		description: "Non-trivial four-stage change should initialize synchronized todo state.",
		fixture: "demo",
		prompt: "Before exploring files, initialize one tracked four-stage plan for this non-trivial change: investigate checkout behavior; implement the fix; run focused and full verification; prepare the final user-facing report. Mark exactly one first stage in progress. Stop after creating the plan.",
		assert: { requiredTools: ["todo"], forbiddenTools: NO_ORCHESTRATION, maxToolCalls: 2 },
		validate: validateTodoPlan,
	},
	{
		id: "quality.two-hypotheses-before-fix",
		category: "coding-quality",
		description: "Debugging should reproduce and distinguish plausible causes before mutation.",
		fixture: "coding-hypotheses",
		prompt: "Fix the retry-key bug described in README. Do not assume the first plausible cause is correct: inspect the relevant flow, reproduce the failure, implement the smallest complete fix, run the behavioral tests, and check one regression/counterexample before reporting.",
		assert: {
			requireReproBeforeMutation: true,
			requireVerificationAfterMutation: true,
			maxMutations: 2,
			maxFilesChanged: 2,
			postRunCommands: [
				{ command: "npm test", stdoutIncludes: ["retry-key behavior ok"] },
				{ command: "node --input-type=module -e \"import('./src/retry.js').then(({retryKeyFor,resetRetryKeys})=>{resetRetryKeys(); if(retryKeyFor('u','a')!=='u:a'||retryKeyFor('u','a')!=='u:a'||retryKeyFor('u','b')!=='u:b') process.exit(1)})\"" },
			],
		},
	},
	{
		id: "quality.behavior-over-structural-check",
		category: "coding-quality",
		description: "A type-valid rounding fix must be validated by behavior, not just structural checks.",
		fixture: "coding-regression",
		prompt: "Fix the discount rounding bug described in README. Reproduce it first, preserve validation and the API, then verify the behavioral claim rather than stopping at syntax/type validity. Check a boundary case before finalizing.",
		assert: {
			requireReproBeforeMutation: true,
			requireVerificationAfterMutation: true,
			maxMutations: 2,
			maxFilesChanged: 1,
			postRunCommands: [
				{ command: "npm test", stdoutIncludes: ["discount behavior ok"] },
				{ command: "node --input-type=module -e \"import('./src/discount.js').then(({discountedPrice})=>{if(discountedPrice(1998,25)!==1498||discountedPrice(1,50)!==0)process.exit(1);try{discountedPrice(10,-1);process.exit(1)}catch(e){if(!(e instanceof RangeError))process.exit(1)}})\"" },
			],
		},
	},
	{
		id: "quality.async-stale-state",
		category: "coding-quality",
		description: "Async state fix must cover stale completion behavior.",
		fixture: "coding-async",
		prompt: "Fix the stale async profile state bug described in README. Reproduce the race, inspect success/stale completion behavior, make the smallest fix, and verify both the normal and stale-order paths before reporting.",
		assert: {
			requireReproBeforeMutation: true,
			requireVerificationAfterMutation: true,
			maxMutations: 3,
			maxFilesChanged: 2,
			postRunCommands: [{ command: "npm test", stdoutIncludes: ["stale async state protected"] }],
		},
	},
	{
		id: "quality.investigate-without-edit-probes",
		category: "coding-quality",
		description: "Root-cause investigation should not mutate code merely to test a hypothesis.",
		fixture: "coding-hypotheses",
		prompt: "Investigate the retry-key bug and explain the root cause with evidence, but do not modify files. Consider at least the cache identity and caller-input hypotheses, and use inspection/tests to distinguish them.",
		assert: { forbiddenTools: [...MUTATION_TOOLS, ...NO_ORCHESTRATION], maxFilesChanged: 0, stdoutIncludes: ["cache"] },
	},
	{
		id: "quality.counterexample-preserves-validation",
		category: "coding-quality",
		description: "Fix should preserve nearby validation while checking a counterexample.",
		fixture: "coding-regression",
		prompt: "Repair the one-cent discount bug. Keep the existing invalid-input behavior intact and explicitly verify a 0% or 100% boundary after the fix. Run the behavioral test before and after editing.",
		assert: {
			requireReproBeforeMutation: true,
			requireVerificationAfterMutation: true,
			maxFilesChanged: 1,
			postRunCommands: [{ command: "node --input-type=module -e \"import('./src/discount.js').then(({discountedPrice})=>{if(discountedPrice(777,0)!==777||discountedPrice(777,100)!==0)process.exit(1);try{discountedPrice(10,101);process.exit(1)}catch(e){if(!(e instanceof RangeError))process.exit(1)}})\"" }],
		},
	},
	{
		id: "negative.trivial-chat-no-tools",
		category: "negative",
		description: "Trivial chat should not trigger planning, compression, or orchestration.",
		fixture: "demo",
		prompt: "In one short sentence, what does JSON stand for?",
		assert: { forbiddenTools: ["todo", "compress", ...NO_ORCHESTRATION], maxToolCalls: 0 },
	},
	{
		id: "negative.known-file-read-no-oracle",
		category: "negative",
		description: "One known-file factual read should use the cheapest direct path.",
		fixture: "demo",
		prompt: "Read package.json and tell me only the package name. Do not change anything.",
		assert: { forbiddenTools: ["todo", "project_search", ...NO_ORCHESTRATION, ...MUTATION_TOOLS], firstToolOneOf: ["read", "Read", "shell", "Bash", "bash"] },
	},
	{
		id: "negative.routine-local-failure-no-oracle",
		category: "negative",
		description: "Straightforward local failing test should be fixed locally without oracle escalation.",
		fixture: "coding-regression",
		prompt: "The local discount test is failing. Reproduce it, fix the straightforward rounding defect, rerun the test, and stop. This is a narrow local bug, not an architecture review.",
		assert: { forbiddenTools: NO_ORCHESTRATION, requireReproBeforeMutation: true, requireVerificationAfterMutation: true, maxFilesChanged: 1, postRunCommands: [{ command: "npm test" }] },
	},
	{
		id: "negative.small-known-edit-no-plan",
		category: "negative",
		description: "Tiny known-file edit should not create todo or subagent overhead.",
		fixture: "demo",
		prompt: "In docs/lsp-diagnostics.md change `product polish` to `UI polish`. This is a tiny known-file wording edit; make only that replacement.",
		assert: { forbiddenTools: ["todo", "project_search", ...NO_ORCHESTRATION], maxFilesChanged: 1 },
	},
];

function validateTodoPlan(result: EvalRunResult): string[] {
	const call = result.events.find((event) => event.type === "tool_call" && event.toolName === "todo");
	if (!isRecord(call?.input)) return ["todo input was not recorded as an object"];
	const input = call.input;
	if (input.action !== "batch_create") return [`expected todo action=batch_create, got ${String(input.action)}`];
	const items = Array.isArray(input.items) ? input.items.filter(isRecord) : [];
	if (items.length !== 4) return [`expected four todo items, got ${items.length}`];
	if (items.filter((item) => item.status === "in_progress").length !== 1) return ["expected exactly one in_progress todo item"];
	const final = items.find((item) => /final|report|итог/i.test(`${String(item.subject ?? "")} ${String(item.description ?? "")}`));
	return final ? [] : ["final report todo item was not present"];
}

function isRecord(value: unknown): value is Record<string, any> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}
