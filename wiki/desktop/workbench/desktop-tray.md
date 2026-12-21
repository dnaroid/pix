---
kind: spec
status: active
---

# Desktop optional menu-bar icon

## Behavior

- Settings → Desktop → General exposes **Show menu bar icon**.
- `desktop.trayOnly` in the global `~/.config/pi/pix-desktop.jsonc` is an
  optional boolean, defaulting to `false`. Project overrides do not apply to
  this process-wide preference. The legacy key name is retained for compatibility:
  `true` now enables an additional icon, not a tray-only application mode.
  Save and restart Pix to change the icon preference.
- On macOS, opting in creates one white square **P** icon in the system menu
  bar without changing the application's activation policy. Both modes retain
  the Dock icon, native application menus and standard window behavior.
  The icon is a non-template image so its amber attention dot retains its color.
  The default mode has no menu-bar icon.
- Unseen attention covers input requests (including approvals), errors and
  completed work; it is shown by project icons, or by the main icon's amber dot
  when a project icon is unavailable. Successful completion waits until the prompt has stopped,
  the agent is idle and no subagents remain active. Cancellation does not mark
  attention, and a pause does not mark unseen attention (see paused attention
  below). This works independently of OS notification permission
  and notification settings. Attention is retained per conversation and window
  until its conversation is visible in a foreground Pix window; viewing one
  conversation does not clear another window or background tab. Focus
  acknowledges only marks whose project and conversation are visible in that
  window; hidden projects keep theirs. A new prompt,
  session deletion or workspace reset clears the corresponding stale attention.
- Project icons: while the main icon exists and the app is not exiting, each
  project of each window with unseen or paused attention gets its own menu-bar icon next to the
  main **P** icon. The icon disappears when neither reason applies. Each is a
  44 px rounded-square project badge drawn
  by the renderer on canvas: the project logo (`.pi/project-icon.*`,
  cover-cropped), or the project color with a two-letter abbreviation when no
  logo is available. The badge has no dot: its presence is the indicator, and
  the main icon's amber dot is shown only while some attention has no project
  icon (for example, a failed badge render or decode). Left-click release restores
  and focuses that window and selects the conversation that owns its attention. The source project is
  shown first; a project that is no longer open, or a conversation it no longer
  lists, is not redirected to another project or chat.
  The first still-unseen entry owns the icon until acknowledged or cleared;
  the next unseen entry then takes over. When a window has no unseen entry, the
  first paused session owns its project icon (paused attention, below); a newly
  unseen entry takes priority over it. A click for an entry that is neither
  unseen nor paused anymore restores the window but does not navigate.
  Paused attention uses the same badge, with no visual difference.
  Paused attention is the session-tab pause predicate
  (`agentControlShowsPausedTab` over the prompt runtime's agent control states),
  exposed by the presentation state and pushed into the tray attention owner by
  `App.svelte` through `setPausedSessions`.
  Visibility or focus does not clear it; it is relinquished when the session
  resumes, when the prompt runtime clears the pause, or when the project is
  reset. Clicking a paused owner's badge navigates to that session. Window-level
  attention restores the window without selecting a conversation. Project icons
  have no menu. The tooltip is the window title without the `Pix — ` prefix.
  Native ordering is controlled by macOS.
  Changing a window's project logo or color republishes its active attention so
  the badge is redrawn. Project icons are created after tray setup if attention
  arrived earlier, and shutdown removes all of them.
- `desktop_set_tray_attention` carries the attention owner's `sessionId` (null
  for window-level or cleared attention) and an optional base64 PNG `icon`. Rust
  decodes it off the main thread with bounds (≤64 KiB PNG, ≤128 px per side). A decode
  failure is logged and attention still applies without a project icon. A
  renderer badge failure is reported as frontend warning `tray:project-badge`,
  and attention is published without a badge.
- Left-clicking the menu-bar icon restores and raises every live app window,
  regardless of the attention dot, without changing any window's selected tab.
  The previously focused window stays on top when one exists.
- Right-clicking the icon opens a native menu listing every live app window,
  including minimized windows. Entries omit the leading `Pix — ` / `Pix - `
  from native workspace titles and use stable window-label identities; duplicate
  displayed titles are disambiguated by label. Windows with unseen or paused attention
  have a `●` prefix on their project entry, using the same per-window state as
  the icon badge. Attention changes refresh both the menu and icon; marking
  does not change entry order or identity.
- **Show all windows** restores and raises every live window, leaving the
  previously focused window on top when one exists.
- **Arrange windows**, immediately after **Show all windows**, runs the same
  existing window arrangement as the app-menu **Arrange windows** action.
  Layout, display allocation, focus preservation and fullscreen exclusions are
  unchanged; see [window tiling](desktop-window-tiling.md).
- Selecting an entry restores, shows and focuses that window. Workspace title
  changes, project-window creation and destruction refresh the menu from live
  membership. A stale selection for a destroyed window does nothing.
- Both modes retain AppKit's native `Cmd+\`` / `Cmd+Shift+\`` window cycling;
  the tray installs no custom window-cycling menu items or shortcuts.
- **Quit Pix** uses the normal application exit path, including active-run
  confirmation, backend cleanup and window restoration persistence.
- Closing windows is unchanged: the last window closes the app; this is not a
  keep-alive/background mode. Other platforms do not enable this presentation.
- Config reads run on the blocking pool. Native icon/menu operations run on
  the main thread. Failed config reads or icon creation leave ordinary application
  behavior intact without a tray icon. Exit removes the icon, and late startup
  cannot recreate it after teardown begins. Attention updates validate native owner identity,
  prune destroyed/replaced windows and ignore shutdown; each renderer serializes
  and coalesces updates and releases focus/visibility listeners on teardown.
  There are no polling timers. A failed publish schedules a single pending
  retry (2 s, doubling to 60 s, reset on success) so the badge converges without
  another attention event; the retry is cancelled on teardown, and the failure is
  logged as `frontend:warning` once per failure streak.

## Verification and limits

Regression checks cover explicit opt-in, JSONC, stable menu entries,
duplicate titles, refreshed membership, left-release-only activation,
attention serialization, stale completions, failure retry, teardown,
notification independence, schema parity and boolean validation. Project icons
are covered by Rust tests for owner icons, the shown set, shutdown removal,
PNG decode bounds, `display_title` and live-badge-owner session activation,
and by Vitest tests for badge attach/republish, render-failure fallback and
project-click session routing (unseen owner only, in the owning webview).
Guards reject tray activation-policy changes and custom window cycling.

Native macOS QA must cover both startup modes (including Dock and application
menu availability), multiple windows, minimized window activation,
opening/closing windows, workspace title updates and guarded
Quit, forward/backward cycling (including minimized and ISO keyboard layouts),
left/right clicks, Show all windows, attention across conversations/windows,
and project icon appearance, ordering, click-to-focus, tooltip and removal.
Native macOS QA for project icons has not yet been performed. Unit tests alone
do not prove native menu, shortcut or Dock behavior.

<!-- pix:wiki-check {"version":1,"status":"clear","contentHash":"281b5b855134d59d55696aeef705943d582d713bd159c4a952b3ac64a626dc55","checkedAt":"2026-10-31T01:13:49.087Z","modelRef":"zai/glm-5.3-flash","scope":"retrieved-passages","checkedSources":12,"candidateSources":61,"reportLanguage":"ru"} -->
