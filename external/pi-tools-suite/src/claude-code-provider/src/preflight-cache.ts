import { mkdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import type { ClaudeInstallation } from "./types.ts";

/**
 * Cross-process cache of a successful Claude Code preflight.
 *
 * Preflight launches `claude --version`, `claude auth status` and `claude --help`
 * (~300-700 ms) on every Pi session start. The result depends on the executable
 * and the Claude login, so the cache is keyed by the executable's identity and
 * the login-selecting environment, and only successful results are stored.
 * Entries younger than {@link PREFLIGHT_FRESH_MS} are used as-is; older ones up
 * to {@link PREFLIGHT_MAX_AGE_MS} are used immediately and revalidated in the
 * background, which drops the entry when the installation is no longer valid so
 * the next start reports the problem through the normal preflight path.
 */
export const PREFLIGHT_FRESH_MS = 10 * 60_000;
export const PREFLIGHT_MAX_AGE_MS = 24 * 60 * 60_000;
const SCHEMA = "pi-claude-code-provider-preflight-v1";
const ELIGIBLE_SUBSCRIPTIONS: ReadonlySet<string> = new Set(["pro", "max", "team", "enterprise"]);

interface ExecutableIdentity {
  executable: string;
  size: number;
  mtimeMs: number;
  platform: string;
  home: string;
  configDir: string;
}

interface CacheEntry {
  schema: typeof SCHEMA;
  identity: ExecutableIdentity;
  checkedAt: number;
  installation: ClaudeInstallation;
}

export interface PreflightCacheOptions {
  /** Cache file; its directory is created on write. */
  path: string;
  /** Full preflight; its failures are never cached. */
  inspect: () => Promise<ClaudeInstallation>;
  /** Resolve the configured executable to its real path (cheap filesystem lookup). */
  resolveExecutable: () => Promise<string>;
  now?: () => number;
  freshMs?: number;
  maxAgeMs?: number;
  /** Background revalidation failures; the stale entry is already removed. */
  onRevalidationError?: (error: unknown) => void;
}

const revalidations = new Map<string, Promise<void>>();

export async function cachedClaudeInstallation(options: PreflightCacheOptions): Promise<ClaudeInstallation> {
  const now = options.now ?? Date.now;
  const executable = await options.resolveExecutable();
  const identity = await executableIdentity(executable).catch(() => undefined);
  if (!identity) return options.inspect();
  const entry = await readEntry(options.path, identity);
  if (entry) {
    const age = now() - entry.checkedAt;
    if (age >= 0 && age < (options.maxAgeMs ?? PREFLIGHT_MAX_AGE_MS)) {
      if (age >= (options.freshMs ?? PREFLIGHT_FRESH_MS)) revalidate(options, identity);
      return entry.installation;
    }
  }
  return inspectAndRecord(options, identity);
}

/** Fresh preflight (doctor): records success and forgets a cached entry on failure. */
export async function inspectAndRecordClaudeInstallation(options: PreflightCacheOptions): Promise<ClaudeInstallation> {
  let identity: ExecutableIdentity | undefined;
  try {
    identity = await executableIdentity(await options.resolveExecutable());
  } catch {
    identity = undefined;
  }
  if (!identity) {
    await forget(options.path);
    return options.inspect();
  }
  return inspectAndRecord(options, identity);
}

/** Wait for in-flight background revalidations (tests and orderly shutdown). */
export async function settlePreflightRevalidations(): Promise<void> {
  await Promise.allSettled([...revalidations.values()]);
}

async function inspectAndRecord(options: PreflightCacheOptions, identity: ExecutableIdentity): Promise<ClaudeInstallation> {
  let installation: ClaudeInstallation;
  try {
    installation = await options.inspect();
  } catch (error) {
    await forget(options.path);
    throw error;
  }
  // The preflight resolves the executable again; record only what it confirmed.
  if (installation.executable === identity.executable) {
    await writeEntry(options.path, {
      schema: SCHEMA,
      identity,
      checkedAt: (options.now ?? Date.now)(),
      installation: { executable: installation.executable, version: installation.version, subscriptionType: installation.subscriptionType },
    }).catch(() => undefined);
  }
  return installation;
}

function revalidate(options: PreflightCacheOptions, identity: ExecutableIdentity): void {
  const key = `${options.path}\0${identity.executable}`;
  if (revalidations.has(key)) return;
  const flight = inspectAndRecord(options, identity)
    .then(() => undefined, (error: unknown) => {
      try { options.onRevalidationError?.(error); } catch { /* Reporting is advisory. */ }
    })
    .finally(() => revalidations.delete(key));
  revalidations.set(key, flight);
}

async function executableIdentity(executable: string): Promise<ExecutableIdentity> {
  const info = await stat(executable);
  return {
    executable,
    size: info.size,
    mtimeMs: info.mtimeMs,
    platform: process.platform,
    home: process.env.HOME ?? "",
    configDir: process.env.CLAUDE_CONFIG_DIR ?? "",
  };
}

async function readEntry(path: string, identity: ExecutableIdentity): Promise<CacheEntry | undefined> {
  try {
    const value = JSON.parse(await readFile(path, "utf8")) as Partial<CacheEntry>;
    if (!value || typeof value !== "object" || value.schema !== SCHEMA) return undefined;
    if (typeof value.checkedAt !== "number" || !Number.isFinite(value.checkedAt)) return undefined;
    if (!sameIdentity(value.identity, identity)) return undefined;
    const installation = value.installation;
    if (!installation || installation.executable !== identity.executable) return undefined;
    if (typeof installation.version !== "string" || !/^\d+\.\d+\.\d+$/.test(installation.version)) return undefined;
    if (typeof installation.subscriptionType !== "string" || !ELIGIBLE_SUBSCRIPTIONS.has(installation.subscriptionType)) return undefined;
    return value as CacheEntry;
  } catch {
    return undefined;
  }
}

function sameIdentity(cached: unknown, current: ExecutableIdentity): boolean {
  if (!cached || typeof cached !== "object") return false;
  const value = cached as Record<string, unknown>;
  return (Object.keys(current) as Array<keyof ExecutableIdentity>).every((key) => value[key] === current[key]);
}

async function writeEntry(path: string, entry: CacheEntry): Promise<void> {
  await mkdir(dirname(path), { recursive: true, mode: 0o700 });
  // Unique temporary name and rename: concurrent Pi processes never read a torn file.
  const temporary = `${path}.${process.pid}.${Math.random().toString(36).slice(2)}.tmp`;
  try {
    await writeFile(temporary, `${JSON.stringify(entry)}\n`, { mode: 0o600 });
    await rename(temporary, path);
  } catch (error) {
    await rm(temporary, { force: true }).catch(() => undefined);
    throw error;
  }
}

async function forget(path: string): Promise<void> {
  await rm(path, { force: true }).catch(() => undefined);
}
