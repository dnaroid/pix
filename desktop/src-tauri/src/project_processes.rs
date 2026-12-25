//! Snapshot of processes that belong to one project: those Pix started for it,
//! and others whose working folder is inside it. Pix's own processes are stopped
//! through their owners (terminals, background jobs); this module signals only
//! external ones, after checking them again.

use super::{acp_host, canonical_workspace, run_blocking, PackageTerminalState};
use serde::Serialize;
use std::{
    collections::{HashMap, HashSet},
    path::{Path, PathBuf},
};
use tauri::{AppHandle, Manager};

pub(crate) mod app_icon;
mod stop;
#[cfg(target_os = "macos")]
mod system;

/// Bounds the per-process argument/port work and the payload when a very broad
/// folder (such as the home folder) is opened as a project.
#[cfg(target_os = "macos")]
const MAX_PROCESSES: usize = 300;
#[cfg(target_os = "macos")]
const MAX_COMMAND_CHARS: usize = 2_000;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
enum ProcessSource {
    /// Pix Desktop itself, when it was launched from the project folder.
    App,
    /// The ACP backend of a Pix window.
    Backend,
    /// The project's language-server broker and its servers.
    Lsp,
    /// A project terminal and everything running in it.
    Terminal,
    /// Work started by an agent: background jobs, commands, sub-agents.
    Agent,
    /// A command Pix Desktop runs itself, such as Git.
    Helper,
    /// Not started by this Pix instance; matched by working folder.
    Other,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct ProjectProcess {
    pid: u32,
    ppid: u32,
    source: ProcessSource,
    name: String,
    command: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    cwd: Option<String>,
    /// Application bundle the executable belongs to; the panel shows its icon.
    #[serde(skip_serializing_if = "Option::is_none")]
    app_path: Option<String>,
    started_at_ms: u64,
    /// Cumulative CPU time; the panel derives a load from two samples.
    #[serde(skip_serializing_if = "Option::is_none")]
    cpu_time_ms: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    memory_bytes: Option<u64>,
    ports: Vec<u16>,
    /// Set only on the root process of a terminal owned by the calling window.
    #[serde(skip_serializing_if = "Option::is_none")]
    terminal_id: Option<String>,
    /// An external process that `project_process_stop` accepts.
    stoppable: bool,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct ProjectProcessesSnapshot {
    checked_at_ms: u64,
    processes: Vec<ProjectProcess>,
    /// Matching processes left out by the row limit.
    omitted: usize,
}

#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
struct ProcessNode {
    ppid: u32,
    cwd: Option<PathBuf>,
    /// Project a language-server broker serves; `None` for other processes.
    broker_project: Option<PathBuf>,
}

/// Processes Pix knows it started.
#[derive(Default)]
struct Owners {
    app: u32,
    window_backend: Option<u32>,
    backends: HashSet<u32>,
    /// Root processes of this project's terminals, in every window.
    terminals: HashSet<u32>,
    /// Live background jobs reported by the project's sessions.
    jobs: HashSet<u32>,
}

#[tauri::command]
pub(super) async fn project_processes(
    app: AppHandle,
    window: tauri::WebviewWindow,
    workspace: String,
    job_pids: Vec<u32>,
) -> Result<ProjectProcessesSnapshot, String> {
    let window_label = window.label().to_owned();
    run_blocking(move || {
        let root = canonical_workspace(Path::new(&workspace))?;
        let (owners, terminal_ids) = project_owners(&app, &window_label, &root, job_pids)?;
        snapshot(&root, &owners, &terminal_ids)
    })
    .await
}

/// Stop one external process the user confirmed. PIDs are reused, so the
/// process is identified by its start time as well.
#[tauri::command]
pub(super) async fn project_process_stop(
    app: AppHandle,
    window: tauri::WebviewWindow,
    workspace: String,
    pid: u32,
    started_at_ms: u64,
    force: bool,
) -> Result<stop::StopOutcome, String> {
    let window_label = window.label().to_owned();
    run_blocking(move || {
        let root = canonical_workspace(Path::new(&workspace))?;
        // Jobs only refine processes below a backend, which are never external.
        let (owners, _) = project_owners(&app, &window_label, &root, Vec::new())?;
        stop::stop_external(&root, &owners, pid, started_at_ms, force)
    })
    .await
}

fn project_owners(
    app: &AppHandle,
    window_label: &str,
    root: &Path,
    job_pids: Vec<u32>,
) -> Result<(Owners, HashMap<u32, String>), String> {
    let (window_backend, backends) = acp_host::backend_pids(app, window_label)?;
    let (terminals, terminal_ids) = project_terminals(app, window_label, root)?;
    let owners = Owners {
        app: std::process::id(),
        window_backend,
        backends,
        terminals,
        jobs: job_pids.into_iter().collect(),
    };
    Ok((owners, terminal_ids))
}

/// Root PIDs of the project's live terminals, plus the terminal IDs the calling
/// window may stop.
fn project_terminals(
    app: &AppHandle,
    window_label: &str,
    root: &Path,
) -> Result<(HashSet<u32>, HashMap<u32, String>), String> {
    let state = app.state::<PackageTerminalState>();
    let sessions = state
        .sessions
        .lock()
        .map_err(|_| "package terminal state is poisoned".to_owned())?;
    let mut roots = HashSet::new();
    let mut ids = HashMap::new();
    for (id, session) in sessions.iter().filter(|(_, item)| item.workspace == root) {
        let Some(pid) = session.running.as_ref().and_then(|run| run.process_id) else {
            continue;
        };
        roots.insert(pid);
        if session.window_label == window_label {
            ids.insert(pid, id.clone());
        }
    }
    Ok((roots, ids))
}

#[cfg(target_os = "macos")]
fn snapshot(
    root: &Path,
    owners: &Owners,
    terminal_ids: &HashMap<u32, String>,
) -> Result<ProjectProcessesSnapshot, String> {
    let entries =
        system::entries().map_err(|error| format!("failed to list processes: {error}"))?;
    let mut arguments = system::ArgumentReader::new();
    let table = process_table(&entries, &mut arguments);
    let mut matches: Vec<_> = entries
        .into_iter()
        .filter_map(|entry| Some((classify(entry.pid, &table, owners, root)?, entry)))
        .collect();
    // Keep what Pix started when the limit applies, then the oldest processes.
    matches.sort_by_key(|(source, entry)| {
        (
            *source == ProcessSource::Other,
            entry.started_at_ms,
            entry.pid,
        )
    });
    let omitted = matches.len().saturating_sub(MAX_PROCESSES);
    matches.truncate(MAX_PROCESSES);
    let processes = matches
        .into_iter()
        .map(|(source, entry)| {
            let command = arguments
                .read(entry.pid)
                .map(|arguments| arguments.join(" "))
                .filter(|command| !command.trim().is_empty())
                .unwrap_or_else(|| entry.name.clone());
            let usage = system::usage(entry.pid);
            ProjectProcess {
                pid: entry.pid,
                ppid: entry.ppid,
                source,
                command: command.chars().take(MAX_COMMAND_CHARS).collect(),
                name: entry.name,
                cwd: entry.cwd.map(|cwd| cwd.to_string_lossy().into_owned()),
                app_path: system::executable(entry.pid)
                    .and_then(|path| app_icon::app_bundle(&path))
                    .map(|path| path.to_string_lossy().into_owned()),
                started_at_ms: entry.started_at_ms,
                cpu_time_ms: usage.as_ref().map(|usage| usage.cpu_time_ms),
                memory_bytes: usage.map(|usage| usage.memory_bytes),
                ports: system::listening_ports(entry.pid),
                terminal_id: terminal_ids.get(&entry.pid).cloned(),
                stoppable: stop::is_stoppable(entry.pid, source, &table, owners),
            }
        })
        .collect();
    Ok(ProjectProcessesSnapshot {
        checked_at_ms: super::now_ms(),
        processes,
        omitted,
    })
}

#[cfg(target_os = "macos")]
fn process_table(
    entries: &[system::ProcessEntry],
    arguments: &mut system::ArgumentReader,
) -> HashMap<u32, ProcessNode> {
    entries
        .iter()
        .map(|entry| {
            let broker_project = entry
                .cwd
                .as_deref()
                .filter(|cwd| cwd.ends_with("lsp"))
                .and_then(|_| arguments.read(entry.pid))
                .and_then(|arguments| broker_project(&arguments));
            (
                entry.pid,
                ProcessNode {
                    ppid: entry.ppid,
                    cwd: entry.cwd.clone(),
                    broker_project,
                },
            )
        })
        .collect()
}

#[cfg(not(target_os = "macos"))]
fn snapshot(
    _root: &Path,
    _owners: &Owners,
    _terminal_ids: &HashMap<u32, String>,
) -> Result<ProjectProcessesSnapshot, String> {
    Err("process monitoring is available on macOS only".to_owned())
}

/// The LSP broker is detached and runs from the suite folder, so only its
/// arguments (`node …/lsp/broker-bootstrap.mjs <project> <endpoint>`) name the
/// project it serves.
fn broker_project(arguments: &[String]) -> Option<PathBuf> {
    let script = arguments
        .iter()
        .position(|argument| Path::new(argument).ends_with("lsp/broker-bootstrap.mjs"))?;
    arguments.get(script + 1).map(PathBuf::from)
}

/// Decide whether a process belongs to the project by walking to the nearest
/// ancestor Pix owns. Terminals, jobs and the project's LSP broker own their
/// whole tree. The app and backends serve several projects, so their other
/// descendants also need a working folder inside this one.
fn classify(
    pid: u32,
    table: &HashMap<u32, ProcessNode>,
    owners: &Owners,
    root: &Path,
) -> Option<ProcessSource> {
    let in_project = table
        .get(&pid)?
        .cwd
        .as_deref()
        .is_some_and(|cwd| cwd.starts_with(root));
    let mut in_job = false;
    let mut current = pid;
    // Depth is bounded so an inconsistent sample cannot loop forever.
    for _ in 0..256 {
        let Some(node) = table.get(&current) else {
            break;
        };
        let is_self = current == pid;
        if owners.terminals.contains(&current) {
            return Some(ProcessSource::Terminal);
        }
        if let Some(project) = &node.broker_project {
            let serves_project = root.starts_with(project) || project.starts_with(root);
            return (serves_project || (in_project && !is_self)).then_some(ProcessSource::Lsp);
        }
        in_job |= owners.jobs.contains(&current);
        if owners.backends.contains(&current) {
            if is_self {
                return (owners.window_backend == Some(pid) || in_project)
                    .then_some(ProcessSource::Backend);
            }
            return (in_job || in_project).then_some(ProcessSource::Agent);
        }
        if current == owners.app {
            let source = if is_self {
                ProcessSource::App
            } else {
                ProcessSource::Helper
            };
            return in_project.then_some(source);
        }
        current = node.ppid;
    }
    in_project.then_some(ProcessSource::Other)
}

#[cfg(test)]
mod tests {
    use super::*;

    pub(super) const APP: u32 = 10;
    const BACKEND: u32 = 20;

    pub(super) fn table(rows: &[(u32, u32, &str)]) -> HashMap<u32, ProcessNode> {
        rows.iter()
            .map(|(pid, ppid, cwd)| {
                (
                    *pid,
                    ProcessNode {
                        ppid: *ppid,
                        cwd: Some(PathBuf::from(cwd)),
                        broker_project: None,
                    },
                )
            })
            .collect()
    }

    pub(super) fn owners() -> Owners {
        Owners {
            app: APP,
            window_backend: Some(BACKEND),
            backends: HashSet::from([BACKEND, 21]),
            terminals: HashSet::from([30]),
            jobs: HashSet::from([40]),
        }
    }

    pub(super) fn source(table: &HashMap<u32, ProcessNode>, pid: u32) -> Option<ProcessSource> {
        classify(pid, table, &owners(), Path::new("/work/app"))
    }

    #[test]
    fn owned_trees_belong_to_the_project_from_any_folder() {
        let table = table(&[
            (APP, 1, "/"),
            (BACKEND, APP, "/opt/pix"),
            (21, APP, "/opt/pix"),
            (30, APP, "/work/app"),
            (31, 30, "/elsewhere"),
            (40, BACKEND, "/elsewhere"),
            (41, 40, "/elsewhere"),
        ]);
        assert_eq!(source(&table, 30), Some(ProcessSource::Terminal));
        assert_eq!(source(&table, 31), Some(ProcessSource::Terminal));
        assert_eq!(source(&table, 40), Some(ProcessSource::Agent));
        assert_eq!(source(&table, 41), Some(ProcessSource::Agent));
        assert_eq!(source(&table, BACKEND), Some(ProcessSource::Backend));
        assert_eq!(source(&table, 21), None, "another window's backend");
        assert_eq!(
            source(&table, APP),
            None,
            "the app runs outside the project"
        );
    }

    #[test]
    fn shared_pix_processes_do_not_pull_in_other_projects() {
        let table = table(&[
            (APP, 1, "/work/app/desktop"),
            (BACKEND, APP, "/work/app"),
            (50, BACKEND, "/work/app/src"),
            (51, BACKEND, "/work/app-two"),
            (52, APP, "/work/app"),
            (53, APP, "/work/app-two"),
        ]);
        assert_eq!(source(&table, APP), Some(ProcessSource::App));
        assert_eq!(source(&table, 50), Some(ProcessSource::Agent));
        assert_eq!(source(&table, 51), None);
        assert_eq!(source(&table, 52), Some(ProcessSource::Helper));
        assert_eq!(source(&table, 53), None);
    }

    #[test]
    fn external_processes_match_by_folder_only() {
        let mut table = table(&[
            (60, 1, "/work/app"),
            (61, 60, "/elsewhere"),
            (62, 1, "/work/application"),
            // A stale job PID reused by a process Pix did not start.
            (40, 1, "/elsewhere"),
            (70, 71, "/work/app"),
            (71, 70, "/work/app"),
        ]);
        table.get_mut(&61).unwrap().cwd = None;
        assert_eq!(source(&table, 60), Some(ProcessSource::Other));
        assert_eq!(source(&table, 61), None);
        assert_eq!(source(&table, 62), None);
        assert_eq!(source(&table, 40), None);
        assert_eq!(source(&table, 70), Some(ProcessSource::Other), "cycle ends");
        assert_eq!(source(&table, 999), None);
    }

    #[test]
    fn language_servers_follow_the_project_their_broker_serves() {
        let mut table = table(&[
            (80, 1, "/work/app/suite/lsp"),
            (81, 80, "/work/app"),
            (90, 1, "/work/app/suite/lsp"),
            (91, 90, "/work/app-two"),
        ]);
        table.get_mut(&80).unwrap().broker_project = Some("/work/app".into());
        table.get_mut(&90).unwrap().broker_project = Some("/work/app-two".into());
        assert_eq!(source(&table, 80), Some(ProcessSource::Lsp));
        assert_eq!(source(&table, 81), Some(ProcessSource::Lsp));
        assert_eq!(source(&table, 90), None);
        assert_eq!(source(&table, 91), None);
    }

    #[test]
    fn broker_project_is_read_from_its_arguments() {
        let arguments = [
            "node",
            "/suite/src/lsp/broker-bootstrap.mjs",
            "/work/app",
            "/tmp/s",
        ]
        .map(str::to_owned);
        assert_eq!(broker_project(&arguments), Some("/work/app".into()));
        assert_eq!(broker_project(&arguments[..2]), None);
        assert_eq!(broker_project(&["node".to_owned()]), None);
    }

    /// A child process in its own project folder; both are removed on drop.
    #[cfg(target_os = "macos")]
    pub(super) struct ExternalChild {
        pub(super) child: std::process::Child,
        pub(super) root: PathBuf,
    }

    #[cfg(target_os = "macos")]
    impl ExternalChild {
        pub(super) fn spawn(program: &str, arguments: &[&str]) -> Self {
            let folder =
                std::env::temp_dir().join(format!("pix-processes-{}", uuid::Uuid::new_v4()));
            std::fs::create_dir_all(&folder).unwrap();
            let root = std::fs::canonicalize(&folder).unwrap();
            let child = std::process::Command::new(program)
                .args(arguments)
                .current_dir(&root)
                .stdout(std::process::Stdio::piped())
                .spawn()
                .unwrap();
            Self { child, root }
        }
    }

    #[cfg(target_os = "macos")]
    impl Drop for ExternalChild {
        fn drop(&mut self) {
            let _ = self.child.kill();
            let _ = self.child.wait();
            let _ = std::fs::remove_dir_all(&self.root);
        }
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn snapshot_reports_an_external_process_in_the_project() {
        let target = ExternalChild::spawn("/bin/sleep", &["30"]);
        let snapshot = snapshot(&target.root, &Owners::default(), &HashMap::new()).unwrap();
        assert_eq!(snapshot.omitted, 0);
        assert_eq!(snapshot.processes.len(), 1);
        let process = &snapshot.processes[0];
        assert_eq!(process.pid, target.child.id());
        assert!(process.stoppable);
        assert!(process.app_path.is_none());
        assert_eq!(process.source, ProcessSource::Other);
        assert_eq!(process.command, "/bin/sleep 30");
        assert!(process.terminal_id.is_none());
    }
}
