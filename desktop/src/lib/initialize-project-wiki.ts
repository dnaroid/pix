import { invoke } from "@tauri-apps/api/core";
import { STARTER_WIKI_INDEX } from "../../../acp/src/knowledge/starter-wiki";
import type { ProjectWikiConfig } from "./project-wiki";

export { STARTER_WIKI_INDEX };

export async function initializeProjectWiki(
  workspace: string,
  config: ProjectWikiConfig,
  assertCurrent: () => void,
  send: <T>(command: string, args: Record<string, unknown>) => Promise<T> = invoke,
): Promise<void> {
  const directory = config.indexPath.slice(0, config.indexPath.lastIndexOf("/"));
  let parent = "";
  for (const name of directory.split("/")) {
    const path = parent ? `${parent}/${name}` : name;
    const exists = await send<boolean>("project_directory_exists", { workspace, path });
    assertCurrent();
    if (!exists) {
      await send("create_project_entry", { workspace, parent: parent || null, name, kind: "directory" });
      assertCurrent();
    }
    parent = path;
  }
  const indexExists = await send<boolean>("project_file_exists", { workspace, path: config.indexPath });
  assertCurrent();
  if (!indexExists) {
    await send("create_project_entry", {
      workspace, parent, name: config.indexPath.slice(parent.length + 1), kind: "file",
      initialContent: STARTER_WIKI_INDEX,
    });
    assertCurrent();
  }
}
