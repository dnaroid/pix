<script lang="ts">
  import { compactEmptyStateClass } from "../lib/status-text";
  import ProjectSwitcherContextMenu from "./ProjectSwitcherContextMenu.svelte";
  import Check from "@lucide/svelte/icons/check";
  import ChevronDown from "@lucide/svelte/icons/chevron-down";
  import ExternalLink from "@lucide/svelte/icons/external-link";
  import FolderPlus from "@lucide/svelte/icons/folder-plus";
  import Search from "@lucide/svelte/icons/search";
  import SlidersHorizontal from "@lucide/svelte/icons/sliders-horizontal";
  import { onDestroy, onMount, tick } from "svelte";
  import { searchRecentProjects } from "../lib/project-switcher-search";
  import {
    isTypeaheadKey,
    menuFocusIndex,
    menuTypeaheadFocusIndex,
    type MenuNavigationItem,
  } from "../lib/keyboard-navigation";
  import { projectSwitcherMinimumWidth } from "../lib/project-switcher-layout";
  import {
    MAX_RECENT_PROJECTS,
    projectAbbreviation,
    projectFolderHue,
    projectName,
    projectParentPath,
  } from "../lib/recent-projects";

  let {
    workspace,
    recentProjects,
    projectColors,
    projectIcons = new Map(),
    currentWindowDisabled,
    onOpen,
    onMinimumWidthChange,
    onSelectProject,
    onOpenProjectInNewWindow,
    onRemoveProject,
    onOpenProjectInFinder,
    onChooseWorkspace,
    onChooseWorkspaceInNewWindow,
    onOpenProjectSettings,
    variant = "sidebar",
    hideTrigger = false,
  }: {
    workspace: string;
    recentProjects: string[];
    projectColors: ReadonlyMap<string, string>;
    /** Project path -> data URL of a custom logo; absent projects use initials. */
    projectIcons?: ReadonlyMap<string, string>;
    currentWindowDisabled: boolean;
    onOpen?: () => void;
    onMinimumWidthChange?: (width: number) => void;
    onSelectProject: (path: string) => void;
    onOpenProjectInNewWindow: (path: string) => void;
    onRemoveProject?: (path: string) => void;
    onOpenProjectInFinder?: (path: string) => void;
    onChooseWorkspace: () => void;
    onChooseWorkspaceInNewWindow: () => void;
    /** Opens the current project's name/color/logo settings. */
    onOpenProjectSettings?: () => void;
    variant?: "sidebar" | "titlebar";
    /** Multi-project windows open the menu only from the project rail. */
    hideTrigger?: boolean;
  } = $props();

  let root = $state<HTMLDivElement | null>(null);
  let trigger = $state<HTMLButtonElement | null>(null);
  let textSlot = $state<HTMLSpanElement | null>(null);
  let chevronSlot = $state<HTMLSpanElement | null>(null);
  let open = $state(false);
  let windowFocused = $state(true);
  let reportedMinimumWidth = 0;
  let menu = $state<HTMLDivElement | null>(null);
  let searchInput = $state<HTMLInputElement | null>(null);
  let searchQuery = $state("");
  let menuAvailableHeight = $state(0);
  const filteredProjects = $derived(searchRecentProjects(recentProjects, searchQuery));
  let menuTypeaheadQuery = "";
  let menuTypeaheadTimer: number | null = null;
  let observedWorkspace: string | undefined;

  onDestroy(() => {
    if (menuTypeaheadTimer !== null) window.clearTimeout(menuTypeaheadTimer);
  });

  $effect(() => {
    if (!menu) return;
    updateMenuHeight();
  });

  function updateMenuHeight(): void {
    if (!menu) return;
    // The menu grows until it touches the status bar (or the window edge when absent).
    const bottom = document.querySelector("[data-status-bar]")?.getBoundingClientRect().top ?? window.innerHeight - 8;
    menuAvailableHeight = Math.max(0, bottom - menu.getBoundingClientRect().top);
  }

  $effect(() => {
    const nextWorkspace = workspace;
    if (observedWorkspace === undefined) {
      observedWorkspace = nextWorkspace;
    } else if (nextWorkspace !== observedWorkspace) {
      observedWorkspace = nextWorkspace;
      open = false;
    }
    const frame = requestAnimationFrame(reportMinimumWidth);
    return () => cancelAnimationFrame(frame);
  });

  onMount(() => {
    windowFocused = document.hasFocus();
    reportMinimumWidth();
    const observer = typeof ResizeObserver === "undefined"
      ? undefined
      : new ResizeObserver(reportMinimumWidth);
    if (trigger) observer?.observe(trigger);
    if (chevronSlot) observer?.observe(chevronSlot);
    void document.fonts?.ready.then(reportMinimumWidth);
    return () => observer?.disconnect();
  });

  function reportMinimumWidth(): void {
    if (!trigger || !textSlot || !chevronSlot) return;
    const style = getComputedStyle(trigger);
    const name = textSlot.querySelector<HTMLElement>("strong");
    const width = projectSwitcherMinimumWidth({
      horizontalPadding: pixelValue(style.paddingLeft) + pixelValue(style.paddingRight),
      gap: pixelValue(style.columnGap || style.gap),
      fixedWidths: [chevronSlot.getBoundingClientRect().width],
      projectNameWidth: name?.scrollWidth ?? 0,
    });
    if (width === reportedMinimumWidth) return;
    reportedMinimumWidth = width;
    onMinimumWidthChange?.(width);
  }

  function pixelValue(value: string): number {
    const parsed = Number.parseFloat(value);
    return Number.isFinite(parsed) ? parsed : 0;
  }

  function toggle(focusSearch = true): void {
    if (!open) {
      searchQuery = "";
      menuTypeaheadQuery = "";
      onOpen?.();
    }
    open = !open;
    if (open && focusSearch) void tick().then(() => {
      if (open) searchInput?.focus();
    });
  }

  let externalTrigger: HTMLElement | undefined;
  let anchor = $state.raw<{ left: number; top: number }>();
  /** Opens from an external control (the project rail); a repeat click closes. */
  export function openFrom(invoker: HTMLElement): void {
    if (open && externalTrigger === invoker) return close(true);
    externalTrigger = invoker;
    const rect = invoker.getBoundingClientRect();
    anchor = hideTrigger ? { left: rect.right + 4, top: rect.top } : undefined;
    if (!open) toggle();
  }

  // The click that opened the menu from an external trigger bubbles to the
  // window afterwards; it must not count as an outside click.
  function outside(target: EventTarget | null): boolean {
    return open && !!root && target instanceof Node && !root.contains(target) && !externalTrigger?.contains(target);
  }

  export function close(restore = false): void {
    open = false;
    if (restore) (externalTrigger?.isConnected ? externalTrigger : trigger)?.focus();
    externalTrigger = undefined;
    anchor = undefined;
  }

  function selectProject(project: string): void {
    close();
    onSelectProject(project);
  }

  function chooseWorkspace(): void {
    close();
    onChooseWorkspace();
  }

  function chooseWorkspaceInNewWindow(): void {
    close();
    onChooseWorkspaceInNewWindow();
  }

  function openProjectSettings(): void {
    close();
    onOpenProjectSettings?.();
  }

  function handleBadgeContextmenu(event: MouseEvent): void {
    if (!onOpenProjectSettings || !workspace) return;
    // The badge has no native context menu; right-click is a settings shortcut.
    event.preventDefault();
    event.stopPropagation();
    openProjectSettings();
  }

  function openProjectInNewWindow(project: string): void {
    close();
    onOpenProjectInNewWindow(project);
  }

  function handleWindowClick(event: MouseEvent): void {
    if (outside(event.target)) close();
  }

  function handleWindowFocusin(event: FocusEvent): void {
    if (outside(event.target)) close();
  }

  function handleWindowKeydown(event: KeyboardEvent): void {
    if (!open || event.key !== "Escape") return;
    event.preventDefault();
    close(true);
  }

  function handleTriggerKeydown(event: KeyboardEvent): void {
    if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
    event.preventDefault();
    if (!open) toggle(false);
    requestAnimationFrame(() => {
      const items = projectMenuNavigationItems();
      const index = menuFocusIndex(items, -1, event.key);
      if (index !== null) projectMenuButtons()[index]?.focus();
    });
  }

  function projectMenuButtons(): HTMLButtonElement[] {
    return [...(menu?.querySelectorAll<HTMLButtonElement>("[data-project-option]") ?? [])];
  }

  function projectMenuNavigationItems(): MenuNavigationItem[] {
    return projectMenuButtons().map((button) => ({
      label: button.getAttribute("aria-label") ?? button.textContent ?? "",
      disabled: button.disabled,
    }));
  }

  function handleMenuKeydown(event: KeyboardEvent): void {
    const buttons = projectMenuButtons();
    const target = event.target instanceof Element
      ? event.target.closest<HTMLButtonElement>("[data-project-option]")
      : null;
    const currentIndex = target ? buttons.indexOf(target) : -1;
    const items = projectMenuNavigationItems();

    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      close(true);
      return;
    }
    if (event.key === "Tab") {
      close();
      return;
    }
    if (event.target === searchInput) {
      if (event.isComposing) return;
      if (event.key === "Enter") {
        event.preventDefault();
        if (filteredProjects.length && !currentWindowDisabled) selectProject(filteredProjects[0]!);
        return;
      }
      // Preserve native editing, including Home/End and printable characters.
      if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
    }
    const nextIndex = menuFocusIndex(items, currentIndex, event.key);
    if (nextIndex !== null) {
      event.preventDefault();
      buttons[nextIndex]?.focus();
      return;
    }
    if (!isTypeaheadKey(event)) return;
    event.preventDefault();
    const key = event.key.toLocaleLowerCase();
    let query = menuTypeaheadQuery.length === 1 && menuTypeaheadQuery === key
      ? key
      : `${menuTypeaheadQuery}${key}`;
    let typeaheadIndex = menuTypeaheadFocusIndex(items, currentIndex, query);
    if (typeaheadIndex === null && query.length > 1) {
      query = key;
      typeaheadIndex = menuTypeaheadFocusIndex(items, currentIndex, query);
    }
    menuTypeaheadQuery = query;
    if (menuTypeaheadTimer !== null) window.clearTimeout(menuTypeaheadTimer);
    menuTypeaheadTimer = window.setTimeout(() => {
      menuTypeaheadQuery = "";
      menuTypeaheadTimer = null;
    }, 700);
    if (typeaheadIndex !== null) buttons[typeaheadIndex]?.focus();
  }
</script>

<svelte:window
  onclick={handleWindowClick}
  onfocusin={handleWindowFocusin}
  onkeydown={handleWindowKeydown}
  onfocus={() => windowFocused = true}
  onblur={() => windowFocused = false}
  onresize={updateMenuHeight}
/>

<div
  class={variant === "titlebar"
    ? ["relative flex h-full shrink-0 items-center", !hideTrigger && "pr-1.5"]
    : "border-b border-sidebar-border bg-chrome/70"}
  bind:this={root}
>
  {#if variant === "titlebar"}
    {#if !hideTrigger}
    <button
      bind:this={trigger}
      class="project-titlebar-badge grid h-6 w-6 select-none place-items-center rounded-sm border border-border font-mono text-xs font-semibold hover:brightness-110 focus-visible:outline-2 focus-visible:outline-ring"
      style:--project-titlebar-hue={projectFolderHue(workspace)}
      style:--project-titlebar-color={projectColors.get(workspace)}
      type="button"
      title={projectName(workspace)}
      aria-label={`Change project, current project: ${projectName(workspace)}`}
      aria-haspopup="menu"
      aria-expanded={open}
      data-project-badge
      data-project-logo={projectIcons.has(workspace) || undefined}
      data-window-inactive={!windowFocused}
      onclick={() => toggle()}
      oncontextmenu={handleBadgeContextmenu}
      onkeydown={handleTriggerKeydown}
    >{#if projectIcons.get(workspace)}<img class="h-full w-full rounded-[inherit] object-cover" src={projectIcons.get(workspace)} alt="" draggable="false" />{:else}{projectAbbreviation(workspace)}{/if}</button>
    {/if}
  {:else}
    <button
      bind:this={trigger}
      class="group flex h-10 w-full min-w-0 items-center gap-2 px-2.5 text-left hover:bg-chrome-hover focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring"
      type="button"
      title={workspace || "Choose project"}
      aria-label={workspace ? `Change project, current project: ${projectName(workspace)}` : "Choose project"}
      aria-haspopup="menu"
      aria-expanded={open}
      onclick={() => toggle()}
      onkeydown={handleTriggerKeydown}
    >
      <span bind:this={textSlot} class="min-w-0 flex-1">
        <strong class="block truncate text-xs font-medium text-foreground">
          {workspace ? projectName(workspace) : "Open project"}
        </strong>
        {#if workspace}
          <small class="block truncate font-mono text-xs leading-4 text-muted-foreground">{projectParentPath(workspace)}</small>
        {/if}
      </span>
      <span bind:this={chevronSlot} class="grid h-7 w-7 shrink-0 place-items-center rounded-md border border-sidebar-border bg-background/55 text-muted-foreground transition-colors group-hover:border-border group-hover:text-foreground" aria-hidden="true">
        <ChevronDown class={["h-4 w-4 transition-transform", open && "rotate-180"]} />
      </span>
    </button>
  {/if}

  {#if open}
    <div
      bind:this={menu}
      class={[
        "grid grid-rows-[auto_minmax(0,1fr)_auto] overflow-y-auto bg-sidebar",
        variant === "titlebar"
          ? [anchor ? "fixed z-[100]" : "absolute left-0 top-full z-50 mt-1", "w-80 max-w-[calc(100vw-16px)] overflow-hidden rounded-md border border-sidebar-border shadow-xl"]
          : "border-t border-sidebar-border",
      ]}
      style:left={anchor ? `${anchor.left}px` : undefined}
      style:top={anchor ? `${anchor.top}px` : undefined}
      style:max-height={`${menuAvailableHeight}px`}
      role="menu"
      tabindex="-1"
      aria-label="Select project"
      onkeydown={handleMenuKeydown}
    >
      <div>
        <div class="flex h-7 items-center px-2.5 text-xs font-medium text-muted-foreground">
          <span>Recent projects</span>
          <span class="ml-auto font-mono font-normal tracking-normal opacity-70">{recentProjects.length}/{MAX_RECENT_PROJECTS}</span>
        </div>
        <label class="mx-1.5 mb-1.5 flex h-8 items-center gap-2 rounded-md border border-input bg-background px-2">
          <Search class="h-3.5 w-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
          <input
            bind:this={searchInput}
            bind:value={searchQuery}
            aria-label="Search projects"
            placeholder="Search projects…"
            class="min-w-0 flex-1 bg-transparent text-xs outline-none"
          />
        </label>
      </div>

      <ProjectSwitcherContextMenu onRemove={onRemoveProject} onOpenInFinder={onOpenProjectInFinder}>
      <div class="min-h-0 overflow-y-auto px-1.5 pb-1.5">
        {#each filteredProjects as project (project)}
          {@const selected = project === workspace}
          <div data-project-path={project} class={["group grid h-11 grid-cols-[minmax(0,1fr)_28px] rounded-md", selected && "bg-panel-selected"]}>
            <button
              class="grid min-w-0 grid-cols-[22px_minmax(0,1fr)_14px] items-center gap-1.5 rounded-md px-1.5 py-1.5 text-left hover:bg-accent focus-visible:bg-accent focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring disabled:cursor-not-allowed disabled:hover:bg-transparent"
              data-project-option
              type="button"
              role="menuitem"
              tabindex="-1"
              aria-current={selected ? "true" : undefined}
              onclick={() => selectProject(project)}
              disabled={currentWindowDisabled}
            >
              <span
                class="project-titlebar-badge grid h-5 w-5 place-items-center justify-self-center rounded-sm border border-border font-mono text-xs font-semibold"
                style:--project-titlebar-hue={projectFolderHue(project)}
                style:--project-titlebar-color={projectColors.get(project)}
                data-project-logo={projectIcons.has(project) || undefined}
                aria-hidden="true"
              >{#if projectIcons.get(project)}<img class="h-full w-full rounded-[inherit] object-cover" src={projectIcons.get(project)} alt="" draggable="false" />{:else}{projectAbbreviation(project)}{/if}</span>
              <span class="min-w-0">
                <strong class="block truncate text-xs font-medium">{projectName(project)}</strong>
                <small class="block truncate font-mono text-xs leading-4 text-muted-foreground">{projectParentPath(project)}</small>
              </span>
              {#if selected}<Check class="h-3.5 w-3.5 text-primary" aria-hidden="true" />{/if}
            </button>
            <button
              class="m-0.5 grid place-items-center rounded-md text-muted-foreground opacity-70 hover:bg-accent hover:text-foreground group-hover:opacity-100 focus-visible:opacity-100 focus-visible:outline-2 focus-visible:outline-ring"
              data-project-option
              type="button"
              role="menuitem"
              tabindex="-1"
              title={`Open ${projectName(project)} in a new window`}
              aria-label={`Open ${projectName(project)} in a new window`}
              onclick={() => openProjectInNewWindow(project)}
            ><ExternalLink class="h-3.5 w-3.5" aria-hidden="true" /></button>
          </div>
        {:else}
          <p class={compactEmptyStateClass}>{searchQuery.trim() ? "No matching projects" : "No recent projects"}</p>
        {/each}
      </div>

      </ProjectSwitcherContextMenu>
      <div class="border-t border-sidebar-border p-1.5">
        <button
          class="flex h-8 w-full items-center gap-2 rounded-md px-2 text-left text-xs hover:bg-accent focus-visible:outline-2 focus-visible:outline-ring disabled:cursor-not-allowed disabled:hover:bg-transparent"
          data-project-option
          type="button"
          role="menuitem"
          tabindex="-1"
          onclick={chooseWorkspace}
          disabled={currentWindowDisabled}
        ><FolderPlus class="h-3.5 w-3.5 shrink-0 text-primary" aria-hidden="true" /><span class="truncate">Open folder…</span></button>
        <button
          class="flex h-8 w-full items-center gap-2 rounded-md px-2 text-left text-xs hover:bg-accent focus-visible:outline-2 focus-visible:outline-ring"
          data-project-option
          type="button"
          role="menuitem"
          tabindex="-1"
          onclick={chooseWorkspaceInNewWindow}
        ><ExternalLink class="h-3.5 w-3.5 shrink-0 text-primary" aria-hidden="true" /><span class="truncate">Open folder in new window…</span></button>
        {#if onOpenProjectSettings && workspace}
          <button
            class="flex h-8 w-full items-center gap-2 rounded-md px-2 text-left text-xs hover:bg-accent focus-visible:outline-2 focus-visible:outline-ring"
            data-project-option
            type="button"
            role="menuitem"
            tabindex="-1"
            onclick={openProjectSettings}
          ><SlidersHorizontal class="h-3.5 w-3.5 shrink-0 text-primary" aria-hidden="true" /><span class="truncate">Project settings…</span></button>
        {/if}
      </div>
    </div>
  {/if}
</div>

<style>
  .project-titlebar-badge {
    --project-titlebar-identity: var(--project-titlebar-color, oklch(0.62 0.15 var(--project-titlebar-hue)));
    background-color: var(--project-titlebar-identity);
    color: var(--primary-foreground);
  }

  .project-titlebar-badge[data-window-inactive="true"] {
    background-color: transparent;
    border-color: var(--project-titlebar-identity);
    color: var(--project-titlebar-identity);
  }

  /* A logo carries its own identity: no identity-colored frame in any state. */
  .project-titlebar-badge[data-project-logo],
  .project-titlebar-badge[data-project-logo][data-window-inactive="true"] {
    overflow: hidden;
    border-color: transparent;
    border-width: 0;
    background-color: transparent;
  }

  .project-titlebar-badge[data-project-logo][data-window-inactive="true"] img {
    /* Grayscale alone lifts luminance on dark chrome; dim it like inactive text. */
    filter: grayscale(1) brightness(0.55);
  }

  @media (prefers-color-scheme: dark) {
    .project-titlebar-badge {
      --project-titlebar-identity: var(--project-titlebar-color, oklch(0.74 0.13 var(--project-titlebar-hue)));
    }
  }
</style>
