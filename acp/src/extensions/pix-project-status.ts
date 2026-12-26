import { lstat, realpath } from "node:fs/promises";
import { dirname, join } from "node:path";
import { initializedProjectWiki, projectWikiLocation } from "../knowledge/wiki-findings-scan.js";
import type { SemanticEmbeddingConfig } from "../search/semantic-config.js";
import { readWorkspaceConfig } from "../search/source-policy.js";
import { embeddingDestination, readSettings } from "./pix-project-settings.js";

/** Nearest folder with Git metadata, the project itself included. */
async function gitRoot(root: string): Promise<string | undefined> {
  for (let folder = root; ; folder = dirname(folder)) {
    if (await lstat(join(folder, ".git")).then(() => true, () => false)) return folder;
    if (dirname(folder) === folder) return undefined;
  }
}

function gitState(root: string, repository: string | undefined): string {
  if (!repository) return "none";
  return repository === root ? "initialized" : `inside the repository at ${repository}`;
}

/** Every Desktop panel with its project state and the action that sets it up. */
export async function projectStatus(cwd: string, embedding: SemanticEmbeddingConfig | undefined) {
  const settings = readSettings(await readWorkspaceConfig(cwd));
  const root = await realpath(cwd);
  const [location, wiki, repository] = await Promise.all([projectWikiLocation(cwd), initializedProjectWiki(cwd), gitRoot(root)]);
  return {
    project: root,
    panels: {
      "Project": { color: settings.color, logo: settings.icon, setup: "configure color; generate-logo" },
      "Work": { projectTasks: settings.projectTasks, setup: "configure projectTasks: gives agents the project_tasks tool for this panel's tasks" },
      "Wiki": { initialized: wiki !== undefined, index: location.indexPath, autoCheck: settings.wiki.autoCheck, setup: "init-wiki; configure wiki. autoCheck also needs the knowledge search source" },
      "Source Control": {
        git: gitState(root, repository),
        setup: "init-git: creates the repository and default .gitignore entries",
      },
      "Search Indexes": {
        sources: settings.searchSources,
        embeddings: embedding ? { model: embedding.model, sendsTextTo: embeddingDestination(embedding) ?? "this machine" } : "not configured: text search only",
        setup: "configure searchSources: enables project_search for agents",
      },
      "Launch Commands": { commands: settings.launchCommands.map(({ name, command }) => ({ name, command })), setup: "configure launchCommands" },
      "Registry": { setup: "registry-list; registry-install" },
    },
    notConfigurable: "Processes, Usage, Language Servers, Logs and Settings have no project setup here; models, embeddings and other global options are changed by the user in Settings.",
  };
}
