<script lang="ts">
  import { compactEmptyStateClass } from "../lib/status-text";
  /*
   * Shared Pix dropdown (wiki/desktop/design.md §11): styled trigger + popup listbox with
   * keyboard navigation, dismissal, focus restoration and viewport-aware
   * positioning. Use it for every Desktop field/filter/toolbar choice instead
   * of a native select element.
   */
  import Check from "@lucide/svelte/icons/check";
  import ChevronDown from "@lucide/svelte/icons/chevron-down";
  import Search from "@lucide/svelte/icons/search";
  import { tick, type Snippet } from "svelte";

  export type TaskFieldOption = { value: string; label: string; description?: string };
  export type PixSelectSize = "xs" | "sm" | "md";
  export type PixSelectVariant = "field" | "ghost";

  let {
    value,
    options,
    onChange,
    ariaLabel,
    disabled = false,
    searchable = false,
    compact = false,
    size,
    variant = "field",
    mono = false,
    placeholder,
    searchPlaceholder = "Search tasks…",
    emptyLabel = "No matching tasks",
    popupMinWidth = 0,
    triggerClass = "",
    nativeTooltips = true,
    leading,
  }: {
    value: string;
    options: readonly TaskFieldOption[];
    /** Controlled value: the parent decides whether to apply the change. */
    onChange: (value: string) => unknown;
    ariaLabel: string;
    disabled?: boolean;
    searchable?: boolean;
    /** Legacy alias for size="sm". */
    compact?: boolean;
    size?: PixSelectSize;
    variant?: PixSelectVariant;
    mono?: boolean;
    /** Trigger label when value matches no option (e.g. detached HEAD). */
    placeholder?: string;
    searchPlaceholder?: string;
    emptyLabel?: string;
    popupMinWidth?: number;
    triggerClass?: string;
    nativeTooltips?: boolean;
    leading?: Snippet;
  } = $props();

  const id = $props.id();
  const optionsId = `${id}-options`;
  let root = $state<HTMLDivElement | null>(null);
  let trigger = $state<HTMLButtonElement | null>(null);
  let search = $state<HTMLInputElement | null>(null);
  let open = $state(false);
  let query = $state("");
  let selectedIndex = $state(0);
  let popupPosition = $state<{ left: number; top?: number; bottom?: number; width: number; maxHeight: number }>({ left: 8, top: 32, width: 200, maxHeight: 240 });
  const resolvedSize = $derived<PixSelectSize>(size ?? (compact ? "sm" : "md"));
  const currentOption = $derived(options.find((option) => option.value === value));
  const triggerLabel = $derived(currentOption?.label ?? placeholder ?? value);
  const filteredOptions = $derived.by(() => {
    const term = query.trim().toLocaleLowerCase();
    return term
      ? options.filter((option) => `${option.label} ${option.value} ${option.description ?? ""}`.toLocaleLowerCase().includes(term))
      : options;
  });

  export function focus(): void {
    trigger?.focus();
  }

  function reposition(): void {
    if (!open || !trigger) return;
    const rect = trigger.getBoundingClientRect();
    if (rect.bottom < 0 || rect.top > window.innerHeight) { close(); return; }
    const below = Math.max(0, window.innerHeight - rect.bottom - 8);
    const above = Math.max(0, rect.top - 8);
    const useAbove = below < 200 && above > below;
    const maxHeight = Math.max(40, Math.min(280, (useAbove ? above : below) - 4));
    const width = Math.max(0, Math.min(Math.max(rect.width, popupMinWidth), window.innerWidth - 16));
    popupPosition = {
      left: Math.max(8, Math.min(rect.left, window.innerWidth - width - 8)),
      // Anchor the near edge, so a list shorter than maxHeight still touches its trigger.
      ...(useAbove ? { bottom: window.innerHeight - rect.top + 4 } : { top: rect.bottom + 4 }),
      width,
      maxHeight,
    };
  }

  function show(): void {
    if (disabled || open) return;
    query = "";
    selectedIndex = Math.max(0, options.findIndex((option) => option.value === value));
    open = true;
    reposition();
    void tick().then(() => {
      if (!open) return;
      if (searchable) search?.focus();
      else focusOption();
    });
  }

  function close(restoreFocus = false): void {
    open = false;
    query = "";
    if (restoreFocus) void tick().then(() => trigger?.focus());
  }

  function choose(option: TaskFieldOption): void {
    close(true);
    if (option.value !== value) onChange(option.value);
  }

  function focusOption(): void {
    const option = root?.querySelector<HTMLButtonElement>(`[data-task-select-option="${selectedIndex}"]`);
    option?.focus();
  }

  function handleKeydown(event: KeyboardEvent): void {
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
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      if (!filteredOptions.length) return;
      event.preventDefault();
      selectedIndex = (selectedIndex + (event.key === "ArrowDown" ? 1 : -1) + filteredOptions.length) % filteredOptions.length;
      if (!searchable) void tick().then(focusOption);
      return;
    }
    if (event.key === "Home" || event.key === "End") {
      if (!filteredOptions.length) return;
      event.preventDefault();
      selectedIndex = event.key === "Home" ? 0 : filteredOptions.length - 1;
      if (!searchable) void tick().then(focusOption);
      return;
    }
    if (event.key === "Enter" && (event.target === search || event.target instanceof HTMLButtonElement)) {
      event.preventDefault();
      const option = filteredOptions[selectedIndex];
      if (option) choose(option);
    }
  }

  function handleOutsidePointerDown(event: PointerEvent): void {
    if (!open || !root || !(event.target instanceof Node) || root.contains(event.target)) return;
    close();
  }

  function handleFocusOut(): void {
    if (!open) return;
    queueMicrotask(() => {
      if (open && root && !root.contains(document.activeElement)) close();
    });
  }

  function handlePopupPointerDown(event: PointerEvent): void {
    // In WebKit an unfocused button press can blur search to document.body
    // before click. Keep the option focused so focusout cannot close early.
    const button = event.target instanceof Element
      ? event.target.closest<HTMLButtonElement>("[data-task-select-option]") : null;
    if (button) button.focus({ preventScroll: true });
  }

  $effect(() => {
    if (!open) return;
    window.addEventListener("scroll", reposition, true);
    window.addEventListener("resize", reposition);
    return () => {
      window.removeEventListener("scroll", reposition, true);
      window.removeEventListener("resize", reposition);
    };
  });
</script>

<svelte:window onpointerdown={handleOutsidePointerDown} />

<div bind:this={root} class="relative min-w-0" onfocusout={handleFocusOut}>
  <button
    bind:this={trigger}
    type="button"
    class={[
      "flex w-full min-w-0 items-center justify-between gap-1.5 text-left text-xs transition-colors focus-visible:outline-2 focus-visible:outline-ring disabled:cursor-default disabled:opacity-45",
      variant === "field"
        ? "rounded-md border border-input bg-background text-foreground hover:border-ring/55 hover:bg-panel-hover"
        : "rounded-sm border-0 bg-transparent text-primary enabled:hover:bg-chrome-hover enabled:hover:text-foreground",
      resolvedSize === "xs" ? "h-6 px-1.5" : resolvedSize === "sm" ? "h-7 px-2" : "h-9 px-2.5",
      mono && "font-mono",
      open && variant === "field" && "border-ring/55",
      triggerClass,
    ]}
    aria-label={ariaLabel}
    aria-haspopup="listbox"
    aria-expanded={open}
    aria-controls={open ? optionsId : undefined}
    title={nativeTooltips ? triggerLabel : undefined}
    disabled={disabled}
    onmousedown={(event) => {
      // WebKit does not focus a clicked button: the press would blur the popup's
      // search to document.body, focusout would close it, and click would reopen.
      if (open) event.preventDefault();
      else trigger?.focus({ preventScroll: true });
    }}
    onclick={() => open ? close() : show()}
    onkeydown={(event) => {
      if (event.key === "ArrowDown" || event.key === "Enter" || event.key === " ") {
        event.preventDefault();
        show();
      }
    }}
  >
    {#if leading}{@render leading()}{/if}
    <span class={["min-w-0 flex-1 truncate", !currentOption && placeholder && "text-muted-foreground"]}>{triggerLabel}</span>
    <ChevronDown class={["h-3.5 w-3.5 shrink-0 text-muted-foreground transition-transform motion-reduce:transition-none", open ? "rotate-180" : "rotate-0"]} aria-hidden="true" />
  </button>

  {#if open}
    <dialog
      open
      class="fixed z-[70] m-0 max-w-none overflow-hidden rounded-md border border-border bg-popover p-0 text-popover-foreground shadow-md"
      style:left={`${popupPosition.left}px`}
      style:top={popupPosition.top === undefined ? "auto" : `${popupPosition.top}px`}
      style:bottom={popupPosition.bottom === undefined ? "auto" : `${popupPosition.bottom}px`}
      style:width={`${popupPosition.width}px`}
      style:max-height={`${popupPosition.maxHeight}px`}
      aria-label={ariaLabel}
      onkeydown={handleKeydown}
      onpointerdown={handlePopupPointerDown}
    >
      {#if searchable}
        <div class="relative border-b border-border p-1.5">
          <Search class="pointer-events-none absolute top-1/2 left-3 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" aria-hidden="true" />
          <input
            bind:this={search}
            type="search"
            role="combobox"
            aria-label={`Search ${ariaLabel.toLowerCase()}`}
            aria-autocomplete="list"
            aria-expanded="true"
            aria-controls={optionsId}
            aria-activedescendant={filteredOptions[selectedIndex] ? `${optionsId}-${selectedIndex}` : undefined}
            class="h-7 w-full rounded-md border border-input bg-background pr-2 pl-7 text-xs text-foreground outline-none"
            placeholder={searchPlaceholder}
            bind:value={query}
            oninput={() => selectedIndex = 0}
            autocomplete="off"
            spellcheck="false"
          />
        </div>
      {/if}
      <div id={optionsId} class="overflow-y-auto p-1" style:max-height={`${popupPosition.maxHeight - (searchable ? 44 : 0)}px`} role="listbox" aria-label={ariaLabel}>
        {#each filteredOptions as option, index (option.value)}
          <button
            data-task-select-option={index}
            class={[
              "flex min-h-7 w-full min-w-0 items-center gap-2 rounded-sm px-2 py-1 text-left text-xs hover:bg-panel-hover focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring",
              index === selectedIndex ? "bg-panel-selected" : "",
              mono && "font-mono",
            ]}
            type="button"
            role="option"
            id={`${optionsId}-${index}`}
            tabindex={searchable ? -1 : index === selectedIndex ? 0 : -1}
            aria-selected={option.value === value}
            onmouseenter={() => selectedIndex = index}
            onclick={() => choose(option)}
          >
            {#if option.value === value}<Check class="h-3.5 w-3.5 shrink-0 text-primary" aria-hidden="true" />{:else}<span class="w-3.5 shrink-0" aria-hidden="true"></span>{/if}
            <span class="min-w-0 flex-1 truncate" title={nativeTooltips ? option.label : undefined}>{option.label}</span>
          </button>
        {:else}
          <p class={compactEmptyStateClass}>{emptyLabel}</p>
        {/each}
      </div>
    </dialog>
  {/if}
</div>
