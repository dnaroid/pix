# Resource Registry: project state

## Type

Change

## Lifecycle

Implemented; this is the current project-state registry contract.

## Goal

Synchronize project-scoped tasks, plans, and workspace state through the
private Git registry without making task attachments depend on machine-specific
absolute paths.

## Scope

- Desktop Registry push/pull/sync for tasks, plans, workspace and project.
- Project provenance in canonical `.pi/registry.jsonc` (with read-only legacy
  lookup of `.pi/registry.json` when the canonical file is absent).
- Portable synchronization of SQLite task rows and SHA-256 content-addressed
  attachments from `.pi/tasks.sqlite` and `.pi/task-attachments`.
- Pix Desktop local project-state initialization for workspaces that do not yet
  have a `.pi` directory.

## Remote layout

For project key `<key>`, the registry stores:

- `projects/<key>/tasks.sqlite` (transaction-consistent online backup)
- `projects/<key>/task-attachments/<sha256>` for blobs referenced by the
  synchronized SQLite attachment association table
- `projects/<key>/plans/`
- `projects/<key>/workspace.jsonc`

Legacy `projects/<key>/TODO.md` files are ignored; Registry does not publish,
fetch, report or delete them.

The Registry SQLite copy is a consistent transport snapshot: neither side
copies a live database's raw bytes without its WAL. Task descriptions contain
plain text, and attachments are related by hash and task id inside SQLite,
not by embedded `file://` or portable text markers. There is no legacy
JSONC/task overlay import or fallback.

## Behavior

- Registry provenance is JSONC. Status/read operations are side-effect free;
  malformed or unsupported provenance is an error and is never bypassed by
  falling back to the legacy file. The first subsequent provenance write
  migrates legacy state by publishing the complete canonical document
  atomically without clobbering a concurrently created canonical file, then
  removes the legacy file only if its contents are unchanged. A failed legacy
  cleanup is logged but does not undo the successful canonical write. Registry
  writes add the Registry editor schema reference only when `$schema` is absent.
- Manifest version: `.pi/registry.jsonc` is version `2` exactly when it records
  `links` or a pending link transaction (`pending`); otherwise it is version `1`.
  Version 1 never carries links. Provenance writes preserve `links` and
  `pending`; only the link transaction under the project manifest lock changes
  them.
- Project links (`acp/src/registry/links.ts`) are symlinks from
  `.pi/skills/<name>` and `.pi/agents/<name>.md` (plus an optional companion
  directory) to the library. Link and unlink journal `pending` in the manifest
  under `.pi/registry.jsonc.lock` (level 2, taken after the library lock).
  Inside a Git work tree, linking refuses when the project path is tracked or
  not ignored; `.gitignore` is never edited (non-repositories pass). An
  interrupted link rolls forward only when all its symlinks exist exactly,
  otherwise it rolls back; an unlink always rolls forward. Only exact symlinks
  are removed. Link refuses any existing path (`broken`, `foreign`, `replaced`,
  `unsafe-parent`) without overwriting it; unlink refuses `replaced`, `foreign`
  and `unsafe-parent`, but removes a `broken` exact link.
- Library-link publication (`resourceRegistry.linkPublications`, default `true`;
  `false` opts out and keeps project copies on install and publish) connects links to
  Registry actions. Publish replaces the just-published project copy with a link
  into the library only after a full match, including hidden and generated files
  that publication hashes omit (adopt via staging `.registry-<id>/`). Project-only
  files are never discarded. If linking is refused (Git
  guard, foreign path, hash drift), the publish still succeeds, the copy is kept
  and a warning is shown. Push of a linked resource is a no-op. Make-local on a
  linked resource materializes a copy and keeps the publication. Uninstall of a
  linked resource removes only the exact link. Remove is refused while any
  indexed project links the publication. Linking projects are indexed in
  `~/.pi/registry-index/projects.json`.
- Install (`install` and `install-global` in `installResource`,
  `acp/src/registry/resources.ts`) with link publications enabled first recovers
  any pending link transaction, requires a determinable library revision and
  then links the skill or agent (plus companion) into the library through the
  same Git guard as publish. Install never falls back to a copy and never
  overwrites an existing path: a refused, foreign or differing path fails the
  action and leaves the existing files untouched. An agent definition is
  validated before linking. With `linkPublications: false`, install writes a
  copy as before. `install-global` fails unless the resource is still
  globally scoped. A retry runs the same recovery first, so a failed or
  interrupted install can be repeated safely (`acp/test/registry-link-actions.test.ts`).
- Scope toggle and project-key migration journal a `relink` pending transaction
  in every linking project (manifest `pending` op `relink` with
  `moves: [{key, from, to}]` and optional `staged` flag). Preflight refuses the
  move if any link is not `ok`; afterwards each link settles by where the
  library bytes ended up (failed move → old targets). Recovery rolls a relink
  forward only when every new target exists and every target used only by the
  old entry is gone; otherwise it rolls back. Links shared by both sides are
  untouched. Restore of an agent whose companion appears or disappears uses the
  same journal.
- Registry ACP action `restore {type, name, revision, generation}`
  (`acp/src/registry/resource-restore.ts`; the parser in
  `acp/src/acp/desktop-commands.ts` accepts only hex revisions of 7–64
  characters). The revision must resolve to a commit that is an ancestor of the
  library HEAD, and the resource must exist at its current publication path in
  that revision; otherwise it is refused with no changes. After confirmation,
  uncommitted library edits to the resource are committed as
  `Checkpoint <type> <name> before restore` (via `commitLibraryPaths` with
  `push: false`). The resource, and for agents its companion, is then restored
  exactly (files added later are removed) and committed as
  `Restore <type> <name> to <short>`, which is pushed. The branch is never
  reset. Identical content is a no-op; a checkpoint created in that case is
  still pushed. Desktop exposes restore through the catalog History action (see [publication tags](resource-registry-publication-tags.md)). A crash journal,
  `.git/pi-registry-restore.json` in the library, is written after the
  checkpoint and before `git restore` touches the worktree, and removed once the
  restore is committed or rolled back. Opening the library recovers an
  interrupted restore under the library lock: a landed commit is kept, otherwise
  the journaled paths return to the checkpoint, so a half-applied restore is
  never committed as an ordinary edit. A corrupt or unreadable journal is never
  replayed: library open fails with an error and the journal stays in place for
  inspection. If a rollback finds untracked, non-ignored files under the
  journaled paths, recovery deletes nothing and publishes nothing; it fails,
  keeps the journal, and asks the user to move those files aside before
  retrying. Moving them aside is manual; the library does not do it.
- Batch publish stages project copies in a private `.git/pi-registry-publish-<6 chars>/`
  directory that contains a `.pix-publish-staging` marker file. Opening the
  library under the library lock recovers interrupted restores first, then
  removes only such marked staging directories. Unmarked `pi-registry-publish-*`
  directories, other names and symbolic links are left untouched.
- A kill after the library publish commit but before the project copies are
  adopted as links (test phase `commit`) leaves those project copies as plain
  local copies. No link is created; status reports them as `untracked-local`
  when the remote resource exists. The library commit made before the kill is
  kept and the restore journal is removed (`registry-batch-crash.test.ts`).
  A kill during the subsequent push (test phase `adopt`) keeps the created links
  and reports `up-to-date`.
- Status, project scan (`linked-resources.ts`), agent-model edits and tag edits
  (through the verified canonical target) validate links, and the Desktop
  sidebar poll checks them (`sidebar_registry_links.rs`). The flag defaults on;
  `false` opts out.
- The package generates and exports TypeBox editor schemas at
  `schemas/workspace.json` and `schemas/registry.json`. Desktop's four workspace
  config writers add the workspace `$schema` reference when absent; they retain
  an existing custom `$schema`, comments, and unknown fields.

- Desktop schedules a background catalog refresh three seconds after ACP is
  ready for the active workspace, without requiring the Registry panel to open.
  Busy operations, Registry actions and project sync defer the request until a
  new quiet three-second interval. Workspace/client changes, disconnection and
  teardown cancel pending timers; reconnect schedules a new load. In-flight
  responses retain the Registry store's workspace/lifecycle stale-response guards.
  A failed background load logs `registry:action-failed:refresh` as a warning
  and shows no error toast; user-initiated refresh still reports errors.

1. `push tasks` validates the local SQLite v1 schema, task payloads, rows and
   attachment association integrity, then uses SQLite online backup to capture
   a transactionally consistent snapshot (including committed WAL content).
2. Only blob hashes referenced from `task_attachments` participate in the
   Registry artifact. Each referenced blob is verified for safe regular-file
   containment, size and SHA-256; removed references are omitted remotely.
3. `pull tasks` checks remote SQLite schema, rows and blobs; imports rows into
   the existing local database within `BEGIN IMMEDIATE` and copies blobs as
   immutable content-addressed files. It does not rename the live DB inode.
4. Push and pull enforce the project provenance/observed hash for the
   transaction boundary. A concurrent task write cannot silently be turned
   into an all-task Registry replacement; it must be reviewed/retried.
5. The task artifact hash is canonical JSON of sorted task rows (including
   revision/position), attachment metadata and associations plus every linked
   immutable blob's bytes. WAL/SHM file bytes, free pages and SQLite packing
   are excluded. Editing a linked blob produces a checksum error.
6. The remote revision for `tasks` follows both
   `projects/<key>/tasks.sqlite` and `projects/<key>/task-attachments/`, so a
   remote attachment-only change participates in update/conflict detection.
7. The registry Git commit stages the current project's directory in the
   disposable clone. Other project keys and reusable skills/agents are not
   included.
8. Pix Desktop owns one background project-state sync coordinator. A successful
   per-row SQLite task write marks `tasks` dirty; saving a canonical Markdown
   plan (`.pi/plans/**/*.md`, excluding
   generated/temporary paths) marks `plans` dirty; successful
   Desktop saves of `.pi/workspace.jsonc` mark `workspace` dirty. The fast sidebar
   Registry poll also reports project artifacts that changed outside those
   Desktop save paths, so agent/external edits enter the same coordinator. Those
   external-change signals also refresh the corresponding local Desktop store
   before sync: `tasks` reloads the SQLite task view, while `plans` reloads the
   plan document snapshot. A queued signal is discarded if the
   workspace changed before it is applied.
   Canonical changes are determined by the Registry payload, **not directory
   timestamps or SQLite sidecar activity**. The native poll and ACP use the same
   filtering contract: only non-service Markdown files under `.pi/plans/` are
   plan data; skill and agent packages include their authored scripts/assets
   but skip hidden, temporary, backup, lock, log, cache, build and generated
   paths. Examples excluded from Registry dirty detection and publication are
   `.DS_Store`, `*.tmp`, `*.bak`, `*.lock`, `*.log`, `*~`, `.cache/`,
   `node_modules/`, `__pycache__/`, `artifacts/`, `build/`, `dist/`,
   SQLite `-wal`/`-shm`/`-journal` and unrelated `.pi` files. The one
   exception is `vendor/build/` and `vendor/dist/` inside a skill or agent
   package: those are payload and are kept (`registry-canonical.test.ts`).
   Credential-like filenames are never payload: dirty detection skips them
   (`registry:protected-path-skipped`), and a commit, push, whole-tree
   replacement or link that contains one is refused (see Protected filenames in
   [publication tags](resource-registry-publication-tags.md)). Agent notes with
   no valid agent definition are not standalone Registry resources. The
   unchanged backup-only plan scaffold is not a local Registry plan artifact.
   SQLite task comparison remains a transaction-consistent **logical** hash of
   rows, revisions, ordering and referenced blob content, capturing committed
   WAL changes without hashing sidecar bytes. Unlinked task-attachment blobs
   do not trigger sync. A canonical change is still detected by periodic
   polling even when it originates from an agent or external editor.
   Publishing a plan sends only canonical Markdown; pulling it updates the
   canonical Markdown while preserving local backup/scratch files. A
   scratch-only local plans folder without provenance must never delete a
   different project state's remote plans.
9. Dirty project-state writes are debounced for approximately 900 ms. Repeated
   writes to one artifact collapse into one push, while more than one dirty
   artifact collapses into one project operation. The automatic request is
   `sync-project`, handled directly by the ACP Registry service; it never
   opens confirmation dialogs or emits successful-push notifications. It syncs
   tasks/plans/workspace only. It never publishes or updates skills/agents,
   including newly discovered Local-only ones (those are published explicitly).
   Unsafe/conflict/removal states are not automatically pushed. It never
   promotes a resource to Global (see publication/tags spec).
   Untracked remote collisions and changed tracked content (published bytes
   differing from the baseline) return actionable errors without overwrite;
   explicit foreground push retains confirmation. Diverged project artifacts are
   never merged automatically; they are resolved only by the explicit Merge or
   Mark as merged actions (see publication/tags spec).
   Initial/refresh snapshots seed safe local-only/local-changes project artifacts
   only; Local-only project resources are not scheduled for sync.
   Persistent poll observations neither restart debounce nor clear terminal
   errors, and different artifacts are retained while pending or in flight.
10. Background sync never takes the Desktop foreground-operation lock. Registry
    actions are workspace-scoped: Desktop sends the workspace cwd to ACP, and
    ACP executes filesystem/Git operations directly in its Registry service.
    No Pi runtime or conversation session is created, loaded, or required. A
    blocked sync remains pending and retries on a short idle cadence instead of
    dropping dirty state. Background project sync does not
    occupy the foreground Registry action slot, so resource-menu commands remain
    available. Selecting one reserves that slot and waits for the current
    background RPC to settle (including failure), preventing another automatic
    batch from starting in the meantime. The queued command proceeds only if its
    workspace/client generation, publication target/scope and action availability
    are still current. A stale workspace/client completion is discarded; changed
    publication targets or unavailable actions report an error requiring reselection.
    Reset cancels/releases the waiter. Duplicate foreground selections remain
    blocked. Project initialization and cleanup remain disabled during background
    sync; unrelated Desktop UI stays available.
11. Dirty state is removed from the current batch before an RPC starts. If the
    same or another artifact changes while that RPC is in flight, the new dirty
    state survives and starts another debounced pass after the current pass
    completes.
12. Workspace changes reset coordinator state with a generation guard, so a late
    response from the previous workspace cannot clear or overwrite the new
    workspace's pending/sync UI state.
13. A retryable ACP busy race returns to `pending`. Other thrown background-sync
    failures, including authoritative snapshot errors, become an `error` state
    and retain the dirty artifacts. A later
    local edit or foreground Registry action can retry that retained state.
14. Opening or reading a workspace with no `.pi` directory is side-effect free:
    task/document reads return empty state and do not create `.pi` or modify
    `.gitignore`. The first Desktop write creates only the required storage:
    task creation initializes `.pi/tasks.sqlite`; plans create their needed
    `.pi/plans/` directories; settings write their configuration file; and
    attachment blobs may be saved before the first task row. These lazy writes
    do not constitute full Registry initialization. The optional **Initialize
    project Registry** action creates the complete scaffold: schema-v1
    `.pi/tasks.sqlite` with WAL, `.pi/plans/` and `.pi/task-attachments/`, then
    reloads project tasks and documents. After a successful Initialize or Clean,
    the Registry catalog is refreshed immediately so the project row reflects
    the new state. Remote Registry setup is separate.
15. When a new `.pi` directory is created, Desktop appends `/.pi/` to the
    workspace root `.gitignore` before creating it, unless an existing literal
    `.pi`, `.pi/`, `/.pi` or `/.pi/` rule already covers it. Existing ignore
    rules and their LF/CRLF convention are preserved; this does not untrack
    files already tracked by Git. An already-existing `.pi` is not retroactively
    added to `.gitignore`. Permission or other write failures are reported and
    do not claim that the requested save succeeded. Plans, but not TODO,
    participate in Registry project-state sync.
16. `.pi/workspace.jsonc` is a project artifact with the same project-key,
    provenance, status, conflict confirmation, and push/pull semantics as tasks
    and plans; its remote path is `projects/<key>/workspace.jsonc`. A diverged
    workspace merge never writes conflict markers into it; conflicting edits are
    made manually in `.pi/workspace.jsonc`, then Mark as merged.
    Pulling it refreshes Desktop project settings; switching back to the scripts panel loads the
    pulled launch commands. The whole file is synchronized without redaction:
    do not put credentials or private shell arguments in it unless the private
    Registry remote is trusted to hold them. The Desktop ACP Registry request
    validator accepts `workspace` for `push-project`, `pull-project` and `sync-project`,
    while still rejecting unknown project scopes.
17. A workspace Git repository is optional. An explicit
    `resourceRegistry.projectKey` takes priority. Otherwise Registry derives a
    key from Git `remote.origin.url` when available. With neither, it silently
    generates a unique `local-<uuid>` identity in `.pi/registry-project-key`
    (atomic, persistent and preserved by Desktop Clean .pi). This fallback is
    reused across refreshes/restarts and independent across workspaces; it is
    never written as an explicit config override. If a valid `origin` later
    appears, its derived key takes precedence automatically, while the stored
    fallback remains available if `origin` is removed. Existing publications
    under a previous key are not silently moved or overwritten: provenance
    mismatch continues to require review. The project-sync row then offers two
    actions (ACP `keep-project-key` / `migrate-project-key`, implemented in
    `acp/src/registry/project-key-migration.ts`): **Keep current key** saves the
    key already tracked in provenance as `resourceRegistry.projectKey`;
    **Migrate to origin key** renames `projects/<old>` to `projects/<origin key>`
    in the registry (one commit, pushed), rewrites provenance keys/revisions
    (hashes unchanged), and clears the explicit override. Migration refuses when
    the target key already has registry state or tracked keys are ambiguous.
    Missing `.pi` is not created by
    catalog refresh and does not generate a project-key warning; reads remain
    side-effect free, while Desktop writes lazily create only their required
    `.pi` storage. Full project-state scaffold initialization remains optional.
    Reusable skills/agents remain usable
    without Git. Interactive remote setup gives generic Git URL guidance when
    no remote is configured, rather than presenting an example repository as
    a usable value.
18. Pix Desktop presents reusable Registry resources as an IDE-style catalog.
    Project artifacts stay in the dedicated project-sync review surface and do
    not appear in the reusable-resource browser. Reusable resources that exist
    in this project appear under **Installed**, regardless of publication;
    remote resources without a local copy appear under **Available**.
    Each card separately shows a **Local** or **Published** badge, with
    synchronization/conflict state shown independently.
    Stale provenance entries with neither a local nor a current
    remote copy do not masquerade as Available entries. Search and resource-
    type filtering apply only within the active catalog section. Each section
    lists skills (graduation-cap icon) before agents, including in search results.
    Existing install/update/push/uninstall/remove actions keep their current Registry
    semantics. **Installed** shows project resources and remains available when no
    remote is configured; in that state the snapshot scans local skills/agents
    and exposes only local actions. **Available** is the uninstalled remote catalog and
    prompts for connection when no remote is configured. Project-state
    initialization is likewise independent: an uninitialized tasks/plans
    scaffold does not hide the reusable-resource catalog.
    Routine local project-artifact changes (tasks, plans, workspace) display
    automatic background sync rather than a manual review/push prompt; resource
    changes never auto-sync. Actual conflicts, missing keys, remote
    changes and errors retain review actions and diagnostics.
    Installed agent cards with an explicit `models` entry, legacy `model`, or
    `modelByParent` mapping expose a selector backed by the existing searchable
    model catalog. Automatic and `modelSelection: frontier` profiles are
    excluded. Choices and per-agent resets live separately in
    `.pi/agent-model-overrides.json` as version 1 project state with a `models`
    map; it is independent of authored agent content and Registry
    synchronization, hashing and publishing. Reset removes that agent's choice
    and restores the current authored profile/parent mapping. A chosen primary
    applies only to fresh launches and preserves authored profile and branch
    fallback candidates. Explicit task, CLI, global and environment choices
    retain higher priority; economy and vendor policies continue to apply.
    Malformed or unsafe state fails closed during runtime loading and is refused
    for Registry writes. Canonical project cleanup preserves this file.
19. Foreground Registry actions (refresh/install/update/push/pull/uninstall/
    remove) use Registry-local busy state and do not take Pix Desktop's global
    operation-running lock. The rest of the workbench remains interactive while
    Registry Git/filesystem work runs asynchronously in ACP. Each foreground
    action has a client-side RPC timeout so its busy state always settles:
    refresh 330 seconds (the 120 s lock stale window, one 180 s Git network
    timeout and a 30 s margin, so a lock left by a killed ACP can be reclaimed);
    mutations (sync, push, install and similar) 15 minutes.
    Dialog-driven actions (configure, project key, tags) are unbounded. On
    timeout Desktop sends `$/cancel_request` and settles its busy state; ACP
    propagates the request signal to the Registry service, which stops waiting
    for the checkout lock, kills running Registry Git children, skips the
    post-action snapshot and releases the lock. A cancelled request does not
    roll back Git or filesystem steps already completed. Diff requests are
    cancelled the same way. Every failed foreground action, not only a
    timeout, logs the warning diagnostic `registry:action-failed:<action>`.
    User-initiated failures are also reported in the UI; the background
    startup catalog load only logs and shows no error toast.
    Workspace/client generation guards discard stale completions after
    a workspace switch or lifecycle reset. Registry-local controls may still be
    disabled while their own action is active. Local project initialization and
    reclaimable `.pi` cleanup follow the same rule: they use the Registry
    `actionId`, never the Desktop-global lock.
20. The ACP service returns an authoritative post-action snapshot directly;
    there is no extension widget event, runtime reload, or snapshot-event wait.
    The only library-side signal is the ACP notification `pix/registry/changed`
    `{generation, skills}`, emitted by the library watcher after a 600 ms
    debounce for canonical entry changes. Its `generation` is a per-process
    event sequence number, not the snapshot hash `generation`. Desktop keeps
    only newer events, marks its snapshot invalidated, and refreshes it in the
    background when idle; batches are refused while invalidated. A `skills`
    change shows a notice to run `/reload`. Desktop never reloads skills itself.
    Actions, diffs and their snapshots serialize access to the shared per-process
    disposable checkout and project provenance. Git runs in asynchronous child
    processes without a shell. Registry configuration retains the existing
    `resourceRegistry` JSONC layers and environment overrides for compatibility.
    Registry has no TUI module or `/registry` command.

## Compatibility

- There is no legacy `.pi/tasks.jsonc` or `.pi/tasks.d/` import, migration or
  fallback during ordinary Registry operations. Such files and local migration
  backups are ignored for dirty detection and not published; users retain
  control of their original files.
- SQLite schema v1 and canonical task attachments are the only supported
  Registry task representation. Task descriptions remain plain text; no legacy
  `file://` marker resolution or rebasing occurs.

## Invariants

- Registry attachment names cannot escape the task-attachment directory.
- Registry task attachments must be immutable SHA-256-named regular files;
  symbolic links, hard links and mismatched hashes are rejected.
- Task attachment references exist only in SQLite relations, not in text markers.
- Referenced attachment content participates in provenance hashing. A task push
  removes no-longer-referenced blobs from the remote Git artifact.
- Every successful Desktop task mutation reaches the background sync coordinator
  through the SQLite task save path; failed local persistence never
  schedules a remote push.
- Background project sync is coalesced to one in-flight Registry action. It does
  not force-push through provenance conflicts.
- The sidebar's cheap Registry task check hashes the same normalized task bundle
  as Registry provenance, including referenced attachment bytes, so a completed
  background push can converge back to a clean local indicator. Each poll first
  compares a metadata-only stamp (`tasks.sqlite`, its WAL, and the size/mtime of
  every `.pi/task-attachments/` blob) and rehashes the bundle only when that
  stamp changes; a WAL checkpoint may cause one extra rehash, never a missed edit.
- Desktop full project-state scaffold initialization is optional and idempotent;
  ordinary Desktop writes lazily create only the storage they require. The
  initialized marker always requires the complete scaffold: a regular
  `.pi/tasks.sqlite` plus project-owned regular `.pi/plans/` and
  `.pi/task-attachments/` directories. A bare `.pi` directory or unrelated
  `.pi/pix.jsonc` is not initialized state. Existing task content is never
  overwritten, and `.pi` plus scaffold subdirectories must be regular
  project-owned directories rather than symbolic links escaping the workspace.
- Initialization inspects an already-existing `tasks.sqlite` before accepting a
  concurrent publication race: it must be a regular file canonically inside `.pi`,
  and its schema version must be compatible.
  An existing symbolic link, directory, or escaping target is an error, never
  an idempotent-success result.
- The Registry panel reports the logical byte size of the current project-owned
  `.pi` tree plus the currently reclaimable generated-junk byte count. Size
  traversal never follows symbolic-link targets; a missing `.pi` is represented
  as absent rather than as an alternate storage layout.
- Total and reclaimable bytes are returned by one native storage inspection so
  the panel does not duplicate full-tree traversal. Desktop bounds local project
  inspection waits to five seconds; a stalled or failed storage inspection ends
  the loading state with a local unavailable/timeout status, and a later Refresh
  starts a new inspection instead of leaving `Checking…` indefinitely. A storage
  inspection timeout or failure does not disable `Clean .pi`: confirmation states
  that the size is unavailable rather than showing a stale reclaimable estimate.
  Cleanup still shares the action/storage mutex and revalidates the current
  snapshot, size result and error state after confirmation; known-empty storage
  and an inspection still loading remain disabled. Inspection failures emit the
  existing diagnostic warning once per failure streak; recovery or workspace
  reset allows a later streak to warn again.
- The Registry housekeeping menu also offers **Clean .pi in known projects…**,
  independent of remote Registry setup and the current project's storage meter.
  The destructive confirmation lists the current project and Pix Desktop's
  recent projects by name, including projects in other folders; same-named
  projects also show their parent folder. Failure details in the notification
  use the same names, while diagnostics keep full paths. The action never
  discovers projects by scanning the disk. If the project list or active
  workspace changes during confirmation, nothing is deleted. Only initialized
  projects are cleaned, using the same Manual Clean rules. Missing and
  uninitialized projects, duplicate canonical workspace paths and the home
  directory are skipped. A failure in one project does not stop the rest;
  the notification reports the total logical size removed from successfully
  cleaned projects, plus processed, skipped and failed counts. Bytes removed
  before a project's cleanup failed are not included.
- Registry cleanup is allowlist-based and never resets project state. The
  canonical top-level project directories are `agents/`, `artifacts/`,
  `file-history/`, `plans/`, `search/`, `workspace.jsonc.lock/`, `registry.jsonc.lock/`, `skills/`,
  `subagents/`, `task-attachments/`, `translations/` and `explanations/`.
  The retired `supervisor/` archive is separately protected, not canonical.
  Unsupported legacy `tasks.d/` is not canonical and is reclaimable.
- Cleanup preserves other canonical trees, but removes entries recursively inside
  `.pi/artifacts/` and `.pi/subagents/` while leaving those two container
  directories in place. Subagent cleanup preserves any scope containing
  owned-launch records; Manual Clean removes its other contents but retains
  `owned/` (unknown ownership fails closed) until async-subagent cleanup proves
  those launches drained and retired.
- `.pi/search/index.sqlite` is durable universal-search state, not disposable
  output. Manual Clean and TTL cleanup preserve the complete `search/` tree,
  including SQLite WAL/SHM sidecars. Session deletion prunes index rows; it does
  not delete the database. See [Desktop universal search](../../search/desktop-universal-search.md).
- Any other regular top-level directory directly under `.pi/` is non-canonical
  and is removed recursively, except the Registry library `registry/` and
  migration backups `registry-backups/`, and the library lock `registry.lock/`.
  Manual and TTL Clean never traverse or remove these paths, including when the workspace is `$HOME` (so
  `.pi` is `~/.pi`). Top-level regular files are allowlist-based too:
  `AGENTS.md` (untracked personal rules for Pix context),
  `pi-tools-suite.jsonc`, `pix-desktop.jsonc`, `pix.jsonc`,
  `qa_auth.jsonc`, `plan-launches.json`, `registry.json`, `registry.jsonc`, `tasks.sqlite`, `tasks.sqlite-wal`,
  `tasks.sqlite-shm`, `tasks.sqlite-journal`, `todo-plan.json`,
  and `workspace.jsonc` are preserved; other ordinary top-level files
  (for example temporary receipt JSONs and unsupported legacy `tasks.jsonc`)
  are reclaimable. The existing cleanup of `.DS_Store`
  and stale Pix temporary files still applies, while fresh Pix temp files keep
  their stale-age protection. `.pi/TODO.md` is non-canonical and is eligible
  for Clean and normal 72-hour TTL cleanup; it is not eagerly deleted merely
  because Registry synchronization was retired. Desktop retains legacy TODO
  document read/edit compatibility, but TODO is not a Registry task-link
  suggestion or Registry project artifact.
- Previously recorded `projectResources.todo` provenance is ignored when read;
  provenance reads remain side-effect free. The next provenance write prunes
  that retired entry. Existing remote TODO files remain ignored and are not
  destructively removed.
- Recursive removal uses no-follow traversal: symbolic-link targets are never
  traversed or deleted. A root `.pi` symbolic link or non-directory is rejected
  rather than followed.
- When Desktop opens an already-initialized project, it starts the same cleanup
  policy in the background with a 72-hour TTL. The project open path does not
  wait for cleanup and the foreground operation lock is not taken.
- TTL cleanup treats each direct child of `.pi/artifacts/` and `.pi/subagents/`,
  each non-canonical top-level file/directory (never `registry/`, `registry-backups/` or `registry.lock/`), and the other ordinary cleanup
  targets as one candidate. A candidate is removed only when its own modification
  time and every entry in its subtree are at least 72 hours old. The candidate
  is re-checked immediately before deletion so activity that begins during size
  accounting preserves it.
- Exception for parent-scoped sub-agent sessions
  ([decision 0072](../../decisions/0072-session-native-subagents.md)): a
  UUID-named `.pi/subagents/<parentSessionId>/` child is never removed by TTL
  cleanup while its parent session file exists. The parent is found through a
  child's `subagent_meta.parentSession` path or a `<timestamp>_<id>.jsonl` in the
  project's default Pi session directory (`PI_CODING_AGENT_DIR` or
  `~/.pi/agent`). Once the parent is gone, the directory is removed after
  24 hours of subtree inactivity. Unreadable directories and timestamp-named
  legacy run directories keep the 72-hour TTL. Manual Clean is unchanged.
  Deleting a parent session through ACP `session/delete` removes its
  `.pi/subagents/<parentSessionId>/` directory immediately, except a symlinked
  or non-UUID target or a directory that still contains `owned/`; a failed
  removal is logged and left to this background policy.
- Background cleanup is not run against a bare/uninitialized `.pi` directory.
  After it completes, Registry storage state is refreshed only if that project
  is still the active workspace. Manual Clean remains immediate and ignores the
  TTL.
- Desktop TODO and plan saves may lazily bootstrap a missing `.pi`, creating
  only their required document directories; task and settings saves likewise
  create only their required storage. A new `.pi` is ignored via a root
  `/.pi/` `.gitignore` entry before creation, without changing Git's treatment
  of already tracked files. Reads do not create storage. The optional full
  initialization action is distinct from these lazy writes. Attachments may be
  staged before the first task row; the eventual task save links them in
  SQLite.
- Markdown saves write and flush a temporary file through no-follow directory
  handles, then atomically replace the destination entry. A destination symlink
  installed before or during the save is replaced rather than followed.
- Concurrent Desktop full-scaffold initializers use create-or-inspect
  directories and SQLite transactions. On macOS, a first SQLite database is
  initialized in a private staging directory, explicitly checkpointed with
  `PRAGMA wal_checkpoint(TRUNCATE)` (requiring `busy == 0`), closed and flushed,
  then published with exclusive `renamex_np(..., RENAME_EXCL)`. A competing
  initializer cannot expose a version-zero database or replace an existing
  database/task rows; the published database is inspected before success.

## Verification

- ACP regression checks cover project-state push/pull,
  portable task attachments, attachment-only status changes, stale remote
  attachment removal, conflicts, and direct workspace-scoped operations.
- Desktop Rust task persistence tests cover reference-based local attachment
  pruning after successful task-document writes, idempotent `.pi` skeleton
  initialization without overwriting an existing task document, concurrent
  initialization with atomic task-skeleton publication, distinction between
  lazy writes and complete-scaffold initialized state, rejection of bare
  `.pi`/`.pi/pix.jsonc` initialized-marker bypasses and nonregular scaffold races,
  Unix symlink/nonregular scaffold rejection, symlink-safe Markdown replacement,
  and lazy document saves without full scaffold initialization. macOS first-db
  publication tests cover staging, checkpointing and exclusive publication.
- Desktop coordinator tests cover debounce, scope coalescing, busy deferral,
  changes during an in-flight push, retained error state, and foreground-lock
  independence.
- Registry store/panel tests cover local initialization without a ready ACP
  session, local `.pi` size/reclaimable-byte reporting and allowlist-based
  garbage cleanup, background TTL cleanup, stale-workspace lifecycle guards, and
  the Installed/Available separation and Local/Published badges for reusable resources.
  Sidebar tests cover
  pending/syncing/error presentation, initialization/storage wiring and the
  shared animated indicator. Rust coverage verifies that storage
  sizing/cleanup preserves the canonical data trees, empties artifacts/subagents,
  removes non-canonical top-level directories, applies the 72-hour TTL only to
  initialized projects, and does not follow symlink targets. The fast Registry
  check also uses task attachment bytes when comparing the `tasks` project
  artifact.
- ACP Desktop command tests cover `workspace` push/pull request validation and
  rejection of unknown scopes before the Registry RPC is dispatched.

## Risks / unknowns

- Legacy `file://` references in task descriptions remain plain text, not
  portable attachment associations. Users must explicitly save the files as
  canonical task attachments; Registry does not resolve or migrate those paths.
- Git remains the transport for attachment bytes, so very large or numerous
  task attachments can increase registry repository size over time even after
  current-state files are deleted from the latest tree.

## Evidence

- Confirmed by code: task push snapshots SQLite task rows and copies only
  referenced attachment blobs; task pull materializes those blobs under the
  destination's `.pi/task-attachments/<hash>` and imports the SQLite rows and
  attachment associations. Descriptions remain unchanged; no text markers are
  resolved or rebased. See `acp/src/registry/task-bundle.ts` and
  `acp/src/registry/task-database.ts`.
- Confirmed by tests: a pushed attachment is stored without the source
  workspace path, pulls into a new local task-attachment path, changes Registry
  status when its bytes change, and is removed remotely when no task references
  it.

<!-- pix:wiki-check {"version":1,"status":"clear","contentHash":"c82efffdcb2baf9008a541bcce50b840906f556a5f8458476daaa1c13f8948d8","checkedAt":"2026-10-31T13:59:09.615Z","modelRef":"zai/glm-5.3-flash","scope":"retrieved-passages","checkedSources":12,"candidateSources":50,"reportLanguage":"ru"} -->
