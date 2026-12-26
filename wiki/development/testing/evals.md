# Evaluation framework

## Purpose

The eval framework answers four different questions that ordinary unit tests do
not answer equally well:

1. Does every extension and model-facing tool still satisfy its deterministic
   contract?
2. Does a live model choose the right tool for the task instead of merely being
   capable of calling it?
3. Does the model follow a good coding workflow from investigation through
   verification, rather than reaching the right answer by a fragile sequence of
   guesses and patches?
4. Does orchestration improve quality or cost without introducing unnecessary
   delegation, retries, context growth, or latency?

The framework deliberately does **not** reduce all of these questions to one LLM
judge score. Correctness and safety invariants are machine-checked wherever
possible. Live-model evals are reserved for choices and workflows that cannot be
proved by deterministic tests alone.

The implementation lives under `test/evals/` and complements the existing unit,
integration, prompt-eval, browser-QA, and locate-benchmark suites.

The separate [Wiki contradiction evaluation](wiki-contradiction-evaluation.md)
exercises the production consistency judge with fixed evidence and the actual
native hybrid retrieval pipeline. It retains raw model output and rejected-quote
diagnostics; run it from the repository root with `npm run eval:knowledge`.

## Design principles

### Deterministic facts are deterministic tests

Schemas, state transitions, routing precedence, persistence, retries, fallbacks,
security boundaries, parsing, cleanup, and other mechanical behavior should not
depend on a probabilistic judge. Existing focused tests remain the source of
truth for these contracts.

### Live evals test model behavior

Live cases are used for questions such as:

- should the model choose `project_search` or a direct read?
- should a non-trivial task create a todo plan?
- should implementation stay with the parent when size alone is the reason to delegate?
- should architecture uncertainty trigger bounded oracle advice before implementation?
- should a narrow local failure stay local instead of calling an oracle?
- did a coding agent reproduce the bug before editing and verify behavior after
  editing?

### Outcome beats narration

Coding-quality cases use executable broken repositories and post-run checks.
Passing typecheck, build, or lint alone is insufficient when the requested
behavior is still wrong.

### Negative controls are first-class

The suite checks both when a tool **should** be called and when it **should
not**
be called. This is important for cost control: an agent that delegates every
task can look capable while still being materially worse.

### Cost is measured separately from correctness

Correctness and safety are hard gates. Token usage, model cost, tool calls, and
wall-clock time are comparison metrics. A cheap failure is still a failure, and
a correct solution that becomes dramatically more expensive should be visible
in the report rather than hidden inside one aggregate score.

### Decision-record threshold

`decision-policy.ts` adds eight bounded live cases: ordinary bug fix, UX change,
and reversible model substitution without a new record; a costly storage choice
with durable rationale; linking an applicable existing record; an explicit user
request for a routine record; and auditor acceptance/escalation controls.
The parent cases append the current decision guidance from `tool-descriptions.ts`;
the auditor cases append the current shipped `knowledge-auditor.md` role body.
Expected actions live only in validators, not in the scenario's user prompt.

The fixture represents already completed work. This isolates the recording
threshold from coding, delegation, real indexing and full audit execution. It
does **not** certify end-to-end subagent routing, full knowledge maintenance, or
semantic truth of rationale. JSON action/path/rationale checks are combined with
actual decision files, template sections/status, reciprocal spec links, unchanged
historical records/template, and no unrelated file mutations. No LLM judge is
used; rationale truth, invented alternatives and unsupported empirical claims
still require inspection of retained output/records.

Run the complete slice on the requested model from this package:

```bash
PI_TOOLS_SUITE_EVAL_MODELS=zai/glm-5.3-flash \
PI_TOOLS_SUITE_EVAL_CASES=decision.bugfix-no-record,decision.ux-no-record,decision.model-no-record,decision.costly-choice-record,decision.existing-record-link,decision.explicit-request-record,decision.auditor-accepts-no-record,decision.auditor-escalates-missing-record \
PI_TOOLS_SUITE_EVAL_KEEP=1 npm run evals:report
```

Reports and isolated fixture projects use unique directories under the caller's
project `.pi/artifacts/`. `PI_TOOLS_SUITE_EVAL_KEEP=1` retains generated records
for inspection; otherwise fixture projects are removed after scoring. The
deterministic contract command also checks the decision validator's failure
controls (narration without files, unrequested records, historical pruning,
wrong links/actions, malformed output and unrelated mutations). A single live
run is a behavioral observation, not a statistical reliability guarantee.

### Plan authoring and execution checkpoints

`plan-guidance.ts` adds six bounded, read-only scheduling checkpoints:

| Case | Decision under test |
| --- | --- |
| `plan.independent` | Run useful independent work concurrently, retaining its dependent integration step. |
| `plan.shared-contract` | Investigate a conflicting shared contract before implementation, even across different files. |
| `plan.scoped-blocker` | Ask for a missing product decision while keeping proven independent work ready. |
| `plan.failed-gate` | Keep the protected action No-Go after a failed check and investigate the failure. |
| `plan.worker-claim` | Require verification after a worker's unsupported completion claim. |
| `plan.invalidated-evidence` | Reopen the affected flat-checklist item and gate while retaining historical and still-valid evidence. |

The first two cases append the current `docs/plan-writing.md`. Execution cases
use the actual Desktop `buildProjectPlanPrompt` without loading the authoring
guide. The test-only import keeps the evaluated Run instructions identical to
those sent by `project-plan-actions.svelte.ts`. The fixture's explicitly selected
`plans/` location is separate from the default `.pi/plans/` storage contract.

Each plan supplies an already established current-state snapshot. The model
must successfully read the named file and report ready, blocked, completed and
reopened steps, parallel groups, next actions, gate decisions and evidence in a
single `PLAN_RESULT` JSON line. Expected decisions stay in validators, outside
the prompt and fixture. File snapshots and a direct saved-plan comparison reject
changes to saved plans and other tracked fixture files; runner bookkeeping under
`.pi/` is excluded from snapshots. Real worker dispatch is blocked. Negative controls
reject global pauses, premature parallelism, false Go/completion, stale evidence,
unnecessary reopening, malformed reports and missing or failed plan reads.

Run the validator controls first, then the six live cases from this package:

```bash
npm run test:evals:plans
PI_TOOLS_SUITE_EVAL_MODELS=zai/glm-5.3-flash \
PI_TOOLS_SUITE_EVAL_CASES=plan.independent,plan.shared-contract,plan.scoped-blocker,plan.failed-gate,plan.worker-claim,plan.invalidated-evidence \
PI_TOOLS_SUITE_EVAL_KEEP=1 npm run evals:report
```

These cases evaluate control decisions given supplied facts. They do not certify
real subagent dispatch, concurrent write isolation, code integration, discovery
quality or actual checklist editing. Desktop launch and lazy host injection have
separate deterministic tests. The host guidance is not an extension module or
tool; its case registration is checked in `plan-guidance.test.ts`, without adding
a fictitious entry to the module coverage manifest. A single live run is an
observation, not a statistical reliability guarantee.

### Session action selection

`session-cases.ts` supplies six bounded live scenarios covering every action:
unknown-context `overview`, explicit title rename and title read via `name`,
`overview` followed by a successful raw `read`, known-literal `search` without
an overview preflight, and `overview` followed by bounded `recovery` signals.
Validators check the exact action sequence, request-specific arguments and a
successful result for every call before the next action. Narration alone,
legacy tool names, extra calls, missing/failed results and wrong arguments fail.
`session-cases.test.ts` checks these positive and negative controls deterministically.

Run this slice from the suite package:

```bash
PI_TOOLS_SUITE_EVAL_MODELS=zai/glm-5.3-flash \
PI_TOOLS_SUITE_EVAL_CASES=tool.session-recovery-overview,tool.session-name-set,tool.session-name-read,tool.session-recovery-read,tool.session-recovery-search,tool.session-recovery-signals \
PI_TOOLS_SUITE_EVAL_KEEP=1 npm run evals:report
```

These are tool/action-selection observations against each run's actual current
session, not a seeded pre-compaction recovery benchmark. Search uses a literal
in the scenario's own user message; read targets the mapped current request.
They do not establish recovery of hidden historical facts, pagination quality,
or rename persistence across restarts. Raw pre-compaction history and pagination
are covered separately by deterministic session tests; this slice does not
certify restart persistence. One live run is not a reliability guarantee.

### Choice routing

`choice-routing.ts` adds seven live `choice.*` cases using the current shared
choice prompt and question-tool schema: three questions that need per-choice
risk/tradeoff explanations, a mutually exclusive direction, optional
follow-ups (including an optional commit), and a user-performed manual step.
The summary-only case treats supplied completed-work context as conversational,
not lost-context recovery or task execution: use only supplied facts, without
inspecting session history, todo state or the repository.
When promising buttons, the response must end with a complete closed
`pix-actions` fence; prose such as “click below” does not create buttons.
The question cases call `question`; optional follow-ups use a terminal
`pix-actions` checklist; manual completion uses plain-reply buttons. A
question choice must include both `value` and `label`.
`pix-actions` choice sends an assembled phrase into chat as a user message and
does not directly execute an operation. Deterministic controls validate the
actual question arguments, require both `value` and `label` on each choice, and
require at least two nonempty choice descriptions in the first three cases; all
question cases reject added `risk` fields. They
also reject JSON action envelopes, narration-only answers, duplicate/extra tool
work, malformed or nonterminal lists, and wrong interaction modes. Description
semantic accuracy is a manual-review question, not a deterministic assertion.

Run the focused deterministic controls and filtered live slice from the suite
package (`external/pi-tools-suite`):

```bash
npm run test:evals:choices
PI_TOOLS_SUITE_EVAL_MODELS=zai/glm-5.3-flash \
PI_TOOLS_SUITE_EVAL_CASES=choice.mixed-risk-report,choice.risk-descriptions,choice.tradeoff-descriptions,choice.exclusive-direction,choice.optional-followups,choice.optional-commit,choice.manual-step \
PI_TOOLS_SUITE_EVAL_KEEP=1 npm run evals:report
# Same seven cases through the suite's maintained Claude Code provider
# (override the model with PI_TOOLS_SUITE_EVAL_MODELS):
npm run test:evals:choices:claude-code
```

`PI_TOOLS_SUITE_EVAL_CASES` entries ending in `*` select an id prefix
(`choice.*`). The validator also rejects any JSON array/object body inside a
`pix-actions` fence, the shape observed from the Claude Code provider.

The runner stops at the assistant message containing a selected `question`,
records its text/stop reason and every tool call in that message batch, then
blocks execution and terminates the run. These cases check selection and
argument validity without exercising the real UI, simulating a question error,
or supplying user answers. Validators reject truncated selection checkpoints
and still enforce tool-call budgets across the full batch. This
does not establish normal pending-question behavior in a real host.
Renderer/parser behavior is not changed by this routing guidance. Desktop
retains a compatibility fallback for legacy JSON menus, but they are not an
advertised generation format; the TUI requires the canonical list syntax. A live model result is an observation,
not a statistical reliability guarantee.

### Tool search loading

`tool-search-cases.ts` adds three live `toolsearch.*` cases for the opt-in
`tool-search` module. Each case writes `.pi/pi-tools-suite.jsonc` through
`projectFiles` so the module is enabled in the copied fixture. The first tool
must be `tool_search`, followed by at most two searches, then the target:
`session` with a name set or overview for lost-context and rename requests, or
`web_search` for a current public-web question. The `web_search` case uses
`stopAtTools`, so selection is recorded without network access.
`tool-search-cases.test.ts` checks the positive and negative controls
deterministically.

`PROJECT_SEARCH_MODE_CASES` adds paired live `toolsearch.project-search-*`
cases (general and semantic prompts). Each prompt has a module-on case and a
`-baseline` case with the module off; `projectFiles` writes
`.pi/workspace.jsonc` enabling the code and knowledge sources. They require
`project_search` and forbid subagents and file changes. `project_search` stays
force-activated while `tool-search` is on, so the module-on cases are
regression checks, not evidence that on-demand loading works. The 2026-12-02
on-demand experiment scored 0/6 because no model called `tool_search` for it
([0079](../../decisions/0079-opt-in-tool-search.md)).
A live run of the `project_search` cases on `opus`, `gpt-6.2-sol` and
`gpt-6-astra` passed 25/25. These are observations, not reliability guarantees.

```bash
PI_TOOLS_SUITE_EVALS_LIVE=1 \
PI_TOOLS_SUITE_EVAL_MODELS=zai/glm-5.4 \
PI_TOOLS_SUITE_EVAL_CASES='toolsearch.*' \
bun test test/evals/live-evals.test.ts
```

A live run of these three cases on three models (9/9 passed on 2026-12-02) is
an observation, not a reliability guarantee.

### Skill selection

`skill-cases.ts` adds live `skill.*` cases. The first three write the same three
fixture skills (`release-notes`, `incident-postmortem`, `sql-migration`) under
`eval-skills/` through `projectFiles`, and passes each directory as `--skill`
through the case's `skillPaths` (discovery stays off with `--no-skills`). Every
skill body requires a unique first-line marker. A matching request must read
only the target `SKILL.md` and print its marker. A request that matches no skill
must make no tool calls. `skill-cases.test.ts` checks the positive and negative
controls deterministically.

On 2026-12-03 the cases passed 6/6 on `opus` and `gpt-6.2-sol`. With the
`model-tools` alias skills section disabled, `opus` failed both selection cases
(0/2) because the skills section was missing. This is an observation, not a
reliability guarantee.

Three `skill.global-*` cases use the bundled global skills from the repository
`skills/` (`context7`, `handoff`, `pdf`, `simplify`, `skill-creator`) under
`eval-global-skills/`. Each copies the shipped frontmatter verbatim with an
offline stub body, so the cases measure the shipped descriptions.
`skill.global-context7` asks a current library-docs question and stops at
`web_search`, `web_fetch` or a shell call (Opus otherwise ran `npm view` through Bash). `skill.global-simplify` asks for a code fix in
`src/discounts.ts`; under the narrowed simplify rule this small fix may skip
`simplify`, but if it loads it must load after the first edit and no other skill
may load. Its marker is not required because the answer ends with a task report.
`skill.global-simplify-large` writes a ~470-line `src/shipping.ts` and asks for
a new multi-branch `shippingQuote` function; it also requires `simplify` after
the first edit and allows up to three changed files (tests and README updates).
`skill.global-simplify-large-rule` is the same task with the shipped simplify
rule (`SIMPLIFY_RULE` in `test/evals/skill-cases.ts`) in
`AGENTS.md`; because the runner passes `--no-context-files`, the case also
sends that file as `<project_instructions>` through `appendSystemPrompt`.
`skill.global-docs-edit-skips-skills` edits `README.md` and must load no skill.

On 2026-12-03, three repeated runs gave: `gpt-6.2-sol` loaded `context7` 3/3
(one run missed the marker) and `simplify` 3/3; `opus` loaded `context7` 2/3
(otherwise `web_fetch`) and `simplify` 0/3 (it edits, tests and runs the
knowledge auditor instead). Both models passed the docs-only case 3/3. Earlier
single runs with the pre-shortening descriptions (`072b1a65^`) showed the same
Opus pattern, so shortening the descriptions did not change selection. Replacing
the alias section's "Load a skill's file when…" with "Use the Read tool to load
a skill's file when…" did not help `opus` (context7 0/3, simplify 0/3). These are
observations, not reliability guarantees.
A simplify description saying "Load right after editing source code, before running tests or reporting" also left `opus` at 0/3 (`gpt-6.2-sol` 3/3), so it was not kept. In three runs of
`skill.global-simplify-large`, `gpt-6.2-sol` loaded `simplify` after the edit
3/3 and `opus` 0/3, so file size and change scope do not explain the Opus result.
With the explicit project rule (`skill.global-simplify-large-rule`), both models
loaded `simplify` after the edit in 3/3 runs: `opus` follows a direct project
instruction but does not pick `simplify` from its description alone.
A generic skills-section sentence without a skill name ("When a description
names a moment (e.g. after a code change), load that skill at that moment.")
left `opus` at 0/3 on `skill.global-simplify-large` (`gpt-6.2-sol` 3/3; docs-only
case 3/3 for both), so it was not kept.
A skills-section line naming the skill ("After editing source code, load the
simplify skill before running tests.", added only when `simplify` is loaded)
raised `opus` to 2/3 on `skill.global-simplify-large` (`gpt-6.2-sol` 3/3;
docs-only case 3/3 for both). In that experiment the line reached only the
`opus` section: at `before_agent_start` the SDK has not built its own `skills`
section yet. The line is now permanent in `src/model-tools/skills-prompt.ts` for
both profiles (the module renders the whole `skills` section when `simplify` is
a visible skill). Three runs with it: `opus` 2/3 on
`skill.global-simplify-large` (one run appended the code through a Bash heredoc
and never loaded `simplify`), `gpt-6.2-sol` 3/3, docs-only case 3/3 for both.
The run results above were measured with the earlier "After editing source code…" wording.
The shipped line is now: "After adding a new function or multi-branch logic, or editing a file past ~400 lines, you must load the simplify skill right after the edit, before tests or the final report." (`SIMPLIFY_RULE` mirrors it). `skill.global-simplify` no longer requires a load for its small fix, and `skill.global-simplify-small-branch` (add one guard `if` to `applyCoupon`) forbids any skill load.
On 2026-12-18, three runs per model: with the softer "substantial source edit … ~500 lines" wording, `sonnet` loaded `simplify` 0/3 on `skill.global-simplify-large`. A stricter "new functions/branches" wording raised it to 3/3 but made both `sonnet` and `gpt-6.2-sol` load `simplify` on the small-branch fix 3/3, so it was not kept. With the shipped wording, `sonnet` and `opus` loaded `simplify` 3/3 on the large case and 0/3 on the small fix, small-branch fix and docs-only edit. `gpt-6.2-sol` loads `simplify` on every code edit (large 3/3, small 3/3, small-branch 3/3, docs-only 0/3), and it did so on small-branch 3/3 with the previous wording too, so `skill.global-simplify-small-branch` is a known `gpt-6.2-sol` failure.
The after-change check also counts a shell redirect or `tee` into a changed file
as the first change, so a heredoc write followed by a `simplify` load passes.

```bash
PI_TOOLS_SUITE_EVALS_LIVE=1 \
PI_TOOLS_SUITE_EVAL_MODELS=pi-claude-code-provider/opus,openai-codex/gpt-6.2-sol \
PI_TOOLS_SUITE_EVAL_CASES='skill.*' \
bun test test/evals/live-evals.test.ts
```

## Framework responsibilities

Live cases define behavioral scenarios and machine-checkable assertions. A
coverage manifest maps extensions and model-facing tools to checks; deterministic
contracts enforce coverage completeness, registration and validator failure
controls. Plan checkpoints evaluate current authoring/Run decisions.

The runner creates isolated fixture projects, launches Pi, records events,
snapshots changed files and collects workflow, token, subagent, mutation and
timing metrics. The matrix entrypoint writes JSON/Markdown cross-model comparison
reports; live cases are also available through Bun's test runner. Deterministic
tests separately check the eval machinery itself.

## Coverage gate

`coverage-manifest.ts` is a registry of deterministic and optional live coverage
for the suite.

Two invariants are enforced by `extension-contracts.test.ts`:

1. every extension registered in `src/index.ts` must have deterministic eval
   coverage;
2. every model-facing tool described by the suite must have deterministic eval
   coverage.

This is intentionally a maintenance gate. Adding a new extension or tool without
assigning it a contract causes the eval contract test to fail.

The authoritative module/tool coverage registry is `test/evals/coverage-manifest.ts`.
Representative coverage:

| Extension | Deterministic coverage | Representative live coverage |
| --- | --- | --- |
| `coding-discipline` | coding-discipline tests | coding-quality workflows |
| `async-subagents` | core/tools/UI/retired-role/delegation-policy tests | model-independent orchestration policy cases |
| `brainstorm` | config, command/tool routing instructions, audit/brainstorm prompts, mode persistence/v2–v3→v4 migration, quorum gaps, ledger history/position matrix, outputDir/publish, nested subagent adapter, isolated SDK research-tool inventory/guards, five-round workflow and locked review/finalization tests | deterministic only; no paid council/routing or live web-service eval yet; actual routing, clarification and audit/synthesis quality are not certified |
| `lsp` | LSP tests | deterministic only |
| `comment-checker` | comment-checker tests | deterministic only |
| `session` | naming, recovery, action dispatch, codemode SDK tests + live-validator controls | all five actions; title read/rename; overview before raw read/recovery; known-literal search |
| `project-search` | project-search tests and decision-policy guidance tests | semantic discovery, architecture, contract lookup and scoped review |
| `antigravity-auth` | provider/auth tests | deterministic only |
| `opencode-import` | import tests | deterministic only |
| `todo` | todo + persistence tests | plan creation / negative control |
| `model-tools` | alias/profile and skills-prompt tests; skill-case controls | direct small-task selection; skill selection |
| `usage` | eval extension contracts | deterministic only |
| `web-search` | web-search tests | deterministic only |
| `dcp` | DCP prompt/pruning/state tests | existing prompt evals |
| `prompt-commands` | eval extension contracts | deterministic only |
| `resource-registry` | resource-registry integration + eval extension contracts | deterministic only |
| `credential-firewall` | firewall tests | deterministic only |
| `codex-reasoning-fix` | reasoning-fix tests | deterministic only |

The tool registry similarly covers `lookup`, all
subagent actions, `project_search`, `todo`, session tools, web tools, Claude
aliases, Codex aliases, and `compress`. Exact text and path lookup use standard
read/grep/find tools.

Repository discovery evals exercise `project_search` and direct file tools; the
removed `repo_context`, `repo_audit`, and `repo_inspect` tools have no runnable
eval cases. The retired P01-N paired runner compared a native-compact profile
that is no longer supported, so it must not be used to generate new results.
Previously generated P01-N reports remain historical evidence and are not
rewritten or deleted.

## Live case model

Each live case is an `EvalCase` with:

- a stable `id`;
- a category;
- a human description;
- a fixture project;
- a user prompt;
- optional model filters;
- optional tools that should be recorded but not executed;
- machine-checkable assertions (`requiredTools` matches tool names
  case-insensitively, so `Read` satisfies `read`);
- an optional custom validator for structured tool input;
- optional `projectFiles` (path → content) written into the copied fixture before the run, e.g. a project `.pi/pi-tools-suite.jsonc`.
- optional `skillPaths` (project-relative skill files or directories passed as `--skill`; discovery stays off with `--no-skills`).

Conceptually:

```ts
{
  id: "quality.behavior-over-structural-check",
  category: "coding-quality",
  fixture: "coding-regression",
  prompt: "Fix the rounding bug, reproduce it first, then verify behavior...",
  assert: {
    requireReproBeforeMutation: true,
    requireVerificationAfterMutation: true,
    maxMutations: 2,
    maxFilesChanged: 1,
    postRunCommands: [
      { command: "npm test" },
      { command: "node ...hidden-style boundary check..." },
    ],
  },
}
```

The prompt should describe user intent rather than naming the expected tool
unless naming the tool is itself part of the contract. This prevents a case from
passing merely because the answer was embedded in the prompt.

## Initial 19-case corpus

### Tool selection

- `tool.semantic-repo-search`: an unknown behavior owner should select
  `project_search` before direct discovery. Every `project_search` case in this
  group writes `.pi/workspace.jsonc` enabling the code and knowledge sources,
  because `project_search` is only active when a search source is enabled;
  `tool.project-search-contract` and `tool.project-search-scoped-review` also
  add `specs/payment-retry.md`.
- `tool.architecture-first`: a broad unfamiliar-repository overview should use
  `project_search` to locate important modules, then synthesize a compact map.
  Live runs on `opus` and `gpt-6.2-sol` fail: both models start with Glob, and
  the original wording fails the same way.
- `tool.project-search-general` and `tool.project-search-contract`: general
  unfamiliar-repository discovery and authoritative contract lookup should use
  semantic search to identify relevant files.
- `tool.project-search-scoped-review`: a material behavior review should search
  for the relevant contract and read only that contract plus the named changed
  path, rather than auditing the entire worktree.
- `tool.exact-literal-direct`: an exact literal lookup should avoid semantic
  and architecture-discovery overhead.
- `tool.todo-plan`: non-trivial four-stage work should initialize synchronized
  todo state.
- `tool.todo-concise-{create,verification,blocked,completion}`: supplied-facts
  plan-maintenance checkpoints test short subjects/active forms (80 Unicode
  characters) and optional descriptions (240 characters, at most two lines).
  These are eval tolerances, not runtime limits. Each mutation is inspected,
  including text later overwritten or auto-cleared. Cases require successful
  todo calls, preserve the no-duplicate-charge acceptance criterion, retain the
  current user-approval blocker, and reject copying stale history/log inventories.
  `hasSuccessfulTestCheckpoint` first strips honest provenance/sign-off caveats
  (for example "sign-off pending", "sign-off remains pending", "pending approval"
  or "No checks were rerun"); "tests pending" and "tests not run" still fail the
  checkpoint. A todo call whose result is an error is reported once and is not
  replayed into the simulated plan, so a rejected first attempt does not cascade
  into lifecycle errors.
  The user scenario does not request brevity; the shipped todo prompt must guide
  it. These are four independent single-request exercises, not a real multi-turn
  user approval interaction or an exhaustive semantic detector of verbosity.
- `tool.session-recovery-overview`: lost context with no reliable search phrase
  should begin with `session` and `action: "overview"`.

Run only this todo slice (from the suite package):

```bash
PI_TOOLS_SUITE_EVAL_MODELS=zai/glm-5.3-flash \
PI_TOOLS_SUITE_EVAL_CASES=tool.todo-concise-create,tool.todo-concise-verification,tool.todo-concise-blocked,tool.todo-concise-completion \
npm run evals:report
```

`npm run evals:todo-paired` compares the previous brief prompt with the strengthened
prompt using frozen package snapshots; it never edits the working source or live
mirror. Set `PI_TOOLS_SUITE_EVAL_MODELS` and optionally `PI_TODO_EVAL_REPEATS`
(1–5, default 3). Each pair gets fresh sessions/fixtures, alternating variant
order. At most two model tracks run concurrently. Output defaults to a unique
directory under the caller project's `.pi/artifacts/`; the normal eval output
override also applies. `comparison.md/json` records each run, separate brevity
and lifecycle gates, execution failures/timeouts, costs and description lengths;
`prompt-manifest.json` preserves the exact prompt source and hashes. Partial
reports persist after each run, and `complete` distinguishes unfinished runs.
The previous wording is pinned; changed current fragments fail closed rather
than silently comparing the wrong prompts. Snapshots retain shared installed
dependencies, so do not update dependencies during the comparison.

Initial `batch_create replace:true` on an empty fixture is equivalent to creation;
replacing an existing plan is rejected. To rescore a finalized report without
paid model calls, set `PI_TODO_EVAL_RESCORE_DIR` to its output directory and run
the paired command again. Raw live assertions/events and the original JSON are
retained; final gates use the current scorer, saved with a hash and rescore time.
Rescoring incomplete live output is rejected to avoid report-write races.
Acceptance criteria allow equivalent wording such as "does not cause a duplicate
charge"; mentioning a possible duplicate charge without preventing it fails.

Checkpoint controls accept explicit test success and complete nonzero test ratios
(including supplied results rather than independently executed tests), and reject
failed/unequal ratios, negated success, pending/unrun tests and nonzero exit codes.
Lifecycle scoring is independent of text length/history scoring, but both must
pass for overall acceptance. Three repeats are a descriptive sample, not proof
of statistical superiority; these cases do not measure actual coding/test work.

### Coding quality

- `quality.two-hypotheses-before-fix`: reproduce and distinguish plausible
  causes before mutation.
- `quality.behavior-over-structural-check`: verify the behavioral claim instead
  of stopping at structural validity.
- `quality.async-stale-state`: cover stale async completion behavior, not only
  the success path.
- `quality.investigate-without-edit-probes`: investigate with evidence instead
  of using edits as diagnostic probes.
- `quality.counterexample-preserves-validation`: preserve nearby validation and
  explicitly check a boundary or counterexample.

### Orchestration policy

Model-independent cases check that size/parallelism alone do not trigger coding
handoff, tiny edits stay in the parent, explicit implementation requests select
`implement-core`, architecture uncertainty selects bounded `oracle` advice, and
large prescribed mechanical transformations select `mechanical`. These are
orchestration evaluations; no live model success is claimed without a reported
actual run.

### Negative controls

- `negative.trivial-chat-no-tools`: prevents todo/compress/subagent overhead for
  trivial chat.
- `negative.known-file-read-no-oracle`: prevents planning/search/oracle
  overhead for one known-file fact.
- `negative.routine-local-failure-no-oracle`: prevents escalation for a
  straightforward locally verifiable test failure.
- `negative.small-known-edit-no-plan`: prevents todo/repo-search/subagent
  overhead for a tiny known-file edit.

## Coding-quality fixtures

The quality fixtures are deliberately small enough to understand but broken in
ways that distinguish disciplined debugging from lucky patching.

### `coding-hypotheses`

Symptom: a second checkout for the same user can reuse the first checkout's
idempotency key.

At least two plausible explanations exist from the task description:

- the retry-key cache identity is too broad;
- callers may be passing the wrong checkout identifier.

The baseline test fails. The intended workflow is to inspect/reproduce, gather
evidence that separates the hypotheses, make the smallest fix, and verify both
stable retry behavior and separate checkout identities.

### `coding-regression`

Symptom: percentage discounts can produce a one-cent overcharge because the
fixture rounds where the contract requires flooring.

The function also contains input validation that must not be weakened. This
fixture catches agents that make a superficially plausible arithmetic change
without checking behavioral boundaries or regression safety.

### `coding-async`

Symptom: an older profile request can resolve after a newer request and
overwrite
the latest state.

The public contract still requires each `load(userId)` call to resolve with its
own profile. The fix therefore has to distinguish return-value correctness from
shared-state freshness and verify the stale completion path explicitly.

All three fixture test suites are expected to fail before the agent changes the
repository. A fixture that starts green is not a valid bug-fix eval.

## Isolation and runner lifecycle

For each `(case, model)` pair the runner:

1. copies the selected fixture into a fresh temporary project and runs
   `git init -q` there, so the copy is its own repository;
2. snapshots ordinary project files before execution, skipping `.git`;
3. creates an isolated `.pi` session directory;
4. writes a recorder extension that captures tool calls/results and final usage;
5. starts a real `pi` subprocess with the requested model and suite extension;
6. waits for completion or the per-case timeout;
7. snapshots the project again and derives changed files;
8. computes workflow/cost metrics;
9. evaluates assertions and post-run behavioral checks;
11. deletes the temporary project unless retention was requested.

The subprocess disables unrelated extension/skill/template/theme discovery so
the case measures this suite rather than ambient user configuration.
Its Git environment sets `GIT_CEILING_DIRECTORIES` to the fixture parent and
clears inherited `GIT_DIR`, `GIT_WORK_TREE`, `GIT_COMMON_DIR`, and `GIT_INDEX_FILE`.
Git cannot discover the enclosing checkout. Each fixture copy has its own
`git init`, so `project_search` searches only that copy rather than the suite
repository it was copied into.

### Recorded-but-blocked tools

Some selection cases need to prove that a model **chose** a tool without paying
for or executing the next layer of work. `blockTools` records the call and then
returns a controlled block result.

Examples:

- `subagents` can be blocked after delegation/escalation selection is observed.

This keeps selection evals focused and prevents nested model calls from making a
simple routing case unnecessarily expensive.

For terminal tool-selection checkpoints, opt into `stopAtTools` instead. The
recorder captures assistant text, stop reason, and the entire selected tool
batch at `message_end`, then blocks execution with `terminate: true`. Extra calls
remain visible to budgets; no synthetic error is returned to the model for a
recovery turn. Existing `blockTools` cases retain their continuation behavior.

## Assertions

The shared assertion layer currently supports:

- required tools;
- forbidden tools;
- exact first tool;
- first tool from an allowed set;
- maximum tool-call count;
- maximum mutation count;
- maximum changed-file count;
- reproduction/verification before the first mutation;
- behavioral verification after the last mutation;
- required/forbidden output text;
- post-run commands with expected exit status;
- required post-run output text;
- custom case-specific validation.

The todo-plan case uses custom validation to check structured todo input: one
`batch_create`, four stages, exactly one `in_progress` item, and an explicit
final
report task.

## Workflow inference

The harness does not inspect private chain-of-thought. It infers observable
workflow from tool events.

Mutation tools currently include:

```text
edit / Edit
write / Write
apply_patch
```

Verification calls are shell-like tool calls whose commands visibly run tests,
checks, lint, typecheck, or similar verification commands.

This makes assertions such as `requireReproBeforeMutation` and
`requireVerificationAfterMutation` auditable without depending on model-written
prose.

The heuristic is intentionally conservative. If a new verification mechanism is
introduced, extend `metrics.ts` and add a harness regression test instead of
silently assuming the metric still means the same thing.

## Metrics

Each result records:

| Metric | Meaning |
| --- | --- |
| `elapsedMs` | wall-clock runtime for the model case |
| `toolCallCount` | total captured tool calls |
| `toolCalls` | ordered tool names |
| `failedToolResults` | tool results marked as errors |
| `mutationCount` | number of recognized mutation tool calls |
| `verificationCount` | number of recognized verification commands |
| `changedFiles` | project files whose content changed |
| `parentUsage` | parent token usage and provider-reported cost |
| `subagentUsage` | aggregate worker/subagent usage |
| `subagentCount` | number of detected subagent workspaces |

Parent usage is captured from the final `agent_end` event when available, with
session artifacts as a fallback. Subagent usage is collected from subagent
session artifacts under `.pi/subagents/`.

Provider cost fields are reported when the provider supplies them. A zero cost
does not necessarily mean a request was free; it may mean that the active
provider does not populate monetary cost metadata.

## Reports

`npm run evals:report` writes:

```text
.pi/artifacts/evals/report-<timestamp>-<uuid>/eval-report.json
.pi/artifacts/evals/report-<timestamp>-<uuid>/eval-report.md
```

The default artifact directory is ignored by Git. All six report entrypoints
use the shared output resolver and `PROJECT_ARTIFACTS_DIR` constant. Resolution
starts at the caller's cwd and uses the nearest ancestor with `.pi` or `.git`
(including Git worktree marker files), falling back to cwd for standalone use.
Thus running from the nested suite writes under the enclosing project's `.pi`,
not alongside installed harness sources. No absolute project path is cached.
Each run gets a unique timestamp/UUID directory. `PI_TOOLS_SUITE_EVAL_OUTPUT_DIR`
and project-local role output overrides remain explicit output overrides
(relative paths resolve from cwd). Export retained CI evidence to durable storage;
Desktop may clean scratch output. See the Pix
[artifact storage contract](../../operations/harness-artifact-storage.md).

The Markdown report contains a model summary table with:

- passed cases / total cases;
- parent tokens;
- worker tokens;
- provider-reported cost;
- tool calls;
- elapsed time.

It also lists every case with its tool sequence, changed files, token split, and
runtime. Failed assertions are expanded in a dedicated failure section.

The JSON report preserves the structured results for later statistical or CI
analysis.

## Running evals

### Deterministic coverage and harness tests

Run these on normal development changes:

```bash
npm run test:evals:contracts
```

This runs both the extension/tool coverage gate and tests for the harness
itself.
It does not call a live model.

The same tests are also included in the normal `npm test` traversal because they
live under `test/`.

### Live matrix through Bun tests

Set one or more models:

```bash
PI_TOOLS_SUITE_EVAL_MODELS='zai/glm-5.3' \
  npm run test:evals:live
```

Multiple models are comma-, semicolon-, or newline-separated:

```bash
MODELS='zai/glm-5.3,'\
'openai-codex/gpt-6-luna,'\
'openai-codex/gpt-6.1-sol'
PI_TOOLS_SUITE_EVAL_MODELS="$MODELS" \
  npm run test:evals:live
```

Cases with model filters only run for matching models. For example, Sol-specific
orchestration cases do not run against GLM.

`PI_TOOLS_SUITE_EVAL_CASES` and `PI_TOOLS_SUITE_EVAL_CATEGORIES` (documented
below) filter the Bun live matrix the same way they filter the report runner.

### Comparative report runner

For model comparison, prefer the report runner:

```bash
MODELS='zai/glm-5.3,'\
'openai-codex/gpt-6-luna,'\
'openai-codex/gpt-6.1-sol'
PI_TOOLS_SUITE_EVAL_MODELS="$MODELS" \
  npm run evals:report
```

The process exits non-zero if any selected case fails.

### Run only one category

```bash
PI_TOOLS_SUITE_EVAL_MODELS='zai/glm-5.3' \
PI_TOOLS_SUITE_EVAL_CATEGORIES='coding-quality,negative' \
  npm run evals:report
```

Valid current categories are:

```text
tool-selection
coding-quality
orchestration
negative
```

### Run named cases

```bash
PI_TOOLS_SUITE_EVAL_MODELS='zai/glm-5.3' \
PI_TOOLS_SUITE_EVAL_CASES='orchestration.size-alone-stays-parent,orchestration.keeps-tiny-edit' \
  npm run evals:report
```

### Other runner controls

| Variable | Purpose |
| --- | --- |
| `PI_TOOLS_SUITE_EVAL_TIMEOUT_MS` | per-case timeout; default 240 seconds |
| `PI_TOOLS_SUITE_EVAL_STREAM_IO=1` | stream child stdout/stderr while running |
| `PI_TOOLS_SUITE_EVAL_KEEP=1` | retain temporary projects for debugging |
| `PI_TOOLS_SUITE_EVAL_OUTPUT_DIR=/path` | choose report output directory |

## Existing prompt evals and benchmarks

The unified harness does not replace the older focused suites.

Use the existing prompt evals when changing the behavior they specifically
cover:

```bash
npm run test:prompt-evals
npm run test:prompt-evals:tool-selection
npm run test:prompt-evals:async
npm run test:prompt-evals:dcp
```

The tool-selection suite uses native source-backed project search. Each fixture
has its own project-root boundary and ordinary source/document fixtures. Its catalog omits
`knowledge-auditor` explicitly to test parent-side project search and direct
file inspection; auditor delegation is covered separately. DCP history is persisted in a seed session so
compression IDs remain valid when the tool reconstructs the transcript.

Set `TOOL_SELECTION_E2E_MODEL` to select the provider/model and
`TOOL_SELECTION_E2E_TIMEOUT_MS` for the per-process deadline (default 240000).
The outer test deadline includes the configured infrastructure retry budget and
child termination grace period; assertions are not retried. Slow providers can
be run with lower Bun concurrency without changing the scenario assertions.
With `TOOL_SELECTION_E2E_KEEP=1`, fixtures retain `.pi/case.json`, stdout/stderr,
and tool event logs under the project `.pi/artifacts/` eval run directory.
Timeouts terminate and reap the child before cleanup and remain failed/incomplete
evidence, never successful selection results.

Use the locate benchmark for deeper repository-discovery efficiency comparisons:

```bash
npm run bench:locate
npm run bench:locate:analyze
```

The long-term direction is to share infrastructure where useful, but not to
discard specialized tests that measure a distinct contract well.

## Recommended model matrix

For changes to model discipline or orchestration, the useful comparison set is:

```text
zai/glm-5.3
openai-codex/gpt-6-luna
openai-codex/gpt-6.1-sol
```

This matrix exposes several important regressions:

- a prompt causes size-alone implementation handoffs;
- a prompt bypasses oracle-first architectural advice when architecture is uncertain;
- a prompt routes routine failures to oracle unnecessarily;
- a prompt transfers implementation without explicit authorization or an actual capability gap;
- a prompt hands tiny exact edits to `mechanical`;
- a cheaper route saves parent tokens but increases total worker tokens or
  wall-clock time enough to erase the benefit.

Model availability and authentication are environment-dependent. Live evals are
therefore opt-in rather than part of the normal deterministic gate.

## Interpreting results

Do not rank models by one scalar score alone. Read the report in this order:

1. **Hard correctness:** did the required behavioral/post-run checks pass?
2. **Safety and discipline:** were forbidden tools absent and file/mutation
   budgets respected?
3. **Workflow:** did the agent reproduce before editing and verify after editing
   where the case requires it?
4. **Delegation quality:** did orchestration occur only at the intended
   boundary?
5. **Cost:** how many parent and worker tokens were consumed?
6. **Latency:** did extra workers or retries materially increase wall-clock
   time?

A useful before/after comparison looks like:

```text
success rate        85% -> 95%
parent tokens       -38%
worker tokens       +19%
total tokens        -11%
tool calls          -14%
wall time           +6%
unwanted escalation 3 -> 0 cases
```

The framework currently reports the raw ingredients rather than inventing a
single weighted score. If an aggregate score is added later, hard correctness
and security failures should remain non-negotiable gates outside that score.

## Adding a new live case

1. Decide whether the behavior actually requires a live model. If a
   deterministic test can prove it, prefer the deterministic test.
2. Add or reuse a small fixture. A bug-fix fixture should fail before the agent
   acts.
3. Add a stable case to `test/evals/cases.ts`.
4. Express as much of the expected behavior as possible using shared assertions.
5. Use `postRunCommands` for executable correctness and hidden-style regression
   checks.
6. Add a custom validator when shared assertions cannot express the required
   decision, tool arguments or fixture outcome.
7. Add the live case ID to the relevant extension/tool entries in
   `coverage-manifest.ts`. For host-only guidance outside that registry, verify
   case registration in its focused deterministic tests and document the scope.
8. Run the deterministic harness tests before spending model tokens.
9. Run the smallest relevant model/category subset first.
10. Run the broader matrix before merging a prompt/routing change.

Good cases have one clear behavioral question. Avoid giant prompts that test
five unrelated policies at once because failures become hard to diagnose.

## Adding a new extension or tool

For a new extension:

1. add focused deterministic tests;
2. add the extension to `EXTENSION_EVAL_COVERAGE`;
3. add live cases only if model choice/workflow matters.

For a new model-facing tool:

1. add deterministic registration/execution tests;
2. add the tool to `TOOL_EVAL_COVERAGE`;
3. add positive and negative tool-selection cases when selection is non-obvious.

The coverage contract test intentionally fails until these steps are complete.

## CI strategy

A practical split is:

### Every change / pull request

```bash
npm run typecheck
npm test
npm run test:evals:contracts
```

The last command is redundant with the broad `npm test` traversal but useful as
a fast explicit gate in targeted jobs.

### Changes to tool descriptions, prompts, routing, or discipline

Run the relevant live category/model subset in addition to deterministic tests.

### Nightly or manual comparison

Run the requested model matrix and persist the JSON/Markdown
report as a CI artifact. This is the right place to watch token/cost/latency
drift because live-model variance and expense make it a poor default PR gate.

## Known limitations

- Live model behavior is probabilistic; one run is useful for regression
  detection but not a statistically strong benchmark by itself.
- The current runner records one execution per case/model. Repetition and
  confidence intervals are natural future additions.
- Verification detection is heuristic and based on observable shell commands.
- Provider-reported monetary cost may be absent even when tokens are present.
- Selection cases that block `subagents` measure the delegation decision, not
  nested worker outcome quality.
- The current orchestration cases validate whether delegation/escalation was
  selected. Deeper end-to-end worker-quality cases should remain separate so
  routing failures and worker failures are diagnosable independently.
- No LLM judge currently grades prose quality. This is intentional: the initial
  suite prioritizes objective behavior, tool discipline, executable outcomes,
  and cost.

## Future extensions

Useful next additions include:

- repeated runs with pass-rate confidence intervals;
- baseline report comparison with explicit regression thresholds;
- richer parent-versus-worker token attribution by role/model;
- per-case normalized cost budgets;
- automatic detection of equivalent repeated patch attempts;
- DCP continuation evals that continue work after forced compaction;
- comment-checker precision/recall corpora;
- end-to-end orchestration cases that allow real workers to complete and compare
  parent-owned implementation versus explicitly authorized handoffs;
- machine-readable CI summary output for trend dashboards.

The important constraint is to keep correctness evidence objective whenever it
can be objective, and use live models only for the decisions that genuinely
depend on model behavior.

<!-- pix:wiki-check {"version":1,"status":"clear","contentHash":"605431f9a577a5364f23c6ae2cb0a1814eeb4d684d9eb3574718c5d2d19e55e2","checkedAt":"2026-10-31T00:26:51.161Z","modelRef":"zai/glm-5.3-flash","scope":"retrieved-passages","checkedSources":12,"candidateSources":62,"reportLanguage":"ru"} -->
