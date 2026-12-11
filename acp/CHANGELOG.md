# Changelog

Notable changes to `pix-acp`. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and versions follow
[Semantic Versioning](https://semver.org/). The adapter is versioned
independently of the repo-wide `pi-ui-extend` package; the
`@earendil-works/pi-coding-agent` dependency stays exactly pinned per the
constraints in [`README.md`](../wiki/architecture/acp.md).

## Unreleased

### Changed

- The ACP process and the Pix RPC entry load the Pi SDK through the SDK bundle
  (`acp/src/pi/sdk-bundle.js` `loadPixSdk()`). Native `.ts`/`.mts`/`.mjs`/`.js`
  extensions now share the bundle's `AgentSession`/`SessionManager` instances.
  If the bundle layout or identity check fails, it logs `rpc:sdk-bundle-fallback`
  and uses the unbundled dist. `acp/src/main.ts` is now a thin bootstrap that
  installs the bundle before dynamically importing `acp/src/acp-main.ts`
  (formerly `main.ts`); on fallback it logs `acp:sdk-bundle-fallback`.
  `PIX_RPC_SDK=unbundled` forces the unbundled SDK in both the ACP process and
  the Pix RPC entry. ACP spawn-to-initialize on a dev machine: 1168/1412 ms
  (was 2180/2581 ms unbundled); RSS 142–144 MB (was 151–162 MB).
  Measured on a dev machine: RPC ready ~2.4 s (was ~3.2 s), SDK import
  615–872 ms (was 1369–1664 ms), footprint 175–192 MB (was 202–206 MB).
- The pinned `@earendil-works/pi-coding-agent` dependency moved from 1.8.0 to 1.10.0.

## 0.1.0 — 2026-09-02

First functionally complete milestone: prompt pipeline, event translation,
extension UI bridge, session management, config options, and slash-command
interception all work end-to-end (verified live against pi 0.84.4; see
[`README.md`](../wiki/architecture/acp.md)).

### Added

- pi crash detection: the spawned `pi --mode rpc` process is watched; when
  it dies mid-run, the in-flight `session/prompt` rejects with
  `pi process died: …` instead of hanging until the client cancels. The
  exit reason (signal/exit code plus a stderr tail) is delivered to all
  subscribers, including ones registered after the exit.
- `session/load` history replay now includes tool calls — titles, kinds,
  raw input, locations, and their results (text, with `[image]` for image
  parts) — not just user/assistant text.
- Session-map rename tracking: the stored `piSessionPath`, `piSessionId`,
  and `title` are refreshed from pi's state after every settled run and on
  `session/load`/`session/resume`, so pi-side session-file moves (e.g.
  branching) and renamed sessions keep `session/list`, `session/load`, and
  `session/resume` pointing at the real file.

## 0.0.1

Initial port skeleton from upstream
[`pi-acp`](https://github.com/svkozak/pi-acp): ACP server wiring, per-session
`pi --mode rpc` subprocess management, and the stdio JSONL RPC client.
