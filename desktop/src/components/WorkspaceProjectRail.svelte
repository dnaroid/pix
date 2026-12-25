<script lang="ts">
  import { onDestroy } from "svelte";
  import Plus from "@lucide/svelte/icons/plus";
  import Ellipsis from "@lucide/svelte/icons/ellipsis";
  import LoaderCircle from "@lucide/svelte/icons/loader-circle";
  import { projectAbbreviation, projectFolderHue } from "../lib/recent-projects";
  import { navigateToolbar, projectRailLayout, projectSignals, type ProjectRail, type ProjectSummary } from "../app/project-rail";
  import { createSidebarMenuController } from "./sidebar-indicator-menu-controller.svelte";

  let { rail, width }: { rail: ProjectRail; width: number } = $props();
  const items = $derived(rail.items);
  const layout = $derived(projectRailLayout(items, width));
  let toolbar: HTMLElement;
  let focused = $state("");
  const entry = $derived(focused === "add" || layout.visible.some(item => String(item.owner.id) === focused)
    ? focused : String(layout.visible.find(item => item.selected)?.owner.id ?? layout.visible[0]?.owner.id ?? "add"));

  function onNavigate(event: KeyboardEvent) {
    navigateToolbar(Array.from(toolbar.querySelectorAll<HTMLButtonElement>("[data-project-item]")), event, "horizontal");
  }
  const action = $derived(layout.overflow ? "All open projects and Add project" + (layout.attention ? ", hidden project needs attention" : "") + (layout.running ? ", hidden project is working" : "") : "Add project");
  let target = $state.raw<ProjectSummary["owner"]>();
  let actionButton: HTMLButtonElement;
  let dragging: ProjectSummary["owner"] | undefined;
  type Command = { label: string; disabled?: boolean; run: (event: MouseEvent) => void };
  const commands = $derived.by<Command[]>(() => {
    if (!target) return [
      { label: "Add project…", run: (event) => {
        // The menu item is outside the switcher's anchor, so its opening click would dismiss it.
        event.stopPropagation();
        rail.add(actionButton);
      } },
      ...items.map(item => ({ label: projectSignals(item).label, run: () => rail.select(item.owner, projectSignals(item).session, true) })),
    ];
    const index = items.findIndex(item => item.owner === target);
    const item = items[index];
    if (!item) return [];
    const { owner, question } = item;
    return [
      { label: "Show pending question", disabled: !item.waiting, run: () => rail.select(owner, question) },
      { label: "Icon and color…", run: () => rail.customize(owner) },
      { label: "Move left", disabled: !index, run: () => rail.move(owner, index - 1) },
      { label: "Move right", disabled: index === items.length - 1, run: () => rail.move(owner, index + 1) },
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

{#snippet working()}
  <span class="working" aria-hidden="true"><LoaderCircle class="size-3 animate-spin text-tool-info motion-reduce:animate-none" strokeWidth={3} /></span>
{/snippet}

<div bind:this={toolbar} class="flex shrink-0 items-center border-r border-border" role="toolbar" aria-label="Projects" aria-orientation="horizontal">
{#each layout.visible as item (item.owner)}
  {@const { owner, selected } = item}
  {@const signal = projectSignals(item)}
  <button type="button" class="project-button" data-attention={signal.attention}
    data-project-item tabindex={entry === String(owner.id) ? 0 : -1} aria-pressed={selected} title={signal.label} aria-label={signal.label}
    aria-haspopup="menu" onclick={event => rail.select(owner, signal.session, event.detail === 0)} onkeydown={event => keydown(event, item)}
    onfocus={() => focused = String(owner.id)} oncontextmenu={event => open(event, item)}
    draggable="true"
    ondragstart={event => { dragging = owner; event.dataTransfer?.setData("application/x-pix-project", String(owner.id)); }}
    ondragover={event => { if (dragging) event.preventDefault(); }}
    ondrop={event => drop(event, items.findIndex(i => i.owner === owner))} ondragend={() => dragging = undefined}>
    <span class="project-icon">
      <span class="project-image grid size-7 place-items-center overflow-hidden rounded-md font-mono text-[13px] font-semibold text-primary-foreground"
        style:background-color={item.icon ? "transparent" : item.color ?? `oklch(0.62 0.15 ${projectFolderHue(owner.path)})`}>
        {#if item.icon}<img class="size-full object-cover" src={item.icon} alt="" draggable="false" />
        {:else}{projectAbbreviation(owner.path)}{/if}
      </span>
      {#if item.running}{@render working()}{/if}
    </span>
  </button>
{/each}
<button bind:this={actionButton} class="project-button text-muted-foreground" type="button" data-attention={layout.attention} data-project-item tabindex={entry === "add" ? 0 : -1}
  aria-label={action} title={action} aria-haspopup={items.length ? "menu" : undefined}
  aria-expanded={layout.overflow ? !!menu.state.tab && !target : undefined}
  onfocus={() => focused = "add"} onkeydown={onNavigate} onclick={event => layout.overflow ? open(event) : rail.add(actionButton)}>
  <span class="project-icon size-7 place-items-center">
    {#if layout.overflow}<Ellipsis size={16} aria-hidden="true" />{:else}<Plus size={16} aria-hidden="true" />{/if}
    {#if layout.running}{@render working()}{/if}
  </span>
</button>
</div>
{#if menu.state.position}
  <div bind:this={menu.state.element} class="fixed z-[100] max-h-[calc(100vh-1rem)] w-80 max-w-[calc(100vw-1rem)] overflow-y-auto rounded-md border border-border bg-popover p-1 text-popover-foreground shadow-md"
    style:left={`${menu.state.position.left}px`} style:top={`${menu.state.position.top}px`}
    role="menu" tabindex="-1" aria-label={target?.path ?? "Open projects"} onkeydown={menu.keydown}>
    {#each commands as command}
      <button class="block min-h-7 w-full rounded-sm px-2 py-1 text-left text-xs break-all hover:bg-panel-hover focus-visible:bg-panel-hover focus-visible:outline-2 focus-visible:outline-ring disabled:opacity-40"
        type="button" role="menuitem" tabindex="-1" disabled={command.disabled}
        onclick={event => { menu.close(true); command.run(event); }}>{command.label}</button>
    {/each}
  </div>
{/if}

<style>
  .project-button {
    position: relative; isolation: isolate; display: grid; place-items: center; width: 36px; height: 100%; flex: none;
  }
  .project-button[aria-pressed="true"] { box-shadow: inset 0 2px var(--primary); background-color: var(--background); }
  .project-button:hover { background-color: var(--chrome-hover); color: var(--foreground); }
  .project-icon { position: relative; display: grid; }
  .working {
    position: absolute; right: -4px; bottom: -4px; display: grid; place-items: center; width: 14px; height: 14px;
    border-radius: 50%; background: var(--background);
  }
  /* Attention flashes the whole row and rings the icon: warning for a question, success for unread finished work. */
  .project-button[data-attention] { --attention: var(--tool-warning); }
  .project-button[data-attention="finished"] { --attention: var(--tool-success); }
  .project-button[data-attention]::before {
    content: ""; position: absolute; inset: 0; z-index: -1; background: var(--attention); opacity: 0.4;
    animation: attention-flash 1.1s ease-in-out infinite;
  }
  .project-button[data-attention] .project-image { outline: 2px solid var(--attention); }
  .project-button[data-attention] .project-icon { animation: attention-scale 1.1s ease-in-out infinite; }
  @keyframes attention-flash { 0%, 100% { opacity: 0.1; } 50% { opacity: 0.7; } }
  @keyframes attention-scale { 0%, 100% { transform: scale(1); } 50% { transform: scale(0.86); } }
  @media (prefers-reduced-motion: reduce) {
    .project-button[data-attention]::before, .project-button[data-attention] .project-icon { animation: none; }
  }
  .project-button:focus-visible { outline: 2px solid var(--ring); outline-offset: -2px; }
</style>
