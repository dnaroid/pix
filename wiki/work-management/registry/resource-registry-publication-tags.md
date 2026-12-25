---
kind: spec
status: active
---

# Registry publication scope and tags

## Behavior

- Skills and agents share the same publication model. **Local** means a project
  copy not published in the configured Git registry. **Published** means published
  in that shared registry, whether or not installed in this project. Publication is
  not a machine-wide automatically loaded resource: other projects explicitly
  install it. Project artifacts remain in the separate project-sync section.
- Desktop displays **Installed** (all project copies, published or not) and
  **Available** (remote copies absent locally) tabs. Cards independently show
  publication and synchronization/conflict state through icons and accessible
  labels/tooltips: Local only, Published · Project, or Published · Global.
- Catalog entries are compact. The first row holds a colored skill/agent icon and
  name, then status, publication icon and action buttons on the right. The second
  row holds the description, one tag and an overflow count; it is omitted when
  both are missing. Installed agents add a one-line model selector whose tooltip
  explains its scope. Long text truncates with full-value tooltips. Entries are separated by
  spacing, not colored divider lines. Project-sync rows are unchanged.
- Resource cards keep at most two direct commands: the routine Install / Update /
  Push / Pull action, plus Compare when a two-sided diff is available. Other
  commands are in a labeled **More actions** (`⋮`) menu, with an icon beside each label: alternate conflict
  resolution, **View SKILL.md** (or the agent's file), **Show original in Finder**, History (published resources), tags, Global/Project visibility, unpublication and deletion.
  Synced/context-only rows can therefore show only `⋮`. Menu commands retain
  existing busy/setup guards and confirmations; a missing project key disables
  **Make project** with a setup hint. The menu is not clipped by the catalog's
  scrolling container, flips/clamps within the viewport, and dismisses on outside
  interaction, catalog scroll, resize, refreshed items or changed availability.
  Keyboard traversal uses the shared menu contract; Escape and Tab return focus
  to the invoker (Tab then proceeds normally). Pending open/focus work is canceled
  by dismissal or teardown.
- **View** opens the definition file used here in Preview: the project copy or
  link target, otherwise the active session's file, otherwise the publication.
  **Show original in Finder** selects the library file, or the used file when the
  resource is not published. Both stay enabled while Registry is busy or offline.
  Paths come from the snapshot items (`path`, `originalPath`) and, for session
  skills, `pix.skillPath` in the command's `_meta`.
- Skills exposed by the ready active session's skill commands are marked
  **Loaded** (for project copies, in the status tooltip) and included in Installed even without a project copy (for
  example, globally loaded skills). Matching uses exact skill names and the
  command source, not descriptions or ordinary same-named commands. These
  skills offer no Install, batch link selection or missing-copy Update / Make
  local action. Updates
  to an existing project copy remain available. Context availability never
  implies project ownership: tags, uninstall and diff still require a local
  project copy. Switching sessions, reload or loss of readiness recomputes the
  marks; without a ready session the ordinary Registry catalog is unchanged.
- Global user skills (SDK scope `user`, for example `~/.agents/skills`) load in
  every project. Without a project copy or link they show a pin and **Always
  loaded** instead of **Loaded**, and no **External** badge; the tooltip says
  when Registry does not manage them. ACP sends the scope as `pix.skillScope`
  in the skill command's `_meta`.
- Cards omit the status icon and label when the tab already implies them:
  healthy project copies and links in Installed, and not-installed resources in
  Available. The name's tooltip keeps the status and tells copies from links.
- Other session-only skills with neither a project copy nor a Registry publication
  carry an **External** badge beside their name, with the tooltip
  **Available to the active session; not managed by Registry.** They retain
  **Loaded** as their availability status, but have no Registry actions or
  publication icon. Project copies and Registry publications do not carry this
  badge.
- Registry UI is Desktop-only. ACP handles filesystem/Git operations directly,
  without loading tools-suite, starting a Pi runtime, or creating a session.
  There is no `/registry` command or TUI Registry UI.
- Skills and agents are never published by background work. Newly discovered
  Local-only project skills and agents stay local until explicitly published with
  **Save to project registry**, or with the bulk push actions below. Background
  `sync-project` (see [project state](resource-registry-project-state.md)) syncs
  only tasks, plans and workspace. Desktop does not auto-push installed Project
  publications with `local-changes`, including later body/asset edits; they are
  pushed only by explicit Push, Push all, or Sync project changes. Global
  publications remain manual. Background work is serialized with foreground
  Registry actions, and obsolete workspace completions cannot update current state.
- **Save to project registry** explicitly publishes an unpublished project copy
  in the Project namespace. Pushes to existing publications retain their scope.
  Existing collision/conflict protection applies.
- The bundled skill-creator script
  [`publish_skill.mjs`](../../../skills/skill-creator/scripts/publish_skill.mjs)
  runs the same `push` action from a built Pix checkout, without Desktop, so new
  skills end up in the library with a managed project link. `--global` also runs
  `toggle-scope`. It refuses overwrites, and exits 1 when the skill was published
  but could not be linked (for example, `.pi/skills` is not ignored by Git). It also
  prints a `WARNING` (exit code unchanged, nothing removed) when a same-named copy exists in
  `~/.agents/skills` or `~/.pi/agent/skills`, because those load in every project.
- **Installed** offers **Pull all** and **Push all** with workspace-wide counts
  independent of search and type filters. Only bulk actions with a nonzero count
  are shown. Pull updates installed skills and
  agents with `update-available`; Push sends `local-changes` to their existing
  Project or Global publications. Neither action installs missing copies,
  creates publications, resolves conflicts, or syncs project artifacts. The
  service selects targets from fresh status under the checkout lock and stops
  on the first error, keeping earlier successful changes for a safe retry.
- The Registry Activity Bar local-changes menu offers **Sync project changes to
  Registry** ([decision 0027](../../decisions/0027-sidebar-reason-actions.md)).
  One workspace-scoped `push-project-resources` action freshly selects installed
  skills/agents with `local-changes` and Project publication scope. Global/legacy
  Global publications, unchanged resources, unpublished copies, unsafe/conflicted
  states and project artifacts are untouched. Pushes run sequentially under the
  checkout lock with existing revision/provenance guards and no overwrite dialog.
  Failure stops the batch, reports the error and retains prior successful pushes;
  retry selects only remaining eligible edits. It does not open a sidebar panel.
- Registry actions never propagate clean updates to other known projects
  automatically. Successful push (single push, Push all, Sync project changes),
  Registry refresh, and project open do not send `pix/registry/propagate`.
  ACP keeps `pix/registry/propagate` as an explicit request; it is the only path
  that applies clean updates to other projects. When it runs under the checkout
  lock, ACP applies only `update-available` copies, rechecking the local hash
  right before the write; a concurrent user edit wins and is reported as a race.
  `diverged` copies are reported, never touched. Missing roots are reported
  unavailable; projects on another remote/branch or with
  `resourceRegistry.autoApplyUpdates: false` are skipped; per-project failures
  are logged without stopping the batch. Running sessions in target projects see
  a new version after reload.
- Published resources have a **Make project** / **Make global** visibility
  toggle. Global definitions live in `skills/<name>` or `agents/<name>.md`;
  Project definitions live in `projects/<projectKey>/skills/<name>` or
  `projects/<projectKey>/agents/<name>.md`, including same-named agent companions.
  Project definitions appear only for the matching project key; Global remains
  visible everywhere. Initial publication is Project-scoped; Global requires
  the visibility toggle.
  The toggle requires a project key and confirmation. In Desktop, **Confirm**
  is sufficient; there is no checkbox. The action moves published bytes in one
  Git commit/push and never changes or republishes local copies/edits.
  Provenance moves with the publication while retaining the local baseline and
  any pending remote update. Legacy provenance without a scope means Global.
- Resource sync state compares published bytes, not path revisions alone. A
  moved registry revision whose published bytes still match the provenance
  baseline hash (for example a content-neutral Make project / Make global move
  done from another project) is not a registry change. When the registry
  revision has moved, status is `up-to-date` if the local copy's hash equals the
  published hash, even if both differ from the baseline. Otherwise status is
  `update-available` or `diverged` only when the published bytes differ from the
  baseline (`diverged` also requires a local change). Push refuses with the
  "changed in the registry" error only when the published bytes differ from the
  baseline; a moved revision alone does not block it. Update, when local edits
  already equal the published copy, adopts the publication as the new baseline
  (recording the current remote revision and hash) without copying files and
  reports current. Real conflicts (published bytes changed and local bytes
  changed differently) remain `diverged`; overwrite protection is unchanged.
  Diverged skills/agents and project plans/workspace offer **Merge…** and
  **Mark as merged…**; project tasks offer only **Mark as merged…**. Push,
  Update and Pull refusals for diverged state name both choices.
- **Merge** is a three-way merge per file. The base is the registry content at
  the tracked provenance revision, materialized with `git restore --source` into
  a temporary directory (outside the checkout); ours is the project copy and
  theirs is the current registry library checkout. One-sided edits, additions and deletions
  apply automatically. Two-sided text edits use `git merge-file`. Overlapping
  hunks, binary or oversized files (`MAX_FILE_BYTES`, 1,000,000 bytes) and
  edit/delete collisions are conflicts. A clean merge writes the files and records
  provenance with the current remote revision and hash, so status becomes
  local changes and Push is available. With any conflict nothing is written and
  the error lists the conflicting files. An explicit `writeConflictMarkers: true`
  (skills/agents and plans only) writes the clean changes plus
  `<<<<<<< local` / `>>>>>>> registry` markers into conflicting files without
  moving the baseline. `workspace.jsonc` never receives markers: its conflicts
  are resolved by editing the file, then Mark as merged. A baseline revision that
  is missing or does not reproduce the tracked hash refuses the merge and points
  to Mark as merged.
- **Mark as merged** keeps the local files and records provenance with the current
  remote revision and hash. It is refused while conflict markers remain. Tasks
  have no file-level merge, so this is their only resolution; it is a Desktop
  native confirmation.
- Global/Project name collisions are refused rather than shadowed or overwritten.
  Global promotion and a new Global publication also refuse a same-named
  definition in another project. Scoped install/update/push, diff, tags and
  unpublication target only the visible namespace. A scope/key change during
  asynchronous tag editing saves local tags but refuses automatic publication.
- Make local on a library-linked resource (`LINK: OK`) confirms replacing the
  link with a project copy. The copy is materialized and the library publication
  is kept; nothing is unpublished. Otherwise Make local confirms unpublication.
  It installs a copy first if absent, then
  removes the shared definition and companions, retaining this project's copy
  and copies already installed in other projects. An existing modified local
  copy is not overwritten. Failed installation, an existing skill copy missing
  SKILL.md, or an invalid local agent definition never removes publication;
  existing local work must be repaired explicitly, not overwritten implicitly.
  Ordinary uninstall removes only the project copy; remove from registry is
  still available as a separate explicit deletion, not a conversion. Make local
  retains removal provenance so background sync does not undo explicit
  unpublication. An explicit push can republish the retained copy.
- Optional `tags` is a YAML string array in SKILL.md or agent frontmatter.
  Existing resources without tags remain valid. Tags travel with the resource
  through install/push/update. Tags are metadata, not runtime discovery/prompt
  or model-selection settings. Local metadata takes precedence over remote
  metadata even when the local tags are empty.
- Installed resources offer a prefilled tag editor. Comma-separated entries
  are trimmed and deduplicated; blank explicitly saves an empty array. Cancel
  changes nothing. Tag editing itself does not publish **Local** resources;
  never-published copies stay local until explicitly saved.
  Explicitly unpublished copies stay local. For an
  already **Published** resource, tag saves automatically synchronize with the
  configured registry using the existing collision/provenance safeguards.
  A failed sync leaves the saved local edit intact and reports the error;
  automatic tag sync modifies remote tags only: unrelated local body, companion,
  or asset changes remain local changes after that operation (eligible Project
  edits are published only by an explicit Push, Push all, or Sync project changes).
  A changed remote revision or configuration during editing is never overwritten.
  Desktop displays tags and includes them in resource search.

## Constraints and failure cases

- Desktop uses one persistent Git working tree, the shared Registry library at
  `~/.pi/registry` (source of truth; the remote is a backup), not a new clone
  per ACP process or restart. This is separate from project `.pi`: local
  resource copies and provenance are project data, and the library is never
  reset or cleaned as cache. The legacy disposable cache
  `${XDG_CACHE_HOME:-~/.cache}/pi/resource-registry-desktop` is adopted (renamed)
  on first open when its origin matches and no Git operation is in progress;
  otherwise the library is cloned. A library bound to another remote/branch, or
  a non-Git directory, is moved to `~/.pi/registry-backups/<ts>-<id>`, never deleted. Replacement is refused, leaving the library in place, while any project indexed in `~/.pi/registry-index/projects.json` has managed links or a pending link transaction.
- Remote changes are accepted only by fast-forward. ACP fetches on explicit
  Refresh, on the first library open in a process, and before publishing. It
  fast-forwards only a clean library without unpushed commits. Ordinary
  snapshots stay offline. On divergence, sync stops without touching the tree
  and publishing is refused (`registry:library-diverged`). A failed fetch leaves
  the library usable offline (`registry:library-fetch-failed`). Publishing
  commits exact pathspecs. A failed push keeps the commit, and the next fetching
  open pushes it (`registry:library-push-failed`). Revision lookups use an
  in-process index built from one `git log` walk and updated incrementally.
- Direct edits of the library tree are committed by `LibrarySync`
  (`acp/src/registry/library/sync.ts`). The ACP process starts it after the
  first Registry action. It watches the tree, ignoring `.git` and generated
  names, and debounces for 1 s. Under the library lock it commits the dirty
  canonical paths. Each project's state (`projects/<key>/{tasks.sqlite,
  task-attachments,plans,workspace.jsonc}`) gets its own `Sync project state
  <key>` commit; other paths are committed as `Edit …`. Each commit contains
  exactly its staged snapshot. LibrarySync then fetches (fast-forward only) and
  pushes. Edits made during a pass or after staging start one more pass. An
  offline or failed backup retries with exponential backoff from 30 s to
  10 min. A diverged library stops until it is resolved explicitly. UI request
  cancellation does not stop this writer. On ACP dispose it closes the watcher
  and timers and kills only fetch/push/clone. It then waits for local commit
  steps to finish before releasing the lock. Failures are logged as
  `registry:library-sync-failed` / `registry:library-watch-failed`.
- Protected filenames are never committed. Library dirty detection skips them
  (`registry:protected-path-skipped`); any write path, whole-tree replacement or
  link that would include one is refused. The name check
  (`acp/src/registry/protected-files.ts`, `protectedName`) applies to every path
  segment and matches `.env` and `.env.*` (except `example.env`, `sample.env`,
  `template.env`), `.token`, `.pem`, `.key`, `.p12`, `.pfx`, `.local.json[c]`,
  `.local.y[a]ml`, `id_rsa`, `id_ed25519`, `id_ecdsa`, `.npmrc`, `.netrc`,
  `.git-credentials`, and names ending in `token(s)`, `credential(s)`,
  `secret(s)`, `api-key`/`api_key`, or `private-key`/`private_key` (after `.`,
  `_` or `-`), optionally followed by `.json[c]`, `.y[a]ml`, `.txt` or `.toml`.
  Checks: `assertSafeCommit` reads the staged diff and, for pathspec commits,
  unstaged edits too; `assertSafeTree` walks hidden and ignored directories
  before a whole-tree replacement or link; `pushLibrary` scans every commit in
  the outgoing range (`<remote branch>..<branch head>`, or the full history when
  the remote branch is missing), so a credential added in one commit and removed
  in a later one still blocks the push. A refusal raises
  `ProtectedFileError` ("Registry blocked a possible credential file…");
  `LibrarySync` does not retry it with backoff.
- Every Desktop Registry action, diff and post-action snapshot is serialized
  across ACP processes by a `proper-lockfile` lock at `~/.pi/registry.lock`,
  as well as a process-local queue. Remote/branch changes retire the library
  under that lock, as described above. Configuration and tag editors do not hold it. Confirmation dialogs run after
  the lock is released; the action is then rebuilt under the lock and its
  evidence rechecked before any write. A changed registry during the dialog is
  refused as stale. Failure releases
  the lock and queue; crashed owners expire after two minutes. Lock acquisition
  retries for up to ten minutes and never falls back to unlocked access.
  Cancelling one `pix/registry/action` or diff request aborts only that
  operation's lock wait and Git children. Diverged resolution uses
  `pix/registry/action` with `merge` / `mark-merged` (type + name; `merge` takes
  an optional `writeConflictMarkers` boolean) and `merge-project` /
  `mark-merged-project` (scope `tasks|plans|workspace`). `pix/registry/action`
  with `restore` (type + name + `revision` + `generation`) restores a published
  resource to an earlier library revision; see [project state](resource-registry-project-state.md).
- Desktop catalog **History** (`pix/registry/action` `history`) lists up to 30
  commits touching the resource's publication paths, only when those paths are
  clean; pending library edits refuse history. Selecting an entry returns a diff
  preview against the current publication. **Restore** is offered only for a
  previewed revision. ACP asks for confirmation via Desktop elicitation before
  applying the restore, and refuses it as stale if
  the `generation` (hash of remote, branch, paths and latest path commit) changed.
  The catalog shows library sync state from the snapshot (`librarySync`).
- Desktop catalog **batch** (`pix/registry/action` `batch` with `generation` and
  `items`) carries 1–100 items of one homogeneous action: `link`, `unlink`,
  `publish` (local-only project resource → Project scope) or `restore`
  (reviewed revision). The selection is bound to the snapshot `generation`; a
  stale or invalidated snapshot rejects it. Preflight failure of any item rejects
  the whole batch before any write (`Skipped: another selection failed
  preflight.` on the other items). After preflight, `link`/`unlink` create no
  library commit. Batch `link` records the same revision/key tracking as
  Install; batch `unlink` clears that tracking, including pending-transaction
  recovery. `publish` and `restore` create exactly one library commit for
  the batch, then push. Restore applies only to clean publication paths and
  still requires the confirmation step. Project-side failures after preflight are
  reported per item (`Published; project update failed: …`, or
  `Committed locally; …` when a later step fails). Desktop shows per-item results
  under **Batch results**. After a batch with a successful skill `link` or
  `unlink`, Desktop shows a notice to run `/reload`; it does not reload skills.
- Desktop shows library link state with friendly labels: `LINK: OK` as
  **Installed** (only in the name's tooltip) and `LINK: BROKEN` as **Broken link**, with the project path as the
  hint. Registry does not overwrite a conflicting link.
- `pix/registry/diff`
  takes `mode: compare|merge` and `type: "project"` with `artifact`; its file
  entries may carry `conflict: true`.
- On a graceful ACP shutdown (connection closed) the Registry service aborts lock
  waits, kills running Registry Git children and awaits the aborted operations,
  so the lock is released before exit and new requests are rejected. An ACP
  killed before that completes still leaves the lock until it goes stale.
  Timing constants live in `acp/src/registry/lock-timing.ts`; Desktop derives
  its refresh RPC timeout from them.
- Legacy `resource-registry-desktop-<PID>` clones are not reused or created by
  new processes. They may be deleted when their old ACP owners are stopped;
  deleting a checkout in use by an older running process is unsafe.
- Scope is relative to the currently configured registry, not every possible
  registry. Unpublication is shared; already installed copies remain unchanged.
- No silent overwrite of an unrelated same-named remote resource, including
  provenance that belongs to another registry/branch. Remote-only resources
  must be installed before editing tags. Local editing needs no Git connection.
- Tags allow at most 32 entries, 64 characters each, without commas, newlines
  or NUL. Agent frontmatter rejects non-string-array tags. Malformed optional
  skill tag metadata does not hide an otherwise usable catalog entry.
- Editing preserves unrelated YAML/body, rejects malformed/duplicate tag
  frontmatter and symlinked paths, and refuses stale file contents after an
  asynchronous dialog. Cancellation and failures must not overwrite newer work.
- A resource linked into the project is edited at its verified canonical
  library target, never through the symlink. A link that fails validation is
  refused with an error. The resulting library edit is committed by library
  sync like any other library edit.
- Actions remain workspace-scoped and validate resource type and safe name.
  The ACP build must include the standalone Registry service for live verification.

## Verification

`acp/test/registry-scope.test.ts` covers content-neutral scope moves in another
project (not registry changes) and convergence of matching copies.
`acp/test/registry-propagation.test.ts` covers explicit clean-update propagation,
skipped diverged/opted-out/missing projects and the pre-write local-edit race;
`desktop/src/app/registry-store.test.ts` covers that refresh and push do not
trigger propagation. `acp/test/registry-link-actions.test.ts` and
`acp/test/registry-review.test.ts` cover link batches and confirmation review. Run targeted
registry/metadata, ACP command-validation and Desktop unit tests,
tools-suite typecheck and Desktop/ACP typechecks. Real UI QA checks both tabs,
tag editing/search and both conversion directions with retained evidence.

<!-- pix:wiki-check {"version":1,"status":"clear","contentHash":"e40f7f68076e7dabcc7cd8e779102b2ad9f5a69e270000144a4c0900e412429f","checkedAt":"2026-10-31T00:18:17.197Z","modelRef":"zai/glm-5.3-flash","scope":"retrieved-passages","checkedSources":12,"candidateSources":56,"reportLanguage":"ru"} -->
