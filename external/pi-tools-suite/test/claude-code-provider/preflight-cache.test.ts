import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, test } from "bun:test";
import {
  PREFLIGHT_FRESH_MS,
  PREFLIGHT_MAX_AGE_MS,
  cachedClaudeInstallation,
  inspectAndRecordClaudeInstallation,
  settlePreflightRevalidations,
  type PreflightCacheOptions,
} from "../../src/claude-code-provider/src/preflight-cache.ts";
import type { ClaudeInstallation } from "../../src/claude-code-provider/src/types.ts";

// No real Claude: the preflight is injected and the executable is a plain file.
let directory: string;
let executable: string;
let cachePath: string;
let clock: number;
let inspections: number;
let nextResult: () => Promise<ClaudeInstallation>;

function installation(version = "2.1.0"): ClaudeInstallation {
  return { executable, version, subscriptionType: "max" };
}

function options(overrides: Partial<PreflightCacheOptions> = {}): PreflightCacheOptions {
  return {
    path: cachePath,
    inspect: async () => { inspections += 1; return nextResult(); },
    resolveExecutable: async () => executable,
    now: () => clock,
    ...overrides,
  };
}

beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), "claude-preflight-cache-"));
  executable = join(directory, "claude");
  await writeFile(executable, "#!/bin/sh\n", { mode: 0o700 });
  cachePath = join(directory, "cache", "preflight.json");
  clock = 1_000_000;
  inspections = 0;
  nextResult = async () => installation();
});

afterEach(async () => {
  await settlePreflightRevalidations();
  await rm(directory, { recursive: true, force: true });
});

test("a successful preflight is reused by a later process without relaunching Claude", async () => {
  assert.deepEqual(await cachedClaudeInstallation(options()), installation());
  clock += PREFLIGHT_FRESH_MS - 1;
  assert.deepEqual(await cachedClaudeInstallation(options()), installation());
  assert.equal(inspections, 1);
  // Only the confirmed installation fields are persisted, nothing from auth output.
  const stored = JSON.parse(await readFile(cachePath, "utf8"));
  assert.deepEqual(Object.keys(stored.installation).sort(), ["executable", "subscriptionType", "version"]);
});

test("failures are never cached and remove an earlier entry", async () => {
  await cachedClaudeInstallation(options());
  nextResult = async () => { throw new Error("logged out"); };
  await assert.rejects(inspectAndRecordClaudeInstallation(options()), /logged out/);
  await assert.rejects(readFile(cachePath, "utf8"), { code: "ENOENT" });
  await assert.rejects(cachedClaudeInstallation(options()), /logged out/);
  assert.equal(inspections, 3);
});

test("a changed executable, login directory or home invalidates the entry", async () => {
  await cachedClaudeInstallation(options());
  await writeFile(executable, "#!/bin/sh\n# updated Claude Code\n", { mode: 0o700 });
  await cachedClaudeInstallation(options());
  assert.equal(inspections, 2);
  await utimes(executable, new Date(clock), new Date(clock + 5_000));
  await cachedClaudeInstallation(options());
  assert.equal(inspections, 3);
  const originalConfigDir = process.env.CLAUDE_CONFIG_DIR;
  process.env.CLAUDE_CONFIG_DIR = join(directory, "other-login");
  try {
    await cachedClaudeInstallation(options());
    assert.equal(inspections, 4);
  } finally {
    if (originalConfigDir === undefined) delete process.env.CLAUDE_CONFIG_DIR;
    else process.env.CLAUDE_CONFIG_DIR = originalConfigDir;
  }
});

test("a stale entry is served at once and revalidated in the background", async () => {
  await cachedClaudeInstallation(options());
  clock += PREFLIGHT_FRESH_MS;
  nextResult = async () => installation("2.2.0");
  // Concurrent starts share one background revalidation.
  const [first, second] = await Promise.all([cachedClaudeInstallation(options()), cachedClaudeInstallation(options())]);
  assert.equal(first.version, "2.1.0");
  assert.equal(second.version, "2.1.0");
  await settlePreflightRevalidations();
  assert.equal(inspections, 2);
  assert.equal((await cachedClaudeInstallation(options())).version, "2.2.0");
  assert.equal(inspections, 2);
});

test("a failed background revalidation drops the entry and is reported", async () => {
  await cachedClaudeInstallation(options());
  clock += PREFLIGHT_FRESH_MS;
  nextResult = async () => { throw new Error("subscription ended"); };
  const reported: unknown[] = [];
  assert.equal((await cachedClaudeInstallation(options({ onRevalidationError: (error) => reported.push(error) }))).version, "2.1.0");
  await settlePreflightRevalidations();
  assert.equal(reported.length, 1);
  await assert.rejects(cachedClaudeInstallation(options()), /subscription ended/);
});

test("an expired, future-dated or malformed entry runs the full preflight", async () => {
  await cachedClaudeInstallation(options());
  clock += PREFLIGHT_MAX_AGE_MS;
  await cachedClaudeInstallation(options());
  assert.equal(inspections, 2);
  clock -= PREFLIGHT_MAX_AGE_MS + 1;
  await cachedClaudeInstallation(options());
  assert.equal(inspections, 3);
  await writeFile(cachePath, "{not json");
  await cachedClaudeInstallation(options());
  assert.equal(inspections, 4);
  const stored = JSON.parse(await readFile(cachePath, "utf8"));
  await writeFile(cachePath, JSON.stringify({ ...stored, installation: { ...stored.installation, subscriptionType: "free" } }));
  await cachedClaudeInstallation(options());
  assert.equal(inspections, 5);
});

test("an executable that cannot be resolved is reported by the real preflight", async () => {
  const resolveExecutable = async () => { throw new Error("not on PATH"); };
  await assert.rejects(cachedClaudeInstallation(options({ resolveExecutable })), /not on PATH/);
  assert.equal(inspections, 0);
});
