import { describe, expect, it, vi } from "vitest";
import type { Attachment } from "../lib/attachments";
import { createPromptSubmit } from "./prompt-submit";

function setup({ text = "Inspect this", attachments = [] as Attachment[], names = ["demo"], draft = false } = {}) {
  const state = { text, sessionId: draft ? null : "a" as string | null, running: false, available: true };
  const client = {};
  const draftKey = () => state.sessionId ?? "draft";
  const pick = { owner: draftKey(), names: names as readonly string[] };
  let selection: typeof pick | undefined = pick;
  const skill = {
    get current() { return draftKey() === pick.owner ? selection : undefined; },
    available: () => state.available,
    clear: vi.fn(() => { selection = undefined; }),
  };
  const runPromptRequest = vi.fn<Parameters<typeof createPromptSubmit>[0]["prompts"]["runPromptRequest"]>(async () => {});
  const queueDraftForCurrentRun = vi.fn();
  const reportError = vi.fn();
  const waitForAttachmentDraftSettled = vi.fn(async () => {});
  const rollback = vi.fn();
  const appendUserMessage = vi.fn(() => rollback);
  const beginOptimisticDraftSubmit = vi.fn(() => true);
  const materializeDraftSession = vi.fn(async (): Promise<string | null> => {
    state.sessionId = "new";
    state.available = false; // The new tab's available-commands notification is not here yet.
    return "new";
  });
  const submit = createPromptSubmit({
    skill,
    client: () => client,
    sessionMutationRunning: () => false,
    sessionHistoryLoading: () => false,
    waitForAttachmentDraftSettled,
    attachmentDraftKey: draftKey,
    attachmentGeneration: () => 1,
    promptText: () => state.text,
    promptAttachments: () => attachments,
    setPromptText: (value: string) => { state.text = value; },
    activeSessionId: () => state.sessionId,
    draftSessionTabActive: () => draft && state.sessionId === null,
    beginOptimisticDraftSubmit,
    materializeDraftSession,
    sessionRuntimeReady: () => true,
    promptRunning: () => state.running,
    runtimeExtensionCommand: () => false,
    queueDraftForCurrentRun,
    imagePromptSupported: () => false,
    invalidateAttachmentDraft: () => {},
    nextLocalMessageId: () => "m1",
    appendUserMessage,
    scrollToLatest: async () => {},
    prompts: { runPromptRequest, hasPromptRun: () => false },
    refreshAutocompleteSettings: async () => {},
    refreshSessions: () => {},
    setErrorMessage: () => {},
    reportError,
  } as unknown as Parameters<typeof createPromptSubmit>[0]);
  return { submit: submit.submit, client, state, skill, pick, runPromptRequest, queueDraftForCurrentRun,
    reportError, waitForAttachmentDraftSettled, beginOptimisticDraftSubmit, materializeDraftSession, appendUserMessage, rollback };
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

describe("Send with skills from New Conversation", () => {
  it("captures a skill-only prompt and sends it to the new session even after switching tabs", async () => {
    const test = setup({ draft: true, text: "", names: ["demo", "other"] });
    test.materializeDraftSession.mockImplementationOnce(async () => {
      test.state.sessionId = "another-tab";
      test.state.text = "Don't clear this draft";
      test.state.available = false;
      return "new";
    });
    await test.submit();
    expect(test.beginOptimisticDraftSubmit).toHaveBeenCalledWith("", []);
    expect(test.appendUserMessage).toHaveBeenCalledExactlyOnceWith("/skill:demo /skill:other", "m1", []);
    expect(test.runPromptRequest).toHaveBeenCalledExactlyOnceWith(test.client, "new", [
      { type: "text", text: "/skill:demo /skill:other" },
    ], [], "m1");
    expect(test.state.text).toBe("Don't clear this draft");
    expect(test.skill.clear).not.toHaveBeenCalled();
  });

  it("does not materialize a draft when a selected skill is absent from its catalogue", async () => {
    const test = setup({ draft: true });
    test.state.available = false;
    await test.submit();
    expect(test.materializeDraftSession).not.toHaveBeenCalled();
    expect(test.runPromptRequest).not.toHaveBeenCalled();
    expect(test.skill.current).toBe(test.pick);
    expect(test.state.text).toBe("Inspect this");
  });

  it("rolls back the optimistic row and keeps the selected skills when materialization fails", async () => {
    const test = setup({ draft: true });
    test.materializeDraftSession.mockResolvedValueOnce(null);
    await test.submit();
    expect(test.rollback).toHaveBeenCalledOnce();
    expect(test.runPromptRequest).not.toHaveBeenCalled();
    expect(test.skill.current).toBe(test.pick);
  });
});
