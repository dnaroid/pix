// ---------------------------------------------------------------------------
// Dynamic Context Pruning (DCP) — PI extension prompts
// ---------------------------------------------------------------------------
// All prompt text is exported as plain strings so the extension index can
// reference them by name without executing any logic here.
// ---------------------------------------------------------------------------

/**
 * Appended to the existing system prompt when DCP is enabled (automatic mode).
 * Holds only the when-to-compress policy; summary/ID rules live in the tool
 * description so they are not duplicated per request.
 */
export const SYSTEM_PROMPT = `
\`compress\` frees context from closed stale work (implementation, verification,
investigation, understood logs). Low context usage alone does not
require compression; do not compress active work. Batch closed stages, not each
small result; rewrite prior summaries only for correction or context-limit recovery.
Compression can invalidate prompt caches; skip optional near-finish housekeeping.
Context-limit recovery and user requests take priority. Never output
\`mNNN\`/\`bN\` IDs or \`<dcp-system-reminder>\` tags.
`.trim()

/**
 * Appended to the DCP system prompt: tells the agent whether an omitted
 * \`summary\` is written by a configured summarizer model or falls back to the
 * deterministic extractive record (which is far weaker than an agent summary).
 */
export const SUMMARY_AUTHORING_SELF = `
No DCP summarizer: always write the \`compress\` \`summary\`; omitting it yields a
coarse extractive record.
`.trim()

export const SUMMARY_AUTHORING_DELEGATED = `
A DCP summarizer is configured: you may omit the \`compress\` \`summary\`.
`.trim()

/**
 * Used as the \`description\` field when registering the \`compress\` tool.
 */
export const COMPRESS_RANGE_DESCRIPTION = `Replace closed stale context with continuation summaries.

SUMMARY: COMPLETE FOR CONTINUATION, not a transcript: requirements, decisions,
files/symbols, exact errors that are still actionable, verification,
operation IDs, next steps. If unfinished, include
\`Active objective\` and \`Next step\`. Do not infer, invent, or add facts; keep
UNKNOWN outcomes. Omit long raw code/JSON/diffs/logs; drop incidental log lines
silently.

Use only visible IDs; IDs may be sparse. Do not invent IDs.
For \`ranges\`, never split a tool group: include the calling assistant and all its
tool results, including parallel calls. Use \`messages\` for one large stale message.

BLOCKS: keep \`<protect>\` text verbatim; \`(bN)\` keeps a prior summary verbatim.
Read session entry_id="dcp:bN" before reusing its actions; never blindly retry
UNKNOWN outcomes.

Non-positive gain is rejected and does not satisfy a reminder.`

/**
 * Injected into messages when context usage exceeds maxContextPercent.
 * nudgeForce = "strong" — emergency recovery tone.
 */
export const CONTEXT_LIMIT_NUDGE_STRONG = `<dcp-system-reminder>
CRITICAL WARNING: MAX CONTEXT LIMIT REACHED
You MUST use the \`compress\` tool now, after any critical atomic step. Prefer one
large, older, closed high-yield range; split only for safety/summary quality. Keep
the newest active slice raw. Preserve user intent exactly and all state needed to
continue, but not full logs/code/diffs. Use current injected IDs; use \`messages\`
for one isolated large stale message.
</dcp-system-reminder>`

/**
 * Injected into messages when context usage exceeds maxContextPercent.
 * nudgeForce = "soft" — high context-pressure tone.
 */
export const CONTEXT_LIMIT_NUDGE_SOFT = `<dcp-system-reminder>
ACTION REQUIRED: Context usage is high.
Before more exploration, compress a high-yield older closed slice if one is safe
and useful. Keep active/tiny slices raw; understood logs/search/read output are
good candidates. Batch independent ranges; use message-mode compression for one
large stale message. If nothing is cleanly closed, continue with the next atomic
step and re-check later.
</dcp-system-reminder>`

/**
 * Injected as a lightweight reminder between minContextPercent and maxContextPercent
 * at the configured nudgeFrequency cadence.
 */
export const TURN_NUDGE = `<dcp-system-reminder>
CONTEXT CHECK: Evaluate whether compression would materially improve the live context.
Compress only a non-trivial closed stale slice that no longer needs verbatim text,
especially before another large tool batch. Do not compress just because a small
slice closed. Prefer closed ranges; use message-mode compression for an isolated
large stale message. Keep active context uncompressed.
</dcp-system-reminder>`

/**
 * Injected after iterationNudgeThreshold tool calls since the last user message.
 */
export const ITERATION_NUDGE = `<dcp-system-reminder>
CONTEXT CHECK: You've been iterating for a while after the last user message.
Before another large tool batch, compress completed non-trivial work that no longer
needs raw detail. Prefer closed ranges; use message-mode compression for an
isolated large stale message. If only small or still-needed ranges are closed,
continue the next atomic step and re-check later.
</dcp-system-reminder>`

/**
 * Replaces SYSTEM_PROMPT when manualMode.enabled = true.
 * The agent should NOT proactively compress — only compress when explicitly
 * requested by the user or when a context-limit nudge fires.
 */
export const MANUAL_MODE_SYSTEM_PROMPT = `
DCP manual mode: Do NOT proactively compress. Use \`compress\` only when the user
explicitly asks or a \`<dcp-system-reminder>\` requires context-limit recovery.
Preserve user intent precisely. Do not compress active, still-needed context.
Injected DCP IDs and reminder tags are metadata; never output them.
`.trim()
