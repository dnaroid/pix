<script lang="ts">
  import { PROJECT_SEARCH_OWNER } from "./lib/workspace-search-index-owner.svelte";
  import { projectFolderHue } from "./lib/recent-projects";
  import { WIKI_CONSISTENCY_CONTEXT } from "./app/wiki-consistency-owner.svelte";
  import SessionRenameDialog from "./components/SessionRenameDialog.svelte";
  import DesktopTitlebar from "./components/DesktopTitlebar.svelte";
  import DesktopSidebar from "./components/DesktopSidebar.svelte";
  import DesktopWorkbenchSurface from "./components/DesktopWorkbenchSurface.svelte";
  import DesktopOverlays from "./components/DesktopOverlays.svelte";
  import DesktopStatusBar from "./components/DesktopStatusBar.svelte";
  import BtwDock from "./components/BtwDock.svelte";
  import {
    WIKI_CONFLICTS_NAVIGATION_CONTEXT,
    type WikiConflictsNavigation,
  } from "./app/workbench-wiki-conflicts.svelte";
  import { onDestroy, setContext, tick, untrack } from "svelte";
  import type { ProjectRuntime } from "./app/project-runtime.svelte";
  import type { createDesktopWatchRestart } from "./app/desktop-watch-restart.svelte";

  // The keyed host replaces this view, never its services, on selection.
  let { project, desktopWatchRestart, isMacOS, onSearch }: {
    project: ProjectRuntime;
    desktopWatchRestart: ReturnType<typeof createDesktopWatchRestart>;
    isMacOS: boolean;
    onSearch: () => void;
  } = $props();
  const runtime = untrack(() => project);
  const { panes, projectContext, projectServices, presentationState, modelServices, btw,
    insertBtwAnswer, sessionRename, viewModels } = runtime;
  const { ui, wikiConflicts: workbenchWikiConflicts, state } = projectContext;
  // A → B → A may coalesce into no unmount. Only discard real bindings on destruction.
  onDestroy(() => panes.clear());
  const modelConfig = modelServices.config;
  const reportError = runtime.errors.report;
  const workspace = $derived(runtime.workspace);
  const activeSessionId = $derived(state.sessionId);
  const activeSessionRuntimeReady = $derived(state.runtimeReady);
  const configOptions = $derived(state.configOptions);
  const titlebarViewModel = viewModels.titlebar;
  const sidebarViewModel = viewModels.sidebar;
  const workbenchViewModel = viewModels.workbench;
  const overlaysViewModel = viewModels.overlays;
  const statusBarViewModel = viewModels.statusBar;
  setContext(PROJECT_SEARCH_OWNER, runtime.searchIndexes);
  setContext(WIKI_CONSISTENCY_CONTEXT, projectServices.wikiConsistency);
  setContext<WikiConflictsNavigation>(WIKI_CONFLICTS_NAVIGATION_CONTEXT, {
    open: (input) => workbenchWikiConflicts.show(input),
    reveal: () => workbenchWikiConflicts.reveal(),
    get openCount() { return presentationState.wikiConflictsOpenCount; },
    inbox: workbenchWikiConflicts.inbox,
    get sidebarView() { return workbenchWikiConflicts.sidebarView; },
    set sidebarView(value) { workbenchWikiConflicts.sidebarView = value; },
  });
  function projectFocus(root: HTMLElement) {
    const memory = projectContext.view;
    const remember = (event: FocusEvent) => {
      if (event.target instanceof Element) memory.rememberFocus(event.target);
    };
    root.addEventListener("focusin", remember);
    void tick().then(() => memory.restoreFocus(root));
    return { destroy: () => root.removeEventListener("focusin", remember) };
  }

</script>

<div class="desktop-workspace-chrome grid h-full grid-rows-[36px_minmax(0,1fr)_28px] bg-background text-foreground"
  class:project-window-titlebar={Boolean(sidebarViewModel.projectSwitcher?.workspace)}
  style:--project-window-titlebar-color={sidebarViewModel.projectSwitcher?.projectColors.get(sidebarViewModel.projectSwitcher.workspace)}
  style:--project-window-titlebar-hue={sidebarViewModel.projectSwitcher?.workspace ? projectFolderHue(sidebarViewModel.projectSwitcher.workspace) : undefined}
>
  <DesktopTitlebar
    bind:this={panes.titlebar}
    {isMacOS}
    restartAvailable={desktopWatchRestart.available}
    restartPending={desktopWatchRestart.restarting}
    buildStatus={desktopWatchRestart.buildStatus}
    onRestart={desktopWatchRestart.restart}
    onSearch={workspace ? onSearch : undefined}
    projectSwitcher={sidebarViewModel.projectSwitcher}
    workbench={titlebarViewModel.workbench}
    selector={titlebarViewModel.selector}
  />

  <div class="flex min-h-0 min-w-0" use:projectFocus>
    <DesktopSidebar bind:instance={panes.workspaceSidebar} props={sidebarViewModel.props} view={projectContext.view} />
    <div class="flex min-h-0 min-w-0 flex-1" data-btw-workspace>
    <DesktopWorkbenchSurface
      {...workbenchViewModel.props}
      terminalSelection={projectContext.view.workbenchTerminal}
      bind:transcriptPane={panes.transcriptPane}
      bind:transcriptContent={panes.transcriptContent}
      bind:promptComposer={panes.promptComposer}
      bind:promptText={ui.promptText}
      bind:previewPane={panes.previewPane}
      bind:terminalPane={panes.workbenchTerminalPane}
    />
    <BtwDock bind:this={panes.btwDock} store={btw} sessionId={activeSessionId}
      preferences={modelServices.preferences} mainPickerOpen={modelConfig.pickerOpen} beforeModelOpen={modelConfig.closePicker}
      {configOptions} ready={activeSessionRuntimeReady} onInsert={insertBtwAnswer}
      onReturnFocus={() => void panes.promptComposer?.focus()} />
    </div>
  </div>

  <DesktopStatusBar props={statusBarViewModel.props} />
</div>

<DesktopOverlays {...overlaysViewModel.props} />
{#if sessionRename.request}
  <SessionRenameDialog title={sessionRename.request.title} saving={sessionRename.saving}
    onconfirm={(name) => void sessionRename.submit(name)} oncancel={sessionRename.cancel} {reportError} />
{/if}
