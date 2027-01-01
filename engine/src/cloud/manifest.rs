//! A section's file list as the engine holds it — every file, every one
//! gone, its pages, where its shares sit, the workspace's tags — and the
//! wire it travels on: the rows the worker keeps in its database, read a
//! page at a time and changed a few rows at a time (`super::list`; the
//! worker's side is cloud-worker/src/syncFiles.ts). The caps and grammars
//! below mirror cloud-worker/src/layout.ts so the engine never sends a row
//! the worker would refuse. Semantics — which revision wins, merges, what a
//! gone file means — live in unit.rs; this file is the vocabulary plus the
//! pure helpers that keep a list valid.

use std::collections::{BTreeMap, HashMap};
use std::path::Path;

use serde::{Deserialize, Serialize};

use super::tags::TagDef;

/* ---------- Caps and grammars (cloud-worker/src/layout.ts) ---------- */

/// Names — a device, a workspace, a `by` attribution — in UTF-16 units, the
/// unit the worker's `.length` counts in.
pub const MAX_NAME_LEN: usize = 80;
pub const MAX_TITLE_LEN: usize = 300;
pub const MAX_DESC_LEN: usize = 600;
pub const MAX_PATH_LEN: usize = 1024;
/// Segments in a workspace-relative path.
pub const MAX_PATH_DEPTH: usize = 12;

/// Slugs the worker's own routes speak for — never a public page's. `app` is
/// the browser version's: every address under it is that app's. Mirrored by
/// the worker (`RESERVED_SLUGS`, cloud-worker/src/layout.ts), the app
/// (src/cloud.ts) and the iPhone (Publishing.swift): change all four.
pub const RESERVED_SLUGS: &[&str] = &[
    "api",
    "__web",
    "raw",
    "og.png",
    "robots.txt",
    "favicon.ico",
    "apple-touch-icon.png",
    "join",
    "app",
];

/// The unambiguous alphabet a random slug is drawn from: no `0`/`o`,
/// `1`/`l`/`i` look-alikes, so a slug read off a screen types back right.
const SLUG_ALPHABET: &[u8] = b"abcdefghjkmnpqrstuvwxyz23456789";
pub const RANDOM_SLUG_LEN: usize = 8;
const MAX_SLUG_LEN: usize = 64;

/* ---------- The list ---------- */

/// One section's file list, whole: what a device holds of it, at the number
/// it read it at (`WorkspaceState::seq`), and what it makes the next one of.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
pub struct Manifest {
    /// What the list was made with: Library's is the workspace's name, a
    /// shared document's its document's.
    #[serde(default)]
    pub name: String,
    #[serde(default)]
    pub files: BTreeMap<String, ManifestFile>,
    /// Files removed, by id, for thirty days: what tells a device that had
    /// one that it went, and where, when it moved to another section.
    #[serde(default)]
    pub tombstones: BTreeMap<String, Tombstone>,
    /// The public map, keyed by slug — the only truth about what is public.
    #[serde(default)]
    pub public: BTreeMap<String, PublicEntry>,
    /// The workspace's tags, in order (`super::tags`). Only Library's list
    /// holds any.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub tags: Vec<TagDef>,
    /// Where the shares in this section sit, keyed by the share's id. Who
    /// can open a share is never read from here: this only says where. A
    /// share with no entry sits at the section's top; an entry for a share
    /// that is not this section's is read by nobody.
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub mounts: BTreeMap<String, Mount>,
}

/// Where one share sits in the section it is in (`Mount`,
/// cloud-worker/src/manifest.ts).
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Mount {
    /// The folder of this section its item is in; `""` the section's top.
    /// The item's name is the share's own.
    #[serde(default)]
    pub dir: String,
    pub rev: u64,
    pub by: String,
    /// Where the item was in this section before it was shared — a folder's
    /// path, a document's without its extension: its history carries on
    /// from there.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub was: Option<String>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct ManifestFile {
    pub path: String,
    pub rev: u64,
    pub hash: String,
    pub size: u64,
    /// When its content last changed: a move is not a change of it.
    #[serde(default)]
    pub mtime: u64,
    /// Who last changed it: a member id, or an agent's. A move keeps it.
    pub by: String,
    /// When it was made and by whom, as the domain keeps them (`made`,
    /// cloud-worker/src/files.ts): set by its first write there, which a
    /// change's answer says (`Stored`), and never sent. None from before
    /// the domain kept them.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub made: Option<u64>,
    #[serde(default, rename = "madeBy", skip_serializing_if = "Option::is_none")]
    pub made_by: Option<String>,
}

impl ManifestFile {
    /// Whether `other` says what this says of the file, as a writer says
    /// it: its making is the domain's, so no change of it is one to send.
    pub fn written_as(&self, other: &ManifestFile) -> bool {
        self.path == other.path
            && self.rev == other.rev
            && self.hash == other.hash
            && self.size == other.size
            && self.mtime == other.mtime
            && self.by == other.by
    }
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Tombstone {
    pub path: String,
    pub rev: u64,
    pub ts: u64,
    pub by: String,
    /// Set when the file was not deleted but moved to another section: the
    /// id of the space it went to, `""` for the shared workspace. A Mac in
    /// that section moves its copy there; any other deletes it outright
    /// rather than putting it in the Trash (`Engine::relocate`).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub to: Option<String>,
}

/// One public page: the page of one document, by the id of the file it
/// shows — its markdown, else its html — so a rename or a move carries it.
/// A page lives as long as its file: whoever removes a file removes its pages
/// in the same write (`fold_public`), and the worker refuses pages that name
/// a file it does not hold (`PublicEntry`, cloud-worker/src/manifest.ts —
/// change both). `root` on at most one entry makes it the page at `/`.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct PublicEntry {
    pub file: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub title: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub desc: Option<String>,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub root: bool,
    pub by: String,
    pub at: u64,
}

/* ---------- The wire (cloud-worker/src/syncFiles.ts — change both) ---------- */

/// One row of a list as `GET /api/files` answers it and a change sends it
/// (`WireRow`, cloud-worker/src/files.ts): a file, or — with `gone`, when it
/// went — one removed, whose `to` says where it moved.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
pub struct WireRow {
    pub id: String,
    pub path: String,
    pub rev: u64,
    /// The number of the change that last wrote it: answered, never sent.
    #[serde(default, skip_serializing)]
    pub seq: u64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub hash: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub size: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub mtime: Option<u64>,
    pub by: String,
    /// A live file's making: answered, never sent.
    #[serde(default, skip_serializing)]
    pub made: Option<u64>,
    #[serde(default, rename = "madeBy", skip_serializing)]
    pub made_by: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub gone: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub to: Option<String>,
}

/// `POST /api/files`, stored (`FilesStored`, cloud-worker/src/wire.ts):
/// the change's own number, and the making of each file it left live —
/// which this device, holding the list with its own change, cannot know of
/// a file it added: a move between sections and a file put back where it
/// was deleted from keep theirs.
#[derive(Clone, Debug, Default, Deserialize)]
pub struct Stored {
    pub seq: u64,
    #[serde(default)]
    pub making: BTreeMap<String, Making>,
}

/// When a file was made and by whom.
#[derive(Clone, Debug, PartialEq, Deserialize)]
pub struct Making {
    pub made: u64,
    #[serde(rename = "madeBy")]
    pub made_by: String,
}

/// A row, as the list holds it.
#[derive(Clone, Debug, PartialEq)]
pub enum Entry {
    File(ManifestFile),
    Gone(Tombstone),
}

impl WireRow {
    pub fn of(id: &str, entry: &Entry) -> Self {
        match entry {
            Entry::File(f) => WireRow {
                id: id.to_string(),
                path: f.path.clone(),
                rev: f.rev,
                hash: Some(f.hash.clone()),
                size: Some(f.size),
                mtime: Some(f.mtime),
                by: f.by.clone(),
                made: f.made,
                made_by: f.made_by.clone(),
                ..Default::default()
            },
            Entry::Gone(t) => WireRow {
                id: id.to_string(),
                path: t.path.clone(),
                rev: t.rev,
                by: t.by.clone(),
                gone: Some(t.ts),
                to: t.to.clone(),
                ..Default::default()
            },
        }
    }

    pub fn entry(self) -> (String, Entry) {
        let entry = match self.gone {
            Some(ts) => Entry::Gone(Tombstone { path: self.path, rev: self.rev, ts, by: self.by, to: self.to }),
            None => Entry::File(ManifestFile {
                path: self.path,
                rev: self.rev,
                hash: self.hash.unwrap_or_default(),
                size: self.size.unwrap_or_default(),
                mtime: self.mtime.unwrap_or_default(),
                by: self.by,
                made: self.made,
                made_by: self.made_by,
            }),
        };
        (self.id, entry)
    }
}

/// `GET /api/files?since=<n>[&after=<next>]`: one page of the rows changed
/// since the number a device read the list at — every row, `whole`, for a
/// device that read none, or whose number is older than the oldest removal
/// the list still keeps. A page that says `whole` where the ones before it
/// did not started the list over. Every page but the last names the `next`;
/// the last says the list's number and name, and each whole part — pages,
/// mounts, the tags — that changed since, or every one, when whole.
#[derive(Clone, Debug, Default, Deserialize)]
pub struct ListPage {
    #[serde(default)]
    pub files: Vec<WireRow>,
    #[serde(default)]
    pub whole: bool,
    #[serde(default)]
    pub next: Option<String>,
    #[serde(default)]
    pub seq: Option<u64>,
    /// Absent on a page that is not the last; null for a list made with
    /// no name.
    #[serde(default, deserialize_with = "present")]
    pub name: Option<Option<String>>,
    #[serde(default)]
    pub pages: Option<BTreeMap<String, PublicEntry>>,
    #[serde(default)]
    pub mounts: Option<BTreeMap<String, Mount>>,
    /// Library's alone; null when it has none.
    #[serde(default, deserialize_with = "present")]
    pub tags: Option<Option<Vec<TagDef>>>,
}

/// A field that is there, as `Some` even when it is null: what tells
/// "unchanged" (absent) from "none" (null).
fn present<'de, D: serde::Deserializer<'de>, T: Deserialize<'de>>(d: D) -> Result<Option<T>, D::Error> {
    T::deserialize(d).map(Some)
}

/// How a row was when a change was made over it: live at `rev`, or gone.
#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct RowBase {
    pub rev: u64,
    pub gone: bool,
}

/// One row a change writes, over the row it was made over — null for a file
/// the device never had. `hand`: a person did it, in Doklin (hand.rs).
#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct ChangeRow {
    #[serde(flatten)]
    pub row: WireRow,
    pub base: Option<RowBase>,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub hand: bool,
}

/// `POST /api/files`: the rows a device writes, each over the row it read,
/// and each whole part that it changes, over the number it read the list
/// at (`seen`). Stored whole or not at all; the answer is the change's own
/// number. `folders`: those the person moved or renamed as folders, by where
/// each was.
#[derive(Clone, Debug, Default, PartialEq, Serialize)]
pub struct Change {
    pub seen: u64,
    pub files: Vec<ChangeRow>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub pages: Option<BTreeMap<String, PublicEntry>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub mounts: Option<BTreeMap<String, Mount>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub tags: Option<Vec<TagDef>>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub folders: Vec<String>,
}

/// What a change says of who made it: the files of it a person changed, by
/// id, and the folders they moved.
#[derive(Clone, Debug, Default)]
pub struct ByHand {
    pub files: std::collections::HashSet<String>,
    pub folders: Vec<String>,
}

impl Change {
    /// Nothing to store: no request is made for it.
    pub fn is_empty(&self) -> bool {
        self.files.is_empty() && self.pages.is_none() && self.mounts.is_none() && self.tags.is_none()
    }
}

impl Manifest {
    /// A row, as this list holds it.
    pub fn entry(&self, id: &str) -> Option<Entry> {
        match self.files.get(id) {
            Some(f) => Some(Entry::File(f.clone())),
            None => self.tombstones.get(id).map(|t| Entry::Gone(t.clone())),
        }
    }

    /// The last revision this list holds of a file, live or gone.
    pub fn rev_of(&self, id: &str) -> u64 {
        self.files.get(id).map(|f| f.rev).or_else(|| self.tombstones.get(id).map(|t| t.rev)).unwrap_or(0)
    }

    /// Write a row as it now is.
    pub fn set(&mut self, id: String, entry: Entry) {
        match entry {
            Entry::File(f) => {
                self.tombstones.remove(&id);
                self.files.insert(id, f);
            }
            Entry::Gone(t) => {
                self.files.remove(&id);
                self.tombstones.insert(id, t);
            }
        }
    }

    /// Each file's making as a change's answer says it (`Stored`).
    pub fn take_making(&mut self, making: &BTreeMap<String, Making>) {
        for (id, m) in making {
            if let Some(f) = self.files.get_mut(id) {
                f.made = Some(m.made);
                f.made_by = Some(m.made_by.clone());
            }
        }
    }

    /// The change that makes `self`, read at `seen`, into `next`: each row
    /// `next` writes, over the row as `self` has it, and each whole part
    /// that differs. A removal `next` no longer names is not one: whoever
    /// writes the list lets those go by their own clock.
    pub fn change_to(&self, seen: u64, next: &Manifest, by: &ByHand) -> Change {
        let base = |id: &str| match self.entry(id) {
            Some(Entry::File(f)) => Some(RowBase { rev: f.rev, gone: false }),
            Some(Entry::Gone(t)) => Some(RowBase { rev: t.rev, gone: true }),
            None => None,
        };
        let mut files: Vec<ChangeRow> = Vec::new();
        for (id, f) in &next.files {
            if !self.files.get(id).is_some_and(|was| was.written_as(f)) {
                files.push(ChangeRow { row: WireRow::of(id, &Entry::File(f.clone())), base: base(id), hand: by.files.contains(id) });
            }
        }
        for (id, t) in &next.tombstones {
            if self.tombstones.get(id) != Some(t) {
                files.push(ChangeRow { row: WireRow::of(id, &Entry::Gone(t.clone())), base: base(id), hand: by.files.contains(id) });
            }
        }
        Change {
            seen,
            files,
            pages: (next.public != self.public).then(|| next.public.clone()),
            mounts: (next.mounts != self.mounts).then(|| next.mounts.clone()),
            tags: (next.tags != self.tags).then(|| next.tags.clone()),
            folders: by.folders.clone(),
        }
    }
}

/// `GET /api/poll`, or the `POST` that carries a beat: whether Library's
/// list moved, who else is here, and which documents they hold (`PollAnswer`
/// and what it is made of, `cloud-worker/src/wire.ts` — change both).
#[derive(Clone, Debug, Default, Deserialize)]
pub struct PollResponse {
    /// The number of Library's last change: past the one this device read
    /// it at, there is something to read.
    pub seq: u64,
    #[serde(default)]
    pub presence: BTreeMap<String, PresenceEntry>,
    /// Every live lease. `None` from a domain whose database could not
    /// answer, which means "nobody is known to hold anything" — what no lock
    /// looks like.
    #[serde(default)]
    pub leases: Option<Vec<LeaseEntry>>,
    /// Every space this person is in — their My files, their private
    /// libraries, what is shared with them — each with the number of its
    /// list's last change. The whole
    /// list every time: an id that is new is a folder to download, one that
    /// is gone is a folder to take off this Mac. `None` from a database that
    /// could not answer, which means "change nothing".
    #[serde(default)]
    pub spaces: Option<Vec<SpaceEntry>>,
    /// What is unread of this person's notifications. `None` from a database
    /// that could not answer, which means "change nothing".
    #[serde(default)]
    pub notifications: Option<Unread>,
    /// The domain's plan's limits, with everyone's spending today
    /// (`super::pace`).
    #[serde(default)]
    pub limits: Option<super::pace::Limits>,
}

/// How many of a person's notifications are unread — 100 at most, which is
/// where the worker stops counting — and when the newest of those was
/// written, 0 when none is (`Unread`, cloud-worker/src/wire.ts). The status
/// carries it as it came (`CloudStatus::notifications`), so it is mirrored
/// in src/cloud.ts and ios/DoklinKit (`Payloads.swift`), both `CloudUnread`:
/// change all three.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct Unread {
    #[serde(default)]
    pub unread: u32,
    #[serde(default)]
    pub latest: u64,
}

/// `Private` a person's My files; `Team` a private library, a few people's
/// as Library is everyone's; `Folder` and `Document` something shared
/// (`SpaceKind`, cloud-worker/src/wire.ts; `CloudSpace`, src/cloud.ts;
/// `SpaceKind`, the iPhone's Payloads.swift: change all four). A kind this
/// build does not know fails the poll's decode, so a new one reaches every
/// app in a release everybody must take before any domain lists it.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum SpaceKind {
    Private,
    Team,
    Folder,
    Document,
}

/// One space as the poll and the spaces routes describe it, to the person
/// asking (`Space`, cloud-worker/src/wire.ts).
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SpaceEntry {
    pub id: String,
    pub kind: SpaceKind,
    /// A private library's name or a shared folder's, or a shared document's
    /// as its list last spelled it.
    #[serde(default)]
    pub name: String,
    /// Who made it, by member id.
    #[serde(default)]
    pub by: String,
    #[serde(default)]
    pub created_at: u64,
    /// The number of its list's last change.
    #[serde(default)]
    pub seq: u64,
    /// The section it sits in: None for a My files and for a private
    /// library, which sit in none — and for a share this person cannot
    /// place, because they cannot open the section it sits in.
    #[serde(default)]
    pub parent: Option<String>,
    /// Whose My files it is in, in the end: what tells two shares of one
    /// name apart. Empty for a private library and for what sits in one.
    #[serde(default)]
    pub owner: String,
    /// The people it is shared with, by member id — a private library's own
    /// people.
    #[serde(default)]
    pub members: Vec<String>,
    /// The workspace agents on a private library, by agent id. Empty for
    /// anything else.
    #[serde(default)]
    pub agents: Vec<String>,
    /// Everyone else who can open it, because they can open the section it
    /// sits in: its owner is one.
    #[serde(default)]
    pub above: Vec<String>,
    /// When it was deleted, for one that can still be restored: there is
    /// nothing of it to sync, and only who can restore it is told.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub deleted_at: Option<u64>,
}

impl SpaceEntry {
    /// Something shared, as against a person's My files and a private
    /// library, which are sections in their own right.
    pub fn is_share(&self) -> bool {
        matches!(self.kind, SpaceKind::Folder | SpaceKind::Document)
    }

    /// A section that sits in none: a My files, or a private library.
    pub fn is_root(&self) -> bool {
        matches!(self.kind, SpaceKind::Private | SpaceKind::Team)
    }

    /// Whether the person told of it is one of those who delete and restore
    /// it: they can open the section it sits in — or it sits in none, and
    /// is its own people's (`placed`, cloud-worker/src/spaces.ts).
    pub fn placed(&self) -> bool {
        self.is_root() || self.parent.is_some()
    }

    /// Deleted, and still there to restore.
    pub fn deleted(&self) -> bool {
        self.deleted_at.is_some()
    }
}

/// One device, keyed by its id in `PollResponse::presence`: here, and
/// editing `path` when set.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct PresenceEntry {
    /// Whose Mac it is.
    #[serde(rename = "memberId")]
    pub member_id: String,
    #[serde(default)]
    pub name: String,
    #[serde(default)]
    pub path: Option<String>,
    /// The space `path` is in; absent for the shared workspace. The worker
    /// sends neither for a space the caller is not in.
    #[serde(default)]
    pub space: Option<String>,
    #[serde(default)]
    pub ts: u64,
}

/// One held document. `path` is the lease's key: relative to its section and
/// lowercased, so compare it with [`lease_key`] of a path, never directly.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct LeaseEntry {
    pub path: String,
    /// The space the document is in; absent for the shared workspace.
    #[serde(default)]
    pub space: Option<String>,
    #[serde(rename = "deviceId")]
    pub device_id: String,
    #[serde(rename = "memberId")]
    pub member_id: String,
    /// The holder's Mac.
    #[serde(default)]
    pub name: String,
    #[serde(default)]
    pub until: u64,
}

/// The key a path is leased under — the worker's `leaseKey` (presence.ts):
/// lowercased, so two spellings of one file on a case-insensitive disk are one
/// lock. Change both.
pub fn lease_key(path: &str) -> String {
    path.to_lowercase()
}

/// What a poll carries when the engine has a beat to send (`POST /api/poll`).
/// No beat at all is a `GET`, which writes nothing.
#[derive(Clone, Debug, PartialEq)]
pub enum Beat {
    /// "This Mac is here" — editing `path` when set, idle otherwise. `name`
    /// is the Mac's; the worker knows whose it is from the bearer. A path
    /// claims that document's lease and lets go of any other; `take` claims
    /// it from whoever holds it. `space` is the section the path is in, None
    /// for the shared workspace. `ttl` is how long it holds, in ms: until
    /// the next beat is expected, with room for one to be lost — a device
    /// polling every five minutes stays listed between its beats.
    Here { name: String, space: Option<String>, path: Option<String>, take: bool, ttl: u64 },
    /// The last poll a quitting engine makes.
    Leave,
}

impl Beat {
    /// The request body, exactly as the worker reads it.
    pub fn body(&self) -> serde_json::Value {
        match self {
            Beat::Here { name, space, path: Some(path), take, ttl } => {
                let mut body = serde_json::json!({ "name": name, "path": path, "ttl": ttl });
                if let Some(space) = space {
                    body["space"] = serde_json::json!(space);
                }
                if *take {
                    body["take"] = serde_json::json!(true);
                }
                body
            }
            Beat::Here { name, path: None, ttl, .. } => serde_json::json!({ "name": name, "ttl": ttl }),
            Beat::Leave => serde_json::json!({ "leave": true }),
        }
    }
}

/* ---------- Grammars ---------- */

/// A path relative to its section as the worker accepts it: forward
/// slashes, no traversal, bounded depth and length (layout.ts `validPath`).
pub fn valid_rel_path(p: &str) -> bool {
    if p.is_empty() || p.len() > MAX_PATH_LEN || p.contains('\0') || p.contains('\\') {
        return false;
    }
    let segs: Vec<&str> = p.split('/').collect();
    segs.len() <= MAX_PATH_DEPTH && segs.iter().all(|s| !s.is_empty() && *s != "." && *s != "..")
}

/// A public page's slug: `^[a-z0-9][a-z0-9-]{2,63}$`, not a reserved word.
pub fn valid_slug(s: &str) -> bool {
    let bytes = s.as_bytes();
    if bytes.len() < 3 || bytes.len() > MAX_SLUG_LEN {
        return false;
    }
    let first_ok = bytes[0].is_ascii_lowercase() || bytes[0].is_ascii_digit();
    first_ok
        && bytes[1..].iter().all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || *b == b'-')
        && !RESERVED_SLUGS.contains(&s)
}

pub fn random_slug() -> String {
    let mut buf = [0u8; RANDOM_SLUG_LEN];
    let _ = getrandom::getrandom(&mut buf);
    buf.iter().map(|b| SLUG_ALPHABET[(*b as usize) % SLUG_ALPHABET.len()] as char).collect()
}

/// `base` if free, else `base-2`, `base-3`, … — the same deterministic rule
/// on every device, so two devices racing one custom slug agree on who
/// yields without coordinating. Falls back to a random slug after a long
/// run of taken names, and never grows past the slug cap.
pub fn unique_slug(base: &str, taken: impl Fn(&str) -> bool) -> String {
    if !taken(base) {
        return base.to_string();
    }
    for n in 2..=60u32 {
        let suffix = format!("-{}", n);
        let room = MAX_SLUG_LEN.saturating_sub(suffix.len());
        let head: String = base.chars().take(room).collect();
        let head = head.trim_end_matches('-').to_string();
        let candidate = format!("{}{}", head, suffix);
        if valid_slug(&candidate) && !taken(&candidate) {
            return candidate;
        }
    }
    loop {
        let candidate = random_slug();
        if !taken(&candidate) {
            return candidate;
        }
    }
}

/// Truncate to `max` UTF-16 code units — the length the worker measures —
/// on a character boundary.
pub fn cap_utf16(s: &str, max: usize) -> String {
    let mut units = 0usize;
    let mut out = String::new();
    for ch in s.chars() {
        units += ch.len_utf16();
        if units > max {
            break;
        }
        out.push(ch);
    }
    out
}

/// A human-facing name as the worker keeps it: trimmed and capped, the
/// fallback when blank.
pub fn clean_name(raw: &str, fallback: &str) -> String {
    let name = cap_utf16(raw.trim(), MAX_NAME_LEN);
    if name.is_empty() {
        fallback.to_string()
    } else {
        name
    }
}

/// An optional public title or description: trimmed, capped, `None` when
/// blank.
pub fn clean_text(raw: Option<&str>, max: usize) -> Option<String> {
    let text = cap_utf16(raw?.trim(), max);
    if text.is_empty() {
        None
    } else {
        Some(text)
    }
}

/* ---------- Keeping a list valid ---------- */

/// Two files of a list claiming one path (a raced create): keep the
/// lexicographically-smaller fileId on the path, suffix the other. Every
/// device runs the same rule, so they agree without coordinating. Paths
/// compare case-insensitively, as the worker checks them — the workspace
/// lives on a case-insensitive disk.
pub fn dedupe_paths(m: &mut Manifest) {
    let mut by_path: HashMap<String, String> = HashMap::new();
    let ids: Vec<String> = m.files.keys().cloned().collect();
    for fid in ids {
        let path = m.files.get(&fid).map(|f| f.path.clone()).unwrap_or_default();
        let key = path.to_lowercase();
        match by_path.get(&key) {
            None => {
                by_path.insert(key, fid);
            }
            Some(winner) => {
                let (keep, bump) = if *winner < fid {
                    (winner.clone(), fid.clone())
                } else {
                    (fid.clone(), winner.clone())
                };
                by_path.insert(key, keep);
                if let Some(f) = m.files.get_mut(&bump) {
                    let p = Path::new(&f.path);
                    let stem = p
                        .file_stem()
                        .map(|s| s.to_string_lossy().to_string())
                        .unwrap_or_default();
                    let ext = p
                        .extension()
                        .map(|e| format!(".{}", e.to_string_lossy()))
                        .unwrap_or_default();
                    let dir = p
                        .parent()
                        .map(|d| d.to_string_lossy().to_string())
                        .unwrap_or_default();
                    let new_name =
                        format!("{} ({}){}", stem, &bump[bump.len().saturating_sub(4)..], ext);
                    f.path = if dir.is_empty() { new_name } else { format!("{}/{}", dir, new_name) };
                    f.rev += 1;
                    let new_key = f.path.to_lowercase();
                    by_path.insert(new_key, bump);
                }
            }
        }
    }
}

