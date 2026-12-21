import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { isQuotaCandidate, isQuotaExhaustion, parseQuotaWait, parseWaitDuration, parseWaitDeadline, quotaFromError, QuotaWaitController, type QuotaCheck, type QuotaWaitState } from "../../app/session/quota-wait.js";
import { checkQuota } from "./usage.js";
import { QuotaWaitPopup } from "./popup.js";
import { requestQuotaWaitControl } from "../../app/session/quota-wait-control.js";
import { claudeCodeErrorRateLimit } from "../../app/model/claude-code-error-rate-limit.js";
import { CLAUDE_CODE_RATE_LIMIT_EVENT } from "../../app/model/claude-code-rate-limits.js";

const ENTRY = "pix-quota-wait";
const CHANNEL = "pix:quota-wait";

export default function quotaWait(pi: ExtensionAPI, query = checkQuota): void {
	let controller: QuotaWaitController | undefined;
	let context: ExtensionContext | undefined;
	let timer: ReturnType<typeof setInterval> | undefined;
	let epoch = 0;
	let intent = 0;
	let pending: { reason: string; check: QuotaCheck } | undefined;
	let lastPersisted = "";
	let evidenceSince = 0;
	let sessionId: string | undefined;
	const popup = new QuotaWaitPopup();
	const publish = (state: QuotaWaitState | undefined): void => {
		const ctx = context;
		if (!ctx) return;
		const data = { state: state ?? null };
		// Persist transitions, not the one-second countdown repaint.
		const serialized = JSON.stringify(data);
		if (serialized !== lastPersisted) { pi.appendEntry(ENTRY, data); lastPersisted = serialized; }
		pi.events.emit(CHANNEL, { sessionId: ctx.sessionManager.getSessionId(), ...data });
		if (ctx.mode === "rpc") ctx.ui.setWidget("pix.session-state", ["quota-wait", serialized]);
		popup.update(ctx, state);
	};
	const action = (value: string): void => {
		if (value === "retry") void controller?.check(true);
		if (value === "cancel") { intent++; controller?.cancel(); }
	};
	const show = (): void => {
		if (context && controller?.state) void popup.show(context, controller.state, action).catch(() => {});
	};
	const teardown = (): void => {
		epoch++;
		if (timer) clearInterval(timer);
		timer = undefined;
		controller?.dispose();
		controller = undefined;
		if (context) popup.update(context, undefined);
		popup.close();
		pending = undefined;
		context = undefined;
		sessionId = undefined;
	};
	pi.on("session_start", (_event, ctx) => {
		teardown();
		context = ctx;
		sessionId = ctx.sessionManager.getSessionId();
		if (ctx.mode === "rpc") {
			const generation = epoch;
			(ctx.sessionManager as unknown as Record<symbol, unknown>)[Symbol.for("pix.quota.busy")] =
				() => generation !== epoch || !!pending || !!controller?.state;
		}
		evidenceSince = Date.now();
		lastPersisted = "";
		const owner = epoch;
		controller = new QuotaWaitController({
			now: Date.now,
			check: () => query(context?.model, context?.thinkingLevel),
			canResume: () => epoch === owner && !!context?.isIdle() && !!context.model
				&& `${context.model.provider}/${context.model.id}` === controller?.state?.modelKey,
			resume: async () => {
				const state = controller?.state;
				const handled = await requestQuotaWaitControl(pi, "continue", () => epoch === owner && controller?.state === state);
				if (!handled && epoch === owner && controller?.state === state) pi.sendMessage({ customType: "pix-quota-resume", content: "Continue the previous task from where you stopped.", display: false }, { triggerTurn: true });
			},
			changed: publish,
		});
		// The active branch, not all JSONL entries (which can include abandoned forks).
		const entry = [...ctx.sessionManager.getBranch()].reverse().find((entry) => entry.type === "custom" && entry.customType === ENTRY);
		const saved = entry?.type === "custom" ? parseQuotaWait((entry.data as { state?: unknown } | undefined)?.state) : undefined;
		if (saved && ctx.model && saved.modelKey === `${ctx.model.provider}/${ctx.model.id}`) {
			controller.restore(saved);
			show();
		} else publish(undefined);
		timer = setInterval(() => {
			controller?.tick();
			if (context) popup.update(context, controller?.state);
		}, 1000);
		timer.unref?.();
	});
	pi.on("session_shutdown", teardown);
	pi.on("model_select", (_event, ctx) => { intent++; evidenceSince = Date.now(); context = ctx; pending = undefined; controller?.clear(); });
	pi.on("input", (_event, ctx) => {
		intent++;
		evidenceSince = Date.now();
		context = ctx;
		// A new explicit user task supersedes the failed task, but our hidden resume does not use input.
		if (controller?.state) controller.clear();
	});
	pi.on("agent_start", () => {
		// A direct Continue/new prompt supersedes the scheduled action.
		if (controller?.state && controller.state.phase !== "resuming") { intent++; controller.clear(); }
	});
	pi.on("message_end", (event, ctx) => {
		const message = event.message;
		if (sessionId && context && ctx.sessionManager.getSessionId() === sessionId
			&& message.role === "assistant" && message.timestamp >= evidenceSince
			&& ctx.model && message.provider === ctx.model.provider && message.model === ctx.model.id) {
			const sample = claudeCodeErrorRateLimit(message, sessionId);
			if (sample) {
				try { pi.events.emit(CLAUDE_CODE_RATE_LIMIT_EVENT, sample); } catch { /* Advisory telemetry. */ }
				if (ctx.mode === "rpc") {
					try { ctx.ui.setWidget("pix.session-state", [CLAUDE_CODE_RATE_LIMIT_EVENT, JSON.stringify(sample)]); } catch { /* Optional host. */ }
				}
			}
		}
		if (controller?.state?.phase === "resuming" && event.message.role === "assistant"
			&& event.message.stopReason !== "error" && event.message.stopReason !== "aborted") controller.clear();
	});
	pi.on("agent_end", async (event, ctx) => {
		context = ctx;
		const owner = epoch;
		const requestedIntent = intent;
		if (ctx.signal?.aborted) { controller?.clear(); return; }
		const last = [...event.messages].reverse().find((message) => message.role === "assistant");
		if (!last || last.role !== "assistant" || last.stopReason !== "error" || !last.errorMessage) {
			if (controller?.state?.phase === "resuming") controller.clear();
			return;
		}
		const explicit = isQuotaExhaustion(last.errorMessage);
		if (!isQuotaCandidate(last.errorMessage)) {
			if (controller?.state?.phase === "resuming") controller.clear();
			return;
		}
		const signal = ctx.signal;
		if (signal?.aborted) return;
		const check = await query(ctx.model, ctx.thinkingLevel).catch((): QuotaCheck => ({ kind: "failed" }));
		if (owner !== epoch || requestedIntent !== intent) return;
		if (signal?.aborted) { controller?.clear(); return; }
		if (!explicit && check.kind !== "exhausted") {
			if (controller?.state?.phase === "resuming") controller.clear();
			return;
		}
		pending = { reason: last.errorMessage, check: check.kind === "exhausted" ? check : quotaFromError(last.errorMessage, Date.now()) };
		// This is after the tool batch; prevent the SDK's short transient retry loop.
		ctx.abort();
		if (ctx.model) controller?.wait(`${ctx.model.provider}/${ctx.model.id}`, pending.reason, pending.check);
	});
	pi.on("agent_settled", (_event, ctx) => {
		context = ctx;
		if (pending) { pending = undefined; show(); }
	});
	const command: Parameters<ExtensionAPI["registerCommand"]>[1] = {
		description: "Schedule continuation: /wait 1h20m, /wait until <ISO time>, /wait usage-reset; /wait shows timer",
		handler: async (args, ctx) => {
			context = ctx;
			const command = args.trim();
			if (command === "state") publish(controller?.state);
			else if (command === "retry" || command === "cancel") action(command);
			else if (!command || command === "show") {
				if (controller?.state) { publish(controller.state); show(); }
				else ctx.ui.notify("No active timer. Use /wait usage-reset or /wait 1h20m", "info");
			} else {
				const delay = parseWaitDuration(command);
				const deadline = parseWaitDeadline(command, Date.now());
				if (command !== "usage-reset" && delay === undefined && deadline === undefined) { ctx.ui.notify("Use /wait usage-reset, /wait 1h20m, or /wait until <future ISO time with timezone> (up to 32d)", "error"); return; }
				if (!ctx.model) { ctx.ui.notify("Select a model before scheduling continuation", "error"); return; }
				const owner = epoch;
				const requestedIntent = ++intent;
				try { await requestQuotaWaitControl(pi, "pause"); }
				catch (error) { ctx.ui.notify(error instanceof Error ? error.message : String(error), "error"); return; }
				if (owner !== epoch || requestedIntent !== intent) return;
				if (deadline !== undefined) controller?.schedule(`${ctx.model.provider}/${ctx.model.id}`, deadline);
				else controller?.manual(`${ctx.model.provider}/${ctx.model.id}`, delay);
				show();
			}
		},
	};
	pi.registerCommand("wait", command);
	pi.registerCommand("quota-wait", command);
}
