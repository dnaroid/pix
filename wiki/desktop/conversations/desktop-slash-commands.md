# Desktop slash commands and fuzzy command search

<!-- markdownlint-disable MD013 -->

## Type

Change

## Lifecycle

Active implemented contract.

## Goal

Make Pi/Pix slash commands discoverable and keyboard-first in Pix Desktop while preserving Pi's native runtime command expansion.

## Scope

- Advertise ACP-supported Pix built-ins and Pi runtime extension, prompt-template, and skill commands through standard ACP `available_commands_update` notifications.
- Fuzzy-match commands by name, alias, description, and source in the Desktop composer.
- Implement `/session` and `/clone` through public Pi RPC methods.
- Implement Desktop-owned composer actions: `/btw`, `/new`, `/new_tab`, `/resume`,
  `/reload`, `/enhance`, `/import`, `/queue`, `/fork`, `/search`, `/delete`,
  `/jump`, `/history`, `/hotkeys`, `/quit` (and `/exit`), `/model`, and
  `/thinking` (with `/thought` as its alias).
- Implement `/copy` with the same last-assistant-message clipboard semantics as the Pix TUI.
- Open Desktop pickers for argument-free `/model` and `/thinking`, and expose one combined model + thinking picker from the persistent status bar, matching the TUI's model/thinking semantics while adapting the flow for Desktop.
- Reuse the Desktop fuzzy-search utility in the session selector.

## Non-goals

- Pretending renderer-only Pix commands work by forwarding them as model prompts.
- Porting unrelated terminal pickers, settings, authentication, tree navigation,
  share, or process-lifecycle commands without matching Desktop UI or Pi RPC support.
- Importing the root renderer's terminal command controller into Desktop or ACP.

## Behavior

- The merged Desktop catalog contains the Desktop-owned `/btw`, `/new`, `/new_tab`,
  `/resume`, `/reload`, `/enhance`, `/import`, `/queue`, `/fork`, `/search`,
  `/delete`, `/jump`, `/history`, `/hotkeys`, `/quit`, `/exit`, `/model`, and
  `/thinking` commands (with `/thought`), ACP built-ins including `/copy`, and
  then Pi runtime commands.
- Built-in names and aliases take precedence over runtime command collisions. Renderer-owned Pix names are also withheld from the runtime catalog.
- Command discovery failures are non-fatal: supported ACP built-ins remain available.
- `/name` with no argument reports the current name; with an argument it renames the session.
- `/session` reports message, tool, token, and cost totals from Pi RPC.
- `/clone` clones the current Pi branch and refreshes the persisted ACP-to-Pi session mapping.
- `/copy` copies the complete plain text of the last assistant message. No assistant message and OS clipboard failures are distinct user-visible errors.
- Intercepted built-ins are serialized with prompts so session mutations such as `/clone` cannot overlap another run.
- Exact `/new` starts a fresh Desktop conversation. In the active project
  supervisor conversation it runs the same fresh supervisor action as the
  command palette entry, preserving supervisor management and the old chat (see
  [project supervisor](../../work-management/project-supervisor.md)); in
  ordinary sessions it opens the regular session start tab. `/new_tab` opens one in a
  new tab. `/resume [path]`, `/import [path]`, `/search [query]`,
  `/delete [query]`, `/jump [query]`, `/history [query]`, `/enhance [draft]`,
  `/fork [entry-id]`, `/model [ref]`, and `/thinking [level]` (or `/thought`)
  are intercepted locally. `/hotkeys`, `/quit`, and `/exit` accept no argument.
  Commands with attachments are not intercepted, except `/queue <message>`,
  which may carry them, and `/btw`, which rejects them without discarding them.
- `/btw` opens the [temporary side chat](desktop-btw.md); `/btw question` sends
  only to its dedicated `pix/session/btw` channel, including while the parent
  runs or is paused. It does not create a main transcript message, queue item,
  fork or continuation. The composer ellipsis menu is an equivalent opener.
  Opening alone preserves the main draft and does not invoke a model. A raw
  `/btw` reaching ACP's normal prompt endpoint is rejected as renderer-owned.
- Exact `/reload` is idle-only and reloads the active Pi session through the ACP extension RPC `pix/session/reload`, then reports completion without sending the command to the model. The ACP handler reloads/re-attaches the session via its shared load-or-resume path; this does not restart the Desktop subprocess. Reload keeps the live session's model and thinking level when supported, even when the conversation has no messages (supervisor sessions included), because Pi restores them from history only when messages exist. If the previous model cannot be restored, Desktop shows a warning and keeps Pi's reattached model; the reload inventory reports the final selection. Regular load/resume is unchanged.
- Reload owns only its target session's runtime readiness, not the global Desktop operation lock. Other conversation tabs and unrelated workbench controls remain usable. Returning to the reloading tab or submitting a normal message there joins the same pending runtime request rather than trusting pre-reload readiness or starting a competing load. Background completion updates only that session's config cache; close/reset, client replacement and workspace changes reject stale completion. Failure releases pending ownership, leaves the target unready and reports the error through Desktop diagnostics/error feedback, allowing a later load retry. Reload also invalidates the target's previous config/status request generations without affecting other sessions.
- `/fork [entry-id]` is idle-only. With no argument Desktop resolves the newest forkable user-message entry, matching Pix TUI behavior. It creates a new ACP/Pi session before that entry, replaces the active Desktop conversation, reloads the fork history, and restores Pi's selected user text into the composer. Cancellation or failure leaves the source conversation active.
- Exact `/model` and `/thinking` keep their compact searchable command pickers. The status bar instead exposes one `Model · thinking` control. Its combined dialog stages both values locally, keeps the composer draft untouched, and changes the session only after `Apply`; `Cancel`/Escape discard the staged selection. Selecting a model row remains staged until Apply and must not be reset by reactive search/visibility updates.
- On a UI-only New Conversation draft, argument-free `/model` and `/thinking`, their explicit argument forms, the status-bar control, and the Command Palette model/thinking action use the draft config catalogue instead of requiring an ACP session id. Applying a choice updates draft-local config only; the selected model/thinking values are forwarded as a one-session override when the first normal prompt lazily creates the session.
- Model/thinking config mutations are tracked per session and generation rather than by one global Desktop flag. A slow change in one tab does not disable config controls in another tab; forgetting/reloading a session invalidates the previous generation so stale completion cannot repopulate the refreshed session's config cache or clear a newer same-session operation. The dialog may be closed while Apply is in flight; conflicting picker actions remain disabled, while failures still surface through the Desktop-level error state.
- ACP model config options carry `pix.thinkingLevels` metadata for every available model. Desktop uses the selected model's own metadata to update the thinking choices immediately before switching the live model; it never copies the current model's thinking options onto another model when metadata is unavailable. When a staged/remembered level is unsupported by the selected model it is clamped with the same nearest-level ordering used by Pi.
- Model search follows the TUI contract: the current model is listed first, remaining models sort by `provider/model`, and fuzzy matching considers the full model ref, model id/name, and provider/group. The primary picker label is the technical `provider/model` ref with the friendly model name as secondary text.
- Thinking search follows the TUI contract: it uses only levels advertised by the current session and fuzzy aliases such as `reasoning`, `effort`, `fast`, `extra`, and `maximum`.
- The combined picker keeps fuzzy search on the model list and presents the selected model's supported thinking levels as a compact keyboard-navigable row below it. Model selection and thinking selection remain provisional until Apply.
- Status-bar values and model/thinking picker labels use the TUI's semantic color policy: shipped `modelColors` defaults for Z.AI/OpenAI Codex/Antigravity, stable provider-palette fallback for other providers, and rank-based thinking colors from `off` through `max`.
- Known renderer-owned commands that reach ACP are rejected clearly and never become ordinary model prompts. Unknown runtime commands continue to Pi's native slash-command handling.
- Pi's interactive `/bug` issue-reporting flow is intentionally excluded from Pix Desktop alongside `/trust`, `/login`, and `/logout`; ACP does not expose the matching interactive/browser workflow.
- Extension commands and input hooks that consume a prompt without starting an agent run still complete the ACP turn, including prompts with attachments.
- The composer popup opens only for a slash command name at the end of the current draft, supports fuzzy ranking and keyboard navigation, keeps textarea focus, and exposes listbox semantics.
- The popup is available both in a real session and in a ready UI-only New
  Conversation draft; it must not require a session id or materialize a session
  just to show, navigate, or complete Desktop-owned commands. Sessionless drafts
  use the Desktop-owned catalogue; ACP/runtime commands join after session
  creation. Readiness, running-prompt, editor, questionnaire, IME, selection,
  and attachment eligibility guards still apply.
- Enter executes commands with no required input. Optional hints still add a trailing space on Tab completion, while argument-free interactive commands open their picker. Commands with required input remain in the composer unless Desktop supplies a matching picker.

### Prompt history recall

- ArrowUp in the composer recalls previous prompts shell-style when the draft is empty or the caret is at position 0 (no selection, no Shift/Ctrl/Alt/Meta modifiers, not during IME composition). The first press loads the session's newest-first user prompts through `pix/request-history` and replaces the draft with the newest entry; further ArrowUp goes older and stops at the oldest. ArrowDown goes newer and, from the newest entry, restores the original draft.
- Inside a recalled multi-line entry, arrows move the caret until it reaches the first or last line before changing entries.
- Recall is inactive with attachments, editor or questionnaire mode, a non-ready session, or an open slash/mention menu. Any edit ends navigation; a load that completes after the conversation changes is dropped.
- A load failure is logged as `composer:prompt-history-load-failed` (warn) and is silent in the UI. `/history` remains the picker-based way to restore a prior prompt.
- `/hotkeys` lists this shortcut.

### Prompt enhancement

Prompt enhancement (`/enhance` or the composer menu) disables the active
composer's input, attachments, voice, menu and submission while the model
request is pending. The send control shows an animated spinner with an
accessible “Improving prompt” status. Success and failure release the lock;
other sessions remain usable, and stale completions cannot unlock a newer
request or overwrite another context's draft.

## Verification

- ACP tests cover catalog ordering and collisions, dynamic commands, built-in execution, renderer-command rejection, no-agent-run commands, and lifecycle races.
- Desktop tests cover fuzzy ranking, model/thinking picker metadata and ordering, TUI-equivalent model/thinking tone selection, query eligibility, insertion, catalog precedence, and strict local command interception.
- `desktop/src/components/prompt-composer-history-controller.test.ts` covers Up/Down history recall, draft restoration, multi-line caret passthrough, edit-ends-navigation and stale-load rejection after a conversation change.
- `npm --prefix acp run check`
- `npm --prefix desktop test -- --run`
- `npm --prefix desktop run check`
- `npm --prefix desktop run build:web`
- `npm run check`

## Risks / unknowns

- `/tree`, `/settings`, `/share`, `/trust`, `/login`, `/logout`, and `/bug` still require additional APIs or Desktop UI.
- Desktop `/reload` relies on the private `pix/session/reload` extension RPC rather than a public Pi RPC reload command.

<!-- pix:wiki-check {"version":1,"status":"clear","contentHash":"efe7448d907a7f2853baecc13bd7ae63a77d2cf455788ca450cc55ae0d7e1964","checkedAt":"2026-10-31T02:08:39.124Z","modelRef":"zai/glm-5.3-flash","scope":"retrieved-passages","checkedSources":12,"candidateSources":62,"reportLanguage":"ru"} -->
