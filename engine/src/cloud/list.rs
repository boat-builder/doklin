//! A section's file list, read and written (manifest.rs holds the
//! vocabulary): the rows changed since the number this device read the list
//! at, a page at a time, and a change of the rows it writes, each over the
//! row it read. The worker's side is cloud-worker/src/syncFiles.ts, the
//! browser's src/web/workspace.ts: change all three.

use super::manifest::{ByHand, Manifest};
use super::remote::{Remote, RemoteError, RemoteResult};

/// The list as it is now, read over `held` — the list as this device read
/// it at `seq` — with its number; None when nothing changed since. With no
/// number, or one the domain no longer reads changes from, the list whole:
/// a file `held` names and it does not is one removed.
pub async fn read<R: Remote>(remote: &R, held: &Manifest, seq: Option<u64>) -> RemoteResult<Option<(Manifest, u64)>> {
    let since = seq.unwrap_or(0);
    let mut list: Option<Manifest> = None;
    let mut whole = false;
    let mut rows = 0usize;
    let mut after: Option<String> = None;
    loop {
        let page = remote.list_page(since, after.as_deref()).await?;
        // The first page that says so starts the list over, from nothing.
        if page.whole && !whole {
            whole = true;
            list = Some(Manifest::default());
        }
        let m = list.get_or_insert_with(|| held.clone());
        rows += page.files.len();
        for row in page.files {
            let (id, entry) = row.entry();
            m.set(id, entry);
        }
        if let Some(next) = page.next {
            after = Some(next);
            continue;
        }
        let Some(now) = page.seq else {
            return Err(RemoteError::Other("the file list ended without its number".into()));
        };
        let parts = page.pages.is_some() || page.mounts.is_some() || page.tags.is_some();
        if !whole && rows == 0 && !parts && seq == Some(now) {
            return Ok(None);
        }
        if let Some(name) = page.name {
            m.name = name.unwrap_or_default();
        }
        if let Some(pages) = page.pages {
            m.public = pages;
        }
        if let Some(mounts) = page.mounts {
            m.mounts = mounts;
        }
        if let Some(tags) = page.tags {
            m.tags = tags.unwrap_or_default();
        }
        return Ok(list.map(|m| (m, now)));
    }
}

/// Make the list `next`, over `base` as this device read it at `seen`: the
/// number this device holds `next` at once it is stored — the change's own
/// when it came straight after `seen`, else `seen` still, because another
/// change came between whose rows are not read yet — with each file's
/// making as the domain answers it. `by` is what of it a person did. A
/// change of nothing sends nothing.
pub async fn write<R: Remote>(remote: &R, base: &Manifest, seen: u64, next: &mut Manifest, by: &ByHand) -> RemoteResult<u64> {
    let change = base.change_to(seen, next, by);
    if change.is_empty() {
        return Ok(seen);
    }
    let stored = remote.post_change(&change).await?;
    next.take_making(&stored.making);
    Ok(if stored.seq == seen + 1 { stored.seq } else { seen })
}
