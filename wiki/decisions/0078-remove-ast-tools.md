# 0078 — Remove AST agent tools

- Status: accepted
- Recorded: 2026-12-01
- Decided: 2026-12-01
- Owner / approval evidence: user request in a Pi session ("удали оба
  инструмента и их промпты"), after the parent reported session call counts
  (Edit ~28.7k, Grep ~6.3k, project_search ~3.4k, ast_grep ~2.8k,
  ast_apply ~1.85k) and that the AST-first prompt forced routing. Conversation
  only; no durable transcript is cited.
- Governing spec: [Tools suite](../tools/suite.md),
  [Async subagents](../tools/agents/async-subagents.md),
  [Headless tool API](../tools/headless-tool-api.md)
- Replaces / replaced by: supersedes the AST part of
  [0061](0061-subagent-scoped-ast-web-tools.md); its web grants for `research`
  remain current.

## Context

The `ast-grep` suite module registered `ast_grep` and `ast_apply` with a
mandatory "AST first" prompt. That prompt routed structural questions away from
cheaper text search and added prompt weight in every session.

## Observations and sources

Reported usage counts above come from local session history and were not
re-measured. Text search, reads and edits cover the observed workflows.

## Decision

Remove the `ast-grep` module, both tools, their descriptions and prompt
guidance, the subagent optional AST grant, the headless AST registration and
executable allowance, the AST eval case, the Linux AST preflight step and the
root `@ast-grep/cli` devDependency. Keep tool-name lists in DCP,
session recovery and TUI/Desktop renderers so older saved sessions still
classify and render these calls.

## Alternatives

- Soften the routing prompt but keep the tools: rejected by the user.
- Disable the module by default: leaves dead code and test surface.

## Consequences

Agents rely on Grep/rg, project_search and Read for code-shape questions and on
Edit/apply_patch for changes. Large structural rewrites lose a dedicated tool.
Running sessions need `/reload` or a restart after the suite rebuild.

## Revisit when

Repeated tasks show text search or edits failing on structural matching or
bulk rewrites that an AST tool would solve.
