<script lang="ts">
  import GraduationCap from "@lucide/svelte/icons/graduation-cap";
  import LoaderCircle from "@lucide/svelte/icons/loader-circle";
  import { onDestroy } from "svelte";
  import { sessionSkillRows } from "../lib/session-skills";
  import type { FindSessionSkills, SessionSkillPicker, SessionSkillsResult } from "../lib/session-skills";
  import StatusBarPopover from "./StatusBarPopover.svelte";
  import SettingsSwitch from "./settings/SettingsSwitch.svelte";

  let { sessionId, findSkills, picker, unavailable = false }: {
    sessionId?: string;
    findSkills?: FindSessionSkills;
    picker?: SessionSkillPicker;
    unavailable?: boolean;
  } = $props();
  let result = $state<SessionSkillsResult>();
  let loading = $state(false);
  let query = $state("");
  const draft = $derived(!sessionId);
  const busy = $derived(loading || (draft && !picker && !unavailable));
  const label = $derived(draft ? "Skills for new conversation" : "Skills in context");
  const rows = $derived(sessionSkillRows(picker?.options ?? [], result?.names ?? [], query));
  const lifetime = new AbortController();
  onDestroy(() => { lifetime.abort(); });

  async function search() {
    if (loading || !sessionId || !findSkills) return;
    loading = true;
    const next = await findSkills(sessionId, lifetime.signal);
    if (lifetime.signal.aborted) return;
    result = next;
    loading = false;
  }
</script>

<StatusBarPopover {label} onOpen={() => { query = ""; void search(); }}>
  {#snippet trigger({ open, toggle, id })}
    <button
      class={[
        "flex h-6 items-center rounded-sm bg-transparent px-1.5 transition-colors hover:bg-chrome-hover hover:text-foreground focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-ring",
        open && "bg-chrome-hover",
      ]}
      type="button"
      aria-label={label}
      aria-haspopup="dialog"
      aria-expanded={open}
      aria-controls={id}
      onclick={toggle}
    >
      <GraduationCap class="h-3.5 w-3.5" aria-hidden="true" />
    </button>
  {/snippet}

  {#snippet children()}
    <div class="rounded-md border border-border bg-popover text-popover-foreground shadow-md">
      <div class="space-y-1.5 border-b border-border px-2.5 py-2">
        <h2 class="text-xs font-semibold">{label}</h2>
        <input type="search" aria-label="Search skills" placeholder="Search skills…" bind:value={query}
          class="w-full rounded-sm border border-input bg-panel-strong px-2 py-1 text-xs" />
      </div>
      {#if busy}
        <p class="flex items-center gap-1.5 px-2.5 py-1.5 text-muted-foreground" role="status">
          <LoaderCircle class="h-3.5 w-3.5 animate-spin motion-reduce:animate-none" aria-hidden="true" />
          {draft ? "Loading skills…" : "Searching session…"}
        </p>
      {/if}
      {#if rows.length}
        <ul class="max-h-60 space-y-1 overflow-y-auto px-2.5 py-1.5" aria-busy={busy}>
          {#each rows as { name, loaded: isLoaded } (name)}
            {@const staged = !isLoaded && !!picker?.selected?.includes(name)}
            <li class="flex items-center justify-between gap-2">
              <span class="min-w-0 break-words font-mono">{name}{#if staged}
                  <span class="font-sans text-muted-foreground"> · In draft</span>{/if}</span>
              <SettingsSwitch compact value={isLoaded || staged}
                ariaLabel={`${name}: ${isLoaded ? "loaded" : staged ? "in draft; remove from draft" : "not loaded; add to draft"}`}
                disabled={busy || (!draft && !result) || isLoaded || !picker?.toggle}
                onChange={() => { picker?.toggle?.(name); }} />
            </li>
          {/each}
        </ul>
      {:else if draft && unavailable}
        <p class="px-2.5 py-1.5 text-muted-foreground" role="status">Could not load skills from the Desktop backend.</p>
      {:else if !busy && (draft || result)}
        <p class="px-2.5 py-1.5 text-muted-foreground">{query.trim() ? "No matching skills." : draft ? "No skills available in this project." : "No skills available in this session."}</p>
      {/if}
      {#if !loading && result}
        <p class="border-t border-border px-2.5 py-1.5 text-muted-foreground">
          {result.source === "file" ? "From the session file and loaded chat" : result.source === "chat"
            ? "From loaded chat history" : "Could not search the session file. Showing loaded chat only."}
        </p>
      {/if}
    </div>
  {/snippet}
</StatusBarPopover>
