import { describe, expect, it } from "vitest";
import { render } from "svelte/server";
import RegistryCatalog from "./RegistryCatalog.svelte";
import { registryStatusImpliedByTab, type RegistryItem, type RegistrySnapshot } from "../lib/registry";

const contextCommands = ["pdf", "context7", "simplify"].map((name) => ({
  name: `skill:${name}`, description: `${name} session description`,
  _meta: { "pix.commandSource": "skill" },
}));

function catalog(snapshot?: RegistrySnapshot, loading = false, commands = contextCommands): string {
  return render(RegistryCatalog, { props: {
    snapshot, loading, contextCommands: commands,
    remoteDisabled: false, actionId: null, diff: undefined,
    onAction: () => {}, onDiff: () => {}, onFile: () => {},
  } }).body;
}

describe("RegistryCatalog session skills", () => {
  it("shows session skills beside the live catalog", () => {
    const html = catalog({ version: 1, configured: true, branch: "main", checkedAt: "now", items: [] });
    expect(html).not.toContain("Preview migration");
    expect(html).toContain(">Loaded<");
  });

  it("offers selection for linked resources and shows per-item errors", () => {
    const html = catalog({
      version: 1, configured: true, branch: "main", checkedAt: "now", generation: "a".repeat(64),
      items: [{ id: "agent:helper", type: "agent", name: "helper", status: "up-to-date",
        statusLabel: "LINK: OK", icon: "·", local: true, remote: true, actions: [] }],
      batch: [{ id: "agent:helper", error: "Review again" }],
    });
    expect(html).toContain("Select helper for unlink");
    expect(html).not.toContain("Bulk Registry actions");
    expect(html).toContain("agent:helper: Review again");
  });

  it("offers no link selection for session skills without a project copy", () => {
    const html = catalog({
      version: 1, configured: true, branch: "main", checkedAt: "now", generation: "a".repeat(64), linksEnabled: true,
      items: [{ id: "skill:pdf", type: "skill", name: "pdf", status: "not-installed",
        statusLabel: "NOT INSTALLED", icon: "·", local: false, remote: true, actions: ["install"] }],
    });
    expect(html).toContain(">pdf<");
    expect(html).not.toContain("Select pdf for");
  });

  it("omits statuses the tab already implies and keeps the rest", () => {
    const base: RegistryItem = { id: "skill:one", type: "skill", name: "one", status: "up-to-date",
      statusLabel: "LINK: OK", icon: "·", local: true, remote: true, actions: [] };
    const html = catalog({ version: 1, configured: true, branch: "main", checkedAt: "now", items: [
      base,
      { ...base, id: "skill:two", name: "two", statusLabel: "UPDATE", status: "update-available" },
    ] }, false, []);
    expect(html.match(/>Installed</g)).toHaveLength(1); // the tab itself
    expect(html).toContain("one: Installed — Linked to the shared library");
    expect(html).toContain(">Update available<");

    const remote: RegistryItem = { ...base, statusLabel: "NOT INSTALLED", status: "not-installed", local: false };
    expect(registryStatusImpliedByTab(remote)).toBe(true);
    expect(registryStatusImpliedByTab({ ...remote, status: "missing-local" })).toBe(false);
    expect(registryStatusImpliedByTab({ ...remote, inContext: true })).toBe(false);
    expect(registryStatusImpliedByTab({ ...base, statusLabel: "LINK: BROKEN" })).toBe(false);
  });

  it("moves history into the overflow menu, even for resources without other actions", () => {
    const item: RegistryItem = { id: "agent:helper", type: "agent", name: "helper", status: "up-to-date",
      statusLabel: "LINK: OK", icon: "·", local: true, remote: true, actions: [] };
    const snapshot: RegistrySnapshot = { version: 1, configured: true, branch: "main", checkedAt: "now", items: [item] };
    const html = catalog(snapshot);
    expect(html).toContain("More actions: helper");
    expect(html).not.toContain(">History<");
    expect(catalog({ ...snapshot, items: [{ ...item, remote: false }] })).not.toContain("More actions: helper");
    // A readable definition file alone is enough for the menu.
    expect(catalog({ ...snapshot, items: [{ ...item, remote: false, path: "/p/helper.md", originalPath: "/p/helper.md" }] }))
      .toContain("More actions: helper");
  });

  it("pins global skills as always loaded and leaves project skills unpinned", () => {
    const scoped = (name: string, scope: string) => ({ name: `skill:${name}`, description: name,
      _meta: { "pix.commandSource": "skill", "pix.skillScope": scope } });
    const html = catalog(undefined, false, [scoped("pdf", "user"), scoped("local", "project")]);
    expect(html.match(/>Always loaded</g)).toHaveLength(1);
    expect(html).toContain("Global user skill, available in every project. Not managed by Registry.");
    expect(html.match(/>Loaded</g)).toHaveLength(1);
    expect(html.match(/>External</g)).toHaveLength(1);
  });

  it("counts only installed, published, one-sided changes in the bulk actions", () => {
    const html = catalog({
      version: 1, configured: true, branch: "main", checkedAt: "now",
      items: (["update-available", "update-available", "local-changes", "diverged", "missing-local", "local-only"] as const)
        .map((status, index) => ({
          id: `skill:${index}`, type: "skill", name: `example-${index}`, status,
          statusLabel: status, icon: "·", local: status !== "missing-local",
          remote: status !== "local-only", actions: [],
        })),
    });
    expect(html).toMatch(/Pull all\s*<span[^>]*>2<\/span>/);
    expect(html).toMatch(/Push all\s*<span[^>]*>1<\/span>/);
  });

  it("renders all session skills even when only one is in the Registry", () => {
    const html = catalog({
      version: 1, configured: true, branch: "main", checkedAt: "now",
      items: [{
        id: "skill:pdf", type: "skill", name: "pdf", status: "not-installed",
        statusLabel: "NOT INSTALLED", icon: "·", local: false, remote: true, actions: ["install"],
      }],
    });
    for (const name of ["pdf", "context7", "simplify"]) {
      expect(html).toContain(`title="${name}"`);
    }
    expect(html.match(/>Loaded</g)).toHaveLength(3);
    expect(html.match(/>External</g)).toHaveLength(2);
    expect(html).toContain('title="Available to the active session; not managed by Registry."');
    expect(html.match(/Published · Global/g)).toHaveLength(1);
    expect(html).not.toContain("Local only");
    expect(html).not.toContain("Only in this project");
    expect(html).not.toContain("Install here");
  });

  it.each([false, true])("renders session-only skills before Registry data arrives (loading=%s)", (loading) => {
    const html = catalog(undefined, loading);
    expect(html.match(/>Loaded</g)).toHaveLength(3);
    expect(html.match(/>External</g)).toHaveLength(3);
    expect(html).toContain("context7 session description");
    expect(html).not.toContain("Registry data is not loaded yet");
    expect(html).not.toContain("Checking registry…");
    expect(html).not.toContain("Published ·");
    expect(html).not.toContain("Only in this project");
    expect(html).not.toContain("More actions");
  });

  it("does not retain session-only skills when the session command list is cleared", () => {
    const html = catalog(undefined, false, []);
    expect(html).not.toContain(">Loaded<");
    expect(html).not.toContain(">External<");
    expect(html).toContain("Registry data is not loaded yet");
  });

  it("does not mark Registry-managed project copies as external", () => {
    const html = catalog({
      version: 1, configured: false, branch: "main", checkedAt: "now",
      items: contextCommands.map((command) => ({
        id: command.name, type: "skill", name: command.name.replace("skill:", ""),
        status: "local-only", statusLabel: "LOCAL", icon: "·",
        local: true, remote: false, actions: [],
      })),
    });
    expect(html.match(/aria-label="Local only — [^"]*Available to the active session\."/g)).toHaveLength(3);
    expect(html).not.toContain(">External<");
    expect(html).not.toContain("not managed by Registry");
  });
});
