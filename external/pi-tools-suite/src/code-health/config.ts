import { existsSync, readFileSync } from "node:fs";
import { dirname, join, parse, resolve } from "node:path";
import { parse as parseJsonc } from "jsonc-parser";
import { getPiToolsSuiteUserConfigPath } from "../config.js";

export interface CodeHealthConfig {
	enabled: boolean;
	/** "auto" uses ast-grep when installed; "off" always uses the regex rules. */
	astGrep: "auto" | "off";
	astGrepPath: string;
	maxFileLines: number;
	maxFunctionLines: number;
	duplicateMinTokens: number;
	churnDays: number;
	topN: number;
	/** Extra gitignore-style exclusions, concatenated across config layers. */
	exclude: string[];
}

export const DEFAULT_CODE_HEALTH_CONFIG: Readonly<CodeHealthConfig> = Object.freeze({
	enabled: true,
	astGrep: "auto",
	astGrepPath: "ast-grep",
	maxFileLines: 500,
	maxFunctionLines: 80,
	duplicateMinTokens: 70,
	churnDays: 90,
	topN: 15,
	exclude: [],
});

const LIMITS: Record<"maxFileLines" | "maxFunctionLines" | "duplicateMinTokens" | "churnDays" | "topN", [number, number]> = {
	maxFileLines: [50, 100_000],
	maxFunctionLines: [10, 10_000],
	duplicateMinTokens: [20, 1_000],
	churnDays: [1, 3_650],
	topN: [1, 200],
};

function isRecord(value: unknown): value is Record<string, unknown> {
	return value !== null && typeof value === "object" && !Array.isArray(value);
}

function readJsonc(filePath: string): Record<string, unknown> {
	if (!existsSync(filePath)) return {};
	try {
		const parsed = parseJsonc(readFileSync(filePath, "utf8"));
		return isRecord(parsed) ? parsed : {};
	} catch {
		return {};
	}
}

function findProjectConfig(startDir: string): string | undefined {
	let dir = resolve(startDir);
	const root = parse(dir).root;
	while (true) {
		const candidate = join(dir, ".pi", "pi-tools-suite.jsonc");
		if (existsSync(candidate)) return candidate;
		if (dir === root) return undefined;
		const parent = dirname(dir);
		if (parent === dir) return undefined;
		dir = parent;
	}
}

/** Read the `codeHealth` section from the layered suite config (user, $PI_CONFIG_DIR, project). */
export function loadCodeHealthConfig(cwd: string, env: NodeJS.ProcessEnv = process.env, homeDir = env.HOME ?? ""): CodeHealthConfig {
	const config: CodeHealthConfig = { ...DEFAULT_CODE_HEALTH_CONFIG, exclude: [] };
	const layers = [getPiToolsSuiteUserConfigPath(homeDir)];
	if (env.PI_CONFIG_DIR) layers.push(join(env.PI_CONFIG_DIR, "pi-tools-suite.jsonc"));
	const projectConfig = findProjectConfig(cwd);
	if (projectConfig) layers.push(projectConfig);

	for (const filePath of layers) {
		const section = readJsonc(filePath).codeHealth;
		if (!isRecord(section)) continue;
		if (typeof section.enabled === "boolean") config.enabled = section.enabled;
		if (section.astGrep === "auto" || section.astGrep === "off") config.astGrep = section.astGrep;
		if (typeof section.astGrepPath === "string" && section.astGrepPath.trim()) config.astGrepPath = section.astGrepPath.trim();
		for (const [key, [min, max]] of Object.entries(LIMITS) as [keyof typeof LIMITS, [number, number]][]) {
			const value = section[key];
			if (typeof value === "number" && Number.isInteger(value) && value >= min && value <= max) config[key] = value;
		}
		if (Array.isArray(section.exclude)) {
			config.exclude.push(...section.exclude.filter((entry): entry is string => typeof entry === "string" && entry.trim().length > 0));
		}
	}
	return config;
}
