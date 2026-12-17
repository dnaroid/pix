import { promises as fs } from "node:fs";
import { dirname } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { lock } from "proper-lockfile";
import { REGISTRY_LOCK_RETRIES, REGISTRY_LOCK_RETRY_MS, REGISTRY_LOCK_STALE_MS, REGISTRY_LOCK_UPDATE_MS } from "../lock-timing.js";
import { registryLibraryDir } from "./location.js";

const queues = new Map<string, Promise<void>>();

async function waitForTurn(previous: Promise<void>, signal?: AbortSignal): Promise<void> {
	if (!signal) return previous;
	signal.throwIfAborted();
	let abort!: () => void;
	try {
		await Promise.race([previous, new Promise<never>((_, reject) => {
			abort = () => reject(signal.reason);
			signal.addEventListener("abort", abort, { once: true });
		})]);
	} finally { signal.removeEventListener("abort", abort); }
}

/**
 * The library writer lock (level 1): owns the library working tree through the
 * entire operation, including reads. A project manifest lock (level 2) may be
 * taken inside it, never the reverse.
 * An aborted signal stops waiting for the lock and is checked again once it is
 * held, so shutdown never starts new work under the lock.
 */
export function withRegistryLibrary<T>(task: () => Promise<T>, signal?: AbortSignal): Promise<T> {
	return withPathLock(registryLibraryDir(), task, signal);
}

/**
 * Exclusive section keyed by `key` across this process (queue) and other
 * processes (`<key>.lock` via proper-lockfile). The key path itself need not exist.
 */
export async function withPathLock<T>(key: string, task: () => Promise<T>, signal?: AbortSignal): Promise<T> {
	const previous = queues.get(key) ?? Promise.resolve();
	let releaseTurn!: () => void;
	const turn = new Promise<void>((resolve) => { releaseTurn = resolve; });
	const tail = previous.then(() => turn);
	queues.set(key, tail);
	try {
		await waitForTurn(previous, signal);
		signal?.throwIfAborted();
		await fs.mkdir(dirname(key), { recursive: true });
		const releaseLock = await acquireRegistryLock(key, signal);
		try {
			signal?.throwIfAborted();
			return await task();
		} finally { await releaseLock(); }
	} finally {
		releaseTurn();
		// A cancelled slot still links followers to its predecessor.
		void tail.then(() => { if (queues.get(key) === tail) queues.delete(key); });
	}
}

/**
 * The sibling lock (e.g. `~/.pi/registry.lock`) survives retiring the library on a
 * remote change. No target is required before the first clone. Heartbeats recover a crashed
 * owner after the stale window; a compromised lock uses the library's
 * fail-stop default rather than allowing unlocked Git mutations to continue.
 * Retries are driven here (not by proper-lockfile) so shutdown can abort them.
 */
async function acquireRegistryLock(key: string, signal: AbortSignal | undefined): Promise<() => Promise<void>> {
	for (let attempt = 0; ; attempt += 1) {
		try {
			return await lock(key, { realpath: false, stale: REGISTRY_LOCK_STALE_MS, update: REGISTRY_LOCK_UPDATE_MS });
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code !== "ELOCKED" || attempt >= REGISTRY_LOCK_RETRIES) throw error;
		}
		try { await delay(REGISTRY_LOCK_RETRY_MS, undefined, signal ? { signal } : undefined); }
		catch (error) { throw signal?.aborted ? signal.reason : error; }
	}
}
