import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { AgentSession, AgentSessionRuntime } from "@earendil-works/pi-coding-agent";

import { AppQueuedMessageController, type AppQueuedMessageControllerHost } from "../src/app/session/queued-message-controller.js";
import { pixLogger } from "../src/app/logger.js";

describe("AppQueuedMessageController", () => {
	it("logs a stale prompt failure against its original session without prompt contents", async (t) => {
		const log = t.mock.method(pixLogger, "log", async () => {});
		let reject!: (error: Error) => void;
		const wait = new Promise<void>((_resolve, fail) => { reject = fail; });
		let entered!: () => void;
		const started = new Promise<void>(resolve => { entered = resolve; });
		const original = Object.assign(fakeSession({ steering: [], followUp: [] }, { promptWait: () => { entered(); return wait; } }), { sessionId: "original" });
		const runtime = { session: original, cwd: "/projects/original" } as unknown as AgentSessionRuntime;
		const host = createHost(original, createHostState(""));
		host.runtime = () => runtime; host.requireRuntime = () => runtime;
		const controller = new AppQueuedMessageController(host);
		const result = controller.submitUserMessage({ id: "input", promptText: "PRIVATE INPUT", displayText: "PRIVATE INPUT", images: [] }, original);
		await started;
		(runtime as unknown as { session: AgentSession }).session = Object.assign(fakeSession({ steering: [], followUp: [] }), { sessionId: "replacement" });
		const failure = new Error("prompt rejected"); reject(failure);
		await result; // Existing stale-session cleanup suppresses the rejected submit.
		assert.deepEqual(log.mock.calls[0]!.arguments[3], { project: "/projects/original", sessionId: "original", module: "session.prompts" });
		assert.doesNotMatch(JSON.stringify(log.mock.calls), /PRIVATE INPUT|replacement/);
	});
	it("rejects competing submits before they can queue during reserved edit navigation", async () => {
		const calls: string[] = [];
		const sdkQueue = { steering: [] as string[], followUp: [] as string[] };
		const session = fakeSession(sdkQueue, { calls });
		const controller = new AppQueuedMessageController(createHost(session, createHostState("draft")));
		const release = controller.reserveMessageEdit(session);
		const message = { id: "competitor", promptText: "competing", displayText: "competing", images: [] };
		await assert.rejects(controller.submitUserMessage(message, session), /message edit is in progress/i);
		assert.equal(controller.totalQueuedMessageCount(), 0);
		assert.deepEqual(sdkQueue, { steering: [], followUp: [] });
		assert.deepEqual(calls, []);
		release();
		await controller.submitUserMessage(message, session);
		assert.deepEqual(calls, ["prompt:competing"]);
	});
	it("retains automatic messages while a scheduled quota wait owns the session", async () => {
		const calls: string[] = [];
		const session = fakeSession({ steering: [], followUp: [] }, { calls });
		let waiting = true;
		const controller = new AppQueuedMessageController({ ...createHost(session, createHostState("")), isWaitingForQuota: () => waiting });
		controller.autoUserMessages.push({ id: "auto-1", promptText: "later", displayText: "later", images: [] });
		await controller.flushAutoUserMessages();
		assert.equal(controller.autoUserMessages.length, 1); assert.deepEqual(calls, []);
		waiting = false; await controller.flushAutoUserMessages();
		assert.equal(controller.autoUserMessages.length, 0); assert.deepEqual(calls, ["prompt:later"]);
	});
	for (const outcome of ["success", "conflict", "switch"]) it(`waits for durable auto take: ${outcome}`, async () => {
		const calls: string[] = [];
		let session = fakeSession({ steering: [], followUp: [] }, { calls });
		const original = session;
		let release!: (result: boolean) => void;
		const gate = new Promise<boolean>(resolve => { release = resolve; });
		const restored: string[] = [];
		const controller = new AppQueuedMessageController({
			...createHostFromRuntime(() => session, createHostState("")),
			onDeferredUserMessagesChanged: () => gate,
			requeueAutoUserMessageForSession: (target, message) => {
				assert.equal(target, original);
				restored.push(message.id);
			},
		});
		controller.autoUserMessages.push({ id: "auto", promptText: "once", displayText: "once", images: [] });
		controller.deferredUserMessages.push({ id: "held", promptText: "[Supervisor] manual", displayText: "manual", images: [] });
		const pending = controller.flushAutoUserMessages();
		await controller.flushAutoUserMessages();
		assert.deepEqual(calls, []);
		if (outcome === "switch") session = fakeSession({ steering: [], followUp: [] }, { calls });
		release(outcome !== "conflict");
		await pending;
		assert.deepEqual(calls, outcome === "success" ? ["prompt:once"] : []);
		assert.deepEqual(restored, outcome === "switch" ? ["auto"] : []);
		assert.equal(controller.autoUserMessages.length, outcome === "conflict" ? 1 : 0);
		assert.equal(controller.deferredUserMessages[0]?.id, "held");
	});

	it("captures deferred messages as deep clones", () => {
		const controller = new AppQueuedMessageController(createHost(fakeSession({ steering: [], followUp: [] }), createHostState("")));
		controller.deferredUserMessages.push({
			id: "deferred-1",
			promptText: "prompt text",
			displayText: "display text",
			images: [{ type: "image", data: "image-data", mimeType: "image/png" }],
		});

		const captured = controller.captureDeferredUserMessages();
		captured[0]!.promptText = "changed prompt";
		captured[0]!.images[0]!.data = "changed-image";

		assert.equal(controller.deferredUserMessages[0]?.promptText, "prompt text");
		assert.equal(controller.deferredUserMessages[0]?.images[0]?.data, "image-data");
	});

	it("restores and clears queued messages before aborting", () => {
		const sdkQueue = {
			steering: ["queued steer"],
			followUp: ["queued follow"],
		};
		const session = fakeSession(sdkQueue);
		const state = createHostState("draft");
		const controller = new AppQueuedMessageController(createHost(session, state));

		controller.deferredUserMessages.push({
			id: "deferred-1",
			promptText: "deferred [Image 1] ",
			displayText: "deferred [Image 1]",
			images: [{ type: "image", data: "image-data", mimeType: "image/png" }],
		});
		controller.autoUserMessages.push({
			id: "auto-1",
			promptText: "auto send",
			displayText: "auto send",
			images: [],
		});

		const restored = controller.restoreQueuedMessagesToEditorForAbort();

		assert.equal(restored, 4);
		assert.deepEqual(sdkQueue, { steering: [], followUp: [] });
		assert.equal(controller.autoUserMessages.length, 0);
		assert.equal(controller.deferredUserMessages.length, 0);
		assert.equal(state.input, "queued steer\n\nauto send\n\ndeferred\n\nqueued follow\n\ndraft\n[Image 1] ");
		assert.deepEqual(state.images, [{ data: "image-data", mimeType: "image/png" }]);
	});

	it("aborts the active stream before immediately sending an SDK queued message", async () => {
		const sdkQueue = {
			steering: ["keep before", "send now", "keep after"],
			followUp: ["follow later"],
		};
		const calls: string[] = [];
		const session = fakeSession(sdkQueue, { calls, isStreaming: true });
		const state = createHostState("");
		state.visibleEntries = [
			{ id: "queued-selected", kind: "queued", mode: "steering", text: "send now", queueSource: "sdk-steering", queueIndex: 1 },
		];
		const controller = new AppQueuedMessageController(createHost(session, state));

		await controller.sendQueuedMessageImmediately("queued-selected");

		assert.deepEqual(calls, [
			"clearQueue",
			"abort",
			"steer:keep before",
			"steer:keep after",
			"followUp:follow later",
			"prompt:send now",
		]);
		assert.deepEqual(sdkQueue, { steering: ["keep before", "keep after"], followUp: ["follow later"] });
		assert.equal(state.abortedEntries, 1);
	});

	it("sends submitted messages during streaming as SDK steering", async () => {
		const sdkQueue = { steering: [], followUp: [] };
		const calls: string[] = [];
		const session = fakeSession(sdkQueue, { calls, isStreaming: true });
		const state = createHostState("");
		const controller = new AppQueuedMessageController(createHost(session, state));

		await controller.submitUserMessage(controller.createSubmittedUserMessage("steer now", "steer now", []));

		assert.deepEqual(calls, ["prompt:steer now:steer"]);
		assert.deepEqual(sdkQueue, { steering: ["steer now"], followUp: [] });
		assert.equal(controller.deferredUserMessages.length, 0);
		assert.deepEqual(state.toasts, []);
		assert.equal(state.deferredChangeCount, 0);
	});

	it("keeps paused messages after an immediate send", async () => {
		const sdkQueue = { steering: ["send now"], followUp: [] };
		const calls: string[] = [];
		const session = fakeSession(sdkQueue, { calls, isStreaming: true });
		const state = createHostState("");
		state.visibleEntries = [
			{ id: "queued-selected", kind: "queued", mode: "steering", text: "send now", queueSource: "sdk-steering", queueIndex: 0 },
		];
		const controller = new AppQueuedMessageController(createHost(session, state));
		controller.deferredUserMessages.push({ id: "deferred-1", promptText: "deferred later", displayText: "deferred later", images: [] });

		await controller.sendQueuedMessageImmediately("queued-selected");

		assert.deepEqual(calls, ["clearQueue", "abort", "prompt:send now"]);
		assert.equal(controller.deferredUserMessages.length, 1);
	});

	it("sends paused messages only when explicitly requested", async () => {
		const sdkQueue = { steering: [], followUp: [] };
		const calls: string[] = [];
		const session = fakeSession(sdkQueue, { calls });
		const state = createHostState("");
		state.visibleEntries = [
			{ id: "deferred-selected", kind: "queued", mode: "steering", text: "send first", queueSource: "deferred", queueIndex: 0 },
		];
		const controller = new AppQueuedMessageController(createHost(session, state));
		controller.deferredUserMessages.push(
			{ id: "deferred-1", promptText: "send first", displayText: "send first", images: [] },
			{ id: "deferred-2", promptText: "send second", displayText: "send second", images: [] },
		);

		await controller.sendQueuedMessageImmediately("deferred-selected");

		assert.deepEqual(calls, ["prompt:send first"]);
		assert.equal(controller.deferredUserMessages.length, 1);
		assert.equal(controller.deferredUserMessages[0]?.promptText, "send second");
		assert.equal(state.deferredChangeCount, 1);
	});

	it("refuses an obsolete service response even on send now", async () => {
		const calls: string[] = [];
		const session = fakeSession({ steering: [], followUp: [] }, { calls });
		const state = createHostState("");
		state.visibleEntries = [{ id: "old", kind: "queued", mode: "steering", text: "display", queueSource: "deferred", queueIndex: 0 }];
		const controller = new AppQueuedMessageController(createHost(session, state));
		const item = controller.createSubmittedUserMessage("\0pix:supervisor-response:{}", "display", []);
		controller.deferredUserMessages.push(item);
		await assert.rejects(controller.sendQueuedMessageImmediately("old"), /Obsolete service response/);
		assert.deepEqual(controller.deferredUserMessages, [item]);
		assert.deepEqual(calls, []);
	});

	it("finds deferred queued entries from controller state", () => {
		const session = fakeSession({ steering: [], followUp: [] });
		const state = createHostState("");
		const controller = new AppQueuedMessageController(createHost(session, state));
		controller.deferredUserMessages.push({ id: "deferred-1", promptText: "send later", displayText: "send later", images: [] });

		const entry = controller.findQueuedEntry("deferred-1-0");

		assert.equal(entry?.kind, "queued");
		assert.equal(entry?.queueSource, "deferred");
		assert.equal(entry?.text, "send later");
	});

	it("cancels a deferred queued message without touching SDK queues", async () => {
		const sdkQueue = { steering: ["keep steer"], followUp: ["keep follow"] };
		const calls: string[] = [];
		const session = fakeSession(sdkQueue, { calls });
		const state = createHostState("");
		state.visibleEntries = [
			{ id: "deferred-selected", kind: "queued", mode: "steering", text: "deferred send", queueSource: "deferred", queueIndex: 0 },
		];
		const controller = new AppQueuedMessageController(createHost(session, state));
		controller.deferredUserMessages.push({ id: "deferred-1", promptText: "deferred send", displayText: "deferred send", images: [] });

		await controller.cancelQueuedMessage("deferred-selected");

		assert.equal(controller.deferredUserMessages.length, 0);
		assert.deepEqual(sdkQueue, { steering: ["keep steer"], followUp: ["keep follow"] });
		assert.deepEqual(calls, []);
		assert.deepEqual(state.toasts, ["success:Queued message cancelled"]);
		assert.equal(state.deferredChangeCount, 1);
	});

	it("cancels an SDK queued message without removing the rest of the queue", async () => {
		const sdkQueue = { steering: ["keep before", "remove me", "keep after"], followUp: ["follow later"] };
		const calls: string[] = [];
		const session = fakeSession(sdkQueue, { calls });
		const state = createHostState("");
		state.visibleEntries = [
			{ id: "queued-selected", kind: "queued", mode: "steering", text: "remove me", queueSource: "sdk-steering", queueIndex: 1 },
		];
		const controller = new AppQueuedMessageController(createHost(session, state));

		await controller.cancelQueuedMessage("queued-selected");

		assert.deepEqual(sdkQueue, { steering: ["keep before", "keep after"], followUp: ["follow later"] });
		assert.deepEqual(calls, ["clearQueue", "steer:keep before", "steer:keep after", "followUp:follow later"]);
		assert.deepEqual(state.toasts, ["success:Queued message cancelled"]);
	});

	it("sends an immediate user message with attached images", async () => {
		const sdkQueue = { steering: [], followUp: [] };
		const calls: string[] = [];
		const session = fakeSession(sdkQueue, { calls });
		const state = createHostState("draft");
		const controller = new AppQueuedMessageController(createHost(session, state));
		const message = controller.createSubmittedUserMessage(
			"send with image",
			"send with image",
			[{ type: "image", data: "image-data", mimeType: "image/png" }],
		);

		await controller.sendUserMessageToSession(message);

		assert.deepEqual(calls, ["prompt:send with image"]);
		assert.equal(state.setSessionStatusCalls > 0, true);
		assert.equal(state.toasts.length, 0);
	});

	it("waits for current session extensions before sending the first prompt", async () => {
		const calls: string[] = [];
		let releaseExtensionBind: (() => void) | undefined;
		const session = fakeSession({ steering: [], followUp: [] }, { calls });
		const state = createHostState("");
		const host = createHost(session, state);
		host.awaitCurrentSessionExtensions = async (runtime) => {
			assert.equal(runtime.session, session);
			calls.push("await-extensions");
			await new Promise<void>((resolve) => { releaseExtensionBind = resolve; });
			calls.push("extensions-ready");
		};
		const controller = new AppQueuedMessageController(host);

		const sending = controller.sendUserMessageToSession(
			controller.createSubmittedUserMessage("first prompt", "first prompt", []),
		);
		await Promise.resolve();

		assert.deepEqual(calls, ["await-extensions"]);

		releaseExtensionBind?.();
		await sending;

		assert.deepEqual(calls, ["await-extensions", "extensions-ready", "prompt:first prompt"]);
	});

	it("auto-sends submitted messages after compaction ends", async () => {
		const sdkQueue = { steering: [], followUp: [] };
		const calls: string[] = [];
		const session = fakeSession(sdkQueue, { calls, isCompacting: true });
		const state = createHostState("");
		const controller = new AppQueuedMessageController(createHost(session, state));

		await controller.submitUserMessage(controller.createSubmittedUserMessage("defer me", "defer me", []));

		assert.equal(controller.autoUserMessages.length, 1);
		assert.equal(controller.deferredUserMessages.length, 0);
		assert.deepEqual(sdkQueue, { steering: [], followUp: [] });
		assert.deepEqual(calls, []);
		assert.deepEqual(state.toasts, ["info:Message queued for the next agent turn"]);
		assert.equal(state.deferredChangeCount, 1);
		assert.equal(state.input, "");

		session.abortCompaction();
		await controller.flushAutoUserMessages();

		assert.equal(controller.autoUserMessages.length, 0);
		assert.deepEqual(calls, ["abortCompaction", "prompt:defer me"]);
	});

	it("auto-sends messages queued during prompt submission after the active prompt finishes", async () => {
		const sdkQueue = { steering: [], followUp: [] };
		const calls: string[] = [];
		let releasePrompt: (() => void) | undefined;
		const session = fakeSession(sdkQueue, {
			calls,
			promptWait: () => new Promise<void>((resolve) => { releasePrompt = resolve; }),
		});
		const state = createHostState("");
		const controller = new AppQueuedMessageController(createHost(session, state));

		const first = controller.sendUserMessageToSession(controller.createSubmittedUserMessage("first", "first", []));
		await Promise.resolve();
		await controller.submitUserMessage(controller.createSubmittedUserMessage("second", "second", []));

		assert.equal(controller.autoUserMessages.length, 1);
		assert.deepEqual(calls, ["prompt:first"]);

		releasePrompt?.();
		await first;
		await Promise.resolve();

		assert.equal(controller.autoUserMessages.length, 0);
		assert.deepEqual(calls, ["prompt:first", "prompt:second"]);
	});

	it("does not queue the first message in another idle session while a previous tab prompt is in flight", async () => {
		const firstQueue = { steering: [], followUp: [] };
		const secondQueue = { steering: [], followUp: [] };
		const calls: string[] = [];
		let releaseFirstPrompt: (() => void) | undefined;
		const firstSession = fakeSession(firstQueue, {
			calls,
			promptWait: () => new Promise<void>((resolve) => { releaseFirstPrompt = resolve; }),
		});
		const secondSession = fakeSession(secondQueue, { calls });
		const state = createHostState("");
		let activeSession = firstSession;
		const controller = new AppQueuedMessageController(createHostFromRuntime(() => activeSession, state));

		const first = controller.sendUserMessageToSession(controller.createSubmittedUserMessage("first tab", "first tab", []));
		await Promise.resolve();
		activeSession = secondSession;

		await controller.submitUserMessage(controller.createSubmittedUserMessage("first message in second tab", "first message in second tab", []));

		assert.equal(controller.autoUserMessages.length, 0);
		assert.deepEqual(calls, ["prompt:first tab", "prompt:first message in second tab"]);

		releaseFirstPrompt?.();
		await first;
	});

	it("does not flush the active tab queue when a background prompt finishes", async () => {
		const firstCalls: string[] = [];
		const secondCalls: string[] = [];
		let releaseFirstPrompt: (() => void) | undefined;
		const firstSession = fakeSession({ steering: [], followUp: [] }, {
			calls: firstCalls,
			promptWait: () => new Promise<void>((resolve) => { releaseFirstPrompt = resolve; }),
		});
		const secondSession = fakeSession({ steering: [], followUp: [] }, { calls: secondCalls });
		const state = createHostState("");
		let activeSession = firstSession;
		const controller = new AppQueuedMessageController(createHostFromRuntime(() => activeSession, state));

		const first = controller.sendUserMessageToSession(controller.createSubmittedUserMessage("first tab", "first tab", []));
		await Promise.resolve();
		activeSession = secondSession;
		controller.autoUserMessages.push(controller.createSubmittedUserMessage("second tab queued", "second tab queued", []));
		releaseFirstPrompt?.();
		await first;
		await Promise.resolve();

		assert.deepEqual(firstCalls, ["prompt:first tab"]);
		assert.deepEqual(secondCalls, []);
		assert.equal(controller.autoUserMessages[0]?.promptText, "second tab queued");
	});

	it("restores queued messages if an immediate send fails", async () => {
		const sdkQueue = { steering: ["keep before", "remove me", "keep after"], followUp: ["follow later"] };
		const calls: string[] = [];
		const session = fakeSession(sdkQueue, { calls, promptError: new Error("send failed") });
		const state = createHostState("");
		state.visibleEntries = [
			{ id: "queued-selected", kind: "queued", mode: "steering", text: "remove me", queueSource: "sdk-steering", queueIndex: 1 },
		];
		const controller = new AppQueuedMessageController(createHost(session, state));

		await assert.rejects(controller.sendQueuedMessageImmediately("queued-selected"), /send failed/);

		assert.deepEqual(sdkQueue, { steering: ["keep before", "remove me", "keep after"], followUp: ["follow later"] });
		assert.deepEqual(calls, [
			"clearQueue",
			"steer:keep before",
			"steer:keep after",
			"followUp:follow later",
			"prompt:remove me",
			"clearQueue",
			"steer:keep before",
			"steer:remove me",
			"steer:keep after",
			"followUp:follow later",
		]);
	});

});

type QueueState = {
	steering: string[];
	followUp: string[];
};

type HostState = {
	input: string;
	images: Array<{ data: string; mimeType: string }>;
	setSessionStatusCalls: number;
	abortedEntries: number;
	toasts: string[];
	visibleEntries: AppQueuedMessageControllerHost["visibleEntries"] extends () => infer T ? T : never;
	deferredChangeCount: number;
};

function fakeSession(
	queue: QueueState,
	options: { calls?: string[]; isStreaming?: boolean; isCompacting?: boolean; onAbort?: () => Promise<void>; promptError?: Error; promptWait?: () => Promise<void> } = {},
): AgentSession {
	let isStreaming = options.isStreaming ?? false;
	let isCompacting = options.isCompacting ?? false;
	const calls = options.calls;
	return {
		get isStreaming() {
			return isStreaming;
		},
		get isCompacting() {
			return isCompacting;
		},
		getSteeringMessages: () => queue.steering,
		getFollowUpMessages: () => queue.followUp,
		clearQueue: () => {
			calls?.push("clearQueue");
			const cleared = {
				steering: [...queue.steering],
				followUp: [...queue.followUp],
			};
			queue.steering = [];
			queue.followUp = [];
			return cleared;
		},
		steer: async (text: string) => {
			calls?.push(`steer:${text}`);
			queue.steering.push(text);
		},
		followUp: async (text: string) => {
			calls?.push(`followUp:${text}`);
			queue.followUp.push(text);
		},
		prompt: async (text: string, promptOptions?: { streamingBehavior?: "steer" | "followUp" }) => {
			calls?.push(promptOptions?.streamingBehavior ? `prompt:${text}:${promptOptions.streamingBehavior}` : `prompt:${text}`);
			if (options.promptError) throw options.promptError;
			await options.promptWait?.();
			if (isStreaming && promptOptions?.streamingBehavior === "steer") queue.steering.push(text);
			if (isStreaming && promptOptions?.streamingBehavior === "followUp") queue.followUp.push(text);
		},
		abort: async () => {
			calls?.push("abort");
			isStreaming = false;
			await options.onAbort?.();
		},
		abortCompaction: () => {
			calls?.push("abortCompaction");
			isCompacting = false;
		},
	} as unknown as AgentSession;
}

function createHostState(input: string): HostState {
	return { input, images: [], setSessionStatusCalls: 0, abortedEntries: 0, toasts: [], visibleEntries: [], deferredChangeCount: 0 };
}

function createHost(session: AgentSession, state: HostState): AppQueuedMessageControllerHost {
	return createHostFromRuntime(() => session, state);
}

function createHostFromRuntime(session: () => AgentSession, state: HostState): AppQueuedMessageControllerHost {
	const runtime = () => ({ session: session() }) as unknown as AgentSessionRuntime;
	return {
		runtime,
		requireRuntime: runtime,
		awaitCurrentSessionExtensions: async () => undefined,
		visibleEntries: () => state.visibleEntries,
		isRunning: () => true,
		render: () => undefined,
		addEntry: () => undefined,
		addSessionAbortedEntry: () => {
			state.abortedEntries += 1;
		},
		setStatus: () => undefined,
		setSessionStatus: () => {
			state.setSessionStatusCalls += 1;
		},
		setSessionActivity: () => undefined,
		showToast: (message, kind) => {
			state.toasts.push(`${kind}:${message}`);
		},
		inputText: () => state.input,
		resetRequestHistoryNavigation: () => undefined,
		clearInput: () => {
			state.input = "";
			state.images = [];
		},
		setInput: (value) => {
			state.input = value;
		},
		insertInput: (value) => {
			state.input += value;
		},
		attachImage: (data, mimeType) => {
			state.images.push({ data, mimeType });
			state.input += `[Image ${state.images.length}] `;
		},
		onDeferredUserMessagesChanged: () => {
			state.deferredChangeCount += 1;
		},
	};
}
