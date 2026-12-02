import { loadPiToolsSuiteConfig, type LoadPiToolsSuiteConfigOptions } from "../config.js";
import { PI_TOOLS_SUITE_MODULE_NAMES } from "../module-catalog.js";

export const TOOL_SEARCH_MODULE = "tool-search";
type Env = Record<string, string | undefined>;

/** Child profiles keep their explicit tool allowlist: no tool_search and no deferred tools. */
export function preservesToolSelection(env: Env = process.env): boolean {
	return [env.PI_MODEL_SUITABLE_TOOLS_PRESERVE_SELECTION, env.MODEL_SUITABLE_TOOLS_PRESERVE_SELECTION]
		.some((value) => /^(1|true|yes|on)$/i.test(value?.trim() ?? ""));
}

/** The config decision that loads the tool-search module, evaluated with the same layers. */
export function toolSearchEnabled(options: LoadPiToolsSuiteConfigOptions = {}): boolean {
	if (preservesToolSelection(options.env ?? process.env)) return false;
	const config = loadPiToolsSuiteConfig(PI_TOOLS_SUITE_MODULE_NAMES, { ensureUserConfig: false, ...options });
	return config.enabled && !config.disabledModules.includes(TOOL_SEARCH_MODULE);
}

/** Rarely used suite tools are deferred only while tool_search can load them. */
export function onDemandToolExposure(options?: LoadPiToolsSuiteConfigOptions): { exposure?: "deferred" } {
	return toolSearchEnabled(options) ? { exposure: "deferred" } : {};
}
