<script lang="ts">
  import { onDestroy } from "svelte";
  import Plus from "@lucide/svelte/icons/plus";
  import Ellipsis from "@lucide/svelte/icons/ellipsis";
  import { projectAbbreviation, projectFolderHue } from "../lib/recent-projects";
  import { projectRailLayout, projectSignals, type ProjectRail, type ProjectSummary } from "../app/project-rail";
  import { createSidebarMenuController } from "./sidebar-indicator-menu-controller.svelte";

  let { rail, layout, onNavigate, entry }: {
    rail: ProjectRail; layout: ReturnType<typeof projectRailLayout>; entry: string; onNavigate: (event: KeyboardEvent) => void;
  } = $props();
  const items = $derived(rail.items);
  const action = $derived(layout.overflow ? "All open projects and Add project" + (layout.waiting ? ", hidden project needs attention" : "") : "Add project");
  let target = $state.raw<ProjectSummary["owner"]>();
  let actionButton: HTMLButtonElement;
  let dragging: ProjectSummary["owner"] | undefined;
  type Command = { label: string; disabled?: boolean; run: () => void };
  const commands = $derived.by<Command[]>(() => {
    if (!target) return [
      { label: "Add project…", run: () => rail.add(actionButton) },
      ...items.map(item => ({ label: projectSignals(item).label, run: () => rail.select(item.owner, undefined, true) })),
    ];
    const index = items.findIndex(item => item.owner === target);
    const item = items[index];
    if (!item) return [];
    const { owner, question } = item;
    return [
      { label: "Show pending question", disabled: !item.waiting, run: () => rail.select(owner, question) },
      { label: "Icon and color…", run: () => rail.customize(owner) },
      { label: "Move up", disabled: !index, run: () => rail.move(owner, index - 1) },
      { label: "Move down", disabled: index === items.length - 1, run: () => rail.move(owner, index + 1) },
      { label: "Close project", run: () => rail.close(owner) },
    ];
  });
  const menu = createSidebarMenuController<"projects">({ items: () => commands });
  onDestroy(menu.dispose);

  function open(event: MouseEvent, item?: ProjectSummary) {
    target = item?.owner;
    menu.open(event, "projects");
  }

  function keydown(event: KeyboardEvent, item: ProjectSummary) {
    if (event.key === "ContextMenu" || (event.shiftKey && event.key === "F10")) {
      event.preventDefault();
      event.stopPropagation();
      open(new MouseEvent("contextmenu", { cancelable: true }), item);
    } else onNavigate(event);
  }

  function drop(event: DragEvent, index: number) {
    if (!dragging) return;
    event.preventDefault();
    rail.move(dragging, index);
    dragging = undefined;
  }
</script>

<svelte:window onpointerdown={menu.outside} onblur={() => menu.close()} onresize={() => menu.close(true)} />

{#each layout.visible as item (item.owner)}
  {@const { owner, selected } = item}
  {@const signal = projectSignals(item)}
  <button type="button" class="project-button"
    data-project-item tabindex={entry === String(owner.id) ? 0 : -1} aria-pressed={selected} title={signal.label} aria-label={signal.label}
    aria-haspopup="menu" onclick={event => rail.select(owner, undefined, event.detail === 0)} onkeydown={event => keydown(event, item)}
    oncontextmenu={event => open(event, item)}
    draggable="true"
    ondragstart={event => { dragging = owner; event.dataTransfer?.setData("application/x-pix-project", String(owner.id)); }}
    ondragover={event => { if (dragging) event.preventDefault(); }}
    ondrop={event => drop(event, items.findIndex(i => i.owner === owner))} ondragend={() => dragging = undefined}>
    <span class="project-icon" class:attention={signal.attention}>
      <span class="grid size-7 place-items-center overflow-hidden rounded-md font-mono text-[13px] font-semibold text-primary-foreground"
        style:background-color={item.icon ? "transparent" : item.color ?? `oklch(0.62 0.15 ${projectFolderHue(owner.path)})`}>
        {#if item.icon}<img class="size-full object-cover" src={item.icon} alt="" draggable="false" />
        {:else}{projectAbbreviation(owner.path)}{/if}
      </span>
    </span>
  </button>
{/each}
<button bind:this={actionButton} class="project-button text-muted-foreground" type="button" data-project-item tabindex={entry === "add" ? 0 : -1}
  aria-label={action} title={action} aria-haspopup={items.length ? "menu" : undefined}
  aria-expanded={layout.overflow ? !!menu.state.tab && !target : undefined}
  onkeydown={onNavigate} onclick={event => layout.overflow ? open(event) : rail.add(actionButton)}>
  <span class="grid size-7 place-items-center" class:attention={layout.waiting}>
    {#if layout.overflow}<Ellipsis size={16} aria-hidden="true" />{:else}<Plus size={16} aria-hidden="true" />{/if}
  </span>
</button>
<div class="my-1 h-px w-4 shrink-0 bg-sidebar-border"></div>
{#if menu.state.position}
  <div bind:this={menu.state.element} class="fixed z-[100] max-h-[calc(100vh-1rem)] w-80 max-w-[calc(100vw-1rem)] overflow-y-auto rounded-md border border-border bg-popover p-1 text-popover-foreground shadow-md"
    style:left={`${menu.state.position.left}px`} style:top={`${menu.state.position.top}px`}
    role="menu" tabindex="-1" aria-label={target?.path ?? "Open projects"} onkeydown={menu.keydown}>
    {#each commands as command}
      <button class="block min-h-7 w-full rounded-sm px-2 py-1 text-left text-xs break-all hover:bg-panel-hover focus-visible:bg-panel-hover focus-visible:outline-2 focus-visible:outline-ring disabled:opacity-40"
        type="button" role="menuitem" tabindex="-1" disabled={command.disabled}
        onclick={() => { menu.close(true); command.run(); }}>{command.label}</button>
    {/each}
  </div>
{/if}

<style>
  .project-button { display: grid; place-items: center; width: 100%; flex: 0 0 36px; }
  .project-button:hover { background-color: var(--chrome-hover); color: var(--foreground); }
  /* The selection bar is anchored to the icon itself, so both share one vertical center. */
  .project-icon { position: relative; display: grid; }
  .project-button[aria-pressed="true"] .project-icon::before {
    content: ""; position: absolute; top: 3px; bottom: 3px; left: -5px; width: 2px; border-radius: 1px; background: var(--primary);
  }
  /* A pending question or unread finished work blinks instead of carrying a badge. */
  .attention { animation: project-attention 1.1s ease-in-out infinite; }
  @keyframes project-attention {
    0%, 100% { opacity: 1; transform: scale(1); }
    50% { opacity: 0.25; transform: scale(0.82); }
  }
  @media (prefers-reduced-motion: reduce) {
    .attention { animation: none; outline: 2px solid var(--primary); outline-offset: 1px; border-radius: 6px; }
  }
  .project-button:focus-visible { outline: 2px solid var(--ring); outline-offset: -2px; }
</style>
