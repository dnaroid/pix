/** Cancellation and failure helpers shared by the autocomplete modules. */

/** Runs `task` with its own deadline; parent cancellation aborts it too. */
export async function withDeadline<T>(
	parent: AbortSignal,
	timeoutMs: number,
	task: (signal: AbortSignal) => Promise<T>,
): Promise<T> {
	const controller = new AbortController();
	const abort = (): void => controller.abort(parent.reason);
	if (parent.aborted) abort();
	else parent.addEventListener("abort", abort, { once: true });
	const timer = setTimeout(() => controller.abort(new Error(`timed out after ${timeoutMs} ms`)), timeoutMs);
	try {
		controller.signal.throwIfAborted();
		// Raced: a provider or RPC call that ignores its signal must not hold the request.
		return await raceWithSignal(task(controller.signal), controller.signal);
	} finally {
		clearTimeout(timer);
		parent.removeEventListener("abort", abort);
	}
}

export function raceWithSignal<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
	return new Promise<T>((resolve, reject) => {
		const abort = (): void => reject(signal.reason);
		if (signal.aborted) abort();
		else signal.addEventListener("abort", abort, { once: true });
		void promise.then(resolve, reject).finally(() => signal.removeEventListener("abort", abort));
	});
}

/** One log line: stacks of expected timeouts and provider errors are noise. */
export function failureMessage(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}
