import { getCurrentWindow } from "@tauri-apps/api/window";
import type { SessionConfigOption } from "@agentclientprotocol/sdk";
import type { AcpClient } from "../lib/acp-client";
import type { Attachment } from "../lib/attachments";
import { commandPickerState, type CommandPickerState } from "../lib/command-interactions";
import { parseDesktopSlashCommand } from "../lib/slash-commands";
import { parseDesktopTerminalCommand } from "../lib/terminal-commands";
import { sandboxSubmissionPrompt } from "../lib/html-sandbox";
import { canApplyPromptSkill, skillCommandText } from "../lib/session-skills";
import { buildPromptPayload } from "./prompt-payload";
import type { createPromptRuntime } from "./prompt-runtime.svelte";
import type { createPromptSkillSelection } from "./prompt-skill-selection.svelte";

type PromptRuntime = ReturnType<typeof createPromptRuntime>;

type PromptSubmitOptions = {
  skill?: Pick<ReturnType<typeof createPromptSkillSelection>, "current" | "available" | "clear">;
  submitMessageEdit?: () => Promise<boolean>;
  messageEditActive?: () => boolean;
  cancelMessageEdit?: () => void;
  client: () => AcpClient | null;
  sessionMutationRunning: () => boolean;
  sessionHistoryLoading: () => boolean;
  waitForAttachmentDraftSettled: (key: string) => Promise<void>;
  attachmentDraftKey: () => string;
  attachmentGeneration: () => number;
  promptText: () => string;
  promptAttachments: () => readonly Attachment[];
  setPromptText: (text: string) => void;
  activeSessionId: () => string | null;
  draftSessionTabActive: () => boolean;
  beginOptimisticDraftSubmit: (text: string, attachments: readonly Attachment[]) => boolean;
  materializeDraftSession: (prompt?: string, attachmentCount?: number) => Promise<string | null>;
  sessionRuntimeReady: (sessionId: string) => boolean;
  waitForSessionReady?: (client: AcpClient, sessionId: string) => Promise<boolean>;
  promptRunning: (sessionId: string) => boolean;
  openSessionStartTab: () => void | Promise<void>;
  supervisor?: {
    isActive: () => boolean;
    openFresh: () => Promise<void>;
  };
  enhancePromptDraft: (draft: string) => void | Promise<void>;
  importConversationPath: (path: string) => void | Promise<void>;
  chooseImportSession: () => void | Promise<void>;
  requestLocalTextInput: (message: string, title: string) => Promise<string | undefined>;
  deferDraft: (
    text: string,
    attachments: readonly Attachment[],
    options: { clearComposer: boolean },
  ) => Promise<void>;
  resumeConversationPath: (path: string) => void | Promise<void>;
  openSessionSelector: (query?: string, mode?: "open" | "delete") => void;
  openJumpPicker: (query: string) => void | Promise<void>;
  openHistoryPicker: (query: string) => void | Promise<void>;
  showDesktopHotkeys: () => void;
  reloadResources: (options?: { echo?: boolean }) => Promise<void>;
  forkConversation: (entryId?: string) => Promise<void>;
  openInteractiveTerminal: (command: string) => void | Promise<void>;
  openBtw?: (sessionId: string, question?: string) => void | Promise<void>;
  closeProjectSelector: () => void;
  closeSessionSelector: () => void;
  applyModelSlashCommand: (value: string) => void | Promise<void>;
  applyThinkingSlashCommand: (level: string) => void | Promise<void>;
  setCommandPicker: (picker: CommandPickerState | null) => void;
  displayedConfigOptions: () => readonly SessionConfigOption[];
  /** Whether a slash prompt names a runtime extension command (for example /wait). */
  runtimeExtensionCommand: (sessionId: string, text: string) => boolean;
  queueDraftForCurrentRun: (
    text: string,
    attachments: readonly Attachment[],
    draftKey: string,
    draftGeneration: number,
  ) => Promise<void>;
  imagePromptSupported: () => boolean;
  invalidateAttachmentDraft: () => void;
  nextLocalMessageId: () => string;
  appendUserMessage: (text: string, id: string, attachments: readonly Attachment[]) => () => void;
  scrollToLatest: () => Promise<void>;
  prompts: PromptRuntime;
  refreshAutocompleteSettings: (sessionId: string) => Promise<void>;
  refreshSessions: () => void | Promise<void>;
  setErrorMessage: (message: string | null) => void;
  reportError: (error: unknown) => void;
};

export function createPromptSubmit(options: PromptSubmitOptions) {
  const pendingSessionSubmits = new Set<string>();
  const pendingSandboxSubmits = new Set<string>();
  type PreparedPrompt = ReturnType<typeof buildPromptPayload> & {
    transcriptMessageId: string;
    rollback?: () => void;
  };

  /**
   * An explicit user action inside a running HTML sandbox can send data back to
   * the same session. Never touch the composer draft or its attachments.
   */
  async function submitHtmlSandbox(
    sessionId: string,
    messageId: string,
    payload: unknown,
  ): Promise<"sent" | "queued"> {
    return submitGeneratedPrompt(sessionId, sandboxSubmissionPrompt(messageId, payload), "a prototype submission");
  }

  /** A quick-choice block in the latest assistant reply sends the selection. */
  async function submitChoiceActions(sessionId: string, text: string): Promise<"sent" | "queued"> {
    return submitGeneratedPrompt(sessionId, text, "a quick choice");
  }

  async function submitGeneratedPrompt(
    sessionId: string,
    text: string,
    kind: string,
  ): Promise<"sent" | "queued"> {
    const requestClient = options.client();
    if (!requestClient || sessionId !== options.activeSessionId()
      || options.sessionMutationRunning() || options.sessionHistoryLoading()
      || !options.sessionRuntimeReady(sessionId)
      || pendingSessionSubmits.has(sessionId) || pendingSandboxSubmits.has(sessionId)) {
      throw new Error(`This conversation is not ready for ${kind}.`);
    }
    const blocks = [{ type: "text" as const, text }];
    pendingSandboxSubmits.add(sessionId);
    try {
      if (options.promptRunning(sessionId) || options.prompts.hasPromptRun(sessionId)) {
        await requestClient.queueMessage(sessionId, blocks, text);
        if (requestClient !== options.client() || sessionId !== options.activeSessionId()) {
          throw new Error("The conversation changed while queueing the submission.");
        }
        void options.prompts.refreshQueueState(sessionId);
        return "queued";
      }
      // No await between the state check and runPromptRequest: that runtime
      // claims the session synchronously, preventing competing new prompt runs.
      const transcriptMessageId = options.nextLocalMessageId();
      options.appendUserMessage(text, transcriptMessageId, []);
      void options.scrollToLatest();
      void options.prompts.runPromptRequest(requestClient, sessionId, blocks, [], transcriptMessageId)
        .catch(options.reportError);
      void options.refreshSessions();
      return "sent";
    } finally {
      pendingSandboxSubmits.delete(sessionId);
    }
  }

  async function submit(): Promise<void> {
    if (options.sessionMutationRunning()) return;
    const initialDraftKey = options.attachmentDraftKey();
    const initialSkill = options.skill?.current;
    await options.waitForAttachmentDraftSettled(initialDraftKey);
    if (initialDraftKey !== options.attachmentDraftKey()) return;
    if (await options.submitMessageEdit?.()) return;
    if (initialDraftKey !== options.attachmentDraftKey() || initialSkill !== options.skill?.current) return;
    const text = options.promptText().trim();
    const selectedSkill = canApplyPromptSkill(text) ? initialSkill : undefined;
    const attachments = options.promptAttachments();
    if (/^\/btw(?:\s|$)/i.test(text) && attachments.length > 0) {
      options.reportError(new Error("BTW accepts text excerpts in its own pane; the main attachments were kept."));
      return;
    }
    let sessionId = options.activeSessionId();
    let draftKey = options.attachmentDraftKey();
    let draftGeneration = options.attachmentGeneration();
    let preparedPrompt: PreparedPrompt | null = null;
    if (
      (!text && attachments.length === 0 && !selectedSkill)
      || options.sessionMutationRunning()
      || (sessionId !== null && pendingSessionSubmits.has(sessionId))
    ) return;

    const terminalCommand = parseDesktopTerminalCommand(text);
    if (terminalCommand && attachments.length > 0) {
      options.reportError(new Error("Terminal commands cannot include attachments."));
      return;
    }

    if (terminalCommand?.kind === "interactive") {
      options.setErrorMessage(null);
      try {
        options.setPromptText("");
        options.invalidateAttachmentDraft();
        await options.openInteractiveTerminal(terminalCommand.command);
      } catch (error) {
        options.reportError(error);
      }
      return;
    }

    const submitClient = options.client();
    if (!submitClient) return;

    const desktopCommand = parseDesktopSlashCommand(text, attachments.length > 0);
    // Runtime-dependent commands retain their readiness gates. Normal messages
    // can be accepted before history/runtime startup finishes.
    if (sessionId && (selectedSkill || desktopCommand || terminalCommand || text.startsWith("/"))
      && (options.sessionHistoryLoading() || !options.sessionRuntimeReady(sessionId))) return;
    if (desktopCommand) {
      switch (desktopCommand.kind) {
        case "btw": {
          if (!sessionId || !options.openBtw) { options.reportError(new Error("Open a conversation before using BTW.")); return; }
          options.setPromptText("");
          options.invalidateAttachmentDraft();
          try { await options.openBtw(sessionId, desktopCommand.question || undefined); }
          catch (error) {
            if (options.activeSessionId() === sessionId && options.promptText() === "") options.setPromptText(text);
            options.reportError(error);
          }
          return;
        }
        case "new":
        case "new_tab":
          if (sessionId && options.promptRunning(sessionId)) return;
          options.setPromptText("");
          if (desktopCommand.kind === "new" && sessionId && options.supervisor?.isActive()) {
            await options.supervisor.openFresh();
          } else {
            await options.openSessionStartTab();
          }
          break;
        case "enhance":
          if (sessionId && options.promptRunning(sessionId)) return;
          options.setPromptText("");
          await options.enhancePromptDraft(desktopCommand.draft);
          break;
        case "import":
          if (sessionId && options.promptRunning(sessionId)) return;
          options.setPromptText("");
          if (desktopCommand.path) await options.importConversationPath(desktopCommand.path);
          else await options.chooseImportSession();
          break;
        case "queue": {
          let message = desktopCommand.message;
          if (!message && attachments.length === 0) {
            message = await options.requestLocalTextInput("Enter the message to pause and send later.", "Queued message") ?? "";
          }
          if (!message && attachments.length === 0) return;
          await options.deferDraft(message, attachments, { clearComposer: true });
          break;
        }
        case "resume":
          if (sessionId && options.promptRunning(sessionId)) return;
          options.setPromptText("");
          if (desktopCommand.path) await options.resumeConversationPath(desktopCommand.path);
          else options.openSessionSelector();
          break;
        case "search":
          options.setPromptText("");
          options.openSessionSelector(desktopCommand.query, "open");
          break;
        case "delete":
          if (sessionId && options.promptRunning(sessionId)) return;
          options.setPromptText("");
          options.openSessionSelector(desktopCommand.query, "delete");
          break;
        case "jump":
          options.setPromptText("");
          await options.openJumpPicker(desktopCommand.query);
          break;
        case "history":
          options.setPromptText("");
          await options.openHistoryPicker(desktopCommand.query);
          break;
        case "hotkeys":
          options.setPromptText("");
          options.showDesktopHotkeys();
          break;
        case "quit":
          options.setPromptText("");
          await getCurrentWindow().close();
          break;
        case "reload":
          if (sessionId && options.promptRunning(sessionId)) return;
          options.setPromptText("");
          await options.reloadResources();
          break;
        case "fork":
          if (sessionId && options.promptRunning(sessionId)) return;
          options.setPromptText("");
          await options.forkConversation(desktopCommand.entryId);
          break;
        case "model":
          if (sessionId && options.promptRunning(sessionId)) return;
          options.setPromptText("");
          options.closeProjectSelector();
          options.closeSessionSelector();
          if (desktopCommand.value) await options.applyModelSlashCommand(desktopCommand.value);
          else options.setCommandPicker(commandPickerState("model", [...options.displayedConfigOptions()]));
          break;
        case "thinking":
          if (sessionId && options.promptRunning(sessionId)) return;
          options.setPromptText("");
          options.closeProjectSelector();
          options.closeSessionSelector();
          if (desktopCommand.level) await options.applyThinkingSlashCommand(desktopCommand.level);
          else options.setCommandPicker(commandPickerState("thinking", [...options.displayedConfigOptions()]));
          break;
      }
      return;
    }

    const requestText = selectedSkill
      ? skillCommandText(selectedSkill.names, text, attachments.length > 0)
      : text;
    function checkSelectedSkills(): boolean {
      const missing = selectedSkill?.names.find((name) => !options.skill?.available(name));
      if (!missing) return true;
      options.reportError(new Error(`Skill '${missing}' is no longer available. Choose another skill or remove it.`));
      return false;
    }
    if (!sessionId) {
      if (!options.draftSessionTabActive()) return;
      if (!checkSelectedSkills()) return;
      if (!terminalCommand) {
        try {
          const payload = buildPromptPayload(requestText, attachments, options.imagePromptSupported());
          if (!options.beginOptimisticDraftSubmit(text, attachments)) return;
          options.setErrorMessage(null);
          options.setPromptText("");
          options.invalidateAttachmentDraft();
          const transcriptMessageId = options.nextLocalMessageId();
          const rollback = options.appendUserMessage(requestText.trimEnd(), transcriptMessageId, attachments);
          void options.scrollToLatest();
          preparedPrompt = { ...payload, transcriptMessageId, rollback };
        } catch (error) {
          options.reportError(error);
          return;
        }
      }
      sessionId = await options.materializeDraftSession(
        terminalCommand?.kind === "chat" ? undefined : text,
        terminalCommand?.kind === "chat" ? 0 : attachments.length,
      );
      if (!sessionId || submitClient !== options.client()) {
        preparedPrompt?.rollback?.();
        return;
      }
      draftKey = options.attachmentDraftKey();
      draftGeneration = options.attachmentGeneration();
    }
    if (!preparedPrompt && !terminalCommand && !text.startsWith("/")
      && (!options.sessionRuntimeReady(sessionId) || options.sessionHistoryLoading())) {
      const requestClient = options.client();
      if (!requestClient || !options.waitForSessionReady) return;
      let pendingStartup = false;
      const releaseStartup = () => {
        if (!pendingStartup) return;
        pendingStartup = false;
        pendingSessionSubmits.delete(sessionId);
      };
      try {
        const payload = buildPromptPayload(text, attachments, options.imagePromptSupported());
        pendingSessionSubmits.add(sessionId);
        pendingStartup = true;
        options.setErrorMessage(null);
        options.setPromptText("");
        options.invalidateAttachmentDraft();
        const transcriptMessageId = options.nextLocalMessageId();
        options.appendUserMessage(text, transcriptMessageId, attachments);
        void options.scrollToLatest();
        // Capture the target before awaiting: selection changes do not retarget
        // an already accepted message or clear another conversation's input.
        if (!await options.waitForSessionReady(requestClient, sessionId)
          || requestClient !== options.client()) {
          throw new Error("Could not complete session opening. The message was not sent.");
        }
        releaseStartup();
        await options.prompts.runPromptRequest(
          requestClient, sessionId, payload.blocks, payload.fileImages, transcriptMessageId,
        );
        void options.refreshSessions();
      } catch (error) {
        options.reportError(error);
      } finally {
        releaseStartup();
      }
      return;
    }
    if (!options.sessionRuntimeReady(sessionId)) return;

    if (terminalCommand?.kind === "chat") {
      options.setErrorMessage(null);
      try {
        options.setPromptText("");
        options.invalidateAttachmentDraft();
        const requestClient = options.client();
        if (!requestClient) return;
        await requestClient.bash(
          sessionId,
          terminalCommand.command,
          false,
          text,
        );
        void options.refreshSessions();
      } catch (error) {
        options.reportError(error);
      }
      return;
    }

    // Wait controls do not create a transcript message or reset paused state.
    if (attachments.length === 0 && options.runtimeExtensionCommand(sessionId, text)) {
      const requestClient = options.client();
      if (!requestClient) return;
      options.setErrorMessage(null);
      options.setPromptText("");
      options.invalidateAttachmentDraft();
      try {
        await requestClient.prompt(sessionId, [{ type: "text", text }]);
        void options.refreshAutocompleteSettings(sessionId);
      } catch (error) {
        options.reportError(error);
      }
      return;
    }

    // A prepared first prompt was accepted against the draft catalogue. The
    // active catalogue can now be for a different tab or still be loading.
    if (selectedSkill && !preparedPrompt) {
      if (options.promptRunning(sessionId) || options.prompts.hasPromptRun(sessionId)) {
        options.reportError(new Error("Send the selected skills after the agent finishes responding."));
        return;
      }
      if (!checkSelectedSkills()) return;
    } else if (!preparedPrompt && options.promptRunning(sessionId)) {
      if (text.startsWith("/")) {
        options.reportError(new Error(
          "Slash commands cannot run while the agent is responding. Use /queue to pause a message for later.",
        ));
        return;
      }
      await options.queueDraftForCurrentRun(text, attachments, draftKey, draftGeneration);
      return;
    }

    let reloadAfterSlash = false;
    options.setErrorMessage(null);
    try {
      if (!preparedPrompt) {
        const payload = buildPromptPayload(requestText, attachments, options.imagePromptSupported());
        if (
          sessionId !== options.activeSessionId()
          || draftKey !== options.attachmentDraftKey()
          || draftGeneration !== options.attachmentGeneration()
          || attachments !== options.promptAttachments()
        ) return;
        if (selectedSkill) options.skill?.clear(selectedSkill);
        options.setPromptText("");
        options.invalidateAttachmentDraft();
        const transcriptMessageId = options.nextLocalMessageId();
        options.appendUserMessage(requestText.trimEnd(), transcriptMessageId, attachments);
        if (selectedSkill) void options.scrollToLatest().catch(options.reportError);
        else await options.scrollToLatest();
        preparedPrompt = { ...payload, transcriptMessageId };
      }
      const requestClient = options.client();
      if (!requestClient) return;
      await options.prompts.runPromptRequest(
        requestClient,
        sessionId,
        preparedPrompt.blocks,
        preparedPrompt.fileImages,
        preparedPrompt.transcriptMessageId,
      );
      if (text.startsWith("/")) await options.refreshAutocompleteSettings(sessionId);
      reloadAfterSlash = /^\/(?:scoped-models|no-context-files)(?:\s|$)/i.test(text);
      void options.refreshSessions();
    } catch (error) {
      options.reportError(error);
    }
    if (reloadAfterSlash && sessionId === options.activeSessionId()) await options.reloadResources({ echo: false });
  }

  return { submit, submitHtmlSandbox, submitChoiceActions, get editActive() { return options.messageEditActive?.() ?? false; }, cancelEdit: () => options.cancelMessageEdit?.() };
}
