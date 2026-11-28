<script lang="ts">
  import { dialogCancelButtonClass, dialogPrimaryButtonClass, modalBackdropClass } from "../lib/dialog";
  import { activateModalDialog } from "../lib/modal-dialog";
  import type { ProjectIconImage } from "../lib/project-icon";
  import {
    clampCropPosition, drawProjectIconCrop, exportProjectIconCrop, MAX_CROP_ZOOM,
    projectIconCropRect, type ProjectIconCropSource,
  } from "../lib/project-icon-crop";

  let { source, onApply, onUseOriginal, onClose, restoreFocus, onError }: {
    source: ProjectIconCropSource;
    onApply: (image: ProjectIconImage) => void;
    onUseOriginal?: () => void;
    onClose: () => void;
    restoreFocus: () => void;
    onError: (error: unknown) => void;
  } = $props();

  let dialog = $state<HTMLDialogElement>();
  let zoomInput: HTMLInputElement;
  let editor = $state<HTMLCanvasElement>();
  let small = $state<HTMLCanvasElement>();
  let medium = $state<HTMLCanvasElement>();
  let zoom = $state(1);
  let x = $state(50);
  let y = $state(50);
  let previewError = $state<string>();
  let exportError = $state<string>();
  const rect = $derived(projectIconCropRect(source.width, source.height, zoom, x, y));
  let drag: { id: number; clientX: number; clientY: number; x: number; y: number } | undefined;

  $effect(() => { if (dialog) return activateModalDialog(dialog, () => zoomInput, restoreFocus); });

  $effect(() => {
    try {
      for (const canvas of [editor, small, medium]) {
        if (canvas) drawProjectIconCrop(canvas, source, rect);
      }
      previewError = undefined;
    } catch (error) {
      previewError = "Could not preview the crop.";
      onError(error);
    }
  });

  function startDrag(event: PointerEvent & { currentTarget: HTMLElement }): void {
    if (event.button !== 0 || drag) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    drag = { id: event.pointerId, clientX: event.clientX, clientY: event.clientY, x, y };
  }

  function moveDrag(event: PointerEvent & { currentTarget: HTMLElement }): void {
    if (!drag || drag.id !== event.pointerId) return;
    const pixelsPerDisplayPixel = rect.side / event.currentTarget.clientWidth;
    const horizontalTravel = source.width - rect.side;
    const verticalTravel = source.height - rect.side;
    if (horizontalTravel > 0) {
      x = clampCropPosition(drag.x - (event.clientX - drag.clientX) * pixelsPerDisplayPixel / horizontalTravel * 100);
    }
    if (verticalTravel > 0) {
      y = clampCropPosition(drag.y - (event.clientY - drag.clientY) * pixelsPerDisplayPixel / verticalTravel * 100);
    }
  }

  function endDrag(event: PointerEvent): void {
    if (drag?.id === event.pointerId) drag = undefined;
  }

  function apply(event: SubmitEvent): void {
    event.preventDefault();
    if (previewError) return;
    try {
      onApply(exportProjectIconCrop(source, rect));
    } catch (error) {
      exportError = "Could not save the crop.";
      onError(error);
    }
  }
</script>

<dialog
  bind:this={dialog}
  class={modalBackdropClass}
  aria-label="Crop project logo"
  oncancel={(event) => { event.preventDefault(); onClose(); }}
  onclick={(event) => { if (event.target === event.currentTarget) onClose(); }}
>
  <form class="flex max-h-[calc(100vh-48px)] w-[360px] max-w-[calc(100vw-48px)] flex-col overflow-hidden rounded-lg border border-border bg-popover text-popover-foreground shadow-md" onsubmit={apply}>
    <header class="shrink-0 border-b border-border bg-chrome px-4 py-2.5 text-xs font-semibold">Crop project logo</header>
    <div class="min-h-0 space-y-3 overflow-y-auto p-4 text-xs">
      <p class="text-muted-foreground">Drag to position the image inside the square, or use the sliders.</p>
      <div
        class="mx-auto aspect-square w-full max-w-52 touch-none cursor-grab overflow-hidden rounded-md border border-border bg-panel active:cursor-grabbing"
        role="group"
        aria-label="Crop preview"
        onpointerdown={startDrag}
        onpointermove={moveDrag}
        onlostpointercapture={endDrag}
      >
        <canvas class="block size-full" width="256" height="256" bind:this={editor} aria-hidden="true"></canvas>
      </div>
      <div class="grid grid-cols-[auto_1fr] items-center gap-x-3 gap-y-1">
        <label for="project-crop-zoom">Zoom</label>
        <input id="project-crop-zoom" bind:this={zoomInput} class="w-full accent-primary" type="range" min="1" max={MAX_CROP_ZOOM} step="0.05" bind:value={zoom} />
        <label for="project-crop-x">Horizontal</label>
        <input id="project-crop-x" class="w-full accent-primary" type="range" min="0" max="100" step="0.1" bind:value={x} disabled={source.width === rect.side} />
        <label for="project-crop-y">Vertical</label>
        <input id="project-crop-y" class="w-full accent-primary" type="range" min="0" max="100" step="0.1" bind:value={y} disabled={source.height === rect.side} />
      </div>
      <div class="flex items-center gap-2 text-muted-foreground">
        <span>Actual size (16 / 24 px)</span>
        <canvas class="rounded-sm bg-chrome" width="16" height="16" bind:this={small} aria-hidden="true"></canvas>
        <canvas class="rounded-sm bg-chrome" width="24" height="24" bind:this={medium} aria-hidden="true"></canvas>
      </div>
      {#if previewError || exportError}<p class="text-tool-error" role="alert">{previewError ?? exportError}</p>{/if}
    </div>
    <footer class="flex shrink-0 flex-wrap items-center justify-end gap-2 border-t border-border bg-chrome/60 px-3 py-2">
      {#if onUseOriginal}<button class={dialogCancelButtonClass} type="button" onclick={onUseOriginal}>Use original</button>{/if}
      <button class={dialogCancelButtonClass} type="button" onclick={onClose}>Cancel</button>
      <button class={dialogPrimaryButtonClass} type="submit" disabled={!editor || !!previewError}>Apply crop</button>
    </footer>
  </form>
</dialog>
