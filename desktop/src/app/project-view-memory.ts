import type { SidebarIndicatorTab } from "../lib/sidebar-indicators";
import type { TranscriptViewportAnchor } from "../lib/transcript-viewport-anchor";
import { clearScreens } from "../components/terminal-screen";

export type TranscriptPositions = Map<string | null, {
  followsLatest: boolean;
  scrollTop: number;
  anchor?: TranscriptViewportAnchor;
}>;
export type TerminalSelection = { workspace: string; id: string };
export type TerminalMemory = { selected?: TerminalSelection; generation?: number; refresh?: () => void; starting?: number };

const focusTargets = {
  composer: "[data-prompt-composer-row] textarea",
  editor: "#workbench-panel-preview textarea[data-preview-editor]",
  explorer: '[data-project-tree-path][tabindex="0"]',
  panel: '[data-sidebar-tab][tabindex="0"]',
  workbenchTerminal: "#workbench-panel-terminal .terminal-host textarea",
  sidebarTerminal: "aside .terminal-host textarea",
};
type FocusTarget = keyof typeof focusTargets;

export type ExplorerPosition = {
  workspace: string;
  rootExpanded: boolean;
  expandedDirectories: string[];
  selectedPath: string | null;
  selectedPaths: string[];
  selectionAnchor: string | null;
  focusedPath: string | null;
  scrollTop: number;
  scrollLeft: number;
};

/** In-memory only. Never cache elements, component handles or directory contents. */
export class ProjectViewMemory {
  readonly transcript: TranscriptPositions = new Map();
  readonly sidebarTerminal: TerminalMemory = {};
  readonly workbenchTerminal: TerminalMemory = {};
  panel?: { tab: SidebarIndicatorTab; collapsed: boolean };
  explorer?: ExplorerPosition;
  focus?: FocusTarget;

  rememberFocus(target: Element): void {
    for (const [name, selector] of Object.entries(focusTargets)) {
      if (target.matches(selector)) {
        this.focus = name as FocusTarget;
        break;
      }
    }
  }

  restoreFocus(root: HTMLElement): void {
    const doc = root.ownerDocument;
    if (!this.focus || !root.isConnected || doc.activeElement !== doc.body) return;
    const target = root.querySelector<HTMLElement>(focusTargets[this.focus]);
    if (target?.getClientRects().length) target.focus({ preventScroll: true });
  }

  clear(): void {
    this.transcript.clear();
    for (const surface of [this.sidebarTerminal, this.workbenchTerminal]) {
      clearScreens(surface);
      surface.selected = undefined;
      surface.generation = (surface.generation ?? 0) + 1;
    }
    this.focus = undefined;
    this.panel = undefined;
    this.explorer = undefined;
  }
}
