import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { ModelRuntime, readStoredCredential } from "@earendil-works/pi-coding-agent";
import { AGY_CLI_CHANGE_LIST, AGY_CLI_VERSION } from "@cortexkit/antigravity-auth-core";
import { formatCompactProgressBar } from "../../context-progress-bar.js";
import { APP_ICONS } from "../icons.js";
import { readClaudeCodeUsageIdentity, readClaudeCodeUsageToken } from "./claude-code-usage-auth.js";
import { modelUsageAuthPath, withModelUsageAuthScope } from "./model-usage-auth-scope.js";
import { anthropicResetCreditsFromResponse, openAIResetCreditsFromResponse } from "./model-usage-reset-credits.js";

export { anthropicResetCreditsFromResponse, openAIResetCreditsFromResponse } from "./model-usage-reset-credits.js";

const OPENAI_USAGE_URL = "https://chatgpt.com/backend-api/wham/usage";
const OPENAI_RESET_CREDITS_URL = "https://chatgpt.com/backend-api/wham/rate-limit-reset-credits";
const ANTHROPIC_USAGE_URL = "https://api.anthropic.com/api/oauth/usage";
const ANTHROPIC_RESET_CREDITS_URL = `${ANTHROPIC_USAGE_URL}?cedar_ember=1&skip_spend=1`;
// Grants are CLI-surface gated. Keep the verified compatibility version and
// identify Pix explicitly; ordinary usage retains its existing client identity.
const ANTHROPIC_RESET_CREDITS_USER_AGENT = "claude-cli/2.1.283 (external, cli, client-app/pi-ui-extend)";
const ANTHROPIC_OAUTH_BETA = "oauth-2025-04-20";
const ZAI_QUOTA_URL = "https://api.z.ai/api/monitor/usage/quota/limit";
const ZHIPU_QUOTA_URL = "https://bigmodel.cn/api/monitor/usage/quota/limit";
const GOOGLE_ANTIGRAVITY_ENDPOINT_DAILY = "https://daily-cloudcode-pa.googleapis.com";
const GOOGLE_ANTIGRAVITY_ENDPOINT_PROD = "https://cloudcode-pa.googleapis.com";
const GOOGLE_ANTIGRAVITY_ENDPOINTS = [GOOGLE_ANTIGRAVITY_ENDPOINT_DAILY, GOOGLE_ANTIGRAVITY_ENDPOINT_PROD] as const;
const GOOGLE_TOKEN_REFRESH_URL = "https://oauth2.googleapis.com/token";
// The server gates newer model routes on the client version in this User-Agent
// (Gemini 4 Hydrogen/Helium answer 404/429 for cli/1.1.24, 200 from cli/1.5.x),
// so the quota widget must present the same identity as the pi-tools-suite
// provider. Both import it from @cortexkit/antigravity-auth-core.
const REQUEST_TIMEOUT_MS = 10_000;
const DAY_SECONDS = 86_400;
const HOUR_SECONDS = 3_600;
const DEFAULT_ANTIGRAVITY_PROJECT_ID = "rising-fact-p41fc";

function normalizeGoogleAntigravityPlatform(platform = process.platform): string {
	return platform === "win32" ? "windows" : platform || "unknown";
}

function normalizeGoogleAntigravityArch(arch = process.arch): string {
	if (arch === "x64") return "amd64";
	if (arch === "ia32") return "386";
	return arch || "unknown";
}

function buildGoogleAntigravityUserAgent(): string {
	return `antigravity/cli/${AGY_CLI_VERSION} (aidev_client; os_type=${normalizeGoogleAntigravityPlatform()}; arch=${normalizeGoogleAntigravityArch()}; cl=${AGY_CLI_CHANGE_LIST}; auth_method=consumer)`;
}

function getPiAuthPath(): string {
	return modelUsageAuthPath();
}

const OPENAI_QUOTA_PROVIDERS = new Set(["openai", "openai-codex"]);
const ZHIPU_QUOTA_PROVIDERS = new Set(["zai", "zhipuai-coding-plan"]);
const ANTIGRAVITY_QUOTA_PROVIDERS = new Set(["antigravity", "google-antigravity"]);
const ANTHROPIC_QUOTA_PROVIDERS = new Set(["anthropic"]);
const CLAUDE_CODE_PROVIDER = "pi-claude-code-provider";

type BaseModelUsageDescriptor = {
	readonly modelKey: string;
};

export type ModelUsageDescriptor = BaseModelUsageDescriptor & ({
	readonly kind: "openai" | "zhipu" | "anthropic" | "claude-code";
} | {
	readonly kind: "google-antigravity";
	readonly quotaModelKey: string;
	readonly quotaModelCandidates?: readonly string[];
	readonly account?: AntigravityQuotaAccount;
	readonly accounts?: readonly AntigravityQuotaAccount[];
});

export type ModelUsageLimitWindow = {
	readonly remainingPercent: number;
	readonly resetAt: number;
	readonly windowSeconds: number;
	/** Placeholder for an unused subscription window; not evidence of a new reset. */
	readonly resetAtEstimated?: boolean;
	readonly hasKnownWindowDuration?: boolean;
	/** Short display label for header-derived windows, e.g. `RPM`/`TPM`. */
	readonly label?: string;
};

export type ModelUsageResetCredit = {
	readonly title: string;
	/** Resets remaining in a grant. Omitted for single-use Codex credit rows. */
	readonly count?: number;
	/** Exact local-displayable expiry instant in Unix milliseconds, when supplied by the backend. */
	readonly expiresAt?: number;
};

export type ModelUsageStatus = {
	readonly modelKey: string;
	readonly provider: "openai" | "zhipu" | "google-antigravity" | "anthropic";
	readonly updatedAt: number;
	readonly accountEmail?: string;
	readonly weekly?: ModelUsageLimitWindow;
	readonly hourly?: ModelUsageLimitWindow;
	/** Banked account-level resets, separate from ordinary quota-window resets. */
	readonly resetCredits?: readonly ModelUsageResetCredit[];
	/** Backend total; detail rows may be capped or unavailable. */
	readonly resetCreditsAvailableCount?: number;
	/** Provider response-header window: the single most limiting Anthropic API-key bucket (RPM/TPM/ITPM/OTPM). */
	readonly rateWindows?: readonly ModelUsageLimitWindow[];
	/**
	 * Cached (not current) quota: the last successful windows retained through
	 * a transiently absent Claude Code credential. Each window is kept only
	 * until its own reset and must always be displayed as stale, never as a
	 * fresh observation.
	 */
	readonly stale?: true;
};

type OpenAIAuthData = {
	type: string;
	access?: string;
	refresh?: string;
	expires?: number;
	email?: string;
};

type AuthData = {
	openai?: OpenAIAuthData;
	"zai-coding-plan"?: { type: string; key?: string };
	"zhipuai-coding-plan"?: { type: string; key?: string };
};

type PiAuthCredential = {
	type?: string;
	access?: string;
	refresh?: string;
	expires?: number;
	key?: string;
	email?: string;
	clientId?: string;
	clientSecret?: string;
	googleClientId?: string;
	googleClientSecret?: string;
	oauthClient?: { clientId?: string; clientSecret?: string };
	accounts?: AntigravityStoredAccount[];
	activeIndex?: number;
};

type PiAuthData = Record<string, PiAuthCredential | undefined>;

type RateLimitWindow = {
	used_percent: number;
	limit_window_seconds: number;
	reset_after_seconds: number;
};

type OpenAIRateLimit = {
	allowed?: boolean;
	limit_reached: boolean;
	primary_window: RateLimitWindow;
	secondary_window: RateLimitWindow | null;
};

type OpenAIAdditionalRateLimit = {
	limit_name: string;
	metered_feature?: string;
	rate_limit: OpenAIRateLimit | null;
};

export type AccountUsageLimitWindow = {
	readonly label: string;
	readonly remainingPercent: number;
	readonly resetAt: number;
	readonly windowSeconds: number;
	readonly used?: number;
	readonly limit?: number;
};

export type AccountUsageReport = {
	readonly openai?: {
		readonly account: string;
		readonly planType?: string;
		readonly windows: readonly AccountUsageLimitWindow[];
		readonly limitReached: boolean;
		readonly additionalLimits?: readonly {
			readonly name: string;
			readonly meteredFeature?: string;
			readonly windows: readonly AccountUsageLimitWindow[];
			readonly limitReached: boolean;
		}[];
		readonly error?: string;
	};
	readonly zai?: {
		readonly account: string;
		readonly windows: readonly AccountUsageLimitWindow[];
		readonly mcp?: AccountUsageLimitWindow;
		readonly error?: string;
	};
	readonly anthropic?: {
		readonly account: string;
		readonly windows: readonly AccountUsageLimitWindow[];
		readonly limitReached: boolean;
		readonly error?: string;
	};
	readonly googleAccounts: readonly {
		readonly account: string;
		readonly windows: readonly AccountUsageLimitWindow[];
		readonly limitReached: boolean;
		readonly error?: string;
	}[];
	readonly generatedAt: number;
};

type AnthropicUsageWindow = {
	utilization?: number | null;
	resets_at?: string | null;
};

export type AnthropicUsageResponse = {
	cedar_ember?: unknown;
	five_hour?: AnthropicUsageWindow | null;
	seven_day?: AnthropicUsageWindow | null;
	seven_day_opus?: AnthropicUsageWindow | null;
	seven_day_sonnet?: AnthropicUsageWindow | null;
};

export type OpenAIUsageResponse = {
	rate_limit_reset_credits?: { available_count: number } | null;
	plan_type: string;
	rate_limit: OpenAIRateLimit | null;
	additional_rate_limits?: OpenAIAdditionalRateLimit[];
};

/** Fields consumed from the backend details response (not the app-server seconds-based API). */
type OpenAIResetCredit = {
	id?: string;
	status?: string;
	expires_at?: string | null;
	title?: string | null;
};

export type OpenAIResetCreditsResponse = {
	credits?: OpenAIResetCredit[];
	available_count?: number;
};

type JwtPayload = {
	sub?: string;
	email?: string;
	"https://api.openai.com/auth"?: {
		chatgpt_account_id?: string;
		email?: string;
	};
};

type AntigravityStoredAccount = {
	email?: string;
	refreshToken?: string;
	refresh?: string;
	projectId?: string;
	managedProjectId?: string;
	enabled?: boolean;
	clientId?: string;
	clientSecret?: string;
	googleClientId?: string;
	googleClientSecret?: string;
	oauthClient?: { clientId?: string; clientSecret?: string };
	cachedQuota?: AntigravityCachedQuota;
	cachedQuotaUpdatedAt?: number;
};

type GoogleOAuthClientCredentials = { clientId: string; clientSecret?: string };

type AntigravityCachedQuotaBucket = {
	remainingFraction?: number;
	resetTime?: string;
	modelCount?: number;
};

type AntigravityCachedQuota = Record<string, AntigravityCachedQuotaBucket | undefined>;

type AntigravityQuotaAccount = {
	readonly email?: string;
	readonly refreshToken: string;
	readonly accessToken?: string;
	readonly clientId?: string;
	readonly clientSecret?: string;
	readonly cachedQuota?: AntigravityCachedQuota;
	readonly cachedQuotaUpdatedAt?: number;
	readonly projectId: string;
	readonly managedProjectId?: string;
	readonly accountIndex?: number;
	readonly accountCount?: number;
	readonly cacheKey: string;
};

type GoogleQuotaResponse = {
	models: Record<string, {
		quotaInfo?: {
			remainingFraction?: number;
			resetTime?: string;
		};
	}>;
	readonly source?: "cached";
};

type GoogleQuotaSummaryBucket = {
	readonly bucketId?: string;
	readonly window?: "5h" | "weekly" | string;
	readonly remainingFraction?: number;
	readonly resetTime?: string;
};

type GoogleQuotaSummaryResponse = {
	readonly groups?: readonly {
		readonly buckets?: readonly GoogleQuotaSummaryBucket[];
	}[];
};

type GoogleAntigravityQuotaPool = "gemini" | "non-gemini";
type GoogleAntigravityModelWindows = {
	hourly?: ModelUsageLimitWindow;
	weekly?: ModelUsageLimitWindow;
	legacy?: ModelUsageLimitWindow;
};

export function modelUsageDescriptor(model: { provider: string; id: string; name?: string | undefined } | undefined, thinkingLevel?: string): ModelUsageDescriptor | undefined {
	if (!model) return undefined;

	const provider = model.provider.toLowerCase();
	if (OPENAI_QUOTA_PROVIDERS.has(provider)) {
		return { kind: "openai", modelKey: `${model.provider}/${model.id}` };
	}

	if (ZHIPU_QUOTA_PROVIDERS.has(provider)) {
		return { kind: "zhipu", modelKey: `${model.provider}/${model.id}` };
	}

	if (ANTHROPIC_QUOTA_PROVIDERS.has(provider)) {
		return { kind: "anthropic", modelKey: `${model.provider}/${model.id}` };
	}
	if (provider === CLAUDE_CODE_PROVIDER) {
		return { kind: "claude-code", modelKey: `${model.provider}/${model.id}` };
	}

	if (ANTIGRAVITY_QUOTA_PROVIDERS.has(provider)) {
		const quotaModelKey = resolveAntigravityQuotaModelKey(model, thinkingLevel);
		if (!quotaModelKey) return undefined;
		const quotaModelCandidates = antigravityQuotaModelCandidates(quotaModelKey, thinkingLevel);

		return {
			kind: "google-antigravity",
			modelKey: `${model.provider}/${model.id}`,
			quotaModelKey,
			...(quotaModelCandidates.length > 1 ? { quotaModelCandidates } : {}),
		};
	}

	return undefined;
}

/**
 * Local-only Claude Code credential probe (see the auth module). Re-exported
 * here because quota polling and the ACP shared-module boundary consume it
 * from this module.
 */
export { claudeCodeCredentialAvailable } from "./claude-code-usage-auth.js";

export async function queryModelUsageStatus(descriptor: ModelUsageDescriptor, options: { freshOnly?: boolean; agentDir?: string } = {}): Promise<ModelUsageStatus | undefined> {
	return withModelUsageAuthScope(options.agentDir, () => queryScopedModelUsageStatus(descriptor, options.freshOnly));
}

async function queryScopedModelUsageStatus(descriptor: ModelUsageDescriptor, freshOnly?: boolean): Promise<ModelUsageStatus | undefined> {
	switch (descriptor.kind) {
		case "openai":
			return await queryOpenAIModelUsage(descriptor.modelKey);
		case "zhipu":
			return await queryZhipuModelUsage(descriptor.modelKey);
		case "anthropic":
			return await queryAnthropicModelUsage(descriptor.modelKey);
		case "claude-code": {
			const accessToken = await readClaudeCodeUsageToken();
			if (!accessToken) return undefined;
			return await queryAnthropicUsageStatus(accessToken, descriptor.modelKey);
		}
		case "google-antigravity":
			return await queryGoogleAntigravityModelUsage(descriptor, freshOnly);
	}
}

/** Local-only identity of the credentials the quota resolver actually selects. Never refreshes OAuth. */
export async function modelUsageCacheIdentity(descriptor: ModelUsageDescriptor): Promise<string | undefined> {
	let identity: unknown;
	switch (descriptor.kind) {
		case "openai": {
			const auth = await readOpenAIAuth();
			if (auth?.type === "oauth" && auth.access) {
				const account = getAccountIdFromJwt(auth.access);
				const user = parseJwt(auth.access)?.sub || openAIAccountEmailFromJwt(auth.access);
				identity = typeof account === "string" && account && typeof user === "string" && user
					? [account, user] : auth.refresh ?? auth.access;
			}
			break;
		}
		case "anthropic": {
			const auth = (await readPiAuth()).anthropic;
			// Avoid getAuth for stored OAuth: it may refresh an expired token.
			if (auth?.type === "oauth") identity = auth.refresh || auth.access;
			else {
				const token = await resolvePiAuthToken("anthropic");
				if (token && isAnthropicOAuthToken(token)) identity = token;
			}
			break;
		}
		case "claude-code": identity = await readClaudeCodeUsageIdentity(); break;
		case "zhipu": identity = await readZhipuApiKey(); break;
		case "google-antigravity": {
			const accounts = await readAllAntigravityQuotaAccounts(descriptor.modelKey);
			if (accounts.length) identity = accounts.map((account) => JSON.stringify([account.refreshToken, account.projectId, account.clientId])).sort();
			break;
		}
	}
	return identity === undefined ? undefined : createHash("sha256")
		.update(JSON.stringify(["pix-usage-identity-v1", getPiAuthPath(), descriptor.kind, identity])).digest("hex");
}

export async function queryAccountUsageReport(now = Date.now()): Promise<AccountUsageReport> {
	const [openai, anthropic, zai, googleAccounts] = await Promise.all([
		queryOpenAIAccountUsage(now),
		queryAnthropicAccountUsage(now),
		queryZaiAccountUsage(now),
		queryGoogleAntigravityAccountUsage(now),
	]);

	return {
		...(openai ? { openai } : {}),
		...(anthropic ? { anthropic } : {}),
		...(zai ? { zai } : {}),
		googleAccounts,
		generatedAt: now,
	};
}

export function formatAccountUsageReport(report: AccountUsageReport, now = report.generatedAt): string {
	const lines: string[] = [];

	if (report.openai) {
		lines.push("OpenAI Account Quota", "", `Account:        ${report.openai.account}${report.openai.planType ? ` (${report.openai.planType})` : ""}`, "");
		if (report.openai.error) lines.push(`Unavailable: ${report.openai.error}`);
		else {
			for (const window of report.openai.windows) lines.push(...formatProviderWindow(window, now, 30));
			if (report.openai.limitReached) lines.push("", "⚠️ Rate limit reached!");
			for (const limit of report.openai.additionalLimits ?? []) {
				lines.push(`Additional limit: ${limit.name}`);
				if (limit.meteredFeature) lines.push(`Metered feature:  ${limit.meteredFeature}`);
				lines.push("");
				for (const window of limit.windows) lines.push(...formatProviderWindow(window, now, 30));
				if (limit.limitReached) lines.push("", "⚠️ Rate limit reached!");
			}
		}
		lines.push("");
	}

	if (report.anthropic) {
		lines.push("Anthropic Account Quota", "", `Account:        ${report.anthropic.account}`, "");
		if (report.anthropic.error) lines.push(`Unavailable: ${report.anthropic.error}`);
		else {
			for (const window of report.anthropic.windows) lines.push(...formatProviderWindow(window, now, 30));
			if (report.anthropic.limitReached) lines.push("", "⚠️ Rate limit reached!");
		}
		lines.push("");
	}

	if (report.zai) {
		lines.push("Z.ai Account Quota", "", `Account:        ${report.zai.account} (Z.ai)`, "");
		if (report.zai.error) lines.push(`Unavailable: ${report.zai.error}`);
		else {
			for (const window of report.zai.windows) lines.push(...formatProviderWindow(window, now, 30));
			if (report.zai.mcp) {
				lines.push("MCP monthly quota");
				lines.push(`${formatQuotaBar(report.zai.mcp.remainingPercent, 30)} ${report.zai.mcp.remainingPercent}% remaining`);
				if (report.zai.mcp.used !== undefined && report.zai.mcp.limit !== undefined) {
					lines.push(`Used: ${report.zai.mcp.used.toLocaleString()} / ${report.zai.mcp.limit.toLocaleString()}`);
				}
			}
		}
		lines.push("");
	}

	if (report.googleAccounts.length > 0) {
		lines.push("Google Cloud Account Quota", "");
		for (const account of report.googleAccounts) {
			lines.push(account.account, "");
			if (account.error) lines.push(`Unavailable: ${account.error}`);
			else {
				for (const window of account.windows) {
					lines.push(`${window.label.padEnd(14)} ${formatDurationShort(window.resetAt, now).padEnd(7)} ${formatQuotaBar(window.remainingPercent, 20)} ${window.remainingPercent}%`);
				}
				if (account.limitReached) lines.push("", "⚠️ Rate limit reached!");
			}
			lines.push("");
		}
	}

	return lines.join("\n").trimEnd();
}

export function formatModelUsageStatusLabel(status: ModelUsageStatus | undefined, now = Date.now()): string {
	const live = liveStaleModelUsage(status, now);
	if (!live) return "";

	const parts: string[] = [];
	if (live.hourly) parts.push(formatUsageWindow(live.hourly, now));
	if (live.weekly) parts.push(formatUsageWindow(live.weekly, now));
	for (const window of live.rateWindows ?? []) parts.push(formatUsageWindow(window, now));
	const limitsLabel = parts.join(" • ");
	const label = live.accountEmail && limitsLabel ? `${live.accountEmail} ${limitsLabel}` : limitsLabel;
	// Cached percentages are never presented as current: the marker stays
	// visible as long as any stale window is displayed.
	return live.stale ? `${APP_ICONS.timerSand} stale ${label}` : label;
}

export function modelUsageRemainingPercent(status: ModelUsageStatus | undefined, now = Date.now()): number | undefined {
	const live = liveStaleModelUsage(status, now);
	if (!live) return undefined;

	const values: number[] = [];
	if (live.weekly) values.push(live.weekly.remainingPercent);
	if (live.hourly) values.push(live.hourly.remainingPercent);
	for (const window of live.rateWindows ?? []) values.push(window.remainingPercent);
	return values.length > 0 ? Math.min(...values) : undefined;
}

/**
 * Retain the last observed quota windows as explicitly stale cache until a
 * fresh observation replaces them. Passing reset does not prove a refill.
 */
export function markModelUsageStale(status: ModelUsageStatus | undefined, _now = Date.now()): ModelUsageStatus | undefined {
	if (!status) return undefined;
	if (!status.hourly && !status.weekly) return undefined;
	// Banked credits can be spent externally; do not carry them as fresh data
	// through credential absence, even while cached quota windows survive.
	const { resetCredits: _credits, resetCreditsAvailableCount: _count, ...quota } = status;
	return {
		...quota,
		stale: true,
	};
}

/**
 * Display view of a quota snapshot. Fresh statuses pass through unchanged;
 * stale windows remain visible at their original values and reset times.
 */
export function liveStaleModelUsage(status: ModelUsageStatus | undefined, now = Date.now()): ModelUsageStatus | undefined {
	if (!status?.stale) return status;
	return markModelUsageStale(status, now);
}

export function openAIUsageStatusFromResponse(
	data: OpenAIUsageResponse,
	modelKey: string,
	now = Date.now(),
	resetCredits: readonly ModelUsageResetCredit[] = [],
	resetCreditsAvailableCount?: number,
): ModelUsageStatus | undefined {
	const rateLimit = selectOpenAIRateLimitForModel(data, modelKey);
	const windows = rateLimit
		? [rateLimit.primary_window, rateLimit.secondary_window].filter(isRateLimitWindow)
		: [];
	const weekly = selectWeeklyWindow(windows);
	const hourly = selectHourlyWindow(windows);
	if (!weekly && !hourly && resetCredits.length === 0 && !resetCreditsAvailableCount) return undefined;

	return {
		modelKey,
		provider: "openai",
		updatedAt: now,
		...(weekly ? { weekly: modelUsageWindow(weekly, now) } : {}),
		...(hourly ? { hourly: modelUsageWindow(hourly, now) } : {}),
		...(resetCredits.length > 0 ? { resetCredits } : {}),
		...(resetCreditsAvailableCount === undefined ? {} : { resetCreditsAvailableCount }),
	};
}

function openAIResetCreditsCount(data: unknown): number | undefined {
	if (!data || typeof data !== "object" || !("available_count" in data)) return undefined;
	const count = data.available_count;
	return typeof count === "number" && Number.isSafeInteger(count) && count >= 0 ? count : undefined;
}

async function queryOpenAIModelUsage(modelKey: string): Promise<ModelUsageStatus | undefined> {
	// A Codex model uses Pi's credential, never a different application's login.
	let authData = modelKey.toLowerCase().startsWith("openai-codex/")
		? (await readPiAuth())["openai-codex"]
		: await readOpenAIAuth();
	if (!authData || authData.type !== "oauth" || !authData.access) return undefined;
	if (isExpired(authData)) authData = await refreshOpenAICodexAuth();
	if (!authData.access) throw new Error("OpenAI Codex OAuth refresh returned no access token");

	const now = Date.now();
	const [usage, resetDetails] = await Promise.all([
		fetchOpenAIUsage(authData.access),
		// Reset credits are supplementary UI data. A transient 404/429/5xx or
		// schema rollout must never hide the ordinary quota snapshot.
		fetchOpenAIResetCredits(authData.access)
			.catch(() => undefined),
	]);
	const allCredits = openAIResetCreditsFromResponse(resetDetails, Number.NEGATIVE_INFINITY);
	const liveCredits = allCredits.filter((credit) => credit.expiresAt === undefined || credit.expiresAt > now);
	const count = openAIResetCreditsCount(resetDetails) ?? openAIResetCreditsCount(usage.rate_limit_reset_credits);
	// Details can be capped. Preserve the server total, subtracting only known
	// expirations; never manufacture expiry rows for undisclosed credits.
	const availableCount = count === undefined ? undefined : Math.max(0, count - (allCredits.length - liveCredits.length));
	const resetCredits = availableCount === undefined ? liveCredits : liveCredits.slice(0, availableCount);
	return openAIUsageStatusFromResponse(usage, modelKey, now, resetCredits, availableCount);
}

async function queryOpenAIAccountUsage(now: number): Promise<AccountUsageReport["openai"] | undefined> {
	let authData = await readOpenAIAuth();
	if (!authData || authData.type !== "oauth" || !authData.access) return undefined;

	try {
		if (isExpired(authData)) authData = await refreshOpenAICodexAuth();
		if (!authData.access) throw new Error("OpenAI Codex OAuth refresh returned no access token");
		const usage = await fetchOpenAIUsage(authData.access);
		const windows = [usage.rate_limit?.primary_window, usage.rate_limit?.secondary_window]
			.filter(isRateLimitWindow)
			.map((window) => accountWindowFromRateLimit(window, now));
		const additionalLimits = (usage.additional_rate_limits ?? [])
			.filter((limit): limit is OpenAIAdditionalRateLimit & { rate_limit: OpenAIRateLimit } => !!limit.rate_limit)
			.map((limit) => ({
				name: limit.limit_name,
				...(limit.metered_feature ? { meteredFeature: limit.metered_feature } : {}),
				windows: [limit.rate_limit.primary_window, limit.rate_limit.secondary_window]
					.filter(isRateLimitWindow)
					.map((window) => accountWindowFromRateLimit(window, now)),
				limitReached: limit.rate_limit.limit_reached === true,
			}));

		return {
			account: accountLabelFromOpenAIAuth(authData),
			...(usage.plan_type ? { planType: usage.plan_type } : {}),
			windows,
			limitReached: usage.rate_limit?.limit_reached === true,
			...(additionalLimits.length > 0 ? { additionalLimits } : {}),
		};
	} catch (error) {
		return {
			account: accountLabelFromOpenAIAuth(authData),
			windows: [],
			limitReached: false,
			error: error instanceof Error ? error.message : String(error),
		};
	}
}

async function refreshOpenAICodexAuth(): Promise<OpenAIAuthData> {
	return await refreshPiOAuthCredential("openai-codex", "OpenAI Codex");
}

async function refreshPiOAuthCredential(provider: string, label: string): Promise<OpenAIAuthData> {
	// Delegate to pi core so refresh-token rotation is persisted under the same
	// cross-process auth.json lock used by model requests.
	const modelRuntime = await ModelRuntime.create({
		authPath: getPiAuthPath(),
		allowModelNetwork: false,
	});
	let resolvedAuth: Awaited<ReturnType<ModelRuntime["getAuth"]>>;
	try {
		resolvedAuth = await modelRuntime.getAuth(provider);
	} catch (error) {
		throw new Error(`${label} OAuth token refresh failed`, { cause: error });
	}
	const credential = readStoredCredential(provider, getPiAuthPath()) as PiAuthCredential | undefined;
	const access = resolvedAuth?.auth.apiKey ?? credential?.access;
	if (!access || credential?.type !== "oauth" || !credential.access || isExpired(credential)) {
		throw new Error(`${label} OAuth token refresh failed`);
	}

	return {
		type: "oauth",
		access: credential.access,
		...(credential.refresh === undefined ? {} : { refresh: credential.refresh }),
		...(credential.expires === undefined ? {} : { expires: credential.expires }),
		...(credential.email === undefined ? {} : { email: credential.email }),
	};
}

async function readOpenAIAuth(): Promise<OpenAIAuthData | undefined> {
	const authData = await readOpenCodeAuth();
	const piAuth = await readPiAuth();

	const piOpenAI = piAuth["openai-codex"];
	if ((!authData.openai || isExpired(authData.openai)) && piOpenAI?.type === "oauth" && piOpenAI.access) {
		const credential: OpenAIAuthData = {
			type: "oauth",
			access: piOpenAI.access,
		};
		if (piOpenAI.refresh) credential.refresh = piOpenAI.refresh;
		if (typeof piOpenAI.expires === "number") credential.expires = piOpenAI.expires;
		if (piOpenAI.email) credential.email = piOpenAI.email;
		authData.openai = credential;
	}

	return authData.openai;
}

/**
 * Request headers for ChatGPT/Codex `wham` usage endpoints from the same
 * subscription login as the account usage report (refreshed via Pi core when
 * expired). `undefined` when no OAuth login exists; throws when refresh fails.
 */
export async function resolveOpenAIUsageHeaders(): Promise<Record<string, string> | undefined> {
	let authData = await readOpenAIAuth();
	if (!authData || authData.type !== "oauth" || !authData.access) return undefined;
	if (isExpired(authData)) authData = await refreshOpenAICodexAuth();
	if (!authData.access) throw new Error("OpenAI Codex OAuth refresh returned no access token");
	return { ...openAIRequestHeaders(authData.access), Accept: "application/json" };
}

/** Request headers for the Z.ai monitor API, or `undefined` without a coding-plan key. */
export async function resolveZaiUsageHeaders(): Promise<Record<string, string> | undefined> {
	const apiKey = await readZhipuApiKey();
	if (!apiKey) return undefined;
	return { Authorization: apiKey, "Content-Type": "application/json", "Accept-Language": "en-US,en", "User-Agent": "pi-ui-extend/0.1.0" };
}

function accountLabelFromOpenAIAuth(authData: OpenAIAuthData): string {
	return authData.email || (authData.access ? openAIAccountEmailFromJwt(authData.access) : undefined) || "OpenAI";
}

async function readOpenCodeAuth(): Promise<AuthData> {
	try {
		const path = process.env.NODE_ENV === "test" ? process.env.PI_TOOLS_SUITE_TEST_OPENCODE_AUTH_PATH : join(homedir(), ".local/share/opencode/auth.json");
		if (!path) return {};
		const content = await readFile(path, "utf8");
		return JSON.parse(content) as AuthData;
	} catch {
		return {};
	}
}

async function readPiAuth(): Promise<PiAuthData> {
	try {
		const content = await readFile(getPiAuthPath(), "utf8");
		return JSON.parse(content) as PiAuthData;
	} catch {
		return {};
	}
}

function isExpired(credential: { expires?: number } | undefined): boolean {
	return typeof credential?.expires === "number" && credential.expires < Date.now();
}

// ---------------------------------------------------------------------------
// Anthropic (Claude Pro/Max OAuth) quota
// ---------------------------------------------------------------------------

const ANTHROPIC_FIVE_HOUR_SECONDS = 5 * HOUR_SECONDS;
const ANTHROPIC_SEVEN_DAY_SECONDS = 7 * DAY_SECONDS;

export function anthropicUsageStatusFromResponse(
	data: AnthropicUsageResponse,
	modelKey: string,
	now = Date.now(),
): ModelUsageStatus | undefined {
	const hourly = anthropicUsageWindow(data.five_hour, ANTHROPIC_FIVE_HOUR_SECONDS, now);
	const modelWeekly = anthropicModelWeeklyWindow(data, modelKey);
	const weekly = [anthropicUsageWindow(data.seven_day, ANTHROPIC_SEVEN_DAY_SECONDS, now), anthropicUsageWindow(modelWeekly, ANTHROPIC_SEVEN_DAY_SECONDS, now)]
		.filter((window): window is ModelUsageLimitWindow => window !== undefined)
		.sort((a, b) => a.remainingPercent - b.remainingPercent)[0];
	const resetCredits = anthropicResetCreditsFromResponse(data.cedar_ember, now);
	if (!weekly && !hourly && !resetCredits.length) return undefined;

	return {
		modelKey,
		provider: "anthropic",
		updatedAt: now,
		...(resetCredits.length ? { resetCredits, resetCreditsAvailableCount: resetCredits.reduce((total, credit) => total + (credit.count ?? 1), 0) } : {}),
		...(weekly ? { weekly } : {}),
		...(hourly ? { hourly } : {}),
	};
}

function anthropicModelWeeklyWindow(data: AnthropicUsageResponse, modelKey: string): AnthropicUsageWindow | null | undefined {
	const modelId = modelKey.toLowerCase();
	if (modelId.includes("opus")) return data.seven_day_opus;
	if (modelId.includes("sonnet")) return data.seven_day_sonnet;
	return undefined;
}

function anthropicUsageWindow(
	window: AnthropicUsageWindow | null | undefined,
	windowSeconds: number,
	now: number,
): ModelUsageLimitWindow | undefined {
	if (!window || typeof window.utilization !== "number" || !Number.isFinite(window.utilization)) return undefined;
	// An unused window has no reset time yet; it starts on the next request.
	const resetAt = window.resets_at ? parseResetTime(window.resets_at, now) : now + windowSeconds * 1000;
	return {
		remainingPercent: clampPercent(Math.round(100 - window.utilization)),
		resetAt,
		...(!window.resets_at ? { resetAtEstimated: true } : {}),
		windowSeconds,
		hasKnownWindowDuration: true,
	};
}

async function queryAnthropicModelUsage(modelKey: string): Promise<ModelUsageStatus | undefined> {
	const accessToken = await readAnthropicAccessToken();
	if (!accessToken) return undefined;

	return await queryAnthropicUsageStatus(accessToken, modelKey);
}

async function queryAnthropicUsageStatus(accessToken: string, modelKey: string): Promise<ModelUsageStatus | undefined> {
	const usage = await fetchAnthropicUsage(accessToken);
	// Plain usage can return null even when the flagged variant has details.
	// Keep the ordinary quota windows independent of that supplementary read.
	if (usage.cedar_ember == null) {
		const controller = new AbortController();
		const timeout = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
		try {
			const response = await fetch(ANTHROPIC_RESET_CREDITS_URL, {
				method: "GET",
				headers: { ...anthropicUsageHeaders(accessToken), "User-Agent": ANTHROPIC_RESET_CREDITS_USER_AGENT },
				signal: controller.signal,
			});
			if (response.ok) {
				const details: unknown = await response.json();
				if (details && typeof details === "object" && "cedar_ember" in details) usage.cedar_ember = details.cedar_ember;
			} else {
				await response.body?.cancel();
			}
		} catch {
			// Supplementary status failure must not hide normal quota or reuse old grants.
		} finally {
			clearTimeout(timeout);
		}
	}
	return anthropicUsageStatusFromResponse(usage, modelKey);
}

async function queryAnthropicAccountUsage(now: number): Promise<AccountUsageReport["anthropic"] | undefined> {
	const account = (await readPiAuth()).anthropic?.email || "Claude subscription";

	try {
		const accessToken = await readAnthropicAccessToken();
		if (!accessToken) return undefined;
		const usage = await fetchAnthropicUsage(accessToken);
		const windows = [
			anthropicAccountWindow("5-hour limit", usage.five_hour, ANTHROPIC_FIVE_HOUR_SECONDS, now),
			anthropicAccountWindow("7-day limit", usage.seven_day, ANTHROPIC_SEVEN_DAY_SECONDS, now),
			anthropicAccountWindow("7-day Opus limit", usage.seven_day_opus, ANTHROPIC_SEVEN_DAY_SECONDS, now),
			anthropicAccountWindow("7-day Sonnet limit", usage.seven_day_sonnet, ANTHROPIC_SEVEN_DAY_SECONDS, now),
		].filter((window): window is AccountUsageLimitWindow => window !== undefined);

		return {
			account,
			windows,
			limitReached: windows.some((window) => window.remainingPercent <= 0),
		};
	} catch (error) {
		return {
			account,
			windows: [],
			limitReached: false,
			error: error instanceof Error ? error.message : String(error),
		};
	}
}

function anthropicAccountWindow(
	label: string,
	window: AnthropicUsageWindow | null | undefined,
	windowSeconds: number,
	now: number,
): AccountUsageLimitWindow | undefined {
	const usageWindow = anthropicUsageWindow(window, windowSeconds, now);
	return usageWindow ? { label, remainingPercent: usageWindow.remainingPercent, resetAt: usageWindow.resetAt, windowSeconds } : undefined;
}

async function readAnthropicAccessToken(): Promise<string | undefined> {
	const credential = (await readPiAuth()).anthropic;
	if (credential?.type === "oauth" && credential.access) {
		if (!isExpired(credential)) return credential.access;
		return (await refreshPiOAuthCredential("anthropic", "Anthropic")).access;
	}

	// Resolve the token the way model requests do, so `claude setup-token` tokens
	// from ANTHROPIC_OAUTH_TOKEN/ANTHROPIC_AUTH_TOKEN or saved as a key also work.
	// Plain API keys have no subscription quota to report.
	const token = await resolvePiAuthToken("anthropic");
	return token && isAnthropicOAuthToken(token) ? token : undefined;
}

function isAnthropicOAuthToken(token: string): boolean {
	return token.startsWith("sk-ant-oat");
}

/**
 * How the current session authenticates against Anthropic. Drives which usage
 * source is authoritative: OAuth (`sk-ant-oat`) subscriptions poll the
 * existing `api/oauth/usage` endpoint, while API keys derive usage only from
 * Messages response headers.
 */
export type AnthropicAuthKind = "oauth" | "api-key";

/**
 * Classify the Anthropic credential using Pi's own auth resolution. Only the
 * kind is returned — tokens never leave this module — and no usage endpoint is
 * contacted. API-key resolution is purely local (stored credential or env);
 * the only network this can perform is an OAuth refresh-token flow, which is
 * short-circuited for regular OAuth logins via `isUsingOAuth`.
 */
export async function resolveAnthropicAuthKind(): Promise<AnthropicAuthKind> {
	try {
		const modelRuntime = await ModelRuntime.create({
			authPath: getPiAuthPath(),
			allowModelNetwork: false,
		});
		if (modelRuntime.isUsingOAuth("anthropic")) return "oauth";

		// `claude setup-token` subscription tokens are stored as plain keys;
		// they keep using the oauth/usage endpoint like model requests do.
		const token = await resolvePiAuthToken("anthropic", modelRuntime);
		if (token && isAnthropicOAuthToken(token)) return "oauth";
	} catch {
		// Unresolvable auth: fall back to header-only usage. The endpoint query
		// itself also refuses plain API keys, so nothing breaks either way.
	}
	return "api-key";
}

async function resolvePiAuthToken(provider: string, modelRuntime?: ModelRuntime): Promise<string | undefined> {
	try {
		const runtime = modelRuntime ?? await ModelRuntime.create({
			authPath: getPiAuthPath(),
			allowModelNetwork: false,
		});
		const resolved = await runtime.getAuth(provider);
		if (resolved?.auth.apiKey) return resolved.auth.apiKey;
		const authorization = Object.entries(resolved?.auth.headers ?? {})
			.find(([name]) => name.toLowerCase() === "authorization")?.[1];
		return typeof authorization === "string" ? authorization.replace(/^Bearer\s+/iu, "") : undefined;
	} catch {
		return undefined;
	}
}

async function fetchAnthropicUsage(accessToken: string): Promise<AnthropicUsageResponse> {
	const response = await fetchWithTimeout(ANTHROPIC_USAGE_URL, {
		headers: anthropicUsageHeaders(accessToken),
	});
	if (!response.ok) {
		const errorText = await response.text();
		throw new Error(`Anthropic usage request failed (${response.status}): ${errorText}`);
	}

	return response.json() as Promise<AnthropicUsageResponse>;
}

function anthropicUsageHeaders(accessToken: string): Record<string, string> {
	return {
		Authorization: `Bearer ${accessToken}`,
		"anthropic-beta": ANTHROPIC_OAUTH_BETA,
		"User-Agent": "pi-ui-extend/0.1.0",
	};
}

// ---------------------------------------------------------------------------
// Zhipu / Z.ai quota
// ---------------------------------------------------------------------------

type ZhipuUsageLimitItem = {
	type: string;
	usage: number;
	currentValue: number;
	percentage: number;
	nextResetTime?: number;
};

type ZhipuQuotaResponse = {
	code: number;
	msg: string;
	data: { limits: ZhipuUsageLimitItem[] };
	success: boolean;
};

export function zhipuUsageStatusFromResponse(
	data: ZhipuQuotaResponse,
	modelKey: string,
	now = Date.now(),
): ModelUsageStatus | undefined {
	if (!data.success || data.code !== 200) return undefined;

	const tokensLimit = data.data.limits.find((l) => l.type === "TOKENS_LIMIT");
	if (!tokensLimit) return undefined;

	const remainingPercent = clampPercent(100 - Math.round(tokensLimit.percentage));
	const resetAt = typeof tokensLimit.nextResetTime === "number" && tokensLimit.nextResetTime > now
		? tokensLimit.nextResetTime
		: now + 5 * HOUR_SECONDS * 1000;

	return {
		modelKey,
		provider: "zhipu",
		updatedAt: now,
		hourly: {
			remainingPercent,
			resetAt,
			windowSeconds: 5 * HOUR_SECONDS,
		},
	};
}

async function queryZhipuModelUsage(modelKey: string): Promise<ModelUsageStatus | undefined> {
	const apiKey = await readZhipuApiKey();
	if (!apiKey) return undefined;

	const response = await fetchZhipuQuota(apiKey, modelKey.startsWith("zhipuai") ? ZHIPU_QUOTA_URL : ZAI_QUOTA_URL);
	return zhipuUsageStatusFromResponse(response, modelKey);
}

async function queryZaiAccountUsage(now: number): Promise<AccountUsageReport["zai"] | undefined> {
	const apiKey = await readZhipuApiKey();
	if (!apiKey) return undefined;

	try {
		const response = await fetchZhipuQuota(apiKey, ZAI_QUOTA_URL);
		if (!response.success || response.code !== 200) {
			return { account: maskCredential(apiKey), windows: [], error: response.msg || "quota request failed" };
		}

		const tokenLimits = response.data.limits
			.filter((limit) => limit.type === "TOKENS_LIMIT")
			.map((limit) => ({
				label: "5-hour token limit",
				remainingPercent: clampPercent(100 - Math.round(limit.percentage)),
				resetAt: typeof limit.nextResetTime === "number" && limit.nextResetTime > now ? limit.nextResetTime : now + 5 * HOUR_SECONDS * 1000,
				windowSeconds: 5 * HOUR_SECONDS,
			}));
		const mcpLimit = response.data.limits.find((limit) => /MCP/iu.test(limit.type));

		return {
			account: maskCredential(apiKey),
			windows: tokenLimits,
			...(mcpLimit ? {
				mcp: {
					label: "MCP monthly quota",
					remainingPercent: clampPercent(100 - Math.round(mcpLimit.percentage)),
					resetAt: typeof mcpLimit.nextResetTime === "number" && mcpLimit.nextResetTime > now ? mcpLimit.nextResetTime : now,
					windowSeconds: 30 * DAY_SECONDS,
					used: mcpLimit.usage,
					limit: mcpLimit.currentValue,
				},
			} : {}),
		};
	} catch (error) {
		return {
			account: maskCredential(apiKey),
			windows: [],
			error: error instanceof Error ? error.message : String(error),
		};
	}
}

async function readZhipuApiKey(): Promise<string | undefined> {
	const piAuth = await readPiAuth();

	const zaiCredential = piAuth.zai;
	if (zaiCredential?.key && (zaiCredential.type === "api" || zaiCredential.type === "api_key")) {
		return zaiCredential.key;
	}

	const opencodeAuth = await readOpenCodeAuth();
	const zaiPlan = opencodeAuth["zai-coding-plan"];
	if (zaiPlan?.key) return zaiPlan.key;

	const zhipuPlan = opencodeAuth["zhipuai-coding-plan"];
	if (zhipuPlan?.key) return zhipuPlan.key;

	return undefined;
}

async function fetchZhipuQuota(apiKey: string, url: string): Promise<ZhipuQuotaResponse> {
	const response = await fetchWithTimeout(url, {
		headers: {
			Authorization: apiKey,
			"Content-Type": "application/json",
			"User-Agent": "pi-ui-extend/0.1.0",
		},
	});

	if (!response.ok) {
		const errorText = await response.text();
		throw new Error(`Zhipu quota request failed (${response.status}): ${errorText}`);
	}

	return response.json() as Promise<ZhipuQuotaResponse>;
}

// ---------------------------------------------------------------------------
// Google Antigravity quota
// ---------------------------------------------------------------------------

export function resolveAntigravityQuotaModelKey(model: { id: string; name?: string | undefined }, thinkingLevel?: string): string | undefined {
	const source = `${model.id} ${model.name ?? ""}`.toLowerCase();
	const normalized = source.replace(/[_\s]+/gu, "-");

	if (normalized.includes("claude") && normalized.includes("opus") && normalized.includes("thinking")) {
		return "claude-opus-4-6-thinking";
	}
	// Sonnet thinking rides the base claude-sonnet-4-6 quota bucket.
	if (normalized.includes("claude") && normalized.includes("sonnet")) return "claude-sonnet-4-6";
	const flashLite = normalized.match(/gemini-3\.[15]-flash-lite/u);
	if (flashLite) return flashLite[0];
	if (normalized.includes("gemini-4-hydrogen-sonar")) return "gemini-4-hydrogen-sonar";
	// Match the suite's tierRoute: Helium omits the generation number on the wire.
	const gemini4 = normalized.match(/gemini-4-(hydrogen|helium)\b/u);
	if (gemini4) {
		const prefix = gemini4[1] === "helium" ? "gemini-helium" : "gemini-4-hydrogen";
		const level = thinkingLevel?.toLowerCase();
		const tier = level === "max" ? "high" : level === "medium" || level === "high" || level === "xhigh" ? level : "low";
		return `${prefix}-${tier}`;
	}
	// Versioned flash generations get their own buckets; keep them ahead of the
	// legacy gemini-3-flash alias so 3.5-3.8 don't collapse into it.
	const versionedFlash = normalized.match(/gemini-3\.([5-8])-flash/u) ?? normalized.match(/\bg3\.([5-8])-flash\b/u);
	if (versionedFlash) return `gemini-3.${versionedFlash[1]}-flash`;
	if (normalized.includes("gemini-2.5-flash") || /\bg2[.-]?5-flash\b/u.test(normalized)) return "gemini-2.5-flash";
	if (normalized.includes("gemini-3-flash") || /\bg3-flash\b/u.test(normalized)) return "gemini-3-flash";
	if (normalized.includes("gemini-3") && normalized.includes("flash")) return "gemini-3-flash";
	if (normalized.includes("gemini-3") && normalized.includes("pro")) return "gemini-3.1-pro-low";
	if (/\bg3(?:-pro)?\b/u.test(normalized)) return "gemini-3.1-pro-low";
	// GPT-OSS has no Google-side quota bucket; callers treat undefined as "no
	// quota status for this model".

	return undefined;
}

function antigravityQuotaModelCandidates(quotaModelKey: string, thinkingLevel?: string): string[] {
	const tiered = quotaModelKey.match(/^(gemini-4-hydrogen|gemini-helium)-(x?high)$/u);
	if (tiered) return [quotaModelKey, `${tiered[1]}-tiered-${tiered[2]}`];
	const candidates = quotaModelKey === "gemini-3.8-flash" ? ["gemini-3.8-flash-tiered", quotaModelKey] : [quotaModelKey];
	const level = thinkingLevel?.toLowerCase();
	const tier = level === "high" || level === "xhigh" || level === "max"
		? "high"
		: level === undefined || level === "medium"
			? "medium"
			: "low";

	const versionedFlash = quotaModelKey.match(/^gemini-3\.([5-8])-flash$/u);
	if (versionedFlash) {
		if (versionedFlash[1] === "5") {
			candidates.push(
				tier === "high"
					? "gemini-3-flash-agent"
					: tier === "medium"
						? "gemini-3.5-flash-low"
						: "gemini-3.5-flash-extra-low",
			);
		} else {
			candidates.push(`${quotaModelKey}-${tier}`);
		}
	}
	if (quotaModelKey === "gemini-3.1-pro-low" && tier === "high") candidates.push("gemini-pro-agent");
	return candidates;
}

export function googleAntigravityUsageStatusFromResponse(
	data: GoogleQuotaResponse,
	descriptor: Extract<ModelUsageDescriptor, { kind: "google-antigravity" }>,
	now = Date.now(),
): ModelUsageStatus | undefined {
	const window = googleAntigravityWindowFromResponse(
		data,
		descriptor.quotaModelKey,
		now,
		descriptor.quotaModelCandidates,
	);
	if (!window) return undefined;
	const weekly = window.windowSeconds >= DAY_SECONDS ? window : undefined;
	const hourly = weekly ? undefined : window;

	return {
		modelKey: descriptor.modelKey,
		provider: "google-antigravity",
		updatedAt: now,
		...(descriptor.account?.email ? { accountEmail: descriptor.account.email } : {}),
		...(weekly ? { weekly } : {}),
		...(hourly ? { hourly } : {}),
	};
}

function googleAntigravityWindowFromResponse(
	data: GoogleQuotaResponse,
	quotaModelKey: string,
	now: number,
	quotaModelCandidates: readonly string[] = [quotaModelKey],
): ModelUsageLimitWindow | undefined {
	const quotaInfo = quotaModelCandidates
		.map((candidate) => data.models[candidate]?.quotaInfo)
		.find((candidate) => candidate !== undefined)
		?? (data.source === "cached" && /^gemini-3\.[5-8]-flash$/u.test(quotaModelKey)
			? data.models["gemini-3-flash"]?.quotaInfo
			: undefined);
	if (!quotaInfo) return undefined;
	const resetAt = parseResetTime(quotaInfo.resetTime, now);
	return {
		remainingPercent: quotaRemainingPercent(quotaInfo),
		resetAt,
		windowSeconds: Math.max(0, Math.round((resetAt - now) / 1000)),
	};
}

function googleAntigravityQuotaPoolForModel(quotaModelKey: string): GoogleAntigravityQuotaPool {
	return quotaModelKey.toLowerCase().includes("claude") ? "non-gemini" : "gemini";
}

function googleAntigravityQuotaPoolForBucket(bucketId: string | undefined): GoogleAntigravityQuotaPool | undefined {
	if (!bucketId) return undefined;
	if (bucketId.startsWith("gemini-")) return "gemini";
	if (bucketId.startsWith("3p-")) return "non-gemini";
	return undefined;
}

function googleAntigravityWindowFromSummaryBucket(
	bucket: GoogleQuotaSummaryBucket,
	now: number,
	windowSeconds: number,
): ModelUsageLimitWindow {
	const remainingFraction = Number.isFinite(bucket.remainingFraction) ? bucket.remainingFraction as number : 0;
	return {
		remainingPercent: clampPercent(Math.round(remainingFraction * 100)),
		resetAt: parseResetTime(bucket.resetTime, now),
		windowSeconds,
		hasKnownWindowDuration: true,
	};
}

function mostConstrainedGoogleQuotaBucket(buckets: readonly GoogleQuotaSummaryBucket[]): GoogleQuotaSummaryBucket | undefined {
	return buckets.reduce<GoogleQuotaSummaryBucket | undefined>((best, bucket) => {
		if (!best) return bucket;
		const bestRemaining = Number.isFinite(best.remainingFraction) ? best.remainingFraction as number : 0;
		const nextRemaining = Number.isFinite(bucket.remainingFraction) ? bucket.remainingFraction as number : 0;
		return nextRemaining < bestRemaining ? bucket : best;
	}, undefined);
}

function googleAntigravityWindowsFromQuotaSummary(
	data: GoogleQuotaSummaryResponse,
	pool: GoogleAntigravityQuotaPool,
	now: number,
): GoogleAntigravityModelWindows {
	const buckets = (data.groups ?? [])
		.flatMap((group) => group.buckets ?? [])
		.filter((bucket) => googleAntigravityQuotaPoolForBucket(bucket.bucketId) === pool);
	const hourlyBucket = mostConstrainedGoogleQuotaBucket(buckets.filter((bucket) => bucket.window === "5h"));
	const weeklyBucket = mostConstrainedGoogleQuotaBucket(buckets.filter((bucket) => bucket.window === "weekly"));
	return {
		...(hourlyBucket ? { hourly: googleAntigravityWindowFromSummaryBucket(hourlyBucket, now, 5 * HOUR_SECONDS) } : {}),
		...(weeklyBucket ? { weekly: googleAntigravityWindowFromSummaryBucket(weeklyBucket, now, 7 * DAY_SECONDS) } : {}),
	};
}

function aggregateGoogleAntigravityWindows(windows: readonly ModelUsageLimitWindow[]): ModelUsageLimitWindow | undefined {
	if (windows.length === 0) return undefined;
	const hasKnownWindowDuration = windows.every((window) => window.hasKnownWindowDuration === true);
	return {
		remainingPercent: clampPercent(Math.round(windows.reduce((sum, window) => sum + window.remainingPercent, 0) / windows.length)),
		resetAt: Math.min(...windows.map((window) => window.resetAt)),
		windowSeconds: hasKnownWindowDuration
			? windows[0]?.windowSeconds ?? 0
			: Math.min(...windows.map((window) => window.windowSeconds)),
		...(hasKnownWindowDuration ? { hasKnownWindowDuration: true } : {}),
	};
}

async function queryGoogleAntigravityModelUsage(
	descriptor: Extract<ModelUsageDescriptor, { kind: "google-antigravity" }>,
	freshOnly = false,
): Promise<ModelUsageStatus | undefined> {
	const now = Date.now();
	const accounts = await readAllAntigravityQuotaAccounts(descriptor.modelKey);
	if (accounts.length === 0) return undefined;
	const pool = googleAntigravityQuotaPoolForModel(descriptor.quotaModelKey);
	const accountWindows = (await Promise.all(accounts.map(async (account) => {
		try {
			const summary = await fetchGoogleAntigravityQuotaSummaryForAccount(account);
			const summaryWindows = googleAntigravityWindowsFromQuotaSummary(summary, pool, now);
			if (summaryWindows.hourly || summaryWindows.weekly) return summaryWindows;
		} catch {
			// Current Antigravity exposes retrieveUserQuotaSummary, but older or
			// partially rolled-out backends may not. Fall through to the legacy
			// per-model quota response before consulting cached provider data.
		}

		try {
			const response = await fetchGoogleAntigravityQuotaForAccount(account, now);
			if (freshOnly && response.source === "cached") return undefined;
			const liveWindow = googleAntigravityWindowFromResponse(
				response,
				descriptor.quotaModelKey,
				now,
				descriptor.quotaModelCandidates,
			);
			if (liveWindow) return { legacy: liveWindow };
			if (freshOnly) return undefined;

			// Google may successfully return fetchAvailableModels while omitting
			// the quotaInfo bucket for a current versioned Flash route. Antigravity
			// stores the last provider-observed aggregate buckets on each account;
			// use that cached shared Flash quota when live data has no matching key.
			const cachedResponse = googleQuotaResponseFromCachedQuota(
				account.cachedQuota,
				account.cachedQuotaUpdatedAt,
				now,
			);
			const cachedWindow = cachedResponse
				? googleAntigravityWindowFromResponse(
					cachedResponse,
					descriptor.quotaModelKey,
					now,
					descriptor.quotaModelCandidates,
				)
				: undefined;
			if (!cachedWindow) return undefined;
			return { legacy: cachedWindow };
		} catch {
			return undefined;
		}
	}))).filter((windows): windows is GoogleAntigravityModelWindows => windows !== undefined);
	if (accountWindows.length === 0) {
		if (freshOnly) throw new Error("Live quota availability could not be checked");
		return undefined;
	}

	let hourly = aggregateGoogleAntigravityWindows(accountWindows.map((windows) => windows.hourly).filter((window): window is ModelUsageLimitWindow => window !== undefined));
	let weekly = aggregateGoogleAntigravityWindows(accountWindows.map((windows) => windows.weekly).filter((window): window is ModelUsageLimitWindow => window !== undefined));
	const legacy = aggregateGoogleAntigravityWindows(accountWindows.map((windows) => windows.legacy).filter((window): window is ModelUsageLimitWindow => window !== undefined));
	if (!hourly && !weekly && legacy) {
		if (legacy.windowSeconds >= DAY_SECONDS) weekly = legacy;
		else hourly = legacy;
	}
	if (!hourly && !weekly) return undefined;

	return {
		modelKey: descriptor.modelKey,
		provider: "google-antigravity",
		updatedAt: now,
		accountEmail: "Σ",
		...(weekly ? { weekly } : {}),
		...(hourly ? { hourly } : {}),
	};
}

const GOOGLE_ACCOUNT_QUOTA_WINDOWS = [
	{ label: "Claude Opus", quotaModelKey: "claude-opus-4-6-thinking" },
	{ label: "Claude Sonnet", quotaModelKey: "claude-sonnet-4-6" },
	{ label: "G2.5 Flash", quotaModelKey: "gemini-2.5-flash" },
	{ label: "G3 Flash", quotaModelKey: "gemini-3-flash" },
	{ label: "G3.5 Flash", quotaModelKey: "gemini-3.5-flash" },
	{ label: "G3.6 Flash", quotaModelKey: "gemini-3.6-flash" },
	{ label: "G3.7 Flash", quotaModelKey: "gemini-3.7-flash" },
	{ label: "G3.8 Flash", quotaModelKey: "gemini-3.8-flash" },
	{ label: "G3 Pro", quotaModelKey: "gemini-3.1-pro-low" },
	...["Low", "Medium", "High", "XHigh"].flatMap((tier) => [
		{ label: `G4 Hydrogen ${tier}`, quotaModelKey: `gemini-4-hydrogen-${tier.toLowerCase()}` },
		{ label: `G4 Helium ${tier}`, quotaModelKey: `gemini-helium-${tier.toLowerCase()}` },
	]),
] as const;

async function queryGoogleAntigravityAccountUsage(now: number): Promise<AccountUsageReport["googleAccounts"]> {
	const accounts = await readAllAntigravityQuotaAccounts();
	const results = await Promise.all(accounts.map(async (account) => {
		const accountLabel = account.email ?? maskCredential(account.refreshToken);
		try {
			const response = await fetchGoogleAntigravityQuotaForAccount(account, now);
			const windows = googleAccountWindowsFromResponse(response, now);

			return {
				account: accountLabel,
				windows,
				limitReached: windows.some((window) => window.remainingPercent <= 0),
			};
		} catch (error) {
			return {
				account: accountLabel,
				windows: [],
				limitReached: false,
				error: error instanceof Error ? error.message : String(error),
			};
		}
	}));

	return results;
}

async function readAllAntigravityQuotaAccounts(modelKey = "antigravity/"): Promise<AntigravityQuotaAccount[]> {
	const auth = await readPiAuth();
	const provider = modelKey.slice(0, modelKey.indexOf("/")).toLowerCase();
	const credential = auth[provider] ?? auth.antigravity;
	if (!credential) return [];
	const credentialClient = getGoogleOAuthClientCredentials(credential);

	const accounts = storedAntigravityAccounts(credential);
	if (accounts.length > 0) {
		const activeIndex = clampAccountIndex(credential.activeIndex, accounts.length);
		const activeAccess = antigravityAccessFromCredential(credential);
		return accounts.map((account, accountIndex) => antigravityQuotaAccount(account, {
			...(credential.email ? { fallbackEmail: credential.email } : {}),
			...(credentialClient ? { clientCredentials: credentialClient } : {}),
			...(accountIndex === activeIndex && activeAccess ? { accessToken: activeAccess.accessToken } : {}),
			...(accountIndex === activeIndex && activeAccess?.projectId ? { accessProjectId: activeAccess.projectId } : {}),
			accountIndex,
			accountCount: accounts.length,
		})).filter((account): account is AntigravityQuotaAccount => account !== undefined);
	}

	const fallbackAccount = antigravityAccountFromCredential(credential);
	const fallbackAccess = antigravityAccessFromCredential(credential);
	const account = fallbackAccount ? antigravityQuotaAccount(fallbackAccount, {
		...(credential.email ? { fallbackEmail: credential.email } : {}),
		...(credentialClient ? { clientCredentials: credentialClient } : {}),
		...(fallbackAccess ? { accessToken: fallbackAccess.accessToken } : {}),
		...(fallbackAccess?.projectId ? { accessProjectId: fallbackAccess.projectId } : {}),
	}) : undefined;
	return account ? [account] : [];
}

function getAccountRefreshToken(account: AntigravityStoredAccount): string | undefined {
	if (account.refreshToken) return account.refreshToken;
	if (!account.refresh) return undefined;
	return splitAntigravityRefresh(account.refresh).refreshToken;
}

function stringProperty(source: unknown, keys: string[]): string | undefined {
	if (!source || typeof source !== "object") return undefined;
	const record = source as Record<string, unknown>;
	for (const key of keys) {
		const value = record[key];
		if (typeof value === "string" && value) return value;
	}
	return undefined;
}

function getGoogleOAuthClientCredentials(...sources: unknown[]): GoogleOAuthClientCredentials | undefined {
	for (const source of sources) {
		const nested = source && typeof source === "object"
			? (source as Record<string, unknown>).oauthClient
			: undefined;
		const nestedClientId = stringProperty(nested, ["clientId", "client_id", "id"]);
		const nestedClientSecret = stringProperty(nested, ["clientSecret", "client_secret", "secret"]);
		const clientId = nestedClientId ?? stringProperty(source, ["clientId", "client_id", "googleClientId", "google_client_id", "oauthClientId", "oauth_client_id"]);
		const clientSecret = nestedClientSecret ?? stringProperty(source, ["clientSecret", "client_secret", "googleClientSecret", "google_client_secret", "oauthClientSecret", "oauth_client_secret"]);
		if (clientId) return { clientId, ...(clientSecret ? { clientSecret } : {}) };
	}
	const clientId = process.env.PI_ANTIGRAVITY_GOOGLE_CLIENT_ID?.trim();
	const clientSecret = process.env.PI_ANTIGRAVITY_GOOGLE_CLIENT_SECRET?.trim();
	if (clientId) return { clientId, ...(clientSecret ? { clientSecret } : {}) };
}

function storedAntigravityAccounts(credential: PiAuthCredential): AntigravityStoredAccount[] {
	return Array.isArray(credential.accounts)
		? credential.accounts.filter((account) => account.enabled !== false && !!getAccountRefreshToken(account))
		: [];
}

function antigravityAccountFromCredential(credential: PiAuthCredential): AntigravityStoredAccount | undefined {
	if (credential.type !== "oauth" || !credential.refresh) return undefined;
	const refresh = splitAntigravityRefresh(credential.refresh);
	if (!refresh.refreshToken) return undefined;
	const activeStoredAccount = credential.accounts?.[clampAccountIndex(credential.activeIndex, credential.accounts.length)];
	return {
		refreshToken: refresh.refreshToken,
		projectId: refresh.projectId || refresh.managedProjectId || DEFAULT_ANTIGRAVITY_PROJECT_ID,
		enabled: true,
		...(credential.email ? { email: credential.email } : {}),
		...(refresh.managedProjectId ? { managedProjectId: refresh.managedProjectId } : {}),
		...(activeStoredAccount?.cachedQuota ? { cachedQuota: activeStoredAccount.cachedQuota } : {}),
		...(typeof activeStoredAccount?.cachedQuotaUpdatedAt === "number" ? { cachedQuotaUpdatedAt: activeStoredAccount.cachedQuotaUpdatedAt } : {}),
	};
}

function antigravityQuotaAccount(
	account: AntigravityStoredAccount,
	options: { fallbackEmail?: string; accessToken?: string; accessProjectId?: string; clientCredentials?: GoogleOAuthClientCredentials; accountIndex?: number; accountCount?: number } = {},
): AntigravityQuotaAccount | undefined {
	const refreshToken = getAccountRefreshToken(account);
	if (!refreshToken) return undefined;
	const email = account.email || options.fallbackEmail;
	const projectId = options.accessProjectId || account.projectId || account.managedProjectId || DEFAULT_ANTIGRAVITY_PROJECT_ID;
	const clientCredentials = getGoogleOAuthClientCredentials(account, options.clientCredentials);
	return {
		refreshToken,
		projectId,
		...(account.managedProjectId ? { managedProjectId: account.managedProjectId } : {}),
		cacheKey: email ? email.toLowerCase() : shortHash(refreshToken),
		...(options.accessToken ? { accessToken: options.accessToken } : {}),
		...(clientCredentials ? { clientId: clientCredentials.clientId } : {}),
		...(clientCredentials?.clientSecret ? { clientSecret: clientCredentials.clientSecret } : {}),
		...(account.cachedQuota ? { cachedQuota: account.cachedQuota } : {}),
		...(typeof account.cachedQuotaUpdatedAt === "number" ? { cachedQuotaUpdatedAt: account.cachedQuotaUpdatedAt } : {}),
		...(email ? { email } : {}),
		...(typeof options.accountIndex === "number" ? { accountIndex: options.accountIndex } : {}),
		...(typeof options.accountCount === "number" ? { accountCount: options.accountCount } : {}),
	};
}

function googleQuotaResponseFromCachedQuota(
	cachedQuota: AntigravityCachedQuota | undefined,
	cachedQuotaUpdatedAt?: number,
	now = Date.now(),
): GoogleQuotaResponse | undefined {
	if (!cachedQuota) return undefined;
	const models: GoogleQuotaResponse["models"] = {};
	addCachedQuotaModels(models, cachedQuota.claude, ["claude-opus-4-6-thinking", "claude-sonnet-4-6"], cachedQuotaUpdatedAt, now);
	addCachedQuotaModels(models, cachedQuota["gemini-flash"], ["gemini-2.5-flash", "gemini-3-flash"], cachedQuotaUpdatedAt, now);
	addCachedQuotaModels(models, cachedQuota["gemini-pro"], ["gemini-3.1-pro-low"], cachedQuotaUpdatedAt, now);
	return Object.keys(models).length > 0 ? { models, source: "cached" } : undefined;
}

function addCachedQuotaModels(
	models: GoogleQuotaResponse["models"],
	quota: AntigravityCachedQuotaBucket | undefined,
	quotaModelKeys: readonly string[],
	cachedQuotaUpdatedAt: number | undefined,
	now: number,
): void {
	if (!quota) return;
	const remainingFraction = Number.isFinite(quota.remainingFraction) ? quota.remainingFraction as number : 0;
	const resetTime = cachedQuotaResetTimeForDisplay(quota.resetTime, cachedQuotaUpdatedAt, now);
	for (const quotaModelKey of quotaModelKeys) {
		models[quotaModelKey] = {
			quotaInfo: {
				remainingFraction,
				...(resetTime ? { resetTime } : {}),
			},
		};
	}
}

function cachedQuotaResetTimeForDisplay(resetTime: string | undefined, cachedQuotaUpdatedAt: number | undefined, now: number): string | undefined {
	if (!resetTime) return undefined;
	const resetAt = Date.parse(resetTime);
	if (!Number.isFinite(resetAt) || resetAt > now) return resetTime;

	const cachedAt = normalizeTimestampMillis(cachedQuotaUpdatedAt);
	if (!Number.isFinite(cachedAt) || resetAt <= cachedAt) return resetTime;

	return new Date(now + (resetAt - cachedAt)).toISOString();
}

function normalizeTimestampMillis(value: number | undefined): number {
	if (!Number.isFinite(value)) return Number.NaN;
	const timestamp = value as number;
	return timestamp < 1_000_000_000_000 ? timestamp * 1000 : timestamp;
}

function antigravityAccessFromCredential(credential: PiAuthCredential): { accessToken: string; projectId?: string } | undefined {
	if (credential.type !== "oauth" || !credential.access || isExpired(credential)) return undefined;
	const [accessToken = "", projectId = ""] = credential.access.split("|");
	if (!accessToken) return undefined;
	return {
		accessToken,
		...(projectId ? { projectId } : {}),
	};
}

function splitAntigravityRefresh(refresh: string): { refreshToken: string; projectId?: string; managedProjectId?: string } {
	const [refreshToken = "", projectId = "", managedProjectId = ""] = refresh.split("|");
	return {
		refreshToken: refreshToken || refresh,
		...(projectId ? { projectId } : {}),
		...(managedProjectId ? { managedProjectId } : {}),
	};
}

function clampAccountIndex(index: unknown, accountCount: number): number {
	if (!Number.isInteger(index) || accountCount <= 0) return 0;
	return Math.max(0, Math.min(index as number, accountCount - 1));
}

function shortHash(value: string): string {
	return createHash("sha256").update(value).digest("hex").slice(0, 12);
}

async function fetchGoogleAntigravityQuotaForAccount(account: AntigravityQuotaAccount, now = Date.now()): Promise<GoogleQuotaResponse> {
	let liveError: unknown;
	try {
		return await fetchWithGoogleAntigravityAccountAccess(account, (accessToken) => fetchGoogleAntigravityQuota(accessToken, account.projectId));
	} catch (error) {
		liveError = error;
	}

	const cachedResponse = googleQuotaResponseFromCachedQuota(account.cachedQuota, account.cachedQuotaUpdatedAt, now);
	if (cachedResponse) return cachedResponse;
	if (liveError) throw liveError;

	throw new Error("Missing Google OAuth client credentials, cannot query live Antigravity quota.");
}

async function fetchGoogleAntigravityQuotaSummaryForAccount(account: AntigravityQuotaAccount): Promise<GoogleQuotaSummaryResponse> {
	return await fetchWithGoogleAntigravityAccountAccess(account, (accessToken) => fetchGoogleAntigravityQuotaSummary(accessToken, account));
}

async function fetchWithGoogleAntigravityAccountAccess<T>(
	account: AntigravityQuotaAccount,
	fetcher: (accessToken: string) => Promise<T>,
): Promise<T> {
	let lastError: unknown;
	if (account.accessToken) {
		try {
			return await fetcher(account.accessToken);
		} catch (error) {
			lastError = error;
		}
	}

	if (account.clientId) {
		try {
			const { accessToken } = await refreshGoogleAntigravityAccessToken(account);
			return await fetcher(accessToken);
		} catch (error) {
			lastError = error;
		}
	}

	if (lastError) throw lastError;
	throw new Error("Missing Google OAuth client credentials, cannot query live Antigravity quota.");
}

async function refreshGoogleAntigravityAccessToken(account: AntigravityQuotaAccount): Promise<{ accessToken: string }> {
	if (!account.clientId) throw new Error("Missing Google OAuth client id, cannot refresh Antigravity access token.");

	const params = new URLSearchParams({
		client_id: account.clientId,
		refresh_token: account.refreshToken,
		grant_type: "refresh_token",
	});
	if (account.clientSecret) params.set("client_secret", account.clientSecret);

	const response = await fetchWithTimeout(GOOGLE_TOKEN_REFRESH_URL, {
		method: "POST",
		headers: { "Content-Type": "application/x-www-form-urlencoded" },
		body: params,
	});
	if (!response.ok) {
		const errorText = await response.text();
		throw new Error(`Google token refresh failed (${response.status}): ${errorText}`);
	}

	const data = await response.json() as { access_token?: string };
	if (!data.access_token) throw new Error("Google token refresh did not return an access token.");
	return { accessToken: data.access_token };
}

function googleAntigravityQuotaHeaders(accessToken: string): Record<string, string> {
	return {
		"User-Agent": buildGoogleAntigravityUserAgent(),
		Authorization: `Bearer ${accessToken}`,
		"Content-Type": "application/json",
		"Accept-Encoding": "gzip",
	};
}

async function fetchGoogleAntigravityQuotaSummary(
	accessToken: string,
	account: Pick<AntigravityQuotaAccount, "projectId" | "managedProjectId">,
): Promise<GoogleQuotaSummaryResponse> {
	const errors: string[] = [];
	const primaryProjectId = account.managedProjectId || account.projectId;
	let primaryGot403 = false;

	const tryProject = async (projectId: string): Promise<GoogleQuotaSummaryResponse | undefined> => {
		for (const endpoint of GOOGLE_ANTIGRAVITY_ENDPOINTS) {
			const response = await fetchWithTimeout(`${endpoint}/v1internal:retrieveUserQuotaSummary`, {
				method: "POST",
				headers: googleAntigravityQuotaHeaders(accessToken),
				body: JSON.stringify({ project: projectId }),
			});
			if (response.ok) return response.json() as Promise<GoogleQuotaSummaryResponse>;
			if (response.status === 403) primaryGot403 = true;
			const errorText = await response.text().catch(() => "");
			errors.push(`retrieveUserQuotaSummary ${response.status} at ${endpoint}${errorText ? `: ${errorText.slice(0, 200)}` : ""}`);
		}
		return undefined;
	};

	const primary = await tryProject(primaryProjectId);
	if (primary) return primary;

	if (primaryGot403 && account.managedProjectId && account.projectId !== account.managedProjectId) {
		const fallback = await tryProject(account.projectId);
		if (fallback) return fallback;
	}

	throw new Error(errors.join("; ") || "Google Antigravity quota summary request failed");
}

async function fetchGoogleAntigravityQuota(accessToken: string, projectId: string): Promise<GoogleQuotaResponse> {
	const errors: string[] = [];
	for (const endpoint of GOOGLE_ANTIGRAVITY_ENDPOINTS) {
		const url = `${endpoint}/v1internal:fetchAvailableModels`;
		const response = await fetchWithTimeout(url, {
			method: "POST",
			headers: googleAntigravityQuotaHeaders(accessToken),
			body: JSON.stringify({ project: projectId }),
		});
		if (response.ok) return response.json() as Promise<GoogleQuotaResponse>;

		if (response.status === 403 && projectId) {
			const retry = await fetchWithTimeout(url, {
				method: "POST",
				headers: googleAntigravityQuotaHeaders(accessToken),
				body: JSON.stringify({}),
			});
			if (retry.ok) return retry.json() as Promise<GoogleQuotaResponse>;
		}

		const errorText = await response.text().catch(() => "");
		errors.push(`fetchAvailableModels ${response.status} at ${endpoint}${errorText ? `: ${errorText.slice(0, 200)}` : ""}`);
	}

	throw new Error(errors.join("; ") || "Google Antigravity quota request failed");
}

function parseResetTime(value: string | undefined, now: number): number {
	if (!value) return now;
	const resetAt = Date.parse(value);
	return Number.isFinite(resetAt) && resetAt > now ? resetAt : now;
}

function openAIRequestHeaders(accessToken: string): Record<string, string> {
	const headers: Record<string, string> = {
		Authorization: `Bearer ${accessToken}`,
		"User-Agent": "pi-ui-extend/0.1.0",
	};

	const accountId = getAccountIdFromJwt(accessToken);
	if (accountId) headers["ChatGPT-Account-Id"] = accountId;
	return headers;
}

async function fetchOpenAIUsage(accessToken: string): Promise<OpenAIUsageResponse> {
	const response = await fetchWithTimeout(OPENAI_USAGE_URL, { headers: openAIRequestHeaders(accessToken) });
	if (!response.ok) {
		const errorText = await response.text();
		throw new Error(`OpenAI usage request failed (${response.status}): ${errorText}`);
	}

	return response.json() as Promise<OpenAIUsageResponse>;
}

async function fetchOpenAIResetCredits(accessToken: string): Promise<unknown> {
	const controller = new AbortController();
	// Bound body consumption too: a stalled optional response must not hold
	// the ordinary quota refresh open indefinitely.
	const timeout = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
	try {
		const response = await fetch(OPENAI_RESET_CREDITS_URL, {
			headers: openAIRequestHeaders(accessToken),
			signal: controller.signal,
		});
		if (!response.ok) {
			controller.abort();
			throw new Error(`OpenAI reset credits request failed (${response.status})`);
		}
		return await response.json();
	} finally {
		clearTimeout(timeout);
	}
}

async function fetchWithTimeout(url: string, options: RequestInit): Promise<Response> {
	const controller = new AbortController();
	const timeoutId = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);

	try {
		return await fetch(url, {
			...options,
			signal: controller.signal,
		});
	} catch (error) {
		if (error instanceof Error && error.name === "AbortError") {
			throw new Error(`Request timeout (${Math.round(REQUEST_TIMEOUT_MS / 1000)}s)`);
		}
		throw error;
	} finally {
		clearTimeout(timeoutId);
	}
}

function getAccountIdFromJwt(token: string): string | undefined {
	const payload = parseJwt(token);
	return payload?.["https://api.openai.com/auth"]?.chatgpt_account_id;
}

function openAIAccountEmailFromJwt(token: string): string | undefined {
	const payload = parseJwt(token);
	return payload?.email || payload?.["https://api.openai.com/auth"]?.email;
}

function parseJwt(token: string): JwtPayload | undefined {
	try {
		const parts = token.split(".");
		const payloadPart = parts[1];
		if (parts.length !== 3 || !payloadPart) return undefined;
		const payloadJson = base64UrlDecode(payloadPart);
		return JSON.parse(payloadJson) as JwtPayload;
	} catch {
		return undefined;
	}
}

function base64UrlDecode(input: string): string {
	const base64 = input.replace(/-/gu, "+").replace(/_/gu, "/");
	const padLength = (4 - (base64.length % 4)) % 4;
	return Buffer.from(`${base64}${"=".repeat(padLength)}`, "base64").toString("utf8");
}

function isRateLimitWindow(value: RateLimitWindow | null | undefined): value is RateLimitWindow {
	return value !== null && value !== undefined
		&& Number.isFinite(value.used_percent)
		&& Number.isFinite(value.limit_window_seconds)
		&& Number.isFinite(value.reset_after_seconds);
}

function selectOpenAIRateLimitForModel(data: OpenAIUsageResponse, modelKey: string): OpenAIRateLimit | null {
	const additionalLimit = (data.additional_rate_limits ?? []).find((limit) => {
		if (!limit.rate_limit) return false;
		return openAIModelMatchesAdditionalLimit(modelKey, limit);
	});

	// Prefer exact named per-model buckets when the API exposes them, but keep the
	// top-level bucket as a fallback. Some Codex responses currently expose a
	// usable selected-model/account bucket only at the top level while also
	// listing unrelated named additional buckets; hiding the fallback makes the
	// status bar disappear completely for those models.
	return additionalLimit?.rate_limit ?? data.rate_limit;
}

function openAIModelMatchesAdditionalLimit(modelKey: string, limit: OpenAIAdditionalRateLimit): boolean {
	const modelId = modelKey.split("/").at(-1) ?? modelKey;
	return openAIModelIdMatchesLimitCandidate(modelId, limit.limit_name)
		|| (limit.metered_feature ? openAIModelIdMatchesLimitCandidate(modelId, limit.metered_feature) : false);
}

function openAIModelIdMatchesLimitCandidate(modelId: string, candidate: string): boolean {
	const modelTokens = openAILimitTokens(modelId);
	const candidateTokens = openAILimitTokens(candidate);
	if (modelTokens.length === 0 || candidateTokens.length === 0) return false;
	if (containsTokenSequence(candidateTokens, modelTokens)) return true;

	// Support compact names such as o4mini while avoiding prefix matches such as
	// gpt-5 accidentally matching gpt-5.5.
	return normalizeOpenAILimitName(candidate) === normalizeOpenAILimitName(modelId);
}

function normalizeOpenAILimitName(value: string): string {
	return value.toLowerCase().replace(/[^a-z0-9]+/gu, "");
}

function openAILimitTokens(value: string): string[] {
	return value.toLowerCase().split(/[^a-z0-9]+/u).filter((token) => token.length > 0);
}

function containsTokenSequence(tokens: readonly string[], sequence: readonly string[]): boolean {
	if (sequence.length > tokens.length) return false;
	for (let start = 0; start <= tokens.length - sequence.length; start += 1) {
		let matches = true;
		for (let offset = 0; offset < sequence.length; offset += 1) {
			if (tokens[start + offset] !== sequence[offset]) {
				matches = false;
				break;
			}
		}
		if (matches) return true;
	}
	return false;
}

function selectWeeklyWindow(windows: readonly RateLimitWindow[]): RateLimitWindow | undefined {
	return windows
		.filter((window) => window.limit_window_seconds >= 6 * DAY_SECONDS)
		.sort((a, b) => b.limit_window_seconds - a.limit_window_seconds)[0];
}

function selectHourlyWindow(windows: readonly RateLimitWindow[]): RateLimitWindow | undefined {
	return windows
		.filter((window) => window.limit_window_seconds <= 6 * HOUR_SECONDS)
		.sort((a, b) => a.limit_window_seconds - b.limit_window_seconds)[0];
}

function modelUsageWindow(window: RateLimitWindow, now: number): ModelUsageLimitWindow {
	return {
		remainingPercent: clampPercent(Math.round(100 - window.used_percent)),
		resetAt: now + Math.max(0, Math.round(window.reset_after_seconds)) * 1000,
		windowSeconds: Math.max(0, Math.round(window.limit_window_seconds)),
		hasKnownWindowDuration: true,
	};
}

function accountWindowFromRateLimit(window: RateLimitWindow, now: number): AccountUsageLimitWindow {
	const windowSeconds = Math.max(0, Math.round(window.limit_window_seconds));
	return {
		label: accountWindowLabel(windowSeconds),
		remainingPercent: clampPercent(Math.round(100 - window.used_percent)),
		resetAt: now + Math.max(0, Math.round(window.reset_after_seconds)) * 1000,
		windowSeconds,
	};
}

function googleAccountWindowFromResponse(
	data: GoogleQuotaResponse,
	label: string,
	quotaModelKey: string,
	now: number,
): AccountUsageLimitWindow | undefined {
	const quotaInfo = data.models[quotaModelKey]?.quotaInfo;
	if (!quotaInfo) return undefined;
	const resetAt = parseResetTime(quotaInfo.resetTime, now);
	return {
		label,
		remainingPercent: quotaRemainingPercent(quotaInfo),
		resetAt,
		windowSeconds: Math.max(0, Math.round((resetAt - now) / 1000)),
	};
}

function quotaRemainingPercent(quotaInfo: { remainingFraction?: number }): number {
	return clampPercent(Math.round((Number.isFinite(quotaInfo.remainingFraction) ? quotaInfo.remainingFraction as number : 0) * 100));
}

function googleAccountWindowsFromResponse(data: GoogleQuotaResponse, now: number): AccountUsageLimitWindow[] {
	return GOOGLE_ACCOUNT_QUOTA_WINDOWS
		.map((window) => googleAccountWindowFromResponse(data, window.label, window.quotaModelKey, now))
		.filter((window): window is AccountUsageLimitWindow => window !== undefined);
}

function clampPercent(percent: number): number {
	return Math.max(0, Math.min(100, percent));
}

function accountWindowLabel(windowSeconds: number): string {
	if (windowSeconds >= 6 * DAY_SECONDS) return `${Math.round(windowSeconds / DAY_SECONDS)}-day limit`;
	if (windowSeconds >= HOUR_SECONDS) return `${Math.round(windowSeconds / HOUR_SECONDS)}-hour limit`;
	return `${Math.max(1, Math.round(windowSeconds / 60))}-minute limit`;
}

function formatProviderWindow(window: AccountUsageLimitWindow, now: number, width: number): string[] {
	return [
		window.label,
		`${formatQuotaBar(window.remainingPercent, width)} ${window.remainingPercent}% remaining`,
		`Resets in: ${formatDurationLong(window.resetAt, now)}`,
		"",
	];
}

function formatQuotaBar(percent: number, width: number): string {
	const filled = Math.max(0, Math.min(width, Math.round((percent / 100) * width)));
	return `${"█".repeat(filled)}${"░".repeat(width - filled)}`;
}

function formatDurationLong(resetAt: number, now: number): string {
	if (resetAt <= now) return "reset";
	const totalMinutes = Math.max(0, Math.ceil((resetAt - now) / 60_000));
	const days = Math.floor(totalMinutes / 1440);
	const hours = Math.floor((totalMinutes % 1440) / 60);
	const minutes = totalMinutes % 60;
	if (days > 0) return `${days}d ${hours}h ${minutes}m`;
	if (hours > 0) return `${hours}h ${minutes}m`;
	return `${minutes}m`;
}

function formatDurationShort(resetAt: number, now: number): string {
	if (resetAt <= now) return "reset";
	const totalMinutes = Math.max(0, Math.ceil((resetAt - now) / 60_000));
	const days = Math.floor(totalMinutes / 1440);
	const hours = Math.floor((totalMinutes % 1440) / 60);
	const minutes = totalMinutes % 60;
	if (days > 0) return `${days}d${hours}h`;
	if (hours > 0) return `${hours}h${minutes}m`;
	return `${minutes}m`;
}

function maskCredential(value: string): string {
	const visible = value.trim();
	if (visible.length <= 8) return visible ? "****" : "unknown";
	return `${visible.slice(0, 4)}****${visible.slice(-4)}`;
}

function formatUsageWindow(window: ModelUsageLimitWindow, now: number): string {
	const warning = modelUsageWindowExceedsDailyBudget(window, now) ? ` ${APP_ICONS.alert}` : "";
	// A header-derived window without reset metadata reports a live snapshot;
	// claiming an immediate "reset" countdown would be wrong, so it is omitted.
	const countdown = window.resetAt > now || window.hasKnownWindowDuration === true
		? ` ${formatDurationShort(window.resetAt, now)}`
		: "";
	return `${window.label ? `${window.label} ` : ""}${window.remainingPercent}% ${formatCompactProgressBar(window.remainingPercent)}${warning}${countdown}`;
}

export function modelUsageWindowExceedsDailyBudget(window: ModelUsageLimitWindow, now: number): boolean {
	if (!window.hasKnownWindowDuration) return false;
	if (window.windowSeconds <= DAY_SECONDS) return false;
	if (window.remainingPercent <= 0) return false;

	const startsAt = window.resetAt - window.windowSeconds * 1000;
	if (now < startsAt || now >= window.resetAt) return false;
	// Allocate the whole current day up front; unused allowance carries forward.
	const day = Math.floor((now - startsAt) / (DAY_SECONDS * 1000)) + 1;
	const budgetPercent = Math.min(100, day * DAY_SECONDS / window.windowSeconds * 100);
	return 100 - window.remainingPercent > budgetPercent;
}
