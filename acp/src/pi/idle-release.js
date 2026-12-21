// Installed last, outside every Pix prompt interceptor. SDK 1.10 private
// fields are intentional: unknown state must veto retirement, not imply idle.
export function installIdleRelease(Session, pauseState, btwBusy, report) {
	const prototype = Session.prototype;
	const methods = ["prompt", "sendCustomMessage", "sendUserMessage", "steer", "followUp",
		"_startRun", "executeBash", "compact", "navigateTree", "reload"];
	if (methods.some(name => typeof prototype[name] !== "function")) return false;
	const states = new WeakMap();
	function state(session) {
		let value = states.get(session);
		if (!value) {
			value = { pending: 0, retired: false };
			states.set(session, value);
		}
		return value;
	}
	function track(owner, fn, receiver, args) {
		if (owner.retired) return Promise.reject(new Error("Session released"));
		owner.pending++;
		try { return Promise.resolve(fn.apply(receiver, args)).finally(() => owner.pending--); }
		catch (error) { owner.pending--; throw error; }
	}
	const bind = prototype.bindExtensions;
	prototype.bindExtensions = function (options) {
		const owner = state(this);
		owner.shutdown = undefined;
		const ui = options?.uiContext;
		const dialogs = ["select", "confirm", "input", "editor"];
		if (typeof options?.shutdownHandler === "function" && dialogs.every(name => typeof ui?.[name] === "function")) {
			owner.shutdown = options.shutdownHandler;
			const wrapped = { ...ui };
			for (const name of dialogs) wrapped[name] = (...args) => track(owner, ui[name], ui, args);
			options = { ...options, uiContext: wrapped };
		}
		return track(owner, bind, this, [options]);
	};
	for (const name of methods) {
		const original = prototype[name];
		prototype[name] = function (...args) {
			const owner = state(this);
			const [text, options] = args;
			// A user's prompt (including pasted control text) never sets this
			// RPC-only envelope. Do not forward a refused command to the model.
			if (name !== "prompt" || text !== "\0pix:release-idle" || options?.source !== "rpc"
				|| !options.streamingBehavior?.pixRelease) return track(owner, original, this, args);
			try {
				const manager = this.sessionManager;
				const expected = options.streamingBehavior.pixRelease;
				if (owner.shutdown && !owner.retired && !owner.pending && manager.flushed === true
					&& manager.getSessionFile() === expected.path && manager.getSessionId() === expected.id
					&& this.isIdle === true && this.agent.state.isStreaming === false && this.isRetrying === false
					&& this.isBashRunning === false && this.hasPendingBashMessages === false
					&& this.pendingMessageCount === 0 && this.agent.hasQueuedMessages() === false
					&& this._promptPreflightCount === 0 && this._isEmittingAgentSettled === false
					&& this._deferredSettledActions?.length === 0 && this._pendingCustomMessages?.length === 0
					&& this._pendingNextTurnMessages?.length === 0 && pauseState(this) === "idle" && !btwBusy(this)
					&& manager[Symbol.for("pix.subagents.session-live")]?.() === false
					&& manager[Symbol.for("pix.shell.busy")]?.() === false
					&& manager[Symbol.for("pix.quota.busy")]?.() === false
					&& manager[Symbol.for("pix.observer.busy")]?.() === false) {
					// No await between the last check and sealing admission. Let
					// rpc-mode drain active commands and dispose extensions itself.
					owner.retired = true;
					owner.shutdown();
					options.preflightResult("handled");
					return Promise.resolve();
				}
			} catch (error) { report(error); }
			return Promise.reject(new Error("Session not releasable"));
		};
	}
	return true;
}
