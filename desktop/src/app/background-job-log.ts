import { workspaceRelativePath } from "../lib/background-jobs";
import type { DesktopViewModelServicesOptions } from "./desktop-view-model-service-options";

/** Open a job log in Preview: as a project file when it lives in the workspace. */
export function openBackgroundJobLog(
  options: Pick<DesktopViewModelServicesOptions, "workspace" | "project">,
  path: string,
): void {
  const relative = workspaceRelativePath(options.workspace(), path);
  if (relative) void options.project.preview.openProjectFile(relative, "push");
  else void options.project.preview.openLocalFile(path, "push");
}
