import { Confirmation, type RegistryContext } from "./context.js";
import { withRegistryLibrary } from "./library/lock.js";

const stale = "Registry changed during confirmation. Review the action again.";

async function ask(ctx: RegistryContext, prompt: Confirmation, signal: AbortSignal): Promise<boolean> {
	signal.throwIfAborted();
	let abort!: () => void;
	const cancelled = new Promise<never>((_, reject) => {
		abort = () => reject(signal.reason);
		signal.addEventListener("abort", abort, { once: true });
	});
	try {
		return await Promise.race([ctx.ui.confirm(prompt.title, prompt.message, signal), cancelled]);
	} finally { signal.removeEventListener("abort", abort); }
}

/** Run once unless preflight requests a dialog. Unwind all locks and staging
 * before asking, then rebuild the plan under lock. An answer is single-use;
 * conditional prompts must call beforeWrite even if the conflict disappears. */
export async function withRegistryReview<T>(ctx: RegistryContext, signal: AbortSignal, run: (locked: RegistryContext) => Promise<T>): Promise<T> {
	const attempt = (answer?: { prompt: Confirmation; accepted: boolean }) => withRegistryLibrary(() => {
		let consumed = false;
		return run({ ...ctx, review: {
			decide(next) {
				if (!answer) throw next;
				const { prompt } = answer;
				if (consumed || next.title !== prompt.title || next.message !== prompt.message || next.evidence !== prompt.evidence) throw new Error(stale);
				consumed = true;
				return answer.accepted;
			},
			beforeWrite() {
				if (answer && !consumed) throw new Error(stale);
			},
		} });
	}, signal);
	try { return await attempt(); }
	catch (prompt) {
		if (!(prompt instanceof Confirmation)) throw prompt;
		return attempt({ prompt, accepted: await ask(ctx, prompt, signal) });
	}
}
