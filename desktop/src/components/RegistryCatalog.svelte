<script lang="ts">
  import { emptyStateClass } from "../lib/status-text";
  import ArrowDownToLine from "@lucide/svelte/icons/arrow-down-to-line";
  import ArrowUpFromLine from "@lucide/svelte/icons/arrow-up-from-line";
  import ChevronRight from "@lucide/svelte/icons/chevron-right";
  import { paneDisclosureSummaryClass } from "../lib/disclosure";
  import Bot from "@lucide/svelte/icons/bot";
  import Database from "@lucide/svelte/icons/database";
  import FolderGit2 from "@lucide/svelte/icons/folder-git-2";
  import Globe from "@lucide/svelte/icons/globe";
  import GraduationCap from "@lucide/svelte/icons/graduation-cap";
  import HardDrive from "@lucide/svelte/icons/hard-drive";
  import RefreshCw from "@lucide/svelte/icons/refresh-cw";
  import Search from "@lucide/svelte/icons/search";
  import Settings from "@lucide/svelte/icons/settings";
  import X from "@lucide/svelte/icons/x";
  import {
    registryAttentionCount,
    registryCatalogItems,
    registryDiffAvailable,
    registryFriendlyStatusDescription,
    registryFriendlyStatusLabel,
    registryItemsWithContext,
    registryPublicationScope,
    registryStatusTone,
    searchRegistryItems,
    type RegistryActionRequest,
    type RegistryCatalogSection,
    type RegistryDiffIntent,
    type RegistryDiffState,
    type RegistryItem,
    type RegistryItemAction,
    type RegistryResourceType,
    type RegistrySnapshot,
  } from "../lib/registry";
  import RegistryItemActions from "./RegistryItemActions.svelte";
  import TaskFieldSelect from "./TaskFieldSelect.svelte";
  import RegistryStatusIcon from "./RegistryStatusIcon.svelte";
  import RegistryAgentModel from "./RegistryAgentModel.svelte";
  import type { ModelThinkingModel } from "../lib/model-thinking";
  import type { AvailableCommand } from "@agentclientprotocol/sdk";
  import type { Component } from "svelte";

  const VISIBLE_TAGS = 3;

  type RegistryFilter = "all" | Exclude<RegistryResourceType, "project">;

  let {
    snapshot,
    contextCommands = [],
    agentModels = [],
    loading,
    remoteDisabled,
    actionId,
    diff,
    onAction,
    onDiff,
  }: {
    snapshot: RegistrySnapshot | undefined;
    contextCommands?: readonly AvailableCommand[];
    agentModels?: readonly ModelThinkingModel[];
    loading: boolean;
    remoteDisabled: boolean;
    actionId: string | null;
    diff: RegistryDiffState | undefined;
    onAction: (request: RegistryActionRequest, actionId: string) => void;
    onDiff: (item: RegistryItem, intent?: RegistryDiffIntent) => void;
  } = $props();

  const registryFilterOptions = [
    { value: "all", label: "All types" },
    { value: "skill", label: "Skills" },
    { value: "agent", label: "Agents" },
  ] as const;
  let filter = $state<RegistryFilter>("all");
  let catalogSection = $state<RegistryCatalogSection>("installed");
  let query = $state("");

  const catalogItems = $derived(registryItemsWithContext((snapshot?.items ?? []).filter((item) => item.type !== "project"), contextCommands));
  const installedItems = $derived(registryCatalogItems(catalogItems, "installed"));
  const installedCount = $derived(installedItems.length);
  const installedAttentionCount = $derived(registryAttentionCount(installedItems));
  const availableCount = $derived(registryCatalogItems(catalogItems, "available").length);
  const visibleItems = $derived.by(() => {
    const filtered = registryCatalogItems(catalogItems, catalogSection)
      .filter((item) => filter === "all" || item.type === filter);
    return searchRegistryItems(filtered, query);
  });
  const remoteBusy = $derived(remoteDisabled || actionId !== null);
  const bulkActions = $derived([
    {
      action: "pull-resources",
      label: "Pull all",
      title: "Update installed project copies from the library",
      icon: ArrowDownToLine,
      count: installedItems.filter((item) => item.local && item.remote && item.status === "update-available").length,
    },
    {
      action: "push-resources",
      label: "Push all",
      title: "Push edited project copies to existing Project and Global publications",
      icon: ArrowUpFromLine,
      count: installedItems.filter((item) => item.local && item.remote && item.status === "local-changes").length,
    },
  ] as const);

  function typeLabel(type: RegistryResourceType): string {
    if (type === "skill") return "Skill";
    if (type === "agent") return "Agent";
    return "Project";
  }

  function typeIcon(type: RegistryResourceType): Component {
    if (type === "skill") return GraduationCap;
    if (type === "agent") return Bot;
    return HardDrive;
  }

  function typeTone(type: RegistryResourceType): string {
    if (type === "skill") return "text-tool-info";
    if (type === "agent") return "text-primary";
    return "text-muted-foreground";
  }

  function publicationIcon(item: RegistryItem): Component {
    if (!item.remote) return HardDrive;
    return registryPublicationScope(item) === "project" ? FolderGit2 : Globe;
  }

  function publicationLabel(item: RegistryItem): string {
    if (!item.remote) return "Local only";
    return registryPublicationScope(item) === "project" ? "Published · Project" : "Published · Global";
  }

  function visibleTags(item: RegistryItem): readonly string[] {
    return (item.tags ?? []).slice(0, VISIBLE_TAGS);
  }

  function hiddenTagCount(item: RegistryItem): number {
    return Math.max(0, (item.tags?.length ?? 0) - VISIBLE_TAGS);
  }

  function requestFor(item: RegistryItem, action: RegistryItemAction): RegistryActionRequest | undefined {
    if (action === "pull") return undefined;
    return { action, type: item.type as "skill" | "agent", name: item.name };
  }

  function runItemAction(item: RegistryItem, action: RegistryItemAction): void {
    // Diverged-copy actions write only after the user reviews their diff.
    if (action === "merge" || action === "mark-merged") { onDiff(item, action); return; }
    const request = requestFor(item, action);
    if (!request) return;
    onAction(request, `${item.id}:${action}`);
  }

  function diffLoadingFor(item: RegistryItem): boolean {
    return diff?.phase === "loading"
      && diff.target.type === item.type
      && diff.target.name === item.name
      && !diff.target.intent;
  }

  function statusTitle(item: RegistryItem): string {
    return `${registryFriendlyStatusLabel(item)} — ${registryFriendlyStatusDescription(item)}`;
  }

  function publicationTitle(item: RegistryItem): string {
    if (!item.remote) return "Only in this project";
    return registryPublicationScope(item) === "project"
      ? "Published to the shared Git registry for this project only"
      : "Published to the shared Git registry for every project";
  }

  function historyAction(item: RegistryItem, revision?: string, restore = false) {
    if (item.type === "project") return;
    const target = { type: item.type, name: item.name };
    if (!revision) return onAction({ action: "history", ...target }, item.id + ":history");
    const history = snapshot?.history;
    if (history?.id !== item.id) return;
    onAction({ action: restore ? "restore" : "history", ...target, revision, generation: history.generation }, item.id + (restore ? ":restore" : ":history"));
  }

  type Selection = import("../lib/registry").RegistryBatchItem;
  let picked = $state<Record<string, Selection>>({});
  let base = $state<string>();
  const selection = $derived(base === snapshot?.generation ? picked : {});
  const selected = $derived(Object.values(selection));
  const mode = $derived(selected[0]?.action);
  const batchButton = "rounded border border-input px-2 py-1 text-xs hover:bg-panel-hover focus-visible:outline-2 focus-visible:outline-ring disabled:opacity-50";

  function candidate(item: RegistryItem, history?: RegistrySnapshot["history"]): Selection | undefined {
    if (!snapshot?.generation || item.type === "project") return;
    const action = history?.preview?.diff ? "restore"
      : item.statusLabel === "LINK: OK" ? "unlink"
      : item.local && item.status === "local-only" ? "publish"
      : snapshot.linksEnabled && item.remote && ["not-installed", "missing-local"].includes(item.status) ? "link" : undefined;
    if (!action) return;
    const scope = action === "publish" ? "project" : registryPublicationScope(item);
    if (scope === "project" && !snapshot.projectKey) return;
    return { type: item.type, name: item.name, action, scope,
      ...(scope === "project" ? { projectKey: snapshot.projectKey } : {}),
      ...(history?.preview ? { revision: history.preview.revision, generation: history.generation } : {}) };
  }

  function toggle(id: string, entry: Selection) {
    const next = { ...selection };
    if (next[id]?.revision === entry.revision && next[id]) delete next[id];
    else next[id] = entry;
    picked = next;
    base = snapshot?.generation;
  }

  function submitBatch() {
    if (!snapshot?.generation || !mode || remoteBusy) return;
    onAction({ action: "batch", generation: snapshot.generation, items: selected }, "batch");
    picked = {};
  }

  let closed = $state<RegistrySnapshot["history"]>();
  function emptyCatalogLabel(): string {
    if (query.trim()) return "No matching registry resources.";
    let noun = "resources";
    if (filter === "skill") noun = "skills";
    else if (filter === "agent") noun = "agents";
    return catalogSection === "installed"
      ? `No installed ${noun} in this project.`
      : `No available ${noun} to install from the Git registry.`;
  }
</script>

<div class="min-w-0 space-y-1.5 border-b border-sidebar-border bg-panel p-2">
  {#if snapshot?.configured}
    <details class="group/migration text-xs">
      <summary class={paneDisclosureSummaryClass}>
        <ChevronRight class="size-3.5 shrink-0 transition-transform group-open/migration:rotate-90 motion-reduce:transition-none" aria-hidden="true" />
        Copy migration
      </summary>
      <p class="my-1 text-muted-foreground">Compare recent projects with the local library. No files will change.</p>
      <button type="button" class={batchButton} disabled={remoteBusy}
        onclick={() => onAction({ action: "migration-preview", projects: [] }, "migration-preview")}>
        {actionId === "migration-preview" ? "Comparing…" : "Preview migration"}
      </button>
      {#if snapshot.migration}
        <p class="mt-1 text-muted-foreground">Last preview · Run again to check for changes.</p>
        <pre class="mt-1 max-h-64 select-text overflow-auto whitespace-pre-wrap break-all">{snapshot.migration}</pre>
      {/if}
    </details>
  {/if}
  {#if mode}
    <div class="flex flex-wrap items-center gap-1 text-xs">
      <button type="button" class={batchButton} disabled={remoteBusy} onclick={submitBatch}>
        {({ link: "Link", unlink: "Unlink", publish: "Publish to Project", restore: "Restore" })[mode]} ({selected.length})
      </button>
      <button type="button" class={batchButton} onclick={() => picked = {}}>Clear</button>
      <span class="max-h-14 overflow-auto break-all text-muted-foreground">{selected.map(i => i.name + (i.revision ? "@" + i.revision.slice(0,8) : "")).join(", ")}</span>
    </div>
  {/if}
  {#if snapshot?.batch?.length}
    <details class="group/results max-h-32 overflow-auto text-xs" open={snapshot.batch.some(r => r.error)}>
      <summary class={paneDisclosureSummaryClass}>
        <ChevronRight class="size-3.5 shrink-0 transition-transform group-open/results:rotate-90 motion-reduce:transition-none" aria-hidden="true" />
        Batch results · {snapshot.batch.filter(r => !r.error).length}/{snapshot.batch.length} succeeded
      </summary>
      {#each snapshot.batch as result}
        <p class="break-words" class:text-tool-warning={result.error}>{result.id}: {result.error ?? "Done"}</p>
      {/each}
    </details>
  {/if}
  <div class="grid min-w-0 grid-cols-2 gap-1 rounded-md border border-input bg-panel-strong p-0.5" role="group" aria-label="Registry catalog view">
    <button
      class={[
        "flex h-7 min-w-0 items-center justify-center gap-1.5 rounded-sm px-2 text-xs font-medium transition-colors focus-visible:outline-2 focus-visible:outline-ring",
        catalogSection === "installed" ? "bg-panel-selected text-foreground" : "text-muted-foreground hover:bg-panel-hover hover:text-foreground",
      ]}
      type="button"
      aria-label="Installed resources"
      title="Library links, project copies and skills available to the active session"
      aria-pressed={catalogSection === "installed"}
      onclick={() => catalogSection = "installed"}
    >
      <span class="truncate">Installed</span>
      {#if installedAttentionCount > 0}
        <span
          class="shrink-0 rounded-full bg-tool-warning/20 px-1.5 font-mono text-xs font-semibold tabular-nums text-tool-warning"
          title={`${installedAttentionCount} installed ${installedAttentionCount === 1 ? "item needs" : "items need"} attention`}
        >{installedAttentionCount}</span>
      {/if}
      <span class="shrink-0 font-mono text-xs tabular-nums text-muted-foreground">{installedCount}</span>
    </button>
    <button
      class={[
        "flex h-7 min-w-0 items-center justify-center gap-1.5 rounded-sm px-2 text-xs font-medium transition-colors focus-visible:outline-2 focus-visible:outline-ring",
        catalogSection === "available" ? "bg-panel-selected text-foreground" : "text-muted-foreground hover:bg-panel-hover hover:text-foreground",
      ]}
      type="button"
      aria-label="Available resources"
      title="Published skills and agents not yet installed in this project"
      aria-pressed={catalogSection === "available"}
      onclick={() => catalogSection = "available"}
    >
      <span class="truncate">Available</span>
      <span class="shrink-0 font-mono text-xs tabular-nums text-muted-foreground">{availableCount}</span>
    </button>
  </div>

  <div class="grid min-w-0 grid-cols-2 gap-1.5">
    <div class="relative min-w-0">
      <label class="sr-only" for="registry-search">Search registry resources</label>
      <Search class="pointer-events-none absolute top-1/2 left-2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" aria-hidden="true" />
      <input
        id="registry-search"
        class="h-7 w-full min-w-0 rounded-md border border-input bg-panel-strong py-0 pr-2 pl-7 text-xs text-foreground outline-none placeholder:text-muted-foreground/70"
        type="search"
        placeholder="Search name, description, tags…"
        bind:value={query}
        autocomplete="off"
        spellcheck="false"
      />
    </div>
    <TaskFieldSelect
      value={filter}
      options={registryFilterOptions}
      ariaLabel="Registry filter"
      size="sm"
      popupMinWidth={140}
      onChange={(value) => filter = value as RegistryFilter}
    />
  </div>
  {#if snapshot?.librarySync}
    <p class="text-xs text-muted-foreground" role="status">Library · {snapshot.librarySync}</p>
  {/if}
  {#if catalogSection === "installed" && snapshot?.configured && bulkActions.some(({ count }) => count > 0)}
    <div class="flex flex-wrap gap-1.5" role="group" aria-label="Bulk Registry actions">
      {#each bulkActions.filter(({ count }) => count > 0) as { action, label, title, icon: Icon, count } (action)}
        <button
          type="button"
          class="inline-flex h-7 items-center gap-1.5 rounded-md border border-input bg-panel-strong px-2 text-xs font-medium hover:bg-panel-hover disabled:opacity-40"
          title={`${title}. Search and filters do not limit this action; conflicts are skipped.`}
          disabled={remoteBusy || loading}
          onclick={() => onAction({ action }, action)}
        >
          <Icon class="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
          {label} <span class="font-mono tabular-nums text-muted-foreground">{count}</span>
        </button>
      {/each}
    </div>
  {/if}
</div>

<div class="min-h-0 min-w-0 flex-1 overflow-y-auto overflow-x-hidden p-1.5">
  {#if loading && !snapshot && catalogItems.length === 0}
    <div class="flex items-center justify-center gap-2 py-8 text-xs text-muted-foreground"><RefreshCw class="h-4 w-4 animate-spin" aria-hidden="true" />Checking registry…</div>
  {:else if !snapshot && catalogItems.length === 0}
    <div class={emptyStateClass}>Registry data is not loaded yet. Refresh to check this workspace.</div>
  {:else}
    {#if snapshot?.error}
      <div class="mb-2 flex items-start gap-2 rounded-md border border-tool-error/30 bg-tool-error/5 px-2.5 py-2 text-xs leading-4 text-tool-error"><X class="mt-0.5 h-3 w-3 shrink-0" aria-hidden="true" /><span>{snapshot.error}</span></div>
    {/if}
    {#if !snapshot?.configured && catalogSection === "available"}
      <div class="px-3 py-6 text-center">
        <Database class="mx-auto mb-2 h-5 w-5 text-muted-foreground" aria-hidden="true" />
        <p class="text-xs font-medium text-foreground">Shared registry is not connected</p>
        <p class="mt-1 text-xs leading-4 text-muted-foreground">Connect the private Git registry to browse and install shared skills and agents.</p>
        <button class="mt-3 inline-flex h-7 items-center gap-1.5 rounded-md border border-border bg-panel-strong px-2.5 text-xs font-medium hover:bg-panel-hover focus-visible:outline-2 focus-visible:outline-ring disabled:opacity-40" type="button" disabled={remoteBusy} onclick={() => onAction({ action: "configure" }, "configure")}><Settings class="h-3 w-3" aria-hidden="true" />Connect registry</button>
      </div>
    {:else if visibleItems.length === 0}
      <div class={emptyStateClass}>{emptyCatalogLabel()}</div>
    {:else}
      <div class="min-w-0 space-y-2">
        {#each visibleItems as item (item.id)}
        {@const option = candidate(item)}
        <article class="min-w-0 space-y-1.5 rounded-md bg-panel-strong/40 p-2.5 transition-colors hover:bg-panel-hover">
          <div class="flex min-w-0 items-center gap-1.5" data-registry-row="title">
            {#if option}
              <button type="button" class="grid h-5 w-5 shrink-0 place-items-center rounded border border-input text-xs hover:bg-panel-hover aria-pressed:bg-panel-selected focus-visible:outline-2 focus-visible:outline-ring disabled:opacity-40"
                aria-label={`Select ${item.name} for ${option.action}`} title={`Select for ${option.action}`}
                aria-pressed={selection[item.id]?.action === option.action}
                disabled={remoteBusy || (!!mode && mode !== option.action) || (selected.length >= 100 && !selection[item.id])}
                onclick={() => toggle(item.id, option)}>{selection[item.id]?.action === option.action ? "✓" : ""}</button>
            {/if}
            {#each [typeIcon(item.type)] as TypeIcon}
              <span class={["grid h-4 w-4 shrink-0 place-items-center", typeTone(item.type)]} title={typeLabel(item.type)} aria-label={typeLabel(item.type)} role="img">
                <TypeIcon class="h-3.5 w-3.5" aria-hidden="true" />
              </span>
            {/each}
            <strong class="min-w-0 truncate text-xs font-medium text-foreground" title={item.name}>{item.name}</strong>
            {#if item.inContext && !item.local && !item.remote}
              <span class="shrink-0 rounded-full bg-muted/40 px-1.5 py-px text-xs text-muted-foreground" title="Available to the active session; not managed by Registry.">External</span>
            {/if}
          </div>
          <p class="flex min-h-3.5 min-w-0 items-center gap-1.5 text-xs leading-3.5 text-muted-foreground/80" data-registry-row="description">
            {#if item.description}<span class="min-w-0 flex-1 truncate" title={item.description}>{item.description}</span>{/if}
          </p>
          {#if item.tags?.length}
            <div class="flex min-w-0 flex-wrap items-center gap-1" data-registry-row="tags">
              {#each visibleTags(item) as tag}
                <span class="shrink-0 rounded-full bg-muted/40 px-1.5 py-px text-xs text-muted-foreground">#{tag}</span>
              {/each}
              {#if hiddenTagCount(item) > 0}
                <span class="shrink-0 rounded-full bg-muted/40 px-1.5 py-px text-xs text-muted-foreground" title={item.tags.join(", ")}>+{hiddenTagCount(item)}</span>
              {/if}
            </div>
          {/if}
          <RegistryAgentModel {item} models={agentModels} disabled={loading || actionId !== null} {onAction} />
          <div class="flex min-w-0 items-center justify-between gap-2" data-registry-row="footer">
            <div class="flex min-w-0 items-center gap-1.5">
              <span
                class={["grid h-3.5 w-3.5 shrink-0 place-items-center", registryStatusTone(item.status, item.inContext && !item.local)]}
                title={statusTitle(item)}
                aria-label={statusTitle(item)}
                role="img"
              >
                <RegistryStatusIcon status={item.status} synced={item.inContext && !item.local} />
              </span>
              <span class={["min-w-0 truncate text-xs font-semibold", registryStatusTone(item.status, item.inContext && !item.local)]} title={statusTitle(item)}>{registryFriendlyStatusLabel(item)}</span>
              {#if item.inContext && item.local}
                <span class="shrink-0 text-xs font-medium text-tool-success" title="Available to the active session">In context</span>
              {/if}
              {#if item.local || item.remote}
                {#each [publicationIcon(item)] as PublicationIcon}
                  <span class="grid h-3.5 w-3.5 shrink-0 place-items-center text-muted-foreground" title={publicationTitle(item)} aria-label={publicationLabel(item)} role="img">
                    <PublicationIcon class="h-3.5 w-3.5" aria-hidden="true" />
                  </span>
                {/each}
              {/if}
            </div>
            {#if registryDiffAvailable(item) || item.actions.length > 0}
              <RegistryItemActions {item} {remoteDisabled} {actionId} projectKey={snapshot?.projectKey}
                diffBusy={diffLoadingFor(item)} onAction={(action) => runItemAction(item, action)}
                onDiff={() => onDiff(item)} />
            {/if}
          </div>
          {#if item.remote && snapshot?.configured}
            {@const history = snapshot.history}
            <div class="space-y-1 text-xs">
              {#if history?.id === item.id && closed !== history}
                <button type="button" class="rounded px-1 py-1 hover:bg-panel-hover" onclick={() => closed = history}>Close history</button>
                <p class="break-all font-mono text-muted-foreground">{history.path}</p>
                <div class="max-h-36 overflow-auto">
                  {#each history.entries as entry (entry.revision)}
                    <button type="button" disabled={remoteBusy} aria-pressed={history.preview?.revision === entry.revision}
                      class="block w-full truncate rounded px-1 py-1 text-left hover:bg-panel-hover aria-pressed:bg-panel-selected disabled:opacity-50"
                      title={entry.subject} onclick={() => historyAction(item, entry.revision)}>
                      <span class="font-mono text-muted-foreground">{entry.date} {entry.revision.slice(0,8)}</span> {entry.subject}
                    </button>
                  {/each}
                </div>
                {#if history.preview}
                  {@const preview = history.preview}
                  {#if preview.diff}
                    {@const restore = candidate(item, history)}
                    {#if restore}
                      <button type="button" class={batchButton} disabled={remoteBusy || (!!mode && mode !== "restore") || (selected.length >= 100 && !selection[item.id])}
                        onclick={() => toggle(item.id, restore)}>{selection[item.id]?.revision === preview.revision ? "Remove from batch" : "Add to restore batch"}</button>
                    {/if}
                    <pre class="max-h-56 overflow-auto rounded bg-panel p-2 text-xs">{preview.diff}</pre>
                    <p class="text-muted-foreground">Creates a new commit for all projects linked to this publication.</p>
                    <button type="button" disabled={remoteBusy} class="rounded border border-input px-2 py-1 text-tool-warning hover:bg-panel-hover disabled:opacity-50"
                      onclick={() => historyAction(item, preview.revision, true)}>Restore {preview.revision.slice(0,8)}…</button>
                  {:else}
                    <p class="text-muted-foreground">Matches the current publication.</p>
                  {/if}
                {/if}
              {:else}
                <button type="button" disabled={remoteBusy} class="rounded px-1 py-1 text-muted-foreground hover:bg-panel-hover hover:text-foreground disabled:opacity-50"
                  onclick={() => historyAction(item)}>{actionId === item.id + ":history" ? "Loading…" : "History"}</button>
              {/if}
            </div>
          {/if}
        </article>
        {/each}
      </div>
    {/if}
  {/if}
</div>
