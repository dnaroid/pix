import { invoke } from "@tauri-apps/api/core";
import { createDiagnosticLogger } from "./diagnostic-logging";

const diagnostics = createDiagnosticLogger(() => ({ workspace: "" }));
const icons = new Map<string, Promise<string | undefined>>();

/** Icon of an application bundle as a data URL. Loaded once per app; a failure is logged once. */
export function processAppIcon(appPath: string): Promise<string | undefined> {
  let icon = icons.get(appPath);
  if (!icon) {
    icon = invoke<string>("project_process_app_icon", { appPath }).then(
      (png) => `data:image/png;base64,${png}`,
      (error: unknown) => {
        diagnostics.warn("frontend:process-icon", error);
        return undefined;
      },
    );
    icons.set(appPath, icon);
  }
  return icon;
}
