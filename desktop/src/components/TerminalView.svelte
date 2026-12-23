<script lang="ts">
  import "@xterm/xterm/css/xterm.css";
  import "./terminal-font.css";
  import { attachScreen } from "./terminal-screen";
  import { onMount, untrack } from "svelte";
  import type { FitAddon } from "@xterm/addon-fit";
  import type { ILink, Terminal } from "@xterm/xterm";
  import { refreshAfterTerminalFontLoad } from "./terminal-font";
  import { activateTerminalWebLink } from "./terminal-web-links";
  import { createTerminalViewLifetime, type TerminalViewLifetime } from "./terminal-view-lifetime";
  import { createTerminalInitialWriteGate, type TerminalInitialWriteGate } from "./terminal-initial-write-gate";

  type TerminalTextLink = {
    startIndex: number;
    endIndex: number;
    text: string;
    activate: () => void | Promise<void>;
  };

  const TERMINAL_SCROLLBACK_LINES = 5_000;

  let {
    screen,
    initialContent = "",
    content,
    running,
    ariaLabel = "Package script terminal",
    focusWhenRunning = true,
    convertEol = false,
    onInput = () => {},
    onResize = () => {},
    resolveLinks,
  }: {
    screen?: { owner: object; workspace: string; id: string };
    initialContent?: string;
    /**
     * Optional controlled output mode. When provided, appended content is
     * streamed into xterm and non-prefix replacements reset the buffer.
     */
    content?: string;
    running: boolean;
    ariaLabel?: string;
    focusWhenRunning?: boolean;
    /** Convert bare LF output to CRLF. Useful for pipe/log output; PTYs already emit terminal cursor control. */
    convertEol?: boolean;
    onInput?: (data: string) => void | Promise<void>;
    onResize?: (cols: number, rows: number) => void | Promise<void>;
    resolveLinks?: (line: string) => readonly TerminalTextLink[] | Promise<readonly TerminalTextLink[]>;
  } = $props();

  let container: HTMLDivElement | undefined;
  let scrollTrack: HTMLDivElement | undefined;
  // Reactive so option/controlled-content effects re-run once the async xterm import attaches it.
  let terminal = $state.raw<Terminal | undefined>();
  let initialWrite: TerminalInitialWriteGate | undefined;
  let fitAddon: FitAddon | undefined;
  let inputBuffer = "";
  let inputTimer: number | null = null;
  let resizeTimer: number | null = null;
  let scrollbarFrame = 0;
  let stopThumbDrag: (() => void) | undefined;
  let renderedControlledContent = "";
  let scrollbarVisible = $state(false);
  let scrollThumbTop = $state(0);
  let scrollThumbHeight = $state(0);

  export function write(data: string): void {
    if (data) initialWrite?.write(data);
  }

  export function clear(): void {
    terminal?.clear();
  }

  export function focus(): void {
    terminal?.focus();
  }

  export function dimensions(): { cols: number; rows: number } {
    return { cols: terminal?.cols ?? 80, rows: terminal?.rows ?? 24 };
  }

  $effect(() => {
    // Read props before the early return so a run-state change is tracked even before xterm attaches.
    const disableStdin = !running;
    const nextConvertEol = convertEol;
    const currentTerminal = terminal;
    if (!currentTerminal) return;
    currentTerminal.options.disableStdin = disableStdin;
    currentTerminal.options.cursorBlink = true;
    currentTerminal.options.cursorInactiveStyle = "outline";
    currentTerminal.options.convertEol = nextConvertEol;
    scheduleTerminalChromeSync();
  });

  $effect(() => {
    const nextContent = content;
    const currentTerminal = terminal;
    if (nextContent === undefined || !currentTerminal) return;

    if (nextContent.startsWith(renderedControlledContent)) {
      const appended = nextContent.slice(renderedControlledContent.length);
      if (appended) currentTerminal.write(appended);
    } else {
      currentTerminal.reset();
      if (nextContent) currentTerminal.write(nextContent);
    }
    renderedControlledContent = nextContent;
    currentTerminal.scrollToBottom();
  });

  onMount(() => {
    const lifetime = createTerminalViewLifetime();
    let cleanup: (() => void) | undefined;

    void mountTerminal(lifetime).then((nextCleanup) => {
      if (!lifetime.isActive()) nextCleanup?.();
      else cleanup = nextCleanup;
    });

    return () => {
      lifetime.dispose();
      stopThumbDrag?.();
      cleanup?.();
    };
  });

  async function mountTerminal(lifetime: TerminalViewLifetime): Promise<(() => void) | undefined> {
    if (!container) return undefined;
    const [{ Terminal: TerminalConstructor }, { FitAddon: FitAddonConstructor }, { WebLinksAddon }] = await Promise.all([
      import("@xterm/xterm"),
      import("@xterm/addon-fit"),
      import("@xterm/addon-web-links"),
    ]);
    if (!lifetime.isActive() || !container?.isConnected) return undefined;
    const host = container;
    function create() {
      const next = new TerminalConstructor({
        allowTransparency: false,
        convertEol,
        cursorBlink: true,
        cursorInactiveStyle: "outline",
        cursorStyle: "block",
        disableStdin: !running,
        // Keep Geist for normal text; the bundled mono Nerd face fills missing icon glyphs.
        fontFamily: '"Geist Mono", "Pix Terminal Nerd Glyphs", ui-monospace, monospace',
        fontWeight: 400,
        fontWeightBold: 500,
        fontSize: 10,
        lineHeight: 1.25,
        linkHandler: {
          activate: activateTerminalWebLink,
          hover: (_event, uri) => next.element?.setAttribute("title", `⌘‑click to open ${uri}`),
          leave: () => next.element?.removeAttribute("title"),
        },
        // A terminal emulator must render the application's chosen ANSI/RGB colors
        // verbatim. Raising this causes xterm to rewrite low-contrast colors.
        minimumContrastRatio: 1,
        scrollback: TERMINAL_SCROLLBACK_LINES,
        theme: terminalTheme(host),
      });
      const fit = new FitAddonConstructor();
      next.loadAddon(fit);
      next.open(host);
      next.loadAddon(new WebLinksAddon(activateTerminalWebLink));
      return { terminal: next, fit };
    }
    const lease = screen && attachScreen(screen.owner, screen.workspace, screen.id, create);
    const { terminal: next, fit } = lease ?? create();
    if (lease && next.element?.parentElement !== host && next.element) {
      host.append(next.element);
      next.refresh(0, next.rows - 1);
    }
    // Snapshot the replay at attach time. Live chunks after this point reach write() and are also
    // appended to the owner's output (and thus to initialContent); the gate writes them after the
    // snapshot instead of letting the first-frame replay include them a second time.
    const initialSnapshot = content === undefined ? untrack(() => initialContent) : "";
    const gate = createTerminalInitialWriteGate((data) => next.write(data));
    terminal = next;
    initialWrite = lease ? undefined : gate;
    fitAddon = fit;

    // xterm's DOM renderer caches glyph widths; remeasure after the font arrives.
    // Do not hold up terminal startup on font loading.
    refreshAfterTerminalFontLoad(
      () => document.fonts.load('10px "Pix Terminal Nerd Glyphs"', "\uf013"),
      () => lifetime.isActive() && terminal === next,
      next,
    );

    if (content !== undefined) {
      renderedControlledContent = content;
      if (content) next.write(content);
    }

    const linkDisposable = resolveLinks
      ? next.registerLinkProvider({
          provideLinks(bufferLineNumber, callback): void {
            const line = next.buffer.active.getLine(bufferLineNumber - 1)?.translateToString(true) ?? "";
            lifetime.resolveLinks(() => resolveLinks(line), (links) => {
              const resolved = (links ?? [])
                .filter((link) => link.startIndex >= 0 && link.endIndex > link.startIndex)
                .map<ILink>((link) => ({
                  range: {
                    start: { x: link.startIndex + 1, y: bufferLineNumber },
                    end: { x: link.endIndex, y: bufferLineNumber },
                  },
                  text: link.text,
                  activate: () => void link.activate(),
                }));
              callback(resolved.length > 0 ? resolved : undefined);
            });
          },
        })
      : undefined;

    const dataDisposable = next.onData((data) => {
      if (!lifetime.isActive() || !running) return;
      inputBuffer += data;
      if (inputTimer !== null) return;
      inputTimer = lifetime.setTimeout(() => {
        inputTimer = null;
        flushInput();
      }, 8);
    });
    const resizeDisposable = next.onResize(({ cols, rows }) => {
      if (!lifetime.isActive()) return;
      scheduleTerminalChromeSync();
      if (resizeTimer !== null) lifetime.clearTimeout(resizeTimer);
      resizeTimer = lifetime.setTimeout(() => {
        resizeTimer = null;
        void onResize(cols, rows);
      }, 50);
    });
    const syncIfActive = () => { if (lifetime.isActive()) scheduleTerminalChromeSync(); };
    const scrollDisposable = next.onScroll(syncIfActive);
    const writeDisposable = next.onWriteParsed(syncIfActive);

    const fitTerminal = () => {
      if (!lifetime.isActive() || !container?.isConnected || !fitAddon || !terminal) return;
      try {
        terminal.options.theme = terminalTheme(container);
        fitAddon.fit();
        scheduleTerminalChromeSync();
      } catch {
        // The container can transiently have zero geometry while the sidebar resizes.
      }
    };
    const resizeObserver = new ResizeObserver(() => lifetime.scheduleFit(fitTerminal));
    resizeObserver.observe(container);
    const colorScheme = window.matchMedia("(prefers-color-scheme: dark)");
    lifetime.listen(colorScheme, "change", fitTerminal);

    lifetime.scheduleInitial(() => {
      fitTerminal();
      if (!lease) {
        gate.open(initialSnapshot);
        next.scrollToBottom();
      }
      // Loading a restored PTY can finish after the user has focused another pane.
      if (running && focusWhenRunning && document.activeElement === document.body && container?.getClientRects().length) next.focus();
      scheduleTerminalChromeSync();
    });

    return () => {
      lifetime.dispose();
      cancelAnimationFrame(scrollbarFrame);
      scrollbarFrame = 0;
      flushInput();
      resizeObserver.disconnect();
      dataDisposable.dispose();
      resizeDisposable.dispose();
      scrollDisposable.dispose();
      writeDisposable.dispose();
      linkDisposable?.dispose();
      next.element?.removeAttribute("title");
      if (lease) lease.detach();
      else next.dispose();
      terminal = undefined;
      initialWrite = undefined;
      fitAddon = undefined;
      renderedControlledContent = "";
      scrollbarVisible = false;
    };
  }

  function scheduleTerminalChromeSync(): void {
    scheduleScrollbarSync();
  }

  function scheduleScrollbarSync(): void {
    cancelAnimationFrame(scrollbarFrame);
    scrollbarFrame = requestAnimationFrame(syncScrollbar);
  }

  function syncScrollbar(): void {
    scrollbarFrame = 0;
    const currentTerminal = terminal;
    const track = scrollTrack;
    if (!currentTerminal || !track) {
      scrollbarVisible = false;
      return;
    }
    const buffer = currentTerminal.buffer.active;
    const maxViewportY = Math.max(0, buffer.baseY);
    const trackHeight = track.clientHeight;
    if (maxViewportY <= 0 || trackHeight <= 0) {
      scrollbarVisible = false;
      scrollThumbTop = 0;
      scrollThumbHeight = trackHeight;
      return;
    }
    const totalRows = maxViewportY + currentTerminal.rows;
    const thumbHeight = Math.max(24, Math.min(trackHeight, Math.round(trackHeight * currentTerminal.rows / totalRows)));
    const maxThumbTop = Math.max(0, trackHeight - thumbHeight);
    scrollbarVisible = true;
    scrollThumbHeight = thumbHeight;
    scrollThumbTop = maxThumbTop === 0 ? 0 : Math.round(maxThumbTop * buffer.viewportY / maxViewportY);
  }

  function scrollToPointer(clientY: number, grabOffset = scrollThumbHeight / 2): void {
    const currentTerminal = terminal;
    const track = scrollTrack;
    if (!currentTerminal || !track) return;
    const maxViewportY = Math.max(0, currentTerminal.buffer.active.baseY);
    const maxThumbTop = Math.max(0, track.clientHeight - scrollThumbHeight);
    if (maxViewportY <= 0 || maxThumbTop <= 0) return;
    const desiredTop = Math.max(0, Math.min(maxThumbTop, clientY - track.getBoundingClientRect().top - grabOffset));
    currentTerminal.scrollToLine(Math.round(maxViewportY * desiredTop / maxThumbTop));
    scheduleScrollbarSync();
  }

  function handleScrollTrackPointerDown(event: PointerEvent): void {
    if (!scrollbarVisible || event.target !== event.currentTarget) return;
    event.preventDefault();
    scrollToPointer(event.clientY);
    if (running) terminal?.focus();
  }

  function handleScrollThumbPointerDown(event: PointerEvent): void {
    event.preventDefault();
    event.stopPropagation();
    const thumb = event.currentTarget as HTMLDivElement;
    stopThumbDrag?.();
    const grabOffset = event.clientY - thumb.getBoundingClientRect().top;
    thumb.setPointerCapture(event.pointerId);
    const move = (moveEvent: PointerEvent) => {
      if (moveEvent.pointerId === event.pointerId) scrollToPointer(moveEvent.clientY, grabOffset);
    };
    const finish = (upEvent: PointerEvent) => {
      if (upEvent.pointerId !== event.pointerId) return;
      stopThumbDrag?.();
      if (running) terminal?.focus();
    };
    stopThumbDrag = () => {
      thumb.removeEventListener("pointermove", move);
      thumb.removeEventListener("pointerup", finish);
      thumb.removeEventListener("pointercancel", finish);
      if (thumb.hasPointerCapture(event.pointerId)) thumb.releasePointerCapture(event.pointerId);
      stopThumbDrag = undefined;
    };
    thumb.addEventListener("pointermove", move);
    thumb.addEventListener("pointerup", finish);
    thumb.addEventListener("pointercancel", finish);
  }

  function flushInput(): void {
    if (!inputBuffer) return;
    const pending = inputBuffer;
    inputBuffer = "";
    // The controller serializes/chunks per PTY, including programmatic input.
    void onInput(pending);
  }

  function terminalTheme(node: HTMLElement) {
    const styles = getComputedStyle(node);
    const background = styles.backgroundColor;
    const foreground = styles.color;
    const value = (name: string, fallback: string) => styles.getPropertyValue(name).trim() || fallback;
    const cursor = value("--foreground", foreground);
    return {
      background,
      foreground,
      cursor,
      cursorAccent: background,
      selectionBackground: value("--selection", cursor),
    };
  }
</script>

<div class="relative h-full min-h-0 min-w-0 w-full max-w-full bg-code">
  <div
    bind:this={container}
    class="terminal-host absolute inset-y-0 left-2 right-2 overflow-hidden bg-code font-mono text-muted-foreground [&_.xterm]:h-full [&_.xterm]:max-w-full"
    role="application"
    aria-label={ariaLabel}
    data-terminal-readonly={!running}
    onpointerdown={() => { if (running) terminal?.focus(); }}
  ></div>
  <div
    bind:this={scrollTrack}
    class="absolute top-1 right-0 bottom-1 w-2 cursor-default rounded-full bg-border/25"
    aria-hidden="true"
    onpointerdown={handleScrollTrackPointerDown}
  >
    {#if scrollbarVisible}
      <div
        class="absolute right-0.5 w-1.5 cursor-default rounded-full bg-muted-foreground/45 transition-colors hover:bg-muted-foreground/70"
        style:top={`${scrollThumbTop}px`}
        style:height={`${scrollThumbHeight}px`}
        role="presentation"
        onpointerdown={handleScrollThumbPointerDown}
      ></div>
    {/if}
  </div>
</div>

<style>
  /* Xterm 6 draws its own overlay slider; Pix's persistent track is the sole visible control. */
  :global(.terminal-host .xterm-scrollable-element > .scrollbar.vertical) {
    visibility: hidden;
    pointer-events: none;
  }

  :global(.terminal-host .xterm-viewport) {
    scrollbar-width: none;
  }

  :global(.terminal-host .xterm-viewport::-webkit-scrollbar) {
    width: 0;
    height: 0;
  }
</style>
