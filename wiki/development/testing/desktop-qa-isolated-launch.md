---
kind: spec
status: active
---

# Isolated Desktop QA from watch builds

## Behavior

Ordinary macOS native UI QA runs a separate instance of the latest successful
`watch:all` native artifact. The working Desktop and its active agents remain
running, even when that process uses an older build. QA never requests its
Restart control and never starts a second watcher as a freshness workaround.

`npm run qa:desktop -- prepare` verifies a live watcher by exact owner PID,
command and canonical checkout working directory. Legacy PID-only owner markers
are supported. Multiple matching watchers require an explicit `--state` path.
Preparation waits for idle successful state; queued/building states wait within
the deadline, and failed state rejects even if an older target is still present.
The default deadline is 300 seconds; `--timeout-ms` accepts 100..900000. Prepare reports `building`/`queued` progress on stderr and pins only after idle has persisted for a 1 s settle window (longer than the watcher change debounce).

An automatic discovery limit is not evidence that the watcher is absent.
QA recovery inspects direct `pix-watch-all-*` children of the canonical Node
system temp root (on macOS, not necessarily `/tmp`), identifies the exact live
owner for the checkout, and retries with `--state`. It does not raise safety
limits, recursively scan temporary files, or start another watcher. First-run
onboarding in a new QA profile is mandatory ordinary setup: QA must continue
through the enabled Continue action and skip optional integrations without
asking the user to prepare the instance. An empty workspace or absent history
likewise requires authorized disposable test-state preparation, not a blocked
report. A genuine blocker must identify a correctly formed attempted action,
its concrete failure and retained evidence; invalid runner arguments must be
corrected and retried. The parent rejects onboarding-only blocked reports and
rescopes `ui-qa` to continue, explicitly requiring it to read the Desktop QA
skill because child skill discovery is disabled.

Preparation copies the published `.app`, not mutable Cargo output, into a new
private run under `.pi/subagents/`. An explicit new `--run-dir` may be inside
`.pi/subagents/` or `.pi/artifacts/` in the checkout. It rereads watcher state
after copying and retries publication/pruning races without deleting or pinning
anything in the watcher's own directory. Without configured permanent mode, prepare seeds a fresh
copy of `fixtures/qa/pix-project` into its owned workspace; the result and
manifest include `workspace` and `projectSeed`, and the result also returns
`manifestPath`. Pass
`--temporary --empty-workspace` for onboarding/empty-project checks. This synthetic default
never overrides an explicitly requested project/path/URL or real-data
requirement; use the requested target or report why it cannot safely be tested.
Temporary runs get their own profile UUID, HOME and disposable workspace. In
permanent mode the workspace is the configured project itself, with its stable
profile under `.pix-qa/profile`; it is not a disposable run workspace.

Optional checkout-local `.pi/qa-desktop.json` version 1 with `persistentProject`
sets the permanent project default. `--persistent-project <canonical-path>`
selects it explicitly; `--temporary` bypasses local settings and conflicts with
that explicit flag. Permanent mode rejects empty-workspace/config/API-key seeds.
The project must be separate from the source checkout, not a symlink or its
ancestor/descendant. Its root is the workspace; `.pix-qa/profile` is private and
user-owned, with a stable UUIDv4 and a marker binding project and checkout.
Exclusive creation of `.pix-qa` and committing the marker last prevents
concurrent initialization from replacing an adopted identity. Reuse validates
only layout/ownership markers, never reads or reseeds auth/config/history.
Partial/foreign profiles fail closed. Setup failure removes only the new
owned run (and a newly initialized, uncommitted profile on its own init error),
never an existing permanent project/profile. See `wiki/development/testing/qa-sandbox.md`.

The unified UI-QA runner launches the project script directly:

```json
{
  "target": {
    "application": {
      "launch": {
        "argv": [
          "node", "scripts/qa-desktop.mjs", "launch",
          "--manifest", "<absolute manifestPath>"
        ],
        "cwd": "."
      }
    }
  }
}
```

This is a target fragment; real flows still require backend probing, content
readiness, deterministic UI assertions and evidence. The launcher directly
spawns the pinned `.app` inner executable in its runner-owned process group;
there is no LaunchServices `open` handoff, detached GUI, or name-based attach.
Human invocation is `npm run qa:desktop -- launch --manifest <manifestPath>`.

### Continuous adaptive session

Dependent checks can share one app lifetime without disabling per-flow cleanup.
Start `node scripts/qa-desktop.mjs session --manifest <manifestPath>` as a
tracked foreground supervisor in a background shell job, retaining its log.
`--timeout-ms` defaults to 900000 and accepts 100..900000; this nonrenewable
deadline begins after manifest validation and profile-lock acquisition and
includes startup/interaction, with owned cleanup afterward. There is no daemon,
LaunchServices handoff, or generic keep-alive flag. Ordinary `launch` behavior
is unchanged.

After `QA isolation verified`, run
`node scripts/qa-desktop.mjs session-target --manifest <manifestPath>` before
each runner flow. It checks private live runtime/lock/identity markers, expiry,
native executable and direct supervisor PPID, and returns the exact PID attach
target plus `ownerPid`/`expiresAt`. Historical identity alone is never sufficient.
Use that same native PID for start inspection and subsequent adaptive flows;
attached runner cleanup does not terminate the supervisor's child. Runner
action/flow limits and capability probing remain unchanged. Set top-level
`recordWindowVideo: false` in every flow for no-video QA; the supervisor never
records video itself. Screenshots and AX/assertion evidence remain available.

Finally validate `session-target` again, send SIGTERM only to its owner PID,
and wait for the tracked job and owned native/backend processes to exit. Verify
runtime marker and lock removal; never signal a retained PID after validation
fails. Signals or expiry invoke the same owned graceful quit and bounded
TERM/KILL fallback as launch cleanup. A ready session returns 143 on SIGTERM or
124 on expiry (startup cancellation is an error); neither is an acceptance
verdict. Natural app exit propagates its code. Timers/listeners are disposed on
all exits. Cleanup failure is surfaced and retains the profile lock if the
child remains alive; SIGKILL of the supervisor cannot guarantee graceful cleanup.
The supervisor marks the lock owner as stopping before requesting quit;
`session-target` rechecks ownership after process inspection and rejects stopping
sessions while retaining the historical identity for evidence.
Do not steal locks or automatically relaunch midway through one-lifetime QA.

## Profile and lifecycle

Isolation activates only for `PI_UI_QA=1` with `PI_UI_QA_PROFILE_DIR`. Explicit
invalid profiles fail before Tauri storage/plugins/windows initialize. The
launcher supplies private HOME, PI_CODING_AGENT_DIR, PI_CONFIG_DIR and XDG paths,
and does not forward ambient runtime, watcher, provider-home or credential
overrides. Normal launches and legacy QA without a profile keep their behavior.

The additional opt-ins are `PI_UI_QA_MULTI_PROJECT=1` (seeds initial Recent projects only) and
`PI_UI_QA_WINDOW_RESTORE=1` (native window-membership restore, see
`wiki/desktop/workbench/desktop-window-state.md`) in the `qa:desktop launch`
environment. In unified runner flows they must be set in
`target.application.launch.env`, so the launcher's inherited environment contains
them. The launcher forwards each only when the inherited value is exactly `1`;
any other value is dropped. The native shell applies it only inside a validated QA
profile.

For a temporary profile, the native shell injects `window.__PIX_QA_MULTI_PROJECT__`
as an array of the preexisting real directories `qa-project-02` through
`qa-project-15` found directly under the temporary profile directory
(`desktop/src-tauri/src/qa_profile.rs`). Missing entries and symlinks are skipped;
the shell does not create these directories. The frontend
(`desktop/src/main.ts`) writes those paths to the `pix.desktop.recentProjects`
localStorage key only when that key is absent and the array is non-empty. They
are initial Recent projects only: no project is opened or switched, and no switch
is simulated.

Permanent profiles receive an empty array, so the persistent QA profile's recent
list is never seeded. The flag only seeds Recent projects; it does not select a project mode, because
the project rail is always available. Ordinary Desktop launches and profile-less
QA ignore the flag. This documents the opt-in
and fixtures only; it is not evidence that the U1 multi-project scenario passes.

The native application uses a UUID-derived runtime application identifier.
Temporary profiles use nonpersistent/incognito WebViews for every created window.
Permanent profiles require explicit `PI_UI_QA_PERSISTENT_WEBVIEW=1` matching the
profile marker and macOS 14+; older systems fail before window creation because
their WebKit implementation otherwise falls back to the working default store.
Initial, restored and newly created permanent windows use the profile UUID as
their WebKit data-store identifier and are not incognito. That OS-owned store
lives outside the profile directory; no automatic store deletion is implemented.
Window membership and
geometry storage resolve in its private application profile. ACP inherits the
private agent/config paths: test sessions, drafts, queues and history do not
share the working user's agent store. The test workspace is separate from the
source checkout. This is state isolation, not a general OS sandbox.

Before spawning, the launcher requires an embedded versioned isolation-capability
marker, so a pre-isolation binary cannot open the working WebView store even
briefly. On setup the native process atomically writes private `runtime.json`
with contract, actual PID/executable/profile and unique application identifier.
Permanent mode also requires the embedded `PIX_DESKTOP_PERSISTENT_QA_V1`
capability before profile initialization/launch, and exact runtime contract,
`persistentWebview: true` and `webviewStoreId` equal to the profile UUID.
Temporary mode rejects a persistent runtime. The launcher verifies these against the pinned manifest, retains the verified
credential-free `identity.json` beside it for post-run inspection, and reports
`QA isolation verified`. Stale identity is cleared before every launch. Neither
marker is a source hash or proof that every
source edit was included; the build-completion assumption is unchanged.

One prepared profile may have only one launch at a time. A surviving/crashed
owner lock is not automatically stolen; temporary mode may prepare a new profile,
while permanent mode must finish its owned launch before reusing that profile.
Cleanup is restricted
to the owned QA process. QA-only SIGINT/SIGTERM/SIGHUP listeners request Tauri's
normal exit worker, allowing it to save state and stop its separately grouped
ACP/terminal children even when the runner signals the whole owned group.
Only that isolated infrastructure cancellation can bypass active-work
confirmation; working-app Quit/Restart and ordinary QA UI actions retain it.
Listener tasks are cancelled on teardown and the live runtime marker is removed.
The runner still has a bounded forced-cleanup deadline; a forced termination is
not evidence of successful persistence or complete graceful cleanup.

## Persistent helper and permission setup

The UI automation helper is infrastructure, not a QA artifact. Source/development
runs share the permanent per-OS-user installation at
`~/Library/Application Support/Pix/ui-qa/helpers/macos-accessibility`. Neither
Registry Clean nor project scratch TTL cleanup reaches it. The path uses the
OS-account home, not the isolated app's temporary HOME. Release runs preserve
their signed-payload helper precedence. See `wiki/development/testing/ui-qa-agent.md` for signing,
migration, locking and release selection details.

`npm run qa:desktop -- doctor` prepares/verifies that same helper and reports its
exact path and current Accessibility/Screen Recording grants, without a watcher,
QA profile or Desktop launch. `doctor --prompt` is an explicit parent/user action
requesting the native permission dialogs; ordinary probes never prompt. It does
not approve anything, reset TCC or manipulate System Settings. The user enables
the exact helper in System Settings > Privacy & Security, then reruns plain
`doctor` in a fresh process. No visible dialog or an immediate missing result
does not prove that requesting failed: user approval may still be pending or
require manual enabling. Exit 0 means both grants, 2 means missing permissions,
and 1 denotes setup/diagnostic failure. This is not native UI verification.

Permanent storage prevents accidental helper deletion, not permission revocation.
The helper may need renewed approval after migration or ad-hoc source updates;
an available signing certificate can stabilize its designated requirement. No
credentials or captured evidence are stored with the installed helper.

## Credentials, limits and failure cases

Default preparation copies no credentials. UI-only flows need none. In temporary mode,
`--seed-config` explicitly copies only SDK settings/models and user Desktop/suite
configuration. `--seed-api-keys` explicitly seeds literal API-key entries into
private files. OAuth, session/CLI credential stores, command expressions and
environment-variable references are not shared or resolved; no secrets are
printed. These seeds are not a complete authentication migration. Missing model
availability/authentication must be reported, not repaired by attaching to the
working app. Parent agents must not inspect or populate credential files.

Permanent mode never seeds working-user credentials: reuse QA authorization or
let `ui-qa` import an explicitly user-authorized QA credential handoff.

QA profiles may contain private configuration, API keys and test history. Keep
them mode-private under the owned run or permanent QA project; never export the entire profile with UI
evidence. Scratch retention follows the project cleanup policy; export only
sanitized evidence that must survive cleanup.

The pin contains native and embedded web assets. Development ACP still resolves
its backend files from the checkout, so this is not a frozen release-runtime
snapshot. QA does not run another build inside the bounded launch step.

Temporary ephemeral WebViews cannot validate production localStorage persistence
or the watcher's Restart handoff. Explicit restart/recovery testing needs its
own safe scenario; an unrelated active working run remains a legitimate blocker
for that scenario, not for ordinary isolated UI QA.
Permanent QA may verify its own isolated localStorage across owned relaunches;
that still does not prove production persistence or the Restart handoff.

Missing/ambiguous watcher, failed build, deadline, unsafe path, invalid manifest,
unsupported isolation capability, native startup failure, inaccessible UI or
missing host permissions are explicit failures/blockers. An old working window,
window title alone, static checks or browser preview cannot turn them into a pass.

## Regression coverage

Run the focused Node tests and native profile/lifecycle tests. Native acceptance
must identify the pinned source and actual QA PID, verify a real rendered UI in
the separate QA project, retain accessibility/pixel evidence, verify owned cleanup,
and show that the working Desktop executable/PID was not restarted or closed.

<!-- pix:wiki-check {"version":1,"status":"clear","contentHash":"34bea6812c75641a942a41cb65d112b3858a6110f51ee37dcc3975a0443436e5","checkedAt":"2026-10-31T00:26:09.385Z","modelRef":"zai/glm-5.3-flash","scope":"retrieved-passages","checkedSources":12,"candidateSources":61,"reportLanguage":"ru"} -->
