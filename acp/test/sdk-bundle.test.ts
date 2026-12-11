import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { virtualModuleSource } from "../src/pi/sdk-bundle.js";

const loader = new URL("../src/pi/sdk-bundle.js", import.meta.url).href;

test("virtual SDK module re-exports every namespace key, including non-identifiers and default", async () => {
	const key = Symbol.for("pix.sdk.bundle-modules");
	const namespace = { Plain: 1, "odd-name": 2, default: 3 };
	(globalThis as Record<symbol, unknown>)[key] = { spec: namespace };
	try {
		const source = virtualModuleSource("spec", namespace);
		const mod = await import(`data:text/javascript,${encodeURIComponent(source)}`);
		assert.deepEqual({ ...mod }, namespace);
	} finally {
		delete (globalThis as Record<symbol, unknown>)[key];
	}
});

// Process-global hooks: exercise them in a fresh Node process, as pix-rpc-entry does.
function probe(env: Record<string, string>): Record<string, unknown> {
	// Inside the project so the unbundled consumer resolves the SDK through node_modules.
	const parent = fileURLToPath(new URL("../../.pi/artifacts/acp-tests/", import.meta.url));
	mkdirSync(parent, { recursive: true });
	const dir = mkdtempSync(join(parent, "sdk-bundle-"));
	try {
		writeFileSync(join(dir, "package.json"), '{"type":"module"}');
		// A native .js importer, like a compiled Pix bundled extension.
		writeFileSync(join(dir, "consumer.js"), [
			'export { AgentSession } from "@earendil-works/pi-coding-agent";',
			'export { Agent, runToolCall } from "@earendil-works/pi-agent-core";',
			'export { Type } from "typebox";',
			'export const sdkUrl = import.meta.resolve("@earendil-works/pi-coding-agent");',
		].join("\n"));
		writeFileSync(join(dir, "main.mjs"), [
			`const { loadPixSdk } = await import(${JSON.stringify(loader)});`,
			"const { sdk, mode } = await loadPixSdk({ onFallback: (e) => { throw e; } });",
			`const consumer = await import(${JSON.stringify(pathToFileURL(join(dir, "consumer.js")).href)});`,
			'const modules = globalThis[Symbol.for("pix.sdk.bundle-modules")];',
			// Private lifecycle hooks used by pix-rpc-entry and question/recovery.ts.
			'const { strict: assert } = await import("node:assert");',
			'for (const name of ["_emit", "_handlePostAgentRun", "_runBeforeSettleBoundary", "_finishCancelledRetry",',
			'  "_flushPendingBashMessages", "_flushPendingCustomMessages", "_emitAgentSettled"])',
			'  assert.equal(typeof sdk.AgentSession.prototype[name], "function", `Missing AgentSession.${name}`);',
			'const core = modules?.["@earendil-works/pi-agent-core"] ?? consumer;',
			'for (const name of ["runWithLifecycle", "processEvents"])',
			'  assert.equal(typeof core.Agent.prototype[name], "function", `Missing Agent.${name}`);',
			'assert.equal(typeof core.runToolCall, "function", "Missing runToolCall");',
			"console.log(JSON.stringify({ mode, agentSession: consumer.AgentSession === sdk.AgentSession,",
			'  sdkUrl: consumer.sdkUrl.replace(/^.*\\/dist\\//, "dist/"),',
			'  core: modules ? consumer.Agent === modules["@earendil-works/pi-agent-core"].Agent : null,',
			"  typebox: modules ? consumer.Type === modules.typebox.Type : null }));",
		].join("\n"));
		const output = execFileSync(process.execPath, [join(dir, "main.mjs")], {
			cwd: fileURLToPath(new URL("..", import.meta.url)), env: { ...process.env, ...env }, encoding: "utf8",
		});
		return JSON.parse(output.trim().split("\n").at(-1) ?? "{}");
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
}

test("bundle mode gives native .js importers the SDK bundle's own instances", () => {
	assert.deepEqual(probe({ PIX_RPC_SDK: "" }), { mode: "bundle", agentSession: true, sdkUrl: "dist/bundle/index.js", core: true, typebox: true });
});

test("PIX_RPC_SDK=unbundled keeps the unbundled SDK without redirect", () => {
	// Without the redirect each importer resolves its nearest node_modules copy.
	const { agentSession: _layoutDependent, ...result } = probe({ PIX_RPC_SDK: "unbundled" });
	assert.deepEqual(result, { mode: "unbundled", sdkUrl: "dist/index.js", core: null, typebox: null });
});
