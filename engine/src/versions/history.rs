//! Derivations over the retained snapshots: every version of one file, the
//! text of one, and what its note had beside it then. Nothing here writes —
//! the store is read-only from this module, and only `retain.rs` ever
//! deletes.
//!
//! A snapshot is a whole workspace keyed by path, so a file's history is a
//! walk back through the retained set: follow the path, through the moves
//! the store was told of (`moves.rs`) and a rename nobody told it of, and
//! emit one row per distinct content. The contract this answers with is
//! mirrored in src/versions.ts and
//! ios/DoklinKit/Sources/DoklinKit/Engine/Payloads.swift — change all three.
//!
//! The retained set is this Mac's snapshots *and* the ones other devices
//! mirrored into the bucket, in one ts-ordered walk — a rename another Mac
//! made is followed exactly like one made here. What the domain itself keeps
//! of a note, with who wrote each version, is put over the walk by
//! `one_list.rs`.

use std::path::Path;
use std::sync::Arc;

use serde::{Deserialize, Serialize};

use crate::cloud::kept::Kept;
use crate::cloud::versions::VersionsEntry;

use super::moves::{self, Move};
use super::store::{hash_full, FileEntry, Snapshot, SnapshotRow, Store};

/// How many decoded snapshots the versioner keeps. Decoding one is gzip
/// plus serde over a whole workspace map, and the rail asks for a file at a
/// time, so the same handful is read over and over.
pub const SNAPSHOT_CACHE: usize = 32;

/// One version of one file, as the list shows it.
#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FileVersion {
    /// When it was written: of a snapshot's, when it was first seen.
    pub ts: u64,
    /// The content's hash: a snapshot's whole sha256, or the first 16 digits
    /// of it where only the domain keeps the version.
    pub hash: String,
    pub size: u64,
    /// Who wrote it, where the domain says: a person's or an agent's id. A
    /// snapshot only says which device it was on.
    pub by: Option<String>,
    /// The device whose snapshot it is. None for one the domain keeps.
    pub device: Option<String>,
    /// What somebody called it.
    pub label: Option<String>,
    /// It is never thinned out: somebody named it.
    pub pinned: bool,
    /// The time of the version it was restored from.
    pub restored_from: Option<u64>,
    /// The path as of that version — not the one asked for, when the file
    /// has been renamed since.
    pub path: String,
    /// Where it is: `local` (a snapshot in this device's store), `cloud` (one
    /// another device mirrored) or `domain` (`kept`).
    pub source: String,
    /// Where the domain keeps it. To be handed back as it is.
    pub kept: Option<Kept>,
    /// It is the file as it is now: the first of the list, and no other.
    pub current: bool,
}

/// What `versions_history` answers: the one list.
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FileHistory {
    /// The store's display root — what the other version commands are keyed
    /// by, so the caller never has to work out which folder a document
    /// belongs to.
    pub root: String,
    /// Newest first.
    pub versions: Vec<FileVersion>,
    /// The domain did not answer: versions other people and other devices
    /// made may be missing.
    pub partial: bool,
}

/// A version as a surface names it back: the row it was shown, or what a
/// restore answered to undo it with.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VersionAt {
    pub ts: u64,
    pub hash: String,
    /// The path as of that version.
    pub path: String,
    #[serde(default)]
    pub kept: Option<Kept>,
}

/// What a version was, read: what a restore puts back.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct Then {
    pub ts: u64,
    pub text: String,
    /// The note's sidecar then — its comments' words, its links' records —
    /// and its view, where it had them.
    pub sidecar: Option<String>,
    pub view: Option<String>,
}

/// The file as it is on disk.
#[derive(Clone, Debug, PartialEq)]
pub struct Disk {
    pub hash: String,
    pub size: u64,
    pub mtime: u64,
}

impl Disk {
    /// None when it is gone, unreadable, or larger than the sync will carry.
    pub fn read(path: &Path) -> Option<Disk> {
        let bytes = crate::cloud::scan::read_file_checked(path)?;
        let (_, mtime) = crate::cloud::scan::stat_pair(path);
        Some(Disk { hash: hash_full(&bytes), size: bytes.len() as u64, mtime })
    }
}

/// What the snapshots say of one file, and what is on disk.
#[derive(Clone, Debug)]
pub struct Walk {
    /// The store's display root.
    pub root: String,
    /// What the store calls this device.
    pub device: String,
    pub disk: Option<Disk>,
    /// Newest first.
    pub versions: Vec<FileVersion>,
}

/// Read `walk` on into what the same document was before it was shared:
/// `earlier` is its versions in the section it was shared from, newest
/// first. The moment of sharing is one row, not two.
pub fn carry_on(walk: &mut Walk, earlier: Walk) {
    for version in earlier.versions {
        if walk.versions.last().is_some_and(|newer| newer.hash == version.hash) {
            continue;
        }
        walk.versions.push(version);
    }
}

/* ---------- The retained set ---------- */

/// One snapshot the walk may look inside: this Mac's, or one another device
/// mirrored. Everything the rail shows about *when* and *why* comes from
/// here; what the file held comes from the snapshot itself.
#[derive(Clone, Debug)]
pub struct Retained {
    pub ts: u64,
    pub reason: String,
    pub label: Option<String>,
    pub pinned: bool,
    pub restored_from: Option<u64>,
    /// The cloud object id, empty for a snapshot only this Mac has.
    pub id: String,
    /// `local` or `cloud` — which store the bytes come out of.
    pub source: &'static str,
}

impl Retained {
    pub fn local(row: &SnapshotRow) -> Retained {
        Retained {
            ts: row.ts,
            reason: row.reason.as_str().to_string(),
            label: row.label.clone(),
            pinned: row.pinned,
            restored_from: row.restored_from,
            id: String::new(),
            source: "local",
        }
    }

    pub fn cloud(entry: &VersionsEntry) -> Retained {
        Retained {
            ts: entry.ts,
            reason: entry.reason.clone(),
            label: entry.label.clone(),
            pinned: entry.pinned,
            restored_from: entry.restored_from,
            id: entry.id.clone(),
            source: "cloud",
        }
    }

    fn key(&self) -> String {
        if self.id.is_empty() {
            format!("local:{}", self.ts)
        } else {
            self.id.clone()
        }
    }
}

/// This Mac's retained snapshots and the mirrored ones, oldest first — the
/// order the walk reverses. A mirrored snapshot this Mac took itself (same
/// moment, same content) is dropped: it is the same snapshot, seen twice.
pub fn retained_set(index: &super::store::Index, cloud: &[VersionsEntry]) -> Vec<Retained> {
    let mut out: Vec<Retained> = index.snapshots.iter().map(Retained::local).collect();
    out.extend(
        cloud
            .iter()
            .filter(|e| !index.snapshots.iter().any(|r| r.ts == e.ts && r.digest == e.digest))
            .map(Retained::cloud),
    );
    // Where two devices captured in the same millisecond, the local one goes
    // last so the walk (which runs backwards) reaches it first: reading a
    // snapshot off this disk never costs a download.
    out.sort_by(|a, b| a.ts.cmp(&b.ts).then_with(|| a.source.cmp(b.source)));
    out
}

/* ---------- The snapshot cache ---------- */

/// The last few decoded snapshots, most recently used first.
#[derive(Default)]
pub struct SnapshotCache {
    entries: Vec<(String, Arc<Snapshot>)>,
}

impl SnapshotCache {
    /// The snapshot behind one retained row. A mirrored one comes out of
    /// `cloud-cache/`; None there means it hasn't been downloaded yet, and
    /// the walk simply steps over it.
    pub fn get(&mut self, store: &Store, at: &Retained) -> Option<Arc<Snapshot>> {
        let key = at.key();
        if let Some(pos) = self.entries.iter().position(|(k, _)| *k == key) {
            let hit = self.entries.remove(pos);
            let snap = hit.1.clone();
            self.entries.insert(0, hit);
            return Some(snap);
        }
        let snap = Arc::new(if at.id.is_empty() {
            store.read_snapshot(at.ts)?
        } else {
            store.read_cloud_snapshot(&at.id)?
        });
        self.entries.insert(0, (key, snap.clone()));
        self.entries.truncate(SNAPSHOT_CACHE);
        Some(snap)
    }

    /// Forget a snapshot the sweep may have removed. Cheap enough to call
    /// for the whole store after a sweep.
    pub fn clear(&mut self) {
        self.entries.clear();
    }
}

/* ---------- The walk ---------- */

/// Every distinct version of the file at `rel`, newest first, following it
/// backwards through the retained snapshots under each name it had: the
/// moves the store was told of first (`moves`, its log), which say where a
/// file was whatever was written in it since, and for the rest what Git
/// would guess.
pub fn file_versions(
    store: &Store,
    moves: &[Move],
    retained: &[Retained],
    cache: &mut SnapshotCache,
    rel: &str,
) -> Vec<FileVersion> {
    let mut trail: Vec<FileVersion> = Vec::new();
    let mut path = rel.to_string();
    // The newest snapshot that held the tracked path — what the rename rule
    // compares against, and never a snapshot the file was simply missing
    // from — and, where that snapshot was a restore, the moment its content
    // came from.
    let mut newer: Option<Arc<Snapshot>> = None;
    let mut newer_restored: Option<u64> = None;
    // The moment the walk has read the moves back to.
    let mut read_to = u64::MAX;

    for row in retained.iter().rev() {
        let Some(was) = moves::was_at(moves, row.ts, read_to, &path) else { break };
        (path, read_to) = (was, row.ts);
        let Some(snap) = cache.get(store, row) else { continue };
        let entry: FileEntry = match snap.files.get(&path) {
            Some(entry) => entry.clone(),
            None => {
                let gone_since = |other: &str| newer.as_deref().is_none_or(|newer| !newer.files.contains_key(other));
                let renamed = newer.as_deref().and_then(|newer| renamed_from(&snap, newer, &path));
                // Two devices' snapshots and this device's log are on clocks
                // of their own: a move may be told of on the other side of a
                // snapshot it is beside.
                let told = || {
                    moves::names_of(moves, &path)
                        .into_iter()
                        .find_map(|other| Some((other.clone(), snap.files.get(&other).filter(|_| gone_since(&other))?.clone())))
                };
                match renamed.or_else(told) {
                    Some((old, entry)) => {
                        path = old;
                        entry
                    }
                    // The path is missing from the newest snapshots: the file
                    // was made (or restored) after the last capture, and its
                    // history starts further back rather than not at all.
                    None if newer.is_none() => continue,
                    // A restore brought the file back from further down this
                    // same history (*Recently deleted*): step over
                    // the moments it was missing from instead of starting
                    // the story where it reappeared.
                    None if newer_restored.is_some_and(|from| row.ts >= from) => continue,
                    // Nothing older carries this content under any name:
                    // the file was created in the snapshot after this one.
                    None => break,
                }
            }
        };
        trail.push(FileVersion {
            ts: row.ts,
            hash: entry.h.clone(),
            size: entry.s,
            by: None,
            device: Some(snap.by.clone()),
            label: row.label.clone(),
            pinned: row.pinned,
            restored_from: row.restored_from,
            path: path.clone(),
            source: row.source.to_string(),
            kept: None,
            current: false,
        });
        newer = Some(snap);
        newer_restored = row.restored_from;
    }
    collapse(trail)
}

/// One row per run of equal content, timestamped where that content first
/// appeared — a file untouched for a week reads as "last changed a week
/// ago", not as a version at every snapshot since. A named version is never
/// collapsed away: the user marked that moment, and *Name this version* on
/// a document nothing changed in has to leave a row behind.
fn collapse(trail: Vec<FileVersion>) -> Vec<FileVersion> {
    let mut out: Vec<FileVersion> = Vec::new();
    for version in trail {
        match out.last_mut() {
            Some(newer) if newer.hash == version.hash && !newer.pinned && !version.pinned => {
                *newer = version;
            }
            _ => out.push(version),
        }
    }
    out
}

/// Git's rename rule, walked backwards. The tracked path is missing from
/// `older`, and `newer` held it with some hash; if exactly one path in
/// `older` carries that same content and is gone from `newer`, the file was
/// renamed and the walk continues under the old name. Two candidates mean a
/// copy, not a rename, and the walk stops rather than guess.
fn renamed_from(older: &Snapshot, newer: &Snapshot, path: &str) -> Option<(String, FileEntry)> {
    let hash = &newer.files.get(path)?.h;
    let mut found: Option<(String, FileEntry)> = None;
    for (candidate, entry) in &older.files {
        if &entry.h != hash || newer.files.contains_key(candidate) {
            continue;
        }
        if found.is_some() {
            return None;
        }
        found = Some((candidate.clone(), entry.clone()));
    }
    found
}

/* ---------- Reading ---------- */

/// One version's text. A blob that isn't UTF-8 is an error rather than
/// mojibake — the editor has nothing to show for it.
pub fn read_version(store: &Store, hash: &str) -> Result<String, String> {
    let bytes = store
        .read_blob(hash)
        .ok_or_else(|| "That version's content is no longer in this folder's history.".to_string())?;
    text_of(bytes)
}

/// What a version in `store` was: its text, and the sidecar and the view its
/// note had in the same snapshot.
pub fn then_of(store: &Store, at: &VersionAt) -> Result<Then, String> {
    let text = read_version(store, &at.hash)?;
    let snap = store.read_snapshot(at.ts);
    let beside = |name: Option<String>| {
        let entry = name.and_then(|name| snap.as_ref().and_then(|snap| snap.files.get(&name)))?;
        read_version(store, &entry.h).ok()
    };
    let (sidecar, view) = snap.as_ref().map(|snap| companions(snap, at)).unwrap_or_default();
    Ok(Then { ts: at.ts, text, sidecar: beside(sidecar), view: beside(view) })
}

/// Where in `snap` the sidecar and the view of the note `at` names are, when
/// the snapshot holds the note as it says: a document has a sidecar, a note
/// of markdown a view too.
pub fn companions(snap: &Snapshot, at: &VersionAt) -> (Option<String>, Option<String>) {
    if snap.files.get(&at.path).is_none_or(|entry| entry.h != at.hash) {
        return (None, None);
    }
    let held = |name: String| snap.files.contains_key(&name).then_some(name);
    (
        crate::is_document(&at.path).then(|| crate::sidecar::sidecar_of(&at.path)).and_then(held),
        crate::links::rule::is_markdown(&at.path).then(|| crate::view::view_of(&at.path)).and_then(held),
    )
}

/// Bytes as text, or a sentence — the editor has nothing to show for a blob
/// that isn't UTF-8, and mojibake is worse than an honest no.
pub fn text_of(bytes: Vec<u8>) -> Result<String, String> {
    String::from_utf8(bytes).map_err(|_| "That version isn't text, so there is nothing to show.".to_string())
}
