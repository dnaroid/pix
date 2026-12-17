import { commitLibraryPaths } from "./library/writer.js";
import { join } from "node:path";
import type { RegistryContext, RegistryExecutor } from "./context.js";
import { resourceRevision, runGit } from "./git.js";
import { saveResourceTags } from "./metadata.js";
import { SKILL_FILE, type RegistryRuntime, type ResourceType } from "./model.js";
import { registryResourcePath, registryResourceRelativePath } from "./paths.js";
import { recordProvenance } from "./provenance.js";
import { hashResource } from "./resource-files.js";

/** Sync metadata only; unrelated local body/assets must not be published implicitly. */
export async function publishResourceTags(
	executor: RegistryExecutor, ctx: RegistryContext, runtime: RegistryRuntime,
	type: ResourceType, name: string, tags: readonly string[],
): Promise<void> {
	const resource = registryResourcePath(runtime.libraryDir, type, name, runtime);
	const file = type === "skill" ? join(resource, SKILL_FILE) : resource;
	if (await saveResourceTags(runtime.libraryDir, file, tags)) {
		const relative = registryResourceRelativePath(type, name, runtime);
		const metadataPath = type === "skill" ? `${relative}/${SKILL_FILE}` : relative;
		await runGit(executor, runtime.libraryDir, ["add", "--", metadataPath]);
		await commitLibraryPaths(executor, runtime, [metadataPath], `Update ${type} ${name} tags`);
	}
	const revision = await resourceRevision(executor, runtime, type, name);
	// Baseline published bytes, not unsynced local changes that may still exist.
	if (!revision) throw new Error(`Published ${type} ${name} has no remote revision.`);
	await recordProvenance(ctx, runtime, type, name, revision, await hashResource(type, resource));
}
