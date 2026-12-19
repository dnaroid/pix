# 0081 — Automatic propagation of clean Registry updates to known projects

- Status: superseded
- Recorded: 2026-12-13
- Decided: 2026-12-13
- Owner / approval evidence: user request in a Pi session: after a new
  skill/agent version is pushed, apply it in every known project and report
  the result in the status bar to reduce accidental conflicts. Conversation
  only; no durable transcript is cited.
- Governing spec: [Registry publication scope and tags](../work-management/registry/resource-registry-publication-tags.md)
- Replaced by: [0083](0083-explicit-registry-propagation.md)

## Context

A skill or agent installed in several projects goes stale in every project
except the one that pushed. The next local edit in a stale project then becomes
`diverged` and needs a manual Merge, even though nobody intended a conflict.

## Decision

- Only clean updates are applied automatically: status `update-available`,
  meaning the local hash equals the provenance baseline. `diverged`,
  `local-changes`, untracked collisions and other states are never touched;
  `diverged` copies are listed in the notification as needing Merge.
- The local hash is checked again immediately before the write. A user edit
  made after selection wins: the copy is left alone, the baseline is not
  advanced, and the resource is reported as a race conflict.
- Each project is independent. A missing or unmounted root is skipped as
  unavailable; a failure in one project or resource is logged and does not
  stop the batch.
- Projects bound to another remote/branch are skipped. A project or user opts
  out with `resourceRegistry.autoApplyUpdates: false` in `pi-tools-suite.jsonc`.
- Desktop shows one summary notification per batch (updated resources and
  projects, skipped copies) and stays silent when nothing changed. Sessions
  already running in a target project pick the new version up after reload.
- Triggers: after a successful push (single push, Push all, Sync project
  changes), and after a successful Registry refresh. Refresh fetches the
  registry and runs on project open and on background refreshes, so it covers
  both the project-open and the fetch trigger. It propagates the resources the
  refreshed snapshot shows as clean `update-available`, including the open
  project itself.

## Alternatives

- Notification only, no apply: not chosen; it keeps the stale copies that
  cause accidental divergence.
- Applying every update including diverged copies: not chosen; it would
  overwrite local work.
- Background daemon per project: not chosen; the known-project list and the
  Registry checkout lock already live in Desktop/ACP.

## Consequences

- Known projects means the Desktop recent-project list (capped by
  `MAX_PROPAGATION_PROJECTS`); projects not opened recently stay stale until
  opened.
- Files in other projects change without an explicit action there; the
  notification and the opt-out are the only controls.
- Propagation runs under the Registry checkout lock, so it delays other
  Registry actions while it runs.

## Revisit when

- Users report unexpected changes in projects they did not mean to update.
- Propagation time across many projects noticeably blocks Registry actions.
