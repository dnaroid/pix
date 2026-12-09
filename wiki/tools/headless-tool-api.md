# Headless Tool API

The `src/headless/api.ts` entrypoint runs the actual `pi-tools-suite` tools
without opening an interactive Pi parent session or ACP. It loads the
original extension registration functions and calls their real `execute()`
implementations. The ordinary tools do not call an extra LLM. The `subagents` tool can launch delegated Pi agents; the cloud operations of `audio_analyze` use the selected audio model only with the explicit user grant.

## Use as a TypeScript API

```ts
import { createHeadlessToolApi } from "./src/headless/api.js";

const api = await createHeadlessToolApi({
  cwd: "/absolute/project/path",
  model: { provider: "openai", id: "gpt-6" },
});

const inventory = api.inventory();
// inventory.profile === "codex"
// inventory.nativeTools === ["read", "shell", "apply_patch"]
// inventory.tools: original SDK + Pix extension tool schemas

const result = await api.execute("read", { path: "src/index.ts" });

const roles = await api.execute("subagents_catalog", {});
// Includes project-local .pi/agents/*.md profiles

const writable = await createHeadlessToolApi({
  cwd: "/absolute/project/path", readOnly: false,
});
await writable.execute("read", { path: "src/index.ts" });
await writable.execute("shell", { command: "git status" });
// writable.execute("apply_patch", { input: "*** Begin Patch\n..." })
```

Run this source API using `node --import tsx` from the Pix checkout. For a
process boundary, `src/headless/cli.ts` accepts one base64url-encoded JSON
request per invocation, with `operation: "list"` or `"call"`, `cwd`,
`model`, and `tool`/`args` for calls. The CLI returns one JSON object on stdout.
`cwd` must be an absolute path in the host OS's native syntax (including
Windows drive-letter paths). The detached subagent broker passes the TypeScript
loader as a file URL so Node can resolve it on Windows as well as Unix.
For `todo`, the trusted MCP host also sends an opaque `todoSessionKey` that
identifies the current ChatGPT conversation **and** selected project. Catalog startup can send `catalogInventory: true` for `list` only. This publishes schemas for potential project opt-ins without granting them; execution still checks the selected project on each call. The catalog search schema offers all five project sources, but the per-call search registration and engine use only enabled sources. No project search watcher is started. The headless shell schema omits background job arguments, and search omits the cross-project override.

## Tool descriptions and MCP instructions

The `list` response returns the actual Pix GPT/Codex tool descriptions and
schemas. The MCP host publishes those descriptions in `tools/list`; it does
**not** copy Pix `promptSnippet`, `promptGuidelines` or system-prompt hooks
into `initialize.instructions`. The MCP server uses that separate field only
for its short project/workspace/transport contract.

Most Pix descriptions are passed through unchanged. Catalog-mode search describes the selected-project policy instead of the startup root, and headless audio describes the supported local/cloud operations. `project_tasks` already
has its headless-mode authorization description. The `subagents` adapter
changes the two incompatible parent-session statements: `subagentType`
must be explicitly chosen from `subagents_catalog` because there is no LLM
role router, and ChatGPT MCP does not receive automatic child-completion
follow-ups. The headless task schema also marks `subagentType` as required,
and both the direct API and the CLI reject missing roles before launching
the broker. `spawn` returns after scheduling; call `status`, `wait` or
`result` when a result is needed.
If those upstream statements change, the adapter fails closed for review
instead of publishing contradictory guidance.

The complete Pi system prompt, `coding-discipline`, DCP, provider hooks,
custom prompt files and other `before_agent_start` sections are not
collected or forwarded. Project-specific instructions come through the
MCP host's per-chat `projects` and `skills` tools, and role definitions
come through `subagents_catalog` for the selected project. Changing the
published tool descriptions requires reconnecting ChatGPT to the updated
MCP daemon; ordinary Pix tool calls still execute from its source checkout.

## Model-aware selection

**The caller must identify the actual calling model.** The default host model
for the ChatGPT bridge is `openai/gpt-6`, yielding Pix's `codex` profile via
the existing `detectModelProfile()` and `selectSuitableToolsForModel()`.
Claude tool names are not substituted when a GPT client is connected. The
inventory's `nativeTools` returns the matching base-tool names, but those
tools **are now registered and executed** using `createReadToolDefinition()`
from Pi SDK and the original `model-tools` aliases for `shell` and
`apply_patch`. The headless host runs Pix's existing `session_start` tool
selector without running other modules' session hooks.

The standalone module set includes `project_search`, `project_tasks`, and the **original** Pix `todo` and
`subagents` tools. The additional headless-only `subagents_catalog` tool
discovers the effective built-in and project-local role names. Other
Pi-session hooks still need audited adapters; this is not a generic mock
of the entire `ExtensionAPI`.

In writable mode the default-enabled [audio-analyze module](audio-analyze.md)
registers its original `audio_analyze` executor. The standalone inventory
publishes `status`, `inspect`, `semantic`, and `transcribe` (no microphone
or interactive package installer). The trusted host supplies the exact selected
workspace for source files and artifacts; a parent repository cannot extend
that scope. Cloud modes require the daemon user's
`PIX_AUDIO_ANALYZE_ALLOW_UPLOAD=1` environment grant and OpenRouter credentials;
the selected model still comes from the global Model Wizard configuration.
Read-only hosts omit the tool, since it can write artifacts and upload audio.
The normal suite module switches still apply. PNG results use the existing
MCP image transport; images over 2.5 MiB are returned as a saved path instead
of exceeding the 4 MiB JSON response budget. Pi interactive exposure remains
deferred; the standalone MCP inventory supplies the schema to the client,
which owns tool discovery. A new inventory requires a daemon restart and
client reconnect.

## Todo state and project agents

Pix `todo` ordinarily persists in Pi JSONL session history. ChatGPT does not
have a Pi parent session, and each headless CLI request is a new process.
The bridge therefore calls Pix's original reducer/tool **unchanged**, then
persists its committed state at `~/.pi/headless-todos/<session-hmac>.json`.
The HMAC is scoped to deployment, ChatGPT conversation, and selected project.
Writes use an exclusive lock and atomic replacement to prevent concurrent
requests from overwriting one another. This does not automatically migrate
the old MCP `get_plan`/`update_plan` state or a Pi JSONL session's todos.
The read-only bridge supports `todo` actions `list`, `get`, and `export`;
normal mode supports the whole original Pix `todo` action schema.

Pix `subagents` supports its original `spawn`, `status`, `wait`, `result`,
`stop`, and `cleanup` actions. `subagents_catalog` reads the current
project's `.pi/agents/*.md` definitions alongside built-in roles; pass
the intended role in `tasks[].subagentType` for `action: "spawn"`. The
headless parent has no interactive Pi session or model router, so automatic
LLM-based selection of missing roles is not supported; use an explicit
subagent type and let its configured models/fallbacks select the child.

For explicit `ui-qa` roles or spawn tasks with image attachments, Pix's
model selector needs a registry with verified image-capable models.
Headless now lazily initializes the SDK's **local ModelRuntime registry**
for these spawn requests only, using the usual Pi model and credential
configuration with network catalog refresh disabled. It passes the
real available-model metadata to Pix before a child process can launch,
and still requires the role's ordered model candidates to have confirmed
image support. Ordinary nonvisual calls do not initialize that registry;
the bridge never starts a parent Pi agent or assumes every configured
model is vision-capable. Model selection failure never launches a child.

Sub-agent spawns run in a detached **broker process**. It calls the original
Pix `subagents(action=spawn)` and owns RPC streams, callbacks, timeouts and
completion after the initial MCP response. The headless CLI omits
`watchSeconds`; use `subagents(action="wait")` separately.

Storage follows [0072](../decisions/0072-session-native-subagents.md), not a
per-run sidecar tree. `runDir` remains a compatibility run key
`<project>/.pi/subagents/<scope>/<batch>` (identity, not a directory).
Children are JSONLs directly under `<scope>/`; lifecycle outcomes are
`pi-tools-suite:subagent` entries in the parent. A stable host session key
gives headless calls a deterministic scope and
`<scope>/headless-parent.jsonl` journal so later CLI processes can hydrate it.
Without a session key, parent records are process-local.

The acknowledgment is published by completed-write atomic rename. The broker
keeps a **referenced** completion poll until every scheduled agent has terminal
status and a durable parent-record receipt: `finishedAt` plus an exit code
(or stopped), no pending retry and no active process. It does not wait for
`exit_code` sidecar files or treat a dead PID as finalization. IDs come from
resolved task previews. A stale failure during retry backoff is not completion;
transient poll failures do not abandon ownership. Explicit cleanup that removes
the run's records ends the poll.

Diagnostics, including the broker PID, go to
`.pi/artifacts/subagents/<batch>-headless-broker.log`, not under the identity
key. Offline broker and lifecycle regressions cover survival after the initiating
CLI exits, delayed settlement and the no-referenced-handles window. Older
sidecar-based test narratives describe the replaced implementation.

## Boundaries

- The default is **read-only**: `read`, `project_search` (only while
  a project search source is enabled), `project_tasks` list/get (only when
  `agentTools.project_tasks` is `true`), `todo` list/get/export, and `subagents_catalog`.
  `readOnly: false` also enables original Pix `shell`, `apply_patch`,
  writable `todo`, and async `subagents`.
  Project task mutations require `projectTaskWrites: true` in the direct API.
  The writable headless CLI enables these original Pix operations only with
  the independent `--allow-write` host flag. Callers must ensure task changes
  follow an explicit user request.
- `project_tasks` cannot launch tasks in any host. Use the Desktop Tasks Run
  entry point for normal task sessions; async subagents remain a separate API.
- The **host** sets an absolute canonical cwd for every call. Relative paths
  resolve from this root; absolute paths are accepted for `read`/`apply_patch`
  only when they stay within it. The wrapper rejects `../` escapes, symlink
  escapes (including links in parent path components) and unsafe patch paths.
  `project_search.projectPath` is disallowed.
- Original Pi `shell` uses `ctx.cwd` and Pix's workdir validator. A shell
  command is **not** limited by cwd: it may `cd`, read and write outside the
  project when run without a sandbox. In the MCP Pix-first integration,
  shell executes directly on the host, starting from the project selected
  by this ChatGPT conversation. There is no macOS Seatbelt wrapper.
  Normal desktop mode retains its native approval for nontrivial shell calls.
- The minimal `pi.exec` shim rejects every executable. The original Pix `shell`
  tool intentionally invokes Pi's shell executor when write mode is enabled.
- The MCP bridge uses one short-lived CLI process per ordinary call, plus a
  dedicated long-lived broker for async subagent spawning. There is no
  interactive parent Pi runtime. Semantic search can still use the normal
  Pix configuration and update disposable search caches.
- Headless loads only the supported modules and model-specific aliases.
  DCP, LSP lifecycle hooks, providers, interactive UI and slash commands
  are not exposed.

Regression tests: `bun test external/pi-tools-suite/test/headless.test.ts
external/pi-tools-suite/test/headless-broker.test.ts`.

<!-- pix:wiki-check {"version":1,"status":"clear","contentHash":"f3e214ecaa7c82b8a0982ce71a851bd6253782d0abc64d9c725da6197b863701","checkedAt":"2026-10-31T12:40:39.313Z","modelRef":"zai/glm-5.3-flash","scope":"retrieved-passages","checkedSources":12,"candidateSources":68,"reportLanguage":"ru"} -->
