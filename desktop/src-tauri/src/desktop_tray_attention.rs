//! Window-owned attention. A reused label cannot inherit a destroyed owner's dot.
use std::{
    collections::{HashMap, HashSet},
    sync::Mutex,
};

/// Renderer-drawn project badge shown as its own menu-bar icon while unseen.
pub(crate) type ProjectIcon = tauri::image::Image<'static>;

/// Encoded PNG budget and pixel bound for one renderer-drawn project badge.
const MAX_PROJECT_ICON_BYTES: usize = 64 * 1024;
const MAX_PROJECT_ICON_SIDE: u32 = 128;

/// Decodes a bounded base64 PNG; callers run this off the main thread.
pub(crate) fn decode_project_icon(data: &str) -> Result<ProjectIcon, String> {
    use base64::{engine::general_purpose::STANDARD as BASE64, Engine as _};
    if data.len() > MAX_PROJECT_ICON_BYTES * 4 / 3 + 4 {
        return Err("project tray icon is too large".into());
    }
    let bytes = BASE64.decode(data).map_err(|error| error.to_string())?;
    let image = tauri::image::Image::from_bytes(&bytes).map_err(|error| error.to_string())?;
    let (width, height) = (image.width(), image.height());
    if width == 0 || height == 0 || width > MAX_PROJECT_ICON_SIDE || height > MAX_PROJECT_ICON_SIDE
    {
        return Err("project tray icon has invalid dimensions".into());
    }
    Ok(tauri::image::Image::new_owned(
        image.rgba().to_vec(),
        width,
        height,
    ))
}

#[derive(Default)]
pub(crate) struct State(pub(crate) Mutex<Attention>);

/// Bound on per-window project entries accepted from one renderer update.
pub(crate) const MAX_ENTRIES: usize = 32;

/// Renderer-supplied attention of one project in a window.
#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct Input {
    pub(crate) workspace: String,
    pub(crate) session_id: Option<String>,
    pub(crate) icon: Option<String>,
}

/// One project of a window with unseen or paused attention.
pub(crate) struct Entry {
    pub(crate) workspace: String,
    pub(crate) session_id: Option<String>,
    pub(crate) icon: Option<ProjectIcon>,
}

/// A natively shown per-project menu-bar icon.
pub(crate) struct ProjectIconEntry {
    pub(crate) key: String,
    pub(crate) label: String,
    pub(crate) workspace: String,
    pub(crate) icon: ProjectIcon,
}

struct Owner {
    native: usize,
    entries: Vec<Entry>,
}

#[derive(Default)]
pub(crate) struct Attention {
    owners: HashMap<String, Owner>,
    /// Keys whose per-project menu-bar icons currently exist natively.
    shown: HashSet<String>,
    stopped: bool,
}

/// Stable icon identity of one project inside one window.
pub(crate) fn icon_key(label: &str, workspace: &str) -> String {
    format!("{label}\u{1f}{workspace}")
}

impl Attention {
    /// Replaces the whole attention snapshot of one window; empty clears it.
    pub(crate) fn set(
        &mut self,
        label: &str,
        invoking: usize,
        current: usize,
        entries: Vec<Entry>,
    ) {
        if self.stopped || invoking == 0 || invoking != current {
            return;
        }
        let mut unique: Vec<Entry> = Vec::new();
        for entry in entries {
            if unique.len() == MAX_ENTRIES {
                break;
            }
            if !unique
                .iter()
                .any(|known| known.workspace == entry.workspace)
            {
                unique.push(entry);
            }
        }
        if unique.is_empty() {
            self.owners.remove(label);
        } else {
            self.owners.insert(
                label.into(),
                Owner {
                    native: invoking,
                    entries: unique,
                },
            );
        }
    }

    /// Resolve the click against the live native owner, not the snapshot at icon creation.
    /// `Some(None)` selects the project without a specific conversation.
    pub(crate) fn project_session(
        &self,
        label: &str,
        native: usize,
        workspace: &str,
    ) -> Option<Option<String>> {
        let owner = self.owners.get(label)?;
        if owner.native != native {
            return None;
        }
        let entry = owner
            .entries
            .iter()
            .find(|entry| entry.workspace == workspace && entry.icon.is_some())?;
        Some(entry.session_id.clone())
    }

    /// Drops stale owners and returns the labels still holding attention.
    /// HashMap iteration order is irrelevant: callers test membership only.
    pub(crate) fn snapshot(&mut self, live: &[(String, usize)]) -> Vec<String> {
        self.owners.retain(|label, owner| {
            live.iter().any(|(current_label, current_owner)| {
                current_label == label && *current_owner == owner.native
            })
        });
        self.owners.keys().cloned().collect()
    }

    /// Project icons of attention owners, sorted by key. Call after `snapshot`.
    pub(crate) fn icons(&self) -> Vec<ProjectIconEntry> {
        let mut icons = self
            .owners
            .iter()
            .flat_map(|(label, owner)| {
                owner.entries.iter().filter_map(move |entry| {
                    entry.icon.clone().map(|icon| ProjectIconEntry {
                        key: icon_key(label, &entry.workspace),
                        label: label.clone(),
                        workspace: entry.workspace.clone(),
                        icon,
                    })
                })
            })
            .collect::<Vec<_>>();
        icons.sort_by(|a, b| a.key.cmp(&b.key));
        icons
    }

    /// Whether some attention entry has no project icon to represent it.
    /// Call after `snapshot`.
    pub(crate) fn has_unbadged(&self) -> bool {
        self.owners
            .values()
            .any(|owner| owner.entries.iter().any(|entry| entry.icon.is_none()))
    }

    /// Records the natively shown project icons and returns the previous set.
    pub(crate) fn replace_shown(&mut self, shown: HashSet<String>) -> HashSet<String> {
        std::mem::replace(&mut self.shown, shown)
    }

    pub(crate) fn destroyed(&mut self, label: &str) {
        self.owners.remove(label);
    }

    /// Stops accepting updates and returns the shown project icons to remove.
    pub(crate) fn shutdown(&mut self) -> HashSet<String> {
        self.stopped = true;
        self.owners.clear();
        std::mem::take(&mut self.shown)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn icon() -> ProjectIcon {
        tauri::image::Image::new_owned(vec![0; 4], 1, 1)
    }

    fn entry(workspace: &str, session: Option<&str>, icon: Option<ProjectIcon>) -> Vec<Entry> {
        vec![Entry {
            workspace: workspace.into(),
            session_id: session.map(str::to_owned),
            icon,
        }]
    }

    #[test]
    fn clearing_one_window_preserves_other_owners() {
        let mut state = Attention::default();
        let live = vec![("main".into(), 1), ("project-a".into(), 2)];
        state.set("main", 1, 1, entry("/p", None, None));
        state.set("project-a", 2, 2, entry("/p", None, None));
        assert_eq!(sorted(state.snapshot(&live)), ["main", "project-a"]);
        state.set("main", 1, 1, Vec::new());
        assert_eq!(sorted(state.snapshot(&live)), ["project-a"]);
        state.destroyed("project-a");
        assert!(state.snapshot(&live).is_empty());
    }

    #[test]
    fn stale_sends_cannot_set_or_clear_a_reused_label() {
        let mut state = Attention::default();
        state.set("main", 1, 1, entry("/p", None, None));
        assert!(state.snapshot(&[("main".into(), 2)]).is_empty());
        state.set("main", 1, 2, entry("/p", None, None));
        assert!(state.snapshot(&[("main".into(), 2)]).is_empty());
        state.set("main", 2, 2, entry("/p", None, None));
        state.set("main", 1, 2, Vec::new());
        assert_eq!(state.snapshot(&[("main".into(), 2)]), ["main"]);
        assert!(state.snapshot(&[]).is_empty());
    }

    #[test]
    fn late_updates_cannot_resurrect_shutdown() {
        let mut state = Attention::default();
        state.set("main", 1, 1, entry("/p", None, Some(icon())));
        state.replace_shown(["main".to_owned()].into());
        assert_eq!(state.shutdown(), ["main".to_owned()].into());
        state.set("main", 1, 1, entry("/p", None, Some(icon())));
        assert!(state.snapshot(&[("main".into(), 1)]).is_empty());
        assert!(state.icons().is_empty());
    }

    #[test]
    fn project_icons_follow_attention_owners_only() {
        let mut state = Attention::default();
        let live = vec![("b".into(), 2), ("a".into(), 1), ("c".into(), 3)];
        state.set("b", 2, 2, entry("/p", None, Some(icon())));
        state.set("a", 1, 1, entry("/p", None, Some(icon())));
        state.set("c", 3, 3, entry("/p", None, None));
        state.snapshot(&live);
        let labels = |state: &Attention| {
            state
                .icons()
                .into_iter()
                .map(|entry| entry.label)
                .collect::<Vec<_>>()
        };
        assert_eq!(labels(&state), ["a", "b"]);
        assert!(state.has_unbadged());
        state.set("c", 3, 3, Vec::new());
        assert!(!state.has_unbadged());
        state.set("a", 1, 1, Vec::new());
        state.snapshot(&[("a".into(), 1), ("b".into(), 9)]);
        assert!(labels(&state).is_empty());
        assert!(state.replace_shown(["x".to_owned()].into()).is_empty());
        assert_eq!(state.replace_shown(HashSet::new()), ["x".to_owned()].into());
    }

    #[test]
    fn project_activation_uses_current_session_of_the_live_badge_owner() {
        let mut state = Attention::default();
        state.set("a", 1, 1, entry("/p", Some("first"), Some(icon())));
        state.set("b", 2, 2, entry("/p", Some("other-window"), Some(icon())));
        let session = |state: &Attention, label, native| state.project_session(label, native, "/p");
        assert_eq!(session(&state, "a", 1), Some(Some("first".into())));
        assert_eq!(session(&state, "a", 3), None);
        assert_eq!(state.project_session("a", 1, "/other"), None);

        state.set("a", 1, 1, entry("/p", Some("next"), Some(icon())));
        assert_eq!(session(&state, "a", 1), Some(Some("next".into())));
        assert_eq!(session(&state, "b", 2), Some(Some("other-window".into())));
        state.set("a", 1, 1, entry("/p", Some("unbadged"), None));
        assert_eq!(session(&state, "a", 1), None);
        // Window-level attention selects the project without a conversation.
        state.set("a", 1, 1, entry("/p", None, Some(icon())));
        assert_eq!(session(&state, "a", 1), Some(None));
        state.destroyed("b");
        assert_eq!(session(&state, "b", 2), None);
    }

    #[test]
    fn projects_of_one_window_keep_separate_attention_and_icons() {
        let mut state = Attention::default();
        let both = |a: Option<&str>| {
            let mut entries = entry("/a", a, Some(icon()));
            entries.extend(entry("/b", Some("b-chat"), Some(icon())));
            entries.extend(entry("/b", Some("duplicate"), None));
            entries
        };
        state.set("main", 1, 1, both(Some("a-chat")));
        state.snapshot(&[("main".into(), 1)]);
        let keys = state
            .icons()
            .into_iter()
            .map(|e| (e.workspace, e.key))
            .collect::<Vec<_>>();
        assert_eq!(
            keys,
            [
                ("/a".to_owned(), icon_key("main", "/a")),
                ("/b".to_owned(), icon_key("main", "/b")),
            ]
        );
        assert!(!state.has_unbadged());
        assert_eq!(
            state.project_session("main", 1, "/a"),
            Some(Some("a-chat".into()))
        );
        assert_eq!(
            state.project_session("main", 1, "/b"),
            Some(Some("b-chat".into()))
        );
        // Clearing one project republishes the full window snapshot; the other stays.
        state.set("main", 1, 1, entry("/b", Some("b-chat"), Some(icon())));
        assert_eq!(state.project_session("main", 1, "/a"), None);
        assert_eq!(
            state.project_session("main", 1, "/b"),
            Some(Some("b-chat".into()))
        );
        let many = (0..MAX_ENTRIES + 4)
            .flat_map(|i| entry(&format!("/p{i}"), None, None))
            .collect();
        state.set("main", 1, 1, many);
        assert_eq!(state.owners["main"].entries.len(), MAX_ENTRIES);
    }

    #[test]
    fn decodes_only_bounded_png_icons() {
        let png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg==";
        let image = decode_project_icon(png).unwrap();
        assert_eq!(
            (image.width(), image.height(), image.rgba().len()),
            (1, 1, 4)
        );
        assert!(decode_project_icon("not base64!").is_err());
        assert!(decode_project_icon("aGVsbG8=").is_err());
        assert!(decode_project_icon(&"A".repeat(200_000)).is_err());
    }

    fn sorted(mut labels: Vec<String>) -> Vec<String> {
        labels.sort();
        labels
    }
}
