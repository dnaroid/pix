import { type FSWatcher, watch } from "node:fs";
import { acpFileLogger } from "../../logging.js";
import type { RegistryExecutor } from "../context.js";
import { assertSafeCommit } from "./safety.js";
import { ProtectedFileError } from "../protected-files.js";
import { runGit } from "../git.js";
import { canonicalLibraryPath, PROJECT_PLANS_DIR, PROJECT_TASK_ATTACHMENTS_DIR, PROJECT_TASKS_FILE, PROJECT_WORKSPACE_FILE, REGISTRY_PROJECTS_DIR, type RegistryRuntime } from "../model.js";
import { registryLibraryDir } from "./location.js";
import { withRegistryLibrary } from "./lock.js";
import { dirtyLibraryPaths, libraryBinding, type LibrarySyncState, openRegistryLibrary } from "./open.js";

export type LibrarySyncOptions = {
	/** Quiet period after the last change before a sync pass starts. */
	readonly debounceMs?: number;
	/** First retry delay after an offline/failed backup; doubles up to `retryMaxMs`. */
	readonly retryMinMs?: number;
	readonly retryMaxMs?: number;
	/** Watch the library working tree for direct edits (default true). */
	readonly watch?: boolean;
};

/** Only these Git commands may be killed on teardown; local index/commit steps finish. */
const ABORTABLE = new Set(["fetch", "push", "clone"]);
const PROJECT_STATE = new Set([PROJECT_TASKS_FILE, PROJECT_TASK_ATTACHMENTS_DIR, PROJECT_PLANS_DIR, PROJECT_WORKSPACE_FILE]);

function warn(event: string, data: Record<string, unknown>): void {
	void acpFileLogger.log("warn", event, data).catch(() => undefined);
}

function message(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}

/** Project state (tasks/plans/workspace) is committed per project, separately from resources. */
function commitGroup(path: string): string {
	const [top, key, artifact] = path.split("/");
	return top === REGISTRY_PROJECTS_DIR && key && artifact && PROJECT_STATE.has(artifact) ? `${top}/${key}` : "";
}

function commitSubject(group: string, staged: readonly string[]): string {
	if (group) return `Sync project state ${group.slice(REGISTRY_PROJECTS_DIR.length + 1)}`;
	return staged.length === 1 ? `Edit ${staged[0]}` : `Edit ${staged.length} library files`;
}

/**
 * The durable library writer for direct edits of the library working tree.
 *
 * A pass runs under the cross-process library lock against the remote/branch
 * the library is bound to: it stages the dirty canonical paths, commits exactly
 * that staged snapshot, then fetches (fast-forward only) and pushes. Changes
 * arriving during a pass (watcher events, `request()` calls or files edited
 * after staging) trigger one more debounced pass. Offline or failed backups
 * retry with exponential backoff; a diverged library stops until the divergence
 * is resolved. UI request cancellation never reaches this writer: only
 * `dispose()` stops it. Teardown waits for the running pass, killing network
 * Git commands but letting local index/commit steps finish before the lock is
 * released.
 */
export class LibrarySync {
	private readonly shutdown = new AbortController();
	private readonly executor: RegistryExecutor;
	private readonly debounceMs: number;
	private readonly retryMinMs: number;
	private readonly retryMaxMs: number;
	private readonly watchEnabled: boolean;
	private debounce: NodeJS.Timeout | undefined;
	private retry: NodeJS.Timeout | undefined;
	private retryDelay = 0;
	private running: Promise<void> | undefined;
	private rerun = false;
	private started = false;
	private disposed = false;
	onChange?: (generation: number, skills: boolean) => void;
	private generation = 0;
	private changedSkills = false;
	private changeTimer?: ReturnType<typeof setTimeout>;

	private watcher: FSWatcher | undefined;
	private watchedDir: string | undefined;
	private lastState: LibrarySyncState | undefined;

	constructor(executor: RegistryExecutor, options: LibrarySyncOptions = {}) {
		this.debounceMs = options.debounceMs ?? 1_000;
		this.retryMinMs = options.retryMinMs ?? 30_000;
		this.retryMaxMs = options.retryMaxMs ?? 10 * 60_000;
		this.watchEnabled = options.watch ?? true;
		const signal = this.shutdown.signal;
		this.executor = {
			exec(command, args, execOptions) {
				return executor.exec(command, args, ABORTABLE.has(args[0] ?? "") ? { ...execOptions, signal } : execOptions);
			},
		};
	}

	/** Position after the last pass; undefined before the first one. */
	get state(): LibrarySyncState | undefined { return this.lastState; }

	/** True while an offline/failed backup waits for its backoff retry. */
	get retryPending(): boolean { return this.retry !== undefined; }

	/** True once the library directory is watched; later edits start a pass. */
	get watching(): boolean { return this.watchedDir !== undefined; }

	/**
	 * Recover edits/commits left by a previous process, then follow changes.
	 * Idempotent; until the library exists and is watched, each call re-arms a pass.
	 */
	start(): void {
		if (this.disposed || (this.started && (this.watchedDir || !this.watchEnabled))) return;
		this.started = true;
		if (!this.running && !this.debounce) this.request(0);
	}

	/** Schedule a debounced pass; during a pass, schedule one more after it. */
	request(delay = this.debounceMs): void {
		if (this.disposed) return;
		if (this.running) { this.rerun = true; return; }
		clearTimeout(this.debounce);
		this.debounce = setTimeout(() => { this.debounce = undefined; void this.kick(); }, delay);
		this.debounce.unref();
	}

	/** Run now and until no follow-up pass is pending. */
	async flush(): Promise<void> {
		this.rerun = true;
		while (!this.disposed && (this.rerun || this.debounce)) {
			clearTimeout(this.debounce);
			this.debounce = undefined;
			this.rerun = false;
			await this.kick();
		}
	}

	async dispose(): Promise<void> {
		this.disposed = true;
		clearTimeout(this.changeTimer);
		delete this.onChange;
		clearTimeout(this.debounce);
		clearTimeout(this.retry);
		this.debounce = this.retry = undefined;
		this.watcher?.close();
		this.watcher = undefined;
		this.shutdown.abort(new Error("Registry library sync is shutting down."));
		await this.running;
	}

	private kick(): Promise<void> {
		if (this.running) { this.rerun = true; return this.running; }
		const running = this.pass().finally(() => {
			this.running = undefined;
			if (this.rerun && !this.disposed) { this.rerun = false; this.request(); }
		});
		this.running = running;
		return running;
	}

	private async pass(): Promise<void> {
		if (this.disposed) return;
		clearTimeout(this.retry);
		this.retry = undefined;
		let retry = false;
		try {
			// The binding is read under the lock: a concurrent rebind may retire the library.
			retry = await withRegistryLibrary(async () => {
				const binding = await libraryBinding(this.executor, registryLibraryDir());
				return binding ? this.syncLocked({ ...binding, libraryDir: registryLibraryDir() }) : false;
			}, this.shutdown.signal);
		} catch (error) {
			if (this.disposed) return;
			retry = !(error instanceof ProtectedFileError);
			warn("registry:library-sync-failed", { error: message(error) });
		}
		this.ensureWatcher();
		this.scheduleRetry(retry);
	}

	/** One locked pass; returns true when the backup must be retried later. */
	private async syncLocked(runtime: RegistryRuntime): Promise<boolean> {
		let state = await openRegistryLibrary(this.executor, runtime);
		this.lastState = state;
		if (state.diverged) return false; // Stopped until the divergence is resolved explicitly.
		const committed = await this.commitEdits(runtime.libraryDir);
		if (!committed && state.ahead === 0) return false;
		this.shutdown.signal.throwIfAborted();
		state = await openRegistryLibrary(this.executor, runtime, { fetch: true });
		this.lastState = state;
		// Files edited after staging (or during the push) stay dirty and get their own commit.
		if (committed && (await dirtyLibraryPaths(this.executor, runtime.libraryDir)).length > 0) this.rerun = true;
		return !state.diverged && (state.offline || state.ahead > 0);
	}

	/** Each commit contains exactly what was staged for it, not later edits of the same files. */
	private async commitEdits(dir: string): Promise<boolean> {
		// Start from HEAD so nothing staged by an interrupted operation slips in.
		await runGit(this.executor, dir, ["reset", "-q"], { allowFailure: true });
		const groups = new Map<string, string[]>();
		for (const path of await dirtyLibraryPaths(this.executor, dir)) {
			const group = commitGroup(path);
			groups.set(group, [...groups.get(group) ?? [], path]);
		}
		let committed = false;
		for (const [group, paths] of groups) {
			await runGit(this.executor, dir, ["add", "-A", "--", ...paths]);
			const staged = (await runGit(this.executor, dir, ["diff", "--cached", "--name-only", "-z"])).stdout.split("\0").filter(Boolean);
			if (staged.length === 0) continue;
			await assertSafeCommit(this.executor, dir);
			await runGit(this.executor, dir, ["commit", "-q", "-m", commitSubject(group, staged)]);
			committed = true;
		}
		return committed;
	}

	private scheduleRetry(needed: boolean): void {
		if (!needed || this.disposed) { this.retryDelay = 0; return; }
		this.retryDelay = this.retryDelay ? Math.min(this.retryDelay * 2, this.retryMaxMs) : this.retryMinMs;
		this.retry = setTimeout(() => { this.retry = undefined; void this.kick(); }, this.retryDelay);
		this.retry.unref();
	}

	private ensureWatcher(): void {
		const dir = registryLibraryDir();
		if (!this.watchEnabled || this.disposed || this.watchedDir === dir || !this.lastState) return;
		this.watcher?.close();
		this.watcher = undefined;
		this.watchedDir = undefined;
		try {
			const watcher = watch(dir, { recursive: true }, (_event, filename) => {
				// `.git` internals and generated scratch never start a pass.
				if (!filename || canonicalLibraryPath(String(filename))) {
					this.request();
					if (this.disposed || !this.onChange) return;
					// Windows reports backslash-separated names.
					this.changedSkills ||= /^(?:projects[\\/][^\\/]+[\\/])?skills(?:[\\/]|$)/.test(String(filename));
					if (!this.changeTimer) this.changeTimer = setTimeout(() => {
						delete this.changeTimer;
						this.onChange?.(++this.generation, this.changedSkills);
						this.changedSkills = false;
					}, 600);
				}
			});
			watcher.on("error", (error) => {
				warn("registry:library-watch-failed", { error: message(error) });
				watcher.close();
				if (this.watcher === watcher) { this.watcher = undefined; this.watchedDir = undefined; }
			});
			watcher.unref();
			this.watcher = watcher;
			this.watchedDir = dir;
		} catch (error) {
			warn("registry:library-watch-failed", { error: message(error) });
		}
	}
}
