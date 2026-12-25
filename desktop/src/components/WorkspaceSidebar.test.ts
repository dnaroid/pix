import { describe, expect, it } from "vitest";
import sidebarSource from "./WorkspaceSidebar.svelte?raw";
import activityBarSource from "./WorkspaceSidebarActivityBar.svelte?raw";
import tasksPanelSource from "./WorkspaceSidebarTasksPanel.svelte?raw";
import layoutControllerSource from "./workspace-sidebar-layout-controller.svelte.ts?raw";
import statusMenuControllerSource from "./workspace-sidebar-status-menu-controller.svelte.ts?raw";
import sidebarViewModelSource from "../app/desktop-sidebar-view-model.svelte.ts?raw";
import navigationViewModelSource from "../app/desktop-navigation-view-model-services.ts?raw";

describe("WorkspaceSidebar project sizing", () => {
  it("uses lean reads only for Explorer, leaving explicit Git retries full", () => {
    expect(sidebarViewModelSource).toContain("onGitExplorerStatusRefresh: options.git.refreshExplorer");
    expect(sidebarViewModelSource).toContain("onGitStatusRefresh: options.git.refresh,");
    expect(sidebarSource).toContain("onGitStatusRefresh={onGitExplorerStatusRefresh ?? onGitStatusRefresh}");
  });

  it("drives Git invalidation from stable derived values, not snapshot identity", () => {
    expect(sidebarSource).toContain("$derived(sidebarGitSignature(gitSnapshot, gitError))");
    const effect = sidebarSource.slice(sidebarSource.indexOf("// Equal snapshots"), sidebarSource.indexOf("// Registry session-state"));
    expect(effect).toContain("gitIndicatorSignature;");
    expect(effect).toContain("const nextRemoteTarget = gitRemoteTarget;");
    expect(effect).not.toContain("gitSnapshot");
    expect(effect).not.toContain("gitError;");
  });

  it("owns visible-panel polling and preserves interactive Task management", () => {
    expect(sidebarSource).toContain('$derived(activeTab === "tasks" && !layoutController.collapsed && !editorOpen && Boolean(workspace))');
    expect(sidebarSource).toContain("return untrack(() => onObserveTasks?.())");
    expect(sidebarViewModelSource).toContain("onObserveTasks: options.projectTasks.observe");
    expect(sidebarViewModelSource).toContain("taskAttachmentCounts: options.projectTasks.attachmentCounts");
    expect(sidebarSource).not.toContain('"read_project_task_attachment_counts"');
    expect(sidebarSource).not.toContain("4_000");
    expect(sidebarSource).toContain('<WorkspaceSidebarTaskEditor');
    expect(sidebarSource).toContain('<WorkspaceSidebarTaskQuickAdd');
    expect(sidebarSource).toContain('onSubmit={submitEditor}');
    expect(sidebarSource).toContain('onDeleteRequest={statusMenuController.requestDelete}');
    expect(tasksPanelSource).toContain('data-task-drop-placeholder');
    expect(sidebarSource).toContain('isStatusCollapsed={tasksView.isStatusCollapsed}');
    expect(sidebarSource).toContain('onToggleStatusCollapsed={tasksView.toggleStatusCollapsed}');
    expect(sidebarSource).toContain('untrack(() => tasksView.selectWorkspace(target))');
  });
  it("keeps the authoritative unfiltered task counter only in the sidebar header", () => {
    expect(sidebarSource).toContain('{tasks.length} {tasks.length === 1 ? "task" : "tasks"}</span>');
    expect(sidebarSource).toContain('`${tasks.length} · ${doneCount} done`');
    expect(tasksPanelSource).not.toContain("tasks ·");
    expect(tasksPanelSource).toContain('aria-haspopup="menu"');
    expect(tasksPanelSource).toContain('onSetTaskPriority(task.id, priority)');
  });
  it("rechecks task navigation ownership after rendering before scrolling", () => {
    expect(sidebarSource).toContain("isCurrent: () => boolean = () => true");
    expect(sidebarSource).toMatch(/await tick\(\);\s*if \(!isCurrent\(\) \|\| workspace !== requestWorkspace\) return;\s*const taskCard/);
  });
  it("keeps task creation, editor, deletion and drag interactions", () => {
    expect(tasksPanelSource).toContain('onclick={() => onCreate(');
    expect(tasksPanelSource).toContain('if (!busy) onEdit(task)');
    expect(tasksPanelSource).toContain('onCardDragClickConsumed()');
    expect(tasksPanelSource).toContain('onclick={() => onDeleteRequest(');
    expect(tasksPanelSource).toContain('onpointerdown={(event) => startCardDrag');
  });

  it("uses self-refreshing eligibility for the combined Git command and does not open a panel", () => {
    expect(sidebarSource).toContain('"git.commit-push": Boolean(onGitStageGenerateCommitPush) && gitAssistantReady && !gitBusy && !gitStageGenerateCommitPushBlockedReason(gitSnapshot, Boolean(gitSnapshot?.remotes.length))');
    expect(sidebarSource).toContain('"git.commit-push": () => { void onGitStageGenerateCommitPush?.(Boolean(gitSnapshot?.remotes.length)); }');
  });
  it("does not reveal panels for work commands; inspection remains separate", () => {
    const workActions = ["project.retry", "tasks.reload", "git.refresh", "git.fix-ci", "git.fetch", "git.push", "git.commit-push", "registry.refresh", "registry.push-project-resources"];
    const handlers = sidebarSource.slice(sidebarSource.indexOf("handlers: {"), sidebarSource.indexOf("const indicatorMenuController"));
    for (const id of workActions) {
      expect(handlers).toContain(`"${id}":`);
    }
    expect(handlers).not.toContain("revealIndicatorTab");
    expect(sidebarSource).toContain('"project.retry": () => { void projectRetry.retry(); }');
    expect(sidebarSource).toContain("reveal: revealIndicatorTab");
  });
  it("uses the switcher's measured minimum in both resize clamping and CSS sizing", () => {
    expect(layoutControllerSource).toContain("let projectSwitcherMinimumWidth = $state(MIN_WIDTH)");
    expect(layoutControllerSource).toContain('if (tab === "project") return Math.max(MIN_WIDTH, projectSwitcherMinimumWidth)');
    expect(sidebarSource).toContain('style:min-width={`${layoutController.renderedMinWidth}px`}');
    expect(sidebarSource).toContain("onMinimumWidthChange={layoutController.setProjectSwitcherMinimumWidth}");
  });

  it("does not let Source Control shrink below its desktop action layout", () => {
    expect(layoutControllerSource).toContain("const GIT_MIN_WIDTH = 360");
    expect(layoutControllerSource).toContain('if (tab === "git") return GIT_MIN_WIDTH');
  });

  it("lets any sidebar view grow until the main workspace reaches its minimum width", () => {
    expect(layoutControllerSource).toContain("const MIN_MAIN_WORKSPACE_WIDTH = 280");
    expect(layoutControllerSource).toContain("viewportWidth - ACTIVITY_BAR_WIDTH - MIN_MAIN_WORKSPACE_WIDTH");
    expect(layoutControllerSource).not.toContain("DEFAULT_MAX_WIDTH");
    expect(layoutControllerSource).not.toContain("SCRIPTS_MAX_WIDTH");
    expect(layoutControllerSource).toContain("SEARCH_MIN_WIDTH");
    expect(layoutControllerSource).not.toContain("sidebarMaxWidth");
  });

  it("treats the Activity Bar as one vertical keyboard toolbar", () => {
    expect(activityBarSource).toContain('role="toolbar"');
    expect(activityBarSource).toContain('aria-orientation="vertical"');
    expect(activityBarSource).toContain("[data-sidebar-tab]");
    expect(activityBarSource).not.toContain("WorkspaceProjectRail");
    expect(activityBarSource).toContain('navigateToolbar(buttons(), event)');
  });

  it("keeps the Activity Bar on the compact 30px desktop rail", () => {
    expect(layoutControllerSource).toContain("const ACTIVITY_BAR_WIDTH = 30");
    expect(activityBarSource).toContain("h-full w-[30px] shrink-0");
    expect(activityBarSource).toContain("h-10 w-full place-items-center");
    expect(activityBarSource).toContain("pt-1 pb-2");
    expect(activityBarSource).toContain("mt-auto grid h-10 w-full -translate-y-px");
  });

  it("keeps the rail's right divider visible through all selected button backgrounds", () => {
    // The 30px rail includes its 1px border; a 30px child would paint over it.
    expect(activityBarSource).toContain("border-r border-sidebar-border");
    expect(activityBarSource.match(/h-10 w-full/g)).toHaveLength(12);
    expect(activityBarSource).not.toContain("h-10 w-[30px]");
  });

  it("gates the Logs view and its keyboard stop behind the opt-in preference", () => {
    expect(activityBarSource).toContain("logsEnabled = false");
    expect(activityBarSource).toContain('SIDEBAR_TABS.filter(tab => tab !== "logs" || logsEnabled)');
    expect(sidebarSource).toContain('{#if logPreference.enabled}<LogsPanel {workspace} />{/if}');
    expect(sidebarSource).toContain('logsEnabled={logPreference.enabled}');
    expect(sidebarSource).toContain('if (activeTab === "logs") setActiveTab("tasks")');
  });

  it("restores the saved Logs tab before the asynchronous preference resolves", () => {
    expect(sidebarSource).toContain('if (isSidebarTab(savedTab)) activeTab = savedTab');
    const validator = sidebarSource.slice(sidebarSource.indexOf("function isSidebarTab("), sidebarSource.indexOf("function setActiveTab("));
    expect(validator).toContain('value === "logs"');
    expect(validator).not.toContain("logPreference.enabled");
    expect(sidebarSource).toContain('{#if logPreference.enabled}<LogsPanel {workspace} />{/if}');
  });

  it("keeps project icons independent of project colors", () => {
    expect(activityBarSource).toContain('<Folder class={["h-5 w-5", sidebarIconTone(indicators.project)]} aria-hidden="true" />');
    expect(activityBarSource).not.toContain("ProjectFolderIcon");
    expect(activityBarSource).not.toContain("projectColors");
  });

  it("shows selected Activity Bar styling only while the sidebar is expanded", () => {
    expect(activityBarSource).toContain("return activeTab === tab && !collapsed;");
    expect(activityBarSource).toContain('selected("project") ? "border-l-primary bg-background text-foreground"');
    expect(activityBarSource).toContain('selected("settings") ? "border-l-primary bg-background text-foreground"');
  });

  it("gives every expanded sidebar panel a shared close button", () => {
    expect(sidebarSource).toContain('import X from "@lucide/svelte/icons/x"');
    expect(sidebarSource).toContain("function closeActivePanel(): void");
    expect(sidebarSource).toContain("selectTab(activeTab);");
    expect(sidebarSource).toContain('title={`Close ${activeTabTitle}`}');
    expect(sidebarSource).toContain('aria-label={`Close ${activeTabTitle}`}');
    expect(sidebarSource).toContain("bg-sidebar pl-3 pr-1");
  });

  it("keeps the reusable menu navigation helper and task status popup", () => {
    expect(statusMenuControllerSource).toContain("menuFocusIndex(navigationItems, currentIndex, event.key)");
    expect(statusMenuControllerSource).toContain("menuTypeaheadFocusIndex(navigationItems, currentIndex, query)");
    expect(tasksPanelSource).toContain('role="menuitemradio"');
  });

  it("uses status-colored icons without dots or animation", () => {
    expect(activityBarSource).not.toContain("SidebarIndicatorDot");
    expect(activityBarSource).not.toContain("animate-ping");
    for (const tab of ["project", "tasks", "git", "registry", "scripts", "processes", "search", "usage", "lsp", "settings"]) {
      expect(activityBarSource).toContain(`sidebarIconTone(indicators.${tab})`);
    }
    expect(sidebarViewModelSource).toContain('registryActionId: options.registry.actionId,');
    expect(sidebarViewModelSource).not.toContain('? "background-sync"');
    expect(sidebarViewModelSource).not.toContain('? "resource-auto-push"');
  });

  it("passes the live ACP model catalog through the sidebar into Settings", () => {
    expect(navigationViewModelSource).toContain("configOptions: options.displayedConfigOptions");
    expect(sidebarViewModelSource).toContain("settingsConfigOptions: options.configOptions()");
    expect(sidebarSource).toMatch(/<SettingsPanel\b[^>]*configOptions=\{settingsConfigOptions\}/);
    expect(sidebarSource).toContain("bind:this={settingsPanel}");
    expect(navigationViewModelSource).toContain("modelPreferences: options.model.preferences");
    expect(sidebarViewModelSource).toContain("visibleModelRefs: options.modelPreferences.visibleModelRefs");
    expect(sidebarViewModelSource).toContain("rememberedThinkingByModel: options.modelPreferences.rememberedThinkingByModel");
    expect(sidebarViewModelSource).toContain("onVisibleModelsChange: options.modelPreferences.saveVisibleModelRefs");
    expect(sidebarSource).toContain("onVisibleModelsChange");
  });

  it("routes externally observed registry changes through the local-state observer", () => {
    expect(sidebarSource).toContain("const registryPoll = indicatorServiceState.poll?.registry;");
    expect(sidebarSource).toContain("registryPoll?.projectChanges");
    expect(sidebarSource).toContain("checkedAtMs === observedRegistryProjectPollAt");
    expect(sidebarSource).toContain("if (workspace !== observedWorkspace) return;");
    expect(sidebarSource).toContain("onRegistryProjectChange(artifact, reload.has(artifact))");
    expect(sidebarSource).toContain("previousStamps.get(artifact) !== stamp");
    expect(sidebarViewModelSource).toContain("onRegistryProjectChange: options.registry.observeProjectChange");
  });

  it("wires explicit Git and Registry project initialization actions", () => {
    expect(sidebarSource).toContain("uninitialized={gitUninitialized}");
    expect(sidebarSource).toContain("onInitialize={onGitInitialize}");
    expect(sidebarSource).toContain("projectInitialized={registryProjectInitialized}");
    expect(sidebarSource).toContain("onInitializeProject={onRegistryInitializeProject}");
    expect(sidebarViewModelSource).toContain("onGitInitialize: () => void options.git.initialize()");
    expect(sidebarViewModelSource).toContain("onRegistryInitializeProject: () => void options.registry.initializeProject()");
  });

  it("uses the persistent plans list without a redundant toolbar shortcut", () => {
    expect(sidebarSource).toContain('plans={projectDocuments.plans}');
    expect(sidebarSource).not.toContain('title="Browse plans"');
    expect(sidebarSource).not.toContain('aria-label="Browse plans"');
    expect(sidebarSource).toContain('title="Configure registry"');
    expect(sidebarSource).toContain('title="Refresh registry"');
  });

  it("wires Registry .pi storage and garbage cleanup through the sidebar", () => {
    expect(sidebarSource).toContain("projectPiSizeBytes={registryProjectPiSizeBytes}");
    expect(sidebarSource).toContain("projectPiCleanupBytes={registryProjectPiCleanupBytes}");
    expect(sidebarSource).toContain("projectPiCleanupAvailable={registryProjectPiCleanupAvailable}");
    expect(sidebarSource).toContain("projectPiStorageLoading={registryProjectPiStorageLoading}");
    expect(sidebarSource).toContain("projectPiStorageError={registryProjectPiStorageError}");
    expect(sidebarSource).toContain("onCleanProject={onRegistryCleanProject}");
    expect(sidebarViewModelSource).toContain("registryProjectPiSizeBytes: options.registry.projectPiSizeBytes");
    expect(sidebarViewModelSource).toContain("registryProjectPiCleanupBytes: options.registry.projectPiCleanupBytes");
    expect(sidebarViewModelSource).toContain("registryProjectPiCleanupAvailable: options.registry.projectPiCleanupAvailable");
    expect(sidebarViewModelSource).toContain("registryProjectPiStorageLoading: options.registry.projectPiStorageLoading");
    expect(sidebarViewModelSource).toContain("registryProjectPiStorageError: options.registry.projectPiStorageError");
    expect(sidebarViewModelSource).toContain("onRegistryCleanProject: () => void options.registry.cleanProject()");
  });
});
