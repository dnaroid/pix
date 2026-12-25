//! Stops one external process the user confirmed. Pix's own processes are
//! refused: their owners stop them.

#[cfg(target_os = "macos")]
use super::{classify, process_table, system};
use super::{Owners, ProcessNode, ProcessSource};
use serde::Serialize;
use std::{collections::HashMap, path::Path};

/// How long a stop request waits for the signalled process to exit.
#[cfg(target_os = "macos")]
const STOP_WAIT: std::time::Duration = std::time::Duration::from_secs(3);

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub(in super::super) enum StopOutcome {
    /// The process is gone, including when it had exited before the request.
    Exited,
    /// The signal was sent but the process is still running.
    Running,
}

#[cfg(target_os = "macos")]
pub(super) fn stop_external(
    root: &Path,
    owners: &Owners,
    pid: u32,
    started_at_ms: u64,
    force: bool,
) -> Result<StopOutcome, String> {
    let is_same = || system::started_at_ms(pid) == Some(started_at_ms);
    if !is_same() {
        // The confirmed process is gone; a reused PID must not be signalled.
        return Ok(StopOutcome::Exited);
    }
    let entries =
        system::entries().map_err(|error| format!("failed to list processes: {error}"))?;
    let table = process_table(&entries, &mut system::ArgumentReader::new());
    let stoppable = classify(pid, &table, owners, root)
        .is_some_and(|source| is_stoppable(pid, source, &table, owners));
    // macOS cannot signal by process identity, so compare it again last.
    if !is_same() {
        return Ok(StopOutcome::Exited);
    }
    if !stoppable {
        return Err(format!(
            "process {pid} is no longer an external process of this project"
        ));
    }
    let native_pid = i32::try_from(pid).map_err(|_| format!("invalid process ID {pid}"))?;
    let signal = if force { libc::SIGKILL } else { libc::SIGTERM };
    if unsafe { libc::kill(native_pid, signal) } != 0 {
        let error = std::io::Error::last_os_error();
        if error.raw_os_error() == Some(libc::ESRCH) {
            return Ok(StopOutcome::Exited);
        }
        return Err(format!("failed to stop process {pid}: {error}"));
    }
    let deadline = std::time::Instant::now() + STOP_WAIT;
    while is_same() {
        if std::time::Instant::now() >= deadline {
            return Ok(StopOutcome::Running);
        }
        std::thread::sleep(std::time::Duration::from_millis(50));
    }
    Ok(StopOutcome::Exited)
}

#[cfg(not(target_os = "macos"))]
pub(super) fn stop_external(
    _root: &Path,
    _owners: &Owners,
    _pid: u32,
    _started_at_ms: u64,
    _force: bool,
) -> Result<StopOutcome, String> {
    Err("process monitoring is available on macOS only".to_owned())
}

/// External processes may be stopped, except those Pix itself runs under (a
/// shell or `tauri dev` in the project folder): stopping them could end Pix.
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
pub(super) fn is_stoppable(
    pid: u32,
    source: ProcessSource,
    table: &HashMap<u32, ProcessNode>,
    owners: &Owners,
) -> bool {
    if source != ProcessSource::Other {
        return false;
    }
    let mut current = owners.app;
    for _ in 0..256 {
        if current == pid {
            return false;
        }
        let Some(node) = table.get(&current) else {
            break;
        };
        current = node.ppid;
    }
    true
}

#[cfg(test)]
mod tests {
    #[cfg(target_os = "macos")]
    use super::super::tests::ExternalChild;
    use super::super::tests::{owners, source, table, APP};
    use super::*;
    #[cfg(target_os = "macos")]
    use std::collections::HashSet;

    #[test]
    fn only_external_processes_outside_the_apps_ancestry_can_be_stopped() {
        let table = table(&[
            (60, 1, "/work/app"),
            (61, 60, "/work/app"),
            (APP, 61, "/work/app"),
            (62, 60, "/work/app"),
        ]);
        let stoppable = |pid| is_stoppable(pid, source(&table, pid).unwrap(), &table, &owners());
        assert!(!stoppable(60), "the shell Pix was launched from");
        assert!(!stoppable(61));
        assert!(!stoppable(APP));
        assert!(stoppable(62), "a sibling of Pix");
    }

    #[cfg(target_os = "macos")]
    impl ExternalChild {
        fn stop(&self, started_at_ms: u64, force: bool) -> Result<StopOutcome, String> {
            stop_external(
                &self.root,
                &Owners::default(),
                self.child.id(),
                started_at_ms,
                force,
            )
        }

        fn started_at_ms(&self) -> u64 {
            system::started_at_ms(self.child.id()).unwrap()
        }
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn stop_signals_only_the_confirmed_process() {
        let mut target = ExternalChild::spawn("/bin/sleep", &["30"]);
        let started_at_ms = target.started_at_ms();
        // Same PID, different start time: the confirmed process no longer exists.
        assert_eq!(
            target.stop(started_at_ms + 1, true),
            Ok(StopOutcome::Exited)
        );
        assert!(target.child.try_wait().unwrap().is_none(), "not signalled");

        let elsewhere = std::fs::canonicalize("/usr").unwrap();
        let owners = Owners::default();
        let pid = target.child.id();
        assert!(stop_external(&elsewhere, &owners, pid, started_at_ms, true).is_err());
        let owned = Owners {
            terminals: HashSet::from([pid]),
            ..Owners::default()
        };
        assert!(stop_external(&target.root, &owned, pid, started_at_ms, true).is_err());
        assert!(target.child.try_wait().unwrap().is_none(), "not signalled");

        assert_eq!(target.stop(started_at_ms, false), Ok(StopOutcome::Exited));
        use std::os::unix::process::ExitStatusExt;
        assert_eq!(target.child.wait().unwrap().signal(), Some(libc::SIGTERM));
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn stop_reports_a_process_that_ignores_the_signal_until_forced() {
        use std::io::Read;
        let script = "trap '' TERM; echo ready; while :; do sleep 1; done";
        let mut target = ExternalChild::spawn("/bin/sh", &["-c", script]);
        let mut ready = [0; 5];
        let stdout = target.child.stdout.as_mut().unwrap();
        stdout.read_exact(&mut ready).unwrap();
        let started_at_ms = target.started_at_ms();
        assert_eq!(target.stop(started_at_ms, false), Ok(StopOutcome::Running));
        assert_eq!(target.stop(started_at_ms, true), Ok(StopOutcome::Exited));
    }
}
