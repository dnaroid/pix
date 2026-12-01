import { readdirSync } from "node:fs";
import module from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

// The SDK bundle loads TypeScript extensions through jiti with VIRTUAL_MODULES,
// but jiti imports native ESM (.js/.mjs) with Node itself. Without this redirect
// those extensions resolve bare SDK specifiers to the unbundled dist and get a
// second AgentSession/SessionManager/pi-ai instance (registries, instanceof).
const SDK = "@earendil-works/pi-coding-agent";
const REGISTRY_KEY = "pix.sdk.bundle-modules";
const VIRTUAL_DIR = "pix-sdk-virtual";
// Unbundled SDK packages must keep their own graph if anything still loads them.
const SDK_INTERNAL = /\/node_modules\/@(?:earendil-works|mariozechner)\/pi-(?:coding-agent|ai|tui|agent-core)\//u;

/**
 * Loads the SDK for Pix RPC. Prefers the bundle so every in-process importer
 * shares one SDK instance; falls back to the unbundled dist when disabled or
 * when the installed bundle no longer matches the expected layout.
 * @param {{ onFallback?: (error: unknown) => void, env?: NodeJS.ProcessEnv }} [options]
 */
export async function loadPixSdk({ onFallback, env = process.env } = {}) {
	const unbundledIndex = import.meta.resolve(SDK);
	if (env.PIX_RPC_SDK !== "unbundled") {
		try {
			return { ...(await loadBundle(unbundledIndex)), mode: "bundle" };
		} catch (error) {
			onFallback?.(error);
		}
	}
	const sdk = await import(SDK);
	const { main } = await import(new URL("./main.js", unbundledIndex).href);
	return { sdk, main, mode: "unbundled" };
}

async function loadBundle(unbundledIndex) {
	if (typeof module.registerHooks !== "function") throw new Error("module.registerHooks is unavailable");
	const bundleDir = join(dirname(fileURLToPath(unbundledIndex)), "bundle");
	const chunks = readdirSync(join(bundleDir, "chunks")).filter((name) => /^virtual-modules-[\w-]+\.js$/u.test(name));
	if (chunks.length !== 1) throw new Error(`Expected one SDK virtual-modules chunk, found ${chunks.length}`);
	const indexUrl = pathToFileURL(join(bundleDir, "index.js")).href;
	const sdk = await import(indexUrl);
	const { VIRTUAL_MODULES: modules } = await import(pathToFileURL(join(bundleDir, "chunks", chunks[0])).href);
	if (!modules || typeof sdk.main !== "function" || modules[SDK]?.AgentSession !== sdk.AgentSession) {
		throw new Error("SDK bundle does not expose its own module instances");
	}
	installBundleRedirect(modules, { indexUrl, virtualBase: pathToFileURL(join(bundleDir, VIRTUAL_DIR) + "/").href });
	return { sdk, main: sdk.main };
}

/** Exported for tests. Process-global: install once, before any SDK importer. */
export function installBundleRedirect(modules, { indexUrl, virtualBase }) {
	globalThis[Symbol.for(REGISTRY_KEY)] = modules;
	const targets = new Map();
	const virtual = new Map();
	for (const spec of Object.keys(modules)) {
		// The real index keeps import.meta.resolve()/createRequire() consumers on a file path.
		const url = modules[spec] === modules[SDK] ? indexUrl : new URL(`${encodeURIComponent(spec)}.js`, virtualBase).href;
		targets.set(spec, url);
		if (url !== indexUrl) virtual.set(url, spec);
	}
	return module.registerHooks({
		resolve(specifier, context, nextResolve) {
			const url = targets.get(specifier);
			if (url === undefined || SDK_INTERNAL.test(context.parentURL ?? "")) return nextResolve(specifier, context);
			return { url, format: "module", shortCircuit: true };
		},
		load(url, context, nextLoad) {
			const spec = virtual.get(url);
			if (spec === undefined) return nextLoad(url, context);
			return { format: "module", source: virtualModuleSource(spec, modules[spec]), shortCircuit: true };
		},
	});
}

/** Re-export a namespace object by name; string export names cover any key. */
export function virtualModuleSource(spec, namespace) {
	const lines = [`const m = globalThis[Symbol.for(${JSON.stringify(REGISTRY_KEY)})][${JSON.stringify(spec)}];`];
	const names = Object.keys(namespace).map((name, index) => {
		lines.push(`const v${index} = m[${JSON.stringify(name)}];`);
		return `v${index} as ${name === "default" ? "default" : JSON.stringify(name)}`;
	});
	if (names.length) lines.push(`export { ${names.join(", ")} };`);
	return lines.join("\n");
}
