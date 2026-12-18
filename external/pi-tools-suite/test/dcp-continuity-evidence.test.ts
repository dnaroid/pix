import { describe, expect, test } from "bun:test";
import { evidenceReferences } from "../src/dcp/continuity-evidence.js";
import type { ToolRecord } from "../src/dcp/state.js";

function record(overrides: Partial<ToolRecord>): ToolRecord {
	return { toolCallId: "call-1", toolName: "codemode", inputArgs: {}, inputFingerprint: "f", isError: false,
		turnIndex: 0, timestamp: 1, tokenEstimate: 0, outputText: "", ...overrides };
}

describe("continuity evidence references", () => {
	test("nested calls of the same tool call collapse into a count", () => {
		const calls = Array.from({ length: 112 }, (_, index) => ({ id: `call-1/${index + 1}`, name: "read", status: "ok" }));
		calls.push({ id: "call-1/models.generateImages/1", name: "models.generateImages", status: "ok" });
		const refs = evidenceReferences(record({ outputDetails: { calls }, outputText: "id=call-1/7 done" }));
		expect(refs.join("; ")).not.toContain("call-1/1");
		expect(refs).toContain("status=ok");
		expect(refs).toContain("nested calls=113 (ids call-1/…)");
	});

	test("foreign IDs, operation IDs and artifact paths stay listed", () => {
		const refs = evidenceReferences(record({
			outputDetails: { calls: [{ id: "call-1/1", status: "ok" }], requestId: "request-42", agentId: "call-2/1" },
			outputText: "operation_id: payment-42\nsee .pi/artifacts/run/log.txt",
		}));
		expect(refs).toContain("requestId=request-42");
		expect(refs).toContain("agentId=call-2/1");
		expect(refs).toContain("operation_id: payment-42");
		expect(refs).toContain(".pi/artifacts/run/log.txt");
		expect(refs).toContain("nested calls=1 (ids call-1/…)");
	});

	test("no nested calls means no count line", () => {
		expect(evidenceReferences(record({ outputDetails: { status: "ok" } }))).toEqual(["status=ok"]);
	});
});
