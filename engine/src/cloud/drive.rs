//! The Drive's client: the store for files that are not documents, as the
//! Mac and the iPhone reach it (docs/drive-plan.md).
//!
//! Commands only, and never part of a pass: a Drive call goes to the domain
//! from the command that asked, beside the workspace's sync engine and
//! without its task, so a listing never waits on a pass and a pass never
//! waits on a 10 GB upload. What the two share is the request count and the
//! bulk lane (pace.rs): a transfer is a bulk request, and waits when bulk
//! waits.
//!
//! Nothing here is kept between two asks but bytes: a listing is read when
//! it is shown, a limit, a file's kind and a refusal's words are the
//! worker's (rule 8). A refusal the app asks its person about (`code`) is
//! handed over whole (`Told::Refused`); any other failure is a sentence.
//!
//! ```text
//! drive.rs          the shapes, the wire, every call, opening a file
//! drive_uploads.rs  uploads: the queue, parts, resume, the questions
//! drive_cache.rs    the versions this device holds
//! ```

use std::collections::{BTreeMap, HashMap};
use std::io::{Read, Seek, SeekFrom, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use serde::de::DeserializeOwned;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use tokio::sync::Notify;

use super::drive_cache::{preview_key, safe_id, Cache, CacheUsage, DRIVE_CACHE_BYTES, PREVIEW_NAME};
use super::drive_uploads::{Queue, UploadJob};
use super::pace::{DriveLimits, Pacer};
use super::remote::{failure_of, retry_after_of, transport_err, HttpRemote, RemoteError};
use super::scan::now_ms;
use super::status::{Events, EV_DRIVE_LOADING};
use super::unit::lock;
use crate::Core;

/* ---------- The shapes ---------- */

// `DriveFile`… of cloud-worker/src/wire.ts, which the app (src/drive.ts), the
// iPhone (Models/Drive.swift) and the CLI (cli/src/drive.rs) mirror too:
// change all. A `kind`, a `view` and a thumbnail's `state` are the worker's
// words, passed on as they are: no client holds the table they come from.

/// A version's thumbnail: `small` a `data:`-ready base64 WebP.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DriveThumb {
    pub state: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub small: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub w: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub h: Option<u32>,
}

/// A Drive folder. `parent` is "" at its section's top.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DriveFolder {
    pub id: String,
    pub parent: String,
    pub name: String,
    pub by: String,
    pub at: u64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub deleted_at: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub deleted_by: Option<String>,
}

/// One of a Drive file's tags, spelled as the list spells it. `known`: its
/// value is one of the tag's; `person` the member id a person tag's row holds.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct DriveTag {
    pub name: String,
    pub value: String,
    pub known: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub person: Option<String>,
}

/// A Drive file, as its current version is. `space` is "" for Library;
/// `seen` the newest version this person opened or uploaded; `tags` its
/// listed tags, in the list's order (the automatic four are its own fields).
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DriveFile {
    pub id: String,
    pub space: String,
    pub folder: String,
    pub name: String,
    pub size: u64,
    #[serde(rename = "type")]
    pub ext: String,
    pub kind: String,
    pub view: String,
    pub version: u64,
    pub sha256: String,
    pub by: String,
    pub at: u64,
    pub created_by: String,
    pub created_at: u64,
    #[serde(default)]
    pub description: String,
    #[serde(default)]
    pub tags: Vec<DriveTag>,
    pub thumb: DriveThumb,
    #[serde(default)]
    pub seen: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub threads: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub deleted_at: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub deleted_by: Option<String>,
}

/// One version of a Drive file: `version` the number people see, `id` what
/// the bucket and the cache are keyed by.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DriveVersion {
    pub id: String,
    pub version: u64,
    pub size: u64,
    pub sha256: String,
    pub by: String,
    pub at: u64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub made_from: Option<u64>,
    pub thumb: DriveThumb,
}

/// An upload under way: `received` the parts that landed.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DriveUpload {
    pub id: String,
    pub file: String,
    pub size: u64,
    pub part_bytes: u64,
    pub parts: u64,
    #[serde(default)]
    pub received: Vec<u64>,
    pub state: String,
}

/// A link for another tool. `url` is told once, by the answer that makes it.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DriveLink {
    pub id: String,
    pub kind: String,
    pub file: String,
    pub version: u64,
    pub by: String,
    pub at: u64,
    pub until: u64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub url: Option<String>,
}

/// What a restore left in Recently deleted: the deleted folder the restored
/// thing was taken with, and how many files stay in it.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct DriveRest {
    pub folder: String,
    pub files: u64,
}

/// How many folders and files a folder's delete took, or its restore
/// brought back.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct DriveCounts {
    pub folders: u64,
    pub files: u64,
}

/// One folder of the way down to something.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct DriveCrumb {
    pub id: String,
    pub name: String,
}

/// A document that links to a Drive file (phase 14).
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct DriveUse {
    pub space: String,
    pub file: String,
    pub path: String,
}

/// A commit's answer: the file as it is now and, unless nothing changed,
/// the version the upload became.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DriveCommitted {
    pub file: DriveFile,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub version: Option<DriveVersion>,
    #[serde(default)]
    pub created: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub unchanged: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub kept_both: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub restored: Option<bool>,
    #[serde(default)]
    pub used_in: Vec<DriveUse>,
}

/// `GET D/folders`.
#[derive(Debug, Serialize, Deserialize)]
pub struct DriveFolders {
    pub folders: Vec<DriveFolder>,
}

/// The folder a listing is of: its way down from the section's top.
#[derive(Debug, Serialize, Deserialize)]
pub struct DriveHere {
    pub id: String,
    pub name: String,
    #[serde(default)]
    pub trail: Vec<DriveCrumb>,
}

/// `GET D/list`: what is directly in a folder, a page of its files.
/// `shares` is what is shared from it (phase 4), as the worker says it.
#[derive(Debug, Serialize, Deserialize)]
pub struct DriveListing {
    pub folder: DriveHere,
    #[serde(default)]
    pub folders: Vec<DriveFolder>,
    #[serde(default)]
    pub files: Vec<DriveFile>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub shares: Option<Value>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub next: Option<Value>,
}

/// `GET D/deleted`: Recently deleted, and where each thing was.
#[derive(Debug, Serialize, Deserialize)]
pub struct DriveDeleted {
    #[serde(default)]
    pub folders: Vec<DriveFolder>,
    #[serde(default)]
    pub files: Vec<DriveFile>,
    #[serde(default)]
    pub trails: BTreeMap<String, Vec<DriveCrumb>>,
    /// The Drive shares deleted from the section, on the first page, as the
    /// worker says them: each restored whole (`POST spaces/<id>/restore`).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub shares: Option<Value>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub next: Option<Value>,
}

/// `GET D/files/<id>`.
#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DriveFileInfo {
    pub file: DriveFile,
    #[serde(default)]
    pub trail: Vec<DriveCrumb>,
    #[serde(default)]
    pub used_in: Vec<DriveUse>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub used_in_more: Option<bool>,
    #[serde(default)]
    pub links: Vec<DriveLink>,
}

/// `GET D/files/<id>/versions`.
#[derive(Debug, Serialize, Deserialize)]
pub struct DriveVersions {
    pub versions: Vec<DriveVersion>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub next: Option<Value>,
}

/// What a change of one folder answers.
#[derive(Debug, Serialize, Deserialize)]
pub struct DriveFolderAnswer {
    pub folder: DriveFolder,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub restored: Option<DriveCounts>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub rest: Option<DriveRest>,
}

/// `DELETE D/folders/<id>`.
#[derive(Debug, Serialize, Deserialize)]
pub struct DriveFolderDeleted {
    pub deleted: DriveCounts,
}

/// What a change of one file answers. `links` is the first round of a
/// rename's links (phase 14), as the worker says it.
#[derive(Debug, Serialize, Deserialize)]
pub struct DriveFileAnswer {
    pub file: DriveFile,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub rest: Option<DriveRest>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub links: Option<Value>,
}

/// One tag a file's `tags` sets, or removes (`value` null): a person tag's
/// person by `person`, the member id the app picked.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct DriveTagSet {
    pub name: String,
    pub value: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub person: Option<String>,
}

/// What setting a file's tags answers: the file as it is now, and whom the
/// change told, by member id.
#[derive(Debug, Serialize, Deserialize)]
pub struct DriveTagged {
    pub file: DriveFile,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub told: Option<Vec<String>>,
}

/// A file a search found: `trail` the folders down to it in its section,
/// `in_name` when its name holds the words, `line` the first line of its
/// description that does.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DriveFound {
    #[serde(flatten)]
    pub file: DriveFile,
    #[serde(default)]
    pub trail: Vec<DriveCrumb>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub in_name: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub line: Option<String>,
}

/// A page of what a search found, how many matched past it, and the filters
/// as the worker read them (the documents' `TagFilter`, passed on).
#[derive(Debug, Serialize, Deserialize)]
pub struct DriveSearchAnswer {
    pub files: Vec<DriveFound>,
    #[serde(default)]
    pub more: u64,
    #[serde(default, rename = "where")]
    pub filters: Vec<Value>,
}

/// A Drive file's *Copy link* (`cloud_drive_copy_link`): the link a note,
/// a chat or a mail takes, which opens the file in the Drive for anybody
/// who can open its section (engine/src/cloud/link.rs).
#[derive(Debug, Serialize, Deserialize)]
pub struct DriveCopyLink {
    pub url: String,
}

/// A round of the notes a rename writes the words of (`LinksAnswer`,
/// cloud-worker/src/wire.ts): how many were written, how many are `left`
/// (null: not counted), and `next`, the `after` of the round that goes on,
/// absent when none is left. Mirrored by `LinksAnswer` (src/drive.ts takes
/// it from wire.ts) and the iPhone's: change all.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct LinksAnswer {
    pub rewritten: u64,
    pub left: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub next: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub skipped: Option<u64>,
}

/// `POST D/files/<id>/links`.
#[derive(Debug, Serialize, Deserialize)]
pub struct DriveLinkAnswer {
    pub link: DriveLink,
}

/// Whom a comment's `@` name means: `name` as the `@` list folds it, `id`
/// a member's (docs/drive-plan.md, *Comments*).
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct DrivePerson {
    pub name: String,
    pub id: String,
}

/// One comment on a Drive file (`DriveComment`, cloud-worker/src/wire.ts;
/// src/drive.ts and Models/Drive.swift mirror it: change all). `people` is
/// whom its `@` names mean, absent when none.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct DriveComment {
    pub id: String,
    pub by: String,
    pub at: u64,
    pub body: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub people: Option<Vec<DrivePerson>>,
}

/// Who marked a thread done, and when.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct DriveResolved {
    pub by: String,
    pub at: u64,
}

/// A thread of comments on a Drive file, by the id of the comment that
/// began it: `version` the file's version then, its comments oldest first.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct DriveThread {
    pub id: String,
    pub version: u64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub resolved: Option<DriveResolved>,
    #[serde(default)]
    pub comments: Vec<DriveComment>,
}

/// `GET D/files/<id>/comments`: oldest thread first.
#[derive(Debug, Serialize, Deserialize)]
pub struct DriveThreads {
    pub threads: Vec<DriveThread>,
}

/// A name a comment said that mentions nobody, and why.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct DriveNotMention {
    pub name: String,
    pub why: String,
}

/// `POST D/files/<id>/comments` (`DriveCommented`): its thread, its id, the
/// version it is on, and whom it mentions and told.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DriveCommented {
    pub thread: String,
    pub comment: String,
    pub version: u64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub mentions: Option<Vec<String>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub new_mentions: Option<Vec<String>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub not_mentions: Option<Vec<DriveNotMention>>,
}

/// `POST D/comments/<thread>`: the thread as it is now.
#[derive(Debug, Serialize, Deserialize)]
pub struct DriveThreadAnswer {
    pub thread: DriveThread,
}

/// `DELETE D/comments/<thread>`: the thread removed, with its comments.
#[derive(Debug, Serialize, Deserialize)]
pub struct DriveThreadRemoved {
    pub removed: String,
}

/// One line of the storage view.
#[derive(Debug, Serialize, Deserialize)]
pub struct DriveStorageSection {
    pub space: String,
    pub kind: String,
    pub name: String,
    pub bytes: u64,
    pub files: u64,
}

#[derive(Debug, Serialize, Deserialize)]
pub struct DriveStorageStates {
    pub current: u64,
    pub older: u64,
    pub deleted: u64,
}

#[derive(Debug, Serialize, Deserialize)]
pub struct DriveStorageSum {
    pub bytes: u64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub files: Option<u64>,
}

#[derive(Debug, Serialize, Deserialize)]
pub struct DriveStoragePerson {
    pub id: String,
    pub bytes: u64,
}

/// `GET /api/drive/storage`, the superadmin's: what the Drive holds.
#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DriveStorage {
    pub used: u64,
    pub cap_bytes: u64,
    pub states: DriveStorageStates,
    pub sections: Vec<DriveStorageSection>,
    pub my_files: DriveStorageSum,
    pub hidden: DriveStorageSum,
    pub people: Vec<DriveStoragePerson>,
}

/// Whether this workspace has a Drive to show.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum DriveReady {
    /// The domain has not said yet what it runs.
    Unknown,
    /// Its worker is from before the Drive: the Drive view says to update it
    /// in place of asking a route that is not there (rule 7).
    NeedsWorker,
    Ready,
}

/// `cloud_drive_state`: whether there is a Drive, and its limits.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
pub struct DriveState {
    pub state: DriveReady,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub limits: Option<DriveLimits>,
}

/// A version of a Drive file on this device: where its cached copy is.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub struct DriveOpened {
    pub path: String,
    pub version: u64,
}

/* ---------- Answers ---------- */

/// A refusal the worker gave a `code`: a question for the person (`exists`,
/// `deleted`, `unseen`), or something their app says in its own words
/// (`too_large`, `full`, `shared`, `moved_on`). `error` is the worker's
/// sentence and `body` its whole answer (`file`, `current`…).
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Refusal {
    pub status: u16,
    pub code: String,
    pub error: String,
    pub body: Value,
}

/// The worker's one `404` for whatever is not there or cannot be opened
/// (docs/drive-plan.md): the apps tell it by its code, `gone`, and say this.
/// src/driveWords.ts `GONE` ⇄ this, change both.
const GONE: &str = "That isn't in the Drive any more: it was moved or deleted, or you can no longer open it.";

/// What a search says where the domain cannot be reached: documents are
/// searched on the device, Drive files are not. src/driveWords.ts
/// `SEARCH_OFFLINE` ⇄ this ⇄ DriveWords.swift, change all.
const SEARCH_OFFLINE: &str = "Drive files can't be searched offline.";

fn gone() -> Refusal {
    Refusal { status: 404, code: "gone".to_string(), error: GONE.to_string(), body: Value::Object(Default::default()) }
}

/// A command's answer: what was asked for, or the worker's refusal of it.
#[derive(Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Told<T> {
    Done(T),
    Refused(Refusal),
}

#[derive(Debug)]
pub enum DriveError {
    Refused(Refusal),
    /// A resumed download asked for bytes past the version's end: what this
    /// device holds of it is not its beginning.
    NoSuchRange,
    Remote(RemoteError),
}

pub type DriveResult<T> = Result<T, DriveError>;

impl DriveError {
    /// The refusal's code, when it is one.
    pub(crate) fn code(&self) -> Option<&str> {
        match self {
            DriveError::Refused(refusal) => Some(&refusal.code),
            _ => None,
        }
    }

    /// Whether the same request may be answered a moment later: the domain
    /// was not reached, or Cloudflare cut the request off.
    pub(crate) fn passing(&self) -> bool {
        matches!(self, DriveError::Remote(RemoteError::Offline(_) | RemoteError::CutOff))
    }

    /// How long the domain has this device wait before it asks again: the
    /// seconds a `429` named, or until 00:00 UTC once the account's day is
    /// used up.
    pub(crate) fn wait(&self) -> Option<Duration> {
        match self {
            DriveError::Remote(RemoteError::Slowed(seconds)) => Some(Duration::from_secs(*seconds)),
            DriveError::Remote(RemoteError::DailyLimit) => {
                Some(Duration::from_millis(super::pace::next_midnight_ms().saturating_sub(now_ms())))
            }
            _ => None,
        }
    }
}

/// An answer that is not what a Doklin worker sends.
fn not_a_worker(domain: &str) -> String {
    format!("{} answered something a Doklin worker does not send. Try again.", domain)
}

/* ---------- The wire ---------- */

/// One part of an upload: `len` bytes of the file at `path`, from `offset`.
/// `sent` hears of each run of bytes as it is handed to the connection.
pub struct Part {
    pub path: PathBuf,
    pub offset: u64,
    pub len: u64,
    pub sent: Arc<dyn Fn(u64) + Send + Sync>,
}

/// How an answer with a file's bytes began.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct Head {
    /// The first byte the answer carries: 0, or where a resumed download
    /// goes on.
    pub start: u64,
    /// The whole version's size.
    pub total: Option<u64>,
    /// `ETag`: the version's id.
    pub version_id: Option<String>,
    /// `x-doklin-sha256`.
    pub sha256: Option<String>,
}

/// Where a download's bytes go.
pub trait Sink: Send {
    /// The answer began. An error ends the download.
    fn begin(&mut self, head: &Head) -> Result<(), String>;
    fn chunk(&mut self, bytes: &[u8]) -> Result<(), String>;
}

/// The Drive's requests, behind a trait so the client runs in tests against
/// an in-memory Drive (`tests`), and in the apps against `HttpRemote`.
/// `path` is what follows `/api/`.
pub trait DriveWire: Send + Sync + 'static {
    /// A JSON route. `again` marks a change sent again (`x-doklin-again: 1`,
    /// cloud-worker/README.md, *Sent again*). An empty answer is null.
    fn ask(
        &self,
        method: &'static str,
        path: &str,
        body: Option<&Value>,
        again: bool,
    ) -> impl std::future::Future<Output = DriveResult<Value>> + Send;

    /// `PUT D/uploads/<id>/parts/<n>`: the part's bytes, streamed off the file.
    fn put_part(&self, path: &str, part: Part) -> impl std::future::Future<Output = DriveResult<Value>> + Send;

    /// A route that answers bytes, from byte `from` on, into `sink`.
    fn get(
        &self,
        path: &str,
        from: u64,
        sink: &mut dyn Sink,
    ) -> impl std::future::Future<Output = DriveResult<Head>> + Send;
}

/// How long a transfer may go without a byte before it is given up, to be
/// resumed.
const STALLED_AFTER: Duration = Duration::from_secs(60);
/// The slowest connection a part is still sent over, in bytes a second: its
/// request is given this long, and a minute.
const SLOWEST_BYTES_PER_SECOND: u64 = 20_000;
/// What a part's bytes are read off its file by.
const READ_BYTES: usize = 256 * 1024;

/// The part's bytes, read off its file as the connection takes them.
fn part_stream(part: Part) -> impl futures_util::Stream<Item = std::io::Result<Vec<u8>>> + Send + 'static {
    futures_util::stream::unfold((None::<std::fs::File>, part, 0u64), |(file, part, done)| async move {
        if done >= part.len {
            return None;
        }
        let read = (|| {
            let mut file = match file {
                Some(file) => file,
                None => {
                    let mut file = std::fs::File::open(&part.path)?;
                    file.seek(SeekFrom::Start(part.offset))?;
                    file
                }
            };
            let mut buf = vec![0u8; READ_BYTES.min((part.len - done) as usize)];
            let n = file.read(&mut buf)?;
            if n == 0 {
                return Err(std::io::Error::new(std::io::ErrorKind::UnexpectedEof, "the file is shorter than it was"));
            }
            buf.truncate(n);
            Ok((file, buf))
        })();
        match read {
            Ok((file, buf)) => {
                (part.sent)(buf.len() as u64);
                let done = done + buf.len() as u64;
                Some((Ok(buf), (Some(file), part, done)))
            }
            // The error ends the body, and the request with it.
            Err(e) => Some((Err(e), (None, Part { len: 0, ..part }, done))),
        }
    })
}

impl HttpRemote {
    /// A Drive answer: its JSON, or what the refusal is. One with a `code`
    /// is the Drive's own, handed over whole; a sentence the worker said is
    /// kept; the rest is what every route's is (`failure_of`).
    async fn drive_answer(&self, res: reqwest::Response) -> DriveResult<Value> {
        let status = res.status().as_u16();
        if (200..300).contains(&status) {
            let bytes = res.bytes().await.map_err(|e| DriveError::Remote(transport_err(e)))?;
            return Ok(serde_json::from_slice(&bytes).unwrap_or(Value::Null));
        }
        let retry_after = retry_after_of(&res);
        let body = res.text().await.unwrap_or_default();
        Err(self.drive_failure(status, retry_after, &body))
    }

    fn drive_failure(&self, status: u16, retry_after: Option<u64>, body: &str) -> DriveError {
        let v: Value = serde_json::from_str(body).unwrap_or_default();
        let said = v.get("error").and_then(|e| e.as_str()).map(String::from);
        if let (Some(code), 400..=499) = (v.get("code").and_then(|c| c.as_str()), status) {
            // `stale` and `id_taken` are the documents' codes, read as theirs.
            if !matches!(code, "stale" | "id_taken") {
                return DriveError::Refused(Refusal {
                    status,
                    code: code.to_string(),
                    error: said.unwrap_or_default(),
                    body: v,
                });
            }
        }
        let failure = match (status, said) {
            // Why this person may not, in the worker's words.
            (403 | 413, Some(sentence)) => RemoteError::Other(sentence),
            _ => failure_of(status, retry_after, body),
        };
        if matches!(failure, RemoteError::CutOff) {
            self.heard_cut_off();
        }
        DriveError::Remote(failure)
    }
}

impl DriveWire for HttpRemote {
    async fn ask(&self, method: &'static str, path: &str, body: Option<&Value>, again: bool) -> DriveResult<Value> {
        let method = reqwest::Method::from_bytes(method.as_bytes()).unwrap_or(reqwest::Method::GET);
        let mut req = self.request(method, path);
        if again {
            req = req.header("x-doklin-again", "1");
        }
        if let Some(body) = body {
            req = req.header("content-type", "application/json").body(serde_json::to_vec(body).unwrap_or_default());
        }
        let res = req.send().await.map_err(|e| DriveError::Remote(transport_err(e)))?;
        self.drive_answer(res).await
    }

    async fn put_part(&self, path: &str, part: Part) -> DriveResult<Value> {
        let len = part.len;
        let res = self
            .request(reqwest::Method::PUT, path)
            .header("content-type", "application/octet-stream")
            .header("content-length", len.to_string())
            .timeout(Duration::from_secs(60 + len / SLOWEST_BYTES_PER_SECOND))
            .body(reqwest::Body::wrap_stream(part_stream(part)))
            .send()
            .await
            .map_err(|e| DriveError::Remote(transport_err(e)))?;
        self.drive_answer(res).await
    }

    async fn get(&self, path: &str, from: u64, sink: &mut dyn Sink) -> DriveResult<Head> {
        // The whole answer has no time of its own: a stall ends it.
        let mut req = self.request(reqwest::Method::GET, path).timeout(Duration::from_secs(7 * 86_400));
        if from > 0 {
            req = req.header("range", format!("bytes={}-", from));
        }
        let mut res = req.send().await.map_err(|e| DriveError::Remote(transport_err(e)))?;
        let status = res.status().as_u16();
        if status == 416 {
            return Err(DriveError::NoSuchRange);
        }
        if !matches!(status, 200 | 206) {
            let retry_after = retry_after_of(&res);
            let body = res.text().await.unwrap_or_default();
            return Err(self.drive_failure(status, retry_after, &body));
        }
        let header = |name: &str| res.headers().get(name).and_then(|v| v.to_str().ok()).map(String::from);
        // `bytes <first>-<last>/<size>`.
        let ranged = header("content-range").and_then(|range| {
            let (span, size) = range.strip_prefix("bytes ")?.split_once('/')?;
            Some((span.split_once('-')?.0.parse::<u64>().ok()?, size.parse::<u64>().ok()))
        });
        let (start, total) = match (status, ranged) {
            (206, Some((start, total))) => (start, total),
            (206, None) => return Err(DriveError::Remote(RemoteError::Other("a range came back unnamed".into()))),
            _ => (0, header("content-length").and_then(|n| n.parse().ok())),
        };
        let head = Head {
            start,
            total,
            version_id: header("etag").map(|tag| tag.trim_start_matches("W/").trim_matches('"').to_string()),
            sha256: header("x-doklin-sha256"),
        };
        let failed = |m: String| DriveError::Remote(RemoteError::Other(m));
        sink.begin(&head).map_err(failed)?;
        loop {
            let chunk = tokio::time::timeout(STALLED_AFTER, res.chunk())
                .await
                .map_err(|_| DriveError::Remote(RemoteError::Offline("the download stalled".into())))?
                .map_err(|e| DriveError::Remote(transport_err(e)))?;
            match chunk {
                Some(bytes) => sink.chunk(&bytes).map_err(failed)?,
                None => return Ok(head),
            }
        }
    }
}

/* ---------- Paths ---------- */

/// `D`: a section's Drive routes, after `/api/`. `space` "" is Library.
pub(crate) fn d(space: &str) -> String {
    if space.is_empty() {
        "drive".to_string()
    } else {
        format!("spaces/{}/drive", seg(space))
    }
}

/// One path segment or one query value, percent-encoded.
pub(crate) fn seg(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    for b in text.bytes() {
        if b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.' | b'~') {
            out.push(b as char);
        } else {
            out.push_str(&format!("%{:02X}", b));
        }
    }
    out
}

/// `?after=`: the page before's `next`, a name or a number, as it was said.
fn cursor(next: &Option<Value>) -> Option<String> {
    match next {
        Some(Value::String(s)) => Some(s.clone()),
        Some(Value::Number(n)) => Some(n.to_string()),
        _ => None,
    }
}

fn query(pairs: &[(&str, Option<String>)]) -> String {
    let said: Vec<String> =
        pairs.iter().filter_map(|(key, value)| value.as_ref().map(|v| format!("{}={}", key, seg(v)))).collect();
    if said.is_empty() {
        String::new()
    } else {
        format!("?{}", said.join("&"))
    }
}

/* ---------- The client ---------- */

/// Why a transfer is not moving, for the app to say in its own words.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum Stall {
    /// The domain cannot be reached, or asked this device to wait.
    Offline,
    /// Bulk work waits for 00:00 UTC (pace.rs), and a transfer is bulk work.
    BulkWaits,
}

/// The pauses before a request Cloudflare cut off is sent again, as `doklin`
/// keeps them (`CUT_OFF_PAUSES`, cli/src/http.rs).
const AGAIN_PAUSES: [Duration; 3] = [Duration::from_secs(1), Duration::from_secs(2), Duration::from_secs(4)];
/// How often the bytes of one transfer are told (`EV_DRIVE_LOADING`,
/// `EV_DRIVE_UPLOADS`).
pub(crate) const TOLD_EVERY_MS: u64 = 250;

/// One workspace's Drive client.
pub(crate) struct Drive<W: DriveWire> {
    pub(super) wire: W,
    /// The workspace's root as cloud.json spells it: what events name.
    pub(super) root: String,
    domain: String,
    pacer: Arc<Mutex<Pacer>>,
    pub(super) events: Arc<dyn Events>,
    /// Called when an answer was about this device, not about its request
    /// (`RemoteError::about_this_device`): the engine asks the domain, and
    /// the workspace's status says what it heard.
    heard: Box<dyn Fn() + Send + Sync>,
    cache: Mutex<Cache>,
    /// One download of a version at a time: a second ask for it waits for
    /// the first and finds it held.
    loading: Mutex<HashMap<String, Arc<tokio::sync::Mutex<()>>>>,
    pub(super) queue: Mutex<Queue>,
    /// Rung when the queue changed, and when the client stops.
    pub(super) wake: Notify,
    pub(super) stopped: AtomicBool,
    /// When the uploads' bytes were last told.
    pub(super) told_at: AtomicU64,
}

impl<W: DriveWire> Drive<W> {
    pub(crate) fn new(
        wire: W,
        root: &str,
        domain: &str,
        // Where the uploads' list is kept, and the cache in `cache/`.
        dir: PathBuf,
        pacer: Arc<Mutex<Pacer>>,
        events: Arc<dyn Events>,
        heard: Box<dyn Fn() + Send + Sync>,
    ) -> Arc<Self> {
        let _ = std::fs::create_dir_all(&dir);
        Arc::new(Drive {
            wire,
            root: root.to_string(),
            domain: domain.to_string(),
            cache: Mutex::new(Cache::open(&dir.join("cache"), DRIVE_CACHE_BYTES)),
            queue: Mutex::new(Queue::read(&dir)),
            pacer,
            events,
            heard,
            loading: Mutex::new(HashMap::new()),
            wake: Notify::new(),
            stopped: AtomicBool::new(false),
            told_at: AtomicU64::new(0),
        })
    }

    /// The workspace left this device, or the app is closing: nothing more
    /// is sent. What was uploading goes on the next time the app runs.
    pub(crate) fn stop(&self) {
        self.stopped.store(true, Ordering::SeqCst);
        self.wake.notify_one();
    }

    pub(super) fn is_stopped(&self) -> bool {
        self.stopped.load(Ordering::SeqCst)
    }

    pub(crate) fn state(&self) -> DriveState {
        match lock(&self.pacer).limits() {
            None => DriveState { state: DriveReady::Unknown, limits: None },
            Some(limits) => match limits.drive {
                None => DriveState { state: DriveReady::NeedsWorker, limits: None },
                Some(drive) => DriveState { state: DriveReady::Ready, limits: Some(drive) },
            },
        }
    }

    /// The user-facing sentence for a failure that is no refusal.
    pub(super) fn describe(&self, e: DriveError) -> String {
        match e {
            DriveError::Refused(refusal) if !refusal.error.is_empty() => refusal.error,
            DriveError::Refused(_) => format!("{} refused that.", self.domain),
            DriveError::NoSuchRange => format!("{} no longer holds that part of the file. Try again.", self.domain),
            DriveError::Remote(RemoteError::Offline(_)) => {
                format!("Couldn't reach {}. Check the connection and try again.", self.domain)
            }
            DriveError::Remote(RemoteError::NotFound) => GONE.to_string(),
            DriveError::Remote(other) => super::flows::describe(&self.domain, other.into()),
        }
    }

    /// Ask a JSON route. Nothing is sent to a worker from before the Drive.
    /// A request Cloudflare cut off is sent again after a pause, and one
    /// that never reached the domain once more: a change then says it is
    /// sent again, and is answered as it was the first time.
    pub(super) async fn asked(&self, method: &'static str, path: &str, body: Option<&Value>) -> DriveResult<Value> {
        if self.state().state == DriveReady::NeedsWorker {
            return Err(DriveError::Remote(RemoteError::Other(
                "Update this workspace's worker to use the Drive.".to_string(),
            )));
        }
        let mut again = false;
        let mut pauses = AGAIN_PAUSES.iter();
        loop {
            let answer = self.wire.ask(method, path, body, again && method != "GET").await;
            let pause = match &answer {
                Err(DriveError::Remote(RemoteError::CutOff)) => pauses.next(),
                Err(DriveError::Remote(RemoteError::Offline(_))) if !again => pauses.next(),
                _ => None,
            };
            match pause {
                Some(pause) => {
                    again = true;
                    tokio::time::sleep(*pause).await;
                }
                None => {
                    self.hear(&answer);
                    return answer;
                }
            }
        }
    }

    /// Tell the engine of an answer that was about this device.
    pub(super) fn hear<T>(&self, answer: &DriveResult<T>) {
        // Not a device asked to slow down: asking again is what it was told
        // not to do, and the engine's own next request hears the same.
        if let Err(DriveError::Remote(e)) = answer {
            if e.about_this_device() && !matches!(e, RemoteError::Slowed(_)) {
                (self.heard)();
            }
        }
    }

    /// An answer as a command gives it: what was asked for, the refusal, or
    /// a sentence.
    fn told<T: DeserializeOwned>(&self, answer: DriveResult<Value>) -> Result<Told<T>, String> {
        match answer {
            Ok(value) => serde_json::from_value(value).map(Told::Done).map_err(|_| not_a_worker(&self.domain)),
            Err(DriveError::Refused(refusal)) => Ok(Told::Refused(refusal)),
            Err(DriveError::Remote(RemoteError::NotFound)) => Ok(Told::Refused(gone())),
            Err(other) => Err(self.describe(other)),
        }
    }

    pub(crate) async fn read<T: DeserializeOwned>(&self, path: &str) -> Result<Told<T>, String> {
        self.told(self.asked("GET", path, None).await)
    }

    pub(crate) async fn change<T: DeserializeOwned>(
        &self,
        method: &'static str,
        path: &str,
        body: Option<Value>,
    ) -> Result<Told<T>, String> {
        self.told(self.asked(method, path, body.as_ref()).await)
    }

    /// Leave for one bulk request: at once while the bulk lane has room,
    /// after a wait while it refills, and not at all while bulk waits.
    pub(super) async fn bulk_leave(&self) -> Result<(), Stall> {
        loop {
            let wait = {
                let mut pacer = lock(&self.pacer);
                if !pacer.bulk_open() {
                    return Err(Stall::BulkWaits);
                }
                if pacer.take(1) == 1 {
                    return Ok(());
                }
                pacer.wait_for(1)
            };
            tokio::time::sleep(wait.max(Duration::from_millis(50))).await;
        }
    }

    /* ---------- Opening a file ---------- */

    fn gate(&self, key: &str) -> Arc<tokio::sync::Mutex<()>> {
        let mut loading = lock(&self.loading);
        // A gate nobody holds or waits at is forgotten.
        loading.retain(|_, gate| Arc::strong_count(gate) > 1);
        loading.entry(key.to_string()).or_default().clone()
    }

    /// Version `version` of a Drive file, on this device: the cached copy,
    /// downloaded first when it is not held, whole and checked against its
    /// SHA-256. With no `version` or no `name`, the file's own are asked for
    /// first. A version that is held costs no request.
    pub(crate) async fn open(
        &self,
        space: &str,
        file: &str,
        version: Option<u64>,
        name: Option<String>,
    ) -> Result<Told<DriveOpened>, String> {
        let (n, name) = match (version, name) {
            (Some(n), Some(name)) => (n, name),
            (version, name) => {
                let info = match self.read::<DriveFileInfo>(&format!("{}/files/{}", d(space), seg(file))).await? {
                    Told::Done(info) => info,
                    Told::Refused(refusal) => return Ok(Told::Refused(refusal)),
                };
                (version.unwrap_or(info.file.version), name.unwrap_or(info.file.name))
            }
        };
        let opened = |path: PathBuf| Told::Done(DriveOpened { path: path.to_string_lossy().to_string(), version: n });
        if let Some(path) = lock(&self.cache).held(file, n, &name) {
            return Ok(opened(path));
        }
        let gate = self.gate(&format!("{}.{}", file, n));
        let _one = gate.lock().await;
        if let Some(path) = lock(&self.cache).held(file, n, &name) {
            return Ok(opened(path));
        }
        let path = format!("{}/files/{}/bytes?v={}", d(space), seg(file), n);
        let partial = lock(&self.cache).partial(file, n);
        let (head, sha256) = match self.fetch(&path, &partial, Some((file, n)), true).await {
            Ok(got) => got,
            Err(DriveError::Refused(refusal)) => return Ok(Told::Refused(refusal)),
            Err(DriveError::Remote(RemoteError::NotFound)) => return Ok(Told::Refused(gone())),
            Err(other) => return Err(self.describe(other)),
        };
        let damaged = || {
            let _ = std::fs::remove_file(&partial);
            format!("{} arrived damaged, so it was not saved. Try again.", name)
        };
        let (Some(key), Some(said)) = (head.version_id.filter(|id| safe_id(id)), head.sha256) else {
            let _ = std::fs::remove_file(&partial);
            return Err(not_a_worker(&self.domain));
        };
        if !said.eq_ignore_ascii_case(&sha256) {
            return Err(damaged());
        }
        lock(&self.cache).admit(&key, file, n, &name, &partial).map(opened)
    }

    /// A version's larger thumbnail, on this device: where it is, or none
    /// when the version has none.
    pub(crate) async fn preview(&self, space: &str, file: &str, n: u64) -> Result<Option<String>, String> {
        let held_as = format!("p-{}", file);
        let found = |path: PathBuf| Ok(Some(path.to_string_lossy().to_string()));
        if let Some(path) = lock(&self.cache).held(&held_as, n, PREVIEW_NAME) {
            return found(path);
        }
        let gate = self.gate(&format!("{}.{}", held_as, n));
        let _one = gate.lock().await;
        if let Some(path) = lock(&self.cache).held(&held_as, n, PREVIEW_NAME) {
            return found(path);
        }
        let path = format!("{}/files/{}/preview?v={}", d(space), seg(file), n);
        let partial = lock(&self.cache).partial(&held_as, n);
        match self.fetch(&path, &partial, None, false).await {
            Ok(_) => {}
            Err(DriveError::Remote(RemoteError::NotFound)) => return Ok(None),
            Err(other) => return Err(self.describe(other)),
        }
        lock(&self.cache).admit(&preview_key(file, n), &held_as, n, PREVIEW_NAME, &partial).and_then(found)
    }

    /// Bring a route's bytes into `partial`, going on from what an earlier
    /// try left there. Answers how the answer began and the SHA-256 of the
    /// whole. `telling` names the file and version whose bytes are told as
    /// they arrive; `bulk` draws on the bulk lane.
    async fn fetch(
        &self,
        path: &str,
        partial: &Path,
        telling: Option<(&str, u64)>,
        bulk: bool,
    ) -> DriveResult<(Head, String)> {
        if self.state().state == DriveReady::NeedsWorker {
            return Err(DriveError::Remote(RemoteError::Other(
                "Update this workspace's worker to use the Drive.".to_string(),
            )));
        }
        let mut pauses = AGAIN_PAUSES.iter();
        loop {
            if bulk && self.bulk_leave().await.is_err() {
                return Err(DriveError::Remote(RemoteError::Other(format!(
                    "Downloads wait until 00:00 UTC: today's requests on {} are nearly used up.",
                    self.domain
                ))));
            }
            // What is there already is hashed first: the check is of the whole.
            let resumed = {
                let partial = partial.to_path_buf();
                tokio::task::spawn_blocking(move || hash_file(&partial, &AtomicBool::new(false))).await
            };
            let (hasher, have) = match resumed {
                Ok(Ok(had)) => had,
                _ => (Sha256::new(), 0),
            };
            let mut landing = Landing {
                path: partial.to_path_buf(),
                file: None,
                hasher,
                have,
                total: None,
                tell: &|done, total| {
                    if let Some((file, version)) = telling {
                        self.events.emit_json(
                            EV_DRIVE_LOADING,
                            json!({ "root": self.root, "file": file, "version": version, "done": done, "total": total }),
                        );
                    }
                },
                told_at: 0,
            };
            let answer = self.wire.get(path, have, &mut landing).await;
            let (hasher, got, total) = (landing.hasher, landing.have, landing.total);
            match answer {
                // All of it, by its own count: a connection that ended early
                // left a beginning, which the next try goes on from.
                Ok(head) if total.is_none_or(|total| got == total) => {
                    return Ok((head, hasher.finalize().iter().map(|b| format!("{:02x}", b)).collect()));
                }
                Ok(_) | Err(DriveError::Remote(RemoteError::Offline(_) | RemoteError::CutOff)) => match pauses.next() {
                    Some(pause) => tokio::time::sleep(*pause).await,
                    None => {
                        return Err(DriveError::Remote(RemoteError::Offline("the download kept stopping".into())));
                    }
                },
                // What is held is no beginning of this version: start over.
                Err(DriveError::NoSuchRange) if have > 0 => {
                    let _ = std::fs::remove_file(partial);
                }
                Err(other) => {
                    let answer: DriveResult<()> = Err(other);
                    self.hear(&answer);
                    return answer.map(|_| (Head::default(), String::new()));
                }
            }
        }
    }

    /// Put a copy of a version where its person chose (`dest`, absolute): the
    /// cached copy, downloaded first when it is not held.
    pub(crate) async fn save(
        &self,
        space: &str,
        file: &str,
        version: Option<u64>,
        name: Option<String>,
        dest: String,
    ) -> Result<Told<DriveOpened>, String> {
        let opened = match self.open(space, file, version, name).await? {
            Told::Done(opened) => opened,
            refused => return Ok(refused),
        };
        let (from, to) = (PathBuf::from(&opened.path), PathBuf::from(&dest));
        let copied = tokio::task::spawn_blocking(move || {
            // Written over what is there: the person chose the place. The
            // copy is theirs to change, which the cached one is not.
            let _ = std::fs::remove_file(&to);
            std::fs::copy(&from, &to)?;
            let mut perms = std::fs::metadata(&to)?.permissions();
            #[allow(clippy::permissions_set_readonly_false)]
            perms.set_readonly(false);
            std::fs::set_permissions(&to, perms)
        })
        .await;
        match copied {
            Ok(Ok(())) => Ok(Told::Done(DriveOpened { path: dest, version: opened.version })),
            Ok(Err(e)) => Err(format!("That couldn't be saved to {}: {}.", dest, e)),
            Err(_) => Err(format!("That couldn't be saved to {}.", dest)),
        }
    }

    pub(crate) fn cache_usage(&self) -> CacheUsage {
        lock(&self.cache).usage()
    }

    pub(crate) fn cache_clear(&self) -> CacheUsage {
        let mut cache = lock(&self.cache);
        cache.clear();
        cache.usage()
    }
}

/// A download on its way into the cache: written and hashed as it arrives.
struct Landing<'a> {
    path: PathBuf,
    file: Option<std::fs::File>,
    hasher: Sha256,
    /// The bytes at `path`, all hashed.
    have: u64,
    total: Option<u64>,
    tell: &'a (dyn Fn(u64, Option<u64>) + Send + Sync),
    told_at: u64,
}

impl Sink for Landing<'_> {
    fn begin(&mut self, head: &Head) -> Result<(), String> {
        let opened = if head.start == 0 {
            // The whole, whatever was asked for: what was held is replaced.
            self.hasher = Sha256::new();
            self.have = 0;
            std::fs::File::create(&self.path)
        } else if head.start == self.have {
            std::fs::OpenOptions::new().append(true).open(&self.path)
        } else {
            return Err("the download went on from the wrong place".to_string());
        };
        self.file = Some(opened.map_err(|e| format!("this device couldn't write the download: {}", e))?);
        self.total = head.total;
        (self.tell)(self.have, self.total);
        Ok(())
    }

    fn chunk(&mut self, bytes: &[u8]) -> Result<(), String> {
        let Some(file) = self.file.as_mut() else { return Err("the download had not begun".to_string()) };
        file.write_all(bytes).map_err(|e| format!("this device couldn't write the download: {}", e))?;
        self.hasher.update(bytes);
        self.have += bytes.len() as u64;
        let now = now_ms();
        if now.saturating_sub(self.told_at) >= TOLD_EVERY_MS || Some(self.have) == self.total {
            self.told_at = now;
            (self.tell)(self.have, self.total);
        }
        Ok(())
    }
}

/// The SHA-256 of the file at `path` so far, and how many bytes that was.
/// Given up, with an error, once `cancelled` is set.
pub(super) fn hash_file(path: &Path, cancelled: &AtomicBool) -> std::io::Result<(Sha256, u64)> {
    let mut file = std::fs::File::open(path)?;
    let mut hasher = Sha256::new();
    let mut buf = vec![0u8; 1024 * 1024];
    let mut size = 0u64;
    loop {
        if cancelled.load(Ordering::Relaxed) {
            return Err(std::io::Error::new(std::io::ErrorKind::Interrupted, "cancelled"));
        }
        let n = file.read(&mut buf)?;
        if n == 0 {
            return Ok((hasher, size));
        }
        hasher.update(&buf[..n]);
        size += n as u64;
    }
}

pub(super) fn hex(hasher: Sha256) -> String {
    hasher.finalize().iter().map(|b| format!("{:02x}", b)).collect()
}

/* ---------- The commands ---------- */

// Each is one route of docs/drive-plan.md, *Routes for a device and a
// browser*, for the workspace at `root`. `space` is the section whose Drive
// is meant: "" Library, else a private library's, a My files' or a Drive
// share's id.

type Asked<T> = Result<Told<T>, String>;

fn drive_of(core: &Arc<Core>, root: &str) -> Result<Arc<Drive<HttpRemote>>, String> {
    super::drive_of(core, root)
}

/// Whether the workspace has a Drive to show, and its limits.
pub fn cloud_drive_state(core: &Arc<Core>, root: String) -> Result<DriveState, String> {
    Ok(drive_of(core, &root)?.state())
}

/// The Drive's places: its sections, and what others shared with this
/// person (phase 4's shapes, as the worker says them).
pub async fn cloud_drive_places(core: &Arc<Core>, root: String) -> Asked<Value> {
    drive_of(core, &root)?.read("drive/places").await
}

/// Every live folder of a section.
pub async fn cloud_drive_folders(core: &Arc<Core>, root: String, space: String) -> Asked<DriveFolders> {
    drive_of(core, &root)?.read(&format!("{}/folders", d(&space))).await
}

/// What is directly in a folder (`folder` "" the top), a page of its files.
pub async fn cloud_drive_list(
    core: &Arc<Core>,
    root: String,
    space: String,
    folder: String,
    after: Option<Value>,
) -> Asked<DriveListing> {
    let q = query(&[("folder", Some(folder)), ("after", cursor(&after))]);
    drive_of(core, &root)?.read(&format!("{}/list{}", d(&space), q)).await
}

/// Recently deleted, newest first.
pub async fn cloud_drive_deleted(
    core: &Arc<Core>,
    root: String,
    space: String,
    after: Option<Value>,
) -> Asked<DriveDeleted> {
    let q = query(&[("after", cursor(&after))]);
    drive_of(core, &root)?.read(&format!("{}/deleted{}", d(&space), q)).await
}

/// One file: where it is, what links to it, its links for other tools.
pub async fn cloud_drive_file(core: &Arc<Core>, root: String, space: String, id: String) -> Asked<DriveFileInfo> {
    drive_of(core, &root)?.read(&format!("{}/files/{}", d(&space), seg(&id))).await
}

/// A file's versions, newest first.
pub async fn cloud_drive_versions(
    core: &Arc<Core>,
    root: String,
    space: String,
    id: String,
    after: Option<Value>,
) -> Asked<DriveVersions> {
    let q = query(&[("after", cursor(&after))]);
    drive_of(core, &root)?.read(&format!("{}/files/{}/versions{}", d(&space), seg(&id), q)).await
}

/// A new folder in `parent` ("" the top).
pub async fn cloud_drive_folder_new(
    core: &Arc<Core>,
    root: String,
    space: String,
    parent: String,
    name: String,
) -> Asked<DriveFolderAnswer> {
    let body = json!({ "parent": parent, "name": name });
    drive_of(core, &root)?.change("POST", &format!("{}/folders", d(&space)), Some(body)).await
}

/// What `name` and `to` say of a rename or a move inside the section.
fn placed(name: Option<String>, to_key: &str, to: Option<String>) -> Value {
    let mut body = serde_json::Map::new();
    if let Some(name) = name {
        body.insert("name".into(), json!(name));
    }
    if let Some(to) = to {
        body.insert(to_key.into(), json!(to));
    }
    Value::Object(body)
}

/// Rename a folder, move it inside its section, or both.
pub async fn cloud_drive_folder_change(
    core: &Arc<Core>,
    root: String,
    space: String,
    id: String,
    name: Option<String>,
    parent: Option<String>,
) -> Asked<DriveFolderAnswer> {
    let body = placed(name, "parent", parent);
    drive_of(core, &root)?.change("PATCH", &format!("{}/folders/{}", d(&space), seg(&id)), Some(body)).await
}

/// Delete a folder and everything in it, to Recently deleted.
pub async fn cloud_drive_folder_delete(
    core: &Arc<Core>,
    root: String,
    space: String,
    id: String,
) -> Asked<DriveFolderDeleted> {
    drive_of(core, &root)?.change("DELETE", &format!("{}/folders/{}", d(&space), seg(&id)), None).await
}

/// Bring a deleted folder back, with what its delete took.
pub async fn cloud_drive_folder_restore(
    core: &Arc<Core>,
    root: String,
    space: String,
    id: String,
) -> Asked<DriveFolderAnswer> {
    drive_of(core, &root)?.change("POST", &format!("{}/folders/{}/restore", d(&space), seg(&id)), None).await
}

/// Move a folder to another section (`to_space` "" is Library).
pub async fn cloud_drive_folder_move(
    core: &Arc<Core>,
    root: String,
    space: String,
    id: String,
    to_space: String,
    to_folder: String,
) -> Asked<DriveFolderAnswer> {
    let body = json!({ "to": { "space": to_space, "folder": to_folder } });
    drive_of(core, &root)?.change("POST", &format!("{}/folders/{}/move", d(&space), seg(&id)), Some(body)).await
}

/// Rename a file, move it inside its section, write its description (""
/// clears it), or any of them at once. A description is no edit: the file's
/// version and who edited it stay.
pub async fn cloud_drive_file_change(
    core: &Arc<Core>,
    root: String,
    space: String,
    id: String,
    name: Option<String>,
    folder: Option<String>,
    description: Option<String>,
) -> Asked<DriveFileAnswer> {
    let mut body = placed(name, "folder", folder);
    if let Some(description) = description {
        body["description"] = json!(description);
    }
    drive_of(core, &root)?.change("PATCH", &format!("{}/files/{}", d(&space), seg(&id)), Some(body)).await
}

/// Set a file's tags, or remove them (`value` null), in one change, held to
/// the workspace's list as a note's are. `today` is the day where this
/// device is, `2026-12-20`: what a date tag's words are read on.
pub async fn cloud_drive_tags(
    core: &Arc<Core>,
    root: String,
    space: String,
    id: String,
    set: Vec<DriveTagSet>,
    today: Option<String>,
) -> Asked<DriveTagged> {
    let (path, body) = tags_ask(&space, &id, &set, today);
    drive_of(core, &root)?.change("POST", &path, Some(body)).await
}

/// The route and the body of a change of a file's tags.
pub(crate) fn tags_ask(space: &str, id: &str, set: &[DriveTagSet], today: Option<String>) -> (String, Value) {
    let mut body = json!({ "set": set });
    if let Some(today) = today {
        body["today"] = json!(today);
    }
    (format!("{}/files/{}/tags", d(space), seg(id)), body)
}

/// Search the Drive: the files whose name or description holds `q`, that
/// hold every filter of `where` (the documents' grammar, `status:Final`,
/// `due:<=friday`, a name alone), of `kind` (a word of the worker's) and of
/// `type` (an extension) — in every section this person opens, or with
/// `within` (`<space>` or `<space>:<folder>`, "" Library and a section's
/// top) in that folder and everything beneath it. `after` is how many files
/// the pages before carried; `today` and `zone` say the day and the time
/// zone here. Where the domain cannot be reached it says so in a sentence.
#[allow(clippy::too_many_arguments)]
pub async fn cloud_drive_search(
    core: &Arc<Core>,
    root: String,
    q: Option<String>,
    r#where: Option<Vec<String>>,
    kind: Option<String>,
    r#type: Option<String>,
    within: Option<String>,
    sort: Option<String>,
    limit: Option<u64>,
    after: Option<Value>,
    today: Option<String>,
    zone: Option<String>,
) -> Asked<DriveSearchAnswer> {
    let path = search_ask(q, r#where.unwrap_or_default(), kind, r#type, within, sort, limit, cursor(&after), today, zone);
    let drive = drive_of(core, &root)?;
    match drive.asked("GET", &path, None).await {
        Err(DriveError::Remote(RemoteError::Offline(_))) => Err(SEARCH_OFFLINE.to_string()),
        answer => drive.told(answer),
    }
}

/// The route of a search: what was left out is not said.
#[allow(clippy::too_many_arguments)]
pub(crate) fn search_ask(
    q: Option<String>,
    filters: Vec<String>,
    kind: Option<String>,
    ext: Option<String>,
    within: Option<String>,
    sort: Option<String>,
    limit: Option<u64>,
    after: Option<String>,
    today: Option<String>,
    zone: Option<String>,
) -> String {
    let said = |text: Option<String>| text.filter(|t| !t.trim().is_empty());
    let mut pairs: Vec<(&str, Option<String>)> = vec![("q", said(q))];
    pairs.extend(filters.into_iter().map(|filter| ("where", Some(filter))));
    pairs.extend([
        ("kind", said(kind)),
        ("type", said(ext)),
        // "" is Library's top: said even when empty.
        ("in", within),
        ("sort", said(sort)),
        ("limit", limit.map(|n| n.to_string())),
        ("after", after),
        ("today", said(today)),
        ("zone", said(zone)),
    ]);
    format!("drive/search{}", query(&pairs))
}

/// A tag of the list was renamed (`from` → `to`), or one of its values
/// (`value` → `to_value`, with `to` the tag's name as it is): the Drive
/// files' rows follow, in every section. The app's rename calls it between
/// rewriting the notes and changing the list.
pub async fn cloud_drive_rename_tag(
    core: &Arc<Core>,
    root: String,
    from: String,
    to: String,
    value: Option<String>,
    to_value: Option<String>,
) -> Asked<()> {
    let body = rename_tag_ask(&from, &to, value, to_value);
    drive_of(core, &root)?.change("POST", "drive/tags/rename", Some(body)).await
}

/// The body of a tag's rename.
pub(crate) fn rename_tag_ask(from: &str, to: &str, value: Option<String>, to_value: Option<String>) -> Value {
    let mut body = json!({ "name": from, "to": to });
    if let (Some(value), Some(to_value)) = (value, to_value) {
        body["value"] = json!(value);
        body["toValue"] = json!(to_value);
    }
    body
}

/// Delete a file, to Recently deleted.
pub async fn cloud_drive_file_delete(core: &Arc<Core>, root: String, space: String, id: String) -> Asked<DriveFileAnswer> {
    drive_of(core, &root)?.change("DELETE", &format!("{}/files/{}", d(&space), seg(&id)), None).await
}

/// Bring a deleted file back.
pub async fn cloud_drive_file_restore(
    core: &Arc<Core>,
    root: String,
    space: String,
    id: String,
) -> Asked<DriveFileAnswer> {
    drive_of(core, &root)?.change("POST", &format!("{}/files/{}/restore", d(&space), seg(&id)), None).await
}

/// Move a file to another section (`to_space` "" is Library).
pub async fn cloud_drive_file_move(
    core: &Arc<Core>,
    root: String,
    space: String,
    id: String,
    to_space: String,
    to_folder: String,
) -> Asked<DriveFileAnswer> {
    let body = json!({ "to": { "space": to_space, "folder": to_folder } });
    drive_of(core, &root)?.change("POST", &format!("{}/files/{}/move", d(&space), seg(&id)), Some(body)).await
}

/// *Make current*: an older version's bytes as the newest version. `if_rev`
/// is the current number the history showed.
pub async fn cloud_drive_make_current(
    core: &Arc<Core>,
    root: String,
    space: String,
    id: String,
    version: u64,
    if_rev: u64,
) -> Asked<DriveFileAnswer> {
    let body = json!({ "version": version, "ifRev": if_rev });
    drive_of(core, &root)?.change("POST", &format!("{}/files/{}/current", d(&space), seg(&id)), Some(body)).await
}

/// This person opened that version: the file's dot goes.
pub async fn cloud_drive_seen(core: &Arc<Core>, root: String, space: String, file: String, version: u64) -> Asked<()> {
    let body = json!({ "file": file, "version": version });
    drive_of(core, &root)?.change("POST", &format!("{}/seen", d(&space)), Some(body)).await
}

/// A link for another tool (`kind` "download"), or for a player (`"view"`).
pub async fn cloud_drive_link_new(
    core: &Arc<Core>,
    root: String,
    space: String,
    id: String,
    kind: String,
    version: Option<u64>,
    hours: Option<u64>,
) -> Asked<DriveLinkAnswer> {
    let mut body = json!({ "kind": kind });
    if let Some(version) = version {
        body["version"] = json!(version);
    }
    if let Some(hours) = hours {
        body["hours"] = json!(hours);
    }
    drive_of(core, &root)?.change("POST", &format!("{}/files/{}/links", d(&space), seg(&id)), Some(body)).await
}

/// A Drive file's *Copy link*: `https://doklin.cc/open#d=…&w=…&s=…&f=d-…`,
/// with `&v=<n>` when `version` pins one. Made from what this device knows
/// of the workspace, asking nobody: the link is an address, never access.
pub fn cloud_drive_copy_link(
    core: &Arc<Core>,
    root: String,
    space: String,
    id: String,
    version: Option<u64>,
) -> Result<Told<DriveCopyLink>, String> {
    if !super::link::is_drive_file(&id) {
        return Err("that isn't a file in the Drive".into());
    }
    if version == Some(0) {
        return Err("a file's versions are numbered from 1".into());
    }
    let (domain, ws_id) = super::link_ids(core, &root)?;
    let space = (!space.is_empty()).then_some(space);
    let url = super::link::PageLink { domain, ws_id, space, file: id, version }.url();
    Ok(Told::Done(DriveCopyLink { url }))
}

/// The next round of a rename's links: the notes whose named links showed
/// the file's old name (`from`) are written with its new one (`to`), from
/// where the round before stopped (`after`, its `next`). The worker writes
/// them; this asks it to go on.
pub async fn cloud_drive_links_words(
    core: &Arc<Core>,
    root: String,
    space: String,
    file: String,
    from: String,
    to: String,
    after: Option<String>,
) -> Asked<LinksAnswer> {
    let (path, body) = links_words_ask(&space, &file, &from, &to, after);
    drive_of(core, &root)?.change("POST", &path, Some(body)).await
}

/// The route and the body of a round of a rename's links.
pub(crate) fn links_words_ask(space: &str, file: &str, from: &str, to: &str, after: Option<String>) -> (String, Value) {
    let mut body = json!({ "file": file, "from": from, "to": to });
    if let Some(after) = after {
        body["after"] = json!(after);
    }
    (format!("{}/links/words", d(space)), body)
}

/// Revoke a link for another tool.
pub async fn cloud_drive_link_revoke(core: &Arc<Core>, root: String, space: String, id: String) -> Asked<()> {
    drive_of(core, &root)?.change("DELETE", &format!("{}/links/{}", d(&space), seg(&id)), None).await
}

/// A file's comment threads, oldest first.
pub async fn cloud_drive_comments(core: &Arc<Core>, root: String, space: String, file: String) -> Asked<DriveThreads> {
    drive_of(core, &root)?.read(&format!("{}/files/{}/comments", d(&space), seg(&file))).await
}

/// Write a comment on a file: a new thread, or a reply to `thread`.
/// `people` is whom the app's `@` list picked, `[{name, id}]`.
pub async fn cloud_drive_comment(
    core: &Arc<Core>,
    root: String,
    space: String,
    file: String,
    body: String,
    thread: Option<String>,
    people: Option<Vec<DrivePerson>>,
) -> Asked<DriveCommented> {
    let (path, body) = comment_ask(&space, &file, &body, thread, people);
    drive_of(core, &root)?.change("POST", &path, Some(body)).await
}

/// The route and the body of a comment.
pub(crate) fn comment_ask(
    space: &str,
    file: &str,
    body: &str,
    thread: Option<String>,
    people: Option<Vec<DrivePerson>>,
) -> (String, Value) {
    let mut ask = json!({ "body": body });
    if let Some(thread) = thread.filter(|t| !t.is_empty()) {
        ask["thread"] = json!(thread);
    }
    if let Some(people) = people.filter(|p| !p.is_empty()) {
        ask["people"] = json!(people);
    }
    (format!("{}/files/{}/comments", d(space), seg(file)), ask)
}

/// Mark a thread resolved, or open again. Answers the thread as it is now.
pub async fn cloud_drive_resolve(
    core: &Arc<Core>,
    root: String,
    space: String,
    thread: String,
    resolved: bool,
) -> Asked<DriveThreadAnswer> {
    let body = json!({ "resolved": resolved });
    drive_of(core, &root)?.change("POST", &format!("{}/comments/{}", d(&space), seg(&thread)), Some(body)).await
}

/// Remove a thread and every comment of it.
pub async fn cloud_drive_remove_thread(
    core: &Arc<Core>,
    root: String,
    space: String,
    thread: String,
) -> Asked<DriveThreadRemoved> {
    drive_of(core, &root)?.change("DELETE", &format!("{}/comments/{}", d(&space), seg(&thread)), None).await
}

/// The storage view: the superadmin's.
pub async fn cloud_drive_storage(core: &Arc<Core>, root: String) -> Asked<DriveStorage> {
    drive_of(core, &root)?.read("drive/storage").await
}

/// Set the Drive's limits, either or both, in bytes: the superadmin's.
/// Answers them as they are now.
pub async fn cloud_drive_set_limits(
    core: &Arc<Core>,
    root: String,
    max_file_bytes: Option<u64>,
    cap_bytes: Option<u64>,
) -> Asked<DriveLimits> {
    let mut body = json!({});
    if let Some(bytes) = max_file_bytes {
        body["maxFileBytes"] = json!(bytes);
    }
    if let Some(bytes) = cap_bytes {
        body["capBytes"] = json!(bytes);
    }
    let drive = drive_of(core, &root)?;
    Ok(match drive.change::<Value>("PUT", "settings/drive", Some(body)).await? {
        Told::Done(answer) => Told::Done(
            serde_json::from_value(answer["limits"]["drive"].clone()).map_err(|_| not_a_worker(&drive.domain))?,
        ),
        Told::Refused(refusal) => Told::Refused(refusal),
    })
}

/// Share a Drive folder or one Drive file of the section `parent` with
/// `members` (member ids). Answers the share as the worker says it (phase 4).
pub async fn cloud_drive_share(
    core: &Arc<Core>,
    root: String,
    parent: String,
    folder: Option<String>,
    file: Option<String>,
    members: Vec<String>,
) -> Asked<Value> {
    let item = match (folder, file) {
        (Some(folder), None) => json!({ "folder": folder }),
        (None, Some(file)) => json!({ "file": file }),
        _ => return Err("A share is of one folder or of one file.".to_string()),
    };
    let drive = drive_of(core, &root)?;
    // The id is this device's to mint, as a document share's is: one that is
    // somebody else's is minted again.
    for _ in 0..4 {
        let body = json!({
            "id": super::engine::share_id(), "kind": "drive", "parent": parent, "item": item, "members": members,
        });
        match drive.asked("POST", "spaces", Some(&body)).await {
            Err(DriveError::Remote(RemoteError::IdTaken)) => continue,
            answer => return drive.told(answer),
        }
    }
    Err(drive.describe(DriveError::Remote(RemoteError::IdTaken)))
}

/// Share a Drive share with one more person, or stop: this person included,
/// which is leaving it.
pub async fn cloud_drive_share_member(
    core: &Arc<Core>,
    root: String,
    id: String,
    member_id: String,
    add: bool,
) -> Asked<Value> {
    let path = format!("spaces/{}/members/{}", seg(&id), seg(&member_id));
    drive_of(core, &root)?.change(if add { "PUT" } else { "DELETE" }, &path, None).await
}

/// Rename a Drive share, for everyone it is shared with: anyone who can
/// open it may.
pub async fn cloud_drive_share_rename(core: &Arc<Core>, root: String, id: String, name: String) -> Asked<Value> {
    drive_of(core, &root)?.change("PATCH", &format!("spaces/{}", seg(&id)), Some(json!({ "name": name }))).await
}

/// Put a Drive share in another folder of the section it sits in (`folder`
/// "" the top), or with `parent` in a folder of another place it may sit
/// in: its section's people's to do.
pub async fn cloud_drive_share_place(
    core: &Arc<Core>,
    root: String,
    id: String,
    folder: String,
    parent: Option<String>,
) -> Asked<Value> {
    let mut body = json!({ "folder": folder });
    if let Some(parent) = parent {
        body["parent"] = json!(parent);
    }
    drive_of(core, &root)?.change("PATCH", &format!("spaces/{}", seg(&id)), Some(body)).await
}

/// Delete a Drive share for everyone: kept thirty days, to restore.
pub async fn cloud_drive_share_delete(core: &Arc<Core>, root: String, id: String) -> Asked<Value> {
    drive_of(core, &root)?.change("DELETE", &format!("spaces/{}", seg(&id)), None).await
}

/// Bring a deleted Drive share back.
pub async fn cloud_drive_share_restore(core: &Arc<Core>, root: String, id: String) -> Asked<Value> {
    drive_of(core, &root)?.change("POST", &format!("spaces/{}/restore", seg(&id)), None).await
}

/// Upload the file at `path` (absolute, on this device): a new version of
/// the Drive file `file`, or a file called `name` (the file's own name when
/// none is said) in `folder` ("" the top). `if_rev`, `keep_both` and
/// `restore` are the answers its person already gave (*Replacing a file*).
/// It joins the uploads' list and goes when its turn comes; what happens to
/// it is told in `cloud-drive-uploads` and `cloud-drive-uploaded`. `reserve`
/// (a file put into a note) starts it with the domain first, so the answer
/// says the id the new file will have (`reserved`), or the refusal.
#[allow(clippy::too_many_arguments)]
pub async fn cloud_drive_upload(
    core: &Arc<Core>,
    root: String,
    space: String,
    path: String,
    file: Option<String>,
    folder: Option<String>,
    name: Option<String>,
    if_rev: Option<u64>,
    keep_both: Option<bool>,
    restore: Option<bool>,
    reserve: Option<bool>,
) -> Asked<UploadJob> {
    let drive = drive_of(core, &root)?;
    let (keep_both, restore, reserve) = (keep_both.unwrap_or(false), restore.unwrap_or(false), reserve.unwrap_or(false));
    drive.add(space, path, file, folder, name, if_rev, keep_both, restore, reserve).await
}

/// Keep `bytes` as a file called `name` for an upload (a file pasted into a
/// note): its path, which `cloud_drive_upload` takes. It is removed when its
/// upload leaves the list.
pub fn cloud_drive_hold(core: &Arc<Core>, root: String, name: String, bytes: &[u8]) -> Result<String, String> {
    drive_of(core, &root)?.hold(&name, bytes)
}

/// The uploads on this device: under way, waiting, paused, asking, failed.
pub fn cloud_drive_uploads(core: &Arc<Core>, root: String) -> Result<Vec<UploadJob>, String> {
    Ok(drive_of(core, &root)?.jobs())
}

/// Pause an upload, or let it go on: it picks up where it stopped.
pub fn cloud_drive_upload_pause(core: &Arc<Core>, root: String, id: String, paused: bool) -> Result<(), String> {
    drive_of(core, &root)?.pause(&id, paused)
}

/// Cancel an upload: it leaves the list, and the domain drops its parts.
pub async fn cloud_drive_upload_cancel(core: &Arc<Core>, root: String, id: String) -> Result<(), String> {
    drive_of(core, &root)?.cancel(&id).await
}

/// Answer the question an upload stopped at, and send it on: `file` is
/// *Replace* (the file to add a version to), `if_rev` *Make yours the
/// newest*, `keep_both` and `restore` their own. With no answer it is tried
/// again as it is, which is what a failed upload's *Try again* asks.
pub fn cloud_drive_upload_answer(
    core: &Arc<Core>,
    root: String,
    id: String,
    file: Option<String>,
    if_rev: Option<u64>,
    keep_both: Option<bool>,
    restore: Option<bool>,
) -> Result<(), String> {
    drive_of(core, &root)?.answer(&id, file, if_rev, keep_both.unwrap_or(false), restore.unwrap_or(false))
}

/// A version of a file on this device, to show or to hand to another app:
/// its cached copy, downloaded first (`cloud-drive-loading`) when it is not
/// held. `version` and `name` are the listing's; without them the file's
/// current ones are asked for.
pub async fn cloud_drive_open(
    core: &Arc<Core>,
    root: String,
    space: String,
    id: String,
    version: Option<u64>,
    name: Option<String>,
) -> Asked<DriveOpened> {
    drive_of(core, &root)?.open(&space, &id, version, name).await
}

/// A version's larger thumbnail on this device: its path, or none.
pub async fn cloud_drive_preview(
    core: &Arc<Core>,
    root: String,
    space: String,
    id: String,
    version: u64,
) -> Result<Option<String>, String> {
    drive_of(core, &root)?.preview(&space, &id, version).await
}

/// *Download*: a copy of a version at `dest` (absolute), which is its
/// person's to change.
pub async fn cloud_drive_save(
    core: &Arc<Core>,
    root: String,
    space: String,
    id: String,
    version: Option<u64>,
    name: Option<String>,
    dest: String,
) -> Asked<DriveOpened> {
    drive_of(core, &root)?.save(&space, &id, version, name, dest).await
}

/// The most one `cloud_drive_read` hands over: what a PDF reader asks a
/// range of at a time, with room.
const READ_MOST: u64 = 16 * 1024 * 1024;

/// Bytes `start` to `end` (exclusive, at most `READ_MOST`) of a version,
/// from its cached copy, downloaded first when it is not held: what the
/// Mac's PDF reader reads a file by.
#[allow(clippy::too_many_arguments)]
pub async fn cloud_drive_read(
    core: &Arc<Core>,
    root: String,
    space: String,
    id: String,
    version: u64,
    name: String,
    start: u64,
    end: u64,
) -> Asked<Vec<u8>> {
    let opened = match drive_of(core, &root)?.open(&space, &id, Some(version), Some(name)).await? {
        Told::Done(opened) => opened,
        Told::Refused(refusal) => return Ok(Told::Refused(refusal)),
    };
    let end = end.min(start.saturating_add(READ_MOST));
    let read = tokio::task::spawn_blocking(move || -> std::io::Result<Vec<u8>> {
        let mut file = std::fs::File::open(&opened.path)?;
        let size = file.metadata()?.len();
        let (start, end) = (start.min(size), end.min(size));
        file.seek(SeekFrom::Start(start))?;
        let mut buf = vec![0u8; (end.saturating_sub(start)) as usize];
        file.read_exact(&mut buf)?;
        Ok(buf)
    })
    .await
    .map_err(|e| e.to_string())?;
    read.map(Told::Done).map_err(|e| format!("This device couldn't read the file: {}.", e))
}

/// What the Drive's cache holds on this device, and the most it holds.
pub fn cloud_drive_cache(core: &Arc<Core>, root: String) -> Result<CacheUsage, String> {
    Ok(drive_of(core, &root)?.cache_usage())
}

/// Empty the Drive's cache on this device.
pub fn cloud_drive_cache_clear(core: &Arc<Core>, root: String) -> Result<CacheUsage, String> {
    Ok(drive_of(core, &root)?.cache_clear())
}

#[cfg(test)]
#[path = "drive_tests.rs"]
pub(super) mod tests;
