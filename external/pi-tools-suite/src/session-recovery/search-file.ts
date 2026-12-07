import { constants } from "node:fs";
import { lstat, open, type FileHandle } from "node:fs/promises";

type RecordObject = Record<string, unknown>;
type SectionEntry = { line: number; id: string; type: string; parentId: string | null; role?: string; customType?: string };

function parse(line: string): RecordObject | undefined {
	try {
		const value: unknown = JSON.parse(line);
		return value && typeof value === "object" && !Array.isArray(value) ? value as RecordObject : undefined;
	} catch {
		return undefined;
	}
}

/** Fixed-size read window; at most one JSONL record is assembled at a time. */
async function* lines(file: FileHandle, size: number, signal?: AbortSignal): AsyncGenerator<string> {
	if (!size) return;
	const stream = file.createReadStream({ start: 0, end: size - 1, autoClose: false, signal });
	let chunks: Buffer[] = [];
	for await (const chunk of stream as AsyncIterable<Buffer>) {
		let start = 0;
		for (let end = chunk.indexOf(10); end !== -1; end = chunk.indexOf(10, start)) {
			signal?.throwIfAborted();
			const last = chunk.subarray(start, end);
			yield (chunks.length ? Buffer.concat([...chunks, last]) : last).toString("utf8");
			chunks = [];
			start = end + 1;
		}
		if (start < chunk.length) chunks.push(chunk.subarray(start));
	}
	if (chunks.length) yield Buffer.concat(chunks).toString("utf8");
}

function rawFilter(query: string, caseSensitive: boolean): (line: string) => boolean {
	// A word fragment does not change under JSON escaping, except explicit \u
	// escapes in imported files. Full literal matching happens after parsing.
	const token = query.match(/[\p{L}\p{N}_-]+/gu)?.reduce((a, b) => a.length >= b.length ? a : b, "");
	if (!token || (!caseSensitive && !/^[\x00-\x7f\p{Script=Cyrillic}]+$/u.test(token))) return () => true;
	const needle = caseSensitive ? token : token.toLocaleLowerCase();
	return (line) => line.includes(needle) || line.includes("\\u")
		// Tool result labels are synthesized and arguments can be reserialized.
		|| line.includes('"toolResult"') || line.includes('"toolCall"')
		|| (!caseSensitive && line.toLocaleLowerCase().includes(needle));
}

export type SearchFileSnapshot = { path: string; sessionId: string; leafId: string | null };

/** Read the owned disk snapshot, or return false when it has not been flushed yet. */
export async function scanSearchFile(
	snapshot: SearchFileSnapshot, scope: "active" | "all", query: string, caseSensitive: boolean,
	visit: (entry: RecordObject, sectionId: string) => void, signal?: AbortSignal,
): Promise<boolean> {
	const file = await open(snapshot.path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK).catch((error: NodeJS.ErrnoException) => {
		if (error.code !== "ENOENT") throw error;
	});
	if (!file) return false;
	try {
		const before = await file.stat();
		if (!before.isFile()) throw new Error("Session snapshot is not a regular file");
		const couldMatch = rawFilter(query, caseSensitive);
		const records = async function* () {
			let headerSeen = false;
			let lineNumber = 0;
			for await (const line of lines(file, before.size, signal)) {
				lineNumber++;
				if (!line.trim()) continue;
				const entry = parse(line);
				if (!headerSeen) {
					if (entry?.type !== "session" || entry.id !== snapshot.sessionId) throw new Error("Session header does not match the current session");
					headerSeen = true;
					continue;
				}
				if (!entry || typeof entry.id !== "string" || !entry.id || typeof entry.type !== "string" || !entry.type || entry.type === "session") continue;
			const { id, type, parentId, message, customType } = entry;
			const role = type === "message" ? (message as RecordObject | undefined)?.role : undefined;
			const metadata: SectionEntry = { line: lineNumber, id, type, parentId: typeof parentId === "string" ? parentId : null,
				role: typeof role === "string" ? role : undefined, customType: typeof customType === "string" ? customType : undefined };
				yield { metadata, entry, line };
			}
			if (!headerSeen) throw new Error("Session header is missing");
		};
		let sectionId: string | undefined;
		function sectionFor(metadata: SectionEntry): string | undefined {
			const { id, type, role, customType } = metadata;
			if (type === "custom" && (customType === "dcp-journal" || customType === "dcp-nudge")) return undefined;
			if (!sectionId || role === "user" || type === "compaction" || type === "branch_summary") sectionId = `section:${id}`;
			return sectionId;
		}
		if (scope === "all") {
			for await (const { metadata, entry, line } of records()) {
				const section = sectionFor(metadata);
				if (section && couldMatch(line)) visit(entry, section);
			}
		} else {
			const nodes = new Map<string, SectionEntry>();
			for await (const { metadata } of records()) nodes.set(metadata.id, metadata);
			const branch: SectionEntry[] = [];
			let beforeLine = Number.POSITIVE_INFINITY;
			for (let id = snapshot.leafId; id !== null;) {
				const node = nodes.get(id);
				if (!node || node.line >= beforeLine) throw new Error("Session ancestry is incomplete or out of append order");
				branch.push(node);
				beforeLine = node.line;
				id = node.parentId;
			}
			nodes.clear();
			let lineNumber = 0;
			for await (const line of lines(file, before.size, signal)) {
				lineNumber++;
				const expected = branch[branch.length - 1];
				if (!expected) continue;
				if (lineNumber !== expected.line) continue;
				branch.pop();
				const section = sectionFor(expected);
				if (!section || !couldMatch(line)) continue;
				const candidate = parse(line);
				if (candidate?.id !== expected.id) throw new Error("Session candidate changed during search");
				visit(candidate, section);
			}
			if (branch.length) throw new Error("Session file ended before the selected leaf");
		}
		const after = await lstat(snapshot.path);
		if (before.dev !== after.dev || before.ino !== after.ino || before.size !== after.size
			|| before.mtimeMs !== after.mtimeMs || before.ctimeMs !== after.ctimeMs) {
			throw new Error("Session file changed during search");
		}
		return true;
	} finally {
		await file.close();
	}
}
