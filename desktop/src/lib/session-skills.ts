import type { AvailableCommand } from "@agentclientprotocol/sdk";
import { parseDesktopTerminalCommand } from "./terminal-commands";
import type { TranscriptItem } from "./transcript-types";

export type SessionSkillsResult = { names: string[]; source: "file" | "chat" | "error" };
export type FindSessionSkills = (sessionId: string, signal: AbortSignal) => Promise<SessionSkillsResult>;
export type SessionSkillPicker = {
  options: ReturnType<typeof sessionSkillOptions>;
  selected?: readonly string[];
  toggle?: (name: string) => boolean;
};

/** Maps the sessionless draft skill catalogue to ACP slash-command entries. */
export function draftSkillCommands(
  skills: readonly { name: string; description: string }[] | undefined,
): AvailableCommand[] {
  return (skills ?? []).map(({ name, description }) => ({
    name: `skill:${name}`, description, _meta: { "pix.commandSource": "skill" },
  }));
}

export function sessionSkillOptions(commands: readonly AvailableCommand[]) {
  const skills = new Map<string, { value: string; label: string; description: string }>();
  for (const command of commands) {
    if (command._meta?.["pix.commandSource"] !== "skill") continue;
    const name = /^\/?skill:([^\s]+)$/.exec(command.name)?.[1];
    if (name && !skills.has(name)) skills.set(name, { value: name, label: name, description: command.description });
  }
  return [...skills.values()].sort((a, b) => a.label.localeCompare(b.label));
}

export function sessionSkillRows(options: SessionSkillPicker["options"], loadedNames: readonly string[], query: string) {
  const loaded = new Set(loadedNames);
  const names = new Set(options.map(({ value }) => value));
  const entries = options.map(({ value: name, description }) => ({ name, description, loaded: loaded.has(name) }));
  for (const name of loaded) {
    if (!names.has(name)) entries.push({ name, description: "", loaded: true });
  }
  const filter = query.trim().toLowerCase();
  // Skills already in context stay on top; each group remains alphabetical.
  return entries
    .filter(({ name, description }) => name.toLowerCase().includes(filter) || description.toLowerCase().includes(filter))
    .sort((a, b) => Number(b.loaded) - Number(a.loaded) || a.name.localeCompare(b.name));
}

/** Leading `/skill:` invocations Desktop sends for staged skills, before the message text. */
export function skillCommandText(names: readonly string[], text: string, hasAttachments: boolean): string {
  // Pi separates the names from arguments at a literal space; ACP may append
  // file links after the text block even when the draft is empty.
  const commands = names.map((name) => `/skill:${name}`).join(" ");
  return `${commands}${text || hasAttachments ? ` ${text}` : ""}`;
}

/** Names of the consecutive expanded `<skill>` blocks that open a user message. */
export function expandedSkillNames(text: string): string[] {
  const names: string[] = [];
  let rest = text;
  for (;;) {
    const match = /^<skill name="([^"\r\n]+)" location="[^"\r\n]+">\n/.exec(rest);
    const end = match ? rest.indexOf("\n</skill>") : -1;
    if (!match || end < 0) return names;
    names.push(match[1]!);
    rest = rest.slice(end + "\n</skill>".length);
    if (!rest.startsWith("\n\n<skill name=\"")) return names;
    rest = rest.slice(2);
  }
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
    } else if (item.role === "user" && !item.localOnly) {
      // Expanded /skill commands, not unexpanded commands typed in the composer.
      for (const name of expandedSkillNames(item.text)) names.add(name);
    }
  }
  return [...names];
}
