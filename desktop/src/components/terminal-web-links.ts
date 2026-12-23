import { createDiagnosticLogger } from "../lib/diagnostic-logging";
import { openExternalHref } from "../lib/external-links";

const diagnostics = createDiagnosticLogger(() => ({ workspace: "" }));

export async function activateTerminalWebLink(event: MouseEvent, uri: string): Promise<void> {
  if (!event.metaKey || event.button !== 0 || !/^https?:\/\//i.test(uri)) return;

  try {
    await openExternalHref(uri);
  } catch {
    // Terminal URLs can contain credentials or tokens; don't log the URL or opener error.
    diagnostics.warn("frontend:terminal-link", "Could not open terminal link in the browser");
  }
}
