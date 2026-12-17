/**
 * Crash journal of a resource restore (`.git/pi-registry-restore.json` in the
 * library). It is written after the checkpoint commit and before `git restore`
 * touches the index/worktree, and removed once the restore is committed or
 * rolled back. Recovery runs under the library lock when the library is opened:
 * a restore whose commit landed is kept (the next sync pushes it); otherwise
 * the journaled paths go back to HEAD, the checkpoint. A half-applied restore
 * is therefore never committed by library sync as an ordinary edit.
 */
import { randomUUID } from "node:crypto";
import { promises as fs } from "node:fs";
import { join } from "node:path";
import { acpFileLogger } from "../../logging.js";
import type { RegistryExecutor } from "../context.js";
import { runGit } from "../git.js";

type RestoreJournal = { version: 1; base: string; paths: string[] };

const SHA = /^[0-9a-f]{40,64}$/;
const LIBRARY_PATH = /^(?!-)(?!.*(?:^|\/)\.\.?(?:\/|$))[\w.\-/]+$/;

export function restoreJournalPath(libraryDir: string): string {
	return join(libraryDir, ".git", "pi-registry-restore.json");
}

function warn(event: string, data: Record<string, unknown>): void {
	void acpFileLogger.log("warn", event, data).catch(() => undefined);
}

function isJournal(value: unknown): value is RestoreJournal {
	const journal = value as Partial<RestoreJournal> | null;
	return journal?.version === 1 && typeof journal.base === "string" && SHA.test(journal.base)
		&& Array.isArray(journal.paths) && journal.paths.length > 0
		&& journal.paths.every((path) => typeof path === "string" && LIBRARY_PATH.test(path));
}

async function readJournal(libraryDir: string): Promise<RestoreJournal | undefined> {
	let text: string;
	try { text = await fs.readFile(restoreJournalPath(libraryDir), "utf8"); }
	catch (error) {
		if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
		throw error;
	}
	let value: unknown;
	try { value = JSON.parse(text); } catch { value = undefined; }
	if (isJournal(value)) return value;
	// Written atomically by this module, so this is foreign damage: nothing safe to replay.
	warn("registry:restore-journal-invalid", { path: restoreJournalPath(libraryDir) });
	throw new Error("Invalid Registry restore journal; inspect the library before syncing.");
}

async function writeJournal(libraryDir: string, journal: RestoreJournal): Promise<void> {
	const file = restoreJournalPath(libraryDir);
	const temporary = `${file}.${randomUUID()}.tmp`;
	try {
		await fs.writeFile(temporary, `${JSON.stringify(journal)}\n`, { flag: "wx" });
		await fs.rename(temporary, file);
	} finally { await fs.rm(temporary, { force: true }); }
}

async function head(executor: RegistryExecutor, libraryDir: string): Promise<string> {
	return (await runGit(executor, libraryDir, ["rev-parse", "HEAD"])).stdout.trim();
}

/** Paths Git knows in HEAD or the index; `git restore` rejects any other pathspec. */
async function knownPaths(executor: RegistryExecutor, libraryDir: string, paths: readonly string[]): Promise<string[]> {
	const known: string[] = [];
	for (const path of paths) {
		const inHead = (await runGit(executor, libraryDir, ["ls-tree", "-r", "--name-only", "HEAD", "--", path])).stdout.trim();
		const inIndex = inHead || (await runGit(executor, libraryDir, ["ls-files", "--", path])).stdout.trim();
		if (inIndex) known.push(path);
	}
	return known;
}

/** Keep a committed restore, otherwise put its paths back to HEAD; then drop the journal. */
async function settle(executor: RegistryExecutor, libraryDir: string, journal: RestoreJournal): Promise<"committed" | "rolled-back"> {
	const committed = await head(executor, libraryDir) !== journal.base;
	if (!committed) {
		// A killed checkout can create files before Git publishes its new index.
		// They may also be user edits: never delete or auto-publish them.
		const others = await runGit(executor, libraryDir, ["ls-files", "--others", "--exclude-standard", "--", ...journal.paths]);
		if (others.stdout.trim()) throw new Error("Untracked files in interrupted Registry restore; move them aside before retrying.");
		const paths = await knownPaths(executor, libraryDir, journal.paths);
		if (paths.length) await runGit(executor, libraryDir, ["restore", "--source", "HEAD", "--staged", "--worktree", "--", ...paths]);
	}
	await fs.rm(restoreJournalPath(libraryDir), { force: true });
	return committed ? "committed" : "rolled-back";
}

/**
 * Run a restore of `paths` under the journal. Whatever `task` does, the library
 * leaves this call either with the restore committed or with the paths at HEAD.
 */
export async function withRestoreJournal<T>(
	executor: RegistryExecutor, libraryDir: string, paths: readonly string[], task: () => Promise<T>,
): Promise<T> {
	const journal: RestoreJournal = { version: 1, base: await head(executor, libraryDir), paths: [...paths] };
	await writeJournal(libraryDir, journal);
	let outcome: { value: T } | { error: unknown };
	try { outcome = { value: await task() }; } catch (error) { outcome = { error }; }
	try { await settle(executor, libraryDir, journal); }
	catch (error) {
		// The journal stays; the next library open settles it.
		if (!("error" in outcome)) throw error;
		warn("registry:restore-settle-failed", { error: error instanceof Error ? error.message : String(error) });
	}
	if ("error" in outcome) throw outcome.error;
	return outcome.value;
}

/** Settle a restore interrupted by a crash. Caller holds the library lock. */
export async function recoverInterruptedRestore(executor: RegistryExecutor, libraryDir: string): Promise<void> {
	const journal = await readJournal(libraryDir);
	if (!journal) return;
	// A commit killed mid-write leaves the index lock behind. The journal shows
	// the crashed restore owned it, and the library lock excludes our own writers.
	await fs.rm(join(libraryDir, ".git", "index.lock"), { force: true });
	const outcome = await settle(executor, libraryDir, journal);
	warn("registry:restore-recovered", { outcome, paths: journal.paths });
}
