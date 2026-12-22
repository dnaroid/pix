/** First transcript entry in view and its offset from the top of the pane. */
export type TranscriptViewportAnchor = { id: string; top: number };

export function transcriptViewportAnchor(pane: HTMLElement): TranscriptViewportAnchor | undefined {
  const paneTop = pane.getBoundingClientRect().top;
  for (const entry of pane.querySelectorAll<HTMLElement>("[data-transcript-entry-id]")) {
    const rect = entry.getBoundingClientRect();
    if (rect.bottom < paneTop) continue;
    const id = entry.dataset.transcriptEntryId;
    if (id) return { id, top: rect.top - paneTop };
  }
  return undefined;
}

/** Scroll the anchored entry back to its offset. False when it is not rendered. */
export function restoreTranscriptViewportAnchor(pane: HTMLElement, anchor: TranscriptViewportAnchor): boolean {
  const entry = pane.querySelector<HTMLElement>(`[data-transcript-entry-id="${CSS.escape(anchor.id)}"]`);
  if (!entry) return false;
  const delta = entry.getBoundingClientRect().top - pane.getBoundingClientRect().top - anchor.top;
  if (delta) pane.scrollTop += delta;
  return true;
}
