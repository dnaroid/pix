import type { AgentSession, AgentSessionRuntime } from "@earendil-works/pi-coding-agent";
import type { ImageContent } from "../../input-editor.js";
import { createId } from "../id.js";
import { logOperationFailure } from "../logging/operation-errors.js";
import { stringifyUnknown, submittedUserDisplayText } from "../rendering/message-content.js";
import type { Entry, SessionActivity, SubmittedUserMessage } from "../types.js";
import { autoQueuedMessageEntries, cloneSubmittedUserMessage, deferredQueuedMessageEntries, queuedMessageEntries } from "./queued-message-entries.js";

export type AppQueuedMessageControllerHost = {
	runtime(): AgentSessionRuntime | undefined;
	isWaitingForQuota?(session: AgentSession): boolean;
	requireRuntime(): AgentSessionRuntime;
	awaitCurrentSessionExtensions(runtime: AgentSessionRuntime): Promise<void>;
	visibleEntries(): readonly Entry[];
	isRunning(): boolean;
	render(): void;
	addEntry(entry: Entry): void;
	addSessionAbortedEntry(): void;
	setStatus(status: string): void;
	setSessionStatus(session: AgentSession | undefined): void;
	setSessionActivity(activity: SessionActivity): void;
	showToast(message: string, kind: "success" | "error" | "warning" | "info"): void;
	inputText(): string;
	resetRequestHistoryNavigation(): void;
	clearInput(): void;
	setInput(value: string): void;
	insertInput(value: string): void;
	attachImage(data: string, mimeType: string): void;
	requeueAutoUserMessageForSession?(session: AgentSession, message: SubmittedUserMessage): void;
	onDeferredUserMessagesChanged?(): void | Promise<boolean>;
};

export class AppQueuedMessageController {
	readonly autoUserMessages: SubmittedUserMessage[] = [];
	readonly deferredUserMessages: SubmittedUserMessage[] = [];

	private readonly promptSubmissionsInFlight = new Set<AgentSession>();
	private immediateSendInProgress = false;
	private readonly messageEditReservations = new Set<AgentSession>();

	canEditUserMessage(session: AgentSession): boolean {
		return (!this.promptSubmissionsInFlight.has(session) || this.messageEditReservations.has(session)) && !this.immediateSendInProgress
			&& this.totalQueuedMessageCount() === 0;
	}

	reserveMessageEdit(session: AgentSession): () => void {
		if (!this.canEditUserMessage(session) || this.messageEditReservations.has(session)) throw new Error("The session is busy.");
		this.messageEditReservations.add(session);
		this.promptSubmissionsInFlight.add(session);
		let released = false;
		return () => {
			if (released) return;
			released = true;
			this.messageEditReservations.delete(session);
			this.promptSubmissionsInFlight.delete(session);
		};
	}

	constructor(private readonly host: AppQueuedMessageControllerHost) {}

	reset(): void {
		this.autoUserMessages.length = 0;
		this.deferredUserMessages.length = 0;
		this.promptSubmissionsInFlight.clear();
		this.messageEditReservations.clear();
	}

	captureAutoUserMessages(): SubmittedUserMessage[] {
		return this.autoUserMessages.map(cloneSubmittedUserMessage);
	}

	restoreAutoUserMessages(messages: readonly SubmittedUserMessage[]): void {
		this.autoUserMessages.length = 0;
		this.autoUserMessages.push(...messages.map(cloneSubmittedUserMessage));
		this.updateQueuedMessageStatus();
		void this.flushAutoUserMessages();
	}

	captureDeferredUserMessages(): SubmittedUserMessage[] {
		return this.deferredUserMessages.map(cloneSubmittedUserMessage);
	}

	restoreDeferredUserMessages(messages: readonly SubmittedUserMessage[]): void {
		this.deferredUserMessages.length = 0;
		this.deferredUserMessages.push(...messages.map(cloneSubmittedUserMessage));
		this.updateQueuedMessageStatus();
	}

	createSubmittedUserMessage(promptText: string, displayText: string, images: ImageContent[]): SubmittedUserMessage {
		return {
			id: createId("queued-user"),
			promptText,
			displayText: submittedUserDisplayText(displayText, promptText, images),
			images,
		};
	}

	async submitUserMessage(message: SubmittedUserMessage, session?: AgentSession): Promise<void> {
		const targetSession = session ?? this.host.requireRuntime().session;
		if (message.promptText.startsWith("\0pix:supervisor-response:")) throw new Error("Obsolete service response, not a prompt");
		if (this.messageEditReservations.has(targetSession)) throw new Error("A message edit is in progress.");
		if (targetSession.isStreaming) {
			await this.sendUserMessageToSession(message, { streamingBehavior: "steer" }, targetSession);
			return;
		}

		if (this.shouldQueueUserMessageAsSteering(targetSession)) {
			await this.queueUserMessageAsSteering(message);
			return;
		}

		await this.sendUserMessageToSession(message, {}, targetSession);
	}

	async sendUserMessageToSession(
		message: SubmittedUserMessage,
		options: { streamingBehavior?: "steer" | "followUp" } = {},
		session?: AgentSession,
	): Promise<void> {
		const targetSession = session ?? this.host.requireRuntime().session;
		const markInFlight = !targetSession.isStreaming;
		if (message.promptText.startsWith("\0pix:supervisor-response:")) throw new Error("Obsolete service response, not a prompt");
		const runtime = this.host.runtime();
		const logContext = { project: runtime?.session === targetSession ? runtime.cwd : null,
			sessionId: targetSession.sessionId, module: "session.prompts" };
		if (this.messageEditReservations.has(targetSession)) throw new Error("A message edit is in progress.");
		if (markInFlight) this.promptSubmissionsInFlight.add(targetSession);
		this.host.setSessionActivity("running");

		try {
			if (runtime?.session === targetSession) await this.host.awaitCurrentSessionExtensions(runtime);

			const opts: { streamingBehavior?: "steer" | "followUp"; images?: ImageContent[] } = {};
			if (targetSession.isStreaming) opts.streamingBehavior = options.streamingBehavior ?? "steer";
			if (message.images.length > 0) opts.images = message.images;
			await targetSession.prompt(message.promptText, Object.keys(opts).length > 0 ? opts : undefined);
		} catch (error) {
			logOperationFailure("prompt:failed", error, logContext);
			throw error;
		} finally {
			if (markInFlight) this.promptSubmissionsInFlight.delete(targetSession);

			const runtime = this.host.runtime();
			if (runtime?.session !== targetSession) return;
			this.host.setSessionStatus(targetSession);
			this.host.setSessionActivity(targetSession.isStreaming || targetSession.isCompacting ? "running" : "idle");
			if (this.totalQueuedMessageCount() > 0) this.updateQueuedMessageStatus();
			void this.flushAutoUserMessages(targetSession);
		}
	}

	async flushAutoUserMessages(expectedSession?: AgentSession): Promise<void> {
		if (this.immediateSendInProgress || this.autoUserMessages.length === 0) return;

		const session = this.host.runtime()?.session;
		if (expectedSession && session !== expectedSession) return;
		if (!session || session.isStreaming || session.isCompacting || this.host.isWaitingForQuota?.(session) || this.promptSubmissionsInFlight.has(session)) return;

		const message = this.autoUserMessages.shift();
		if (!message) return;
		const saved = this.host.onDeferredUserMessagesChanged?.();
		this.updateQueuedMessageStatus();
		if (this.host.isRunning()) this.host.render();

		try {
			if (saved) {
				this.promptSubmissionsInFlight.add(session);
				try {
					if (!await saved) throw new Error("Queue could not be saved. Reopen before sending.");
				} finally {
					this.promptSubmissionsInFlight.delete(session);
				}
				if (this.host.runtime()?.session !== session || session.isStreaming || session.isCompacting || this.host.isWaitingForQuota?.(session)) {
					throw new Error("Session changed while saving the queue");
				}
			}
			await this.sendUserMessageToSession(message, {}, session);
		} catch (error) {
			if (this.host.runtime()?.session !== session) {
				this.host.requeueAutoUserMessageForSession?.(session, message);
				return;
			}
			this.autoUserMessages.unshift(message);
			this.notifyAutoUserMessagesChanged();
			this.updateQueuedMessageStatus();
			this.host.addEntry({ id: createId("error"), kind: "error", text: `Queued message failed: ${stringifyUnknown(error)}` });
			if (this.host.isRunning()) this.host.render();
		}
	}

	queuedMessageCounts(): { steering: number; followUp: number } {
		const session = this.host.runtime()?.session;
		return {
			steering: (session?.getSteeringMessages().length ?? 0) + this.autoUserMessages.length + this.deferredUserMessages.length,
			followUp: session?.getFollowUpMessages().length ?? 0,
		};
	}

	totalQueuedMessageCount(): number {
		const { steering, followUp } = this.queuedMessageCounts();
		return steering + followUp;
	}

	updateQueuedMessageStatus(): void {
		if (this.totalQueuedMessageCount() === 0) this.host.setSessionStatus(this.host.runtime()?.session);
	}

	restoreQueuedMessagesToEditorForAbort(): number {
		const session = this.host.runtime()?.session;
		const sdkQueued = session?.clearQueue() ?? { steering: [], followUp: [] };
		const auto = this.autoUserMessages.splice(0);
		const deferred = this.deferredUserMessages.splice(0);
		if (deferred.length > 0) this.notifyDeferredUserMessagesChanged();
		const restoredTexts = [
			...sdkQueued.steering,
			...auto.map((message) => this.restorableSubmittedMessageText(message)),
			...deferred.map((message) => this.restorableSubmittedMessageText(message)),
			...sdkQueued.followUp,
		]
			.map((text) => text.trimEnd())
			.filter((text) => text.trim().length > 0);
		const images = [...auto, ...deferred].flatMap((message) => message.images);
		const restoredCount = sdkQueued.steering.length + sdkQueued.followUp.length + auto.length + deferred.length;

		if (restoredTexts.length > 0 || images.length > 0) {
			const currentText = this.host.inputText().trimEnd();
			const combinedText = [...restoredTexts, currentText]
				.filter((text) => text.trim().length > 0)
				.join("\n\n");

			this.host.setInput(combinedText);
			if (combinedText && images.length > 0) this.host.insertInput("\n");
			for (const image of images) this.host.attachImage(image.data, image.mimeType);
		}

		this.updateQueuedMessageStatus();
		return restoredCount;
	}

	async cancelQueuedMessage(entryId: string): Promise<void> {
		const entry = this.findQueuedEntry(entryId);
		if (!entry) throw new Error("Queued message is no longer available");

		await this.removeQueuedEntry(entry);
		this.updateQueuedMessageStatus();
		this.host.showToast("Queued message cancelled", "success");
	}

	async editQueuedMessage(entryId: string): Promise<void> {
		const entry = this.findQueuedEntry(entryId);
		if (!entry) throw new Error("Queued message is no longer available");

		const removed = await this.removeQueuedEntry(entry);
		this.host.resetRequestHistoryNavigation();
		if (typeof removed === "string") {
			this.host.clearInput();
			this.host.setInput(removed);
		} else {
			this.restoreSubmittedMessageToEditor(removed);
		}
		this.updateQueuedMessageStatus();
		this.host.showToast("Queued message moved to editor", "success");
	}

	async sendQueuedMessageImmediately(entryId: string): Promise<void> {
		const entry = this.findQueuedEntry(entryId);
		if (!entry) throw new Error("Queued message is no longer available");
		await this.sendQueuedEntryImmediately(entry);
	}

	private async sendQueuedEntryImmediately(entry: Extract<Entry, { kind: "queued" }>): Promise<void> {
		const session = this.host.requireRuntime().session;
		const shouldInterrupt = session.isStreaming || session.isCompacting;
		const taken = shouldInterrupt
			? this.takeQueuedEntryForInterruptedSend(entry, session)
			: { removed: await this.removeQueuedEntry(entry), sdkMessagesToRestore: undefined };

		this.updateQueuedMessageStatus();
		this.host.setStatus("sending queued message");
		this.host.render();

		this.immediateSendInProgress = true;
		try {
			if (shouldInterrupt) await this.interruptSessionForImmediateSend(session);
			if (taken.sdkMessagesToRestore) {
				await this.restoreSdkQueuedMessages(taken.sdkMessagesToRestore);
				taken.sdkMessagesToRestore = undefined;
			}

			const message = typeof taken.removed === "string"
				? this.createSubmittedUserMessage(taken.removed, taken.removed, [])
				: taken.removed;
			await this.sendUserMessageToSession(message, { streamingBehavior: "steer" }, session);
			this.host.setSessionStatus(this.host.runtime()?.session);
			this.host.showToast("Queued message sent", "success");
		} catch (error) {
			if (taken.sdkMessagesToRestore) {
				try { await this.restoreSdkQueuedMessages(taken.sdkMessagesToRestore); } catch { /* best-effort rollback */ }
			}
			await this.requeueRemovedEntry(entry, taken.removed);
			this.updateQueuedMessageStatus();
			throw error;
		} finally {
			this.immediateSendInProgress = false;
			if (this.totalQueuedMessageCount() > 0) this.updateQueuedMessageStatus();
		}
	}

	findQueuedEntry(entryId: string): Extract<Entry, { kind: "queued" }> | undefined {
		const entry = this.queuedEntries().find((candidate) => candidate.id === entryId)
			?? this.host.visibleEntries().find((candidate) => candidate.id === entryId);
		return entry?.kind === "queued" ? entry : undefined;
	}

	queuedEntries(): Extract<Entry, { kind: "queued" }>[] {
		return queuedMessageEntries(this.host.runtime()?.session, this.autoUserMessages, this.deferredUserMessages);
	}

	autoQueuedEntries(): Extract<Entry, { kind: "queued" }>[] {
		return autoQueuedMessageEntries(this.autoUserMessages);
	}

	deferredQueuedEntries(): Extract<Entry, { kind: "queued" }>[] {
		return deferredQueuedMessageEntries(this.deferredUserMessages);
	}

	private shouldQueueUserMessageAsSteering(session: AgentSession): boolean {
		return session.isCompacting || this.promptSubmissionsInFlight.has(session);
	}

	private async queueUserMessageAsSteering(message: SubmittedUserMessage): Promise<void> {
		this.autoUserMessages.push(message);
		this.notifyAutoUserMessagesChanged();
		this.updateQueuedMessageStatus();
		this.host.setSessionStatus(this.host.runtime()?.session);
		this.host.showToast("Message queued for the next agent turn", "info");
		this.host.render();
		void this.flushAutoUserMessages();
	}

	deferUserMessage(message: SubmittedUserMessage): void {
		this.deferredUserMessages.push(message);
		this.notifyDeferredUserMessagesChanged();
		this.updateQueuedMessageStatus();
		this.host.showToast("Message paused; send it from the queue menu or status button", "info");
		this.host.render();
	}

	private async rewriteSdkQueuedMessages<T>(update: (steering: string[], followUp: string[]) => T): Promise<T> {
		const session = this.host.requireRuntime().session;
		const originalSteering = [...session.getSteeringMessages()];
		const originalFollowUp = [...session.getFollowUpMessages()];
		const steering = [...originalSteering];
		const followUp = [...originalFollowUp];
		const result = update(steering, followUp);

		session.clearQueue();
		try {
			for (const text of steering) await session.steer(text);
			for (const text of followUp) await session.followUp(text);
		} catch (error) {
			session.clearQueue();
			for (const text of originalSteering) {
				try { await session.steer(text); } catch { /* best-effort rollback */ }
			}
			for (const text of originalFollowUp) {
				try { await session.followUp(text); } catch { /* best-effort rollback */ }
			}
			throw error;
		}

		return result;
	}

	private takeQueuedEntryForInterruptedSend(
		entry: Extract<Entry, { kind: "queued" }>,
		session: AgentSession,
	): { removed: string | SubmittedUserMessage; sdkMessagesToRestore: { steering: string[]; followUp: string[] } | undefined } {
		const sdkMessages = {
			steering: [...session.getSteeringMessages()],
			followUp: [...session.getFollowUpMessages()],
		};
		if (entry.queueSource === "auto" || entry.queueSource === "deferred") {
			const source = entry.queueSource === "auto" ? this.autoUserMessages : this.deferredUserMessages;
			const [message] = source.splice(entry.queueIndex, 1);
			if (!message) throw new Error("Queued message is no longer available");
			session.clearQueue();
			if (entry.queueSource === "deferred") this.notifyDeferredUserMessagesChanged();
			return { removed: message, sdkMessagesToRestore: sdkMessages };
		}

		const messages = entry.queueSource === "sdk-steering" ? sdkMessages.steering : sdkMessages.followUp;
		const [removed] = messages.splice(entry.queueIndex, 1);
		if (removed === undefined) throw new Error("Queued message is no longer available");
		session.clearQueue();
		return { removed, sdkMessagesToRestore: sdkMessages };
	}

	private async restoreSdkQueuedMessages(messages: { steering: string[]; followUp: string[] }): Promise<void> {
		const session = this.host.requireRuntime().session;
		for (const text of messages.steering) await session.steer(text);
		for (const text of messages.followUp) await session.followUp(text);
	}

	private async interruptSessionForImmediateSend(session: AgentSession): Promise<void> {
		if (session.isCompacting) {
			this.host.setStatus("aborting compaction");
			session.abortCompaction();
			this.host.render();
		}

		if (session.isStreaming) {
			this.host.setStatus("aborting current response");
			this.host.addSessionAbortedEntry();
			this.host.render();
			await session.abort();
		}

		if (session.isCompacting) await this.waitForCompactionToStop(session);
		this.host.setSessionStatus(this.host.runtime()?.session);
		this.host.setSessionActivity(this.sessionActivity(this.host.runtime()?.session));
	}

	private async waitForCompactionToStop(session: AgentSession): Promise<void> {
		const startedAt = Date.now();
		while (session.isCompacting && this.host.runtime()?.session === session) {
			if (Date.now() - startedAt > 5000) throw new Error("Timed out waiting for compaction to abort");
			await new Promise<void>((resolve) => {
				const timer = setTimeout(resolve, 25);
				timer.unref?.();
			});
		}
	}

	private sessionActivity(session: AgentSession | undefined): SessionActivity {
		return session?.isStreaming || session?.isCompacting ? "running" : "idle";
	}

	private async removeQueuedEntry(entry: Extract<Entry, { kind: "queued" }>): Promise<string | SubmittedUserMessage> {
		if (entry.queueSource === "auto" || entry.queueSource === "deferred") {
			const source = entry.queueSource === "auto" ? this.autoUserMessages : this.deferredUserMessages;
			const [message] = source.splice(entry.queueIndex, 1);
			if (!message) throw new Error("Queued message is no longer available");
			if (entry.queueSource === "deferred") this.notifyDeferredUserMessagesChanged();
			return message;
		}

		const removed = await this.rewriteSdkQueuedMessages((steering, followUp) => {
			const messages = entry.queueSource === "sdk-steering" ? steering : followUp;
			const [text] = messages.splice(entry.queueIndex, 1);
			return text;
		});
		if (removed === undefined) throw new Error("Queued message is no longer available");
		return removed;
	}

	private async requeueRemovedEntry(entry: Extract<Entry, { kind: "queued" }>, removed: string | SubmittedUserMessage): Promise<void> {
		if (entry.queueSource === "auto" || entry.queueSource === "deferred") {
			if (typeof removed === "string") return;
			const source = entry.queueSource === "auto" ? this.autoUserMessages : this.deferredUserMessages;
			source.splice(Math.min(entry.queueIndex, source.length), 0, removed);
			if (entry.queueSource === "deferred") this.notifyDeferredUserMessagesChanged();
			return;
		}

		if (typeof removed !== "string") return;
		await this.rewriteSdkQueuedMessages((steering, followUp) => {
			const messages = entry.queueSource === "sdk-steering" ? steering : followUp;
			messages.splice(Math.min(entry.queueIndex, messages.length), 0, removed);
		});
	}

	private restoreSubmittedMessageToEditor(message: SubmittedUserMessage): void {
		const text = this.restorableSubmittedMessageText(message);

		this.host.clearInput();
		if (text || message.images.length === 0) this.host.setInput(text || message.displayText);
		if (text && message.images.length > 0) this.host.insertInput("\n");
		for (const image of message.images) this.host.attachImage(image.data, image.mimeType);
	}

	private restorableSubmittedMessageText(message: SubmittedUserMessage): string {
		return message.images.length > 0
			? message.promptText.replace(/\[Image \d+(?:: [^\]]+)?\]\s*/g, "").trimEnd()
			: message.promptText.trimEnd();
	}

	private notifyDeferredUserMessagesChanged(): void {
		this.host.onDeferredUserMessagesChanged?.();
	}

	private notifyAutoUserMessagesChanged(): void {
		this.host.onDeferredUserMessagesChanged?.();
	}
}
