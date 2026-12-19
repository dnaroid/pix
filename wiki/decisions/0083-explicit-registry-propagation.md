# 0083 — Explicit Registry propagation

- Status: accepted
- Recorded: 2026-12-19
- Decided: 2026-12-19
- Owner / approval evidence: user request to stop enumerating known projects after Push and Refresh.
- Governing spec: [Registry publication scope and tags](../work-management/registry/resource-registry-publication-tags.md)
- Replaces: [0081](0081-registry-clean-update-propagation.md)

## Context

Managed links share library files. Updating them does not require opening other projects or copying bytes.

## Decision

Keep cross-project copy propagation explicit through ACP. Desktop does not schedule it on Push or Refresh. Keep library sync and dependency checks before destructive publication changes.

## Alternatives

Scanning recent projects for legacy copies would still access unrelated roots and compete for the library lock even when every installation is linked.

## Consequences

Independent copies can become stale until explicitly updated. Linked edits are already shared on disk; loaded skills may still need a reload.

## Revisit when

Users need opt-in synchronization of independent copies across projects.
