# antigravity-auth (as-is spec)

<!-- markdownlint-disable MD013 MD022 MD032 -->

> Risk class: **auth / security / privacy**. Google "Antigravity" OAuth provider
> for pi: login, refresh-token rotation across a pool of accounts, multi-account
> failover on quota/capacity errors, and import from opencode's account store.

## Type

As-is

## Lifecycle

Active implemented contract.

## Purpose

Register pi provider `antigravity` backed by Google OAuth (the Antigravity /
cloudcode-pa gateway), manage a pool of OAuth accounts in `~/.pi/agent/auth.json`,
and transparently rotate/fail over accounts when the active one hits quota or
capacity limits. `[confirmed by code: src/antigravity-auth/index.ts]`

## Current behavior

### Provider registration & lifecycle
- Registers provider id `antigravity`, API id `antigravity-unified-gateway`, base URL `ENDPOINT_DAILY` (`https://daily-cloudcode-pa.googleapis.com`), the same value as `ANTIGRAVITY_ENDPOINT_DAILY` in `@cortexkit/antigravity-auth-core` 3.2.14 (not imported at runtime). `[confirmed by code: index.ts, constants.ts; confirmed by package.json (version) and node_modules/@cortexkit/antigravity-auth-core/dist/constants.js (3.2.14 value)]`
- Registers an `oauth` adapter: `login = loginAntigravity`, `refreshToken = refreshAntigravityToken`, `getApiKey = (c) => c.access`, `modifyModels` attaches `antigravityProjectId` from the access token (or effective project id). `[confirmed by code: index.ts]`
- Registers commands: `/antigravity-add-account`, `/antigravity-account`, `/antigravity-status` (alias). `[confirmed by code: index.ts]`
- Listens to `message_end`; when an assistant message has `provider === "antigravity"`, `stopReason === "error"`, and an error message, it surfaces a provider-failure notification (deduped per model+message within 60s). `[confirmed by code: index.ts, status.ts]`
- Publishes a startup section listing accounts in `auth.json`. `[confirmed by code: status.ts]`

### Secret encoding (custom, pipe-delimited)
- **API key / access token** = `access|projectId` (decoded by `decodeApiKey`). `[confirmed by code: auth-store.ts]`
- **Refresh token** = `refreshToken|projectId|managedProjectId`; `splitRefresh`/`joinRefresh` round-trip it. `getEffectiveProjectId` returns projectId or managedProjectId. `[confirmed by code: auth-store.ts]`
- Default project id is a hardcoded constant `DEFAULT_PROJECT_ID = "rising-fact-p41fc"`. `[confirmed by code: constants.ts]`

### Login (OAuth Authorization Code + PKCE) — `loginAntigravity`
1. Reads Google OAuth client credentials (clientId, optional clientSecret) from stored auth, multiple key aliases, or env `PI_ANTIGRAVITY_GOOGLE_CLIENT_ID` / `PI_ANTIGRAVITY_GOOGLE_CLIENT_SECRET`; when none are configured it falls back to the public OAuth client id/secret shipped by `@cortexkit/antigravity-auth-core` 3.2.14 (imported as `ANTIGRAVITY_CLIENT_ID` / `ANTIGRAVITY_CLIENT_SECRET`; byte-identical to 2.2.1). `[confirmed by code: auth-store.ts getGoogleOAuthClientCredentials, constants.ts; confirmed by package.json, package-lock.json]`
2. Generates PKCE verifier/challenge (`randomBytes(32)` → base64url; challenge = sha256). `[confirmed by code: oauth.ts]`
3. Builds Google auth URL (`accounts.google.com/o/oauth2/v2/auth`, redirect `http://localhost:51121/oauth-callback`, scopes incl. `cloud-platform`, `userinfo.email/profile`, `cclog`, `experimentsandconfigs`, `access_type=offline`, `prompt=consent`). State = base64url JSON `{verifier}`. `[confirmed by code: oauth.ts, constants.ts]`
4. Asks the user to paste the full `localhost:51121/oauth-callback` URL (or `code#state`). Parses code+state, **verifies state verifier matches** (CSRF guard). `[confirmed by code: oauth.ts]`
5. Token exchange at `oauth2.googleapis.com/token`; requires a `refresh_token` in the response or throws. `[confirmed by code: oauth.ts]`
6. Fetches `projectId` (POST to each `LOAD_ENDPOINTS` `/v1internal:loadCodeAssist`) and user email (`googleapis.com/oauth2/v1/userinfo`) in parallel. The project probe uses the native agy bootstrap shape: agy CLI User-Agent, bearer auth, JSON content type, `Accept-Encoding: gzip`, and body metadata `{ideType:"ANTIGRAVITY"}`. Falls back to `DEFAULT_PROJECT_ID`. `[confirmed by code: oauth.ts, headers.ts, constants.ts]`

### Add account — `addAntigravityAccount`
- Logs in, builds an account object, dedupes against stored accounts by **email (case-insensitive) then refreshToken** (`findMatchingAccountIndex`), updates-in-place or pushes new. `[confirmed by code: auth-store.ts, oauth.ts]`
- Decides activation by: explicit `activate` flag, no existing credential, only one account, or active index already points at this account. `[confirmed by code: oauth.ts]`
- Writes merged auth via `writeJsonFileSecure`. `[confirmed by code: oauth.ts]`

### Refresh & rotation
- `refreshAntigravityToken` (the pi adapter refresh): rotates to the **next** account `(activeIndex + 1) % count` every time it's called, refreshes that account's token, and writes back. With no stored accounts it refreshes the single top-level refresh token. `[confirmed by code: oauth.ts]`
- `refreshStoredAntigravityCredential`: refreshes the account at the (clamped) active index, persists updated refresh/access, updates that one account entry in the `accounts` array. `[confirmed by code: oauth.ts]`
- `refreshNextFailoverCredential(attempted)`: iterates accounts offset 1..N skipping already-attempted indices, refreshes the first that succeeds, persists; if all fail, rethrows the last error. `[confirmed by code: oauth.ts]`

### Streaming + failover — `streamAntigravity`
- Consumes Pi's canonical `TranscriptContext`: the current system prompt and tool declarations are replayed from transcript system messages before constructing the provider request. `[confirmed by code: payload.ts; confirmed by tests]`
- Resolves an API key: uses stored `access` if not expired, else calls `refreshStoredAntigravityCredential`; throws `No Antigravity OAuth account found in Pi auth: <path>` otherwise. `[confirmed by code: stream.ts resolveAntigravityApiKey]`
- Sends `POST {endpoint}/v1internal:streamGenerateContent?alt=sse`. Antigravity-style content requests are normalized to the agy CLI identity shared with the host through `@cortexkit/antigravity-auth-core` 3.2.14 (`AGY_CLI_VERSION` 1.5.23, `AGY_CLI_CHANGE_LIST` 1035033525): bearer auth, JSON content type, `Accept-Encoding: gzip`, and `User-Agent: antigravity/cli/1.5.23 (aidev_client; os_type=…; arch=…; cl=1035033525; auth_method=consumer)`. The version is a server-side gate: the User-Agent must keep the `antigravity/cli/<version> (aidev_client; …)` shape. Versions up to 1.2.0 are gated (observed `cli/1.1.24`: Gemini 4 Hydrogen tiers and all Gemini Helium routes answer 404 on daily and 429 `RESOURCE_EXHAUSTED` on prod); 1.5.9, 1.5.23 and 2.42.0 answer 200. A bare `antigravity/2.42.0` is gated. Other UA fields do not affect gating; legacy `X-Goog-Api-Client`, `Client-Metadata`, `X-Goog-User-Project`, `anthropic-beta`, and `Accept` are stripped even when injected through host options. Endpoint list: `gemini-cli` models use `[ENDPOINT_PROD]`; others use `STREAM_ENDPOINTS` (daily, prod). The next endpoint is tried only when `classifyFailure` yields `capacity`, or `other` with status 404/500/502/503/504; it is not tried on `limit`, `ambiguous` (bare 429) or 401/403 failures. One attempt therefore costs up to 2 HTTP requests per account. `[confirmed by code: stream.ts sendAntigravityRequest/classifyFailure, headers.ts, constants.ts; confirmed by tests]`
- **Capacity wave** (`isCapacityWave`): a transient Google-side "no free capacity" failure shared by all accounts. Matches body containing `model_capacity_exhausted`, `no capacity available`, `server busy`, `overloaded` or `capacity` (any status), or 500/502/503/504 with `unavailable`/`try again`/`busy`. It does not consume account quota. Google reports one wave differently per endpoint: DAILY answers `503 UNAVAILABLE MODEL_CAPACITY_EXHAUSTED`, while PROD repeats it as a bare `429 RESOURCE_EXHAUSTED` (`Resource has been exhausted (e.g. check quota).`) with no capacity wording. `sendAntigravityRequest` keeps a sticky per-attempt failure class: once an endpoint answers `capacity`, a later bare-429 `ambiguous` from the next endpoint does not downgrade it (prod's repeat of the wave is read as the same wave). Observed live 2026-12-21 for `antigravity-gemini-4-helium`.
- **Failure classes** (`classifyFailure`): `401`/`403` → `other`; capacity wave → `capacity`; body matching `quota[ _-]?(exhausted|exceeded|limit|failure)` or `rate[ _-]?limit` → `limit`; bare HTTP 429, or body with `resource[ _]exhausted` without capacity wording → `ambiguous`; anything else → `other`. Within one endpoint loop the class is sticky: once an endpoint reports `capacity`, a later `ambiguous` (prod's bare 429 repeat) does not downgrade it.
- On a `limit` or `ambiguous` failure that is not retried on the same account (see below), calls `refreshNextFailoverCredential`, switches `access` + `project`, emits a `switch` status, and retries on the next account. A `capacity` failure never rotates accounts. `other` (401/403, non-candidate errors) stops without rotation. `[confirmed by code: stream.ts streamAntigravity loop; confirmed by tests]`
- **Same-account capacity retry**: a `capacity` failure (e.g. 503 `UNAVAILABLE` / `MODEL_CAPACITY_EXHAUSTED`, or a bare prod 429 after a capacity wave on daily) is retried on the same account after backoff delays of 5000, 10000, 20000 and 25000 ms. Override via env `PI_TOOLS_SUITE_ANTIGRAVITY_CAPACITY_RETRY_DELAYS_MS` (comma-separated non-negative ms, e.g. `0,0,0`; if nothing parses, the defaults apply). The budget is 4 retries per `streamAntigravity` call, shared across endpoints and accounts. A `capacity` failure is retried; a bare 429 (`ambiguous`) gets a retry only while no retry has been spent yet; a `limit` failure is never retried. Each retry emits `suiteDiagnostics.report("warn", "auth", "antigravity-capacity-retry", …)` with `attempt`, `delayMs`, `model`, `status`. The wait is abort-aware: cancelling the request rejects the wait and the SDK reports stopReason `aborted`. When the budget is used up on a `capacity` failure, the request throws `ANTIGRAVITY_ROUTE_BUSY` without rotating accounts. `[confirmed by code: stream.ts capacityRetryDelays/sleepOrAbort]`
- **Operator guidance**: a capacity wave is transient (observed to clear within about a minute), shared by all accounts, and does not consume quota, so switching accounts does not help; wait and retry. HTTP 403 `PERMISSION_DENIED` / `VALIDATION_REQUIRED` is **not** a failover candidate: the suite does not rotate past an account Google asks to verify, so the active account must be switched or verified. Capacity wave = automatic retry; 403 validation = stop and report.
- When all accounts are tried after a `limit` failure, the error includes marker `ANTIGRAVITY_ALL_ACCOUNTS_EXHAUSTED model=<id> route=<backend> status=<n>: Google reported a quota or rate limit on all configured accounts: <body>` (kept because async-subagents use it to switch model). If any attempt in the run was an `ambiguous` bare 429, exhaustion throws `ANTIGRAVITY_ROUTE_UNAVAILABLE model=<id> route=<backend> status=<n>: Google returned RESOURCE_EXHAUSTED …` instead (no marker). A `capacity` failure never rotates accounts: once the retry budget is spent it throws `ANTIGRAVITY_ROUTE_BUSY model=<id> route=<backend> status=<n>: Google reports no free capacity for this route …` (no marker). A non-`capacity` result of a later attempt clears the capacity flag. Async-subagents treat `ANTIGRAVITY_ALL_ACCOUNTS_EXHAUSTED`, `ANTIGRAVITY_ROUTE_BUSY` and `ANTIGRAVITY_ROUTE_UNAVAILABLE` as fallback triggers (`src/async-subagents/core/model-fallback.ts`, `ANTIGRAVITY_FALLBACK_MARKERS`). Failures that are `other` (e.g. a 5xx without capacity wording, or 401/403) are not failover candidates and report `Antigravity request failed (<status>): <body>` without a marker. `[confirmed by code: stream.ts; confirmed by tests]`
- A **retired route** answers HTTP 200 and the stream carries one plain sentence instead of a result (observed 2026-12-20 on `gemini-3.5-flash-low`: "Gemini 3.5 Flash is no longer available. Please switch to Gemini 3.7 Flash in the latest version of Antigravity."). When the stream completes, `retiredModelNotice` (retired.ts) joins the text blocks, normalizes whitespace and matches `<name> is no longer available. Please switch to <name> in the latest version of Antigravity.` on text of at most 400 chars without tool calls. A match clears the assistant content and throws `Antigravity model is retired: route "<route>" (model "<id>") …`, whose message quotes the notice, the upstream `RETIRED_AGY_MODEL_MESSAGE`, whether the installed registry's `isRetiredAgyModel(route)` already flags the route, and the model ids the suite registers. The error is also reported as `warn`/`auth`/`antigravity-model-retired` (errorType only). Because the HTTP status is 200, it never triggers account rotation. `isRetiredAgyModel` is explanatory only: it also flags `gemini-3.8-flash-tiered`, which the free plan still serves, so it must not gate requests. `[confirmed by code: retired.ts, stream.ts; confirmed by tests]`
- Parses SSE (`data:` frames), maps text/thinking/functionCall parts, computes usage/cost, maps stop reasons (`STOP`→stop, `MAX_TOKENS`→length). `[confirmed by code: stream.ts]`

### Model catalog & live route mapping
- `models.ts` registers 9 ids: 7 `antigravity-` ids and 2 Gemini CLI mirrors. Each is a route that answered on a free-plan account under the `cli/1.5.23` User-Agent in the live probe of 2026-12-21, at every Pi thinking level offered: `antigravity-gemini-4-helium`, `antigravity-gemini-4-hydrogen`, `antigravity-gemini-4-hydrogen-sonar`, `antigravity-gemini-3.8-flash`, `antigravity-gemini-3.5-flash-lite`, `antigravity-gemini-3.1-flash-lite`, `antigravity-gemini-3-flash`, plus the Gemini CLI mirrors `gemini-2.5-flash` and `gemini-3-flash-preview`. Helium and Hydrogen are the tiered Gemini 4 entries (`thinkingLevelMap` `{minimal: low, low: low, medium: medium, high: high, xhigh: xhigh}`, reasoning true, text+image input, contextWindow 1_048_576, maxTokens 65_536). Their backend routes answer only under the current User-Agent (see Streaming above). Dropped from the previous catalog because the free plan answers them with HTTP 429 `RESOURCE_EXHAUSTED` or a retirement notice: `antigravity-gemini-3.{5,6,7}-flash`, `antigravity-gemini-3.1-pro`, `antigravity-claude-sonnet-4-6-thinking`, `antigravity-claude-opus-4-6-thinking`, `antigravity-gpt-oss-120b-medium`, and the mirrors `gemini-3.1-pro-preview{,-customtools}`. The upstream image-output model is still **not** registered because the Pi protocol cannot represent image-only output. `[confirmed by code: models.ts; confirmed by live probe]`
- The catalog is not derived from the installed `@cortexkit/antigravity-auth-core` 3.2.14 registry. That registry is the native agy CLI 1.5.9 catalog (17 native routes, including `gemini-4-neon-*`, `claude-opus-5-5-*`, `claude-sonnet-5-5-*`); all 9 public ids of the 2.2.1 catalog were removed upstream, and the suite imports only the agy version constants from the package (`constants.ts`), not the registry. None of its routes is available on the free plan: a live probe on 2026-12-21 with free-plan accounts returned HTTP 429 `RESOURCE_EXHAUSTED` for every probed 3.2.14 registry route (8 native + 3 historical), while the routes that do work there (`gemini-4-hydrogen-sonar`, `gemini-3.8-flash-tiered`, `gemini-3.5-flash-lite`, `gemini-3.1-flash-lite`, `gemini-3-flash`) are unknown to that registry or flagged retired by it. `[confirmed by package-lock.json (version), node_modules/@cortexkit/antigravity-auth-core/dist/model-registry.js (routes, retired predicate), auth-store.ts (imports); confirmed by live probe]`
- The Gemini 4 Hydrogen Sonar and Flash Lite ids (3.5 and 3.1) are verified by the live active-account catalog and successful text-generation probes, not by the pinned upstream commit. Only the name "Gemini 4 Hydrogen Sonar" is recorded; no "Neon" identity is established. `[confirmed by live probe; reported by parent task]`
- `antigravity-gemini-3-flash` is the catalog id for the live `gemini-3-flash` route; it is no longer a legacy alias, and `antigravity-claude-sonnet-4-6` was removed together with the Claude routes. `[confirmed by code: models.ts]`
- Gemini CLI mirror models (`gemini-2.5-flash`, `gemini-3-flash-preview`) keep their ids and `antigravityHeaderStyle: "antigravity"` headers; `gemini-3-flash-preview` resolves to the same `gemini-3-flash` route as `antigravity-gemini-3-flash`. `[confirmed by code: models.ts, payload.ts; confirmed by tests]`
- Live route resolution (`payload.ts resolveActualModel`) is an explicit table `LIVE_ROUTES` keyed by the catalog id with the `antigravity-` prefix and `-preview` suffix stripped. Every route sends `includeThoughts: true`. The Pi level is first normalized through the model's own `thinkingLevelMap` (a string value is used as the level, `null` → high, an unknown level such as `max` → high), so that map is the single source of truth for both the levels Pi shows and the level the route receives:
  - Gemini 4 Helium: `gemini-4-helium` → backend `gemini-helium-{low,medium,high,xhigh}` (no `4-` in the backend name), Pi level taken verbatim as string `thinkingLevel`, minimal → low.
  - Gemini 4 Hydrogen: `gemini-4-hydrogen` → backend `gemini-4-hydrogen-{low,medium,high,xhigh}`, same rule.
  - Gemini 4 Hydrogen Sonar: `gemini-4-hydrogen-sonar`, string `thinkingLevel` low/medium/high (`minimal`→low; default low).
  - 3.8 Flash: `gemini-3.8-flash-tiered`, string `thinkingLevel` low/medium/high (`minimal`→low; default medium); no numeric budget.
  - 3.5 Flash Lite, 3.1 Flash Lite and 3 Flash (`antigravity-gemini-3-flash`, `gemini-3-flash-preview`): same-named route with string `thinkingLevel` minimal/low/medium/high (default low).
  - `gemini-2.5-flash`: same-named route with numeric `thinkingBudget` 8192 / 16384 / 32768 for low / medium / high (`minimal`→low; default low), read from `options.thinkingBudgets`.
  - Any other id (a removed model, or a 3.2.14 registry id such as `antigravity-gemini-4-neon`) throws `No live Antigravity route is registered for model "<id>"` before any request is sent. `[confirmed by code: payload.ts; confirmed by tests]`
- `extraHeadersForPayload` intentionally returns no extra content headers. Claude thinking remains encoded in `generationConfig`; the old `anthropic-beta` header is not emitted because native agy content traffic does not send it. `[confirmed by code: payload.ts, stream.ts; confirmed by tests]`
- Tool declaration schemas are recursively cleaned before transmission: `uniqueItems` is dropped at any nesting depth while supported constraints such as `minItems`, `items`, and `enum` are preserved. This conversion does not mutate the transcript. `[confirmed by code: payload.ts; confirmed by tests]`
- `requiresGeminiThoughtSignature` (formerly `isGemini3Model`) matches Gemini 3.x and 4.x route ids (e.g. `gemini-4-hydrogen-sonar`, `gemini-3.8-flash-tiered`), so functionCall history gets the `skip_thought_signature_validator` sentinel. `[confirmed by code: payload.ts]`
- **Pix system-prompt identity** (`payload.ts contentSystemPrompt`): when `isPixOwnedHost()` (`src/lib/native-pi-tui`) is true and the system prompt starts with the stock Pi preamble (`You are a coding assistant running inside pi, a coding agent harness. …`), only the wire `systemInstruction` replaces that opening with the Pix identity (`You are a coding assistant in Pix, powered by the pi coding agent harness. …`). The saved transcript is unchanged; other hosts send the stock preamble. Live RPC A/B on `antigravity-gemini-4-hydrogen` (High): stock preamble → HTTP 429; Pix preamble → HTTP 200; a real 503 capacity wave also occurred occasionally on the Pix runs. The cause of the stock 429 is not established and no upstream policy is inferred from it. `[observed live RPC A/B; confirmed by code: payload.ts]`

### Quota keys (host `src/app/model/model-usage-status.ts`)
- `resolveAntigravityQuotaModelKey` maps model ids to Google quota buckets (host-side, independent of the suite catalog): `antigravity-gemini-3.{5..8}-flash` → `gemini-3.{5..8}-flash` (only 3.8 is still registered); `gemini-3.{1,5}-flash-lite` → same-named bucket; Gemini 4 Hydrogen Sonar → `gemini-4-hydrogen-sonar`; Gemini 4 Helium → `gemini-helium-{low,medium,high,xhigh}` and Gemini 4 Hydrogen → `gemini-4-hydrogen-{low,medium,high,xhigh}`, with the tier taken from the Pi thinking level (`max`→high; `medium`/`high`/`xhigh` kept; anything else, including unset/minimal/low, → low). For high/xhigh the candidates are the direct tier bucket, then `gemini-helium-tiered-{high,xhigh}` / `gemini-4-hydrogen-tiered-{high,xhigh}`; the tiered key is used only when the direct bucket is absent from the response, and the Helium/Hydrogen tiers never mix with each other. 3.8 Flash candidates are tried as `gemini-3.8-flash-tiered` first, then `gemini-3.8-flash` and tier-suffixed keys; `gemini-3-flash`, `gemini-2.5-flash` and the `G3`/`G3 Flash`/`G3-pro` shorthands are unchanged. The host also still maps ids the suite no longer registers (Sonnet → `claude-sonnet-4-6`, Opus thinking → `claude-opus-4-6-thinking`, 3.1 Pro → `gemini-3.1-pro-low`); those branches are unreachable from the suite model list. GPT-OSS has no Google-side bucket (descriptor → undefined → no quota widget). The account report additionally lists `G3.5`–`G3.8 Flash` windows, rendered only when the quota API returns those buckets, and one row per direct Hydrogen/Helium tier bucket (`G4 Hydrogen Low…XHigh`, `G4 Helium Low…XHigh` → `gemini-4-hydrogen-{tier}` / `gemini-helium-{tier}`). `[confirmed by code: model-usage-status.ts; confirmed by tests]`
- The suite's own quota table (`src/usage/lib/google.ts`) filters `fetchAvailableModels` by backend keys that mirror `LIVE_ROUTES`: `gemini-4-hydrogen-sonar`, `gemini-3.8-flash-tiered`, `gemini-3.5-flash-lite`, `gemini-3.1-flash-lite`, `gemini-3-flash`, `gemini-2.5-flash`, plus the 8 tier buckets `gemini-helium-{low,medium,high,xhigh}` (display "G4 Helium Low/Medium/High/XHigh") and `gemini-4-hydrogen-{low,medium,high,xhigh}` (display "G4 Hydrogen Low/Medium/High/XHigh"). The tier buckets are listed only under the `cli/1.5.x` User-Agent; under `cli/1.1.24` `fetchAvailableModels` lists no Helium or Hydrogen tier. Keep both lists in sync when the catalog changes. `[confirmed by code]` `[confirmed by code]`

### Import from opencode — `importOpencodeAntigravityAccount`
- Reads opencode `antigravity-accounts.json` (path from `OPENCODE_CONFIG_DIR` / `XDG_CONFIG_HOME` / `~/.config/opencode`), selects by index/email or active index, and writes into pi auth. `[confirmed by code: auth-store.ts]`
- Refuses to overwrite an existing, different credential unless `overwrite` is set (returns reason `auth-exists-use-force`). Returns `already-imported` when refresh matches. `[confirmed by code: auth-store.ts]`
- Desktop's first-run dialog only reports whether provider `antigravity` exists in Pi `auth.json` (no in-dialog OAuth); when not connected it points to the OpenCode import or `/antigravity-add-account`. See [desktop first-run bootstrap](../configuration/desktop-first-run-bootstrap.md). `[confirmed by code: DesktopBootstrapDialog.svelte]`

## Public contracts / inputs / outputs

- **Secret file**: `~/.pi/agent/auth.json` (`PI_AUTH_PATH`). Test override: env `PI_TOOLS_SUITE_TEST_AUTH_PATH` only when `NODE_ENV === "test"`. `[confirmed by code: auth-store.ts]`
- **File format**: JSON map keyed by provider id (`antigravity`): `{ type:"oauth", refresh, access, expires, email?, oauthClient?:{clientId,clientSecret?}, accounts:OpencodeAntigravityAccount[], activeIndex }`. `[confirmed by code: auth-store.ts, oauth.ts]`
- **Slash commands** (string args): `/antigravity-add-account [--email X] [--activate]`, `/antigravity-account`, `/antigravity-status`. `[confirmed by code: index.ts, commands.ts]`
- **Provider contract**: `streamSimple(model, context, options)` → AssistantMessageEventStream; `oauth.login`/`oauth.refreshToken` per pi-ai `OAuthCredentials` shape. `[confirmed by code: index.ts, stream.ts]`

## Invariants

- `auth.json` is written atomically-ish with `mode: 0o600` and re-`chmod` 0o600 (best-effort) on every write. `[confirmed by code: auth-store.ts writeJsonFileSecure]`
- Login never proceeds without an OAuth state-verifier match. `[confirmed by code: oauth.ts]`
- Token expiry is stored skewed: `expires = start + expires_in*1000 - TOKEN_EXPIRY_SKEW_MS` (5 min). `[confirmed by code: oauth.ts, constants.ts]`
- Account pool membership = accounts with `enabled !== false` and a non-empty refresh token (`getStoredAccounts`). `[confirmed by code: auth-store.ts]`

## Edge cases

- `decodeApiKey("")` returns `{access:"", projectId:undefined}`; empty access is treated as missing. `[confirmed by code: auth-store.ts]`
- `splitRefresh` falls back to the whole string as `refreshToken` when no `|`. `[confirmed by code: auth-store.ts]`
- Failover loop stops immediately if `options.signal.aborted`. `[confirmed by code: stream.ts]`
- `addAntigravityAccount` seeds the accounts array from a legacy single top-level credential when the array is empty. `[confirmed by code: oauth.ts]`
- If `loadCodeAssist`/userinfo fetch fail, projectId defaults to `DEFAULT_PROJECT_ID` and email may be omitted. `[confirmed by code: oauth.ts]`
- Read of a missing `auth.json` returns `{}` (ENOENT tolerated; other errors rethrown). `[confirmed by code: auth-store.ts readJsonFile]`

## Side effects

- Writes `~/.pi/agent/auth.json` (0o600) on login, add-account, every refresh (rotation + stored refresh + failover), and opencode import. `[confirmed by code]`
- Outbound network to: `accounts.google.com`, `oauth2.googleapis.com`, `googleapis.com/oauth2/v1/userinfo`, and the Antigravity `cloudcode-pa` endpoints (daily/prod). The autopush constant remains only as a legacy/debugging value and is not in request fallback lists. `[confirmed by code: oauth.ts, stream.ts, constants.ts]`
- Emits UI/session status messages and provider-failure notifications. `[confirmed by code: status.ts]`

## Regression coverage

Account rotation coverage is deterministic and serialized. `[confirmed by tests]`

- Antigravity reasoning levels are clamped to the provider's supported `high` maximum.

- Canonical Pi transcript system messages replay the active system prompt and tool declarations into the Antigravity payload.

- Tool-schema regression checks confirm `uniqueItems: true` and `uniqueItems: false` are removed at top-level and nested schema locations, other constraints are retained, and the source transcript is unchanged.

- Model catalog test pins the exact registered model id order (the 7 free-plan Antigravity ids + the 2 Gemini CLI mirrors, no image-output models).

- Deterministic payload mapping tests pin every catalog id → live route and `thinkingConfig` for each Pi thinking level (`undefined`, minimal, low, medium, high, xhigh) and assert that ids without a registered route are refused before any request.

- A stream that ends without a finish reason fails instead of returning a partial success.

- A stream whose HTTP 200 response carries a retirement notice fails with `Antigravity model is retired: route "<route>"`, clears the notice from the assistant content and makes exactly one request (no token refresh, no account rotation). `retiredModelNotice` ignores empty content, ordinary text, a long answer that merely quotes the notice and any turn with a tool call.

- Async-subagent fallback treats `ANTIGRAVITY_ALL_ACCOUNTS_EXHAUSTED`, `ANTIGRAVITY_ROUTE_BUSY` and `ANTIGRAVITY_ROUTE_UNAVAILABLE` as fallback triggers for antigravity models: `external/pi-tools-suite/test/async-subagents/core.test.ts`, "waits for a terminal Antigravity route or account marker before fallback".

- No-account turn surfaces an error notification (deduped to one).

- Opencode accounts are **not** auto-imported at request time (no fetch).

- `ANTIGRAVITY_ALL_ACCOUNTS_EXHAUSTED` emitted only after a `limit` failure has been tried on every account for the model (rotates `access-0`→`access-1`, refreshes `refresh-1`, sets `activeIndex=1`, emits one `switch`).

- A capacity wave (503 `MODEL_CAPACITY_EXHAUSTED`) is retried on the same account with backoff (`0,0,0` override in tests), once the retry budget is spent it throws `ANTIGRAVITY_ROUTE_BUSY` without the marker and without rotating accounts; the retry path makes no token refresh; a request aborted during the backoff stops with `aborted`.

- A capacity wave that prod repeats as a bare 429 `RESOURCE_EXHAUSTED` (daily 503 `MODEL_CAPACITY_EXHAUSTED` first) is retried on the same account and is not rotated: `external/pi-tools-suite/test/antigravity-auth.test.ts`, "retries a capacity wave that the prod endpoint reports as a bare 429 RESOURCE_EXHAUSTED". A bare 429 is retried once on the same account, then rotates without claiming quota exhaustion: "retries a bare 429 once then rotates without claiming quota exhaustion". A bare 429 preserved across capacity and followed by a terminal 403 stops on the 403: "preserves capacity across bare 429s, but never masks a terminal 403".

## Gaps / risks

- **The catalog is a snapshot of the free plan on 2026-12-21.** Google changes route availability without a status-code signal (a retired route still returns HTTP 200). When a model starts answering with a retirement notice or 429, remove it from `models.ts`, `LIVE_ROUTES` and the `/usage` keys, then re-probe. `[inferred from live probe]`
- **DCP compress overrides for removed models** stay in `src/default-pi-tools-suite-config.ts` (`antigravity/*sonnet*`, `antigravity/gemini-3.1-pro*`, `antigravity/antigravity-claude-opus-4-6-thinking`, `antigravity/antigravity-gemini-3.1-pro`); they are inert and pinned by `test/config.test.ts`. `antigravity-gemini-4-helium`, `-4-hydrogen`, `-4-hydrogen-sonar`, `-3.5-flash-lite`, `-3.1-flash-lite` and `-3-flash` have no override and use the default compress thresholds. `[confirmed by code]`
- **Host quota mappings for removed models** (`resolveAntigravityQuotaModelKey` in Desktop `src/app/model/model-usage-status.ts`: Claude 4.6, 3.1 Pro, 3.5–3.7 Flash) are dead but harmless; all registered models are covered. `[confirmed by code]`
- **Transient route waves**: Google sometimes answers a contiguous block of routes with HTTP 503 on daily and 429 `RESOURCE_EXHAUSTED` on prod for a few minutes, even at 100% account quota (observed 2026-12-21 for Hydrogen and 3.8 Flash while Helium stayed 200; cleared within minutes). A capacity wave is retried on the same account with backoff (5s/10s/20s/25s), then the request fails with `ANTIGRAVITY_ROUTE_BUSY` without rotating accounts; a single wave is not grounds to remove a route. `[observed live probe]`
- **Round-robin on every refresh**: `refreshAntigravityToken` advances `activeIndex` on each call, so the active account churns even without failures; combined with failover this can mask which account is "primary". `[confirmed by code: oauth.ts]`
- **Custom pipe-delimited token encoding** means any tooling that rewrites `auth.json` without preserving the `access|projectId` / `refresh|projectId|managedProjectId` shape silently corrupts credentials. `[inferred]`
- **Hardcoded default project id** (`rising-fact-p41fc`) is embedded in source and used as a fallback. `[confirmed by code: constants.ts]`
- **Failover is per-process, in-memory**: the `attemptedAccountIndices` set is local to one `streamAntigravity` call; there is no cross-turn or cross-process coordination, so concurrent requests can each hammer all accounts. `[confirmed by code: stream.ts; inferred re: concurrency]`
- **chmod is best-effort** (`.catch(() => undefined)`); on filesystems that ignore mode the file may not be 0o600. `[confirmed by code: auth-store.ts]`
- **Token contents in plaintext JSON**; if a refresh token rotates (Google sometimes returns a new one), the old one is overwritten — there is no backup/rotation audit. `[inferred]`
- **Coverage remains incomplete** for multi-endpoint fallback ordering and the
  `importOpencodeAntigravityAccount` overwrite/already-imported branches.
  Streaming now has focused successful/error-path coverage, including current
  agy wire-header normalization and missing-finish-reason failure, but not every
  SSE frame combination. `[confirmed by tests; inferred re: remaining combinations]`
- **A Google `403 SUBSCRIPTION_REQUIRED` is not a quota/capacity failure** and therefore does not rotate accounts or endpoints. Updated wire compatibility can remove false 403s caused by stale request identity/headers, but a genuine license failure still requires a licensed account or re-authentication. `[confirmed by code: stream.ts; inferred from provider error semantics]`
- **What happens when Google revokes a refresh token** (returns an error on refresh) is not specially handled beyond throwing; it will keep failing every turn until the user re-adds. `[inferred]`

## Suggested verification

1. Confirm `auth.json` mode is `0o600` after a real add-account and a real refresh on the target OS (`ls -l ~/.pi/agent/auth.json`). `[addresses chmod invariant]`
2. Add a test asserting `decodeApiKey(encodeApiKey(a, p))` round-trips, including empty project id. `[addresses encoding risk]`
3. Add a unit test for `refreshNextFailoverCredential` exhausting all accounts and rethrowing the last error, and for the empty-accounts case. `[addresses failover coverage]`
4. Add a test that a Google refresh-token revocation error propagates as a provider failure notification without an infinite loop (the `sendSessionMessage:false` guard exists for this). `[addresses revoke behavior]`
5. Verify opencode-import `auth-exists-use-force` vs `already-imported` vs `imported:true` branches with fixtures. `[addresses import coverage]`

<!-- pix:wiki-check {"version":1,"status":"clear","contentHash":"c2e04d4f6f7f75d703d1fdd66c88f4d1d55e4a1e445ebb7779bf7997a311567d","checkedAt":"2026-10-30T23:26:17.171Z","modelRef":"zai/glm-5.3-flash","scope":"retrieved-passages","checkedSources":12,"candidateSources":51,"reportLanguage":"ru"} -->
