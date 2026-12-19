import { migrationPreview } from "./migration-preview.js";
import { registryBatch } from "./batch.js";
import { openRegistryLibrary } from "./library/open.js";
import { join } from "node:path";
import type { DesktopRegistryActionRequest, DesktopRegistryDiffRequest } from "../acp/desktop-commands.js";
import { loadRegistryConfig } from "./config-reader.js";
import { loadRuntimeConfig, saveProjectKeyConfig, saveRegistryConfig } from "./config.js";
import { withRegistryLibrary } from "./library/lock.js";
import { LibrarySync } from "./library/sync.js";
import { Confirmation, headlessRegistryContext, type RegistryContext, type RegistryExecutor } from "./context.js";
import { withRegistryReview } from "./review.js";
import { propagateCleanUpdates, type PropagationHooks, type PropagationReport } from "./update-propagation.js";
import type { RegistryPropagateRequest } from "../acp/registry-propagation-contract.js";
import { collectRegistryDiff } from "./diff-service.js";
import { registryExecutor } from "./executor.js";
import { resourceRevision } from "./git.js";
import { editResourceTags } from "./metadata.js";
import { verifiedLinkTarget } from "./linked-resources.js";
import { registryLibraryDir } from "./library/location.js";
import { SKILL_FILE, type RegistryUiSnapshot } from "./model.js";
import { pathExists, projectResourcePath, registryResourcePath, validateName } from "./paths.js";
import { keepProjectKey, migrateProjectKey } from "./project-key-migration.js";
import { pullProjectState, pushProjectState } from "./projects.js";
import { installResource, makeResourceLocal, pushResource, removeResource, uninstallResource, updateResource } from "./resources.js";
import { collectRegistryUiSnapshot } from "./status.js";
import { publishResourceTags } from "./tag-publication.js";
import { selectPublicationRuntime } from "./publication-location.js";
import { togglePublicationScope } from "./publication-scope.js";
import { resourceHistory, restoreResource } from "./resource-restore.js";
import { pushProjectResourceChanges, syncInstalledResources } from "./project-resource-sync.js";
import { setAgentModelOverride } from "./agent-models.js";
import { markResourceMerged, mergeResource, previewResourceMerge } from "./resource-merge.js";
import { compareProjectArtifact, markProjectArtifactMerged, mergeProjectArtifact, previewProjectMerge } from "./project-merge.js";
import type { RegistryDiffPayload } from "./diff.js";

async function registryDiffPayload(executor: RegistryExecutor, request: DesktopRegistryDiffRequest): Promise<RegistryDiffPayload> {
	// Read-only diff requests have no dialogs; merge previews only need the project cwd.
	const ctx = headlessRegistryContext(request.cwd);
	if (request.type === "project") {
		const files = request.mode === "merge"
			? await previewProjectMerge(executor, ctx, request.artifact)
			: await compareProjectArtifact(executor, ctx, request.artifact);
		return { version: 1, type: "project", name: request.artifact, files };
	}
	if (request.mode === "merge") {
		return { version: 1, type: request.type, name: request.name, files: await previewResourceMerge(executor, ctx, request.type, request.name) };
	}
	return collectRegistryDiff(executor, request.cwd, request.type, request.name);
}

async function configure(ctx: RegistryContext): Promise<void> {
	const current = loadRegistryConfig(ctx.cwd);
	const remote = await ctx.ui.input("Registry Git remote", current.remote ?? "");
	if (remote === undefined) return;
	const branch = await ctx.ui.input("Registry branch", current.branch);
	if (branch === undefined) return;
	await saveRegistryConfig(remote, branch.trim() || "main");
}

async function projectKey(ctx: RegistryContext): Promise<void> {
	// Do not offer an automatically generated key as a manual override: saving it
	// explicitly would prevent a later Git origin from taking precedence.
	const current = loadRegistryConfig(ctx.cwd).projectKey;
	const key = await ctx.ui.input("Project registry key (empty uses Git origin or automatic key)", current ?? "");
	if (key !== undefined) await saveProjectKeyConfig(ctx.cwd, key.trim() || undefined);
}

/** No new publication: remember the published revision BEFORE opening the editor. */
async function tags(request: Extract<DesktopRegistryActionRequest, { type: unknown }>, ctx: RegistryContext, executor: RegistryExecutor, signal: AbortSignal): Promise<void> {
	validateName(request.name);
	// A linked resource is edited at its verified canonical library target, never
	// through the symlink; library sync commits the edit like any other link edit.
	const linked = await withRegistryLibrary(() => verifiedLinkTarget(ctx.cwd, request.type, request.name), signal);
	if (linked) {
		const file = request.type === "skill" ? join(linked, SKILL_FILE) : linked;
		await editResourceTags({ ...ctx, cwd: registryLibraryDir() }, file, `Tags for ${request.type} ${request.name}`, undefined,
			(write) => withRegistryLibrary(async () => {
				if (await verifiedLinkTarget(ctx.cwd, request.type, request.name) !== linked) throw new Error("Link changed while editing tags.");
				await write();
			}, signal));
		return;
	}
	let publicationError: unknown;
	const published = await withRegistryLibrary(async () => {
		if (!loadRegistryConfig(ctx.cwd).remote) return undefined;
		let runtime = loadRuntimeConfig(ctx.cwd);
		await openRegistryLibrary(executor, runtime, { fetch: true });
		runtime = await selectPublicationRuntime(executor, ctx, runtime, request.type, request.name);
		if (!await pathExists(registryResourcePath(runtime.libraryDir, request.type, request.name, runtime))) return undefined;
		return { runtime, revision: await resourceRevision(executor, runtime, request.type, request.name) };
	}, signal).catch((cause: unknown) => { publicationError = cause; return undefined; });
	const resource = projectResourcePath(ctx, request.type, request.name);
	const file = request.type === "skill" ? join(resource, SKILL_FILE) : resource;
	let savedTags: string[] = [];
	if (!await editResourceTags(ctx, file, `Tags for ${request.type} ${request.name}`, (tags) => { savedTags = tags; })) return;
	if (publicationError) {
		throw new Error(`Tags saved locally; could not verify publication: ${publicationError instanceof Error ? publicationError.message : String(publicationError)}`);
	}
	if (!published) return;
	await withRegistryLibrary(async () => {
		let runtime = loadRuntimeConfig(ctx.cwd);
		if (runtime.remote !== published.runtime.remote || runtime.branch !== published.runtime.branch) {
			throw new Error("Tags saved locally; registry configuration changed while editing. Sync explicitly.");
		}
		await openRegistryLibrary(executor, runtime, { fetch: true });
		runtime = await selectPublicationRuntime(executor, ctx, runtime, request.type, request.name);
		if (runtime.publicationScope !== published.runtime.publicationScope || (runtime.publicationScope === "project" && runtime.projectKey !== published.runtime.projectKey)) {
			throw new Error("Tags saved locally; publication scope changed while editing. Sync explicitly.");
		}
		const revision = await resourceRevision(executor, runtime, request.type, request.name);
		if (!await pathExists(registryResourcePath(runtime.libraryDir, request.type, request.name, runtime)) || revision !== published.revision) {
			throw new Error("Tags saved locally; publication changed while editing. Resolve the conflict before syncing.");
		}
		await publishResourceTags(executor, ctx, runtime, request.type, request.name, savedTags);
	}, signal);
}

export class DesktopRegistryService {
	/** Aborted on ACP shutdown: stops lock waits and kills registry Git children. */
	private readonly shutdown = new AbortController();
	private readonly inFlight = new Set<Promise<unknown>>();

	/** Durable writer for direct library edits; independent of UI request cancellation. */
	private readonly librarySync: LibrarySync | undefined;

	/** `librarySync` is enabled by the ACP process; tests opt in explicitly. */
	constructor(private readonly baseExecutor: RegistryExecutor = registryExecutor, options: { librarySync?: boolean } = {}) {
		this.librarySync = options.librarySync ? new LibrarySync(baseExecutor) : undefined;
	}

	/**
	 * Abort and settle every operation so the cross-process checkout lock is
	 * released before the process exits. A process killed while holding it would
	 * block every other ACP until the lock goes stale.
	 */
	async dispose(): Promise<void> {
		this.shutdown.abort(new Error("Registry service is shutting down."));
		await Promise.allSettled([...this.inFlight, this.librarySync?.dispose()]);
	}

	/**
	 * Runs one operation under a signal combining shutdown and the caller's
	 * request cancellation: lock waits stop and Registry Git children are killed.
	 */
	private track<T>(request: AbortSignal | undefined, operation: (signal: AbortSignal, executor: RegistryExecutor) => Promise<T>): Promise<T> {
		const signal = request ? AbortSignal.any([this.shutdown.signal, request]) : this.shutdown.signal;
		if (signal.aborted) return Promise.reject(signal.reason);
		const base = this.baseExecutor;
		const executor: RegistryExecutor = {
			exec(command, args, options) {
				signal.throwIfAborted();
				return base.exec(command, args, { ...options, signal });
			},
		};
		const promise = operation(signal, executor);
		this.inFlight.add(promise);
		void promise.finally(() => this.inFlight.delete(promise)).catch(() => undefined);
		return promise;
	}

	onLibraryChange(listener: (generation: number, skills: boolean) => void): void {
		if (this.librarySync) this.librarySync.onChange = listener;
	}

	action(request: DesktopRegistryActionRequest, ctx: RegistryContext, signal?: AbortSignal): Promise<RegistryUiSnapshot> {
		if (request.action === "migration-preview") {
			return this.track(signal, (op, executor) => withRegistryLibrary(
				() => migrationPreview(executor, ctx.cwd, request.projects, op), op));
		}
		const result = this.track(signal, (operationSignal, executor) => this.runAction(request, ctx, operationSignal, executor));
		// The first action creates/opens the library; the sync then follows direct edits.
		const sync = this.librarySync;
		if (sync) void result.finally(() => sync.start()).catch(() => undefined);
		return result;
	}

	/** Applies clean updates in other known projects under the checkout lock (decision 0081). */
	propagate(request: RegistryPropagateRequest, signal?: AbortSignal, hooks?: PropagationHooks): Promise<PropagationReport> {
		return this.track(signal, (operationSignal, executor) => withRegistryLibrary(
			() => propagateCleanUpdates(executor, request, hooks), operationSignal));
	}

	diff(request: DesktopRegistryDiffRequest, signal?: AbortSignal) {
		return this.track(signal, (operationSignal, executor) => withRegistryLibrary(
			() => registryDiffPayload(executor, request), operationSignal));
	}

	private async runAction(
		request: DesktopRegistryActionRequest,
		ctx: RegistryContext,
		signal: AbortSignal,
		executor: RegistryExecutor,
	): Promise<RegistryUiSnapshot> {
		let error: string | undefined;
		let batch: RegistryUiSnapshot["batch"];
		let history: RegistryUiSnapshot["history"];
		// Editors/dialogs must not hold the checkout lock or block background refreshes.
		try {
			if (request.action === "configure") await configure(ctx);
			else if (request.action === "project-key") await projectKey(ctx);
			else if (request.action === "tags") await tags(request, ctx, executor, signal);
		} catch (cause) { error = cause instanceof Error ? cause.message : String(cause); }
		return withRegistryReview<RegistryUiSnapshot>(ctx, signal, async (ctx) => {
			try {
				switch (request.action) {
					case "set-agent-model": await setAgentModelOverride(ctx.cwd, request.name, request.model); break;
					case "reset-agent-model": await setAgentModelOverride(ctx.cwd, request.name); break;
					case "keep-project-key": await keepProjectKey(ctx); break;
					case "migrate-project-key": await migrateProjectKey(executor, ctx); break;
					case "push-project-resources": await pushProjectResourceChanges(executor, ctx); break;
					case "pull-resources": await syncInstalledResources(executor, ctx, "pull"); break;
					case "push-resources": await syncInstalledResources(executor, ctx, "push"); break;
					case "install":
					case "install-global": await installResource(executor, ctx, request.type, request.name, request.action, signal); break;
					case "update": await updateResource(executor, ctx, request.type, request.name); break;
					case "push": await pushResource(executor, ctx, request.type, request.name); break;
					case "uninstall": await uninstallResource(ctx, request.type, request.name); break;
					case "remove": await removeResource(executor, ctx, request.type, request.name); break;
					case "make-local": await makeResourceLocal(executor, ctx, request.type, request.name); break;
					case "toggle-scope": await togglePublicationScope(executor, ctx, request.type, request.name); break;
					case "batch": batch = await registryBatch(executor, ctx, request); break;
					case "history": history = await resourceHistory(executor, ctx, request.type, request.name, request.revision, request.generation); break;
					case "restore": await restoreResource(executor, ctx, request.type, request.name, request.revision, request.generation); break;
					case "merge": await mergeResource(executor, ctx, request.type, request.name, { writeConflictMarkers: request.writeConflictMarkers === true }); break;
					case "mark-merged": await markResourceMerged(executor, ctx, request.type, request.name); break;
					case "merge-project": await mergeProjectArtifact(executor, ctx, request.scope, { writeConflictMarkers: request.writeConflictMarkers === true }); break;
					case "mark-merged-project": await markProjectArtifactMerged(executor, ctx, request.scope); break;
					case "push-project": await pushProjectState(executor, ctx, request.scope); break;
					case "pull-project": await pullProjectState(executor, ctx, request.scope); break;
					case "sync-project":
						// Library migration (plan phase 1): background sync never publishes skills/agents.
						await pushProjectState(executor, ctx, request.scope, true);
						break;
				}
			} catch (cause) {
				if (cause instanceof Confirmation) throw cause;
				error = cause instanceof Error ? cause.message : String(cause);
			}
			// A cancelled request gets no snapshot; rejecting releases the lock now.
			signal.throwIfAborted();
			try {
				const snapshot = await collectRegistryUiSnapshot(executor, ctx.cwd, error, { fetch: request.action === "refresh" });
				if (batch) return { ...snapshot, batch };
				return history ? { ...snapshot, history } : snapshot;
			}
			catch (cause) {
				// Cancellation/shutdown rejects instead of returning a fallback snapshot.
				signal.throwIfAborted();
				const config = loadRegistryConfig(ctx.cwd);
				return {
					...(batch ? { batch } : {}), version: 1, configured: Boolean(config.remote), branch: config.branch,
					...(config.remote ? { remote: config.remote } : {}), items: [], checkedAt: new Date().toISOString(),
					error: error ?? (cause instanceof Error ? cause.message : String(cause)),
				};
			}
		});
	}
}
