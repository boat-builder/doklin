//! The domain's half of a note's history, asked beside the engine's task: the
//! versions the domain keeps of it, each with who wrote it
//! (cloud-worker/src/noteVersions.ts), and the snapshots other devices
//! mirrored into the bucket (versions.rs), which reach back to before the
//! domain kept any. The task can be in a pass for seconds, and somebody who
//! opens a note's history is looking for something they lost: nothing here
//! waits for it (as `notices.rs`). Which file is at a path is `located.rs`'s
//! to say. The one list a surface shows is made of these and this device's
//! own snapshots in `versions/one_list.rs`.

use std::collections::HashMap;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use serde::{Deserialize, Serialize};
use tokio::sync::mpsc;

use super::engine::EngineCmd;
use super::located::Located;
use super::remote::{Remote, RemoteError, RemoteResult};
use super::space::LIBRARY;
use super::unit::lock;
use super::versions::{self as mirror, VersionsEntry, VersionsIndex};
use crate::versions::history::{text_of, Then};
use crate::versions::store::{Snapshot, Store};

/// How long a history waits for the domain before it shows what this device
/// has: somebody is looking at the list.
const ANSWER_WITHIN: Duration = Duration::from_secs(10);

/// One version of a note as the domain keeps it (`NoteVersion`,
/// cloud-worker/src/wire.ts). Change both.
#[derive(Clone, Debug, Default, PartialEq, Deserialize)]
pub struct KeptVersion {
    /// The section it was kept in, `""` Library: a note that moved has
    /// versions in more than one.
    pub space: String,
    /// The note's revision then: with its section, the version's name.
    pub rev: u64,
    /// The short hash the file list goes by: the first 16 digits of a
    /// snapshot's.
    pub hash: String,
    pub size: u64,
    /// When it was written, and who wrote it: a person's or an agent's id.
    pub at: u64,
    pub by: String,
    /// It is what the note says now.
    #[serde(default)]
    pub now: bool,
    /// The note's sidecar and its view then: the stored copy of each,
    /// `<file>/<hash>`.
    #[serde(default)]
    pub meta: Option<String>,
    #[serde(default)]
    pub view: Option<String>,
    /// What somebody called it.
    #[serde(default)]
    pub name: Option<String>,
    /// The version it was restored from.
    #[serde(default)]
    pub from: Option<KeptFrom>,
}

#[derive(Clone, Debug, PartialEq, Deserialize)]
pub struct KeptFrom {
    pub at: u64,
}

/// A note's versions on the domain, newest first: what it says now at their
/// head (`NoteHistory`, cloud-worker/src/wire.ts).
#[derive(Clone, Debug, Default, Deserialize)]
pub struct NoteHistory {
    /// The note's file id, which it keeps wherever it moves.
    pub file: String,
    pub versions: Vec<KeptVersion>,
}

/// Where the domain keeps one version: what a row of the list carries, and a
/// surface hands back as it came. In src/versions.ts and the iPhone's
/// Payloads.swift too: change all three.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Kept {
    pub space: String,
    pub file: String,
    pub rev: u64,
    pub meta: Option<String>,
    pub view: Option<String>,
}

/// A workspace's desk for its notes' histories.
pub(crate) struct Desk<R: Remote> {
    remote: Arc<R>,
    located: Arc<Mutex<Located>>,
    domain: String,
    /// What the bucket last said it holds of each section's snapshots: a
    /// domain that can't be reached does not empty a list that was full a
    /// minute ago.
    mirrored: Mutex<HashMap<String, VersionsIndex>>,
    /// The task, for what only it can do. None for an engine a test drives by
    /// hand.
    task: Option<mpsc::UnboundedSender<EngineCmd>>,
}

impl<R: Remote> Desk<R> {
    pub(crate) fn new(
        remote: Arc<R>,
        located: Arc<Mutex<Located>>,
        domain: String,
        task: Option<mpsc::UnboundedSender<EngineCmd>>,
    ) -> Self {
        Desk { remote, located, domain, mirrored: Mutex::default(), task }
    }

    /// The versions the domain keeps of the note at `path`
    /// (workspace-relative). None kept — a file no list has yet, one that is
    /// no note, a domain from before it kept any — is an empty history; only
    /// a domain that did not answer is an error.
    pub(crate) async fn of(&self, path: &str) -> RemoteResult<NoteHistory> {
        let Some((space, file)) = lock(&self.located).file_at(path) else { return Ok(NoteHistory::default()) };
        let asked = tokio::time::timeout(ANSWER_WITHIN, self.remote.note_history(&space, &file)).await;
        match asked.unwrap_or_else(|_| Err(RemoteError::Offline("it took too long to answer".into()))) {
            Ok(history) => Ok(history),
            Err(RemoteError::NotFound) => Ok(NoteHistory::default()),
            Err(e) => {
                self.heard(&e);
                Err(e)
            }
        }
    }

    /// What a version said, with the sidecar and the view its note had then,
    /// each read from the section it was kept in.
    pub(crate) async fn then(&self, at: &Kept, hash: &str, ts: u64) -> Result<Then, String> {
        let text = text_of(self.copy(at, &at.file, hash).await?)?;
        let sidecar = self.beside(at, at.meta.as_deref()).await?;
        let view = self.beside(at, at.view.as_deref()).await?;
        Ok(Then { ts, text, sidecar, view })
    }

    pub(crate) async fn text(&self, at: &Kept, hash: &str) -> Result<String, String> {
        text_of(self.copy(at, &at.file, hash).await?)
    }

    /// Call a version something, for everybody who opens the note's history,
    /// or nothing again. One with a name is never thinned out.
    pub(crate) async fn name(&self, at: &Kept, name: Option<&str>) -> Result<(), String> {
        self.remote.name_version(&at.space, &at.file, at.rev, name).await.map_err(|e| self.failed(e))
    }

    async fn beside(&self, at: &Kept, copy: Option<&str>) -> Result<Option<String>, String> {
        let Some((file, hash)) = copy.and_then(|copy| copy.split_once('/')) else { return Ok(None) };
        text_of(self.copy(at, file, hash).await?).map(Some)
    }

    async fn copy(&self, at: &Kept, file: &str, hash: &str) -> Result<Vec<u8>, String> {
        self.section(&at.space).get_blob(file, hash).await.map_err(|e| self.failed(e))
    }

    /* ----- what other devices mirrored ----- */

    /// The snapshots the bucket holds of `section`'s files: as it says now,
    /// or as it last said where it can't be asked.
    pub(crate) async fn mirrored(&self, section: &str) -> Vec<VersionsEntry> {
        if let Ok(Some((index, _))) = self.section(section).get_versions_index().await {
            lock(&self.mirrored).insert(section.to_string(), index);
        }
        lock(&self.mirrored).get(section).map(|index| index.snapshots.clone()).unwrap_or_default()
    }

    /// One of them, kept in `store`'s cache once read.
    pub(crate) async fn snapshot(&self, section: &str, store: &Store, id: &str) -> Option<Snapshot> {
        mirror::snapshot(self.section(section).as_ref(), store, id).await
    }

    /// What one of their files said.
    pub(crate) async fn blob(&self, section: &str, hash: &str) -> RemoteResult<Vec<u8>> {
        mirror::blob(self.section(section).as_ref(), hash).await
    }

    /// The domain's routes for one section.
    fn section(&self, id: &str) -> Arc<R> {
        if id == LIBRARY { self.remote.clone() } else { Arc::new(self.remote.space(id)) }
    }

    fn failed(&self, e: RemoteError) -> String {
        self.heard(&e);
        match e {
            RemoteError::NotFound => "That version isn't kept any more.".to_string(),
            other => super::flows::describe(&self.domain, other.into()),
        }
    }

    /// What an answer said of this device itself is the task's to act on.
    fn heard(&self, e: &RemoteError) {
        if let Some(task) = self.task.as_ref().filter(|_| e.about_this_device()) {
            let _ = task.send(EngineCmd::Heard(e.clone()));
        }
    }
}
