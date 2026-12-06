---
kind: spec
status: active
---

# Code health (`/health`)

[Tools index](index.md) · [pi-tools-suite](suite.md) · [Proposal history](../proposals/pix-code-health/index.md) · [Decision 0080](../decisions/0080-code-health-suite-scanner.md)

The default-enabled `code-health` suite module adds `/health [--fresh]`, a manual,
deterministic whole-project scan for code-agent anti-patterns. It posts a Markdown
report with totals, hotspots and per-rule examples. Implementation:
`external/pi-tools-suite/src/code-health/` (`index.ts`, `scan.ts`, `enumerate.ts`,
`cache.ts`, `rules.ts`, `paths.ts`, `graph.ts`, `duplicates.ts`, `astgrep.ts`,
`report.ts`, `config.ts`, `languages.ts`, `lex.ts`, `types.ts`). Tests: `external/pi-tools-suite/test/code-health.test.ts`.

Design note: the module is a reusable suite module for any target project. It
intentionally departs from the [pix-code-health proposal](../proposals/pix-code-health/index.md)
only in that scope. It remains manual-first: there is no Observer integration, no
background scan, no automatic agent injection and no automatic fixing. A formal
decision record for this scope has not been created.

## Command

- `/health` scans the whole project on every run (not incremental). Content-hash
  caching only reuses per-file analysis; project-level analysis is recomputed.
- `--fresh` ignores cached per-file facts; they are rewritten afterwards.
- Each run writes the Markdown report to `<root>/.pi/artifacts/code-health/health-<timestamp>-<id>.md`
  (a new unique file; disposable). The UI notification shows the totals and the report path relative
  to the root. The custom message `code-health-report` (displayed in the session) carries the same text,
  with details `root`, `totals`, `complete` and `reportPath`. If the file cannot be written, a
  `report-write-failed` warning diagnostic is emitted and the message is still posted without a path.
  Without a UI the text is printed to the console.
- While a scan runs the status line shows `code-health: scanning…`. A second
  `/health` during a scan is refused with a warning. Session shutdown aborts the scan.
- The scan runs in the host process. CPU-bound per-file analysis and the
  project-level phases go through one serial `TimeSlicer` queue that yields to the
  event loop once a slice exceeds 12 ms. A single large file or a project phase
  still runs as one slice: on this repository a cold scan measured a longest
  stall of about 0.14 s. No worker is used, because the bundled runtime cannot
  load the TypeScript sources in a worker thread.
- When ast-grep is available, regex rules it covers for a file's language are
  not run. If an ast-grep batch fails, its files are re-analysed with all regex
  rules.
- Line-anchored rules over the lexed views use `^[ \t]*`, never `^\s*`: the
  comment view blanks code, so `\s*` would cross newlines and make matching
  quadratic on long files.
- Scan failures are reported through the payload-free suite diagnostics
  (`code-health` `scan` info and `scan-failed` warning); see
  [logging](../operations/logging.md).

## Enumeration and limits

- If the project root lies inside a Git worktree, paths come from
  `git ls-files --cached --others --exclude-standard` (tracked plus untracked
  not ignored). Otherwise, or when Git listing fails, a bounded filesystem walk
  honours nested `.gitignore` files. Symlinks are never followed.
- Built-in excluded directories include `.pi`, `.git`, `node_modules`, `dist`,
  `build`, `target`, `coverage`, `out`, `.next`, `vendor`, `.venv`, `__pycache__`,
  `obj`, `bin`, `.cache` and `.artifacts`. Extra gitignore-style patterns come from
  `codeHealth.exclude`.
- Limits: 200,000 paths; 20,000 code files; 1 MiB per file; 192 MiB total read;
  120 s deadline; 32 concurrent reads. When a limit or the deadline is hit the scan
  is marked partial (`**partial**` in the report plus a notice).
- Skipped without analysis (counted as skipped): binary files (NUL byte),
  generated files (generated path patterns or a generated-code header in the first
  600 characters), minified files (very long lines) and oversize files.
- Code languages by extension: TypeScript/JavaScript (`.d.ts` declaration files are excluded),
  Svelte and Vue (script blocks only), Python, Go, Rust, Java, Kotlin, Swift, C#,
  C, C++, PHP, Ruby and GDScript (`.gd`). GDScript uses the regex engine only
  (indentation-based `func` sizes, `@warning_ignore` suppressions,
  `push_error`/`assert` not-implemented stubs, GUT `pending()` skips); it has
  no empty-catch rule and no import graph. `test_*.gd` files count as test paths.

## Engines

- **Regex (always available).** A lexer blanks comments and string contents so
  rules match code only. Newlines are preserved, so line numbers stay exact.
- **ast-grep (optional).** Used when `astGrep` is `auto` and `astGrepPath`
  answers `--version`. Bundled YAML rules live in
  `src/code-health/ast-grep-rules/`, plus generated function-size rules per
  language. For a language covered by ast-grep, the matching regex rules are
  replaced by ast-grep findings. If an ast-grep batch fails, its files fall back
  to regex with a notice. Svelte, Vue and GDScript always use regex.
- ast-grep is never installed automatically. Its absence produces a notice, not an error.

## Rules

| Rule | Default severity | Flags |
|---|---|---|
| `size.file-large` | medium (high above 2× the limit) | Files over `maxFileLines`; low in test files and in data files where at least 50% of non-comment text is string literals (translations, tables) |
| `size.function-large` | medium | Functions over `maxFunctionLines` |
| `errors.empty-catch` | high | Empty catch or ignored error (`except: pass`, `if err != nil {}`); a Python `except` naming a specific exception other than `Exception`/`BaseException` is low |
| `errors.log-only-catch` | medium | Catch blocks that only print |
| `errors.swallowed-promise` | medium | Promise rejections dropped without handling |
| `types.any` | low | `any` escapes |
| `types.double-cast` | medium | `as unknown as` casts |
| `lint.suppression` | low | Inline type/lint suppressions |
| `lint.file-suppression` | medium | File-wide suppressions |
| `tests.focused` | high | `.only` / `fdescribe` / `fit` (test-like files only) |
| `tests.skipped` | medium | `.skip` / `.todo` / `xit` and similar (test-like files only) |
| `stubs.not-implemented` | medium | Not-implemented stubs |
| `naming.parallel-version` | high or low | `V2`/`New`/`Old`/`Legacy`-style files and symbols; high when the unsuffixed sibling exists |
| `junk.stray-file` | medium or low | `.bak`/`.orig`/copy leftovers (medium); root session reports outside docs and root debug/scratch scripts (low) |
| `duplicates.block` | medium | Repeated token windows (sampled rolling hash, `duplicateMinTokens`) |
| `graph.cycle` | medium (high above 5 files) | Import cycles over static value imports (JS family and Python) |
| `graph.unused-file` | low | Files no import or reference reaches |
| `graph.unused-export` | low | Exports nothing imports |

In test files (`isTestPath`), `types.any` and `types.double-cast` are collapsed
into one low finding per rule and file, at the first occurrence, with the count
in the message (`N in test file`). Mocking and fixture casts therefore neither
dominate the totals nor push test files into the hotspots, but the file is still
reported.

Dead-code rules (`graph.unused-*`) run only when the scan is complete. Entrypoint
heuristics treat common entry names, config and story files, framework route files,
package-root files, scripts and tooling directories as used. References from
`package.json`, HTML, Makefile/Dockerfile/Procfile, TOML, tsconfig, Vite config and
`.github` YAML also count. A dynamic import, a `*` import or a reference-style import
marks the target's exports as used, so `graph.unused-export` stays conservative.

## Report and hotspots

- The report starts with file, path and engine counts, duration and totals by severity.
- Each rule heading shows its finding count with a per-severity breakdown
  (`9 (1 high, 8 medium)`); the breakdowns sum to the header totals.
- Hotspot score per file: the sum of severity weights (high 9, medium 3, low 1) ×
  `(1 + log2(1 + lines / 200))` × `(1 + log2(1 + churn))`, rounded. Churn is the
  number of commits touching the file within `churnDays` (`git log`; empty outside
  Git). Project-level findings count toward every file they name.
- Each rule lists up to five examples, weighted toward hotspot files, with
  `… N more` for the rest.

Findings are rule matches. They are not proof of a defect, a leak, a race or a
deadlock, and they do not verify behaviour.

## Cache

- File: `<agentDir>/code-health/<hash>.json`, where `<hash>` is the first 16 hex
  characters of the SHA-1 of the real project root.
- Entries are keyed by path with a SHA-1 content hash. The signature is
  `[maxFileLines, maxFunctionLines, duplicateMinTokens, engine, ast-grep version]`;
  format version 2. A signature or format mismatch discards all entries.
- On save only entries seen in the current scan remain. A cache write failure
  adds a notice; the next scan re-analyses everything.

## Configuration

Section `codeHealth`, read from the layers `~/.config/pi/pi-tools-suite.jsonc`,
`$PI_CONFIG_DIR/pi-tools-suite.jsonc` and the nearest project
`.pi/pi-tools-suite.jsonc`. Later layers override scalar values. `exclude` arrays
are concatenated. Out-of-range or wrongly typed values are ignored.

| Key | Default | Bounds / values |
|---|---|---|
| `enabled` | `true` | boolean; `false` makes `/health` report that it is disabled |
| `astGrep` | `"auto"` | `auto` or `off` |
| `astGrepPath` | `"ast-grep"` | non-empty executable path |
| `maxFileLines` | `500` | 50–100000 |
| `maxFunctionLines` | `80` | 10–10000 |
| `duplicateMinTokens` | `70` | 20–1000 |
| `churnDays` | `90` | 1–3650 |
| `topN` | `15` | 1–200 (hotspot rows) |
| `exclude` | `[]` | gitignore-style patterns |

Disable the whole module with `"modules": { "code-health": false }` or by listing
`code-health` in `disabledModules`. Reload extensions or restart the session after changing it.

## Verification

Documentation update checked against the sources listed above (scan, cache, rules,
`/health` report path, GDScript support). No tests were run for this update.
