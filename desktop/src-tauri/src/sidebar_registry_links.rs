use super::sidebar_registry_safe_name;
use serde::Deserialize;
use std::{fs, path::Path};

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Link {
    #[serde(rename = "type")]
    kind: String,
    name: String,
    scope: String,
    project_key: Option<String>,
    target: String,
    #[serde(default)]
    companion: bool,
}

fn directory(path: &Path) -> bool {
    path.symlink_metadata().is_ok_and(|meta| meta.is_dir())
}

fn exact(path: &Path, target: &Path) -> bool {
    fs::read_link(path).is_ok_and(|actual| actual.as_os_str() == target.as_os_str())
}

fn plain_tree(path: &Path, remaining: &mut usize) -> bool {
    let Ok(entries) = fs::read_dir(path) else {
        return false;
    };
    for entry in entries {
        if *remaining == 0 {
            return false;
        }
        *remaining -= 1;
        let Ok(item) = entry else { return false };
        let Ok(kind) = item.file_type() else {
            return false;
        };
        if !(kind.is_file() || kind.is_dir() && plain_tree(&item.path(), remaining)) {
            return false;
        }
    }
    true
}

impl Link {
    pub(super) fn valid(&self, key: &str, root: &Path, home: &Path, remaining: &mut usize) -> bool {
        if !sidebar_registry_safe_name(&self.name) || key != format!("{}:{}", self.kind, self.name)
        {
            return false;
        }
        let (dir, file) = match self.kind.as_str() {
            "agent" => ("agents", format!("{}.md", self.name)),
            "skill" if !self.companion => ("skills", self.name.clone()),
            _ => return false,
        };
        let prefix = match (self.scope.as_str(), self.project_key.as_deref()) {
            ("global", None) => String::new(),
            ("project", Some(id)) if sidebar_registry_safe_name(id) => format!("projects/{id}/"),
            _ => return false,
        };
        let pi = root.join(".pi");
        let local = pi.join(dir);
        if self.target != format!("{prefix}{dir}/{file}") || !directory(&pi) || !directory(&local) {
            return false;
        }
        let mut base = home.join(".pi/registry");
        for component in format!("{prefix}{dir}").split('/') {
            if !directory(&base) {
                return false;
            }
            base.push(component);
        }
        let target = base.join(&file);
        if !directory(&base) || !exact(&local.join(file), &target) {
            return false;
        }
        if self.kind == "skill" {
            return directory(&target)
                && target
                    .join("SKILL.md")
                    .symlink_metadata()
                    .is_ok_and(|m| m.is_file())
                && plain_tree(&target, remaining);
        }
        if !target.symlink_metadata().is_ok_and(|m| m.is_file()) {
            return false;
        }
        let companion = local.join(&self.name);
        if !self.companion {
            return companion
                .symlink_metadata()
                .is_err_and(|e| e.kind() == std::io::ErrorKind::NotFound);
        }
        let folder = base.join(&self.name);
        exact(&companion, &folder) && directory(&folder) && plain_tree(&folder, remaining)
    }
}
