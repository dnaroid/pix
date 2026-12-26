/** Best-effort branch and changed-file snapshot for autocomplete prompts. */

import { execFile } from "node:child_process";

export interface AutocompleteGitState {
	readonly branch?: string;
	/** Leading changed paths; `changedCount` is the full total. */
	readonly changedFiles: readonly string[];
	readonly changedCount: number;
}

export type AutocompleteGitReader = (cwd: string) => Promise<AutocompleteGitState | undefined>;

const MAX_CHANGED_FILES = 12;
const MAX_CACHED_PROJECTS = 8;
const FRESH_MS = 5_000;
/** Suggestions never wait longer than this for git; a slower result serves the next request. */
const MAX_WAIT_MS = 150;
const PROCESS_TIMEOUT_MS = 5_000;

interface CacheEntry {
	value: AutocompleteGitState | undefined;
	readAt: number;
	pending: Promise<void> | undefined;
}

export function createAutocompleteGitReader(
	runStatus: (cwd: string) => Promise<string> = gitStatus,
	maxWaitMs = MAX_WAIT_MS,
): AutocompleteGitReader {
	const cache = new Map<string, CacheEntry>();
	return async (cwd) => {
		const entry: CacheEntry = cache.get(cwd) ?? { value: undefined, readAt: Number.NEGATIVE_INFINITY, pending: undefined };
		cache.delete(cwd);
		cache.set(cwd, entry);
		if (cache.size > MAX_CACHED_PROJECTS) cache.delete(cache.keys().next().value!);

		if (!entry.pending && Date.now() - entry.readAt > FRESH_MS) {
			entry.pending = runStatus(cwd)
				// Not a repository, no git, or a timeout: the prompt simply omits git state.
				.then(parseGitStatus, () => undefined)
				.then((value) => {
					entry.value = value;
					entry.readAt = Date.now();
					entry.pending = undefined;
				});
		}
		if (entry.pending) await waitAtMost(entry.pending, maxWaitMs);
		return entry.value;
	};
}

/** Parses `git status --porcelain=v1 --branch -z`. */
export function parseGitStatus(output: string): AutocompleteGitState {
	const records = output.split("\0");
	const changedFiles: string[] = [];
	let branch: string | undefined;
	let changedCount = 0;
	for (let index = 0; index < records.length; index++) {
		const record = records[index]!;
		if (record.startsWith("## ")) {
			const head = record.slice(3).replace(/^No commits yet on /u, "");
			if (!head.startsWith("HEAD (no branch)")) branch = head.split("...")[0]!.split(" ")[0];
			continue;
		}
		if (record.length < 4) continue;
		changedCount++;
		if (changedFiles.length < MAX_CHANGED_FILES) changedFiles.push(record.slice(3));
		// Renames and copies are followed by a separate record with the old path.
		if (/[RC]/u.test(record.slice(0, 2))) index++;
	}
	return { ...(branch ? { branch } : {}), changedFiles, changedCount };
}

function gitStatus(cwd: string): Promise<string> {
	return new Promise((resolve, reject) => {
		execFile("git", ["--no-optional-locks", "status", "--porcelain=v1", "--branch", "-z"], {
			cwd,
			timeout: PROCESS_TIMEOUT_MS,
			maxBuffer: 8 * 1024 * 1024,
			encoding: "utf8",
			windowsHide: true,
			env: { ...process.env, GIT_TERMINAL_PROMPT: "0" },
		}, (error, stdout) => {
			if (error) reject(error);
			else resolve(stdout);
		});
	});
}

async function waitAtMost(promise: Promise<void>, ms: number): Promise<void> {
	let timer: ReturnType<typeof setTimeout> | undefined;
	try {
		await Promise.race([promise, new Promise<void>((resolve) => { timer = setTimeout(resolve, ms); })]);
	} finally {
		clearTimeout(timer);
	}
}
