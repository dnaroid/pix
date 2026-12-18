import { describe, expect, test } from "bun:test";
import { continuityRecordIdentity, resolveContinuitySource } from "../src/dcp/continuity-reference.js";
import { DEFAULT_DCP_CONFIG } from "../src/dcp/defaults.js";
import { rehydrateToolRecordsFromMessages } from "../src/dcp/recovery.js";
import { createInputFingerprint, createState, type ToolRecord } from "../src/dcp/state.js";
import { toolResultOutputText } from "../src/dcp/tool-result-text.js";

const image = { type: "image", data: "AAAA", mimeType: "image/jpeg" };
const resizeHint = "[Image: original 2752x1536, displayed at 2000x1116. Multiply coordinates by 1.38 to map to original image.]";
const convertHint = "[Image converted from image/webp to image/png.]";

describe("tool result text capture", () => {
	test("ignores SDK image hints only directly after an image", () => {
		expect(toolResultOutputText([{ type: "text", text: "a" }, image, { type: "text", text: resizeHint }, { type: "text", text: "b" }])).toBe("ab");
		expect(toolResultOutputText([image, { type: "text", text: `${convertHint}\n${resizeHint}` }])).toBe("");
		// Not after an image, or not a pure hint: real output is kept.
		expect(toolResultOutputText([{ type: "text", text: resizeHint }])).toBe(resizeHint);
		expect(toolResultOutputText([image, { type: "text", text: `${resizeHint}\nreal output` }])).toBe(`${resizeHint}\nreal output`);
		expect(toolResultOutputText("plain")).toBe("plain");
	});

	// Regression: session 01a2858f… compress over b12..b16 failed with
	// "DCP continuity source unavailable or changed" because the live record was
	// captured before SDK image normalization appended the resize hint, while
	// restart rehydrated the persisted (hinted) content.
	test("continuity source captured live resolves after restart with SDK image hints", () => {
		const callId = "call-image";
		const inputArgs = { code: "return await tools.read({ path: 'card.jpg' })" };
		const liveContent = [{ type: "text", text: "Script completed\nOutput:\n" }, { type: "text", text: "[Image saved to /tmp/x.jpg]" }, image];
		const persistedContent = [...liveContent, { type: "text", text: resizeHint }];
		const details = { calls: [{ id: `${callId}/1`, name: "read", status: "ok" }] };

		const live: ToolRecord = {
			toolCallId: callId, toolName: "codemode", inputArgs, inputFingerprint: createInputFingerprint("codemode", inputArgs),
			isError: false, turnIndex: 1, timestamp: 1, tokenEstimate: 10, outputText: toolResultOutputText(liveContent), outputDetails: details,
		};
		const source = { kind: "raw" as const, toolCallId: callId, identityHash: continuityRecordIdentity(live) };

		const restored = createState();
		rehydrateToolRecordsFromMessages([
			{ role: "user", timestamp: 0, content: "go" },
			{ role: "assistant", timestamp: 1, content: [{ type: "toolCall", id: callId, name: "codemode", arguments: inputArgs }] },
			{ role: "toolResult", timestamp: 1, toolCallId: callId, toolName: "codemode", isError: false, details, content: persistedContent },
		], restored);

		expect(restored.toolCalls.get(callId)!.outputText).toBe(live.outputText);
		expect(() => resolveContinuitySource(source, restored, DEFAULT_DCP_CONFIG)).not.toThrow();
	});
});
