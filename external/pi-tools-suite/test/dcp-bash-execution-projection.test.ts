import { describe, expect, test } from "bun:test";
import { convertToLlm } from "@earendil-works/pi-coding-agent";
import { buildSummarySourceManifest } from "../src/dcp/auto-compress.js";
import { bashExecutionText, projectBashExecutionsForProvider } from "../src/dcp/bash-execution-projection.js";
import { registerCompressTool } from "../src/dcp/compress-tool.js";
import type { DcpConfig } from "../src/dcp/config.js";
import { DEFAULT_DCP_CONFIG } from "../src/dcp/defaults.js";
import { estimateMessageTokens } from "../src/dcp/pruner-metadata.js";
import { applyPruning } from "../src/dcp/pruner.js";
import { createState } from "../src/dcp/state.js";

const config = (): DcpConfig => structuredClone(DEFAULT_DCP_CONFIG);
const RAW_OUTPUT = "BASH_RAW_OUTPUT line\n".repeat(400);

function withId(message: any, id: string): any {
  Object.defineProperty(message, "_dcpStableId", { value: `id:${id}`, enumerable: false, configurable: true });
  return message;
}

function bash(extra: Record<string, unknown> = {}): any {
  return {
    role: "bashExecution",
    command: "godot --headless",
    output: RAW_OUTPUT,
    exitCode: 1,
    cancelled: false,
    truncated: true,
    fullOutputPath: "/tmp/full.log",
    timestamp: 3,
    ...extra,
  };
}

function conversation(bashExtra: Record<string, unknown> = {}): any[] {
  return [
    withId({ role: "user", content: [{ type: "text", text: "run it" }], timestamp: 1 }, "u1"),
    withId({ role: "assistant", content: [{ type: "text", text: "running" }], timestamp: 2, stopReason: "stop" }, "a1"),
    withId(bash(bashExtra), "x1"),
    withId({ role: "user", content: [{ type: "text", text: "continue" }], timestamp: 4 }, "u2"),
  ];
}

function text(message: any): string {
  const content = typeof message.content === "string" ? [{ text: message.content }] : message.content ?? [];
  return content.map((part: any) => part.text ?? "").join("");
}

describe("bashExecution provider projection", () => {
  test("visible bash becomes SDK-equivalent user text plus its DCP carrier", () => {
    const state = createState();
    const projected = projectBashExecutionsForProvider(applyPruning(conversation(), state, config()));
    const bashId = [...state.messageMetaSnapshot].find(([, meta]) => meta.role === "bashExecution")?.[0];
    const assistantId = [...state.messageMetaSnapshot].find(([, meta]) => meta.role === "assistant")?.[0];

    expect(projected.map((message) => message.role)).toEqual(["user", "assistant", "user", "user"]);
    const converted = convertToLlm(projected as any) as any[];
    const bashText = text(converted[2]);
    expect(bashText.startsWith(bashExecutionText(bash()))).toBe(true);
    expect(bashText).toContain("Command exited with code 1");
    expect(bashText).toContain("[Output truncated. Full output: /tmp/full.log]");
    expect(bashText).toContain(`<dcp-message-ids>${assistantId}=a;${bashId}=x`);
    expect(converted[2].timestamp).toBe(3);
  });

  test("projection is byte-identical across passes and a fresh state", () => {
    const state = createState();
    const first = JSON.stringify(projectBashExecutionsForProvider(applyPruning(conversation(), state, config())));
    const second = JSON.stringify(projectBashExecutionsForProvider(applyPruning(conversation(), state, config())));
    const restarted = JSON.stringify(projectBashExecutionsForProvider(applyPruning(conversation(), createState(), config())));
    expect(second).toBe(first);
    expect(restarted).toBe(first);
  });

  test("!! bash is dropped before addressing; pending assistant IDs move to the next carrier", () => {
    const state = createState();
    const projected = projectBashExecutionsForProvider(applyPruning(conversation({ excludeFromContext: true }), state, config()));
    const assistantId = [...state.messageMetaSnapshot].find(([, meta]) => meta.role === "assistant")?.[0];

    expect([...state.messageMetaSnapshot.values()].some((meta) => meta.role === "bashExecution")).toBe(false);
    expect(projected.map((message) => message.role)).toEqual(["user", "assistant", "user"]);
    expect(JSON.stringify(projected)).not.toContain("BASH_RAW_OUTPUT");
    expect(text(projected[2])).toContain(`<dcp-message-ids>${assistantId}=a;`);
  });

  test("message-body compression sends only the summary and survives replay until raw output changes", async () => {
    const state = createState();
    const cfg = config();
    applyPruning(conversation(), state, cfg);
    const bashId = [...state.messageMetaSnapshot].find(([, meta]) => meta.role === "bashExecution")?.[0];
    let tool: any;
    registerCompressTool({ registerTool: (registered: any) => { tool = registered } } as any, state, cfg);
    await tool.execute("call", {
      topic: "Godot run",
      messages: [{ messageId: bashId!, summary: "godot failed with exit 1; full log /tmp/full.log" }],
    }, undefined, undefined, { ui: { notify() {} } });
    expect(state.compressionBlocks[0]).toMatchObject({ replacementMode: "message-body", active: true });

    const replayed = applyPruning(conversation(), state, cfg);
    const compressedBash = replayed.find((message) => message.role === "bashExecution");
    expect(estimateMessageTokens(compressedBash)).toBeLessThan(200);
    const projected = projectBashExecutionsForProvider(replayed);
    const sent = JSON.stringify(convertToLlm(projected as any));
    expect(sent).toContain("godot failed with exit 1");
    expect(sent).not.toContain("BASH_RAW_OUTPUT");

    const changed = projectBashExecutionsForProvider(applyPruning(conversation({ output: "different output" }), state, cfg));
    expect(JSON.stringify(changed)).toContain("different output");
    expect(JSON.stringify(changed)).not.toContain("godot failed with exit 1");
  });

  test("auto-compression summary source includes bash command and output", () => {
    const [item] = buildSummarySourceManifest([bash()]);
    expect(item!.text).toContain("Ran `godot --headless`");
    expect(item!.text).toContain("BASH_RAW_OUTPUT");
    expect(item!.outcome).toBe("error");
    expect(buildSummarySourceManifest([bash({ excludeFromContext: true })])[0]!.text).toBeUndefined();
  });
});
