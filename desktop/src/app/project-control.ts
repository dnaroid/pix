import { invoke } from "@tauri-apps/api/core";
import type { ProjectChange, ProjectControlAction, ProjectControlResponse } from "../../../acp/src/acp/project-control-contract";
import type { ProjectIconImage } from "../lib/project-icon";
import { SEARCH_SOURCE_SELECTION_CHANGED } from "../lib/search-source-selection";

interface ProjectControlOptions {
  readonly workspace: () => string;
  readonly refreshColors: (paths: readonly string[]) => void;
  readonly refreshLaunchCommands: () => void;
  /** Wiki, project tree, Git and Registry panels. */
  readonly refreshProjectSetup: (workspace: string) => void;
  readonly scheduleSettingsSync: () => void;
  readonly generateIcon: (prompt?: string) => Promise<ProjectIconImage>;
  readonly replaceIcon: (image: ProjectIconImage) => Promise<string | undefined>;
  readonly warn: (error: unknown) => void;
}

/** Serves `pix_project` agent tool requests for the project that owns the calling session. */
export function createProjectControl(options: ProjectControlOptions) {
  function refreshPanels(workspace: string, changed: readonly ProjectChange[]): void {
    if (changed.includes("color")) options.refreshColors([workspace]);
    if (changed.includes("launchCommands")) options.refreshLaunchCommands();
    if (changed.includes("search")) {
      window.dispatchEvent(new CustomEvent(SEARCH_SOURCE_SELECTION_CHANGED, { detail: { workspace, global: false } }));
    }
    if (changed.includes("wiki") || changed.includes("registry")) options.refreshProjectSetup(workspace);
    // Everything except installed Registry resources lives in .pi/workspace.jsonc.
    if (changed.some(change => change !== "registry")) options.scheduleSettingsSync();
  }

  return async (request: ProjectControlAction, signal?: AbortSignal): Promise<ProjectControlResponse> => {
    const workspace = options.workspace();
    const assertCurrent = () => {
      signal?.throwIfAborted();
      if (!workspace || options.workspace() !== workspace) throw new Error("The project is no longer open.");
    };
    try {
      assertCurrent();
      switch (request.action) {
        case "settings-changed":
          refreshPanels(workspace, request.changed);
          break;
        case "init-git":
          await invoke("git_initialize", { workspace, ensureIgnores: true });
          options.refreshProjectSetup(workspace);
          break;
        case "generate-icon": {
          const image = await options.generateIcon(request.prompt);
          assertCurrent();
          const error = await options.replaceIcon(image);
          if (error) throw new Error(error);
          break;
        }
      }
      return { ok: true };
    } catch (error) {
      options.warn(error);
      return { ok: false, error: error instanceof Error ? error.message : String(error) };
    }
  };
}
