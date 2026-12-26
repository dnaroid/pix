<!-- pix:wiki-report {"version":1,"checkedAt":"2026-10-31T14:05:09.533Z","result":{"path":"wiki/tools/suite.md","documentHash":"db47387fff54092d7ad08a157048b0886402b95da204c661238b66e8e5eac823","modelRef":"zai/glm-5.3-flash","reportLanguage":"ru","checkedSources":24,"chunkCoverage":{"totalChunks":2,"checkedChunks":2,"totalComparisons":3,"checkedComparisons":3},"status":"incomplete","conflicts":[],"uncertainties":[],"reviewedSources":[],"notices":["Неопределённость 1 не прошла проверку: цитата отсутствует в предоставленном тексте.","Документ, настройки или содержимое Wiki изменились во время проверки. Повторите её."]}} -->
# pi-tools-suite

Local all-in-one Pi extension package.

This package keeps shared Pi tools as ordinary source folders under `src/` and registers them through one entrypoint.

When hosted by Pix TUI/Desktop, selected suite failures and degradations are
reported to Pix's shared JSONL diagnostics (`~/.config/pi/logs/`). These
payload-free, rate-limited events cover module loading, DCP, search indexing,
subagents, TODO/project tasks, workspace grants, LSP, auth and web provider
fallback. In particular, DCP auto/manual failures and unsafe provider sends,
plus failed manual and background indexing, have distinct diagnostic events. They do not
copy ordinary tool outputs, prompts or UI notifications into logs. Logging is
non-blocking and optional; standalone Pi remains independent of Pix's runtime,
and detailed DCP/subagent logs remain separate. Search indexing writes
selected metadata to the shared Pix Logger without a project-local log file. See
[`wiki/operations/logging.md`](../operations/logging.md).

The opt-in [Headless Tool API](headless-tool-api.md) executes the
original Pi SDK read and Pix model-specific shell/patch tools alongside
standalone extension tools, without a second Pi/ACP model session. ChatGPT
selects the GPT/Codex profile, not Claude's aliases. The host controls
workspace scope, read-only mode and approvals. The bridge also exposes the
original Pix `todo` tool with session-scoped persisted state and the original
async `subagents` actions through a detached broker, including project-local
roles from `.pi/agents/*.md` (`subagents_catalog` lists them).
The headless tool inventory provides the original Pix tool descriptions for
MCP `tools/list`, with headless-specific caveats for `subagents`. It does not
export the full Pi parent prompt, `coding-discipline`, DCP or other
`before_agent_start` instructions into MCP initialization.

- `claude-code-provider` — maintained local Claude Code subscription adapter,
  derived from upstream 0.5.0 with Pix image-count/recovery fixes. See
  [origin and updates](../../external/pi-tools-suite/src/claude-code-provider/UPSTREAM.md). Before switching
  an existing installation, run `npm run migrate:claude-provider` at the Pix
  root, then `npm run sync:pi-tools-suite` and restart Desktop/TUI. Disable old
  provider declarations in trusted project settings and explicit launch args
  too. The migration retains the external npm package on disk.

- `coding-discipline` — injects a deduplicated silent-mode and quality-discipline block at the very top of the main-session per-turn system prompt for GLM main-session models only (`isGlmModel`) immediately before the LLM request; text-only GLM models get the `lookup` bridge while vision-capable `zai/glm-5.3-flash` inspects images directly; non-GLM models are left untouched; disabled for async sub-agents
- `credential-firewall` — opt-in secret firewall for high-confidence outbound/session credential redaction; disabled by default
- `telegram-bridge` — opt-in Telegram bot bridge: one forum topic per running Desktop/TUI session across projects, final answers out, messages in; disabled by default, see [the bridge contract](../assistants/telegram-bridge.md)
- `audio-analyze` — default enabled, always deferred `audio_analyze`; activates the generic SDK tool search even when the optional web/session deferral module is off. Local FFmpeg measurements and spectrograms; consent-gated Gemini sound analysis/transcription, and dependency escalation. See [Audio Analyze](audio-analyze.md).
- `tool-search` — opt-in experimental module (`"modules": { "tool-search": true }`, default off): activates the SDK `tool_search` tool on `session_start` and registers `session`, `web_search`, and `web_fetch` with `deferred` exposure so they load on demand. Exposure is decided at registration from the same config layers; children with `PI_MODEL_SUITABLE_TOOLS_PRESERVE_SELECTION` keep direct tools and no `tool_search`. Measured SDK request: 10285 → 5791 chars (−4494). Live `toolsearch.*` evals (`test/evals/tool-search-cases.ts`, enabled through a project `.pi/pi-tools-suite.jsonc` written by the case's `projectFiles`) require a first `tool_search` call, at most two searches, then `session` (name set or overview) or `web_search` (selection only, stopped before any network request). Reload extensions or restart the session after changing it. `project_search` is not deferred by this module: it stays force-activated (`gateAgentToolActivation`) because the on-demand variant scored 0/6 in the 2026-12-02 paired live evals (no model called `tool_search`), while forced-active scored 6/6; keeping it active costs ~1.6k chars/request with all five project sources enabled. Rationale: [0079](../decisions/0079-opt-in-tool-search.md).
- `background-shell` — background shell jobs: `run_in_background` on `Bash`/`bash`/`shell`, `shell_output` (lists jobs when `job_id` is omitted)/`shell_kill` (Claude aliases `BashOutput`/`KillShell`), `/background-jobs`, per-session process-group lifecycle, orphan detection, exit notices and the Desktop/TUI job indicator; see [the background shell contract](background-shell.md)
- `brainstorm` — `/brainstorm [--mode auto|brainstorm|audit] <topic>` forwards to the explicit `brainstorm` skill; five-round council via ordinary `subagents` and a deterministic helper, with reviewed parent synthesis and no implementation. Protocol files live under configured council storage (default `.pi/brainstorms/`). No dedicated tool, ACP host or Desktop council UI. See [the council contract](../assistants/brainstorm.md).
- `async-subagents` — `subagents` tool and sub-agent slash commands, including oh-my-openagent-style `/ultrawork` (`/ulw`) and `/hyperplan` orchestration prompts; roles are Markdown files under `src/async-subagents/agents/*.md` plus project `.pi/agents/*.md`; parent implementation is default, with handoffs only for explicit user delegation, an implementation capability gap, or sufficiently large prescribed mechanical work whose deterministic checks and expected net savings justify overhead; includes a cross-vendor `oracle` profile for bounded second opinions and complex architectural review; defaults to a 3-hour per-agent execution timeout when none is specified (explicit timeouts override it), with project-wide concurrency queueing, optional per-agent retry/backoff, and structured result/chaining metadata in parent session lifecycle entries; child JSONLs live under `.pi/subagents/<scope>/`, with no new run directories, registry or per-agent result sidecars, so result/status collection can recover from the parent session records after compaction or reload; clean Pi TUI sessions additionally get a live native widget for queued/running/retrying agents, while Pix keeps its renderer-owned presentation
- `lsp` — shared LSP diagnostics hook/library that enriches mutating tool results with diagnostics and shuts down language servers on session shutdown
- `comment-checker` — AI-slop comment guard that listens to the `tool_result` event for `write` / `edit` / `apply_patch` mutations, extracts net-new code comment lines, classifies them (filler phrasing, restating code, decorative separators, generic paraphrasing, or — under aggressive strictness — any non-valuable comment), and appends a short nudge to the tool result so the agent removes unnecessary comments on its next turn; TODO/FIXME, license headers, docstrings, pragmas, linter directives, shebangs, and decorators are never flagged; language-agnostic across `//` / `/* */` / `#` / `--` / `<!-- -->` / triple-quote comment styles; per-session deduplication (at most one nudge per 30 s) prevents fix/remark loops; configured via the `commentChecker` section (`enabled`, `strictness`: `conservative` | `balanced` | `aggressive`, default `balanced`) or `PI_COMMENT_CHECKER_ENABLED` / `PI_COMMENT_CHECKER_STRICTNESS`
- `session` — one `session` tool for naming and bounded raw-history recovery through `action: name | overview | read | search | recovery`; no old tool aliases
- `code-health` — default-enabled `/health [--fresh]`: a manual, whole-project deterministic scan (size, error handling, type/test bypasses, duplicates, import cycles, unused files/exports, naming and stray files) that posts a Markdown report with totals, hotspots and per-rule examples. Optional ast-grep engine (`codeHealth.astGrep`), content-hash cache and `codeHealth` config keys; no automatic agent injection. See [the code-health contract](code-health.md).
- `truncation-metadata-normalizer` — default-on metadata cleanup for SDK-truncated `Read` / shell results; removes only a proven duplicate `details.truncation.content` copy while preserving visible content and structural truncation metadata; can be disabled through the normal module config
- Native search child facade — internal child facade for native project search, not a catalog module or command registrar.
- `project-search` — `project_search` (deferred exposure) with the same schema and execution for ordinary Pi and every async/provider/council child, limited to project sources enabled in `.pi/workspace.jsonc` (all off by default): authoritative
  project stores are read-only; explicitly opted-in semantic searches can
  incrementally write the project-owned search-vector cache.
  Searches saved Sessions (first user/last completed assistant on the active
  branch), Tasks, HEAD-reachable commits and changed paths, and Code/Knowledge
  via the native backend. `patch:<literal>` searches Git
  changed lines only on demand. Available in both Pix Desktop and TUI without
  a second LLM, another persistent index or implicit setup. Hits carry bounded
  snippets plus source identities (file/line, commit, session path or task ID).
  `indexMode: "lexical"` avoids embedding calls; repository semantic retrieval
  is authorized by `search.embedding` in the shared global `~/.config/pi/pi-tools-suite.jsonc` config.

- `project-tasks` — default-enabled module; the `project_tasks` agent tool is opt-in via `agentTools.project_tasks` (default off; a Desktop task launch session may still `get` and set `done`/`failed` on its own linked task, see [project_tasks](../work-management/tasks/project-tasks-agent-tool.md)). It reads and edits saved
  cwd `.pi/tasks.sqlite` tasks (`list`, `get`, `update`, `create`),
  independently of repository search. Updates are scoped to a single row and protected by
  SQLite transactions plus optimistic task revisions. The agent tool cannot
  delete or write SQL; user-invoked `/tasks list`, `/task get|add|update|delete`
  and `/task attach` perform validated user operations. Stored attachments
  are content-addressed SHA-256 blobs. This is separate from session `todo`.
  No legacy JSONC/overlay task import. See
  [contract](../work-management/tasks/project-tasks-agent-tool.md).

The ordered module catalog registers `project-search` without a repository-state gate.
Children suppress suite
setup commands and parent orchestration guidance only; they receive no restricted
search facade. Repository embeddings use the shared global configuration and
saved-provider safeguards.
- `antigravity-auth` — `antigravity` custom provider with Google Antigravity OAuth login, startup account list, auth.json-only runtime account loading, `/antigravity-add-account` OAuth append into rotation, `/antigravity-account` status display, account rotation/failover, [model registration with live route mapping](../providers/antigravity-auth.md#model-catalog-live-route-mapping), and streaming through the Cloud Code Assist unified gateway
- `opencode-import` — `/opencode-import` for bounded migration of supported OpenCode OpenAI/Codex, GitHub Copilot, Z.ai, and Antigravity credentials into Pi; existing entries are preserved unless `--force` is passed
- `question` — clean-Pi-only native `question` tool with the suite questionnaire contract, multi-select/custom-answer support, and a transient questionnaire widget kept immediately above the real Pi composer; Pix deliberately skips this module because Pix owns its bundled question renderer/Desktop bridge
- `todo` — `todo` tool, `/todos`, `/todos-persist`, `/todos-scope`, and `/todos-clear` (also `/todos clear`); supports parent/subtask hierarchy, blockers, ready-task filtering, deferred out-of-scope items, batch operations, JSON/Markdown import/export, automatic clearing when all visible todos are completed, and optional project persistence via `/todos persist on` or `/todos-persist on`; clean Pi TUI sessions also show the active plan as a native widget, while Pix presentation remains renderer-owned; localization/i18n has been removed
- `model-tools` — model-specific tool aliases such as Claude/GLM-style `Read` / `Edit` / `Write` / `Bash` / `Grep` / `Glob` / `LS`, GPT/Codex-style `shell`, and model-gated `apply_patch`. The SDK adds the `skills` prompt section only when lowercase `read` or `bash` is declared; when the Claude profile declares only `Read`/`Bash`, `model-tools` writes the same section (SDK `formatSkillsForPrompt(..., "indirect")`, skills with `disable-model-invocation` excluded) into `systemPromptOptions.sections.skills`, so it is persisted with the session, and appends it to a prompt already forced by an earlier `before_agent_start` handler. When a visible `simplify` skill is loaded, `model-tools` renders the whole `skills` section for both alias and SDK (`read`/`bash`) profiles, using the SDK reader hint, and inserts the line "After editing source code, load the simplify skill before running tests." before `<available_skills>` (see [evals](../development/testing/evals.md)). `/shell-workdir allow <path>`, `list`, and `revoke <path>` manage canonical extra workdir roots for the current session only; user-level `"restrictShellWorkdir": false` removes the workdir boundary; see [the shell workdir contract](../operations/shell-workdir-session-grants.md).
- `usage` — `/usage` command and startup hint for read-only AI quota checks across OpenAI, Zhipu AI, Z.ai, and Google Antigravity, including Antigravity quota by model
- `web-search` — `web_search` and `web_fetch` tools migrated from `@ollama/pi-web-search`; supports keyless DuckDuckGo HTML search as the first `web_search` provider, then keyless Brave Search, then an optional Tavily Search fallback, fetches public pages directly with local HTML-to-Markdown extraction for `web_fetch`, provides `/web-credentials` for secure user-level Tavily key storage, supports request timeouts via `timeout_ms` / `PI_WEB_SEARCH_TIMEOUT_MS`, and reports provider-specific errors
- `dcp` — Dynamic Context Pruning ported from `opencode-dynamic-context-pruning` for the Pi SDK: explicit `compress` tool with range and message modes, `/dcp` commands (context, stats, sweep, manual, decompress, recompress, compress), same-call overlap validation, recoverable compressed-block rollups, grouped message-mode skip diagnostics, stable raw-message anchors when available, protected user/tool preservation, deduplication, error purging, and context nudges; clean Pi TUI sessions show a native context-capacity map driven by live SDK occupancy and the cached prepared DCP classification, while Pix keeps its existing renderer/Desktop visualization
- `prompt-commands` — user slash-command builder: `/prompt-commands` opens a CRUD menu for saved prompt-backed slash commands, stores them under `promptCommands` in `~/.config/pi/pi-tools-suite.jsonc`, reloads after edits, and runs each saved prompt as a normal user message
- Resource Registry is Desktop-only and runs directly in the Pix ACP service; tools-suite no longer registers `/registry` or a TUI Registry module. Existing `resourceRegistry` JSONC settings remain compatible with Desktop.

`index.ts` is intentionally only a thin auto-discovery shim that re-exports `src/index.ts`. There is no `pi.extensions` manifest here, so local Pi auto-discovery loads the suite once via `~/.pi/agent/extensions/pi-tools-suite/index.ts` and does not double-register tools. `src/module-catalog.ts` is the ordered single source of truth for bundled module names, defaults, descriptions, and host policy; runtime registration derives each conventional `src/<module-name>/index.ts` loader from that catalog, and Desktop Settings consumes the same metadata without importing runtime modules.

Registration order is preserved by the ordered catalog in `src/module-catalog.ts`. `project_search` uses native search and without external-backend setup or fallback. Repository and history semantics are enabled across sources/projects when the global `~/.config/pi/pi-tools-suite.jsonc` contains a valid `search.embedding` object; eligible semantic inputs may be sent to its configured endpoint. Project overrides and the former standalone semantic configuration do not authorize uploads and are not migrated. `/search-semantic configure` preserves JSONC comments and unrelated settings; Desktop edits the same configuration under Tools Suite → Search using the shared top Save button. See [project-search-agent-tool](../search/project-search-agent-tool.md). The Pix-maintained Claude provider does not register `pi_claude_code_provider_web_search` at all. The unconditional guard in `src/index.ts` (see [provider-web-search-policy](provider-web-search-policy.md)) also blocks legacy or third-party copies in parent sessions, while keeping Claude models and the suite's separate `web_search` available. Sub-agents exclude that name through their own guard.

### Native repository embedding setup and privacy

Native lexical search requires no credentials. `/search-semantic status` shows
whether global semantics are configured. `/search-semantic configure <embedding JSON>`
saves the embedding object and authorizes semantic retrieval for all sources/projects;
`/search-semantic off` removes it. `/search-semantic reset-history` is an explicit
user-only recovery command for incompatible history caches in the current project: it
clears only recognized derived task/session/commit vectors and identity metadata
from their project-local databases (`tasks.sqlite`, `sessions.sqlite`, `git-commits.sqlite`),
preserving canonical tasks, sessions and Git history. The shared all-project Settings
cache (`~/.config/pi/search/settings.sqlite`) is never reset by this command. Repository
vectors live alongside source chunks in `code.sqlite` and `knowledge.sqlite`; they are
unchanged by this history reset. Legacy databases are not read, imported or migrated.
Schema-1 Settings caches are rejected without mutation. Status inspection never repairs
stores. Stop and restart every
older Pi/ACP/Desktop client before using split stores; old clients do not honor the new
work protocol and mixed-version writes are unsupported. A separate global
`~/.config/pi/search-provider-work.sqlite` coordinates at most four concurrent provider
leases; after a crash or partition this cannot prove the count of remote provider
executions. Source/provider leases renew every 30 seconds and expire after 90 seconds.
Queued sources keep their claim renewed and recheck after acquiring a slot; cancellation
retains ownership until tracked transport settles, and lost owners cannot publish. After
two failed/interrupted network attempts (initial plus one automatic retry), explicit
Continue is required; success resets failures, and Continue clears the exhausted budget
before reconciliation. A short failed-work cooldown applies. Crashes after transmission
can still result in duplicate provider billing; this is not exactly-once delivery. See
[decision 0070](../decisions/0070-search-source-work-recovery.md).
The next search can re-embed and incur charges. Busy, unsafe, redirected or unrecognized
storage fails closed without a reset. Desktop Settings Search edits the same global file
without ACP. No independent consent flag or confirmation step is used. Old
`.pi/search/semantic.json` and Desktop semantic booleans are ignored; keys/caches alone
never activate semantics. OpenRouter credentials use `OPENROUTER_API_KEY`, then shared
Pi auth storage (`PI_CODING_AGENT_DIR` or `~/.pi/agent`); Ollama needs no key.

Optional `search.rerankerModel` in the same global suite JSONC enables OpenRouter
one merged rerank of selected Sessions/Tasks/Commits/Code/Knowledge results, independently of
`search.embedding`. For example, `"rerankerModel": "voyageai/rerank-3-lite"`.
Saving a nonempty model authorizes sending queries and bounded candidate text
across projects; charges may apply. Missing/empty values disable it; credentials
alone do not enable it. Pure lexical agent/native search and indexing never invoke reranking.
Desktop publishes local results first, then optionally reranks once all sources finish.
Settings remain local. History sends bounded titles/snippets, not entire sessions/diffs;
the source-balanced 100-candidate pass precedes final result limits.
Desktop's **Reranker model** field uses the same draft and normal Save; clearing
it removes the key. `/search-semantic off` only removes embeddings, not a separately
configured reranker. Provider failure/timeout retains original ranking. See
[native repository search](../search/native-repository-search.md#optional-reranking)
for limits, filtering and lifecycle safeguards.

To configure file suffixes for native repository search, set `search.codeExtensions`
and/or `search.knowledgeExtensions` arrays in the global
`~/.config/pi/pi-tools-suite.jsonc` settings. For example:

```jsonc
{
  "search": {
    "codeExtensions": [".gdshaderinc", "mydsl"],
    "knowledgeExtensions": [".guide"]
  }
}
```

Each configured list replaces the full built-in list for that category; lists are not
additive. An explicit empty list disables the category, while an omitted list uses its
built-in defaults. Only configured suffixes are indexed; filenames such as `Dockerfile`
and `Makefile` have no special handling. Entries are simple 1–32 character suffixes
(letters, digits, `_`, `+` or `-`), with optional leading dots; matching is
case-insensitive. Each source accepts at most 128 entries, and the effective Code and
Knowledge lists must not overlap. Unsupported paths/globs and invalid or overlapping
settings are rejected. Normal ignore, binary, size and link exclusions still apply.
Changes take effect on the next explicit search/index scan; saving settings alone does
not scan or trigger embeddings. Project-local settings do not override these lists.

The [Codex reasoning replay spec](../providers/codex-reasoning-fix.md) owns the
last suite hook's narrow wire-only contract, evidence, and known cached
WebSocket continuation limitation.

## Brainstorm council configuration

Brainstorm is a skill driven by the parent through ordinary `subagents`, not a
dedicated tool or ACP council host. `/brainstorm <args>` forwards to
`/skill:brainstorm <args>`; natural-language requests do not auto-load it.
`modules.brainstorm: false` removes both entry points.

The helper reads normal global/project `pi-tools-suite.jsonc` layering itself.
The roster defaults to `frontierModels`; explicit `--models` is a user-selected,
run-only override, not permission for the parent to substitute cheaper models.
Timeout, output root and quorum remain configured. Participants are read-only,
with `read`, `grep`, `web_search`, `web_fetch` and `project_search`; no shell,
edits, suite setup or nested agents. Privacy instructions are not a network sandbox.

The current manifest is `pi-brainstorm-v6`. Legacy v4 and earlier protocols
remain readable evidence but cannot continue; there is no automatic v2/v3-to-v4
continuation in the current skill. Participants appear in the ordinary Subagents
status popup and read-only session viewers, not a dedicated council HUD.

The [brainstorm contract](../assistants/brainstorm.md) owns the five-round
workflow, helper commands, continuation validation, file handoff and failure
semantics. [0071](../decisions/0071-brainstorm-skill-on-subagents.md) records the
replacement of the old tool; [0017](../decisions/0017-brainstorm-v4-protocol-storage.md)
preserves historical storage/quorum/ledger rationale, not legacy continuation rights.

## Repository knowledge and spec maintenance

Use `project_search` for both broad repository discovery and focused lookup,
selecting sources and options as needed. It defaults to all enabled project sources (none until enabled); Code and
Knowledge use native search exclusively. Follow
truncation/degradation diagnostics and read primary sources before relying on a
summary. The former `repo_context`, `repo_inspect`, `repo_audit` and `repo_search`
tools and the `/idx-init` and `/idx-update` commands are removed.

For a **material behavior-changing implementation**, the
model-facing contract is:

1. Find the existing primary behavioral contract before or while implementing.
2. Keep the governing spec aligned with the intended behavior in the same task.
   If none exists, create a focused spec with normal file editing tools. For a
   new spec, follow the project's documentation location, authoring rules and
   spec template when present, without overwriting existing documents. If no
   template exists, ask before creating one. Declare `kind: spec` and intended
   `status` in frontmatter. Describe behavior, constraints and verification
   outcomes, not catalogues of implementation/test files. Keep exact paths only
   for documented actions, contracts or historical evidence.
3. Before completion, run the available `knowledge-auditor` with the final
   behavior/result and exact task-changed paths. It updates affected documentation
   against relevant source/tests, makes small proven fixes and returns substantial
   or ambiguous discrepancies to the parent. Obtain the result and resolve concrete
   documentation questions. If the role is unavailable, maintain the docs directly.
   This needs no knowledge dirty check, acknowledgment, index refresh or full
   traversal of declared dependencies. Accurate documentation needs no edit;
   do not expand into unrelated work.

Retrieval is bounded: output may be truncated, hybrid mode may degrade with
diagnostics, and an empty result does not prove that no contract exists.
Document metadata and inferred purpose are navigation aids, not a semantic
correctness verdict. The reviewer owns the final decision.

### Decision history

Keep current behavior in specs and significant rationale in `docs/decisions/`,
following the project's convention/template. Before changing a contract, read
linked decisions and check status/superseding links. Historical rationale does
not override the current spec. Plain Markdown already participates in retrieval
subject to normal exclusions; no special document kind or new storage is required.

Default to no new record. Record a decision only when explicitly requested by the
user, or when a choice involves materially different plausible alternatives,
consequential accepted risk or costly reversal AND its durable rationale will
help avoid repeating a dispute or mistake not already captured by an existing
record. Ask whether the rationale will still be useful in six months. A feature,
UX change, bug fix, implementation detail, dependency/model change or changed spec
alone is not a trigger. Keep ordinary behavior in specs; do not invent alternatives
or duplicate existing records. Apply this threshold prospectively without pruning
or rewriting history.

For qualifying choices, the parent records rationale while context is available:
status, context, evidence
versus assumptions, decision/scope, alternatives, consequences and revisit
triggers. Include approval evidence and recording date, and link the spec both
ways. Attribute conversation-only reports and disclose missing artifacts rather
than inventing motives or benchmarks. Skip trivial edits. Superseding decisions
link to their predecessors and mark/link old records without erasing history.

Include decision paths and rationale (or why no new record was needed) in the
final knowledge handoff. The auditor checks completeness and consistency,
escalates missing rationale only for qualifying choices, and never authors or
approves decisions from code alone. A justified no-record handoff is valid;
conflicting rationale still requires clarification. The parent performs the same
check if the auditor is absent.
This is a prompt/workflow contract, not automatic enforcement or measurement.

Mechanical edits do not require invented documentation changes or review receipts.
The documentation specialist is available without initialized project state. Todo completion and
file mutation results emit no knowledge-state reminders. The parent/catalog guidance
owns the final documentation handoff.

## Session recovery

When context compaction obscures the task, start with `session action=overview`, inspect a
relevant ID with `session action=read`, and use `session action=search` once a concrete
phrase, path, symbol, tool, or error is known. `session action=recovery` is the
compact convenience view for original/latest user instructions, file evidence,
recent errors, pending calls, and the last meaningful action. All four history actions read
through Pi's active `SessionManager`; they do not accept arbitrary session paths.
They default to the active branch, while `scope: "all"` includes abandoned branches.
See [`docs/session-recovery.md`](../context/session-recovery.md) for the full contract and
limits. `session action=name` reads or explicitly sets the current title. The
default-on `session` module owns all five actions; old `session-name` and
`session-recovery` config keys are not migrated and do not control it.

## Disabling modules

`codemode` is enabled by default: SDK QuickJS scripts are available alongside
ordinary tools. Disable the suite contribution with
`"modules": { "codemode": false }`, or use **Settings → Tools Suite → General →
Modules → codemode** in Pix Desktop. Reload extensions or restart the session
after changing module switches. Restricted child tool selections are not widened.
An existing CLI codemode definition is reused (including its own mode setting);
disabling the suite module does not disable codemode independently enabled by
the host or another extension. See [the contract](suite-codemode.md).

Disable suite modules without editing `src/index.ts` via config or environment variables. On startup, `~/.config/pi/pi-tools-suite.jsonc` is created if it is missing with a commented `disabledModules` template. Config is loaded from that file, then `$PI_CONFIG_DIR/pi-tools-suite.jsonc`, then the nearest project `.pi/pi-tools-suite.jsonc`; later layers win.

```jsonc
{
  "disabledModules": ["web-search"]
}
```

Environment overrides are applied last:

```bash
PI_TOOLS_SUITE_DISABLED_MODULES=web-search pi ...
PI_TOOLS_SUITE_DISABLED=1 pi ...   # disables all pi-tools-suite modules
```

`disabledExtensions`, `enabledModules`, `enabledExtensions`, and an `extensions` map are accepted as aliases for the same module names. Use `*` or `all` in `PI_TOOLS_SUITE_DISABLED_MODULES` to skip every registered module.

`credential-firewall` is disabled by default. Enable it explicitly with `"modules": { "credential-firewall": true }`. When enabled it replaces high-confidence secret material in the final provider payload with stable placeholders such as `<SECRET:github_token:1>`. `secretFirewall.sessionHygiene` (default `true`) applies the same redactor to tool results and completed messages before they remain in session history; `secretFirewall.notify` controls warnings. Entropy-only detection is intentionally not used yet to avoid corrupting hashes, IDs, minified assets, and other high-entropy non-secrets.

Saved prompt slash commands are stored under `promptCommands`. Use `/prompt-commands` to create, edit, rename, delete, list, show the config path, or run them from an interactive menu. After a CRUD edit the module reloads Pi resources so the slash-command list reflects the config. Each saved command sends its saved prompt as a user message.

```jsonc
{
  "promptCommands": {
    "commands": {
      "review": {
        "description": "Run a focused code review prompt",
        "prompt": "Review the current change. Focus on correctness and risks."
      }
    }
  }
}
```

Todo thinking can be enabled globally and limited by per-model Min/Max ranges. The model-facing rule anchors per-task thinking to `medium` by default (the level applies to every step of the task): `high` only for hard reasoning such as an unclear root cause, concurrency/lifecycle or security design, or a non-trivial review, never for implementation size alone; `low` for mechanical steps, verification and the final report; `xhigh`/`max` only on user request. Level names the model lacks are replaced by relative wording. Only `{ "min": "low", "max": "medium" }` objects are supported; equal bounds force one level. Strings are ignored, not migrated. `todoThinkingOverrides` keys accept exact `provider/model` or bare-model names plus `*` and `?` wildcards. Full provider/model matches beat bare-model matches, exact matches beat wildcards, and the more specific wildcard wins. Create/update and batch mutations clamp explicit thinking, falling back to the existing task, session thinking, then Min when omitted. Supported levels inside the range are preserved. On sparse models, the ceiling takes priority: use a supported level at or below Max if possible, otherwise the model's lowest level. Model selection re-applies the active task's policy without rewriting saved plans; session baseline restoration is not clamped. Later config layers can remove an inherited entry with `null`.

```jsonc
{
  "todoThinking": true,
  "todoThinkingOverrides": {
    "zai/glm-5.4": { "min": "max", "max": "max" },
    "anthropic/claude-opus-*": { "min": "low", "max": "medium" }
  }
}
```

DCP settings are stored only under `dcp` in the user shared config file `~/.config/pi/pi-tools-suite.jsonc`. Legacy standalone `dcp.jsonc`, `$PI_CONFIG_DIR`, and project-local `.pi/pi-tools-suite.jsonc` DCP settings are intentionally ignored by the ported headless DCP module.

```jsonc
{
  "dcp": {
    "enabled": true,
    "compress": {
      "minContextPercent": "20%",
      "maxContextPercent": "55%",
      "maxContextLimit": 160000,
      "nudgeFrequency": 1,
      "iterationNudgeThreshold": 6,
      "nudgeForce": "strong",
      "protectedTools": ["compress", "write", "edit", "subagents"],
      "autoCompress": {
        "enabled": false,
        "patience": 2,
        "summarizerModel": [],
        "summarizerFallbackModels": [],
        "timeoutMs": 20000
      }
    },
    "strategies": {
      "emergencyCurrentTurnPruning": {
        "enabled": true,
        "hardContextPercent": 0.82,
        "targetContextPercent": 0.70,
        "patience": 2,
        "keepRecentToolPairs": 8,
        "minOutputTokens": 500,
        "maxSuggestions": 8,
        "protectedTools": []
      }
    },
    "modelOverrides": {
      "openai-codex/gpt-5*": {
        "compress": {
          "minContextPercent": "26%",
          "maxContextPercent": "46%"
        }
      },
      "openai-codex/gpt-5.4-mini": {
        "compress": {
          "minContextPercent": "20%",
          "maxContextPercent": "38%"
        }
      },
      "zai/*": {
        "compress": {
          "minContextPercent": "16%",
          "maxContextPercent": "30%"
        }
      },
      "antigravity/*sonnet*": {
        "compress": {
          "minContextPercent": "22%",
          "maxContextPercent": "40%"
        }
      },
      "antigravity/gemini-3.1-pro*": {
        "compress": {
          "minContextPercent": "24%",
          "maxContextPercent": "42%"
        }
      },
      "antigravity/gemini-3-flash*": {
        "compress": {
          "minContextPercent": "18%",
          "maxContextPercent": "34%"
        }
      },
      "antigravity/gemini-2.5-flash*": {
        "compress": {
          "minContextPercent": "18%",
          "maxContextPercent": "32%"
        }
      },
      "antigravity/antigravity-claude-opus-4-6-thinking": {
        "compress": {
          "minContextPercent": "26%",
          "maxContextPercent": "44%"
        }
      }
    }
  }
}
```

`minContextPercent` / `maxContextPercent` accept legacy fractions (`0.25`), percent strings (`"25%"`), or absolute token counts when Pi knows the current model context window. `minContextLimit` / `maxContextLimit` and `modelMinContextLimits` / `modelMaxContextLimits` are explicit absolute-or-percent aliases. `modelOverrides` and the `modelMin*` / `modelMax*` maps support exact model keys plus `*` / `?` wildcard patterns; matching is applied from generic to specific so exact bare-model matches override bare wildcards, and exact `provider/model` matches override provider wildcards. Array fields are union-merged, except `compress.protectedTools` and `protectedFilePatterns`: an explicit list replaces earlier/model-layer values, so an empty list unpins. If `compress.protectUserMessages` is enabled, range compression appends selected user messages verbatim instead of rejecting the range; individual message compression still skips protected raw user messages. Protected tool outputs are copied into summaries for tools protected by name or `protectedFilePatterns`; protected `subagents` result reads also try to include the saved `result.md` artifact when available.

`compress.autoCompress.enabled` is `false` by default. When explicitly enabled, its `patience` counts completed correlated main-provider opportunities, not repeated context transforms; `summarizerModel` supplies the primary summarizer list and `summarizerFallbackModels` appends explicit ordered fallbacks. Existing multi-entry `summarizerModel` configs remain supported. When both lists are empty, DCP uses the bounded extractive fallback without a model call. A configured model summarizer receives a bounded sub-deadline (75% of `timeoutMs`) so deterministic extractive fallback and durable publication retain time inside the whole operation budget. After a failed model-backed auto-compression attempt, subsequent automatic attempts in that session skip the model summarizer and use deterministic extraction. Auto commit is accepted only when the full projected replacement has positive gain and meets the current budget-recovery target.

`strategies.emergencyCurrentTurnPruning` is the default-enabled lossy safety floor for a single unfinished turn. DCP first emits emergency reminders and offers only safe old same-turn tool-result candidates. After `patience` completed ignored opportunities, at the model-independent `hardContextPercent`, or when exact auto-compression fails while input capacity is already exceeded, it replaces eligible oldest result bodies until the estimated provider context reaches `targetContextPercent` or a safe capacity margin. User messages, configured/protected data, the newest `keepRecentToolPairs`, and results without **completed** provider evidence are never selected. HTTP 2xx alone is not evidence; DCP promotes eligibility only after an unambiguously correlated successful finalized assistant response, and ambiguous retries/interleaving fail closed. If eligible recovery still cannot fit the request, DCP emits a user-visible blocked diagnostic with the capacity reason before abort/handoff. The raw session transcript is unchanged. Setting `enabled` to `false` disables same-turn candidates and lossy pruning, but keeps the non-destructive emergency reminder.

DCP durable state is journaled as append-only `dcp-journal` custom entries in
the Pi session JSONL. Resume/reload replays that journal; the current
implementation has no legacy sidecar importer or dual-write path. Protected
subagent artifacts are optional bounded recovery input: reads are async, rooted
at the session cwd, reject symlink escapes and oversized files, and never
silently truncate a required protected artifact.

Set `dcp.debug: true` to write a JSONL debug log of DCP context/prune/compress events to `~/.pi/agent/dcp-debug.jsonl` (override the path with `PI_DCP_DEBUG_LOG`, or enable without config via `PI_DCP_DEBUG=1`); off by default. The log is size-limited and rotated: once it reaches `dcp.debugLog.maxBytes` (default `5242880` = 5 MB) it is renamed to `.1`, older backups shift down (`.1`→`.2`, …) and the oldest beyond `dcp.debugLog.maxBackups` (default `3`, minimum `1`) is dropped; override either with `PI_DCP_DEBUG_MAX_BYTES` / `PI_DCP_DEBUG_MAX_BACKUPS`.

## LSP setup

The LSP module reads language-server definitions from `lsp.servers` in the shared config file:

```text
~/.config/pi/pi-tools-suite.jsonc
```

Install the language servers used by the bundled example config. The commands below are written for macOS/Linux with a POSIX shell; most npm, `dotnet`, `pip`, and `rustup` commands also work on Windows, but paths and the GDScript wrapper differ.

```bash
# TypeScript / JavaScript
npm install -g typescript typescript-language-server

# Svelte
npm install -g svelte-language-server

# Vue
npm install -g @vue/language-server

# Python
python3 -m pip install --user python-lsp-server

# Go
go install golang.org/x/tools/gopls@latest

# C / C++ (clangd)
brew install llvm
# or use your distro's clangd package: apt install clangd, dnf install clang-tools-extra, ...

# Lua
brew install lua-language-server

# Bash
npm install -g bash-language-server

# C# / Unity
dotnet tool install -g Microsoft.CodeAnalysis.LanguageServer

# GDScript / Godot
# Install Godot 4.x and make sure the `godot` command is on PATH.
# macOS Homebrew example. On other OSes, use the official Godot installer/package.
brew install --cask godot

# Ruby
brew install ruby-lsp
# or, if using RubyGems directly:
gem install ruby-lsp

# Rust
rustup component add rust-analyzer

# Markdown
npm install -g vscode-langservers-extracted
```

Extra runtime requirements:

- The GDScript wrapper also needs `nc` and `python3`; both are available by default on most macOS/Linux setups. The wrapper starts Godot headless on a free localhost port and the LSP manager kills the whole process group on shutdown/abort.
- C# expects `~/.dotnet/tools` on `PATH`, or an explicit `bin` path such as `~/.dotnet/tools/roslyn-language-server` in the config.
- Rust diagnostics require a Rust project root such as `Cargo.toml`.
- C#/Unity diagnostics require a project root such as `*.csproj`, `*.sln`, or Unity `ProjectSettings/ProjectVersion.txt`.
- C# design-time builds: the LSP client answers Roslyn's `projects.dotnet_binary_log_path` configuration request with `null` (`src/lsp/configuration.ts`). Without this, Roslyn writes `*.binlog` design-time MSBuild logs into the workspace. Keep this behavior when changing configuration handling.
- Markdown link diagnostics are provided by `vscode-markdown-language-server` when validation is enabled. pi-tools-suite parses Markdown with `markdown-it` (including HTML blocks and source maps) so the server excludes Wiki metadata comments and code fences; its local fallback also masks HTML and code regions without shifting UTF-16 diagnostic positions. Visible link checks and local Mermaid fence checks remain enabled, so no separate Mermaid LSP is required for the default diagnostics.

OS notes:

- macOS/Linux: the sample commands and default GDScript wrapper are intended to work as-is once the binaries are on `PATH`.
- Windows: npm, Python, .NET, Ruby, Rust, and Markdown servers can be installed natively, but adjust executable paths, for example `%USERPROFILE%\.dotnet\tools\roslyn-language-server.exe`. The bundled GDScript wrapper uses `bash`, `nc`, POSIX signals, and process groups, so use WSL/Git Bash or replace that server command with a Windows-specific wrapper.
- Package-manager commands vary by distro. Replace `brew install ...` with your OS package manager or the official installer where appropriate.

Minimal shared config shape:

```jsonc
{
  "lsp": {
    "servers": [
      {
        "id": "typescript",
        "include": ["**/*.ts", "**/*.tsx", "**/*.js", "**/*.jsx", "**/*.mjs", "**/*.cjs"],
        "rootMarkers": ["tsconfig.json", "package.json"],
        "bin": "typescript-language-server",
        "args": ["--stdio"],
        "languageIdByExtension": {
          ".ts": "typescript",
          ".tsx": "typescriptreact",
          ".js": "javascript",
          ".jsx": "javascriptreact",
          ".mjs": "javascript",
          ".cjs": "javascript"
        }
      }
    ]
  }
}
```

Project-local overrides can be added in `.pi/pi-tools-suite.jsonc`; pi-tools-suite asks for trust before using project-local LSP binaries.

### Popular language-server examples

Copy the entries you need into `lsp.servers` of the shared config. Values mirror the commented templates shipped in the generated config file; where they disagree, the generated file is authoritative. Both diagnostics modes are on by default: servers that support pull diagnostics (`textDocument/diagnostic`) are queried directly, and push diagnostics (`publishDiagnostics`) are awaited for every server — `pullDiagnostics: false` / `waitForPublishDiagnostics: false` disable either side explicitly. Servers start lazily: one spawns only after a mutating tool (Edit/Write/ast-grep/apply_patch) touches a file matching `include`, and diagnostics land in that tool's result. Each server may set `idleTimeoutMs` (ms, default 900000 = 15 minutes, accepted range 1000..2147483647) to stop it after that long without a Pix edit or LSP request; the next one restarts it. The bundled gdscript template uses 240000 (4 minutes) because headless Godot is memory-heavy.

```jsonc
{
  "lsp": {
    "servers": [
      // Svelte (verified with svelte-language-server): compiler + embedded TS/JS diagnostics
      {
        "id": "svelte",
        "include": ["**/*.svelte"],
        "exclude": ["**/node_modules/**"],
        "rootMarkers": ["svelte.config.js", "package.json"],
        "bin": "svelteserver",
        "args": ["--stdio"],
        "startupTimeoutMs": 30000,
        "diagnosticsWaitMs": 30000,
        "languageIdByExtension": { ".svelte": "svelte" }
      },
      // Vue (Volar)
      {
        "id": "vue",
        "include": ["**/*.vue"],
        "exclude": ["**/node_modules/**"],
        "rootMarkers": ["package.json"],
        "bin": "vue-language-server",
        "args": ["--stdio"],
        "startupTimeoutMs": 30000,
        "diagnosticsWaitMs": 8000,
        "languageIdByExtension": { ".vue": "vue" }
      },
      // Python (python-lsp-server)
      {
        "id": "python",
        "include": ["**/*.py", "**/*.pyi"],
        "exclude": ["**/.git/**", "**/node_modules/**", "**/__pycache__/**", "**/.venv/**", "**/venv/**", "**/.tox/**", "**/.mypy_cache/**", "**/.ruff_cache/**"],
        "rootMarkers": ["pyproject.toml", "setup.py", "setup.cfg", "requirements.txt", "Pipfile", "poetry.lock", ".git"],
        "bin": "pylsp",
        "args": [],
        "languageIdByExtension": { ".py": "python", ".pyi": "python" }
      },
      // Go (gopls, push diagnostics)
      {
        "id": "go",
        "include": ["**/*.go"],
        "exclude": ["**/.git/**", "**/vendor/**"],
        "rootMarkers": ["go.mod", ".git"],
        "bin": "gopls",
        "args": [],
        "startupTimeoutMs": 20000,
        "diagnosticsWaitMs": 8000,
        "languageIdByExtension": { ".go": "go" }
      },
      // Rust (rust-analyzer, push diagnostics)
      {
        "id": "rust",
        "include": ["**/*.rs"],
        "exclude": ["**/.git/**", "**/node_modules/**", "**/target/**"],
        "rootMarkers": ["Cargo.toml", "rust-project.json", ".git"],
        "bin": "rust-analyzer",
        "args": [],
        "startupTimeoutMs": 20000,
        "diagnosticsWaitMs": 20000,
        "pullDiagnostics": false,
        "waitForPublishDiagnostics": true,
        "languageIdByExtension": { ".rs": "rust" }
      },
      // C / C++ (clangd, push diagnostics)
      {
        "id": "clangd",
        "include": ["**/*.c", "**/*.cc", "**/*.cpp", "**/*.cxx", "**/*.h", "**/*.hh", "**/*.hpp"],
        "exclude": ["**/.git/**", "**/node_modules/**"],
        "rootMarkers": ["compile_commands.json", "CMakeLists.txt", "Makefile", ".clang-format", ".git"],
        "bin": "clangd",
        "args": [],
        "startupTimeoutMs": 20000,
        "diagnosticsWaitMs": 8000,
        "languageIdByExtension": {
          ".c": "c", ".cc": "cpp", ".cpp": "cpp", ".cxx": "cpp",
          ".h": "c", ".hh": "cpp", ".hpp": "cpp"
        }
      },
      // C# / Unity (Roslyn)
      {
        "id": "csharp",
        "include": ["**/*.cs", "**/*.csx"],
        "exclude": ["**/.git/**", "**/node_modules/**", "**/bin/**", "**/obj/**", "**/.vs/**", "**/Library/**", "**/Temp/**", "**/Logs/**"],
        "rootMarkers": ["*.sln", "*.csproj", "global.json", "Directory.Build.props", "Directory.Packages.props", "Packages/manifest.json", "ProjectSettings/ProjectVersion.txt", ".git"],
        "bin": "~/.dotnet/tools/roslyn-language-server",
        "args": ["--stdio", "--autoLoadProjects", "--logLevel", "Error"],
        "startupTimeoutMs": 30000,
        "diagnosticsWaitMs": 15000,
        "languageIdByExtension": { ".cs": "csharp", ".csx": "csharp" }
      },
      // Ruby
      {
        "id": "ruby",
        "include": ["**/*.rb", "**/*.rake", "**/Gemfile", "**/Rakefile", "**/*.gemspec"],
        "exclude": ["**/.git/**", "**/node_modules/**", "**/vendor/bundle/**", "**/.bundle/**", "**/tmp/**", "**/log/**"],
        "rootMarkers": ["Gemfile.lock", "*.gemspec", "Rakefile", ".ruby-version", ".git"],
        "bin": "ruby-lsp",
        "args": [],
        "startupTimeoutMs": 60000,
        "diagnosticsWaitMs": 10000,
        "languageIdByExtension": { ".rb": "ruby", ".rake": "ruby", ".gemspec": "ruby" }
      },
      // Lua (lua-language-server)
      {
        "id": "lua",
        "include": ["**/*.lua"],
        "exclude": ["**/.git/**", "**/node_modules/**"],
        "rootMarkers": [".luarc.json", ".git"],
        "bin": "lua-language-server",
        "args": [],
        "startupTimeoutMs": 30000,
        "diagnosticsWaitMs": 6000,
        "languageIdByExtension": { ".lua": "lua" }
      },
      // Bash
      {
        "id": "bash",
        "include": ["**/*.sh", "**/*.bash"],
        "exclude": ["**/.git/**", "**/node_modules/**"],
        "rootMarkers": [".git"],
        "bin": "bash-language-server",
        "args": ["start"],
        "startupTimeoutMs": 15000,
        "diagnosticsWaitMs": 5000,
        "languageIdByExtension": { ".sh": "shellscript", ".bash": "shellscript" }
      },
      // Markdown (link validation settings ship in the generated config template)
      {
        "id": "markdown",
        "include": ["**/*.md", "**/*.markdown", "**/*.mdown", "**/*.mkd", "**/*.mmd"],
        "exclude": ["**/.git/**", "**/node_modules/**"],
        "rootMarkers": [".git", "package.json", "README.md"],
        "bin": "vscode-markdown-language-server",
        "args": ["--stdio"],
        "startupTimeoutMs": 15000,
        "diagnosticsWaitMs": 5000,
        "languageIdByExtension": { ".md": "markdown", ".markdown": "markdown", ".mdown": "markdown", ".mkd": "markdown", ".mmd": "markdown" }
      }
    ]
  }
}
```

Notes:

- Svelte resolves `svelte` and `typescript` from the workspace `node_modules`, so project-local versions win; `.svelte.js`/`.svelte.ts` runes modules are not covered because their extensions collide with the TypeScript server.
- Vue requires `@vue/language-server` v2+ (the `vue-language-server` binary) plus the workspace's `vue` package for template type-checking.
- The full commented templates (including GDScript via a headless Godot wrapper and the complete Markdown link-validation `settings`) are written to the shared config file on first run.

## Async sub-agents

### Disposable output policy

Agent scratch output (test logs, temporary reports, mockups and captures) belongs
in unique task/run directories under the current project's `.pi/artifacts/`,
never project-root `artifacts/` or release/build `.artifacts/`. Code-generated
guidance and eval defaults share `PROJECT_ARTIFACTS_DIR` in `src/artifact-paths.ts`;
do not cache an absolute workspace path. Child transcripts, parent lifecycle
state and unretired owned-launch records remain in `.pi/subagents/`; new
disposable subagent/QA evidence belongs in `.pi/artifacts/subagents/`. Preserve
already-linked evidence at its original path. Explicit release/build paths and user-requested
deliverable paths are exceptions. New prompts/profiles/examples must keep this
rule; a custom `promptOverride` replaces base guidance and must include it itself.
Disposable evidence is not universally self-cleaning: initialized-project
Desktop scratch cleanup has a 72-hour background TTL and manual Clean is immediate.
Parent-scoped child sessions are instead kept while their parent session exists,
then reclaimed after the parent is gone and the subtree is idle for 24 hours;
unretired owned-launch records remain protected, including during Manual Clean.
Export evidence that must be retained. See the Pix
[artifact storage contract](../operations/harness-artifact-storage.md).

Model selection uses the ordered candidates from each agent's Markdown file,
then applies the role's parent-provider policy and runtime capabilities.
Explicit task/CLI model overrides suppress automatic fallbacks. Setting
`ASYNC_SUBAGENTS_FORCE_CURRENT_MODEL=1` (or
`PI_SUBAGENTS_FORCE_CURRENT_MODEL=1`) deliberately selects the parent model and
strips conflicting model arguments; this is not the economical default.

The seven built-in modes are `implement-core` (Sol, then Claude Sonnet, for approved
implementation handoffs), `mechanical` (Luna, then Claude Haiku, then GLM-5.4, for
sufficiently large prescribed behavior-preserving
edits with deterministic checks), `research` (evidence gathering and focused
review, with Markdown report writing), `verify` (run checks and diagnose logs without fixing
files), `ui-qa` (real browser, terminal/TUI, and desktop-GUI verification),
`knowledge-auditor` (final affected-documentation maintenance without search setup or
knowledge-state receipts), and `oracle` (bounded second opinion and complex
architectural review). The parent owns readiness decisions. Bundled `implement`
and `delivery-review` are removed without aliases; project-local profiles under
those names remain valid. Task-specific discipline belongs in the brief.

Broad migrations and semantic regression changes never belong to `mechanical`.
Use coherent slices, an early affected typecheck and focused regression; do not
weaken assertions to make a migration pass. Oracle uses the cross-vendor frontier
pool. Compare expected net savings including failures, review, rework, duplicate
context, briefing and integration, not token price alone. No savings benchmark
is claimed; prompt policy does not enforce runtime cost/capability measurement.
See [coding acceptance guidance](agents/subagent-model-pools.md#coding-quality-and-acceptance).

For non-UI work, start with the shortest parent pass that resolves user intent,
semantics, and the main causal path. If a few targeted repository searches or
reads are enough to establish the diagnosis and desired behavior, continue in
the parent instead of spawning research that repeats the same investigation.
Write code in the parent by default. Delegate implementation only on explicit
user request, a concrete capability gap in the implementation itself, or sufficiently
large prescribed mechanical work with deterministic checks and expected net savings.
Size, parallelism, isolation, token price, or worker availability alone are not sufficient.
Research may address a named uncertainty or independent evidence track.
Mandatory UI QA, architectural review and final documentation maintenance remain exceptions.

Keep product/UX decisions and integration in the parent. Do not delegate
implementation before the cause, desired behavior, and acceptance criteria are
settled. After spawning, continue independent parent work and do not poll or wait
merely for progress. Wait only when the child result blocks the next decision and
no independent parent work remains. If requirements change, stop or rescope the
affected worker before it continues editing. Read compact results and verify
selectively rather than repeating the worker's investigation. Do trivial
reads/edits directly. Redirect a noisy command to a log without an extra LLM when
no interpretation is needed. `verify`'s no-edit instruction is a behavioral
contract, not a read-only filesystem sandbox for its shell.

Run `/ultrawork` or `/ulw` for orchestration, `/hyperplan` to pressure-test a
plan, or set `ULTRAWORK=1` to apply the orchestration prompt to normal inputs.
`ULTRAWORK_AUTO=1` classifies only the first normal input on non-GPT parents;
GPT-like parents skip that automatic transform, not ordinary delegation.

See [Model candidates and provider policy](agents/subagent-model-pools.md) for the
selection contract, configuration examples, override rules and compatibility.

### Parent-first role selection

The parent normally selects an explicit `subagentType` from the effective
system-prompt catalog, preferring a matching project-local specialist. Valid
explicit types bypass the LLM router entirely; model selection, tools, and role
instructions are still applied by the normal config resolver.
Model/thinking overrides are not substitutes for selecting a role.

The router remains enabled as a fallback for omitted types: use it when the role
is unclear or the user explicitly requests automatic routing. Only omitted
tasks are classified, in one batch; the parent's explicit choices are preserved.
Real UI QA requires explicit `subagentType: "ui-qa"`. There is no
`browser-qa` role alias; that name is valid only when a project explicitly
defines its own independent `.pi/agents/browser-qa.md` role.

Unknown explicit types and failed/incomplete automatic routing reject the
**entire spawn batch before run state or child processes are created**. The tool
returns an error with affected task IDs and available types; the parent should
correct the roles and resubmit the whole batch. Provider error responses are
failures too, not successful routes. Configured fallback router models may be
tried, but missing routes are never silently replaced with `quick`/`defaultType`.

With `routing.enabled: false`, every spawn task must supply a valid explicit
type. `defaultType` remains a preference for genuinely ambiguous LLM choices
and a legacy config-resolver default, not a spawn error fallback. Existing
callers relying on an implicit default must now choose a type explicitly.

### Project-local agents (`.pi/agents/*.md`)

Bundled roles can be selectively hidden without disabling the whole
`async-subagents` module. Use the top-level suite config key
`disabledBuiltinAgents`; a later config layer can undo an inherited disable with
`enabledBuiltinAgents`:

```jsonc
{
  "disabledBuiltinAgents": ["oracle", "ui-qa"],
  // "enabledBuiltinAgents": ["ui-qa"]
}
```

This filter applies only to bundled definitions. A project-local
`.pi/agents/<name>.md` file with the same name is still loaded and becomes the
effective role, so disabling a bundled role does not reserve or blacklist that
name. Disabled bundled roles disappear from the parent catalog, explicit spawn
validation, and automatic routing.

`builtinAgentModels` selects the primary model for bundled roles whose Markdown
profile declares an explicit model. Values are `provider/model` refs, optionally
with a `:thinking` suffix. User and project suite-config layers merge entries
by role; `null` clears an inherited choice and restores the current bundled
default. Shipped suite defaults may provide model ids for built-in roles; the
interactive `pix install --models` wizard can populate or replace role choices
from the locally available model catalog. Fallback order and model-selection policies
remain in force. Unknown,
disabled, and automatic/frontier roles are ignored; configure frontier roles
through `frontierModels`. Project-local full replacements are unaffected and
continue to use the project Registry override file. Explicit task/CLI/forced,
global, and per-role environment priorities remain authoritative, as do economy
and vendor policies. Fresh launches load changed settings; running children
are unchanged. Desktop's searchable Sub-agents pickers derive eligible roles
from bundled profiles, retain unknown stored model refs, and Reset removes the
current layer's choice so inherited user settings or the suite default applies.

A project can ship sub-agent roles as individual Markdown files in
`<project>/.pi/agents/`. The first such directory found walking up from the
session cwd is used; each top-level `*.md` file becomes a `subagentType` named
after the file. Parent and router see the short `description`; only the child
receives the Markdown body. A project's ordered `models` are the role's complete
candidate chain and are filtered only by provider policy and runtime availability.

```markdown
---
description: Use for reviewing this repo's diff — knows the house rules.
icon: eye
models:
  - zai/glm-5.3-flash
  - openai-codex/gpt-6-luna
thinking: low
tools: read, grep
retry:
  maxRetries: 1
  backoffMs: 2000
---

You are this project's staff reviewer. Apply the repo rules from
AGENTS.md before approving anything; cite file paths first.
```

- Frontmatter keys: `name` (must match the filename), `description`, `icon`, `models`, `thinking`, `tools`, `extraArgs`, `promptAppend`, `promptOverride`, `retry`, `maxResultBytes`, `timeoutMs`, and parent-model gates. Legacy `model`, `fallbackModels`, and `modelByParent` still load. Unknown keys are rejected with an error naming the file.
- Array fields accept block lists (`- item`), inline arrays (`[a, b]`), or comma-separated strings (`tools: read, grep, bash`). The frontmatter YAML subset is intentionally small: scalars, quoted strings, numbers, comments, lists, and nested maps for `modelByParent`/`retry`. Tabs, block scalars (`|`/`>`), anchors/aliases, and flow maps are hard errors naming file and line.
- The markdown body becomes `promptAppend`: it is appended after the standard generated prompt (parent objective + task + output format), so the agent still receives its task in the usual structure. Use frontmatter `promptOverride` for full prompt replacement.
- Precedence: bundled Markdown defines the built-ins, then the nearest project
  `.pi/agents/*.md` definition replaces a same-named built-in profile
  completely. Omitted fields do not inherit from the built-in. There are no
  role-name aliases or partial-merge exceptions. Markdown is the only source of
  agent role/profile definitions. The removed `asyncSubagents` section and old
  standalone config-path variables are not read.
- Files without frontmatter are skipped (a `README.md` there is fine). Definition loading is uncached: edits apply on the next config read/spawn without a restart, and the effective system-prompt catalog is rebuilt at parent-agent start.
- Bundled roles use the same format internally under `src/async-subagents/agents/*.md`; built-in and project-local profiles therefore share one parser and normalization path instead of maintaining a second role-description schema in TypeScript.
- The parent catalog explicitly prints the active bundled-role names replaced by
  project-local definitions, so chat context reflects that the local role owns
  the complete effective contract.
  The gate applies consistently to the parent catalog, auto-router, and explicit
  role validation. The built-in `knowledge-auditor` uses this flag.
- `icon` names an agent glyph for UIs that render sub-agent widgets (pix TUI panel, Pix Desktop subagents panel): `agent` (neutral default), `search`, `code`, `flask`, `globe`, `sparkles`, `brain`, `wrench`, `terminal`, `bug`, `book`, `eye`, `zap`, `rocket`. The value is passed through opaquely; unknown names render as the neutral agent icon, and status stays color-coded next to it.

### Real UI QA (browser, TUI, and desktop GUI)

The built-in `ui-qa` role runs on `openai-codex/gpt-6-luna`, with
`pi-claude-code-provider/haiku` and then `zai/glm-5.3-flash` as fallbacks. Its Markdown body
(`src/async-subagents/agents/ui-qa.md`) is a deliberately thin common contract:
test the real user-facing target, classify only the top-level backend, route
through on-demand guides, run through the unified runner, and keep deterministic
assertions as the oracle with bounded execution, owned cleanup, and private
evidence. Provider/presentation/platform details are intentionally absent from
the initial role body. The normal profile loader appends that body to the QA
child's task prompt; the parent and LLM router receive only the short
`description`. There is no additional QA skill to discover or read.

Backend specifics use progressive disclosure through bundled guides under
`src/async-subagents/agents/ui-qa/guides/`. `browser.md` is the complete Chrome Control guide; `tui.md`, `desktop.md`, and
`android.md` are compact routers. Backend-scoped detail topics cover TUI presentation, the
desktop platform driver, and Android ADB/UI Automator. The child loads the matching base guide, then only the
routed detail topic read-only via the runner:

```sh
node "$PI_UI_QA_RUNNER" guide --backend browser   # or: tui | desktop | android
node "$PI_UI_QA_RUNNER" guide --backend tui --topic native-terminal
# other examples: tui/pty, desktop/windows-uia, android/adb
```

The command resolves the guide from a backend-scoped fixed allowlist bundled
with the suite (never a model-composed path), rejects unknown/cross-backend
topics/options and extra arguments, bounds guide size, and prints only the
requested document. `probe` returns authoritative
`selection.guide = {backend, topic}`; the child reconciles that route before
`run`.

`ui-qa` authors one private declarative flow and invokes the capability-first
runner supplied in `PI_UI_QA_RUNNER`. The runner selects exactly one backend
from the target descriptor and reports candidate capabilities plus its selection
rationale. Browser routing selects the Chrome Control driver. TUI routing selects PTY semantics or
the native-terminal mirror. Desktop routing selects the capability-probed macOS
Accessibility, Windows UI Automation, or Linux AT-SPI implementation. Android is a
separate backend, used only for an explicitly selected Android target, via ADB/UI
Automator (`adb` detail topic, alias `adb-uiautomator`). This does not expand Pix
Desktop's macOS-only product support. Evidence
capabilities remain platform-specific and never replace deterministic
assertions. Unsupported platforms or missing required control permissions
return `BLOCKED`. QA does not
install GUI automation dependencies, change OS privacy/accessibility settings,
disable sandboxing, or operate unrelated user windows. Static or mock checks do
not substitute for the requested UI.

Unified flows and evidence—including automatic recordings—stay in the owning
agent's private workspace under `.pi/artifacts/subagents/`. Already-linked evidence
at older paths is preserved, not moved. Protected child transcripts, parent state
and owned-launch records remain under `.pi/subagents/`; see the
[artifact contract](../operations/harness-artifact-storage.md). Pass/fail requires a
product-visible deterministic oracle such as terminal content/state,
accessibility/app-driver state, window/dialog state, or visible control values;
screenshots are supporting evidence, not the sole oracle. Cleanup is scoped to
the PTY/session/app process created by the QA run.

#### Browser backend (Chrome Control)

The browser backend is the Chrome Control driver under
`src/async-subagents/agents/ui-qa/drivers/chrome-control/`, reached through
`backends/browser.mjs`. It runs on macOS only: it drives the running Google Chrome
through Apple Events and opens one owned tab in the front window's current
profile. That tab shares cookies and sessions; it is not isolated. Sign-in is
manual. The runner does not read or create `.pi/qa_auth.jsonc`, does not run
headless, and uses neither Playwright nor Chrome DevTools. Missing Chrome,
Automation/Apple Events permission, or Screen Recording (for screenshots) returns
`BLOCKED`; there is no fallback driver. The full schema is
`src/async-subagents/agents/ui-qa/guides/browser.md`.

`PI_UI_QA_RUNNER` is the only browser entry point; `PI_BROWSER_QA_RUNNER` is retired.
The runner validates the owning agent metadata and refuses flows outside that
workspace. Screenshot evidence stays in the owning agent's private workspace under
`.pi/artifacts/subagents/`.

Browser QA produces no video or trace evidence. Clicks and fills use synthetic DOM
events, and the origin check does not block redirects or subresource traffic.

Async-subagents also injects a lightweight oh-my-openagent-style system-prompt strategy by model: non-GPT parents get `parallel-first`, an orchestration-first hint that favors ultrawork/subagents for broad work, while GPT-like parents get `deep-work`, a direct deep-worker hint that uses subagents only when clearly useful. Explicit custom system prompts (`--system-prompt`, `SYSTEM.md`, custom templates) are respected and skip this injection by default. Disable it with `PI_AGENT_STRATEGY=off`; force a strategy with `PI_AGENT_STRATEGY=parallel-first` or `PI_AGENT_STRATEGY=deep-work`; set `PI_AGENT_STRATEGY_WITH_CUSTOM_PROMPT=1` to append it even when a custom prompt is present.

For blind-model screenshot/image inspection, use the main-session `coding-discipline` lookup tool; the bundled default uses vision-capable `zai/glm-5.3-flash`. `lookupFallbackModels` is the ordered fallback array for `lookupModel` and defaults to `[]`; lookup tries the configured chain in order. Async-subagents still supports `imagePaths` on tasks when a broader delegated track genuinely needs images, but it no longer ships a dedicated `vision` role. Provider image metadata is supplemented by an internal compatibility list for known blind models so the parent does not falsely claim visual access; this is runtime capability policy, not agent configuration.

When `subagentType` is omitted, the lightweight role router classifies the task
using the descriptions. Explicit types bypass it. Unknown types or failed
routing reject the batch, never substitute `defaultType`. Choosing a worker
model from its candidate list does not involve an LLM call.

### Role-owned candidates and parent-provider policy

Each agent declares an ordered `models` list in Markdown, or `modelSelection:
frontier` to take its candidates from the suite-level frontier list (see
[Frontier models and economy mode](#frontier-models-and-economy-mode)). There is
no other global sub-agent preset or model-pool layer. Selection preserves role order, applies
`parentProviderPolicy`, checks runtime registration/auth/capability availability,
and takes the first usable candidate. Remaining usable candidates form the quota
fallback chain. No usable model, or an explicitly empty list, rejects the whole
batch before child processes are created. A custom agent must declare candidates
instead of silently inheriting the parent model.

`parentProviderPolicy` supports `any` (default), `prefer-other`,
`require-other`, and `require-other-if-frontier`. Despite the historical name,
the policy compares model *vendors* (family owners inferred from the model id:
`gpt-*` → openai, `glm-*` → zai, `claude-*`/`opus`/`sonnet`/`haiku` → anthropic, `gemini-*` → google,
...; the provider id is the fallback), so `openai/gpt-6-astra`,
`openai-codex/gpt-6-astra`, `github-copilot/gpt-6-astra` and OpenRouter refs are
one vendor, and the parent's own model is never an "other" candidate.
`require-other` needs a known parent, removes every same-vendor candidate from the
initial and fallback chain, and rejects same-vendor explicit overrides and
`--provider` extra args. `require-other-if-frontier` applies `require-other` for
a frontier parent and `prefer-other` otherwise.

### Frontier models and economy mode

Frontier models are named once in `pi-tools-suite.jsonc`; shipped suite defaults
include frontier model ids, and `pix install --models` can replace picks using
the locally available model catalog. Roles with
`modelSelection: frontier` (bundled `oracle`) take candidates from this ordered list, so a new frontier
release can be added as a config edit:

```jsonc
{
  "frontierModels": [
    { "model": "openai-codex/gpt-6.3-astra", "expensive": true, "aliases": ["*gpt*astra*"], "roles": ["oracle"] },
    { "model": "zai/glm-5.4" },
    { "model": "anthropic/claude-opus-5-6", "expensive": true, "aliases": ["*opus*"] }
  ],
  "economy": false
}
```

- `oracle` (`modelSelection: frontier`, `vendorsByParentVendor`,
  `require-other`) pairs OpenAI parents with Anthropic candidates, Anthropic
  parents with OpenAI candidates, and other parents with OpenAI then Anthropic.
  GLM is never an oracle candidate. Vendor-list order comes first, followed by
  `frontierModels` order within each vendor; missing parent identity or no
  eligible paired candidate fails closed. The default economy list hides the
  oracle for OpenAI, Anthropic, and Z.ai parents because their paired candidates
  are expensive. It provides
  a deliberate second opinion and required post-implementation review only for
  complex architectural tasks, not routine features, local bug fixes, mechanical
  edits, or large diffs alone. There is no parent-tier gate. The separate bundled
  `frontier-review` role was merged into oracle and removed. Task complexity is
  classified by the parent, not by runtime. Bundled `implement` and
  `delivery-review` are retired without aliases; project-local profiles using
  those names remain valid.
- Entry fields: `vendor` (override inference), `expensive`, `enabled: false`
  (still recognized as frontier, never selected), `aliases` (globs recognizing
  the same model under other refs, e.g. OpenRouter), `roles` (limit an entry to
  listed roles). A later config layer's list replaces the inherited one; `null`
  restores the built-in list.
- `economy: true` (or `PI_TOOLS_SUITE_ECONOMY=1`) excludes `expensive` frontier
  models from every role's automatic selection and rejects explicit overrides to
  them; only the forced current parent model is exempt. Config is re-read on each
  spawn, so toggling needs no restart. When nothing qualifies, spawn fails with
  the excluded models named, and a cross-vendor role is hidden from the catalog.

Image-bearing tasks and `ui-qa` require confirmed image support; configured
blind-model masks override runtime image metadata. Session quota state removes
exhausted models/providers from the already-resolved chain. The fallback layer
itself does not impose provider diversity; that constraint belongs to the role.
Explicit task/CLI model overrides and `FORCE_CURRENT_MODEL` suppress automatic
fallback candidates, but do not bypass image checks, economy mode, or `require-other`.

Projects customize model economics by replacing the relevant
`.pi/agents/<role>.md` candidate list. There is no `.pi/agents/presets.jsonc`,
saved sub-agent preset selection, `AGENTS_PRESET`, or `/subagent-preset` command.

### Legacy configuration compatibility

Old built-in role names are no longer implicit aliases. `quick`, `scan`,
`review`, `deep`, `docs`, `frontend`, and `tests` are valid only when explicitly
defined as ordinary project `.pi/agents/<name>.md` files.

Within an agent Markdown file, legacy `model` plus `fallbackModels` and
`modelByParent` remain readable. `models` is a complete replacement list: it
clears inherited legacy model/fallback/parent routing. New built-ins use ordered
`models` lists and contain no parent-tier escalation maps.

The removed `asyncSubagents` section is not part of the public schema or generated
user config and is no longer read at runtime. Existing files can remain on disk
without being rewritten, but they have no effect: migrate role definitions and
model candidate ordering to `.pi/agents/*.md`, and bundled role visibility to
the top-level `disabledBuiltinAgents` / `enabledBuiltinAgents` lists. Runtime
retry structures and the separate role router continue to use the term
`fallbackModels` for actual fallback-only lists, not agent candidates.

Every sub-agent is a full persisted Pi session stored at `<cwd>/.pi/subagents/<parentSessionId>/<childSessionId>.jsonl` (see [async-subagents](agents/async-subagents.md)); there is no opt-out. The session backs `subagents action=send` cold resume of finished agents, Desktop read-only sub-agent viewer tabs and the session-navigation slash commands (`/sub-open`, `/sub-back`, `/sub-where`).

The module summary's `<scope>` means this parent scope, not a run/batch directory:
for a normal persisted parent it is `<parentSessionId>`. A keyed headless host
uses a deterministic UUID derived from project root and host session key, with
`headless-parent.jsonl` beside its child JSONLs. See the
[headless journal contract](headless-tool-api.md). The run key
`.pi/subagents/<scope>/<batch>` is a compatibility identity, not a new directory.

Every sub-agent role (including project-local and future roles) gets a private `todo` tool for non-trivial multi-step work. Each child attempt owns its list; it cannot read or overwrite the parent's project plan. `todo` remains available even with restricted or empty work-tool selections. Child todos do not enable persistence commands, thinking overrides or automatic follow-up turns; unfinished work and blockers belong in the report to the parent.

Optional work tools follow the final tool selection: only bundled `research`
requests `web_search`/`web_fetch`; `implement-core`, `mechanical` and `oracle`
request no optional tools. The tools-only loader preserves these extension names
without loading LSP or credential/setup commands. Unlike universal todo/repo, optional tools can be
removed by CLI lists/exclusions or project-local full replacements. Research
keeps canonical `read`, `grep`, and `write` rather than shell or patch aliases.
Its role limits `write` to reports by instruction, not by filesystem policy. Web uses existing
credentials/fallback and is for public evidence only, never secrets/private repo
data; missing prerequisites are reported to the parent. Council shares web
registration but retains its stricter guard.

Every role also gets the tools-only `project_search` registration (deferred; sources limited to enabled project sources, none by default) without external search setup.
Common spawn loads only the tools-only entrypoint, never setup/update commands
or the full suite. Restricted/empty tool lists and exclusions keep private todo
and `compress`; `project_search` stays in the CLI allowlist but is active and
executable only when the child's project has at least one project search source enabled in `search.sources`
(see [project search](../search/project-search-agent-tool.md)). Enabled sources
and `patch:` then have the same consent, provider and cancellation safeguards as
ordinary Pi. No implicit external-backend setup is attempted.

Sub-agent child sessions are stored in the current project's `.pi/subagents/<scope>/` and survive main-session shutdown; the `runDir` compatibility key identifies a batch but is not a run directory. Run and agent records are kept session-natively as lifecycle entries in the parent session; there is no `registry.json`, and legacy run directories are ignored. `subagents({ action: "status" })`, `wait`, and `stop` can omit `runDir` to target the latest batch of the current parent scope, and `subagents({ action: "result", agentId: "..." })` resolves the latest-launched record for that `agentId` even if the exact `runDir` was lost during compaction or the session closed. Result reads always return a summary-first response with artifact paths; raw transcripts and full diagnostic logs are not inlined, which avoids IPC/socket buffer overflows. Include `runDir` when you need an older or non-latest run, and use `cleanup` with `delete=true` to remove collected old runs. On normal main-session shutdown, Pi stops that session's sub-agents but preserves run files, reports, attachments and session records; reload and fork shutdowns also skip stopping. Desktop scratch evidence keeps its 72-hour background TTL and immediate manual Clean. Parent-scoped sessions instead follow parent existence plus 24 hours of subtree inactivity after the parent is gone; Manual Clean preserves unretired owned-launch records (see the [artifact contract](../operations/harness-artifact-storage.md)). The draft macOS owned launcher prevents explicit cleanup while containment or either UUID launchd service's retirement is uncertain; stopping the bridge alone never authorizes deletion. This candidate remains gated on G1/T3 acceptance (see `wiki/tools/agents/async-subagents.md` in the Pix repository).

New launches do not write per-agent `launch.json`, `result.json`,
`retry_count`, `started_at`, `finished_at`, `exit_code` or queued prompt
sidecars. Parent `pi-tools-suite:subagent` entries carry launch, retry,
completion, result and progress state; child JSONLs live directly under the
scope with `subagent_meta`. The compatibility `runDir` key is an identity,
not a directory. Existing legacy transcripts remain inspectable through ACP's
read-only resolver, not a lifecycle-state importer.

Diagnostics and disposable evidence are distinct from the durable session
records. See the [session-native lifecycle contract](agents/async-subagents.md)
and [artifact policy](../operations/harness-artifact-storage.md) for current
ownership, recovery, retention, output bounds and debug logging. Old sidecar
paths are not instructions for new writers.

Runtime concurrency defaults to 5 agents per project and the global result summary bound defaults to 100000 bytes. These are internal engine defaults rather than normal user configuration. The fallback watchdog is 3 hours (10,800 seconds) if no timeout is specified. Per-agent `retry`, `maxResultBytes`, and `timeoutMs` belong in agent Markdown; spawn calls and individual task objects can pass `timeoutSeconds` to override the watchdog with a shorter or longer timeout. Explicit timeouts are not capped at 3 hours; the macOS owned-launch supervisor uses the same resolved timeout. Stop requests mark running, queued planned, and retry-pending agents as `stopped` so queued work is not launched later. Completed agents persist structured result metadata in parent session entries for parent-agent chaining, not a `result.json` sidecar.

## OpenCode credential import

`/opencode-import` migrates only credential formats with an explicit Pi mapping: OpenAI OAuth to `openai-codex`, OpenAI API keys to `openai`, GitHub Copilot OAuth, Z.ai aliases, and one matching OpenCode Antigravity account. It does not migrate OpenCode model definitions, defaults, MCP servers, plugins, instructions, or tool settings.

The default source is `OPENCODE_AUTH_CONTENT`, `OPENCODE_DATA_DIR/auth.json`, or the XDG/default OpenCode data directory. The destination is the active Pi agent directory, including `PI_CODING_AGENT_DIR`. Existing Pi credentials are preserved; pass `--force` only to replace supported entries intentionally. Successful writes are atomic, use restrictive file permissions, and trigger a runtime reload. The command also accepts `--path`, `--auth-path`, `--antigravity-path`, `--skip-auth-json`, and `--skip-antigravity` for controlled migrations.

## Web search

`src/web-search` registers `web_search` (keyless DuckDuckGo HTML first, then keyless Brave Search, then optional Tavily), `web_fetch` (direct public-page fetch with local Markdown extraction), and the `/web-credentials` setup command:

- `web_search` posts `{ query, max_results }` and returns formatted title/URL/snippet results plus structured `details.results`.
- `web_fetch` takes `{ url }`, fetches a direct public HTTP(S) page over Node HTTP(S) with a `Pix-Reader` user agent and a Markdown-preferring `Accept` header, retries once with a browser user agent after a 403, 429 or 503 response, passes Markdown responses through, and otherwise extracts Markdown locally from HTML with page chrome (ads, sidebars, navigation boxes, link bars and similar) removed (parse5 parses HTML only). Output is `Title:`, `URL:` (final URL) and `Content:` sections. It never uses Ollama, Tavily, rdrr, or site APIs; it rejects URLs with embedded credentials, non-public addresses (checked at connection time, including redirects), PDFs and other unsupported types, and responses over 1 MiB.
- `/web-credentials` can set, inspect, or clear the stored Tavily API key; it applies to `web_search` only. Notifications and status output never display key values.

`web_search` has no Ollama provider and no local Ollama daemon or autostart. Requests time out after 30 seconds by default. Override globally with `PI_WEB_SEARCH_TIMEOUT_MS` or per call with `timeout_ms` (maximum 120000 ms). Tool results include `host`, `timeoutMs`, and truncation metadata in `details`; `web_fetch` results use `provider: "local"`, and its timeout bounds the whole fetch, download and extraction.

Configure a Tavily key to enable a final fallback for `web_search`. After keyless DuckDuckGo and Brave Search both fail or return no results, `web_search` retries through `https://api.tavily.com/search`. `web_fetch` has no fallback provider. The Tavily key is sent only in Tavily's bearer authorization header and is never accepted as a tool parameter or included in result details. Tavily results set `details.provider` to `tavily`, Brave results to `brave` and DuckDuckGo results to `duckduckgo`. Fallback results include the first provider failure under `details.fallbackFrom` and every earlier failure, in order, under `details.failures`.

The keyless DuckDuckGo provider needs no key and runs first. It fetches `https://html.duckduckgo.com/html/?q=<query>` over native Node HTTPS (no `curl`) with a browser user agent and `Accept-Encoding: identity`, follows at most 4 redirects, caps the response at 2 MiB, and parses the results page locally (about 10 results per query, no pagination). HTTP 202 is reported as a challenge and HTTP 429 as a rate-limit error. This is best-effort parsing of a public page, not a documented API.

The keyless Brave Search provider needs no key and runs second, after DuckDuckGo and before Tavily. It fetches `https://search.brave.com/search?q=<query>&source=web` through the system `curl` binary (no shell), parses the returned HTML locally, and caps the response at 4 MiB. This is best-effort parsing of a public page, not a documented API.

The recommended interactive setup is:

```text
/web-credentials
```

Choose the Tavily option, paste the key, and it becomes active for later calls without a reload. The key is stored under `tavily` in `~/.config/pi/pi-tools-suite-credentials.json` with mode `0600`; other fields in that file are left untouched. The same command can show the configuration source or clear the stored key without displaying it.

The command displays the official Tavily key page before opening its menu:

- Tavily: <https://app.tavily.com/home>

Environment variables remain supported and take precedence over stored keys:

```bash
export TAVILY_API_KEY="tvly-..."
```

For `web_search`, the timeout applies independently to each provider attempt, so failed DuckDuckGo and Brave requests followed by Tavily can take up to roughly three times the configured timeout (two attempts without a Tavily key). Tavily Search fallback uses basic search and clamps `max_results` to Tavily's documented maximum of 20.

Troubleshooting:

| Symptom | Fix |
| --- | --- |
| `Tavily ... rejected TAVILY_API_KEY` | Update the Tavily key through `/web-credentials` or `TAVILY_API_KEY`. |
| `Tavily ... limit was exceeded` | Check Tavily usage/plan limits in the Tavily dashboard. |
| `DuckDuckGo Search returned a challenge page (HTTP 202)` or `DuckDuckGo Search returned an unrecognized page` | DuckDuckGo challenged the request or changed its results page; the chain continues to Brave Search. Wait and retry later. |
| `Brave Search rate limit was exceeded (HTTP 429)` | Brave throttles keyless search; the chain continues to Tavily when a key is configured, or wait and retry. |
| `Brave Search returned an unrecognized page (possible CAPTCHA or layout change)` | Brave served a CAPTCHA or changed layout; open https://search.brave.com in a browser to confirm. |
| `curl is not installed` | Install the system `curl` binary; keyless Brave Search requires it. |
| `web_fetch requires a public HTTP(S) URL` | Pass an `http:`/`https:` URL without username or password. |
| `web_fetch ... private` / `127.0.0.1`-style blocked address | The target resolves to a private network; `web_fetch` does not fetch it. |
| `No readable content found` / `web_fetch failed` | The page may need JavaScript, block automated access, be empty, or use an unsupported type; open it in a browser to confirm. |
| `Page exceeds the 1 MiB limit` / `Server ignored uncompressed content request` | `web_fetch` reads at most 1 MiB of uncompressed content; use a smaller page. |
| `web_fetch request timed out` | Increase per-call `timeout_ms` or `PI_WEB_SEARCH_TIMEOUT_MS`. |

Do not send secrets, tokens, private repository text, or credential-bearing URLs through these tools. `web_search` sends its query to DuckDuckGo, then Brave Search and, on fallback, Tavily; `web_fetch` requests the given URL directly from this machine.

## Layout

```text
pi-tools-suite/
  index.ts
  package.json
  src/
    index.ts
    coding-discipline/
    async-subagents/
    lsp/
    comment-checker/
    session-name/
    session-recovery/
    session/
    repo-discovery/
    antigravity-auth/
    opencode-import/
    question/
    todo/
    model-tools/
    background-shell/
    usage/
    web-search/
    tool-search/
    truncation-metadata-normalizer/
    dcp/
    prompt-commands/
    resource-registry/
    credential-firewall/
    telegram-bridge/
    codex-reasoning-fix/
  docs/
  licenses/
  scripts/
  test/
```

## Checks

```bash
npm run smoke
npm test
npm run typecheck:async-subagents

# Optional longer/e2e checks
npm run test:async-subagents-e2e
npm run test:async-subagents-selection-e2e
npm run test:e2e
```

Deterministic tests isolate developer-local state. `test/async-subagents/tools.test.ts` runs each test with a temporary `HOME`, so a user's `~/.config/pi/pi-tools-suite.jsonc` role models cannot route spawns during tests. `test/project-search-task-sync.test.ts` clears the inherited Pix host markers `PIX_ACP_SESSION_STATE_BRIDGE`, `PIX_QUESTION_RPC_BRIDGE`, and `PIX_CONFIG_PROFILE`, because the suite diagnostics singleton caches its first sink.

`test/tool-descriptions.test.ts` enforces character ceilings on model-facing tool text (description, snippet, guidelines) for the suite's tools and the shared discovery and agent-strategy prompts, and requires every tool description to stay within the 4096-character Claude Code MCP limit. `test/deferred-exposure-sdk.test.ts` checks, against the pinned SDK, that a tool with `deferred` exposure is absent from the Claude Code provider catalog/system prompt and from the Codex Responses `additional_tools` payload until `tool_search` loads it. When the opt-in `tool-search` module is enabled, it activates `tool_search` and makes `session`, `web_search`, and `web_fetch` deferred; children with `PI_MODEL_SUITABLE_TOOLS_PRESERVE_SELECTION` keep direct tools and no `tool_search`. Its registration decision is covered by `test/tool-search.test.ts`.

Prompt budget: `node external/pi-tools-suite/scripts/prompt-budget.mjs [session.jsonl|sessions-dir] [--json] [--prompt-file <system-prompt.txt>]` measures persistent prompt size from the first system message of a persisted Pi session (per-section sizes, per-tool schema sizes, totals, and ~tokens as chars/4). The default target is the newest session for the current cwd under `~/.pi/agent/sessions/<slug>/`. Blocks injected by `before_agent_start` through a forced `systemPrompt` (agent strategy, Desktop guidance) are not persisted in sessions; `--prompt-file` adds a captured provider system prompt to include them.

### Prompt evaluations

Prompt evaluations are opt-in because they call a real model. They cover model-facing behavior that deterministic tests cannot prove: tool selection for `todo` and `compress`, async-subagent delegation/lifecycle boundaries, default internal role routing, ultrawork classification, and DCP summary retention. They are intentionally excluded from `npm test`.

```bash
# Full prompt-eval suite
npm run test:prompt-evals

# Focused suites
npm run test:prompt-evals:tool-selection
npm run test:prompt-evals:async
npm run test:prompt-evals:dcp
```

The default live model is `zai/glm-5.3-flash`. Override it for the whole suite with `PI_TOOLS_SUITE_E2E_MODEL=provider/model`, or use the existing component variables such as `TOOL_SELECTION_E2E_MODEL`, `ASYNC_SUBAGENTS_MODEL`, `ASYNC_SUBAGENTS_ROUTING_E2E_MODEL`, and `DCP_SUMMARY_E2E_MODEL`. The normal deterministic coverage remains `npm test`; run prompt evals after changing tool descriptions, routing/classifier prompts, DCP summary prompts, or the default evaluation model.

### Unified eval harness

`test/evals/` adds a shared deterministic + live-model eval layer. The coverage
gate requires every registered extension and model-facing tool to have a
deterministic contract. The initial live corpus contains 19 cases across tool
selection, coding quality, orchestration/escalation, and negative overuse
controls. Coding-quality fixtures use executable behavioral checks rather than
an LLM judge, while reports compare parent/worker tokens, provider-reported cost,
tool calls, changed files, and elapsed time.

```bash
# Deterministic coverage/contract gate only
npm run test:evals:contracts

# Live matrix as Bun tests. Models are comma/semicolon separated.
PI_TOOLS_SUITE_EVAL_MODELS='zai/glm-5.3,openai-codex/gpt-6-luna,openai-codex/gpt-6.1-sol' \
  npm run test:evals:live

# Produce JSON + Markdown comparison artifacts.
PI_TOOLS_SUITE_EVAL_MODELS='zai/glm-5.3,openai-codex/gpt-6-luna,openai-codex/gpt-6.1-sol' \
  npm run evals:report

# Focus the report runner when iterating
PI_TOOLS_SUITE_EVAL_MODELS='zai/glm-5.3' \
PI_TOOLS_SUITE_EVAL_CATEGORIES='coding-quality,negative' \
  npm run evals:report
```

Live evals are opt-in. The deterministic coverage registry is part of normal
tests, so adding an extension or tool without eval coverage fails the gate. See
[`docs/evals.md`](../development/testing/evals.md) for the architecture, complete 19-case catalog,
fixtures, assertions, metrics, model matrix, report format, environment
variables, CI recommendations, and the procedure for adding new evals.

Supporting docs and historical standalone README content are kept in `docs/`; third-party license texts are kept in `licenses/`.

## SDK pin

This suite runs inside the Pi host process, so its `@earendil-works/*`
peerDependencies (`pi-ai`, `pi-coding-agent`, `pi-tui`) must match the host Pi
SDK version exactly. Otherwise npm can resolve a stale copy in this package's
own `node_modules` and cause a double-load when the versions drift.

The host repo keeps these aligned: `npm run sync:sdk-pin` rewrites these
peerDeps to the host version, and `npm run sync:sdk-pin:check` reports drift
(non-zero exit). When you bump the Pi SDK in the host `package.json`, the host
runs `sync:sdk-pin` and then you reinstall here:

```bash
npm install --ignore-scripts
```

The suite deliberately does not bump its own `version` field for SDK changes;
its peerDeps carry the version.

## Third-party notices

Parts of this extension suite are based on or adapted from code by other vendors and projects. The corresponding license texts and notices are included in `licenses/`.

<!-- pix:wiki-check {"version":1,"status":"attempted","runId":"19234a89-390d-4a92-841c-d7eb9a972182","contentHash":"db47387fff54092d7ad08a157048b0886402b95da204c661238b66e8e5eac823","checkedAt":"2026-10-31T14:05:09.537Z","maxDocumentChars":128000} -->
