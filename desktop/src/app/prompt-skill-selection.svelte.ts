import type { AvailableCommand } from "@agentclientprotocol/sdk";
import { sessionSkillOptions } from "../lib/session-skills";

export function createPromptSkillSelection(options: {
  draftKey: () => string;
  sessionId: () => string | null;
  commands: (sessionId: string) => readonly AvailableCommand[];
}) {
  const catalog = $derived.by(() => {
    const sessionId = options.sessionId();
    return sessionId ? sessionSkillOptions(options.commands(sessionId)) : [];
  });
  let selection = $state.raw<{ owner: string; name: string }>();
  const current = $derived(selection?.owner === options.draftKey() ? selection : undefined);
  $effect.pre(() => {
    if (selection && !current) selection = undefined;
  });

  return {
    get catalog() { return catalog; },
    get current() { return current; },
    available: (name: string) => catalog.some((option) => option.value === name),
    choose(sessionId: string, name: string) {
      if (sessionId !== options.sessionId() || !catalog.some((option) => option.value === name)) return false;
      selection = { owner: options.draftKey(), name };
      return true;
    },
    clear(expected = current) {
      if (expected === current) selection = undefined;
    },
  };
}
