import { RequestError } from "@agentclientprotocol/sdk";
import { isAbsolute, resolve } from "node:path";

export const RELEASE_WORKSPACE = "pix/releaseWorkspace";

export function parseWorkspaceRelease(value: unknown) {
	if (!value || typeof value !== "object" || !("cwd" in value) || typeof value.cwd !== "string"
		|| !isAbsolute(value.cwd) || value.cwd.includes("\0")) throw new RequestError(-32602, "Expected absolute cwd");
	return { cwd: resolve(value.cwd) };
}

export interface ReleaseResult {
	released: boolean;
	releasedSessionIds: string[];
	reason?: "busy" | "unavailable" | "failed";
}

/** Take admission synchronously, including requests queued behind a session lifecycle.
 * Requests with an unknown session owner must not race a release of that session. */
export class WorkspaceAdmission {
	private readonly requests = new Map<string, number>();
	private readonly releasing = new Set<string>();

	get releasingAny(): boolean { return this.releasing.size > 0; }

	async run<T>(cwd: string | null, sessionId: string | undefined, operation: () => Promise<T>): Promise<T> {
		if (!cwd && !sessionId) return operation();
		const root = cwd ? resolve(cwd) : "";
		if (this.releasing.has(root) || (!root && this.releasing.size)) {
			throw new RequestError(-32000, "Workspace is being released; resume before retrying");
		}
		this.requests.set(root, (this.requests.get(root) ?? 0) + 1);
		try { return await operation(); }
		finally {
			const count = this.requests.get(root)! - 1;
			if (count) this.requests.set(root, count);
			else this.requests.delete(root);
		}
	}

	async release(root: string, operation: () => Promise<ReleaseResult>): Promise<ReleaseResult> {
		if (this.releasing.has(root) || this.requests.has(root) || this.requests.has("")) {
			return { released: false, releasedSessionIds: [], reason: "busy" };
		}
		this.releasing.add(root);
		try { return await operation(); }
		finally { this.releasing.delete(root); }
	}
}
