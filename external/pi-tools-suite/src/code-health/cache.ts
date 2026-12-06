import { createHash } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import type { FileFacts } from "./types.js";

/** Bump when per-file analysis changes meaning, so stale facts are recomputed. */
const CACHE_FORMAT = 3;

interface CacheFile {
	format: number;
	signature: string;
	entries: Record<string, { hash: string; facts: FileFacts }>;
}

export function contentHash(text: string): string {
	return createHash("sha1").update(text).digest("hex");
}

export function cachePath(cacheDir: string, root: string): string {
	return path.join(cacheDir, `${createHash("sha1").update(root).digest("hex").slice(0, 16)}.json`);
}

/**
 * Content-hash cache of per-file facts. The signature covers every setting that
 * changes per-file results (thresholds, engine and version); a mismatch drops
 * all entries. Entries not seen in the current scan are pruned on save.
 */
export class FactsCache {
	private readonly previous = new Map<string, { hash: string; facts: FileFacts }>();
	private readonly next = new Map<string, { hash: string; facts: FileFacts }>();

	private constructor(private readonly file: string, private readonly signature: string) {}

	static async load(file: string, signature: string): Promise<FactsCache> {
		const cache = new FactsCache(file, signature);
		try {
			const parsed = JSON.parse(await readFile(file, "utf8")) as Partial<CacheFile>;
			if (parsed.format === CACHE_FORMAT && parsed.signature === signature && parsed.entries && typeof parsed.entries === "object") {
				for (const [name, entry] of Object.entries(parsed.entries)) {
					if (entry && typeof entry.hash === "string" && entry.facts && typeof entry.facts === "object") cache.previous.set(name, entry);
				}
			}
		} catch {
			// Missing or corrupt cache: start empty; the next save rewrites it.
		}
		return cache;
	}

	get(name: string, hash: string): FileFacts | undefined {
		const entry = this.previous.get(name);
		if (!entry || entry.hash !== hash) return undefined;
		this.next.set(name, entry);
		return entry.facts;
	}

	set(name: string, hash: string, facts: FileFacts): void {
		this.next.set(name, { hash, facts });
	}

	async save(): Promise<void> {
		const data: CacheFile = { format: CACHE_FORMAT, signature: this.signature, entries: Object.fromEntries(this.next) };
		await mkdir(path.dirname(this.file), { recursive: true });
		const temp = `${this.file}.${process.pid}.${Date.now()}.tmp`;
		await writeFile(temp, JSON.stringify(data));
		await rename(temp, this.file);
	}
}
