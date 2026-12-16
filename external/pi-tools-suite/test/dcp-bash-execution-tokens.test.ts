import { describe, expect, test } from "bun:test";
import { estimateMessageTokens, estimateTokens } from "../src/dcp/pruner-metadata.js";
import { bashExecutionText } from "../src/dcp/bash-execution-projection.js";

function bashExecution(extra: Record<string, unknown> = {}): any {
  return {
    role: "bashExecution",
    command: "godot --path . -- --village=1847",
    output: "WORLD_LOADED line\n".repeat(2_000),
    exitCode: 0,
    cancelled: false,
    truncated: false,
    timestamp: 1797433684627,
    ...extra,
  };
}

describe("bashExecution token estimate", () => {
  test("counts provider-visible command and output text", () => {
    const msg = bashExecution();
    expect(estimateMessageTokens(msg)).toBe(estimateTokens(bashExecutionText(msg)));
    expect(estimateMessageTokens(msg)).toBeGreaterThan(5_000);
  });

  test("mirrors SDK rendering for exit code, cancel and truncation notes", () => {
    expect(bashExecutionText(bashExecution({ output: "", exitCode: 2 }))).toBe(
      "Ran `godot --path . -- --village=1847`\n(no output)\n\nCommand exited with code 2",
    );
    expect(bashExecutionText(bashExecution({ output: "x", cancelled: true, exitCode: 1 }))).toBe(
      "Ran `godot --path . -- --village=1847`\n```\nx\n```\n\n(command cancelled)",
    );
    expect(bashExecutionText(bashExecution({ output: "x", truncated: true, fullOutputPath: "/tmp/out" }))).toBe(
      "Ran `godot --path . -- --village=1847`\n```\nx\n```\n\n[Output truncated. Full output: /tmp/out]",
    );
  });

  test("!! commands excluded from context cost nothing", () => {
    expect(estimateMessageTokens(bashExecution({ excludeFromContext: true }))).toBe(0);
  });

  test("other roles are still estimated from content only", () => {
    expect(estimateMessageTokens({ role: "user", content: "hello world", timestamp: 1 })).toBe(estimateTokens("hello world"));
  });
});
