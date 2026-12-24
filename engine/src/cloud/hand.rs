//! What a person did in Doklin, told apart from everything else that changes
//! a workspace's files.
//!
//! The domain calls a person's agent about notes people add, change and
//! remove, and never about what an agent did, or two agents could set each
//! other off (cloud-worker/src/webhookFiles.ts). Only this device knows: a
//! note another program wrote in the folder may well be an agent's, and it
//! reaches the domain signed by the same person. So each file a change sends
//! says that a person did it here (`ChangeRow::hand`), and one that doesn't
//! say calls nobody.
//!
//! The app's own writes are the person's, and end with `Core::touched`: that
//! leaves a mark on the path, with the time. The file there, or everything
//! in the folder there, is the person's as long as nobody wrote it since;
//! where nothing is there any more, the person removed it. Two writes of the
//! app are Doklin's own: the links it rewrites around a move
//! (`Core::rewrote`), and a comment's marker, which changes nothing the note
//! says (`said`). Either on top of something the person did, and not sent
//! yet, is still the person's.
//!
//! The marks are written down (`hand.json`, in the workspace's sync state),
//! so what was written offline is still the person's after a restart, and go
//! once a pass has sent everything they are of.

use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};

use serde::{Deserialize, Serialize};

use super::scan::{now_ms, read_json, stat_pair, write_json};
use super::unit::lock;

const FILE: &str = "hand.json";

/// What the app last did at a path (workspace-relative).
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
struct Mark {
    /// When, by the clock the files' own times go by.
    at: u64,
    /// Nothing is there any more: it was deleted, or moved away.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    gone: bool,
    /// Which mark it is, of this run: what a pass that began before it was
    /// made cannot have sent.
    #[serde(skip)]
    n: u64,
}

#[derive(Default)]
struct Marks {
    file: Option<PathBuf>,
    by_path: BTreeMap<String, Mark>,
    made: u64,
}

impl Marks {
    /// The marks on `path` and on each folder it is in.
    fn over<'a>(&'a self, path: &'a str) -> impl Iterator<Item = &'a Mark> {
        let folders = path.match_indices('/').map(|(at, _)| &path[..at]);
        folders.chain([path]).filter_map(|at| self.by_path.get(at))
    }

    /// A file at `path`, last written at `mtime`, is as the person left it.
    fn wrote(&self, path: &str, mtime: u64) -> bool {
        self.over(path).any(|m| !m.gone && mtime <= m.at)
    }

    fn put(&mut self, path: &str, at: u64, gone: bool) {
        self.made += 1;
        self.by_path.insert(path.to_string(), Mark { at, gone, n: self.made });
        self.keep();
    }

    fn keep(&self) {
        let Some(file) = &self.file else { return };
        let _ = if self.by_path.is_empty() { std::fs::remove_file(file) } else { write_json(file, &self.by_path) };
    }
}

/// A workspace's marks: the edit bus makes them, on whichever thread wrote,
/// and the engine reads them.
#[derive(Clone, Default)]
pub struct Hand(Arc<Mutex<Marks>>);

impl Hand {
    pub(crate) fn read(state_dir: &Path) -> Hand {
        let file = state_dir.join(FILE);
        let by_path = read_json(&file).unwrap_or_default();
        Hand(Arc::new(Mutex::new(Marks { file: Some(file), by_path, ..Default::default() })))
    }

    /// The app did something at `path`, which is `abs` on disk: what is
    /// there now is the person's. A folder made with nothing in it says
    /// nothing of what others put there.
    pub(crate) fn touched(&self, path: &str, abs: &Path) {
        let there = std::fs::metadata(abs);
        if there.as_ref().is_ok_and(|m| m.is_dir()) && std::fs::read_dir(abs).is_ok_and(|mut held| held.next().is_none()) {
            return;
        }
        let gone = there.is_err();
        // A file's own time may be a little ahead of this one.
        let at = if gone { now_ms() } else { now_ms().max(stat_pair(abs).1) };
        lock(&self.0).put(path, at, gone);
    }

    /// Doklin wrote the file at `path` for reasons of its own: still the
    /// person's if it was, and not sent yet.
    pub(crate) fn rewrote(&self, path: &str) {
        let mut marks = lock(&self.0);
        if marks.over(path).any(|m| !m.gone) {
            marks.put(path, now_ms(), false);
        }
    }

    /// The engine itself wrote `to`, out of what was at `from` last written
    /// at `mtime` — a merge, a rename that arrived: the person's if that was.
    pub(crate) fn follows(&self, from: &str, mtime: u64, to: &str) {
        let mut marks = lock(&self.0);
        if marks.wrote(from, mtime) {
            marks.put(to, now_ms(), false);
        }
    }

    /// The file at `path`, last written at `mtime`, is as the person left it.
    pub(crate) fn wrote(&self, path: &str, mtime: u64) -> bool {
        lock(&self.0).wrote(path, mtime)
    }

    /// The person removed what was at `path`, or moved it away.
    pub(crate) fn removed(&self, path: &str) -> bool {
        lock(&self.0).over(path).any(|m| m.gone)
    }

    /// The last mark there is: what `sent` is told by once a pass is over.
    pub(crate) fn last(&self) -> u64 {
        lock(&self.0).made
    }

    /// Everything the marks up to `last` are of has gone to the domain.
    pub(crate) fn sent(&self, last: u64) {
        let mut marks = lock(&self.0);
        let before = marks.by_path.len();
        marks.by_path.retain(|_, m| m.n > last);
        if marks.by_path.len() != before {
            marks.keep();
        }
    }
}

/// A note as it reads without its comments' markers: `{>>…<<}` gone, and
/// `{==words==}` its words. A port of `stripComments` (src/criticMarkup.ts),
/// held to it by verify-harness/comments-fixture.json: change both.
pub(crate) fn said(note: &str) -> String {
    let without = replaced(note, "{>>", "<<}", |_| "");
    replaced(&without, "{==", "==}", |words| words)
}

/// `text` with each run from `open` to the `close` after it as `with` makes
/// of what is between them.
fn replaced(text: &str, open: &str, close: &str, with: impl Fn(&str) -> &str) -> String {
    let mut out = String::with_capacity(text.len());
    let mut rest = text;
    while let Some(at) = rest.find(open) {
        let inside = &rest[at + open.len()..];
        let Some(end) = inside.find(close) else { break };
        out.push_str(&rest[..at]);
        out.push_str(with(&inside[..end]));
        rest = &inside[end + close.len()..];
    }
    out.push_str(rest);
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_note_reads_without_its_markers_as_everywhere() {
        let fixture = crate::sidecar::without_surrogates(include_str!("../../../verify-harness/comments-fixture.json"));
        let fixture: serde_json::Value = serde_json::from_str(&fixture).unwrap();
        let cases = fixture["stripComments"].as_array().unwrap();
        assert!(!cases.is_empty());
        for case in cases {
            assert_eq!(said(case["in"].as_str().unwrap()), case["out"].as_str().unwrap());
        }
    }

    #[test]
    fn a_mark_is_of_what_the_person_left_there_and_goes_once_it_is_sent() {
        let dir = tempfile::tempdir().unwrap();
        let state = tempfile::tempdir().unwrap();
        let hand = Hand::read(state.path());
        let write = |rel: &str| {
            let abs = dir.path().join(rel);
            std::fs::create_dir_all(abs.parent().unwrap()).unwrap();
            std::fs::write(&abs, rel).unwrap();
            (stat_pair(&abs).1, abs)
        };

        let (mtime, abs) = write("Library/a.md");
        assert!(!hand.wrote("Library/a.md", mtime), "nobody said anything");
        hand.touched("Library/a.md", &abs);
        assert!(hand.wrote("Library/a.md", mtime));
        assert!(!hand.wrote("Library/b.md", mtime));
        // Written again a while later, by another program.
        assert!(!hand.wrote("Library/a.md", now_ms() + 5_000));
        // What the engine makes of it is still theirs; what it makes of the other is not.
        hand.follows("Library/a.md", mtime, "Library/a2.md");
        hand.follows("Library/b.md", mtime, "Library/b2.md");
        assert!(hand.wrote("Library/a2.md", mtime) && !hand.wrote("Library/b2.md", mtime));
        // Doklin's own write says nothing by itself.
        hand.rewrote("Library/c.md");
        assert!(!hand.wrote("Library/c.md", 0));

        // A folder stands for what is in it; an empty one for nothing.
        let (mtime, abs) = write("Library/Plans/q3.md");
        hand.touched("Library/Plans", abs.parent().unwrap());
        assert!(hand.wrote("Library/Plans/q3.md", mtime) && !hand.wrote("Library/Plans 2/q3.md", mtime));
        std::fs::create_dir(dir.path().join("Library/New")).unwrap();
        hand.touched("Library/New", &dir.path().join("Library/New"));
        assert!(!hand.wrote("Library/New/x.md", 0));

        // Gone, and everything that was in it.
        std::fs::remove_dir_all(abs.parent().unwrap()).unwrap();
        hand.touched("Library/Plans", abs.parent().unwrap());
        assert!(hand.removed("Library/Plans/q3.md") && !hand.removed("Library/a.md"));
        assert!(!hand.wrote("Library/Plans/q3.md", mtime));

        // Kept across a restart, and let go once sent: all but what came after.
        let again = Hand::read(state.path());
        assert!(again.removed("Library/Plans/q3.md") && again.wrote("Library/a.md", 0));
        let last = again.last();
        let (_, late) = write("Library/late.md");
        again.touched("Library/late.md", &late);
        again.sent(last);
        assert!(!again.wrote("Library/a.md", 0) && again.wrote("Library/late.md", 0));
        again.sent(again.last());
        assert!(!state.path().join(FILE).exists());
    }
}
