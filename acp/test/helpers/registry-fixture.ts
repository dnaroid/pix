import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { createHash } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach } from "node:test";
import { TASK_SCHEMA } from "../../src/registry/task-database.js";
import type { RegistryContext } from "../../src/registry/context.js";
import { DesktopRegistryService } from "../../src/registry/service.js";
import { saveRegistryConfig } from "../../src/registry/config.js";
import type { RegistryUiItem, RegistryUiSnapshot } from "../../src/registry/model.js";
import { removeDirsWithRetry } from "../../../external/pi-tools-suite/test/support/fs-retry.mjs";

// Real Git/filesystem scenarios spawn many processes. This is a deadlock
// ceiling, not a performance assertion or a production command timeout.
// Windows runners routinely stretch the heaviest scenarios several-fold
// (observed 13s -> 30s+), so the ceiling stays well above load variance
// while still tripping long before the production per-command bounds.
export const GIT_INTEGRATION_TIMEOUT_MS = 60_000;

const ENV_KEYS = [
	"HOME",
	"XDG_CACHE_HOME",
	"PI_CONFIG_DIR",
	"PI_RESOURCE_REGISTRY_REMOTE",
	"PI_RESOURCE_REGISTRY_BRANCH",
	"PI_RESOURCE_REGISTRY_PROJECT_KEY",
	"GIT_AUTHOR_NAME",
	"GIT_AUTHOR_EMAIL",
	"GIT_COMMITTER_NAME",
	"GIT_COMMITTER_EMAIL",
	"GIT_CONFIG_GLOBAL",
] as const;

const originalEnv: Record<string, string | undefined> = {};
const roots: string[] = [];

beforeEach(() => {
	for (const key of ENV_KEYS) originalEnv[key] = process.env[key];
});

afterEach(async () => {
	for (const key of ENV_KEYS) {
		if (originalEnv[key] === undefined) delete process.env[key];
		else process.env[key] = originalEnv[key];
	}
	await removeDirsWithRetry(roots);
});

export function tempRoot(): string {
	const root = fs.mkdtempSync(path.join(os.tmpdir(), "acp-registry-test-"));
	roots.push(root);
	return root;
}

export function git(cwd: string, args: string[]): string {
	const result = spawnSync("git", args, {
		cwd,
		encoding: "utf8",
		env: {
			...process.env,
			GIT_AUTHOR_NAME: "Registry Test",
			GIT_AUTHOR_EMAIL: "registry@example.test",
			GIT_COMMITTER_NAME: "Registry Test",
			GIT_COMMITTER_EMAIL: "registry@example.test",
		},
	});
	if (result.status !== 0) throw new Error(result.stderr || result.stdout || `git ${args[0]} failed`);
	return (result.stdout ?? "").trim();
}

export function createRegistry(root: string): { remote: string; seed: string } {
	const seed = path.join(root, "seed");
	const remote = path.join(root, "registry.git");
	fs.mkdirSync(path.join(seed, "skills", "demo"), { recursive: true });
	fs.mkdirSync(path.join(seed, "agents"), { recursive: true });
	fs.writeFileSync(path.join(seed, "skills", "demo", "SKILL.md"), "---\ndescription: Demo skill\n---\n\nv1\n");
	fs.writeFileSync(path.join(seed, "agents", "reviewer.md"), "---\ndescription: Review code\nmodels: [test/model]\n---\n\nReview carefully.\n");
	git(seed, ["init"]);
	git(seed, ["add", "."]);
	git(seed, ["commit", "-m", "Initial resources"]);
	git(seed, ["branch", "-M", "main"]);
	git(root, ["init", "--bare", remote]);
	git(seed, ["remote", "add", "origin", remote]);
	git(seed, ["push", "-u", "origin", "main"]);
	return { remote, seed };
}

/** Isolated HOME/config/cache plus Git identity for spawned processes. */
export function isolate(root: string): { home: string; cache: string } {
	const home = path.join(root, "home");
	const cache = path.join(root, "cache");
	fs.mkdirSync(home, { recursive: true });
	fs.mkdirSync(cache, { recursive: true });
	// Ignore the runner's global checkout conversion policy (notably Windows
	// core.autocrlf=true): these fixtures assert exact resource bytes.
	const gitConfig = path.join(home, ".gitconfig");
	fs.writeFileSync(gitConfig, "[core]\n\tautocrlf = false\n");
	process.env.GIT_CONFIG_GLOBAL = gitConfig;
	process.env.HOME = home;
	process.env.XDG_CACHE_HOME = cache;
	delete process.env.PI_CONFIG_DIR;
	// These v1 lifecycle scenarios require independent project copies after push.
	process.env.PI_CONFIG_DIR = path.join(home, "copy-config");
	fs.mkdirSync(process.env.PI_CONFIG_DIR, { recursive: true });
	fs.writeFileSync(path.join(process.env.PI_CONFIG_DIR, "pi-tools-suite.jsonc"), JSON.stringify({ resourceRegistry: { linkPublications: false } }));
	delete process.env.PI_RESOURCE_REGISTRY_REMOTE;
	delete process.env.PI_RESOURCE_REGISTRY_BRANCH;
	delete process.env.PI_RESOURCE_REGISTRY_PROJECT_KEY;
	process.env.GIT_AUTHOR_NAME = "Registry Test";
	process.env.GIT_AUTHOR_EMAIL = "registry@example.test";
	process.env.GIT_COMMITTER_NAME = "Registry Test";
	process.env.GIT_COMMITTER_EMAIL = "registry@example.test";
	return { home, cache };
}

export function savedTask(id: string, description?: string) {
	return { id, title: id, ...(description ? { description } : {}), type: "feature", status: "todo", priority: "medium", createdAt: "2026-01-01T00:00:00.000Z", updatedAt: "2026-01-01T00:00:00.000Z" };
}

/** Create/edit the current SQLite format directly; no legacy task import. */
export function writeTasksSqlite(folder: string, tasks: ReturnType<typeof savedTask>[]): string {
  fs.mkdirSync(folder, { recursive: true });
  const filename = path.join(folder, "tasks.sqlite");
  const db = new DatabaseSync(filename);
  try {
    db.exec("PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON;");
    if (db.prepare("PRAGMA user_version").get()?.user_version === 0) db.exec(TASK_SCHEMA);
    db.exec("BEGIN IMMEDIATE");
    try {
      db.exec("DELETE FROM task_attachments; DELETE FROM tasks; DELETE FROM attachments;");
      const insert = db.prepare("INSERT INTO tasks(id,payload,position) VALUES(?,?,?)");
      for (const [index, task] of tasks.entries()) insert.run(task.id, JSON.stringify(task), index);
      db.exec("COMMIT");
    } catch (error) { db.exec("ROLLBACK"); throw error; }
  } finally { db.close(); }
  return filename;
}
export function sqliteTaskIds(filename: string): string[] {
  const db = new DatabaseSync(filename, { readOnly: true });
  try { return db.prepare("SELECT id FROM tasks ORDER BY position,id").all().map(row => String(row.id)); }
  finally { db.close(); }
}
export function linkTaskAttachment(folder: string, taskId: string, name: string, bytes: Buffer): string {
  const hash = createHash("sha256").update(bytes).digest("hex");
  const attachments = path.join(folder, "task-attachments");
  fs.mkdirSync(attachments, { recursive: true });
  fs.writeFileSync(path.join(attachments, hash), bytes);
  const db = new DatabaseSync(path.join(folder, "tasks.sqlite"));
  try {
    db.exec("PRAGMA foreign_keys=ON; BEGIN IMMEDIATE;");
    db.prepare("INSERT INTO attachments(hash,name,size) VALUES(?,?,?)").run(hash, name, bytes.length);
    db.prepare("INSERT INTO task_attachments(task_id,hash,ordinal) VALUES(?,?,0)").run(taskId, hash);
    db.exec("COMMIT");
  } finally { db.close(); }
  return hash;
}

export type Notice = { message: string; type?: string };

/** Desktop dialog context with injectable confirm/input/editor and recorded notices. */
export function harness(cwd: string): {
	ctx: RegistryContext;
	notices: Notice[];
	prompts: Array<{ title: string; prefill?: string }>;
	confirmations: Array<{ title: string; message: string }>;
	setConfirm(impl: (title: string, message: string) => Promise<boolean>): void;
	setInput(impl: (title: string, prefill?: string) => Promise<string | undefined>): void;
	setEditor(impl: (title: string, prefill?: string) => Promise<string | undefined>): void;
} {
	const notices: Notice[] = [];
	const prompts: Array<{ title: string; prefill?: string }> = [];
	const confirmations: Array<{ title: string; message: string }> = [];
	let confirmImpl: (title: string, message: string) => Promise<boolean> = async () => true;
	let inputImpl: (title: string, prefill?: string) => Promise<string | undefined> = async () => undefined;
	let editorImpl: (title: string, prefill?: string) => Promise<string | undefined> = async () => undefined;
	const ctx: RegistryContext = {
		cwd,
		hasUI: true,
		ui: {
			confirm: async (title, message) => {
				confirmations.push({ title, message });
				return confirmImpl(title, message);
			},
			input: async (title, prefill) => {
				prompts.push({ title, prefill });
				return inputImpl(title, prefill);
			},
			editor: async (title, prefill) => editorImpl(title, prefill),
			notify: (message, type) => notices.push({ message, type }),
		},
	};
	return {
		ctx,
		notices,
		prompts,
		confirmations,
		setConfirm: (impl) => { confirmImpl = impl; },
		setInput: (impl) => { inputImpl = impl; },
		setEditor: (impl) => { editorImpl = impl; },
	};
}

export const service = () => new DesktopRegistryService();

export async function scopeFixture() {
	const root = tempRoot();
	isolate(root);
	const project = path.join(root, "project");
	fs.mkdirSync(project, { recursive: true });
	const { remote, seed } = createRegistry(root);
	await saveRegistryConfig(remote, "main");
	process.env.PI_RESOURCE_REGISTRY_PROJECT_KEY = "alpha";
	return { root, project, remote, seed, h: harness(project) };
}

export function act(cwd: string, request: Omit<Parameters<DesktopRegistryService["action"]>[0], "cwd">, ctx: RegistryContext, svc = service()) {
	return svc.action({ cwd, ...request }, ctx);
}

export function item(snapshot: RegistryUiSnapshot, id: string): RegistryUiItem {
	const found = snapshot.items.find((entry) => entry.id === id);
	assert.ok(found, `snapshot item ${id} exists`);
	return found;
}
