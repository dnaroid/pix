import { afterEach, describe, expect, it, vi } from "vitest";
import { invoke } from "@tauri-apps/api/core";
import { createProjectContext } from "./project-context.svelte";
import { WindowProjects, type WindowProject } from "./window-projects.svelte";
import type { ProjectFilePreview } from "../lib/project-files";

vi.mock("@tauri-apps/api/core", async (original) => ({
  ...await original<typeof import("@tauri-apps/api/core")>(), invoke: vi.fn(),
}));

function context(owner: WindowProject) {
  return createProjectContext(owner, {
    client: () => null, statusReady: () => false, refreshQueueState: vi.fn(),
    scheduleScrollToLatest: vi.fn(), recoverUnavailableSession: vi.fn(),
    revealWikiConflicts: vi.fn(), prepareAttachment: vi.fn(), activeConversationWorkbenchTabId: () => null,
    draftSessionTabActive: () => false, sessionMutationRunning: () => false, attachmentDraftKey: () => "draft",
    setErrorMessage: vi.fn(), clearError: vi.fn(), reportError: (error) => { throw error; },
  });
}

function openEditor(item: ReturnType<typeof context>, content: string) {
  const { preview, previewEditor } = item.project;
  preview.show({ kind: "file", file: { path: "shared.ts", content } }, "replace");
  previewEditor.begin();
  previewEditor.state.mode = "source";
  previewEditor.updateDraft(`draft ${content}`);
}

afterEach(() => vi.resetAllMocks());

describe("project contexts in one window", () => {
  it("restores focus to a visible project target, never over a newer focus or after disposal", () => {
    const projects = new WindowProjects();
    const a = context(projects.open("/A"));
    const b = context(projects.open("/B"));
    const body = {};
    const doc = { body, activeElement: body };
    const focus = vi.fn();
    const root = { ownerDocument: doc, isConnected: true, querySelector: vi.fn(() => ({ focus, getClientRects: () => [1] })) };
    try {
      a.view.rememberFocus({ matches: (selector: string) => selector.includes("data-prompt-composer-row") } as Element);
      b.view.restoreFocus(root as unknown as HTMLElement);
      expect(focus).not.toHaveBeenCalled();
      projects.activate(a.owner);
      doc.activeElement = {};
      a.view.restoreFocus(root as unknown as HTMLElement);
      expect(focus).not.toHaveBeenCalled();
      doc.activeElement = body;
      a.view.restoreFocus(root as unknown as HTMLElement);
      expect(root.querySelector).toHaveBeenCalledWith("[data-prompt-composer-row] textarea");
      a.dispose();
      a.view.restoreFocus(root as unknown as HTMLElement);
      expect(focus).toHaveBeenCalledTimes(1);
    } finally { a.dispose(); b.dispose(); }
  });

  it("keeps drafts, tabs, attachments, reading positions and identical file paths separate across A → B → A", () => {
    const projects = new WindowProjects();
    const a = context(projects.open("/A"));
    a.state.setSessionId("a");
    a.sessions.tabs.show("a");
    a.ui.promptText = "private A";
    a.ui.promptAttachments = [{ id: "file", name: "a.txt", kind: "file", mimeType: "text/plain" }];
    a.composerDrafts.save("a");
    openEditor(a, "A");
    a.project.preview.rememberScroll(a.project.preview.active!.id, { top: 79, left: 3 });
    const b = context(projects.open("/B"));
    try {
      b.composerDrafts.restore("a");
      expect(b.ui.promptText).toBe("");
      expect(b.ui.promptAttachments).toEqual([]);
      expect(b.state.sessionId).toBeNull();
      expect(b.sessions.tabs.locallyOpenedIds).not.toContain("a");
      expect(b.project.preview.active).toBeUndefined();
      openEditor(b, "B");
      b.ui.promptText = "B";
      projects.activate(a.owner);
      expect(a.state.sessionId).toBe("a");
      expect(a.sessions.tabs.locallyOpenedIds).toContain("a");
      expect(a.ui.promptText).toBe("private A");
      expect(a.ui.promptAttachments[0]?.name).toBe("a.txt");
      expect(a.project.preview.active?.scrollPosition).toEqual({ top: 79, left: 3 });
      expect(a.project.previewEditor.state).toMatchObject({ editing: true, draft: "draft A", mode: "source" });
      a.dispose();
      a.dispose();
      expect(a.project.previewEditor.state.draft).toBe("");
      expect(a.ui.promptAttachments).toEqual([]);
      expect(b.project.previewEditor.state.draft).toBe("draft B");
      expect(b.ui.promptText).toBe("B");
    } finally { a.dispose(); b.dispose(); }
  });

  it("publishes a pending save to its originating project after selection changes", async () => {
    let finish!: (file: ProjectFilePreview) => void;
    const saving = new Promise<ProjectFilePreview>((resolve) => { finish = resolve; });
    vi.mocked(invoke).mockImplementation(async (command) => {
      if (command === "write_project_file") return saving;
      if (command === "list_project_documents") return { plans: [] };
      return null;
    });
    const projects = new WindowProjects();
    const a = context(projects.open("/A"));
    openEditor(a, "A");
    const pending = a.project.previewEditor.save();
    const b = context(projects.open("/B"));
    try {
      openEditor(b, "B");
      finish({ path: "shared.ts", content: "draft A" });
      await pending;
      expect(invoke).toHaveBeenCalledWith("write_project_file", expect.objectContaining({ workspace: "/A", content: "draft A", expectedContent: "A" }));
      expect(a.project.preview.active).toMatchObject({ file: { content: "draft A" } });
      expect(a.project.previewEditor.state.editing).toBe(false);
      expect(b.project.preview.active).toMatchObject({ file: { content: "B" } });
      expect(b.project.previewEditor.state.draft).toBe("draft B");
    } finally { a.dispose(); b.dispose(); }
  });
});
