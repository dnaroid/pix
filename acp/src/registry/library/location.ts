import { homedir } from "node:os";
import { dirname, join } from "node:path";

/** `~/.pi`; HOME is honoured first so tests and sandboxes stay isolated. */
function piHomeDir(): string {
	return join(process.env.HOME?.trim() || homedir(), ".pi");
}

/** The single Git-backed Registry library shared by every project on this machine. */
export function registryLibraryDir(): string {
	return join(piHomeDir(), "registry");
}

/**
 * Index of projects holding links into `libraryDir` (scope/key moves repoint
 * them): `~/.pi/registry-index/projects.json`, a directory Clean never touches.
 */
export function registryLinkIndexPath(libraryDir = registryLibraryDir()): string {
	return join(dirname(libraryDir), "registry-index", "projects.json");
}

/** Libraries retired after a remote/branch change are moved here, never deleted. */
export function registryBackupsDir(): string {
	return join(piHomeDir(), "registry-backups");
}

/** The disposable checkout used before the library; only its Git objects are reused. */
export function legacyRegistryCacheDir(): string {
	const base = process.env.XDG_CACHE_HOME?.trim() || join(homedir(), ".cache");
	return join(base, "pi", "resource-registry-desktop");
}
