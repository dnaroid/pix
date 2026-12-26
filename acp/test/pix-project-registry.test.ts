import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as path from "node:path";
import { test } from "node:test";

import pixProjectExtension, { PIX_PROJECT_TOOL, parsePixProjectParams } from "../src/extensions/pix-project.js";
import { fixture, git, isLink, library, TIMEOUT_MS, writeSkill } from "./helpers/registry-link-fixture.js";

function load() {
  let tool: any;
  const handlers = new Map<string, () => Promise<void>>();
  pixProjectExtension({
    registerTool: (definition: unknown) => { tool = definition; },
    on: (event: string, handler: () => Promise<void>) => { handlers.set(event, handler); },
  } as never);
  const call = async (params: unknown, cwd: string, signal?: AbortSignal) => {
    const out = await tool.execute("t", params, signal, undefined, { cwd, ui: { editor: async () => JSON.stringify({ ok: true }) } });
    return { isError: out.isError === true, text: out.content[0].text as string, details: out.details };
  };
  return { tool, handlers, call };
}

async function seeded() {
  const context = await fixture();
  const seed = path.join(context.root, "seed");
  fs.mkdirSync(path.join(seed, "agents"), { recursive: true });
  fs.writeFileSync(path.join(seed, "agents/helper.md"), "---\nname: helper\ndescription: Reviews database code\n---\nBody\n");
  fs.mkdirSync(path.join(seed, "skills/other"));
  fs.writeFileSync(path.join(seed, "skills/other/SKILL.md"), "---\nname: other\ndescription: Other skill\n---\n");
  git(seed, ["add", "."]);
  git(seed, ["commit", "-m", "Add resources"]);
  git(seed, ["push"]);
  return context;
}

test("pix_project is deferred and validates parameters", () => {
  const { tool } = load();
  assert.equal(tool.name, PIX_PROJECT_TOOL);
  assert.equal(tool.exposure, "deferred");
  assert.deepEqual(parsePixProjectParams({ action: "registry-list" }), { action: "registry-list", query: "", limit: 50 });
  assert.deepEqual(parsePixProjectParams({ action: "registry-install", items: [{ type: "skill", name: " a " }, { type: "skill", name: "a" }] }),
    { action: "registry-install", items: [{ type: "skill", name: "a" }] });
  assert.throws(() => parsePixProjectParams({ action: "remove" }), /action/u);
  assert.throws(() => parsePixProjectParams({ action: "registry-install" }), /items/u);
  assert.throws(() => parsePixProjectParams({ action: "registry-install", items: [{ type: "project", name: "a" }] }), /type/u);
  assert.throws(() => parsePixProjectParams({ action: "registry-list", query: "a", items: [] }), /not supported/u);
  assert.throws(() => parsePixProjectParams({ action: "registry-list", limit: 0 }), /limit/u);
});

test("lists the catalog and installs a skill and an agent, reporting each result", { timeout: TIMEOUT_MS }, async () => {
  const { project: cwd } = await seeded();
  const { call } = load();
  const all = (await call({ action: "registry-list" }, cwd)).details;
  assert.deepEqual(all.items.map((item: any) => [item.type, item.name, item.installed]),
    [["skill", "demo", false], ["agent", "helper", false], ["skill", "other", false]]);
  const found = (await call({ action: "registry-list", query: "database reviewer" }, cwd)).details;
  assert.deepEqual(found.items.map((item: any) => item.name), ["helper"]);

  const request = { action: "registry-install", items: [{ type: "skill", name: "demo" }, { type: "skill", name: "missing" }, { type: "agent", name: "helper" }] };
  const installed = await call(request, cwd);
  assert.equal(installed.isError, false, "a partial success is not an error");
  assert.deepEqual(installed.details.results.map((item: any) => item.status), ["installed", "failed", "installed"]);
  assert.match(installed.details.note, /reload/u);
  assert.match(fs.readFileSync(installed.details.results[0].path, "utf8"), /Demo skill/u);
  assert.equal(fs.readlinkSync(path.join(cwd, ".pi/skills/demo")), library("skills/demo"));
  assert.ok(isLink(path.join(cwd, ".pi/agents/helper.md")));
  assert.ok(!fs.existsSync(path.join(cwd, ".pi/skills/other")), "only requested items are installed");

  const again = (await call(request, cwd)).details;
  assert.deepEqual(again.results.map((item: any) => item.status), ["already-installed", "failed", "already-installed"]);
  assert.equal(again.note, undefined);
});

test("keeps an existing project copy and reports a refused install as an error", { timeout: TIMEOUT_MS }, async () => {
  const { project: cwd } = await seeded();
  const { call } = load();
  const local = writeSkill(cwd, "demo", "keep me");
  const kept = (await call({ action: "registry-install", items: [{ type: "skill", name: "demo" }] }, cwd)).details;
  assert.equal(kept.results[0].status, "already-installed");
  assert.match(fs.readFileSync(path.join(local, "SKILL.md"), "utf8"), /keep me/u);

  // A directory without SKILL.md is not a known skill, but it still must survive.
  const stray = path.join(cwd, ".pi/skills/other");
  fs.mkdirSync(stray);
  fs.writeFileSync(path.join(stray, "notes.md"), "mine");
  const refused = await call({ action: "registry-install", items: [{ type: "skill", name: "other" }] }, cwd);
  assert.equal(refused.isError, true);
  assert.equal(refused.details.results[0].status, "failed");
  assert.equal(fs.readFileSync(path.join(stray, "notes.md"), "utf8"), "mine");
});

test("cancellation and shutdown stop a call without installing", { timeout: TIMEOUT_MS }, async () => {
  const { project: cwd } = await seeded();
  const { call, handlers } = load();
  const request = { action: "registry-install", items: [{ type: "skill", name: "demo" }] };
  const cancelled = await call(request, cwd, AbortSignal.abort());
  assert.equal(cancelled.isError, true);
  assert.match(cancelled.text, /cancelled/u);

  const pending = call(request, cwd);
  await handlers.get("session_shutdown")!();
  assert.equal((await pending).isError, true);
  assert.ok(!fs.existsSync(path.join(cwd, ".pi/skills/demo")));
  assert.equal((await call(request, cwd)).details.results[0].status, "installed", "the library lock was released");
});

test("explains an unconfigured Registry", { timeout: TIMEOUT_MS }, async () => {
  const { root, project: cwd } = await fixture();
  process.env.HOME = path.join(root, "empty-home");
  fs.mkdirSync(process.env.HOME);
  const result = await load().call({ action: "registry-list" }, cwd);
  assert.equal(result.isError, true);
  assert.match(result.text, /not configured/u);
});
