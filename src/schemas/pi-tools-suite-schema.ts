/**
 * TypeBox JSON Schema definitions for pi-tools-suite.jsonc (~/.config/pi/pi-tools-suite.jsonc).
 *
 * All fields are optional because the runtime applies generous defaults.
 * The generated JSON Schema includes `"additionalProperties": true`.
 */
import { Type, Static } from "typebox";
import { SESSION_MAX_FILE_MIB } from "../../external/pi-tools-suite/src/project-search/session-size-settings.mjs";
import { codeDefaults, knowledgeDefaults } from "../../external/pi-tools-suite/src/project-search/source-extension-settings.mjs";

// ---------------------------------------------------------------------------
// Shared primitives
// ---------------------------------------------------------------------------
const TodoThinkingLevel = Type.Union([
	Type.Literal("off"), Type.Literal("minimal"), Type.Literal("low"),
	Type.Literal("medium"), Type.Literal("high"), Type.Literal("xhigh"), Type.Literal("max"),
]);

// ---------------------------------------------------------------------------
// Frontier models (sub-agent oracle/review selection)
// ---------------------------------------------------------------------------

const FrontierModelEntry = Type.Union([
	Type.String({ description: "Exact provider/model reference." }),
	Type.Object(
		{
			model: Type.String({ description: "Exact provider/model reference used when this entry is selected." }),
			vendor: Type.Optional(Type.String({ description: "Model family owner (openai, zai, anthropic, ...). Inferred from the model id when omitted." })),
			expensive: Type.Optional(Type.Boolean({ description: "Excluded from every role's selection while economy mode is on." })),
			enabled: Type.Optional(Type.Boolean({ description: "false keeps the model recognized as frontier but never selects it." })),
			aliases: Type.Optional(Type.Array(Type.String(), { description: "Glob patterns recognizing the same model under other refs, e.g. OpenRouter aliases." })),
			roles: Type.Optional(Type.Array(Type.String(), { description: "Limit this entry to the listed sub-agent roles." })),
		},
		{ additionalProperties: false },
	),
]);

// ---------------------------------------------------------------------------
// Tool renderer (same shape as pix)
// ---------------------------------------------------------------------------

const ToolRendererRule = Type.Object(
	{
		previewLines: Type.Optional(Type.Number({ minimum: 0, description: "Lines to show in the tool preview." })),
		direction: Type.Optional(Type.Union([Type.Literal("head"), Type.Literal("tail")], { description: "Preview direction." })),
		color: Type.Optional(Type.String({ description: "Theme color name or hex color." })),
		defaultExpanded: Type.Optional(Type.Boolean({ description: "Expand tool output by default." })),
		compactHidden: Type.Optional(Type.Boolean({ description: "Compact hidden placeholder." })),
		hidden: Type.Optional(Type.Boolean({ description: "Hide tool output completely." })),
	},
	{ description: "Per-tool rendering rule." },
);

const ToolRendererConfig = Type.Object(
	{
		default: Type.Optional(ToolRendererRule),
		tools: Type.Optional(Type.Record(Type.String(), ToolRendererRule, { description: "Tool-specific rendering rules keyed by tool name or glob pattern, e.g. 'bash' or 'repo_*'." })),
	},
	{ description: "Per-tool rendering configuration." },
);

// ---------------------------------------------------------------------------
// Terminal bell
// ---------------------------------------------------------------------------

const TerminalBellConfig = Type.Object(
	{
		sound: Type.Optional(Type.Boolean({ description: "Play terminal bell sound on completion/error." })),
	},
	{ description: "Terminal bell configuration." },
);

// ---------------------------------------------------------------------------
// DCP (Dynamic Context Pruning)
// ---------------------------------------------------------------------------

const DcpManualModeConfig = Type.Object(
	{
		enabled: Type.Optional(Type.Boolean({ description: "Enable manual DCP mode." })),
		automaticStrategies: Type.Optional(Type.Never({ description: "Removed legacy key. Manual mode now has only the explicit enabled flag." })),
	},
	{ description: "Manual mode configuration." },
);

const DcpAutoCandidatesConfig = Type.Object(
	{
		enabled: Type.Optional(Type.Boolean({ description: "Enable auto candidate selection for compression." })),
		minContextPercent: Type.Optional(Type.Number({ description: "Minimum context usage to trigger auto-candidates.", minimum: 0, maximum: 1 })),
		keepRecentTurns: Type.Optional(Type.Number({ description: "Number of recent turns to keep.", minimum: 0 })),
		minMessages: Type.Optional(Type.Number({ description: "Minimum messages before auto-candidate selection.", minimum: 0 })),
		minTokens: Type.Optional(Type.Number({ description: "Minimum tokens for auto-candidate selection.", minimum: 0 })),
	},
	{ description: "Auto-candidate selection for compression." },
);

const DcpMessageModeConfig = Type.Object(
	{
		enabled: Type.Optional(Type.Boolean({ description: "Enable message-mode compression suggestions." })),
		minContextPercent: Type.Optional(Type.Number({ description: "Minimum context usage to trigger message mode.", minimum: 0, maximum: 1 })),
		keepRecentTurns: Type.Optional(Type.Number({ description: "Recent turns to keep.", minimum: 0 })),
		mediumTokens: Type.Optional(Type.Number({ description: "Token threshold for medium-quality summary.", minimum: 0 })),
		highTokens: Type.Optional(Type.Number({ description: "Token threshold for high-quality summary.", minimum: 0 })),
		maxSuggestions: Type.Optional(Type.Number({ description: "Maximum compression suggestions.", minimum: 0 })),
	},
	{ description: "Message-mode compression configuration." },
);

const DcpAutoCompressConfig = Type.Object(
	{
		enabled: Type.Optional(Type.Boolean({ description: "Allow autonomous compression after pressure/opportunity gates. Explicit compress calls can still use summarizerModel when summary is omitted." })),
		patience: Type.Optional(Type.Number({ description: "Completed actionable opportunities allowed before automatic compression.", minimum: 0 })),
		summarizerModel: Type.Optional(Type.Array(Type.String(), { description: "Ordered model refs used by auto-compress and explicit compress when summary is omitted; empty uses the deterministic extractive summary." })),
		summarizerFallbackModels: Type.Optional(Type.Array(Type.String(), { description: "Ordered fallback model refs tried after summarizerModel." })),
		timeoutMs: Type.Optional(Type.Number({ description: "Per-summarizer deadline in milliseconds for automatic and explicit generated summaries.", minimum: 1 })),
	},
	{ description: "Bounded automatic compression fallback." },
);

const DcpCompressConfig = Type.Object(
	{
		maxContextPercent: Type.Optional(Type.Union([Type.Number(), Type.String()], { description: "Maximum context percent (0–1 or '80%') before compression triggers." })),
		minContextPercent: Type.Optional(Type.Union([Type.Number(), Type.String()], { description: "Target context percent after compression." })),
		modelMaxContextPercent: Type.Optional(Type.Record(Type.String(), Type.Union([Type.Number(), Type.String()]), { description: "Per-model max context overrides using the same fraction/token/percent formats." })),
		modelMinContextPercent: Type.Optional(Type.Record(Type.String(), Type.Union([Type.Number(), Type.String()]), { description: "Per-model min context overrides using the same fraction/token/percent formats." })),
		maxContextLimit: Type.Optional(Type.Union([Type.Number(), Type.String()], { description: "Absolute max context tokens or '200k'." })),
		minContextLimit: Type.Optional(Type.Union([Type.Number(), Type.String()], { description: "Absolute min context tokens." })),
		modelMaxContextLimits: Type.Optional(Type.Record(Type.String(), Type.Union([Type.Number(), Type.String()]), { description: "Per-model max context limit overrides." })),
		modelMinContextLimits: Type.Optional(Type.Record(Type.String(), Type.Union([Type.Number(), Type.String()]), { description: "Per-model min context limit overrides." })),
		summaryBuffer: Type.Optional(Type.Boolean({ description: "Buffer summary output." })),
		nudgeFrequency: Type.Optional(Type.Number({ description: "Inject nudge every N context events.", minimum: 1 })),
		iterationNudgeThreshold: Type.Optional(Type.Number({ description: "Nudge after N tool calls since last user message.", minimum: 1 })),
		nudgeForce: Type.Optional(Type.Union([Type.Literal("strong"), Type.Literal("soft")], { description: "Nudge intensity." })),
		protectedTools: Type.Optional(Type.Array(Type.String(), { description: "Explicit verbatim tool outputs (default empty). Action facts are retained separately. Lists replace inherited pins; [] releases them." })),
		protectTags: Type.Optional(Type.Boolean({ description: "Preserve user <protect> text verbatim (default true). Disable to release tagged pins on the next replacement." })),
		protectUserMessages: Type.Optional(Type.Boolean({ description: "Protect user messages from pruning." })),
		autoCandidates: Type.Optional(DcpAutoCandidatesConfig),
		messageMode: Type.Optional(DcpMessageModeConfig),
		autoCompress: Type.Optional(DcpAutoCompressConfig),
	},
	{ description: "Compression trigger and behavior configuration." },
);

const DcpEmergencyCurrentTurnPruningConfig = Type.Object(
	{
		enabled: Type.Optional(Type.Boolean({ description: "Enable bounded same-turn emergency planning and last-resort output pruning." })),
		hardContextPercent: Type.Optional(Type.Number({ description: "Context fraction that activates hard emergency pressure.", minimum: 0, maximum: 1 })),
		targetContextPercent: Type.Optional(Type.Number({ description: "Context fraction the emergency path attempts to recover toward.", minimum: 0, maximum: 1 })),
		patience: Type.Optional(Type.Number({ description: "Completed emergency opportunities allowed before last-resort pruning.", minimum: 0 })),
		keepRecentToolPairs: Type.Optional(Type.Number({ description: "Newest complete tool-call/result pairs never selected by emergency cleanup.", minimum: 0 })),
		minOutputTokens: Type.Optional(Type.Number({ description: "Minimum tool-result size eligible for emergency pruning.", minimum: 0 })),
		maxSuggestions: Type.Optional(Type.Number({ description: "Maximum emergency message candidates shown in a reminder.", minimum: 0 })),
		protectedTools: Type.Optional(Type.Array(Type.String(), { description: "Additional tools protected from emergency pruning and manual sweep." })),
	},
	{ description: "Single bounded emergency cleanup strategy." },
);

const DcpStrategiesConfig = Type.Object(
	{
		emergencyCurrentTurnPruning: Type.Optional(DcpEmergencyCurrentTurnPruningConfig),
		deduplication: Type.Optional(Type.Never({ description: "Removed legacy key; no automatic replacement policy maps to it." })),
		purgeErrors: Type.Optional(Type.Never({ description: "Removed legacy key; no automatic replacement policy maps to it." })),
		autoToolPruning: Type.Optional(Type.Never({ description: "Removed legacy key. Use explicit /dcp sweep or DCP compression/emergency policies instead." })),
	},
	{ description: "Bounded DCP emergency strategy." },
);

const DcpConfigOverride = Type.Object(
	{
		enabled: Type.Optional(Type.Boolean()),
		debug: Type.Optional(Type.Boolean()),
		debugLog: Type.Optional(Type.Object({
			maxBytes: Type.Optional(Type.Number({ minimum: 1024 })),
			maxBackups: Type.Optional(Type.Number({ minimum: 1 })),
		})),
		manualMode: Type.Optional(DcpManualModeConfig),
		compress: Type.Optional(DcpCompressConfig),
		strategies: Type.Optional(DcpStrategiesConfig),
		protectedFilePatterns: Type.Optional(Type.Array(Type.String())),
		pruneNotification: Type.Optional(Type.Never({ description: "Removed legacy key; pruning notifications are no longer configurable." })),
	},
	{ description: "Partial DCP override applied to a matching provider/model or bare-model key. Keys support * and ? wildcards." },
);

const DcpConfig = Type.Object(
	{
		enabled: Type.Optional(Type.Boolean({ description: "Enable DCP (Dynamic Context Pruning)." })),
		debug: Type.Optional(Type.Boolean({ description: "Enable DCP debug logging." })),
		debugLog: Type.Optional(Type.Object(
			{
				maxBytes: Type.Optional(Type.Number({ description: "Maximum size in bytes of the active debug log before it is rotated. Default 5242880 (5 MB).", minimum: 1024 })),
				maxBackups: Type.Optional(Type.Number({ description: "Number of rotated backups to keep (.1 .. .N). Default 3, minimum 1.", minimum: 1 })),
			},
			{ description: "Debug log rotation. The JSONL log is written to ~/.pi/agent/dcp-debug.jsonl." },
		)),
		manualMode: Type.Optional(DcpManualModeConfig),
		compress: Type.Optional(DcpCompressConfig),
		strategies: Type.Optional(DcpStrategiesConfig),
		protectedFilePatterns: Type.Optional(Type.Array(Type.String(), { description: "File path patterns whose matching tool outputs stay verbatim. Lists replace inherited pins; [] releases them." })),
		modelOverrides: Type.Optional(Type.Record(Type.String(), DcpConfigOverride, { description: "Per-model partial DCP overrides. Exact keys take precedence over matching wildcards." })),
		pruneNotification: Type.Optional(Type.Never({ description: "Removed legacy key; pruning notifications are no longer configurable." })),
	},
	{ description: "DCP (Dynamic Context Pruning) configuration." },
);

// ---------------------------------------------------------------------------
// Prompt commands
// ---------------------------------------------------------------------------

const PromptCommand = Type.Object(
	{
		description: Type.Optional(Type.String({ description: "Short description shown in command menu." })),
		prompt: Type.String({ description: "The prompt text to send. Supports {cwd} template variable." }),
	},
	{ description: "A saved slash command." },
);

const PromptCommandsConfig = Type.Object(
	{
		commands: Type.Optional(Type.Record(Type.String(), PromptCommand, { description: "Command definitions keyed by slash command name." })),
	},
	{ description: "User-defined slash commands." },
);

const SecretFirewallConfig = Type.Object(
	{
		sessionHygiene: Type.Optional(Type.Boolean({ description: "Redact detected secret material from tool results and completed messages before it remains in session history." })),
		notify: Type.Optional(Type.Boolean({ description: "Show a warning when one or more secrets are redacted. Secret values are never included in notifications." })),
	},
	{ description: "Settings for the opt-in credential-firewall module." },
);

const CodeHealthConfig = Type.Object(
	{
		enabled: Type.Optional(Type.Boolean({ description: "Enable or disable the /health scan without disabling the whole module." })),
		astGrep: Type.Optional(Type.Union([Type.Literal("auto"), Type.Literal("off")], { description: "auto uses ast-grep when installed for syntax-aware rules; off always uses the built-in regex rules." })),
		astGrepPath: Type.Optional(Type.String({ description: "ast-grep executable name or path. Defaults to ast-grep." })),
		maxFileLines: Type.Optional(Type.Integer({ minimum: 50, maximum: 100000, description: "Files longer than this are reported as large. Defaults to 500." })),
		maxFunctionLines: Type.Optional(Type.Integer({ minimum: 10, maximum: 10000, description: "Functions longer than this are reported as large. Defaults to 80." })),
		duplicateMinTokens: Type.Optional(Type.Integer({ minimum: 20, maximum: 1000, description: "Minimum token window for duplicated-block detection. Defaults to 70." })),
		churnDays: Type.Optional(Type.Integer({ minimum: 1, maximum: 3650, description: "Git history window (days) used to weight hotspots by churn. Defaults to 90." })),
		topN: Type.Optional(Type.Integer({ minimum: 1, maximum: 200, description: "Number of hotspots shown in the report. Defaults to 15." })),
		exclude: Type.Optional(Type.Array(Type.String(), { description: "Extra gitignore-style patterns excluded from the scan; concatenated across config layers." })),
	},
	{ description: "Settings for the code-health module (/health)." },
);

const CommentCheckerConfig = Type.Object(
	{
		enabled: Type.Optional(Type.Boolean({ description: "Enable or disable comment-checker without disabling the whole module." })),
		strictness: Type.Optional(Type.Union(
			[Type.Literal("conservative"), Type.Literal("balanced"), Type.Literal("aggressive")],
			{ description: "Comment classification strictness. Defaults to balanced." },
		)),
	},
	{ description: "Settings for the comment-checker module." },
);

const ResourceRegistryConfig = Type.Object(
	{
		remote: Type.Optional(Type.String({ description: "Git remote URL for the private registry. The repository contains reusable top-level skills/ and agents/ plus project-scoped state under projects/." })),
		branch: Type.Optional(Type.String({ description: "Registry branch used for install/update/push/pull. Defaults to main." })),
		projectKey: Type.Optional(Type.String({ description: "Optional explicit key for this project's projects/<key>/tasks.sqlite, plans/, and workspace.jsonc state. Normally derived from the current Git origin." })),
		linkPublications: Type.Optional(Type.Boolean({ description: "Install, project setup and publish use links to the local Registry library by default. Set false to use copies. Make local turns a link back into a copy." })),
	},
	{ description: "Private Git-backed registry for reusable skills/agents and project-scoped tasks/plans state." },
);

// ---------------------------------------------------------------------------
// LSP
// ---------------------------------------------------------------------------

const LspServerConfig = Type.Object(
	{
		id: Type.String({ description: "Unique server identifier." }),
		enabled: Type.Optional(Type.Boolean({ description: "Enable/disable this server." })),
		include: Type.Optional(Type.Array(Type.String(), { description: "File glob patterns to include." })),
		exclude: Type.Optional(Type.Array(Type.String(), { description: "File glob patterns to exclude." })),
		rootMarkers: Type.Optional(Type.Array(Type.String(), { description: "Files that indicate a project root (e.g. ['package.json', '.git'])." })),
		maxFileSizeBytes: Type.Optional(Type.Number({ description: "Max file size to send to the server.", minimum: 0 })),
		bin: Type.String({ description: "Path to the language server binary." }),
		args: Type.Optional(Type.Array(Type.String(), { description: "Command-line arguments." })),
		cwd: Type.Optional(Type.String({ description: "Working directory for the server process." })),
		env: Type.Optional(Type.Record(Type.String(), Type.String(), { description: "Environment variables." })),
		config: Type.Optional(Type.String({ description: "Path to server configuration file." })),
		languageIdByExtension: Type.Optional(Type.Record(Type.String(), Type.String(), { description: "File extension → language ID mapping, e.g. {'.ts': 'typescript'}." })),
		startupTimeoutMs: Type.Optional(Type.Number({ description: "Server startup timeout in ms.", minimum: 1000 })),
		diagnosticsWaitMs: Type.Optional(Type.Number({ description: "Wait time for diagnostics after file change.", minimum: 0 })),
		idleTimeoutMs: Type.Optional(Type.Number({ description: "Stop the server after this many ms without a Pix edit or LSP request; it restarts on the next one. Default 900000 (15 minutes).", minimum: 1000, maximum: 2147483647 })),
		pullDiagnostics: Type.Optional(Type.Boolean({ description: "When false, skip textDocument/diagnostic pull requests and rely on published diagnostics. Useful for servers where pull diagnostics is slow or incomplete." })),
		waitForPublishDiagnostics: Type.Optional(Type.Boolean({ description: "When false, do not wait for a fresh textDocument/publishDiagnostics notification after file change. diagnosticsWaitMs still bounds the wait when enabled." })),
		initializationOptions: Type.Optional(Type.Unknown({ description: "LSP initialization options passed to the server." })),
		settings: Type.Optional(Type.Unknown({ description: "LSP workspace/settings passed to the server." })),
	},
	{ description: "LSP server configuration." },
);

const LspConfig = Type.Object(
	{
		servers: Type.Optional(Type.Array(LspServerConfig, { description: "LSP server definitions." })),
	},
	{ description: "Language Server Protocol configuration." },
);

const SearchEmbeddingConfig = Type.Object({
	embeddingProvider: Type.Union([Type.Literal("openrouter"), Type.Literal("ollama")], { description: "Provider used for shared native Code/Knowledge and history embeddings." }),
	embeddingModel: Type.String({ minLength: 1, maxLength: 256, description: "Embedding model used for Code and, by default, Knowledge." }),
	vectorSize: Type.Integer({ minimum: 1, maximum: 8192, description: "Embedding vector dimension." }),
	knowledgeEmbeddingModel: Type.Optional(Type.String({ minLength: 1, maxLength: 256, description: "Optional separate Knowledge/history model." })),
	knowledgeEmbeddingQueryPrefix: Type.Optional(Type.String({ maxLength: 512 })),
	knowledgeEmbeddingDocumentPrefix: Type.Optional(Type.String({ maxLength: 512 })),
	ollamaBaseUrl: Type.Optional(Type.String({ maxLength: 2048, description: "Optional Ollama-compatible endpoint." })),
}, { description: "Explicit global authorization for semantic search across projects and sources; never populated by shipped defaults." });

const SearchConfig = Type.Object({
	sessionMaxFileMiB: Type.Optional(Type.Integer({ minimum: 1, maximum: SESSION_MAX_FILE_MIB, default: SESSION_MAX_FILE_MIB, description: "Maximum saved session file size in MiB for search and indexing. Larger session files are skipped without changing history." })),
	codeExtensions: Type.Optional(Type.Array(Type.String({ pattern: "^\\.?[A-Za-z0-9][A-Za-z0-9_+-]{0,31}(?![\\s\\S])" }), { maxItems: 128, default: codeDefaults, description: "Complete Code file extensions. Empty disables this category. Omitted uses the displayed defaults. Optional leading dot; case-insensitive. Must not overlap Knowledge extensions. Applied on the next explicit scan; saving does not start embeddings." })),
	knowledgeExtensions: Type.Optional(Type.Array(Type.String({ pattern: "^\\.?[A-Za-z0-9][A-Za-z0-9_+-]{0,31}(?![\\s\\S])" }), { maxItems: 128, default: knowledgeDefaults, description: "Complete Knowledge file extensions. Empty disables this category. Omitted uses the displayed defaults. Optional leading dot; case-insensitive. Must not overlap Code extensions. Paths/globs are not supported; normal ignore and safety rules still apply." })),
	embedding: Type.Optional(SearchEmbeddingConfig),
}, { description: "Global search configuration in ~/.config/pi/pi-tools-suite.jsonc." });

const ClaudeCodeProviderConfig = Type.Object({
	showRateLimitWarnings: Type.Optional(Type.Boolean({ default: false, description: "Show Claude Code approaching-quota warnings. Disabled by default; quota usage and actual rejection errors remain visible. Reload or restart sessions after changing this setting." })),
}, { additionalProperties: false, description: "Claude Code subscription provider preferences. Only the user-level file is trusted; OAuth tokens stay in Claude Code's own store." });

// ---------------------------------------------------------------------------
// Top-level schema
// ---------------------------------------------------------------------------

export const PiToolsSuiteConfigSchema = Type.Object(
	{
		$schema: Type.Optional(Type.String({ description: "JSON Schema URL used by editors for validation and autocomplete." })),
		knowledgeCheck: Type.Optional(Type.Object({
			modelRef: Type.Optional(Type.String({ default: "", maxLength: 256, pattern: "^(?:[^\\s/:]+/[^\\s:]+)?$",
				description: "User-global Wiki contradiction judge, in provider/model format without a thinking suffix. Desktop knowledgeCheck.modelRef can override it. Empty means no judge is selected; Search and session models are never used as fallbacks." })),
			thinking: Type.Optional(Type.Union(["", "off", "minimal", "low", "medium", "high", "xhigh", "max"].map(value => Type.Literal(value)), {
				default: "low", description: "Reasoning budget for the Wiki contradiction judge; low when empty or omitted. Desktop knowledgeCheck.thinking can override it independently of the model." })),
			reportLanguage: Type.Optional(Type.Union([Type.Literal("en"), Type.Literal("ru")], {
				default: "en",
				description: "User-global language for Wiki contradiction reports. Desktop can override it; source quotations are preserved.",
			})),
		}, { description: "Wiki contradiction judge and report preferences, read from the user-global configuration." })),
		enabled: Type.Optional(Type.Boolean({ description: "Enable or disable the entire pi-tools-suite extension." })),
		disabledModules: Type.Optional(Type.Array(Type.String(), { description: "List of disabled module names (e.g. ['lsp', 'prompt-commands'])." })),
		enabledModules: Type.Optional(Type.Array(Type.String(), { description: "List of module names to explicitly enable, including modules that are disabled by default." })),
		modules: Type.Optional(Type.Record(Type.String(), Type.Boolean(), { description: "Per-module enable/disable map. credential-firewall is disabled by default and can be enabled here." })),
		disabledBuiltinAgents: Type.Optional(Type.Array(Type.String(), { description: "Bundled async-subagent role names to hide. Project-local .pi/agents/<name>.md definitions with the same names remain available." })),
		enabledBuiltinAgents: Type.Optional(Type.Array(Type.String(), { description: "Bundled async-subagent role names to re-enable after an earlier config layer disabled them." })),
		todoThinking: Type.Optional(Type.Boolean({ description: "Enable per-todo thinking levels and automatic thinking switch/restore when tasks become in-progress/completed." })),
		todoThinkingOverrides: Type.Optional(Type.Record(
			Type.String(),
			Type.Union([
				Type.Object({ min: TodoThinkingLevel, max: TodoThinkingLevel }, { description: "Inclusive thinking bounds; min must not exceed max. Equal bounds force a level." }),
				Type.Null(),
			]),
			{ description: "Limit per-todo thinking with {min,max}. Keys support provider/model, bare-model, and * / ? wildcards; null removes an inherited policy. Invalid ranges and string values are ignored." },
		)),
		audioAnalyzeModel: Type.Optional(Type.String({ maxLength: 256, pattern: "^(?!openrouter/openrouter/)(?!.*:batch$)openrouter/[A-Za-z0-9_.-]+/[A-Za-z0-9_.:/-]+$", description: "User-global OpenRouter audio analysis and transcription model, selected in Model Wizard. Omit for Gemini 2.5 Flash Lite (or legacy environment fallback). Does not authorize audio upload." })),
		lookupModel: Type.Optional(Type.Union([Type.String(), Type.Null()], { description: "Vision-capable provider/model used by GLM's lookup tool; unset or null disables lookup." })),
		lookupFallbackModels: Type.Optional(Type.Array(Type.String(), { description: "Ordered lookup model fallbacks tried after lookupModel." })),
		frontierModels: Type.Optional(Type.Union([Type.Array(FrontierModelEntry), Type.Null()], { description: "Ordered frontier models used by frontier-selecting sub-agent roles (oracle, frontier-review, delivery-review). A layer's list replaces inherited entries; null restores the built-in list." })),
		builtinAgentModels: Type.Optional(Type.Record(Type.String({ pattern: "^[a-z0-9][a-z0-9_-]*$" }), Type.Union([Type.String({ pattern: "^\\s*[^\\s/:]+/[^\\s:]+(?::(?:off|minimal|low|medium|high|xhigh|max))?\\s*$" }), Type.Null()]), { description: "Per-role model overrides for built-in sub-agent roles as provider/model[:thinking]. Later layers merge per role; null restores the suite default. Frontier roles use frontierModels." })),
		economy: Type.Optional(Type.Boolean({ description: "Economy mode: no sub-agent role selects a frontier model marked expensive. PI_TOOLS_SUITE_ECONOMY overrides it." })),
		pruneHistoricalThinking: Type.Optional(Type.Boolean({ default: false, description: "Experimental. Omit thinking from assistant turns before the latest user turn in every model request, for all providers. Saves input tokens; the current tool loop keeps its thinking, and the session/transcript keep everything. Applies to the next request. PI_TOOLS_SUITE_PRUNE_HISTORICAL_THINKING overrides it." })),
		restrictShellWorkdir: Type.Optional(Type.Boolean({ default: true, description: "Model-tools Shell/Bash aliases accept a workdir only inside the project or a /shell-workdir session grant. false allows any existing directory. Honored only in the user-level config (or PI_TOOLS_SUITE_RESTRICT_SHELL_WORKDIR); project config cannot change it. A working-directory boundary, not a filesystem sandbox." })),
		brainstorm: Type.Optional(Type.Object({
			models: Type.Optional(Type.Union([Type.Array(Type.String({ pattern: "^[^\\s/*?]+/[^\\s*?]+$" }), { minItems: 2, maxItems: 6, uniqueItems: true }), Type.Null()], { description: "Explicit provider/model council roster. Omit (or null) to use the enabled frontierModels in order (max 6). No automatic fallback or substitution." })),
			thinking: Type.Optional(Type.Union(["off", "minimal", "low", "medium", "high", "xhigh", "max"].map((level) => Type.Literal(level)), { description: "Default participant thinking level; default high." })),
			thinkingOverrides: Type.Optional(Type.Union([Type.Record(Type.String(), Type.Union([...["off", "minimal", "low", "medium", "high", "xhigh", "max"].map((level) => Type.Literal(level)), Type.Null()])), Type.Null()], { description: "Per-model thinking level keyed by provider/model (or bare model id). Default: zai/glm-5.4 = max. null removes an inherited entry." })),
			timeoutSeconds: Type.Optional(Type.Integer({ minimum: 30, maximum: 1800, description: "Per-participant timeout for each round; default 600 seconds." })),
			outputDir: Type.Optional(Type.String({ minLength: 1, maxLength: 200, description: "Project-relative directory for council protocols; default .pi/brainstorms (outside the Wiki)." })),
			quorum: Type.Optional(Type.Union([Type.Integer({ minimum: 2, maximum: 6 }), Type.Null()], { description: "Minimum successful participants per round; default max(2, roster − 1). Missing participants are recorded as coverage gaps." })),
		}, { description: "Multi-model brainstorm council skill settings, read by its council.mjs helper. Requires async-subagents and its research role." })),
		terminalBell: Type.Optional(TerminalBellConfig),
		backgroundShell: Type.Optional(Type.Object({
			notifyOnExit: Type.Optional(Type.Union([Type.Literal("context"), Type.Literal("ui-only"), Type.Literal("off")], {
				default: "context", description: "Report background job exits at turn boundaries, only in the UI, or not at all.",
			})),
			maxJobsPerSession: Type.Optional(Type.Integer({ minimum: 1, maximum: 64, default: 8,
				description: "Maximum number of running background shell jobs per session." })),
		}, { description: "Background shell job limits and exit notifications." })),
		commentChecker: Type.Optional(CommentCheckerConfig),
		codeHealth: Type.Optional(CodeHealthConfig),
		dcp: Type.Optional(DcpConfig),
		toolRenderer: Type.Optional(ToolRendererConfig),
		promptCommands: Type.Optional(PromptCommandsConfig),
		secretFirewall: Type.Optional(SecretFirewallConfig),
		resourceRegistry: Type.Optional(ResourceRegistryConfig),
		claudeCodeProvider: Type.Optional(ClaudeCodeProviderConfig),
		search: Type.Optional(SearchConfig),
		lsp: Type.Optional(LspConfig),
		asyncSubagents: Type.Optional(Type.Never({ description: "Removed legacy key. Configure sub-agents in .pi/agents/*.md and model pools in .pi/agents/presets.jsonc." })),
	},
	{
		$id: "https://unpkg.com/pi-ui-extend/schemas/pi-tools-suite.json",
		$schema: "https://json-schema.org/draft-07/schema#",
		title: "Pi Tools Suite Configuration",
		description: "Configuration for the pi-tools-suite extension (~/.config/pi/pi-tools-suite.jsonc).",
		additionalProperties: true,
	},
);

export type PiToolsSuiteConfigSchemaType = Static<typeof PiToolsSuiteConfigSchema>;
