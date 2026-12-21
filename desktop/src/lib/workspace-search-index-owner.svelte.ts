import { untrack } from "svelte";
import type { AcpClient } from "./acp-client";
import { emptySearchIndexView, type SearchIndexController } from "./search-index-controller";
import { createWorkspaceSearchIndexController } from "./workspace-search-index-controller";
import { startSearchIndexSync } from "./search-index-sync";
import { SETTINGS_SEARCH_CATALOG } from "./settings-search-catalog";

export const PROJECT_SEARCH_OWNER = Symbol("project-search-owner");

export function createWorkspaceSearchIndexOwner(options: {
  visible?(): boolean;
  selected?(): boolean;
  workspace(): string;
  client(): AcpClient | null | undefined;
}) {
  // Sidebar props arrive as one spread object. Compare identities before owning
  // effects so unrelated task/git/navigation updates cannot restart search work.
  const workspace = $derived(options.workspace());
  const client = $derived(options.client() ?? null);
  let view = $state(emptySearchIndexView());
  let controller = $state<SearchIndexController | null>(null);
  $effect(() => {
    const selected = workspace;
    const connection = client;
    return untrack(() => {
      view = emptySearchIndexView();
      controller = null;
      if (!selected) return;
      const publish = (state: typeof view) => { view = state; };
      const owner = options.visible
        ? createWorkspaceSearchIndexController(selected, connection, publish, options)
        : createWorkspaceSearchIndexController(selected, connection, publish);
      controller = owner;
      return owner.dispose;
    });
  });
  $effect(() => {
    if (!options.visible) return;
    const shown = options.visible();
    const current = controller;
    untrack(() => current?.setVisible(shown));
  });
  $effect(() => {
    if (options.visible?.() === false || !workspace || !client) return;
    return startSearchIndexSync(client, workspace, SETTINGS_SEARCH_CATALOG, window);
  });
  return { get view() { return view; }, get controller() { return controller; } };
}
