<script lang="ts">
  import GraduationCap from "@lucide/svelte/icons/graduation-cap";
  import X from "@lucide/svelte/icons/x";
  import { iconButtonClass } from "../lib/icon-button";

  let { name, waiting, onRemove }: { name: string; waiting: boolean; onRemove: () => void } = $props();
</script>

<div class="mb-1 flex min-w-0 items-center gap-2">
  <span class="inline-flex min-w-0 items-center gap-1 rounded-md border border-border bg-chrome px-1.5 text-xs text-foreground">
    <GraduationCap class="h-3.5 w-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
    <span class="truncate">Skill: {name}</span>
    <button type="button" class={iconButtonClass("sm", "chrome")} aria-label={`Remove skill ${name}`} onclick={onRemove}>
      <X class="h-3 w-3" aria-hidden="true" />
    </button>
  </span>
  {#if waiting}
    <span class="text-xs text-muted-foreground">Send when the agent is idle.</span>
  {/if}
</div>
