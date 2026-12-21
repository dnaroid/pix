import { describe, expect, it } from "vitest";
import {
  appendLocalUserMessage,
  bindLocalUserMessageSessionEntry,
  applyDeferredToolResult,
  applySessionUpdate,
  applySessionUpdates,
  activityGroupHeading,
  emptyTranscript,
  finalizeTranscriptActivity,
  activityClockIntervalMs,
  formatTranscriptDuration,
  latestActiveActivityStart,
  groupTranscriptItems,
  hydrateTranscriptAttachment,
  markDeferredToolResults,
  setToolResultLoading,
  type ToolItem,
} from "./transcript";

describe("transcript reducer", () => {
  it("keeps anonymous live chunk keys unique after older rows are paged out", () => {
    const chunk = (sessionUpdate: "agent_message_chunk" | "agent_thought_chunk", text: string) =>
      ({ sessionUpdate, content: { type: "text" as const, text } });
    const full = applySessionUpdates(emptyTranscript, [
      chunk("agent_thought_chunk", "a"), chunk("agent_message_chunk", "b"),
      chunk("agent_thought_chunk", "c"), chunk("agent_message_chunk", "d"),
    ]);
    // releaseOlderPages keeps only the tail of the same snapshot.
    const paged = { items: full.items.slice(2) };
    const next = applySessionUpdates(paged, [chunk("agent_thought_chunk", "e"), chunk("agent_message_chunk", "f")]);
    const ids = next.items.map((item) => item.id);
    expect(next.items.map((item) => item.type === "message" ? item.text : "")).toEqual(["c", "d", "e", "f"]);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it("binds optimistic user rows to Pi entries or marks command-only rows local", () => {
    const pending = appendLocalUserMessage(emptyTranscript, "hello", "local:1");
    const bound = bindLocalUserMessageSessionEntry(pending, "local:1", "session-user-1");
    expect(bound.items[0]).toMatchObject({
      type: "message",
      role: "user",
      id: "local:1",
      sessionEntryId: "session-user-1",
    });
    expect(bound.items[0]).not.toHaveProperty("localOnly", true);

    const local = bindLocalUserMessageSessionEntry(pending, "local:1", undefined);
    expect(local.items[0]).toMatchObject({ type: "message", role: "user", localOnly: true });
    expect(local.items[0]).not.toHaveProperty("sessionEntryId");
  });

  it("marks Pix system feedback as a system message without affecting normal assistant messages", () => {
    const state = applySessionUpdates(emptyTranscript, [
      { sessionUpdate: "agent_message_chunk", messageId: "pix-system:one", content: { type: "text", text: "Reloaded resources" } },
      { sessionUpdate: "agent_message_chunk", messageId: "assistant-one", content: { type: "text", text: "Normal answer" } },
    ]);

    expect(state.items[0]).toMatchObject({ type: "message", role: "system", text: "Reloaded resources" });
    expect(state.items[1]).toMatchObject({ type: "message", role: "assistant", text: "Normal answer" });
  });

  it("keeps a provider failure as a separate system row across live updates and replay", () => {
    const error = {
      sessionUpdate: "agent_message_chunk" as const,
      messageId: "pix-system:error:12345",
      content: { type: "text" as const, text: "Claude proposed an unknown tool: Edit" },
    };
    const updates = [
      { sessionUpdate: "agent_thought_chunk" as const, messageId: "thought", content: { type: "text" as const, text: "Considering" } },
      error,
      { sessionUpdate: "user_message_chunk" as const, messageId: "next", content: { type: "text" as const, text: "завис?" } },
    ];
    const live = updates.reduce((state, update) => applySessionUpdate(state, update), emptyTranscript);
    const replay = applySessionUpdates(emptyTranscript, updates);
    expect(live.items).toEqual(replay.items);
    expect(live.items[1]).toMatchObject({
      type: "message",
      role: "system",
      text: "Claude proposed an unknown tool: Edit",
      messageId: "pix-system:error:12345",
    });
    expect(groupTranscriptItems(replay.items).map((item) => item.type === "message" ? item.role : item.type)).toEqual(["activity-group", "system", "user"]);
  });

  it("coalesces adjacent id-less chunks but starts a message after a tool", () => {
    let state = applySessionUpdate(emptyTranscript, {
      sessionUpdate: "agent_message_chunk",
      content: { type: "text", text: "Hello" },
    });
    state = applySessionUpdate(state, {
      sessionUpdate: "agent_message_chunk",
      content: { type: "text", text: " world" },
    });
    state = applySessionUpdate(state, {
      sessionUpdate: "tool_call",
      toolCallId: "tool-1",
      title: "Read a file",
      status: "in_progress",
    });
    state = applySessionUpdate(state, {
      sessionUpdate: "agent_message_chunk",
      content: { type: "text", text: "Done" },
    });

    expect(state.items).toHaveLength(3);
    expect(state.items[0]).toMatchObject({ type: "message", text: "Hello world" });
    expect(state.items[2]).toMatchObject({ type: "message", text: "Done" });
  });

  it("coalesces non-adjacent chunks that share a message id", () => {
    let state = applySessionUpdate(emptyTranscript, {
      sessionUpdate: "agent_thought_chunk",
      messageId: "thought-1",
      content: { type: "text", text: "First" },
    });
    state = appendLocalUserMessage(state, "interrupt", "local-1");
    state = applySessionUpdate(state, {
      sessionUpdate: "agent_thought_chunk",
      messageId: "thought-1",
      content: { type: "text", text: " second" },
    });

    expect(state.items[0]).toMatchObject({ text: "First second", messageId: "thought-1" });
    expect(state.items).toHaveLength(2);
  });

  it("merges tool updates into the original item", () => {
    let state = applySessionUpdate(emptyTranscript, {
      sessionUpdate: "tool_call",
      toolCallId: "tool-1",
      name: "Write",
      title: "Write file",
      kind: "edit",
      status: "in_progress",
      rawInput: { path: "file" },
      locations: [{ path: "/workspace/file.ts" }],
    });
    state = applySessionUpdate(state, {
      sessionUpdate: "tool_call_update",
      toolCallId: "tool-1",
      status: "completed",
      content: [{ type: "content", content: { type: "text", text: "ok" } }],
      rawOutput: { diff: "-old\n+new" },
    });

    expect(state.items).toEqual([
      expect.objectContaining({
        type: "tool",
        name: "Write",
        title: "Write file",
        status: "completed",
        rawInput: { path: "file" },
        content: "ok",
        rawOutput: { diff: "-old\n+new" },
        path: "/workspace/file.ts",
      }),
    ]);
  });

  it("keeps image chunks and persisted file markers as message attachments", () => {
    let state = applySessionUpdate(emptyTranscript, {
      sessionUpdate: "user_message_chunk",
      messageId: "message-1",
      content: { type: "text", text: "Review\n\n[Pix attachment: file:///tmp/demo.mp4]" },
    });
    state = applySessionUpdate(state, {
      sessionUpdate: "user_message_chunk",
      messageId: "message-1",
      content: { type: "image", data: "aGk=", mimeType: "image/png" },
    });

    expect(state.items).toEqual([
      expect.objectContaining({
        type: "message",
        text: "Review",
        attachments: [
          expect.objectContaining({ kind: "video", path: "/tmp/demo.mp4" }),
          expect.objectContaining({ kind: "image", dataUrl: "data:image/png;base64,aGk=" }),
        ],
      }),
    ]);
  });

  it("keeps deferred history images lightweight until hydrated", () => {
    let state = applySessionUpdate(emptyTranscript, {
      sessionUpdate: "user_message_chunk",
      messageId: "message-1",
      content: {
        type: "resource_link",
        uri: "pix-deferred-image:replay-1%3Aimage%3A0",
        name: "image-1.png",
        mimeType: "image/png",
      },
    });

    const attachment = state.items[0]?.attachments[0];
    expect(attachment).toMatchObject({
      kind: "image",
      deferredImageId: "replay-1:image:0",
    });
    expect(attachment?.dataUrl).toBeUndefined();

    state = hydrateTranscriptAttachment(state, attachment!.id, "data:image/png;base64,aGk=", "image/png");
    expect(state.items[0]?.attachments[0]).toMatchObject({
      deferredImageId: "replay-1:image:0",
      dataUrl: "data:image/png;base64,aGk=",
    });
  });

  it("keeps image tool output separate from textual output", () => {
    const state = applySessionUpdate(emptyTranscript, {
      sessionUpdate: "tool_call",
      toolCallId: "tool-image",
      title: "Screenshot",
      content: [
        { type: "content", content: { type: "text", text: "captured" } },
        { type: "content", content: { type: "image", data: "aGk=", mimeType: "image/png" } },
      ],
    });

    expect(state.items[0]).toMatchObject({
      type: "tool",
      content: "captured",
      diffs: [],
      attachments: [{ kind: "image", dataUrl: "data:image/png;base64,aGk=" }],
    });
  });

  it("keeps structured edit diffs separate from textual tool output", () => {
    const state = applySessionUpdate(emptyTranscript, {
      sessionUpdate: "tool_call_update",
      toolCallId: "tool-edit",
      status: "completed",
      content: [
        { type: "content", content: { type: "text", text: "Updated file" } },
        { type: "diff", path: "/repo/a.ts", oldText: "old", newText: "new" },
      ],
    });

    expect(state.items[0]).toMatchObject({
      type: "tool",
      content: "Updated file",
      diffs: [{ path: "/repo/a.ts", oldText: "old", newText: "new" }],
    });
  });

  it("preserves ordered mutation result blocks for LSP and comment-checker output", () => {
    const state = applySessionUpdate(emptyTranscript, {
      sessionUpdate: "tool_call_update",
      toolCallId: "tool-mutation",
      status: "completed",
      content: [
        { type: "content", content: { type: "text", text: "Success. Updated a.ts" } },
        { type: "content", content: { type: "text", text: "LSP diagnostics:\n\n✅ typescript: no diagnostics" } },
        { type: "content", content: { type: "text", text: "💬 comment-checker — unnecessary comments\na.ts  4:filler" } },
      ],
    });

    expect(state.items[0]).toMatchObject({
      content: [
        "Success. Updated a.ts",
        "LSP diagnostics:\n\n✅ typescript: no diagnostics",
        "💬 comment-checker — unnecessary comments\na.ts  4:filler",
      ].join("\n"),
    });
  });

  it("builds history batches in order while coalescing stable message ids", () => {
    const state = applySessionUpdates(emptyTranscript, [
      { sessionUpdate: "agent_message_chunk", messageId: "a1", content: { type: "text", text: "one" } },
      { sessionUpdate: "tool_call", toolCallId: "t1", title: "Read", status: "completed" },
      { sessionUpdate: "agent_message_chunk", messageId: "a1", content: { type: "text", text: " two" } },
    ]);

    expect(state.items).toHaveLength(2);
    expect(state.items[0]).toMatchObject({ type: "message", messageId: "a1", text: "one two" });
    expect(state.items[1]).toMatchObject({ type: "tool", toolCallId: "t1" });
  });

  it("applies a live batch to an existing transcript without losing tool UI state", () => {
    let state = applySessionUpdates(emptyTranscript, [
      { sessionUpdate: "agent_message_chunk", messageId: "a1", content: { type: "text", text: "before" } },
      { sessionUpdate: "tool_call", toolCallId: "t1", title: "Read", status: "in_progress" },
    ]);
    state = markDeferredToolResults(state, ["t1"]);

    state = applySessionUpdates(state, [
      { sessionUpdate: "agent_message_chunk", messageId: "a1", content: { type: "text", text: " after" } },
      { sessionUpdate: "tool_call_update", toolCallId: "t1", status: "completed" },
    ]);

    expect(state.items[0]).toMatchObject({ type: "message", messageId: "a1", text: "before after" });
    expect(state.items[1]).toMatchObject({
      type: "tool",
      toolCallId: "t1",
      status: "completed",
      deferredResult: true,
    });
  });

  it("hydrates deferred tool results only when the full update arrives", () => {
    let state = applySessionUpdates(emptyTranscript, [
      {
        sessionUpdate: "tool_call",
        toolCallId: "lazy-1",
        name: "Edit",
        title: "Edit file.ts",
        kind: "edit",
        status: "in_progress",
      },
      { sessionUpdate: "tool_call_update", toolCallId: "lazy-1", status: "completed" },
    ]);
    state = markDeferredToolResults(state, ["lazy-1"]);

    expect(state.items[0]).toMatchObject({
      type: "tool",
      toolCallId: "lazy-1",
      status: "completed",
      deferredResult: true,
      content: "",
    });
    expect((state.items[0] as ToolItem).rawInput).toBeUndefined();

    state = setToolResultLoading(state, "lazy-1", true);
    expect(state.items[0]).toMatchObject({ resultLoading: true });

    state = applyDeferredToolResult(state, {
      sessionUpdate: "tool_call_update",
      toolCallId: "lazy-1",
      status: "completed",
      rawInput: { path: "file.ts" },
      rawOutput: { changed: true },
      content: [{ type: "content", content: { type: "text", text: "updated" } }],
    });
    expect(state.items[0]).toMatchObject({
      deferredResult: false,
      resultLoading: false,
      rawInput: { path: "file.ts" },
      rawOutput: { changed: true },
      content: "updated",
    });
  });

  it("records thought and tool wall-clock timings from live update timestamps", () => {
    const state = applySessionUpdates(emptyTranscript, [
      { sessionUpdate: "agent_thought_chunk", content: { type: "text", text: "Considering" } },
      { sessionUpdate: "agent_thought_chunk", content: { type: "text", text: " options" } },
      { sessionUpdate: "tool_call", toolCallId: "read-1", name: "Read", title: "Read", status: "in_progress" },
      { sessionUpdate: "tool_call", toolCallId: "grep-1", name: "Grep", title: "Grep", status: "in_progress" },
      { sessionUpdate: "tool_call_update", toolCallId: "read-1", status: "completed" },
      { sessionUpdate: "tool_call_update", toolCallId: "grep-1", status: "completed" },
    ], [1_000, 1_300, 2_500, 2_700, 3_600, 4_100]);

    expect(state.items[0]).toMatchObject({
      type: "message",
      role: "thought",
      startedAtMs: 1_000,
      endedAtMs: 2_500,
    });
    expect(state.items[1]).toMatchObject({ startedAtMs: 2_500, endedAtMs: 3_600 });
    expect(state.items[2]).toMatchObject({ startedAtMs: 2_700, endedAtMs: 4_100 });

    const group = groupTranscriptItems(state.items).find((item) => item.type === "activity-group");
    expect(group).toMatchObject({ durationMs: 3_100, active: false });
  });

  it("restores persisted thought and tool timings from replay metadata", () => {
    const state = applySessionUpdates(emptyTranscript, [
      {
        sessionUpdate: "agent_thought_chunk",
        messageId: "replay-thought",
        content: { type: "text", text: "Considering" },
        _meta: { "pix.activityTiming": { startedAtMs: 1_000, endedAtMs: 2_500 } },
      },
      {
        sessionUpdate: "tool_call",
        toolCallId: "todo-1",
        name: "todo",
        title: "Todo",
        status: "in_progress",
        _meta: { "pix.activityTiming": { startedAtMs: 2_500 } },
      },
      {
        sessionUpdate: "tool_call",
        toolCallId: "repo-1",
        name: "repo_knowledge",
        title: "Repo knowledge",
        status: "in_progress",
        _meta: { "pix.activityTiming": { startedAtMs: 2_500 } },
      },
      {
        sessionUpdate: "tool_call_update",
        toolCallId: "todo-1",
        status: "completed",
        _meta: { "pix.activityTiming": { endedAtMs: 4_000 } },
      },
      {
        sessionUpdate: "tool_call_update",
        toolCallId: "repo-1",
        status: "completed",
        _meta: { "pix.activityTiming": { endedAtMs: 5_000 } },
      },
    ]);

    expect(state.items[0]).toMatchObject({ startedAtMs: 1_000, endedAtMs: 2_500 });
    const group = groupTranscriptItems(state.items).find((item) => item.type === "activity-group");
    expect(group).toMatchObject({ durationMs: 4_000, active: false });
  });

  it("finalizes a trailing thought when a prompt ends without another visible update", () => {
    const state = applySessionUpdate(emptyTranscript, {
      sessionUpdate: "agent_thought_chunk",
      content: { type: "text", text: "Final thought" },
    }, 10_000);

    expect(finalizeTranscriptActivity(state, 12_400).items[0]).toMatchObject({
      startedAtMs: 10_000,
      endedAtMs: 12_400,
    });
  });

  it("formats compact transcript durations", () => {
    expect(formatTranscriptDuration(42)).toBe("<0.1s");
    expect(formatTranscriptDuration(3_840)).toBe("3.8s");
    expect(formatTranscriptDuration(12_600)).toBe("13s");
    expect(formatTranscriptDuration(65_000)).toBe("1m 5s");
  });

  it("ticks the live activity clock only as often as the displayed precision changes", () => {
    expect(activityClockIntervalMs(undefined, 50_000)).toBeUndefined();
    expect(activityClockIntervalMs(1_000, 1_000)).toBe(100);
    expect(activityClockIntervalMs(1_000, 10_999)).toBe(100);
    expect(activityClockIntervalMs(1_000, 11_000)).toBe(1_000);
    // A clock sample older than a newly started group still selects tenths.
    expect(activityClockIntervalMs(20_000, 19_500)).toBe(100);
  });

  it("selects the newest live group start for the activity clock", () => {
    const group = (active: boolean, startedAtMs?: number) => ({ type: "activity-group", active, startedAtMs }) as never;
    expect(latestActiveActivityStart([])).toBeUndefined();
    expect(latestActiveActivityStart([group(true), group(false, 9_000)])).toBeUndefined();
    expect(latestActiveActivityStart([group(true, 1_000), group(false, 9_000), group(true, 4_000)])).toBe(4_000);
  });
});

describe("transcript display groups", () => {
  it("groups interleaved thinking and tools until a visible message boundary", () => {
    const first = toolItem("one");
    const second = toolItem("two");
    const third = toolItem("three");
    const thought = {
      type: "message",
      id: "thought:1",
      role: "thought",
      text: "Considering",
      attachments: [],
      startedAtMs: 1_000,
      endedAtMs: 1_500,
    } as const;
    const message = { type: "message", id: "assistant:1", role: "assistant", text: "Next", attachments: [] } as const;

    const grouped = groupTranscriptItems([first, thought, second, message, third]);

    expect(grouped).toHaveLength(3);
    expect(grouped[0]).toMatchObject({
      type: "activity-group",
      id: "activity-group:tool:one",
      entries: [first, thought, second],
      tools: [first, second],
    });
    expect(grouped[1]).toBe(message);
    expect(grouped[2]).toMatchObject({
      type: "activity-group",
      id: "activity-group:tool:three",
      entries: [third],
      tools: [third],
    });
  });

  it("uses group lifecycle status without inheriting child failures", () => {
    const [pendingGroup, runningGroup, mixedGroup, failedOnlyGroup, completedGroup] = groupTranscriptItems([
      toolItem("pending", "pending"),
      { type: "message", id: "break:1", role: "assistant", text: "break", attachments: [] },
      toolItem("running", "in_progress"),
      { type: "message", id: "break:2", role: "assistant", text: "break", attachments: [] },
      toolItem("failed", "failed"),
      toolItem("still-pending", "pending"),
      { type: "message", id: "break:3", role: "assistant", text: "break", attachments: [] },
      toolItem("failed-only", "failed"),
      { type: "message", id: "break:4", role: "assistant", text: "break", attachments: [] },
      toolItem("completed", "completed"),
    ]).filter((item) => item.type === "activity-group");

    expect(pendingGroup).toMatchObject({ status: "pending", active: true });
    expect(runningGroup).toMatchObject({ status: "in_progress", active: true });
    expect(mixedGroup).toMatchObject({ status: "pending", active: true });
    expect(failedOnlyGroup).toMatchObject({ status: "completed", active: false });
    expect(completedGroup).toMatchObject({ status: "completed", active: false });
  });

  it("keeps thinking in the header and selects the most recent live action", () => {
    const completedShell = toolItem("shell-completed", "completed", "shell");
    const runningShell = toolItem("shell-running", "in_progress", "shell");
    const activeThought = {
      type: "message",
      id: "thought:active",
      role: "thought",
      text: "Checking",
      attachments: [],
      startedAtMs: 2_000,
    } as const;

    const group = groupTranscriptItems([completedShell, activeThought, runningShell])[0];
    expect(group).toMatchObject({ type: "activity-group", status: "in_progress", active: true });
    if (group?.type !== "activity-group") throw new Error("expected activity group");

    expect(activityGroupHeading(group.entries)).toEqual({
      action: "Running command", active: true, moreCount: 1, failed: false,
    });
  });

  it("does not treat replay thinking without timing as live activity", () => {
    const replayThought = {
      type: "message",
      id: "thought:replay",
      role: "thought",
      text: "Historical thought",
      attachments: [],
    } as const;

    const group = groupTranscriptItems([replayThought])[0];
    expect(group).toMatchObject({ type: "activity-group", status: "completed", active: false });
    if (group?.type !== "activity-group") throw new Error("expected activity group");
    expect(activityGroupHeading(group.entries)).toEqual({
      action: "Completed", active: false, moreCount: 0, failed: false,
    });
  });

  it("hides redundant image labels when previews are present", () => {
    const message = {
      type: "message",
      id: "user:1",
      role: "user",
      text: "Check this\n\n[Image 1]",
      attachments: [{
        id: "image:1",
        name: "image.png",
        kind: "image",
        mimeType: "image/png",
        dataUrl: "data:image/png;base64,aGk=",
      }],
    } as const;

    expect(groupTranscriptItems([message])[0]).toMatchObject({ text: "Check this" });
  });

  it("preserves image labels when no matching preview is present", () => {
    const message = {
      type: "message",
      id: "user:1",
      role: "user",
      text: "[Image 1]",
      attachments: [],
    } as const;

    expect(groupTranscriptItems([message])[0]).toBe(message);
  });
});

function toolItem(
  toolCallId: string,
  status: ToolItem["status"] = "completed",
  name?: string,
): ToolItem {
  return {
    type: "tool",
    id: `tool:${toolCallId}`,
    toolCallId,
    ...(name ? { name } : {}),
    title: toolCallId,
    kind: "other",
    status,
    content: "",
    diffs: [],
    attachments: [],
  };
}

describe("transcript reducer index hand-off", () => {
  it("streams batches on cached indexes with the same result as one pass", () => {
    const updates = [
      { sessionUpdate: "agent_message_chunk", messageId: "m1", content: { type: "text", text: "Hel" } },
      { sessionUpdate: "tool_call", toolCallId: "t1", title: "read", kind: "read", status: "pending" },
      { sessionUpdate: "agent_message_chunk", messageId: "m1", content: { type: "text", text: "lo" } },
      { sessionUpdate: "tool_call_update", toolCallId: "t1", status: "completed" },
      { sessionUpdate: "agent_message_chunk", messageId: "m2", content: { type: "text", text: "next" } },
      { sessionUpdate: "tool_call_update", toolCallId: "t1", title: "read file" },
      { sessionUpdate: "agent_message_chunk", messageId: "m2", content: { type: "text", text: "!" } },
    ] as Parameters<typeof applySessionUpdates>[1];
    const oneShot = applySessionUpdates(
      applySessionUpdates(emptyTranscript, [updates[0]!], [1]),
      updates.slice(1),
      updates.slice(1).map(() => 1),
    );
    let streamed = applySessionUpdates(emptyTranscript, [updates[0]!], [1]);
    const snapshots = [streamed];
    for (const update of updates.slice(1)) {
      streamed = applySessionUpdates(streamed, [update], [1]);
      snapshots.push(streamed);
    }
    expect(streamed).toEqual(oneShot);
    // Re-applying on an older snapshot (indexes already handed off) rebuilds safely.
    const branched = applySessionUpdates(snapshots[2]!, updates.slice(3), updates.slice(3).map(() => 1));
    expect(branched).toEqual(oneShot);
    expect(streamed.items.filter((item) => item.type === "tool")).toHaveLength(1);
  });
});
