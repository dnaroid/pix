import { promises as fs } from "node:fs";
import { join } from "node:path";
import type { RegistryExecutor } from "../context.js";
import { runGit } from "../git.js";

type Entry = { readonly commit: string; readonly seq: number };
type RevisionIndex = { readonly head: string; readonly seq: number; readonly entries: ReadonlyMap<string, Entry> };

const indexes = new Map<string, RevisionIndex>();
const building = new Map<string, Promise<RevisionIndex>>();

function parseLog(stdout: string): Array<{ commit: string; files: string[] }> {
	return stdout.split("\x01").filter(Boolean).map((chunk) => {
		// `-z` output varies: the hash is followed by "\n" or "\0" (file-less commits).
		const commit = chunk.slice(0, 40);
		const files = chunk.slice(40).split("\0").map((file) => file.replace(/^\n+/, "")).filter(Boolean);
		return { commit, files };
	});
}

const COMMIT = /^[0-9a-f]{40}$/;
const SAFE_REF = /^refs\/[A-Za-z0-9._/-]+$/;

/** HEAD is resolved from the ref files: a Git process per lookup would undo the index's gain. */
async function headCommit(executor: RegistryExecutor, dir: string): Promise<string | undefined> {
	const gitDir = join(dir, ".git");
	try {
		const head = (await fs.readFile(join(gitDir, "HEAD"), "utf8")).trim();
		if (COMMIT.test(head)) return head;
		const ref = head.startsWith("ref: ") ? head.slice(5).trim() : "";
		if (SAFE_REF.test(ref) && !ref.includes("..")) {
			const loose = await fs.readFile(join(gitDir, ...ref.split("/")), "utf8").catch(() => undefined);
			if (loose !== undefined) return COMMIT.test(loose.trim()) ? loose.trim() : undefined;
			const packed = await fs.readFile(join(gitDir, "packed-refs"), "utf8").catch(() => "");
			const line = packed.split("\n").find((entry) => entry.endsWith(` ${ref}`));
			return line && COMMIT.test(line.slice(0, 40)) ? line.slice(0, 40) : undefined;
		}
	} catch { /* Fall back to Git below. */ }
	const result = await runGit(executor, dir, ["rev-parse", "--verify", "--quiet", "HEAD^{commit}"], { allowFailure: true });
	return result.code === 0 ? result.stdout.trim() || undefined : undefined;
}

/**
 * Newest commit per path and per ancestor directory, built from one history
 * walk and then extended incrementally from the previous HEAD. Replaces a
 * `git log -1 -- path` process per resource, which dominated snapshot time.
 */
async function buildIndex(executor: RegistryExecutor, dir: string, head: string): Promise<RevisionIndex> {
	const previous = indexes.get(dir);
	const incremental = previous
		&& (await runGit(executor, dir, ["merge-base", "--is-ancestor", previous.head, head], { allowFailure: true })).code === 0;
	const range = incremental ? `${previous.head}..${head}` : head;
	const commits = parseLog((await runGit(executor, dir, ["log", "--format=%x01%H", "--name-only", "--no-renames", "-z", range])).stdout);
	const base = incremental ? previous.seq : 0;
	const entries = new Map(incremental ? previous.entries : []);
	const fresh = new Set<string>();
	let seq = base + commits.length;
	for (const { commit, files } of commits) {
		for (const file of files) {
			for (let path = file; path; path = path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : "") {
				if (fresh.has(path)) break; // Its ancestors were set by a newer commit too.
				fresh.add(path);
				entries.set(path, { commit, seq });
			}
		}
		seq -= 1;
	}
	const index = { head, seq: base + commits.length, entries };
	indexes.set(dir, index);
	return index;
}

/** Newest library commit touching any of `paths` (files or directories), like `git log -1 -- paths`. */
export async function libraryRevision(executor: RegistryExecutor, dir: string, paths: readonly string[]): Promise<string | undefined> {
	const head = await headCommit(executor, dir);
	if (!head) return undefined;
	let index = indexes.get(dir);
	if (index?.head !== head) {
		const key = `${dir}\0${head}`;
		let pending = building.get(key);
		if (!pending) {
			pending = buildIndex(executor, dir, head).finally(() => building.delete(key));
			building.set(key, pending);
		}
		index = await pending;
	}
	let newest: Entry | undefined;
	for (const path of paths) {
		const entry = index.entries.get(path.replace(/\/+$/, ""));
		if (entry && (!newest || entry.seq > newest.seq)) newest = entry;
	}
	return newest?.commit;
}
