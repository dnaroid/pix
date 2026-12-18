import { promises as fs } from "node:fs";
import { join } from "node:path";
import { acpFileLogger } from "../logging.js";
import { loadRuntimeConfig } from "./config.js";
import { loadRegistryConfig } from "./config-reader.js";
import type { RegistryExecutor } from "./context.js";
import { existingProjectKey } from "./git.js";
import { libraryBinding } from "./library/open.js";
import { restoreJournalPath } from "./library/restore-journal.js";
import type { RegistryStatusKind, RegistryUiSnapshot } from "./model.js";
import { pathExists, resourceKey } from "./paths.js";
import { readProvenance } from "./provenance.js";
import { hashResource } from "./resource-files.js";
import { collectStatuses } from "./status.js";

type Copy = { project: string; kind: RegistryStatusKind; hash: string | undefined; disabled: boolean };

export function recommendation(copy: Copy, variants: number): string {
	if (copy.kind === "local-only") return "Keep local";
	if (copy.kind === "missing-local" || copy.kind === "removed-remote") return "Keep record";
	if (copy.disabled) return "Keep · links disabled";
	if (variants > 1) return "Review · multiple copies";
	if (copy.kind === "up-to-date" || copy.kind === "update-available") return "Link";
	if (copy.kind === "local-changes") return "Publish only after confirmation";
	return "Review";
}

/** Caller holds the library lock. Do not open/sync the library, recover transactions,
 * create project keys or refresh the ordinary catalog during a preview. */
export async function migrationPreview(executor: RegistryExecutor, cwd: string, projects: string[], signal: AbortSignal): Promise<RegistryUiSnapshot> {
	const runtime = loadRuntimeConfig(cwd);
	const binding = await libraryBinding(executor, runtime.libraryDir);
	if (binding?.remote !== runtime.remote || binding.branch !== runtime.branch
		|| await pathExists(restoreJournalPath(runtime.libraryDir))) {
		throw new Error("Open the configured Registry library before previewing migration.");
	}
	const groups = new Map<string, Copy[]>();
	const skipped: string[] = [];
	const roots = new Set([cwd, ...projects]);
	let count = 0;
	for (const project of roots) {
		signal.throwIfAborted();
		try {
			if (!(await fs.lstat(join(project, ".pi"))).isDirectory()) throw new Error("Invalid .pi directory");
			const config = loadRuntimeConfig(project);
			if (config.remote !== binding.remote || config.branch !== binding.branch) throw new Error("Different Registry library");
			if ((await readProvenance(project)).pending) throw new Error("Pending link transaction");
			const disabled = loadRegistryConfig(project).linkPublications === false;
			const hashes = new Map<string, string>();
			const projectKey = await existingProjectKey(executor, project);
			const statuses = await collectStatuses(executor, project, config, { projectKey, hashes });
			const rows: [string, Copy][] = [];
			for (const s of statuses) {
				signal.throwIfAborted();
				if (s.kind === "not-installed" || s.linkState === "ok") continue;
				const key = resourceKey(s.type, s.name);
				const source = s.remote ?? s.provenance;
				const scope = !source ? "Local" : source.publicationScope === "project" ? "Project/" + source.projectKey : "Global";
				const hash = hashes.get(key) ?? (s.local ? await hashResource(s.type, s.local.path) : undefined);
				rows.push([scope + " · " + key, { project, kind: s.kind, hash, disabled }]);
			}
			for (const [id, row] of rows) {
				if (!groups.has(id)) groups.set(id, []);
				groups.get(id)!.push(row);
				count++;
			}
		} catch (error) {
			signal.throwIfAborted();
			const reason = error instanceof Error ? error.message : String(error);
			void acpFileLogger.log("warn", "registry:migration-skipped", { project, reason }).catch(() => undefined);
			skipped.push("Skipped " + project + ": " + reason);
		}
	}
	const lines = [`${roots.size - skipped.length}/${roots.size} projects · ${count} resources · ${skipped.length} skipped`, ...skipped];
	for (const [id, copies] of [...groups].sort(([a], [b]) => a.localeCompare(b))) {
		const variants = new Set(copies.map(c => c.hash).filter(Boolean)).size;
		lines.push("", id);
		for (const copy of copies.sort((a, b) => (a.hash ?? "").localeCompare(b.hash ?? ""))) {
			lines.push(`${copy.hash?.slice(0, 12) ?? "—"} · ${copy.project}`, `  ${copy.kind} → ${recommendation(copy, variants)}`);
		}
	}
	return { version: 1, configured: true, branch: runtime.branch, items: [], checkedAt: new Date().toISOString(), migration: lines.join("\n") };
}
