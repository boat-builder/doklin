//! Moves: which file or folder went where, and when, in the snapshots'
//! terms.
//!
//! A snapshot is keyed by path, so on its own a rename reads as one file
//! deleted and another made. *Recently deleted* would list the old name, and
//! a note renamed and then deleted before the next capture would come back
//! under its old name, in its old folder. So the store keeps a log of moves
//! beside its snapshots: each says the newest snapshot when it was made
//! (`after`) — that one and every older one hold what moved under its old
//! name, every newer one under its new. *Recently deleted* reads a
//! snapshot's paths through the moves made after it (`now_of`), and a file's
//! own history is read back through them (`was_at`).
//!
//! Three things write it, all through the versioner: the app, for each
//! rename or move it makes (`Core::moved`, on the Mac and the iPhone); the
//! sync engine, for each one it applies from another device, the browser or
//! an agent (`EngineConfig::moved`); and the capture itself, for one nobody
//! told it of — the Finder, a shell — by Git's rule: one file gone and one
//! new with the same bytes. The log is the index's (`Index::moves`), not the
//! snapshots': the ladder thins snapshots, and a move between two that it
//! keeps must not be lost with the ones between them.

use std::collections::{BTreeMap, BTreeSet};

use serde::{Deserialize, Serialize};

use super::store::FileEntry;
use super::workspace::DELETED_WINDOW_MS;

/// One rename or move, file or folder.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Move {
    /// The `ts` of the newest snapshot when it was made: it and every older
    /// snapshot hold what moved at `from`.
    pub after: u64,
    /// Store-relative, a file or a folder.
    pub from: String,
    /// Where it went. None: out of this folder's history — to another
    /// section, which keeps one of its own, or out of this person's reach.
    /// Either way it was not deleted from here.
    pub to: Option<String>,
}

/// Where the file a snapshot taken at `ts` held at `path` is now: through
/// every move made after that snapshot, in the order they were made. None
/// when it left this folder.
pub fn now_of(moves: &[Move], ts: u64, path: &str) -> Option<String> {
    let mut path = path.to_string();
    for m in moves.iter().filter(|m| m.after >= ts) {
        let Some(rest) = under(&path, &m.from) else { continue };
        let to = m.to.as_ref()?;
        path = format!("{to}{rest}");
    }
    Some(path)
}

/// The same the other way: where the file at `path` in a snapshot taken at
/// `newer` was in the one taken at `ts` — back through every move made
/// between the two, the last one first. None when it was nowhere: what was
/// at `path` then is what moved away from it, and this is a file made since.
pub fn was_at(moves: &[Move], ts: u64, newer: u64, path: &str) -> Option<String> {
    let mut path = path.to_string();
    for m in moves.iter().rev().filter(|m| m.after >= ts && m.after < newer) {
        if let Some(rest) = m.to.as_deref().and_then(|to| under(&path, to)) {
            path = format!("{}{rest}", m.from);
        } else if under(&path, &m.from).is_some() {
            return None;
        }
    }
    Some(path)
}

/// Every other name one of `moves` says the file at `path` had or got, the
/// last move first.
pub fn names_of(moves: &[Move], path: &str) -> Vec<String> {
    let before = |m: &Move| m.to.as_deref().and_then(|to| under(path, to)).map(|rest| format!("{}{rest}", m.from));
    let after = |m: &Move| under(path, &m.from).zip(m.to.as_deref()).map(|(rest, to)| format!("{to}{rest}"));
    moves.iter().rev().flat_map(|m| [before(m), after(m)]).flatten().collect()
}

/// What is left of `path` past `at` when it is `at` or inside it: "" or
/// "/rest".
fn under<'a>(path: &'a str, at: &str) -> Option<&'a str> {
    let rest = path.strip_prefix(at)?;
    (rest.is_empty() || rest.starts_with('/')).then_some(rest)
}

/// The moves nobody told of between the last capture (`last`, taken at
/// `after`) and this one (`now`), by Git's rule: a file gone, where the moves
/// told since leave it, and exactly one new file with the same bytes, and no
/// other file gone with them. Two candidates either way is a copy, or a
/// coincidence, and nothing is guessed.
pub fn by_content(
    moves: &[Move],
    after: u64,
    last: &BTreeMap<String, FileEntry>,
    now: &BTreeMap<String, FileEntry>,
) -> Vec<Move> {
    let mut known: BTreeSet<String> = BTreeSet::new();
    let mut gone: BTreeMap<&str, Vec<String>> = BTreeMap::new();
    for (path, entry) in last {
        let Some(at) = now_of(moves, after, path) else { continue };
        if now.contains_key(&at) {
            known.insert(at);
        } else {
            gone.entry(entry.h.as_str()).or_default().push(at);
        }
    }
    let mut new: BTreeMap<&str, Vec<&String>> = BTreeMap::new();
    for (path, entry) in now {
        if !known.contains(path) {
            new.entry(entry.h.as_str()).or_default().push(path);
        }
    }
    gone.into_iter()
        .filter_map(|(hash, from)| match (from.as_slice(), new.get(hash).map(Vec::as_slice)) {
            ([from], Some([to])) => Some(Move { after, from: from.clone(), to: Some((*to).clone()) }),
            _ => None,
        })
        .collect()
}

/// Forget the moves no walk needs: *Recently deleted* reads back
/// `DELETED_WINDOW_MS` from the newest snapshot, and a move made before the
/// oldest snapshot it reads relates none of them.
pub fn keep_recent(moves: &mut Vec<Move>, newest: u64) {
    moves.retain(|m| m.after.saturating_add(DELETED_WINDOW_MS) >= newest);
}

#[cfg(test)]
mod tests {
    use super::*;

    fn at(after: u64, from: &str, to: Option<&str>) -> Move {
        Move { after, from: from.into(), to: to.map(String::from) }
    }

    fn files(list: &[(&str, &str)]) -> BTreeMap<String, FileEntry> {
        list.iter().map(|(p, h)| (p.to_string(), FileEntry { h: h.to_string(), s: 1, m: 1 })).collect()
    }

    #[test]
    fn a_path_is_read_through_the_moves_made_after_its_snapshot() {
        let moves = [at(10, "plan.md", Some("roadmap.md")), at(20, "Work", Some("Archive/Work")), at(30, "roadmap.md", Some("Work/roadmap.md"))];
        assert_eq!(now_of(&moves, 10, "plan.md").as_deref(), Some("Work/roadmap.md"), "every move after it, in order");
        assert_eq!(now_of(&moves, 20, "plan.md").as_deref(), Some("plan.md"), "a newer snapshot is after the rename");
        assert_eq!(now_of(&moves, 20, "Work/a.md").as_deref(), Some("Archive/Work/a.md"), "a folder takes what is in it");
        assert_eq!(now_of(&moves, 20, "Workshop.md").as_deref(), Some("Workshop.md"), "and nothing that only starts like it");
        assert_eq!(now_of(&moves, 31, "roadmap.md").as_deref(), Some("roadmap.md"));
        assert_eq!(now_of(&[at(5, "Docs", None)], 5, "Docs/q1.md"), None, "left for another section");
    }

    #[test]
    fn a_path_is_read_back_to_where_it_was() {
        let moves = [at(10, "plan.md", Some("roadmap.md")), at(20, "Work", Some("Archive/Work")), at(30, "roadmap.md", Some("Work/roadmap.md"))];
        assert_eq!(was_at(&moves, 10, u64::MAX, "Work/roadmap.md").as_deref(), Some("plan.md"), "every move since, the last first");
        assert_eq!(was_at(&moves, 20, u64::MAX, "Work/roadmap.md").as_deref(), Some("roadmap.md"));
        assert_eq!(was_at(&moves, 10, 30, "roadmap.md").as_deref(), Some("plan.md"), "a step back reads only the moves in it");
        assert_eq!(was_at(&moves, 20, 30, "Archive/Work/a.md").as_deref(), Some("Work/a.md"), "a folder brings what is in it back");
        assert_eq!(was_at(&moves, 10, u64::MAX, "plan.md"), None, "a file made where another moved away from");
        assert_eq!(names_of(&moves, "roadmap.md"), ["Work/roadmap.md", "plan.md"]);
    }

    #[test]
    fn a_move_nobody_told_of_is_found_by_its_bytes() {
        let last = files(&[("a.md", "h1"), ("b.md", "h2"), ("c.md", "h3"), ("d.md", "h3")]);
        let now = files(&[("x/a.md", "h1"), ("b2.md", "h2"), ("b3.md", "h2"), ("e.md", "h3")]);
        assert_eq!(
            by_content(&[], 7, &last, &now),
            [at(7, "a.md", Some("x/a.md"))],
            "a copy (two new) and two gone with the same bytes are not guessed at"
        );
        // A move the app told of is not found again, and a rename after it is
        // read from where the first left it.
        let told = [at(7, "a.md", Some("y.md"))];
        let now = files(&[("y.md", "h1"), ("b.md", "h2"), ("c.md", "h3"), ("d.md", "h3")]);
        assert!(by_content(&told, 7, &last, &now).is_empty());
        let now = files(&[("z.md", "h1"), ("b.md", "h2"), ("c.md", "h3"), ("d.md", "h3")]);
        assert_eq!(by_content(&told, 7, &last, &now), [at(7, "y.md", Some("z.md"))]);
    }

    #[test]
    fn only_the_moves_the_window_reads_are_kept() {
        let mut moves = vec![at(1_000, "a.md", Some("b.md")), at(2_000 + DELETED_WINDOW_MS, "c.md", Some("d.md"))];
        keep_recent(&mut moves, 1_000 + DELETED_WINDOW_MS);
        assert_eq!(moves.len(), 2, "a move at the window's edge still relates the oldest snapshot read");
        keep_recent(&mut moves, 1_001 + DELETED_WINDOW_MS);
        assert_eq!(moves, [at(2_000 + DELETED_WINDOW_MS, "c.md", Some("d.md"))]);
    }
}
