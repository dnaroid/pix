import { describe, expect, test } from "bun:test";
import { canonicalMessageHash } from "../src/dcp/conversation-index.js";
import { injectMessageIds } from "../src/dcp/pruner-message-ids.js";
import { createState } from "../src/dcp/state.js";

function bashExecution(): any {
  return {
    role: "bashExecution",
    command: "godot --path . -- --village=1847",
    output: "WORLD_LOADED",
    exitCode: 0,
    cancelled: false,
    truncated: false,
    timestamp: 1797433684627,
  };
}

describe("bashExecution exact membership hash", () => {
  test("DCP ID carrier injected into content-less bashExecution does not change its hash", () => {
    const raw = bashExecution();
    const projected = bashExecution();
    injectMessageIds([projected], createState());

    expect(Array.isArray(projected.content)).toBe(true);
    expect(JSON.stringify(projected.content)).toContain("<dcp-message-ids>");
    expect(canonicalMessageHash(projected)).toBe(canonicalMessageHash(raw));
  });

  test("real bashExecution output changes still change the hash", () => {
    const changed = { ...bashExecution(), output: "different" };
    expect(canonicalMessageHash(changed)).not.toBe(canonicalMessageHash(bashExecution()));
  });

  test("empty user content remains distinct from assistant content handling", () => {
    const assistant = { role: "assistant", content: [], timestamp: 1 };
    const assistantNoContent = { role: "assistant", timestamp: 1 };
    expect(canonicalMessageHash(assistant)).not.toBe(canonicalMessageHash(assistantNoContent));
  });
});
