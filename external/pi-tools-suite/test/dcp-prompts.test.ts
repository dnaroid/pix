import { describe, expect, test } from "bun:test";
import {
	COMPRESS_RANGE_DESCRIPTION,
	CONTEXT_LIMIT_NUDGE_SOFT,
	CONTEXT_LIMIT_NUDGE_STRONG,
	ITERATION_NUDGE,
	MANUAL_MODE_SYSTEM_PROMPT,
	SUMMARY_AUTHORING_DELEGATED,
	SUMMARY_AUTHORING_SELF,
	SYSTEM_PROMPT,
	TURN_NUDGE,
} from "../src/dcp/prompts.js";

describe("DCP prompt contracts", () => {
	test("cache guidance is qualitative and subordinate to recovery and manual requests", () => {
		expect(SYSTEM_PROMPT).toContain("invalidate prompt caches");
		expect(SYSTEM_PROMPT).toContain("skip optional near-finish housekeeping");
		expect(SYSTEM_PROMPT).toContain("Context-limit recovery and user requests take priority");
		for (const prompt of [COMPRESS_RANGE_DESCRIPTION, TURN_NUDGE, ITERATION_NUDGE]) {
			expect(prompt).not.toContain("invalidate prompt caches");
		}
		expect(CONTEXT_LIMIT_NUDGE_STRONG).toContain("MUST use the `compress` tool now");
		expect(MANUAL_MODE_SYSTEM_PROMPT).toMatch(/user\s+explicitly asks/);
	});

	test("normal mode batches new closed stages without routinely rewriting prior summaries", () => {
		expect(SYSTEM_PROMPT).toContain("Batch closed stages");
		expect(SYSTEM_PROMPT).toMatch(/not each\s+small result/);
		expect(SYSTEM_PROMPT).toMatch(/rewrite prior summaries only for correction or context-limit recovery/);
		for (const prompt of [COMPRESS_RANGE_DESCRIPTION, TURN_NUDGE, ITERATION_NUDGE, MANUAL_MODE_SYSTEM_PROMPT]) {
			expect(prompt).not.toContain("Batch closed stages");
		}
	});

	test("normal mode ties proactive compression to meaningful pressure and closed work", () => {
		expect(SYSTEM_PROMPT).toMatch(/Low context usage alone does not\s+require compression/);
		expect(SYSTEM_PROMPT).toContain("implementation, verification");
		expect(SYSTEM_PROMPT).toContain("do not compress active work");
		// Summary-quality rules live once, in the compress tool description.
		expect(SYSTEM_PROMPT).not.toContain("COMPLETE FOR CONTINUATION");
		expect(COMPRESS_RANGE_DESCRIPTION).toContain("next steps");
		expect(COMPRESS_RANGE_DESCRIPTION).toContain("Do not infer, invent, or add facts");
	});

	test("manual mode forbids unsolicited housekeeping but retains summary quality rules", () => {
		expect(MANUAL_MODE_SYSTEM_PROMPT).toContain("Do NOT proactively compress");
		expect(MANUAL_MODE_SYSTEM_PROMPT).toMatch(/user\s+explicitly asks/);
		expect(MANUAL_MODE_SYSTEM_PROMPT).toContain("context-limit recovery");
		expect(MANUAL_MODE_SYSTEM_PROMPT).toMatch(/Preserve user\s+intent precisely/);
		expect(MANUAL_MODE_SYSTEM_PROMPT).toContain("Do not compress active, still-needed context");
	});

	test("strong and soft reminders preserve their distinct urgency boundaries", () => {
		expect(CONTEXT_LIMIT_NUDGE_STRONG).toContain("MUST use the `compress` tool now");
		expect(CONTEXT_LIMIT_NUDGE_STRONG).toMatch(/Prefer one\s+large, older, closed high-yield range/);
		expect(CONTEXT_LIMIT_NUDGE_STRONG).toContain("Preserve user intent exactly");

		expect(CONTEXT_LIMIT_NUDGE_SOFT).toContain("compress a high-yield older closed slice if one is safe");
		expect(CONTEXT_LIMIT_NUDGE_SOFT).toContain("If nothing is cleanly closed");
		expect(CONTEXT_LIMIT_NUDGE_SOFT).toMatch(/continue with the next atomic\s+step/);
	});

	test("routine reminders reject low-value compression and protect active context", () => {
		for (const reminder of [TURN_NUDGE, ITERATION_NUDGE]) {
			expect(reminder).toContain("closed");
			expect(reminder).toContain("large");
			expect(reminder).toContain("message-mode compression");
		}
		expect(TURN_NUDGE).toMatch(/Do not compress just because a small\s+slice closed/);
		expect(TURN_NUDGE).toContain("Keep active context uncompressed");
		expect(ITERATION_NUDGE).toContain("If only small or still-needed ranges are closed");
	});

	test("compress tool contract preserves continuation state and safe boundaries", () => {
		expect(COMPRESS_RANGE_DESCRIPTION).toContain("COMPLETE FOR CONTINUATION");
		expect(COMPRESS_RANGE_DESCRIPTION).toContain("Active objective");
		expect(COMPRESS_RANGE_DESCRIPTION).toMatch(/`Next\s+step`/);
		expect(COMPRESS_RANGE_DESCRIPTION).toMatch(/exact\s+errors that are still actionable/);
		expect(COMPRESS_RANGE_DESCRIPTION).toContain("Do not infer, invent, or add facts");
		expect(COMPRESS_RANGE_DESCRIPTION).toContain("Omit long raw code/JSON/diffs/logs");
		expect(COMPRESS_RANGE_DESCRIPTION).toContain("drop incidental log lines");
		expect(COMPRESS_RANGE_DESCRIPTION).toMatch(/Use\s+`messages` for one large stale message/);
		expect(COMPRESS_RANGE_DESCRIPTION).toContain("Do not invent IDs");
		expect(COMPRESS_RANGE_DESCRIPTION).toMatch(/For\s+`ranges`, never split a tool group/);
		expect(COMPRESS_RANGE_DESCRIPTION).toMatch(/the calling assistant and all its\s+tool results, including parallel calls/);
		expect(COMPRESS_RANGE_DESCRIPTION).toContain("Use only visible IDs");
		expect(COMPRESS_RANGE_DESCRIPTION).toContain("IDs may be sparse");
	});

	test("rollup guidance does not require recursive summaries or mistake a partial commit for relief", () => {
		expect(COMPRESS_RANGE_DESCRIPTION).toContain("`(bN)` keeps a prior summary verbatim");
		expect(COMPRESS_RANGE_DESCRIPTION).not.toContain("Include every required block placeholder exactly once");
		expect(COMPRESS_RANGE_DESCRIPTION).toContain("Non-positive gain is rejected");
		expect(COMPRESS_RANGE_DESCRIPTION).toContain("does not satisfy a reminder");
		expect(COMPRESS_RANGE_DESCRIPTION).toContain('entry_id="dcp:bN"');
	});

	test("summary authoring defaults to the agent unless a summarizer model is configured", () => {
		expect(COMPRESS_RANGE_DESCRIPTION).not.toContain("Normally omit");
		expect(SUMMARY_AUTHORING_SELF).toContain("always write the `compress` `summary`");
		expect(SUMMARY_AUTHORING_SELF).toContain("coarse extractive record");
		expect(SUMMARY_AUTHORING_DELEGATED).toContain("may omit the `compress` `summary`");
	});
});
