import { describe, expect, test } from "bun:test";
import { budgetProtectedToolFragments } from "../src/dcp/continuity-ledger.js";
import { continuityHash, expandContinuityReference } from "../src/dcp/continuity-reference.js";
import { DEFAULT_DCP_CONFIG } from "../src/dcp/defaults.js";
import { toolRecordContinuity } from "../src/dcp/protected-continuity.js";
import { createState, type CompressionProtectedFragment, type ToolRecord } from "../src/dcp/state.js";

const config = () => structuredClone(DEFAULT_DCP_CONFIG);

// Regression: session 01a2858f… had 52 active blocks, each under the 16 KiB
// per-block budget, so roll-ups copied ~47k tokens of receipts verbatim and
// never produced session references.
function fixture() {
	const state = createState();
	const fragments: CompressionProtectedFragment[] = [];
	const add = (record: ToolRecord) => {
		state.toolCalls.set(record.toolCallId, record);
		const decision = toolRecordContinuity(record, config());
		fragments.push({ kind: "tool", origin: `tool:${record.toolCallId}`, hash: continuityHash(decision.text!), text: decision.text!,
			representation: decision.mode === "digest" ? "digest" : "receipt", policyVersion: 3, minimumText: decision.minimumText,
			sourceHash: decision.sourceHash, sourceBytes: decision.sourceBytes });
	};
	const base = { inputFingerprint: "f", turnIndex: 0, tokenEstimate: 10 };
	for (let index = 0; index < 20; index++) {
		add({ ...base, toolCallId: `send-${index}`, toolName: "publish", inputArgs: { action: "send" }, timestamp: index + 1,
			isError: false, outputText: `Sent batch ${index}\nstatus: ok\n` });
	}
	add({ ...base, toolCallId: "remote", toolName: "publish", inputArgs: { action: "send" }, timestamp: 30, isError: true,
		outputText: "Timeout after submission\noperation_id: paid-42\n" });
	add({ ...base, toolCallId: "edit", toolName: "apply_patch", inputArgs: { patch: "*** Update File: src/changed.ts" }, timestamp: 31,
		isError: false, outputText: "Success\nM src/changed.ts\n" });
	return { state, fragments };
}

describe("roll-up continuity references", () => {
	test("under budget, ordinary blocks keep receipts inline", () => {
		const { state, fragments } = fixture();
		expect(budgetProtectedToolFragments(fragments, state, config())).toEqual(fragments);
	});

	test("roll-ups reference plain delivered receipts but keep failures and mutations inline", () => {
		const { state, fragments } = fixture();
		const bounded = budgetProtectedToolFragments(fragments, state, config(), { preferReferences: true });
		const bytes = (items: CompressionProtectedFragment[]) => items.reduce((sum, item) => sum + Buffer.byteLength(item.text), 0);
		expect(bytes(bounded)).toBeLessThan(bytes(fragments));
		const reference = bounded.find((item) => item.representation === "reference")!;
		expect(reference.continuitySources).toHaveLength(20);
		const inline = bounded.filter((item) => item.representation !== "reference").map((item) => item.text).join("\n");
		expect(inline).toContain("paid-42");
		expect(inline).toContain("src/changed.ts");
		expect(inline).not.toContain("tool:send-");
		const recovered = expandContinuityReference(reference, state, config()).map((item) => item.text).join("\n");
		for (let index = 0; index < 20; index++) expect(recovered).toContain(`tool:send-${index}`);
	});

	test("a preferred reference is never larger than the inline ledger", () => {
		const { state, fragments } = fixture();
		const single = fragments.slice(0, 1);
		expect(budgetProtectedToolFragments(single, state, config(), { preferReferences: true })).toEqual(single);
	});
});
