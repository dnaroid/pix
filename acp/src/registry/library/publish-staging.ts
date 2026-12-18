import { promises as fs } from "node:fs";
import { join } from "node:path";
import { acpFileLogger } from "../../logging.js";

const prefix = "pi-registry-publish-";
const marker = ".pix-publish-staging";

/** Private copies only. Never stage a project's originals here. */
export async function createPublishStaging(dir: string): Promise<string> {
	const staging = await fs.mkdtemp(join(dir, ".git", prefix));
	try {
		await fs.writeFile(join(staging, marker), "", { flag: "wx" });
		return staging;
	} catch (error) {
		await fs.rmdir(staging);
		throw error;
	}
}

/** Under the library lock there are no active batches. Do not guess ownership
 * of old publish-* directories, unmarked directories or symbolic links. */
export async function recoverPublishStaging(dir: string): Promise<void> {
	const git = join(dir, ".git");
	if (!(await fs.lstat(git)).isDirectory()) return;
	for (const entry of await fs.readdir(git, { withFileTypes: true })) {
		if (!entry.isDirectory() || !entry.name.startsWith(prefix) || entry.name.length !== prefix.length + 6) continue;
		const staging = join(git, entry.name);
		try {
			if (!(await fs.lstat(join(staging, marker))).isFile()) continue;
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code === "ENOENT") continue;
			throw error;
		}
		await fs.rm(staging, { recursive: true });
		void acpFileLogger.log("warn", "registry:publish-staging-recovered", { staging }).catch(() => undefined);
	}
}
