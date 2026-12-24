use std::{collections::HashSet, fs, path::Path};

use serde::Serialize;
use tauri::Manager;

#[derive(Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct CleanupReport {
    processed: usize,
    skipped: usize,
    /// Logical bytes removed from successfully cleaned projects.
    removed_bytes: u64,
    failures: Vec<CleanupFailure>,
}

#[derive(Serialize)]
struct CleanupFailure {
    workspace: String,
    error: String,
}

#[tauri::command]
pub(crate) async fn clean_known_projects_pi(
    app: tauri::AppHandle,
    workspaces: Vec<String>,
) -> Result<CleanupReport, String> {
    let home = app.path().home_dir().map_err(|error| error.to_string())?;
    super::run_blocking(move || {
        // The home .pi can contain Pi's global agent data; never batch-clean it.
        let home = fs::canonicalize(home).map_err(|error| error.to_string())?;
        Ok(clean_known_projects(&workspaces, &home))
    })
    .await
}

fn clean_known_projects(workspaces: &[String], home: &Path) -> CleanupReport {
    let mut report = CleanupReport::default();
    let mut seen = HashSet::new();
    for workspace in workspaces {
        let result = (|| {
            let path = Path::new(workspace);
            if !path.is_absolute() {
                return Err("Workspace path must be absolute".to_owned());
            }
            let root = match fs::canonicalize(path) {
                Ok(root) => root,
                Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(None),
                Err(error) => return Err(error.to_string()),
            };
            if root == home || !seen.insert(root.clone()) {
                return Ok(None);
            }
            if !root.is_dir() {
                return Err("Workspace is not a directory".to_owned());
            }
            if super::initialized_project_pi(&root)?.is_none() {
                return Ok(None);
            }
            super::clean_project_pi_from(&root).map(Some)
        })();
        match result {
            Ok(Some(bytes)) => {
                report.processed += 1;
                report.removed_bytes = report.removed_bytes.saturating_add(bytes);
            }
            Ok(None) => report.skipped += 1,
            Err(error) => report.failures.push(CleanupFailure {
                workspace: workspace.clone(),
                error,
            }),
        }
    }
    report
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;
    use std::{os::unix::fs::symlink, path::PathBuf};

    struct Fixture(PathBuf);

    impl Drop for Fixture {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    #[test]
    fn batch_only_cleans_known_initialized_projects_and_continues_after_failure() {
        let temp =
            Fixture(std::env::temp_dir().join(format!("pix-pi-batch-{}", uuid::Uuid::new_v4())));
        fs::create_dir(&temp.0).unwrap();
        let temp_root = temp.0.canonicalize().unwrap();
        let home = temp_root.join("home");
        let current = temp_root.join("current");
        let other = temp_root.join("different-parent/other");
        let unknown = temp_root.join("unknown");
        for root in [&home, &current, &other, &unknown] {
            fs::create_dir_all(root).unwrap();
            crate::initialize_project_pi_from(root).unwrap();
            fs::write(root.join(".pi/junk"), "junk").unwrap();
        }

        let alias = temp_root.join("alias");
        symlink(&current, &alias).unwrap();
        let invalid = temp_root.join("invalid");
        fs::create_dir(&invalid).unwrap();
        symlink(unknown.join(".pi"), invalid.join(".pi")).unwrap();
        let bare = temp_root.join("bare");
        fs::create_dir_all(bare.join(".pi")).unwrap();
        fs::write(bare.join(".pi/junk"), "untouched").unwrap();
        let report = clean_known_projects(
            &[
                invalid.clone(),
                current.clone(),
                alias,
                bare.clone(),
                temp_root.join("missing"),
                home.clone(),
                other.clone(),
            ]
            .map(|path| path.to_str().unwrap().to_owned()),
            &home,
        );

        assert_eq!(report.processed, 2);
        assert_eq!(report.skipped, 4);
        assert_eq!(report.removed_bytes, 2 * "junk".len() as u64);
        assert_eq!(report.failures.len(), 1);
        assert_eq!(report.failures[0].workspace, invalid.to_str().unwrap());
        for root in [current, other] {
            assert!(!root.join(".pi/junk").exists());
            assert!(crate::project_pi_initialized_from(&root).unwrap());
        }
        for root in [home, bare, unknown] {
            assert!(root.join(".pi/junk").is_file());
        }
    }
}
