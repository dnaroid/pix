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
- Sends `POST {endpoint}/v1internal:streamGenerateContent?alt=sse`. Antigravity-style content requests are normalized to the captured agy CLI 1.1.24 identity: bearer auth, JSON content type, `Accept-Encoding: gzip`, and `User-Agent: antigravity/cli/1.1.24 (...)`; legacy `X-Goog-Api-Client`, `Client-Metadata`, `X-Goog-User-Project`, `anthropic-beta`, and `Accept` are stripped even when injected through host options. Endpoint list: `gemini-cli` models use `[ENDPOINT_PROD]`; others use `STREAM_ENDPOINTS` (daily, prod), trying next endpoint only on non-failover 404/5xx. `[confirmed by code: stream.ts, headers.ts, constants.ts; confirmed by tests]`
- On a **failover-candidate** response (HTTP 429; body containing `quota_exhausted`/`resource_exhausted`/`rate limit`/etc.; or `model_capacity_exhausted`/`overloaded`/`busy`; or 5xx with `unavailable`/`try again`/`busy`): calls `refreshNextFailoverCredential`, switches `access` + `project`, emits a `switch` status, and retries. `[confirmed by code: stream.ts isFailoverCandidate/isLimitFailoverCandidate]`
- When all accounts are tried **and** the failure was a *limit* (quota/rate) failure, the error includes marker `ANTIGRAVITY_ALL_ACCOUNTS_EXHAUSTED model=<id> status=<n>`. Non-limit capacity failures (e.g. plain 503) report `Antigravity request failed (<status>)` without the all-exhausted marker. `[confirmed by code: stream.ts; confirmed by tests]`
- Parses SSE (`data:` frames), maps text/thinking/functionCall parts, computes usage/cost, maps stop reasons (`STOP`→stop, `MAX_TOKENS`→length). `[confirmed by code: stream.ts]`

### Model catalog & live route mapping
- `models.ts` registers the Pi-compatible Antigravity catalog. It is based on the 2.2.1-era upstream cortexkit registry (commit `fa48c66f2d931a9182d9c2fa38cdb1d9c4d61f10`, external paths `$CORTEXKIT/packages/core/src/model-registry.ts` + `$CORTEXKIT/packages/core/src/transform/model-resolver.ts`): `antigravity-gemini-4-hydrogen-sonar`, `antigravity-gemini-3.8-flash`, `antigravity-gemini-3.7-flash`, `antigravity-gemini-3.6-flash`, `antigravity-gemini-3.5-flash`, `antigravity-gemini-3.5-flash-lite`, `antigravity-gemini-3.1-flash-lite`, `antigravity-gemini-3.1-pro`, `antigravity-claude-sonnet-4-6-thinking`, `antigravity-claude-opus-4-6-thinking`, `antigravity-gpt-oss-120b-medium`. The upstream image-output model is **not** registered because the Pi protocol cannot represent image-only output. `[confirmed by code: models.ts]`
- The catalog is not derived from the installed `@cortexkit/antigravity-auth-core` 3.2.14 registry. That registry is the native agy CLI 1.5.9 catalog (17 native routes, including `gemini-4-neon-*`, `claude-opus-5-5-*`, `claude-sonnet-5-5-*`); all 9 public ids of the 2.2.1 catalog were removed upstream, and the suite does not import the registry at runtime. None of its routes is available on the free plan: a live probe on 2026-12-21 with free-plan accounts returned HTTP 429 `RESOURCE_EXHAUSTED` for every probed 3.2.14 registry route (8 native + 3 historical), while the routes that do work there (`gemini-4-hydrogen-sonar`, `gemini-3.8-flash-tiered`, `gemini-3.5-flash-lite`, `gemini-3.1-flash-lite`, `gemini-3-flash`) are unknown to that registry or flagged retired by it. `[confirmed by package-lock.json (version), node_modules/@cortexkit/antigravity-auth-core/dist/model-registry.js (routes, retired predicate), auth-store.ts (imports); confirmed by live probe]`
- The Gemini 4 Hydrogen Sonar and Flash Lite ids (3.5 and 3.1) are verified by the live active-account catalog and successful text-generation probes, not by the pinned upstream commit. Only the name "Gemini 4 Hydrogen Sonar" is recorded; no "Neon" identity is established. `[confirmed by live probe; reported by parent task]`
- Legacy Antigravity aliases are kept: `antigravity-gemini-3-flash` (string `thinkingLevel` routing; its live route also backs the 3.5-flash high tier) and `antigravity-claude-sonnet-4-6` (no thinking config). `[confirmed by code: models.ts]`
- Gemini CLI mirror models (`gemini-2.5-flash`, `gemini-3-flash-preview`, `gemini-3.1-pro-preview`, `gemini-3.1-pro-preview-customtools`) keep their ids and `antigravityHeaderStyle: "antigravity"` headers. The flash previews keep string `thinkingLevel` routing; the 3.1 Pro preview shares the 3.1 Pro family and therefore also resolves to the upstream numeric routes (`gemini-3.1-pro-low` / `gemini-pro-agent`) instead of the old force-clamp that mapped high thinking onto `gemini-3.1-pro-low`. `[confirmed by code: models.ts, payload.ts]`
- Live route resolution (`payload.ts resolveActualModel`, Antigravity header style only), mirroring the upstream resolver:
  - 3.5 Flash: low → `gemini-3.5-flash-extra-low`, medium/default → `gemini-3.5-flash-low`, high → `gemini-3-flash-agent`; budgets low 1000 / medium 4000 / high 10000.
  - 3.6 Flash: `gemini-3.6-flash-{low|medium|high}` with budgets 1000 / 4000 / 10000.
  - 3.7 Flash: `gemini-3.7-flash-{low|medium|high}` with the dynamic-budget sentinel `-1` for every tier.
  - 3.8 Flash: one live model `gemini-3.8-flash-tiered` with string `thinkingLevel` (default medium; `minimal`→low, `xhigh`→high) and `includeThoughts: true`; no numeric budget.
  - Gemini 4 Hydrogen Sonar: direct id `gemini-4-hydrogen-sonar` with string `thinkingLevel` low/medium/high (`minimal`→low, `xhigh`→high; default low).
  - 3.5 Flash Lite and 3.1 Flash Lite: direct ids `gemini-3.5-flash-lite` / `gemini-3.1-flash-lite`, inheriting the Gemini Flash string `thinkingLevel` routing.
  - 3.1 Pro: low/default → `gemini-3.1-pro-low` (budget 1001); high → `gemini-pro-agent` (budget 10001).
  - GPT-OSS: `gpt-oss-120b-medium` with **no** thinkingConfig (effort "medium" is baked into the route).
  - Sonnet 4.6 Thinking: base route `claude-sonnet-4-6` (the `-thinking` suffix is stripped) with Claude-style `thinking_budget`/`include_thoughts`; Opus keeps the dedicated `claude-opus-4-6-thinking` route.
  - All new flash/pro routes send numeric `thinkingBudget` + `includeThoughts: true`; no thinking config is attached to any image route. `[confirmed by code: payload.ts; confirmed by tests]`
- `extraHeadersForPayload` intentionally returns no extra content headers. Claude thinking remains encoded in `generationConfig`; the old `anthropic-beta` header is not emitted because native agy content traffic does not send it. `[confirmed by code: payload.ts, stream.ts; confirmed by tests]`
- Tool declaration schemas are recursively cleaned before transmission: `uniqueItems` is dropped at any nesting depth while supported constraints such as `minItems`, `items`, and `enum` are preserved. This conversion does not mutate the transcript. `[confirmed by code: payload.ts; confirmed by tests]`
- `requiresGeminiThoughtSignature` (formerly `isGemini3Model`) matches Gemini 3.x and 4.x ids (e.g. `gemini-4-hydrogen-sonar`, `gemini-3.8-flash-tiered`) and treats `gemini-pro-agent` as a Gemini route, so functionCall history gets the `skip_thought_signature_validator` sentinel. `[confirmed by code: payload.ts]`

### Quota keys (host `src/app/model/model-usage-status.ts`)
- `resolveAntigravityQuotaModelKey` maps catalog models to Google quota buckets: `antigravity-gemini-3.{5..8}-flash` → `gemini-3.{5..8}-flash`; `gemini-3.{1,5}-flash-lite` → same-named bucket; Gemini 4 Hydrogen Sonar → `gemini-4-hydrogen-sonar`; 3.8 Flash candidates are tried as `gemini-3.8-flash-tiered` first, then `gemini-3.8-flash` and tier-suffixed keys; Sonnet (incl. thinking) → `claude-sonnet-4-6`; Opus thinking → `claude-opus-4-6-thinking`; 3.1 Pro → `gemini-3.1-pro-low`; legacy aliases (`gemini-3-flash`, `gemini-2.5-flash`, `G3`/`G3 Flash`/`G3-pro` shorthands) unchanged. GPT-OSS has no Google-side bucket (descriptor → undefined → no quota widget). The account report additionally lists `G3.5`–`G3.8 Flash` windows, rendered only when the quota API returns those buckets. `[confirmed by code: model-usage-status.ts; confirmed by tests]`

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

- Model catalog test pins the exact registered model id order (current catalog + legacy aliases + Gemini CLI mirrors, no image-output models).

- Deterministic payload mapping tests pin every new public id → live route/budget combination (3.5/3.6/3.7 Flash tiers, 3.8 Flash tiered model with string thinking level, direct Sonar and Flash Lite ids, 3.1 Pro low/agent, GPT-OSS, Sonnet/Opus thinking) and assert legacy Antigravity and Gemini CLI routes are unchanged.

- OAuth client credentials preserved across refresh.

- SDK cancellation propagates into OAuth refresh.

- Nullable header deletion markers are removed before raw fetch.

- Content requests use the native agy CLI 1.1.24 User-Agent + current daily endpoint and strip stale/problematic proxy headers including `x-goog-user-project`.

- Client credentials resolve from env when `auth.json` has only accounts, and otherwise fall back to the native/public Antigravity OAuth client.

- A stream that ends without a finish reason fails instead of returning a partial success.

- No-account turn surfaces an error notification (deduped to one).

- Opencode accounts are **not** auto-imported at request time (no fetch).

- `ANTIGRAVITY_ALL_ACCOUNTS_EXHAUSTED` emitted only after trying every account for the model (rotates `access-0`→`access-1`, refreshes `refresh-1`, sets `activeIndex=1`, emits one `switch`).

- Non-limit 503 does **not** emit the all-exhausted marker.

## Gaps / risks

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
