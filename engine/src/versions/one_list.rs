//! A note's history as one list: what the domain keeps of it, each version
//! with who wrote it, over what this device's own snapshots say
//! (`history.rs`). Pure, and the same for a Mac and an iPhone.
//!
//! In a connected workspace the domain's word is the list. This device's
//! snapshots add what the domain has not got: everything from before it kept
//! versions, and what was written here while it could not be reached. In a
//! folder that is connected to nothing they are all there is.

use crate::cloud::kept::{Kept, NoteHistory, KeptVersion};

use super::history::{Disk, FileVersion, Walk};
use super::retain::{DAILY_WITHIN, DAY_MS, HOUR_MS, WEEKLY_WITHIN};

const MINUTE_MS: u64 = 60 * 1000;

/// How long a text stands before what is written over it is a version of its
/// own (`STOOD_MS`, cloud-worker/src/versionKeeping.ts). Change both.
const STOOD_MS: u64 = 2 * MINUTE_MS;

/// How far apart the domain keeps the versions one person wrote, by how old
/// they are (`SLOT`, cloud-worker/src/versionKeeping.ts). Change both. A
/// snapshot nearer than this to a version the domain has says nothing it
/// does not.
fn apart(age_ms: u64) -> u64 {
    if age_ms < 2 * DAY_MS {
        10 * MINUTE_MS
    } else if age_ms < DAILY_WITHIN {
        HOUR_MS
    } else if age_ms < WEEKLY_WITHIN {
        DAY_MS
    } else {
        7 * DAY_MS
    }
}

/// The list, newest first: `me` is whom this device signs its work with,
/// and `now` the time.
pub fn one_list(walk: Walk, domain: &NoteHistory, path: &str, me: Option<&str>, now: u64) -> Vec<FileVersion> {
    let Walk { device, disk, versions: own, .. } = walk;
    let mut list: Vec<FileVersion> = domain.versions.iter().map(|v| row_of(&domain.file, v, path)).collect();
    let Some(oldest) = list.last().map(|v| v.ts) else {
        list = own;
        put_now(&mut list, disk.as_ref(), path, me, &device);
        return list;
    };
    let mut more: Vec<FileVersion> = Vec::new();
    for version in own {
        // From before the domain kept any.
        if version.ts < oldest {
            more.push(version);
            continue;
        }
        // One version seen twice: the newest the snapshot can have seen. What
        // it was called here it is called still.
        let same = |v: &&mut FileVersion| same_text(&v.hash, &version.hash);
        if let Some(twin) = list.iter_mut().filter(same).find(|v| v.ts <= version.ts) {
            if twin.label.is_none() && version.label.is_some() {
                (twin.label, twin.pinned) = (version.label, true);
            }
            continue;
        }
        let near = apart(now.saturating_sub(version.ts));
        if version.pinned || list.iter().all(|v| v.ts.abs_diff(version.ts) >= near) {
            more.push(version);
        }
    }
    list.append(&mut more);
    list.sort_by(|a, b| b.ts.cmp(&a.ts).then_with(|| b.kept.is_some().cmp(&a.kept.is_some())));
    // The moment the domain began to keep a note is one row, not two. A name
    // keeps its own.
    list.dedup_by(|older, newer| newer.kept.is_some() && !older.pinned && same_text(&older.hash, &newer.hash));
    put_now(&mut list, disk.as_ref(), path, me, &device);
    list
}

/// Put what the file says now at the head of the list, and mark it: a
/// version the list has already, or what is on disk and in none yet.
fn put_now(list: &mut Vec<FileVersion>, disk: Option<&Disk>, path: &str, me: Option<&str>, device: &str) {
    let Some(disk) = disk else { return };
    let says_now = list.first().is_some_and(|newest| same_text(&newest.hash, &disk.hash));
    // An older text on disk than the domain's newest is what this device is
    // about to write over: the change is on its way down.
    let behind = list.first().is_some_and(|newest| {
        newest.kept.is_some() && newest.ts > disk.mtime && list[1..].iter().any(|v| same_text(&v.hash, &disk.hash))
    });
    if !says_now && !behind {
        // What the domain says now is written over. It is a version where
        // the domain will keep it as one: somebody else's, or one that stood
        // (`keepStatements`, cloud-worker/src/versionKeeping.ts).
        let passing = list.first().is_some_and(|newest| {
            newest.kept.is_some() && !newest.pinned && me.is_some() && newest.by.as_deref() == me
                && newest.ts.saturating_add(STOOD_MS) > disk.mtime
        });
        if passing {
            list.remove(0);
        }
        list.insert(
            0,
            FileVersion {
                ts: disk.mtime,
                hash: disk.hash.clone(),
                size: disk.size,
                by: me.map(String::from),
                device: Some(device.to_string()),
                label: None,
                pinned: false,
                restored_from: None,
                path: path.to_string(),
                source: "local".into(),
                kept: None,
                current: false,
            },
        );
    }
    list[0].current = true;
}

fn row_of(file: &str, v: &KeptVersion, path: &str) -> FileVersion {
    FileVersion {
        ts: v.at,
        hash: v.hash.clone(),
        size: v.size,
        by: Some(v.by.clone()),
        device: None,
        label: v.name.clone(),
        pinned: v.name.is_some(),
        restored_from: v.from.as_ref().map(|from| from.at),
        path: path.to_string(),
        source: "domain".into(),
        kept: Some(Kept { space: v.space.clone(), file: file.to_string(), rev: v.rev, meta: v.meta.clone(), view: v.view.clone() }),
        current: false,
    }
}

/// Whether two hashes are of one text: the domain's is the head of a
/// snapshot's.
fn same_text(a: &str, b: &str) -> bool {
    a.starts_with(b) || b.starts_with(a)
}
