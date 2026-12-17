# 0082 — Retire project supervision without replaying queued work

- Status: accepted
- Recorded: 2026-12-17
- Decided: 2026-12-17
- Owner / approval evidence: the user explicitly requested implementation of
  `.pi/plans/remove-project-supervisor.md` with safe migration and verification
  in Pi session `01a283b4-8ce1-7181-9986-bc609e5089d4`. This records the
  decision, not release acceptance.
- Governing spec: [ACP](../architecture/acp.md)
- Replaces / replaced by: replaces [0077](0077-project-supervisor-session.md)

## Context

Removing the privileged session also revokes its mandate. An old assignment
must not run merely because someone opens a worker chat, yet that chat and
the user's unsent messages must remain available.

## Observations and sources

The former dispatcher queued ordinary prompts. Worker messages and early
digests used ordinary UUIDs; the association with a sender did not survive a
restart. Users can also quote the old preambles. The shared tab snapshot can
be opened first by either client. [Recovery fixtures](../../acp/test/queue-recovery.test.ts)
cover both orders and a missing or unreadable project registry.

## Decision

Remove the role, its tool, background actions, delegation and dedicated model
slots. Old chats have ordinary session semantics. Users launch saved tasks and
plans explicitly; neither a historical mandate nor a subagent inherits that
authority. Keep the old project archive inert and protected from cleanup.

Before either client can dispatch persisted work, move each suspect automatic
or fork queue as an ordered batch to manual review. Preserve the existing
deferred queue first. Serialize migration and later writes across processes;
refuse unsafe overwrites. Never interpret historical service replies as prompts.

## Alternatives

Hiding controls alone leaves background delivery intact. Filtering only digest
IDs or consulting the project registry misses worker prompts. Deleting matches
can destroy user text, and pausing every project queue blocks unrelated work.

## Consequences

An ordinary message in a held batch may need manual review. Old clients must
be stopped before upgrade: they do not honor the new lock or the hold. A
downgrade may reactivate stored authority. Project-wide automatic rework and
answers on the user's behalf are intentionally unavailable.

## Revisit when

Revisit the hold if another historical delivery format is found. Any future
cross-session authority needs a separate decision on consent and provenance.
