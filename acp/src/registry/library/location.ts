import { homedir } from "node:os";
import { join } from "node:path";

/** `~/.pi`; HOME is honoured first so tests and sandboxes stay isolated. */
function piHomeDir(): string {
	return join(process.env.HOME?.trim() || homedir(), ".pi");
}

/** The single Git-backed Registry library shared by every project on this machine. */
export function registryLibraryDir(): string {
	return join(piHomeDir(), "registry");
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
