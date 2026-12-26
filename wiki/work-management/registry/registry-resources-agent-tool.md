---
kind: spec
status: active
---

# Registry resources agent tool

Agent tool `registry_resources` lets a model search the Pix Registry and install
skills or agents into the current project.

## Loading and exposure

- ACP RPC sessions load `acp/dist/extensions/registry-resources.js` (source
  `acp/src/extensions/registry-resources.ts`). The path is resolved in
  `acp/src/acp-main.ts` and passed to the adapter as `registryResourcesExtensionPath`;
  `acp/src/acp/pix-acp-agent.ts` adds it to the Pi launch as `--extension`.
- Exposure is `deferred`. The model finds the tool through `tool_search`. Nothing
  activates it automatically, and there is no config key.

## Actions

Parameters are validated in `acp/src/extensions/registry-resources-actions.ts`.

- `list` (default): fetches the library and returns published skills and agents
  with `installed`, `scope`, `description` and `tags`. Optional `query` ranks
  entries by matching words in name, description or tags (ties sort by name);
  optional `type` (`skill` or `agent`); `limit` 1–200, default 50.
- `install`: 1–20 `{ type, name }` items, installed one at a time through
  `DesktopRegistryService` `install`. Each result is `installed`,
  `already-installed` or `failed`, with the definition `path` when known.
  Items that are not in the Registry fail with a hint to use `list`.
  Installs use the library link by default; `resourceRegistry.linkPublications: false`
  makes them copies (see [project state](resource-registry-project-state.md#behavior)).
- No uninstall, publish or update actions.

## Overwrites and errors

- The tool runs headless: every overwrite confirmation is declined, so existing
  project files are kept.
- `isError` is set only when every item failed.
- An unconfigured Registry returns an explanatory error asking the user to set the
  Git remote in Pix Desktop → Registry.
- Cancellation and `session_shutdown` dispose the service and release the library lock.

## After install

- Installed agents can be spawned immediately.
- New skills join the skill list only after `/reload`. Until then the model reads
  the returned `SKILL.md` path.

## Verification

- `acp/test/registry-resources-tool.test.ts`
- `acp/test/agent.test.ts` (extension path passed to Pi)
