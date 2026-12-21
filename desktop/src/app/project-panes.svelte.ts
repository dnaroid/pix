/** Only ProjectView binds these references. Clear them synchronously when leaving it. */
export class ProjectPanes {
  titlebar = $state.raw<{ openProjects: (trigger: HTMLElement) => void } | null>(null);
  previewPane = $state.raw<{ requestClose: () => Promise<boolean> } | null>(null);
  workbenchTerminalPane = $state.raw<{ openTerminal: (command: string) => Promise<void> } | null>(null);
  transcriptPane = $state.raw<HTMLDivElement | null>(null);
  transcriptContent = $state.raw<HTMLDivElement | null>(null);
  promptComposer = $state.raw<{
    focus: () => Promise<void>;
    insertPaths: (paths: readonly string[]) => Promise<void>;
  } | null>(null);
  workspaceSidebar = $state.raw<{
    revealProjectEntry: (path: string) => Promise<void>;
    openTasksPanel: (taskId?: string, isCurrent?: () => boolean) => Promise<void>;
    openSettingsSection: (id: string) => Promise<void>;
    openSettingsField: (section: string, fieldId: string) => Promise<void>;
    openGitPanel: (isCurrent?: () => boolean) => void;
    openWikiChecks: () => Promise<void>;
    openWikiConflicts: () => Promise<void>;
    closeProjectSwitcher: () => void;
    openProjectSettings: () => void;
    refreshLaunchCommands: () => void;
    refreshProjectSetup: () => void;
  } | null>(null);
  btwDock = $state.raw<{ focus: () => void } | null>(null);

  clear() {
    this.titlebar = null;
    this.previewPane = this.workbenchTerminalPane = this.transcriptPane = this.transcriptContent = null;
    this.promptComposer = this.workspaceSidebar = this.btwDock = null;
  }
}
