export type AgentStrategyName = "parallel-first" | "deep-work" | "escalation-aware" | "cost-aware-orchestrator";

export interface AgentStrategyOptions {
	modelRef?: string;
	customPrompt?: boolean;
	env?: NodeJS.ProcessEnv;
}

/** Canonical delegation policy, emitted once in the subagents tool description. */
export const SUBAGENT_DELEGATION_GUIDANCE = "For non-UI work, do the shortest parent pass needed to resolve intent and the main causal path. Write code in the parent by default. Delegate implementation only on an explicit user request to delegate/parallelize/split work, a concrete capability gap that needs a stronger worker, or sufficiently large prescribed mechanical work with deterministic checks and an expected net saving. Task size, parallelism, isolation, token price, or worker availability alone do not justify delegation. For difficult architecture, seek a bounded read-only oracle opinion first, then implement in the parent. Before delegating implementation, settle cause, desired behavior and acceptance criteria. Delegate research only for a named uncertainty or independent evidence track. Keep planning, product/UX decisions, integration and the final answer in the parent. Mandatory UI QA, architectural review and final documentation maintenance remain exceptions. After spawning, continue independent work; wait only for a true dependency. If requirements change, stop or rescope affected workers."
	+ " Use implement-core only for approved capability-driven or explicitly requested implementation, mechanical only for large prescribed behavior-preserving transformations, not a few replacements. Do not route broad migrations or semantic test changes to mechanical; slice migrations with an early typecheck and focused regression; an incomplete or timed-out slice is not accepted work."
	+ " When oracle is present in the current role catalog and a complex architectural task changed code, use it as the independent post-implementation review gate before finalizing. Complex means consequential subsystem boundaries, core interfaces or cross-module lifecycle/persistence invariants; routine features, local fixes, mechanical edits and large diffs alone do not require oracle. Oracle also serves hard or high-stakes second opinions, not routine review or automatic escalation. Redirect a noisy command to a log instead of spawning an LLM."
	+ " Compare cost per accepted verified change, including failed attempts, review and rework, duplicated context, briefing and integration. For optional delegation, compare the remaining parent work, not the original task size, with that cost. If savings are unclear or costs are comparable, continue in the parent; this tie-breaker never overrides explicit user delegation or mandatory gates. Decide briefly, without a separate cost-estimation tool call or a verbose justification."
	+ " For oracle, omit spawn-level and task-level timeoutSeconds unless the user explicitly requests a different budget; retain the configured watchdog (3 hours by default). Bound scope instead: one question/invariant, exact task diff/paths and exclusions, not a repository-wide audit. A watchdog timeout means incomplete work, not proof of a provider stall; do not switch models automatically."
	+ " Write sub-agent briefs in English to save tokens. Preserve exact literals and required user-facing text; reply to the user in their language.";

export function agentStrategyPrompt(options: AgentStrategyOptions = {}): string | undefined {
	const env = options.env ?? process.env;
	const override = env.PI_AGENT_STRATEGY?.trim() || env.ASYNC_SUBAGENTS_AGENT_STRATEGY?.trim();
	if (/^(0|false|off|no|disabled|none)$/i.test(override ?? "")) return undefined;
	const allowCustom = env.PI_AGENT_STRATEGY_WITH_CUSTOM_PROMPT ?? env.ASYNC_SUBAGENTS_AGENT_STRATEGY_WITH_CUSTOM_PROMPT;
	if (options.customPrompt && !/^(1|true|on|yes|auto)$/i.test(allowCustom?.trim() ?? "")) return undefined;
	// Old strategy names remain accepted, but no longer cause hidden tier escalation.
	return `<agent_strategy name="cost-aware-orchestrator">
Worker briefing and integration guidance. Delegation triggers and mandatory gates are defined in the subagents tool description, not repeated here.

Give each worker a scoped task, necessary context, acceptance criteria, and a compact return contract. State shared context once; prefer exact paths/ranges and essential facts over copied files or repeated history across task, scope and parentObjective. Put task-specific discipline in the brief, not a new persona. Respect the configured worker budget; do not force the parent model or repeatedly retry with stronger workers. On a capability or reasoning blocker, collect the evidence and decide in the parent whether an oracle is justified.

Read compact results first and verify selectively; do not reload every source file or repeat the worker's whole investigation. Independent tracks may run in parallel; serialize overlapping edits. After spawning, continue available parent work; wait only when a child result blocks the next decision and no independent parent work remains. Keep delegated todo lifecycle synchronized, preserve active objective + next step via todo/DCP rules, and do not poll merely for progress.
</agent_strategy>`;
}

export function appendAgentStrategyPrompt(systemPrompt: string, strategyPrompt: string): string {
	const base = systemPrompt.trimEnd();
	return base ? `${base}\n\n${strategyPrompt}` : strategyPrompt;
}
