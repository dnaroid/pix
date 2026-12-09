import type { AvailableCommand } from "@agentclientprotocol/sdk";
import { sessionSkillOptions } from "../lib/session-skills";

export type PromptSkillSelection = { readonly owner: string; readonly names: readonly string[] };

export function createPromptSkillSelection(options: {
  draftKey: () => string;
  sessionId: () => string | null;
  commands: (sessionId: string) => readonly AvailableCommand[];
  draftSkills?: () => readonly { name: string; description: string }[] | undefined;
  openDraftOwner?: () => string | undefined;
}) {
  const catalog = $derived.by(() => {
    const sessionId = options.sessionId();
    if (sessionId) return sessionSkillOptions(options.commands(sessionId));
    return sessionSkillOptions((options.draftSkills?.() ?? []).map(({ name, description }) => ({
      name: `skill:${name}`, description, _meta: { "pix.commandSource": "skill" },
    })));
  });
  let selection = $state.raw<PromptSkillSelection>();
  let draftSelection = $state.raw<PromptSkillSelection>();
  const draftOwner = $derived(options.openDraftOwner?.());
  const current = $derived.by(() => {
    if (options.sessionId() !== null) return selection?.owner === options.draftKey() ? selection : undefined;
    return draftSelection?.owner === draftOwner ? draftSelection : undefined;
  });
  $effect.pre(() => {
    if (selection && selection.owner !== options.draftKey()) selection = undefined;
    if (draftSelection && draftSelection.owner !== draftOwner) draftSelection = undefined;
  });

  function set(names: readonly string[]) {
    if (options.sessionId() !== null) selection = names.length ? { owner: options.draftKey(), names } : undefined;
    else if (draftOwner) draftSelection = names.length ? { owner: draftOwner, names } : undefined;
  }

  return {
    get catalog() { return catalog; },
    get current() { return current; },
    available: (name: string) => catalog.some((option) => option.value === name),
    /** Adds a skill to the draft, or removes it when already staged. */
    toggle(sessionId: string | null, name: string) {
      if (sessionId !== options.sessionId() || !catalog.some((option) => option.value === name)) return false;
      const names = current?.names ?? [];
      set(names.includes(name) ? names.filter((entry) => entry !== name) : [...names, name]);
      return true;
    },
    remove(name: string) {
      if (current?.names.includes(name)) set(current.names.filter((entry) => entry !== name));
    },
    clear(expected = current) {
      if (expected === current) set([]);
    },
  };
}
