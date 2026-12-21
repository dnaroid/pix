<script lang="ts">
  import type { ComponentProps } from "svelte";
  import WorkspaceSidebar from "./WorkspaceSidebar.svelte";
  import type { ProjectViewMemory } from "../app/project-view-memory";

  export type DesktopSidebarHandle = {
    revealProjectEntry: (path: string) => Promise<void>;
    openTasksPanel: (taskId?: string, isCurrent?: () => boolean) => Promise<void>;
    openSettingsSection: (id: string) => Promise<void>;
    openSettingsField: (section: string, fieldId: string) => Promise<void>;
    openGitPanel: (isCurrent?: () => boolean) => void;
    refreshLaunchCommands: () => void;
    refreshProjectSetup: () => void;
    openWikiChecks: () => Promise<void>;
    openWikiConflicts: () => Promise<void>;
    closeProjectSwitcher: () => void;
  };

  let {
    props,
    view,
    instance = $bindable(null),
  }: {
    props: ComponentProps<typeof WorkspaceSidebar>;
    view: ProjectViewMemory;
    instance?: DesktopSidebarHandle | null;
  } = $props();
</script>

{#key view}
  <WorkspaceSidebar bind:this={instance} {...props} {view} />
{/key}
