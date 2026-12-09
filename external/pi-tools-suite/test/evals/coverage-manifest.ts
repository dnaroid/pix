import { SESSION_EVAL_CASES } from "./session-cases.js";
import { TODO_CONCISENESS_CASES } from "./todo-conciseness.js";
import { CHOICE_ROUTING_CASES } from "./choice-routing.js";
import { TOOL_SEARCH_EVAL_CASES } from "./tool-search-cases.js";
import { SKILL_EVAL_CASES } from "./skill-cases.js";

const SESSION_LIVE_IDS = SESSION_EVAL_CASES.map((evalCase) => evalCase.id);
const TOOL_SEARCH_LIVE_IDS = TOOL_SEARCH_EVAL_CASES.map((evalCase) => evalCase.id);
const TODO_CONCISE_IDS = TODO_CONCISENESS_CASES.map((evalCase) => evalCase.id);

export type EvalCoverageEntry = {
	deterministic: string[];
	live?: string[];
};

export const EXTENSION_EVAL_COVERAGE: Record<string, EvalCoverageEntry> = {
	"audio-analyze": { deterministic: ["test/audio-analyze.test.ts"] },
	codemode: { deterministic: ["test/codemode.test.ts", "test/codemode-sdk.case.ts"] },
	brainstorm: { deterministic: ["test/brainstorm/council-config.test.ts", "test/brainstorm/council-protocol.test.ts", "test/brainstorm/council-prompts.test.ts", "test/brainstorm/extension.test.ts"] },
	"coding-discipline": { deterministic: ["test/coding-discipline.test.ts"], live: ["quality.two-hypotheses-before-fix", "quality.behavior-over-structural-check", "quality.async-stale-state"] },
	"async-subagents": { deterministic: ["test/async-subagents/core.test.ts", "test/async-subagents/tools.test.ts", "test/async-subagents/ui.test.ts", "test/async-subagents/retired-roles.test.ts", "test/evals/delegation-policy.test.ts", "test/evals/decision-policy.test.ts"], live: ["orchestration.size-alone-stays-parent", "orchestration.keeps-tiny-edit", "orchestration.explicit-implementation", "orchestration.architecture-advice-first", "orchestration.large-mechanical", "decision.auditor-accepts-no-record", "decision.auditor-escalates-missing-record"] },
	"background-shell": { deterministic: ["test/background-shell.test.ts", "test/background-shell-tools.test.ts"] },
	"telegram-bridge": { deterministic: ["test/telegram-bridge.test.ts", "test/telegram-menu.test.ts", "test/telegram-notifications.test.ts"] },
	"lsp": { deterministic: ["test/lsp.test.ts"] },
	"comment-checker": { deterministic: ["test/comment-checker.test.ts"] },
	"code-health": { deterministic: ["test/code-health.test.ts"] },
	session: { deterministic: ["test/session-name.test.ts", "test/session-recovery.test.ts", "test/session.test.ts", "test/evals/session-cases.test.ts"], live: SESSION_LIVE_IDS },
	"project-search": { deterministic: ["test/project-search.test.ts", "test/evals/decision-policy.test.ts"], live: ["tool.semantic-repo-search", "tool.architecture-first", "tool.project-search-general", "tool.project-search-contract", "tool.project-search-scoped-review", "decision.bugfix-no-record", "decision.ux-no-record", "decision.model-no-record", "decision.costly-choice-record", "decision.existing-record-link", "decision.explicit-request-record"] },
	"project-tasks": { deterministic: ["test/project-tasks.test.ts"] },
	"antigravity-auth": { deterministic: ["test/antigravity-auth.test.ts"] },
	"opencode-import": { deterministic: ["test/opencode-import.test.ts"] },
	"question": { deterministic: ["test/native-pi-tui.test.ts", "test/evals/choice-routing.test.ts"], live: CHOICE_ROUTING_CASES.map((evalCase) => evalCase.id) },
	"todo": { deterministic: ["test/todo.test.ts", "test/todo-persistence-e2e.test.ts", "test/evals/todo-conciseness.test.ts"], live: ["tool.todo-plan", ...TODO_CONCISE_IDS, "negative.trivial-chat-no-tools"] },
	"model-tools": { deterministic: ["test/model-tools.test.ts", "test/model-tools-skills-prompt.test.ts", "test/evals/skill-cases.test.ts"], live: ["tool.exact-literal-direct", "negative.small-known-edit-no-plan", ...SKILL_EVAL_CASES.map((evalCase) => evalCase.id)] },
	"tool-search": { deterministic: ["test/tool-search.test.ts", "test/deferred-exposure-sdk.test.ts", "test/evals/tool-search-cases.test.ts"], live: TOOL_SEARCH_LIVE_IDS },
	"usage": { deterministic: ["test/evals/extension-contracts.test.ts"] },
	"web-search": { deterministic: ["test/web-search.test.ts"] },
	"truncation-metadata-normalizer": { deterministic: ["test/truncation-metadata-normalizer.test.ts", "test/config.test.ts"] },
	"dcp": { deterministic: ["test/dcp-prompts.test.ts", "test/compress-pruner.test.ts", "test/dcp-journal.test.ts", "test/dcp-journal-lifecycle.test.ts"] },
	"prompt-commands": { deterministic: ["test/evals/extension-contracts.test.ts"] },
	"credential-firewall": { deterministic: ["test/credential-firewall.test.ts"] },
	"codex-reasoning-fix": { deterministic: ["test/codex-reasoning-fix.test.ts"] },
	"historical-thinking-prune": { deterministic: ["test/historical-thinking-prune.test.ts"] },
	"claude-code-provider": {
		deterministic: [
			"test/claude-code-provider/image-count.test.ts",
			"test/claude-code-provider/image-read-provider.test.ts",
			"test/claude-code-provider/image-read-recovery.test.ts",
		],
	},
};

export const TOOL_EVAL_COVERAGE: Record<string, EvalCoverageEntry> = {
	audio_analyze: { deterministic: ["test/audio-analyze.test.ts"] },
	codemode: { deterministic: ["test/codemode.test.ts", "test/codemode-sdk.case.ts"] },
	lookup: { deterministic: ["test/coding-discipline.test.ts"] },
	subagents: { deterministic: ["test/async-subagents/tools.test.ts", "test/evals/delegation-policy.test.ts"], live: ["orchestration.explicit-implementation", "orchestration.size-alone-stays-parent"] },
	async_subagents_spawn: { deterministic: ["test/async-subagents/tools.test.ts"] },
	async_subagents_status: { deterministic: ["test/async-subagents/tools.test.ts"] },
	async_subagents_wait: { deterministic: ["test/async-subagents/tools.test.ts"] },
	async_subagents_result: { deterministic: ["test/async-subagents/tools.test.ts"] },
	async_subagents_send: { deterministic: ["test/async-subagents/send.test.ts"] },
	async_subagents_stop: { deterministic: ["test/async-subagents/tools.test.ts"] },
	async_subagents_cleanup: { deterministic: ["test/async-subagents/tools.test.ts"] },
	project_search: { deterministic: ["test/project-search.test.ts", "test/async-subagents/repo-tools.test.ts", "test/evals/decision-policy.test.ts"], live: ["tool.semantic-repo-search", "tool.architecture-first", "tool.project-search-general", "tool.project-search-contract", "tool.project-search-scoped-review"] },
	project_tasks: { deterministic: ["test/project-tasks.test.ts"] },
	todo: { deterministic: ["test/todo.test.ts", "test/evals/todo-conciseness.test.ts"], live: ["tool.todo-plan", ...TODO_CONCISE_IDS] },
	session: { deterministic: ["test/session-name.test.ts", "test/session-recovery.test.ts", "test/session.test.ts", "test/codemode-sdk.case.ts", "test/evals/session-cases.test.ts"], live: SESSION_LIVE_IDS },
	web_search: { deterministic: ["test/web-search.test.ts"] },
	web_fetch: { deterministic: ["test/web-search.test.ts"] },
	Read: { deterministic: ["test/model-tools.test.ts"] },
	Edit: { deterministic: ["test/model-tools.test.ts"] },
	Write: { deterministic: ["test/model-tools.test.ts"] },
	Bash: { deterministic: ["test/model-tools.test.ts"] },
	Grep: { deterministic: ["test/model-tools.test.ts"] },
	Glob: { deterministic: ["test/model-tools.test.ts"] },
	shell: { deterministic: ["test/model-tools.test.ts"] },
	apply_patch: { deterministic: ["test/model-tools.test.ts"] },
	compress: { deterministic: ["test/compress-pruner.test.ts"], live: ["negative.trivial-chat-no-tools"] },
};
