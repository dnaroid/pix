import { describe, expect, it, vi } from "vitest";
import type { Attachment } from "../lib/attachments";
import { createPromptSubmit } from "./prompt-submit";

function setup({ text = "Inspect this", attachments = [] as Attachment[], names = ["demo"] } = {}) {
  const state = { text, sessionId: "a", running: false, available: true };
  const client = {};
  const pick = { owner: "a", names: names as readonly string[] };
  let selection: typeof pick | undefined = pick;
  const skill = {
    get current() { return state.sessionId === "a" ? selection : undefined; },
    available: () => state.available,
    clear: vi.fn(() => { selection = undefined; }),
  };
  const runPromptRequest = vi.fn<Parameters<typeof createPromptSubmit>[0]["prompts"]["runPromptRequest"]>(async () => {});
  const queueDraftForCurrentRun = vi.fn();
  const reportError = vi.fn();
  const waitForAttachmentDraftSettled = vi.fn(async () => {});
  const submit = createPromptSubmit({
    skill,
    client: () => client,
    sessionMutationRunning: () => false,
    sessionHistoryLoading: () => false,
    waitForAttachmentDraftSettled,
    attachmentDraftKey: () => state.sessionId,
    attachmentGeneration: () => 1,
    promptText: () => state.text,
    promptAttachments: () => attachments,
    setPromptText: (value: string) => { state.text = value; },
    activeSessionId: () => state.sessionId,
    sessionRuntimeReady: () => true,
    promptRunning: () => state.running,
    runtimeExtensionCommand: () => false,
    queueDraftForCurrentRun,
    imagePromptSupported: () => false,
    invalidateAttachmentDraft: () => {},
    nextLocalMessageId: () => "m1",
    appendUserMessage: () => {},
    scrollToLatest: async () => {},
    prompts: { runPromptRequest, hasPromptRun: () => false },
    refreshAutocompleteSettings: async () => {},
    refreshSessions: () => {},
    setErrorMessage: () => {},
    reportError,
  } as unknown as Parameters<typeof createPromptSubmit>[0]);
  return { submit: submit.submit, client, state, skill, pick, runPromptRequest, queueDraftForCurrentRun, reportError, waitForAttachmentDraftSettled };
}

describe("Send with a selected skill", () => {
  it("routes the next draft through /skill: once, then sends plain text", async () => {
    const test = setup();
    expect(test.state.text).toBe("Inspect this");
    expect(test.runPromptRequest).not.toHaveBeenCalled();
    await test.submit();
    expect(test.runPromptRequest).toHaveBeenLastCalledWith(test.client, "a", [
      { type: "text", text: "/skill:demo Inspect this" },
    ], [], "m1");
    expect(test.skill.clear).toHaveBeenCalledWith(test.pick);
    test.state.text = "Follow up";
    await test.submit();
    expect(test.runPromptRequest).toHaveBeenLastCalledWith(test.client, "a", [
      { type: "text", text: "Follow up" },
    ], [], "m1");
  });

  it("supports skill-only sends and keeps the argument separator before attachment links", async () => {
    const skillOnly = setup({ text: "" });
    await skillOnly.submit();
    expect(skillOnly.runPromptRequest.mock.calls[0]?.[2]).toEqual([{ type: "text", text: "/skill:demo" }]);

    const test = setup({ text: "", attachments: [{ id: "f", name: "notes.txt", path: "/tmp/notes.txt", kind: "file", mimeType: "text/plain" }] });
    await test.submit();
    expect(test.runPromptRequest.mock.calls[0]?.[2]).toEqual([
      { type: "text", text: "/skill:demo " },
      { type: "resource_link", name: "notes.txt", uri: "file:///tmp/notes.txt", mimeType: "text/plain" },
    ]);
  });

  it("sends several selected skills as leading commands", async () => {
    const test = setup({ names: ["demo", "other"] });
    await test.submit();
    expect(test.runPromptRequest.mock.calls[0]?.[2]).toEqual([{ type: "text", text: "/skill:demo /skill:other Inspect this" }]);
  });

  it("does not rewrite or consume the selection for an explicit slash command", async () => {
    const test = setup({ text: "/skill:other do it" });
    await test.submit();
    expect(test.runPromptRequest.mock.calls[0]?.[2]).toEqual([{ type: "text", text: "/skill:other do it" }]);
    expect(test.skill.clear).not.toHaveBeenCalled();
  });

  it.each(["busy", "missing"])("keeps the draft and selection when the runtime is %s", async (reason) => {
    const test = setup();
    test.state.running = reason === "busy";
    test.state.available = reason !== "missing";
    await test.submit();
    expect(test.runPromptRequest).not.toHaveBeenCalled();
    expect(test.queueDraftForCurrentRun).not.toHaveBeenCalled();
    expect(test.reportError).toHaveBeenCalledOnce();
    expect(test.skill.current).toBe(test.pick);
    expect(test.state.text).toBe("Inspect this");
  });

  it("does not retarget a submit when the conversation changes during attachment settling", async () => {
    const test = setup();
    let settle!: () => void;
    test.waitForAttachmentDraftSettled.mockReturnValueOnce(new Promise((resolve) => { settle = resolve; }));
    const submit = test.submit();
    test.state.sessionId = "b";
    settle();
    await submit;
    expect(test.runPromptRequest).not.toHaveBeenCalled();
    expect(test.skill.clear).not.toHaveBeenCalled();
  });
});
