---
kind: spec
status: active
---

# Desktop first-run bootstrap

<!-- markdownlint-disable MD013 -->

## Type

Change

## Lifecycle

Active implemented contract.

## Goal

Make a packaged Pix Desktop usable on a clean computer without requiring a system Node.js/npm/Pi install, while offering explicit, non-destructive migration of compatible provider credentials.

## Runtime boundary

- A release Desktop already contains the pinned Node runtime, Pi coding agent, ACP backend, Pix extensions, and pi-tools-suite source/skills needed by sessions. Desktop passes the bundled pi-tools-suite extension explicitly to both ACP draft model discovery and materialized Pi sessions when no agent-installed copy exists, so providers such as Antigravity do not depend on a prior global tools-suite install. If an agent-installed copy exists, Desktop respects that discovered extension and does not load the packaged suite a second time. First-run verifies that packaged boundary; it does not install Pi or the tools suite globally.
- The release payload also contains bootstrap.mjs plus npm from the same checksum-verified official Node archive as the bundled Node executable. npm is an implementation detail for explicit managed-tool installation and is not added to the user's system PATH.
- Development builds resolve the same bootstrap helper from the checkout and keep their existing source/runtime overrides.
- Missing packaged runtime/bootstrap files fail with the existing reinstall diagnostic rather than falling back to build-machine files or silently installing global prerequisites.

## First-run behavior

- Desktop shows the bootstrap dialog until the user presses **Continue** and the native completion write succeeds. Completion is stored globally for the OS user in `~/.config/pi/desktop-onboarding.json` (`version: 1`, `completed: true`), shared across projects and WebView profiles. Normal launches after completion do not reopen it automatically. localStorage is not consulted or migrated. Storage failures keep the dialog open with an error and are logged.
- The dialog reports bundled Pi/tools-suite readiness, the Pi agent directory and configured provider IDs, compatible OpenCode credential presence, and Codex file-auth presence. Inspection returns metadata only and never returns credential/token values.
- Import/install actions are independent and optional. A failure stays in the dialog and does not mark setup complete.
- A successful credential import reconnects Desktop ACP so newly available auth can be observed by a fresh runtime.

## Project onboarding (empty folders)

- After app bootstrap, Desktop offers a one-time **Set up project** dialog for a
  workspace folder that is physically empty. Empty means no entries except a
  file named `.DS_Store`, or a `.pi` directory containing only regular files
  named `project-id` and `registry-project-key`. Any other entry (including
  `.git`, `.gitignore`, `README.md`, `.pi/workspace.jsonc`, or a symlink) makes
  the folder ineligible.
- The decision receipt lives in the app config directory under
  `project-onboarding/`, keyed by the folder's filesystem identity and creation
  time, so a new folder at a former path is treated as new. Skip and Set up both
  claim the receipt before any mutation; the dialog is not shown again for that
  folder. Only the window that wins the claim applies changes; a folder that is
  no longer empty at claim time is refused.
- Defaults: Initialize Git with the default ignores, create a starter Wiki, and
  enable Code indexing. Code indexing is checked by default but independently
  optional. Knowledge indexing is unchecked by default and independently
  optional. Enabling either search source does not configure a provider or start
  a standalone embedding job.
- Opt-in: Knowledge indexing, background Wiki checks (requires Wiki and Knowledge), selected
  global Registry agents/skills, and a chosen or generated project icon, saved
  last. Setup never replaces an existing project icon; retrying with the
  identical image succeeds.
- Registry setup verifies that each selection is installed and still published
  globally. By default it requires a managed library link (`LINK: OK`). A Git
  guard refusal or a conflicting path stops setup without overwriting files or
  falling back to a copy. Retry recovers interrupted link transactions and
  accepts an exact managed link. With `resourceRegistry.linkPublications: false`,
  setup installs copies instead, accepts identical copies and refuses local edits.
- Steps run in order. An error stops the run and shows the failed step; **Retry**
  in the same dialog resumes from that step, and completed steps stay applied.
  Progress is not saved across closing the dialog.

## Credential migration

- **OpenCode:** first-run calls the tools suite's existing importOpencodeAccounts() implementation. Its provider mapping, Antigravity support, validation, secure writes, and non-overwrite behavior remain the single source of truth. Existing Pi credentials are preserved unless the source is already identical; first-run never passes overwrite=true.
- **Codex API key:** when CODEX_HOME/auth.json (default ~/.codex/auth.json) contains a static OPENAI_API_KEY, first-run may copy it to Pi's openai credential only when Pi has no credential for that provider. Identical or existing Pi auth is preserved.
- **Codex ChatGPT OAuth:** first-run may detect file-backed OAuth metadata but does not copy access/refresh tokens into Pi. Codex and Pi can refresh/rotate OAuth credentials independently, so duplicating the token record would create two mutable auth stores. Pi must authenticate that provider through its own supported auth flow until a shared-source bridge exists.
- **Claude Code:** inspect resolves `PI_CLAUDE_CODE_PROVIDER_PATH` or `claude` on the login-shell PATH (passed by Desktop as `PIX_USER_PATH`) and runs `claude auth status`, returning only `claudeCode.status` (`missing` / `logged-out` / `ready` / `unknown`); identity fields and tokens are never returned. **Sign in** completes setup, then runs `"${PI_CLAUDE_CODE_PROVIDER_PATH:-claude}" auth login --claudeai` in the project terminal (requires an open project). Claude CLI owns the login.
- **Antigravity:** status only, from Pi `auth.json` provider keys; when not connected the dialog points to OpenCode import or `/antigravity-add-account`. No in-dialog OAuth flow.
- The Codex row is labelled **Codex API key (OPENAI_API_KEY)**: only that static key is importable.
- Bootstrap responses and UI messages may contain paths, provider IDs, import statuses, and versions, but never API keys, access tokens, or refresh tokens.

## Verification

- Release bootstrap tests use isolated HOME/agent/OpenCode/Codex directories, verify OAuth secrets are absent from bootstrap output, exercise Codex API-key import, and exercise the real tools-suite OpenCode importer with non-overwrite assertions.
- Rust tests verify bundled/development runtime resolution.
- Desktop typecheck and Vitest cover the surrounding frontend contracts; the full Desktop Rust suite remains the native gate.
- Release packaging/smoke must continue to validate actual native artifacts on each supported target.

<!-- pix:wiki-check {"version":1,"status":"clear","contentHash":"38194677253e5872b7dff24b090fddf90b620bf88af8ad5b1b4408e4e972c5c2","checkedAt":"2026-10-30T23:07:51.152Z","modelRef":"zai/glm-5.3-flash","scope":"retrieved-passages","checkedSources":12,"candidateSources":56,"reportLanguage":"ru"} -->
