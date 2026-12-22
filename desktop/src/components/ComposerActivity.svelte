<script lang="ts">
  import type { ComposerActivity } from "../lib/composer-activity";
  import { onDestroy } from "svelte";
  import { createComposerActivityHold } from "../lib/composer-activity-hold";

  let { activity }: { activity: ComposerActivity } = $props();
  let displayed = $state<ComposerActivity>();
  const hold = createComposerActivityHold((value) => { displayed = value; });
  $effect(() => hold.update(activity));
  onDestroy(() => hold.dispose());
  const visible = $derived(displayed ?? activity);

  function constantSpeedSweep(node: HTMLElement) {
    const observer = new ResizeObserver(([entry]) => {
      if (entry && entry.contentRect.width > 0) {
        // The 24px highlight travels from before the text to its end, at 90px/s.
        node.style.setProperty("--sweep-duration", `${(entry.contentRect.width + 24) / 90}s`);
      }
    });
    observer.observe(node);
    return { destroy: () => observer.disconnect() };
  }
</script>

<div data-composer-activity role="status" class="flex min-w-0 flex-1 items-center gap-1.5 text-xs text-muted-foreground">
  <span use:constantSpeedSweep class="activity-label min-w-0 truncate" title={visible.action}>{visible.action}<span class="activity-sweep select-none" aria-hidden="true"><span class="truncate">{visible.action}</span></span></span>
</div>

<style>
  .activity-label { position: relative; }
  .activity-sweep { display: none; }

  /* Bright copy of the text behind a moving 24px mask. The copy moves back by
   * the same amount, so it stays over the original. Only transforms animate:
   * a moving background would repaint the text on every frame of a run. */
  @media (prefers-reduced-motion: no-preference) {
    .activity-sweep {
      position: absolute;
      inset: 0;
      display: block;
      overflow: hidden;
      color: var(--foreground);
      pointer-events: none;
      mask: linear-gradient(90deg, transparent, black 12px, transparent 24px) no-repeat;
      animation: activity-sweep var(--sweep-duration, 1.8s) linear infinite;
    }
    .activity-sweep > span {
      display: block;
      animation: activity-sweep-hold var(--sweep-duration, 1.8s) linear infinite;
    }
  }

  @keyframes activity-sweep {
    from { transform: translateX(-24px); }
    to { transform: translateX(100%); }
  }
  @keyframes activity-sweep-hold {
    from { transform: translateX(24px); }
    to { transform: translateX(-100%); }
  }
</style>
