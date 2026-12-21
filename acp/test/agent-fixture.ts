import "./isolated-env.js";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import type { RpcExtensionUIResponse } from "@earendil-works/pi-coding-agent";
import { PixAcpAgent } from "../src/acp/pix-acp-agent.js";
import type { Logger } from "../src/logging.js";
import type {
	PiAgentMessage,
	PiBashResult,
	PiClient,
	PiCompactionResult,
	PiEvent,
	PiEventListener,
	PiImageContent,
	PiModel,
	PiRpcClientOptions,
	PiSessionEntry,
	PiSessionState,
	PiSessionStats,
	PiSlashCommand,
} from "../src/pi/pi-rpc-client.js";

/**
 * The session map stores `resolve()`d pi session paths. On Windows a POSIX
 * literal such as `/tmp/pi-sessions/a.jsonl` resolves to `D:\tmp\...`, so every
 * fake pi session path (and expectation derived from it) must flow through the
 * same transform to stay comparable on all platforms.
 */
export function piSessionPath(literal: string): string {
	return resolve(literal);
}

export const TEST_LOGGER: Logger = {
	debug: () => {},
	info: () => {},
	warn: () => {},
	error: () => {},
};

let fakeSessionCounter = 0;

export class FakePiClient implements PiClient {
	/**
	 * Messages per session file, modeling "switchSession loads that file's
	 * history": tests populate this before triggering a load/fork.
	 */
	static readonly sessionFiles = new Map<string, PiAgentMessage[]>();

	readonly promptCalls: { message: string; images?: PiImageContent[] | undefined }[] = [];
	clearTodosCalls = 0;
	clearTodosGate: Promise<void> | undefined;
	clearTodosError: Error | undefined;
	readonly lspControlCalls: Array<{ action: string; id?: string; root?: string }> = [];
	readonly bashCalls: { command: string; excludeFromContext: boolean }[] = [];
	readonly steerCalls: string[] = [];
	readonly followUpCalls: string[] = [];
	readonly queuedSteering: string[] = [];
	readonly queuedFollowUp: string[] = [];
	readonly uiResponses: RpcExtensionUIResponse[] = [];
	readonly switchSessions: string[] = [];
	readonly nameCalls: string[] = [];
	readonly compactCalls: (string | undefined)[] = [];
	readonly autoCompactionCalls: boolean[] = [];
	readonly steeringModes: ("all" | "one-at-a-time")[] = [];
	readonly followUpModes: ("all" | "one-at-a-time")[] = [];
	readonly thinkingLevels: string[] = [];
	readonly modelSets: { provider: string; modelId: string }[] = [];
	readonly exportCalls: (string | undefined)[] = [];
	readonly commands: PiSlashCommand[] = [];
	readonly sessionStats: PiSessionStats;
	getSessionStatsCalls = 0;
	getCommandsCalls = 0;
	commandsGate: Promise<void> | undefined;
	readonly forkCalls: string[] = [];
	readonly forkMessagesCalls: number[] = [];
	getEntriesCalls = 0;
	readonly lastAssistantTextCalls: number[] = [];
	forkMessagesList: Array<{ entryId: string; text: string }> = [];
	forkCancelled = false;
	forkText = "forked selection";
	lastAssistantText: string | null = null;
	clones = 0;
	modelCycles = 0;
	cloneCancelled = false;
	cloneGate: Promise<void> | undefined;
	switchCancelled = false;
	promptHandledWithoutRun = false;
	stateError: Error | undefined;
	aborts = 0;
	pauses = 0;
	cancelPauses = 0;
	continues = 0;
	abortSettles = false;
	started = false;
	startError: Error | undefined;
	startGate: Promise<void> | undefined;
	readonly eventsOnStart: PiEvent[] = [];
	promptHook: ((message: string) => void | Promise<void>) | undefined;
	bashGate: Promise<void> | undefined;
	bashResult: PiBashResult = {
		output: "command output",
		exitCode: 0,
		cancelled: false,
		truncated: false,
	};
	pauseHook: (() => void | Promise<void>) | undefined;
	cancelPauseHook: (() => void | Promise<void>) | undefined;
	continueHook: (() => void | Promise<void>) | undefined;
	entriesState: { entries: PiSessionEntry[]; leafId: string | null } = { entries: [], leafId: null };
	state: PiSessionState;
	private listeners: PiEventListener[] = [];
	private exitListeners: ((error: Error) => void)[] = [];

	get eventListenerCount(): number {
		return this.listeners.length;
	}

	constructor(state: Partial<PiSessionState> = {}) {
		const n = ++fakeSessionCounter;
		this.state = {
			model: { provider: "anthropic", id: "claude-4", name: "Claude 4" },
			thinkingLevel: "medium",
			sessionFile: piSessionPath(`/tmp/pi-sessions/fake-${n}.jsonl`),
			sessionId: `pi-fake-${n}`,
			isStreaming: false,
			...state,
		};
		this.sessionStats = {
			sessionFile: this.state.sessionFile,
			sessionId: this.state.sessionId,
			userMessages: 2,
			assistantMessages: 2,
			toolCalls: 1,
			toolResults: 1,
			totalMessages: 6,
			tokens: { input: 100, output: 50, cacheRead: 25, cacheWrite: 5, total: 180 },
			cost: 0.012,
		};
	}

	async start(): Promise<void> {
		await this.startGate;
		if (this.startError) throw this.startError;
		this.started = true;
		for (const event of this.eventsOnStart) this.emit(event);
	}

	async stop(): Promise<void> {
		this.started = false;
	}

	onEvent(listener: PiEventListener): () => void {
		this.listeners.push(listener);
		return () => {
			this.listeners = this.listeners.filter((l) => l !== listener);
		};
	}

	onExit(listener: (error: Error) => void): () => void {
		this.exitListeners.push(listener);
		return () => {
			this.exitListeners = this.exitListeners.filter((l) => l !== listener);
		};
	}

	async prompt(message: string, images?: PiImageContent[]): Promise<void> {
		this.promptCalls.push({ message, images });
		await this.promptHook?.(message);
		if (!this.promptHandledWithoutRun) this.state = { ...this.state, isStreaming: true };
	}

	async clearTodos(): Promise<void> {
		this.clearTodosCalls++;
		await this.clearTodosGate;
		if (this.clearTodosError) throw this.clearTodosError;
	}

	async lspControl(action: "status" | "start" | "stop" | "restart" | "trust", id?: string, root?: string) {
		this.lspControlCalls.push({ action, ...(id === undefined ? {} : { id }), ...(root === undefined ? {} : { root }) });
		return { servers: [{ id: "ts", root: root ?? "/tmp", state: "running" as const }], warnings: [] };
	}

	async bash(command: string, excludeFromContext = false): Promise<PiBashResult> {
		this.bashCalls.push({ command, excludeFromContext });
		await this.bashGate;
		return this.bashResult;
	}

	async pause(): Promise<void> {
		this.pauses += 1;
		await this.pauseHook?.();
	}

	async cancelPause(): Promise<void> {
		this.cancelPauses += 1;
		await this.cancelPauseHook?.();
	}

	async continue(): Promise<void> {
		this.continues += 1;
		await this.continueHook?.();
	}

	async steer(message: string): Promise<void> {
		this.steerCalls.push(message);
		this.queuedSteering.push(message);
		this.emitQueueUpdate();
	}

	async followUp(message: string): Promise<void> {
		this.followUpCalls.push(message);
		this.queuedFollowUp.push(message);
		this.emitQueueUpdate();
	}

	async clearQueue(): Promise<{ steering: string[]; followUp: string[] }> {
		const result = {
			steering: [...this.queuedSteering],
			followUp: [...this.queuedFollowUp],
		};
		this.queuedSteering.length = 0;
		this.queuedFollowUp.length = 0;
		this.emitQueueUpdate();
		return result;
	}

	async abort(): Promise<void> {
		this.aborts++;
		if (this.abortSettles) {
			this.state = { ...this.state, isStreaming: false, isCompacting: false };
			this.emit({ type: "agent_settled" } as PiEvent);
		}
	}

	respondToExtensionUi(response: RpcExtensionUIResponse): void {
		this.uiResponses.push(response);
	}

	async getState(): Promise<PiSessionState> {
		if (this.stateError) throw this.stateError;
		return this.state;
	}

	async switchSession(sessionPath: string): Promise<{ cancelled: boolean }> {
		this.switchSessions.push(sessionPath);
		this.state = { ...this.state, sessionFile: sessionPath };
		return { cancelled: this.switchCancelled };
	}

	async clone(): Promise<{ cancelled: boolean }> {
		this.clones++;
		await this.cloneGate;
		if (!this.cloneCancelled) {
			const n = ++fakeSessionCounter;
			this.state = {
				...this.state,
				sessionFile: piSessionPath(`/tmp/pi-sessions/fake-${n}.jsonl`),
				sessionId: `pi-fake-${n}`,
			};
		}
		return { cancelled: this.cloneCancelled };
	}

	async fork(entryId: string): Promise<{ text: string; cancelled: boolean }> {
		this.forkCalls.push(entryId);
		if (!this.forkCancelled) {
			const n = ++fakeSessionCounter;
			this.state = {
				...this.state,
				sessionFile: piSessionPath(`/tmp/pi-sessions/fake-${n}.jsonl`),
				sessionId: `pi-fake-${n}`,
			};
		}
		return { text: this.forkText, cancelled: this.forkCancelled };
	}

	async getForkMessages(): Promise<Array<{ entryId: string; text: string }>> {
		this.forkMessagesCalls.push(this.forkMessagesCalls.length);
		return this.forkMessagesList;
	}

	async getEntries(): Promise<{ entries: PiSessionEntry[]; leafId: string | null }> {
		this.getEntriesCalls += 1;
		return this.entriesState;
	}

	async getLastAssistantText(): Promise<string | null> {
		this.lastAssistantTextCalls.push(this.lastAssistantTextCalls.length);
		return this.lastAssistantText;
	}

	async getMessages(): Promise<PiAgentMessage[]> {
		return FakePiClient.sessionFiles.get(this.state.sessionFile ?? "") ?? [];
	}

	async getSessionStats(): Promise<PiSessionStats> {
		this.getSessionStatsCalls += 1;
		return this.sessionStats;
	}

	async getCommands(): Promise<PiSlashCommand[]> {
		this.getCommandsCalls += 1;
		await this.commandsGate;
		return this.commands;
	}

	async setSessionName(name: string): Promise<void> {
		this.nameCalls.push(name);
		this.state = { ...this.state, sessionName: name };
	}

	async getAvailableModels(): Promise<PiModel[]> {
		return [
			{ provider: "anthropic", id: "claude-4", name: "Claude 4" },
			{ provider: "anthropic", id: "claude-3", name: "Claude 3" },
			{ provider: "openai", id: "gpt-5", name: "GPT-5" },
		];
	}

	async getAvailableThinkingLevels(): Promise<string[]> {
		return ["off", "medium", "high"];
	}

	async setModel(provider: string, modelId: string): Promise<PiModel> {
		this.modelSets.push({ provider, modelId });
		const model: PiModel = { provider, id: modelId };
		this.state = { ...this.state, model };
		return model;
	}

	async cycleModel(): Promise<{ model: PiModel; thinkingLevel: string } | null> {
		this.modelCycles++;
		const model: PiModel = { provider: "openai", id: "gpt-5" };
		this.state = { ...this.state, model };
		return { model, thinkingLevel: this.state.thinkingLevel };
	}

	async setThinkingLevel(level: string): Promise<void> {
		this.thinkingLevels.push(level);
		this.state = { ...this.state, thinkingLevel: level };
	}

	async setAutoCompaction(enabled: boolean): Promise<void> {
		this.autoCompactionCalls.push(enabled);
	}

	async setSteeringMode(mode: "all" | "one-at-a-time"): Promise<void> {
		this.steeringModes.push(mode);
	}

	async setFollowUpMode(mode: "all" | "one-at-a-time"): Promise<void> {
		this.followUpModes.push(mode);
	}

	async compact(customInstructions?: string): Promise<PiCompactionResult> {
		this.compactCalls.push(customInstructions);
		return { summary: "compacted", tokensBefore: 1000, estimatedTokensAfter: 100 };
	}

	async exportHtml(outputPath?: string): Promise<{ path: string }> {
		this.exportCalls.push(outputPath);
		return { path: outputPath ?? "/tmp/export.html" };
	}

	/** Simulate pi emitting an RPC event or extension UI request. */
	emit(event: PiEvent): void {
		if (event.type === "agent_start") this.state = { ...this.state, isStreaming: true };
		if (event.type === "agent_settled") this.state = { ...this.state, isStreaming: false };
		for (const listener of [...this.listeners]) listener(event);
	}

	private emitQueueUpdate(): void {
		this.emit({
			type: "queue_update",
			steering: [...this.queuedSteering],
			followUp: [...this.queuedFollowUp],
		} as PiEvent);
	}

	/** Simulate the pi process dying; fires onExit listeners once. */
	emitExit(error: Error): void {
		const listeners = this.exitListeners;
		this.exitListeners = [];
		for (const listener of listeners) listener(error);
	}
}

interface TestHarness {
	adapter: PixAcpAgent;
	clients: FakePiClient[];
	options: PiRpcClientOptions[];
	/** Temp session map file shared by all sessions of this adapter. */
	sessionMapPath: string;
}

export function createTestAdapter(overrides: Partial<ConstructorParameters<typeof PixAcpAgent>[0]> = {}): TestHarness {
	const clients: FakePiClient[] = [];
	const options: PiRpcClientOptions[] = [];
	const sessionMapPath = join(mkdtempSync(join(tmpdir(), "pix-acp-test-")), "sessions.json");
	const adapter = new PixAcpAgent({
		createPiClient: (opts): PiClient => {
			// Every runtime learns its Desktop session id; keep the remaining env assertions exact.
			assert.equal(typeof opts.env?.["PIX_ACP_SESSION_ID"], "string");
			const { PIX_ACP_SESSION_ID: _sessionId, ...env } = opts.env ?? {};
			options.push({ ...opts, env });
			const fake = new FakePiClient();
			clients.push(fake);
			return fake;
		},
		piEntry: "/test/pi-rpc-entry.js",
		logger: TEST_LOGGER,
		sessionMapPath,
		listPiSessions: async () => [],
		loadTuiTabs: async () => ({ sessionPaths: [] }),
		loadAutocompleteConfig: () => ({
			modelRef: "zai/glm-5-turbo",
			fallbackModels: [],
			debounceMs: 350,
			timeoutMs: 3_000,
			maxTokens: 48,
			maxPromptTokens: 1_200,
			includeRecentMessages: 0,
		}),
		loadDefaultModel: () => undefined,
		loadIgnoreContextFiles: () => false,
		...overrides,
	});
	return { adapter, clients, options, sessionMapPath };
}
