import { beforeEach, describe, expect, it, vi } from "vitest";
import { openUrl } from "@tauri-apps/plugin-opener";
import { activateTerminalWebLink } from "./terminal-web-links";

const { warn } = vi.hoisted(() => ({ warn: vi.fn() }));
vi.mock("../lib/diagnostic-logging", () => ({ createDiagnosticLogger: () => ({ warn }) }));
vi.mock("@tauri-apps/plugin-opener", () => ({ openUrl: vi.fn() }));

function click(metaKey: boolean, button = 0): MouseEvent {
  return { metaKey, button } as MouseEvent;
}

describe("terminal web link activation", () => {
  beforeEach(() => {
    vi.mocked(openUrl).mockReset().mockResolvedValue(undefined);
    warn.mockClear();
  });

  it.each(["http://localhost:5173/", "https://example.com/path?key=value#section"])("opens %s on a primary Cmd-click", async (uri) => {
    await activateTerminalWebLink(click(true), uri);
    expect(openUrl).toHaveBeenCalledExactlyOnceWith(uri);
  });

  it("ignores plain clicks, non-primary clicks, and non-web or invalid URLs", async () => {
    await activateTerminalWebLink(click(false), "https://example.com/");
    await activateTerminalWebLink(click(true, 2), "https://example.com/");
    for (const uri of ["javascript:alert(1)", "mailto:me@example.com", "file:///tmp/test", "https://"]) {
      await activateTerminalWebLink(click(true), uri);
    }
    expect(openUrl).not.toHaveBeenCalled();
  });

  it("reports an opener failure without including the URL or original error", async () => {
    vi.mocked(openUrl).mockRejectedValueOnce(new Error("secret"));
    await activateTerminalWebLink(click(true), "https://example.com/?token=secret");
    expect(warn).toHaveBeenCalledExactlyOnceWith("frontend:terminal-link", "Could not open terminal link in the browser");
  });
});
