import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import * as playwright from "playwright";
import { createServer } from "vite";

// Measures a project switch as the transcript sees it: destroy one pane, mount
// another with a long synthetic chat. Usage: transcript-switch-bench.mjs [chrome|chromium|webkit|serve] [turns]
// "chrome" drives the installed Google Chrome with a temporary profile;
// "serve" only prints the fixture URL, for a native WKWebView host.
const engine = process.argv[2] ?? "chrome";
const turns = Number(process.argv[3] ?? 150);
assert(["chrome", "chromium", "webkit", "serve"].includes(engine), "engine must be chrome, chromium, webkit or serve");
assert(Number.isInteger(turns) && turns > 0, "turns must be a positive integer");
const root = fileURLToPath(new URL("../", import.meta.url));
const page = `<!doctype html><html><body>
<div id="app" style="height:100vh;display:grid;grid-template-rows:0 minmax(0,1fr)"></div>
<script type="module" src="/scripts/transcript-switch-fixture.svelte.js"></script></body></html>`;
const server = await createServer({
  root, configFile: `${root}vite.config.ts`, logLevel: "error",
  server: { host: "127.0.0.1", port: 0, strictPort: false },
  plugins: [{
    name: "transcript-switch-bench",
    configureServer(vite) {
      vite.middlewares.use("/__switch-bench__", (_request, response) => {
        response.setHeader("Content-Type", "text/html");
        response.end(page);
      });
    },
  }],
});

function median(rows, key) {
  return rows.map((row) => row[key]).sort((a, b) => a - b)[Math.floor(rows.length / 2)];
}

function summary(rows) {
  return Object.fromEntries(Object.keys(rows[0]).map((key) => [key, Math.round(median(rows, key) * 10) / 10]));
}

async function measure(url) {
  const browser = engine === "chrome"
    ? await playwright.chromium.launch({ headless: true, channel: "chrome" })
    : await playwright[engine].launch({ headless: true });
  try {
    const tab = await browser.newPage({ viewport: { width: 1100, height: 800 } });
    const errors = [];
    tab.on("pageerror", (error) => errors.push(error.message));
    await tab.goto(url, { timeout: 120_000 });
    await tab.waitForFunction(() => !!window.switchBench);
    const runs = [];
    for (let i = 0; i < 12; i += 1) runs.push(await tab.evaluate(() => window.switchBench()));
    const reader = [];
    for (const share of [0.9, 0.5, 0.1]) reader.push(await tab.evaluate((value) => window.readerBench(value), share));
    assert.deepEqual(errors, []);
    // The first two mounts are each project's first visit; the rest are returns.
    console.log(JSON.stringify({ engine, turns, first: summary(runs.slice(0, 1)), returning: summary(runs.slice(2)), reader }, null, 2));
  } finally {
    await browser.close();
  }
}

try {
  await server.listen();
  const address = server.httpServer.address();
  assert(address && typeof address !== "string");
  const url = `http://127.0.0.1:${address.port}/__switch-bench__?turns=${turns}`;
  if (engine === "serve") {
    console.log(url);
    await new Promise((resolve) => { process.once("SIGTERM", resolve); process.once("SIGINT", resolve); });
  } else {
    await measure(url);
  }
} finally {
  await server.close();
}
