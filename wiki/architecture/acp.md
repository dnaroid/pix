# pix-acp

ACP (Agent Client Protocol) adapter that embeds the pi coding agent into ACP
clients such as the Zed Agent Panel. Fork-in-progress of
[pi-acp](https://github.com/svkozak/pi-acp) with pix-specific integrations.

**Status: prompt pipeline + extension UI bridge + session management work
end-to-end.** Each `session/new` spawns pi's bundled RPC entry;
`session/prompt` forwards text/image content, streams
`agent_message_chunk`/`agent_thought_chunk` and tool calls as
`session/update` notifications, and resolves with a mapped stop reason;
`session/cancel` aborts the run; `session/close` stops the pi process.
Extension dialogs (`ctx.ui.select/confirm/input/editor`) are bridged to ACP
form elicitations when the client advertises `elicitation.form`. Sessions
persist to `~/.pi/agent/pix-acp/sessions.json` enabling `session/list`,
`session/load` (with history replay), `session/resume`, `session/fork`, and
`session/delete`; model & thinking level are exposed as
`session/set_config_option` config options; pi TUI built-in slash commands
(`/compact`, `/name`, `/model`, `/thinking`, …) are intercepted locally while
extension commands, prompt templates and `/skill:*` pass through to pi.

## Architecture

```
Zed (Agent Panel)  <--ACP JSON-RPC over stdio-->  pix-acp  <--JSONL RPC over stdio-->  pi RPC entry
```

- Entry point; wires stdio streams, config, logger.
- `src/acp/pix-acp-agent.ts` — ACP method handlers, the session registry
  (one ACP session → one `pi` process), and the prompt-run lifecycle
  (`agent_start`/`agent_end`/`agent_settled` → ACP stop reason).
- Stateful translation of pi
  `JsonAgentSessionEvent`s into ACP `session/update` notifications
  (message/thought chunks, tool calls with titles/kinds/locations, structured
  edit/write diffs).
- Coalesces adjacent streamed text
  chunks and content-only tool progress updates per session. Synchronous bursts
  flush at the end of the current microtask (without timer latency); clients may
  receive fewer, larger text chunks than the underlying pi deltas.
- Maps pi `extension_ui_request` dialogs to
  ACP form elicitations and the answers back to `extension_ui_response`
  lines on pi's stdin. Extension `notify` feedback from commands and background
  warning/error notifications (including startup failures) becomes live system
  transcript rows. Extension custom messages with `display: true` (for example `/health` reports) become system rows as `agent_message_chunk` with messageId `pix-system:custom:<customType>:<timestamp>`, text capped at 32000 characters (`src/acp/custom-message-update.ts`). They are forwarded live on `message_end` and again on session replay (`session-replay.ts`, full and deferred history); `display: false` messages stay hidden. Background info/status/widget updates are ignored except for
  Pix's structured state channels.
- Persistent ACP↔pi session map
  (`~/.pi/agent/pix-acp/sessions.json` by default) backing
  `session/list`/`load`/`resume`/`fork`/`delete` across adapter restarts.
- Pi model & thinking level surfaced as ACP
  `configOptions` (grouped provider/model select, thought-level select) and
  applied via `session/set_config_option`.
- Replays persisted pi history on
  `session/load` as `user_message_chunk`/`agent_message_chunk` updates plus
  `tool_call`/`tool_call_update` pairs with their results.
- Interception of pi TUI built-in slash
  commands (`/compact`, `/name`, `/export`, `/autocompact`, `/steering`,
  `/follow-up`, `/model`, `/thinking`) inside `session/prompt`; anything
  else starting with `/` (extension commands, templates, `/skill:*`) is
  forwarded to pi unchanged.
- Thin wrapper around the SDK `RpcClient`
  (`@earendil-works/pi-coding-agent`) that spawns its Node-readable RPC entry.
  The Pix RPC entry (`acp/src/pi/pix-rpc-entry.js`) loads the SDK through
  `acp/src/pi/sdk-bundle.js` `loadPixSdk()`: it imports the SDK bundle, publishes
  the bundle's virtual-module map at `Symbol.for('pix.sdk.bundle-modules')`, and
  installs a `node:module` `registerHooks` redirect so bare SDK specifiers
  (including native `.js`/`.mjs` extensions) share the bundle's instances. If
  `registerHooks` is missing or the layout/identity check fails, it logs
  `rpc:sdk-bundle-fallback` and uses the unbundled dist.
  The ACP process entry (`acp/src/main.ts`, built to `acp/dist/main.js`) is a
  thin bootstrap: it awaits the same `loadPixSdk()` before dynamically importing
  the adapter logic in `acp/src/acp-main.ts` (`acp/dist/acp-main.js`), so the
  redirect is installed before the static SDK importers are evaluated. On
  fallback it logs `acp:sdk-bundle-fallback`. Both processes use the bundle by
  default.
- Retain SDK RPC parsing,
  request correlation and timeouts while replacing SDK 1.4.0's quadratic stdout
  line framing with LF-delimited, linear chunk scanning. Startup synchronously
  takes over the SDK reader before its first await so startup output is not
  missed; the private SDK fields and startup ordering are a compatibility seam
  to recheck on SDK upgrades. The reader handles UTF-8 chunk boundaries, CRLF,
  final unterminated records, and stream disposal/close.
- In-process per-session lifecycle event monitor (`src/acp/session-events.ts`,
  decision [0077](../decisions/0077-project-supervisor-session.md) phase 0):
  `settled`, `file_changed`, `question`, `error`, `stalled` and `checklist` events for
  `PixAcpAgent.subscribeSessionEvents`. These events are not sent over the ACP
  protocol. Observers are disposed on teardown and forgotten on session delete.
- Project supervisor, implemented (decision [0077](../decisions/0077-project-supervisor-session.md)):
  private `pix/supervisor/open` (`src/acp/supervisor-contract.ts`,
  `src/acp/supervisor-service.ts`) opens or reuses one registered supervisor
  session per project, recorded in `.pi/supervisor/registry.json`. `fresh: true`
  replaces it with a new blank conversation (old ID kept in `previousSupervisors`). Only that
  session of a Pix Desktop client loads the `supervisor` extension
  (`PIX_SUPERVISOR_BRIDGE=1`, `src/extensions/supervisor.ts`); its read-only
  `status` and `read` ops answer over the correlated bridge in
  `src/pi/supervisor-host.js` (60 s timeout). Worker events wake it through debounced
  digests queued in its auto queue (`src/acp/supervisor-wake.ts`). Mutating
  ops `start`/`send`/`cancel`/`close`/`reopen`/`escalate` run in `src/acp/supervisor-actions.ts`
  under a per-project lock shared with user takeover, handover and the
  Desktop-only `pix/supervisor/mandate` RPC. `start` asks Desktop to launch
  through the ACP→client request `pix/supervisor/start` (50 s timeout, then
  `pix/supervisor/start_cancel` with the same request id) and registers the returned
  session as managed. See [project supervisor](../work-management/project-supervisor.md).
- Manual handover (decision [0077](../decisions/0077-project-supervisor-session.md)):
  Desktop-only `pix/supervisor/handover` with `{cwd, sessionId, supervised}`
  (`src/acp/supervisor-contract.ts`, `src/acp/pix-acp-agent.ts`). It refuses
  non-Desktop clients, sub-agent sessions, the supervisor itself, and handover
  when no supervisor is open. A handover registers the session with
  `mode: "managed"`; take-back removes it. Each real change appends a ledger entry
  (`handed_over` or `released`); repeats are no-ops. `session/list` exposes the
  registry mode as `_meta["pix.supervisorManaged"]`.
- Env config and stderr-only logging.

**stdout is reserved for the protocol stream**; all diagnostics go to stderr.

## Environment

| Variable            | Default                                  | Purpose                                             |
| ------------------- | ---------------------------------------- | --------------------------------------------------- |
| `PIX_ACP_PI_ENTRY`  | bundled `@earendil-works/pi-coding-agent/rpc-entry` | Node-readable pi RPC entry module         |
| `PIX_ACP_PI_BIN`    | unset                                    | Deprecated alias for `PIX_ACP_PI_ENTRY`             |
| `PIX_ACP_LOG`       | `info`                                   | Log level: debug, info, warn, error                 |
| `PIX_ACP_SESSION_MAP` | `~/.pi/agent/pix-acp/sessions.json`    | ACP↔pi session map for list/load/resume/fork        |
| `PIX_RPC_SDK`       | unset (bundle)                           | `unbundled` forces the unbundled SDK dist in both the ACP process and the Pix RPC entry (the spawned pi child inherits it) |

## Development

```bash
cd acp
npm install --ignore-scripts
npm run check   # tsc --noEmit + node:test
npm run build   # dist/main.js
npm run dev     # run the adapter directly (expects ACP JSON-RPC on stdio)
```

From the repo root: `npm run check:acp`.

The ACP tests include JSONL framing/lifecycle cases, stdout-reader startup and
failure cases, and a large-session RPC regression test.

The `pi` process spawned by the adapter loads the shared agent environment
(`~/.pi/agent/`), so the pix-installed tools suite, skills, and prompts are
available to it.

## Trying it in Zed

```json
{
	"agent_servers": {
		"pix": {
			"type": "custom",
			"command": "node",
			"args": ["/absolute/path/to/pi-ui-extend/acp/dist/main.js"]
		}
	}
}
```

## Roadmap

Port order follows the mapping layers proven by upstream `pi-acp`
(`src/acp` + `src/pi-rpc`):

1. **Prompt pipeline** — done. `session/new` spawns `PiRpcClient` (cwd from the
   ACP session), `session/prompt` forwards text/images via `prompt()`,
   `session/cancel` maps to `abort()`, `session/close` stops the process.
   `steer()`/`followUp()` are exposed on `PiClient` but not triggered yet:
   ACP SDK 1.4.0 `PromptRequest` has no `promptType` field to distinguish them.
2. **Event translation** — done: `message_update` →
   `agent_message_chunk`/`agent_thought_chunk`, `tool_execution_*` →
   `tool_call`/`tool_call_update` with titles, kinds, locations, raw I/O, and
   structured `diff` content for `edit`/`write`. Live bash output streams via
   the bash tool's throttled `tool_execution_update` snapshots (verified live
   against pi 0.84.4). pi's separate `bash_execution_update` event only fires
   for client-driven `bash` RPC commands and interactive `!` commands — flows
   this adapter never triggers — so it has no ACP mapping and is dropped.
3. **Extension UI bridge** — done. Dialog `extension_ui_request`s
   (select/confirm/input/editor) map to ACP `elicitation/create` (form mode,
   one field), answers map back to `extension_ui_response` lines written to
   pi's stdin. Gated on the client's `elicitation.form` capability: without
   it, dialogs are cancelled immediately so runs never stall. `session/close`
   cancels dialogs still pending an answer. Verified live against a real pi
   0.84.4 with a project-local extension.
4. **Sessions** — done. A persistent session map
   (`~/.pi/agent/pix-acp/sessions.json`) ties ACP session ids to pi session
   files: `session/list` (cwd filter, newest first), `session/load`
   (`switchSession` + history replay as message chunks),
   `session/resume` (switch without replay), `session/fork`
   (`switchSession` + `clone` into a fresh ACP session id), and
   `session/delete`. Model (`provider/id`, grouped) and thinking level are
   exposed as `configOptions` on `session/new`/`load` and applied via
   `session/set_config_option`. pi TUI built-in slash commands are
   intercepted in `session/prompt` and mapped to dedicated RPC commands
   (`/compact`, `/name`, `/export`, `/autocompact`, `/steering`,
   `/follow-up`, `/model [provider/id]`, `/thinking`); other `/…` text
   (extension commands, prompt templates, `/skill:*`) is passed through to
   pi's native expansion. Verified live against pi 0.84.4.
5. **pix extras** — client image attach is forwarded through `session/prompt`,
   and `export_html` is exposed via `/export` (see step 4). Desktop's private
   runtime-status request retrieves model quotas through Pix's shared usage
   module. For Anthropic API keys, the Pix RPC entry observes rate-limit
   headers on actual Messages responses and exposes a bounded, session-scoped
   snapshot through session stats; the adapter pushes that snapshot to the
   status bar. This is Pix-specific plumbing, not a native pi RPC usage event
   or an extra Anthropic usage request.

## Known limitations

- Extension dialogs fired from a blocking `session_start` handler deadlock
  pi's own RPC mode (pi attaches its stdin reader only after startup
  completes), so no adapter can answer them; extensions must not await
  `ctx.ui.*` inside `session_start` (fire-and-forget is fine).
- Dialogs that pi emits while the client cannot answer (no elicitation
  capability) resolve to cancelled/`undefined` — extensions see a dismissal,
  not an error.
- `agent_thought_chunk` is emitted for thinking deltas; clients that do not
  render thoughts will ignore them.
- `session/load` replay emits user/assistant text plus tool calls with their
  results (verified live); thinking blocks are skipped, and the full history
  stays inside pi. Non-text parts of user messages render as `[image]`.
- The session map refreshes `piSessionPath`/`title` from pi state after
  every settled run and on load/resume, so pi-side file moves are tracked;
  session files moved manually while no adapter session is live are not
  discovered (resume then starts a fresh session at the stale path).

Also compare with the advanced fork
[`@victor-software-house/pi-acp`](https://github.com/Victor-Software-House/pi-acp)
(SDK in-process, thought chunks, fs/terminal delegation) for design reference.

## Constraints

- `@earendil-works/pi-coding-agent` is pinned **exactly** in
  [`acp/package.json`](../../acp/package.json) to match the repo-wide SDK pin;
  bumps go through the `pi-sdk-update` skill.
  The RPC protocol of the spawned `pi` binary must stay in sync with this pin.
- This package is intentionally NOT part of the root `npm run check`
  (it has its own install); run `npm run check:acp` from the repo root.

<!-- pix:wiki-check {"version":1,"status":"clear","contentHash":"c6829daa46f8b4bfbfa39a1c233e5febbf8e46155f4c36c1d346067b84f58dff","checkedAt":"2026-10-31T00:07:04.154Z","modelRef":"zai/glm-5.3-flash","scope":"retrieved-passages","checkedSources":12,"candidateSources":66,"reportLanguage":"ru"} -->
