# 0080 — Code health as a reusable whole-project suite scanner

- Status: accepted
- Recorded: 2026-12-06
- Decided: 2026-12-06
- Owner / approval evidence: user requests in a Pi session: implement code
  health as a pi-tools-suite module usable on any project, then record this
  decision and lower the weight of type escapes in test files. Conversation
  only; no durable transcript is cited.
- Governing spec: [Code health](../tools/code-health.md),
  [Tools suite](../tools/suite.md)
- Replaces / replaced by: none; deviates from the
  [pix-code-health proposal](../proposals/pix-code-health/proposal.md)

## Context

The [pix-code-health proposal](../proposals/pix-code-health/proposal.md) came
out of a five-round council. It warned against building infrastructure before a
useful signal existed. It suggested a Pix-specific pilot, possibly tied to the
Observer or to agent settle events, with any LLM analysis opt-in. The user
wanted a working tool instead: a deterministic scan of the whole repository that
any project can run.

## Observations and sources

- Implementation: `external/pi-tools-suite/src/code-health/` and tests in
  `external/pi-tools-suite/test/code-health.test.ts`.
- Parent smoke runs on this repository (measurement files under
  `.pi/artifacts/code-health/`, disposable): about 3,000 files, about 10.5 s
  cold and 0.9 s with a warm cache, with ast-grep available.
- First run, ast-grep: 179 high, 1,831 medium, 2,495 low findings. Most
  `types.any` and `types.double-cast` matches were mocking and fixture casts in
  test files, and test files reached the hotspot list.
- After collapsing those two rules in test files into one low finding per rule
  and file: 177 high, 890 medium, 1,274 low with ast-grep; 166 / 848 / 1,232
  with the regex engine only. The top 15 hotspots contain one test file, ranked
  for lint suppressions.
- ast-grep and regex agreed closely on empty catches (40 vs 38 before later
  false-positive fixes; 38 in both runs above).
- Not measured: whether agents or users act on the report, or the precision of
  each rule beyond manual spot checks.

## Decision

- Ship code health as the `code-health` pi-tools-suite module, enabled by
  default. It is project-agnostic and scans the whole repository, not a diff.
- Analysis is deterministic: lexed regex rules, optional ast-grep when it is
  installed (never installed automatically), duplicate detection and an import
  graph. No LLM call and no file content leaves the machine.
- It runs only on the manual `/health [--fresh]` command and posts a report
  message. It is not tied to the Observer, settle events or reminders and does
  not inject anything into the agent on its own.
- Results are cached per project by content hash.
- In test files, `types.any` and `types.double-cast` collapse to one low
  finding per rule and file with a count.

## Alternatives

- The proposal's Pix-specific pilot with Observer integration or automatic
  post-settle checks: not chosen. It needs a change to the Observer contract
  (see [0034](0034-heads-up-observer.md)) and an automation budget, and its
  benefit was unproven.
- LLM-assisted analysis: not chosen; it needs separate consent to send files
  and costs money per run.
- Diff-only checks: not chosen; whole-project hotspots and dead code need the
  full graph, and the cache keeps repeat scans cheap.
- Dropping type rules in tests entirely: not chosen; one low finding keeps the
  file visible without dominating totals.

## Consequences

- Any project gets a hotspot report without setup; ast-grep improves accuracy
  where present.
- Findings are heuristics, not proof of defects; totals stay large on a big
  repository, so the report relies on hotspots and capped examples.
- Being manual, the report helps only when someone asks for it.
- Rule or severity changes need a cache format bump to avoid stale results.

## Revisit when

- Users or agents ignore the report, or a rule's false positives dominate it.
- A use case appears for automatic triggers, Observer delivery or agent
  reminders, with consent and a budget.
- Scan time on large repositories exceeds the configured budgets regularly.
