import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import { PiRpcClient } from "../src/pi/pi-rpc-client.js";

test("real SDK release refuses an unknown owner and a busy shell", { timeout: 45_000 }, () => releaseChat(false));
test("Desktop extensions allow a persisted idle chat to sleep", { timeout: 60_000 }, () => releaseChat(true));

async function releaseChat(bundled: boolean) {
  const root = fileURLToPath(new URL("../../", import.meta.url));
  const artifacts = join(root, ".pi/artifacts"); await mkdir(artifacts, { recursive: true });
  const workspace = await mkdtemp(join(artifacts, "release-rpc-"));
  const path = join(workspace, "session.jsonl");
  const extension = join(workspace, "status.mjs");
  const id = "40cac7f7-21b1-4433-9ca9-b593ac0e7083";
  const timestamp = new Date().toISOString();
  await writeFile(path, JSON.stringify({ type: "session", version: 3, id, timestamp, cwd: workspace }) + "\n"
    + JSON.stringify({ type: "message", id: "1234abcd", parentId: null, timestamp, message: {
      role: "user", content: "saved", timestamp: Date.now() } }) + "\n");
  if (!bundled) await writeFile(extension, `export default pi => {
    pi.on("session_start", (_, ctx) => {
      for (const key of ["pix.subagents.session-live", "pix.quota.busy", "pix.observer.busy"])
        ctx.sessionManager[Symbol.for(key)] = () => false;
      let busy = true;
      ctx.sessionManager[Symbol.for("pix.shell.busy")] = () => { const result = busy; busy = false; return result; };
    });
  };`);
  const extensions = bundled ? [
    join(root, "external/pi-tools-suite/index.ts"),
    join(root, "src/bundled-extensions/quota-wait/index.ts"),
    join(root, "src/bundled-extensions/heads-up/index.ts"),
  ] : [extension];
  const client = new PiRpcClient({ piEntry: join(root, "acp/src/pi/pix-rpc-entry.js"), cwd: workspace,
    args: ["--session", path, ...extensions.flatMap(file => ["--extension", file]), "--no-extensions", "--no-skills", "--no-prompt-templates"],
    env: { PIX_ACP_SESSION_STATE_BRIDGE: "1", HOME: join(workspace, "home"), PI_CONFIG_DIR: join(workspace, "config"), PI_CODING_AGENT_DIR: join(workspace, "agent"),
      PI_AGENT_DIR: join(workspace, "agent"), PI_OFFLINE: "1", NODE_OPTIONS: `--import ${new URL("../../node_modules/tsx/dist/loader.mjs", import.meta.url).href}` } });
  try {
    await client.start();
    assert.equal((await client.getSessionStats()).pixIdleRelease, true);
    assert.equal(await client.releaseIdle("wrong", path), false);
    if (!bundled) assert.equal(await client.releaseIdle(id, path), false);
    assert.equal((await client.getState()).sessionId, id);
    assert.equal(await client.releaseIdle(id, path), true);
  } finally { await client.stop(); await rm(workspace, { recursive: true, force: true, maxRetries: 50, retryDelay: 100 }); }
}
