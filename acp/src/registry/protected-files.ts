import { promises as fs } from "node:fs";
import { basename, join } from "node:path";

export function protectedName(name: string): boolean {
	const n = name.toLowerCase();
	if (["example.env", "sample.env", "template.env"].some(s => n === s || n.endsWith("." + s))) return false;
	return n === ".env" || n.startsWith(".env.") || n.includes(".env.")
		|| [".env", ".token", ".pem", ".key", ".p12", ".pfx", ".local.json", ".local.jsonc", ".local.yaml", ".local.yml"].some(s => n.endsWith(s))
		|| ["id_rsa", "id_ed25519", "id_ecdsa", ".npmrc", ".netrc", ".git-credentials"].includes(n)
		|| /(^|[._-])(tokens?|credentials?|secrets?|api[-_]?key|private[-_]?key)(\.(jsonc?|ya?ml|txt|toml))?$/.test(n);
}

export class ProtectedFileError extends Error {
	constructor() { super("Registry blocked a possible credential file. Keep secrets outside shared resources and review unpublished commits."); }
}

export function assertSafePaths(paths: string[]): void {
	if (paths.some(path => path.split(/[\\/]/).some(protectedName))) throw new ProtectedFileError();
}

// Walk even hidden and ignored directories before a whole-tree replacement or link.
export async function assertSafeTree(root: string): Promise<void> {
	if (protectedName(basename(root))) throw new ProtectedFileError();
	try {
		if (!(await fs.lstat(root)).isDirectory()) return;
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
		throw error;
	}
	for (const item of await fs.readdir(root, { withFileTypes: true })) {
		if (protectedName(item.name)) throw new ProtectedFileError();
		if (item.isDirectory()) await assertSafeTree(join(root, item.name));
	}
}
