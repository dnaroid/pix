---
kind: spec
status: active
---

# Pix project agent tool

Agent tool `pix_project` lets a model inspect and set up the Pix Desktop panels of
the current project, and search the Pix Registry and install skills or agents
into it.

## Loading and exposure

- ACP RPC sessions load `acp/dist/extensions/pix-project.js` (source
  `acp/src/extensions/pix-project.ts`; helpers in `pix-project-settings.ts`,
  `pix-project-status.ts` and `pix-project-registry.ts`). The path is resolved in
  `acp/src/acp-main.ts` and passed to the adapter as `pixProjectExtensionPath`;
  `acp/src/acp/pix-acp-agent.ts` adds it to the Pi launch as `--extension`.
- Exposure is `deferred`. The model finds the tool through `tool_search`. Nothing
  activates it automatically, and there is no config key.

## Actions

The default action is `status`. Each action accepts only its own parameters;
unknown keys are rejected.

- `status`: every Desktop panel with its current state and setup hints. Read-only.
- `configure`: `settings` with only the keys to change, all in
  `.pi/workspace.jsonc`:
  - `color`: hex color (3, 4, 6 or 8 digits) or `null` for automatic.
  - `wiki`: `path` (folder), `index` (Markdown file inside it), `autoCheck`.
  - `searchSources`: booleans for `code`, `knowledge`, `sessions`, `tasks`, `commits`.
  - `projectTasks`: boolean; gives agents the `project_tasks` tool
    (`agentTools.project_tasks`, see [project tasks](../work-management/tasks/project-tasks-agent-tool.md)).
  - `launchCommands`: `set` (name plus one-line command; replaces the command with
    the same name, otherwise adds it) and `remove` (names). Each list holds at most
    20 entries; names are at most 100 characters, commands at most 2000.
  Global, `pix-desktop` and tools-suite settings are not changed by this tool.
- `init-wiki`: creates the starter Wiki. Shared starter text comes from
  `acp/src/knowledge/starter-wiki.ts`; `acp/src/knowledge/create-wiki.ts` creates
  it. Existing files are never replaced, and a non-regular folder is refused.
- `init-git`: asks Desktop to initialize Git with the default ignores. Nothing is
  committed.
- `generate-logo`: optional `prompt` (at most 1000 characters). Desktop generates
  the project logo through OpenRouter and replaces the current one (see
  [Pix Desktop](../desktop/guide.md)).
- `registry-list`: optional `query` (words matched against name, description and
  tags), `type` (`skill` or `agent`), `limit` 1–200 (default 50). Entries are
  ranked by matching words, ties sorted by name. Each entry reports `installed`,
  `scope`, `description` and `tags`.
- `registry-install`: 1–20 `{ type, name }` items, installed one at a time through
  `DesktopRegistryService`. Each result is `installed`, `already-installed` or
  `failed`, with the definition `path` when known. Items not in the Registry fail
  with a hint to use `registry-list`. Installs use the library link by default;
  `resourceRegistry.linkPublications: false` makes them copies (see
  [project state](../work-management/registry/resource-registry-project-state.md#behavior)).
- There are no uninstall, publish or update actions for the Registry.

## Confirmation and writes

- A confirmation dialog appears only before: adding or changing a launch command;
  enabling `wiki.autoCheck` (paid background checks); enabling a search source
  when embeddings use a non-loopback destination; and `generate-logo`.
- A declined request changes nothing and returns `declined`.
- Risks are recomputed under the `.pi/workspace.jsonc` write lock
  (`editWorkspaceConfig`). A risk the user did not approve aborts the save.
- ACP writes the settings itself through `editWorkspaceConfig`. A change to search
  sources renews `search.revision`; enabling `autoCheck` renews `wiki.autoCheckRunId`.

## Panel refresh and Desktop control

- Saved changes are announced to the Desktop client as `pix/project/control`
  (`settings-changed` with the changed panels: `color`, `wiki`, `search`,
  `projectTasks`, `launchCommands`, `registry`). Init-git and generate-logo use the
  same channel; the request action for logo generation is `generate-icon`
  (contract `ProjectControlAction`).
- Agent to Desktop path: the tool sends a request through the reserved
  `ctx.ui.editor` title, ACP forwards it as `pix/project/control`. Contract:
  `acp/src/acp/project-control-contract.ts`; client capability in
  `clientCapabilities._meta` is `pix.projectControl`. Desktop routes the request
  to the owning session (`desktop/src/lib/acp-project-routes.ts`) and handles it
  in `desktop/src/app/project-control.ts`, which refreshes the changed panels.
- Clients without the capability: `init-git` and `generate-logo` fail with a clear
  error. Saved settings return a `refreshNote` instead of a refresh.
- A failed refresh after a successful save keeps the saved change and returns the
  `refreshNote`.

## Registry rules

- The tool runs headless: every overwrite confirmation is declined, so existing
  project files are kept.
- `registry-install` sets `isError` only when every item failed.
- An unconfigured Registry returns an explanatory error asking the user to set the
  Git remote in Pix Desktop → Registry.
- Cancellation and `session_shutdown` dispose the Registry service and release the
  library lock.
- Installed agents can be spawned immediately. New skills join the skill list only
  after `/reload`; until then the model reads the returned `SKILL.md` path.

## Verification

- `acp/test/pix-project-tool.test.ts`
- `acp/test/pix-project-registry.test.ts`
- `acp/test/agent.test.ts` (extension path passed to Pi)
- `desktop/src/app/project-control.test.ts`
- `desktop/src/lib/acp-project-routes.test.ts`
