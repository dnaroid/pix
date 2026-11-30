<script lang="ts">
  import { agentToolNames, type AgentToolSelection } from "../lib/project-agent-tools";
  let { value = $bindable(), disabled = false }: { value: AgentToolSelection; disabled?: boolean } = $props();
</script>
<fieldset {disabled} class="space-y-1.5 text-xs disabled:opacity-60">
  <legend class="mb-1 font-medium">Agent tools</legend>
  {#each agentToolNames as name (name)}
    <label class="flex items-center gap-2"><input type="checkbox" checked={value[name] === true}
      onchange={event => value = { ...value, [name]: event.currentTarget.checked }} /> {name}</label>
  {/each}
  <p class="text-muted-foreground">Include in the agent’s default tool list. Does not enable indexing. project_search is available while any search source is enabled; wiki_conflicts while the project Wiki exists.</p>
</fieldset>
