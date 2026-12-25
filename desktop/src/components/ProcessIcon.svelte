<script lang="ts">
  import AppWindow from "@lucide/svelte/icons/app-window";
  import Bot from "@lucide/svelte/icons/bot";
  import Braces from "@lucide/svelte/icons/braces";
  import Cog from "@lucide/svelte/icons/cog";
  import Server from "@lucide/svelte/icons/server";
  import SquareTerminal from "@lucide/svelte/icons/square-terminal";
  import Wrench from "@lucide/svelte/icons/wrench";
  import { processAppIcon } from "../lib/process-app-icons";
  import type { ProcessSource } from "../lib/project-processes";

  let { source, appPath }: { source: ProcessSource; appPath?: string } = $props();

  const FALLBACKS = {
    app: AppWindow, backend: Server, lsp: Braces, terminal: SquareTerminal, agent: Bot, helper: Wrench, other: Cog,
  } satisfies Record<ProcessSource, unknown>;
  const Fallback = $derived(FALLBACKS[source]);
  let icon = $state<string>();

  $effect(() => {
    icon = undefined;
    if (!appPath) return;
    let active = true;
    void processAppIcon(appPath).then((loaded) => { if (active) icon = loaded; });
    return () => { active = false; };
  });
</script>

<!-- Decorative: the row already names the process and its source. -->
<span class="flex h-4 w-4 shrink-0 items-center justify-center text-muted-foreground" aria-hidden="true">
  {#if icon}<img class="h-4 w-4" src={icon} alt="" draggable="false" />{:else}<Fallback class="h-3.5 w-3.5" />{/if}
</span>
