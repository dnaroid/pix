interface PromptComposerHistoryControllerOptions {
  readonly promptText: () => string;
  /** Changes whenever the conversation target changes; stale loads are dropped. */
  readonly contextKey: () => string | undefined;
  readonly enabled: () => boolean;
  /** Newest-first prompt history. */
  readonly load: () => Promise<readonly string[]>;
  readonly replacePromptText: (value: string, cursor: number) => Promise<void>;
}

/**
 * Shell-like prompt history recall: ArrowUp walks to older prompts, ArrowDown
 * back to newer ones and finally to the draft that was being typed. Navigation
 * starts only from an empty draft or a caret at the very start, so ordinary
 * caret movement inside a typed draft keeps working; inside a recalled
 * multi-line entry the arrows move the caret until it reaches the first/last
 * line. Any edit ends navigation.
 */
export function createPromptComposerHistoryController(options: PromptComposerHistoryControllerOptions) {
  let entries: readonly string[] = [];
  let index = -1;
  let draft = "";
  let applied: string | null = null;
  let navigationContext: string | undefined;
  let generation = 0;

  function navigating(): boolean {
    return applied !== null
      && applied === options.promptText()
      && navigationContext === options.contextKey();
  }

  function reset(): void {
    generation += 1;
    entries = [];
    index = -1;
    draft = "";
    applied = null;
    navigationContext = undefined;
  }

  function apply(value: string): void {
    applied = value;
    void options.replacePromptText(value, value.length);
  }

  async function start(): Promise<void> {
    const requestGeneration = ++generation;
    const startText = options.promptText();
    const context = options.contextKey();
    let loaded: readonly string[];
    try {
      loaded = await options.load();
    } catch {
      // The loader owns diagnostics; recall is a convenience and stays silent.
      return;
    }
    if (
      requestGeneration !== generation
      || startText !== options.promptText()
      || context !== options.contextKey()
      || !options.enabled()
    ) return;
    const candidates = loaded.filter((entry) => entry.trim().length > 0 && entry !== startText);
    if (candidates.length === 0) return;
    entries = candidates;
    draft = startText;
    index = 0;
    navigationContext = context;
    apply(candidates[0]!);
  }

  function step(direction: -1 | 1): void {
    const next = index + direction;
    if (next >= entries.length) return;
    if (next < 0) {
      const restored = draft;
      reset();
      void options.replacePromptText(restored, restored.length);
      return;
    }
    index = next;
    apply(entries[next]!);
  }

  function handleKeydown(event: KeyboardEvent, target: HTMLTextAreaElement): boolean {
    if (event.key !== "ArrowUp" && event.key !== "ArrowDown") return false;
    if (event.shiftKey || event.ctrlKey || event.altKey || event.metaKey || event.isComposing) return false;
    if (!options.enabled()) return false;
    const text = options.promptText();
    const caret = target.selectionStart;
    const end = target.selectionEnd;
    if (caret !== end) return false;

    if (!navigating()) {
      if (applied !== null) reset();
      if (event.key !== "ArrowUp") return false;
      if (text.length > 0 && caret !== 0) return false;
      event.preventDefault();
      void start();
      return true;
    }

    if (event.key === "ArrowUp") {
      if (text.slice(0, caret).includes("\n")) return false;
      event.preventDefault();
      step(1);
      return true;
    }
    if (text.slice(end).includes("\n")) return false;
    event.preventDefault();
    step(-1);
    return true;
  }

  return {
    get navigating() { return navigating(); },
    handleKeydown,
    reset,
  };
}

export type PromptComposerHistoryController = ReturnType<typeof createPromptComposerHistoryController>;
