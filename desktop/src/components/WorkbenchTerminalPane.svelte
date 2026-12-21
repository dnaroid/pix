<script lang="ts">
  import { onMount } from "svelte";
  import { createPackageScriptsController } from "./package-scripts-controller.svelte";
  import TerminalSessionsPane, { type TerminalSurfaceHandle } from "./TerminalSessionsPane.svelte";

  import type { TerminalMemory } from "../app/project-view-memory";

  let { workspace, selection }: { workspace: string; selection?: TerminalMemory } = $props();

  let terminalView = $state<TerminalSurfaceHandle | null>(null);
  const controller = createPackageScriptsController({
    workspace: () => workspace,
    selection: () => selection,
    terminalView: () => terminalView,
  });
  const terminals = $derived(controller.terminals);
  const activeTerminalId = $derived(controller.activeTerminalId);
  const activeTerminal = $derived(controller.activeTerminal);
  const loading = $derived(controller.loading);
  const error = $derived(controller.error);
  const startingScript = $derived(controller.startingScript);
  const terminalActionId = $derived(controller.terminalActionId);

  onMount(controller.start);

  export async function openTerminal(command: string): Promise<void> {
    if (controller.startingScript || controller.terminalActionId) throw new Error("Terminal is busy. Try again.");
    await controller.openShellTerminal(command);
    if (controller.error) throw new Error(controller.error);
  }
</script>

<section class="relative h-full min-h-0 min-w-0 w-full overflow-hidden bg-code" aria-label="Terminal">
  <TerminalSessionsPane
    screenOwner={controller.screenOwner}
    {workspace}
    {terminals}
    {activeTerminalId}
    {activeTerminal}
    {loading}
    {error}
    {startingScript}
    {terminalActionId}
    bind:terminalView
    onSelectTerminal={controller.selectTerminal}
    onOpenShellTerminal={controller.openShellTerminal}
    onWriteTerminal={controller.writeTerminal}
    onResizeTerminal={controller.resizeTerminal}
    onStopTerminal={(terminal) => controller.stopProcess(terminal.id)}
    onRestartTerminal={(terminal) => controller.restartProcess(terminal.id)}
    onCloseTerminal={controller.closeTerminal}
    isTerminalBusy={controller.isTerminalBusy}
  />
</section>
