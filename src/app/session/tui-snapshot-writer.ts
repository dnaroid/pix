import { resolve } from "node:path";
import { preserveQueueMetadata, queueRevision, updateSnapshot, type SnapshotTab, type TabSnapshot } from "./tab-snapshot.js";

const emptyRevision = queueRevision();

/** Only the TUI owns tab layout. A stale layout must never undo a Desktop take. */
export class TuiSnapshotWriter {
	private revisions?: Map<string, string>;
	private loaded = new Set<string>();

	rememberLoaded(paths: string[]): void {
		this.loaded = new Set(paths.map(path => resolve(path)));
	}

	remember(tabs: SnapshotTab[]): void {
		this.revisions = new Map(tabs.map(tab => [resolve(tab.path), queueRevision(tab)]));
	}

	async save(path: string, tempPath: string, next: TabSnapshot): Promise<void> {
		await updateSnapshot(path, current => {
			const previous = new Map(current?.tabs.map(tab => [resolve(tab.path), tab]));
			next.tabs = next.tabs.map(tab => {
				const key = resolve(tab.path);
				const original = previous.get(key);
				const expected = this.loaded.has(key) ? this.revisions?.get(key) : undefined;
				if (queueRevision(original) !== (expected ?? emptyRevision)) {
					throw new Error("Session queue changed in another client. Reopen before sending.");
				}
				previous.delete(key);
				if (!original) return tab;
				preserveQueueMetadata(original, tab);
				// These keys may have been intentionally cleared. Fork belongs to ACP.
				for (const field of ["input", "scrollState", "autoUserMessages", "deferredUserMessages"]) delete original[field];
				return { ...original, ...tab };
			});
			const retained = [...previous].flatMap(([key, tab]) =>
				(this.revisions && !this.revisions.has(key)) || queueRevision(tab) !== emptyRevision ? [tab] : []);
			if (current) delete current.activePath;
			return { ...current, ...next, tabs: [...next.tabs, ...retained] };
		}, tempPath);
		this.remember(next.tabs);
		this.rememberLoaded(next.tabs.map(tab => tab.path));
	}
}
