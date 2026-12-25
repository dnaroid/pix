---
kind: spec
status: active
---

# Desktop Processes panel

The **Processes** sidebar view lists the processes that belong to the active
project. Its Activity Bar button follows Launch Commands and has no status
indicator of its own.

## Groups

- **Started by Pix**: the project's terminals (from every Pix window) and
  everything running in them, live agent background jobs and their children,
  the language-server broker serving the project and its servers, and this
  window's Pix backend. Other descendants of a Pix backend or of the app itself
  appear only when their working folder is inside the project, because those
  processes serve several projects.
- **Other processes in project folder**: processes not started by this Pix
  instance whose working folder is the project folder or below it.

A child is indented below its parent when both are in the same group. A process
with children has a chevron that hides or shows its whole subtree; a collapsed
row shows the number of hidden processes, and the group count still includes
them. Branches start expanded. A collapsed branch stays collapsed across samples
while the panel is open and the parent process lives. Each row
shows the name, source, command line, PID, listening TCP ports, uptime, CPU load
(percent of one core, from two consecutive samples) and resident memory.
Background jobs also show their session title.

A process whose executable is inside an application bundle shows that app's
Finder icon; helpers nested in another app use the outermost app. Other
processes, such as Node.js or a shell, show a symbol for their source. Icons are
loaded once per app by `project_process_app_icon`, separately from samples; if
loading fails, the source symbol stays.

## Actions

- A terminal's root process offers **Open terminal** and **Stop terminal** when
  the terminal belongs to the current window. Stop uses the regular terminal
  stop and ends the whole terminal.
- A background job's root process offers **Open log** and **Stop background
  job**. Stop sends `/background-jobs kill <id>` to the owning session and is
  disabled until that session is ready.
- An external process offers **Stop process** after a confirmation that shows its
  name, PID and command line. It sends SIGTERM to that process only; its children
  keep running. If the process is still alive after 3 seconds, a second
  confirmation offers **Force stop** (SIGKILL).
- External processes that Pix itself runs under, such as the shell or
  `tauri dev` it was launched from, have no Stop action, because stopping them
  could end Pix.
- All other rows are read-only: child processes of terminals and jobs, terminals
  of other windows, backends, language servers and Pix helpers.

The native `project_process_stop` command identifies the process by PID and start
time. Right before signalling it samples the processes again and refuses one that
is no longer external to Pix, is outside the project folder or is an ancestor of
Pix. If the PID now has another start time, the confirmed process has already
exited and nothing is signalled. macOS cannot signal by process identity, so a
minimal window remains between the last comparison and the signal. Closing the
panel or switching projects while a confirmation is open cancels the stop.

## Sampling

- The native `project_processes` command reads process data through libproc and
  sysctl on a blocking worker, without starting helper processes. Process
  environments are never returned.
- The panel samples only while it is mounted, every 2 seconds after the previous
  sample settles. A hidden window skips samples. Requests never overlap, and a
  result that arrives after a project change or panel close is dropped.
- A failed sample keeps the last list, shows the error in the panel and is
  logged once per failure streak.
- At most 300 processes are listed, those started by Pix first; the panel states
  how many were left out.

## Limits

- A detached process that left both the Pix process tree and the project folder
  cannot be linked to the project.
- Processes of other users are not listed.
- Background jobs are identified from open sessions. A job left by an earlier
  Pix process appears as an external process if its working folder is still in
  the project.

## Related

- [Desktop package scripts and terminals](../integrations/desktop-package-scripts.md)
- [Desktop native process lifecycle](../../architecture/desktop-native-process-lifecycle.md)
- [Background shell](../../tools/background-shell.md)
