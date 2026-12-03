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

struct Owner {
    native: usize,
    icon: Option<ProjectIcon>,
    session_id: Option<String>,
}

#[derive(Default)]
pub(crate) struct Attention {
    owners: HashMap<String, Owner>,
    /// Labels whose per-project menu-bar icons currently exist natively.
    shown: HashSet<String>,
    stopped: bool,
}

impl Attention {
    pub(crate) fn set(
        &mut self,
        label: &str,
        invoking: usize,
        current: usize,
        attention: bool,
        icon: Option<ProjectIcon>,
        session_id: Option<String>,
    ) {
        if self.stopped || invoking == 0 || invoking != current {
            return;
        }
        if attention {
            self.owners.insert(
                label.into(),
                Owner {
                    native: invoking,
                    icon,
                    session_id,
                },
            );
        } else {
            self.owners.remove(label);
        }
    }

    /// Resolve the click against the live native owner, not the snapshot at icon creation.
    pub(crate) fn project_session(&self, label: &str, native: usize) -> Option<String> {
        let owner = self.owners.get(label)?;
        if owner.native != native || owner.icon.is_none() {
            return None;
        }
        owner.session_id.clone()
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

    /// Project icons of attention owners, sorted by label. Call after `snapshot`.
    pub(crate) fn icons(&self) -> Vec<(String, ProjectIcon)> {
        let mut icons = self
            .owners
            .iter()
            .filter_map(|(label, owner)| owner.icon.clone().map(|icon| (label.clone(), icon)))
            .collect::<Vec<_>>();
        icons.sort_by(|a, b| a.0.cmp(&b.0));
        icons
    }

    /// Whether some attention owner has no project icon to represent it.
    /// Call after `snapshot`.
    pub(crate) fn has_unbadged(&self) -> bool {
        self.owners.values().any(|owner| owner.icon.is_none())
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

    #[test]
    fn clearing_one_window_preserves_other_owners() {
        let mut state = Attention::default();
        let live = vec![("main".into(), 1), ("project-a".into(), 2)];
        state.set("main", 1, 1, true, None, None);
        state.set("project-a", 2, 2, true, None, None);
        assert_eq!(sorted(state.snapshot(&live)), ["main", "project-a"]);
        state.set("main", 1, 1, false, None, None);
        assert_eq!(sorted(state.snapshot(&live)), ["project-a"]);
        state.destroyed("project-a");
        assert!(state.snapshot(&live).is_empty());
    }

    #[test]
    fn stale_sends_cannot_set_or_clear_a_reused_label() {
        let mut state = Attention::default();
        state.set("main", 1, 1, true, None, None);
        assert!(state.snapshot(&[("main".into(), 2)]).is_empty());
        state.set("main", 1, 2, true, None, None);
        assert!(state.snapshot(&[("main".into(), 2)]).is_empty());
        state.set("main", 2, 2, true, None, None);
        state.set("main", 1, 2, false, None, None);
        assert_eq!(state.snapshot(&[("main".into(), 2)]), ["main"]);
        assert!(state.snapshot(&[]).is_empty());
    }

    #[test]
    fn late_updates_cannot_resurrect_shutdown() {
        let mut state = Attention::default();
        state.set("main", 1, 1, true, Some(icon()), None);
        state.replace_shown(["main".to_owned()].into());
        assert_eq!(state.shutdown(), ["main".to_owned()].into());
        state.set("main", 1, 1, true, Some(icon()), None);
        assert!(state.snapshot(&[("main".into(), 1)]).is_empty());
        assert!(state.icons().is_empty());
    }

    #[test]
    fn project_icons_follow_attention_owners_only() {
        let mut state = Attention::default();
        let live = vec![("b".into(), 2), ("a".into(), 1), ("c".into(), 3)];
        state.set("b", 2, 2, true, Some(icon()), None);
        state.set("a", 1, 1, true, Some(icon()), None);
        state.set("c", 3, 3, true, None, None);
        state.snapshot(&live);
        let labels = |state: &Attention| {
            state
                .icons()
                .into_iter()
                .map(|(l, _)| l)
                .collect::<Vec<_>>()
        };
        assert_eq!(labels(&state), ["a", "b"]);
        assert!(state.has_unbadged());
        state.set("c", 3, 3, false, None, None);
        assert!(!state.has_unbadged());
        state.set("a", 1, 1, false, None, None);
        state.snapshot(&[("a".into(), 1), ("b".into(), 9)]);
        assert!(labels(&state).is_empty());
        assert!(state.replace_shown(["x".to_owned()].into()).is_empty());
        assert_eq!(state.replace_shown(HashSet::new()), ["x".to_owned()].into());
    }

    #[test]
    fn project_activation_uses_current_session_of_the_live_badge_owner() {
        let mut state = Attention::default();
        state.set("a", 1, 1, true, Some(icon()), Some("first".into()));
        state.set("b", 2, 2, true, Some(icon()), Some("other-window".into()));
        assert_eq!(state.project_session("a", 1).as_deref(), Some("first"));
        assert_eq!(state.project_session("a", 3), None);

        state.set("a", 1, 1, true, Some(icon()), Some("next".into()));
        assert_eq!(state.project_session("a", 1).as_deref(), Some("next"));
        assert_eq!(
            state.project_session("b", 2).as_deref(),
            Some("other-window")
        );
        state.set("a", 1, 1, true, None, Some("unbadged".into()));
        assert_eq!(state.project_session("a", 1), None);
        state.set("a", 1, 1, true, Some(icon()), None);
        assert_eq!(state.project_session("a", 1), None);
        state.destroyed("b");
        assert_eq!(state.project_session("b", 2), None);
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
