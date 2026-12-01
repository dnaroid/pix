import type { AvailableCommand } from "@agentclientprotocol/sdk";
import { sessionSkillOptions } from "../lib/session-skills";

export type PromptSkillSelection = { readonly owner: string; readonly names: readonly string[] };

export function createPromptSkillSelection(options: {
  draftKey: () => string;
  sessionId: () => string | null;
  commands: (sessionId: string) => readonly AvailableCommand[];
}) {
  const catalog = $derived.by(() => {
    const sessionId = options.sessionId();
    return sessionId ? sessionSkillOptions(options.commands(sessionId)) : [];
  });
  let selection = $state.raw<PromptSkillSelection>();
  const current = $derived(selection?.owner === options.draftKey() ? selection : undefined);
  $effect.pre(() => {
    if (selection && !current) selection = undefined;
  });

  function set(names: readonly string[]) {
    selection = names.length ? { owner: options.draftKey(), names } : undefined;
  }

  return {
    get catalog() { return catalog; },
    get current() { return current; },
    available: (name: string) => catalog.some((option) => option.value === name),
    /** Adds a skill to the draft, or removes it when already staged. */
    toggle(sessionId: string, name: string) {
      if (sessionId !== options.sessionId() || !catalog.some((option) => option.value === name)) return false;
      const names = current?.names ?? [];
      set(names.includes(name) ? names.filter((entry) => entry !== name) : [...names, name]);
      return true;
    },
    remove(name: string) {
      if (current?.names.includes(name)) set(current.names.filter((entry) => entry !== name));
    },
    clear(expected = current) {
      if (expected === current) selection = undefined;
    },
  };
}
