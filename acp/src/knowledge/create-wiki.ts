import { lstat, mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { STARTER_WIKI_INDEX } from "./starter-wiki.js";
import { initializedProjectWiki, projectWikiLocation } from "./wiki-findings-scan.js";

/** Creates the configured Wiki home page. Existing files are never replaced and symlinked folders are refused. */
export async function createProjectWiki(cwd: string): Promise<{ created: boolean; indexPath: string }> {
  const existing = await initializedProjectWiki(cwd);
  if (existing) return { created: false, indexPath: existing.indexPath };
  const { root, indexPath } = await projectWikiLocation(cwd);
  let folder = root;
  for (const name of indexPath.split("/").slice(0, -1)) {
    folder = join(folder, name);
    await mkdir(folder).catch((error: NodeJS.ErrnoException) => { if (error.code !== "EEXIST") throw error; });
    if (!(await lstat(folder)).isDirectory()) throw new Error(`${folder} is not a regular folder.`);
  }
  await writeFile(join(root, indexPath), STARTER_WIKI_INDEX, { flag: "wx" });
  return { created: true, indexPath };
}
