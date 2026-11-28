import type { AvailableCommand } from "@agentclientprotocol/sdk";
import { parseDesktopTerminalCommand } from "./terminal-commands";
import type { TranscriptItem } from "./transcript-types";

export type SessionSkillsResult = { names: string[]; source: "file" | "chat" | "error" };
export type FindSessionSkills = (sessionId: string, signal: AbortSignal) => Promise<SessionSkillsResult>;
export type SessionSkillPicker = {
  options: ReturnType<typeof sessionSkillOptions>;
  selected?: string;
  choose: (name: string) => void;
};

export function sessionSkillOptions(commands: readonly AvailableCommand[]) {
  const skills = new Map<string, { value: string; label: string; description: string }>();
  for (const command of commands) {
    if (command._meta?.["pix.commandSource"] !== "skill") continue;
    const name = /^\/?skill:([^\s]+)$/.exec(command.name)?.[1];
    if (name && !skills.has(name)) skills.set(name, { value: name, label: name, description: command.description });
  }
  return [...skills.values()].sort((a, b) => a.label.localeCompare(b.label));
}

/** Explicit slash and shell commands retain their normal behavior. */
export function canApplyPromptSkill(text: string): boolean {
  return !text.trimStart().startsWith("/") && !parseDesktopTerminalCommand(text);
}

/** Collect observed loads from the transcript already in memory, in transcript order. */
export function loadedSessionSkills(items: readonly TranscriptItem[]): string[] {
  const names = new Set<string>();
  for (const item of items) {
    if (item.type === "tool") {
      if (item.status === "completed" && item.skillName) names.add(item.skillName);
    } else if (item.role === "user" && !item.localOnly && item.text.startsWith('<skill name="')) {
      // Pi's expanded /skill command, not an unexpanded command typed in the composer.
      const name = /^<skill name="([^"\r\n]+)" location="[^"\r\n]+">\n/.exec(item.text)?.[1];
      if (name && item.text.includes("\n</skill>")) names.add(name);
    }
  }
  return [...names];
}
