import { describe, expect, it } from "vitest";
import switcherSource from "./ProjectSwitcher.svelte?raw";
import contextSource from "./ProjectSwitcherContextMenu.svelte?raw";
import railSource from "./WorkspaceProjectRail.svelte?raw";

describe("ProjectSwitcher project opening actions", () => {
  it("exposes project-specific removal and Finder actions with keyboard dismissal", () => {
    expect(switcherSource).toContain("data-project-path={project}");
    expect(switcherSource).toContain("onRemove={onRemoveProject} onOpenInFinder={onOpenProjectInFinder}");
    expect(contextSource).toContain("Remove from recent projects");
    expect(contextSource).toContain("Open in Finder");
    expect(contextSource).toContain('event.key === "ContextMenu"');
    expect(contextSource).toContain('event.key === "Escape"');
    expect(contextSource).toContain("target !== request");
    expect(contextSource).toContain("onDestroy(() => close())");
  });
  it("filters projects through a focused search field without intercepting text editing", () => {
    expect(switcherSource).toContain('aria-label="Search projects"');
    expect(switcherSource).toContain("searchRecentProjects(recentProjects, searchQuery)");
    expect(switcherSource).toContain("{#each filteredProjects as project");
    expect(switcherSource).toContain('searchQuery = ""');
    expect(switcherSource).toContain("searchInput?.focus()");
    expect(switcherSource).toContain('if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;');
    expect(switcherSource).toContain("No matching projects");
  });

  it("fits eight 44px project rows plus padding while respecting available window height", () => {
    expect(switcherSource).not.toContain("max-h-[358px]");
    expect(switcherSource).toContain("grid h-11");
    expect(switcherSource).toContain("[data-status-bar]");
    expect(switcherSource).toContain("bottom - menu.getBoundingClientRect().top");
    expect(switcherSource).toContain("onresize={updateMenuHeight}");
    expect(switcherSource).not.toContain("46vh");
  });
  it("stretches each project row to the list width", () => {
    // WebKit lays out a `display: grid` button as inline-grid, which otherwise shrink-wraps the row.
    expect(switcherSource).toContain('"grid h-11 w-full min-w-0');
  });
  it("opens folders only in the current window, without new-window actions", () => {
    expect(switcherSource).toContain("onChooseWorkspace");
    expect(switcherSource).toContain("onclick={chooseWorkspace}");
    expect(switcherSource).toContain("Open folder…");
    expect(switcherSource).not.toContain("Open folder in new window…");
    expect(switcherSource).not.toContain("InNewWindow");
    expect(switcherSource).not.toContain("ExternalLink");
    expect(switcherSource).not.toContain("in a new window");
  });

  it("signals unavailable current-window actions with the cursor instead of dimming project choices", () => {
    expect(switcherSource).toContain("currentWindowDisabled");
    expect(switcherSource).toContain("disabled={currentWindowDisabled}");
    expect(switcherSource).toContain("disabled:cursor-not-allowed");
    expect(switcherSource).not.toContain("disabled:opacity-40");
    expect(switcherSource).not.toContain("disabled:cursor-default");
  });

  it("behaves as a keyboard navigable command menu", () => {
    expect(switcherSource).toContain('aria-haspopup="menu"');
    expect(switcherSource).toContain('role="menu"');
    expect(switcherSource).toContain('role="menuitem"');
    expect(switcherSource).toContain("menuFocusIndex");
    expect(switcherSource).toContain("menuTypeaheadFocusIndex");
  });

  it("renders per-project override colors without owning filesystem IO", () => {
    expect(switcherSource).toContain("projectColors.get(project)");
    expect(switcherSource).toContain("projectColors.get(workspace)");
    expect(switcherSource).not.toContain("project-identity-name");
    expect(switcherSource).not.toContain("invoke(");
  });

  it("renders recent projects with accessible text labels and decorative identity badges", () => {
    expect(switcherSource).toContain("projectAbbreviation(project)");
    expect(switcherSource).toContain("projectFolderHue(project)");
    expect(switcherSource).toContain('aria-hidden="true"');
    expect(switcherSource).toContain("projectName(project)");
    expect(switcherSource).not.toContain("ProjectFolderIcon");
  });

  it("reuses the same menu behind the compact titlebar badge", () => {
    expect(switcherSource).toContain('variant?: "sidebar" | "titlebar"');
    expect(switcherSource).toContain('variant === "titlebar"');
    expect(switcherSource).toContain("data-project-badge");
    expect(switcherSource).toContain("{projectAbbreviation(workspace)}");
    expect(switcherSource).toContain('aria-expanded={open}');
    expect(switcherSource).toContain('"absolute left-0 top-full z-50');
  });

  it("keeps the active project header text-only before the chevron", () => {
    const triggerStart = switcherSource.indexOf('bind:this={trigger}');
    const menuStart = switcherSource.indexOf('{#if open}', triggerStart);
    const triggerSource = switcherSource.slice(triggerStart, menuStart);
    expect(triggerSource).not.toContain("ProjectFolderIcon");
    expect(triggerSource).not.toContain("<Folder");
    expect(triggerSource).not.toContain("folderSlot");
  });

  it("outlines only the titlebar badge when its window is inactive", () => {
    expect(switcherSource).toContain("windowFocused = document.hasFocus()");
    expect(switcherSource).toContain("onfocus={() => windowFocused = true}");
    expect(switcherSource).toContain("onblur={() => windowFocused = false}");
    expect(switcherSource.match(/data-window-inactive=\{!windowFocused\}/g)).toHaveLength(1);
    const inactiveStyle = switcherSource.match(/\.project-titlebar-badge\[data-window-inactive="true"\] \{([^}]+)\}/)?.[1];
    expect(inactiveStyle).toContain("background-color: transparent");
    expect(inactiveStyle).toContain("border-color: var(--project-titlebar-identity)");
    expect(inactiveStyle).toContain("color: var(--project-titlebar-identity)");
    expect(switcherSource.match(/--project-titlebar-identity: var\(--project-titlebar-color,/g)).toHaveLength(2);
  });

  it("keeps a visible chevron affordance on the active project row", () => {
    expect(switcherSource).toContain("ChevronDown");
    expect(switcherSource).toContain("border-sidebar-border bg-background/55");
  });

  it("shows parent directories instead of duplicating project basenames in path rows", () => {
    expect(switcherSource).toContain("projectParentPath(workspace)");
    expect(switcherSource).toContain("projectParentPath(project)");
  });

  it("reports a measured bounded minimum width without using the project path", () => {
    expect(switcherSource).toContain("projectSwitcherMinimumWidth");
    expect(switcherSource).toContain("onMinimumWidthChange?.(width)");
    expect(switcherSource).toContain("projectNameWidth: name?.scrollWidth ?? 0");
    expect(switcherSource).not.toContain("projectNameWidth: projectParentPath");
  });

  it("closes the menu only when the workspace path actually changes", () => {
    expect(switcherSource).toContain("let observedWorkspace: string | undefined");
    expect(switcherSource).toContain("else if (nextWorkspace !== observedWorkspace)");
    expect(switcherSource).not.toContain("workspace;\n    open = false;");
  });

  it("renders a custom project logo instead of initials when configured", () => {
    expect(switcherSource).toContain("projectIcons.get(workspace)");
    expect(switcherSource).toContain("projectIcons.get(project)");
    expect(switcherSource).toContain("data-project-logo=");
    // A logo has no identity-colored frame; the unfocused window shows it in grayscale.
    expect(switcherSource).toMatch(/\[data-project-logo\]\[data-window-inactive="true"\] \{[^}]*border-width: 0;/u);
    expect(switcherSource).toContain("filter: grayscale(1) brightness(0.55);");
  });
  it("keeps the menu open for the click that opened it from the project rail", () => {
    expect(switcherSource).toContain("!externalTrigger?.contains(target)");
    expect(switcherSource).toContain("if (open && externalTrigger === invoker) return close(true);");
    expect(switcherSource).toMatch(/handleWindowClick[\s\S]*?if \(outside\(event\.target\)\) close\(\);/);
  });
  it("keeps the overflow Add click out of the switcher's window dismissal handler", () => {
    expect(railSource).toContain("menu.close(true); command.run(event);");
    expect(railSource).toMatch(/label: "Add project…"[^}]*event\.stopPropagation\(\);\s*rail\.add\(actionButton\);/);
  });
  it("anchors the rail-opened menu below the titlebar when the badge is hidden", () => {
    expect(switcherSource).toContain("{#if !hideTrigger}");
    expect(switcherSource).toContain("top: rect.bottom + 4");
    expect(switcherSource).toContain('anchor ? "fixed z-[100]"');
  });
});
