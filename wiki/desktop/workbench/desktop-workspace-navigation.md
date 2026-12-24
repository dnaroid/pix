---
kind: spec
status: active
---

# Desktop workspace keyboard navigation

<!-- markdownlint-disable MD013 -->

## Type

Change.

## Lifecycle

Active implemented contract.

## Goal

Make Pix Desktop workspace navigation behave like an IDE navigator: the Activity
Bar and Project Explorer are keyboard-first composite controls with stable focus,
while project selection/open state remains separate from transient focus.
Desktop product support is macOS only; retained Windows/Linux branches do not
establish compatibility requirements.

## Project Explorer behavior

- Reverse navigation opens Files without changing the workspace root: clicking
  a validated relative directory link or choosing **Show in Files** on a Preview
  editor tab clears the Files search, expands the root and ancestors, selects the
  target, and scrolls/focuses its row. Directory targets also expand. This does
  not open a file, change the active workbench tab, or save/discard an editor draft.
  Only the required lazy branch is loaded; missing/unsafe targets are not invented.
  Replacement reveals, workspace changes, teardown and changed tree-focus intent
  cancel stale asynchronous completion. Paths outside the project have no tab
  reveal action. See [decision 0058](../../decisions/0058-reverse-file-navigation.md).
- The tree starts with an explicit workspace-root directory row named after the
  project folder. It is expanded on mount and workspace change; refresh and search
  preserve its current state. Its children are one level deeper. Click,
  Enter/Space and Left/Right toggle/navigate it like other directories. Collapsing
  the root clears all descendant expansion preferences but keeps selected files intact;
  the root participates in the same single roving Tab stop.
- Collapsing any directory clears its own and all descendant expanded-directory
  paths, including hidden descendants, and persists the reduced list. Reopening
  shows its immediate children collapsed; sibling branches, cached listings and
  selected files remain unchanged.
- Right-click or Context Menu / `Shift+F10` on the root offers New File/New Folder
  and Paste in the project root, plus external-editor and file-manager commands,
  and Copy Project Name / Copy Absolute Path, without requiring empty space below
  the file list. Copy Project Name copies the root entry's name; Copy Absolute
  Path copies the active workspace path verbatim. The root cannot be renamed,
  deleted, copied, duplicated or dragged. It remains reachable in empty, loading
  and failed-listing states. Root collapse is transient and is not stored among
  relative expanded-directory paths; successful create/paste expands its target.
- The visible project hierarchy is exposed as one ARIA `tree` containing
  `treeitem` rows with `aria-level`; directory rows additionally expose
  `aria-expanded`.
- Exactly one visible tree row participates in the normal Tab sequence. The
  current focused row wins, then the selected/open file when visible, then the
  first visible row.
- ArrowUp/ArrowDown move focus across visible rows without wrapping. Home/End move
  to the visible bounds. Keyboard movement scrolls the focused row into view.
- ArrowRight expands a collapsed directory. On an already expanded directory it
  moves to the first visible child when one exists.
- ArrowLeft collapses an expanded directory. Otherwise it moves to the nearest
  visible parent row; a root item remains in place.
- Enter/Space open files or toggle directories. Printable-key type-ahead uses a
  short accumulated query and wraps to the next visible matching entry name.
- Opening a file updates persistent selected-file styling; moving focus alone
  never changes that selection.
- Row hover background follows only the pointer, not DOM focus. Restoring focus
  after deletion must not leave a second hover-like filled row when the pointer
  moves elsewhere. Keyboard focus remains visible through the inset focus ring,
  separately from persistent selected/open-file styling.
- Refreshing project files updates the root and currently visible expanded
  directories in place. It preserves expanded directories, the selected file,
  focus state, and existing rows while refresh requests are in flight. When the
  workspace changes, selection/focus and loaded directory contents reset, but
  that project's folder expansion state is restored from
  `.pi/workspace.jsonc` under `projectExplorer.expandedDirectories`. Only
  relative expanded-directory paths are stored; directory contents are never
  persisted. The list is bounded to 256 paths, writes are debounced and
  serialized, and conditional workspace-config writes retry concurrent edits
  while preserving comments and unrelated settings. Stale branches are pruned
  as their nearest loaded parent is enumerated, so restoring state does not
  trigger an unbounded filesystem walk.
- `Shift+Enter` opens the focused file or directory in the configured external
  editor. Gram is a supported built-in choice. When no external editor is
  configured, Desktop reports that the user must choose one in Desktop Settings
  rather than silently assuming Zed. The external-editor icon is visible only on
  the pointer-hovered row, disappearing immediately when the pointer leaves;
  retained DOM focus or selected-file state must not leave another icon visible.
  It is removed from the normal Tab sequence so every tree row does not add a
  second Tab stop.
- On macOS, Gram targets are opened through Gram's bundled CLI when it is present
  inside the installed app bundle; LaunchServices app opening remains the fallback.
  This keeps file/project opening aligned with Gram's own command-line entry point
  even when the `gram` executable is not installed on `PATH`.
- Project entries expose IDE-style contextual file commands without adding a Tab
  stop per row. Right-click, the Context Menu key, and `Shift+F10` open the same
  command surface for the focused row. The command set includes Open/Open in
  External Editor, New File/New Folder for directory targets, Copy/Paste,
  Duplicate, Rename, Copy Relative Path, Copy Project Name for the root,
  Copy Absolute Path, and Delete where applicable. Relative-path copying applies
  to files and folders below the workspace root and copies
  plain filesystem text without quoting or URI escaping. Absolute paths include
  the active workspace root; relative paths retain the existing project-relative form.
- HTML files (`.html` and `.htm`, case-insensitive) additionally offer **Open in
  Browser** in both menu surfaces. On macOS this opens the saved file in the
  default HTTPS browser, regardless of the HTML file's editor association, without
  saving drafts or starting a web server. Other files, folders and the root omit
  the action. The backend rejects missing and non-HTML targets and follows symbolic links to their targets (which may lie outside the workspace);
  failures use the Files error surface and stale failures cannot affect a replaced
  workspace or disposed panel.
- In the Tauri Desktop host, Project Explorer uses an OS-native context menu.
  On supported macOS Desktop it may extend beyond the application window; the
  OS owns placement, screen-edge clamping and keyboard traversal. Pointer menus
  use the click position and keyboard menus anchor below the focused row. The
  invoking row keeps focus. Clipboard and Git-ignore eligibility are awaited
  before popup and captured for that opening; background Git refreshes do not
  change an already-presented native menu. Paste still rereads at activation.
  Replacement, workspace change and disposal invalidate callbacks and release
  native resources; intervening interactions cancel pending preparation/IPC.
  Popup promise resolution is not treated as a portable dismissal signal.
  See [decision 0028](../../decisions/0028-native-explorer-context-menu.md).
- The standalone browser preview retains the DOM menu, bounded inside its
  viewport with an 8 px inset using rendered dimensions. It repositions on
  content changes, scrolls internally if needed and dismisses on window resize.
- The same context menu reveals the targeted file or folder in the OS file manager,
  or opens the project folder for the root context menu. On supported macOS
  Desktop the label is **Reveal in Finder**, and Finder selects the targeted
  entry. The native command validates the target
  against the workspace, follows symbolic link targets (which may lie outside it) and rejects other escaped paths.
- In the Tauri Desktop chat context menu, a Markdown project-file link also offers
  **Open on GitHub** or **Open on GitLab** between **Show in Files** and
  **Reveal in Finder** when its workspace-relative target resolves to a supported
  Git remote link. Links outside the current project do not offer this action.
  Remote lookup is ordered with native menu registration; lookup failures silently
  hide the item. Activating it opens the resolved URL in the external browser.
- When Git is available and the repository's selected remote is hosted on
  GitHub or GitLab (including self-hosted instances), the context menu offers
  **Open on GitHub** or **Open on GitLab** for files, folders and the project
  root. Remote selection matches Git CI: branch upstream remote, otherwise
  `origin`, otherwise the sole configured remote. The link targets the current
  branch, or the detached HEAD commit, and uses a file or tree URL with
  percent-encoded path segments. SSH remotes open over HTTPS without the SSH
  port; HTTP(S) remotes retain their scheme and port. Unsupported/missing
  remotes, unavailable Git or failed lookups hide the item. Lookup results are
  generation-guarded so stale results cannot populate a newer menu; failures
  opening the link are logged as `project-explorer:open-remote-failed` and
  shown through the explorer operation error surface.
- `F2` renames the focused entry, `Delete` requests deletion, and the platform
  primary Copy/Paste shortcuts operate on the Project Explorer entry clipboard
  while tree focus is active. These shortcuts do not replace normal text-editing
  shortcuts outside the tree.
- Tree selection supports Cmd/Ctrl-click toggling, Shift-click and Shift+Arrow
  visible-range extension, and Cmd/Ctrl+A for all visible entries. The workspace
  root is excluded; selected descendants of selected directories are deduplicated
  before group operations. Dragging selected entries onto a folder or root moves
  them together; Escape cancels the drag. On macOS, the existing Files tree uses
  an AppKit file-URL drag source, not a replacement native/Finder tree. Dragging
  Files into Finder copies by default and requests Move with Cmd; Finder owns
  the transfer, and Pix never deletes originals in the source-ended callback.
  Outbound Finder transfers are outside Pix Undo/Redo; the source tree refreshes
  after the native session ends.
- Finder file/folder drops onto a Files folder or tree background copy by
  default; Cmd requests a move. File rows and non-tree controls reject drops
  rather than falling back to the project root or composer. Accepted imports
  use the existing scoped operation/history owner, with Undo/Redo, no overwrite,
  descendant deduplication and protected-path/symlink guards. Inbound moves use
  exclusive rename; cross-volume moves fail without copy-and-delete fallback.
  Copy keeps the existing collision-free naming policy. Native incoming data is
  captured from the actual `NSDraggingInfo.draggingPasteboard`, not the general
  clipboard or a globally named drag board; ordinary text paths are not files.
  Main-thread capture consumes a label-scoped, expiring one-shot snapshot with
  bounded URL data. A new native drag clears an unconsumed snapshot; unsupported
  file promises cannot reuse an older file drop. Capture reads the registered
  context directly without asynchronously dispatching another webview callback;
  URL resolution and filesystem validation run off the UI thread. Source
  cancellation, document reload, window/panel teardown and workspace replacement
  invalidate pending preparation or stale completions. A bounded watchdog
  acknowledges an unstarted native source without prematurely releasing it.
  Quarantined sources reject transfers and block a second session on that view;
  ownership is released only by the matching ended callback, or after button-up
  if the source never began. Active AppKit sessions retain ownership until their
  ended callback. The pinned Wry class's
  drag callback ABI is checked before bridging WebKit's DOM negotiation; an
  incompatible bridge fails closed instead of importing unrelated clipboard data.
- Finder-to-composer and Files-to-composer drops insert path references only,
  even with Cmd, and never copy/move/delete originals. Same-workspace Files
  references remain relative using immutable native source metadata; external
  paths remain absolute. Existing question attachment routing is retained.
- New File/New Folder and Rename edit the name inline in the tree, without a
  dialog. Creation expands the destination (including the workspace root) and
  inserts a temporary input as its first child; rename replaces the targeted
  row. The input takes focus and is the tree's only Tab stop while editing.
  Rename selects a file's basename without its final extension, or the full
  name for folders, extensionless files and dotfiles without a later dot.
  `Enter` submits, `Escape` cancels and restores row focus; leaving the input
  cancels without moving focus back. IME composition does not submit or cancel.
  Clipboard and arrow keys retain native text-input behavior. Empty names,
  `.`/`..` and path separators show inline validation without filesystem I/O;
  unchanged rename cancels without a mutation. Workspace replacement and panel
  teardown discard the input and invalidate stale callbacks/completions.
- Copy writes a versioned Pix file/folder reference (source workspace, relative
  path and kind) to the system clipboard. In native macOS Desktop, Copy writes
  Finder-readable file URLs together with the Pix version-2 reference in one
  pasteboard transaction; Paste prioritizes that Pix reference when both are
  present, preserving the source workspace. Copy snapshots the pasteboard change
  count before filesystem validation and checks it again before commit, so a late
  Copy cannot overwrite a newer clipboard value; a mismatch is reported as a
  recoverable error. Cut remains text-only Pix move data and is limited to the
  same workspace. Browser fallback remains text-only.
  Paste works across project windows
  and independently running Pix instances on the same macOS machine, including
  after changing projects or closing the source window. It copies the current
  source contents at paste time, not a snapshot; deleted/inaccessible sources
  report an operation error. On macOS, Paste also accepts Finder file-URL items:
  an action-triggered native pasteboard snapshot adapts validated local regular
  files and directories from any parent into a bounded version-2 copy batch with
  source workspace `/`. Paste never rewrites the clipboard; ordinary text paths
  remain invalid, while Pix text references remain supported. Reads occur only
  when opening a file menu and on Paste, not by polling; Paste rereads the
  clipboard before mutation. Snapshot changes, stale menu reads, workspace
  replacement and panel teardown cannot apply stale state. Native Copy and Finder
  imports are limited to 1..1000 entries and 32768 encoded bytes. Existing copy/history behavior
  supplies collision-free names, recursive copy and Undo/Redo; selected
  descendants are deduplicated, and unsafe sources/destinations (including
  special files, protected history storage and copying a directory into
  itself) are rejected. Symbolic links are duplicated as links, never followed. Browser fallback remains text-only. See
  [decision 0026](../../decisions/0026-cross-instance-file-clipboard.md).
- Copy, cut, paste and duplicate operate on the selected entry group when one is
  selected, otherwise on the focused/context entry. Cut is limited to the same
  workspace; copy may cross workspaces. Group moves, copy, duplicate and delete
  are preflighted as a batch. Conflicts, vanished parents and
  replacements of existing directories are refused; safe-save replacement
  of a regular file is accepted by moving its current contents intact. Cross-
  volume rename does not fall back to copy-and-delete. A late batch failure may
  leave a successful prefix, which is retained as one undoable operation and
  reported as a warning.
- File mutations are workspace-relative backend operations. They reject paths
  that escape the active project. Changes that would cross a symbolic link fail with `symlink-confirmation-required` until the user confirms; the UI asks and retries, and Undo/Redo reuses the confirmation stored in the history record. Renaming or deleting a link moves the link itself, not its target. Copying a
  project entry creates a non-conflicting destination name rather than silently
  overwriting an existing file or directory. Cross-project Paste validates source
  paths relative to the source workspace and destination paths relative to the
  receiving workspace, checks canonical paths to reject copying a folder into
  itself/descendants even through different workspace roots, and runs recursive
  copying off the UI thread. Exclusive creation prevents overwrite or deletion
  of a target claimed concurrently by another instance; a collision race reports
  an error and can be retried. Partial copies owned by the operation are cleaned
  up after a copy failure.
- Rename, copy/paste, duplicate, create, and delete refresh only the affected
  directory state. Rename preserves focus/selection and expanded descendants
  under the new path when possible and updates the workspace-config expansion paths;
  deletion moves focus to a logical surviving row and clears stale
  selected/expanded state beneath the removed path from both memory and the
  sparse persisted preference.
- Delete requires confirmation and retains the removed data in recovery storage
  for Undo rather than permanently deleting it.
- Pending file I/O does not globally disable Files commands. Mutations use scoped
  reservations; independent forward requests may proceed concurrently. Undo/redo
  replay is disabled/refused until mutations are idle, not queued. Pending document writes finish before a
  mutation and new writes are reserved; a dirty Preview blocks mutation, while a
  clean Preview closes to invalidate stale paths.
  Deletion/rename reserve the affected subtrees; creation keeps its parent directory alive and
  reserves the new path, allowing independent sibling mutations. Copy/paste and
  duplicate conservatively reserve the destination subtree because the backend
  chooses the output name (including partially visible copies). Copying into the
  workspace root therefore excludes other mutations in that root while it runs;
  navigation, opening files and clipboard-reference/path commands remain usable.
  Ignore operations protect the target and possible ancestor `.gitignore` files.
  Conflict checks apply both to menu availability and action activation.
  Files shows active operation labels/counts without a modal progress window.
  Create/rename inline inputs close after submission, before filesystem I/O; failures
  appear in the Files error surface. Each operation owns its completion token;
  finishing one cannot unlock or invalidate another, and workspace replacement
  or panel teardown invalidates all old completions. Late deletion completion
  does not restore tree focus after the user has moved to another row.
  A pending create/rename completion cannot steal focus from a newer name input
  or a different focused tree row; created files open only when that completion
  still owns focus. Name-mutation failures also reach the diagnostic logger.
  See [decision 0076](../../decisions/0076-scoped-file-operation-reservations.md).
- Create, copy, delete, rename and move support Undo/Redo. A group request is one
  history token; partial undo can be retried. Controls are available in the
  toolbar/context menu and via Cmd+Z/Cmd+Shift+Z while Files is focused (not while
  editing a name, searching, or editing Preview text). History is runtime-only
  for the mounted panel and current workspace, with a 100-operation limit.
  Durable recovery data and intent journals live under `.pi/file-history`; they
  are never automatically purged, are excluded from manual and TTL Clean and
  Files tree/search, and nested `.gitignore` files contain `*`. Journals are for
  manual recovery only and are never replayed as executable work after restart.
  A batch that changes nothing removes its own empty token folder, and a copy
  whose staged duplicate cannot be moved into place removes that stage (the
  source is never touched); cleanup failures reach the diagnostic logger.
- Backend history work is serialized per workspace, not process-wide: the
  runtime token map is locked only to look up, insert or forget a token, while
  copies, moves, fsyncs and journal saves hold an in-process lock for the target
  workspace (plus the source workspace for imports and cross-workspace copies,
  acquired all-or-nothing) and the storage `flock` that guards other Pix
  processes. A long copy in one workspace therefore never delays Files
  mutations, Undo/Redo or Forget in another. Forgetting a token while its
  Undo/Redo runs lets that replay finish; later replays are refused.
- The storage `flock` waits up to 750 ms before reporting "Another Pix process
  is changing files". A forked child that has not reached `exec` yet still
  shares the lock's open file description, so a brief busy lock is expected;
  only a lasting one fails the operation. Other lock errors are reported as
  "Failed to lock file history".
- File/folder context menus expose **Add to .gitignore** only after a local Git
  check confirms an exact workspace-root repository and a target not already
  matching ignore rules, including tracked files and folders with tracked
  descendants. Ignore matching is checked independently of the index. The backend
  rechecks eligibility before writing; it never removes anything from the index,
  so already tracked files retain their Git status after a rule is added. It appends
  an anchored, escaped literal rule, with a trailing slash for folders, to the
  nearest existing ancestor `.gitignore`, or creates the root `.gitignore`.
  Existing rules/comments and newline style are preserved. Workspace escapes,
  symlinks and Git metadata are rejected. Completion refreshes directory listings
  and the shared Git snapshot, updating target/ancestor/`.gitignore` colors without
  manual refresh. Menu checks and mutation completions cannot affect a replaced
  workspace or closed menu/panel. Rechecking the same menu target after a Git
  snapshot refresh preserves its confirmed eligibility while the read is pending,
  so polling does not make the action blink. A fresh ineligible result or failed
  check hides it; changing targets clears the previous target's eligibility.
- Browser fallback retains pointer-based internal Files moves and composer
  references; lazy directory loading is unchanged.
- Symbolic links are listed in the tree with a link icon (`FolderSymlink` for linked directories, `FileSymlink` for files). Their kind is the target's kind, and broken links are shown as files. Linked folders expand like other folders; their paths stay logical through the link, and targets may lie outside the workspace. Read, preview, media, open-external, reveal and browser-open actions follow links. Changes that cross a link (create, rename, move, delete, copy destination, or a `write_project_file` save) fail with `symlink-confirmation-required` unless confirmed; the UI asks with a native confirmation and retries. Background saves never prompt. Copy duplicates links as links. The legacy create, rename, copy and delete commands refuse links.
- Project Explorer keeps dotfiles and dotfolders in the normal tree. Entries whose basename starts with `.` use muted opacity by default so ordinary source files retain visual priority; hover, keyboard focus, and selected/open state restore normal readability.
- The workspace-root `.pi` directory, root `AGENTS.md`, direct canonical files in `.pi`, and durable canonical `.pi` directories are emphasized with primary-colored, medium-weight names and `FolderCog`/`FileCog` icons. Canonical entries are limited to the native cleanup allowlists; ephemeral containers such as `artifacts` and `subagents` are excluded. Descendants are not blanket-emphasized, and unknown paths remain unchanged. Emphasized dot entries bypass default muting. Git status name colors retain precedence over emphasis, while icons remain primary-colored; row tooltips describe the entry's role. This is visual-only and does not change focus, navigation or selection.
- Project Explorer colors changed file names from the shared workspace Git snapshot, without displaying status letters or badges. Added/untracked files use success, deleted files warning, conflicts error, and other changes info semantic colors. Working-tree status takes color precedence over staged status; tooltips and accessible row labels describe both scopes. Existing folders containing changed descendants use info-colored names, even when collapsed, with conflicts taking error-color priority. Renames color both source and destination ancestor folders; absent/deleted files are not invented in the filesystem tree. Clean files and unavailable/non-repository snapshots have no decorations.
- While Files is mounted, local Git status refreshes on opening/workspace change, Files Refresh, window focus, file-operation completion, and about every five seconds after the previous read completes. Reads are serialized and repeated triggers coalesce; closing the panel stops scheduling. This reuses the workspace-guarded Git store and does not fetch remotes or traverse/expand the lazy tree. Git errors do not prevent file browsing or change its health indicator.
- While Files is mounted and the window is focused and visible, directory listings
  refresh about every five seconds after the previous poll completes and immediately
  when returning to the window. Only the root and visible expanded directories are
  read, without recursively scanning the project or adding a filesystem watcher.
  Polling preserves existing rows, expansion, selection and focus, skips directories
  already loading, and uses the tree's generation/request guards against stale
  workspace or mutation completions. Cached directory polls are quiet: no loading
  spinner or error clear/reappear cycle while waiting. Successful reads clear old
  errors; initial uncached loads and explicit directory reloads retain loading
  feedback. Equal listings retain array/map identity and do not invalidate tree
  rendering; changed listings reuse unchanged entries. Git polls likewise reuse
  equal snapshots and omit repeated branch/remote listings after metadata bootstrap
  (see [Git status reads](../integrations/desktop-git-workflows.md#explorer-local-status-reads)).
  Background/hidden windows stop scheduling;
  closing Files removes timers and activity listeners. Search results are not polled.
- Expanding a previously loaded directory rereads it and its visible expanded
  descendants, retaining cached rows until completion. Reopening the workspace
  root rereads the root and visible expanded directories. This exposes folders
  created by agents or external tools while a branch was collapsed, without
  waiting for the next poll or scanning unopened branches; in-flight reads coalesce.
- The Files panel keeps a compact project-search field above the lazy tree. Typing a query runs a bounded background search over project-relative file paths and UTF-8 file contents without expanding tree nodes; `Ctrl+Shift+F` / `Cmd+Shift+F` focuses that field while the Files panel is active.
- Project search does not follow symbolic links and skips dependency/generated directories such as `.git`, `node_modules`, `target`, `dist`, `build`, `coverage`, `.next`, and `.svelte-kit`. Individual content reads are bounded to 2 MB, scanning stops after 20,000 files, and at most 500 path/content matches are returned so searching cannot turn the renderer into an unbounded filesystem walk. A newer search from the same window, a cleared query, an unmounted Files panel or a closed window stops the previous walk; unreadable subdirectories are skipped instead of failing the whole search.
- Search results show the relative path, source line/column when the hit came from file contents, and a compact line preview. Activating a content hit opens Preview at that exact source line; activating a path-only hit opens the file normally. Clearing the query returns to the existing lazy tree with its expansion/selection state intact.

## Activity Bar behavior

- **Wiki** opens the project-document tree described in
  [Desktop project Wiki](desktop-project-wiki.md). It shares the rail's keyboard,
  selection, collapse and sizing behavior; documents open in Preview.

- The workspace rail is one vertical toolbar with a single Tab entry anchored to
  the active destination, including when the panel is collapsed. Arrow/Home/End
  navigation moves DOM focus but does not move that Tab entry; returning with Tab
  enters at the active destination rather than the last arrow-focused button.
  This is not a focus-following roving-tabindex implementation.
- The rail is a compact 30 px column with 40 px-high view buttons and 20 px
  icons. Density changes must preserve visible focus and the single-composite
  keyboard model.
- ArrowUp/ArrowDown and Home/End move focus without activating a destination.
- Enter/Space/click keeps the existing view-selection/collapse behavior.
- Every expanded workspace panel header includes a compact Close control. It uses
  the same collapse path as activating the already-selected Activity Bar item,
  so closing the panel preserves the current destination for the next reopen.
- The expanded workspace panel has no per-view maximum width. Pointer or keyboard
  resizing may keep widening it until the window reaches the shared minimum width
  reserved for the main conversation/workbench area.
- Focus movement does not alter indicator state or acknowledge a destination;
  acknowledgement remains tied to the view actually becoming visible.

### Project rail

- The project rail is the only project-switching mode in Desktop. There is no
  preference, settings switch or root prop. Isolated QA with
  `PI_UI_QA_MULTI_PROJECT=1` only seeds the initial Recent projects list.
- `window-project-runtimes.svelte.ts` owns one runtime per opening. Switching
  replaces the keyed `ProjectView`, not the shared connection or the project
  runtime. Drafts, unsaved Preview edits and reading positions stay in memory.
- The project rail is a horizontal toolbar in the Desktop titlebar, placed after
  the macOS traffic-light inset and before the workbench tabs. Each project
  button is 36 px wide with a 28 px icon. The visible count is limited to one
  third of the titlebar width, reserving one 36 px action button; at minimum
  capacity the rail still shows one project plus the action. The selected
  project stays visible. When necessary an overflow menu lists all projects and
  Add; its trigger indicates hidden attention and hidden work.
- The separate Activity Bar is a 30 px vertical column that contains only
  workspace views; it holds no project buttons.
- Attention means a project whose sessions wait for user input, or a
  non-selected project with finished work you have not viewed yet. Its whole
  row flashes, the icon gets a 2 px ring and pulses in scale (1.1 s cycle).
  The color is `tool-warning` for a pending question and `tool-success` for
  unread finished work; a question wins. Under `prefers-reduced-motion` the
  tint and ring are static.
- A project with at least one running session shows a small spinner at the
  icon's lower right corner, including the selected project. It can appear
  together with attention and is static under `prefers-reduced-motion`.
- The selected project has a 2 px primary indicator along the top edge of its
  button and the `background` color. The rail carries the project identity, so the titlebar
  project badge is hidden while the rail is shown.
- Rail entries use the same keyboard composite model: Left/Right and Home/End
  move focus, and an entry's Enter/Space/click selects its project. When the entry
  shows attention, the same action (also from the overflow menu) opens the
  session behind it: the first pending question, otherwise the unread session
  that finished first. A question without a session only selects the project.
- Add opens the existing titlebar `ProjectSwitcher` menu, anchored below the
  Add button, for recent projects or a folder choice. An empty window uses the folder
  chooser directly.
- A project context menu (right-click, Context Menu key or Shift+F10) offers
  the pending question, Icon and color… (shows the project and opens its
  settings dialog), Move up/down and Close project (see [close warning](desktop-close-warning.md#project-close-from-the-rail)). Dragging between project buttons
  also changes the in-memory order without changing the selected project.
- Idle release is edge-triggered, not polled. When a project becomes inactive
  and has no busy work, its window releases the workspace through
  `pix/releaseWorkspace`. The project that was hidden last waits 60 seconds;
  other inactive projects are attempted immediately. A project with a working
  agent is never stopped.
- Release is refused, and the project stays warm, when any admission hook is
  missing or reports busy, including shell work. A partial retirement or a
  failed exchange clears cached readiness, so the next wake reconciles with
  `session/load` instead of trusting stale state. While a session's retirement
  is unresolved (release requested or acknowledged, no observed exit), that load is refused
  until the pi process exits, so reopening does not start a second writer.
  Wake is lazy: the project reattaches when it is shown again.
- Restored rail windows follow the window-state contract: the selected
  project starts first and other restored projects stay dormant until shown.
  Their color and logo are read from `.pi/workspace.jsonc` at restore, without
  starting pi, so their rail icons appear before they are shown. See
  [window state](desktop-window-state.md#contracts). Closing a project from the
  rail menu follows [project close](desktop-close-warning.md#project-close-from-the-rail).
- A hidden project's terminal surface is detached, but its retained xterm
  instance keeps parsing output (`terminal-screen.ts`), so cursor movement,
  partial escape sequences and alternate buffers stay correct while hidden.
  This page does not claim measured memory or CPU savings; native acceptance
  for this path is pending.

## Regression coverage

- HTML eligibility and workspace validation.

- Foreground-only polling, focus/visibility resumption, serialized reads, failure retries and teardown during in-flight work. Project Explorer source tests pin the visible-directory refresh and mounted-component lifecycle wiring.

- Composite and type-ahead navigation primitives.

- Visible parent lookup, workspace root naming, nesting, empty/loading rows, and collapse without preference loss.

- Compact per-project expansion persistence, malformed state rejection, and storage bounds.

- Tree semantics and the keyboard external-editor route and emphasized Pix-entry presentation.

- Canonical entry matching and excluded/unknown paths.

- Independent mutations during deferred deletion, ancestor/destination conflicts, partially copied output protection, out-of-order completion and workspace/teardown invalidation.

- Deferred row focus after workspace replacement, teardown and changed focus intent, lazy reverse navigation, pending-list reuse, missing targets and newer reveals, descendant expansion reset on parent/root collapse, persistence and sibling preservation.

- Directory-link routing without Preview changes and stale classification cancellation.

- Captured tab reveal actions and remote-link actions for project Markdown links.

- Directory confinement, file/missing-path rejection and symbolic-link rejection.

- Measured browser-menu bounds, content growth, keyboard anchoring, stale focus work, observer teardown and native host routing/cancellation.

- Shared command policy, awaited eligibility, OS coordinates, serialized registration, stale callbacks, error reporting and idempotent resource release.

- Shared references, format/path validation, cross-project eligibility, text replacement, failures, out-of-order reads and teardown. Native project-entry/copy tests cover recursive cross-workspace copying, preserved source contents, collision naming, exclusive target creation, unsafe destinations and canonical self/descendant rejection.

- Native `git_ignore` tests cover real Git eligibility, literal rules, nested ignore files, append preservation, tracked files/folders with unchanged index contents, and unsafe paths.

- Stale menu/workspace/status reads, teardown invalidation, stable visibility during repeated status refreshes and non-repository failures.

- Staged/working-tree status, conflicts, ancestor aggregation, rename/copy semantics, and clearing snapshots; regression checks cover polling, request coalescing, failed reads, and in-flight teardown.

- Activity Bar composite wiring.

- Native project-search tests cover path/content hits, case-insensitive ASCII matching, ignored dependency directories, and empty queries. The binary-file fixture is not paired with an explicit binary-skipping assertion; that coverage remains a gap. Project Explorer source tests pin the search command, shortcut, bounded result UI, and matched-line Preview navigation.

- `npm --prefix desktop test`

- `npm --prefix desktop run check`

- `npm --prefix desktop run build:web`

<!-- pix:wiki-check {"version":1,"status":"clear","contentHash":"f4d27766aaac1a76c2dec402fc245c40eb3127997b13e3a159d76c6380f3cde9","checkedAt":"2026-11-16T16:22:37.970Z","modelRef":"zai/glm-5.3-flash","scope":"retrieved-passages","checkedSources":12,"candidateSources":66,"reportLanguage":"ru"} -->
