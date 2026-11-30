<script lang="ts">
  import { dialogCancelButtonClass, dialogPrimaryButtonClass, modalBackdropClass } from "../lib/dialog";
  import { iconButtonClass } from "../lib/icon-button";
  import RotateCw from "@lucide/svelte/icons/rotate-cw";
  import X from "@lucide/svelte/icons/x";
  import ImageIcon from "@lucide/svelte/icons/image";
  import Clipboard from "@lucide/svelte/icons/clipboard";
  import Crop from "@lucide/svelte/icons/crop";
  import Sparkles from "@lucide/svelte/icons/sparkles";
  import Pipette from "@lucide/svelte/icons/pipette";
  import { vividColorFromImageUrl } from "../lib/project-logo-color";
  import ProjectAgentToolFields from "./ProjectAgentToolFields.svelte";
  import { readWorkspaceConfig } from "../app/workspace-config-persistence";
  import { agentToolNames, readAgentTools, type AgentToolSelection } from "../lib/project-agent-tools";
  import { onMount, onDestroy, untrack } from "svelte";
  import { activateModalDialog } from "../lib/modal-dialog";
  import { createDiagnosticLogger } from "../lib/diagnostic-logging";
  import { normalizeProjectColor } from "../lib/project-colors";
  import { projectAbbreviation, projectFolderHue, projectName } from "../lib/recent-projects";
  import {
    projectIconDataUrl,
    type ProjectIconChange,
    type ProjectIconImage,
    type ProjectSettingsDraft,
  } from "../lib/project-icon";
  import { decodePastedProjectIcon, decodeProjectIcon, readClipboardProjectIcon, type ProjectIconCropSource } from "../lib/project-icon-crop";
  import ProjectFolderIcon from "./ProjectFolderIcon.svelte";
  import ProjectIconCropDialog from "./ProjectIconCropDialog.svelte";

  let {
    workspace,
    color,
    icon,
    saving,
    error,
    onSave,
    onPickIcon,
    onGenerateIcon,
    onClose,
  }: {
    workspace: string;
    color?: string;
    /** Data URL of the stored project logo, if any. */
    icon?: string;
    saving: boolean;
    error: string | null;
    onSave: (draft: ProjectSettingsDraft) => void;
    onPickIcon: () => Promise<ProjectIconImage | undefined>;
    onGenerateIcon: (prompt?: string) => Promise<ProjectIconImage>;
    onClose: () => void;
  } = $props();

  let dialogElement: HTMLDialogElement | undefined;
  let closeButton: HTMLButtonElement | undefined;
  let custom = $state(untrack(() => color !== undefined));
  let draftColor = $state(untrack(() => color ?? "#7aa2f7"));

  let iconMode = $state<"initials" | "image">(untrack(() => icon ? "image" : "initials"));
  let draftIcon = $state<ProjectIconImage | undefined>(undefined);
  type IconRequest = "pick" | "generate" | "paste" | "crop";
  let iconBusy = $state<IconRequest | null>(null);
  let crop = $state.raw<{ source: ProjectIconCropSource; original?: ProjectIconImage; invoker?: HTMLElement }>();
  let iconError = $state<string | null>(null);
  let iconPrompt = $state("");
  const diagnostics = createDiagnosticLogger(() => ({ workspace }));
  const MAX_ICON_PROMPT_CHARS = 1000;
  const imageActionClass = "flex h-7 items-center gap-1.5 rounded-md border border-border bg-background px-2 text-xs hover:bg-accent disabled:cursor-not-allowed disabled:opacity-60";
  let originalTools = $state<AgentToolSelection>();
  let agentTools = $state<AgentToolSelection>({});
  let toolsError = $state("");
  onMount(() => {
    void readWorkspaceConfig(workspace).then(doc => {
      if (destroyed) return;
      originalTools = readAgentTools(doc?.content);
      agentTools = { ...originalTools };
    }).catch(cause => {
      if (destroyed) return;
      diagnostics.warn("project-tools:load", cause);
      toolsError = "Could not load project tool settings.";
    });
  });
  let destroyed = false;
  onDestroy(() => { destroyed = true; crop?.source.dispose?.(); });

  const iconPreview = $derived(draftIcon ? projectIconDataUrl(draftIcon) : icon);
  const normalizedColor = $derived(normalizeProjectColor(draftColor));
  const previewColor = $derived(custom ? normalizedColor : undefined);
  const saveDisabled = $derived(
    saving || iconBusy !== null || !!crop || (custom && !normalizedColor) || (iconMode === "image" && !iconPreview),
  );

  function setDraftIcon(image: ProjectIconImage): void {
    draftIcon = image;
    iconMode = "image";
  }

  function closeCrop(): void {
    crop?.source.dispose?.();
    crop = undefined;
  }

  function applyCrop(image: ProjectIconImage): void {
    setDraftIcon(image);
    closeCrop();
  }

  function reportCropError(error: unknown): void {
    diagnostics.warn("project-icon:crop-failed", error);
  }

  async function requestIcon(kind: IconRequest, invoker?: HTMLElement, pastedFile?: File): Promise<void> {
    if (iconBusy || saving || crop) return;
    iconBusy = kind;
    iconError = null;
    try {
      if (kind === "generate") {
        const image = await onGenerateIcon(iconPrompt.trim() || undefined);
        if (!destroyed) setDraftIcon(image);
        return;
      }
      let original: ProjectIconImage | undefined;
      let source: ProjectIconCropSource;
      if (kind === "pick") {
        original = await onPickIcon();
        if (!original || destroyed) return;
        source = await decodeProjectIcon(original);
      } else if (kind === "crop") {
        if (!iconPreview) return;
        source = await decodeProjectIcon(iconPreview);
      } else {
        source = pastedFile
          ? await decodePastedProjectIcon(pastedFile)
          : await readClipboardProjectIcon((failure) => diagnostics.warn("project-icon:clipboard-release-failed", failure));
      }
      if (destroyed) source.dispose?.();
      else crop = { source, original, invoker };
    } catch (failure) {
      if (destroyed) return;
      diagnostics.warn(`project-icon:${kind}-failed`, failure);
      iconError = failure instanceof Error ? failure.message : String(failure);
    } finally {
      if (!destroyed) iconBusy = null;
    }
  }

  function handlePaste(event: ClipboardEvent): void {
    const image = Array.from(event.clipboardData?.files ?? []).find((file) => file.type.startsWith("image/"));
    if (!image || iconBusy || saving || crop || event.defaultPrevented) return;
    event.preventDefault();
    event.stopPropagation();
    const invoker = document.activeElement instanceof HTMLElement ? document.activeElement : undefined;
    void requestIcon("paste", invoker, image);
  }

  function iconChange(): ProjectIconChange {
    if (iconMode === "initials") return icon ? { kind: "none" } : { kind: "keep" };
    return draftIcon ? { kind: "image", image: draftIcon } : { kind: "keep" };
  }

  $effect(() => {
    const dialog = dialogElement;
    if (!dialog) return;
    return activateModalDialog(dialog, () => closeButton);
  });

  function pickerColor(value: string): string {
    const normalized = normalizeProjectColor(value);
    if (!normalized) return "#7aa2f7";
    if (normalized.length === 4 || normalized.length === 5) {
      return `#${normalized[1]}${normalized[1]}${normalized[2]}${normalized[2]}${normalized[3]}${normalized[3]}`;
    }
    return normalized.slice(0, 7);
  }

  let logoColorBusy = $state(false);
  let logoColorError = $state<string | null>(null);

  async function colorFromLogo(): Promise<void> {
    const source = iconPreview;
    if (!source || logoColorBusy) return;
    logoColorBusy = true;
    logoColorError = null;
    try {
      const color = await vividColorFromImageUrl(source);
      if (destroyed || source !== iconPreview) return;
      if (color) draftColor = color;
      else logoColorError = "The logo has no usable color.";
    } catch {
      if (!destroyed) logoColorError = "Could not read colors from the logo.";
    } finally {
      if (!destroyed) logoColorBusy = false;
    }
  }

  function chooseCustom(): void {
    custom = true;
    if (!normalizedColor) draftColor = "#7aa2f7";
  }

  function submit(): void {
    if (saveDisabled) return;
    onSave({ agentTools: Object.fromEntries(agentToolNames.filter(name => agentTools[name] !== originalTools?.[name]).map(name => [name, agentTools[name]])), color: custom ? normalizedColor : undefined, icon: iconChange() });
  }

  function handleSubmit(event: SubmitEvent): void {
    event.preventDefault();
    submit();
  }
</script>

<dialog
  bind:this={dialogElement}
  class={modalBackdropClass}
  aria-label="Project settings"
  oncancel={(event) => { event.preventDefault(); if (!saving) onClose(); }}
  onclick={(event) => { if (!saving && event.target === event.currentTarget) onClose(); }}
  onpaste={handlePaste}
>
  <form class="flex max-h-[calc(100vh-48px)] w-[430px] max-w-[calc(100vw-48px)] flex-col overflow-hidden rounded-lg border border-border bg-popover text-popover-foreground shadow-md" onsubmit={handleSubmit}>
    <header class="flex h-10 shrink-0 items-center gap-2 border-b border-border bg-chrome px-3">
      <ProjectFolderIcon project={workspace} color={previewColor} class="h-4 w-4 shrink-0" />
      <strong class="min-w-0 flex-1 truncate text-xs font-semibold">Project settings</strong>
      <button
        bind:this={closeButton}
        class={iconButtonClass("md", "chrome")}
        type="button"
        aria-label="Close project settings"
        disabled={saving}
        onclick={onClose}
      ><X class="h-3.5 w-3.5" aria-hidden="true" /></button>
    </header>

    <div class="min-h-0 space-y-4 overflow-y-auto p-4">
      <div class="min-w-0">
        <div class="truncate text-xs font-medium">{projectName(workspace)}</div>
        <div class="mt-0.5 truncate font-mono text-xs text-muted-foreground" title={workspace}>{workspace}</div>
      </div>

      <section class="space-y-2" aria-labelledby="project-logo-heading">
        <div>
          <h2 id="project-logo-heading" class="text-xs font-semibold uppercase tracking-[0.08em] text-muted-foreground">Logo</h2>
          <p class="mt-1 text-xs leading-4 text-muted-foreground">Shown in the titlebar and the recent-project list.</p>
        </div>

        <div class="grid grid-cols-2 gap-2">
          <button
            class={["flex h-10 items-center gap-2 rounded-md border px-2.5 text-left focus-visible:outline-2 focus-visible:outline-ring", iconMode === "initials" ? "border-primary/60 bg-panel-selected" : "border-border bg-background hover:bg-accent"]}
            type="button"
            aria-pressed={iconMode === "initials"}
            onclick={() => iconMode = "initials"}
          >
            <span
              class="project-logo-initials grid h-5 w-5 shrink-0 place-items-center rounded-sm border border-border font-mono text-xs font-semibold"
              style:--project-logo-hue={projectFolderHue(workspace)}
              style:--project-logo-color={previewColor}
              aria-hidden="true"
            >{projectAbbreviation(workspace)}</span>
            <span class="min-w-0"><strong class="block text-xs font-medium">Initials</strong><small class="block truncate text-xs text-muted-foreground">From project name</small></span>
          </button>
          <button
            class={["flex h-10 items-center gap-2 rounded-md border px-2.5 text-left focus-visible:outline-2 focus-visible:outline-ring", iconMode === "image" ? "border-primary/60 bg-panel-selected" : "border-border bg-background hover:bg-accent"]}
            type="button"
            aria-pressed={iconMode === "image"}
            onclick={() => iconMode = "image"}
          >
            {#if iconPreview}
              <img class="h-5 w-5 shrink-0 rounded-sm object-cover" src={iconPreview} alt="" />
            {:else}
              <ImageIcon class="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden="true" />
            {/if}
            <span class="min-w-0"><strong class="block text-xs font-medium">Image</strong><small class="block truncate text-xs text-muted-foreground">File, clipboard, or AI</small></span>
          </button>
        </div>

        {#if iconMode === "image"}
          <div class="flex items-center gap-3 rounded-md border border-border bg-background p-2">
            <div class="grid h-14 w-14 shrink-0 place-items-center overflow-hidden rounded-md border border-border bg-muted/40" data-project-logo-preview>
              {#if iconBusy === "generate"}
                <RotateCw class="h-4 w-4 animate-spin text-muted-foreground" aria-hidden="true" />
              {:else if iconPreview}
                <img class="h-full w-full object-cover" src={iconPreview} alt="Project logo preview" />
              {:else}
                <ImageIcon class="h-5 w-5 text-muted-foreground" aria-hidden="true" />
              {/if}
            </div>
            <div class="flex min-w-0 flex-1 flex-col gap-1.5">
              <button
                class={imageActionClass}
                type="button"
                disabled={iconBusy !== null || saving}
                onclick={(event) => void requestIcon("pick", event.currentTarget)}
              ><ImageIcon class="h-3.5 w-3.5 shrink-0" aria-hidden="true" />Choose file…</button>
              <button
                class={imageActionClass}
                type="button"
                disabled={iconBusy !== null || saving}
                onclick={(event) => void requestIcon("paste", event.currentTarget)}
              ><Clipboard class="h-3.5 w-3.5 shrink-0" aria-hidden="true" />Paste image…</button>
              {#if iconPreview}
                <button
                  class={imageActionClass}
                  type="button"
                  disabled={iconBusy !== null || saving}
                  onclick={(event) => void requestIcon("crop", event.currentTarget)}
                ><Crop class="h-3.5 w-3.5 shrink-0" aria-hidden="true" />Crop image…</button>
              {/if}
              <button
                class={imageActionClass}
                type="button"
                disabled={iconBusy !== null || saving}
                onclick={() => void requestIcon("generate")}
              >
                {#if iconBusy === "generate"}
                  <RotateCw class="h-3.5 w-3.5 shrink-0 animate-spin" aria-hidden="true" />Generating…
                {:else}
                  <Sparkles class="h-3.5 w-3.5 shrink-0" aria-hidden="true" />{draftIcon || icon ? "Generate another" : "Generate with AI"}
                {/if}
              </button>
            </div>
          </div>
          {#if iconPreview && iconBusy !== "generate"}
            <div class="flex items-center gap-2 text-xs text-muted-foreground">
              <span>Actual size (16 / 24 px)</span>
              <img class="size-4 rounded-sm bg-chrome object-cover" src={iconPreview} alt="" />
              <img class="size-6 rounded-sm bg-chrome object-cover" src={iconPreview} alt="" />
            </div>
          {/if}
          <label class="block">
            <span class="sr-only">Optional logo prompt</span>
            <textarea
              class="block min-h-14 w-full resize-none rounded-md border border-input bg-background px-2 py-1.5 text-xs leading-4 text-foreground outline-none placeholder:text-muted-foreground focus-visible:ring-2 focus-visible:ring-ring/30"
              rows="2"
              maxlength={MAX_ICON_PROMPT_CHARS}
              placeholder="Optional prompt, e.g. “minimal fox head, teal on dark”"
              disabled={iconBusy !== null || saving}
              bind:value={iconPrompt}
              data-project-logo-prompt
            ></textarea>
          </label>
          <p class="text-xs leading-4 text-muted-foreground">AI generation sends the project name, your prompt, and the beginning of its README to OpenRouter. Saved as <span class="font-mono">.pi/project-icon.*</span>.</p>
        {/if}
        {#if iconError}<p class="text-xs leading-4 text-tool-error" role="alert">{iconError}</p>{/if}
      </section>

      <section class="space-y-2" aria-labelledby="project-color-heading">
        <div>
          <h2 id="project-color-heading" class="text-xs font-semibold uppercase tracking-[0.08em] text-muted-foreground">Identity color</h2>
          <p class="mt-1 text-xs leading-4 text-muted-foreground">Used by the titlebar, status-bar project name, and recent-project folders.</p>
        </div>

        <div class="grid grid-cols-2 gap-2">
          <button
            class={["flex h-10 items-center gap-2 rounded-md border px-2.5 text-left focus-visible:outline-2 focus-visible:outline-ring", !custom ? "border-primary/60 bg-panel-selected" : "border-border bg-background hover:bg-accent"]}
            type="button"
            aria-pressed={!custom}
            onclick={() => custom = false}
          >
            <ProjectFolderIcon project={workspace} class="h-4 w-4 shrink-0" />
            <span class="min-w-0"><strong class="block text-xs font-medium">Automatic</strong><small class="block truncate text-xs text-muted-foreground">From project path</small></span>
          </button>
          <button
            class={["flex h-10 items-center gap-2 rounded-md border px-2.5 text-left focus-visible:outline-2 focus-visible:outline-ring", custom ? "border-primary/60 bg-panel-selected" : "border-border bg-background hover:bg-accent"]}
            type="button"
            aria-pressed={custom}
            onclick={chooseCustom}
          >
            <span class="h-4 w-4 shrink-0 rounded-sm border border-border" style:background-color={normalizedColor ?? "#7aa2f7"}></span>
            <span class="min-w-0"><strong class="block text-xs font-medium">Custom</strong><small class="block truncate text-xs text-muted-foreground">Workspace override</small></span>
          </button>
        </div>

        {#if custom}
          <div class="flex items-center gap-2 rounded-md border border-border bg-background p-2">
            <input
              class="h-8 w-10 shrink-0 rounded border border-border bg-transparent p-0.5"
              type="color"
              value={pickerColor(draftColor)}
              aria-label="Choose project color"
              oninput={(event) => draftColor = event.currentTarget.value}
            />
            <label class="min-w-0 flex-1">
              <span class="sr-only">Project color hex value</span>
              <input
                class="h-8 w-full rounded-md border border-input bg-background px-2 font-mono text-xs text-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring/30"
                value={draftColor}
                maxlength="9"
                spellcheck="false"
                autocomplete="off"
                placeholder="#7aa2f7"
                oninput={(event) => draftColor = event.currentTarget.value}
              />
            </label>
            <button
              class="flex h-8 shrink-0 items-center gap-1.5 rounded-md border border-border bg-background px-2 text-xs hover:bg-accent focus-visible:outline-2 focus-visible:outline-ring disabled:cursor-not-allowed disabled:opacity-60"
              type="button"
              title={iconPreview ? "Use the most vivid prominent color of the logo" : "Choose a logo image first"}
              disabled={!iconPreview || logoColorBusy || saving}
              onclick={() => void colorFromLogo()}
              data-project-color-from-logo
            ><Pipette class="h-3.5 w-3.5 shrink-0" aria-hidden="true" />From logo</button>
          </div>
          {#if logoColorError}<p class="text-xs text-tool-error">{logoColorError}</p>{/if}
          {#if !normalizedColor}
            <p class="text-xs text-tool-error">Use #RGB, #RGBA, #RRGGBB, or #RRGGBBAA.</p>
          {/if}
        {/if}
      </section>

      <p class="font-mono text-xs text-muted-foreground">.pi/workspace.jsonc</p>
      <ProjectAgentToolFields bind:value={agentTools} disabled={!originalTools || saving} />
      {#if toolsError}<p class="text-xs text-tool-error">{toolsError}</p>{/if}
      {#if error}<p class="rounded-md border border-tool-error/30 bg-tool-error/5 px-2.5 py-2 text-xs leading-4 text-tool-error">{error}</p>{/if}
    </div>

    <footer class="flex h-12 shrink-0 items-center justify-end gap-2 border-t border-border bg-chrome/60 px-3">
      <button class={dialogCancelButtonClass} type="button" disabled={saving} onclick={onClose}>Cancel</button>
      <button class={dialogPrimaryButtonClass} type="submit" disabled={saveDisabled}>
        {#if saving}<RotateCw class="h-3.5 w-3.5 animate-spin" aria-hidden="true" />{/if}
        {saving ? "Saving…" : "Save"}
      </button>
    </footer>
  </form>
</dialog>

{#if crop}
  {@const { source, original, invoker } = crop}
  <ProjectIconCropDialog
    {source}
    onApply={applyCrop}
    onUseOriginal={original ? () => applyCrop(original) : undefined}
    onClose={closeCrop}
    restoreFocus={() => {
      if (!destroyed) (invoker?.isConnected && invoker !== dialogElement ? invoker : closeButton)?.focus({ preventScroll: true });
    }}
    onError={reportCropError}
  />
{/if}

<style>
  .project-logo-initials {
    background-color: var(--project-logo-color, oklch(0.62 0.15 var(--project-logo-hue)));
    color: var(--primary-foreground);
  }

  @media (prefers-color-scheme: dark) {
    .project-logo-initials {
      background-color: var(--project-logo-color, oklch(0.74 0.13 var(--project-logo-hue)));
    }
  }
</style>
