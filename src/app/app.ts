import { THEMES, type Theme } from "../theme.js";
import type { ToastKind, ToastNotifier } from "../ui.js";
import { InputEditor, type InputEditorDraftState } from "../input-editor.js";
import {
	compileOutputFilterPatterns,
	defaultPixConfig,
	loadPixConfig,
	resolveDefaultModelRef,
	resolveToolRule,
	savePixDefaultAutoModel,
	savePixDefaultModel,
	savePixThinkingLevelForModel,
	savePixVisibleModels,
	type PixConfig,
} from "../config.js";
import type {
	AppOptions,
	Entry,
	PixEditorSnapshot,
	SessionActivity,
	SessionModel,
	SlashCommand,
	ThinkingLevel,
	UserMessageJumpMenuValue,
} from "./types.js";
import { AppCommandController } from "./commands/command-controller.js";
import { ConversationViewport } from "./rendering/conversation-viewport.js";
import { renderRegisteredExtensionEntry } from "./rendering/extension-entry-renderer.js";
import { EditorLayoutRenderer } from "./rendering/editor-layout-renderer.js";
import { AppExtensionActionsController } from "./extensions/extension-actions-controller.js";
import { ExtensionUiController } from "./extensions/extension-ui-controller.js";
import { AppInputActionController } from "./input/input-action-controller.js";
import { AppInputController } from "./input/input-controller.js";
import { AppBlinkController } from "./screen/blink-controller.js";
import { isRecord } from "./guards.js";
import { AppMenuItemsController } from "./popup/menu-items-controller.js";
import { AppMouseController } from "./screen/mouse-controller.js";
import { createId } from "./id.js";
import { NerdFontController } from "./terminal/nerd-font-controller.js";
import { AppPopupActionController } from "./popup/popup-action-controller.js";
import { AppPopupMenuController } from "./popup/popup-menu-controller.js";
import { PopupMenuRenderer } from "./rendering/popup-menu-renderer.js";
import { AppPromptEnhancerController } from "./input/prompt-enhancer-controller.js";
import { AppAutocompleteController } from "./input/autocomplete-controller.js";
import { AppQueuedMessageController } from "./session/queued-message-controller.js";
import { AppRequestHistory } from "./session/request-history.js";
import { AppRenderController } from "./rendering/render-controller.js";
import { createPixDraftModelCatalog, createPixDraftModelRuntime, createPixRuntime, type CreatePixRuntimeOptions } from "./runtime.js";
import { parseModelRef } from "./model/model-ref.js";
import { routeModelForPrompt, routingDefaultTier } from "./model/model-routing.js";
import { ScreenStyler } from "./screen/screen-styler.js";
import { AppScrollController, type AppScrollState } from "./screen/scroll-controller.js";
import { searchResultScrollNeedles, searchResultTargetEntry, type SessionSearchResult } from "./session/session-search.js";
import { AppSessionLifecycleController, type BindCurrentSessionOptions } from "./session/session-lifecycle-controller.js";
import { AppShellController } from "./commands/shell-controller.js";
import { runInteractiveShellCommand } from "./commands/shell-command.js";
import { AppSessionEventController, type AppSessionEventControllerState } from "./session/session-event-controller.js";
import { AgentPauseController } from "./session/agent-pause-controller.js";
import { AppStatusController } from "./screen/status-controller.js";
import { StatusLineRenderer } from "./rendering/status-line-renderer.js";
import { AppModelUsageController } from "./model/model-usage-controller.js";
import { AppWorkspaceActionsController } from "./workspace/workspace-actions-controller.js";
import { AppSubagentsWidgetController } from "./subagents/subagents-widget-controller.js";
import { AppTodoWidgetController } from "./todo/todo-widget-controller.js";
import { AppTabsController } from "./session/tabs-controller.js";
import { TabLineRenderer } from "./rendering/tab-line-renderer.js";
import { AppTerminalController } from "./terminal/terminal-controller.js";
import { TerminalBellSoundController } from "./terminal/terminal-bell-sound-controller.js";
import { AppToastController, type AppToastOptions } from "./rendering/toast-controller.js";
import { checkPiUpdate, checkPixUpdate, formatPixStartupUpdateDialog, formatPiStartupUpdateToast } from "./cli/update.js";
import { AppVoiceController } from "./input/voice-controller.js";
import { createIsolatedExtensionEventBus } from "./extensions/extension-event-bus.js";
import { MemoryWatchdog } from "./diagnostics/memory-watchdog.js";
import { logOperationFailure } from "./logging/operation-errors.js";
import {
	MODEL_USAGE_RESPONSE_HEADERS_EVENT,
	parseModelUsageResponseHeadersPayload,
} from "./model/anthropic-header-usage.js";
import { CLAUDE_CODE_RATE_LIMIT_EVENT } from "./model/claude-code-rate-limits.js";
import {
	parseSubagentCatalogState,
	SUBAGENTS_CATALOG_STATE_EVENT,
	type SubagentCatalogState,
} from "./extensions/subagent-catalog-state.js";
import { createReloadContextInventory, formatReloadContextInventory } from "./commands/reload-context-inventory.js";
import { setAppIconTheme } from "./icons.js";
import {
	type AgentSession,
	type AgentSessionEvent,
	type AgentSessionRuntime,
	type EventBus,
	type SessionInfo,
} from "@earendil-works/pi-coding-agent";

const TERMINAL_BELL_ATTENTION_EVENT = "pix:terminal-bell:attention";

function normalizeJumpTargetText(text: string): string {
	return text.replace(/\s+/gu, " ").trim();
}
const SUBAGENTS_LIVE_STATE_EVENT = "pi-tools-suite:async-subagents:live-state";
const TODO_STATE_EVENT = "pi-tools-suite:todo:state";
const COALESCED_RENDER_DELAY_MS = 16;

type AppSessionView = {
	entries: Entry[];
	eventState: AppSessionEventControllerState;
	scrollState: AppScrollState;
};

type AppRuntimeCreationOptions = Partial<Pick<CreatePixRuntimeOptions, "reuseServicesFrom">>;

export class PiUiExtendApp {
	private readonly quotaWaitingSessionIds = new Set<string>();
	private readonly entries: Entry[] = [];
	private readonly options: AppOptions;
	private readonly theme: Theme;
	private readonly blinkController: AppBlinkController;
	private readonly screenStyler: ScreenStyler;
	private readonly statusController: AppStatusController;
	private readonly statusLineRenderer: StatusLineRenderer;
	private readonly modelUsageController: AppModelUsageController;
	private readonly memoryWatchdog: MemoryWatchdog;
	private readonly tabsController: AppTabsController;
	private readonly tabLineRenderer: TabLineRenderer;
	private readonly editorLayoutRenderer: EditorLayoutRenderer;
	private readonly renderController: AppRenderController;
	private readonly sessionLifecycle: AppSessionLifecycleController;
	private readonly conversationViewport: ConversationViewport;
	private readonly scrollController: AppScrollController;
	private readonly extensionUiController: ExtensionUiController;
	private readonly extensionActions: AppExtensionActionsController;
	private readonly pixConfig: PixConfig;
	private readonly outputFilters: RegExp[] = [];
	private readonly commandController: AppCommandController;
	private readonly inputActions: AppInputActionController;
	private readonly inputController: AppInputController;
	private readonly menuItems: AppMenuItemsController;
	private readonly subagentsWidgetController: AppSubagentsWidgetController;
	private readonly todoWidgetController: AppTodoWidgetController;
	private readonly terminalController: AppTerminalController;
	private readonly terminalBellSoundController: TerminalBellSoundController;
	private readonly toastController: AppToastController;
	private readonly nerdFontController: NerdFontController;
	private readonly popupActions: AppPopupActionController;
	private readonly promptEnhancer: AppPromptEnhancerController;
	private readonly autocompleteController: AppAutocompleteController;
	private readonly mouseController: AppMouseController;
	private readonly popupMenus: AppPopupMenuController;
	private readonly voiceController: AppVoiceController;
	private readonly sessionEvents: AppSessionEventController;
	private readonly agentPauseController: AgentPauseController;
	private readonly shellController: AppShellController;
	private readonly queuedMessages: AppQueuedMessageController;
	private readonly workspaceActions: AppWorkspaceActionsController;
	private readonly slashCommands: readonly SlashCommand[];
	private readonly toastNotifier: ToastNotifier = {
		show: (message, kind = "info") => {
			this.showToast(message, kind);
		},
		success: (message) => {
			this.showToast(message, "success");
		},
		error: (message) => {
			this.showToast(message, "error");
		},
		warning: (message) => {
			this.showToast(message, "warning");
		},
		info: (message) => {
			this.showToast(message, "info");
		},
	};
	private readonly extensionShutdownHandler = (): void => {};
	private runtime: AgentSessionRuntime | undefined;
	/**
	 * Maps each session runtime to the isolated extension event bus it was
	 * created with. The renderer uses this to emit signals (e.g. retry state)
	 * back to the extensions running inside a specific runtime/tab, so a signal
	 * for one tab never reaches another tab's extensions.
	 */
	private readonly extensionEventBusByRuntime = new WeakMap<AgentSessionRuntime, EventBus>();
	private readonly subagentCatalogBySessionId = new Map<string, SubagentCatalogState>();
	private readonly inputEditor = new InputEditor();
	private lastInputEditorContentVersion = this.inputEditor.contentVersion;
	private readonly requestHistory: AppRequestHistory;
	/** Shortcut: get/set the editor text as a plain string. */
	private get input(): string { return this.inputEditor.text; }
	private set input(value: string) { this.inputEditor.setText(value); }
	private running = false;
	private scheduledRenderTimer: ReturnType<typeof setTimeout> | undefined;
	private todoPanelExpanded = true;
	private subagentsPanelExpanded = true;
	private allThinkingExpanded = false;
	private superCompactTools = false;
	private internalClipboardText: string | undefined;
	private voicePartialText: string | undefined;
	private resumeSessions: SessionInfo[] = [];
	private resumeLoading = false;
	private draftModels: SessionModel[] = [];
	private draftModelRef: string | undefined;
	private draftThinkingLevel: ThinkingLevel = "off";
	private draftModelOverrideRef: string | undefined;
	private draftAutoRouting = false;
	private draftRoutedTierId: string | undefined;
	private draftModelRoutingController: AbortController | undefined;
	private draftModelCatalogLoaded = false;
	private draftModelCatalogLoad: Promise<void> | undefined;
	private draftModelCatalogGeneration = 0;
	private readonly refreshingModelCatalogs = new WeakSet<AgentSessionRuntime["services"]["modelRuntime"]>();

	constructor(options: AppOptions) {
		this.options = options;
		this.theme = THEMES[options.themeName];
		this.pixConfig = defaultPixConfig();
		setAppIconTheme(this.pixConfig.iconTheme.name);
		const app = this;
		this.blinkController = new AppBlinkController({
			render: () => this.render(),
			renderStatusLine: () => this.renderStatusLine(),
		});
		this.screenStyler = new ScreenStyler({
			theme: this.theme,
			get cwd() { return app.runtime?.cwd ?? app.options.cwd; },
			get mouseSelection() { return app.mouseController.mouseSelection; },
		});
		this.toastController = new AppToastController({
			activeScope: () => this.activeExtensionUiScope(),
			render: () => this.render(),
		});
		this.nerdFontController = new NerdFontController({
			showToast: (message, kind) => this.showToast(message, kind),
			render: () => this.render(),
		});
		this.statusController = new AppStatusController({
			get cwd() { return app.runtime?.cwd ?? app.options.cwd; },
			theme: this.theme,
			blinkController: this.blinkController,
			runtimeSession: () => this.runtime?.session,
			draftModelStatus: () => this.draftModelStatus(),
			render: () => this.scheduleRender(),
		});
		this.agentPauseController = new AgentPauseController({
			showToast: (message, kind) => this.showToast(message, kind),
			render: () => this.scheduleRender(),
			isCurrentSession: (session) => this.runtime?.session === session,
		});
		this.modelUsageController = new AppModelUsageController({
			runtimeSession: () => this.runtime?.session,
			draftSelection: () => this.draftModelUsageSelection(),
			render: () => this.render(),
		});
		this.memoryWatchdog = new MemoryWatchdog({
			appContext: () => ({
				cwd: this.runtime?.cwd ?? this.options.cwd,
				tabs: this.tabsController.tabs().length,
				loadedRuntimes: this.tabsController.loadedRuntimeCount(),
				visibleEntries: this.entries.length,
				draftChars: this.inputEditor.text.length,
				draftVersion: this.inputEditor.contentVersion,
				draftImages: this.inputEditor.images.length,
				activeSessionId: this.runtime?.session.sessionId,
				activeModel: this.runtime?.session.model ? `${this.runtime.session.model.provider}/${this.runtime.session.model.id}` : undefined,
				sessionStreaming: this.runtime?.session.isStreaming,
			}),
			showToast: (message, kind) => this.showToast(message, kind),
		}, this.pixConfig.memoryWatchdog);
		this.tabsController = new AppTabsController({
			options: this.options,
			maxProjectSessions: () => this.pixConfig.maxProjectSessions,
			blinkController: this.blinkController,
			runtime: () => this.runtime,
			createRuntimeForNewSession: (modelRef) => this.createRuntime(
				// Never reuse services across tabs. The SDK ties the extension
				// runtime (resourceLoader.getExtensions().runtime) to the
				// resourceLoader, and that runtime is shared by every session
				// built from the same services. When any such session is
				// disposed (tab close / session replacement / reload), the SDK
				// invalidates that shared runtime, which makes every sibling
				// session's captured `pi`/ctx stale — session_start handlers
				// then throw "ctx is stale after session replacement or reload".
				// Fresh services per session = fresh extension runtime = no
				// cross-session invalidation.
				{
					...newTabRuntimeOptions(this.options),
					...(modelRef ? { modelRef } : {}),
				},
			),
			createRuntimeForSession: (sessionPath) => this.createRuntime({
				...this.options,
				noSession: false,
				sessionPath,
			}),
			draftModelOverrideRef: () => this.draftModelOverrideRef,
			resetDraftModelSelection: () => this.resetDraftModelSelection(),
			ensureDraftModelCatalog: () => this.ensureDraftModelCatalog(),
			deactivateRuntimeForDraft: () => this.deactivateRuntimeForDraft(),
			awaitCurrentSessionExtensions: (runtime) => this.awaitCurrentSessionExtensions(runtime),
			activateRuntime: (runtime, options) => this.activateRuntime(runtime, options),
			disposeRuntime: (runtime) => {
				// Capture the session identity before disposal tears the session
				// down: header-captured usage belongs to this session instance, and a
				// later reopen of the same session ID must start from fresh samples.
				const sessionId = runtime.session.sessionManager.getSessionId();
				return this.terminalController.disposeRuntime(runtime).finally(() => {
					this.modelUsageController.forgetSessionSamples(sessionId);
				});
			},
			isRunning: () => this.running,
			setStatus: (status) => this.setStatus(status),
			setSessionStatus: (session) => this.setSessionStatus(session),
			setSessionActivity: (activity) => this.setSessionActivity(activity),
			resetSessionView: () => this.resetSessionView(),
			loadSessionHistory: () => this.loadSessionHistory(),
			loadSessionHistoryAsync: (options) => this.loadSessionHistoryAsync(options),
			captureSessionView: () => this.captureSessionView(),
			restoreSessionView: (view) => this.restoreSessionView(view),
			restoreScrollState: (state) => this.scrollController.restoreState(state),
			syncUserSessionEntryMetadata: () => this.workspaceActions.syncUserSessionEntryMetadata(),
			captureInputState: () => this.inputEditor.draftState,
			restoreInputState: (state) => this.restoreTabInputState(state),
			closeMenusForTabSwitch: () => this.popupMenus.closeMenusForTabSwitch(),
			captureAutoUserMessages: () => this.queuedMessages.captureAutoUserMessages(),
			restoreAutoUserMessages: (messages) => this.queuedMessages.restoreAutoUserMessages(messages),
			captureDeferredUserMessages: () => this.queuedMessages.captureDeferredUserMessages(),
			restoreDeferredUserMessages: (messages) => this.queuedMessages.restoreDeferredUserMessages(messages),
			openDraftSessionSelector: () => {
				void this.commandController.runDraftSessionSelector();
			},
			closeDraftSessionSelector: () => {
				this.popupMenus.closeDraftSessionSelectorForTabLifecycle();
			},
			contextInventoryText: (runtime, heading) => this.contextInventoryText(runtime, heading),
			addEntry: (entry) => this.addEntry(entry),
			showToast: (message, kind) => this.showToast(message, kind),
			render: () => this.render(),
		});
		this.terminalBellSoundController = new TerminalBellSoundController();
		this.promptEnhancer = new AppPromptEnhancerController({
			runtime: () => this.runtime,
			inputEditor: () => this.inputEditor,
			activeInputTabId: () => this.tabsController.activeInputTabId(),
			isInputTabOwnedByRuntime: (tabId, runtime, session) => this.tabsController.inputTabOwnedByRuntime(tabId, runtime, session),
			inputStateForTab: (tabId) => this.tabsController.inputStateForTab(tabId),
			setInputStateForTab: (tabId, state) => this.tabsController.setInputStateForTab(tabId, state),
			promptEnhancerConfig: () => this.pixConfig.promptEnhancer,
			resetInputAfterProgrammaticEdit: () => this.resetInputAfterProgrammaticEdit(),
			setStatus: (status) => this.setStatus(status),
			setSessionStatus: (session) => this.setSessionStatus(session),
			setSessionActivity: (activity) => this.setSessionActivity(activity),
			toast: this.toastNotifier,
			render: () => this.render(),
		});
		this.autocompleteController = new AppAutocompleteController({
			runtime: () => this.runtime,
			inputEditor: () => this.inputEditor,
			autocompleteConfig: () => this.pixConfig.autocomplete,
			isRunning: () => this.running,
			render: () => this.render(),
		});
		this.voiceController = new AppVoiceController({
			activeInputScope: () => this.tabsController.activeInputTabId(),
			insertTranscript: (text) => this.insertVoiceTranscript(text),
			setPartialTranscript: (text) => this.setVoicePartialTranscript(text),
			addSystemMessage: (message) => this.addVoiceSystemMessage(message),
			showToast: (message, kind) => this.showToast(message, kind),
			render: () => this.render(),
		}, this.pixConfig.dictation);
		this.menuItems = new AppMenuItemsController({
			runtime: () => this.runtime,
			modelRoutingAvailable: () => this.pixConfig.modelRouting.enabled && !this.options.modelRef,
			draftModelState: () => this.draftModelState(),
			visibleModels: () => this.pixConfig.visibleModels,
			getBuiltinSlashCommands: () => this.slashCommands,
			getEntries: () => this.entries,
			getResumeSessions: () => this.resumeSessions,
			getOpenSessionPaths: () => this.tabsController.openSessionPaths(),
		});
		const popupMenuRenderer = new PopupMenuRenderer({
			theme: this.theme,
			screenStyler: this.screenStyler,
			modelColors: this.pixConfig.modelColors,
			get entries() { return app.entries; },
			get session() { return app.runtime?.session; },
			get resumeLoading() { return app.resumeLoading; },
			get resumeSessionCount() { return app.resumeSessions.length; },
			get userMessageJumpLoading() { return app.menuItems.isUserMessageJumpLoading(); },
		});
		this.popupMenus = new AppPopupMenuController({
			fileMentionEditor: () => this.inputEditor,
			fileMentionCwd: () => this.runtime?.cwd ?? this.options.cwd,
			fileMentionContext: () => this.tabsController.activeInputTabId() ?? "",
			get entries() { return app.entries; },
			get session() { return app.runtime?.session; },
			currentThinkingLevel: () => this.runtime?.session.thinkingLevel ?? this.draftModelState()?.thinkingLevel,
			rememberedThinkingLevel: (modelRef) => this.pixConfig.thinkingByModel?.[modelRef],
			get resumeLoading() { return app.resumeLoading; },
			get resumeSessionCount() { return app.resumeSessions.length; },
			isRunning: () => this.running,
			getInput: () => this.input,
			setInput: (value) => this.setInput(value),
			parseSlashInput: (text) => this.menuItems.parseSlashInput(text),
			getSlashCommandMenuItems: (query) => this.menuItems.getSlashCommandMenuItems(query),
			getModelMenuItems: (query, includeHidden) => this.menuItems.getModelMenuItems(query, includeHidden),
			refreshModelCatalog: () => this.refreshModelPickerCatalog(),
			getThinkingMenuItems: (query) => this.menuItems.getThinkingMenuItems(query),
			getResumeMenuItems: (query, limit, options) => this.menuItems.getResumeMenuItems(query, limit, options),
			getUserMessageMenuItems: () => this.menuItems.getUserMessageMenuItems(),
			getUserMessageJumpMenuItems: (query) => this.menuItems.getUserMessageJumpMenuItems(query),
			getQueueMessageMenuItems: () => this.menuItems.getQueueMessageMenuItems(),
			hasUserEntry: (entryId) => Boolean(this.findUserEntry(entryId)),
			hasQueuedEntry: (entryId) => Boolean(this.queuedMessages.findQueuedEntry(entryId)),
			setStatus: (status) => this.setStatus(status),
			restoreSessionStatus: () => this.restoreSessionStatus(),
			render: () => this.render(),
		}, popupMenuRenderer);
		this.statusLineRenderer = new StatusLineRenderer({
			theme: this.theme,
			screenStyler: this.screenStyler,
			get session() { return app.runtime?.session; },
			draftModelStatus: () => this.draftModelStatus(),
			modelColors: this.pixConfig.modelColors,
			get sessionActivity() { return app.statusController.sessionActivity; },
			get statusDotBright() { return app.statusController.statusDotBright; },
			currentStatus: () => this.workspaceActions?.messageEditActive ? "Editing · Enter resend · Esc cancel" : this.statusController.currentStatus(),
			quotaWaitStatusLabel: () => this.extensionUiController.quotaWaitStatusLabel(),
			statusWorkspaceLabel: () => this.statusController.statusWorkspaceLabel(),
			statusWorkspaceGitBranchLabel: () => this.statusController.statusWorkspaceGitBranchLabel(),
			statusModelLabel: (session) => this.statusController.statusModelLabel(session),
			statusThinkingLabel: (session) => this.statusController.statusThinkingLabel(session),
			formatContextUsagePercent: (session) => this.statusController.formatContextUsagePercent(session),
			roundedContextUsagePercent: (session) => this.statusController.roundedContextUsagePercent(session),
			contextUsagePercentColor: (percent) => this.statusController.contextUsagePercentColor(percent),
			modelUsageStatusLabel: () => this.modelUsageController.statusLabel() || (this.runtime?.session ? "Usage" : ""),
			promptEnhancerStatusWidgetText: () => this.promptEnhancer.statusWidgetText(),
			promptEnhancerStatusWidgetActive: () => this.promptEnhancer.statusWidgetActive(),
			promptEnhancerStatusWidgetEnabled: () => this.promptEnhancer.statusWidgetEnabled(),
			terminalBellSoundStatusWidgetText: () => this.terminalBellSoundController.statusWidgetText(),
			terminalBellSoundStatusWidgetEnabled: () => this.terminalBellSoundController.isEnabled(),
			agentPauseStatusWidgetText: () => this.agentPauseController.statusWidgetText(this.runtime?.session),
			agentPauseStatusWidgetActive: () => this.agentPauseController.statusWidgetActive(this.runtime?.session),
			voiceStatusWidgetText: () => this.voiceController.statusWidgetText(),
			voiceStatusWidgetActive: () => this.voiceController.statusWidgetActive(),
			conversationQuickScrollDirections: () => this.conversationQuickScrollDirections(),
			queueableInputActive: () => this.inputEditor.promptText.trimEnd().length > 0 || this.inputEditor.images.length > 0,
			internalClipboardActive: () => Boolean(this.internalClipboardText),
			userMessageJumpMenuActive: () => this.popupMenus.directMenu === "user-message-jump",
			allThinkingExpandedActive: () => this.allThinkingExpanded,
			superCompactToolsActive: () => this.superCompactTools,
		});
		this.tabLineRenderer = new TabLineRenderer({
			theme: this.theme,
			screenStyler: this.screenStyler,
			get tabs() { return app.tabsController.tabs(); },
		});
		this.extensionUiController = new ExtensionUiController({
			theme: this.theme,
			activeExtensionUiScope: () => this.activeExtensionUiScope(),
			isExtensionUiScopeActive: (scopeKey) => !this.tabsController.isSwitching() && this.activeExtensionUiScope() === scopeKey,
			isRunning: () => this.running,
			render: () => this.render(),
			showToast: (message: string, kind?: ToastKind, options?: { scopeKey?: string }) => this.showToast(message, kind, options),
			toastNotifier: this.toastNotifier,
			toastNotifierForScope: (scopeKey: string | undefined) => this.toastNotifierForScope(scopeKey),
			menuController: this.popupMenus.menuController,
			setStatus: (status) => this.setStatus(status),
			restoreSessionStatus: () => this.restoreSessionStatus(),
			setInput: (value) => this.setInput(value),
			getInput: () => this.input,
			setInputState: (state) => this.restoreTabInputState(state),
			getInputState: () => this.inputEditor.draftState,
			setInputSnapshot: (snapshot) => this.restoreEditorSnapshot(snapshot),
			getInputSnapshot: () => ({
				text: this.inputEditor.expandedText,
				images: this.inputEditor.images.map((image) => ({ ...image })),
			}),
			get entries() { return app.entries; },
			deleteConversationEntry: (entryId) => this.conversationViewport.deleteEntry(entryId),
		});
		this.extensionActions = new AppExtensionActionsController({
			isRunning: () => this.running,
			runtime: () => this.runtime,
			subagentTypes: (runtime) => this.subagentTypesForRuntime(runtime),
			getInput: () => this.input,
			setInput: (value) => this.setInput(value),
			awaitCurrentSessionExtensions: (runtime) => this.awaitCurrentSessionExtensions(runtime),
			resetSessionView: () => this.resetSessionView(),
			loadSessionHistory: () => this.loadSessionHistory(),
			afterSessionReplacement: (message) => this.afterSessionReplacement(message),
			addEntry: (entry) => this.addEntry(entry),
			setStatus: (status) => this.setStatus(status),
			setSessionStatus: (session) => this.setSessionStatus(session),
			showToast: (message, kind) => this.showToast(message, kind),
			render: () => this.render(),
		});
		this.subagentsWidgetController = new AppSubagentsWidgetController({
			get cwd() { return app.runtime?.cwd ?? app.options.cwd; },
			hasActiveRuntime: () => this.runtime !== undefined,
			sessionFile: () => this.runtime?.session.sessionFile,
			isRunning: () => this.running,
			render: () => this.scheduleRender(),
		});
		this.todoWidgetController = new AppTodoWidgetController({
			sessionFile: () => this.runtime?.session.sessionFile,
			sessionId: () => this.runtime?.session.sessionId,
			isRunning: () => this.running,
			render: () => this.scheduleRender(),
		});
		this.workspaceActions = new AppWorkspaceActionsController({
			getInputDraft: () => this.inputEditor.draftState,
			setInputDraft: (draft) => this.inputEditor.restoreDraftState(draft),
			loadEditDraft: (edit) => {
				this.inputEditor.clear(); this.inputEditor.setText(edit.text);
				for (const image of edit.images) this.inputEditor.attachImage(image.data, image.mimeType);
			},
			getEditedInput: () => ({ text: this.inputEditor.promptText, displayText: this.inputEditor.expandedText, images: [...this.inputEditor.images] }),
			inputVersion: () => this.inputEditor.contentVersion,
			clearEditedInput: () => { this.inputEditor.clear(); void this.clearPersistedInputDraft(); },
			canEditUserMessage: () => Boolean(this.runtime && this.queuedMessages.canEditUserMessage(this.runtime.session)),
			reserveMessageEdit: (runtime) => this.queuedMessages.reserveMessageEdit(runtime.session),
			resendEditedUserMessage: (runtime, edit) => {
				const message = this.queuedMessages.createSubmittedUserMessage(edit.text, edit.displayText ?? edit.text, edit.images);
				this.requestHistory.add(message.displayText);
				void this.queuedMessages.sendUserMessageToSession(message, {}, runtime.session).catch((error: unknown) => {
					if (this.runtime === runtime) this.showToast(error instanceof Error ? error.message : String(error), "error");
				});
			},
			entries: this.entries,
			allEntries: () => this.sessionEvents.allEntries(),
			runtime: () => this.runtime,
			awaitCurrentSessionExtensions: (runtime) => this.awaitCurrentSessionExtensions(runtime),
			findUserEntry: (entryId) => this.findUserEntry(entryId),
			touchEntry: (entry) => this.touchEntry(entry),
			resetSessionView: () => this.resetSessionView(),
			loadSessionHistory: () => this.loadSessionHistory(),
			addEntry: (entry) => this.addEntry(entry),
			setInput: (value) => this.setInput(value),
			getInput: () => this.input,
			setStatus: (status) => this.setStatus(status),
			setSessionStatus: (session) => this.setSessionStatus(session),
			showToast: (message, kind) => this.showToast(message, kind),
			render: () => this.render(),
			isRunning: () => this.running,
			forkSessionEntryInNewTab: (sessionEntryId) => this.tabsController.forkSessionEntryInNewTab(sessionEntryId),
		});
		this.sessionEvents = new AppSessionEventController({
			entries: this.entries,
			runtime: () => this.runtime,
			awaitSessionExtensions: (runtime) => this.awaitCurrentSessionExtensions(runtime),
			conversationViewport: () => this.conversationViewport,
			conversationViewportColumns: () => this.terminalColumns(),
			onHistoryWindowPruned: (edge, lineCount) => this.scrollController.adjustForHistoryWindowPrune(edge, lineCount),
			isRunning: () => this.running,
			render: () => this.render(),
			scheduleRender: () => this.scheduleRender(),
			setStatus: (status) => this.setStatus(status),
			restoreSessionStatus: () => this.restoreSessionStatus(),
			setSessionStatus: (session) => this.setSessionStatus(session),
			setSessionActivity: (activity) => this.setSessionActivity(activity),
			updateQueuedMessageStatus: () => this.queuedMessages.updateQueuedMessageStatus(),
			flushAutoUserMessages: () => { void this.queuedMessages.flushAutoUserMessages(); },
			emitExtensionEvent: (channel, data) => {
				// Emit a signal to the extensions running inside the active
				// runtime's event bus. Used to inform extensions (terminal-bell,
				// todo) about session lifecycle state the SDK doesn't forward to
				// them, such as auto-retry being in progress.
				const runtime = this.runtime;
				if (!runtime) return;
				this.extensionEventBusByRuntime.get(runtime)?.emit(channel, data);
			},
			prepareWorkspaceMutation: (toolName, args) => this.workspaceActions.prepareWorkspaceMutation(toolName, args),
			workspaceMutationFromToolExecution: (input) => this.workspaceActions.workspaceMutationFromToolExecution(input),
			recordWorkspaceMutationForUserEntry: (entryId, mutation) => this.workspaceActions.recordWorkspaceMutationForUserEntry(entryId, mutation),
			scheduleUserSessionEntryMetadataSync: () => this.workspaceActions.scheduleUserSessionEntryMetadataSync(),
			toolDefaultExpanded: (toolName) => this.toolDefaultExpanded(toolName),
			observeSubagentsToolResult: (toolName, details, options) => this.subagentsWidgetController.observeToolResult(toolName, details, options),
			observeTodoToolResult: (toolName, details, isError) => this.todoWidgetController.observeToolResult(toolName, details, isError),
			showToast: (message, kind) => this.showToast(message, kind),
		});
		this.queuedMessages = new AppQueuedMessageController({
			isWaitingForQuota: (session) => this.quotaWaitingSessionIds.has(session.sessionManager.getSessionId()),
			runtime: () => this.runtime,
			requireRuntime: () => this.requireRuntime(),
			awaitCurrentSessionExtensions: (runtime) => this.awaitCurrentSessionExtensions(runtime),
			visibleEntries: () => this.conversationViewport.entries(),
			isRunning: () => this.running,
			render: () => this.render(),
			addEntry: (entry) => this.addEntry(entry),
			addSessionAbortedEntry: () => this.sessionEvents.addSessionAbortedEntry(),
			setStatus: (status) => this.setStatus(status),
			setSessionStatus: (session) => this.setSessionStatus(session),
			setSessionActivity: (activity) => this.setSessionActivity(activity),
			showToast: (message, kind) => this.showToast(message, kind),
			inputText: () => this.input,
			resetRequestHistoryNavigation: () => this.requestHistory.resetNavigation(),
			clearInput: () => this.inputEditor.clear(),
			setInput: (value) => this.inputEditor.setText(value),
			insertInput: (value) => this.inputEditor.insert(value),
			attachImage: (data, mimeType) => this.inputEditor.attachImage(data, mimeType),
			requeueAutoUserMessageForSession: (session, message) => this.tabsController.requeueAutoUserMessageForSession(session, message),
			onDeferredUserMessagesChanged: () => this.tabsController.persistActiveDeferredUserMessages(),
		});
		this.editorLayoutRenderer = new EditorLayoutRenderer({
			theme: this.theme,
			inputEditor: this.inputEditor,
			get extensionWidgets() { return app.extensionUiController.widgets; },
			get todoDetails() { return app.todoWidgetController.widgetDetails; },
			get todoPanelExpanded() { return app.todoPanelExpanded; },
			get subagentsPanelExpanded() { return app.subagentsPanelExpanded; },
			get subagentsWidgetState() { return app.subagentsWidgetController.widgetState; },
			get voicePartialText() { return app.voicePartialText; },
			get autocompleteSuggestion() { return app.autocompleteController.suggestionText(); },
			get queuedMessageWidgetEntries() { return app.queuedMessages.queuedEntries(); },
			renderExtensionInputComponent: (width) => this.extensionUiController.renderActiveCustomUi(width),
			extensionInputUsesEditor: () => this.extensionUiController.activeCustomUiUsesEditor(),
			widgetTuiHandle: () => this.extensionUiController.widgetTuiHandle(),
			createExtensionTheme: () => this.extensionUiController.createExtensionTheme(),
			suppressExtensionWidget: (key) => this.extensionUiController.suppressWidget(key),
		});
		this.updateOutputFilters();
		this.conversationViewport = new ConversationViewport({
			get entries() { return app.entries; },
			get entryRenderVersions() { return app.sessionEvents.entryRenderVersions; },
			get superCompactTools() { return app.superCompactTools; },
			get allThinkingExpanded() { return app.allThinkingExpanded; },
			get cwd() { return app.runtime?.cwd ?? app.options.cwd; },
			colors: this.theme.colors,
			pixConfig: this.pixConfig,
			outputFilters: this.outputFilters,
			availableThinkingLevels: () => this.runtime?.session.getAvailableThinkingLevels(),
			hasDynamicConversationBlock: () => this.popupMenus.hasDynamicConversationBlock(),
			isDynamicConversationBlock: (entry) => this.popupMenus.isDynamicConversationBlock(entry),
			renderInlineUserMessageMenu: (entry, context) => this.popupMenus.renderInlineUserMessageMenu(entry, context),
			renderExtensionEntry: (entry, width) => renderRegisteredExtensionEntry(
				entry,
				width,
				this.runtime?.session.extensionRunner.getEntryRenderer(entry.sessionEntry.customType),
				this.theme,
			),
		});
		this.scrollController = new AppScrollController({
			conversationViewport: () => this.conversationViewport,
			editorLayoutRenderer: () => this.editorLayoutRenderer,
			terminalColumns: () => this.terminalColumns(),
			terminalRows: () => this.terminalRows(),
			tabPanelRows: (terminalRows) => this.tabsController.tabPanelRows(terminalRows),
			hasOlderSessionHistory: () => this.sessionEvents.hasOlderSessionHistory(),
			isLoadingOlderSessionHistory: () => this.sessionEvents.isLoadingOlderSessionHistory(),
			loadOlderSessionHistory: (options) => this.sessionEvents.loadOlderSessionHistory(options),
			hasNewerSessionHistory: () => this.sessionEvents.hasNewerSessionHistory(),
			isLoadingNewerSessionHistory: () => this.sessionEvents.isLoadingNewerSessionHistory(),
			loadNewerSessionHistory: (options) => this.sessionEvents.loadNewerSessionHistory(options),
			render: () => this.render(),
		});
		this.commandController = new AppCommandController({
			options: this.options,
			runtime: () => this.runtime,
			inputScopeKey: () => this.tabsController.activeInputTabId(),
			subagentTypes: (runtime) => this.subagentTypesForRuntime(runtime),
			requestHistory: () => this.requestHistory,
			getInput: () => this.input,
			setInput: (value) => this.setInput(value),
			promptEnhancerModelRef: () => this.pixConfig.promptEnhancer.modelRef,
			autocompleteModelRef: () => this.pixConfig.autocomplete.modelRef,
			setAutocompleteModelRef: (modelRef) => {
				this.pixConfig.autocomplete.modelRef = modelRef;
				this.autocompleteController.dispose();
			},
			ignoreContextFiles: () => this.pixConfig.ignoreContextFiles,
			setIgnoreContextFiles: (ignoreContextFiles) => {
				this.pixConfig.ignoreContextFiles = ignoreContextFiles;
			},
			enhancePrompt: () => this.promptEnhancer.enhancePrompt(),
			isRunning: () => this.running,
			stop: () => this.stop(),
			addEntry: (entry) => this.addEntry(entry),
			setStatus: (status) => this.setStatus(status),
			toast: this.toastNotifier,
			render: () => this.render(),
			showMenu: (items, options) => this.popupMenus.menuController.show(items, options),
			getModelMenuItems: (query) => this.menuItems.getModelMenuItems(query),
			getThinkingMenuItems: (query) => this.menuItems.getThinkingMenuItems(query),
			awaitCurrentSessionExtensions: (runtime) => this.awaitCurrentSessionExtensions(runtime),
			modelRef: (model) => this.menuItems.modelRef(model),
			setSessionStatus: (session) => this.setSessionStatus(session),
			queueUserMessage: (text) => {
				this.queuedMessages.deferUserMessage(this.queuedMessages.createSubmittedUserMessage(text, text, []));
			},
			resetSessionView: () => this.resetSessionView(),
			loadSessionHistory: () => this.loadSessionHistory(),
			afterSessionReplacement: (message) => this.afterSessionReplacement(message),
			openDirectPopupMenu: (menu, options) => this.popupMenus.openDirectPopupMenu(menu, options),
			getDirectPopupMenu: () => this.popupMenus.directMenu,
			setDirectPopupMenu: (menu) => {
				this.popupMenus.setDirectMenu(menu);
			},
			setDirectPopupMenuPreserveStatus: (preserveStatus) => {
				this.popupMenus.setDirectPreserveStatus(preserveStatus);
			},
			getDirectPopupMenuQuery: () => this.popupMenus.directQuery,
			setDirectPopupMenuQuery: (query) => {
				this.popupMenus.setDirectQuery(query);
			},
			setResumeMenuMode: (mode) => this.popupMenus.setResumeMenuMode(mode),
			refreshUserMessageJumpMenuItems: () => this.menuItems.refreshUserMessageJumpMenuItems(),
			getResumeLoading: () => this.resumeLoading,
			getResumeSessions: () => this.resumeSessions,
			setResumeLoading: (loading) => {
				this.resumeLoading = loading;
			},
			setResumeSessions: (sessions) => {
				this.resumeSessions = sessions;
			},
			openResumeMenuWithQuery: (query) => {
				this.popupMenus.openResumeMenuWithQuery(query);
			},
			closeResumeMenu: () => this.popupMenus.closeResumeMenu(),
			openNewTab: () => this.tabsController.openNewTab(),
			openSearchResultInNewTab: (result) => this.openSearchResultInNewTab(result),
		});
		this.popupActions = new AppPopupActionController(
			{
				runtime: () => this.runtime,
				inputScopeKey: () => this.tabsController.activeInputTabId(),
				isDraftTabActive: () => this.tabsController.isDraftTabActive(),
				materializeDraftSession: () => this.tabsController.materializeActiveDraftTab(),
				selectDraftModel: (model, thinkingLevel) => this.selectDraftModel(model, thinkingLevel),
				selectDraftModelAuto: () => this.selectDraftModelAuto(),
				openDraftModelAuto: () => this.openDraftModelAuto(),
				getBuiltinSlashCommands: () => this.slashCommands,
				isRunning: () => this.running,
				setInput: (value) => this.setInput(value),
				addEntry: (entry) => this.addEntry(entry),
				setStatus: (status) => this.setStatus(status),
				setSessionStatus: (session) => this.setSessionStatus(session),
				showToast: (message, kind) => this.showToast(message, kind),
				visibleModels: () => this.pixConfig.visibleModels,
				saveVisibleModels: (modelRefs) => {
					const saved = savePixVisibleModels(modelRefs);
					this.pixConfig.visibleModels = [...saved];
					return saved;
				},
				saveThinkingLevelForModel: (modelRef, thinkingLevel) => {
					const saved = savePixThinkingLevelForModel(modelRef, thinkingLevel);
					this.pixConfig.thinkingByModel = { ...saved };
				},
				saveDefaultModelSelection: (selection) => {
					if (selection.kind === "auto") {
						const saved = savePixDefaultAutoModel();
						this.pixConfig.modelRouting = {
							...saved,
							fallbackModels: [...saved.fallbackModels],
							tiers: saved.tiers.map((tier) => ({ ...tier })),
						};
						return;
					}
					const saved = savePixDefaultModel(`${selection.modelRef}:${selection.thinkingLevel}`);
					if (!saved) throw new Error("Model must use provider/model[:thinking] format");
					this.pixConfig.defaultModel = { ...saved, fallbackModels: [...saved.fallbackModels] };
					this.pixConfig.modelRouting.default = false;
				},
				render: () => this.render(),
				awaitCurrentSessionExtensions: (runtime) => this.awaitCurrentSessionExtensions(runtime),
				afterSessionReplacement: (message) => this.afterSessionReplacement(message),
				openSessionInActiveDraftTab: (sessionPath) => this.tabsController.openSessionInActiveDraftTab(sessionPath),
				scrollToConversationEntry: (entryId) => this.scrollController.scrollToConversationEntry(entryId),
				scrollToUserMessageJumpTarget: (target) => this.scrollToUserMessageJumpTarget(target),
			},
			this.popupMenus,
			this.commandController,
			this.menuItems,
			this.queuedMessages,
			this.workspaceActions,
		);
		this.mouseController = new AppMouseController(
			{
				terminalColumns: () => this.terminalColumns(),
				terminalRows: () => this.terminalRows(),
				tabPanelRows: (terminalRows) => this.tabsController.tabPanelRows(terminalRows),
				conversationViewport: () => this.conversationViewport,
				editorLayoutRenderer: () => this.editorLayoutRenderer,
				inputEditor: () => this.inputEditor,
				resetRequestHistoryNavigation: () => this.requestHistory.resetNavigation(),
				findEntry: (entryId) => this.findEntry(entryId),
				touchEntry: (entry) => this.touchEntry(entry),
				getTodoPanelExpanded: () => this.todoPanelExpanded,
				setTodoPanelExpanded: (expanded) => {
					this.todoPanelExpanded = expanded;
				},
				getSubagentsPanelExpanded: () => this.subagentsPanelExpanded,
				setSubagentsPanelExpanded: (expanded) => {
					this.subagentsPanelExpanded = expanded;
				},
				setStatus: (status) => this.setStatus(status),
				runtimeSession: () => this.runtime?.session,
				tabsLifecycleGeneration: () => this.tabsController.lifecycleGeneration,
				modelUsageStatus: () => this.modelUsageController.currentStatus(),
				refreshModelUsage: () => this.modelUsageController.refreshNow(),
				theme: () => this.theme,
				modelColors: () => this.pixConfig.modelColors,
				cwd: () => this.runtime?.cwd ?? this.options.cwd,
				enhancePrompt: () => this.promptEnhancer.enhancePrompt(),
				openNewTab: () => {
					void this.tabsController.openNewTab();
				},
				toggleVoiceRecording: () => {
					void this.voiceController.toggleRecording();
				},
				toggleVoiceLanguage: () => {
					void this.voiceController.toggleLanguage();
				},
				switchToTab: (tabId) => {
					void this.tabsController.switchToTab(tabId);
				},
				closeTab: (tabId) => {
					void this.tabsController.closeTab(tabId);
				},
				toastEntry: (toastId) => this.toastController.entry(toastId),
				showToast: (message, kind, options) => this.showToast(message, kind, options),
				dismissToast: (toastId) => this.toastController.dismissToast(toastId),
				activateToastAction: (toastId, index) => this.toastController.activateAction(toastId, index),
				scrollToastDialog: (toastId, delta) => this.toastController.scrollDialog(toastId, delta),
				refreshUserMessageJumpMenuItems: () => this.menuItems.refreshUserMessageJumpMenuItems(),
				queueInputFromStatus: () => {
					void this.inputActions.queueInputFromEditor().catch((error) => {
						this.addEntry({ id: createId("error"), kind: "error", text: `Queue input failed: ${error instanceof Error ? error.message : String(error)}` });
						this.showToast("Queue input failed", "error");
						this.setSessionStatus(this.runtime?.session);
						this.render();
					});
				},
				pasteInternalClipboard: () => this.pasteInternalClipboard(),
				setInternalClipboardText: (text) => {
					this.internalClipboardText = text;
				},
				scrollConversationQuick: (direction) => this.scrollConversationQuick(direction),
				toggleAllThinkingExpanded: () => {
					this.allThinkingExpanded = !this.allThinkingExpanded;
					this.render();
				},
				toggleSuperCompactTools: () => {
					this.toggleSuperCompactTools();
					this.render();
				},
				toggleTerminalBellSound: () => this.toggleTerminalBellSound(),
				toggleAgentPause: () => this.agentPauseController.toggle(this.runtime?.session),
				handleExtensionInputMouse: (event) => this.extensionUiController.handleCustomUiMouse(event),
				render: () => this.render(),
			},
			this.popupMenus,
			this.popupActions,
			this.scrollController,
			this.commandController,
		);
		this.renderController = new AppRenderController(
			{
				isRunning: () => this.running && !this.terminalController.isSuspended(),
				terminalColumns: () => this.terminalColumns(),
				terminalRows: () => this.terminalRows(),
			},
			{
				theme: this.theme,
				screenStyler: this.screenStyler,
				editorLayoutRenderer: this.editorLayoutRenderer,
				scrollController: this.scrollController,
				popupMenus: this.popupMenus,
				mouseController: this.mouseController,
				statusLineRenderer: this.statusLineRenderer,
				tabLineRenderer: this.tabLineRenderer,
				toastController: this.toastController,
				loadingConversationOverlayText: () => this.tabsController.isSwitching() ? "Loading…" : undefined,
				voiceProgressOverlayText: () => this.voiceController.progressOverlayText(),
			},
		);
		this.requestHistory = new AppRequestHistory({
			noSession: this.options.noSession,
			getInput: () => this.inputEditor.text,
			setInput: (value) => this.inputEditor.setText(value),
			resetInputMenuDismissals: () => this.popupMenus.resetInputMenuDismissals(),
			render: () => this.render(),
		});
		this.shellController = new AppShellController({
			get cwd() { return app.runtime?.cwd ?? app.options.cwd; },
			isRunning: () => this.running,
			activeScopeKey: () => this.tabsController.activeInputTabId(),
			addEntry: (entry) => this.addEntry(entry),
			touchEntry: (entry) => this.touchEntry(entry),
			setStatus: (status) => this.setStatus(status),
			setSessionActivity: (activity) => this.setSessionActivity(activity),
			restoreSessionStatus: () => this.restoreSessionStatus(),
			render: () => this.render(),
			scheduleRender: () => this.scheduleRender(),
		});
		this.inputActions = new AppInputActionController(
			{
				messageEditActive: () => this.workspaceActions.messageEditActive,
				submitMessageEdit: () => this.workspaceActions.submitMessageEdit(),
				cancelMessageEdit: () => this.workspaceActions.cancelMessageEdit(),
				runtime: () => this.runtime,
				inputScopeKey: () => this.tabsController.activeInputTabId(),
				isDraftTabActive: () => this.tabsController.isDraftTabActive(),
				routeDraftModelForPrompt: (prompt, attachmentCount) => this.routeDraftModelForPrompt(prompt, attachmentCount),
				materializeDraftSession: (modelRefOverride) => this.tabsController.materializeActiveDraftTab(modelRefOverride),
				isRunning: () => this.running,
				isSessionSwitching: () => this.tabsController.isSwitching(),
				inputEditor: () => this.inputEditor,
				requestHistory: () => this.requestHistory,
				clearPersistedInputDraft: () => this.clearPersistedInputDraft(),
				setStatus: (status) => this.setStatus(status),
				setSessionStatus: (session) => this.setSessionStatus(session),
				setSessionActivity: (activity) => this.setSessionActivity(activity),
				addEntry: (entry) => this.addEntry(entry),
				addSessionAbortedEntry: () => this.sessionEvents.addSessionAbortedEntry(),
				emitSessionAborted: () => {
					const runtime = this.runtime;
					if (!runtime) return;
					this.extensionEventBusByRuntime.get(runtime)?.emit("pix:session-aborted", { aborted: true });
				},
				showToast: (message, kind) => this.showToast(message, kind),
				dismissActiveDialog: () => this.toastController.dismissActiveDialog(),
				stopVoiceInput: () => this.voiceController.stopRecording(),
				isShellCommandRunning: () => this.shellController.isRunning(),
				runChatShellCommand: (command) => this.shellController.run(command),
				sendShellInput: (text) => this.shellController.sendInput(text),
				interruptShellCommand: () => this.shellController.interrupt(),
				runInteractiveShellCommand: (command) => this.terminalController.runWithInteractiveTerminal(
					() => runInteractiveShellCommand(command, this.runtime?.cwd ?? this.options.cwd),
				),
				stop: () => this.stop(),
				render: () => this.render(),
			},
			this.popupMenus,
			this.popupActions,
			this.queuedMessages,
		);
		this.inputController = new AppInputController({
			inputEditor: this.inputEditor,
			get cwd() { return app.runtime?.cwd ?? app.options.cwd; },
			inputScopeKey: () => this.tabsController.activeInputTabId(),
			handleExtensionTerminalInput: (data) => this.extensionUiController.handleTerminalInput(data),
			extensionInputUsesEditor: () => this.extensionUiController.activeCustomUiUsesEditor(),
			getInput: () => this.input,
			getDirectPopupMenu: () => this.popupMenus.directMenu,
			resetRequestHistoryNavigation: () => this.requestHistory.resetNavigation(),
			resetInputMenuDismissals: () => this.popupMenus.resetInputMenuDismissals(),
			render: () => this.render(),
			moveActivePopupMenuSelection: (delta) => this.popupMenus.moveActivePopupMenuSelection(delta as -1 | 1),
			moveActiveModelThinkingLevel: (delta) => this.popupMenus.moveActiveModelThinkingLevel(delta as -1 | 1),
			navigateRequestHistory: (delta) => this.requestHistory.navigate(delta as -1 | 1),
			scrollByLines: (delta) => this.scrollController.scrollByLines(delta),
			scrollByPage: (delta) => this.scrollController.scrollByPage(delta as -1 | 1),
			scrollDialogByPage: (delta) => !this.popupMenus.syncActivePopupMenu() && this.toastController.scrollActiveDialog(delta * 7),
			handleMouse: (event) => this.mouseController.handleMouse(event),
			handleEnter: () => {
				if (this.workspaceActions.messageEditRunning) return;
				this.inputActions.handleEnter();
			},
			handleInterrupt: () => this.inputActions.handleInterrupt(),
			handleEscape: () => this.inputActions.handleEscape(),
			handleDirectPopupInput: (char) => this.popupMenus.handleDirectPopupInput(char),
			toggleModelVisibilityMode: () => this.popupMenus.toggleModelVisibilityMode(),
			setActiveModelDefault: () => this.popupActions.setSelectedModelDefault(),
			autocompleteModel: () => this.popupMenus.autocompleteModel(),
			acceptAutocompleteSuggestion: () => this.popupMenus.syncActivePopupMenu() === "file-mention"
				? this.popupMenus.acceptFileMention() : this.autocompleteController.acceptSuggestion(),
			autocompleteSlashCommand: () => this.popupMenus.autocompleteSlashCommand(),
			toggleVoiceRecording: () => {
				void this.voiceController.toggleRecording();
			},
			stop: () => this.stop(),
		});
		this.terminalController = new AppTerminalController({
			isRunning: () => this.running,
			setRunning: (running) => {
				this.running = running;
			},
			cancelPendingTabLifecycle: () => this.tabsController.cancelPendingLifecycleWork(),
			runtime: () => this.runtime,
			saveInputStateForQuit: () => this.tabsController.saveInputStateForQuit(),
			disposeInactiveRuntimesForQuit: () => this.tabsController.disposeInactiveRuntimes(
				(runtime) => this.terminalController.disposeRuntimeForQuit(runtime),
			),
			render: () => this.render(),
			handleInputChunk: (chunk) => this.inputController.handleChunk(chunk),
			closeSdkMenuForStop: () => this.popupMenus.closeSdkMenu(undefined, { render: false, restoreStatus: false }),
			clearToastTimers: () => this.clearToastTimers(),
			stopBlinking: () => { this.stopBlinking(); this.mouseController.dispose(); },
			stopModelUsagePolling: () => this.modelUsageController.stopPolling(),
			stopMemoryWatchdog: () => this.memoryWatchdog.stop(),
			stopVoiceInput: () => this.voiceController.dispose(),
			stopAutocomplete: () => { this.autocompleteController.dispose(); this.popupMenus.disposeFileMentions(); },
			stopShellCommand: () => this.shellController.dispose(),
			unsubscribeSession: () => {
				this.sessionLifecycle.unsubscribeSession();
			},
			clearExtensionWidgets: () => this.extensionUiController.clearWidgets(),
			resetRenderOutputBuffer: () => this.renderController.resetOutputBuffer(),
		});
		this.sessionLifecycle = new AppSessionLifecycleController({
			options: this.options,
			prepareStartupRuntime: () => this.tabsController.prepareStartupRuntime(),
			createRuntime: (startup) => this.createRuntime(startup?.sessionPath
				? { ...this.options, noSession: false, sessionPath: startup.sessionPath }
				: this.options),
			entries: this.entries,
			runtime: () => this.runtime,
			setRuntime: (runtime) => {
				this.runtime = runtime;
			},
			isRunning: () => this.running,
			setRunning: (running) => {
				this.running = running;
			},
			inputText: () => this.input,
			setInput: (value) => this.setInput(value),
			inputEditor: () => this.inputEditor,
			enableTerminal: () => this.terminalController.enableTerminal(),
			disposeRuntimeForQuit: (runtime) => this.terminalController.disposeRuntimeForQuit(runtime),
			loadStartupConfig: () => this.loadStartupConfig(),
			loadRequestHistory: () => this.requestHistory.load(),
			closeSdkMenuForBind: () => this.popupMenus.closeSdkMenu(undefined, { render: false, restoreStatus: false }),
			clearExtensionWidgets: (scopeKey, options) => this.extensionUiController.clearWidgets(scopeKey, options),
			createExtensionUIContext: (scopeKey) => this.extensionUiController.createExtensionUIContext(scopeKey),
			extensionShutdownHandler: () => this.extensionShutdownHandler,
			createExtensionCommandContextActions: (runtime) => this.extensionActions.createCommandContextActions(runtime),
			handleExtensionError: (error) => this.extensionActions.handleExtensionError(error),
			handleSessionEvent: (event) => this.handleSessionEvent(event),
			bindAgentPause: (session) => this.agentPauseController.bind(session),
			contextInventoryText: (runtime, heading) => this.contextInventoryText(runtime, heading),
			addEntry: (entry) => this.addEntry(entry),
			setStatus: (status) => this.setStatus(status),
			showToast: (message, kind) => this.showToast(message, kind),
			setSessionStatus: (session) => this.setSessionStatus(session),
			setSessionActivity: (activity) => this.setSessionActivity(activity),
			sessionEventsReset: () => this.sessionEvents.reset(),
			resetSubagentsWidget: () => this.subagentsWidgetController.reset(),
			resetTodoWidget: () => this.todoWidgetController.reset(),
			conversationViewportClear: () => this.conversationViewport.clear(),
			queuedMessagesReset: () => this.queuedMessages.reset(),
			resetConversationMenuState: () => this.popupMenus.resetConversationMenuState(),
			clearMouseRenderState: () => {
				this.mouseController.renderedTargets.clear();
				this.mouseController.renderedRowTexts.clear();
				this.mouseController.statusModelTarget = undefined;
				this.mouseController.statusThinkingTarget = undefined;
				this.mouseController.statusContextTarget = undefined;
				this.mouseController.statusModelUsageTarget = undefined;
				this.mouseController.statusDraftQueueTarget = undefined;
				this.mouseController.statusInternalClipboardTarget = undefined;
				this.mouseController.statusUserJumpTarget = undefined;
				this.mouseController.statusThinkingExpandTarget = undefined;
				this.mouseController.statusCompactToolsTarget = undefined;
				this.mouseController.statusTerminalBellSoundTarget = undefined;
				this.mouseController.statusSessionTarget = undefined;
				this.mouseController.statusPromptEnhancerTarget = undefined;
				this.mouseController.statusAgentPauseTarget = undefined;
				this.mouseController.statusVoiceMicTarget = undefined;
				this.mouseController.statusVoiceLanguageTarget = undefined;
				this.mouseController.tabLineTargets.length = 0;
			},
			scrollReset: () => this.scrollController.reset(),
			loadSessionHistoryEntries: () => this.sessionEvents.loadSessionHistory(),
			loadSessionHistoryEntriesAsync: (options) => this.sessionEvents.loadSessionHistoryAsync(options),
			syncUserSessionEntryMetadata: () => this.workspaceActions.syncUserSessionEntryMetadata(),
			restoreTabsAfterStartup: () => this.tabsController.restoreAfterStartup(),
			render: () => this.render(),
		});
		this.slashCommands = this.commandController.slashCommands;
	}

	private createRuntime(options: AppOptions, runtimeOptions: AppRuntimeCreationOptions = {}): Promise<AgentSessionRuntime> {
		const eventBus = this.createExtensionEventBus();
		return createPixRuntime(options, {
			eventBus,
			config: this.pixConfig,
			...runtimeOptions,
		}).then((runtime) => {
			// Record the bus this runtime's extensions use, so the renderer can
			// emit signals (retry state, etc.) targeted at this runtime's extensions.
			this.extensionEventBusByRuntime.set(runtime, eventBus);
			return runtime;
		});
	}

	private async loadStartupConfig(): Promise<void> {
		await yieldToEventLoop();
		this.applyPixConfig(loadPixConfig(this.options.cwd));
		this.resetDraftModelSelection();
	}

	private async refreshModelPickerCatalog(): Promise<void> {
		const runtime = this.runtime;
		if (!runtime) {
			this.ensureDraftModelCatalog(true);
			return;
		}
		const models = runtime.services.modelRuntime;
		if (this.refreshingModelCatalogs.has(models)) return;
		this.refreshingModelCatalogs.add(models);
		const context = { project: runtime.cwd, sessionId: runtime.session.sessionId, module: "model.picker" };
		try {
			const { errors } = await models.refresh({ allowNetwork: false });
			for (const error of errors.values()) {
				logOperationFailure("model-picker:catalog-refresh", error, context);
			}
		} catch (error) {
			logOperationFailure("model-picker:catalog-refresh", error, context);
		} finally {
			this.refreshingModelCatalogs.delete(models);
		}
		if (this.running && this.runtime?.services.modelRuntime === models) this.render();
	}

	private ensureDraftModelCatalog(refresh = false): void {
		if (this.draftModelCatalogLoad || (this.draftModelCatalogLoaded && !refresh)) return;
		const generation = ++this.draftModelCatalogGeneration;
		const pending = this.refreshDraftModelCatalog(generation);
		this.draftModelCatalogLoad = pending;
		void pending.finally(() => {
			if (this.draftModelCatalogLoad === pending) this.draftModelCatalogLoad = undefined;
		});
	}

	private async refreshDraftModelCatalog(generation: number): Promise<void> {
		let models: SessionModel[];
		try {
			models = await createPixDraftModelCatalog({ cwd: this.options.cwd });
		} catch (error) {
			logOperationFailure("model-picker:draft-catalog-refresh", error, { project: this.options.cwd, module: "model.picker" });
			return;
		}
		if (generation !== this.draftModelCatalogGeneration) return;
		const firstLoad = !this.draftModelCatalogLoaded;
		this.draftModelCatalogLoaded = true;
		this.draftModels = models;
		if (firstLoad && !this.draftModelOverrideRef && !this.draftAutoRouting) this.resetDraftModelSelection();
		if (!this.running || this.runtime) return;
		this.modelUsageController.observeSession(undefined);
		this.render();
	}

	private resetDraftModelSelection(): void {
		this.abortDraftModelRouting();
		this.draftModelOverrideRef = undefined;
		this.draftRoutedTierId = undefined;
		this.draftAutoRouting = this.pixConfig.modelRouting.enabled
			&& this.pixConfig.modelRouting.default
			&& !this.options.modelRef;
		if (this.draftAutoRouting) {
			this.draftModelRef = undefined;
			this.draftThinkingLevel = "off";
			return;
		}
		const configuredRef = this.options.modelRef ?? resolveDefaultModelRef(this.pixConfig);
		if (configuredRef) {
			try {
				const parsed = parseModelRef(configuredRef);
				this.draftModelRef = `${parsed.provider}/${parsed.modelId}`;
				this.draftThinkingLevel = parsed.thinkingLevel ?? "off";
				return;
			} catch {
				// Runtime creation will surface an invalid configured model. Keep the
				// draft picker usable so the user can select a valid model first.
			}
		}

		const first = this.draftModels[0];
		this.draftModelRef = first ? `${first.provider}/${first.id}` : undefined;
		this.draftThinkingLevel = "off";
	}

	private selectDraftModel(model: SessionModel, thinkingLevel: ThinkingLevel): void {
		if (!this.tabsController.isDraftTabActive()) return;
		this.abortDraftModelRouting();
		this.draftAutoRouting = false;
		this.draftRoutedTierId = undefined;
		const ref = `${model.provider}/${model.id}`;
		this.draftModelRef = ref;
		this.draftThinkingLevel = thinkingLevel;
		this.draftModelOverrideRef = `${ref}:${thinkingLevel}`;
		this.modelUsageController.observeSession(undefined);
		this.setStatus("new conversation");
	}

	private selectDraftModelAuto(): void {
		if (!this.tabsController.isDraftTabActive() || !this.pixConfig.modelRouting.enabled || this.options.modelRef) return;
		this.abortDraftModelRouting();
		this.draftAutoRouting = true;
		this.draftRoutedTierId = undefined;
		this.draftModelRef = undefined;
		this.draftThinkingLevel = "off";
		this.draftModelOverrideRef = undefined;
		this.modelUsageController.observeSession(undefined);
		this.setStatus("new conversation");
	}

	private async openDraftModelAuto(): Promise<void> {
		if (!this.pixConfig.modelRouting.enabled || this.options.modelRef) return;
		await this.tabsController.openNewTab();
		if (!this.tabsController.isDraftTabActive()) return;
		this.popupMenus.closeDraftSessionSelectorForTabLifecycle();
		this.selectDraftModelAuto();
		this.render();
	}

	private async routeDraftModelForPrompt(prompt: string, attachmentCount: number): Promise<string | undefined> {
		if (!this.tabsController.isDraftTabActive() || !this.draftAutoRouting || !this.pixConfig.modelRouting.enabled) return undefined;
		const inputTabId = this.tabsController.activeInputTabId();
		this.abortDraftModelRouting();
		const controller = new AbortController();
		this.draftModelRoutingController = controller;
		this.setStatus("routing model");
		this.render();
		let decision = { tier: routingDefaultTier(this.pixConfig.modelRouting), fallback: true };
		try {
			const handle = await createPixDraftModelRuntime({ cwd: this.options.cwd });
			try {
				decision = await routeModelForPrompt(
					handle.modelRuntime,
					this.pixConfig.modelRouting,
					prompt,
					attachmentCount,
					controller.signal,
				);
			} finally {
				handle.dispose();
			}
		} catch {
			// Deterministic fallback tier keeps Auto usable when the router
			// provider is unavailable or its credentials are not configured.
		} finally {
			if (this.draftModelRoutingController === controller) this.draftModelRoutingController = undefined;
		}
		if (
			controller.signal.aborted
			|| !this.tabsController.isDraftTabActive()
			|| this.tabsController.activeInputTabId() !== inputTabId
			|| !this.draftAutoRouting
		) return undefined;
		this.draftRoutedTierId = decision.tier.id;
		this.setStatus(`Auto · ${decision.tier.id}`);
		this.render();
		return `${decision.tier.modelRef}:${decision.tier.thinking}`;
	}

	private abortDraftModelRouting(): void {
		this.draftModelRoutingController?.abort();
		this.draftModelRoutingController = undefined;
	}

	private draftModelState(): {
		models: readonly SessionModel[];
		modelRef?: string;
		thinkingLevel: ThinkingLevel;
		autoRoutingAvailable?: boolean;
		autoRoutingSelected?: boolean;
	} | undefined {
		if (!this.tabsController.isDraftTabActive()) return undefined;
		return {
			models: this.draftModels,
			...(this.draftModelRef ? { modelRef: this.draftModelRef } : {}),
			thinkingLevel: this.draftThinkingLevel,
			autoRoutingAvailable: this.pixConfig.modelRouting.enabled && !this.options.modelRef,
			autoRoutingSelected: this.draftAutoRouting,
		};
	}

	private draftModelStatus(): { modelLabel: string; thinkingLabel?: string } | undefined {
		const state = this.draftModelState();
		if (this.draftAutoRouting) {
			const tier = this.draftRoutedTierId
				? this.pixConfig.modelRouting.tiers.find((candidate) => candidate.id === this.draftRoutedTierId)
				: undefined;
			return {
				modelLabel: tier ? `Auto · ${tier.id}` : "Auto",
				...(tier ? { thinkingLabel: tier.thinking } : {}),
			};
		}
		if (!state?.modelRef) return undefined;
		return { modelLabel: state.modelRef, thinkingLabel: state.thinkingLevel };
	}

	private draftModelUsageSelection(): { model: SessionModel; thinkingLevel: ThinkingLevel } | undefined {
		const state = this.draftModelState();
		if (!state?.modelRef) return undefined;
		const model = state.models.find((candidate) => `${candidate.provider}/${candidate.id}` === state.modelRef);
		return model ? { model, thinkingLevel: state.thinkingLevel } : undefined;
	}

	private applyPixConfig(config: PixConfig): void {
		replaceRecord(this.pixConfig.toolRenderer as unknown as MutableRecord, config.toolRenderer as unknown as MutableRecord);
		replaceRecord(this.pixConfig.outputFilters as unknown as MutableRecord, config.outputFilters as unknown as MutableRecord);
		replaceRecord(this.pixConfig.promptEnhancer as unknown as MutableRecord, config.promptEnhancer as unknown as MutableRecord);
		replaceRecord(this.pixConfig.autocomplete as unknown as MutableRecord, config.autocomplete as unknown as MutableRecord);
		replaceRecord(this.pixConfig.modelColors as unknown as MutableRecord, config.modelColors as unknown as MutableRecord);
		replaceRecord(this.pixConfig.iconTheme as unknown as MutableRecord, config.iconTheme as unknown as MutableRecord);
		replaceRecord(this.pixConfig.dictation as unknown as MutableRecord, config.dictation as unknown as MutableRecord);
		if (config.defaultModel === undefined) delete this.pixConfig.defaultModel;
		else this.pixConfig.defaultModel = { ...config.defaultModel };
		this.pixConfig.modelRouting = {
			...config.modelRouting,
			fallbackModels: [...config.modelRouting.fallbackModels],
			tiers: config.modelRouting.tiers.map((tier) => ({ ...tier })),
		};
		if (config.visibleModels === undefined) delete this.pixConfig.visibleModels;
		else this.pixConfig.visibleModels = [...config.visibleModels];
		if (config.thinkingByModel === undefined) delete this.pixConfig.thinkingByModel;
		else this.pixConfig.thinkingByModel = { ...config.thinkingByModel };
		this.pixConfig.ignoreContextFiles = config.ignoreContextFiles;
		this.pixConfig.maxProjectSessions = config.maxProjectSessions;
		this.pixConfig.memoryWatchdog = { ...config.memoryWatchdog };
		this.memoryWatchdog.updateConfig(this.pixConfig.memoryWatchdog);
		this.updateOutputFilters();
		this.voiceController.updateDictationConfig(this.pixConfig.dictation);
		setAppIconTheme(this.pixConfig.iconTheme.name);
		this.conversationViewport.clear();
	}

	private updateOutputFilters(): void {
		this.outputFilters.splice(0, this.outputFilters.length, ...compileOutputFilterPatterns(this.pixConfig.outputFilters.patterns));
	}

	async start(): Promise<void> {
		await this.sessionLifecycle.start();
		this.modelUsageController.startPolling();
		this.memoryWatchdog.start();
		this.nerdFontController.ensureInstalledOnStartup();
		this.checkUpdatesOnStartup();
	}

	private checkUpdatesOnStartup(): void {
		void checkPiUpdate()
			.then((result) => {
				if (result.status !== "newer") return;
				this.showToast(formatPiStartupUpdateToast(result), "warning");
			})
			.catch(() => {
				// Startup update checks should never interrupt the TUI.
			});

		void checkPixUpdate()
			.then((result) => {
				if (result.status !== "newer") return;
				this.showToast(formatPixStartupUpdateDialog(result), "warning", { variant: "dialog" });
			})
			.catch(() => {
				// Startup update checks should never interrupt the TUI.
			});
	}

	private async bindCurrentSession(options?: BindCurrentSessionOptions): Promise<void> {
		await this.sessionLifecycle.bindCurrentSession(options);
	}

	private async awaitCurrentSessionExtensions(runtime?: AgentSessionRuntime): Promise<void> {
		await this.sessionLifecycle.awaitCurrentSessionExtensions(runtime);
	}

	private async activateRuntime(runtime: AgentSessionRuntime, options?: BindCurrentSessionOptions): Promise<void> {
		this.abortDraftModelRouting();
		this.extensionUiController.cancelCustomUi(this.activeExtensionUiScope());
		void this.voiceController.stopRecording();
		this.runtime = runtime;
		runtime.setRebindSession(async () => {
			if (!this.running || this.runtime !== runtime) return;
			await this.bindCurrentSession({ awaitExtensions: false });
		});
		runtime.setBeforeSessionInvalidate(() => {
			if (!this.running || this.runtime !== runtime) return;
			this.extensionUiController.clearWidgets(this.activeExtensionUiScope());
			// The runtime is about to replace or dispose this session instance:
			// its header-captured usage must not survive into a session later
			// opened under the same session ID.
			this.modelUsageController.forgetSessionSamples(runtime.session.sessionManager.getSessionId());
		});
		await this.bindCurrentSession(options);
	}

	private deactivateRuntimeForDraft(): void {
		this.abortDraftModelRouting();
		const runtime = this.runtime;
		if (!runtime) return;
		const scopeKey = this.activeExtensionUiScope();
		// Clear the visible runtime before any UI cleanup. cancelCustomUi() can
		// synchronously render; leaving the old runtime attached during that render
		// lets tab synchronization incorrectly reactivate the previous real tab.
		this.runtime = undefined;
		this.extensionUiController.cancelCustomUi(scopeKey);
		this.extensionUiController.clearWidgets(scopeKey, { cancelCustomUi: false });
		void this.voiceController.stopRecording();
		this.sessionLifecycle.unsubscribeSession();
	}

	private createExtensionEventBus(): EventBus {
		return createIsolatedExtensionEventBus((channel, data) => {
			if (channel === "pix:quota-wait" && isRecord(data) && typeof data.sessionId === "string") {
				if (data.state) this.quotaWaitingSessionIds.add(data.sessionId);
				else this.quotaWaitingSessionIds.delete(data.sessionId);
			}
			if (channel === TERMINAL_BELL_ATTENTION_EVENT) this.handleTerminalBellAttention(data);
			if (channel === SUBAGENTS_LIVE_STATE_EVENT) this.subagentsWidgetController.observeLiveState(data);
			if (channel === SUBAGENTS_CATALOG_STATE_EVENT) {
				const catalog = parseSubagentCatalogState(data);
				if (catalog?.sessionId) this.subagentCatalogBySessionId.set(catalog.sessionId, catalog);
			}
			if (channel === TODO_STATE_EVENT) this.todoWidgetController.observeLiveState(data);
			if (channel === CLAUDE_CODE_RATE_LIMIT_EVENT) this.modelUsageController.observeClaudeCodeRateLimit(data);
			if (channel === MODEL_USAGE_RESPONSE_HEADERS_EVENT) {
				// Anthropic usage captured from live Messages response headers;
				// the payload identifies its own session/model route so samples
				// stay isolated per session even across concurrently open tabs.
				const payload = parseModelUsageResponseHeadersPayload(data);
				if (payload) this.modelUsageController.observeResponseHeaders(payload);
			}
		}, () => this.runtime?.cwd ?? this.options.cwd);
	}

	private subagentTypesForRuntime(runtime: AgentSessionRuntime): SubagentCatalogState | undefined {
		const sessionId = runtime.session.sessionManager.getSessionId();
		const catalog = this.subagentCatalogBySessionId.get(sessionId);
		if (!catalog) return undefined;
		const model = runtime.session.model;
		const currentModelRef = model ? `${model.provider}/${model.id}` : undefined;
		if (catalog.model && currentModelRef && catalog.model !== currentModelRef) return undefined;
		return catalog;
	}

	private contextInventoryText(runtime: AgentSessionRuntime, heading: string): string {
		return formatReloadContextInventory(
			createReloadContextInventory(runtime, this.subagentTypesForRuntime(runtime)),
			heading,
		);
	}

	private handleTerminalBellAttention(data: unknown): void {
		const sessionFile = isRecord(data) && typeof data.sessionFile === "string" ? data.sessionFile : undefined;
		this.tabsController.markTerminalBellAttention(sessionFile);
	}

	private afterSessionReplacement(message?: string): void {
		this.sessionLifecycle.afterSessionReplacement(message);
	}

	private requireRuntime(): AgentSessionRuntime {
		return this.sessionLifecycle.requireRuntime();
	}

	private restoreSessionStatus(): void {
		if (this.runtime) this.setSessionStatus(this.runtime.session);
	}

	private activeExtensionUiScope(): string | undefined {
		const session = this.runtime?.session;
		if (!session) return undefined;
		return session.sessionFile ?? session.sessionId;
	}

	private setInput(value: string): void {
		if (value !== this.input) {
			this.requestHistory.resetNavigation();
			this.popupMenus.resetInputMenuDismissals();
		}
		this.input = value;
		this.autocompleteController.dispose();
	}

	private resetInputAfterProgrammaticEdit(): void {
		this.requestHistory.resetNavigation();
		this.popupMenus.resetInputMenuDismissals();
		this.autocompleteController.dispose();
	}

	private restoreTabInputState(state: InputEditorDraftState): void {
		this.requestHistory.resetNavigation();
		this.popupMenus.resetInputMenuDismissals();
		this.inputEditor.restoreDraftState(state);
		this.autocompleteController.dispose();
	}

	private restoreEditorSnapshot(snapshot: PixEditorSnapshot): void {
		this.restoreTabInputState({ text: snapshot.text, cursor: snapshot.text.length });
		for (const image of snapshot.images) this.inputEditor.attachImage(image.data, image.mimeType);
	}

	private async clearPersistedInputDraft(): Promise<void> {
		await this.tabsController.setInputStateForTab(this.tabsController.activeInputTabId(), { text: "", cursor: 0 });
	}

	private insertVoiceTranscript(text: string): void {
		const transcript = text.trim().replace(/\s+/gu, " ");
		if (!transcript) return;

		const selection = this.inputEditor.selection;
		const start = selection ? Math.min(selection.anchor, selection.active) : this.inputEditor.cursor;
		const end = selection ? Math.max(selection.anchor, selection.active) : this.inputEditor.cursor;
		const before = this.inputEditor.text.slice(0, start);
		const after = this.inputEditor.text.slice(end);
		const prefix = before.length > 0 && !/\s$/u.test(before) ? " " : "";
		const suffix = after.length > 0 && !/^\s/u.test(after) ? " " : "";

		this.requestHistory.resetNavigation();
		this.popupMenus.resetInputMenuDismissals();
		this.inputEditor.insert(`${prefix}${transcript}${suffix}`);
		this.render();
	}

	private pasteInternalClipboard(): void {
		if (!this.internalClipboardText) {
			this.showToast("Nothing has been copied inside Pix yet.", "info");
			return;
		}

		this.requestHistory.resetNavigation();
		this.popupMenus.resetInputMenuDismissals();
		this.inputEditor.attachPastedText(this.internalClipboardText);
		this.render();
	}

	private setVoicePartialTranscript(text: string | undefined): void {
		if (this.voicePartialText === text) return;
		this.voicePartialText = text;
		this.scheduleRender();
	}

	private addVoiceSystemMessage(message: string): void {
		this.addEntry({ id: createId("system"), kind: "system", text: message });
		this.render();
	}

	private resetSessionView(): void {
		this.sessionLifecycle.resetSessionView();
	}

	private captureSessionView(): AppSessionView {
		return {
			entries: [...this.entries],
			eventState: this.sessionEvents.snapshotState(),
			scrollState: this.scrollController.captureState(),
		};
	}

	private restoreSessionView(view: AppSessionView): void {
		this.entries.splice(0, this.entries.length, ...view.entries);
		this.sessionEvents.restoreState(view.eventState);
		this.conversationViewport.clear();
		this.scrollController.restoreState(view.scrollState);
		this.workspaceActions.syncUserSessionEntryMetadata();
	}

	private loadSessionHistory(): void {
		void this.sessionEvents.loadSessionHistoryAsync({
			isCancelled: () => !this.running,
			render: () => this.render(),
			lazyOlderHistory: true,
		});
	}

	private async openSearchResultInNewTab(result: SessionSearchResult): Promise<void> {
		const opened = await this.tabsController.openSessionInNewTab(result.session.path);
		if (!opened) return;

		this.workspaceActions.syncUserSessionEntryMetadata();
		const target = searchResultTargetEntry(this.entries, result);
		if (!this.scrollController.scrollToConversationText({
			needles: searchResultScrollNeedles(result),
			...(target ? { entryId: target.id } : {}),
		})) {
			this.showToast("Opened session, but could not locate the match", "warning");
			this.setSessionStatus(this.runtime?.session);
			this.render();
			return;
		}

		this.showToast("Opened search result", "success");
		this.setSessionStatus(this.runtime?.session);
	}

	private async scrollToUserMessageJumpTarget(target: UserMessageJumpMenuValue): Promise<boolean> {
		if (target.entryId && this.scrollController.scrollToConversationEntry(target.entryId)) return true;

		this.workspaceActions.syncUserSessionEntryMetadata();
		if (target.sessionEntryId) {
			const entryId = this.sessionEvents.revealHistoryEntryForSessionEntryId(target.sessionEntryId);
			if (entryId && this.scrollController.scrollToConversationEntry(entryId)) return true;
		}

		const fallbackEntry = this.findUserEntryByJumpText(target);
		return fallbackEntry ? this.scrollController.scrollToConversationEntry(fallbackEntry.id) : false;
	}

	private findUserEntryByJumpText(target: UserMessageJumpMenuValue): Extract<Entry, { kind: "user" }> | undefined {
		if (!target.text) return undefined;
		const userEntries = this.sessionEvents.allEntries().filter((entry): entry is Extract<Entry, { kind: "user" }> => entry.kind === "user");
		let matched: Extract<Entry, { kind: "user" }> | undefined;
		if (target.userIndex !== undefined && target.userCount !== undefined) {
			const entry = userEntries[target.userIndex];
			if (entry && normalizeJumpTargetText(entry.text) === normalizeJumpTargetText(target.text)) matched = entry;
		}

		if (!matched) {
			const normalizedTargetText = normalizeJumpTargetText(target.text);
			for (let index = userEntries.length - 1; index >= 0; index -= 1) {
				const entry = userEntries[index];
				if (entry && normalizeJumpTargetText(entry.text) === normalizedTargetText) {
					matched = entry;
					break;
				}
			}
		}

		if (matched?.sessionEntryId) {
			// Shift the sliding window onto the matched entry so it is present in the
			// viewport for the subsequent scrollToConversationEntry call.
			this.sessionEvents.revealHistoryEntryForSessionEntryId(matched.sessionEntryId);
		}
		return matched;
	}

	private async loadSessionHistoryAsync(options: { isCancelled: () => boolean; render: () => void; lazyOlderHistory?: boolean }): Promise<boolean> {
		return this.sessionEvents.loadSessionHistoryAsync(options);
	}

	private handleSessionEvent(event: AgentSessionEvent): void {
		this.sessionEvents.handleSessionEvent(event);
	}

	private findEntry(id: string): Entry | undefined {
		return this.sessionEvents.findEntry(id);
	}

	private findUserEntry(id: string): Extract<Entry, { kind: "user" }> | undefined {
		return this.sessionEvents.findUserEntry(id);
	}

	private touchEntry(entry: Entry): void {
		this.sessionEvents.touchEntry(entry);
	}

	private addEntry(entry: Entry): void {
		this.sessionEvents.addEntry(entry);
	}

	private setStatus(status: string): void {
		this.statusController.setStatus(status);
	}

	private setSessionStatus(session: AgentSession | undefined): void {
		this.statusController.setSessionStatus(session);
		this.modelUsageController.observeSession(session);
		this.tabsController.syncActiveTabFromRuntime();
	}

	private setSessionActivity(activity: SessionActivity): void {
		this.statusController.setSessionActivity(activity);
	}

	private toolDefaultExpanded(toolName: string): boolean {
		if (this.superCompactTools) return false;
		return resolveToolRule(toolName, this.pixConfig.toolRenderer).defaultExpanded === true;
	}

	private toggleSuperCompactTools(): void {
		this.superCompactTools = !this.superCompactTools;
		for (const entry of this.entries) {
			if (entry.kind !== "tool") continue;

			const defaultExpanded = resolveToolRule(entry.toolName, this.pixConfig.toolRenderer).defaultExpanded === true;
			const nextExpanded = this.superCompactTools ? false : defaultExpanded;
			if (entry.expanded === nextExpanded) continue;

			entry.expanded = nextExpanded;
			this.touchEntry(entry);
		}
	}

	private stopBlinking(): void {
		this.blinkController.dispose();
	}

	private async stop(): Promise<void> {
		await this.terminalController.stop();
	}

	private toggleTerminalBellSound(): void {
		try {
			const enabled = this.terminalBellSoundController.toggle();
			this.showToast(enabled ? "Terminal bell notifications enabled" : "Terminal bell notifications muted", "info");
			this.render();
		} catch (error) {
			const message = error instanceof Error ? error.message : String(error);
			this.showToast(`Could not update terminal bell notifications: ${message}`, "error");
		}
	}

	private showToast(message: string, kind: ToastKind = "info", options?: AppToastOptions): number | undefined {
		if (!this.running) return;
		return this.toastController.showToast(message, kind, options);
	}

	private toastNotifierForScope(scopeKey: string | undefined): ToastNotifier {
		const options = (): { scopeKey?: string } => {
			if (scopeKey === undefined) return {};
			return { scopeKey };
		};
		return {
			show: (message, kind = "info") => this.showToast(message, kind, options()),
			success: (message) => this.showToast(message, "success", options()),
			error: (message) => this.showToast(message, "error", options()),
			warning: (message) => this.showToast(message, "warning", options()),
			info: (message) => this.showToast(message, "info", options()),
		};
	}

	private clearToastTimers(): void {
		this.toastController.clearToastTimers();
	}

	private render(): void {
		if (this.scheduledRenderTimer) {
			clearTimeout(this.scheduledRenderTimer);
			this.scheduledRenderTimer = undefined;
		}
		if (!this.running) return;
		this.autocompleteController.observeInput();
		this.syncScrollAfterInputEditorChange();
		this.renderController.render();
	}

	private scheduleRender(): void {
		if (!this.running || this.scheduledRenderTimer) return;
		this.scheduledRenderTimer = setTimeout(() => {
			this.scheduledRenderTimer = undefined;
			if (!this.running) return;
			this.syncScrollAfterInputEditorChange();
			this.renderController.render();
		}, COALESCED_RENDER_DELAY_MS);
		this.scheduledRenderTimer.unref?.();
	}

	private syncScrollAfterInputEditorChange(): void {
		const contentVersion = this.inputEditor.contentVersion;
		if (contentVersion === this.lastInputEditorContentVersion) return;

		this.lastInputEditorContentVersion = contentVersion;
		this.tabsController.noteActiveDraftInputChanged();
		this.scrollController.scrollToBottom();
	}

	private conversationQuickScrollDirections(): { up: boolean; down: boolean } {
		const columns = this.terminalColumns();
		const terminalRows = this.terminalRows();
		const rows = Math.max(1, terminalRows - this.tabLineRenderer.panelRows(terminalRows));
		const { bodyHeight } = this.editorLayoutRenderer.computeLayout(columns, rows);
		if (bodyHeight <= 0) return { up: false, down: false };

		return this.scrollController.quickScrollDirections(columns, bodyHeight);
	}

	private async scrollConversationQuick(direction: "up" | "down"): Promise<void> {
		const changed = direction === "up"
			? await this.scrollController.scrollToAbsoluteTop()
			: await this.scrollController.scrollToAbsoluteBottom();
		if (changed) this.render();
	}

	private renderStatusLine(): void {
		this.renderController.renderStatusLine();
	}

	private terminalColumns(): number {
		return Math.max(20, process.stdout.columns ?? 80);
	}

	private terminalRows(): number {
		return Math.max(8, process.stdout.rows ?? 24);
	}
}

function newTabRuntimeOptions(options: AppOptions): AppOptions {
	return {
		cwd: options.cwd,
		themeName: options.themeName,
		noSession: false,
		...(options.modelRef === undefined ? {} : { modelRef: options.modelRef }),
	};
}

type MutableRecord = Record<string, unknown>;

async function yieldToEventLoop(): Promise<void> {
	await new Promise<void>((resolve) => { setTimeout(resolve, 0); });
}

function replaceRecord(target: MutableRecord, source: MutableRecord): void {
	for (const key of Object.keys(target)) {
		if (!(key in source)) delete target[key];
	}

	for (const [key, value] of Object.entries(source)) {
		const existing = target[key];
		if (isMutableRecord(existing) && isMutableRecord(value)) {
			replaceRecord(existing, value);
		} else {
			target[key] = cloneConfigValue(value);
		}
	}
}

function cloneConfigValue(value: unknown): unknown {
	if (Array.isArray(value)) return value.map(cloneConfigValue);
	if (isMutableRecord(value)) return cloneConfigRecord(value);
	return value;
}

function cloneConfigRecord(value: MutableRecord): MutableRecord {
	const cloned: MutableRecord = {};
	for (const [key, nested] of Object.entries(value)) cloned[key] = cloneConfigValue(nested);
	return cloned;
}

function isMutableRecord(value: unknown): value is MutableRecord {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}
