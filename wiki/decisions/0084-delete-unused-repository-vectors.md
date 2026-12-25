# 0084 — Delete repository vectors the current snapshot does not use

- Status: accepted
- Recorded: 2026-12-26
- Decided: 2026-12-26
- Owner / approval evidence: the user decided in conversation that stale vectors must never be kept, regardless of free space, and that the cost of embedding again does not matter. No separate signed artifact exists.
- Governing spec: [Native repository search](../search/native-repository-search.md)
- Replaces / replaced by: supersedes only the vector-retention clauses of [0066](0066-native-repository-semantic-search.md)

## Context

0066 kept every paid vector, including those of edited and deleted content. Each edit
therefore grew the Code and Knowledge databases until they reached their size limit.

## Observations and sources

- Observed in this repository: `code.sqlite` reached its 256 MiB limit and publication failed
  with `SQLITE_FULL`. About 20,000 of its 31,083 vectors belonged to no current chunk.
- After the first publication with pruning, 9,287 vectors remained and 101 MiB were free.
- These are local measurements; no durable artifact was retained.

## Decision

Publishing a changed Code or Knowledge snapshot deletes all vectors that snapshot does not
use, in the same transaction and before inserting rows. With a configured provider, vectors
of other identities are deleted as well. Without configuration, vectors of current chunks
stay, so turning semantics off does not discard them. Session, task, commit and Settings
vectors are outside this decision.

## Alternatives

- Delete only when space runs out: keeps more reusable vectors, but the user rejected keeping
  stale data at all.
- Raise the limit: only postpones the same failure.

## Consequences

Restoring old content, switching branches or returning to a previous model embeds again and
can incur charges. Cached query vectors are also dropped on each changed publication.

## Revisit when

Repeated embedding after branch or model switches becomes a noticeable cost or delay.
