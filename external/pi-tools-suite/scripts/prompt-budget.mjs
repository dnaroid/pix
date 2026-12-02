#!/usr/bin/env node
// Measure the persistent prompt budget (system sections + declared tool schemas)
// from a persisted Pi session. Usage:
//   node scripts/prompt-budget.mjs [session.jsonl | sessions-dir] [--json] [--prompt-file <system-prompt.txt>]
// Without a path, the newest session of the current working directory is used.
// Forced before_agent_start blocks (skills, agent strategy, Desktop guidance) are
// not persisted in sessions; pass --prompt-file with a captured provider system
// prompt to measure the full text that reaches the provider.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const args = process.argv.slice(2);
const json = args.includes("--json");
const promptFileIndex = args.indexOf("--prompt-file");
const promptFile = promptFileIndex >= 0 ? args[promptFileIndex + 1] : undefined;
const positional = args.filter((arg, index) => !arg.startsWith("--") && (promptFileIndex < 0 || index !== promptFileIndex + 1));

function defaultSessionsDir() {
  const slug = `--${process.cwd().replace(/^\//, "").replaceAll("/", "-")}--`;
  return path.join(os.homedir(), ".pi", "agent", "sessions", slug);
}

function resolveSessionFile(target) {
  const resolved = target ?? defaultSessionsDir();
  if (!fs.existsSync(resolved)) throw new Error(`Session path not found: ${resolved}`);
  if (fs.statSync(resolved).isFile()) return resolved;
  const files = fs.readdirSync(resolved)
    .filter((name) => name.endsWith(".jsonl"))
    .map((name) => path.join(resolved, name))
    .sort((a, b) => fs.statSync(b).mtimeMs - fs.statSync(a).mtimeMs);
  if (files.length === 0) throw new Error(`No .jsonl sessions in ${resolved}`);
  return files[0];
}

function firstSystemMessage(file) {
  for (const line of fs.readFileSync(file, "utf8").split("\n")) {
    if (!line.includes('"role":"system"')) continue;
    const entry = JSON.parse(line);
    if (entry?.message?.role === "system") return entry.message;
  }
  throw new Error(`No system message in ${file}`);
}

const size = (value) => (typeof value === "string" ? value.length : JSON.stringify(value ?? "").length);

const file = resolveSessionFile(positional[0]);
const system = firstSystemMessage(file);
const sections = Object.entries(system.sections ?? {})
  .map(([name, value]) => ({ name, chars: size(value) }))
  .sort((a, b) => b.chars - a.chars);
const tools = (Array.isArray(system.toolsAdded) ? system.toolsAdded : [])
  .map((tool) => ({
    name: tool.name,
    description: size(tool.description ?? ""),
    parameters: size(tool.parameters ?? {}),
    total: size(tool),
  }))
  .sort((a, b) => b.total - a.total);
const sectionTotal = sections.reduce((sum, item) => sum + item.chars, 0);
const toolTotal = tools.reduce((sum, item) => sum + item.total, 0);
const promptFileChars = promptFile ? fs.readFileSync(promptFile, "utf8").length : undefined;
const report = {
  session: file,
  sections,
  sectionTotal,
  tools,
  toolTotal,
  toolDescriptionTotal: tools.reduce((sum, item) => sum + item.description, 0),
  toolParameterTotal: tools.reduce((sum, item) => sum + item.parameters, 0),
  persistedTotal: sectionTotal + toolTotal,
  ...(promptFileChars === undefined ? {} : { promptFile, promptFileChars, providerTotal: promptFileChars + toolTotal }),
  approxTokens: Math.round(((promptFileChars ?? sectionTotal) + toolTotal) / 4),
};

if (json) {
  console.log(JSON.stringify(report, null, 2));
} else {
  const row = (label, value, extra = "") => console.log(`${label.padEnd(28)}${String(value).padStart(8)}${extra}`);
  console.log(`session: ${file}\n\n# sections`);
  for (const item of sections) row(item.name, item.chars);
  row("= sections total", sectionTotal);
  console.log("\n# tools (total / description / parameters)");
  for (const item of tools) row(item.name, item.total, `  ${String(item.description).padStart(6)} ${String(item.parameters).padStart(6)}`);
  row(`= tools total (${tools.length})`, toolTotal, `  ${String(report.toolDescriptionTotal).padStart(6)} ${String(report.toolParameterTotal).padStart(6)}`);
  console.log("");
  row("persisted total", report.persistedTotal);
  if (promptFileChars !== undefined) {
    row("provider system prompt", promptFileChars);
    row("provider total", report.providerTotal);
  }
  row("~tokens (chars/4)", report.approxTokens);
}
