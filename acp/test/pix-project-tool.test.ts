import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";

import { PIX_PROJECT_CONTROL_TITLE } from "../src/acp/project-control-contract.js";
import pixProjectExtension from "../src/extensions/pix-project.js";
import { embeddingDestination, parseSettings, planSettings, readSettings } from "../src/extensions/pix-project-settings.js";
import { STARTER_WIKI_INDEX } from "../src/knowledge/starter-wiki.js";

const OPENROUTER = { provider: "openrouter", model: "m", dimension: 8, queryPrefix: "", documentPrefix: "", baseUrl: "https://openrouter.ai/api/v1" } as const;
const LOCAL = { ...OPENROUTER, provider: "ollama", baseUrl: "http://127.0.0.1:11434" } as const;

function setup(t: TestContext, ui: { confirm?: () => Promise<boolean> | boolean; editor?: () => Promise<string | undefined> } = {}) {
  const root = mkdtempSync(join(tmpdir(), "pix-project-"));
  const cwd = join(root, "project"), home = process.env.HOME;
  mkdirSync(cwd);
  // The user's own embedding configuration must not affect confirmations.
  process.env.HOME = root;
  t.after(() => {
    if (home === undefined) delete process.env.HOME; else process.env.HOME = home;
    rmSync(root, { recursive: true, force: true });
  });
  let tool: any;
  pixProjectExtension({ registerTool: (value: unknown) => { tool = value; }, on() {} } as never);
  const confirms: string[] = [], controls: any[] = [];
  const context = { cwd, ui: {
    confirm: async (_title: string, message: string) => { confirms.push(message); return ui.confirm ? ui.confirm() : true; },
    editor: async (title: string, payload: string) => {
      assert.equal(title, PIX_PROJECT_CONTROL_TITLE);
      controls.push(JSON.parse(payload));
      return ui.editor ? ui.editor() : JSON.stringify({ ok: true });
    },
  } };
  const call = async (params: unknown, signal?: AbortSignal) => {
    const out = await tool.execute("t", params, signal, undefined, context);
    return { isError: out.isError === true, text: out.content[0].text as string, details: out.details };
  };
  const config = join(cwd, ".pi/workspace.jsonc");
  return { root, cwd, config, call, confirms, controls };
}

test("status describes every panel of an empty project", async t => {
  const { call } = setup(t);
  const { details } = await call({});
  assert.deepEqual(Object.keys(details.panels), ["Project", "Work", "Wiki", "Source Control", "Search Indexes", "Launch Commands", "Registry"]);
  assert.equal(details.panels.Wiki.initialized, false);
  assert.equal(details.panels["Source Control"].git, "none");
});

test("safe settings are saved without asking and panels refresh", async t => {
  const { call, config, confirms, controls } = setup(t);
  const result = await call({ action: "configure", settings: { color: "#3b82f6", projectTasks: true, searchSources: { code: true } } });
  assert.equal(result.details.status, "saved", result.text);
  assert.deepEqual(confirms, []);
  assert.deepEqual(controls, [{ action: "settings-changed", changed: ["color", "projectTasks", "search"] }]);
  const saved = readFileSync(config, "utf8");
  assert.match(saved, /^\{\s*"\$schema"/u);
  assert.match(saved, /"revision"/u);
  const again = await call({ action: "configure", settings: { color: "#3b82f6" } });
  assert.equal(again.details.status, "unchanged");
  assert.equal(controls.length, 1);
});

test("launch commands need approval, and declining writes nothing", async t => {
  let approve = false;
  const { call, config, confirms } = setup(t, { confirm: () => approve });
  const add = { action: "configure", settings: { launchCommands: { set: [{ name: "Dev", command: "npm run dev" }] } } };
  assert.equal((await call(add)).details.status, "declined");
  assert.ok(!existsSync(config));
  assert.match(confirms[0]!, /"Dev": npm run dev/u);
  approve = true;
  assert.equal((await call(add)).details.status, "saved");
  assert.deepEqual((await call({})).details.panels["Launch Commands"].commands, [{ name: "Dev", command: "npm run dev" }]);
});

test("a command changed while the user was deciding is not overwritten", async t => {
  const start = '{ "launchCommands": [{ "id": "1", "name": "Dev", "command": "a" }] }';
  const { cwd, config, call } = setup(t, { confirm: () => { writeFileSync(config, '{ "launchCommands": [] }'); return true; } });
  mkdirSync(join(cwd, ".pi"));
  writeFileSync(config, start);
  const result = await call({ action: "configure", settings: { launchCommands: { set: [{ name: "Dev", command: "b" }] } } });
  assert.equal(result.isError, true);
  assert.match(result.text, /changed while waiting/u);
  assert.equal(readFileSync(config, "utf8"), '{ "launchCommands": [] }');
});

test("plans keep comments and unknown fields and edit commands by name", () => {
  const source = '{\n  // mine\n  "future": 1,\n  "launchCommands": [\n    { "id": "1", "name": "A", "command": "a" },\n    { "id": "2", "name": "B", "command": "b" }\n  ]\n}\n';
  const plan = planSettings(source, parseSettings({ launchCommands: { set: [{ name: "C", command: "c" }, { name: "B", command: "b2" }], remove: ["A"] } }), undefined);
  assert.match(plan.content, /\/\/ mine/u);
  assert.match(plan.content, /"future": 1/u);
  assert.deepEqual(readSettings(plan.content).launchCommands.map(({ name, command }) => [name, command]), [["B", "b2"], ["C", "c"]]);
  assert.equal(plan.risks.length, 2);
  assert.throws(() => planSettings(source, parseSettings({ launchCommands: { remove: ["Z"] } }), undefined), /no launch command/u);
});

test("search sources ask only when text leaves this machine; Wiki checks always ask", () => {
  const sources = parseSettings({ searchSources: { code: true } });
  assert.match(planSettings("{}", sources, OPENROUTER).risks[0]!, /openrouter\.ai/u);
  assert.deepEqual(planSettings("{}", sources, LOCAL).risks, []);
  assert.deepEqual(planSettings('{"search":{"sources":{"code":true}}}', parseSettings({ searchSources: { code: false } }), OPENROUTER).risks, []);
  assert.equal(embeddingDestination({ ...LOCAL, baseUrl: "http://gpu.example:11434" }), "gpu.example:11434");
  const wiki = planSettings("{}", parseSettings({ wiki: { autoCheck: true } }), undefined);
  assert.equal(wiki.risks.length, 1);
  assert.match(wiki.content, /"autoCheckRunId": "[0-9a-f-]{36}"/u);
});

test("invalid settings are rejected", () => {
  assert.throws(() => parseSettings({ color: "red" }), /hex/u);
  assert.throws(() => parseSettings({ icon: "x" }), /not supported/u);
  assert.throws(() => parseSettings({ wiki: { path: "../out" } }), /inside the project/u);
  assert.throws(() => parseSettings({ launchCommands: { set: [{ name: "A", command: "ls\nrm -rf ." }] } }), /one visible line/u);
  assert.throws(() => parseSettings({ launchCommands: { set: [{ name: "A", command: "ls \u202e" }] } }), /one visible line/u);
  assert.throws(() => parseSettings({ launchCommands: { set: [{ name: "A", command: "a" }], remove: ["A"] } }), /only once/u);
});

test("init-wiki creates the starter page once and refuses a symlinked folder", async t => {
  const { root, cwd, call } = setup(t);
  assert.equal((await call({ action: "init-wiki" })).details.created, true);
  assert.equal(readFileSync(join(cwd, "wiki/index.md"), "utf8"), STARTER_WIKI_INDEX);
  assert.equal((await call({ action: "init-wiki" })).details.created, false);
  rmSync(join(cwd, "wiki"), { recursive: true });
  mkdirSync(join(root, "outside"));
  symlinkSync(join(root, "outside"), join(cwd, "wiki"), "junction");
  assert.equal((await call({ action: "init-wiki" })).isError, true);
  assert.ok(!existsSync(join(root, "outside/index.md")));
});

test("a failed refresh keeps the save; Desktop refusals and cancellation are errors", async t => {
  let answer: () => Promise<string | undefined> = async () => JSON.stringify({ ok: false, error: "nested repository" });
  const { call, controls } = setup(t, { editor: () => answer() });
  const saved = await call({ action: "configure", settings: { color: "#abc" } });
  assert.equal(saved.isError, false);
  assert.match(saved.details.refreshNote, /not refreshed/u);
  const refused = await call({ action: "init-git" });
  assert.equal(refused.isError, true);
  assert.match(refused.text, /nested repository/u);
  answer = () => new Promise(() => {});
  const owner = new AbortController();
  const pending = call({ action: "init-git" }, owner.signal);
  owner.abort();
  assert.match((await pending).text, /cancelled/u);
  assert.equal(controls.length, 3);
});

test("a logo is generated only after approval", async t => {
  let approve = false;
  const { call, controls } = setup(t, { confirm: () => approve });
  assert.equal((await call({ action: "generate-logo", prompt: "fox" })).details.status, "declined");
  assert.deepEqual(controls, []);
  approve = true;
  assert.equal((await call({ action: "generate-logo", prompt: "fox" })).details.status, "saved");
  assert.deepEqual(controls, [{ action: "generate-icon", prompt: "fox" }]);
});
