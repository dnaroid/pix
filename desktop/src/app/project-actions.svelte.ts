import type { AcpClient } from "../lib/acp-client";
import { invoke } from "@tauri-apps/api/core";
import { attachmentFromFile, type Attachment, type AttachmentFile } from "../lib/attachments";
import {
  projectTaskFromComposerDraft,
  projectTaskPromptDraft,
  type ProjectTask,
  type ProjectTaskDocument,
} from "../lib/project-tasks";
import { buildPromptPayload } from "./prompt-payload";
import { materializeComposerTaskAttachments } from "./attachment-io";
import { parseDesktopModelRef } from "./desktop-helpers";
import { createProjectPlanActions } from "./project-plan-actions.svelte";
import { buildProjectPlanPrompt } from "./project-plan-prompt";
import { buildTaskPlanAuthoringPrompt, linkedTaskPlan, taskPlanPath, taskPlanRunContext, withTaskPlanLink } from "../lib/project-task-plans";
import type { PlanLaunchOutcome } from "../lib/plan-launches";
/** Receipt of an agent-initiated task launch, resolved on prompt dispatch. */
export interface TaskRunResult {
  sessionId: string;
  outcome: "started" | "opened";
}

export type ProjectActionsOptions = {
  client: () => AcpClient | null;
  workspace: () => string;
  canUseSession: () => boolean;
  tasksSaving: () => boolean;
  taskLoadFailed: () => boolean;
  taskDocument: () => ProjectTaskDocument;
  saveProjectTasks: (document: ProjectTaskDocument, attachments?: readonly Attachment[]) => Promise<boolean>;
  newProjectTaskId: () => string;
  attachmentDraftKey: () => string;
  attachmentGeneration: () => number;
  waitForAttachmentDraftSettled: (key: string) => Promise<void>;
  promptText: () => string;
  promptAttachments: () => readonly Attachment[];
  setPromptText: (text: string) => void;
  activeSessionId: () => string | null;
  invalidateAttachmentDraft: () => void;
  openTasksPanel: (taskId: string) => void | Promise<void>;
  closeProjectSelector: () => void;
  closeSessionSelector: () => void;
  setOperationRunning: (running: boolean) => void;
  setErrorMessage: (message: string | null) => void;
  ensureRuntime: (client: AcpClient, sessionId: string, workspace: string) => Promise<void>;
  runtimeReady: (sessionId: string) => boolean;
  forgetRuntime: (sessionId: string) => void;
  activateSession: (sessionId: string, workspace: string, runtimeReady: boolean) => void;
  prepareTranscriptAttachment: (attachment: Attachment) => Promise<void>;
  taskAttachments?: (workspace: string, taskId: string) => Promise<AttachmentFile[]>;
  imagePromptSupported: () => boolean;
  appendUserMessage: (sessionId: string, text: string, attachments: readonly Attachment[]) => string;
  runPrompt: (
    client: AcpClient,
    sessionId: string,
    blocks: ReturnType<typeof buildPromptPayload>["blocks"],
    fileImages: ReturnType<typeof buildPromptPayload>["fileImages"],
    transcriptMessageId: string,
  ) => Promise<void>;
  scrollToLatest: () => Promise<void>;
  refreshSessions: () => void | Promise<void>;
  loadSession: (sessionId: string) => Promise<void>;
  sessionMutationRunning: () => boolean;
  /** Startup restoration may replace the active session while it runs. */
  workspaceOpening?: () => boolean;
  planAvailable?: (path: string) => boolean;
  /** Remember which saved plan a new session executes (HUD context). */
  recordPlanLaunch?: (workspace: string, sessionId: string, path: string) => void;
  /** Settle a recorded launch whose prompt never started. */
  settlePlanLaunch?: (sessionId: string, outcome: import("../lib/plan-launches").PlanLaunchOutcome, workspace: string) => void;
  nextLocalMessageId: () => string;
  reportError: (error: unknown) => void;
};

export function createProjectActions(options: ProjectActionsOptions) {
  let actionId = $state<string | null>(null);
  let generation = 0;
  const plans = createProjectPlanActions(options, () => actionId !== null);

  async function createTaskFromComposer(): Promise<void> {
    if (!options.workspace() || options.tasksSaving() || options.taskLoadFailed()) return;
    const initialDraftKey = options.attachmentDraftKey();
    await options.waitForAttachmentDraftSettled(initialDraftKey);
    if (
      initialDraftKey !== options.attachmentDraftKey()
      || !options.workspace()
      || options.tasksSaving()
      || options.taskLoadFailed()
    ) return;

    const requestWorkspace = options.workspace();
    const requestClient = options.client();
    const requestSessionId = options.activeSessionId();
    const draftKey = options.attachmentDraftKey();
    const draftGeneration = options.attachmentGeneration();
    const text = options.promptText();
    const attachments = options.promptAttachments();
    let storedAttachments: Attachment[];
    try {
      storedAttachments = await materializeComposerTaskAttachments(
        attachments,
        requestWorkspace,
        requestClient,
        requestSessionId,
      );
    } catch (error) {
      options.reportError(error);
      return;
    }
    if (options.workspace() !== requestWorkspace || options.tasksSaving() || options.taskLoadFailed()) return;
    const timestamp = new Date().toISOString();
    const task = projectTaskFromComposerDraft(text, storedAttachments, options.newProjectTaskId(), timestamp);
    if (!task) return;

    const saved = await options.saveProjectTasks({
      ...options.taskDocument(),
      tasks: [task, ...options.taskDocument().tasks],
    }, storedAttachments);
    if (!saved || options.workspace() !== requestWorkspace) return;
    await options.openTasksPanel(task.id);

    if (
      options.activeSessionId() === requestSessionId
      && options.attachmentDraftKey() === draftKey
      && options.attachmentGeneration() === draftGeneration
      && options.promptText() === text
      && options.promptAttachments() === attachments
    ) {
      options.setPromptText("");
      options.invalidateAttachmentDraft();
    }
  }

  async function runTask(task: ProjectTask, launch?: { signal: AbortSignal; modelRef?: string; prefix?: string; started: (result: TaskRunResult) => void }): Promise<void> {
    launch?.signal.throwIfAborted();
    // A caller may still hold the pre-launch row after its session was saved.
    task = options.taskDocument().tasks.find((candidate) => candidate.id === task.id) ?? task;
    if (task.sessionId) {
      if (launch && (actionId || plans.actionId || options.sessionMutationRunning())) throw new Error("Task launch is busy");
      await openTaskSession(task);
      launch?.signal.throwIfAborted();
      if (options.activeSessionId() === task.sessionId) launch?.started({ sessionId: task.sessionId, outcome: "opened" });
      return;
    }
    const requestClient = options.client();
    const requestWorkspace = options.workspace();
    if (!requestClient || !requestWorkspace || !options.canUseSession() || options.tasksSaving()
      || options.taskLoadFailed() || options.workspaceOpening?.() || actionId || plans.actionId) return;
    const requestGeneration = generation;
    const ownsRuntime = () => requestGeneration === generation
      && requestClient === options.client() && requestWorkspace === options.workspace();
    // Once linking begins it may already have committed in SQLite, even before
    // its promise resolves. Cancellation must not strand a linked, unsent task.
    let committing = false;
    const current = () => ownsRuntime() && (committing || !launch?.signal.aborted);
    let preparing = true;
    let unsentPlanSession: string | null = null;
    let unsentPlanOutcome: PlanLaunchOutcome = "cancelled";
    const finishPreparation = () => {
      if (!preparing) return;
      preparing = false;
      if (requestGeneration !== generation) return;
      if (ownsRuntime()) options.setOperationRunning(false);
      actionId = null;
    };
    options.closeProjectSelector();
    options.closeSessionSelector();
    options.setOperationRunning(true);
    actionId = task.id;
    options.setErrorMessage(null);
    try {
      const taskDraft = projectTaskPromptDraft(task);
      // A task with a saved linked plan executes that plan instead of the raw task text.
      const planPath = linkedTaskPlan(task);
      const runsPlan = Boolean(planPath && options.planAvailable?.(planPath));
      const basePrompt = runsPlan && planPath
        ? { ...taskDraft, text: buildProjectPlanPrompt(planPath) + taskPlanRunContext(task) }
        : taskDraft;
      const taskFiles = await (options.taskAttachments
        ? options.taskAttachments(requestWorkspace, task.id)
        : invoke<AttachmentFile[]>("read_project_task_attachments", { workspace: requestWorkspace, id: task.id }));
      if (!current()) return;
      const taskPrompt = {
        ...basePrompt,
        text: `${launch?.prefix ?? ""}${basePrompt.text}`,
        attachments: [
          ...basePrompt.attachments,
          ...taskFiles.map((file, index) => attachmentFromFile(file, `task:${task.id}:sqlite:${index}`)),
        ],
      };
      await Promise.all(taskPrompt.attachments.map((attachment) => options.prepareTranscriptAttachment(attachment)));
      const payload = buildPromptPayload(taskPrompt.text, taskPrompt.attachments, options.imagePromptSupported());
      if (!current()) return;
      const modelRef = launch?.modelRef ?? task.modelRef;
      const chosenModel = modelRef ? parseDesktopModelRef(modelRef) : undefined;
      if (modelRef && !chosenModel) throw new Error("Assigned task model must use provider/model[:thinking] format.");
      const response = chosenModel
        ? await requestClient.newSession(requestWorkspace, {
            modelRef: chosenModel.modelRef,
            ...(chosenModel.thinking ? { thinkingLevel: chosenModel.thinking } : {}),
          })
        : await requestClient.newSession(requestWorkspace);
      if (!current()) {
        options.forgetRuntime(response.sessionId);
        void requestClient.closeSession(response.sessionId).catch(options.reportError);
        return;
      }
      options.activateSession(response.sessionId, requestWorkspace, false);
      if (runsPlan && planPath) {
        options.recordPlanLaunch?.(requestWorkspace, response.sessionId, planPath);
        unsentPlanSession = response.sessionId;
      }
      const active = () => current() && options.activeSessionId() === response.sessionId;
      await options.ensureRuntime(requestClient, response.sessionId, requestWorkspace);
      if (!active()) return;
      if (!options.runtimeReady(response.sessionId)) {
        unsentPlanOutcome = "failed";
        return;
      }
      void options.refreshSessions();

      const timestamp = new Date().toISOString();
      const document = options.taskDocument();
      committing = true;
      const saved = await options.saveProjectTasks({
        ...document,
        tasks: document.tasks.map((candidate) => candidate.id === task.id
          ? {
              ...candidate,
              status: candidate.status === "done" ? "done" : "in-progress",
              sessionId: response.sessionId,
              updatedAt: timestamp,
            }
          : candidate),
      });
      if (!saved || !active()) return;

      const transcriptMessageId = options.appendUserMessage(
        response.sessionId,
        taskPrompt.text,
        taskPrompt.attachments,
      );
      await options.scrollToLatest();
      if (!active()) return;
      const promptRun = options.runPrompt(
        requestClient,
        response.sessionId,
        payload.blocks,
        payload.fileImages,
        transcriptMessageId,
      );
      unsentPlanSession = null;
      // Only session preparation is exclusive. The per-session prompt lifecycle
      // now owns the run; its completion must not unlock a later task launch.
      finishPreparation();
      launch?.started({ sessionId: response.sessionId, outcome: "started" });
      await promptRun;
      if (current()) void options.refreshSessions();
    } catch (error) {
      unsentPlanOutcome = "failed";
      if (current()) options.reportError(error);
      if (launch) throw error;
    } finally {
      if (unsentPlanSession) options.settlePlanLaunch?.(unsentPlanSession, unsentPlanOutcome, requestWorkspace);
      finishPreparation();
    }
  }

  /** Resolve on prompt dispatch, never on the child agent's eventual completion. */
  function runTaskFromAgent(task: ProjectTask, signal: AbortSignal, modelRef?: string, prefix?: string): Promise<TaskRunResult> {
    return new Promise((resolve, reject) => {
      let started = false;
      void runTask(task, { signal, modelRef, ...(prefix ? { prefix } : {}), started: (result) => { started = true; resolve(result); } }).then(() => {
        if (!started) reject(new Error("Task launch did not start; inspect the task sessionId and Desktop diagnostics before retrying"));
      }, reject);
    });
  }

  /** Start a planning session whose output path is linked to the task up front. */
  async function createTaskPlan(task: ProjectTask): Promise<void> {
    const requestClient = options.client();
    const requestWorkspace = options.workspace();
    if (!requestClient || !requestWorkspace || !options.canUseSession() || options.tasksSaving()
      || options.taskLoadFailed() || options.sessionMutationRunning() || actionId || plans.actionId) return;
    if (linkedTaskPlan(task)) return;
    const path = taskPlanPath(task);
    const current = () => options.client() === requestClient && options.workspace() === requestWorkspace;
    options.closeProjectSelector();
    options.closeSessionSelector();
    options.setOperationRunning(true);
    actionId = task.id;
    options.setErrorMessage(null);
    try {
      const document = options.taskDocument();
      const latest = document.tasks.find((candidate) => candidate.id === task.id);
      if (!latest) return;
      const timestamp = new Date().toISOString();
      const linked = withTaskPlanLink(latest, path, timestamp);
      const saved = await options.saveProjectTasks({
        ...document,
        tasks: document.tasks.map((candidate) => candidate.id === task.id ? linked : candidate),
      });
      if (!saved || !current()) return;
      const response = await requestClient.newSession(requestWorkspace);
      if (!current()) {
        options.forgetRuntime(response.sessionId);
        void requestClient.closeSession(response.sessionId).catch(() => undefined);
        return;
      }
      options.activateSession(response.sessionId, requestWorkspace, false);
      await options.ensureRuntime(requestClient, response.sessionId, requestWorkspace);
      if (!current() || options.activeSessionId() !== response.sessionId || !options.runtimeReady(response.sessionId)) return;
      void options.refreshSessions();
      const text = buildTaskPlanAuthoringPrompt(linked, path);
      const messageId = options.appendUserMessage(response.sessionId, text, []);
      await options.scrollToLatest();
      if (!current() || options.activeSessionId() !== response.sessionId) return;
      options.setOperationRunning(false);
      await options.runPrompt(requestClient, response.sessionId, [{ type: "text", text }], [], messageId);
      if (current()) void options.refreshSessions();
    } catch (error) {
      if (current()) options.reportError(error);
    } finally {
      if (options.workspace() === requestWorkspace) {
        options.setOperationRunning(false);
        actionId = null;
      }
    }
  }

  async function openTaskSession(task: ProjectTask): Promise<void> {
    if (!task.sessionId || actionId || plans.actionId || options.sessionMutationRunning()) return;
    if (task.sessionId === options.activeSessionId()) return;
    actionId = task.id;
    try {
      await options.loadSession(task.sessionId);
    } finally {
      actionId = null;
    }
  }

  function reset(): void {
    generation += 1;
    actionId = null;
    plans.reset();
  }

  return {
    get actionId() { return actionId ?? plans.actionId; },
    runPlan: plans.runPlan,
    startFromAgent: plans.startFromAgent,
    resumePlan: plans.resumePlan,
    createTaskFromComposer,
    runTask,
    runTaskFromAgent,
    createTaskPlan,
    openTaskSession,
    reset,
  };
}
