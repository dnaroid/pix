// Antigravity model catalog: only routes that answered on a free-plan account
// in the live probe of 2026-12-21, at every Pi thinking level offered below.
//
// The Gemini 4 routes are gated on the client version in the User-Agent: with
// the agy cli/1.1.24 identity the server answers them with 404/429 as if they
// did not exist, from cli/1.5.x they answer 200 (see constants.ts).
//
// A route is left out when the free plan answers it with HTTP 429
// RESOURCE_EXHAUSTED (Gemini 4 Neon, Carbon and Argon, Claude 5.5, the
// per-tier Gemini 3.1 Pro and 3.5-3.7 Flash routes, GPT-OSS 120B) or with
// HTTP 200 and a retirement notice instead of an answer (Gemini 3.5 Flash,
// see retired.ts). The @cortexkit/antigravity-auth-core 3.2.14 registry lists
// the first group as current for paid plans and the second one as retired; its
// public ids are deliberately not mirrored here.
//
// Only models the Pi protocol can represent are advertised: the upstream
// image-output model is intentionally NOT registered because Pi has no way to
// express image-only output. Live route resolution for these public IDs lives
// in payload.ts (LIVE_ROUTES).
export const modelDefinitions = [
	{
		id: "antigravity-gemini-4-helium",
		name: "Gemini 4 Helium (Antigravity)",
		reasoning: true,
		input: ["text", "image"],
		cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
		contextWindow: 1_048_576,
		maxTokens: 65_536,
		thinkingLevelMap: { minimal: "low", low: "low", medium: "medium", high: "high", xhigh: "xhigh" },
	},
	{
		id: "antigravity-gemini-4-hydrogen",
		name: "Gemini 4 Hydrogen (Antigravity)",
		reasoning: true,
		input: ["text", "image"],
		cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
		contextWindow: 1_048_576,
		maxTokens: 65_536,
		thinkingLevelMap: { minimal: "low", low: "low", medium: "medium", high: "high", xhigh: "xhigh" },
	},
	{
		id: "antigravity-gemini-4-hydrogen-sonar",
		name: "Gemini 4 Hydrogen Sonar (Antigravity)",
		reasoning: true,
		input: ["text", "image"],
		cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
		contextWindow: 1_048_576,
		maxTokens: 65_536,
		thinkingLevelMap: { minimal: "low", low: "low", medium: "medium", high: "high", xhigh: "high" },
	},
	{
		id: "antigravity-gemini-3.8-flash",
		name: "Gemini 3.8 Flash (Antigravity)",
		reasoning: true,
		input: ["text", "image"],
		cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
		contextWindow: 1_048_576,
		maxTokens: 65_536,
		thinkingLevelMap: { minimal: "low", low: "low", medium: "medium", high: "high", xhigh: "high" },
	},
	{
		id: "antigravity-gemini-3.5-flash-lite",
		name: "Gemini 3.5 Flash Lite (Antigravity)",
		reasoning: true,
		input: ["text", "image"],
		cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
		contextWindow: 1_048_576,
		maxTokens: 65_535,
		thinkingLevelMap: { minimal: "minimal", low: "low", medium: "medium", high: "high", xhigh: "high" },
	},
	{
		id: "antigravity-gemini-3.1-flash-lite",
		name: "Gemini 3.1 Flash Lite (Antigravity)",
		reasoning: true,
		input: ["text", "image"],
		cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
		contextWindow: 1_048_576,
		maxTokens: 65_535,
		thinkingLevelMap: { minimal: "minimal", low: "low", medium: "medium", high: "high", xhigh: "high" },
	},
	{
		id: "antigravity-gemini-3-flash",
		name: "Gemini 3 Flash (Antigravity)",
		reasoning: true,
		input: ["text", "image"],
		cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
		contextWindow: 1_048_576,
		maxTokens: 65_536,
		thinkingLevelMap: { minimal: "minimal", low: "low", medium: "medium", high: "high", xhigh: null },
	},
	// These Gemini CLI-named models mirror opencode's provider surface, but opencode
	// routes them Antigravity-first unless cli_first is enabled.
	{
		id: "gemini-2.5-flash",
		name: "Gemini 2.5 Flash (Gemini CLI)",
		reasoning: true,
		input: ["text", "image"],
		cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
		contextWindow: 1_048_576,
		maxTokens: 65_535,
		antigravityHeaderStyle: "antigravity",
	},
	{
		id: "gemini-3-flash-preview",
		name: "Gemini 3 Flash Preview (Gemini CLI)",
		reasoning: true,
		input: ["text", "image"],
		cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
		contextWindow: 1_048_576,
		maxTokens: 65_536,
		thinkingLevelMap: { minimal: "minimal", low: "low", medium: "medium", high: "high", xhigh: null },
		antigravityHeaderStyle: "antigravity",
	},
];
