# 0079 — Opt-in tool search with project_search kept active

- Status: accepted
- Recorded: 2026-12-02
- Decided: 2026-12-02
- Owner / approval evidence: user requests in a Pi session on the
  frontier prompt-diet plan: put `tool_search` in Pix behind a flag and make
  `session`/`web_search`/`web_fetch` deferred, with before/after measurement;
  then decide whether `project_search` loads through `tool_search` or stays
  force-activated. The parent reported the paired eval result below, the user
  continued with the next plan step and later asked for this record.
  Conversation only; no durable transcript is cited.
- Governing spec: [Tools suite](../tools/suite.md) (`tool-search` module),
  [Project search agent tool](../search/project-search-agent-tool.md),
  [Evals](../development/testing/evals.md) (Tool search loading)
- Replaces / replaced by: none

## Context

The constant part of each request (system prompt plus tool schemas) was about
70k characters, and rarely called tools sent their full schemas and guidelines
every turn. A parent count over local saved sessions
(`~/.pi/agent/sessions/`, 95 sessions since 2026-11-15, reported in the
prompt-diet plan, not a retained artifact) found `session` called 4 times and
`web_*` 3 times. SDK `deferred` exposure keeps an inactive tool out of the
provider payload until `tool_search` loads it, but Pix never activated
`tool_search`.

## Observations and sources

- `external/pi-tools-suite/test/deferred-exposure-sdk.test.ts` (SDK 1.7.0)
  verifies that a deferred tool is absent from the Claude Code tool catalog
  and system prompt and from the Codex Responses `additional_tools` payload
  until `tool_search` loads it.
- Measured SDK session with the module off/on: 10,285 → 5,791 characters
  (−4,494). `session` 2,138, `web_search` 733 and `web_fetch` 532 leave the
  request; `tool_search` adds 615. This was measured before the `session` text
  was shortened (3,187 → 1,729), so the current saving is smaller; it was not
  re-measured.
- Live `toolsearch.*` cases
  (`external/pi-tools-suite/test/evals/tool-search-cases.ts`): 9/9 on Opus,
  GPT-6.2-sol and GLM-5.4. Each model called `tool_search` first, then
  `session` or `web_search` with correct arguments.
- Paired live `toolsearch.project-search-*` cases, one run per model on Opus,
  GPT-6.2-sol and GLM-5.4: `project_search` loaded on demand scored 0/6 (no
  model searched for it; all went to Glob/Grep/Read or shell), force-activated
  scored 6/6. Deferring it would have saved 3,952 characters per request at the
  text size of that time with all five sources enabled.
- Logs and measurement files were kept under `.pi/artifacts/prompt-budget/`,
  which is disposable; the commits `ca558a1f` (module, tests, cases) and
  `b2751891` (project_search cases and shortened text) are the durable record.
- Not tested: whether naming `project_search` in `tool_search` guidance would
  make models load it.

## Decision

Add an experimental `tool-search` suite module, off by default. When enabled it
activates the SDK `tool_search` tool and registers `session`, `web_search` and
`web_fetch` with `deferred` exposure. Children that preserve an explicit tool
selection keep direct tools and get no `tool_search`.

`project_search` is not left to on-demand loading. It is registered with
`deferred` exposure regardless of the module, but its source gate
(`gateAgentToolActivation`) adds it to the active tools whenever a project
search source is enabled, and active tools are declared to the model. The
module does not change that gate. The measured module-on request with this
gate declared `project_search` (2,534 characters at the time). Its cost is
reduced instead by shortening its text (3,863 → 1,571 characters).

## Alternatives

- Load `project_search` on demand through `tool_search`: rejected after the
  0/6 paired result; models do not search for a tool they do not know exists.
- Name `project_search` in the `tool_search` guidance: not tried; the hint
  would consume part of the saving and its effect is unknown.
- Enable the module by default: not chosen while the full Gate B eval set has
  not been run with it.
- Keep every tool direct and only shorten texts: done in parallel, but it does
  not remove whole schemas of tools that are almost never called.

## Consequences

- With the module on, requests are shorter, but a model may miss `session` or
  web tools when it does not think to call `tool_search`; the evidence is one
  small live set.
- Exposure is decided at registration, so changing the flag needs a reload or
  a new session.
- `project_search` keeps its schema in every request where a search source is
  enabled, about 1.6k characters after the text cut.

## Revisit when

- A full Gate B run with the module on shows lower tool-selection pass rates
  than with it off.
- Models start discovering unknown tools through `tool_search`, or a cheap hint
  makes on-demand `project_search` pass the paired cases.
- The SDK changes how `deferred` exposure or `tool_search` reaches providers.
