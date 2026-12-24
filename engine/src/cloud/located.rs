//! Where each file a workspace's sections hold is on this device, by the
//! file's id: what a link to a page is found with (`link.rs`). An engine's
//! task writes it down between its turns (`Engine::publish_located`), and
//! anybody reads it at once — also while that task is busy with the domain,
//! which a pass can keep it for seconds. A link that waited on the task
//! opened as if nothing had happened.
//!
//! It holds what the task's own sections held at its last turn, as it held
//! it: a file renamed since is where the task last wrote it down until its
//! next pass, in both. Whoever waits for a file to arrive is told each time
//! it changes (`changed`).

use std::collections::{BTreeMap, HashMap};
use std::path::PathBuf;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Arc;

use tokio::sync::Notify;

use super::space::{DocName, LIBRARY};

/// What one section's row was read from: while none of it changes, neither
/// does the row, and it is not read again.
#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct Stamp {
    /// The section's state as it was last written down (`Unit::persist_state`).
    pub written: u64,
    /// Where the section is in the workspace, as the disk spells it.
    pub prefix: String,
    /// For a shared document, its name here and in its list.
    pub only: Option<DocName>,
}

/// A fresh mark for a section's state written down: never one that another
/// state, of any section, has had.
pub(crate) fn next_written() -> u64 {
    static NEXT: AtomicU64 = AtomicU64::new(1);
    NEXT.fetch_add(1, Ordering::Relaxed)
}

struct Row {
    stamp: Stamp,
    /// File id → its path, workspace-relative.
    files: HashMap<String, String>,
}

/// One workspace's files on this device, by id, section by section.
pub(crate) struct Located {
    /// The workspace's folder.
    root: PathBuf,
    /// By section id, in id order — Library's, `""`, first.
    sections: BTreeMap<String, Row>,
    /// Told whenever a row changed (`notify_waiters`, by the task once its
    /// turn's rows are all written).
    changed: Arc<Notify>,
}

impl Located {
    pub(crate) fn new(root: PathBuf) -> Self {
        Located { root, sections: BTreeMap::new(), changed: Arc::new(Notify::new()) }
    }

    /// What is told when a row changes: a future made from it before a look
    /// hears every change after that look.
    pub(crate) fn changed(&self) -> Arc<Notify> {
        self.changed.clone()
    }

    /// Keep only the sections in `held`. True when one went.
    pub(crate) fn retain(&mut self, held: impl Fn(&str) -> bool) -> bool {
        let before = self.sections.len();
        self.sections.retain(|id, _| held(id));
        self.sections.len() != before
    }

    /// The section `id`'s row, unless it was read from `stamp` already: then
    /// `files` is not asked for. True when the row is new.
    pub(crate) fn put(&mut self, id: &str, stamp: Stamp, files: impl FnOnce() -> HashMap<String, String>) -> bool {
        if self.sections.get(id).is_some_and(|row| row.stamp == stamp) {
            return false;
        }
        self.sections.insert(id.to_string(), Row { stamp, files: files() });
        true
    }

    /// Where the file `file` is, workspace-relative: only one that is on
    /// disk. A file keeps its id when it moves to another section, so it is
    /// looked for in every section, the one a link names (`space`, None for
    /// Library) first. While a move is half done one id is in two sections:
    /// then the named one wins, else the lowest section id, which is the
    /// shared section's. The browser looks the same way (`pathOfFile`,
    /// src/web/workspace.ts): change both.
    pub(crate) fn find(&self, space: Option<&str>, file: &str) -> Option<String> {
        let found = |row: &Row| {
            let rel = row.files.get(file)?;
            self.root.join(rel).is_file().then(|| rel.clone())
        };
        self.sections.get(space.unwrap_or(LIBRARY)).and_then(found).or_else(|| self.sections.values().find_map(found))
    }

    /// The file at `path` (workspace-relative): the section it is in, and
    /// its id. None for one no list carries yet.
    pub(crate) fn file_at(&self, path: &str) -> Option<(String, String)> {
        self.sections.iter().find_map(|(section, row)| {
            let (file, _) = row.files.iter().find(|(_, at)| *at == path)?;
            Some((section.clone(), file.clone()))
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn stamp(written: u64) -> Stamp {
        Stamp { written, prefix: "Library".into(), only: None }
    }

    #[test]
    fn a_row_is_read_again_only_when_its_stamp_moves() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::create_dir_all(dir.path().join("Library")).unwrap();
        std::fs::write(dir.path().join("Library/a.md"), "a").unwrap();
        std::fs::write(dir.path().join("Library/b.md"), "b").unwrap();
        let mut located = Located::new(dir.path().to_path_buf());
        assert!(located.put(LIBRARY, stamp(1), || HashMap::from([("f-a".to_string(), "Library/a.md".to_string())])));
        assert_eq!(located.find(None, "f-a").as_deref(), Some("Library/a.md"));
        assert!(!located.put(LIBRARY, stamp(1), || unreachable!("the same stamp is not read again")));
        assert!(located.put(LIBRARY, stamp(2), || HashMap::from([("f-a".to_string(), "Library/b.md".to_string())])));
        assert_eq!(located.find(None, "f-a").as_deref(), Some("Library/b.md"));
        assert!(!located.retain(|_| true));
        assert!(located.retain(|_| false));
        assert_eq!(located.find(None, "f-a"), None);
    }

    #[test]
    fn only_a_file_on_disk_is_found_and_the_named_section_first() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::create_dir_all(dir.path().join("Library")).unwrap();
        std::fs::create_dir_all(dir.path().join("My files/Finance")).unwrap();
        std::fs::write(dir.path().join("Library/budget.md"), "").unwrap();
        std::fs::write(dir.path().join("My files/Finance/budget.md"), "").unwrap();
        let mut located = Located::new(dir.path().to_path_buf());
        let row = |path: &str| {
            let path = path.to_string();
            move || HashMap::from([("f-budget".to_string(), path)])
        };
        located.put(LIBRARY, stamp(1), row("Library/budget.md"));
        located.put("s-0a1b2c3d", stamp(2), row("My files/Finance/budget.md"));
        located.put("s-ffffffff", stamp(3), row("Gone/budget.md"));
        assert_eq!(located.find(Some("s-0a1b2c3d"), "f-budget").as_deref(), Some("My files/Finance/budget.md"));
        assert_eq!(located.find(None, "f-budget").as_deref(), Some("Library/budget.md"));
        assert_eq!(located.find(Some("s-ffffffff"), "f-budget").as_deref(), Some("Library/budget.md"), "not on disk there");
        assert_eq!(located.find(None, "f-other"), None);
        assert_eq!(located.file_at("My files/Finance/budget.md"), Some(("s-0a1b2c3d".to_string(), "f-budget".to_string())));
        assert_eq!(located.file_at("Library/other.md"), None);
    }
}
