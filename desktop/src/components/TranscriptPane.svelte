<script lang="ts">
  import ArrowDown from "@lucide/svelte/icons/arrow-down";
  import Brain from "@lucide/svelte/icons/brain";
  import ChevronRight from "@lucide/svelte/icons/chevron-right";
  import CopyIcon from "@lucide/svelte/icons/copy";
  import EllipsisVertical from "@lucide/svelte/icons/ellipsis-vertical";
  import GitFork from "@lucide/svelte/icons/git-fork";
  import PanelTopOpen from "@lucide/svelte/icons/panel-top-open";
  import Pause from "@lucide/svelte/icons/pause";
  import TriangleAlert from "@lucide/svelte/icons/triangle-alert";
  import Undo2 from "@lucide/svelte/icons/undo-2";
  import Pencil from "@lucide/svelte/icons/pencil";
  import ZoomIn from "@lucide/svelte/icons/zoom-in";
  import { createTranscriptImageZoom } from "./transcript-image-zoom";
  import { openImageWindow } from "../lib/image-window";
  import { createDiagnosticLogger } from "../lib/diagnostic-logging";
  import "../styles/transcript-image-zoom.css";
  import { onDestroy, tick, untrack } from "svelte";
  import type { TranscriptMountWindow } from "../app/transcript-mount-window.svelte";
  import type { Attachment } from "../lib/attachments";
  import { agentPauseJustTriggered, type AgentControlState } from "../lib/agent-control";
  import type { LspMissingSuggestion } from "../lib/lsp-onboarding";
  import type { ProjectFileLineRange } from "../lib/project-files";
  import { transcriptNotice } from "../lib/transcript-notice";
  import { isClaudeLoginError } from "../lib/claude-login-recovery";
  import ClaudeLoginAction from "./ClaudeLoginAction.svelte";
  import {
    activityClockIntervalMs,
    formatTranscriptDuration,
    groupTranscriptItems,
    latestActiveActivityStart,
    type MessageItem,
    type TranscriptDisplayItem,
    type TranscriptState,
  } from "../lib/transcript";
  import { choiceActionsPresentation, latestChoiceActionsMessageId } from "../lib/choice-actions-replies";
  import ChoiceActionsReply from "./ChoiceActionsReply.svelte";
  import AttachmentGrid from "./AttachmentGrid.svelte";
  import MarkdownText from "./MarkdownText.svelte";
  import TranscriptActivityGroup from "./TranscriptActivityGroup.svelte";
  import { createTranscriptHistoryPager } from "./transcript-history-pager";
  import { transcriptMediaViewport } from "./transcript-media-viewport";
  import {
    createTranscriptUserMessageMenuController,
    userMessageMenuCommands,
    type UserMessageAction,
  } from "./transcript-user-message-menu-controller.svelte";

  let {
    transcript,
    activeSessionId,
    runtimeReady = true,
    workspace,
    promptRunning,
    messageMutationRunning = promptRunning,
    agentControlState = "idle",
    operationRunning,
    historyLoading,
    pane = $bindable(null),
    content = $bindable(null),
    showScrollToBottom,
    scrollRestoring = false,
    mountWindow,
    onMountMissing,
    onScroll,
    onScrollToBottom,
    onLoadOlderHistory,
    onChooseWorkspace,
    onOpenAttachment,
    onPrepareAttachment,
    onValidateProjectFile,
    onValidateLocalFile,
    onOpenProjectFile,
    onResolveProjectMedia,
    onOpenLocalFile,
    onResolveLocalMedia,
    onOpenSubagentSession,
    onLoadToolResult,
    onUserMessageAction,
    onHtmlSandboxSubmit,
    onChoiceActionsSubmit,
    onOpenClaudeLoginTerminal,
    onClaudeLoginError,
    lspSuggestion,
    onInstallLsp,
    onDismissLsp,
  }: {
    transcript: TranscriptState;
    activeSessionId: string | null;
    runtimeReady?: boolean;
    workspace: string;
    promptRunning: boolean;
    messageMutationRunning?: boolean;
    agentControlState?: AgentControlState;
    operationRunning: boolean;
    historyLoading: boolean;
    pane?: HTMLDivElement | null;
    content?: HTMLDivElement | null;
    showScrollToBottom: boolean;
    scrollRestoring?: boolean;
    /** Omit to mount every entry at once. */
    mountWindow?: TranscriptMountWindow;
    onMountMissing?: (items: () => readonly TranscriptDisplayItem[]) => void;
    onScroll: () => void;
    onScrollToBottom: () => void;
    onLoadOlderHistory: () => Promise<boolean>;
    onChooseWorkspace: () => void;
    onOpenAttachment: (attachment: Attachment) => void;
    onPrepareAttachment: (attachment: Attachment) => Promise<void>;
    onValidateProjectFile: (path: string) => Promise<boolean | "directory">;
    onValidateLocalFile: (path: string) => Promise<boolean | "directory">;
    onOpenProjectFile: (path: string, range?: ProjectFileLineRange) => void | Promise<void>;
    onResolveProjectMedia: (path: string) => Promise<Attachment | undefined>;
    onOpenLocalFile: (path: string) => void | Promise<void>;
    onResolveLocalMedia: (path: string) => Promise<Attachment | undefined>;
    onLoadToolResult: (toolCallId: string) => void;
    onOpenSubagentSession?: (runDir: string, agentId: string) => void;
    onUserMessageAction: (message: MessageItem, action: UserMessageAction) => void | Promise<void>;
    onHtmlSandboxSubmit?: (messageId: string, payload: unknown) => Promise<"sent" | "queued">;
    onChoiceActionsSubmit?: (text: string) => Promise<"sent" | "queued">;
    onOpenClaudeLoginTerminal?: (command: string) => Promise<void>;
    onClaudeLoginError?: (error: unknown) => void;
    lspSuggestion?: LspMissingSuggestion;
    onInstallLsp?: () => void;
    onDismissLsp?: () => void;
  } = $props();

  let displayItems = $derived(groupTranscriptItems(transcript.items));
  // Every new view starts from the entries around the reading position.
  untrack(() => mountWindow?.begin());
  const mountedItems = $derived(mountWindow?.visible(displayItems) ?? displayItems);
  // An empty chat may still be loading: keep the window until its entries arrive.
  const mounting = $derived(mountWindow !== undefined && !mountWindow.complete && displayItems.length > 0);
  const choicePresentation = $derived(choiceActionsPresentation(displayItems));
  const choiceReplies = $derived(choicePresentation.replies);
  // Quick-choice blocks accept input only in the latest checklist of a settled
  // turn (even if the agent kept replying after it); any later user message
  // makes them read-only history.
  const choiceActionsMessageId = $derived(promptRunning ? undefined : latestChoiceActionsMessageId(displayItems));
  // Historical errors remain readable, but sign-in recovery belongs only to
  // the final notice of a settled turn, never to an older failed attempt.
  const claudeLoginContinueItemId = $derived(promptRunning ? undefined : displayItems.at(-1)?.id);
  let activityNowMs = $state(Date.now());
  const latestActiveStartMs = $derived(latestActiveActivityStart(displayItems));
  // Only flips when the newest live group crosses the 10 s tenths/seconds display boundary.
  const activityClockMs = $derived(activityClockIntervalMs(latestActiveStartMs, activityNowMs));
  let pauseToastVisible = $state(false);
  let pauseToastTimer: number | undefined;
  let previousAgentControl: { sessionId: string | null; state: AgentControlState } | undefined;
  const PAUSE_TOAST_DURATION_MS = 2_400;

  // One pane-level clock updates every live collapsed header, ticking only as
  // often as the displayed precision changes. Completed rows receive no clock
  // prop, so their persisted final duration stays static.
  $effect(() => {
    const intervalMs = activityClockMs;
    if (intervalMs === undefined) return;
    activityNowMs = Date.now();
    const timer = window.setInterval(() => activityNowMs = Date.now(), intervalMs);
    return () => window.clearInterval(timer);
  });

  const userMessageMenuController = createTranscriptUserMessageMenuController({
    items: () => displayItems,
    activeSessionId: () => activeSessionId,
    runtimeReady: () => runtimeReady,
    promptRunning: () => messageMutationRunning,
    operationRunning: () => operationRunning,
    historyLoading: () => historyLoading,
    onScroll: () => onScroll(),
    onAction: (message, action) => onUserMessageAction(message, action),
  });
  const userMessageMenuState = userMessageMenuController.state;
  const copyMessageCommand = userMessageMenuCommands.copy;
  const forkMessageCommand = userMessageMenuCommands.fork;
  const forkNewTabCommand = userMessageMenuCommands.forkNewTab;
  const undoMessageCommand = userMessageMenuCommands.undo;
  const editMessageCommand = userMessageMenuCommands.edit;
  const activeUserMessageMenu = $derived(userMessageMenuState.activeId);
  const userMessageMenuPosition = $derived(userMessageMenuState.position);
  const canMutateUserMessages = $derived(userMessageMenuController.canMutate);
  const canForkUserMessageNewTab = $derived(userMessageMenuController.canForkNewTab);
  const activeUserMessage = $derived(userMessageMenuController.activeMessage);

  onDestroy(userMessageMenuController.dispose);
  onDestroy(() => {
    if (pauseToastTimer !== undefined) window.clearTimeout(pauseToastTimer);
  });

  $effect(() => {
    const current = { sessionId: activeSessionId, state: agentControlState };
    const previous = previousAgentControl;
    const showPauseToast = agentPauseJustTriggered(previous, current);
    const sessionChanged = previous !== undefined && previous.sessionId !== current.sessionId;
    previousAgentControl = current;

    if (showPauseToast) {
      if (pauseToastTimer !== undefined) window.clearTimeout(pauseToastTimer);
      pauseToastVisible = true;
      pauseToastTimer = window.setTimeout(() => {
        pauseToastTimer = undefined;
        pauseToastVisible = false;
      }, PAUSE_TOAST_DURATION_MS);
      return;
    }

    if (sessionChanged || current.state !== "paused") {
      if (pauseToastTimer !== undefined) {
        window.clearTimeout(pauseToastTimer);
        pauseToastTimer = undefined;
      }
      pauseToastVisible = false;
    }
  });

  function isServiceItem(item: TranscriptDisplayItem | undefined): boolean {
    return item?.type === "activity-group"
      || (item?.type === "message" && (item.role === "thought" || item.role === "system"));
  }

  function transcriptGapClass(
    item: TranscriptDisplayItem,
    next: TranscriptDisplayItem | undefined,
  ): string {
    if (next?.type === "message" && next.role === "user") return "mb-5";
    if (isServiceItem(item) && isServiceItem(next)) return "mb-1";
    return isServiceItem(item) || isServiceItem(next) ? "mb-2" : "mb-6";
  }

  function durationLabel(startedAtMs: number | undefined, endedAtMs: number | undefined): string | undefined {
    if (startedAtMs === undefined || endedAtMs === undefined) return undefined;
    return formatTranscriptDuration(Math.max(0, endedAtMs - startedAtMs));
  }

  const handleUserMessageMenuKeydown = userMessageMenuController.handleMenuKeydown;
  const toggleUserMessageMenu = userMessageMenuController.toggle;
  const openUserMessageContextMenu = userMessageMenuController.openContextMenu;
  const handleWindowClick = userMessageMenuController.handleWindowClick;
  const handleWindowKeydown = userMessageMenuController.handleWindowKeydown;
  const handleWindowResize = userMessageMenuController.handleWindowResize;
  const handlePaneScroll = userMessageMenuController.handlePaneScroll;
  const runUserMessageAction = userMessageMenuController.runAction;

  const historyPager = createTranscriptHistoryPager({
    pane: () => pane,
    activeSessionId: () => activeSessionId,
    followsLatest: () => !showScrollToBottom,
    restoring: () => scrollRestoring || mounting,
    loadOlder: () => onLoadOlderHistory(),
    afterRender: tick,
    onScroll: handlePaneScroll,
  });
  onDestroy(historyPager.dispose);

  const handleTranscriptPaneScroll = historyPager.handleScroll;

  let zoomIcon: HTMLSpanElement | undefined;
  const imageWindowDiagnostics = createDiagnosticLogger(() => ({ workspace: workspace ?? "", sessionId: activeSessionId }));
  const imageZoom = createTranscriptImageZoom(
    () => zoomIcon?.querySelector("svg") ?? undefined,
    (image) => { void openImageWindow(image).catch((error) => imageWindowDiagnostics.warn("image-window:open", error)); },
  );

  // Mount the missing entries over the next frames, once the position is restored.
  $effect(() => {
    if (!mounting || scrollRestoring || !content) return;
    let frame = requestAnimationFrame(function mountMissing() {
      onMountMissing?.(() => displayItems);
      if (mounting) frame = requestAnimationFrame(mountMissing);
    });
    return () => cancelAnimationFrame(frame);
  });

  $effect(() => {
    const sessionId = activeSessionId;
    const itemCount = transcript.items.length;
    const loading = historyLoading;
    if (scrollRestoring || mounting) return;
    if (!sessionId || loading || itemCount === 0) return;
    void tick().then(() => historyPager.loadAtTop());
  });
</script>

<svelte:window onclick={handleWindowClick} onkeydown={handleWindowKeydown} onresize={handleWindowResize} />

<span hidden aria-hidden="true" bind:this={zoomIcon}><ZoomIn size={16} aria-hidden="true" /></span>

<div class="relative row-start-2 min-h-0 min-w-0">
  <div class="transcript-pane h-full min-h-0 overflow-auto" bind:this={pane} use:transcriptMediaViewport use:imageZoom style="--chat-media-width: 100%" aria-live="polite" onscroll={handleTranscriptPaneScroll}>
  {#if !activeSessionId && !workspace}
    <section class="grid h-full place-items-center content-center p-10 text-center">
      <div class="mb-[18px] grid h-11 w-11 place-items-center rounded-md border border-border bg-panel-strong font-semibold text-primary">P</div>
      <h2 class="mb-2 text-lg font-medium text-foreground">Open a workspace</h2>
      <p class="mb-5 max-w-[470px] text-sm leading-relaxed text-muted-foreground">
        Choose a folder to begin a Pix session.
      </p>
      <button
        class="rounded-md border border-border bg-panel-strong px-3.5 py-2 text-foreground hover:bg-panel-hover focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring disabled:cursor-default disabled:opacity-40"
        onclick={onChooseWorkspace}
        disabled={promptRunning || operationRunning}
      >Choose workspace</button>
    </section>
  {:else if activeSessionId && transcript.items.length === 0 && historyLoading}
    <section class="grid min-h-[220px] place-items-center content-center p-10 text-center">
      <p class="text-sm text-muted-foreground" role="status">Loading conversation…</p>
    </section>
  {:else if transcript.items.length === 0}
    <section class="grid min-h-[220px] place-items-center content-center p-10 text-center">
      <h2 class="mb-2 text-lg font-medium text-foreground">What should we work on?</h2>
      <p class="mb-5 max-w-[470px] text-sm leading-relaxed text-muted-foreground">
        Pix can inspect this workspace, edit files, and run your development tools.
      </p>
    </section>
  {:else}
    <div class="transcript-content mx-auto w-[calc(100%-3rem)] max-w-[53rem] pt-[22px] pb-8 max-[760px]:w-[calc(100%-1.5rem)]" bind:this={content}>
      {#each mountedItems as item, index (item.id)}
        {@const gapClass = transcriptGapClass(item, mountedItems[index + 1])}
        {#if item.type === "message"}
          {#if item.role === "thought"}
            {@const thoughtDuration = durationLabel(item.startedAtMs, item.endedAtMs)}
            <details class={["transcript-entry group w-full min-w-0 text-xs text-muted-foreground", gapClass]} data-transcript-entry-id={item.id}>
              <summary class="grid min-h-4 list-none grid-cols-[14px_12px_minmax(0,1fr)] items-center gap-x-1.5 leading-tight text-muted-foreground/80 transition-colors select-none hover:text-foreground group-open:mb-1 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring [&::-webkit-details-marker]:hidden">
                <ChevronRight class="h-3.5 w-3.5 shrink-0 transition-transform group-open:rotate-90 motion-reduce:transition-none" aria-hidden="true" />
                <Brain class="h-3 w-3 shrink-0 text-primary/65" aria-hidden="true" />
                <span class="flex min-w-0 items-baseline gap-x-1.5 overflow-hidden">
                  <span class="truncate">thinking</span>
                  {#if thoughtDuration}<span class="shrink-0 text-muted-foreground/45">{thoughtDuration}</span>{/if}
                </span>
              </summary>
              <div class="relative ml-[7px] pl-2.5 text-muted-foreground">
                <button
                  type="button"
                  aria-label="Collapse thinking"
                  class="group/thought-gutter absolute inset-y-0 -left-[7px] z-10 flex w-[14px] cursor-pointer justify-center focus-visible:rounded-sm focus-visible:outline-2 focus-visible:outline-ring"
                  onclick={(event) => {
                    const details = (event.currentTarget as HTMLButtonElement).closest("details");
                    if (details) { details.open = false; details.querySelector("summary")?.focus(); }
                  }}
                ><span class="h-full w-px bg-transparent transition-colors duration-150 group-hover/thought-gutter:bg-code-border group-focus-visible/thought-gutter:bg-foreground/50" aria-hidden="true"></span></button>
                <MarkdownText text={item.text} compact dense fitTables {onValidateProjectFile} {onValidateLocalFile} {onOpenProjectFile} {onResolveProjectMedia} {onOpenLocalFile} {onResolveLocalMedia} />
              </div>
            </details>
          {:else if item.role === "user"}
            {@const choiceReply = choiceReplies.get(item.id)}
            <div
              class={["transcript-entry group/user-message relative", gapClass]}
              data-transcript-entry-id={item.id}
            >
              <article
                class="w-full min-w-0 rounded-r-sm border-l-[3px] border-chat-user-border bg-chat-user py-3 pr-10 pl-3 text-foreground"
                oncontextmenu={(event) => openUserMessageContextMenu(event, item.id)}
              >
                <AttachmentGrid attachments={item.attachments} onOpen={onOpenAttachment} onPrepare={onPrepareAttachment} />
                {#if choiceReply}
                  <ChoiceActionsReply actions={choiceReply} />
                {:else if item.text}
                  <MarkdownText text={item.text} dense fitTables {onValidateProjectFile} {onValidateLocalFile} {onOpenProjectFile} {onResolveProjectMedia} {onOpenLocalFile} {onResolveLocalMedia} />
                {/if}
              </article>
              <button
                type="button"
                class="absolute top-1.5 right-1.5 grid h-6 w-6 place-items-center rounded-sm bg-transparent text-muted-foreground opacity-0 transition-opacity hover:bg-panel-hover hover:text-foreground focus-visible:opacity-100 focus-visible:outline-2 focus-visible:outline-ring group-hover/user-message:opacity-100"
                aria-label="Message actions"
                aria-haspopup="menu"
                aria-expanded={activeUserMessageMenu === item.id}
                onclick={(event) => toggleUserMessageMenu(event, item.id)}
              >
                <EllipsisVertical class="h-3.5 w-3.5" aria-hidden="true" />
              </button>
            </div>
          {:else if item.role === "system"}
            {@const notice = transcriptNotice(item.messageId, item.text)}
            {#if notice}
              <article class={["transcript-entry flex min-w-0 gap-2.5 rounded-sm border-l-[3px] bg-panel-strong px-3 py-2 text-xs", notice.severity === "warning" ? "border-tool-warning" : "border-tool-error", gapClass]} data-transcript-entry-id={item.id} role={notice.severity === "warning" ? "status" : "alert"}>
                <TriangleAlert class={["mt-0.5 h-4 w-4 shrink-0", notice.severity === "warning" ? "text-tool-warning" : "text-tool-error"]} aria-hidden="true" />
                <div class="min-w-0 flex-1">
                  <div class="font-semibold text-foreground">{notice.title}</div>
                  <AttachmentGrid attachments={item.attachments} onOpen={onOpenAttachment} onPrepare={onPrepareAttachment} />
                  <p class="mt-1 whitespace-pre-wrap break-words font-mono text-muted-foreground">{item.text}</p>
                  {#if item.id === claudeLoginContinueItemId && onOpenClaudeLoginTerminal && onClaudeLoginError && isClaudeLoginError(item.messageId, item.text)}
                    {#key activeSessionId}
                      <ClaudeLoginAction
                        onOpenTerminal={onOpenClaudeLoginTerminal}
                        onError={onClaudeLoginError}
                        onContinue={onChoiceActionsSubmit && item.id === claudeLoginContinueItemId ? () => onChoiceActionsSubmit("Continue") : undefined}
                      />
                    {/key}
                  {/if}
                </div>
              </article>
            {:else}
              <article class={["transcript-entry w-full min-w-0 font-mono text-xs text-muted-foreground", gapClass]} data-transcript-entry-id={item.id}>
                <AttachmentGrid attachments={item.attachments} onOpen={onOpenAttachment} onPrepare={onPrepareAttachment} />
                {#if item.text}<MarkdownText text={item.text} compact dense fitTables {onValidateProjectFile} {onValidateLocalFile} {onOpenProjectFile} {onResolveProjectMedia} {onOpenLocalFile} {onResolveLocalMedia} />{/if}
              </article>
            {/if}
          {:else}
            <article
              class={["transcript-entry w-full min-w-0 text-foreground", gapClass]}
              data-transcript-entry-id={item.id}
            >
              <AttachmentGrid attachments={item.attachments} onOpen={onOpenAttachment} onPrepare={onPrepareAttachment} />
              {#if item.text}<MarkdownText text={item.text} dense fitTables enableHtmlSandbox={!!onHtmlSandboxSubmit} onHtmlSandboxSubmit={onHtmlSandboxSubmit ? (payload) => onHtmlSandboxSubmit(item.id, payload) : undefined} choiceActionsActive={item.id === choiceActionsMessageId} answeredChoiceActions={choicePresentation.answeredBlocks.get(item.id)} choiceActionsScope={activeSessionId ? JSON.stringify([activeSessionId, item.id]) : undefined} {onChoiceActionsSubmit} {onValidateProjectFile} {onValidateLocalFile} {onOpenProjectFile} {onResolveProjectMedia} {onOpenLocalFile} {onResolveLocalMedia} />{/if}
            </article>
          {/if}
        {:else}
          {#key activeSessionId}
            <TranscriptActivityGroup
              {item} nowMs={item.active ? activityNowMs : undefined} {gapClass} {onLoadToolResult} {onOpenAttachment} {onPrepareAttachment}
              {onValidateProjectFile} {onValidateLocalFile} {onOpenProjectFile}
              {onResolveProjectMedia} {onOpenLocalFile} {onResolveLocalMedia} {onOpenSubagentSession}
            />
          {/key}
        {/if}
      {/each}
    </div>
    {/if}
  </div>
  {#if pauseToastVisible}
    <div class="pointer-events-none absolute inset-0 z-30 grid place-items-center p-4" aria-live="polite">
      <div
        class="flex items-center gap-2 rounded-md border border-border bg-popover/95 px-3 py-2 text-xs font-medium text-popover-foreground shadow-md"
        role="status"
        data-agent-pause-toast
      >
        <Pause class="h-3.5 w-3.5 text-muted-foreground" aria-hidden="true" />
        <span>Agent paused</span>
      </div>
    </div>
  {/if}
  {#if lspSuggestion}
    <div class="pointer-events-none absolute inset-0 z-40 grid place-items-center p-4" aria-live="polite">
      <div class="pointer-events-auto w-full max-w-md rounded-md border border-tool-warning/35 bg-popover p-3 text-popover-foreground shadow-md" role="alert" data-lsp-onboarding-toast>
        <div class="flex items-start gap-2.5">
          <TriangleAlert class="mt-0.5 h-4 w-4 shrink-0 text-tool-warning" aria-hidden="true" />
          <div class="min-w-0 flex-1">
            <div class="text-xs font-medium text-foreground">No LSP registered for {lspSuggestion.languageLabel}</div>
            <div class="mt-1 text-xs leading-4 text-muted-foreground">
              Pix edited <span class="font-mono text-foreground">{lspSuggestion.path}</span>. Pause at the next safe turn boundary and install {lspSuggestion.serverLabel} automatically?
            </div>
            <div class="mt-2.5 flex items-center gap-2">
              <button class="h-7 rounded-md bg-primary px-2.5 text-xs font-medium text-primary-foreground hover:opacity-90 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring" type="button" onclick={onInstallLsp}>
                {promptRunning && agentControlState !== "paused" ? "Pause & install" : "Install LSP"}
              </button>
              <button class="h-7 rounded-md border border-border bg-panel-strong px-2.5 text-xs text-foreground hover:bg-panel-hover focus-visible:outline-2 focus-visible:outline-ring" type="button" onclick={onDismissLsp}>Not now</button>
            </div>
          </div>
        </div>
      </div>
    </div>
  {/if}
  {#if activeSessionId && showScrollToBottom}
    <button
      type="button"
      class="absolute bottom-4 left-1/2 z-20 grid h-8 w-8 -translate-x-1/2 place-items-center rounded-md bg-transparent text-foreground transition-colors hover:text-primary focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
      aria-label="Jump to latest message"
      title="Jump to latest message"
      onclick={onScrollToBottom}
    >
      <ArrowDown class="h-4 w-4" aria-hidden="true" />
    </button>
  {/if}

  {#if activeUserMessage && userMessageMenuPosition}
    <div
      bind:this={userMessageMenuState.menuElement}
      class="fixed z-[100] max-h-[calc(100vh-1rem)] w-48 overflow-y-auto rounded-md border border-border bg-popover p-1 text-popover-foreground shadow-md"
      style={`left: ${userMessageMenuPosition.left}px; top: ${userMessageMenuPosition.top}px;`}
      role="menu"
      tabindex="-1"
      aria-label="Message actions"
      data-user-message-menu
      onkeydown={handleUserMessageMenuKeydown}
    >
      <button class="message-action-item" type="button" role="menuitem" tabindex="-1" onclick={() => void runUserMessageAction(activeUserMessage, "copy")}>
        <CopyIcon class="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
        <span>{copyMessageCommand.label}</span>
      </button>
      <button class="message-action-item" type="button" role="menuitem" tabindex="-1" disabled={!canMutateUserMessages || activeUserMessage.localOnly} onclick={() => void runUserMessageAction(activeUserMessage, "fork")}>
        <GitFork class="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
        <span>{forkMessageCommand.label}</span>
      </button>
      <button class="message-action-item" type="button" role="menuitem" tabindex="-1" disabled={!canForkUserMessageNewTab || activeUserMessage.localOnly} onclick={() => void runUserMessageAction(activeUserMessage, "fork-new-tab")}>
        <PanelTopOpen class="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
        <span>{forkNewTabCommand.label}</span>
      </button>
      <div class="my-1 h-px bg-border" role="separator"></div>
      <button
        class="message-action-item danger"
        type="button"
        role="menuitem"
        tabindex="-1"
        disabled={!canMutateUserMessages || activeUserMessage.localOnly}
        onclick={() => void runUserMessageAction(activeUserMessage, "undo")}
      >
        <Undo2 class="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
        <span>{undoMessageCommand.label}</span>
      </button>
      <button type="button" role="menuitem" class="message-action-item"
        disabled={!canMutateUserMessages || activeUserMessage.localOnly}
        onclick={() => void runUserMessageAction(activeUserMessage, "edit")}>
        <Pencil class="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
        <span>{editMessageCommand.label}</span>
      </button>
    </div>
  {/if}
</div>

<style>
  /* Margins alone do not bound WebKit's native selection-gap painting. Keep
   * it inside the text column without clipping the pane's sibling overlays. */
  .transcript-content {
    contain: paint;
  }

  /* Keep live iframe surfaces painted when scrolling across message bounds. */
  .transcript-entry:not(:has(:global([data-html-sandbox]))) {
    content-visibility: auto;
    contain-intrinsic-size: auto 120px;
  }

  .message-action-item {
    display: flex;
    width: 100%;
    height: 2rem;
    cursor: default;
    align-items: center;
    gap: 0.5rem;
    border-radius: 0.125rem;
    padding: 0 0.5rem;
    text-align: left;
    font-size: 0.75rem;
    color: var(--foreground);
  }

  .message-action-item:hover { background: var(--accent); }
  .message-action-item.danger { color: var(--destructive); }
  .message-action-item.danger:hover { background: color-mix(in srgb, var(--destructive) 10%, transparent); }
  .message-action-item:disabled { cursor: default; opacity: 0.4; }

</style>
