import { renderMarkdown, type MarkdownRenderOptions } from "./markdown";

/** Combined source and HTML characters kept for the whole window. */
const DEFAULT_LIMIT_CHARS = 8_000_000;

export function createMarkdownRenderCache(
  limitChars = DEFAULT_LIMIT_CHARS,
  render: typeof renderMarkdown = renderMarkdown,
) {
  // Insertion order is recency order: a hit re-inserts its entry.
  const entries = new Map<string, string>();
  let chars = 0;
  let lastRenderedKey: string | undefined;

  function remove(key: string): void {
    const html = entries.get(key);
    if (html === undefined) return;
    entries.delete(key);
    chars -= key.length + html.length;
  }

  return {
    get size() { return entries.size; },
    render(text: string, options: MarkdownRenderOptions = {}): string {
      if (!text) return "";
      const key = JSON.stringify([
        options.remoteImages === true, options.headingAnchors === true,
        options.sourceLineRanges === true, options.documentPath ?? null,
      ]) + text;
      const cached = entries.get(key);
      if (cached !== undefined) {
        entries.delete(key);
        entries.set(key, cached);
        return cached;
      }
      const html = render(text, options);
      // A streamed reply renders every growing prefix. Keep only the newest one,
      // otherwise a single long reply would evict every settled message.
      if (lastRenderedKey !== undefined && key.startsWith(lastRenderedKey)) remove(lastRenderedKey);
      lastRenderedKey = key;
      const cost = key.length + html.length;
      if (cost > limitChars / 4) return html;
      entries.set(key, html);
      chars += cost;
      for (const oldest of entries.keys()) {
        if (chars <= limitChars) break;
        remove(oldest);
      }
      return html;
    },
  };
}

/** Rendering depends only on text and options, so results never go stale. */
export const renderMarkdownCached = createMarkdownRenderCache().render;
