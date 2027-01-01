//! The whole engine against an in-memory worker: the two-device matrix
//! (merges, conflicts, tombstones, renames, history, the CAS race), the
//! public map (mirroring, rename-follow, re-bind, folder re-point, the
//! custom-slug race, the root page), the flows (bind-once, upload and
//! download, resume in place), the timings (a touch settles faster than a
//! watched write), the worker-outdated state, presence, the edit bus, and
//! the worker as a third writer of the manifest (an agent's changes).

use std::collections::{BTreeMap, BTreeSet, HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use super::bus::EditBus;
use super::hand::Hand;
use super::MINIMUM_WORKER;
use super::config::{
    normalize_endpoint, read_cloud_file, read_marker, write_cloud_file, write_marker, CloudFile, Marker,
    WorkspaceEntry,
};
use super::engine::{
    Engine, EngineCmd, EngineConfig, Exit, PublishRequest, ACTIVITY_FRESH, BACKOFF, BACKOFF_JITTER, DIRECTORY_MIN_GAP,
    POLL_AWAY, POLL_BACKGROUND, POLL_INTERVAL, PRESENCE_BEAT, PUSH_RETRY,
};
use super::flows::{bind_domain, seed_download, seed_upload, wipe_all, FlowError};
use super::invite;
use super::kept::{Kept, KeptVersion, NoteHistory};
use super::manifest::*;
use super::pace::{Cause, Limits, Mode, Plan, Usage};
use super::push::{Push, PushDevice, PushEnv, SharedPush, SignUp};
use super::remote::*;
use super::scan::{hash16, now_ms, random_id, scan_local, stat_pair, write_atomic};
use super::space::{self, Reach, LIBRARY_DIR};
use super::status::*;
use super::tags::{list_problem, TagDef, TagOp, TAGS_MAX};
use super::versions::{snapshot_id, VersionsEntry, VersionsIndex, CLOUD_GC_GRACE_MS, NO_INDEX};
use crate::versions::store::{
    digest_of, hash_full, FileEntry, Index, Reason, Snapshot, SnapshotRow, Store, STORE_VERSION,
};

/* ---------- The in-memory worker ---------- */

/// A stand-in for the worker: the binding, a file list a device reads the
/// changes of since a number and changes row by row, content-addressed
/// blobs (each with the time it landed, so a grace period is testable),
/// presence and the polls that carry it. `racer` lets a test inject
/// "another device wrote between your read and your change".
#[derive(Default)]
struct FakeWorker {
    bound: Option<WorkspaceRecord>,
    /// The names of the Drive files a mention is on, by their `d-` id.
    drive_names: HashMap<String, String>,
    /// The Drive shares a person may be told of, by id: their name, and a
    /// shared file's `d-` id (none for a folder). The poll never lists one.
    drive_shares: HashMap<String, (String, Option<String>)>,
    /// The shared workspace. `FakeWorker` derefs to it, so `be.manifest` is
    /// the shared manifest, as it was when there was no other.
    shared: Section,
    /// Each person's My files, and everything shared, by id: each a section
    /// of its own, open to the people on it and to whoever can open the
    /// section it sits in (cloud-worker/src/spaces.ts).
    spaces: BTreeMap<String, FakeSpace>,
    presence: BTreeMap<String, PresenceEntry>,
    /// Lease key (lowercased path) -> who holds it, as the `leases` table
    /// does: one row per document, the upsert's three ways to win spelled out
    /// in `poll` below. `until` is on the real clock, so a test lapses one by
    /// writing it into the past.
    leases: BTreeMap<String, LeaseEntry>,
    /// A database that cannot answer: the poll still answers the number,
    /// with no presence and `leases: null`.
    d1_down: bool,
    offline: bool,
    /// The worker's sentence for an app older than its minimum: every route
    /// answers `410` with it.
    too_old: Option<String>,
    worker_version: u32,
    /// Every change of a file list that reached the worker.
    list_writes: u64,
    /// Every page of a file list a device read, by its section ("" for
    /// Library): what "a launch reads only what moved" is counted in.
    list_reads: Vec<String>,
    /// Every blob a device asked for — what "a move fetches no bytes" is
    /// counted in.
    blob_gets: u64,
    /// Every request that reached the worker — what "an idle Mac makes four
    /// requests a minute" is counted in.
    requests: u64,
    /// Every poll, with the beat it carried: `None` is a `GET`, which writes
    /// nothing.
    polls: Vec<Option<Beat>>,
    /// How many times `/api/meta` was asked — the directory rides on it, so
    /// this is what makes "ask again, but not every cycle" testable.
    meta_calls: u64,
    /* People and the credentials they hold. The
       worker keeps only hashes; so does this — a code is looked up by its
       sha256 here exactly as it is there, which is what makes "the app hashes
       the canonical form" a thing a test can get wrong. */
    /// The superadmin's first device — the sign-in the domain's key was
    /// traded for when the workspace was set up, which is what most tests'
    /// Macs hold. Its person is `superadmin`. The fake keeps it out of
    /// `tokens`, so it is in no list of devices — its one shortcut. A wipe
    /// forgets it, as it forgets every row.
    superadmin_token: Option<String>,
    /// By normalized email — a person is found by their address, so
    /// re-inviting one reaches the same row.
    members: BTreeMap<String, MemberRecord>,
    /// sha256(code) -> the pending invite. One per person, at most.
    invites: BTreeMap<String, InviteRecord>,
    /// token -> the row that resolves it. Deleting the entry is revoking it,
    /// and it bites on that Mac's next call because every call comes through
    /// `ready` — which is the whole of what a session would have been.
    tokens: BTreeMap<String, DeviceRecord>,
    /// The tokens an owner took away — `removed_tokens`. A bearer found here
    /// is answered `Removed`, which is the one refusal a Mac deletes its copy
    /// on; a bearer found nowhere is merely `Unauthorized`.
    removed: BTreeSet<String>,
    /// The superadmin's member id — the `superadmin` table's one row: Ada
    /// (`superadmin`), from the start. None only after a wipe.
    superadmin: Option<String>,
    /// Not a worker at all: whatever answers at this address now tells every
    /// caller its access was removed — an address that changed hands.
    says_removed_to_all: bool,
    /// The plan's limits as `/api/meta` and the poll answer them; None plays
    /// a worker from before them.
    limits: Option<Limits>,
    /// Cloudflare's daily limit: every request gets its error page.
    daily_limit: bool,
    /// Every blob a device put up — what "a lost race re-sends nothing" is
    /// counted in.
    blob_puts: u64,
    /// This many changes of a file list are cut short, the way a dropped
    /// connection or a quit app cuts them.
    fail_list_writes: u32,
    /// This many changes of a file list are answered `stale`, as when
    /// another device changed a row they were made over first.
    stale: u32,
    /// What happens to a section between the first page of a list a device
    /// reads and the next: a removal aging out, say.
    between_pages: Option<Box<dyn FnOnce(&mut Section) + Send>>,
    /// The worker's loop catcher: this many requests are answered `429`.
    slowed: u32,
    /// Cloudflare on Workers Free: this many requests are cut off before the
    /// worker answers (error 1102).
    cut_off: u32,
    /// A save that lands while a device is sending: (absolute path, text),
    /// written when the next blob or list change reaches the worker, as an
    /// editor's save lands while an upload is on its way.
    save_while_sending: Option<(PathBuf, String)>,
    /// Agent id -> name. All the engine ever learns of
    /// an agent: `/api/meta` lists them after the people, so an `a-` id in a
    /// manifest gets a name the same way an `m-` id does.
    agents: BTreeMap<String, String>,
    /// The agents that have a webhook: whom their person can tag.
    hooked: BTreeSet<String>,
    /// Every tag a device said (`webhook_calls`), and what its line says.
    agent_tags: Vec<(String, NewAgentTag, AgentTag)>,
    /// The versions the domain keeps of a note, as a test says them, by the
    /// section and the file they are asked of.
    note_histories: HashMap<(String, String), NoteHistory>,
    /// What this many tags are answered with, first to last.
    tag_failures: Vec<RemoteError>,
    /// What each person person was told: the `notifications` table, a row per
    /// person told, holding ids alone (cloud-worker/src/notifications.ts).
    told: Vec<Told>,
    /// The people who were removed, id -> name: still in the directory, as
    /// `gone`.
    gone: BTreeMap<String, String>,
    /// Each file a stored change said a person changed, by its path, with
    /// `-` in front of one removed, and each folder it said they moved.
    by_hand: Vec<String>,
    /// Every `mentions` request a device made, as it was sent.
    mention_requests: Vec<Vec<Mentioned>>,
    /// This many `mentions` requests are cut short.
    fail_mentions: u32,
    /// Who signed up to be told while their app is closed: the
    /// `push_devices` table, a row per sign-in, holding what its device said
    /// (cloud-worker/src/push.ts).
    push: BTreeMap<String, SignUp>,
    /// Every sign-up and sign-off a device sent.
    push_requests: u64,
    /// A worker from before any of that: it has no such route, and its
    /// `/api/meta` says nothing of the switch.
    no_push: bool,
    /// The superadmin turned the switch off (`settings.push`).
    push_off: bool,
    next_id: u64,
}

/// One row of the fake's `notifications` table.
#[derive(Clone)]
struct Told {
    id: String,
    /// Whose it is to read.
    member: String,
    kind: NotificationKind,
    actor: String,
    space: String,
    file: Option<String>,
    /// A `tagged` one's tag.
    tag: Option<String>,
    /// An `integration` one's reason.
    trouble: Option<String>,
    at: u64,
    read: bool,
}

/// What every section of a workspace has: a file list at a number,
/// content-addressed blobs, and a version store — its own CAS'd index,
/// immutable snapshots and blobs, with an upload time per blob so the cloud
/// sweep's grace period is testable.
struct Section {
    manifest: Manifest,
    /// The number of the list's last change, from 1 as the worker's: a
    /// test that changes `manifest` by hand moves it on (`seq += 1`).
    seq: u64,
    /// The list at each number a device read or wrote it at: what the rows
    /// changed since a number are read against (`Section::page`).
    history: BTreeMap<u64, Manifest>,
    blobs: HashMap<(String, String), Vec<u8>>,
    racer: Option<Manifest>,
    versions_index: Option<VersionsIndex>,
    versions_etag: u64,
    version_snapshots: HashMap<String, Vec<u8>>,
    version_blobs: HashMap<String, (Vec<u8>, u64)>,
    versions_racer: Option<VersionsIndex>,
    /// Snapshot ids whose download fails, the way a network blip would.
    unreachable_snapshots: BTreeSet<String>,
    /// What each gone row keeps of the file it was, by id: its path lower-
    /// cased, its hash, when it went and its making (`made_at`, `made_by`
    /// of a gone row, cloud-worker/src/files.ts).
    gone_made: BTreeMap<String, (String, String, u64, Making)>,
}

impl Default for Section {
    fn default() -> Self {
        Section {
            manifest: Manifest::default(),
            seq: 1,
            history: BTreeMap::new(),
            blobs: HashMap::new(),
            racer: None,
            versions_index: None,
            versions_etag: 0,
            version_snapshots: HashMap::new(),
            version_blobs: HashMap::new(),
            versions_racer: None,
            unreachable_snapshots: BTreeSet::new(),
            gone_made: BTreeMap::new(),
        }
    }
}

/// Rows a page of the fake's list holds: few, so paging is in every test.
const FAKE_PAGE: usize = 3;

impl Section {
    /// The list as it is now, written down at its number.
    fn note(&mut self) {
        if !self.history.contains_key(&self.seq) {
            self.history.insert(self.seq, self.manifest.clone());
        }
    }

    /// `GET /api/files` as the worker answers it (syncFiles.ts): the rows
    /// changed since `since`, against the list as it was at that number,
    /// `FAKE_PAGE` at a time. Whole for 0, for a number the list was never
    /// read at, and when a file left the list with no row saying so — a
    /// test's hand, as a removal aging out is the worker's.
    fn page(&mut self, since: u64, after: Option<&str>, library: bool) -> ListPage {
        self.note();
        let now = &self.manifest;
        let named = |id: &String| now.files.contains_key(id) || now.tombstones.contains_key(id);
        let then = (since != 0)
            .then(|| self.history.get(&since))
            .flatten()
            .filter(|t| t.files.keys().chain(t.tombstones.keys()).all(named));
        let whole = then.is_none();
        let empty = Manifest::default();
        let then = then.unwrap_or(&empty);
        let mut rows: Vec<WireRow> = Vec::new();
        for (id, f) in &now.files {
            if then.files.get(id) != Some(f) {
                rows.push(WireRow { seq: self.seq, ..WireRow::of(id, &Entry::File(f.clone())) });
            }
        }
        for (id, t) in &now.tombstones {
            if then.tombstones.get(id) != Some(t) {
                rows.push(WireRow { seq: self.seq, ..WireRow::of(id, &Entry::Gone(t.clone())) });
            }
        }
        rows.sort_by(|a, b| a.id.cmp(&b.id));
        // A page's `next` is where the next one starts, and whether it is a
        // whole list's: one that turns whole between two starts over.
        let start = after
            .and_then(|a| match a.strip_prefix('w') {
                Some(n) if whole => n.parse::<usize>().ok(),
                None if !whole => a.parse::<usize>().ok(),
                _ => Some(0),
            })
            .unwrap_or(0)
            .min(rows.len());
        let end = (start + FAKE_PAGE).min(rows.len());
        let files = rows[start..end].to_vec();
        if end < rows.len() {
            return ListPage { files, whole, next: Some(format!("{}{}", if whole { "w" } else { "" }, end)), ..Default::default() };
        }
        ListPage {
            files,
            whole,
            next: None,
            seq: Some(self.seq),
            name: Some((!now.name.is_empty()).then(|| now.name.clone())),
            pages: (whole || then.public != now.public).then(|| now.public.clone()),
            mounts: (whole || then.mounts != now.mounts).then(|| now.mounts.clone()),
            tags: (library && (whole || then.tags != now.tags)).then(|| (!now.tags.is_empty()).then(|| now.tags.clone())),
        }
    }

    /// `POST /api/files` as the worker stores one (syncFiles.ts, files.ts):
    /// each whole part it replaces as it was at the number the change was
    /// read at, and each row as it was read — a file read live still live at
    /// that revision, one read gone or never seen not live — else nothing is
    /// stored; then every row written, the pages of a file removed gone with
    /// it, and the number moved on. Each file's making is the worker's
    /// (files.ts, `made`): a row's own once it has one; for a new one, the
    /// same id's in another section (`elsewhere`), else the latest gone
    /// row's at its path with its bytes, else this write's.
    fn apply(&mut self, change: &Change, elsewhere: &BTreeMap<String, Making>) -> RemoteResult<Stored> {
        self.note();
        let then = self.history.get(&change.seen);
        let now = &self.manifest;
        let over_pages = change.files.iter().any(|r| {
            r.base.as_ref().is_some_and(|b| !b.gone) && (r.row.gone.is_some() || !crate::is_document(&r.row.path))
        });
        let stale = ((change.pages.is_some() || over_pages) && then.is_none_or(|t| t.public != now.public))
            || (change.mounts.is_some() && then.is_none_or(|t| t.mounts != now.mounts))
            || (change.tags.is_some() && then.is_none_or(|t| t.tags != now.tags));
        if stale {
            return Err(RemoteError::Conflict);
        }
        for r in &change.files {
            let live = now.files.get(&r.row.id);
            let read = match &r.base {
                None => live.is_none(),
                Some(b) if b.gone => live.is_none(),
                Some(b) => live.is_some_and(|f| f.rev == b.rev),
            };
            if !read {
                return Err(RemoteError::Conflict);
            }
        }
        let mut next = self.manifest.clone();
        let mut went: Vec<String> = Vec::new();
        let mut gone_made = self.gone_made.clone();
        let mut making: BTreeMap<String, Making> = BTreeMap::new();
        for r in &change.files {
            let (id, entry) = r.row.clone().entry();
            let entry = match entry {
                Entry::Gone(t) => {
                    if let Some(f) = next.files.get(&id) {
                        went.push(id.clone());
                        if let (Some(made), Some(made_by)) = (f.made, f.made_by.clone()) {
                            gone_made.insert(id.clone(), (f.path.to_lowercase(), f.hash.clone(), t.ts, Making { made, made_by }));
                        }
                    }
                    Entry::Gone(t)
                }
                Entry::File(mut f) => {
                    let own = |f: &ManifestFile| f.made.zip(f.made_by.clone()).map(|(made, made_by)| Making { made, made_by });
                    let key = f.path.to_lowercase();
                    let m = match next.files.get(&id) {
                        Some(was) => own(was),
                        None => gone_made
                            .get(&id)
                            .map(|g| g.3.clone())
                            .or_else(|| elsewhere.get(&id).cloned())
                            .or_else(|| {
                                gone_made
                                    .values()
                                    .filter(|g| g.0 == key && g.1 == f.hash && !f.hash.is_empty())
                                    .max_by_key(|g| g.2)
                                    .map(|g| g.3.clone())
                            })
                            .or_else(|| Some(Making { made: f.mtime, made_by: f.by.clone() })),
                    };
                    f.made = m.as_ref().map(|m| m.made);
                    f.made_by = m.as_ref().map(|m| m.made_by.clone());
                    if let Some(m) = m {
                        making.insert(id.clone(), m);
                    }
                    Entry::File(f)
                }
            };
            next.set(id, entry);
        }
        let mut paths = HashSet::new();
        if !next.files.values().all(|f| paths.insert(f.path.to_lowercase())) {
            // A path another took meanwhile: the worker's `taken`, a stale read.
            return Err(RemoteError::Conflict);
        }
        match &change.pages {
            Some(pages) => next.public = pages.clone(),
            None => next.public.retain(|_, p| !went.contains(&p.file)),
        }
        if let Some(mounts) = &change.mounts {
            next.mounts = mounts.clone();
        }
        if let Some(tags) = &change.tags {
            next.tags = tags.clone();
        }
        self.manifest = next;
        self.gone_made = gone_made;
        self.seq += 1;
        self.note();
        Ok(Stored { seq: self.seq, making })
    }
}

struct FakeSpace {
    kind: SpaceKind,
    name: String,
    by: String,
    created_at: u64,
    /// The section it sits in: None for a My files and a private library.
    parent: Option<String>,
    /// When it was deleted, while it can still be restored.
    deleted_at: Option<u64>,
    /// The people it is shared with — a My files holds its one, a private
    /// library the people in it.
    members: BTreeSet<String>,
    section: Section,
}

impl std::ops::Deref for FakeWorker {
    type Target = Section;
    fn deref(&self) -> &Section {
        &self.shared
    }
}

impl std::ops::DerefMut for FakeWorker {
    fn deref_mut(&mut self) -> &mut Section {
        &mut self.shared
    }
}

/// The superadmin's first device's token (`FakeWorker::superadmin_token`).
const OWNER_TOKEN: &str = "superadmins-first-device";
/// That device's row id, as `/api/meta` answers it.
const FIRST_DEVICE: &str = "t-first-device";
/// Ada's member id: the first id the fake mints. Every device made with
/// `device` is one of hers, so it is what their work is signed with.
const ADA: &str = "m-00000001";

/// Who a bearer is, the way the worker decides it: a token carries the role
/// its person holds — the superadmin's on every device of theirs.
#[derive(Clone, Copy, PartialEq, Debug)]
enum Caller {
    Superadmin,
    Owner,
    Member,
}

impl Caller {
    fn role(self) -> &'static str {
        match self {
            Caller::Superadmin => "superadmin",
            Caller::Owner => "owner",
            Caller::Member => "member",
        }
    }

    /// The caller's row of the worker's role table (cloud-worker/src/roles.ts).
    fn can(self) -> Vec<String> {
        let all = [
            "work",
            "people.see",
            "devices.own",
            "people.invite",
            "people.remove",
            "people.roles",
            "agents.manage",
            "usage.see",
            "people.recover",
            "libraries.recover",
            "workspace.manage",
        ];
        let held = match self {
            Caller::Member => &all[..3],
            Caller::Owner => &all[..8],
            Caller::Superadmin => &all[..],
        };
        held.iter().map(|action| action.to_string()).collect()
    }
}

impl FakeWorker {
    /// Tell `member` something, as the worker writes a row: at its own
    /// clock, which here never gives two rows one time.
    fn tell(&mut self, member: &str, kind: NotificationKind, actor: &str, space: &str, file: Option<&str>) {
        let at = now_ms().max(self.told.iter().map(|t| t.at + 1).max().unwrap_or(0));
        let id = FakeRemote::mint_id(self, "n");
        self.told.push(Told {
            id,
            member: member.to_string(),
            kind,
            actor: actor.to_string(),
            space: space.to_string(),
            file: file.map(String::from),
            tag: None,
            trouble: None,
            at,
            read: false,
        });
    }

    /// What `person` is shown, newest first. The rule: a row shows only
    /// while its reader can open what it is about.
    fn told_to(&self, person: &str) -> Vec<&Told> {
        let mut rows: Vec<&Told> = self
            .told
            .iter()
            .filter(|t| {
                t.member == person
                    && match t.kind {
                        // While the library still has nobody (`UNOWNED_SQL`, spaces.ts).
                        NotificationKind::Unowned => self.unowned(&t.space),
                        _ => t.space.is_empty() || self.opens(&t.space, person) || self.drive_shares.contains_key(&t.space),
                    }
            })
            .collect();
        rows.sort_by(|a, b| (b.at, &b.id).cmp(&(a.at, &a.id)));
        rows
    }

    /// The poll's `notifications` for `person`: the worker counts no further
    /// than 100.
    fn unread_of(&self, person: &str) -> Unread {
        let unread: Vec<&Told> = self.told_to(person).into_iter().filter(|t| !t.read).take(100).collect();
        Unread { unread: unread.len() as u32, latest: unread.first().map(|t| t.at).unwrap_or(0) }
    }

    /// A space and everything above it, nearest first.
    fn chain(&self, id: &str) -> Vec<String> {
        let mut out = vec![id.to_string()];
        while let Some(parent) = self.spaces.get(out.last().unwrap()).and_then(|sp| sp.parent.clone()) {
            if out.contains(&parent) || out.len() > 32 {
                break;
            }
            out.push(parent);
        }
        out
    }

    /// Whether `person` can open the space `id`: it is not deleted, and they
    /// are on it or on anything above it.
    fn opens(&self, id: &str, person: &str) -> bool {
        self.spaces.get(id).is_some_and(|sp| sp.deleted_at.is_none())
            && self.chain(id).iter().any(|at| self.spaces.get(at).is_some_and(|sp| sp.members.contains(person)))
    }

    /// Whether `person` can open the section the space `id` sits in.
    fn places(&self, id: &str, person: &str) -> bool {
        self.chain(id).iter().skip(1).any(|at| self.spaces.get(at).is_some_and(|sp| sp.members.contains(person)))
    }

    /// Whether `person` may delete, restore and move the space `id`: whoever
    /// opens the section it sits in — and a private library's own people,
    /// which sits in none (`placed`, spaces.ts).
    fn manages(&self, id: &str, person: &str) -> bool {
        match self.spaces.get(id) {
            Some(sp) if sp.kind == SpaceKind::Team => sp.members.contains(person),
            _ => self.places(id, person),
        }
    }

    /// A private library left with nobody: deleted, and nobody's to restore
    /// but the superadmin's to take over.
    fn unowned(&self, id: &str) -> bool {
        self.spaces.get(id).is_some_and(|sp| sp.kind == SpaceKind::Team && sp.deleted_at.is_some() && sp.members.is_empty())
    }

    /// Why a private library cannot be called `name` by `person`, as the
    /// worker says it (api.ts): a name Doklin has at the top itself, or one
    /// another of this person's libraries has.
    fn library_name_refused(&self, id: &str, name: &str, person: &str) -> Option<RemoteError> {
        if space::reserved_top(name) {
            return Some(RemoteError::Other(format!("“{}” is a name Doklin uses itself. Give the library another name.", name)));
        }
        let named = self.spaces.iter().any(|(other, sp)| {
            other != id
                && sp.kind == SpaceKind::Team
                && sp.deleted_at.is_none()
                && sp.members.contains(person)
                && sp.name.eq_ignore_ascii_case(name)
        });
        named.then(|| {
            RemoteError::Other(format!("You already have a private library called “{}”. Give this one another name.", name))
        })
    }

    /// One space as `person` is told of it (`toSpace`, spaces.ts).
    fn entry(&self, id: &str, person: &str) -> SpaceEntry {
        let sp = &self.spaces[id];
        let chain = self.chain(id);
        let above: BTreeSet<String> = chain
            .iter()
            .skip(1)
            .filter_map(|at| self.spaces.get(at))
            .flat_map(|sp| sp.members.iter().cloned())
            .filter(|m| !sp.members.contains(m))
            .collect();
        let root = chain.last().cloned().unwrap_or_default();
        SpaceEntry {
            id: id.to_string(),
            kind: sp.kind,
            name: sp.name.clone(),
            by: sp.by.clone(),
            created_at: sp.created_at,
            seq: sp.section.seq,
            parent: sp.parent.clone().filter(|_| self.places(id, person)),
            owner: if root.starts_with("p-") { format!("m-{}", &root[2..]) } else { String::new() },
            members: sp.members.iter().cloned().collect(),
            agents: Vec::new(),
            above: above.into_iter().collect(),
            deleted_at: sp.deleted_at,
        }
    }

    /// What a poll lists for `person`: every space they can open, and the
    /// deleted ones they can restore — the shares that sat in a section
    /// they can open, and the private libraries they are in.
    fn listed(&self, person: &str) -> Vec<SpaceEntry> {
        self.spaces
            .iter()
            .filter(|(id, sp)| match sp.deleted_at {
                None => self.opens(id, person),
                Some(_) if sp.kind == SpaceKind::Team => sp.members.contains(person),
                Some(_) => sp.parent.as_ref().is_some_and(|p| self.opens(p, person)),
            })
            .map(|(id, _)| self.entry(id, person))
            .collect()
    }

    /// A share and every share beneath it.
    fn beneath(&self, id: &str) -> Vec<String> {
        let mut out = vec![id.to_string()];
        let mut at = 0;
        while at < out.len() {
            let parent = out[at].clone();
            out.extend(self.spaces.iter().filter(|(_, sp)| sp.parent.as_deref() == Some(parent.as_str())).map(|(id, _)| id.clone()));
            at += 1;
        }
        out
    }

    /// Say where the share `id` sits in the section `parent`, as the worker
    /// does when a share is made or moved (mounts.ts).
    fn set_mount(&mut self, parent: &str, id: &str, dir: &str, was: Option<String>, by: &str) {
        let Some(sp) = self.spaces.get_mut(parent) else { return };
        let now = sp.section.manifest.mounts.get(id);
        let was = was.or_else(|| now.and_then(|m| m.was.clone()));
        let rev = now.map(|m| m.rev).unwrap_or(0) + 1;
        sp.section.manifest.mounts.insert(id.to_string(), Mount { dir: dir.to_string(), rev, by: by.to_string(), was });
        sp.section.seq += 1;
    }

    /// Every public address a section holds, for the domain-wide registry:
    /// (space id, slug), `""` for the shared workspace.
    fn addresses(&self) -> Vec<(String, String)> {
        let shared = self.shared.manifest.public.keys().map(|slug| (String::new(), slug.clone()));
        let spaces = self
            .spaces
            .iter()
            .flat_map(|(id, sp)| sp.section.manifest.public.keys().map(move |slug| (id.clone(), slug.clone())));
        shared.chain(spaces).collect()
    }
}

type SharedWorker = Arc<Mutex<FakeWorker>>;

/// A worker set up the way every domain is: Ada traded the domain's key for
/// her first device's sign-in (`OWNER_TOKEN`), which made her the superadmin.
fn fake_worker() -> SharedWorker {
    let be = Arc::new(Mutex::new(FakeWorker {
        worker_version: MINIMUM_WORKER,
        limits: Some(free_limits()),
        ..Default::default()
    }));
    trade_key(&be, OWNER_TOKEN, "ada@example.com", "Ada");
    be
}

/// The Free plan's numbers, as cloud-worker/src/limits.ts has them.
fn free_limits() -> Limits {
    Limits {
        plan: Plan::Free,
        cap: Some(100_000),
        bulk_per_second: 4.0,
        device_bulk: Some(10_000),
        device_ceiling: 15_000,
        fleet_bulk_waits: Some(60_000),
        fleet_slow: Some(85_000),
        cli_daily: 5_000,
        many_new: 200,
        drive: None,
        fleet_today: Some(0),
    }
}

/// Somebody trading a fresh key with their address: the person — made if
/// new — an owner, the one the `superadmin` row names, and `token` their
/// first device's sign-in.
fn trade_key(be: &SharedWorker, token: &str, email: &str, name: &str) -> MemberRecord {
    let mut b = be.lock().unwrap();
    let email = email.trim().to_lowercase();
    let id = FakeRemote::mint_id(&mut b, "m");
    let member = b.members.entry(email.clone()).or_insert(MemberRecord {
        id,
        email,
        created_at: now_ms(),
        last_seen_at: Some(now_ms()),
        ..Default::default()
    });
    member.name = name.to_string();
    member.role = "owner".into();
    let named = member.clone();
    b.superadmin = Some(named.id.clone());
    b.superadmin_token = Some(token.to_string());
    MemberRecord { role: "superadmin".into(), ..named }
}

/// Somebody on the workspace who has not signed in anywhere yet: a row in
/// the directory, nothing more.
fn add_person(be: &SharedWorker, email: &str, name: &str) -> MemberRecord {
    let mut b = be.lock().unwrap();
    let id = FakeRemote::mint_id(&mut b, "m");
    let member = MemberRecord {
        id,
        email: email.to_string(),
        name: name.to_string(),
        role: "member".into(),
        created_at: now_ms(),
        ..Default::default()
    };
    b.members.insert(email.to_string(), member.clone());
    member
}

/// The superadmin, as the People list shows them.
fn superadmin(be: &SharedWorker) -> MemberRecord {
    let b = be.lock().unwrap();
    let id = b.superadmin.clone().expect("a superadmin");
    let member = b.members.values().find(|m| m.id == id).cloned().expect("the superadmin's row");
    MemberRecord { role: "superadmin".into(), ..member }
}

#[derive(Clone)]
struct FakeRemote {
    be: SharedWorker,
    device_id: String,
    /// The bearer this device speaks with — the superadmin's first device
    /// unless a test says otherwise, which is what most of them are.
    token: String,
    /// The space the sync calls are aimed at (`Remote::space`); None for the
    /// shared workspace.
    space: Option<String>,
    /// This device's count, as `HttpRemote` keeps it.
    usage: Usage,
}

impl FakeRemote {
    fn new(be: &SharedWorker, device_id: &str) -> Self {
        Self::with_token(be, device_id, OWNER_TOKEN)
    }

    /// A device holding a token somebody redeemed.
    fn with_token(be: &SharedWorker, device_id: &str, token: &str) -> Self {
        FakeRemote {
            be: be.clone(),
            device_id: device_id.to_string(),
            token: token.to_string(),
            space: None,
            usage: Usage::default(),
        }
    }

    /// The section this remote is aimed at, behind the gate the worker puts
    /// before a space: somebody not in it is told it is not there, exactly
    /// as for an id nobody has.
    fn section<'a>(&self, b: &'a mut FakeWorker, caller: Caller) -> RemoteResult<&'a mut Section> {
        let Some(id) = &self.space else { return Ok(&mut b.shared) };
        let me = self.member_id(b, caller);
        if !b.opens(id, &me) {
            return Err(RemoteError::NotFound);
        }
        Ok(&mut b.spaces.get_mut(id).expect("the space").section)
    }

    /// The same section for the routes this fake does not gate (the deletes
    /// a sweep makes): nothing, when the space is gone.
    fn section_ungated<'a>(&self, b: &'a mut FakeWorker) -> Option<&'a mut Section> {
        match &self.space {
            None => Some(&mut b.shared),
            Some(id) => b.spaces.get_mut(id).map(|space| &mut space.section),
        }
    }

    fn check_offline(&self) -> RemoteResult<()> {
        let mut be = self.be.lock().unwrap();
        be.requests += 1;
        if be.offline {
            return Err(RemoteError::Offline("fake worker down".into()));
        }
        // Reached the domain: counted, as `HttpRemote::auth` counts it.
        self.usage.count();
        if let Some(said) = &be.too_old {
            return Err(RemoteError::TooOld(said.clone()));
        }
        if be.daily_limit {
            return Err(RemoteError::DailyLimit);
        }
        if be.slowed > 0 {
            be.slowed -= 1;
            return Err(RemoteError::Slowed(60));
        }
        if be.cut_off > 0 {
            be.cut_off -= 1;
            return Err(RemoteError::CutOff);
        }
        Ok(())
    }

    /// Offline, then the bearer. Every gated route goes through here, so a
    /// token nobody minted is refused everywhere at once. A token's role is
    /// read off its person's row each time, so a change of role lands on
    /// that Mac's very next call.
    fn ready(&self) -> RemoteResult<Caller> {
        self.check_offline()?;
        let be = self.be.lock().unwrap();
        if be.says_removed_to_all {
            return Err(RemoteError::Removed);
        }
        if be.superadmin_token.as_deref() == Some(self.token.as_str()) {
            return Ok(Caller::Superadmin);
        }
        if let Some(held) = be.tokens.get(&self.token) {
            if be.superadmin.as_deref() == Some(held.member_id.as_str()) {
                return Ok(Caller::Superadmin);
            }
            let owner = be.members.get(&held.email).is_some_and(|m| m.role == "owner");
            return Ok(if owner { Caller::Owner } else { Caller::Member });
        }
        if be.removed.contains(&self.token) {
            return Err(RemoteError::Removed);
        }
        Err(RemoteError::Unauthorized)
    }

    /// The routes an owner's role holds: invites, removals, roles.
    fn owner_only(&self) -> RemoteResult<Caller> {
        match self.ready()? {
            Caller::Member => Err(RemoteError::Forbidden),
            owner => Ok(owner),
        }
    }

    /// The routes only the superadmin holds: bind and wipe.
    fn superadmin_only(&self) -> RemoteResult<Caller> {
        match self.ready()? {
            Caller::Superadmin => Ok(Caller::Superadmin),
            _ => Err(RemoteError::Forbidden),
        }
    }

    /// The member id behind this bearer, off its token — or, for the
    /// superadmin's first device, the person the `superadmin` row names.
    /// Asked only of a caller `ready` let in, which always has one.
    fn member_id(&self, be: &FakeWorker, _caller: Caller) -> String {
        if be.superadmin_token.as_deref() == Some(self.token.as_str()) {
            return be.superadmin.clone().expect("a superadmin to have traded the key");
        }
        be.tokens.get(&self.token).map(|t| t.member_id.clone()).expect("a token ready() let in")
    }

    /// The next `<prefix>-<n>` id this fake hands out.
    fn mint_id(be: &mut FakeWorker, prefix: &str) -> String {
        be.next_id += 1;
        format!("{}-{:08x}", prefix, be.next_id)
    }
}

impl Remote for FakeRemote {
    fn usage(&self) -> &Usage {
        &self.usage
    }

    fn meta(&self) -> impl std::future::Future<Output = RemoteResult<Meta>> + Send {
        let this = self.clone();
        async move {
            let caller = this.ready()?;
            let mut b = this.be.lock().unwrap();
            b.meta_calls += 1;
            // Identity, the way the worker answers it: off the row the token
            // resolved to.
            let id = this.member_id(&b, caller);
            let me = b.members.values().find(|m| m.id == id).cloned().unwrap_or_default();
            let you = Some(Identity {
                role: caller.role().into(),
                can: caller.can(),
                token_id: b.tokens.get(&this.token).map(|t| t.id.clone()).unwrap_or_else(|| FIRST_DEVICE.into()),
                member_id: id,
                email: Some(me.email),
                name: me.name,
            });
            let superadmin = b
                .members
                .values()
                .find(|m| b.superadmin.as_deref() == Some(m.id.as_str()))
                .map(|m| Person { id: m.id.clone(), name: m.name.clone(), ..Default::default() });
            // People — the removed among them, marked — then agents with whose they are (every agent here is
            // the superadmin's) — `listDirectory` (cloud-worker/src/members.ts).
            let people = b
                .members
                .values()
                .map(|m| Person { id: m.id.clone(), name: m.name.clone(), ..Default::default() })
                .chain(b.gone.iter().map(|(id, name)| Person { id: id.clone(), name: name.clone(), gone: true, ..Default::default() }))
                .chain(b.agents.iter().map(|(id, name)| Person {
                    id: id.clone(),
                    name: name.clone(),
                    person: b.superadmin.clone(),
                    webhook: b.superadmin.as_ref() == you.as_ref().map(|you| &you.member_id) && b.hooked.contains(id),
                    ..Default::default()
                }))
                .collect();
            let limits = b.limits.clone();
            let push = (!b.no_push).then_some(!b.push_off);
            // The same on every domain, connected or not (src/integrations.ts).
            let integrations = vec![Person { id: "x-fireflies".into(), name: "Fireflies".into(), ..Default::default() }];
            Ok(Meta { version: b.worker_version, workspace: b.bound.clone(), you, superadmin, people, integrations, limits, push })
        }
    }

    fn bind(&self, name: &str, device_name: &str) -> impl std::future::Future<Output = RemoteResult<Bound>> + Send {
        let this = self.clone();
        let name = name.to_string();
        let device_name = device_name.to_string();
        async move {
            this.superadmin_only()?;
            let mut b = this.be.lock().unwrap();
            if let Some(w) = &b.bound {
                return Err(RemoteError::AlreadyBound(w.clone()));
            }
            // A list of its own, which no device read before.
            b.manifest = Manifest { name: name.clone(), ..Default::default() };
            b.seq += 1;
            b.history.clear();
            let record = WorkspaceRecord {
                id: format!("w-{}", b.seq),
                name,
                created_at: "2026-09-03T00:00:00Z".into(),
                created_by: CreatedBy { device_id: Some(this.device_id.clone()), device_name },
            };
            b.bound = Some(record.clone());
            Ok(Bound { workspace: record })
        }
    }

    fn poll(&self, beat: Option<&Beat>) -> impl std::future::Future<Output = RemoteResult<PollResponse>> + Send {
        let this = self.clone();
        let beat = beat.cloned();
        async move {
            let caller = this.ready()?;
            let mut b = this.be.lock().unwrap();
            b.polls.push(beat.clone());
            if b.d1_down {
                return Ok(PollResponse {
                    seq: b.seq,
                    presence: BTreeMap::new(),
                    leases: None,
                    spaces: None,
                    notifications: None,
                    limits: b.limits.clone().map(|l| Limits { fleet_today: None, ..l }),
                });
            }
            let now = now_ms();
            let me = this.device_id.clone();
            // Whose Mac it is, the way the worker decides: off the token.
            let member_id = this.member_id(&b, caller);
            // The spaces this person can open: what they may see a path in.
            let mine: BTreeSet<String> = b.spaces.keys().filter(|id| b.opens(id, &member_id)).cloned().collect();
            match beat {
                None => {}
                Some(Beat::Leave) => {
                    b.presence.remove(&me);
                    b.leases.retain(|_, l| l.device_id != me);
                }
                Some(Beat::Here { name, space, path, take, ttl }) => {
                    // A beat naming a space this person is not in is a beat
                    // with no path.
                    let (space, path) = match space {
                        Some(id) if !mine.contains(&id) => (None, None),
                        other => (other, path),
                    };
                    b.presence.insert(
                        me.clone(),
                        PresenceEntry {
                            member_id: member_id.clone(),
                            name: name.clone(),
                            path: path.clone(),
                            space: space.clone().filter(|_| path.is_some()),
                            ts: now,
                        },
                    );
                    // One row per document: the key is its space and its path
                    // — the path alone, in the shared workspace.
                    let row = path.as_deref().map(|p| match &space {
                        None => lease_key(p),
                        Some(id) => format!("{}\u{0}{}", id, lease_key(p)),
                    });
                    b.leases.retain(|k, l| l.device_id != me || Some(k) == row.as_ref());
                    if let (Some(row), Some(path)) = (row, path) {
                        let free =
                            b.leases.get(&row).map(|l| l.device_id == me || l.until <= now || take).unwrap_or(true);
                        if free {
                            b.leases.insert(
                                row,
                                LeaseEntry {
                                    path: lease_key(&path),
                                    space,
                                    device_id: me,
                                    member_id: member_id.clone(),
                                    name,
                                    until: now + ttl.clamp(90_000, 900_000),
                                },
                            );
                        }
                    }
                }
            }
            let seen = |space: &Option<String>| space.as_ref().map(|id| mine.contains(id)).unwrap_or(true);
            let leases = Some(b.leases.values().filter(|l| l.until > now && seen(&l.space)).cloned().collect());
            let presence = b
                .presence
                .iter()
                .map(|(id, e)| {
                    let mut e = e.clone();
                    if !seen(&e.space) {
                        (e.space, e.path) = (None, None);
                    }
                    (id.clone(), e)
                })
                .collect();
            let spaces = Some(b.listed(&member_id));
            let notifications = Some(b.unread_of(&member_id));
            let limits = b.limits.clone();
            Ok(PollResponse { seq: b.seq, presence, leases, spaces, notifications, limits })
        }
    }

    /* ----- notifications ----- */

    fn notifications(
        &self,
        before: Option<&str>,
    ) -> impl std::future::Future<Output = RemoteResult<NotificationsPage>> + Send {
        let this = self.clone();
        // A page's `next`: where it ended, as `<at>.<id>`.
        let before = before.map(|cursor| {
            let (at, id) = cursor.split_once('.').expect("a page's next");
            (at.parse::<u64>().expect("a time"), id.to_string())
        });
        async move {
            let caller = this.ready()?;
            let b = this.be.lock().unwrap();
            if b.d1_down {
                return Err(RemoteError::Other("the domain's database isn't answering — try again in a moment".into()));
            }
            let me = this.member_id(&b, caller);
            let rows: Vec<&Told> = b
                .told_to(&me)
                .into_iter()
                .filter(|t| before.as_ref().is_none_or(|(at, id)| (t.at, &t.id) < (*at, id)))
                .collect();
            let page = &rows[..rows.len().min(50)];
            Ok(NotificationsPage {
                notifications: page
                    .iter()
                    .map(|t| NotificationRecord {
                        id: t.id.clone(),
                        kind: serde_json::to_value(t.kind).unwrap().as_str().unwrap().to_string(),
                        actor: t.actor.clone(),
                        space: t.space.clone(),
                        file: match (t.kind, b.drive_shares.get(&t.space)) {
                            (NotificationKind::Shared, Some((_, file))) => file.clone(),
                            _ => t.file.clone(),
                        },
                        drive: match (t.kind, b.drive_shares.get(&t.space)) {
                            (NotificationKind::Shared, Some((_, file))) => Some(if file.is_some() { "file" } else { "folder" }.to_string()),
                            _ => None,
                        },
                        name: match t.kind {
                            NotificationKind::Unowned => b.spaces.get(&t.space).map(|sp| sp.name.clone()),
                            NotificationKind::Shared => b.drive_shares.get(&t.space).map(|(name, _)| name.clone()),
                            // A Drive mention's file, by the name the worker reads from drive_files.
                            _ => t.file.as_ref().and_then(|f| b.drive_names.get(f).cloned()),
                        },
                        tag: t.tag.clone(),
                        trouble: t.trouble.clone(),
                        at: t.at,
                        read: t.read,
                    })
                    .collect(),
                unread: b.unread_of(&me).unread,
                next: page.last().filter(|_| rows.len() > page.len()).map(|t| format!("{}.{}", t.at, t.id)),
            })
        }
    }

    fn read_notifications(&self, ids: Option<&[String]>) -> impl std::future::Future<Output = RemoteResult<u32>> + Send {
        let this = self.clone();
        let ids = ids.map(<[String]>::to_vec);
        async move {
            let caller = this.ready()?;
            let mut b = this.be.lock().unwrap();
            let me = this.member_id(&b, caller);
            // Every one shown, or the ones named: never somebody else's.
            let marked: Vec<String> = match ids {
                None => b.told_to(&me).into_iter().map(|t| t.id.clone()).collect(),
                Some(ids) => ids,
            };
            for t in b.told.iter_mut().filter(|t| t.member == me && marked.contains(&t.id)) {
                t.read = true;
            }
            Ok(b.unread_of(&me).unread)
        }
    }

    /// `postTag` (cloud-worker/src/webhooks.ts): an agent is called once for
    /// a tag, however often it is said.
    fn tag_agent(&self, agent: &str, tag: &NewAgentTag) -> impl std::future::Future<Output = RemoteResult<AgentTag>> + Send {
        let (this, agent, tag) = (self.clone(), agent.to_string(), tag.clone());
        async move {
            this.ready()?;
            let mut b = this.be.lock().unwrap();
            if !b.tag_failures.is_empty() {
                return Err(b.tag_failures.remove(0));
            }
            if !b.hooked.contains(&agent) {
                return Err(RemoteError::Other("That agent has no webhook, so nothing can call it.".into()));
            }
            let same = |(who, said, _): &&(String, NewAgentTag, AgentTag)| {
                (who, &said.file, &said.thread, said.comment) == (&agent, &tag.file, &tag.thread, tag.comment)
            };
            if let Some((_, _, told)) = b.agent_tags.iter().find(same) {
                return Ok(told.clone());
            }
            let told = AgentTag {
                agent: agent.clone(),
                thread: tag.thread.clone(),
                comment: tag.comment,
                state: "sent".into(),
                why: None,
                at: now_ms(),
            };
            b.agent_tags.push((agent, tag, told.clone()));
            Ok(told)
        }
    }

    fn agent_tags(&self, space: &str, file: &str) -> impl std::future::Future<Output = RemoteResult<Vec<AgentTag>>> + Send {
        let (this, space, file) = (self.clone(), space.to_string(), file.to_string());
        async move {
            this.ready()?;
            let b = this.be.lock().unwrap();
            Ok(b.agent_tags.iter().filter(|(_, tag, _)| (&tag.space, &tag.file) == (&space, &file)).map(|(_, _, told)| told.clone()).collect())
        }
    }

    /// `tellMentioned` (cloud-worker/src/notifications.ts): each person who
    /// can open the document's section is told, never the writer nor
    /// anybody removed; and one told by the same writer of the same
    /// document, with that row unread, has it moved to now.
    fn tell_mentioned(&self, items: &[Mentioned]) -> impl std::future::Future<Output = RemoteResult<()>> + Send {
        let this = self.clone();
        let items = items.to_vec();
        async move {
            let caller = this.ready()?;
            let mut b = this.be.lock().unwrap();
            b.mention_requests.push(items.clone());
            if b.fail_mentions > 0 {
                b.fail_mentions -= 1;
                return Err(RemoteError::Offline("the connection dropped".into()));
            }
            if b.d1_down {
                return Err(RemoteError::Other("the domain's database isn't answering — try again in a moment".into()));
            }
            assert!(!items.is_empty() && items.len() <= 20, "the worker takes 1 to 20 documents: {}", items.len());
            let me = this.member_id(&b, caller);
            for item in &items {
                if !item.space.is_empty() && !b.opens(&item.space, &me) {
                    continue; // not the writer's to speak of
                }
                for person in &item.people {
                    let here = b.members.values().any(|m| m.id == *person) && !b.gone.contains_key(person);
                    if *person == me || !here || !(item.space.is_empty() || b.opens(&item.space, person)) {
                        continue;
                    }
                    let now = now_ms().max(b.told.iter().map(|t| t.at + 1).max().unwrap_or(0));
                    let same = b.told.iter_mut().find(|t| {
                        !t.read
                            && t.kind == NotificationKind::Mention
                            && t.actor == me
                            && t.member == *person
                            && t.space == item.space
                            && t.file.as_deref() == Some(item.file.as_str())
                    });
                    match same {
                        Some(row) => row.at = now,
                        None => b.tell(person, NotificationKind::Mention, &me, &item.space, Some(&item.file)),
                    }
                }
                // A person put in a tag: a row of its own per tag, the same
                // rules for who is told.
                for Tagged { tag, person } in &item.tagged {
                    let here = b.members.values().any(|m| m.id == *person) && !b.gone.contains_key(person);
                    if *person == me || !here || !(item.space.is_empty() || b.opens(&item.space, person)) {
                        continue;
                    }
                    let now = now_ms().max(b.told.iter().map(|t| t.at + 1).max().unwrap_or(0));
                    let same = b.told.iter_mut().find(|t| {
                        !t.read
                            && t.kind == NotificationKind::Tagged
                            && t.actor == me
                            && t.member == *person
                            && t.space == item.space
                            && t.file.as_deref() == Some(item.file.as_str())
                            && t.tag.as_deref() == Some(tag.as_str())
                    });
                    match same {
                        Some(row) => row.at = now,
                        None => {
                            b.tell(person, NotificationKind::Tagged, &me, &item.space, Some(&item.file));
                            b.told.last_mut().expect("the row told").tag = Some(tag.clone());
                        }
                    }
                }
            }
            Ok(())
        }
    }

    /// A row per sign-in, replaced when its device says so again; an address
    /// is one sign-in's (`handlePush`, cloud-worker/src/push.ts).
    fn note_history(&self, space: &str, file: &str) -> impl std::future::Future<Output = RemoteResult<NoteHistory>> + Send {
        let this = self.clone();
        let at = (space.to_string(), file.to_string());
        async move {
            this.ready()?;
            let b = this.be.lock().unwrap();
            b.note_histories.get(&at).cloned().ok_or(RemoteError::NotFound)
        }
    }

    fn name_version(
        &self,
        space: &str,
        file: &str,
        rev: u64,
        name: Option<&str>,
    ) -> impl std::future::Future<Output = RemoteResult<()>> + Send {
        let this = self.clone();
        let (at, name) = ((space.to_string(), file.to_string()), name.map(String::from));
        async move {
            this.ready()?;
            let mut b = this.be.lock().unwrap();
            let history = b.note_histories.get_mut(&at).ok_or(RemoteError::NotFound)?;
            history.versions.iter_mut().find(|v| v.rev == rev).ok_or(RemoteError::NotFound)?.name = name;
            Ok(())
        }
    }

    fn push_sign_up(&self, sign_up: &SignUp) -> impl std::future::Future<Output = RemoteResult<()>> + Send {
        let this = self.clone();
        let sign_up = sign_up.clone();
        async move {
            this.ready()?;
            let mut b = this.be.lock().unwrap();
            b.push_requests += 1;
            if b.no_push {
                return Err(RemoteError::NotFound);
            }
            if b.d1_down {
                return Err(RemoteError::Other("the domain's database isn't answering — try again in a moment".into()));
            }
            b.push.retain(|_, held| held.address != sign_up.address);
            b.push.insert(this.token.clone(), sign_up);
            Ok(())
        }
    }

    fn push_sign_off(&self) -> impl std::future::Future<Output = RemoteResult<()>> + Send {
        let this = self.clone();
        async move {
            this.ready()?;
            let mut b = this.be.lock().unwrap();
            b.push_requests += 1;
            if b.no_push {
                return Err(RemoteError::NotFound);
            }
            if b.d1_down {
                return Err(RemoteError::Other("the domain's database isn't answering — try again in a moment".into()));
            }
            b.push.remove(&this.token);
            Ok(())
        }
    }

    /* ----- spaces ----- */

    fn space(&self, id: &str) -> Self {
        FakeRemote { space: Some(id.to_string()), ..self.clone() }
    }

    fn ensure_private(&self) -> impl std::future::Future<Output = RemoteResult<SpaceEntry>> + Send {
        let this = self.clone();
        async move {
            let caller = this.ready()?;
            let mut b = this.be.lock().unwrap();
            let me = this.member_id(&b, caller);
            // After its person's id, so it cannot be made twice.
            let id = format!("p-{}", &me[2..]);
            b.spaces.entry(id.clone()).or_insert_with(|| FakeSpace {
                kind: SpaceKind::Private,
                name: "My files".into(),
                by: me.clone(),
                created_at: now_ms(),
                parent: None,
                deleted_at: None,
                members: BTreeSet::from([me.clone()]),
                section: Section { manifest: Manifest { name: "My files".into(), ..Default::default() }, ..Default::default() },
            });
            Ok(b.entry(&id, &me))
        }
    }

    fn create_space(&self, share: &NewShare) -> impl std::future::Future<Output = RemoteResult<SpaceEntry>> + Send {
        let this = self.clone();
        let share = share.clone();
        async move {
            let caller = this.ready()?;
            let mut b = this.be.lock().unwrap();
            let me = this.member_id(&b, caller);
            // In a section its maker can open, that holds folders.
            if !b.opens(&share.parent, &me) || b.spaces[&share.parent].kind == SpaceKind::Document {
                return Err(RemoteError::NotFound);
            }
            // Only people already here: one stranger and nothing is made.
            if share.members.iter().any(|id| !b.members.values().any(|m| &m.id == id)) {
                return Err(RemoteError::Other("only people in this workspace can be added".into()));
            }
            let people = share.members.iter().filter(|m| **m != me).cloned();
            // Whoever is newly on it is told, unless they could open it
            // already through the section it sits in.
            let on_it: BTreeSet<String> = b.spaces.get(&share.id).map(|sp| sp.members.clone()).unwrap_or_default();
            let news: Vec<String> =
                people.clone().filter(|m| !on_it.contains(m) && !b.opens(&share.parent, m)).collect();
            match b.spaces.get_mut(&share.id) {
                // The same id from its maker again is the same share.
                Some(there) if there.by == me && there.kind == share.kind && there.parent.as_deref() == Some(share.parent.as_str()) && there.deleted_at.is_none() => {
                    there.members.extend(people);
                }
                Some(_) => return Err(RemoteError::IdTaken),
                None => {
                    b.set_mount(&share.parent, &share.id, &share.dir, Some(share.was.clone()), &me);
                    let space = FakeSpace {
                        kind: share.kind,
                        name: share.name.clone(),
                        by: me.clone(),
                        created_at: now_ms(),
                        parent: Some(share.parent.clone()),
                        deleted_at: None,
                        members: people.collect(),
                        section: Section { manifest: Manifest { name: share.name.clone(), ..Default::default() }, ..Default::default() },
                    };
                    b.spaces.insert(share.id.clone(), space);
                }
            }
            for person in news {
                b.tell(&person, NotificationKind::Shared, &me, &share.id, None);
            }
            Ok(b.entry(&share.id, &me))
        }
    }

    fn create_library(&self, library: &NewLibrary) -> impl std::future::Future<Output = RemoteResult<SpaceEntry>> + Send {
        let this = self.clone();
        let library = library.clone();
        async move {
            let caller = this.ready()?;
            let mut b = this.be.lock().unwrap();
            let me = this.member_id(&b, caller);
            if library.members.iter().any(|id| !b.members.values().any(|m| &m.id == id)) {
                return Err(RemoteError::Other("only people in this workspace can be added".into()));
            }
            if let Some(refused) = b.library_name_refused(&library.id, &library.name, &me) {
                return Err(refused);
            }
            let people: BTreeSet<String> = library.members.iter().filter(|m| **m != me).cloned().collect();
            let on_it: BTreeSet<String> = b.spaces.get(&library.id).map(|sp| sp.members.clone()).unwrap_or_default();
            match b.spaces.get_mut(&library.id) {
                // The same id from its maker again is the same library.
                Some(there) if there.by == me && there.kind == SpaceKind::Team && there.deleted_at.is_none() => {
                    there.members.extend(people.iter().cloned());
                }
                Some(_) => return Err(RemoteError::IdTaken),
                None => {
                    let mut members = people.clone();
                    members.insert(me.clone());
                    let space = FakeSpace {
                        kind: SpaceKind::Team,
                        name: library.name.clone(),
                        by: me.clone(),
                        created_at: now_ms(),
                        parent: None,
                        deleted_at: None,
                        members,
                        section: Section {
                            manifest: Manifest { name: library.name.clone(), ..Default::default() },
                            ..Default::default()
                        },
                    };
                    b.spaces.insert(library.id.clone(), space);
                }
            }
            for person in people.iter().filter(|m| !on_it.contains(*m)) {
                b.tell(person, NotificationKind::Shared, &me, &library.id, None);
            }
            Ok(b.entry(&library.id, &me))
        }
    }

    fn move_space(
        &self,
        id: &str,
        parent: &str,
        dir: &str,
    ) -> impl std::future::Future<Output = RemoteResult<SpaceEntry>> + Send {
        let this = self.clone();
        let (id, parent, dir) = (id.to_string(), parent.to_string(), dir.to_string());
        async move {
            let caller = this.ready()?;
            let mut b = this.be.lock().unwrap();
            let me = this.member_id(&b, caller);
            if !b.opens(&id, &me) {
                return Err(RemoteError::NotFound);
            }
            if b.spaces[&id].kind == SpaceKind::Team {
                return Err(RemoteError::Other(
                    "A private library sits at the top of the workspace, beside Library: it is not moved into a folder.".into(),
                ));
            }
            if !b.places(&id, &me) {
                return Err(RemoteError::Forbidden);
            }
            if !b.opens(&parent, &me) {
                return Err(RemoteError::NotFound);
            }
            if b.chain(&parent).contains(&id) || b.spaces[&parent].kind == SpaceKind::Document {
                return Err(RemoteError::Other("A folder cannot be moved inside itself.".into()));
            }
            let old = b.spaces[&id].parent.clone();
            if old.as_deref() != Some(parent.as_str()) {
                b.set_mount(&parent, &id, &dir, None, &me);
                b.spaces.get_mut(&id).expect("the space").parent = Some(parent);
                if let Some(old) = old.and_then(|old| b.spaces.get_mut(&old)) {
                    old.section.manifest.mounts.remove(&id);
                    old.section.seq += 1;
                }
            }
            Ok(b.entry(&id, &me))
        }
    }

    fn add_space_member(
        &self,
        id: &str,
        member: &str,
    ) -> impl std::future::Future<Output = RemoteResult<SpaceEntry>> + Send {
        let this = self.clone();
        let (id, member) = (id.to_string(), member.to_string());
        async move {
            let caller = this.ready()?;
            let mut b = this.be.lock().unwrap();
            let me = this.member_id(&b, caller);
            let here = b.members.values().any(|m| m.id == member);
            if !b.opens(&id, &me) || b.spaces[&id].kind == SpaceKind::Private {
                return Err(RemoteError::NotFound);
            }
            if !here {
                return Err(RemoteError::NotFound);
            }
            if !b.opens(&id, &member) {
                b.tell(&member, NotificationKind::Shared, &me, &id, None);
            }
            b.spaces.get_mut(&id).expect("the space").members.insert(member);
            Ok(b.entry(&id, &me))
        }
    }

    fn remove_space_member(
        &self,
        id: &str,
        member: &str,
    ) -> impl std::future::Future<Output = RemoteResult<()>> + Send {
        let this = self.clone();
        let (id, member) = (id.to_string(), member.to_string());
        async move {
            let caller = this.ready()?;
            let mut b = this.be.lock().unwrap();
            let me = this.member_id(&b, caller);
            if !b.opens(&id, &me) || b.spaces[&id].kind == SpaceKind::Private {
                return Err(RemoteError::NotFound);
            }
            if !b.spaces[&id].members.contains(&member) {
                return Err(if b.places(&id, &member) {
                    RemoteError::Other(
                        "They can open the folder this sits in, and nothing in a folder is kept from that folder's people.".into(),
                    )
                } else {
                    RemoteError::NotFound
                });
            }
            if b.spaces[&id].kind == SpaceKind::Team && b.spaces[&id].members.len() == 1 {
                return Err(RemoteError::Other(
                    "A private library always has somebody in it, so its last person cannot leave. Add somebody else first, or delete the library.".into(),
                ));
            }
            b.spaces.get_mut(&id).expect("the space").members.remove(&member);
            // Shared with them again, they are told again.
            b.told.retain(|t| !(t.kind == NotificationKind::Shared && t.space == id && t.member == member));
            Ok(())
        }
    }

    fn delete_space(&self, id: &str) -> impl std::future::Future<Output = RemoteResult<DeleteRound>> + Send {
        let this = self.clone();
        let id = id.to_string();
        async move {
            let caller = this.ready()?;
            let mut b = this.be.lock().unwrap();
            let me = this.member_id(&b, caller);
            if !b.opens(&id, &me) || b.spaces[&id].kind == SpaceKind::Private {
                return Err(RemoteError::NotFound);
            }
            if !b.manages(&id, &me) {
                return Err(RemoteError::Forbidden);
            }
            let beneath = b.beneath(&id);
            let holds = beneath.len() > 1 || !b.spaces[&id].section.manifest.files.is_empty();
            if holds {
                // Kept: it and what sat in it, to be restored whole.
                let now = now_ms();
                for one in &beneath {
                    let sp = b.spaces.get_mut(one).expect("the space");
                    sp.deleted_at.get_or_insert(now);
                }
                b.leases.retain(|_, l| !l.space.as_ref().is_some_and(|sp| beneath.contains(sp)));
                return Ok(DeleteRound { kept: true, remaining: false });
            }
            // It holds nothing: erased, in rounds, its rows last.
            let space = b.spaces.get_mut(&id).expect("the space");
            if !space.section.blobs.is_empty() {
                space.section.blobs.clear();
                return Ok(DeleteRound { kept: false, remaining: true });
            }
            let parent = space.parent.clone();
            b.spaces.remove(&id);
            if let Some(parent) = parent.and_then(|p| b.spaces.get_mut(&p)) {
                parent.section.manifest.mounts.remove(&id);
                parent.section.seq += 1;
            }
            b.leases.retain(|_, l| l.space.as_deref() != Some(id.as_str()));
            Ok(DeleteRound { kept: false, remaining: false })
        }
    }

    fn restore_space(&self, id: &str) -> impl std::future::Future<Output = RemoteResult<SpaceEntry>> + Send {
        let this = self.clone();
        let id = id.to_string();
        async move {
            let caller = this.ready()?;
            let mut b = this.be.lock().unwrap();
            let me = this.member_id(&b, caller);
            // By whoever can open the section it sat in; a private library by
            // any of its people.
            let at = b.spaces.get(&id).and_then(|sp| Some((sp.deleted_at?, sp.kind, sp.parent.clone(), sp.members.contains(&me))));
            let may = |(_, kind, parent, on_it): &(u64, SpaceKind, Option<String>, bool)| match kind {
                SpaceKind::Team => *on_it,
                _ => parent.as_ref().is_some_and(|parent| b.opens(parent, &me)),
            };
            let Some((when, ..)) = at.filter(may) else {
                return Err(RemoteError::NotFound);
            };
            for one in b.beneath(&id) {
                let sp = b.spaces.get_mut(&one).expect("the space");
                if sp.deleted_at == Some(when) {
                    sp.deleted_at = None;
                }
            }
            Ok(b.entry(&id, &me))
        }
    }

    fn unowned_libraries(&self) -> impl std::future::Future<Output = RemoteResult<Vec<UnownedLibrary>>> + Send {
        let this = self.clone();
        async move {
            this.superadmin_only()?;
            let b = this.be.lock().unwrap();
            let mut list: Vec<UnownedLibrary> = b
                .spaces
                .iter()
                .filter(|(id, _)| b.unowned(id))
                .map(|(id, sp)| UnownedLibrary {
                    id: id.clone(),
                    name: sp.name.clone(),
                    by: sp.by.clone(),
                    created_at: sp.created_at,
                    deleted_at: sp.deleted_at.unwrap_or_default(),
                })
                .collect();
            list.sort_by(|a, b| (a.deleted_at, &a.id).cmp(&(b.deleted_at, &b.id)));
            Ok(list)
        }
    }

    fn adopt_library(&self, id: &str) -> impl std::future::Future<Output = RemoteResult<SpaceEntry>> + Send {
        let this = self.clone();
        let id = id.to_string();
        async move {
            let caller = this.superadmin_only()?;
            let mut b = this.be.lock().unwrap();
            let me = this.member_id(&b, caller);
            if b.unowned(&id) {
                // Theirs now, and back with what was deleted with it
                // (`adoptTeam`, spaces.ts).
                let when = b.spaces[&id].deleted_at;
                b.spaces.get_mut(&id).expect("the space").members.insert(me.clone());
                for one in b.beneath(&id) {
                    let sp = b.spaces.get_mut(&one).expect("the space");
                    if sp.deleted_at == when {
                        sp.deleted_at = None;
                    }
                }
                b.told.retain(|t| !(t.kind == NotificationKind::Unowned && t.space == id));
            }
            // Asked twice, the second is answered the library as it now is.
            match b.spaces.get(&id) {
                Some(sp) if sp.kind == SpaceKind::Team && sp.deleted_at.is_none() && sp.members.contains(&me) => Ok(b.entry(&id, &me)),
                _ => Err(RemoteError::NotFound),
            }
        }
    }

    fn rename_space(&self, id: &str, name: &str) -> impl std::future::Future<Output = RemoteResult<()>> + Send {
        let this = self.clone();
        let (id, name) = (id.to_string(), name.to_string());
        async move {
            let caller = this.ready()?;
            let mut b = this.be.lock().unwrap();
            let me = this.member_id(&b, caller);
            if !b.opens(&id, &me) || !matches!(b.spaces[&id].kind, SpaceKind::Folder | SpaceKind::Team) {
                return Err(RemoteError::NotFound);
            }
            if b.spaces[&id].kind == SpaceKind::Team {
                if let Some(refused) = b.library_name_refused(&id, &name, &me) {
                    return Err(refused);
                }
            }
            b.spaces.get_mut(&id).expect("the space").name = name;
            Ok(())
        }
    }

    fn list_page(&self, since: u64, after: Option<&str>) -> impl std::future::Future<Output = RemoteResult<ListPage>> + Send {
        let this = self.clone();
        let after = after.map(String::from);
        async move {
            let caller = this.ready()?;
            let mut b = this.be.lock().unwrap();
            let library = this.space.is_none();
            let page = this.section(&mut b, caller)?.page(since, after.as_deref(), library);
            b.list_reads.push(this.space.clone().unwrap_or_default());
            if page.next.is_some() {
                if let Some(meanwhile) = b.between_pages.take() {
                    meanwhile(this.section(&mut b, caller)?);
                }
            }
            Ok(page)
        }
    }

    fn post_change(&self, change: &Change) -> impl std::future::Future<Output = RemoteResult<Stored>> + Send {
        let this = self.clone();
        let change = change.clone();
        async move {
            let caller = this.ready()?;
            let mut b = this.be.lock().unwrap();
            if let Some((path, text)) = b.save_while_sending.take() {
                std::fs::write(path, text).unwrap();
            }
            if b.fail_list_writes > 0 {
                b.fail_list_writes -= 1;
                return Err(RemoteError::Offline("cut short".into()));
            }
            b.list_writes += 1;
            if b.stale > 0 {
                b.stale -= 1;
                return Err(RemoteError::Conflict);
            }
            // The worker's check of the tag list (manifest.ts): one that
            // breaks the app's rules, or any in a space's change, is not
            // stored.
            if let Some(tags) = &change.tags {
                if let Some(problem) = list_problem(tags) {
                    return Err(RemoteError::Other(format!("invalid tags: {}", problem)));
                }
                if this.space.is_some() && !tags.is_empty() {
                    return Err(RemoteError::Other("The tags are the workspace's, kept with Library.".into()));
                }
            }
            // The address registry: a slug is one section's for the whole
            // domain, and a change naming another's is not stored.
            let here = this.space.clone().unwrap_or_default();
            let taken: Vec<String> = match &change.pages {
                Some(pages) => b
                    .addresses()
                    .into_iter()
                    .filter(|(holder, slug)| *holder != here && pages.contains_key(slug))
                    .map(|(_, slug)| slug)
                    .collect(),
                None => Vec::new(),
            };
            // Each file's making in every other section, by its id: the
            // earliest, as the worker's `made` takes it.
            let mut elsewhere: BTreeMap<String, Making> = BTreeMap::new();
            let others = std::iter::once((None, &b.shared)).chain(b.spaces.iter().map(|(id, s)| (Some(id), &s.section)));
            for (_, sec) in others.filter(|(id, _)| *id != this.space.as_ref()) {
                let live = sec.manifest.files.iter().filter_map(|(fid, f)| Some((fid, Making { made: f.made?, made_by: f.made_by.clone()? })));
                for (fid, m) in live.chain(sec.gone_made.iter().map(|(fid, g)| (fid, g.3.clone()))) {
                    if elsewhere.get(fid).is_none_or(|had| m.made < had.made) {
                        elsewhere.insert(fid.clone(), m);
                    }
                }
            }
            let sec = this.section(&mut b, caller)?;
            if !taken.is_empty() {
                return Err(RemoteError::Taken(taken));
            }
            if let Some(racer) = sec.racer.take() {
                sec.note();
                sec.manifest = racer;
                sec.seq += 1;
                sec.note();
            }
            let stored = sec.apply(&change, &elsewhere)?;
            let files = change.files.iter().filter(|r| r.hand).map(|r| format!("{}{}", if r.row.gone.is_some() { "-" } else { "" }, r.row.path));
            b.by_hand.extend(files.chain(change.folders.iter().map(|dir| format!("{dir}/"))));
            Ok(stored)
        }
    }

    fn get_blob(&self, file_id: &str, hash: &str) -> impl std::future::Future<Output = RemoteResult<Vec<u8>>> + Send {
        let this = self.clone();
        let key = (file_id.to_string(), hash.to_string());
        async move {
            let caller = this.ready()?;
            let mut b = this.be.lock().unwrap();
            b.blob_gets += 1;
            let sec = this.section(&mut b, caller)?;
            sec.blobs.get(&key).cloned().ok_or(RemoteError::NotFound)
        }
    }

    fn put_blob(
        &self,
        file_id: &str,
        hash: &str,
        bytes: Vec<u8>,
        _content_type: &str,
    ) -> impl std::future::Future<Output = RemoteResult<()>> + Send {
        let this = self.clone();
        let key = (file_id.to_string(), hash.to_string());
        async move {
            let caller = this.ready()?;
            let mut b = this.be.lock().unwrap();
            if let Some((path, text)) = b.save_while_sending.take() {
                std::fs::write(path, text).unwrap();
            }
            b.blob_puts += 1;
            this.section(&mut b, caller)?.blobs.entry(key).or_insert(bytes);
            Ok(())
        }
    }

    /* ----- the version store ----- */

    fn get_versions_index(
        &self,
    ) -> impl std::future::Future<Output = RemoteResult<Option<(VersionsIndex, String)>>> + Send {
        let this = self.clone();
        async move {
            let caller = this.ready()?;
            let mut b = this.be.lock().unwrap();
            let sec = this.section(&mut b, caller)?;
            Ok(sec.versions_index.clone().map(|i| (i, format!("v{}", sec.versions_etag))))
        }
    }

    fn put_versions_index(
        &self,
        base_etag: &str,
        index: &VersionsIndex,
    ) -> impl std::future::Future<Output = RemoteResult<String>> + Send {
        let this = self.clone();
        let base = base_etag.to_string();
        let index = index.clone();
        async move {
            let caller = this.ready()?;
            let mut b = this.be.lock().unwrap();
            let sec = this.section(&mut b, caller)?;
            // "Another device landed between your read and your write."
            if let Some(theirs) = sec.versions_racer.take() {
                sec.versions_index = Some(theirs);
                sec.versions_etag += 1;
                return Err(RemoteError::Conflict);
            }
            let current =
                if sec.versions_index.is_some() { format!("v{}", sec.versions_etag) } else { NO_INDEX.to_string() };
            if base != current {
                return Err(RemoteError::Conflict);
            }
            sec.versions_index = Some(index);
            sec.versions_etag += 1;
            Ok(format!("v{}", sec.versions_etag))
        }
    }

    fn get_version_snapshot(&self, id: &str) -> impl std::future::Future<Output = RemoteResult<Vec<u8>>> + Send {
        let this = self.clone();
        let id = id.to_string();
        async move {
            let caller = this.ready()?;
            let mut b = this.be.lock().unwrap();
            let sec = this.section(&mut b, caller)?;
            if sec.unreachable_snapshots.contains(&id) {
                return Err(RemoteError::Offline("fake blip".into()));
            }
            sec.version_snapshots.get(&id).cloned().ok_or(RemoteError::NotFound)
        }
    }

    fn put_version_snapshot(&self, id: &str, gz: Vec<u8>) -> impl std::future::Future<Output = RemoteResult<()>> + Send {
        let this = self.clone();
        let id = id.to_string();
        async move {
            let caller = this.ready()?;
            let mut b = this.be.lock().unwrap();
            // Immutable and create-only, exactly as the worker stores them.
            this.section(&mut b, caller)?.version_snapshots.entry(id).or_insert(gz);
            Ok(())
        }
    }

    fn delete_version_snapshot(&self, id: &str) -> impl std::future::Future<Output = RemoteResult<()>> + Send {
        let this = self.clone();
        let id = id.to_string();
        async move {
            let mut b = this.be.lock().unwrap();
            b.requests += 1;
            if let Some(sec) = this.section_ungated(&mut b) {
                sec.version_snapshots.remove(&id);
            }
            Ok(())
        }
    }

    fn list_version_blobs(
        &self,
        cursor: Option<&str>,
    ) -> impl std::future::Future<Output = RemoteResult<(Vec<(String, u64)>, Option<String>)>> + Send {
        let this = self.clone();
        let after = cursor.map(String::from);
        async move {
            let caller = this.ready()?;
            let mut b = this.be.lock().unwrap();
            let sec = this.section(&mut b, caller)?;
            // A deliberately tiny page, so the caller's paging is exercised
            // by every sweep rather than by one test with a thousand blobs.
            // The cursor is the last key returned, as R2's is in effect, so a
            // sweep deleting as it pages skips nothing.
            const PAGE: usize = 2;
            let mut hashes: Vec<(String, u64)> = sec
                .version_blobs
                .iter()
                .filter(|(h, _)| after.as_ref().is_none_or(|a| *h > a))
                .map(|(h, (_, up))| (h.clone(), *up))
                .collect();
            hashes.sort();
            let page: Vec<(String, u64)> = hashes.iter().take(PAGE).cloned().collect();
            let next = (hashes.len() > PAGE).then(|| page[PAGE - 1].0.clone());
            Ok((page, next))
        }
    }

    fn get_version_blob(&self, hash: &str) -> impl std::future::Future<Output = RemoteResult<Vec<u8>>> + Send {
        let this = self.clone();
        let hash = hash.to_string();
        async move {
            let caller = this.ready()?;
            let mut b = this.be.lock().unwrap();
            let sec = this.section(&mut b, caller)?;
            sec.version_blobs.get(&hash).map(|(bytes, _)| bytes.clone()).ok_or(RemoteError::NotFound)
        }
    }

    fn put_version_blob(&self, hash: &str, gz: Vec<u8>) -> impl std::future::Future<Output = RemoteResult<()>> + Send {
        let this = self.clone();
        let hash = hash.to_string();
        async move {
            let caller = this.ready()?;
            let mut b = this.be.lock().unwrap();
            this.section(&mut b, caller)?.version_blobs.entry(hash).or_insert((gz, now_ms()));
            Ok(())
        }
    }

    fn delete_version_blob(&self, hash: &str) -> impl std::future::Future<Output = RemoteResult<()>> + Send {
        let this = self.clone();
        let hash = hash.to_string();
        async move {
            let mut b = this.be.lock().unwrap();
            b.requests += 1;
            if let Some(sec) = this.section_ungated(&mut b) {
                sec.version_blobs.remove(&hash);
            }
            Ok(())
        }
    }

    fn wipe(&self) -> impl std::future::Future<Output = RemoteResult<WipeRound>> + Send {
        let this = self.clone();
        async move {
            this.superadmin_only()?;
            let mut b = this.be.lock().unwrap();
            let purged = (b.bound.is_some() as u64) + 1 + b.blobs.len() as u64;
            b.bound = None;
            b.manifest = Manifest::default();
            b.seq += 1;
            b.history.clear();
            b.blobs.clear();
            b.presence.clear();
            b.versions_index = None;
            b.version_snapshots.clear();
            b.version_blobs.clear();
            b.spaces.clear();
            // The wipe empties the database too: the
            // domain is free for a new binding, and nobody is left on it.
            b.members.clear();
            b.invites.clear();
            b.tokens.clear();
            // …and what it remembered taking away: a wiped domain refuses
            // every token and has removed nobody.
            b.removed.clear();
            b.superadmin = None;
            b.superadmin_token = None;
            Ok(WipeRound { purged, ..Default::default() })
        }
    }

    fn create_invite(
        &self,
        email: &str,
        name: Option<&str>,
        code_hash: &str,
        expires_at: u64,
    ) -> impl std::future::Future<Output = RemoteResult<InviteRecord>> + Send {
        let this = self.clone();
        let email = email.trim().to_lowercase();
        let name = name.map(|n| n.to_string());
        let code_hash = code_hash.to_string();
        async move {
            let caller = this.owner_only()?;
            let mut b = this.be.lock().unwrap();
            // A code for an owner's address is theirs to make, or the
            // superadmin's — never another owner's, who could keep it.
            let me = this.member_id(&b, caller);
            if b.members.get(&email).is_some_and(|m| m.role == "owner" && m.id != me)
                && caller != Caller::Superadmin
            {
                return Err(RemoteError::Other(
                    "a code for an owner is theirs to make, or the workspace's superadmin's".into(),
                ));
            }
            let id = FakeRemote::mint_id(&mut b, "m");
            // A person invited without a name is called by their address's
            // local part, as `upsertMember` (cloud-worker/src/members.ts) calls them.
            let local = email.split('@').next().filter(|l| !l.is_empty()).unwrap_or("Member").to_string();
            let member = b.members.entry(email.clone()).or_insert(MemberRecord {
                id,
                email: email.clone(),
                name: local,
                role: "member".into(),
                created_at: now_ms(),
                ..Default::default()
            });
            if let Some(n) = name.as_deref().filter(|n| !n.is_empty()) {
                member.name = n.to_string();
            }
            let member = member.clone();
            // One pending invite per person: the old one stops working the
            // moment a new one is made.
            b.invites.retain(|_, held| held.email != email);
            let id = FakeRemote::mint_id(&mut b, "i");
            let record = InviteRecord {
                id,
                member_id: member.id,
                email,
                name: member.name,
                created_at: now_ms(),
                expires_at,
            };
            b.invites.insert(code_hash, record.clone());
            Ok(record)
        }
    }

    fn redeem(
        &self,
        code: &str,
        device_name: &str,
    ) -> impl std::future::Future<Output = RemoteResult<RedeemedToken>> + Send {
        let this = self.clone();
        // The fake looks a code up by its sha256, as the worker does — so a
        // canonical form the app got wrong would miss here too.
        let hash = hash_full(code.as_bytes());
        let device_name = device_name.to_string();
        async move {
            // No bearer: this is the route above the gate.
            this.check_offline()?;
            let mut b = this.be.lock().unwrap();
            let Some(invited) = b.invites.remove(&hash) else {
                return Err(RemoteError::Unauthorized);
            };
            // Removed either way — redeemed or found expired — which is what
            // makes "one-time" and "expiring" true without a reaper. Unknown
            // and expired answer identically: a caller learns whether a code
            // works, never whether it once existed.
            if invited.expires_at <= now_ms() {
                return Err(RemoteError::Unauthorized);
            }
            let member = b.members.get(&invited.email).cloned().unwrap_or_default();
            let token = format!("member-token-{}", FakeRemote::mint_id(&mut b, "k"));
            let token_id = FakeRemote::mint_id(&mut b, "t");
            b.tokens.insert(
                token.clone(),
                DeviceRecord {
                    id: token_id.clone(),
                    member_id: member.id.clone(),
                    email: invited.email,
                    device_id: Some(this.device_id.clone()),
                    device_name: Some(device_name),
                    created_at: now_ms(),
                },
            );
            Ok(RedeemedToken { token, token_id, member })
        }
    }

    fn list_members(&self) -> impl std::future::Future<Output = RemoteResult<Vec<MemberRecord>>> + Send {
        let this = self.clone();
        async move {
            // Everybody's to read: who is here is not an owner's secret.
            this.ready()?;
            let b = this.be.lock().unwrap();
            Ok(b.members
                .values()
                .map(|m| MemberRecord {
                    // Counted, not stored: a device count that could disagree
                    // with the tokens beside it would be a second truth.
                    devices: b.tokens.values().filter(|t| t.member_id == m.id).count() as u32,
                    role: if b.superadmin.as_deref() == Some(m.id.as_str()) { "superadmin".into() } else { m.role.clone() },
                    ..m.clone()
                })
                .collect())
        }
    }

    fn set_member_role(
        &self,
        id: &str,
        role: &str,
    ) -> impl std::future::Future<Output = RemoteResult<MemberRecord>> + Send {
        let this = self.clone();
        let (id, role) = (id.to_string(), role.to_string());
        async move {
            let caller = this.owner_only()?;
            let mut b = this.be.lock().unwrap();
            if this.member_id(&b, caller) == id {
                return Err(RemoteError::Other("that is your own row — another owner has to change it".into()));
            }
            if b.superadmin.as_deref() == Some(id.as_str()) {
                return Err(RemoteError::Other("the workspace's superadmin is always an owner".into()));
            }
            let Some(row) = b.members.values_mut().find(|m| m.id == id) else {
                return Err(RemoteError::NotFound);
            };
            let was_owner = row.role == "owner";
            row.role = role.clone();
            let changed = row.clone();
            // An owner who stops being one may have made codes for anybody,
            // and kept them: every unused one goes with the role.
            if was_owner && role == "member" {
                b.invites.clear();
            }
            Ok(changed)
        }
    }

    fn delete_member(&self, id: &str) -> impl std::future::Future<Output = RemoteResult<()>> + Send {
        let this = self.clone();
        let id = id.to_string();
        async move {
            let caller = this.owner_only()?;
            let mut b = this.be.lock().unwrap();
            if this.member_id(&b, caller) == id {
                return Err(RemoteError::Other("that is your own row — another owner has to change it".into()));
            }
            if b.superadmin.as_deref() == Some(id.as_str()) {
                return Err(RemoteError::Other("the workspace's superadmin cannot be removed".into()));
            }
            let Some((email, was_owner)) =
                b.members.values().find(|m| m.id == id).map(|m| (m.email.clone(), m.role == "owner"))
            else {
                return Err(RemoteError::NotFound);
            };
            if was_owner {
                b.invites.clear();
            }
            // The person and everything they can sign in with, together —
            // each token written down as taken away, so its Mac is told so.
            let gone: Vec<String> = b.tokens.iter().filter(|(_, t)| t.member_id == id).map(|(k, _)| k.clone()).collect();
            for token in gone {
                b.tokens.remove(&token);
                b.removed.insert(token);
            }
            b.invites.retain(|_, held| held.email != email);
            if let Some(member) = b.members.remove(&email) {
                b.gone.insert(member.id, member.name);
            }
            b.told.retain(|t| t.member != id);
            // A private library they were the last person in has nobody now:
            // deleted with them, and the superadmin is told (`emptiedBy`,
            // spaces.ts).
            let now = now_ms();
            let teams: Vec<String> = b
                .spaces
                .iter()
                .filter(|(_, sp)| sp.kind == SpaceKind::Team && sp.members.contains(&id))
                .map(|(space, _)| space.clone())
                .collect();
            let superadmin = b.superadmin.clone();
            for space in teams {
                let sp = b.spaces.get_mut(&space).expect("the space");
                sp.members.remove(&id);
                if sp.members.is_empty() && sp.deleted_at.is_none() {
                    // With every share beneath it, to come back with it.
                    for one in b.beneath(&space) {
                        b.spaces.get_mut(&one).expect("the space").deleted_at.get_or_insert(now);
                    }
                    if let Some(superadmin) = &superadmin {
                        b.tell(superadmin, NotificationKind::Unowned, &id, &space, None);
                    }
                }
            }
            Ok(())
        }
    }

    fn list_invites(&self) -> impl std::future::Future<Output = RemoteResult<Vec<InviteRecord>>> + Send {
        let this = self.clone();
        async move {
            this.owner_only()?;
            let b = this.be.lock().unwrap();
            // Expired ones are filtered rather than swept: a row past its date
            // is dead on redeem, so listing it would be a lie.
            Ok(b.invites.values().filter(|i| i.expires_at > now_ms()).cloned().collect())
        }
    }

    fn delete_invite(&self, id: &str) -> impl std::future::Future<Output = RemoteResult<()>> + Send {
        let this = self.clone();
        let id = id.to_string();
        async move {
            this.owner_only()?;
            let mut b = this.be.lock().unwrap();
            let before = b.invites.len();
            b.invites.retain(|_, held| held.id != id);
            if b.invites.len() == before {
                return Err(RemoteError::NotFound);
            }
            Ok(())
        }
    }

    fn device_code(
        &self,
        code_hash: &str,
        expires_at: u64,
    ) -> impl std::future::Future<Output = RemoteResult<()>> + Send {
        let this = self.clone();
        let code_hash = code_hash.to_string();
        async move {
            // Anyone's to ask, and only ever for themselves.
            let caller = this.ready()?;
            let mut b = this.be.lock().unwrap();
            let me = this.member_id(&b, caller);
            let Some(member) = b.members.values().find(|m| m.id == me).cloned() else {
                return Err(RemoteError::Forbidden);
            };
            // To the domain it is an invite for somebody already here: one
            // pending code per person, whoever made it.
            b.invites.retain(|_, held| held.member_id != member.id);
            let id = FakeRemote::mint_id(&mut b, "i");
            b.invites.insert(
                code_hash,
                InviteRecord {
                    id,
                    member_id: member.id,
                    email: member.email,
                    name: member.name,
                    created_at: now_ms(),
                    expires_at,
                },
            );
            Ok(())
        }
    }

    fn list_devices(&self) -> impl std::future::Future<Output = RemoteResult<Vec<DeviceRecord>>> + Send {
        let this = self.clone();
        async move {
            let caller = this.ready()?;
            let b = this.be.lock().unwrap();
            let me = this.member_id(&b, caller);
            // The rows, never the keys they are filed under: a credential is
            // named, never carried. One's own; an owner everybody's.
            Ok(b.tokens
                .values()
                .filter(|t| caller != Caller::Member || t.member_id == me)
                .cloned()
                .collect())
        }
    }

    fn sign_out_device(&self, id: &str) -> impl std::future::Future<Output = RemoteResult<()>> + Send {
        let this = self.clone();
        let id = id.to_string();
        async move {
            let caller = this.ready()?;
            let mut b = this.be.lock().unwrap();
            let me = this.member_id(&b, caller);
            // Somebody else's device is, to a member, what an unknown id is.
            let Some((token, whose)) = b
                .tokens
                .iter()
                .find(|(_, t)| t.id == id && (caller != Caller::Member || t.member_id == me))
                .map(|(k, t)| (k.clone(), t.member_id.clone()))
            else {
                return Err(RemoteError::NotFound);
            };
            // The superadmin's devices are theirs alone to sign out.
            if b.superadmin.as_deref() == Some(whose.as_str()) && me != whose {
                return Err(RemoteError::Other(
                    "that is one of the superadmin's devices — only they sign theirs out".into(),
                ));
            }
            if token == this.token {
                return Err(RemoteError::Other(
                    "that is the device you are on — disconnect it instead of signing it out".into(),
                ));
            }
            b.tokens.remove(&token);
            b.removed.insert(token);
            Ok(())
        }
    }

    fn end_session(&self) -> impl std::future::Future<Output = RemoteResult<()>> + Send {
        let this = self.clone();
        async move {
            this.ready()?;
            // Forgotten, and not written down as taken away: a device that
            // leaves is told to delete nothing.
            this.be.lock().unwrap().tokens.remove(&this.token);
            Ok(())
        }
    }
}

/* ---------- Event collector ---------- */

#[derive(Default)]
struct Collected(Mutex<Vec<(String, serde_json::Value)>>);

impl Events for Collected {
    fn emit_json(&self, event: &str, payload: serde_json::Value) {
        self.0.lock().unwrap().push((event.to_string(), payload));
    }
}

impl Collected {
    fn of(&self, event: &str) -> Vec<serde_json::Value> {
        self.0.lock().unwrap().iter().filter(|(e, _)| e == event).map(|(_, p)| p.clone()).collect()
    }
}

/// The event and the command each number the list they take, and a list
/// taken later has a higher number: what lets an app drop an older one that
/// reaches it after a newer one.
#[test]
fn a_status_list_taken_later_has_a_higher_number() {
    let table: StatusTable = Arc::new(Mutex::new(BTreeMap::new()));
    let heard = Collected(Mutex::new(Vec::new()));
    let asked = list_of(&table);
    emit_statuses(&heard, &table);
    let said = heard.of(EV_STATUS).pop().unwrap();
    assert!(asked.seq > 0, "0 is a poisoned table's");
    assert!(said["seq"].as_u64().unwrap() > asked.seq, "{said}");
    assert_eq!(said["all"], serde_json::json!([]));
}

/* ---------- A device ---------- */

struct Device {
    engine: Engine<FakeRemote>,
    root: tempfile::TempDir,
    _state: tempfile::TempDir,
    /// `<app_data>` — where this device's version store lives.
    data: tempfile::TempDir,
    statuses: StatusTable,
    events: Arc<Collected>,
    /// The device shows no banners (`cloud_set_banners`).
    quiet: Arc<AtomicBool>,
    /// What the app said of being told while it is closed (`cloud_set_push`).
    push: SharedPush,
    /// Each move sync told the version stores of (`EngineConfig::moved`),
    /// relative to the workspace's folder.
    told_moved: Arc<Mutex<Vec<(String, Option<String>)>>>,
}

fn device(name: &str, be: &SharedWorker) -> Device {
    let root = tempfile::tempdir().unwrap();
    let state = tempfile::tempdir().unwrap();
    device_at(name, be, root, state)
}

fn device_at(name: &str, be: &SharedWorker, root: tempfile::TempDir, state: tempfile::TempDir) -> Device {
    device_as(name, be, root, state, OWNER_TOKEN)
}

/// A device speaking with `token` rather than the superadmin's first
/// device's — an invited Mac, once it has redeemed.
fn device_as(
    name: &str,
    be: &SharedWorker,
    root: tempfile::TempDir,
    state: tempfile::TempDir,
    token: &str,
) -> Device {
    device_in(name, be, root, state, tempfile::tempdir().unwrap(), token)
}

/// A device on a folder, sync state and `<app_data>` of its own choosing —
/// the same three again, for a device the tests restart.
fn device_in(
    name: &str,
    be: &SharedWorker,
    root: tempfile::TempDir,
    state: tempfile::TempDir,
    data: tempfile::TempDir,
    token: &str,
) -> Device {
    std::fs::create_dir_all(state.path().join("base")).unwrap();
    std::fs::create_dir_all(root.path().join(LIBRARY_DIR)).unwrap();
    write_marker(
        root.path(),
        &Marker {
            domain: "notes.example.com".into(),
            ws_id: "w-test".into(),
            layout: Some(super::layout::MY_FILES.into()),
        },
    )
    .unwrap();
    let statuses: StatusTable = Arc::new(Mutex::new(BTreeMap::new()));
    let events = Arc::new(Collected::default());
    let quiet = Arc::new(AtomicBool::new(false));
    let push = SharedPush::default();
    let told_moved: Arc<Mutex<Vec<(String, Option<String>)>>> = Default::default();
    let tell = {
        let (told, at) = (told_moved.clone(), root.path().to_path_buf());
        let rel = move |path: &Path| path.strip_prefix(&at).unwrap().to_string_lossy().to_string();
        Arc::new(move |from: &Path, to: Option<&Path>| told.lock().unwrap().push((rel(from), to.map(&rel)))) as super::engine::TellMoved
    };
    let engine = Engine::new(
        EngineConfig {
            ws_id: "w-test".into(),
            name: "Test".into(),
            root: root.path().to_path_buf(),
            domain: "notes.example.com".into(),
            endpoint: "https://notes.example.com".into(),
            state_dir: state.path().to_path_buf(),
            data_dir: data.path().to_path_buf(),
            device_id: format!("d-{}", name.to_lowercase()),
            device_name: name.to_string(),
            device_kind: "Mac".into(),
            trash: None,
            moved: Some(tell),
            on_spaces: None,
            sections: Default::default(),
            quiet: quiet.clone(),
            push: push.clone(),
        },
        Arc::new(FakeRemote {
            usage: Usage::at(state.path()),
            ..FakeRemote::with_token(be, &format!("d-{}", name.to_lowercase()), token)
        }),
        events.clone(),
        statuses.clone(),
    );
    Device { engine, root, data, _state: state, statuses, events, quiet, push, told_moved }
}

impl Device {
    /// `rel` names a file as these tests always have: one of Library's by
    /// its path in Library, any other with its folder in front (`My
    /// files/x.md`). In the workspace's folder Library's are under `Library/`.
    fn ws(&self, rel: &str) -> String {
        if rel.is_empty() || rel.starts_with('.') || rel.split('/').next().and_then(space::section_dir).is_some() {
            rel.to_string()
        } else {
            format!("{}/{}", LIBRARY_DIR, rel)
        }
    }
    fn abs(&self, rel: &str) -> PathBuf {
        self.root.path().join(self.ws(rel))
    }
    /// Library's folder.
    fn library(&self) -> PathBuf {
        self.engine.library().root.clone()
    }
    /// Whether this device holds the lease on `rel`.
    fn holds(&self, rel: &str) -> bool {
        self.engine.holds_for_test(&self.ws(rel))
    }
    /// The app wrote `rel` (the edit bus).
    fn touch(&mut self, rel: &str) {
        let rel = self.ws(rel);
        self.engine.touch_activity(&rel);
    }
    fn write(&self, rel: &str, content: &str) {
        let abs = self.abs(rel);
        std::fs::create_dir_all(abs.parent().unwrap()).unwrap();
        std::fs::write(abs, content).unwrap();
    }
    fn read(&self, rel: &str) -> Option<String> {
        std::fs::read_to_string(self.abs(rel)).ok()
    }
    fn delete(&self, rel: &str) {
        let _ = std::fs::remove_file(self.abs(rel));
    }
    fn rename(&self, from: &str, to: &str) {
        let to_abs = self.abs(to);
        std::fs::create_dir_all(to_abs.parent().unwrap()).unwrap();
        std::fs::rename(self.abs(from), to_abs).unwrap();
    }
    /// The app moved a file or a folder, as `move_path` does: on disk, told
    /// to the engine, both ends touched.
    fn move_in_app(&mut self, from: &str, to: &str) {
        self.rename(from, to);
        let (from, to) = (self.ws(from), self.ws(to));
        self.engine.app_moved(from.clone(), to.clone());
        self.engine.touch_activity(&from);
        self.engine.touch_activity(&to);
    }
    /// The shared section's files, by their paths in it.
    fn files(&self) -> Vec<String> {
        scan_local(&self.library(), &Reach::default()).unwrap().keys().cloned().collect()
    }
    /// A full pass — after the probe, until the domain has answered one,
    /// as the engine's task does: nothing is written before it knows whom
    /// to sign it with.
    async fn cycle(&mut self) {
        if self.engine.me_for_test().is_none() {
            self.engine.probe_worker().await;
        }
        self.engine.cycle().await.expect("cycle failed");
    }
    /// A full pass, then a poll: what this Mac does over a quarter of a
    /// minute — and the poll is what says which spaces its person is in.
    async fn sync(&mut self) {
        self.cycle().await;
        self.engine.poll_for_test().await;
    }
    fn status(&self) -> CloudStatus {
        self.statuses
            .lock()
            .unwrap()
            .get(&self.root.path().to_string_lossy().to_string())
            .cloned()
            .expect("no status yet")
    }
    fn phase(&self) -> Phase {
        self.status().phase
    }
    /// A page of the Notifications list as the app reads it: beside the
    /// task, from what the task wrote down at the end of its last turn.
    async fn notifications(&self, before: Option<&str>) -> Result<Notifications, String> {
        self.engine.write_down();
        self.engine.notices_list(None).page(before).await
    }
    /// What the list shows the moment it opens: the newest page it last
    /// read, named from what the task wrote down at the end of its last turn.
    fn held_notifications(&self) -> Option<Notifications> {
        self.engine.write_down();
        self.engine.notices_list(None).held()
    }
    /// Notifications marked read as the app marks them: beside the task.
    async fn read_notifications(&self, ids: Option<&[String]>) -> Result<u32, String> {
        self.engine.notices_list(None).read(ids).await
    }
    fn pages(&self) -> Vec<PublicPage> {
        self.status().public
    }
    fn page(&self, slug: &str) -> Option<PublicPage> {
        self.pages().into_iter().find(|p| p.slug == slug)
    }
    fn publish(&mut self, rel: &str, slug: Option<&str>) -> Result<String, String> {
        self.engine.queue_publish(PublishRequest {
            rel: self.ws(rel),
            slug: slug.map(String::from),
            title: None,
            desc: None,
        })
    }
    /* ----- the version store: what the versioner would have written ----- */

    /// Library's version store.
    fn store(&self) -> Store {
        crate::versions::store_for_section(self.data.path(), "w-test", space::LIBRARY, &self.library(), &Reach::default())
    }

    /// Write a snapshot into this device's local store the way a capture
    /// would: the blobs, the snapshot file, then the index row. `files` is
    /// what the folder held at that moment.
    fn captured(&self, ts: u64, reason: Reason, files: &[(&str, &str)]) -> SnapshotRow {
        self.captured_as(ts, reason, files, false, None)
    }

    fn captured_as(
        &self,
        ts: u64,
        reason: Reason,
        files: &[(&str, &str)],
        pinned: bool,
        label: Option<&str>,
    ) -> SnapshotRow {
        self.captured_in(&self.store(), ts, reason, files, pinned, label)
    }

    /// The same, into the store of one section, by its id: every section
    /// keeps its history apart.
    fn captured_under(&self, section: &str, ts: u64, files: &[(&str, &str)]) -> SnapshotRow {
        let store = crate::versions::store_for_section(self.data.path(), "w-test", section, self.root.path(), &Reach::default());
        self.captured_in(&store, ts, Reason::Interval, files, false, None)
    }

    fn captured_in(
        &self,
        store: &Store,
        ts: u64,
        reason: Reason,
        files: &[(&str, &str)],
        pinned: bool,
        label: Option<&str>,
    ) -> SnapshotRow {
        let mut map: BTreeMap<String, FileEntry> = BTreeMap::new();
        let mut bytes = 0u64;
        for (path, content) in files {
            let hash = hash_full(content.as_bytes());
            store.write_blob(&hash, content.as_bytes()).unwrap();
            bytes += content.len() as u64;
            map.insert((*path).to_string(), FileEntry { h: hash, s: content.len() as u64, m: ts });
        }
        let snap = Snapshot {
            version: STORE_VERSION,
            ts,
            reason,
            restored_from: None,
            by: self.engine.device_name_for_test().to_string(),
            files: map.clone(),
        };
        store.write_snapshot(&snap).unwrap();
        let row = SnapshotRow {
            ts,
            reason,
            files: files.len() as u64,
            bytes,
            digest: digest_of(&map),
            pinned,
            label: label.map(String::from),
            restored_from: None,
        };
        let mut index: Index = store.read_index();
        index.snapshots.push(row.clone());
        index.snapshots.sort_by_key(|r| r.ts);
        store.write_index(&index).unwrap();
        row
    }

    fn device_id(&self) -> String {
        self.engine.device_id_for_test().to_string()
    }
}

fn manifest_of(be: &SharedWorker) -> Manifest {
    be.lock().unwrap().manifest.clone()
}

fn public_of(be: &SharedWorker) -> BTreeMap<String, PublicEntry> {
    manifest_of(be).public
}

/// The path of the file the page at `slug` shows, as the manifest has it.
fn page_path(be: &SharedWorker, slug: &str) -> String {
    let m = manifest_of(be);
    m.files[&m.public[slug].file].path.clone()
}

/* ---------- The sync matrix (ported) ---------- */

/// A workspace taken off this device mid-pass keeps no status: the
/// manager marks the engine stopped and takes its row out (`stop_engine`),
/// and the pass that ends after writes nothing back.
#[tokio::test]
async fn a_pass_that_ends_after_its_workspace_was_stopped_writes_no_status() {
    let be = fake_worker();
    let mut a = device("Alice", &be);
    a.write("doc.md", "# doc\n");
    a.cycle().await;
    let key = a.root.path().to_string_lossy().to_string();
    assert!(a.statuses.lock().unwrap().contains_key(&key));

    {
        let mut table = a.statuses.lock().unwrap();
        a.engine.stopped().store(true, std::sync::atomic::Ordering::SeqCst);
        table.remove(&key);
    }
    a.write("doc.md", "# doc, again\n");
    a.cycle().await;
    assert!(!a.statuses.lock().unwrap().contains_key(&key), "a gone workspace written back");
}

#[tokio::test]
async fn initial_push_then_second_device_pulls() {
    let be = fake_worker();
    let mut a = device("Alice", &be);
    a.write("notes/hello.md", "# hello\n");
    a.write("readme.md", "root doc\n");
    a.cycle().await;

    {
        let b = be.lock().unwrap();
        assert_eq!(b.manifest.files.len(), 2);
        assert!(b.manifest.files.values().all(|f| f.rev == 1 && f.by == ADA));
    }

    let mut bdev = device("Bob", &be);
    bdev.cycle().await;
    assert_eq!(bdev.read("notes/hello.md").as_deref(), Some("# hello\n"));
    assert_eq!(bdev.read("readme.md").as_deref(), Some("root doc\n"));
    let applied = bdev.events.of(EV_APPLIED);
    assert_eq!(applied.len(), 1);
    assert_eq!(applied[0]["root"], bdev.root.path().to_string_lossy().to_string());
    assert_eq!(applied[0]["paths"].as_array().unwrap().len(), 2);
}

/// The manifest carries the current state and nothing else. Revisions still
/// count up — that is what tells another device its copy is behind — but a
/// file's past is the version store's, and the manifest has no field to
/// put one in.
#[tokio::test]
async fn edit_propagates_and_the_manifest_keeps_no_revisions() {
    let be = fake_worker();
    let mut a = device("Alice", &be);
    let mut b = device("Bob", &be);
    a.write("doc.md", "v1 content\n");
    a.cycle().await;
    b.cycle().await;

    for i in 2..=4 {
        a.write("doc.md", &format!("v{} content, longer and longer\n", i));
        a.cycle().await;
        b.cycle().await;
    }
    assert_eq!(b.read("doc.md").as_deref(), Some("v4 content, longer and longer\n"));

    let m = manifest_of(&be);
    let f = m.files.values().next().unwrap();
    assert_eq!(f.rev, 4);
    // Signed with the person, never the Mac.
    assert_eq!(f.by, ADA);
    // What is on the wire, and nothing else: no `hist` to be empty.
    let json = serde_json::to_value(f).unwrap();
    assert_eq!(
        json.as_object().unwrap().keys().map(String::as_str).collect::<Vec<_>>(),
        vec!["by", "hash", "made", "madeBy", "mtime", "path", "rev", "size"],
    );
    // Made by its first write, which no edit changes — and each device
    // holds that: the one that made it from its change's answer.
    let first = f.made.expect("made");
    assert!(first < f.mtime, "made at the first write, edited at the last");
    for (who, d) in [("the device that made it", &a), ("another", &b)] {
        let held = d.engine.recent(10).files.into_iter().find(|r| r.path == "Library/doc.md").unwrap();
        assert_eq!((held.made, held.made_by.as_deref()), (Some(first), Some(ADA)), "{}", who);
    }
}

/// A save that lands while the one before it is on its way up is an edit of
/// its own. The file is recorded as the scan saw it before its bytes were
/// read, so the next pass finds it changed and sends it; recorded as it was
/// once the upload landed, the save read as synced and stayed on this Mac.
#[tokio::test]
async fn a_save_made_while_its_upload_is_on_its_way_goes_up_next() {
    let be = fake_worker();
    let mut a = device("Alice", &be);
    let mut b = device("Bob", &be);
    a.write("doc.md", "first\n");
    a.cycle().await;
    b.cycle().await;

    a.write("doc.md", "second\n");
    be.lock().unwrap().save_while_sending = Some((a.abs("doc.md"), "second, and a line more\n".into()));
    a.cycle().await;
    a.cycle().await;
    b.cycle().await;
    assert_eq!(b.read("doc.md").as_deref(), Some("second, and a line more\n"));
    assert_eq!(manifest_of(&be).files.values().next().unwrap().rev, 3);
}

/// The same for a rename: the file at its new name is recorded as the scan
/// saw it, so a save made while the move was on its way goes up next.
#[tokio::test]
async fn a_save_made_while_its_rename_is_on_its_way_goes_up_next() {
    let be = fake_worker();
    let mut a = device("Alice", &be);
    let mut b = device("Bob", &be);
    a.write("old.md", "kept\n");
    a.cycle().await;
    b.cycle().await;

    a.rename("old.md", "new.md");
    be.lock().unwrap().save_while_sending = Some((a.abs("new.md"), "kept, and edited\n".into()));
    a.cycle().await;
    a.cycle().await;
    b.cycle().await;
    assert_eq!(b.read("new.md").as_deref(), Some("kept, and edited\n"));
    assert_eq!(b.read("old.md"), None);
}

/// What a write answers is the file as written: the rename into place keeps
/// its size and mtime, which is what a download records it with.
#[test]
fn a_write_answers_the_file_as_written() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("doc.md");
    let written = write_atomic(&path, b"as written\n").unwrap();
    assert_eq!(written, stat_pair(&path));
    assert_eq!(written.0, 11);
}

#[tokio::test]
async fn concurrent_distinct_files_converge_via_cas_retry() {
    let be = fake_worker();
    let mut a = device("Alice", &be);
    let mut b = device("Bob", &be);
    a.write("a.md", "alpha v1\n");
    a.cycle().await;
    b.cycle().await;

    a.write("a.md", "alpha v2 — bigger\n");
    a.cycle().await;

    // A "third device" writes between Bob's read and his change.
    let before = be.lock().unwrap().list_writes;
    {
        let mut be2 = be.lock().unwrap();
        let mut m = be2.manifest.clone();
        let bytes = b"from the racer\n".to_vec();
        let hash = hash16(&bytes);
        be2.blobs.insert(("f-racer".into(), hash.clone()), bytes.clone());
        m.files.insert(
            "f-racer".into(),
            ManifestFile {
                path: "x.md".into(),
                rev: 1,
                hash,
                size: bytes.len() as u64,
                mtime: now_ms(),
                by: "Racer".into(),
                made: Some(now_ms()),
                made_by: Some("Racer".into()),
            },
        );
        be2.racer = Some(m);
    }

    b.write("b.md", "bob's brand new file\n");
    b.cycle().await;

    let be2 = be.lock().unwrap();
    let paths: Vec<String> = be2.manifest.files.values().map(|f| f.path.clone()).collect();
    assert!(paths.contains(&"a.md".to_string()));
    assert!(paths.contains(&"b.md".to_string()));
    assert!(paths.contains(&"x.md".to_string()));
    assert_eq!(be2.list_writes, before + 1, "nothing Bob's change was made over moved: it stands beside the racer's");
    drop(be2);

    // The racer's file is Bob's next read.
    b.cycle().await;
    assert_eq!(b.read("a.md").as_deref(), Some("alpha v2 — bigger\n"));
    assert_eq!(b.read("x.md").as_deref(), Some("from the racer\n"));
}

#[tokio::test]
async fn same_file_different_lines_merges_clean() {
    let be = fake_worker();
    let mut a = device("Alice", &be);
    let mut b = device("Bob", &be);
    a.write("doc.md", "line one\nline two\nline three\n");
    a.cycle().await;
    b.cycle().await;

    a.write("doc.md", "line one — ALICE\nline two\nline three\n");
    a.cycle().await;
    b.write("doc.md", "line one\nline two\nline three — BOB\n");
    b.cycle().await;

    let merged = "line one — ALICE\nline two\nline three — BOB\n";
    assert_eq!(b.read("doc.md").as_deref(), Some(merged));
    a.cycle().await;
    assert_eq!(a.read("doc.md").as_deref(), Some(merged));
    assert_eq!(a.files().len(), 1);
    assert_eq!(b.files().len(), 1);
}

#[tokio::test]
async fn same_line_conflict_keeps_both_versions() {
    let be = fake_worker();
    let mut a = device("Alice", &be);
    let mut b = device("Bob", &be);
    a.write("doc.md", "shared line\n");
    a.cycle().await;
    b.cycle().await;

    a.write("doc.md", "alice's take on the line\n");
    a.cycle().await;
    b.write("doc.md", "bob's very different take\n");
    b.cycle().await;

    assert_eq!(b.read("doc.md").as_deref(), Some("bob's very different take\n"));
    let copies: Vec<String> = b.files().into_iter().filter(|p| p.contains("(conflict — Ada")).collect();
    assert_eq!(copies.len(), 1, "exactly one conflict copy, got {:?}", b.files());
    assert_eq!(b.read(&copies[0]).as_deref(), Some("alice's take on the line\n"));
    let conflicts = b.events.of(EV_CONFLICT);
    assert_eq!(conflicts.len(), 1);
    assert_eq!(conflicts[0]["path"], "Library/doc.md");
    assert_eq!(conflicts[0]["by"], "Ada");
    assert_eq!(conflicts[0]["conflictPath"], format!("Library/{}", copies[0]));

    a.cycle().await;
    assert_eq!(a.read("doc.md").as_deref(), Some("bob's very different take\n"));
    assert_eq!(a.read(&copies[0]).as_deref(), Some("alice's take on the line\n"));
}

/// A sidecar changed on two Macs at once is merged by its records: two
/// threads added next to each other, which a merge by lines calls an
/// overlap, are both kept, and no conflict copy is made — a copy named
/// `doc.meta (conflict …).jsonl` would sync nowhere.
#[tokio::test]
async fn a_sidecar_changed_in_two_places_keeps_both_sides_records() {
    const HEAD: &str = "{\"doklin\":\"meta\",\"v\":1}\n";
    let thread = |id: &str, who: &str, at: u64| {
        format!("{{\"t\":\"mthread\",\"id\":\"{id}\",\"comments\":[{{\"author\":\"{who}\",\"at\":{at},\"body\":\"hi\"}}]}}\n")
    };
    let be = fake_worker();
    let mut a = device("Alice", &be);
    let mut b = device("Bob", &be);
    a.write("doc.md", "the text\n");
    a.write("doc.meta.jsonl", &format!("{HEAD}{}", thread("aaaa0001", "Ada", 1)));
    a.cycle().await;
    b.cycle().await;

    a.write("doc.meta.jsonl", &format!("{HEAD}{}{}", thread("aaaa0001", "Ada", 1), thread("aaaa0002", "Ada", 2)));
    a.cycle().await;
    b.write("doc.meta.jsonl", &format!("{HEAD}{}{}", thread("aaaa0001", "Ada", 1), thread("aaaa0003", "Bob", 3)));
    b.cycle().await;

    let both = format!("{HEAD}{}{}{}", thread("aaaa0001", "Ada", 1), thread("aaaa0002", "Ada", 2), thread("aaaa0003", "Bob", 3));
    assert_eq!(b.read("doc.meta.jsonl").as_deref(), Some(both.as_str()));
    assert_eq!(b.files(), ["doc.md", "doc.meta.jsonl"], "no conflict copy");
    assert!(b.events.of(EV_CONFLICT).is_empty());
    a.cycle().await;
    assert_eq!(a.read("doc.meta.jsonl").as_deref(), Some(both.as_str()));
}

/// A note's conflict copy names the same threads and links its note does, so
/// it gets a sidecar of its own: the note's, with both sides' records.
#[tokio::test]
async fn a_notes_conflict_copy_gets_its_sidecar() {
    let be = fake_worker();
    let mut a = device("Alice", &be);
    let mut b = device("Bob", &be);
    a.write("doc.md", "shared {==line==}{>>#c7k2x9<<}\n");
    a.write("doc.meta.jsonl", THREAD);
    a.cycle().await;
    b.cycle().await;

    a.write("doc.md", "alice's {==line==}{>>#c7k2x9<<}\n");
    a.cycle().await;
    b.write("doc.md", "bob's {==line==}{>>#c7k2x9<<} instead\n");
    b.cycle().await;

    let copy = b.files().into_iter().find(|p| p.contains("(conflict — Ada") && p.ends_with(".md")).expect("a copy");
    let sidecar = copy.replace(".md", ".meta.jsonl");
    assert_eq!(b.read(&sidecar).as_deref(), Some(THREAD), "the copy's threads have their bodies");
    b.cycle().await;
    a.cycle().await;
    assert_eq!(a.read(&sidecar).as_deref(), Some(THREAD), "and it syncs like any sidecar");
}

/// A note's view syncs like its text, merged as text. Changed on two
/// devices at once so the two cannot merge, the other side's view lands as a
/// conflict copy with a copy of its note and the note's sidecar: a note that
/// opens in that view, beside the one that keeps this side's.
#[tokio::test]
async fn a_views_conflict_copy_comes_with_a_copy_of_its_note() {
    const VIEW: &str = "<view v=\"1\">\n<style>.note { color: red }</style>\n</view>\n";
    let be = fake_worker();
    let mut a = device("Alice", &be);
    let mut b = device("Bob", &be);
    a.write("doc.md", "shared {==line==}{>>#c7k2x9<<}\n");
    a.write("doc.meta.jsonl", THREAD);
    a.write("doc.view", VIEW);
    a.cycle().await;
    b.cycle().await;
    assert_eq!(b.read("doc.view").as_deref(), Some(VIEW), "a view syncs");

    a.write("doc.view", &VIEW.replace("red", "blue"));
    a.cycle().await;
    b.write("doc.view", &VIEW.replace("red", "green"));
    b.cycle().await;

    assert_eq!(b.read("doc.view").as_deref(), Some(VIEW.replace("red", "green").as_str()), "this side's stays");
    let view = b.files().into_iter().find(|p| p.contains("(conflict — Ada") && p.ends_with(".view")).expect("a copy");
    assert_eq!(b.read(&view).as_deref(), Some(VIEW.replace("red", "blue").as_str()));
    let note = view.replace(".view", ".md");
    assert_eq!(b.read(&note).as_deref(), Some("shared {==line==}{>>#c7k2x9<<}\n"), "the note it draws, as it is");
    assert_eq!(b.read(&view.replace(".view", ".meta.jsonl")).as_deref(), Some(THREAD), "with its comments");
    assert_eq!(b.events.of(EV_CONFLICT)[0]["path"], "Library/doc.view");
    b.cycle().await;
    a.cycle().await;
    for file in [&view, &note] {
        assert!(a.read(file).is_some(), "{file} syncs like any note");
    }
}

/// A view is one of its note's files: shared with it, at the share's top;
/// renamed with it, in the app or in Finder, as one document.
#[tokio::test]
async fn a_view_is_shared_and_renamed_with_its_note() {
    const VIEW: &str = "<view v=\"1\"></view>\n";
    let be = fake_worker();
    let mut alice = person(&be, "Alice").await;
    let mut bob = person(&be, "Bob").await;
    alice.sync().await;
    alice.write("My files/Plan.md", "the plan\n");
    alice.write("My files/Plan.view", VIEW);
    alice.write("My files/Planning.view", VIEW);
    alice.sync().await;
    let plan = share(&mut alice, "My files/Plan.md", &[&bob]).await.id;
    alice.cycle().await;
    assert_eq!(paths(&manifest_in(&be, &plan)), ["Plan.md", "Plan.view"]);
    assert_eq!(paths(&manifest_in(&be, &private_of(&alice))), ["Planning.view"], "another name's view is not its");
    bob.sync().await;
    assert_eq!(bob.read("Shared with me/Plan.view").as_deref(), Some(VIEW));

    bob.move_in_app("Shared with me/Plan.md", "Shared with me/Budget.md");
    bob.move_in_app("Shared with me/Plan.view", "Shared with me/Budget.view");
    bob.cycle().await;
    assert_eq!(paths(&manifest_in(&be, &plan)), ["Budget.md", "Budget.view"]);
    be.lock().unwrap().spaces.get_mut(&plan).unwrap().name = "Budget".into();
    alice.sync().await;
    assert_eq!(alice.read("My files/Budget.view").as_deref(), Some(VIEW), "renamed where she keeps it");

    alice.rename("My files/Budget.md", "My files/Costs.md");
    alice.cycle().await;
    assert_eq!(paths(&manifest_in(&be, &plan)), ["Costs.md", "Costs.view"], "in Finder, its view went with it");
}

/// A folder's `boards.json` as the apps write it (src/boards.ts): `cards`
/// given in code-point order of their names.
fn board(tag: &str, cards: &[(&str, &str)]) -> String {
    let lines: Vec<String> = cards.iter().map(|(name, rank)| format!("    \"{name}\": {{ \"rank\": \"{rank}\" }}")).collect();
    let cards = if lines.is_empty() { "{}".to_string() } else { format!("{{\n{}\n  }}", lines.join(",\n")) };
    format!("{{\n  \"doklin\": \"boards\",\n  \"v\": 1,\n  \"tag\": \"{tag}\",\n  \"cards\": {cards}\n}}\n")
}

/// A folder's board syncs like a document. Changed on two devices at once it
/// merges by its records, whichever syncs first: each side's moves are kept,
/// a card one side dropped stays dropped, and no conflict copy is made — one
/// called `boards (conflict …).json` would sync nowhere.
#[tokio::test]
async fn a_folders_board_syncs_and_merges_by_record_both_ways_round() {
    let be = fake_worker();
    let mut a = device("Alice", &be);
    let mut b = device("Bob", &be);
    a.write("Work/a.md", "a\n");
    a.write("Work/b.md", "b\n");
    a.write("Work/boards.json", &board("Status", &[("a.md", "a0"), ("b.md", "a1")]));
    a.cycle().await;
    assert_eq!(paths(&manifest_of(&be)), ["Work/a.md", "Work/b.md", "Work/boards.json"]);
    b.cycle().await;
    assert_eq!(b.read("Work/boards.json"), Some(board("Status", &[("a.md", "a0"), ("b.md", "a1")])));

    // Alice moves a card and syncs first; Bob regroups and moves the other.
    a.write("Work/boards.json", &board("Status", &[("a.md", "a0V"), ("b.md", "a1")]));
    a.cycle().await;
    b.write("Work/boards.json", &board("Priority", &[("a.md", "a0"), ("b.md", "Zz")]));
    b.cycle().await;
    let merged = board("Priority", &[("a.md", "a0V"), ("b.md", "Zz")]);
    assert_eq!(b.read("Work/boards.json").as_deref(), Some(merged.as_str()));
    a.cycle().await;
    assert_eq!(a.read("Work/boards.json").as_deref(), Some(merged.as_str()));

    // The other way round: Bob moves a card and syncs first; Alice drops the other.
    b.write("Work/boards.json", &board("Priority", &[("a.md", "a0l"), ("b.md", "Zz")]));
    b.cycle().await;
    a.write("Work/boards.json", &board("Priority", &[("a.md", "a0V")]));
    a.cycle().await;
    let again = board("Priority", &[("a.md", "a0l")]);
    assert_eq!(a.read("Work/boards.json").as_deref(), Some(again.as_str()));
    b.cycle().await;
    assert_eq!(b.read("Work/boards.json").as_deref(), Some(again.as_str()));

    for d in [&a, &b] {
        assert_eq!(d.files(), ["Work/a.md", "Work/b.md", "Work/boards.json"], "no conflict copy");
        assert!(d.events.of(EV_CONFLICT).is_empty());
    }
}

/// Made on two devices before either synced, a board is still one file:
/// both sides' records, and on a tag both chose, this side's.
#[tokio::test]
async fn a_board_two_devices_made_at_once_is_one_board() {
    let be = fake_worker();
    let mut a = device("Alice", &be);
    let mut b = device("Bob", &be);
    a.write("Work/boards.json", &board("Status", &[("a.md", "a0")]));
    b.write("Work/boards.json", &board("Priority", &[("b.md", "a0")]));
    a.cycle().await;
    b.cycle().await;
    a.cycle().await;
    let both = board("Priority", &[("a.md", "a0"), ("b.md", "a0")]);
    assert_eq!(b.read("Work/boards.json").as_deref(), Some(both.as_str()));
    assert_eq!(a.read("Work/boards.json").as_deref(), Some(both.as_str()));
    assert_eq!(paths(&manifest_of(&be)), ["Work/boards.json"]);
    assert!(a.events.of(EV_CONFLICT).is_empty() && b.events.of(EV_CONFLICT).is_empty());
}

/// A board a newer app wrote, or a file this app doesn't read as one, is
/// never rewritten: changed on both sides, theirs is kept as it is.
#[tokio::test]
async fn a_board_this_app_does_not_read_is_kept_as_it_came() {
    let be = fake_worker();
    let mut a = device("Alice", &be);
    let mut b = device("Bob", &be);
    a.write("Work/boards.json", &board("Status", &[("a.md", "a0")]));
    a.cycle().await;
    b.cycle().await;

    let newer = "{\"doklin\":\"boards\",\"v\":2,\"views\":[]}\n";
    a.write("Work/boards.json", newer);
    a.cycle().await;
    b.write("Work/boards.json", &board("Status", &[("a.md", "a0V")]));
    b.cycle().await;
    assert_eq!(b.read("Work/boards.json").as_deref(), Some(newer));
    a.cycle().await;
    assert_eq!(a.read("Work/boards.json").as_deref(), Some(newer));
    assert_eq!(b.files(), ["Work/boards.json"], "no conflict copy");
}

#[tokio::test]
async fn delete_propagates() {
    let be = fake_worker();
    let mut a = device("Alice", &be);
    let mut b = device("Bob", &be);
    a.write("keep.md", "keeper\n");
    a.write("gone.md", "doomed\n");
    a.cycle().await;
    b.cycle().await;

    a.delete("gone.md");
    a.cycle().await;
    {
        let m = manifest_of(&be);
        assert_eq!(m.files.len(), 1);
        assert_eq!(m.tombstones.len(), 1);
    }
    b.cycle().await;
    assert!(b.read("gone.md").is_none());
    assert_eq!(b.read("keep.md").as_deref(), Some("keeper\n"));
}

#[tokio::test]
async fn local_edit_beats_remote_delete() {
    let be = fake_worker();
    let mut a = device("Alice", &be);
    let mut b = device("Bob", &be);
    a.write("doc.md", "original\n");
    a.cycle().await;
    b.cycle().await;

    a.delete("doc.md");
    a.cycle().await;
    b.write("doc.md", "bob kept working on this\n");
    b.cycle().await;

    assert_eq!(b.read("doc.md").as_deref(), Some("bob kept working on this\n"));
    assert_eq!(manifest_of(&be).files.len(), 1, "the edit resurrected the doc");
    a.cycle().await;
    assert_eq!(a.read("doc.md").as_deref(), Some("bob kept working on this\n"));
}

/// A device away longer than a removal is kept reads its list whole: what
/// it held and the list no longer names went — a clean copy leaves for the
/// Trash, an edited one goes up again as a file of its own.
#[tokio::test]
async fn a_device_back_after_the_removals_aged_out_reads_the_list_whole() {
    let be = fake_worker();
    let mut a = device("Alice", &be);
    let mut b = device("Bob", &be);
    a.write("keep.md", "keeper\n");
    a.write("clean.md", "untouched\n");
    a.write("edited.md", "original\n");
    a.cycle().await;
    b.cycle().await;
    let edited = fid_at(&be, "edited.md");

    a.delete("clean.md");
    a.delete("edited.md");
    a.cycle().await;
    b.write("edited.md", "bob kept working on this\n");
    // Thirty days on, the domain has let the removals go.
    {
        let mut w = be.lock().unwrap();
        w.manifest.tombstones.clear();
        w.seq += 1;
    }
    b.cycle().await;
    assert!(b.read("clean.md").is_none(), "gone");
    assert_eq!(b.read("keep.md").as_deref(), Some("keeper\n"));
    assert_eq!(b.read("edited.md").as_deref(), Some("bob kept working on this\n"));
    let m = manifest_of(&be);
    let (back, _) = m.files.iter().find(|(_, f)| f.path == "edited.md").expect("the edit went up again");
    assert_ne!(back, &edited, "as a file of its own");
    a.cycle().await;
    assert_eq!(a.read("edited.md").as_deref(), Some("bob kept working on this\n"));
}

/// A list the domain started over between two pages of one read — a
/// removal aged out meanwhile — is read again from its first row: what the
/// pages before said stands no more.
#[tokio::test]
async fn a_list_started_over_between_two_pages_is_read_whole() {
    let be = fake_worker();
    let mut a = device("Alice", &be);
    let mut b = device("Bob", &be);
    for i in 0..6 {
        a.write(&format!("n{}.md", i), "v1\n");
    }
    a.write("old.md", "old\n");
    a.cycle().await;
    b.cycle().await;
    for i in 0..6 {
        a.write(&format!("n{}.md", i), &format!("v2 of {}\n", i));
    }
    a.cycle().await;
    let old = fid_at(&be, "old.md");
    be.lock().unwrap().between_pages = Some(Box::new(move |sec: &mut Section| {
        sec.manifest.files.remove(&old);
        sec.seq += 1;
        sec.history.clear();
    }));
    b.cycle().await;
    assert!(be.lock().unwrap().between_pages.is_none(), "read in pages");
    assert!(b.read("old.md").is_none(), "read whole, the list no longer names it");
    for i in 0..6 {
        assert_eq!(b.read(&format!("n{}.md", i)), Some(format!("v2 of {}\n", i)));
    }
    assert_eq!(b.engine.library().state.seq, Some(be.lock().unwrap().seq));
}

#[tokio::test]
async fn mass_delete_holds_until_confirmed() {
    let be = fake_worker();
    let mut a = device("Alice", &be);
    for i in 0..10 {
        a.write(&format!("doc{}.md", i), &format!("content number {}\n", i));
    }
    a.cycle().await;

    for i in 0..6 {
        a.delete(&format!("doc{}.md", i));
    }
    a.cycle().await;
    assert_eq!(manifest_of(&be).files.len(), 10, "deletes must be held");
    assert_eq!(a.phase(), Phase::PendingDeletes);
    assert_eq!(a.status().pending_deletes, 6);
    let pending = a.events.of(EV_PENDING_DELETES);
    assert_eq!(pending[0]["count"], 6);
    assert_eq!(pending[0]["total"], 10);

    a.engine.confirm_deletes();
    a.cycle().await;
    let m = manifest_of(&be);
    assert_eq!(m.files.len(), 4);
    assert_eq!(m.tombstones.len(), 6);
    assert_eq!(a.phase(), Phase::Idle);
}

#[tokio::test]
async fn rename_is_metadata_only_and_propagates() {
    let be = fake_worker();
    let mut a = device("Alice", &be);
    let mut b = device("Bob", &be);
    a.write("old-name.md", "stable content that does not change\n");
    a.cycle().await;
    b.cycle().await;

    let fid_before: String = manifest_of(&be).files.keys().next().unwrap().clone();
    let before = manifest_of(&be).files[&fid_before].clone();

    a.rename("old-name.md", "new-name.md");
    a.cycle().await;
    {
        let m = manifest_of(&be);
        assert_eq!(m.files.len(), 1, "a rename must not fork the file");
        let (fid, f) = m.files.iter().next().unwrap();
        assert_eq!(*fid, fid_before, "same identity across the rename");
        assert_eq!(f.path, "new-name.md");
        assert_eq!(f.rev, before.rev + 1, "a move is the next revision");
        // …of the same content: `mtime` says when that last changed, and the
        // document API reads it to tell an html version that has fallen
        // behind (cloud-worker/src/documents.ts, `htmlBehind`).
        assert_eq!((f.hash.as_str(), f.mtime), (before.hash.as_str(), before.mtime), "a move is not an edit");
    }

    b.cycle().await;
    assert!(b.read("old-name.md").is_none());
    assert_eq!(b.read("new-name.md").as_deref(), Some("stable content that does not change\n"));
}

/* ---------- A move the app made ---------- */

/// A title changed and typed on before the engine looked: the app said
/// which file moved where, so it is the same document — one revision that
/// moves and edits it — and the other device gets the edit at the new name.
#[tokio::test]
async fn a_note_renamed_and_edited_in_the_app_keeps_its_id() {
    let be = fake_worker();
    let mut a = device("Alice", &be);
    let mut b = device("Bob", &be);
    a.write("old.md", "one\n");
    a.cycle().await;
    b.cycle().await;
    let fid = fid_at(&be, "old.md");
    let rev = manifest_of(&be).files[&fid].rev;

    a.move_in_app("old.md", "new.md");
    a.write("new.md", "one\ntwo\n");
    a.cycle().await;
    let m = manifest_of(&be);
    assert_eq!(m.files.len(), 1, "one document");
    assert_eq!(fid_at(&be, "new.md"), fid, "the same id");
    assert_eq!(m.files[&fid].rev, rev + 1, "one revision moves and edits it");
    assert!(!m.tombstones.contains_key(&fid));

    b.cycle().await;
    assert_eq!(b.read("new.md").as_deref(), Some("one\ntwo\n"));
    assert_eq!(b.read("old.md"), None);
    assert_eq!(b.files(), vec!["new.md".to_string()]);
}

/// The same rename and edit made outside the app (Finder, another editor)
/// is told to nobody: content is all the engine has to pair by, and the
/// bytes differ, so the note is a new document and the old one is deleted.
#[tokio::test]
async fn renamed_and_edited_outside_the_app_a_note_is_a_new_document() {
    let be = fake_worker();
    let mut a = device("Alice", &be);
    a.write("old.md", "one\n");
    a.cycle().await;
    let fid = fid_at(&be, "old.md");

    a.rename("old.md", "new.md");
    a.write("new.md", "one\ntwo\n");
    a.cycle().await;
    assert_ne!(fid_at(&be, "new.md"), fid);
    assert!(manifest_of(&be).tombstones.contains_key(&fid));
}

/// A folder the app renamed takes every file in it along, the one edited
/// on the way as well, and the page of a document in it follows it.
#[tokio::test]
async fn a_folder_renamed_in_the_app_with_an_edit_inside_keeps_every_id() {
    let be = fake_worker();
    let mut a = device("Alice", &be);
    let mut b = device("Bob", &be);
    a.write("Plans/a.md", "# a\n");
    a.write("Plans/b.md", "# b\n");
    a.engine.probe_worker().await;
    a.publish("Plans/b.md", Some("plans")).unwrap();
    a.cycle().await;
    b.cycle().await;
    let (fa, fb) = (fid_at(&be, "Plans/a.md"), fid_at(&be, "Plans/b.md"));

    a.move_in_app("Plans", "Roadmap");
    a.write("Roadmap/a.md", "# a, edited on the way\n");
    a.cycle().await;
    assert_eq!(fid_at(&be, "Roadmap/a.md"), fa);
    assert_eq!(fid_at(&be, "Roadmap/b.md"), fb);
    assert!(manifest_of(&be).tombstones.is_empty());
    assert_eq!(page_path(&be, "plans"), "Roadmap/b.md");

    b.cycle().await;
    assert_eq!(b.files(), vec!["Roadmap/a.md".to_string(), "Roadmap/b.md".to_string()]);
    assert_eq!(b.read("Roadmap/a.md").as_deref(), Some("# a, edited on the way\n"));
}

/// Renamed twice before the engine looked: one move, from where it was
/// to where it is.
#[tokio::test]
async fn two_renames_before_a_pass_are_one_move() {
    let be = fake_worker();
    let mut a = device("Alice", &be);
    a.write("a.md", "one\n");
    a.cycle().await;
    let fid = fid_at(&be, "a.md");
    let rev = manifest_of(&be).files[&fid].rev;

    a.move_in_app("a.md", "b.md");
    a.move_in_app("b.md", "c.md");
    a.write("c.md", "one\ntwo\n");
    a.cycle().await;
    let m = manifest_of(&be);
    assert_eq!(fid_at(&be, "c.md"), fid);
    assert_eq!((m.files.len(), m.files[&fid].rev), (1, rev + 1));
}

/// A tip the folder does not bear out is not taken: when the old name is
/// there again, or nothing is at the new one, the engine pairs by content
/// as it always has.
#[tokio::test]
async fn a_move_the_folder_contradicts_is_not_taken() {
    let be = fake_worker();
    let mut a = device("Alice", &be);
    a.write("kept.md", "kept\n");
    a.write("went.md", "went\n");
    a.cycle().await;
    let (kept, went) = (fid_at(&be, "kept.md"), fid_at(&be, "went.md"));

    // Moved, and something wrote the old name again.
    a.move_in_app("kept.md", "copy.md");
    a.write("copy.md", "kept, and more\n");
    a.write("kept.md", "kept\n");
    // Said to have moved one way, but it went another.
    a.engine.app_moved(a.ws("went.md"), a.ws("there.md"));
    a.rename("went.md", "elsewhere.md");
    a.write("elsewhere.md", "went, and more\n");
    a.cycle().await;

    assert_eq!(fid_at(&be, "kept.md"), kept, "the old name keeps its id");
    assert_ne!(fid_at(&be, "copy.md"), kept);
    assert_ne!(fid_at(&be, "elsewhere.md"), went);
    assert!(manifest_of(&be).tombstones.contains_key(&went));
}

/// A new note whose first push was cut short, then renamed and edited in
/// the app: it goes up under the id it was first sent with.
#[tokio::test]
async fn a_note_moved_before_its_first_push_landed_keeps_that_id() {
    let be = fake_worker();
    let mut a = device("Alice", &be);
    a.write("seed.md", "seed\n");
    a.cycle().await;
    a.write("draft.md", "draft\n");
    be.lock().unwrap().fail_list_writes = 1;
    assert!(a.engine.cycle().await.is_err());
    let fid = a.engine.library().state.pending_new["draft.md"].clone();

    a.move_in_app("draft.md", "plan.md");
    a.write("plan.md", "draft, and a plan\n");
    a.cycle().await;
    assert_eq!(fid_at(&be, "plan.md"), fid);
    assert!(a.engine.library().state.pending_new.is_empty());
}

/// Bob has an edit of a note not synced yet when Alice's rename and edit
/// of it arrive in one revision: his copy moves to the new name and the two
/// edits are merged there — one document, nothing left at the old name.
#[tokio::test]
async fn an_edit_here_of_a_note_renamed_and_edited_elsewhere_is_merged_into_it() {
    let be = fake_worker();
    let mut a = device("Alice", &be);
    let mut b = device("Bob", &be);
    a.write("doc.md", "one\ntwo\nthree\n");
    a.cycle().await;
    b.cycle().await;
    let fid = fid_at(&be, "doc.md");

    b.write("doc.md", "one\ntwo\nthree, and Bob's edit\n");
    a.move_in_app("doc.md", "plan.md");
    a.write("plan.md", "one, and Alice's edit\ntwo\nthree\n");
    a.cycle().await;
    b.cycle().await;

    let merged = "one, and Alice's edit\ntwo\nthree, and Bob's edit\n";
    assert_eq!(b.read("plan.md").as_deref(), Some(merged));
    assert_eq!(b.read("doc.md"), None);
    let m = manifest_of(&be);
    assert_eq!((m.files.len(), fid_at(&be, "plan.md")), (1, fid.clone()));
    assert_eq!(m.files[&fid].hash, hash16(merged.as_bytes()), "the merge went up");
    a.cycle().await;
    assert_eq!(a.read("plan.md").as_deref(), Some(merged));
}

#[tokio::test]
async fn offline_reports_and_recovers() {
    let be = fake_worker();
    let mut a = device("Alice", &be);
    a.write("doc.md", "important words\n");
    be.lock().unwrap().offline = true;
    a.engine.probe_worker().await;
    assert_eq!(a.phase(), Phase::Offline, "an engine that started offline says so");
    assert!(a.status().last_sync_ms.is_none());

    be.lock().unwrap().offline = false;
    a.cycle().await;
    assert_eq!(a.phase(), Phase::Idle);
    assert!(a.status().last_sync_ms.is_some());
    assert_eq!(manifest_of(&be).files.len(), 1);
}

/// What a pass could not push while the domain was unreachable goes up as
/// soon as a poll gets through: nothing has to be typed again to send it.
#[tokio::test]
async fn an_edit_made_while_the_domain_was_unreachable_goes_up_when_a_poll_gets_through() {
    let be = fake_worker();
    let mut a = device("Alice", &be);
    a.engine.probe_worker().await;
    a.write("doc.md", "first\n");
    a.cycle().await;
    a.write("doc.md", "first\nwritten offline\n");
    be.lock().unwrap().offline = true;
    assert!(a.engine.cycle().await.is_err());
    assert_eq!(a.phase(), Phase::Offline);
    a.engine.poll_for_test().await;
    assert_eq!(a.phase(), Phase::Offline, "still unreachable: nothing to do yet");

    be.lock().unwrap().offline = false;
    a.engine.poll_for_test().await;
    assert_eq!(a.phase(), Phase::Idle);
    let file = manifest_of(&be).files.values().next().cloned().unwrap();
    assert_eq!((file.rev, file.hash), (2, hash16(b"first\nwritten offline\n")));
}

#[tokio::test]
async fn quiet_cycles_change_nothing() {
    let be = fake_worker();
    let mut a = device("Alice", &be);
    a.write("doc.md", "steady state\n");
    a.cycle().await;
    let (seq, calls) = {
        let be2 = be.lock().unwrap();
        (be2.seq, be2.list_writes)
    };
    a.cycle().await;
    a.cycle().await;
    let be2 = be.lock().unwrap();
    assert_eq!(be2.seq, seq);
    assert_eq!(be2.list_writes, calls, "no-op cycles must not write");
}

#[tokio::test]
async fn raced_same_path_creates_deduped_deterministically() {
    let be = fake_worker();
    let mut a = device("Alice", &be);
    let mut b = device("Bob", &be);
    a.write("ideas.md", "alice ideas\n");
    b.write("ideas.md", "bob ideas — different\n");
    a.cycle().await;
    b.cycle().await;
    a.cycle().await;
    b.cycle().await;

    let m = manifest_of(&be);
    let mut paths: Vec<String> = m.files.values().map(|f| f.path.clone()).collect();
    paths.sort();
    let mut deduped = paths.clone();
    deduped.dedup();
    assert_eq!(paths, deduped, "no two files may share a path");
    let a_files = a.files();
    let b_files = b.files();
    assert_eq!(a_files, b_files, "device file sets must converge");
    let joined: String = a_files.iter().filter_map(|p| a.read(p)).collect();
    assert!(joined.contains("alice ideas") || joined.contains("bob ideas"));
}

/* ---------- The public map ---------- */

#[tokio::test]
async fn publish_mirrors_to_the_other_device() {
    let be = fake_worker();
    let mut a = device("Alice", &be);
    let mut b = device("Bob", &be);
    a.write("doc.md", "# doc\n");
    a.cycle().await;
    b.cycle().await;

    let slug = a.publish("doc.md", None).unwrap();
    assert!(valid_slug(&slug) && slug.len() == RANDOM_SLUG_LEN, "a random slug: {}", slug);
    // Visible at once, before any CAS.
    let page = a.page(&slug).expect("queued page shows in the effective view");
    assert_eq!(page.path, "Library/doc.md");

    a.cycle().await;
    assert!(a.engine.library().state.public_ops.is_empty(), "carried op must clear");
    {
        let public = public_of(&be);
        assert_eq!(public.len(), 1);
        let e = &public[&slug];
        assert_eq!(e.file, fid_at(&be, "doc.md"));
        assert_eq!(e.by, ADA);
    }

    b.cycle().await;
    let seen = b.pages();
    assert_eq!(seen.len(), 1);
    assert_eq!(seen[0].slug, slug);
    assert_eq!(seen[0].path, "Library/doc.md");
    assert_eq!(seen[0].by, "Ada");

    // Publishing it again from Bob keeps the one page.
    assert_eq!(b.publish("doc.md", None).unwrap(), slug);
}

#[tokio::test]
async fn page_follows_rename_and_survives_lost_cas() {
    let be = fake_worker();
    let mut a = device("Alice", &be);
    let mut b = device("Bob", &be);
    a.write("doc.md", "# doc\n");
    a.write("other.md", "# other\n");
    a.engine.probe_worker().await;
    a.publish("doc.md", Some("page1")).unwrap();
    a.cycle().await;
    b.cycle().await;

    // Bob renames the published file — no ops anywhere: the page is its
    // file's, by id.
    let fid = fid_at(&be, "doc.md");
    b.rename("doc.md", "sub/renamed.md");
    b.cycle().await;
    assert_eq!(public_of(&be)["page1"].file, fid);
    assert_eq!(page_path(&be, "page1"), "sub/renamed.md");
    a.cycle().await;
    assert_eq!(a.page("page1").unwrap().path, "Library/sub/renamed.md");

    // A publish queued behind a lost race — another device's page landed
    // after the pages were read — lands on the retry, on top of whatever
    // the winner wrote.
    a.publish("other.md", Some("page2")).unwrap();
    {
        let mut be2 = be.lock().unwrap();
        let mut raced = be2.manifest.clone();
        raced.public.insert(
            "raced".into(),
            PublicEntry { file: fid.clone(), title: None, desc: None, root: false, by: ADA.into(), at: now_ms() },
        );
        be2.racer = Some(raced);
    }
    let before = be.lock().unwrap().list_writes;
    a.cycle().await;
    assert_eq!(be.lock().unwrap().list_writes, before + 2, "lost once, then landed");
    let m = manifest_of(&be);
    assert!(m.public.contains_key("raced"), "the racer's page must survive");
    assert_eq!(m.public.len(), 3);
    assert_eq!(page_path(&be, "page2"), "other.md");
}

#[tokio::test]
async fn publish_only_change_commits_once_then_stays_quiet() {
    let be = fake_worker();
    let mut a = device("Alice", &be);
    a.write("doc.md", "# doc\n");
    a.cycle().await;

    let before = be.lock().unwrap().list_writes;
    a.publish("doc.md", Some("page1")).unwrap();
    a.cycle().await;
    let after_op = be.lock().unwrap().list_writes;
    assert_eq!(after_op, before + 1, "a publish alone must still commit");

    a.cycle().await;
    assert_eq!(be.lock().unwrap().list_writes, after_op, "a no-op cycle must not CAS");
}

/// A page lives as long as its document: deleted, the document takes its
/// page with it in the same write, everywhere — and a document made again at
/// its path is a new one, with no page.
#[tokio::test]
async fn a_deleted_document_takes_its_page_with_it() {
    let be = fake_worker();
    let mut a = device("Alice", &be);
    let mut b = device("Bob", &be);
    a.write("doc.md", "# doc\n");
    a.write("keep.md", "# keep\n");
    a.engine.probe_worker().await;
    a.publish("doc.md", Some("page1")).unwrap();
    a.publish("keep.md", Some("page2")).unwrap();
    a.cycle().await;
    b.cycle().await;
    assert!(b.page("page1").is_some());

    a.delete("doc.md");
    a.cycle().await;
    let m = manifest_of(&be);
    assert!(m.files.values().all(|f| f.path != "doc.md"));
    assert_eq!(m.public.keys().collect::<Vec<_>>(), vec!["page2"], "in the write that removed its file");
    assert!(a.page("page1").is_none());
    b.cycle().await;
    assert!(b.page("page1").is_none(), "and gone from every device");
    assert!(b.page("page2").is_some());

    a.write("doc.md", "# reborn\n");
    a.cycle().await;
    assert_eq!(public_of(&be).len(), 1, "a new document at its path has no page");
}

/// A document of two versions keeps its page while one is left: removing
/// the version the page shows moves the page to the other, as the worker's
/// `removeVersion` does; removing the last takes it.
#[tokio::test]
async fn a_page_moves_to_the_version_left_and_goes_with_the_last() {
    let be = fake_worker();
    let mut a = device("Alice", &be);
    a.write("deck.md", "# Deck\n");
    a.write("deck.html", "<h1>Deck</h1>\n");
    a.engine.probe_worker().await;
    a.publish("deck.md", Some("deck")).unwrap();
    a.cycle().await;
    let html = fid_at(&be, "deck.html");

    a.delete("deck.md");
    a.cycle().await;
    assert_eq!(public_of(&be)["deck"].file, html);
    assert_eq!(a.page("deck").unwrap().path, "Library/deck.html");

    a.delete("deck.html");
    a.cycle().await;
    assert!(public_of(&be).is_empty());
}

/// A page queued for a document that is deleted before its file ever
/// synced has nothing to publish, and is dropped.
#[tokio::test]
async fn a_page_queued_for_a_document_deleted_before_it_synced_is_dropped() {
    let be = fake_worker();
    let mut a = device("Alice", &be);
    a.write("doc.md", "# doc\n");
    a.cycle().await;
    a.write("draft.md", "# draft\n");
    a.publish("draft.md", Some("draft")).unwrap();
    assert!(a.page("draft").is_some());
    a.delete("draft.md");
    a.cycle().await;
    assert!(a.engine.library().state.public_ops.is_empty());
    assert!(a.page("draft").is_none());
    assert!(public_of(&be).is_empty());
}

/// Only a document has a page: a folder is refused, here and by the command
/// every app publishes through (`cloud_publish`).
#[tokio::test]
async fn a_folder_has_no_page() {
    let be = fake_worker();
    let mut a = device("Alice", &be);
    a.write("Projects/Roadmap/a.md", "# a\n");
    a.cycle().await;
    let refused = a.publish("Projects/Roadmap", Some("roadmap")).unwrap_err();
    assert_eq!(refused, "Only markdown and html documents can be published.");
    assert!(a.page("roadmap").is_none());
}

/// A document published before its file first synced: the page shows at
/// once, and lands in the write that brings the file.
#[tokio::test]
async fn a_page_of_a_document_not_synced_yet_shows_at_once_and_lands_with_it() {
    let be = fake_worker();
    let mut a = device("Alice", &be);
    a.write("doc.md", "# doc\n");
    a.cycle().await;

    a.write("later.md", "# here now\n");
    a.publish("later.md", Some("later")).unwrap();
    assert_eq!(a.page("later").unwrap().path, "Library/later.md", "before any write");
    a.cycle().await;
    assert!(a.engine.library().state.public_ops.is_empty());
    assert_eq!(page_path(&be, "later"), "later.md");
}

#[tokio::test]
async fn root_page_is_one_entry_and_clears() {
    let be = fake_worker();
    let mut a = device("Alice", &be);
    let mut b = device("Bob", &be);
    a.write("home.md", "# home\n");
    a.write("about.md", "# about\n");
    a.engine.probe_worker().await;
    a.publish("home.md", Some("home")).unwrap();
    a.publish("about.md", Some("about")).unwrap();
    a.engine.queue_set_root(Some("home".into())).unwrap();
    assert!(a.page("home").unwrap().root, "the root shows before the CAS");
    a.cycle().await;
    assert!(a.engine.library().state.root_op.is_none());
    assert!(public_of(&be)["home"].root);
    assert!(!public_of(&be)["about"].root);

    b.cycle().await;
    assert!(b.page("home").unwrap().root);
    b.engine.queue_set_root(Some("about".into())).unwrap();
    b.cycle().await;
    let public = public_of(&be);
    assert!(!public["home"].root);
    assert!(public["about"].root);

    b.engine.queue_set_root(None).unwrap();
    b.cycle().await;
    assert!(public_of(&be).values().all(|e| !e.root));
    assert!(b.engine.queue_set_root(Some("nope".into())).is_err());

    // Re-keying the root page (a custom slug for a page that has one)
    // carries the root flag and the original date to the new slug.
    b.engine.queue_set_root(Some("home".into())).unwrap();
    b.cycle().await;
    let at = public_of(&be)["home"].at;
    assert_eq!(b.publish("home.md", Some("start")).unwrap(), "start");
    assert!(b.page("start").unwrap().root, "the effective view carries it too");
    assert!(b.page("home").is_none());
    b.cycle().await;
    let public = public_of(&be);
    assert!(!public.contains_key("home"));
    assert!(public["start"].root);
    assert_eq!(public["start"].at, at);
    assert_eq!(page_path(&be, "start"), "home.md");
}

#[tokio::test]
async fn unpublish_removes_the_page_everywhere() {
    let be = fake_worker();
    let mut a = device("Alice", &be);
    let mut b = device("Bob", &be);
    a.write("doc.md", "# doc\n");
    a.engine.probe_worker().await;
    a.publish("doc.md", Some("page1")).unwrap();
    a.cycle().await;
    b.cycle().await;
    assert!(b.page("page1").is_some());

    a.engine.queue_unpublish("page1").unwrap();
    assert!(a.page("page1").is_none(), "gone from the effective view at once");
    a.cycle().await;
    assert!(public_of(&be).is_empty());
    b.cycle().await;
    assert!(b.pages().is_empty());
    assert!(b.engine.queue_unpublish("page1").is_err());
}

#[tokio::test]
async fn custom_slug_race_suffixes_the_loser() {
    let be = fake_worker();
    let mut a = device("Alice", &be);
    let mut b = device("Bob", &be);
    a.write("a.md", "# a\n");
    a.write("b.md", "# b\n");
    a.cycle().await;
    b.cycle().await;

    // Alice takes "plan" for a.md; Bob, not having pulled, takes "plan" for
    // b.md. Bob's fold finds the slug taken by another page and yields.
    assert_eq!(a.publish("a.md", Some("plan")).unwrap(), "plan");
    a.cycle().await;
    assert_eq!(b.publish("b.md", Some("plan")).unwrap(), "plan");
    b.cycle().await;
    assert_eq!(page_path(&be, "plan"), "a.md");
    assert_eq!(page_path(&be, "plan-2"), "b.md");
    assert!(b.engine.library().state.public_ops.is_empty());
    assert_eq!(b.page("plan-2").unwrap().path, "Library/b.md", "bob's status tells him his final slug");

    // A local check catches the taken slug once the device has pulled.
    assert!(a.publish("b.md", Some("plan")).is_err());

    // A random slug for a page another device already published yields to
    // that page rather than doubling it.
    let mut c = device("Carol", &be);
    c.cycle().await;
    let mut d = device("Dan", &be);
    d.write("a.md", "# a\n");
    d.engine.probe_worker().await;
    let random = d.publish("a.md", None).unwrap();
    assert_ne!(random, "plan");
    d.cycle().await;
    let public = public_of(&be);
    assert_eq!(public.len(), 2, "no duplicate page for a.md");
    assert_eq!(page_path(&be, "plan"), "a.md");
    assert!(d.engine.library().state.public_ops.is_empty());
    let _ = c;
}

/* ---------- The tag list ---------- */

fn tag(name: &str, values: &[&str]) -> TagDef {
    TagDef { name: name.into(), values: values.iter().map(|v| v.to_string()).collect(), desc: None, kind: None }
}

fn set_tag(at: &str, def: &TagDef) -> TagOp {
    TagOp::Set { at: at.into(), def: def.clone() }
}

#[tokio::test]
async fn a_tag_made_on_one_device_shows_at_once_and_rides_the_next_write_to_the_other() {
    let be = fake_worker();
    let mut a = device("Alice", &be);
    let mut b = device("Bob", &be);
    a.write("doc.md", "# doc\n");
    a.cycle().await;
    b.cycle().await;

    let status = TagDef { desc: Some("Where a task stands.".into()), ..tag("status", &["Todo", "Doing", "Done"]) };
    a.engine.queue_tag(set_tag("status", &status)).unwrap();
    assert_eq!(a.status().tags, vec![status.clone()], "shown before any write");
    assert!(manifest_of(&be).tags.is_empty());

    let before = be.lock().unwrap().list_writes;
    a.cycle().await;
    assert_eq!(be.lock().unwrap().list_writes, before + 1, "a tag alone is a write");
    assert_eq!(manifest_of(&be).tags, vec![status.clone()]);
    assert!(a.engine.library().state.tag_ops.is_empty(), "carried, so spent");
    a.cycle().await;
    assert_eq!(be.lock().unwrap().list_writes, before + 1, "and then nothing more");

    b.cycle().await;
    assert_eq!(b.status().tags, vec![status]);
    // A manifest with no tags says nothing of them: a space's never has any.
    assert!(!serde_json::to_string(&Manifest::default()).unwrap().contains("tags"));
}

#[tokio::test]
async fn two_changes_of_one_tag_at_once_and_the_later_wins_and_every_other_write_keeps_the_list() {
    let be = fake_worker();
    let mut a = device("Alice", &be);
    let mut b = device("Bob", &be);
    a.write("doc.md", "# doc\n");
    a.engine.queue_tag(set_tag("status", &tag("status", &["Todo", "Done"]))).unwrap();
    a.cycle().await;
    b.cycle().await;

    // Neither has seen the other's: Bob's write lands second, over Alice's.
    a.engine.queue_tag(set_tag("status", &tag("status", &["Todo", "Doing", "Done"]))).unwrap();
    a.engine.queue_tag(set_tag("area", &tag("area", &["Web"]))).unwrap();
    b.engine.queue_tag(set_tag("STATUS", &tag("Status", &["Todo", "Done", "Shipped"]))).unwrap();
    a.cycle().await;
    b.cycle().await;
    assert_eq!(
        manifest_of(&be).tags,
        vec![tag("Status", &["Todo", "Done", "Shipped"]), tag("area", &["Web"])],
        "Bob's status in its place, and Alice's new tag kept"
    );
    a.cycle().await;
    assert_eq!(a.status().tags, manifest_of(&be).tags);

    // A device that only edits a note keeps the list as it is.
    let mut c = device("Carol", &be);
    c.cycle().await;
    c.write("doc.md", "# doc, edited\n");
    c.cycle().await;
    assert_eq!(manifest_of(&be).tags.len(), 2);
}

#[tokio::test]
async fn a_rename_takes_the_tags_place_and_a_removal_and_an_offline_change_are_carried() {
    let be = fake_worker();
    let mut a = device("Alice", &be);
    a.write("doc.md", "# doc\n");
    a.engine.queue_tag(set_tag("status", &tag("status", &["Todo", "Done"]))).unwrap();
    a.engine.queue_tag(set_tag("priority", &tag("priority", &["p1", "p2"]))).unwrap();
    a.cycle().await;

    // Cut short: the changes stay queued and shown, and go with the next write.
    be.lock().unwrap().fail_list_writes = 1;
    a.engine.queue_tag(set_tag("Status", &tag("Stage", &["Todo", "Done"]))).unwrap();
    a.engine.queue_tag(TagOp::Remove { name: "PRIORITY".into() }).unwrap();
    a.engine.queue_tag(set_tag("owner", &tag("owner", &["Sam"]))).unwrap();
    assert!(a.engine.cycle().await.is_err());
    assert_eq!(a.engine.library().state.tag_ops.len(), 3);
    let after = vec![tag("Stage", &["Todo", "Done"]), tag("owner", &["Sam"])];
    assert_eq!(a.status().tags, after);
    assert_eq!(manifest_of(&be).tags.len(), 2, "nothing stored yet");
    a.cycle().await;
    assert_eq!(manifest_of(&be).tags, after);
    assert!(a.engine.library().state.tag_ops.is_empty());
}

#[tokio::test]
async fn a_tag_change_the_worker_would_refuse_is_refused_here_in_a_sentence() {
    let be = fake_worker();
    let mut a = device("Alice", &be);
    a.write("doc.md", "# doc\n");
    a.engine.queue_tag(set_tag("status", &tag("status", &["Todo"]))).unwrap();
    a.engine.queue_tag(set_tag("priority", &tag("priority", &["p1"]))).unwrap();
    a.cycle().await;

    let refused = |a: &mut Device, op: TagOp| a.engine.queue_tag(op).unwrap_err();
    assert_eq!(refused(&mut a, set_tag("area", &tag("Status", &["x"]))), "There's already a tag called status.");
    assert_eq!(refused(&mut a, set_tag("priority", &tag("STATUS", &["x"]))), "There's already a tag called status.", "a rename onto another tag");
    assert_eq!(refused(&mut a, set_tag("area", &tag("area", &[]))), "A tag needs at least one value.");
    assert_eq!(refused(&mut a, set_tag("area", &tag("area", &["Web", "web"]))), "Web is there twice.");
    assert!(refused(&mut a, set_tag("area", &tag("a:b", &["x"]))).starts_with("A tag's name holds letters"));
    assert_eq!(refused(&mut a, TagOp::Remove { name: "area".into() }), "There's no tag called area.");
    assert!(a.engine.library().state.tag_ops.is_empty(), "nothing queued");

    // What a person typed is trimmed; a tag's own name in another case is a rename.
    a.engine.queue_tag(set_tag(" status ", &TagDef { desc: Some("  ".into()), ..tag(" Status", &[" Todo ", "Done"]) })).unwrap();
    assert_eq!(a.status().tags[0], tag("Status", &["Todo", "Done"]));

    // A full list takes no more, and a change of a tag in it still goes.
    for i in 2..TAGS_MAX {
        a.engine.queue_tag(set_tag(&format!("t{}", i), &tag(&format!("t{}", i), &["a"]))).unwrap();
    }
    assert_eq!(a.status().tags.len(), TAGS_MAX);
    assert_eq!(refused(&mut a, set_tag("more", &tag("more", &["a"]))), format!("A workspace can have {} tags at most.", TAGS_MAX));
    a.engine.queue_tag(set_tag("priority", &tag("priority", &["p1", "p2"]))).unwrap();
    a.cycle().await;
    assert_eq!(manifest_of(&be).tags.len(), TAGS_MAX, "stored, so the worker took it");
}

/* ---------- The flows ---------- */

#[tokio::test]
async fn bind_refused_when_bound() {
    let be = fake_worker();
    let alice = Arc::new(FakeRemote::new(&be, "d-alice"));
    let bob = Arc::new(FakeRemote::new(&be, "d-bob"));
    let bound = bind_domain(&alice, "Notes", "Alice's Mac").await.unwrap();
    assert_eq!(bound.workspace.name, "Notes");
    assert_eq!(bound.workspace.created_by.device_name, "Alice's Mac");

    match bind_domain(&bob, "Other", "Bob's Mac").await {
        Err(FlowError::AlreadyBound(w)) => {
            assert_eq!(w.id, bound.workspace.id);
            assert_eq!(w.name, "Notes");
        }
        other => panic!("second bind must be refused, got {:?}", other.map(|b| b.workspace)),
    }
    assert_eq!(manifest_of(&be).name, "Notes");
    let msg = super::flows::describe("notes.example.com", FlowError::AlreadyBound(bound.workspace.clone()));
    assert!(msg.contains("already holds \"Notes\""));
    assert!(msg.contains("Alice's Mac"));

    // Wipe frees it — and forgets everybody, the superadmin's devices too:
    // binding it again starts from a fresh key traded on the account.
    let wiped = wipe_all(&alice).await.unwrap();
    assert!(wiped.purged >= 1);
    assert_eq!(wiped.drive_kept, 0);
    assert!(be.lock().unwrap().bound.is_none());
    assert!(bind_domain(&bob, "Other", "Bob's Mac").await.is_err());
    trade_key(&be, "traded-for-a-fresh-key", "bob@example.com", "Bob");
    let fresh = Arc::new(FakeRemote::with_token(&be, "d-bob", "traded-for-a-fresh-key"));
    assert!(bind_domain(&fresh, "Other", "Bob's Mac").await.is_ok());
}

#[tokio::test]
async fn join_downloads_what_connect_uploaded() {
    let be = fake_worker();
    let events: Arc<dyn Events> = Arc::new(Collected::default());
    let a_root = tempfile::tempdir().unwrap();
    let a_state = tempfile::tempdir().unwrap();
    std::fs::create_dir_all(a_root.path().join("notes")).unwrap();
    std::fs::write(a_root.path().join("notes/hello.md"), "# hello\n").unwrap();
    std::fs::write(a_root.path().join("readme.md"), "root doc\n").unwrap();
    std::fs::write(a_root.path().join(".hidden.md"), "never\n").unwrap();

    let alice = Arc::new(FakeRemote::new(&be, "d-alice"));
    bind_domain(&alice, "Notes", "Alice's Mac").await.unwrap();
    let a_state_data = seed_upload(&alice, a_root.path(), a_state.path(), "Alice's Mac", &events, "a").await.unwrap();
    assert_eq!(a_state_data.files.len(), 2);
    assert_eq!(manifest_of(&be).files.len(), 2);
    assert!(a_state.path().join("base").read_dir().unwrap().count() == 2);

    let bob = Arc::new(FakeRemote::new(&be, "d-bob"));
    let parent = tempfile::tempdir().unwrap();
    let dest = parent.path().join("Notes");
    let b_state = tempfile::tempdir().unwrap();
    let b_state_data = seed_download(&bob, &dest, b_state.path(), &events, "b").await.unwrap();
    assert_eq!(b_state_data.files.len(), 2);
    assert_eq!(std::fs::read_to_string(dest.join("notes/hello.md")).unwrap(), "# hello\n");
    assert_eq!(std::fs::read_to_string(dest.join("readme.md")).unwrap(), "root doc\n");
    assert!(!dest.join(".hidden.md").exists());

    // A non-empty destination is refused.
    assert!(seed_download(&bob, &dest, b_state.path(), &events, "b").await.is_err());

    // Engines started on the seeded state have nothing to say.
    super::scan::write_json(&b_state.path().join("state.json"), &b_state_data).unwrap();
    let calls = be.lock().unwrap().list_writes;
    let mut b = device_at("Bob", &be, tempfile::TempDir::new().unwrap(), b_state);
    // The device helper made a fresh root; point the engine's state at the
    // downloaded folder by re-creating it there.
    drop(b);
    let b_state2 = tempfile::tempdir().unwrap();
    super::scan::write_json(&b_state2.path().join("state.json"), &b_state_data).unwrap();
    let dest_dir = tempfile::TempDir::new().unwrap();
    // Copy the downloaded files into the device's root, keeping mtimes
    // irrelevant: a snapshot mismatch only costs a hash, never a push.
    for rel in ["notes/hello.md", "readme.md"] {
        let target = dest_dir.path().join(LIBRARY_DIR).join(rel);
        std::fs::create_dir_all(target.parent().unwrap()).unwrap();
        std::fs::copy(dest.join(rel), target).unwrap();
    }
    b = device_at("Bob", &be, dest_dir, b_state2);
    b.cycle().await;
    assert_eq!(be.lock().unwrap().list_writes, calls, "a joined folder has nothing to push");
    assert_eq!(b.phase(), Phase::Idle);
}

#[tokio::test]
async fn resume_in_place_converges_without_conflict_copies() {
    let be = fake_worker();
    let mut a = device("Alice", &be);
    a.write("notes/one.md", "# one\n");
    a.write("notes/two.md", "# two\n");
    a.write("three.md", "# three\n");
    a.cycle().await;

    // Carol restored the same folder from a backup and has no engine state.
    let mut c = device("Carol", &be);
    c.write("notes/one.md", "# one\n");
    c.write("notes/two.md", "# two\n");
    c.write("three.md", "# three\n");
    c.write("only-here.md", "# new on carol's mac\n");
    let calls = be.lock().unwrap().list_writes;
    c.cycle().await;

    let mut files = c.files();
    files.sort();
    assert_eq!(files, vec!["notes/one.md", "notes/two.md", "only-here.md", "three.md"], "no conflict copies");
    assert_eq!(c.engine.library().state.files.len(), 4);
    let m = manifest_of(&be);
    assert_eq!(m.files.len(), 4);
    assert!(m.files.values().filter(|f| f.path != "only-here.md").all(|f| f.rev == 1), "identical files were not re-pushed");
    assert_eq!(be.lock().unwrap().list_writes, calls + 1, "one CAS, for the new file");

    // From here on Carol's folder syncs like any other.
    c.write("three.md", "# three, edited after the resume\n");
    c.cycle().await;
    assert_eq!(m.files.len(), 4);
    a.cycle().await;
    assert_eq!(a.read("three.md").as_deref(), Some("# three, edited after the resume\n"));
    assert_eq!(a.read("only-here.md").as_deref(), Some("# new on carol's mac\n"));
    assert_eq!(a.files().len(), 4);
}

/* ---------- The invite code and the redeem flow ---------- */

#[test]
fn a_minted_code_reads_back_the_way_it_was_written() {
    // The round trip that matters: what the app hashes when it mints an
    // invite has to be what it hashes when somebody types the code back in.
    for _ in 0..500 {
        let canonical = invite::random_code();
        assert_eq!(canonical.len(), 20, "100 bits, five to a character");
        assert!(
            !canonical.contains(['I', 'L', 'O', 'U']),
            "Crockford's alphabet drops the letters that read as digits: {}",
            canonical
        );
        let written = invite::format_code(&canonical);
        let groups: Vec<&str> = written.split('-').collect();
        assert_eq!(groups[0], "dkln", "self-identifying: {}", written);
        assert_eq!(groups.len(), 5, "the prefix and four groups: {}", written);
        assert!(groups[1..].iter().all(|g| g.len() == 5), "five to a group: {}", written);
        assert_eq!(invite::normalize_code(&written).as_deref(), Some(canonical.as_str()));
    }

    // Two codes in a row are two codes. (At 100 bits a collision here would
    // mean the randomness is not random, not that we got unlucky.)
    let mint: Vec<String> = (0..200).map(|_| invite::random_code()).collect();
    assert_eq!(mint.iter().collect::<BTreeSet<_>>().len(), 200);
    // Every character of the alphabet turns up: a mask that lost a bit would
    // still pass everything above while halving the entropy.
    let seen: BTreeSet<char> = mint.iter().flat_map(|c| c.chars()).collect();
    assert_eq!(seen.len(), 32, "all 32 Crockford characters, in 4000 of them");

    // Everything a chat client, a keyboard or a spreadsheet does to it.
    let canonical = "K7QM29XVR48TBHN3WGYD";
    for typed in [
        "dkln-K7QM2-9XVR4-8TBHN-3WGYD",
        "  dkln-k7qm2-9xvr4-8tbhn-3wgyd  ",
        "dkln k7qm2 9xvr4 8tbhn 3wgyd",
        "DKLN—K7QM2—9XVR4—8TBHN—3WGYD",
        "K7QM29XVR48TBHN3WGYD",
        "k7qm2-9xvr4-8tbhn-3wgyd",
    ] {
        assert_eq!(invite::normalize_code(typed).as_deref(), Some(canonical), "{}", typed);
    }
    // The confusables land where Crockford says they land.
    assert_eq!(invite::normalize_code("dkln-IL0M2-9XVR4-8TBHN-3WGYD").as_deref(), Some("110M29XVR48TBHN3WGYD"));
    assert_eq!(invite::normalize_code("dkln-o1om2-9xvr4-8tbhn-3wgyd").as_deref(), Some("010M29XVR48TBHN3WGYD"));

    // And what is not a code is not a code.
    for junk in ["", "dkln-", "K7QM29XVR48TBHN3WGY", "K7QM29XVR48TBHN3WGYDD", "K7QM29XVR48TBHN3WGY!", "hello"] {
        assert_eq!(invite::normalize_code(junk), None, "{:?} is not a code", junk);
    }
    // U is the one letter that is neither in the alphabet nor a confusable.
    assert_eq!(invite::normalize_code("dkln-U7QM2-9XVR4-8TBHN-3WGYD"), None);
}

#[test]
fn one_paste_fills_both_boxes() {
    let canonical = invite::random_code();
    let code = invite::format_code(&canonical);
    let line = invite::blob("https://notes.example.com", &code);
    assert_eq!(line, format!("doklin-invite https://notes.example.com {}", code));

    let both = invite::Pasted {
        endpoint: Some("https://notes.example.com".into()),
        code: Some(code.clone()),
    };
    assert_eq!(invite::parse_pasted(&line), both);
    // The line as a chat client delivers it: wrapped in a sentence, on its
    // own paragraph, with the full stop somebody typed after it.
    assert_eq!(
        invite::parse_pasted(&format!("Come and join us:\n\n  {}  .\n", line)),
        both,
        "a whole message carrying the line still parses"
    );
    // Either half on its own is worth filling in.
    assert_eq!(invite::parse_pasted(&code), invite::Pasted { endpoint: None, code: Some(code.clone()) });
    assert_eq!(
        invite::parse_pasted("notes.example.com"),
        invite::Pasted { endpoint: Some("https://notes.example.com".into()), code: None }
    );
    // The trap this design walks past: strip the punctuation out of
    // "https://notes.example.com" and what is left is twenty characters that
    // are every one of them in Crockford's alphabet — a perfectly good code.
    // Punctuation is what tells an address from a code, so the address never
    // lands in the code box.
    assert_eq!(invite::normalize_code("https://notes.example.com").as_deref(), Some("HTTPSN0TESEXAMP1EC0M"));
    assert_eq!(invite::parse_pasted("https://notes.example.com").code, None);
    // Nothing usable in, nothing out — the wizard leaves what was typed.
    assert_eq!(invite::parse_pasted("see you tomorrow"), invite::Pasted::default());
}

#[tokio::test]
async fn a_code_is_traded_for_a_token_of_this_macs_own() {
    let be = fake_worker();
    let alice = Arc::new(FakeRemote::new(&be, "d-alice"));
    let canonical = invite::random_code();
    let invited = alice
        .create_invite("  Bob@Example.com ", Some("Bob"), &invite::code_hash(&canonical), invite::expires_at(now_ms(), None))
        .await
        .unwrap();
    // The person is keyed by their address, normalized — inviting
    // "Bob@Example.com" again reaches this same row.
    assert_eq!(invited.email, "bob@example.com");
    assert_eq!(invited.name, "Bob");
    assert!(invited.expires_at > now_ms());

    // Bob's Mac has no credential at all, which is the point of the route.
    let bob = Arc::new(FakeRemote::with_token(&be, "d-bob", ""));
    let redeemed = bob.redeem(&canonical, "Bob's Mac").await.expect("the code works once");
    assert_eq!(redeemed.member.email, "bob@example.com");
    assert_eq!(redeemed.member.id, invited.member_id, "the same person the invite named");
    assert_eq!(redeemed.member.role, "member");
    assert!(!redeemed.token.is_empty());
    assert_ne!(redeemed.token, OWNER_TOKEN, "a member's credential is not the owner's");

    // The formatted code redeems too: both ends canonicalize first.
    let canonical2 = invite::random_code();
    alice
        .create_invite("carol@example.com", None, &invite::code_hash(&canonical2), invite::expires_at(now_ms(), None))
        .await
        .unwrap();
    let typed = invite::normalize_code(&format!("  {}  ", invite::format_code(&canonical2))).unwrap();
    assert!(bob.redeem(&typed, "Carol's Mac").await.is_ok());
}

#[tokio::test]
async fn a_code_works_once_and_a_stale_one_not_at_all() {
    let be = fake_worker();
    let alice = Arc::new(FakeRemote::new(&be, "d-alice"));
    let bob = Arc::new(FakeRemote::with_token(&be, "d-bob", ""));

    let first = invite::random_code();
    alice
        .create_invite("bob@example.com", Some("Bob"), &invite::code_hash(&first), invite::expires_at(now_ms(), None))
        .await
        .unwrap();
    assert!(bob.redeem(&first, "Bob's Mac").await.is_ok());
    // One-time: the row went with the redeem, so the second try cannot tell
    // itself apart from a code that never existed.
    assert!(matches!(bob.redeem(&first, "Bob's other Mac").await, Err(RemoteError::Unauthorized)));
    assert!(matches!(bob.redeem(&invite::random_code(), "Nobody's Mac").await, Err(RemoteError::Unauthorized)));

    // A second invite for the same person kills the one they had: a second
    // Mac never needs an invite, so a second invite is always "lost the code".
    let second = invite::random_code();
    let third = invite::random_code();
    alice
        .create_invite("dana@example.com", None, &invite::code_hash(&second), invite::expires_at(now_ms(), None))
        .await
        .unwrap();
    alice
        .create_invite("dana@example.com", None, &invite::code_hash(&third), invite::expires_at(now_ms(), None))
        .await
        .unwrap();
    assert!(matches!(bob.redeem(&second, "Dana's Mac").await, Err(RemoteError::Unauthorized)));
    assert!(bob.redeem(&third, "Dana's Mac").await.is_ok());

    // Expiring, and expired reads exactly like unknown.
    let stale = invite::random_code();
    alice
        .create_invite("erin@example.com", None, &invite::code_hash(&stale), invite::expires_at(now_ms(), None))
        .await
        .unwrap();
    for held in be.lock().unwrap().invites.values_mut() {
        held.expires_at = now_ms() - 1;
    }
    assert!(matches!(bob.redeem(&stale, "Erin's Mac").await, Err(RemoteError::Unauthorized)));
    // And it is gone: the only row time can delete is one somebody tried to
    // use, which is what makes "expiring" true without a reaper.
    assert!(be.lock().unwrap().invites.is_empty());

    // An invite may not be dated past what the worker accepts, whatever is
    // asked for.
    let far = invite::expires_at(now_ms(), Some(365));
    assert!(far <= now_ms() + u64::from(invite::MAX_DAYS) * 24 * 60 * 60 * 1000);
}

#[tokio::test]
async fn an_invited_mac_joins_and_syncs_with_its_own_token() {
    let be = fake_worker();
    let events: Arc<dyn Events> = Arc::new(Collected::default());
    let a_root = tempfile::tempdir().unwrap();
    let a_state = tempfile::tempdir().unwrap();
    std::fs::write(a_root.path().join("readme.md"), "root doc\n").unwrap();

    let alice = Arc::new(FakeRemote::new(&be, "d-alice"));
    bind_domain(&alice, "Notes", "Alice's Mac").await.unwrap();
    seed_upload(&alice, a_root.path(), a_state.path(), "Alice's Mac", &events, "a").await.unwrap();

    let canonical = invite::random_code();
    alice
        .create_invite("bob@example.com", Some("Bob"), &invite::code_hash(&canonical), invite::expires_at(now_ms(), None))
        .await
        .unwrap();
    let redeemed = Arc::new(FakeRemote::with_token(&be, "d-bob", ""))
        .redeem(&canonical, "Bob's Mac")
        .await
        .unwrap();

    // From here an invitee's flow is any joining device's: the token the
    // redeem minted goes into the download.
    let bob = Arc::new(FakeRemote::with_token(&be, "d-bob", &redeemed.token));
    let parent = tempfile::tempdir().unwrap();
    let dest = parent.path().join("Notes");
    let b_state = tempfile::tempdir().unwrap();
    let state = seed_download(&bob, &dest, b_state.path(), &events, "b").await.unwrap();
    assert_eq!(state.files.len(), 1);
    assert_eq!(std::fs::read_to_string(dest.join("readme.md")).unwrap(), "root doc\n");

    // And it writes: a member is not a limited account.
    // What it cannot do is administer the domain.
    let page = bob.list_page(0, None).await.unwrap();
    let change = Change { seen: page.seq.unwrap(), pages: Some(BTreeMap::new()), ..Default::default() };
    assert!(bob.post_change(&change).await.is_ok(), "the file list is not role-gated");
    assert!(matches!(bob.wipe().await, Err(RemoteError::Forbidden)));
    assert!(matches!(
        bob.create_invite("eve@example.com", None, &invite::code_hash(&invite::random_code()), invite::expires_at(now_ms(), None))
            .await,
        Err(RemoteError::Forbidden)
    ));

    // A token nobody minted is refused outright, wherever it is presented.
    let nobody = FakeRemote::with_token(&be, "d-eve", "not-a-token");
    assert!(matches!(nobody.meta().await, Err(RemoteError::Unauthorized)));
    assert!(matches!(nobody.list_page(0, None).await, Err(RemoteError::Unauthorized)));

    // And the superadmin's own device is untouched by any of it.
    assert!(alice.meta().await.is_ok());
}

/* ---------- Attribution by person ---------- */

#[tokio::test]
async fn work_is_signed_with_the_person_the_domain_says_this_mac_is() {
    let be = fake_worker();
    let ada = superadmin(&be);

    let mut a = device("Alice", &be);
    // The probe is where identity arrives, and the probe is what happens
    // before this engine writes anything.
    a.engine.probe_worker().await;
    a.write("doc.md", "written by a person\n");
    a.cycle().await;
    a.publish("doc.md", Some("the-doc")).unwrap();
    a.cycle().await;

    let m = manifest_of(&be);
    let f = m.files.values().next().unwrap();
    assert_eq!(f.by, ada.id, "the manifest carries the id");
    assert_eq!(m.public["the-doc"].by, ada.id, "a published page too");
    assert!(!f.by.contains("Alice"), "and never the Mac's name");

    // Nothing downstream is handed an id: the engine resolves what it emits
    // through the directory the same probe brought, so no surface needs a
    // second answer to "who is m-00000001".
    let status = a.status();
    assert_eq!(status.me, "Ada");
    assert_eq!(status.public[0].by, "Ada");

    // Deleting is attribution too.
    a.delete("doc.md");
    a.cycle().await;
    assert_eq!(manifest_of(&be).tombstones.values().next().unwrap().by, ada.id);
}

#[tokio::test]
async fn a_conflict_copy_is_named_after_the_person_not_the_id() {
    let be = fake_worker();
    let owner = FakeRemote::new(&be, "d-alice");
    let token = invite_and_redeem(&be, &owner, "bob@example.com", "Bob Mbeki", "d-bob").await;

    let mut a = device("Alice", &be);
    let mut b = device_as("Bob", &be, tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap(), &token);
    a.engine.probe_worker().await;
    b.engine.probe_worker().await;

    a.write("doc.md", "shared line\n");
    a.cycle().await;
    b.cycle().await;

    a.write("doc.md", "ada's take on the line\n");
    a.cycle().await;
    b.write("doc.md", "bob's very different take\n");
    b.cycle().await;

    // The copy is a real file with a real name: an id in it would help
    // nobody, so this is the one place the engine has to resolve.
    let copies: Vec<String> = b.files().into_iter().filter(|p| p.contains("(conflict — ")).collect();
    assert_eq!(copies.len(), 1, "exactly one conflict copy, got {:?}", b.files());
    assert!(copies[0].contains("(conflict — Ada"), "named after a person: {}", copies[0]);
    assert!(!copies[0].contains("m-"), "not after an id: {}", copies[0]);
    assert_eq!(b.events.of(EV_CONFLICT)[0]["by"], "Ada");

    // And the other way round, so it is the *author* being resolved rather
    // than whoever happens to be reading.
    b.write("doc.md", "bob again\n");
    b.cycle().await;
    a.write("doc.md", "ada again\n");
    a.cycle().await;
    let hers: Vec<String> = a.files().into_iter().filter(|p| p.contains("(conflict — ")).collect();
    assert!(hers.iter().any(|p| p.contains("(conflict — Bob Mbeki")), "got {:?}", hers);
}

/// Somebody about to mention a person is offered whoever joined since this
/// engine last asked: the `@` list opening asks again, once a gap at most.
#[tokio::test(start_paused = true)]
async fn the_directory_is_asked_for_again_when_somebody_is_about_to_be_picked() {
    let be = fake_worker();
    let mut a = device("Alice", &be);
    a.cycle().await;
    let before = be.lock().unwrap().meta_calls;
    let names = |list: Vec<crate::cloud::status::DirectoryPerson>| list.into_iter().map(|p| p.name).collect::<Vec<_>>();

    // Fresh from the pass: nothing is asked, whoever wants it.
    let bob = add_person(&be, "bob@example.com", "Bob");
    assert!(!names(a.engine.directory(true).await).contains(&"Bob".to_string()), "not heard of yet");
    assert_eq!(be.lock().unwrap().meta_calls, before, "what is held is new enough");

    // Old, and only read: still nothing is asked.
    tokio::time::sleep(DIRECTORY_MIN_GAP + Duration::from_secs(1)).await;
    a.engine.directory(false).await;
    assert_eq!(be.lock().unwrap().meta_calls, before, "a read asks nobody");

    // Old, and somebody is picking: asked once, and Bob is there.
    let listed = a.engine.directory(true).await;
    assert_eq!(be.lock().unwrap().meta_calls, before + 1);
    let him = listed.iter().find(|p| p.id == bob.id).expect("Bob is listed now");
    assert!(him.person.is_none() && !him.gone, "a person, here");
    a.engine.directory(true).await;
    assert_eq!(be.lock().unwrap().meta_calls, before + 1, "not again inside the gap");
}

#[tokio::test(start_paused = true)]
async fn a_manifest_naming_a_stranger_asks_the_domain_once_who_they_are() {
    let be = fake_worker();
    let ada = superadmin(&be).id;
    let mut a = device("Alice", &be);
    a.write("mine.md", "mine\n");
    a.cycle().await;
    let before = be.lock().unwrap().meta_calls;

    // Somebody joined and wrote something. Their id means nothing here yet,
    // and a name that only arrives on the next launch is not a name.
    let bob = add_person(&be, "bob@example.com", "Bob");
    let sign_as = |be: &SharedWorker, by: &str| {
        let mut b = be.lock().unwrap();
        let f = b.manifest.files.values_mut().next().unwrap();
        f.rev += 1;
        f.mtime = now_ms();
        f.by = by.to_string();
        b.seq += 1;
    };
    sign_as(&be, &bob.id);
    tokio::time::sleep(DIRECTORY_MIN_GAP + Duration::from_secs(1)).await;
    a.cycle().await;
    assert_eq!(be.lock().unwrap().meta_calls, before + 1, "the stranger is what asked");

    // An id belonging to nobody — a person since removed — never resolves.
    // That costs one ask per gap, and never one per cycle.
    sign_as(&be, "m-deadbeef");
    be.lock().unwrap().members.clear();
    let asked = be.lock().unwrap().meta_calls;
    for _ in 0..3 {
        a.cycle().await;
    }
    assert_eq!(be.lock().unwrap().meta_calls, asked, "not once a cycle");
    tokio::time::sleep(DIRECTORY_MIN_GAP + Duration::from_secs(1)).await;
    a.cycle().await;
    assert_eq!(be.lock().unwrap().meta_calls, asked + 1, "once a gap at the very most");

    // And it is shown exactly as it stands rather than becoming "someone":
    // the app never invents an author it does not have.
    a.write("mine.md", "mine again\n");
    a.publish("mine.md", Some("mine")).unwrap();
    a.cycle().await;
    assert_eq!(a.status().me, ada, "the directory went, and Ada's name with it");
    assert_eq!(a.status().public[0].by, ada);
}

/* ---------- The People panel ---------- */

/// Invite `email`, redeem the code on `device_id`, and answer the token that
/// Mac now holds — the whole of "somebody joined", as the two commands behind
/// the panel run it.
async fn invite_and_redeem(be: &SharedWorker, owner: &FakeRemote, email: &str, name: &str, device_id: &str) -> String {
    let code = invite::random_code();
    owner
        .create_invite(email, Some(name), &invite::code_hash(&code), invite::expires_at(now_ms(), None))
        .await
        .unwrap();
    FakeRemote::with_token(be, device_id, "")
        .redeem(&code, &format!("{}'s Mac", name))
        .await
        .unwrap()
        .token
}

#[tokio::test]
async fn the_owner_sees_everyone_and_what_each_of_them_holds() {
    let be = fake_worker();
    let owner = FakeRemote::new(&be, "d-alice");

    let bob_token = invite_and_redeem(&be, &owner, "bob@example.com", "Bob", "d-bob").await;
    // Bob lost the code for his second Mac and asked again: one more invite,
    // one more credential, the same person.
    invite_and_redeem(&be, &owner, "Bob@example.com", "Bob", "d-bob-2").await;
    // Carol was invited and has not redeemed yet.
    let carol_code = invite::random_code();
    let carol_invite = owner
        .create_invite("carol@example.com", Some("Carol"), &invite::code_hash(&carol_code), invite::expires_at(now_ms(), Some(3)))
        .await
        .unwrap();

    let members = owner.list_members().await.unwrap();
    let bob = members.iter().find(|m| m.email == "bob@example.com").expect("Bob is a person here");
    let carol = members.iter().find(|m| m.email == "carol@example.com").expect("Carol is too");
    assert_eq!(bob.devices, 2, "one row per Mac, counted from the tokens");
    assert_eq!(carol.devices, 0, "invited is not signed in");
    assert_eq!(bob.role, "member");

    // The pending list is what has not been traded in. Bob's two codes are
    // both spent, so neither is on it.
    let invites = owner.list_invites().await.unwrap();
    assert_eq!(invites.len(), 1);
    assert_eq!(invites[0].id, carol_invite.id);
    assert_eq!(invites[0].email, "carol@example.com");

    // Every signed-in Mac, named — and never the credential that names it.
    let devices = owner.list_devices().await.unwrap();
    assert_eq!(devices.len(), 2);
    assert!(devices.iter().all(|t| t.member_id == bob.id));
    assert!(devices.iter().any(|t| t.device_id.as_deref() == Some("d-bob") && t.device_name.as_deref() == Some("Bob's Mac")));
    assert!(
        devices.iter().all(|t| t.id != bob_token),
        "the list names a credential; it does not carry one"
    );
}

#[tokio::test]
async fn people_is_everybodys_to_see_and_an_owners_to_change() {
    let be = fake_worker();
    let owner = FakeRemote::new(&be, "d-alice");
    let ada = superadmin(&be);
    let token = invite_and_redeem(&be, &owner, "bob@example.com", "Bob", "d-bob").await;

    let seen = super::people_of(&owner, "d-alice", "notes.example.com").await.unwrap();
    assert_eq!(seen.role, "superadmin");
    assert_eq!(seen.me, ada.id);
    assert_eq!(seen.device_id, "d-alice");
    assert_eq!(seen.members.len(), 2);
    assert_eq!(seen.devices.len(), 1);
    assert!(seen.can.iter().any(|c| c == "people.invite"));

    // A member sees who is here — a workspace you belong to is one whose
    // people you can name — their own devices, and none of what is an owner's
    // to act on. Nothing on disk said which they are: the domain did, and the
    // view asked for exactly the lists that role is answered.
    let bob = FakeRemote::with_token(&be, "d-bob", &token);
    let mine = super::people_of(&bob, "d-bob", "notes.example.com").await.unwrap();
    assert_eq!(mine.role, "member");
    assert_eq!(mine.device_id, "d-bob");
    assert_eq!(mine.members.len(), 2, "the People list answers a member");
    assert_eq!(Some(&mine.me), mine.members.iter().find(|m| m.email == "bob@example.com").map(|m| &m.id));
    assert!(mine.members.iter().any(|m| m.id == ada.id && m.role == "superadmin"));
    assert!(mine.invites.is_empty());
    assert_eq!(mine.devices.len(), 1, "their own Mac, and nobody else's");
    assert_eq!(mine.devices[0].device_id.as_deref(), Some("d-bob"));
    assert_eq!(mine.can, vec!["work".to_string(), "people.see".to_string(), "devices.own".to_string()]);
    assert!(matches!(bob.list_invites().await, Err(RemoteError::Forbidden)), "…and the routes agree");

    // A credential nobody minted is a failure, not a role.
    let nobody = FakeRemote::with_token(&be, "d-eve", "not-a-token");
    let err = super::people_of(&nobody, "d-eve", "notes.example.com").await.unwrap_err();
    assert!(err.contains("rejected this token"), "{}", err);

    // The trap in the sentences: a 404 on a people route is the row it named
    // being gone, which must not come back as "that domain holds no
    // workspace yet".
    let gone = super::describe_people("notes.example.com", RemoteError::NotFound);
    assert!(gone.contains("isn't on notes.example.com any more"), "{}", gone);
    // And on the way back out, a 404 from a removal is success: the row is
    // gone, which is what was asked for.
    assert!(super::revoked("notes.example.com", Err(RemoteError::NotFound)).is_ok());
}

#[tokio::test]
async fn a_role_is_the_persons_and_lands_on_their_next_call() {
    let be = fake_worker();
    let owner = FakeRemote::new(&be, "d-alice");
    let ada = superadmin(&be);
    let token = invite_and_redeem(&be, &owner, "bob@example.com", "Bob", "d-bob").await;
    let bob = FakeRemote::with_token(&be, "d-bob", &token);
    let bob_id = super::people_of(&bob, "d-bob", "d").await.unwrap().me;

    assert!(matches!(bob.set_member_role(&bob_id, "owner").await, Err(RemoteError::Forbidden)));
    assert_eq!(owner.set_member_role(&bob_id, "owner").await.unwrap().role, "owner");

    // The same token, untouched: an owner's routes answer it now.
    let mine = super::people_of(&bob, "d-bob", "d").await.unwrap();
    assert_eq!(mine.role, "owner");
    assert_eq!(mine.devices.len(), 1);
    assert!(bob.list_invites().await.is_ok());

    // An owner cannot change their own row, and nobody can change the
    // superadmin's — the role moves only when somebody trades a key.
    assert!(bob.set_member_role(&bob_id, "member").await.is_err());
    assert!(bob.delete_member(&bob_id).await.is_err());
    assert!(bob.set_member_role(&ada.id, "member").await.is_err());
    assert!(bob.delete_member(&ada.id).await.is_err());
    assert!(owner.delete_member(&ada.id).await.is_err());
    let people = owner.list_members().await.unwrap();
    assert_eq!(people.iter().filter(|m| m.role != "member").count(), 2, "several owners");
    assert_eq!(people.iter().filter(|m| m.role == "superadmin").count(), 1, "one superadmin");

    // And a member again, on the next call.
    owner.set_member_role(&bob_id, "member").await.unwrap();
    assert_eq!(super::people_of(&bob, "d-bob", "d").await.unwrap().role, "member");
    assert!(matches!(bob.list_invites().await, Err(RemoteError::Forbidden)));
}

#[tokio::test]
async fn a_signed_out_mac_is_told_its_access_was_removed() {
    let be = fake_worker();
    let mut alice = device("Alice", &be);
    alice.write("readme.md", "root doc\n");
    alice.cycle().await;

    let owner = FakeRemote::new(&be, "d-alice");
    let token = invite_and_redeem(&be, &owner, "bob@example.com", "Bob", "d-bob").await;
    let mut bob = device_as("Bob", &be, tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap(), &token);
    bob.cycle().await;
    assert_eq!(bob.read("readme.md").as_deref(), Some("root doc\n"));
    assert!(!bob.engine.was_removed());

    // An owner finds that Mac in the list and signs it out.
    let row = owner
        .list_devices()
        .await
        .unwrap()
        .into_iter()
        .find(|t| t.device_id.as_deref() == Some("d-bob"))
        .expect("Bob's Mac is listed");
    owner.sign_out_device(&row.id).await.unwrap();

    // It bites on the very next call: the bearer resolves through the table
    // the delete emptied, so there is no session to wait out. And the refusal
    // says why — which is what ends the engine and takes the copy off this
    // Mac (mod.rs `access_removed`); the engine itself deletes nothing.
    bob.write("late.md", "written after the sign-out\n");
    assert!(matches!(bob.engine.cycle().await, Err(RemoteError::Removed)));
    assert!(bob.engine.was_removed());
    assert!(!manifest_of(&be).files.values().any(|f| f.path == "late.md"));
    assert!(bob.root.path().join("Library/readme.md").exists(), "the engine touched nothing on its way out");
    // The person stays: a Mac was signed out, not a colleague removed.
    assert!(owner.list_members().await.unwrap().iter().any(|m| m.email == "bob@example.com"));
    assert!(owner.list_devices().await.unwrap().is_empty());

    // And the owner's own sync never noticed any of it.
    alice.write("after.md", "still fine\n");
    alice.cycle().await;
    assert!(manifest_of(&be).files.values().any(|f| f.path == "after.md"));
}

#[tokio::test]
async fn a_token_the_domain_merely_does_not_know_removes_nothing() {
    let be = fake_worker();
    let mut alice = device("Alice", &be);
    alice.write("readme.md", "root doc\n");
    alice.cycle().await;
    let owner = FakeRemote::new(&be, "d-alice");
    let token = invite_and_redeem(&be, &owner, "bob@example.com", "Bob", "d-bob").await;
    let mut bob = device_as("Bob", &be, tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap(), &token);
    bob.cycle().await;

    // The domain is wiped: everybody's token stops working, and nobody's was
    // taken away. That is "not signed in" — sync stops, the copy stays.
    owner.wipe().await.unwrap();
    bob.write("mine.md", "still here\n");
    assert!(matches!(bob.engine.cycle().await, Err(RemoteError::Unauthorized)));
    assert_eq!(bob.phase(), Phase::Revoked);
    assert!(!bob.engine.was_removed());

    // The superadmin's own Mac the same: a wiped domain knows nobody.
    assert!(matches!(alice.engine.cycle().await, Err(RemoteError::Unauthorized)));
    assert_eq!(alice.phase(), Phase::Revoked);
    assert!(!alice.engine.was_removed());
}

#[tokio::test]
async fn every_mac_obeys_a_removal_the_superadmins_own_included() {
    let be = fake_worker();
    let mut alice = device("Alice", &be);
    alice.write("mine.md", "my own notes\n");
    alice.cycle().await;
    let owner = FakeRemote::new(&be, "d-alice");
    let token = invite_and_redeem(&be, &owner, "bob@example.com", "Bob", "d-bob").await;
    let mut bob = device_as("Bob", &be, tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap(), &token);
    bob.cycle().await;
    // No device is special: told its access was removed, each one obeys.
    be.lock().unwrap().says_removed_to_all = true;
    let _ = alice.engine.cycle().await;
    assert!(alice.engine.was_removed(), "the superadmin's Mac too");
    let _ = bob.engine.cycle().await;
    assert!(bob.engine.was_removed());
}

#[tokio::test]
async fn a_device_is_added_with_a_code_by_anyone_for_themselves() {
    let be = fake_worker();
    let owner = FakeRemote::new(&be, "d-alice");
    let code_for = |remote: &FakeRemote| {
        let remote = remote.clone();
        async move {
            let code = invite::random_code();
            remote.device_code(&invite::code_hash(&code), invite::device_code_expires_at(now_ms())).await.map(|_| code)
        }
    };
    let join = |code: String, device: &'static str, name: &'static str| {
        let be = be.clone();
        async move { FakeRemote::with_token(&be, device, "").redeem(&code, name).await }
    };

    // The superadmin adds one like anybody, and it is the superadmin too.
    let ada = superadmin(&be);
    let mini = join(code_for(&owner).await.unwrap(), "d-ada-mini", "Ada's mini").await.unwrap();
    assert_eq!(mini.member.id, ada.id);
    let mini = FakeRemote::with_token(&be, "d-ada-mini", &mini.token);
    let as_mini = super::people_of(&mini, "d-ada-mini", "d").await.unwrap();
    assert_eq!(as_mini.role, "superadmin");
    assert_ne!(as_mini.token_id, FIRST_DEVICE, "…on a row of its own, which can be signed out");

    // A member, with nobody's leave: a phone of their own, signed in as them
    // on a credential of its own.
    let bob_token = invite_and_redeem(&be, &owner, "bob@example.com", "Bob", "d-bob").await;
    let bob = FakeRemote::with_token(&be, "d-bob", &bob_token);
    let code = code_for(&bob).await.unwrap();
    let phone = join(code.clone(), "d-bob-phone", "Bob's iPhone").await.unwrap();
    assert_ne!(phone.token, bob_token);
    assert!(matches!(join(code, "d-thief", "Somebody").await, Err(RemoteError::Unauthorized)), "a code works once");
    let phone_remote = FakeRemote::with_token(&be, "d-bob-phone", &phone.token);
    let as_phone = super::people_of(&phone_remote, "d-bob-phone", "d").await.unwrap();
    assert_eq!(as_phone.me, super::people_of(&bob, "d-bob", "d").await.unwrap().me);

    // A member is listed their own devices and nobody else's; an owner everyone's.
    let mine = super::people_of(&bob, "d-bob", "d").await.unwrap();
    assert_eq!(mine.devices.len(), 2);
    assert!(mine.devices.iter().all(|d| d.member_id == mine.me));
    assert_eq!(super::people_of(&owner, "d-alice", "d").await.unwrap().devices.len(), 3);

    // Somebody else's is, to a member, not there — and the superadmin's, to
    // an owner, is theirs alone; their own they sign out — and that device is
    // told so, which is what has it delete its copy.
    let minis_row = as_mini.token_id.clone();
    assert!(matches!(bob.sign_out_device(&minis_row).await, Err(RemoteError::NotFound)));
    let carol = invite_and_redeem(&be, &owner, "carol@example.com", "Carol", "d-carol").await;
    let carol_id = super::people_of(&FakeRemote::with_token(&be, "d-carol", &carol), "d-carol", "d").await.unwrap().me;
    owner.set_member_role(&carol_id, "owner").await.unwrap();
    let refused = FakeRemote::with_token(&be, "d-carol", &carol).sign_out_device(&minis_row).await.unwrap_err();
    assert!(refused.to_string().contains("only they"), "{refused}");
    assert!(mini.meta().await.is_ok());
    owner.delete_member(&carol_id).await.unwrap();
    bob.sign_out_device(&phone.token_id).await.unwrap();
    assert!(matches!(phone_remote.meta().await, Err(RemoteError::Removed)));

    // A device that leaves ends its own sign-in: forgotten, and told to
    // delete nothing.
    mini.end_session().await.unwrap();
    assert!(matches!(mini.meta().await, Err(RemoteError::Unauthorized)));
    assert_eq!(super::people_of(&owner, "d-alice", "d").await.unwrap().devices.len(), 1);
}

#[tokio::test]
async fn nobody_signs_out_the_mac_in_hand_and_no_owners_code_outlives_them() {
    let be = fake_worker();
    let owner = FakeRemote::new(&be, "d-alice");
    let ada = superadmin(&be);
    let token = invite_and_redeem(&be, &owner, "bob@example.com", "Bob", "d-bob").await;
    invite_and_redeem(&be, &owner, "carol@example.com", "Carol", "d-carol").await;
    let bob = FakeRemote::with_token(&be, "d-bob", &token);
    let mine = super::people_of(&bob, "d-bob", "d").await.unwrap();
    let bob_id = mine.me.clone();
    owner.set_member_role(&bob_id, "owner").await.unwrap();

    // Which row is this Mac's credential comes with the answer, so the view
    // never offers it — and the domain refuses it anyway.
    let mine = super::people_of(&bob, "d-bob", "d").await.unwrap();
    let my_row = mine.token_id.clone();
    assert!(mine.devices.iter().any(|d| d.id == my_row));
    assert!(bob.sign_out_device(&my_row).await.is_err());

    // A code is a way in as the person it is for. One for another owner's
    // address — the superadmin's above all, whose row nobody can remove — is not
    // an owner's to make…
    let hash = |code: &str| invite::code_hash(code);
    let soon = invite::expires_at(now_ms(), None);
    assert!(bob.create_invite("ada@example.com", None, &hash(&invite::random_code()), soon).await.is_err());
    assert!(owner.create_invite("ada@example.com", None, &hash(&invite::random_code()), soon).await.is_ok());
    // …and one he makes for a member's row, and keeps, dies with his role.
    let kept = invite::random_code();
    bob.create_invite("carol@example.com", None, &hash(&kept), soon).await.unwrap();
    owner.delete_member(&bob_id).await.unwrap();
    assert!(owner.list_invites().await.unwrap().is_empty(), "every unused code went with the owner who could have kept one");
    assert!(matches!(
        FakeRemote::with_token(&be, "d-bob", "").redeem(&kept, "Bob again").await,
        Err(RemoteError::Unauthorized)
    ));
    assert!(owner.list_members().await.unwrap().iter().any(|m| m.id == ada.id && m.role == "superadmin"));
}

#[tokio::test(start_paused = true)]
async fn the_engine_task_ends_itself_when_access_is_removed() {
    let be = fake_worker();
    let mut alice = device("Alice", &be);
    alice.write("readme.md", "root doc\n");
    alice.cycle().await;
    let owner = FakeRemote::new(&be, "d-alice");
    let token = invite_and_redeem(&be, &owner, "bob@example.com", "Bob", "d-bob").await;
    let bob = device_as("Bob", &be, tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap(), &token);
    let root = bob.root.path().to_path_buf();
    let (cmd_tx, cmd_rx) = tokio::sync::mpsc::unbounded_channel::<EngineCmd>();
    let (_fs_tx, fs_rx) = tokio::sync::mpsc::unbounded_channel();
    let Device { engine, root: root_dir, _state, .. } = bob;
    let task = tokio::spawn(engine.run(cmd_rx, fs_rx));
    for _ in 0..10 {
        tokio::task::yield_now().await;
    }
    assert!(root.join("Library/readme.md").exists(), "joined and in step");
    assert!(!task.is_finished());

    // Bob is removed while his Mac sits idle. Nothing is typed, nothing is
    // touched: the 15-second poll is what hears it, and the task ends there —
    // with the folder exactly as it was, for the manager to take away.
    let bob_id = owner.list_members().await.unwrap().into_iter().find(|m| m.email == "bob@example.com").unwrap().id;
    owner.delete_member(&bob_id).await.unwrap();
    tokio::time::sleep(Duration::from_secs(16)).await;
    assert_eq!(task.await.unwrap(), Exit::Removed);
    assert!(root.join("Library/readme.md").exists());
    drop(cmd_tx);

    // An engine that starts already removed never syncs at all: the first
    // contact hears it.
    let late = device_as("Bob", &be, tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap(), &token);
    let (_cmd_tx, cmd_rx) = tokio::sync::mpsc::unbounded_channel::<EngineCmd>();
    let (_fs_tx, fs_rx) = tokio::sync::mpsc::unbounded_channel();
    let late_root = late.root.path().to_path_buf();
    let Device { engine, root: late_dir, _state: late_state, .. } = late;
    assert_eq!(engine.run(cmd_rx, fs_rx).await, Exit::Removed);
    assert!(std::fs::read_dir(late_root.join(LIBRARY_DIR)).unwrap().next().is_none(), "nothing was downloaded");
    drop((root_dir, _state, late_dir, late_state));
}

#[tokio::test]
async fn revoking_a_person_takes_every_mac_and_the_code_they_had() {
    let be = fake_worker();
    let owner = FakeRemote::new(&be, "d-alice");
    let first = invite_and_redeem(&be, &owner, "bob@example.com", "Bob", "d-bob").await;
    let second = invite_and_redeem(&be, &owner, "bob@example.com", "Bob", "d-bob-2").await;
    invite_and_redeem(&be, &owner, "carol@example.com", "Carol", "d-carol").await;
    // A third code, minted and never used — it has to go with the person too.
    let pending = invite::random_code();
    owner
        .create_invite("bob@example.com", None, &invite::code_hash(&pending), invite::expires_at(now_ms(), None))
        .await
        .unwrap();

    let bob = owner.list_members().await.unwrap().into_iter().find(|m| m.email == "bob@example.com").unwrap();
    owner.delete_member(&bob.id).await.unwrap();

    let left = owner.list_members().await.unwrap();
    assert!(left.iter().all(|m| m.email != "bob@example.com"));
    let carol = left.iter().find(|m| m.email == "carol@example.com").expect("Carol stays");
    assert_eq!(carol.devices, 1, "Carol kept her Mac");
    // Both of Bob's Macs — each told its access was removed, which is what
    // has it delete its copy — and the code he never used.
    for token in [&first, &second] {
        let mac = FakeRemote::with_token(&be, "d-bob", token);
        assert!(matches!(mac.meta().await, Err(RemoteError::Removed)));
    }
    assert!(owner.list_invites().await.unwrap().is_empty());
    assert!(matches!(
        FakeRemote::with_token(&be, "d-bob", "").redeem(&pending, "Bob's third Mac").await,
        Err(RemoteError::Unauthorized)
    ));
    // Asking twice is not an error the panel should show: the row is gone,
    // which is what was asked for.
    assert!(super::revoked("notes.example.com", owner.delete_member(&bob.id).await).is_ok());
}

#[tokio::test]
async fn an_invite_can_be_withdrawn_before_anybody_trades_it_in() {
    let be = fake_worker();
    let owner = FakeRemote::new(&be, "d-alice");
    let code = invite::random_code();
    let invite = owner
        .create_invite("bob@example.com", Some("Bob"), &invite::code_hash(&code), invite::expires_at(now_ms(), None))
        .await
        .unwrap();
    assert_eq!(owner.list_invites().await.unwrap().len(), 1);

    owner.delete_invite(&invite.id).await.unwrap();
    assert!(owner.list_invites().await.unwrap().is_empty());
    assert!(matches!(
        FakeRemote::with_token(&be, "d-bob", "").redeem(&code, "Bob's Mac").await,
        Err(RemoteError::Unauthorized)
    ));

    // The person stays: they were invited, not signed in, and inviting them
    // again reaches the same row rather than making a second Bob.
    let people = owner.list_members().await.unwrap();
    let bob = people.iter().find(|m| m.email == "bob@example.com").expect("Bob is a person here");
    assert_eq!(bob.devices, 0);
    let again = invite::random_code();
    let re = owner
        .create_invite("bob@example.com", None, &invite::code_hash(&again), invite::expires_at(now_ms(), None))
        .await
        .unwrap();
    assert_eq!(re.member_id, bob.id);
    assert_eq!(re.name, "Bob", "a re-invite without a name does not rename anybody");
}

#[tokio::test]
async fn the_superadmin_is_one_person_on_every_device_of_theirs() {
    let be = fake_worker();
    let owner = FakeRemote::new(&be, "d-alice");
    let ada = superadmin(&be);
    assert_eq!(ada.role, "superadmin");

    // Inviting the superadmin's own address changes nothing about them, and
    // the credential it mints is the superadmin's, because the role is the
    // person's: their other Mac, signed in the ordinary way, on a row of its own.
    let code = invite::random_code();
    owner
        .create_invite("ada@example.com", None, &invite::code_hash(&code), invite::expires_at(now_ms(), None))
        .await
        .unwrap();
    let redeemed = FakeRemote::with_token(&be, "d-ada-2", "").redeem(&code, "Ada's other Mac").await.unwrap();
    let mine = super::people_of(&FakeRemote::with_token(&be, "d-ada-2", &redeemed.token), "d-ada-2", "d").await.unwrap();
    assert_eq!(mine.role, "superadmin");
    assert!(mine.can.iter().any(|c| c == "workspace.manage"));
    assert_eq!(mine.devices.len(), 1, "…and it is in the list of devices");

    // Whoever trades the next key is the superadmin, and the one before stays
    // an owner: the role follows whoever controls the account.
    let grace = trade_key(&be, "graces-first-device", "grace@example.com", "Grace");
    let all = FakeRemote::with_token(&be, "d-grace", "graces-first-device").list_members().await.unwrap();
    assert_eq!(all.iter().filter(|m| m.role == "superadmin").count(), 1);
    assert_eq!(all.iter().find(|m| m.role == "superadmin").unwrap().id, grace.id);
    assert_eq!(all.iter().find(|m| m.id == ada.id).unwrap().role, "owner");
    let again = super::people_of(&FakeRemote::with_token(&be, "d-ada-2", &redeemed.token), "d-ada-2", "d").await.unwrap();
    assert_eq!(again.role, "owner", "on her very next call");
}

/* ---------- Taking a workspace off this Mac (mod.rs) ---------- */

fn entry_at(root: &Path) -> WorkspaceEntry {
    WorkspaceEntry {
        root: root.to_string_lossy().to_string(),
        domain: "notes.example.com".into(),
        endpoint: "https://notes.example.com".into(),
        ws_id: "w-test".into(),
        name: "Test".into(),
        token: "t".into(),
    }
}

#[test]
fn only_a_folder_that_says_it_is_that_workspace_is_deleted() {
    let marked = |dir: &Path, domain: &str, ws_id: &str| {
        std::fs::create_dir_all(dir.join("notes")).unwrap();
        std::fs::write(dir.join("notes/a.md"), "a\n").unwrap();
        write_marker(dir, &Marker { domain: domain.into(), ws_id: ws_id.into(), layout: None }).unwrap();
    };
    let tmp = tempfile::tempdir().unwrap();

    // The copy a join made: its marker names this domain and this workspace.
    let copy = tmp.path().join("Doklin/Test");
    marked(&copy, "notes.example.com", "w-test");
    assert!(super::remove_copy(&entry_at(&copy), Some(Path::new("/Users/somebody"))));
    assert!(!copy.exists(), "gone outright — the folder and everything in it");
    assert!(tmp.path().join("Doklin").exists(), "and nothing beside it");
    // Already gone is done.
    assert!(super::remove_copy(&entry_at(&copy), None));

    // A folder at that path which is something else is left exactly as it is:
    // no marker, another workspace's, or this workspace on another domain.
    let plain = tmp.path().join("plain");
    std::fs::create_dir_all(&plain).unwrap();
    std::fs::write(plain.join("mine.md"), "mine\n").unwrap();
    assert!(!super::remove_copy(&entry_at(&plain), None));
    let other = tmp.path().join("other");
    marked(&other, "notes.example.com", "w-other");
    assert!(!super::remove_copy(&entry_at(&other), None));
    let moved = tmp.path().join("moved");
    marked(&moved, "elsewhere.example.com", "w-test");
    assert!(!super::remove_copy(&entry_at(&moved), None));
    assert!(plain.join("mine.md").exists() && other.join("notes/a.md").exists() && moved.join("notes/a.md").exists());

    // A root reached through a symlink is the folder behind it: both go, so
    // no file is left where the link pointed.
    let behind = tmp.path().join("volumes/work/Test");
    marked(&behind, "notes.example.com", "w-test");
    let link = tmp.path().join("linked");
    std::os::unix::fs::symlink(&behind, &link).unwrap();
    assert!(super::remove_copy(&entry_at(&link), None));
    assert!(!behind.exists() && !link.is_symlink());

    // Nor a path wide enough to hold the home folder, whatever it carries.
    let wide = tmp.path().join("home");
    marked(&wide, "notes.example.com", "w-test");
    assert!(!super::remove_copy(&entry_at(&wide), Some(&wide.join("somebody"))));
    assert!(!super::remove_copy(&entry_at(&wide), Some(&wide)));
    assert!(wide.join("notes/a.md").exists());
}

#[test]
fn a_joined_workspace_lands_in_a_folder_of_its_own() {
    let home = tempfile::tempdir().unwrap();
    let parent = home.path().join("Doklin");

    // Its own name, the first time.
    assert_eq!(super::free_folder(&parent, "Acme"), parent.join("Acme"));
    // An empty folder of that name is as good as none.
    std::fs::create_dir_all(parent.join("Acme")).unwrap();
    assert_eq!(super::free_folder(&parent, "Acme"), parent.join("Acme"));
    // One with something in it is somebody's — another workspace of the same
    // name, or files the user put there — so the new one goes beside it.
    std::fs::write(parent.join("Acme/note.md"), "x\n").unwrap();
    assert_eq!(super::free_folder(&parent, "Acme"), parent.join("Acme 2"));
    std::fs::create_dir_all(parent.join("Acme 2")).unwrap();
    std::fs::write(parent.join("Acme 2/note.md"), "x\n").unwrap();
    assert_eq!(super::free_folder(&parent, "Acme"), parent.join("Acme 3"));
    // A name that is not a folder name becomes one.
    assert_eq!(super::free_folder(&parent, "a/b: c"), parent.join("a-b- c"));
}

/* ---------- Timing, the worker-outdated state, presence ---------- */

#[tokio::test(start_paused = true)]
async fn touched_path_settles_faster_than_a_watched_one() {
    let be = fake_worker();
    let a = device("Alice", &be);
    let root = a.root.path().to_path_buf();
    let statuses = a.statuses.clone();
    let (cmd_tx, cmd_rx) = tokio::sync::mpsc::unbounded_channel();
    let (fs_tx, fs_rx) = tokio::sync::mpsc::unbounded_channel();
    let Device { engine, root: root_dir, _state, .. } = a;
    let task = tokio::spawn(engine.run(cmd_rx, fs_rx));

    // Let the first contact finish.
    for _ in 0..10 {
        tokio::task::yield_now().await;
    }
    let key = root.to_string_lossy().to_string();
    assert_eq!(statuses.lock().unwrap()[&key].phase, Phase::Idle);
    assert_eq!(statuses.lock().unwrap()[&key].worker_version, Some(MINIMUM_WORKER));

    let has = |name: &str| manifest_of(&be).files.values().any(|f| f.path == name);

    // The edit bus: settles in 1.5 s.
    std::fs::write(root.join("Library/typed.md"), "typed in the app\n").unwrap();
    cmd_tx.send(EngineCmd::Touched("Library/typed.md".into())).unwrap();
    tokio::time::sleep(Duration::from_millis(1400)).await;
    assert!(!has("typed.md"), "not before the touch settles");
    tokio::time::sleep(Duration::from_millis(200)).await;
    assert!(has("typed.md"), "pushed 1.5 s after the touch");

    // The watcher alone: settles in 5 s.
    std::fs::write(root.join("Library/external.md"), "written by another program\n").unwrap();
    fs_tx.send(()).unwrap();
    tokio::time::sleep(Duration::from_millis(1600)).await;
    assert!(!has("external.md"), "a watched write waits the full settle");
    tokio::time::sleep(Duration::from_millis(3600)).await;
    assert!(has("external.md"), "pushed 5 s after the event");

    // Shutdown leaves presence: the last poll says so.
    assert!(be.lock().unwrap().presence.contains_key("d-alice"), "here, while it runs");
    cmd_tx.send(EngineCmd::Shutdown).unwrap();
    task.await.unwrap();
    assert!(be.lock().unwrap().presence.get("d-alice").is_none());
    assert_eq!(be.lock().unwrap().polls.last(), Some(&Some(Beat::Leave)));
    drop(root_dir);
}

/// A workspace `notify` can't attach to — no inotify left, a filesystem
/// without watch support, a root that vanished between the config being read
/// and the watcher starting — must still sync. `spawn_engine` drops the
/// debouncer in that case, and the sender it holds with it, so the engine
/// sees a closed channel from its very first turn.
#[tokio::test(start_paused = true)]
async fn an_engine_whose_watcher_never_started_still_syncs() {
    let be = fake_worker();
    let a = device("Alice", &be);
    let root = a.root.path().to_path_buf();
    let (cmd_tx, cmd_rx) = tokio::sync::mpsc::unbounded_channel();
    let (fs_tx, fs_rx) = tokio::sync::mpsc::unbounded_channel::<()>();
    drop(fs_tx);
    let Device { engine, root: root_dir, _state, .. } = a;
    let task = tokio::spawn(engine.run(cmd_rx, fs_rx));

    // Let the first contact finish.
    for _ in 0..10 {
        tokio::task::yield_now().await;
    }

    // The edit bus still carries everything the app itself writes.
    std::fs::write(root.join("Library/typed.md"), "typed in the app\n").unwrap();
    cmd_tx.send(EngineCmd::Touched("Library/typed.md".into())).unwrap();
    tokio::time::sleep(Duration::from_millis(1600)).await;
    assert!(
        manifest_of(&be).files.values().any(|f| f.path == "typed.md"),
        "a workspace with no watcher still syncs on the bus"
    );

    // A second one, well past the poll: the engine is still running, not
    // spinning on a channel that answers None forever.
    tokio::time::sleep(POLL_INTERVAL * 2).await;
    std::fs::write(root.join("Library/later.md"), "and again\n").unwrap();
    cmd_tx.send(EngineCmd::Touched("Library/later.md".into())).unwrap();
    tokio::time::sleep(Duration::from_millis(1600)).await;
    assert!(manifest_of(&be).files.values().any(|f| f.path == "later.md"));

    cmd_tx.send(EngineCmd::Shutdown).unwrap();
    task.await.unwrap();
    assert!(be.lock().unwrap().presence.get("d-alice").is_none(), "and it leaves properly");
    drop(root_dir);
}

/// A worker older than this app syncs with reads nothing it would send:
/// the engine says so, and waits — not even a cycle asked for writes —
/// until `/api/meta` says one it syncs with.
#[tokio::test]
async fn a_worker_older_than_the_app_syncs_with_pauses_with_the_right_phase() {
    let be = fake_worker();
    be.lock().unwrap().worker_version = MINIMUM_WORKER - 1;
    let mut a = device("Alice", &be);
    a.engine.probe_worker().await;
    a.write("doc.md", "# doc\n");
    a.cycle().await;
    assert_eq!(a.phase(), Phase::WorkerOutdated);
    assert!(a.status().error.unwrap().contains("worker update"));
    assert_eq!(a.status().worker_version, Some(MINIMUM_WORKER - 1));
    assert!(manifest_of(&be).files.is_empty());

    // Nothing moves until the worker does — not even a cycle asked for.
    a.write("more.md", "# more\n");
    let calls = be.lock().unwrap().list_writes;
    a.cycle().await;
    assert_eq!(be.lock().unwrap().list_writes, calls);
    assert_eq!(a.phase(), Phase::WorkerOutdated);

    // The same worker answering meta again changes nothing…
    a.engine.probe_worker().await;
    a.cycle().await;
    assert_eq!(a.phase(), Phase::WorkerOutdated);

    // …an updated one resumes the sync.
    be.lock().unwrap().worker_version = MINIMUM_WORKER;
    a.engine.probe_worker().await;
    a.cycle().await;
    assert_eq!(a.phase(), Phase::Idle);
    assert_eq!(a.status().worker_version, Some(MINIMUM_WORKER));
    assert_eq!(manifest_of(&be).files.len(), 2);
}

/// A worker that marks this app too old (`410`) turns every request away:
/// the engine stops syncing and says so in the worker's words, sends nothing
/// more but its probe, and resumes once the domain answers it again.
#[tokio::test]
async fn a_410_stops_the_sync_until_the_domain_answers_again() {
    const SAID: &str = "This is Doklin 0.1.1, and notes.example.com needs 0.1.2 or newer. Update Doklin to keep working.";
    let be = fake_worker();
    let mut a = device("Alice", &be);
    a.write("doc.md", "# doc\n");
    a.cycle().await;
    assert_eq!(manifest_of(&be).files.len(), 1);

    be.lock().unwrap().too_old = Some(SAID.into());
    a.write("more.md", "# more\n");
    a.cycle().await;
    assert_eq!(a.phase(), Phase::AppOutdated);
    assert_eq!(a.status().error.as_deref(), Some(SAID));

    // Nothing more goes, not even a cycle asked for…
    let requests = be.lock().unwrap().requests;
    a.cycle().await;
    assert_eq!(be.lock().unwrap().requests, requests);
    // …and the probe is turned away like everything else.
    a.engine.probe_worker().await;
    assert_eq!(a.phase(), Phase::AppOutdated);
    assert_eq!(manifest_of(&be).files.len(), 1);

    be.lock().unwrap().too_old = None;
    a.engine.probe_worker().await;
    a.cycle().await;
    assert_eq!(a.phase(), Phase::Idle);
    assert_eq!(manifest_of(&be).files.len(), 2);
}

/// What the domain says of this device, not of the request that heard it, is
/// the status on a poll and on a probe as on a pass
/// (`RemoteError::about_this_device`): the poll is all an idle device sends,
/// and the probe all one waiting on an update does.
#[tokio::test]
async fn what_the_domain_says_of_this_device_is_the_status_on_any_request() {
    const SAID: &str = "This is Doklin 0.1.1, and notes.example.com needs 0.1.2 or newer. Update Doklin to keep working.";
    type Set = fn(&SharedWorker);
    let cases: [(&str, Set); 5] = [
        ("too old", |be| be.lock().unwrap().too_old = Some(SAID.into())),
        ("an unknown sign-in", |be| {
            let mut b = be.lock().unwrap();
            b.tokens.clear();
            b.superadmin_token = None;
        }),
        ("access removed", |be| be.lock().unwrap().says_removed_to_all = true),
        ("the day's limit", |be| be.lock().unwrap().daily_limit = true),
        ("slow down", |be| be.lock().unwrap().slowed = 1),
    ];
    for (what, set) in cases {
        for poll in [true, false] {
            let via = if poll { "poll" } else { "probe" };
            let be = fake_worker();
            let mut a = device("Alice", &be);
            a.write("doc.md", "# doc\n");
            a.cycle().await;
            assert_eq!(a.phase(), Phase::Idle, "{what} on a {via}: in step first");
            set(&be);
            if poll {
                a.engine.poll_for_test().await;
            } else {
                a.engine.probe_worker().await;
            }
            let (phase, error) = (a.phase(), a.status().error.unwrap_or_default());
            let heard = match what {
                "too old" => phase == Phase::AppOutdated && error == SAID,
                "an unknown sign-in" => phase == Phase::Revoked,
                "access removed" => a.engine.was_removed(),
                "the day's limit" => phase == Phase::Limited,
                _ => phase == Phase::Idle && error.contains("slow down"),
            };
            assert!(heard, "{what} on a {via}: {phase:?}, {error:?}");
        }
    }

    // A slow-down says nothing of why sync is stopped: waiting on an update,
    // the cover stays up.
    let be = fake_worker();
    let mut a = device("Alice", &be);
    a.cycle().await;
    be.lock().unwrap().too_old = Some(SAID.into());
    a.engine.poll_for_test().await;
    {
        let mut b = be.lock().unwrap();
        b.too_old = None;
        b.slowed = 1;
    }
    a.engine.probe_worker().await;
    assert_eq!(a.phase(), Phase::AppOutdated);
    assert_eq!(a.status().error.as_deref(), Some(SAID));
}

/// An app left open, with nothing typed, only polls. A `410` heard there
/// stops it and says so as one heard by a cycle does: dropped, the app would
/// look in step while the domain turns everything it sends away.
#[tokio::test]
async fn a_410_heard_on_a_poll_stops_the_sync_and_says_so() {
    const SAID: &str = "This is Doklin 0.1.1, and notes.example.com needs 0.1.2 or newer. Update Doklin to keep working.";
    let be = fake_worker();
    let mut a = device("Alice", &be);
    a.write("doc.md", "# doc\n");
    a.cycle().await;
    assert_eq!(a.phase(), Phase::Idle);

    be.lock().unwrap().too_old = Some(SAID.into());
    a.engine.poll_for_test().await;
    assert_eq!(a.phase(), Phase::AppOutdated);
    assert_eq!(a.status().error.as_deref(), Some(SAID));

    // Waiting on the update, as after a cycle: what is written stays here.
    a.write("more.md", "# more\n");
    let requests = be.lock().unwrap().requests;
    a.cycle().await;
    assert_eq!(be.lock().unwrap().requests, requests);

    be.lock().unwrap().too_old = None;
    a.engine.probe_worker().await;
    a.cycle().await;
    assert_eq!(a.phase(), Phase::Idle);
    assert_eq!(manifest_of(&be).files.len(), 2);
}

/// "Check again" in the update card: a Probe command re-asks the worker, and
/// an engine parked on a worker older than it syncs with resumes — with the
/// cycle it had been holding — the moment a newer version answers.
#[tokio::test]
async fn a_probe_command_resumes_an_outdated_engine() {
    let be = fake_worker();
    let a = device("Alice", &be);
    let root = a.root.path().to_path_buf();
    let statuses = a.statuses.clone();
    let key = root.to_string_lossy().to_string();
    std::fs::write(root.join("Library/doc.md"), "# doc\n").unwrap();
    be.lock().unwrap().worker_version = MINIMUM_WORKER - 1;
    let (cmd_tx, cmd_rx) = tokio::sync::mpsc::unbounded_channel();
    let (_fs_tx, fs_rx) = tokio::sync::mpsc::unbounded_channel();
    let Device { engine, root: root_dir, _state, .. } = a;
    let task = tokio::spawn(engine.run(cmd_rx, fs_rx));
    let phase = |statuses: &StatusTable| statuses.lock().unwrap()[&key].phase;
    let settle = || async {
        for _ in 0..20 {
            tokio::task::yield_now().await;
        }
    };

    settle().await;
    assert_eq!(phase(&statuses), Phase::WorkerOutdated);
    assert!(manifest_of(&be).files.is_empty());

    // The same worker answering again: still waiting, status re-emitted.
    cmd_tx.send(EngineCmd::Probe).unwrap();
    settle().await;
    assert_eq!(phase(&statuses), Phase::WorkerOutdated);
    assert_eq!(statuses.lock().unwrap()[&key].worker_version, Some(MINIMUM_WORKER - 1));

    // The updated worker: the probe clears the pause and the cycle runs.
    be.lock().unwrap().worker_version = MINIMUM_WORKER;
    cmd_tx.send(EngineCmd::Probe).unwrap();
    settle().await;
    assert_eq!(phase(&statuses), Phase::Idle);
    assert_eq!(statuses.lock().unwrap()[&key].worker_version, Some(MINIMUM_WORKER));
    assert!(manifest_of(&be).files.values().any(|f| f.path == "doc.md"));

    cmd_tx.send(EngineCmd::Shutdown).unwrap();
    task.await.unwrap();
    drop(root_dir);
}

#[tokio::test]
async fn presence_reports_the_edited_path_and_the_others() {
    let be = fake_worker();
    let mut a = device("Alice", &be);
    let mut b = device("Bob", &be);
    a.engine.probe_worker().await;
    b.engine.probe_worker().await;
    a.write("doc.md", "# doc\n");
    a.cycle().await;
    b.cycle().await;

    // The beat is the poll's: a new path makes one due, and the poll that
    // follows carries it.
    a.engine.set_activity(Some(a.abs("doc.md").to_string_lossy().to_string()));
    a.engine.poll_for_test().await;
    {
        let p = &be.lock().unwrap().presence;
        assert_eq!(p["d-alice"].name, "Alice");
        assert_eq!(p["d-alice"].path.as_deref(), Some("doc.md"));
    }
    // A path outside the workspace reads as idle.
    a.engine.set_activity(Some("/elsewhere/x.md".into()));
    a.engine.poll_for_test().await;
    assert_eq!(be.lock().unwrap().presence["d-alice"].path, None);
    a.engine.set_activity(Some(a.abs("doc.md").to_string_lossy().to_string()));
    a.engine.poll_for_test().await;

    // Bob's poll shows Alice, never Bob himself.
    b.engine.poll_for_test().await;
    let seen = b.status().presence;
    assert_eq!(seen.len(), 1);
    assert_eq!(seen[0].device_id, "d-alice");
    assert_eq!(seen[0].name, "Alice");
    assert_eq!(seen[0].device, "Alice");
    assert_eq!(seen[0].path.as_deref(), Some("Library/doc.md"));
}

/// Three polls, one beat. The beat has no request of its own: it
/// rides the first poll at least `PRESENCE_BEAT` after the last one, and a
/// path that changes brings the poll forward rather than waiting for it.
#[tokio::test(start_paused = true)]
async fn the_beat_rides_every_third_poll_and_a_new_path_brings_the_poll_forward() {
    let be = fake_worker();
    let a = device("Alice", &be);
    let doc = a.abs("doc.md").to_string_lossy().to_string();
    let (cmd_tx, cmd_rx) = tokio::sync::mpsc::unbounded_channel();
    let (_fs_tx, fs_rx) = tokio::sync::mpsc::unbounded_channel();
    let Device { engine, root: root_dir, _state, .. } = a;
    let task = tokio::spawn(engine.run(cmd_rx, fs_rx));
    let settle = || async {
        for _ in 0..20 {
            tokio::task::yield_now().await;
        }
    };
    settle().await;

    // A Mac that has never beaten owes one, so it shows up once it has
    // synced instead of a poll later.
    assert_eq!(be.lock().unwrap().polls.len(), 1, "the first poll follows the first cycle");
    assert!(matches!(be.lock().unwrap().polls[0], Some(Beat::Here { path: None, .. })));

    // Idle: a poll every 15 s, a beat on every third.
    be.lock().unwrap().polls.clear();
    tokio::time::sleep(POLL_INTERVAL * 6 + Duration::from_millis(100)).await;
    let polls = be.lock().unwrap().polls.clone();
    assert_eq!(polls.len(), 6, "{polls:?}");
    let beats = polls.iter().filter(|p| p.is_some()).count();
    assert_eq!(beats, 2, "one in three: {polls:?}");
    assert!(polls[..2].iter().all(Option::is_none), "nothing owed for 45 s: {polls:?}");
    assert!(polls[2].is_some());

    // Opening a document is owed a beat at once, and gets one.
    be.lock().unwrap().polls.clear();
    cmd_tx.send(EngineCmd::SetActivity(Some(doc))).unwrap();
    settle().await;
    let polls = be.lock().unwrap().polls.clone();
    assert_eq!(polls.len(), 1, "the poll came forward: {polls:?}");
    assert!(matches!(&polls[0], Some(Beat::Here { path: Some(p), .. }) if p == "doc.md"));
    assert_eq!(be.lock().unwrap().presence["d-alice"].path.as_deref(), Some("doc.md"));

    // …and it does not restart the cadence from scratch: the next beat is a
    // whole beat later, not on the next poll.
    be.lock().unwrap().polls.clear();
    tokio::time::sleep(POLL_INTERVAL * 2 + Duration::from_millis(100)).await;
    assert!(be.lock().unwrap().polls.iter().all(Option::is_none));

    cmd_tx.send(EngineCmd::Shutdown).unwrap();
    task.await.unwrap();
    assert_eq!(be.lock().unwrap().polls.last(), Some(&Some(Beat::Leave)), "it says goodbye");
    assert!(!be.lock().unwrap().presence.contains_key("d-alice"));
    drop(root_dir);
}

/// The request budget: an idle Mac is four polls a minute and nothing else
/// — the beat rides them.
#[tokio::test(start_paused = true)]
async fn an_idle_device_makes_exactly_four_requests_a_minute() {
    let be = fake_worker();
    let a = device("Alice", &be);
    std::fs::write(a.root.path().join("Library/doc.md"), "# doc\n").unwrap();
    let (cmd_tx, cmd_rx) = tokio::sync::mpsc::unbounded_channel();
    let (_fs_tx, fs_rx) = tokio::sync::mpsc::unbounded_channel();
    let Device { engine, root: root_dir, _state, .. } = a;
    let task = tokio::spawn(engine.run(cmd_rx, fs_rx));

    // First contact and the first mirror happen in the first minute or so;
    // the window starts once they are behind it.
    tokio::time::sleep(Duration::from_secs(120) + Duration::from_millis(100)).await;
    let (before, beats_before) = {
        let b = be.lock().unwrap();
        (b.requests, b.polls.iter().filter(|p| p.is_some()).count())
    };
    tokio::time::sleep(Duration::from_secs(60)).await;
    let b = be.lock().unwrap();
    assert_eq!(b.requests - before, 4, "four polls a minute, the beat folded into them");
    let beats = b.polls.iter().filter(|p| p.is_some()).count() - beats_before;
    assert!((1..=2).contains(&beats), "and still beating, {beats} times");
    drop(b);

    cmd_tx.send(EngineCmd::Shutdown).unwrap();
    task.await.unwrap();
    drop(root_dir);
}

/// An engine that started offline asks who it is on every poll until the
/// domain answers, writes nothing until then — there is nobody to sign it
/// with — and syncs the moment it hears.
#[tokio::test(start_paused = true)]
async fn an_engine_that_started_offline_learns_who_it_is_when_the_domain_answers() {
    let be = fake_worker();
    be.lock().unwrap().offline = true;
    let a = device("Alice", &be);
    std::fs::write(a.root.path().join("Library/doc.md"), "# doc\n").unwrap();
    let (statuses, key) = (a.statuses.clone(), a.root.path().to_string_lossy().to_string());
    let status = move || statuses.lock().unwrap()[&key].clone();
    let (cmd_tx, cmd_rx) = tokio::sync::mpsc::unbounded_channel();
    let (_fs_tx, fs_rx) = tokio::sync::mpsc::unbounded_channel();
    let Device { engine, root: root_dir, _state, .. } = a;
    let task = tokio::spawn(engine.run(cmd_rx, fs_rx));

    tokio::time::sleep(Duration::from_secs(1)).await;
    assert_eq!(status().phase, Phase::Offline);
    assert_eq!(status().me, "");
    be.lock().unwrap().offline = false;
    // The first failure's retry comes one step of the clock later, jittered.
    tokio::time::sleep(BACKOFF[0].mul_f64(1.0 + BACKOFF_JITTER) + Duration::from_secs(1)).await;
    assert_eq!((status().phase, status().me.as_str()), (Phase::Idle, "Ada"));
    let by: Vec<String> = manifest_of(&be).files.values().map(|f| f.by.clone()).collect();
    assert_eq!(by, [ADA]);

    cmd_tx.send(EngineCmd::Shutdown).unwrap();
    task.await.unwrap();
    drop(root_dir);
}

/// Every settled edit runs a cycle, and a cycle pushes the poll clock back
/// — so a Mac someone is typing on polls rarely, and a beat that only rode
/// the clock would go quiet exactly while they were editing. An owed
/// beat brings the poll forward after a cycle instead.
#[tokio::test(start_paused = true)]
async fn a_mac_being_typed_on_keeps_beating_while_its_cycles_hold_off_the_poll() {
    let be = fake_worker();
    let a = device("Alice", &be);
    let root = a.root.path().to_path_buf();
    let (cmd_tx, cmd_rx) = tokio::sync::mpsc::unbounded_channel();
    let (_fs_tx, fs_rx) = tokio::sync::mpsc::unbounded_channel();
    let Device { engine, root: root_dir, _state, .. } = a;
    let task = tokio::spawn(engine.run(cmd_rx, fs_rx));
    for _ in 0..20 {
        tokio::task::yield_now().await;
    }

    // A save every 4 s for three minutes: each settles 1.5 s later into a
    // cycle, so the 15 s poll clock never runs out on its own.
    be.lock().unwrap().polls.clear();
    for i in 0..45 {
        std::fs::write(root.join("Library/typed.md"), format!("draft {i}\n")).unwrap();
        cmd_tx.send(EngineCmd::Touched("Library/typed.md".into())).unwrap();
        tokio::time::sleep(Duration::from_secs(4)).await;
    }
    let beats = be.lock().unwrap().polls.iter().filter(|p| p.is_some()).count();
    // 180 s at one beat per 45 s, give or take where the window cuts.
    assert!(beats >= 3, "only {beats} beats in three minutes of typing — the TTL is 90 s");
    assert!(be.lock().unwrap().presence.contains_key("d-alice"));

    cmd_tx.send(EngineCmd::Shutdown).unwrap();
    task.await.unwrap();
    drop(root_dir);
}

/// "Who else is here" names people: the worker says
/// whose Mac each one is and the engine puts the directory's name to it —
/// except your own other Mac, which is named as a Mac, because "Ada is
/// editing" tells Ada nothing.
#[tokio::test]
async fn presence_names_the_person_and_your_own_other_mac_by_its_name() {
    let be = fake_worker();
    let owner = FakeRemote::new(&be, "d-studio");
    let token = invite_and_redeem(&be, &owner, "bob@example.com", "Bob Mbeki", "d-bob").await;

    let mut studio = device("Studio", &be);
    let mut air = device("Air", &be); // Ada's second Mac
    let mut bob = device_as("Bob", &be, tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap(), &token);
    for d in [&mut studio, &mut air, &mut bob] {
        d.engine.probe_worker().await;
        d.cycle().await;
        d.engine.poll_for_test().await;
    }
    studio.engine.poll_for_test().await;

    let seen = studio.status().presence;
    let bob_here = seen.iter().find(|p| p.device_id == "d-bob").unwrap();
    assert_eq!(bob_here.name, "Bob Mbeki", "a person, not a Mac");
    assert_eq!(bob_here.device, "Bob");
    assert!(bob_here.member_id.starts_with("m-"), "{}", bob_here.member_id);
    let air_here = seen.iter().find(|p| p.device_id == "d-air").unwrap();
    assert_eq!(air_here.name, "Air", "your own other Mac is told apart by its name");
    assert_eq!(Some(air_here.member_id.as_str()), studio.engine.me_for_test());

    // Bob sees Ada, twice, as Ada — once per Mac, each with its name.
    bob.engine.poll_for_test().await;
    let theirs = bob.status().presence;
    assert_eq!(theirs.iter().filter(|p| p.name == "Ada").count(), 2);
    assert_eq!(
        theirs.iter().map(|p| p.device.as_str()).collect::<BTreeSet<_>>(),
        ["Air", "Studio"].into_iter().collect()
    );
}

/// Someone who joined after this engine last probed is here before they are
/// in its directory. Their Mac's name stands in for them, and the engine asks
/// who they are — once, under the same gap as a stranger in the manifest.
#[tokio::test(start_paused = true)]
async fn a_stranger_here_is_shown_as_their_mac_and_asked_about_once() {
    let be = fake_worker();
    let owner = FakeRemote::new(&be, "d-studio");
    let mut studio = device("Studio", &be);
    studio.engine.probe_worker().await;
    studio.cycle().await;

    let token = invite_and_redeem(&be, &owner, "cy@example.com", "Cy", "d-cy").await;
    let mut cy = device_as("Laptop", &be, tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap(), &token);
    cy.engine.probe_worker().await;
    cy.cycle().await;
    cy.engine.poll_for_test().await;

    tokio::time::sleep(DIRECTORY_MIN_GAP + Duration::from_secs(1)).await;
    let before = be.lock().unwrap().meta_calls;
    studio.engine.poll_for_test().await;
    assert_eq!(be.lock().unwrap().meta_calls, before + 1, "a Mac here nobody can name is what asked");
    let here = &studio.status().presence[0];
    assert_eq!(here.name, "Cy", "and the answer names them on the same poll");
    assert_eq!(here.device, "Laptop");
    for _ in 0..3 {
        studio.engine.poll_for_test().await;
    }
    assert_eq!(be.lock().unwrap().meta_calls, before + 1, "not once a poll");
}

/// The beat is presence, not sync: a poll that fails takes its beat with it
/// and the next poll owes it again — no retry loop, no extra request. The
/// next poll is the retry clock's: 15 s, then 30, each ±20 %.
#[tokio::test(start_paused = true)]
async fn a_beat_lost_with_its_poll_rides_the_next_one() {
    let be = fake_worker();
    let a = device("Alice", &be);
    let (cmd_tx, cmd_rx) = tokio::sync::mpsc::unbounded_channel();
    let (_fs_tx, fs_rx) = tokio::sync::mpsc::unbounded_channel();
    let Device { engine, root: root_dir, _state, .. } = a;
    let task = tokio::spawn(engine.run(cmd_rx, fs_rx));
    tokio::time::sleep(PRESENCE_BEAT - Duration::from_secs(1)).await;

    be.lock().unwrap().offline = true;
    let before = be.lock().unwrap().requests;
    tokio::time::sleep(POLL_INTERVAL * 2).await;
    assert_eq!(be.lock().unwrap().requests - before, 2, "two polls refused, nothing hammering behind them");
    be.lock().unwrap().offline = false;
    be.lock().unwrap().polls.clear();
    tokio::time::sleep(Duration::from_secs(40)).await;
    assert!(
        matches!(be.lock().unwrap().polls.first(), Some(Some(Beat::Here { .. }))),
        "the first poll back carries the beat it owed"
    );

    cmd_tx.send(EngineCmd::Shutdown).unwrap();
    task.await.unwrap();
    drop(root_dir);
}

/* ---------- Leases ---------- */

/// Two Macs with a document between them, both synced and probed.
async fn two_with_a_doc(be: &SharedWorker) -> (Device, Device) {
    let mut a = device("Alice", be);
    let mut b = device("Bob", be);
    a.engine.probe_worker().await;
    b.engine.probe_worker().await;
    a.write("doc.md", "# doc\n");
    a.cycle().await;
    b.cycle().await;
    (a, b)
}

fn open(d: &mut Device, rel: &str) {
    let abs = d.abs(rel).to_string_lossy().to_string();
    d.engine.set_activity(Some(abs));
}

fn beats(be: &SharedWorker) -> Vec<Beat> {
    be.lock().unwrap().polls.iter().flatten().cloned().collect()
}

/// Opening a document claims it on the beat its new path is owed — there is
/// no request of its own — and a second Mac opening it is refused and told
/// who has it, whatever case it spells the path in.
#[tokio::test]
async fn opening_a_document_claims_it_and_another_mac_sees_it_held() {
    let be = fake_worker();
    let (mut a, mut b) = two_with_a_doc(&be).await;

    open(&mut a, "doc.md");
    a.engine.poll_for_test().await;
    assert!(a.holds("doc.md"), "the beat that names it claims it");
    assert!(a.status().leases.is_empty(), "your own lease is not a lock on you");

    open(&mut b, "DOC.md");
    b.engine.poll_for_test().await;
    assert!(!b.holds("doc.md"), "refused: one document is one lock, in any case");
    assert_eq!(be.lock().unwrap().leases["doc.md"].device_id, "d-alice", "nothing moved");
    let held = b.status().leases;
    assert_eq!(held.len(), 1);
    assert_eq!(held[0].path, "library/doc.md");
    assert_eq!(held[0].device_id, "d-alice");
    assert_eq!(held[0].name, "Alice", "Ada's other Mac, by its name");
    assert!(held[0].own);

    // Refused is not owed: Bob's next polls are plain GETs until it frees.
    be.lock().unwrap().polls.clear();
    b.engine.poll_for_test().await;
    b.engine.poll_for_test().await;
    assert!(be.lock().unwrap().polls.iter().all(Option::is_none), "{:?}", be.lock().unwrap().polls);
}

/// Moving on is letting go: the beat that names another document releases
/// this one, and the Mac that was waiting for it claims it on the poll after
/// it hears — while a Mac with nothing open holds nothing.
#[tokio::test]
async fn moving_on_lets_go_and_the_mac_waiting_claims_it_next() {
    let be = fake_worker();
    let (mut a, mut b) = two_with_a_doc(&be).await;
    open(&mut a, "doc.md");
    a.engine.poll_for_test().await;
    open(&mut b, "doc.md");
    b.engine.poll_for_test().await;
    assert!(!b.holds("doc.md"));

    open(&mut a, "other.md");
    a.engine.poll_for_test().await;
    assert!(!a.holds("doc.md"), "released by the beat that named something else");
    assert!(a.holds("other.md"));

    be.lock().unwrap().polls.clear();
    b.engine.poll_for_test().await;
    assert_eq!(be.lock().unwrap().polls, vec![None], "nothing was owed when it asked");
    assert!(b.status().leases.iter().all(|l| l.path != "doc.md"), "and now it knows: free");
    b.engine.poll_for_test().await;
    assert!(
        matches!(be.lock().unwrap().polls.last(), Some(Some(Beat::Here { path: Some(p), take: false, .. })) if p == "doc.md"),
        "a free document it has open is owed a claim, and the next poll carries it"
    );
    assert!(b.holds("doc.md"));

    a.engine.set_activity(None);
    a.engine.poll_for_test().await;
    assert!(be.lock().unwrap().leases.values().all(|l| l.device_id != "d-alice"), "nothing open, nothing held");
}

/// *Take over* claims a document somebody else holds, once — the flag rides
/// one beat and is spent — and the Mac it was taken from finds out on its
/// next poll and cannot take it back by merely having it open.
#[tokio::test(start_paused = true)]
async fn take_over_claims_a_held_document_once_and_the_holder_hears_on_its_next_poll() {
    let be = fake_worker();
    let (mut a, mut b) = two_with_a_doc(&be).await;
    open(&mut a, "doc.md");
    a.engine.poll_for_test().await;
    open(&mut b, "doc.md");
    b.engine.poll_for_test().await;
    assert!(!b.holds("doc.md"));

    b.engine.take_over(b.abs("doc.md").to_string_lossy().to_string());
    b.engine.poll_for_test().await;
    assert!(matches!(beats(&be).last(), Some(Beat::Here { take: true, .. })));
    assert!(b.holds("doc.md"), "taken");
    assert!(b.status().leases.is_empty());

    a.engine.poll_for_test().await;
    let held = a.status().leases;
    assert_eq!(held.iter().map(|l| l.device_id.as_str()).collect::<Vec<_>>(), ["d-bob"], "Alice hears on her next poll");
    assert!(!a.holds("doc.md"));

    // A beat later, both renew what they have: Bob his lease, Alice nothing.
    tokio::time::advance(PRESENCE_BEAT).await;
    a.engine.poll_for_test().await;
    b.engine.poll_for_test().await;
    let last_two: Vec<Beat> = beats(&be).into_iter().rev().take(2).collect();
    assert!(last_two.iter().all(|b| matches!(b, Beat::Here { take: false, .. })), "take is spent once carried: {last_two:?}");
    assert_eq!(be.lock().unwrap().leases["doc.md"].device_id, "d-bob", "and having it open does not take it back");
}

/// Typing is what keeps a document yours. Each write the app makes to the
/// document being edited renews the editing, so the lease is carried on beat
/// after beat for as long as somebody types; a Mac left with it open lets go
/// `ACTIVITY_FRESH` after the last keystroke, and a write to some other file
/// does not count.
#[tokio::test(start_paused = true)]
async fn typing_keeps_a_document_and_walking_away_lets_it_go() {
    let be = fake_worker();
    let (mut a, _b) = two_with_a_doc(&be).await;
    open(&mut a, "doc.md");
    a.engine.poll_for_test().await;
    assert!(a.holds("doc.md"));

    for _ in 0..4 {
        tokio::time::advance(ACTIVITY_FRESH - Duration::from_secs(60)).await;
        a.touch("doc.md");
        a.engine.poll_for_test().await;
    }
    assert!(a.holds("doc.md"), "sixteen minutes of typing, still Alice's");
    assert!(matches!(beats(&be).last(), Some(Beat::Here { path: Some(p), .. }) if p == "doc.md"));

    tokio::time::advance(ACTIVITY_FRESH - Duration::from_secs(60)).await;
    a.touch("doc.meta.jsonl");
    a.touch("other.md");
    tokio::time::advance(Duration::from_secs(61)).await;
    a.engine.poll_for_test().await;
    assert!(!a.holds("doc.md"), "walked away: let go");
    assert!(be.lock().unwrap().leases.is_empty());
    assert_eq!(be.lock().unwrap().presence["d-alice"].path, None, "and here, idle");
}

/// A lock nobody can confirm is no lock. A poll that fails takes the leases
/// it was showing with it, and an engine that is not hearing the domain —
/// paused here — shows none, so nothing it last heard keeps an editor
/// view-only.
#[tokio::test]
async fn a_lock_this_mac_cannot_hear_about_is_no_lock() {
    let be = fake_worker();
    let (mut a, mut b) = two_with_a_doc(&be).await;
    open(&mut a, "doc.md");
    a.engine.poll_for_test().await;
    b.engine.poll_for_test().await;
    assert_eq!(b.status().leases.len(), 1);

    be.lock().unwrap().offline = true;
    b.engine.poll_for_test().await;
    assert!(b.status().leases.is_empty(), "dropped with the poll that failed");
    be.lock().unwrap().offline = false;
    b.engine.poll_for_test().await;
    assert_eq!(b.status().leases.len(), 1, "and back with the next one");

    b.engine.set_paused(true);
    assert!(b.status().leases.is_empty(), "a paused engine is not listening");
    b.engine.set_paused(false);
    assert_eq!(b.status().leases.len(), 1);
}

/// A domain whose database cannot answer has no lock to give: the app shows
/// none, and — the part that would cost — is never left owing a claim, so
/// an editing Mac still beats one poll in three.
#[tokio::test]
async fn a_database_that_cannot_answer_shows_no_lock_and_is_not_claimed_at() {
    let be = fake_worker();
    let (mut a, mut b) = two_with_a_doc(&be).await;
    be.lock().unwrap().d1_down = true;
    open(&mut a, "doc.md");
    a.engine.poll_for_test().await;
    open(&mut b, "doc.md");
    b.engine.poll_for_test().await;
    assert!(b.status().leases.is_empty());
    assert!(be.lock().unwrap().leases.is_empty());

    be.lock().unwrap().polls.clear();
    for _ in 0..3 {
        a.engine.poll_for_test().await;
        b.engine.poll_for_test().await;
    }
    assert!(be.lock().unwrap().polls.iter().all(Option::is_none), "nothing owed");
}

/// A lease names whoever holds it the way presence does: the person, and your
/// own other Mac by its name — flagged, so the editor can say "open on your
/// other Mac" rather than name you to yourself.
#[tokio::test]
async fn a_lease_names_the_person_and_your_own_other_mac() {
    let be = fake_worker();
    let owner = FakeRemote::new(&be, "d-studio");
    let token = invite_and_redeem(&be, &owner, "bob@example.com", "Bob Mbeki", "d-bob").await;
    let mut studio = device("Studio", &be);
    let mut air = device("Air", &be);
    let mut bob = device_as("Bob", &be, tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap(), &token);
    for d in [&mut studio, &mut air, &mut bob] {
        d.engine.probe_worker().await;
        d.cycle().await;
    }
    open(&mut air, "a.md");
    air.engine.poll_for_test().await;
    open(&mut bob, "b.md");
    bob.engine.poll_for_test().await;
    studio.engine.poll_for_test().await;

    let held = studio.status().leases;
    let on_air = held.iter().find(|l| l.path == "library/a.md").unwrap();
    assert!(on_air.own, "Ada's other Mac");
    assert_eq!(on_air.name, "Air");
    let on_bob = held.iter().find(|l| l.path == "library/b.md").unwrap();
    assert!(!on_bob.own);
    assert_eq!(on_bob.name, "Bob Mbeki");
    assert_eq!(on_bob.device, "Bob");

    bob.engine.poll_for_test().await;
    let theirs = bob.status().leases;
    assert_eq!(theirs.len(), 1);
    assert_eq!((theirs[0].name.as_str(), theirs[0].own), ("Ada", false), "to Bob, it is Ada's");
}

/// The budget holds while somebody edits: holding a lease is renewing it on
/// the beat that was going out anyway, so a Mac with a document open is the
/// same four requests a minute as an idle one — and quitting lets go of it.
#[tokio::test(start_paused = true)]
async fn an_editing_mac_holding_its_document_still_makes_four_requests_a_minute() {
    let be = fake_worker();
    let a = device("Alice", &be);
    std::fs::write(a.root.path().join("Library/doc.md"), "# doc\n").unwrap();
    let doc = a.abs("doc.md").to_string_lossy().to_string();
    let (cmd_tx, cmd_rx) = tokio::sync::mpsc::unbounded_channel();
    let (_fs_tx, fs_rx) = tokio::sync::mpsc::unbounded_channel();
    let Device { engine, root: root_dir, _state, .. } = a;
    let task = tokio::spawn(engine.run(cmd_rx, fs_rx));
    cmd_tx.send(EngineCmd::SetActivity(Some(doc))).unwrap();

    tokio::time::sleep(Duration::from_secs(120) + Duration::from_millis(100)).await;
    assert_eq!(be.lock().unwrap().leases.get("doc.md").map(|l| l.device_id.as_str()), Some("d-alice"));
    let before = be.lock().unwrap().requests;
    tokio::time::sleep(Duration::from_secs(60)).await;
    assert_eq!(be.lock().unwrap().requests - before, 4, "the renewal rides the beat");
    assert!(be.lock().unwrap().leases.contains_key("doc.md"), "and keeps it");

    cmd_tx.send(EngineCmd::Shutdown).unwrap();
    task.await.unwrap();
    assert!(be.lock().unwrap().leases.is_empty(), "a quitting Mac's leave lets go of it");
    drop(root_dir);
}

/* ---------- What a person did, told apart (hand.rs) ---------- */

/// A file or folder of the device's as the app's own commands leave it: done
/// on disk, and heard by the bus.
struct App {
    bus: EditBus,
    root: PathBuf,
    /// The bus's other end, which these tests don't read.
    _heard: tokio::sync::mpsc::UnboundedReceiver<EngineCmd>,
}

impl App {
    fn of(d: &Device) -> App {
        let (bus, (tx, heard)) = (EditBus::default(), tokio::sync::mpsc::unbounded_channel());
        bus.register(d.root.path().to_path_buf(), tx, d.engine.hand());
        App { bus, root: d.root.path().to_path_buf(), _heard: heard }
    }
    fn did(&self, rel: &str) {
        self.bus.touch(&self.root.join(rel));
    }
    fn write(&self, rel: &str, text: &str) {
        std::fs::write(self.root.join(rel), text).unwrap();
        self.did(rel);
    }
    fn moved(&self, d: &mut Device, from: &str, to: &str) {
        d.rename(from, to);
        d.engine.app_moved(from.into(), to.into());
        self.did(from);
        self.did(to);
    }
}

/// What the domain was told a person did since the last time it was asked,
/// sorted.
fn by_hand(be: &SharedWorker) -> Vec<String> {
    let mut told = std::mem::take(&mut be.lock().unwrap().by_hand);
    told.sort();
    told
}

#[tokio::test]
async fn a_change_says_which_files_a_person_changed_in_doklin() {
    let be = fake_worker();
    let mut a = device("Alice", &be);
    let app = App::of(&a);
    a.write("old.md", "from before\n");
    a.cycle().await;
    assert!(by_hand(&be).is_empty(), "what was in the folder is nobody's doing");

    // Typed in Doklin, and written by another program.
    app.write("Library/mine.md", "one\n");
    a.write("agent.md", "one\n");
    a.cycle().await;
    assert_eq!(by_hand(&be), ["mine.md"]);

    // The other program again, in the person's own note; and the person on top of it.
    a.write("mine.md", "two, by an agent\n");
    a.cycle().await;
    assert!(by_hand(&be).is_empty());
    app.write("Library/mine.md", "three\n");
    a.cycle().await;
    assert_eq!(by_hand(&be), ["mine.md"]);

    // A comment writes its marker, and what the note says is what it said.
    app.write("Library/mine.md", "{==three==}{>>#c7k2x9<<}\n");
    app.write("Library/mine.meta.jsonl", "{\"type\":\"thread\",\"id\":\"c7k2x9\"}\n");
    a.cycle().await;
    assert!(by_hand(&be).is_empty());
    assert_eq!(be.lock().unwrap().shared.manifest.files.values().filter(|f| f.path.starts_with("mine")).count(), 2, "it went all the same");

    // Links written around a move are Doklin's own doing, but on top of what a person did they are theirs.
    a.write("old.md", "[three](mine.md)\n");
    app.bus.rewrote(&a.abs("old.md"));
    app.write("Library/mine.md", "four\n");
    a.write("mine.md", "[four](old.md)\n");
    app.bus.rewrote(&a.abs("mine.md"));
    a.cycle().await;
    assert_eq!(by_hand(&be), ["mine.md"]);

    // Renamed, deleted: in Doklin, and in Finder.
    app.moved(&mut a, "Library/mine.md", "Library/ours.md");
    a.rename("agent.md", "bot.md");
    a.cycle().await;
    assert_eq!(by_hand(&be), ["ours.md"]);
    a.delete("ours.md");
    app.did("Library/ours.md");
    a.delete("bot.md");
    a.cycle().await;
    assert_eq!(by_hand(&be), ["-ours.md"]);
}

#[tokio::test]
async fn a_folder_moved_in_doklin_is_said_with_what_was_in_it() {
    let be = fake_worker();
    let mut a = device("Alice", &be);
    let app = App::of(&a);
    for rel in ["Meetings/one.md", "Meetings/sub/two.md", "Other/x.md"] {
        a.write(rel, rel);
    }
    a.sync().await;
    a.sync().await;

    app.moved(&mut a, "Library/Meetings", "Library/Calls");
    a.rename("Other", "Others");
    a.cycle().await;
    assert_eq!(by_hand(&be), ["Calls/one.md", "Calls/sub/two.md", "Meetings/"]);

    // Into another section: gone from the one, new in the other.
    app.moved(&mut a, "Library/Calls", "My files/Calls");
    a.cycle().await;
    assert_eq!(by_hand(&be), ["-Calls/one.md", "-Calls/sub/two.md", "Calls/one.md", "Calls/sub/two.md"]);

    // Deleted, by the folder.
    std::fs::remove_dir_all(a.root.path().join("My files/Calls")).unwrap();
    app.did("My files/Calls");
    a.cycle().await;
    assert_eq!(by_hand(&be), ["-Calls/one.md", "-Calls/sub/two.md"]);
}

#[tokio::test]
async fn what_a_person_wrote_offline_is_theirs_after_a_restart_and_a_merge() {
    let be = fake_worker();
    let mut a = device("Alice", &be);
    let mut b = device("Bob", &be);
    a.write("plan.md", "one\n\ntwo\n\nthree\n");
    a.write("log.md", "one\n\ntwo\n\nthree\n");
    a.cycle().await;
    b.cycle().await;
    by_hand(&be);

    be.lock().unwrap().offline = true;
    let app = App::of(&a);
    app.write("Library/plan.md", "one, mine\n\ntwo\n\nthree\n");
    a.write("log.md", "one, an agent's\n\ntwo\n\nthree\n");
    app.write("Library/new.md", "new\n");
    assert!(a.engine.cycle().await.is_err());
    // The app quits, and starts again where there is a network.
    let Device { root, _state, data, .. } = a;
    be.lock().unwrap().offline = false;
    // Somebody else wrote in both notes meanwhile, and renamed one.
    b.write("plan.md", "one\n\ntwo\n\nthree, theirs\n");
    b.write("log.md", "one\n\ntwo\n\nthree, theirs\n");
    b.cycle().await;
    b.rename("plan.md", "Plan 2027.md");
    b.cycle().await;
    let mut a = device_in("Alice", &be, root, _state, data, OWNER_TOKEN);
    a.cycle().await;
    assert_eq!(a.read("Plan 2027.md").as_deref(), Some("one, mine\n\ntwo\n\nthree, theirs\n"));
    assert_eq!(a.read("log.md").as_deref(), Some("one, an agent's\n\ntwo\n\nthree, theirs\n"));
    assert_eq!(by_hand(&be), ["Plan 2027.md", "new.md"]);

    // Said once: the next change of either is whoever's it is.
    a.write("new.md", "newer, by an agent\n");
    a.cycle().await;
    assert!(by_hand(&be).is_empty());
}

/* ---------- The bus, the wake, the grammars, the config ---------- */

#[test]
fn bus_routes_a_touch_to_the_engine_whose_root_holds_it() {
    let bus = EditBus::default();
    let (a_tx, mut a_rx) = tokio::sync::mpsc::unbounded_channel();
    let (b_tx, mut b_rx) = tokio::sync::mpsc::unbounded_channel();
    bus.register(PathBuf::from("/ws/a"), a_tx, Hand::default());
    bus.register(PathBuf::from("/ws/b"), b_tx, Hand::default());

    assert!(bus.touch(std::path::Path::new("/ws/a/notes/x.md")));
    match a_rx.try_recv() {
        Ok(EngineCmd::Touched(rel)) => assert_eq!(rel, "notes/x.md"),
        _ => panic!("a must hear its touch"),
    }
    assert!(b_rx.try_recv().is_err(), "b hears nothing");

    assert!(!bus.touch(std::path::Path::new("/elsewhere/x.md")));
    assert!(!bus.touch(std::path::Path::new("/ws/a/.doklin/cloud.json")), "hidden paths never wake it");
    assert!(!bus.touch(std::path::Path::new("/ws/a/x.md.doklin-sync-tmp")));
    assert!(!bus.touch(std::path::Path::new("/ws/a")), "the root itself is not a file");
    assert!(a_rx.try_recv().is_err());

    bus.unregister(std::path::Path::new("/ws/a"));
    assert!(!bus.touch(std::path::Path::new("/ws/a/notes/x.md")));
}

#[test]
fn bus_routes_a_move_to_the_engine_whose_root_holds_both_ends() {
    let bus = EditBus::default();
    let (a_tx, mut a_rx) = tokio::sync::mpsc::unbounded_channel();
    let (b_tx, mut b_rx) = tokio::sync::mpsc::unbounded_channel();
    bus.register(PathBuf::from("/ws/a"), a_tx, Hand::default());
    bus.register(PathBuf::from("/ws/b"), b_tx, Hand::default());
    let path = std::path::Path::new;

    assert!(bus.moved(path("/ws/a/Library/Plans"), path("/ws/a/Library/Roadmap")), "a folder too");
    match a_rx.try_recv() {
        Ok(EngineCmd::Moved { from, to }) => assert_eq!((from.as_str(), to.as_str()), ("Library/Plans", "Library/Roadmap")),
        _ => panic!("a must hear its move"),
    }
    assert!(!bus.moved(path("/ws/a/Library/x.md"), path("/ws/b/Library/x.md")), "another workspace is not a move");
    assert!(!bus.moved(path("/ws/a/Library/x.md"), path("/ws/a/.trash/x.md")), "nor somewhere the scan never looks");
    assert!(!bus.moved(path("/elsewhere/x.md"), path("/ws/a/Library/x.md")));
    assert!(a_rx.try_recv().is_err() && b_rx.try_recv().is_err());
}

#[tokio::test(start_paused = true)]
async fn the_wake_prefers_the_touch_settle() {
    let be = fake_worker();
    let a = device("Alice", &be);
    let now = tokio::time::Instant::now();
    let poll = now + Duration::from_secs(15);
    let wake = |fs, touch| a.engine.wake_at(poll, fs, touch, None);
    assert_eq!(wake(None, None), poll);
    assert_eq!(wake(Some(now), None), now + Duration::from_secs(5));
    assert_eq!(wake(Some(now), Some(now)), now + Duration::from_millis(1500));
    assert_eq!(wake(None, Some(now)), now + Duration::from_millis(1500));
    let late = now + Duration::from_secs(20);
    assert_eq!(wake(Some(late), None), poll, "the poll comes first when the hint is far off");
}

#[test]
fn slug_grammar_and_uniqueness() {
    assert!(valid_slug("plan"));
    assert!(valid_slug("2026-roadmap"));
    assert!(valid_slug("k7m2p9qx"));
    assert!(!valid_slug("ab"), "too short");
    assert!(!valid_slug("-plan"), "must start with a letter or digit");
    assert!(!valid_slug("Plan"), "lowercase only");
    assert!(!valid_slug("my page"));
    assert!(!valid_slug("api"), "reserved");
    assert!(!valid_slug("app"), "the browser version's address");
    assert!(!valid_slug("robots.txt"));
    assert!(!valid_slug(&"a".repeat(65)));
    assert!(valid_slug(&"a".repeat(64)));
    for _ in 0..20 {
        let s = random_slug();
        assert!(valid_slug(&s) && s.len() == RANDOM_SLUG_LEN, "{}", s);
    }
    let taken = ["plan", "plan-2"];
    assert_eq!(unique_slug("plan", |s| taken.contains(&s)), "plan-3");
    assert_eq!(unique_slug("free", |s| taken.contains(&s)), "free");
    let long = "x".repeat(64);
    let bumped = unique_slug(&long, |s| s == long);
    assert!(valid_slug(&bumped) && bumped.ends_with("-2"));
}

#[test]
fn path_grammar_and_text_caps() {
    assert!(valid_rel_path("a.md"));
    assert!(valid_rel_path("Projects/plan.md"));
    assert!(!valid_rel_path(""));
    assert!(!valid_rel_path("/abs.md"));
    assert!(!valid_rel_path("a/../b.md"));
    assert!(!valid_rel_path("./a.md"));
    assert!(!valid_rel_path("a//b.md"));
    assert!(!valid_rel_path("a\\b.md"));
    let deep = (0..13).map(|_| "d").collect::<Vec<_>>().join("/");
    assert!(!valid_rel_path(&deep));
    assert!(valid_rel_path(&deep[..deep.len() - 2]));

    assert_eq!(cap_utf16("héllo", 3), "hél");
    assert_eq!(cap_utf16("a😀b", 2), "a", "an astral char is two units");
    assert_eq!(cap_utf16("a😀b", 3), "a😀");
    assert_eq!(clean_name("  ", "Notes"), "Notes");
    assert_eq!(clean_name(&"n".repeat(100), "x").len(), MAX_NAME_LEN);
    assert_eq!(clean_text(Some("  a title "), 300).as_deref(), Some("a title"));
    assert_eq!(clean_text(Some("   "), 300), None);
    assert_eq!(clean_text(None, 300), None);
}

#[test]
fn dedupe_suffixes_the_younger_id() {
    let mut m = Manifest::default();
    for (fid, path) in [("f-bbb", "Notes/plan.md"), ("f-aaa", "notes/Plan.md")] {
        m.files.insert(
            fid.into(),
            ManifestFile { path: path.into(), rev: 1, hash: "0".repeat(16), size: 1, mtime: 0, by: "".into(), made: None, made_by: None },
        );
    }
    dedupe_paths(&mut m);
    assert_eq!(m.files["f-aaa"].path, "notes/Plan.md");
    assert_eq!(m.files["f-bbb"].path, "Notes/plan (-bbb).md");
    assert_eq!(m.files["f-bbb"].rev, 2);
}

/// The file list's wire, as the worker speaks it (syncFiles.ts): a page
/// read, and a change sent.
#[test]
fn the_file_list_wire_matches_the_worker() {
    let page: ListPage = serde_json::from_value(serde_json::json!({
        "files": [
            { "id": "f-1", "seq": 4, "path": "a.md", "rev": 2, "hash": "0123456789abcdef", "size": 3, "mtime": 9, "by": "m-1" },
            { "id": "f-2", "seq": 5, "path": "b.md", "rev": 3, "by": "m-1", "gone": 7, "to": "" },
        ],
        "seq": 5,
        "name": null,
        "pages": { "home": { "file": "f-1", "root": true, "by": "m-1", "at": 5 } },
        "tags": null,
    }))
    .unwrap();
    assert_eq!(page.name, Some(None), "null, not absent");
    assert_eq!(page.tags, Some(None));
    assert!(page.mounts.is_none(), "absent: unchanged");
    let mut m = Manifest { public: page.pages.clone().unwrap(), ..Default::default() };
    for row in page.files {
        let (id, entry) = row.entry();
        m.set(id, entry);
    }
    assert_eq!(m.files["f-1"].hash, "0123456789abcdef");
    assert_eq!(m.tombstones["f-2"], Tombstone { path: "b.md".into(), rev: 3, ts: 7, by: "m-1".into(), to: Some(String::new()) });

    // A change: each row over the row it read, null for one never seen; a
    // part only when it changed.
    let mut next = m.clone();
    next.files.get_mut("f-1").unwrap().rev = 3;
    next.files.insert("f-3".into(), ManifestFile { path: "c.md".into(), rev: 1, hash: "fedcba9876543210".into(), size: 1, mtime: 2, by: "m-1".into(), made: None, made_by: None });
    let change = serde_json::to_value(m.change_to(5, &next, &ByHand::default())).unwrap();
    assert_eq!(
        change,
        serde_json::json!({
            "seen": 5,
            "files": [
                { "id": "f-1", "path": "a.md", "rev": 3, "hash": "0123456789abcdef", "size": 3, "mtime": 9, "by": "m-1", "base": { "rev": 2, "gone": false } },
                { "id": "f-3", "path": "c.md", "rev": 1, "hash": "fedcba9876543210", "size": 1, "mtime": 2, "by": "m-1", "base": null },
            ],
        }),
    );
    next.public.clear();
    let gone = serde_json::to_value(m.change_to(5, &Manifest { files: BTreeMap::new(), ..next }, &ByHand::default())).unwrap();
    assert_eq!(gone["pages"], serde_json::json!({}), "a part sent whole");
    assert_eq!(gone["files"].as_array().unwrap().len(), 0, "a file left out is no removal");
}

#[test]
fn cloud_file_and_marker_round_trip() {
    let dir = tempfile::tempdir().unwrap();
    assert!(read_cloud_file(dir.path(), None).workspaces.is_empty());
    let mut file = CloudFile::default();
    file.upsert(WorkspaceEntry {
        root: "/Users/me/Notes".into(),
        domain: "notes.example.com".into(),
        endpoint: "https://notes.example.com".into(),
        ws_id: "w-1".into(),
        name: "Notes".into(),
        token: "t".into(),
    });
    // One entry per root, one per domain.
    file.upsert(WorkspaceEntry {
        root: "/Users/me/Notes".into(),
        domain: "other.example.com".into(),
        endpoint: "https://other.example.com".into(),
        ws_id: "w-2".into(),
        name: "Notes".into(),
        token: "t2".into(),
    });
    assert_eq!(file.workspaces.len(), 1);
    assert_eq!(file.workspaces[0].ws_id, "w-2");
    write_cloud_file(dir.path(), &file, None).unwrap();
    let back = read_cloud_file(dir.path(), None);
    assert_eq!(back.by_root("/Users/me/Notes").unwrap().token, "t2");
    // Banners show until the device is told otherwise, and the file only
    // says so then.
    assert!(!back.quiet);
    assert!(!std::fs::read_to_string(dir.path().join("cloud.json")).unwrap().contains("quiet"));
    file.quiet = true;
    write_cloud_file(dir.path(), &file, None).unwrap();
    assert!(read_cloud_file(dir.path(), None).quiet);

    // Garbage reads as nothing connected; a half entry is dropped.
    std::fs::write(dir.path().join("cloud.json"), "{not json").unwrap();
    assert!(read_cloud_file(dir.path(), None).workspaces.is_empty());
    std::fs::write(
        dir.path().join("cloud.json"),
        r#"{"workspaces":[{"root":"/x","domain":"d","endpoint":"https://d","wsId":"w","name":"n","token":""}]}"#,
    )
    .unwrap();
    assert!(read_cloud_file(dir.path(), None).workspaces.is_empty());

    let root = tempfile::tempdir().unwrap();
    assert!(read_marker(root.path()).is_none());
    let marker = Marker { domain: "notes.example.com".into(), ws_id: "w-1".into(), layout: None };
    write_marker(root.path(), &marker).unwrap();
    assert_eq!(read_marker(root.path()), Some(marker));
    assert!(root.path().join(".doklin/cloud.json").exists());
    assert!(scan_local(root.path(), &Reach::default()).unwrap().is_empty(), "the marker is invisible to the scan");
    super::config::remove_marker(root.path());
    assert!(read_marker(root.path()).is_none());
}

use crate::Secrets;

/// A keeper of sign-ins in memory, as the iPhone's Keychain is one — and,
/// like it, one that can fail to answer for a moment.
#[derive(Default)]
struct KeptSecrets {
    kept: std::sync::Mutex<std::collections::BTreeMap<String, String>>,
    unreadable: std::sync::Mutex<Option<String>>,
}

impl KeptSecrets {
    fn get(&self, ws_id: &str) -> Option<String> {
        self.kept.lock().unwrap().get(ws_id).cloned()
    }
}

impl Secrets for KeptSecrets {
    fn secret(&self, ws_id: &str) -> Result<Option<String>, String> {
        if self.unreadable.lock().unwrap().as_deref() == Some(ws_id) {
            return Err("could not be read".into());
        }
        Ok(self.kept.lock().unwrap().get(ws_id).cloned())
    }
    fn set_secret(&self, ws_id: &str, token: Option<&str>) -> Result<(), String> {
        let mut kept = self.kept.lock().unwrap();
        match token {
            Some(token) => kept.insert(ws_id.to_string(), token.to_string()),
            None => kept.remove(ws_id),
        };
        Ok(())
    }
}

#[test]
fn a_sign_in_the_app_keeps_is_never_in_cloud_json() {
    let dir = tempfile::tempdir().unwrap();
    let kept = KeptSecrets::default();
    let entry = |root: &str, domain: &str, ws_id: &str, token: &str| WorkspaceEntry {
        root: root.into(),
        domain: domain.into(),
        endpoint: format!("https://{}", domain),
        ws_id: ws_id.into(),
        name: "Notes".into(),
        token: token.into(),
    };
    let mut file = CloudFile::default();
    file.upsert(entry("/phone/Documents/Notes", "notes.example.com", "w-1", "secret-one"));
    file.upsert(entry("/phone/Documents/Team", "team.example.com", "w-2", "secret-two"));
    write_cloud_file(dir.path(), &file, Some(&kept)).unwrap();

    // The file names both workspaces and holds neither sign-in.
    let on_disk = std::fs::read_to_string(dir.path().join("cloud.json")).unwrap();
    assert!(!on_disk.contains("secret-"), "{}", on_disk);
    assert_eq!(kept.get("w-1").as_deref(), Some("secret-one"));

    // Read back through the keeper, each entry has its sign-in again.
    let back = read_cloud_file(dir.path(), Some(&kept));
    assert_eq!(back.by_root("/phone/Documents/Team").unwrap().token, "secret-two");

    // Without the keeper — a phone restored from a backup, whose Keychain
    // item stayed behind — nothing is connected.
    assert!(read_cloud_file(dir.path(), Some(&KeptSecrets::default())).workspaces.is_empty());

    // A workspace that leaves the file takes its sign-in with it.
    let mut file = back;
    file.remove_root("/phone/Documents/Notes");
    write_cloud_file(dir.path(), &file, Some(&kept)).unwrap();
    assert_eq!(kept.get("w-1"), None);
    assert_eq!(kept.get("w-2").as_deref(), Some("secret-two"));
    assert_eq!(read_cloud_file(dir.path(), Some(&kept)).workspaces.len(), 1);

    // A keeper that cannot be read just now: that workspace is not connected
    // meanwhile, but a write in between — another workspace joined — keeps
    // its entry and its sign-in, and it is back once the keeper answers.
    *kept.unreadable.lock().unwrap() = Some("w-2".into());
    let mut file = read_cloud_file(dir.path(), Some(&kept));
    assert!(file.workspaces.is_empty());
    file.upsert(entry("/phone/Documents/Notes", "notes.example.com", "w-3", "secret-three"));
    write_cloud_file(dir.path(), &file, Some(&kept)).unwrap();
    assert_eq!(kept.get("w-2").as_deref(), Some("secret-two"));
    *kept.unreadable.lock().unwrap() = None;
    let back = read_cloud_file(dir.path(), Some(&kept));
    assert_eq!(back.workspaces.len(), 2);
    assert_eq!(back.by_root("/phone/Documents/Team").unwrap().token, "secret-two");
}

#[test]
fn endpoints_normalize() {
    assert_eq!(normalize_endpoint("notes.example.com").unwrap(), "https://notes.example.com");
    assert_eq!(normalize_endpoint(" https://notes.example.com/ ").unwrap(), "https://notes.example.com");
    assert_eq!(
        normalize_endpoint("https://doklin-sherin.workers.dev").unwrap(),
        "https://doklin-sherin.workers.dev"
    );
    assert_eq!(normalize_endpoint("http://localhost:8787").unwrap(), "http://localhost:8787");
    assert!(normalize_endpoint("http://notes.example.com").is_err(), "https only off loopback");
    assert!(normalize_endpoint("https://notes.example.com/api").is_err(), "no path");
    assert!(normalize_endpoint("").is_err());
    assert_eq!(super::config::domain_of("https://notes.example.com").as_deref(), Some("notes.example.com"));
    assert_eq!(super::config::domain_of("http://localhost:8787").as_deref(), Some("localhost:8787"));
    assert_eq!(super::config::sanitize_folder_name("Notes / 2026"), "Notes - 2026");
    assert_eq!(super::config::sanitize_folder_name(" .. "), "Workspace");
}

/* ---------- The version store's mirror ---------- */

const MINUTE: u64 = 60 * 1000;
const HOUR: u64 = 60 * MINUTE;
const DAY: u64 = 24 * HOUR;

/// A moment `ago` milliseconds back. The mirror reads the wall clock — the
/// ladder's whole job is to treat old snapshots differently from new ones —
/// so a test's timestamps have to be anchored to now, not to a constant.
fn ago(ms: u64) -> u64 {
    now_ms() - ms
}

fn cloud_index(be: &SharedWorker) -> VersionsIndex {
    be.lock().unwrap().versions_index.clone().unwrap_or_default()
}

fn cloud_ids(be: &SharedWorker) -> Vec<String> {
    cloud_index(be).snapshots.into_iter().map(|e| e.id).collect()
}

#[tokio::test]
async fn mirror_uploads_local_snapshots_and_their_blobs() {
    let be = fake_worker();
    let mut a = device("Air", &be);
    a.engine.probe_worker().await;
    let (first, second) = (ago(40 * MINUTE), ago(20 * MINUTE));
    a.captured(first, Reason::Seed, &[("Home.md", "one\n")]);
    a.captured(second, Reason::Interval, &[("Home.md", "one\ntwo\n")]);
    a.engine.mirror_versions().await;

    let index = cloud_index(&be);
    assert_eq!(index.version, 1);
    assert_eq!(index.horizon_days, None, "forever, until settings say otherwise");
    assert_eq!(
        cloud_ids(&be),
        vec![snapshot_id(first, &a.device_id()), snapshot_id(second, &a.device_id())],
        "oldest first, and named by when and by whom"
    );
    let seed = &index.snapshots[0];
    assert_eq!(seed.reason, "seed");
    assert_eq!(seed.device, a.device_id());
    assert_eq!(seed.files, 1);

    {
        let worker = be.lock().unwrap();
        assert_eq!(worker.version_snapshots.len(), 2, "both snapshots' bytes are up there");
        assert_eq!(worker.version_blobs.len(), 2, "and both versions of the file");
        for hash in [hash_full(b"one\n"), hash_full(b"one\ntwo\n")] {
            assert!(worker.version_blobs.contains_key(&hash), "the blob is keyed by its whole sha256");
        }
    }

    // The status says how much of this Mac's history the domain holds.
    let versions = a.status().versions;
    assert_eq!((versions.mirrored, versions.cloud), (2, 2));
    assert!(versions.last_mirror_ms.is_some());

    // A second pass has nothing to do and nothing to say differently.
    let before = be.lock().unwrap().versions_etag;
    a.engine.mirror_versions().await;
    assert_eq!(be.lock().unwrap().versions_etag, before, "an idempotent pass writes no index");
}

#[tokio::test]
async fn mirror_skips_a_snapshot_another_device_already_holds() {
    let be = fake_worker();
    let mut a = device("Air", &be);
    let mut b = device("Book", &be);
    a.engine.probe_worker().await;
    b.engine.probe_worker().await;

    // Both Macs see the same folder, so both capture the same content.
    a.captured(ago(4 * MINUTE), Reason::Seed, &[("Home.md", "one\n")]);
    a.engine.mirror_versions().await;
    b.captured(ago(3 * MINUTE), Reason::Closing, &[("Home.md", "one\n")]);
    b.engine.mirror_versions().await;
    assert_eq!(cloud_ids(&be).len(), 1, "the same workspace, twice over, goes up once");

    // Different content from the second Mac is a real version and does go.
    b.captured(ago(2 * MINUTE), Reason::Interval, &[("Home.md", "one\ntwo\n")]);
    b.engine.mirror_versions().await;
    assert_eq!(cloud_ids(&be).len(), 2);
    assert_eq!(cloud_index(&be).snapshots[1].device, b.device_id());

    // A named version is never skipped, however familiar its content: the
    // user marked that moment, and the name lives in the index.
    b.captured_as(ago(MINUTE), Reason::Manual, &[("Home.md", "one\ntwo\n")], true, Some("before the rewrite"));
    b.engine.mirror_versions().await;
    let index = cloud_index(&be);
    assert_eq!(index.snapshots.len(), 3);
    assert_eq!(index.snapshots[2].label.as_deref(), Some("before the rewrite"));
    assert!(index.snapshots[2].pinned);
}

#[tokio::test]
async fn mirror_survives_a_lost_index_cas() {
    let be = fake_worker();
    let mut a = device("Air", &be);
    let b = device("Book", &be);
    a.engine.probe_worker().await;
    let (mine, theirs_ts) = (ago(2 * MINUTE), ago(3 * MINUTE));
    a.captured(mine, Reason::Seed, &[("Home.md", "one\n")]);

    // The other Mac lands its own entry between our read and our write.
    let theirs = VersionsIndex {
        snapshots: vec![VersionsEntry {
            id: snapshot_id(theirs_ts, &b.device_id()),
            ts: theirs_ts,
            device: b.device_id(),
            reason: "interval".into(),
            files: 1,
            bytes: 4,
            digest: "0".repeat(64),
            ..Default::default()
        }],
        ..Default::default()
    };
    be.lock().unwrap().versions_racer = Some(theirs);

    a.engine.mirror_versions().await;
    let ids = cloud_ids(&be);
    assert_eq!(ids.len(), 2, "the loser re-reads and lands after the winner");
    assert!(ids.contains(&snapshot_id(mine, &a.device_id())));
    assert!(ids.contains(&snapshot_id(theirs_ts, &b.device_id())));
}

#[tokio::test]
async fn cloud_horizon_is_a_cas_on_the_cloud_index() {
    let be = fake_worker();
    let mut a = device("Air", &be);
    let b = device("Book", &be);
    a.engine.probe_worker().await;
    a.captured(ago(MINUTE), Reason::Seed, &[("Home.md", "one\n")]);
    a.engine.mirror_versions().await;
    assert_eq!(cloud_index(&be).horizon_days, None, "forever, until someone says otherwise");

    // The other Mac lands its own entry between our read and our write: the
    // horizon is one field of a shared object, so it goes in by CAS or not
    // at all — and the retry must not carry our stale copy of their rows.
    let theirs_ts = ago(3 * MINUTE);
    let theirs = VersionsIndex {
        snapshots: vec![VersionsEntry {
            id: snapshot_id(theirs_ts, &b.device_id()),
            ts: theirs_ts,
            device: b.device_id(),
            reason: "interval".into(),
            files: 1,
            bytes: 4,
            digest: "0".repeat(64),
            ..Default::default()
        }],
        ..Default::default()
    };
    be.lock().unwrap().versions_racer = Some(theirs);

    a.engine.set_cloud_horizon("Library", Some(30)).await.expect("set the cloud horizon");
    let index = cloud_index(&be);
    assert_eq!(index.horizon_days, Some(30), "the loser re-read and landed it anyway");
    assert!(
        index.snapshots.iter().any(|e| e.id == snapshot_id(theirs_ts, &b.device_id())),
        "and kept what the winner wrote: {:?}",
        cloud_ids(&be)
    );

    // The panel says what the bucket now says, without waiting an hour for
    // the next pass to tell it.
    assert_eq!(a.status().versions.horizon_days, Some(30));

    // And the sweep is the thing that acts on it: a snapshot past thirty
    // days goes on the next pass, whatever the ladder would have kept.
    a.captured(ago(40 * DAY), Reason::Interval, &[("Home.md", "long ago\n")]);
    a.engine.mirror_versions().await;
    assert!(
        !cloud_index(&be).snapshots.iter().any(|e| e.ts <= ago(31 * DAY)),
        "nothing past the horizon survives: {:?}",
        cloud_index(&be).snapshots.iter().map(|e| e.ts).collect::<Vec<_>>()
    );

    // Forever is a real answer, not the absence of one.
    a.engine.set_cloud_horizon("Library", None).await.expect("back to forever");
    assert_eq!(cloud_index(&be).horizon_days, None);
}

#[tokio::test]
async fn cloud_sweep_thins_on_the_cloud_horizon() {
    let be = fake_worker();
    let mut a = device("Air", &be);
    a.engine.probe_worker().await;

    // Six hours of one snapshot an hour, three days ago — past the ladder's
    // hourly band, where only the last of each day survives — then today's.
    let old = ago(3 * DAY);
    for n in 0..6u64 {
        a.captured(old + n * HOUR, Reason::Interval, &[("Home.md", &format!("draft {}\n", n))]);
    }
    let newest = ago(MINUTE);
    a.captured(newest, Reason::Interval, &[("Home.md", "the latest\n")]);
    a.engine.mirror_versions().await;

    let kept = cloud_index(&be).snapshots;
    assert!(kept.len() < 7, "three-day-old hourly snapshots thin to one a day");
    assert_eq!(kept.last().unwrap().ts, newest, "the newest state is never thinned");
    assert!(kept.iter().any(|e| e.ts == old + 5 * HOUR), "the last of that day survives");
    assert!(!kept.iter().any(|e| e.ts == old), "an earlier one in the same day does not");
    assert_eq!(
        be.lock().unwrap().version_snapshots.len(),
        kept.len(),
        "the objects the index dropped are deleted too"
    );

    // And the device does not put back what the sweep took: a second pass
    // uploads nothing, however many times it runs.
    let ids = cloud_ids(&be);
    a.engine.mirror_versions().await;
    a.engine.mirror_versions().await;
    assert_eq!(cloud_ids(&be), ids, "what the ladder thinned stays thinned");
}

#[tokio::test]
async fn cloud_sweep_spares_young_blobs() {
    let be = fake_worker();
    let mut a = device("Air", &be);
    a.engine.probe_worker().await;
    a.captured(ago(MINUTE), Reason::Seed, &[("Home.md", "one\n")]);
    a.engine.mirror_versions().await;

    // A blob nothing references: another device uploaded it and never won
    // the CAS naming the snapshot that holds it.
    let orphan = hash_full(b"a version in flight\n");
    be.lock().unwrap().version_blobs.insert(orphan.clone(), (vec![1, 2, 3], now_ms()));

    a.engine.library_mut().state.last_cloud_sweep_ms = None; // due again
    a.engine.mirror_versions().await;
    assert!(be.lock().unwrap().version_blobs.contains_key(&orphan), "an hour's grace, so a race can finish");

    // Once it is old enough, and still referenced by nothing, it goes —
    // while the blob a retained snapshot names stays.
    be.lock().unwrap().version_blobs.get_mut(&orphan).unwrap().1 = now_ms() - CLOUD_GC_GRACE_MS - 1;
    a.engine.library_mut().state.last_cloud_sweep_ms = None;
    a.engine.mirror_versions().await;
    let worker = be.lock().unwrap();
    assert!(!worker.version_blobs.contains_key(&orphan));
    assert!(worker.version_blobs.contains_key(&hash_full(b"one\n")), "what a snapshot names is kept");
}

/// Every content hash a snapshot the cloud index names refers to that the
/// bucket does not hold — a version no other Mac could restore.
fn dangling_cloud_blobs(be: &SharedWorker) -> Vec<String> {
    let worker = be.lock().unwrap();
    let mut missing = Vec::new();
    for entry in &worker.versions_index.clone().unwrap_or_default().snapshots {
        let gz = worker.version_snapshots.get(&entry.id).expect("an indexed snapshot's object");
        let snap: Snapshot =
            serde_json::from_slice(&crate::versions::store::gunzip(gz).unwrap()).expect("a snapshot");
        for file in snap.files.values() {
            if !worker.version_blobs.contains_key(&file.h) {
                missing.push(format!("{} -> {}", entry.id, file.h));
            }
        }
    }
    missing
}

/// Another Mac's daily sweep collects a blob this Mac uploaded once no
/// snapshot the index names references it — this Mac still holds it locally,
/// so nothing here hears about it. When this Mac's content goes back to those
/// bytes (a restore), the blob has to go up again.
#[tokio::test]
async fn a_blob_another_devices_sweep_collected_goes_up_again() {
    let be = fake_worker();
    let mut a = device("Air", &be);
    let mut b = device("Book", &be);
    a.engine.probe_worker().await;
    b.engine.probe_worker().await;

    // Three days ago, inside one UTC day: the Air captured a draft, the Book
    // the next state an hour later. Past a day the ladder keeps the last of
    // each UTC day — the Book's.
    let day = ago(3 * DAY) / DAY * DAY;
    let (draft_at, next_at) = (day + 6 * HOUR, day + 7 * HOUR);
    a.captured(draft_at, Reason::Interval, &[("Home.md", "the draft\n")]);
    a.engine.mirror_versions().await;
    let draft = hash_full(b"the draft\n");
    // It went up three days ago, not just now: well past the sweep's grace.
    be.lock().unwrap().version_blobs.get_mut(&draft).unwrap().1 = now_ms() - CLOUD_GC_GRACE_MS - 1;

    b.captured(next_at, Reason::Interval, &[("Home.md", "the next state\n")]);
    b.engine.mirror_versions().await;
    assert!(
        !cloud_ids(&be).contains(&snapshot_id(draft_at, &a.device_id())),
        "the Book's sweep thinned the Air's draft out of the index"
    );
    assert!(!be.lock().unwrap().version_blobs.contains_key(&draft), "and collected the blob nothing named");
    assert!(a.store().has_blob(&draft), "which the Air's own store still holds");

    // Today the Air restores the draft: its newest snapshot holds those bytes
    // again, and it is mirrored.
    let back_at = ago(MINUTE);
    a.captured(back_at, Reason::Restore, &[("Home.md", "the draft\n")]);
    a.engine.mirror_versions().await;
    assert!(cloud_ids(&be).contains(&snapshot_id(back_at, &a.device_id())));
    assert_eq!(dangling_cloud_blobs(&be), Vec::<String>::new(), "every mirrored snapshot's content is up there");
    let restored = super::versions::blob(&FakeRemote::new(&be, &b.device_id()), &draft)
        .await
        .expect("the Book can open the Air's restored version");
    assert_eq!(restored, b"the draft\n");
}

/// What a sweep racing that restore leaves, and what a build before the fix
/// above left: a retained snapshot naming a blob the bucket no longer holds.
/// The next sweep on a Mac that has the bytes puts them back.
#[tokio::test]
async fn the_sweep_puts_back_a_blob_a_retained_snapshot_names() {
    let be = fake_worker();
    let mut a = device("Air", &be);
    let mut b = device("Book", &be);
    a.engine.probe_worker().await;
    b.engine.probe_worker().await;
    a.captured(ago(MINUTE), Reason::Restore, &[("Home.md", "the draft\n")]);
    a.engine.mirror_versions().await;
    let draft = hash_full(b"the draft\n");
    be.lock().unwrap().version_blobs.remove(&draft);
    assert_eq!(dangling_cloud_blobs(&be).len(), 1);

    // The Book never captured those bytes: its sweep sees the gap and has
    // nothing to fill it with.
    b.engine.mirror_versions().await;
    assert_eq!(dangling_cloud_blobs(&be).len(), 1, "only a Mac holding the content can repair it");

    // The Air's next sweep does. Its push alone never would: the snapshot is
    // already in the index, so there is nothing for it to send.
    a.engine.library_mut().state.last_cloud_sweep_ms = None;
    a.engine.mirror_versions().await;
    assert_eq!(dangling_cloud_blobs(&be), Vec::<String>::new());
    let restored = super::versions::blob(&FakeRemote::new(&be, &b.device_id()), &draft)
        .await
        .expect("the Book can open it again");
    assert_eq!(restored, b"the draft\n");
}

/// A retained snapshot the sweep cannot read might name any blob, so a sweep
/// that misses one collects nothing that day — and still counts as done.
#[tokio::test]
async fn a_sweep_that_cannot_read_a_snapshot_collects_nothing() {
    let be = fake_worker();
    let mut a = device("Air", &be);
    let mut b = device("Book", &be);
    a.engine.probe_worker().await;
    b.engine.probe_worker().await;
    let old_at = ago(3 * DAY);
    a.captured(old_at, Reason::Interval, &[("Home.md", "three days ago\n")]);
    a.captured(ago(MINUTE), Reason::Interval, &[("Home.md", "today\n")]);
    a.engine.mirror_versions().await;
    let (old, orphan) = (hash_full(b"three days ago\n"), hash_full(b"a version in flight\n"));
    {
        let mut worker = be.lock().unwrap();
        let long_ago = now_ms() - CLOUD_GC_GRACE_MS - 1;
        worker.version_blobs.get_mut(&old).unwrap().1 = long_ago;
        worker.version_blobs.insert(orphan.clone(), (vec![1, 2, 3], long_ago));
        worker.unreachable_snapshots.insert(snapshot_id(old_at, &a.device_id()));
    }

    // The Book has never read the three-day-old snapshot, and its download
    // fails.
    b.engine.mirror_versions().await;
    {
        let worker = be.lock().unwrap();
        assert!(worker.version_blobs.contains_key(&old), "the blob only that snapshot names survives");
        assert!(worker.version_blobs.contains_key(&orphan), "and so does every other blob, for today");
    }
    assert!(b.engine.library().state.last_cloud_sweep_ms.is_some(), "the sweep still counts as done");

    // The next day's sweep reads it, and collection resumes.
    be.lock().unwrap().unreachable_snapshots.clear();
    b.engine.library_mut().state.last_cloud_sweep_ms = None;
    b.engine.mirror_versions().await;
    let worker = be.lock().unwrap();
    assert!(!worker.version_blobs.contains_key(&orphan));
    assert!(worker.version_blobs.contains_key(&old));
}

#[tokio::test]
async fn read_through_caches_another_devices_snapshot() {
    let be = fake_worker();
    let mut a = device("Air", &be);
    let b = device("Book", &be);
    a.engine.probe_worker().await;
    let ts = ago(MINUTE);
    a.captured(ts, Reason::Interval, &[("Home.md", "written on the Air\n")]);
    a.engine.mirror_versions().await;
    let id = snapshot_id(ts, &a.device_id());

    // The other Mac has never seen this snapshot: it comes down once, and
    // is answered out of the cache after that.
    let store = b.store();
    assert!(store.read_cloud_snapshot(&id).is_none());
    let fetched = super::versions::snapshot(&FakeRemote::new(&be, &b.device_id()), &store, &id)
        .await
        .expect("the mirrored snapshot downloads");
    assert_eq!(fetched.files.get("Home.md").unwrap().h, hash_full(b"written on the Air\n"));
    assert!(store.read_cloud_snapshot(&id).is_some(), "and is kept, so the rail reads it for free");

    be.lock().unwrap().offline = true;
    assert!(
        super::versions::snapshot(&FakeRemote::new(&be, &b.device_id()), &store, &id).await.is_some(),
        "a cached snapshot is readable with the domain unreachable"
    );
}

/* ---------- The worker as a writer: what an agent changes ---------- */

/// The id an agent signs with: `a-` and eight hex, as the worker mints one
/// (cloud-worker/src/agents.ts).
const AGENT: &str = "a-1234abcd";

/// A sidecar as the app and the worker both write one (src/metaFile.ts): the
/// conversation behind the marker `#c7k2x9` in a document's markdown.
const THREAD: &str = "{\"t\":\"mthread\",\"id\":\"c7k2x9\",\"comments\":[{\"author\":\"Grok bot\",\"at\":1763000000000,\"body\":\"Is that still true?\"}]}\n";

/// A change made the way the worker's document API makes one
/// (cloud-worker/src/commit.ts): the manifest as it stands, changed through
/// the same verbs as its `Tx`, then replaced in one step — content first, one
/// `seq`, one new etag. An agent has no engine, so this is the whole of what
/// a Mac ever sees of one, and the tests below are worth exactly what this
/// mirror is. **Change both.**
struct WorkerTx {
    m: Manifest,
    by: String,
    /// One clock for the whole change, as in `Tx`.
    now: u64,
    staged: Vec<((String, String), Vec<u8>)>,
    dirty: bool,
}

impl WorkerTx {
    fn fid(&self, path: &str) -> String {
        self.m
            .files
            .iter()
            .find(|(_, f)| f.path == path)
            .map(|(fid, _)| fid.clone())
            .unwrap_or_else(|| panic!("the manifest has nothing at {}", path))
    }

    /// `Tx.write`: the next revision of `fid`, or a new file at `path` —
    /// one past its tombstone, if it has one, and the tombstone withdrawn.
    fn write(&mut self, fid: &str, path: &str, content: &str) -> ManifestFile {
        let bytes = content.as_bytes().to_vec();
        let hash = hash16(&bytes);
        let prev = self.m.files.get(fid).cloned();
        if let Some(p) = prev.as_ref().filter(|p| p.hash == hash) {
            return p.clone(); // the same bytes are not a new revision
        }
        let tomb_rev = self.m.tombstones.get(fid).map(|t| t.rev).unwrap_or(0);
        let file = ManifestFile {
            path: prev.as_ref().map(|p| p.path.clone()).unwrap_or_else(|| path.to_string()),
            rev: prev.as_ref().map(|p| p.rev).unwrap_or(0).max(tomb_rev) + 1,
            hash: hash.clone(),
            size: bytes.len() as u64,
            mtime: self.now,
            by: self.by.clone(),
            // An edit keeps its making; a new file's is this write's.
            made: Some(prev.as_ref().and_then(|p| p.made).unwrap_or(self.now)),
            made_by: Some(prev.as_ref().and_then(|p| p.made_by.clone()).unwrap_or_else(|| self.by.clone())),
        };
        self.staged.push(((fid.to_string(), hash), bytes));
        self.m.tombstones.remove(fid);
        self.m.files.insert(fid.to_string(), file.clone());
        self.dirty = true;
        file
    }

    /// A file that was not there, under a fresh id — `newFileId`, which is
    /// the engine's own `random_id("f")`.
    fn create(&mut self, path: &str, content: &str) -> String {
        let fid = random_id("f");
        self.write(&fid, path, content);
        fid
    }

    /// `Tx.move`: a new path and the next revision. The hash stays, and so
    /// does `mtime` — a move is not an edit.
    fn mv(&mut self, fid: &str, to: &str) {
        let Some(f) = self.m.files.get_mut(fid) else { return };
        if f.path == to {
            return;
        }
        f.path = to.to_string();
        f.rev += 1;
        f.by = self.by.clone();
        self.dirty = true;
    }

    /// `Tx.remove`: the entry goes, and its pages with it; a tombstone one
    /// revision on stays.
    fn remove(&mut self, fid: &str) {
        self.gone(fid, None);
    }

    /// `Tx.remove` with `to`: not deleted, but moved to another section —
    /// that space's id, "" for the shared workspace.
    fn moved_to(&mut self, fid: &str, to: &str) {
        self.gone(fid, Some(to.to_string()));
    }

    fn gone(&mut self, fid: &str, to: Option<String>) {
        let Some(f) = self.m.files.remove(fid) else { return };
        self.m.public.retain(|_, e| e.file != fid);
        self.m.tombstones.insert(
            fid.to_string(),
            Tombstone { path: f.path, rev: f.rev + 1, ts: self.now, by: self.by.clone(), to },
        );
        self.dirty = true;
    }

    /// `postMove` on a folder: every file inside moves, its pages with it.
    fn move_folder(&mut self, from: &str, to: &str) {
        let prefix = format!("{}/", from);
        let inside: Vec<(String, String)> = self
            .m
            .files
            .iter()
            .filter(|(_, f)| f.path.starts_with(&prefix))
            .map(|(fid, f)| (fid.clone(), format!("{}{}", to, &f.path[from.len()..])))
            .collect();
        for (fid, dest) in inside {
            self.mv(&fid, &dest);
        }
    }

    /// `publish` on one document (cloud-worker/src/agentPages.ts).
    fn publish(&mut self, slug: &str, fid: &str) {
        self.m.public.insert(
            slug.to_string(),
            PublicEntry {
                file: fid.to_string(),
                title: None,
                desc: None,
                root: false,
                by: self.by.clone(),
                at: self.now,
            },
        );
        self.dirty = true;
    }

    /// `repointPages`: a document's page belongs to its markdown when it has
    /// one, and to its html when it has not.
    fn repoint_pages(&mut self, from: &str, to: &str) {
        for e in self.m.public.values_mut().filter(|e| e.file == from) {
            e.file = to.to_string();
            self.dirty = true;
        }
    }
}

/// `commit()` up to the manifest PUT: the change is applied to the manifest
/// as it stands and its blobs are stored, and the manifest it would put is
/// handed back — `None` when the change left everything as it found it, in
/// which case the worker writes nothing. A test lands it when it likes:
/// at once (`worker_writes`), or in the middle of a Mac's own put (`racer`).
fn worker_would_write<T>(be: &SharedWorker, change: impl FnOnce(&mut WorkerTx) -> T) -> (T, Option<Manifest>) {
    let mut b = be.lock().unwrap();
    let mut tx =
        WorkerTx { m: b.manifest.clone(), by: AGENT.into(), now: now_ms(), staged: Vec::new(), dirty: false };
    let value = change(&mut tx);
    if !tx.dirty {
        return (value, None);
    }
    for (key, bytes) in tx.staged {
        b.blobs.entry(key).or_insert(bytes);
    }
    (value, Some(tx.m))
}

/// One write by the worker, landed: every file it touches under one new etag.
fn worker_writes<T>(be: &SharedWorker, change: impl FnOnce(&mut WorkerTx) -> T) -> T {
    let (value, next) = worker_would_write(be, change);
    if let Some(next) = next {
        let mut b = be.lock().unwrap();
        b.manifest = next;
        b.seq += 1;
    }
    value
}

/// One write by the worker to a restricted folder or a Private — what an
/// agent's change to a path under `Private/` or `Restricted/<folder>/` is
/// (cloud-worker/src/agentPlace.ts): that space's manifest, under one new etag.
fn worker_writes_in<T>(be: &SharedWorker, space: &str, change: impl FnOnce(&mut WorkerTx) -> T) -> T {
    let mut b = be.lock().unwrap();
    let section = &mut b.spaces.get_mut(space).unwrap_or_else(|| panic!("no space {space}")).section;
    let mut tx =
        WorkerTx { m: section.manifest.clone(), by: AGENT.into(), now: now_ms(), staged: Vec::new(), dirty: false };
    let value = change(&mut tx);
    if tx.dirty {
        for (key, bytes) in tx.staged {
            section.blobs.entry(key).or_insert(bytes);
        }
        section.manifest = tx.m;
        section.seq += 1;
    }
    value
}

fn fid_at(be: &SharedWorker, path: &str) -> String {
    manifest_of(be)
        .files
        .iter()
        .find(|(_, f)| f.path == path)
        .map(|(fid, _)| fid.clone())
        .unwrap_or_else(|| panic!("the manifest has nothing at {}", path))
}

/// A cycle that is only allowed to listen. What the worker wrote is applied
/// and this Mac says nothing back: no change, so no new number. That is
/// what makes an agent's write cost each Mac one cycle and not two — a Mac
/// that "corrected" the worker's list would wake every other Mac again.
async fn applies_quietly(d: &mut Device, be: &SharedWorker) {
    let (calls, seq) = {
        let b = be.lock().unwrap();
        (b.list_writes, b.seq)
    };
    d.cycle().await;
    let b = be.lock().unwrap();
    let who = d.engine.device_name_for_test();
    assert_eq!(b.list_writes, calls, "{} answered the worker's write with one of its own", who);
    assert_eq!(b.seq, seq, "{} moved the list", who);
    drop(b);
    assert_eq!(d.phase(), Phase::Idle);
}

/// Created: a file id of the engine's own shape, revision one, signed by the
/// agent. Every Mac downloads it and has nothing to add.
#[tokio::test]
async fn a_document_the_worker_created_arrives_on_every_mac() {
    let be = fake_worker();
    let mut a = device("Alice", &be);
    let mut b = device("Bob", &be);
    a.write("readme.md", "already here\n");
    a.cycle().await;
    b.cycle().await;
    let seq = be.lock().unwrap().seq;

    let fid = worker_writes(&be, |tx| tx.create("Projects/plan.md", "# Plan\n\nwritten by an agent\n"));
    let written = manifest_of(&be);
    assert_eq!(be.lock().unwrap().seq, seq + 1);
    assert!(fid.len() == 14 && fid.starts_with("f-"), "an id as a Mac mints one: {}", fid);
    let f = &written.files[&fid];
    assert_eq!((f.rev, f.by.as_str()), (1, AGENT));

    for d in [&mut a, &mut b] {
        applies_quietly(d, &be).await;
        assert_eq!(d.read("Projects/plan.md").as_deref(), Some("# Plan\n\nwritten by an agent\n"));
        let applied = d.events.of(EV_APPLIED);
        assert_eq!(applied.last().unwrap()["paths"], serde_json::json!(["Library/Projects/plan.md"]));
        // And it stays applied: the next cycle has nothing to do.
        applies_quietly(d, &be).await;
    }
    assert_eq!(manifest_of(&be), written, "exactly as the worker left it");

    // It is held as synced, so carrying on from it is an ordinary revision.
    a.write("Projects/plan.md", "# Plan\n\nand a person carried on from there\n");
    a.cycle().await;
    let f = &manifest_of(&be).files[&fid];
    assert_eq!((f.rev, f.by.as_str()), (2, ADA));
    b.cycle().await;
    assert_eq!(b.read("Projects/plan.md").as_deref(), Some("# Plan\n\nand a person carried on from there\n"));
}

/// Changed: the next revision, new content. A clean copy is replaced — and a
/// Mac that slept through several revisions lands on the last.
#[tokio::test]
async fn a_revision_the_worker_wrote_replaces_a_clean_copy() {
    let be = fake_worker();
    let mut a = device("Alice", &be);
    let mut b = device("Bob", &be);
    a.write("doc.md", "v1\n");
    a.cycle().await;
    b.cycle().await;
    let fid = fid_at(&be, "doc.md");
    let before = manifest_of(&be).files[&fid].clone();

    let f = worker_writes(&be, |tx| tx.write(&fid, "doc.md", "v2 — rewritten by the agent\n"));
    assert_eq!((f.path.as_str(), f.rev, f.by.as_str()), ("doc.md", before.rev + 1, AGENT));
    assert_ne!(f.hash, before.hash);
    assert_eq!(f.size, "v2 — rewritten by the agent\n".len() as u64);
    assert!(f.mtime >= before.mtime);
    for d in [&mut a, &mut b] {
        applies_quietly(d, &be).await;
        assert_eq!(d.read("doc.md").as_deref(), Some("v2 — rewritten by the agent\n"));
        assert_eq!(d.files(), vec!["doc.md"]);
    }

    worker_writes(&be, |tx| tx.write(&fid, "doc.md", "v3\n"));
    applies_quietly(&mut a, &be).await;
    worker_writes(&be, |tx| tx.write(&fid, "doc.md", "v4, the one Bob wakes up to\n"));
    for d in [&mut a, &mut b] {
        applies_quietly(d, &be).await;
        assert_eq!(d.read("doc.md").as_deref(), Some("v4, the one Bob wakes up to\n"));
    }
    assert_eq!(manifest_of(&be).files[&fid].rev, before.rev + 3);
}

/// Changed on both sides, in different places: the agent started a comment
/// thread — a marker in the first paragraph and the sidecar that holds what
/// was said, in one write — while somebody was typing further down. The
/// engine merges as it does with another Mac's edit and pushes the result as
/// its own revision; the sidecar stays the agent's.
#[tokio::test]
async fn what_the_worker_wrote_merges_with_what_was_typed_here_meanwhile() {
    let be = fake_worker();
    let mut a = device("Alice", &be);
    let mut b = device("Bob", &be);
    a.write("plan.md", "The boat ships in June.\n\nPaint is on order.\n\nSails are not.\n");
    a.cycle().await;
    b.cycle().await;
    let md = fid_at(&be, "plan.md");

    let meta = worker_writes(&be, |tx| {
        tx.write(
            &md,
            "plan.md",
            "The boat {==ships in June==}{>>#c7k2x9<<}.\n\nPaint is on order.\n\nSails are not.\n",
        );
        tx.create("plan.meta.jsonl", THREAD)
    });
    b.write("plan.md", "The boat ships in June.\n\nPaint is on order.\n\nSails are not — Bob is asking around.\n");
    b.cycle().await;

    let merged =
        "The boat {==ships in June==}{>>#c7k2x9<<}.\n\nPaint is on order.\n\nSails are not — Bob is asking around.\n";
    assert_eq!(b.read("plan.md").as_deref(), Some(merged));
    assert_eq!(b.read("plan.meta.jsonl").as_deref(), Some(THREAD));
    assert_eq!(b.files(), vec!["plan.md", "plan.meta.jsonl"], "merged, so no conflict copy");
    let m = manifest_of(&be);
    assert_eq!((m.files[&md].rev, m.files[&md].by.as_str()), (3, ADA), "the merge is Bob's Mac's, on top of the agent's");
    assert_eq!(m.files[&md].hash, hash16(merged.as_bytes()));
    assert_eq!((m.files[&meta].rev, m.files[&meta].by.as_str()), (1, AGENT));

    a.cycle().await;
    assert_eq!(a.read("plan.md").as_deref(), Some(merged));
    assert_eq!(a.read("plan.meta.jsonl").as_deref(), Some(THREAD));
}

/// Changed on both sides, on the same line: nothing is merged and nothing is
/// lost. What was typed here stays the document; the agent's text lands
/// beside it as a conflict copy named after the agent — by its name, which
/// the directory supplies the first time its id is seen.
#[tokio::test]
async fn the_same_line_changed_here_and_by_the_worker_keeps_both() {
    let be = fake_worker();
    be.lock().unwrap().agents.insert(AGENT.into(), "Grok bot".into());
    let mut a = device("Alice", &be);
    let mut b = device("Bob", &be);
    a.write("doc.md", "shared line\n");
    a.cycle().await;
    b.cycle().await;
    let fid = fid_at(&be, "doc.md");

    worker_writes(&be, |tx| tx.write(&fid, "doc.md", "the agent's take on the line\n"));
    a.write("doc.md", "alice's very different take\n");
    a.cycle().await;

    assert_eq!(a.read("doc.md").as_deref(), Some("alice's very different take\n"));
    let copies: Vec<String> = a.files().into_iter().filter(|p| p.contains("(conflict — ")).collect();
    assert_eq!(copies.len(), 1, "exactly one conflict copy, got {:?}", a.files());
    assert!(copies[0].contains("(conflict — Grok bot"), "named after the agent: {}", copies[0]);
    assert!(!copies[0].contains(AGENT), "not after its id: {}", copies[0]);
    assert_eq!(a.read(&copies[0]).as_deref(), Some("the agent's take on the line\n"));
    let conflicts = a.events.of(EV_CONFLICT);
    assert_eq!(conflicts.len(), 1);
    assert_eq!(conflicts[0]["path"], "Library/doc.md");
    assert_eq!(conflicts[0]["by"], "Grok bot");
    assert_eq!(conflicts[0]["conflictPath"], format!("Library/{}", copies[0]));

    // Both are Alice's to push: her text as the next revision, the copy as a
    // file of its own that every Mac gets.
    let m = manifest_of(&be);
    assert_eq!((m.files[&fid].rev, m.files[&fid].by.as_str()), (3, ADA));
    b.cycle().await;
    assert_eq!(b.read("doc.md").as_deref(), Some("alice's very different take\n"));
    assert_eq!(b.read(&copies[0]).as_deref(), Some("the agent's take on the line\n"));
}

/// A name taken on both sides before either knew: the agent created a
/// document where this Mac had one it had not synced yet. With no common
/// ancestor there is nothing to merge against, so it is the same-line rule —
/// and the Mac's text carries on under the id the worker minted.
#[tokio::test]
async fn a_document_the_worker_created_where_this_mac_had_an_unsynced_one_keeps_both() {
    let be = fake_worker();
    be.lock().unwrap().agents.insert(AGENT.into(), "Grok bot".into());
    let mut a = device("Alice", &be);
    a.write("readme.md", "already here\n");
    a.cycle().await;

    let fid = worker_writes(&be, |tx| tx.create("ideas.md", "the agent's ideas\n"));
    a.write("ideas.md", "alice's ideas — different\n");
    a.cycle().await;

    assert_eq!(a.read("ideas.md").as_deref(), Some("alice's ideas — different\n"));
    let copies: Vec<String> = a.files().into_iter().filter(|p| p.contains("(conflict — Grok bot")).collect();
    assert_eq!(copies.len(), 1, "exactly one conflict copy, got {:?}", a.files());
    assert_eq!(a.read(&copies[0]).as_deref(), Some("the agent's ideas\n"));

    let m = manifest_of(&be);
    assert_eq!((m.files[&fid].path.as_str(), m.files[&fid].rev, m.files[&fid].by.as_str()), ("ideas.md", 2, ADA));
    let mut paths: Vec<&str> = m.files.values().map(|f| f.path.as_str()).collect();
    paths.sort();
    assert_eq!(paths, vec![copies[0].as_str(), "ideas.md", "readme.md"], "no two files share a path");
}

/// Moved: a new path and the next revision, the same bytes — so the same
/// hash, and the same `mtime`, which says when the content last changed. A
/// Mac renames what it holds and asks the bucket for nothing.
#[tokio::test]
async fn a_move_the_worker_made_renames_in_place_and_downloads_nothing() {
    let be = fake_worker();
    let mut a = device("Alice", &be);
    let mut b = device("Bob", &be);
    a.write("notes/old-name.md", "stable content that does not change\n");
    a.cycle().await;
    b.cycle().await;
    let fid = fid_at(&be, "notes/old-name.md");
    let before = manifest_of(&be).files[&fid].clone();

    worker_writes(&be, |tx| tx.mv(&fid, "archive/2026/new-name.md"));
    let f = manifest_of(&be).files[&fid].clone();
    assert_eq!((f.path.as_str(), f.rev, f.by.as_str()), ("archive/2026/new-name.md", before.rev + 1, AGENT));
    assert_eq!((f.hash.as_str(), f.size, f.mtime), (before.hash.as_str(), before.size, before.mtime));

    let gets = be.lock().unwrap().blob_gets;
    for d in [&mut a, &mut b] {
        applies_quietly(d, &be).await;
        assert!(d.read("notes/old-name.md").is_none());
        assert_eq!(d.read("archive/2026/new-name.md").as_deref(), Some("stable content that does not change\n"));
        assert_eq!(d.files(), vec!["archive/2026/new-name.md"], "a move must not fork the file");
        assert_eq!(
            *d.told_moved.lock().unwrap(),
            [("Library/notes/old-name.md".to_string(), Some("Library/archive/2026/new-name.md".to_string()))],
            "and the version store heard which file went where: it was not deleted"
        );
        // Nor does the renamed file read as edited on the next look.
        applies_quietly(d, &be).await;
    }
    assert_eq!(be.lock().unwrap().blob_gets, gets, "a rename moves no bytes");
    assert_eq!(manifest_of(&be).files[&fid], f, "exactly as the worker left it");
}

/// Moved there, edited here: the file follows the move, and what was typed
/// before the move was heard of is not forgotten — it goes up as the next
/// revision, at the new path.
#[tokio::test]
async fn an_edit_typed_here_rides_along_with_the_workers_move() {
    let be = fake_worker();
    let mut a = device("Alice", &be);
    let mut b = device("Bob", &be);
    a.write("doc.md", "line one\nline two\n");
    a.cycle().await;
    b.cycle().await;
    let fid = fid_at(&be, "doc.md");

    worker_writes(&be, |tx| tx.mv(&fid, "sub/doc.md"));
    let edited = "line one\nline two\nand a third thought, typed before the move was heard of\n";
    a.write("doc.md", edited);
    a.cycle().await;

    assert!(a.read("doc.md").is_none());
    assert_eq!(a.read("sub/doc.md").as_deref(), Some(edited));
    let f = manifest_of(&be).files[&fid].clone();
    assert_eq!(f.path, "sub/doc.md");
    assert_eq!(f.hash, hash16(edited.as_bytes()), "the edit was pushed, not left on one Mac");
    assert_eq!((f.rev, f.by.as_str()), (3, ADA));

    b.cycle().await;
    assert_eq!(b.read("sub/doc.md").as_deref(), Some(edited));
    assert_eq!(b.files(), vec!["sub/doc.md"]);
}

/// Removed: the entry is gone and a tombstone one revision on stands in its
/// place. A clean copy leaves the folder; one that was edited here stays and
/// goes back up as a file of its own — the edit wins, as it does against
/// another Mac's delete.
#[tokio::test]
async fn a_removal_the_worker_made_takes_a_clean_copy_and_spares_an_edited_one() {
    let be = fake_worker();
    let mut a = device("Alice", &be);
    let mut b = device("Bob", &be);
    a.write("keep.md", "keeper\n");
    a.write("gone.md", "doomed\n");
    a.cycle().await;
    b.cycle().await;
    let fid = fid_at(&be, "gone.md");
    let rev = manifest_of(&be).files[&fid].rev;

    let asked = now_ms();
    worker_writes(&be, |tx| tx.remove(&fid));
    let m = manifest_of(&be);
    assert!(!m.files.contains_key(&fid));
    let t = &m.tombstones[&fid];
    assert_eq!((t.path.as_str(), t.rev, t.by.as_str()), ("gone.md", rev + 1, AGENT));
    assert!(t.ts >= asked);

    applies_quietly(&mut a, &be).await;
    assert!(a.read("gone.md").is_none());
    assert_eq!(a.read("keep.md").as_deref(), Some("keeper\n"));

    b.write("gone.md", "doomed — but bob kept working on this\n");
    b.cycle().await;
    assert_eq!(b.read("gone.md").as_deref(), Some("doomed — but bob kept working on this\n"));
    let m = manifest_of(&be);
    let back = fid_at(&be, "gone.md");
    assert_ne!(back, fid, "it re-enters as a new file");
    assert_eq!((m.files[&back].rev, m.files[&back].by.as_str()), (1, ADA));
    a.cycle().await;
    assert_eq!(a.read("gone.md").as_deref(), Some("doomed — but bob kept working on this\n"));
}

/// A document is up to three files — markdown, html, and the sidecar that
/// holds its comments — and the worker changes them in one write or not at
/// all. A Mac sees each such write whole: the three arrive together, move
/// together without a byte fetched, and leave together.
#[tokio::test]
async fn a_document_with_its_html_and_sidecar_arrives_moves_and_leaves_whole() {
    const MD: &str = "# Plan\n\nThe boat {==ships in June==}{>>#c7k2x9<<}.\n";
    const HTML: &str = "<!doctype html><h1>Plan</h1><p>The boat ships in June.</p>\n";
    let be = fake_worker();
    let mut a = device("Alice", &be);
    let mut b = device("Bob", &be);
    a.write("readme.md", "root doc\n");
    a.cycle().await;
    b.cycle().await;

    // Created.
    let seq = be.lock().unwrap().seq;
    let parts = worker_writes(&be, |tx| {
        [
            (tx.create("Projects/plan.md", MD), ".md"),
            (tx.create("Projects/plan.html", HTML), ".html"),
            (tx.create("Projects/plan.meta.jsonl", THREAD), ".meta.jsonl"),
        ]
    });
    assert_eq!(be.lock().unwrap().seq, seq + 1, "three files, one write");
    applies_quietly(&mut a, &be).await;
    assert_eq!(
        a.files(),
        vec!["Projects/plan.html", "Projects/plan.md", "Projects/plan.meta.jsonl", "readme.md"]
    );
    let applied = a.events.of(EV_APPLIED);
    assert_eq!(applied.last().unwrap()["paths"].as_array().unwrap().len(), 3, "and one event for the document");

    // Moved.
    worker_writes(&be, |tx| {
        for (fid, ext) in &parts {
            tx.mv(fid, &format!("Archive/plan-2026{}", ext));
        }
    });
    assert_eq!(be.lock().unwrap().seq, seq + 2);
    let gets = be.lock().unwrap().blob_gets;
    applies_quietly(&mut a, &be).await;
    assert_eq!(be.lock().unwrap().blob_gets, gets, "renamed in place, all three");
    let moved = vec!["Archive/plan-2026.html", "Archive/plan-2026.md", "Archive/plan-2026.meta.jsonl", "readme.md"];
    assert_eq!(a.files(), moved);
    assert_eq!(a.read("Archive/plan-2026.md").as_deref(), Some(MD));
    assert_eq!(a.read("Archive/plan-2026.html").as_deref(), Some(HTML));
    assert_eq!(a.read("Archive/plan-2026.meta.jsonl").as_deref(), Some(THREAD));

    // Bob slept through both: he gets the document where it is now and never
    // hears of where it was.
    applies_quietly(&mut b, &be).await;
    assert_eq!(b.files(), moved);
    assert_eq!(b.read("Archive/plan-2026.meta.jsonl").as_deref(), Some(THREAD));

    // Removed.
    worker_writes(&be, |tx| {
        for (fid, _) in &parts {
            tx.remove(fid);
        }
    });
    let m = manifest_of(&be);
    assert_eq!(m.files.len(), 1);
    assert!(parts.iter().all(|(fid, _)| m.tombstones[fid].by == AGENT));
    for d in [&mut a, &mut b] {
        applies_quietly(d, &be).await;
        assert_eq!(d.files(), vec!["readme.md"], "a removal that arrives is not held like a mass delete made here");
    }

    // And a Mac that joins after all of it sees none of it.
    let mut c = device("Carol", &be);
    applies_quietly(&mut c, &be).await;
    assert_eq!(c.files(), vec!["readme.md"]);
}

/// Removed and written again. The worker's `write` takes a tombstoned id
/// back one revision past the tombstone — `max(prev, tombstone) + 1`, the
/// engine's own rule — while the document API, which mints a fresh id for a
/// document that is not there, leaves the old tombstone beside the new file.
/// Either way the document comes back, on a Mac that saw it go and on one
/// that slept through it.
#[tokio::test]
async fn a_document_written_again_after_its_removal_comes_back_everywhere() {
    let be = fake_worker();
    let mut a = device("Alice", &be);
    let mut b = device("Bob", &be);
    a.write("plan.md", "first life\n");
    a.cycle().await;
    b.cycle().await;
    let fid = fid_at(&be, "plan.md");

    // The same id, over its own tombstone.
    worker_writes(&be, |tx| tx.remove(&fid));
    assert_eq!(manifest_of(&be).tombstones[&fid].rev, 2);
    applies_quietly(&mut a, &be).await;
    assert!(a.read("plan.md").is_none());
    let f = worker_writes(&be, |tx| tx.write(&fid, "plan.md", "second life\n"));
    assert_eq!(f.rev, 3, "one past the tombstone, not one past nothing");
    assert!(manifest_of(&be).tombstones.is_empty(), "written again is not deleted");
    for d in [&mut a, &mut b] {
        applies_quietly(d, &be).await;
        assert_eq!(d.read("plan.md").as_deref(), Some("second life\n"));
    }

    // A fresh id at the same path, the old one's tombstone still standing.
    worker_writes(&be, |tx| tx.remove(&fid));
    applies_quietly(&mut a, &be).await;
    let reborn = worker_writes(&be, |tx| tx.create("plan.md", "third life\n"));
    let m = manifest_of(&be);
    assert_ne!(reborn, fid);
    assert_eq!(m.files[&reborn].rev, 1);
    assert_eq!(m.tombstones[&fid].rev, 4);
    for d in [&mut a, &mut b] {
        applies_quietly(d, &be).await;
        assert_eq!(d.read("plan.md").as_deref(), Some("third life\n"));
        assert_eq!(d.files(), vec!["plan.md"]);
    }
}

/// …and where this Mac had edited the document the worker then removed and
/// wrote afresh, the edit outlives the removal and meets the new document as
/// a text with no common ancestor: both stay.
#[tokio::test]
async fn an_edit_here_outlives_the_workers_removal_and_meets_what_was_written_in_its_place() {
    let be = fake_worker();
    be.lock().unwrap().agents.insert(AGENT.into(), "Grok bot".into());
    let mut a = device("Alice", &be);
    a.write("plan.md", "first life\n");
    a.cycle().await;
    let fid = fid_at(&be, "plan.md");

    worker_writes(&be, |tx| tx.remove(&fid));
    let reborn = worker_writes(&be, |tx| tx.create("plan.md", "the agent started over\n"));
    a.write("plan.md", "first life, and alice kept going\n");
    a.cycle().await;

    assert_eq!(a.read("plan.md").as_deref(), Some("first life, and alice kept going\n"));
    let copies: Vec<String> = a.files().into_iter().filter(|p| p.contains("(conflict — Grok bot")).collect();
    assert_eq!(copies.len(), 1, "exactly one conflict copy, got {:?}", a.files());
    assert_eq!(a.read(&copies[0]).as_deref(), Some("the agent started over\n"));
    let m = manifest_of(&be);
    assert!(!m.files.contains_key(&fid));
    assert_eq!((m.files[&reborn].rev, m.files[&reborn].by.as_str()), (2, ADA), "her text carries on as the new document");
    assert_eq!(m.files[&reborn].hash, hash16(b"first life, and alice kept going\n"));
}

/* ----- who did it ----- */

/// An agent removed since is in nobody's directory: its id is all there
/// is. It is shown as it stands — legible, never "someone" — and costs one
/// ask per gap, never one per cycle. The name appears on the first ask that
/// knows it.
#[tokio::test(start_paused = true)]
async fn an_agent_the_directory_cannot_name_is_shown_as_its_id_and_asked_about_once_a_gap() {
    let be = fake_worker();
    let mut a = device("Alice", &be);
    a.write("doc.md", "shared line\n");
    a.write("other.md", "untouched by Alice\n");
    a.cycle().await;
    let before = be.lock().unwrap().meta_calls;
    let other = fid_at(&be, "other.md");

    worker_writes(&be, |tx| {
        let doc = tx.fid("doc.md");
        tx.write(&doc, "doc.md", "the agent's take on the line\n");
        tx.write(&other, "other.md", "rewritten by the agent, and left that way\n");
    });
    a.write("doc.md", "alice's very different take\n");
    tokio::time::sleep(DIRECTORY_MIN_GAP + Duration::from_secs(1)).await;
    a.cycle().await;
    assert_eq!(be.lock().unwrap().meta_calls, before + 1, "the stranger is what asked");
    let copies: Vec<String> = a.files().into_iter().filter(|p| p.contains("(conflict — ")).collect();
    assert_eq!(copies.len(), 1, "exactly one conflict copy, got {:?}", a.files());
    assert!(copies[0].contains(&format!("(conflict — {}", AGENT)), "the id, as it stands: {}", copies[0]);
    assert_eq!(a.events.of(EV_CONFLICT)[0]["by"], AGENT);
    assert_eq!(a.read("other.md").as_deref(), Some("rewritten by the agent, and left that way\n"));

    // `other.md` goes on carrying the id, cycle after cycle.
    assert_eq!(manifest_of(&be).files[&other].by, AGENT);
    for _ in 0..3 {
        a.cycle().await;
    }
    assert_eq!(be.lock().unwrap().meta_calls, before + 1, "not once a cycle");
    tokio::time::sleep(DIRECTORY_MIN_GAP + Duration::from_secs(1)).await;
    a.cycle().await;
    assert_eq!(be.lock().unwrap().meta_calls, before + 2, "once a gap at the very most");

    // The agent is added, and the next ask brings the name with it.
    be.lock().unwrap().agents.insert(AGENT.into(), "Grok bot".into());
    worker_writes(&be, |tx| tx.publish("launch", &other));
    tokio::time::sleep(DIRECTORY_MIN_GAP + Duration::from_secs(1)).await;
    a.cycle().await;
    assert_eq!(a.page("launch").unwrap().by, "Grok bot");
    assert_eq!(a.status().me, "Ada", "and this Mac is still its person's");
}

/* ----- the public map rides the same write ----- */

/// A page follows its document: it is the file's, by id, so the worker's
/// move of the file is all the write there is, and `fold_public` finds
/// nothing to add.
#[tokio::test]
async fn a_page_follows_a_document_the_worker_moved_and_no_mac_has_to_say_so() {
    let be = fake_worker();
    let mut a = device("Alice", &be);
    let mut b = device("Bob", &be);
    a.write("doc.md", "# doc\n");
    a.engine.probe_worker().await;
    a.publish("doc.md", Some("page1")).unwrap();
    a.cycle().await;
    b.cycle().await;
    let fid = fid_at(&be, "doc.md");

    worker_writes(&be, |tx| tx.mv(&fid, "sub/renamed.md"));
    let entry = public_of(&be)["page1"].clone();
    assert_eq!((entry.file.as_str(), entry.by.as_str()), (fid.as_str(), ADA), "the same page, still its publisher's");

    for d in [&mut a, &mut b] {
        applies_quietly(d, &be).await;
        assert_eq!(d.page("page1").unwrap().path, "Library/sub/renamed.md");
    }
    assert_eq!(public_of(&be)["page1"], entry);
}

/// The worker's move of a folder carries the page of every document in it.
#[tokio::test]
async fn a_page_follows_its_document_in_a_folder_the_worker_moved() {
    let be = fake_worker();
    let mut a = device("Alice", &be);
    let mut b = device("Bob", &be);
    a.write("Projects/Roadmap/a.md", "# a\n");
    a.write("Projects/Roadmap/b.md", "# b\n");
    a.write("Other.md", "# other\n");
    a.engine.probe_worker().await;
    a.publish("Projects/Roadmap/a.md", Some("roadmap")).unwrap();
    a.cycle().await;
    b.cycle().await;

    let gets = be.lock().unwrap().blob_gets;
    worker_writes(&be, |tx| tx.move_folder("Projects/Roadmap", "Projects/Plans"));
    let entry = public_of(&be)["roadmap"].clone();
    assert_eq!(page_path(&be, "roadmap"), "Projects/Plans/a.md");

    for d in [&mut a, &mut b] {
        applies_quietly(d, &be).await;
        assert_eq!(d.page("roadmap").unwrap().path, "Library/Projects/Plans/a.md");
        assert_eq!(d.files(), vec!["Other.md", "Projects/Plans/a.md", "Projects/Plans/b.md"]);
    }
    assert_eq!(be.lock().unwrap().blob_gets, gets);
    assert_eq!(public_of(&be)["roadmap"], entry);
}

/// What an agent publishes is a page like any other, under the agent's name
/// in the Published list. It lives as long as its document: the worker's
/// removal takes it in the same write, and a document written at that path
/// again is a new one, with no page.
#[tokio::test]
async fn a_page_the_agent_published_is_named_after_it_and_goes_with_its_document() {
    let be = fake_worker();
    be.lock().unwrap().agents.insert(AGENT.into(), "Grok bot".into());
    let mut a = device("Alice", &be);
    a.write("doc.md", "# doc\n");
    a.cycle().await;
    let fid = fid_at(&be, "doc.md");

    worker_writes(&be, |tx| tx.publish("launch", &fid));
    applies_quietly(&mut a, &be).await;
    let page = a.page("launch").unwrap();
    assert_eq!((page.path.as_str(), page.by.as_str()), ("Library/doc.md", "Grok bot"));

    worker_writes(&be, |tx| tx.remove(&fid));
    assert!(public_of(&be).is_empty());
    applies_quietly(&mut a, &be).await;
    assert!(a.read("doc.md").is_none());
    assert!(a.page("launch").is_none());

    worker_writes(&be, |tx| tx.create("doc.md", "# reborn\n"));
    applies_quietly(&mut a, &be).await;
    assert_eq!(a.read("doc.md").as_deref(), Some("# reborn\n"));
    assert!(a.page("launch").is_none());
}

/// An html-only document that gains its markdown: the page becomes the
/// markdown's in the write that creates it, and a Mac takes that as read.
#[tokio::test]
async fn a_page_moves_to_the_markdown_an_html_only_document_gains() {
    let be = fake_worker();
    let mut a = device("Alice", &be);
    a.write("deck.html", "<h1>Deck</h1>\n");
    a.engine.probe_worker().await;
    a.publish("deck.html", Some("deck")).unwrap();
    a.cycle().await;
    let html = fid_at(&be, "deck.html");
    assert_eq!(public_of(&be)["deck"].file, html);

    let md = worker_writes(&be, |tx| {
        let md = tx.create("deck.md", "# Deck\n");
        tx.repoint_pages(&html, &md);
        md
    });
    applies_quietly(&mut a, &be).await;
    assert_eq!(a.files(), vec!["deck.html", "deck.md"]);
    assert_eq!(a.page("deck").unwrap().path, "Library/deck.md");
    assert_eq!(public_of(&be)["deck"].file, md);
}

/* ----- the race for the list ----- */

/// The worker's write lands between a Mac's read and its change, on other
/// files: nothing the Mac read moved, so its change stands with the
/// worker's, and the Mac reads the worker's next — the race two Macs run,
/// with the same ending.
#[tokio::test]
async fn a_worker_write_that_wins_the_race_is_kept_and_so_is_the_macs() {
    let be = fake_worker();
    let mut a = device("Alice", &be);
    a.write("mine.md", "alice v1\n");
    a.write("theirs.md", "v1\n");
    a.cycle().await;
    let mine = fid_at(&be, "mine.md");
    let theirs = fid_at(&be, "theirs.md");
    let seq = be.lock().unwrap().seq;

    let (created, raced) = worker_would_write(&be, |tx| {
        tx.write(&theirs, "theirs.md", "v2, by the agent\n");
        tx.create("new.md", "also the agent's\n")
    });
    let calls = {
        let mut b = be.lock().unwrap();
        b.racer = raced;
        b.list_writes
    };
    a.write("mine.md", "alice v2 — longer\n");
    a.cycle().await;

    assert_eq!(be.lock().unwrap().list_writes, calls + 1, "no row it was made over moved");
    assert_eq!(be.lock().unwrap().seq, seq + 2, "the worker's write, then Alice's beside it");
    assert_eq!(a.engine.library().state.seq, Some(seq), "a number with a change between unread");
    a.cycle().await;
    assert_eq!(a.engine.library().state.seq, Some(seq + 2));
    let m = manifest_of(&be);
    assert_eq!((m.files[&theirs].rev, m.files[&theirs].by.as_str()), (2, AGENT));
    assert_eq!((m.files[&created].rev, m.files[&created].by.as_str()), (1, AGENT));
    assert_eq!((m.files[&mine].rev, m.files[&mine].by.as_str()), (2, ADA));
    assert_eq!(a.read("theirs.md").as_deref(), Some("v2, by the agent\n"));
    assert_eq!(a.read("new.md").as_deref(), Some("also the agent's\n"));
    assert_eq!(a.read("mine.md").as_deref(), Some("alice v2 — longer\n"));
}

/// The same race on one document: what the Mac was about to push and what
/// the worker landed first meet on the retry, and merge.
#[tokio::test]
async fn a_worker_write_that_wins_the_race_on_the_same_document_is_merged_on_the_retry() {
    let be = fake_worker();
    let mut a = device("Alice", &be);
    let mut b = device("Bob", &be);
    a.write("doc.md", "line one\nline two\nline three\n");
    a.cycle().await;
    b.cycle().await;
    let fid = fid_at(&be, "doc.md");

    let (_, raced) =
        worker_would_write(&be, |tx| tx.write(&fid, "doc.md", "line one — AGENT\nline two\nline three\n"));
    be.lock().unwrap().racer = raced;
    a.write("doc.md", "line one\nline two\nline three — ALICE\n");
    a.cycle().await;

    let merged = "line one — AGENT\nline two\nline three — ALICE\n";
    assert_eq!(a.read("doc.md").as_deref(), Some(merged));
    assert_eq!(a.files().len(), 1, "no conflict copy");
    let f = manifest_of(&be).files[&fid].clone();
    assert_eq!((f.rev, f.by.as_str()), (3, ADA));
    assert_eq!(f.hash, hash16(merged.as_bytes()));
    b.cycle().await;
    assert_eq!(b.read("doc.md").as_deref(), Some(merged));
}

/* ---------- Sections: My files, and what is shared ---------- */

/// Somebody invited to the workspace, on a Mac named after them.
async fn person(be: &SharedWorker, name: &str) -> Device {
    person_on(be, name, name).await
}

/// A Mac of theirs called `mac` — a second one reaches the same person,
/// because a person is their address.
async fn person_on(be: &SharedWorker, name: &str, mac: &str) -> Device {
    let owner = FakeRemote::new(be, "d-owner");
    let email = format!("{}@example.com", name.to_lowercase());
    let token = invite_and_redeem(be, &owner, &email, name, &format!("d-{}", mac.to_lowercase())).await;
    let mut d = device_as(mac, be, tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap(), &token);
    d.engine.probe_worker().await;
    d
}

fn member_of(d: &Device) -> String {
    d.engine.me_for_test().expect("a person").to_string()
}

fn private_of(d: &Device) -> String {
    format!("p-{}", &member_of(d)[2..])
}

fn manifest_in(be: &SharedWorker, space: &str) -> Manifest {
    be.lock().unwrap().spaces[space].section.manifest.clone()
}

fn paths(m: &Manifest) -> Vec<String> {
    let mut paths: Vec<String> = m.files.values().map(|f| f.path.clone()).collect();
    paths.sort();
    paths
}

/// A folder of `d`'s My files, shared with nobody yet: `My files/<name>`
/// for them, `Shared with me/<name>` for anybody it is then shared with.
async fn shared_folder(d: &mut Device, name: &str) -> String {
    std::fs::create_dir_all(d.abs(&format!("My files/{name}"))).unwrap();
    share(d, &format!("My files/{name}"), &[]).await.id
}

/// Share the space with one more person, behind every device's back.
fn add_to(be: &SharedWorker, space: &str, d: &Device) {
    be.lock().unwrap().spaces.get_mut(space).unwrap().members.insert(member_of(d));
}

/// Share what is at `rel` (as `Device::ws` names it) with these people.
async fn share(d: &mut Device, rel: &str, with: &[&Device]) -> SpaceStatus {
    let members: Vec<String> = with.iter().map(|m| member_of(m)).collect();
    let path = d.abs(rel);
    d.engine.share(&path, &members).await.unwrap_or_else(|e| panic!("sharing {rel}: {e}"))
}

fn space_of(d: &Device, id: &str) -> SpaceStatus {
    d.status().spaces.into_iter().find(|s| s.id == id).unwrap_or_else(|| panic!("no space {id} in the status"))
}

fn mounts_in(be: &SharedWorker, space: &str) -> BTreeMap<String, Mount> {
    manifest_in(be, space).mounts
}

/// Everyone has a My files: a folder at the top of the workspace that syncs
/// between that person's own Macs and reaches nobody else's. Nothing under
/// it is ever in Library's manifest.
#[tokio::test]
async fn everyone_has_a_my_files_that_only_their_own_macs_receive() {
    let be = fake_worker();
    let mut alice = person(&be, "Alice").await;
    let mut bob = person(&be, "Bob").await;
    alice.sync().await;
    assert!(alice.abs("My files").is_dir(), "the first poll makes it");

    alice.write("My files/diary.md", "dear diary\n");
    alice.write("shared.md", "for everyone\n");
    alice.cycle().await;
    let hers = private_of(&alice);
    assert_eq!(paths(&manifest_in(&be, &hers)), ["diary.md"], "its own manifest, its own paths");
    assert_eq!(paths(&manifest_of(&be)), ["shared.md"], "and nothing of it in Library's");
    assert!(manifest_of(&be).tombstones.is_empty());

    bob.sync().await;
    assert_eq!(bob.read("shared.md").as_deref(), Some("for everyone\n"));
    assert!(bob.abs("My files").is_dir(), "Bob has one of his own");
    assert_eq!(bob.read("My files/diary.md"), None, "and Alice's is not in it");
    assert!(!bob.abs("Shared with me").exists(), "nothing is shared with him: there is no such folder");

    let mut air = person_on(&be, "Alice", "Air").await;
    air.sync().await;
    assert_eq!(air.read("My files/diary.md").as_deref(), Some("dear diary\n"), "her other Mac is hers");

    let sections = alice.status().spaces;
    assert_eq!(sections.len(), 1);
    assert_eq!((sections[0].kind, sections[0].path.as_str(), sections[0].placed), (SpaceKind::Private, "My files", true));
    assert_eq!(alice.files(), ["shared.md"]);
    // A folder in Library may be called what a section is called: it is an ordinary folder.
    alice.write("My files in Library/x.md", "x\n");
    alice.write("Shared with me/loose.md", "in no section\n");
    alice.cycle().await;
    assert!(paths(&manifest_of(&be)).contains(&"My files in Library/x.md".to_string()));
    assert_eq!(manifest_in(&be, &hers).files.len(), 1, "a file loose under Shared with me syncs nowhere");
}

/// Sharing a folder moves nothing: it stays where it is in its owner's My
/// files, on every Mac of theirs, and becomes a section of its own — its
/// files leave My files' manifest as moves, never as a mass deletion — which
/// the people it is shared with receive under Shared with me.
#[tokio::test]
async fn a_shared_folder_stays_where_it_is_and_reaches_the_people_it_is_shared_with() {
    let be = fake_worker();
    let mut alice = person(&be, "Alice").await;
    let mut air = person_on(&be, "Alice", "Air").await;
    let mut bob = person(&be, "Bob").await;
    let mut carol = person(&be, "Carol").await;
    alice.sync().await;
    for n in 1..=6 {
        alice.write(&format!("My files/Work/Finance/q{n}.md"), &format!("quarter {n}\n"));
    }
    alice.write("My files/Work/Finance/notes/plan.md", "the plan\n");
    alice.write("My files/Work/other.md", "not shared\n");
    alice.sync().await;
    air.sync().await;
    bob.sync().await;
    carol.sync().await;
    assert_eq!(air.read("My files/Work/Finance/notes/plan.md").as_deref(), Some("the plan\n"));

    let made = share(&mut alice, "My files/Work/Finance", &[&bob]).await;
    assert_eq!((made.kind, made.path.as_str(), made.name.as_str()), (SpaceKind::Folder, "My files/Work/Finance", "Finance"));
    assert_eq!((made.parent.as_deref(), made.placed), (Some(private_of(&alice).as_str()), true));
    assert_eq!((made.members.clone(), made.above.clone(), made.owner.clone()), (vec![member_of(&bob)], vec![member_of(&alice)], member_of(&alice)));
    alice.cycle().await;
    let finance = made.id.clone();
    assert_eq!(alice.read("My files/Work/Finance/q1.md").as_deref(), Some("quarter 1\n"), "nothing moved on her disk");
    assert_eq!(manifest_in(&be, &finance).files.len(), 7, "the share's own manifest holds them now");
    assert!(paths(&manifest_in(&be, &finance)).contains(&"notes/plan.md".to_string()), "its paths are its folder's own");
    let hers = manifest_in(&be, &private_of(&alice));
    assert_eq!(paths(&hers), ["Work/other.md"]);
    assert_eq!(hers.tombstones.len(), 7);
    assert!(hers.tombstones.values().all(|t| t.to.as_deref() == Some(finance.as_str())), "each says where it went rather than that it was deleted");
    let mount = &hers.mounts[&finance];
    assert_eq!((mount.dir.as_str(), mount.was.as_deref()), ("Work", Some("Work/Finance")), "My files says where it sits");
    assert_eq!(alice.phase(), Phase::Idle, "seven of eight files gone is a move here, not a deletion to confirm");
    assert!(alice.events.of(EV_PENDING_DELETES).is_empty());

    // Her other Mac: the folder is where it was, and nothing is downloaded again.
    let gets = be.lock().unwrap().blob_gets;
    air.sync().await;
    air.sync().await;
    assert_eq!(air.read("My files/Work/Finance/notes/plan.md").as_deref(), Some("the plan\n"));
    assert_eq!(be.lock().unwrap().blob_gets, gets, "a share fetches no bytes on a Mac that had the folder");
    assert_eq!(space_of(&air, &finance).path, "My files/Work/Finance");
    assert!(!air.abs("Shared with me").exists());
    air.write("My files/Work/Finance/q7.md", "quarter 7\n");
    air.cycle().await;
    assert!(paths(&manifest_in(&be, &finance)).contains(&"q7.md".to_string()), "what she adds to the folder there is the share's");

    // Bob: under Shared with me, by its own name — and told nothing of where it sits.
    bob.sync().await;
    assert_eq!(bob.read("Shared with me/Finance/notes/plan.md").as_deref(), Some("the plan\n"));
    // Its history from before it was shared is in her My files, which only her Macs read on into.
    let came_from = |d: &Device| d.engine.sections_for_test().into_iter().find(|s| s.id == finance).and_then(|s| s.from);
    assert_eq!(came_from(&alice), Some((private_of(&alice), "Work/Finance".to_string())));
    assert_eq!(came_from(&air), Some((private_of(&alice), "Work/Finance".to_string())));
    assert_eq!(came_from(&bob), None);
    let his = space_of(&bob, &finance);
    assert_eq!((his.path.as_str(), his.parent.clone(), his.placed), ("Shared with me/Finance", None, false));
    bob.write("Shared with me/Finance/q1.md", "quarter 1, by Bob\n");
    bob.cycle().await;
    alice.sync().await;
    assert_eq!(alice.read("My files/Work/Finance/q1.md").as_deref(), Some("quarter 1, by Bob\n"), "everyone on it edits it");
    // Carol: nothing.
    carol.sync().await;
    assert!(!carol.abs("Shared with me").exists());
    assert!(carol.status().spaces.iter().all(|s| s.kind == SpaceKind::Private));
    // Shared with her later, she gets it like anything new.
    alice.engine.change_share_member(&finance, &member_of(&carol), true).await.unwrap();
    carol.engine.poll_for_test().await;
    assert_eq!(carol.read("Shared with me/Finance/notes/plan.md").as_deref(), Some("the plan\n"));
}

/// A document is shared on its own: it is a section that holds that one
/// document — its markdown, its html, its comments — where it sits.
#[tokio::test]
async fn a_document_is_shared_on_its_own() {
    let be = fake_worker();
    let mut alice = person(&be, "Alice").await;
    let mut air = person_on(&be, "Alice", "Air").await;
    let mut bob = person(&be, "Bob").await;
    alice.sync().await;
    alice.write("My files/Work/Plan.md", "the plan\n");
    alice.write("My files/Work/Plan.meta.jsonl", "{\"doklin\":\"meta\",\"v\":1}\n");
    alice.write("My files/Work/Planning.md", "another note\n");
    alice.sync().await;
    air.sync().await;
    bob.sync().await;

    let made = share(&mut alice, "My files/Work/Plan.md", &[&bob]).await;
    assert_eq!((made.kind, made.path.as_str(), made.name.as_str()), (SpaceKind::Document, "My files/Work/Plan", "Plan"));
    alice.cycle().await;
    let plan = made.id.clone();
    assert_eq!(paths(&manifest_in(&be, &plan)), ["Plan.md", "Plan.meta.jsonl"], "its section holds it, at its top, and nothing else");
    assert_eq!(paths(&manifest_in(&be, &private_of(&alice))), ["Work/Planning.md"], "the note beside it is My files' still");
    let mount = &mounts_in(&be, &private_of(&alice))[&plan];
    assert_eq!((mount.dir.as_str(), mount.was.as_deref()), ("Work", Some("Work/Plan")));
    assert_eq!(alice.read("My files/Work/Plan.md").as_deref(), Some("the plan\n"), "and it is where it was");

    let gets = be.lock().unwrap().blob_gets;
    air.sync().await;
    air.sync().await;
    assert_eq!(be.lock().unwrap().blob_gets, gets, "her other Mac had it: nothing is fetched");
    assert_eq!(space_of(&air, &plan).path, "My files/Work/Plan");

    bob.sync().await;
    assert_eq!(bob.read("Shared with me/Plan.md").as_deref(), Some("the plan\n"));
    assert!(bob.abs("Shared with me/Plan.meta.jsonl").is_file(), "its comments came with it");
    assert_eq!(space_of(&bob, &plan).path, "Shared with me/Plan");
    // Edited by him, where he has it; an html version made later is part of it.
    bob.write("Shared with me/Plan.md", "the plan, by Bob\n");
    bob.write("Shared with me/Plan.html", "<p>the plan</p>\n");
    bob.cycle().await;
    assert_eq!(paths(&manifest_in(&be, &plan)), ["Plan.html", "Plan.md", "Plan.meta.jsonl"]);
    air.sync().await;
    assert_eq!(air.read("My files/Work/Plan.md").as_deref(), Some("the plan, by Bob\n"));
    assert_eq!(air.read("My files/Work/Plan.html").as_deref(), Some("<p>the plan</p>\n"));
    // A link to it leads each to where they have it, and says who can open it.
    let link = alice.engine.linked("My files/Work/Plan.md").unwrap();
    assert_eq!(link.space.as_deref(), Some(plan.as_str()));
    assert_eq!(link.who, "Only the people “Plan” is shared with can open it.");
    assert_eq!(bob.engine.follow(link.space.as_deref(), &link.file).as_deref(), Some("Shared with me/Plan.md"));
    // What is in no section, and Library's, is not shared separately.
    alice.write("note.md", "everyone's\n");
    alice.cycle().await;
    let refused = alice.engine.share(&alice.abs("note.md"), &[]).await.unwrap_err();
    assert!(refused.contains("Nothing in Library is shared separately"), "{refused}");
    assert!(alice.engine.share(&alice.abs("My files"), &[]).await.is_err(), "My files itself is nobody else's");
    // Shared again, it is the same share with one more person.
    let carol = person(&be, "Carol").await;
    let again = share(&mut alice, "My files/Work/Plan.md", &[&carol]).await;
    assert_eq!((again.id, again.members.len()), (plan, 2));
}

/// Whoever is on a shared document renames it, for everyone: the app says
/// what it renamed, so a rename and an edit together are still that
/// document. In Finder it is followed by its content; renamed and edited
/// there before Doklin looks, the shared document comes back and the
/// renamed file is a new note of that person's.
#[tokio::test]
async fn a_shared_document_renamed_is_the_same_share_under_its_new_name() {
    let be = fake_worker();
    let mut alice = person(&be, "Alice").await;
    let mut bob = person(&be, "Bob").await;
    alice.sync().await;
    alice.write("My files/Plan.md", "the plan\n");
    alice.write("My files/Plan.html", "<p>plan</p>\n");
    alice.sync().await;
    let plan = share(&mut alice, "My files/Plan.md", &[&bob]).await.id;
    alice.cycle().await;
    bob.sync().await;
    let fid = manifest_in(&be, &plan).files.iter().find(|(_, f)| f.path == "Plan.md").map(|(fid, _)| fid.clone()).unwrap();

    // Bob renames it in the app, and edits it before the pass.
    bob.move_in_app("Shared with me/Plan.md", "Shared with me/Budget.md");
    bob.move_in_app("Shared with me/Plan.html", "Shared with me/Budget.html");
    bob.write("Shared with me/Budget.md", "the budget\n");
    bob.cycle().await;
    let m = manifest_in(&be, &plan);
    assert_eq!(paths(&m), ["Budget.html", "Budget.md"]);
    assert_eq!(m.files[&fid].path, "Budget.md", "the same file: its id, its history, its links");
    assert!(m.tombstones.is_empty(), "nothing was deleted and made again");
    assert_eq!(space_of(&bob, &plan).path, "Shared with me/Budget");
    be.lock().unwrap().spaces.get_mut(&plan).unwrap().name = "Budget".into();
    alice.sync().await;
    assert_eq!(alice.read("My files/Budget.md").as_deref(), Some("the budget\n"), "renamed where she keeps it");
    assert_eq!(alice.read("My files/Plan.md"), None);
    let told: Vec<serde_json::Value> = alice.events.of(EV_SPACE_MOVED).iter().flat_map(|e| e["moves"].as_array().cloned().unwrap_or_default()).collect();
    assert!(told.contains(&serde_json::json!({ "from": "My files/Plan.md", "to": "My files/Budget.md", "dir": false })), "{told:?}");
    assert!(alice.abs("My files/Budget.html").is_file());
    assert_eq!(space_of(&alice, &plan).path, "My files/Budget");
    assert_eq!(paths(&manifest_in(&be, &private_of(&alice))), Vec::<String>::new(), "My files gained nothing by it");

    // In Finder, by its content.
    alice.rename("My files/Budget.md", "My files/Costs.md");
    alice.cycle().await;
    assert_eq!(paths(&manifest_in(&be, &plan)), ["Costs.html", "Costs.md"], "its html went with it");
    assert!(alice.abs("My files/Costs.html").is_file());
    bob.sync().await;
    assert_eq!(bob.read("Shared with me/Costs.md").as_deref(), Some("the budget\n"));

    // Renamed and edited in Finder before Doklin looks: not followed.
    alice.rename("My files/Costs.md", "My files/Mine now.md");
    alice.write("My files/Mine now.md", "something else\n");
    alice.cycle().await;
    alice.cycle().await;
    assert_eq!(alice.read("My files/Costs.md").as_deref(), Some("the budget\n"), "the shared document came back");
    assert_eq!(paths(&manifest_in(&be, &plan)), ["Costs.html", "Costs.md"], "nothing of it was deleted, and nobody unshared");
    assert_eq!(paths(&manifest_in(&be, &private_of(&alice))), ["Mine now.md"], "the renamed file is a note of her own");
}

/// Moving something shared inside the section it sits in changes nobody's
/// access: the section says where it sits now, the owner's other Macs move
/// it, and the people it is shared with see nothing.
#[tokio::test]
async fn a_share_moved_inside_my_files_is_still_that_share() {
    let be = fake_worker();
    let mut alice = person(&be, "Alice").await;
    let mut air = person_on(&be, "Alice", "Air").await;
    let mut bob = person(&be, "Bob").await;
    alice.sync().await;
    alice.write("My files/Finance/q1.md", "quarter 1\n");
    alice.write("My files/Plan.md", "the plan\n");
    alice.sync().await;
    let finance = share(&mut alice, "My files/Finance", &[&bob]).await.id;
    let plan = share(&mut alice, "My files/Plan.md", &[&bob]).await.id;
    alice.cycle().await;
    air.sync().await;
    air.sync().await;
    bob.sync().await;
    let hers = private_of(&alice);

    // The folder, in Finder; the document, in the app.
    alice.rename("My files/Finance", "My files/Archive/2026/Finance");
    alice.move_in_app("My files/Plan.md", "My files/Archive/Plan.md");
    alice.cycle().await;
    let mounts = mounts_in(&be, &hers);
    assert_eq!((mounts[&finance].dir.as_str(), mounts[&plan].dir.as_str()), ("Archive/2026", "Archive"));
    assert_eq!(mounts[&finance].was.as_deref(), Some("Finance"), "where it was when it was shared is kept");
    assert_eq!(space_of(&alice, &finance).path, "My files/Archive/2026/Finance");
    assert_eq!(space_of(&alice, &plan).path, "My files/Archive/Plan");
    assert_eq!(manifest_in(&be, &finance).files.len(), 1, "the share itself did not change");
    assert!(manifest_in(&be, &finance).tombstones.is_empty());

    air.sync().await;
    assert_eq!(air.read("My files/Archive/2026/Finance/q1.md").as_deref(), Some("quarter 1\n"), "her other Mac moves it");
    assert!(!air.abs("My files/Finance").exists());
    assert_eq!(air.read("My files/Archive/Plan.md").as_deref(), Some("the plan\n"));
    assert_eq!(air.read("My files/Plan.md"), None);
    bob.sync().await;
    assert_eq!(bob.read("Shared with me/Finance/q1.md").as_deref(), Some("quarter 1\n"), "where Bob has it, nothing moved");
    assert_eq!(bob.read("Shared with me/Plan.md").as_deref(), Some("the plan\n"));

    // A folder that holds something shared, renamed: the share sits where its folder now is.
    alice.rename("My files/Archive", "My files/Old");
    alice.cycle().await;
    let mounts = mounts_in(&be, &hers);
    assert_eq!((mounts[&finance].dir.as_str(), mounts[&plan].dir.as_str()), ("Old/2026", "Old"));
    // Renamed by hand, a shared folder is renamed for everyone.
    alice.rename("My files/Old/2026/Finance", "My files/Old/2026/Money");
    alice.cycle().await;
    assert_eq!(be.lock().unwrap().spaces[&finance].name, "Money");
    bob.sync().await;
    assert_eq!(bob.read("Shared with me/Money/q1.md").as_deref(), Some("quarter 1\n"));
    assert!(!bob.abs("Shared with me/Finance").exists());
}

/// A share's item gone from this Mac is never a deletion: it comes back
/// whole. Somebody it is shared with who drags it out of Shared with me
/// keeps what they dragged as a copy of their own, and the shared one comes
/// back where it sits.
#[tokio::test]
async fn a_share_taken_off_the_disk_by_hand_comes_back() {
    let be = fake_worker();
    let mut alice = person(&be, "Alice").await;
    let mut bob = person(&be, "Bob").await;
    alice.sync().await;
    alice.write("My files/Finance/q1.md", "quarter 1\n");
    alice.write("My files/Finance/q2.md", "quarter 2\n");
    alice.write("My files/Plan.md", "the plan\n");
    alice.sync().await;
    let finance = share(&mut alice, "My files/Finance", &[&bob]).await.id;
    let plan = share(&mut alice, "My files/Plan.md", &[&bob]).await.id;
    alice.cycle().await;
    bob.sync().await;

    std::fs::remove_dir_all(alice.abs("My files/Finance")).unwrap();
    alice.delete("My files/Plan.md");
    alice.sync().await;
    alice.cycle().await;
    assert_eq!(alice.read("My files/Finance/q2.md").as_deref(), Some("quarter 2\n"));
    assert_eq!(alice.read("My files/Plan.md").as_deref(), Some("the plan\n"));
    assert_eq!(manifest_in(&be, &finance).files.len(), 2, "nothing was deleted for anyone");
    assert!(manifest_in(&be, &finance).tombstones.is_empty());
    assert_eq!(manifest_in(&be, &plan).files.len(), 1);
    assert!(alice.events.of(EV_PENDING_DELETES).is_empty());
    // Inside a shared folder a file is deleted like any other: that is an edit of the folder.
    alice.delete("My files/Finance/q2.md");
    alice.cycle().await;
    assert_eq!(paths(&manifest_in(&be, &finance)), ["q1.md"]);

    // Bob drags both out of Shared with me, into his own files.
    bob.sync().await;
    bob.rename("Shared with me/Finance", "My files/Finance");
    bob.rename("Shared with me/Plan.md", "My files/Plan.md");
    bob.sync().await;
    bob.cycle().await;
    assert_eq!(bob.read("Shared with me/Finance/q1.md").as_deref(), Some("quarter 1\n"), "the shared folder is back where it sits");
    assert_eq!(bob.read("Shared with me/Plan.md").as_deref(), Some("the plan\n"));
    assert_eq!(space_of(&bob, &finance).path, "Shared with me/Finance");
    assert_eq!(bob.read("My files/Plan.md").as_deref(), Some("the plan\n"), "what he dragged is a note of his own");
    assert!(paths(&manifest_in(&be, &private_of(&bob))).contains(&"Plan.md".to_string()));
    assert_eq!(be.lock().unwrap().spaces[&plan].members.len(), 1, "and nobody's access changed");
}

/// Deleting something shared is its owner's to do: gone for everyone it is
/// shared with, kept thirty days, and restored whole — its files, its
/// people. Somebody it is shared with leaves it instead.
#[tokio::test]
async fn a_deleted_share_is_gone_for_everyone_and_restored_whole() {
    let be = fake_worker();
    let mut alice = person(&be, "Alice").await;
    let mut air = person_on(&be, "Alice", "Air").await;
    let mut bob = person(&be, "Bob").await;
    alice.sync().await;
    alice.write("My files/Work/Finance/q1.md", "quarter 1\n");
    alice.write("My files/Plan.md", "the plan\n");
    alice.sync().await;
    let finance = share(&mut alice, "My files/Work/Finance", &[&bob]).await.id;
    let plan = share(&mut alice, "My files/Plan.md", &[&bob]).await.id;
    alice.cycle().await;
    air.sync().await;
    air.sync().await;
    bob.sync().await;

    // Not Bob's to delete: he leaves it, and his copy goes with him.
    let refused = bob.engine.delete_share(&finance).await.unwrap_err();
    assert!(refused.contains("You can leave it instead"), "{refused}");
    bob.engine.change_share_member(&plan, &member_of(&bob), false).await.unwrap();
    assert_eq!(bob.read("Shared with me/Plan.md"), None);
    assert!(bob.status().spaces.iter().all(|s| s.id != plan));
    assert_eq!(alice.read("My files/Plan.md").as_deref(), Some("the plan\n"), "it is still hers, shared with nobody");
    alice.engine.poll_for_test().await;
    assert!(space_of(&alice, &plan).members.is_empty());

    alice.engine.delete_share(&finance).await.unwrap();
    assert!(!alice.abs("My files/Work/Finance").exists(), "gone from her Mac");
    let gone = space_of(&alice, &finance);
    assert!(gone.deleted_at.is_some() && gone.path.is_empty() && gone.placed, "and listed as something she can restore");
    assert_eq!(manifest_in(&be, &finance).files.len(), 1, "everything it stored is kept");
    bob.engine.poll_for_test().await;
    assert!(!bob.abs("Shared with me/Finance").exists(), "gone from his");
    assert!(bob.status().spaces.iter().all(|s| s.id != finance), "and he is told nothing more of it");
    air.engine.poll_for_test().await;
    assert!(!air.abs("My files/Work/Finance").exists(), "and from her other Mac");
    assert!(space_of(&air, &finance).deleted_at.is_some());
    assert!(bob.engine.restore_share(&finance).await.is_err(), "not his to restore");

    air.engine.restore_share(&finance).await.unwrap();
    air.cycle().await;
    assert_eq!(air.read("My files/Work/Finance/q1.md").as_deref(), Some("quarter 1\n"), "back where it sat");
    assert!(space_of(&air, &finance).deleted_at.is_none());
    bob.sync().await;
    assert_eq!(bob.read("Shared with me/Finance/q1.md").as_deref(), Some("quarter 1\n"), "with its people");
    alice.sync().await;
    assert_eq!(alice.read("My files/Work/Finance/q1.md").as_deref(), Some("quarter 1\n"));

    // Taken off it by its owner, his copy is deleted outright.
    alice.engine.change_share_member(&finance, &member_of(&bob), false).await.unwrap();
    bob.engine.poll_for_test().await;
    assert!(!bob.abs("Shared with me/Finance").exists());
    assert_eq!(bob.events.of(EV_SPACE_LEFT).len(), 3, "each time something left his Mac, he was told");
    assert!(bob.events.of(EV_SPACE_LEFT).iter().all(|e| e["library"].as_bool() == Some(false)), "and that it was something shared");
    // Its owner is not taken off: hers it is through the folder it sits in.
    let stays = alice.engine.change_share_member(&finance, &member_of(&alice), false).await.unwrap_err();
    assert!(stays.contains("nothing in a folder is kept from that folder's people"), "{stays}");
}

/// Two things of one name shared with one person: the second is told apart
/// by whose it is. The name on this Mac is not its name, so it is no rename.
#[tokio::test]
async fn two_shares_of_one_name_are_told_apart_by_their_owner() {
    let be = fake_worker();
    let mut alice = person(&be, "Alice").await;
    let mut dave = person(&be, "Dave").await;
    let mut bob = person(&be, "Bob").await;
    for d in [&mut alice, &mut dave] {
        d.sync().await;
        d.write("My files/Plan.md", &format!("{}'s plan\n", d.engine.device_name_for_test()));
        d.write("My files/Notes/n.md", &format!("{}'s notes\n", d.engine.device_name_for_test()));
        d.sync().await;
    }
    let (a_plan, a_notes) = (share(&mut alice, "My files/Plan.md", &[&bob]).await.id, share(&mut alice, "My files/Notes", &[&bob]).await.id);
    alice.cycle().await;
    bob.sync().await;
    let (d_plan, d_notes) = (share(&mut dave, "My files/Plan.md", &[&bob]).await.id, share(&mut dave, "My files/Notes", &[&bob]).await.id);
    dave.cycle().await;
    bob.sync().await;
    bob.sync().await;
    assert_eq!(bob.read("Shared with me/Plan.md").as_deref(), Some("Alice's plan\n"), "the first of a name has it plain");
    assert_eq!(bob.read("Shared with me/Plan (Dave).md").as_deref(), Some("Dave's plan\n"));
    assert_eq!(bob.read("Shared with me/Notes (Dave)/n.md").as_deref(), Some("Dave's notes\n"));
    assert_eq!(space_of(&bob, &d_plan).path, "Shared with me/Plan (Dave)");
    assert_eq!(space_of(&bob, &d_notes).path, "Shared with me/Notes (Dave)");
    assert_eq!((space_of(&bob, &a_plan).path, space_of(&bob, &a_notes).path), ("Shared with me/Plan".to_string(), "Shared with me/Notes".to_string()));

    // He edits Dave's: it is written under the name it is stored by, and stays called Plan.
    bob.write("Shared with me/Plan (Dave).md", "Dave's plan, by Bob\n");
    bob.cycle().await;
    bob.cycle().await;
    assert_eq!(paths(&manifest_in(&be, &d_plan)), ["Plan.md"]);
    assert_eq!(be.lock().unwrap().spaces[&d_notes].name, "Notes", "a name this Mac gave it is not a rename");
    dave.sync().await;
    assert_eq!(dave.read("My files/Plan.md").as_deref(), Some("Dave's plan, by Bob\n"));
}

/// A conflict copy of a shared document is no part of its section: it lands
/// beside the document for somebody who can open that folder, and in My
/// files for anybody else.
#[tokio::test]
async fn a_conflict_copy_of_a_shared_document_is_a_note_of_its_makers_own() {
    let be = fake_worker();
    let mut alice = person(&be, "Alice").await;
    let mut bob = person(&be, "Bob").await;
    alice.sync().await;
    alice.write("My files/Work/Plan.md", "one\ntwo\nthree\n");
    alice.sync().await;
    let plan = share(&mut alice, "My files/Work/Plan.md", &[&bob]).await.id;
    alice.cycle().await;
    bob.sync().await;

    // Both rewrite the same line: Bob's lands first, Alice's Mac keeps hers and sets his beside it.
    bob.write("Shared with me/Plan.md", "one — BOB\ntwo\nthree\n");
    bob.cycle().await;
    alice.write("My files/Work/Plan.md", "one — ALICE\ntwo\nthree\n");
    alice.cycle().await;
    let copies: Vec<String> = std::fs::read_dir(alice.abs("My files/Work")).unwrap().flatten().map(|e| e.file_name().to_string_lossy().to_string()).filter(|n| n.contains("conflict")).collect();
    assert_eq!(copies.len(), 1, "beside the document, in the folder it sits in");
    alice.cycle().await;
    assert_eq!(paths(&manifest_in(&be, &plan)), ["Plan.md"], "the share holds its document and nothing else");
    assert!(paths(&manifest_in(&be, &private_of(&alice))).iter().any(|p| p.starts_with("Work/Plan (conflict")), "the copy is My files' own");

    // The other way round: Bob's copy cannot go beside it, so it goes to his My files.
    alice.write("My files/Work/Plan.md", "one — ALICE AGAIN\ntwo\nthree\n");
    alice.cycle().await;
    bob.write("Shared with me/Plan.md", "one — BOB AGAIN\ntwo\nthree\n");
    bob.cycle().await;
    let conflict = bob.events.of(EV_CONFLICT);
    let said = conflict.last().expect("he was told");
    assert_eq!(said["path"].as_str(), Some("Shared with me/Plan.md"));
    assert!(said["conflictPath"].as_str().unwrap().starts_with("My files/Plan (conflict"), "{said}");
    assert!(bob.abs(said["conflictPath"].as_str().unwrap()).is_file());
    assert!(!std::fs::read_dir(bob.abs("Shared with me")).unwrap().flatten().any(|e| e.file_name().to_string_lossy().contains("conflict")));
}

/// Moved into Library by its owner, something shared is everyone's and the
/// share ends. Moved into another folder that is shared, it is still its own
/// share and sits there: that folder's people open it too.
#[tokio::test]
async fn a_share_moved_to_another_section_ends_or_sits_there() {
    let be = fake_worker();
    let mut alice = person(&be, "Alice").await;
    let mut bob = person(&be, "Bob").await;
    let mut carol = person(&be, "Carol").await;
    alice.sync().await;
    alice.write("My files/Plan.md", "the plan\n");
    alice.write("My files/Team/t.md", "team\n");
    alice.write("My files/Drafts/d.md", "draft\n");
    alice.sync().await;
    let plan = share(&mut alice, "My files/Plan.md", &[&bob]).await.id;
    let team = share(&mut alice, "My files/Team", &[&carol]).await.id;
    let drafts = share(&mut alice, "My files/Drafts", &[&bob]).await.id;
    alice.cycle().await;
    bob.sync().await;
    carol.sync().await;
    let fid = manifest_in(&be, &plan).files.keys().next().cloned().unwrap();

    // Into the Team folder: Carol opens it now, through the folder; Bob still does, by name.
    alice.move_in_app("My files/Plan.md", "My files/Team/Plan.md");
    alice.cycle().await;
    assert_eq!(be.lock().unwrap().spaces[&plan].parent.as_deref(), Some(team.as_str()));
    assert_eq!(mounts_in(&be, &team)[&plan].dir, "");
    assert!(!mounts_in(&be, &private_of(&alice)).contains_key(&plan));
    assert_eq!(paths(&manifest_in(&be, &team)), ["t.md"], "it is its own share still: not a file of the folder");
    carol.sync().await;
    carol.sync().await;
    assert_eq!(carol.read("Shared with me/Team/Plan.md").as_deref(), Some("the plan\n"));
    assert_eq!(space_of(&carol, &plan).path, "Shared with me/Team/Plan");
    assert_eq!(space_of(&carol, &plan).above.len(), 2, "she opens it through the folder it sits in");
    bob.sync().await;
    assert_eq!(bob.read("Shared with me/Plan.md").as_deref(), Some("the plan\n"));

    // Into Library: everyone's, and no share.
    alice.move_in_app("My files/Team/Plan.md", "Plan.md");
    alice.cycle().await;
    alice.cycle().await;
    assert_eq!(manifest_of(&be).files[&fid].path, "Plan.md", "Library's now, under the id it always had");
    assert!(!be.lock().unwrap().spaces.contains_key(&plan), "the share is gone: it held nothing");
    assert!(alice.status().spaces.iter().all(|s| s.id != plan));
    assert_eq!(alice.read("Plan.md").as_deref(), Some("the plan\n"));
    bob.sync().await;
    bob.sync().await;
    assert_eq!(bob.read("Plan.md").as_deref(), Some("the plan\n"), "Bob has it in Library like everyone");
    assert_eq!(bob.read("Shared with me/Plan.md"), None);

    // A whole shared folder into Library the same way.
    alice.move_in_app("My files/Drafts", "Drafts");
    alice.cycle().await;
    alice.cycle().await;
    assert!(paths(&manifest_of(&be)).contains(&"Drafts/d.md".to_string()));
    assert!(!be.lock().unwrap().spaces.contains_key(&drafts));
    assert!(space::read_space_marker(&alice.abs("Drafts")).is_none(), "an ordinary folder of Library's");
}

/// A folder's board is a file of the folder: it goes where the folder goes.
/// Renamed in Library, moved into My files, shared — a shared folder's top
/// is the folder, so its board is the share's — and moved back into
/// Library, it is the folder's board each time, under the id it always had,
/// and synced for whoever has the folder.
#[tokio::test]
async fn a_folders_board_goes_where_its_folder_goes() {
    let be = fake_worker();
    let mut alice = person(&be, "Alice").await;
    let mut bob = person(&be, "Bob").await;
    alice.sync().await;
    let status = board("Status", &[("a.md", "a0")]);
    alice.write("Work/a.md", "a\n");
    alice.write("Work/boards.json", &status);
    alice.sync().await;
    bob.sync().await;
    let fid = fid_at(&be, "Work/boards.json");

    // Renamed in Library.
    alice.rename("Work", "Team");
    alice.sync().await;
    assert_eq!(paths(&manifest_of(&be)), ["Team/a.md", "Team/boards.json"]);
    assert_eq!(fid_at(&be, "Team/boards.json"), fid);
    bob.sync().await;
    assert_eq!(bob.read("Team/boards.json").as_deref(), Some(status.as_str()));
    assert_eq!(bob.read("Work/boards.json"), None);

    // Into My files: hers alone now.
    alice.rename("Team", "My files/Team");
    alice.sync().await;
    let hers = manifest_in(&be, &private_of(&alice));
    assert_eq!(paths(&hers), ["Team/a.md", "Team/boards.json"]);
    assert!(hers.files.contains_key(&fid), "under the id it had");
    assert_eq!(manifest_of(&be).tombstones[&fid].to.as_deref(), Some(private_of(&alice).as_str()));
    bob.sync().await;
    bob.sync().await;
    assert_eq!(bob.read("Team/boards.json"), None, "it left Bob's Library");

    // Shared with Bob: the board is at the share's top, with the folder's notes.
    let team = share(&mut alice, "My files/Team", &[&bob]).await.id;
    alice.cycle().await;
    assert_eq!(paths(&manifest_in(&be, &team)), ["a.md", "boards.json"]);
    assert!(paths(&manifest_in(&be, &private_of(&alice))).is_empty());
    bob.sync().await;
    assert_eq!(bob.read("Shared with me/Team/boards.json").as_deref(), Some(status.as_str()));
    let moved = board("Status", &[("a.md", "a0V")]);
    bob.write("Shared with me/Team/boards.json", &moved);
    bob.cycle().await;
    alice.sync().await;
    assert_eq!(alice.read("My files/Team/boards.json").as_deref(), Some(moved.as_str()), "it syncs there");

    // Back into Library: the share ends, and the board is everyone's again.
    alice.move_in_app("My files/Team", "Team");
    alice.cycle().await;
    alice.cycle().await;
    assert_eq!(paths(&manifest_of(&be)), ["Team/a.md", "Team/boards.json"]);
    assert_eq!(fid_at(&be, "Team/boards.json"), fid);
    bob.sync().await;
    bob.sync().await;
    assert_eq!(bob.read("Team/boards.json").as_deref(), Some(moved.as_str()));
}

/// A document called `boards` is shared with its own files — its markdown,
/// its html, its comments — and never with the board of the folder it is
/// in. The board is shared with its folder, or not at all.
#[tokio::test]
async fn a_document_called_boards_is_shared_without_its_folders_board() {
    let be = fake_worker();
    let mut alice = person(&be, "Alice").await;
    let mut bob = person(&be, "Bob").await;
    alice.sync().await;
    let status = board("Status", &[("a.md", "a0"), ("boards.md", "a1")]);
    alice.write("My files/Work/a.md", "a\n");
    alice.write("My files/Work/boards.md", "a note called boards\n");
    alice.write("My files/Work/boards.meta.jsonl", "{\"doklin\":\"meta\",\"v\":1}\n");
    alice.write("My files/Work/boards.json", &status);
    alice.sync().await;

    let made = share(&mut alice, "My files/Work/boards.md", &[&bob]).await;
    assert_eq!(made.name, "boards");
    alice.cycle().await;
    assert_eq!(paths(&manifest_in(&be, &made.id)), ["boards.md", "boards.meta.jsonl"]);
    assert_eq!(paths(&manifest_in(&be, &private_of(&alice))), ["Work/a.md", "Work/boards.json"], "the board stays its folder's");
    bob.sync().await;
    assert_eq!(bob.read("Shared with me/boards.md").as_deref(), Some("a note called boards\n"));
    assert!(!bob.abs("Shared with me/boards.json").exists());

    // Edited where each has it, the board stays where it is.
    alice.write("My files/Work/boards.json", &board("Status", &[("a.md", "a0V"), ("boards.md", "a1")]));
    alice.cycle().await;
    bob.sync().await;
    assert!(!bob.abs("Shared with me/boards.json").exists());
    assert_eq!(paths(&manifest_in(&be, &made.id)), ["boards.md", "boards.meta.jsonl"]);

    // By itself a board is no document: it is not shared, published or linked to.
    let refused = alice.engine.share(&alice.abs("My files/Work/boards.json"), &[]).await.unwrap_err();
    assert_eq!(refused, "Only a folder, or a markdown or html document, can be shared.");
    let refused = alice.publish("My files/Work/boards.json", None).unwrap_err();
    assert_eq!(refused, "Only markdown and html documents can be published.");
}

/// On the Mac of somebody who can open the folder a file moves to, their
/// copy moves with it: nothing is downloaded again, and an edit they had
/// not synced yet carries on in the moved file.
#[tokio::test]
async fn a_file_moved_into_a_shared_folder_stays_in_place_for_the_people_it_is_shared_with() {
    let be = fake_worker();
    let mut alice = person(&be, "Alice").await;
    let mut bob = person(&be, "Bob").await;
    alice.write("Docs/budget.md", "line one\nline two\n");
    alice.write("Docs/untouched.md", "as it was\n");
    alice.sync().await;
    let finance = shared_folder(&mut alice, "Finance").await;
    add_to(&be, &finance, &bob);
    alice.sync().await;
    bob.sync().await;
    bob.sync().await;
    assert!(bob.abs("Shared with me/Finance").is_dir());
    assert_eq!(bob.read("Docs/budget.md").as_deref(), Some("line one\nline two\n"));

    // Bob types something he has not synced; Alice moves both files.
    bob.write("Docs/budget.md", "line one\nline two\nBob's line\n");
    for name in ["budget.md", "untouched.md"] {
        alice.rename(&format!("Docs/{name}"), &format!("My files/Finance/{name}"));
    }
    alice.cycle().await;
    assert_eq!(paths(&manifest_in(&be, &finance)), ["budget.md", "untouched.md"]);
    assert!(
        manifest_in(&be, &finance).files.values().all(|f| f.rev == 2),
        "each goes on from the revision it had: a version is named by it"
    );

    let fetched = be.lock().unwrap().blob_gets;
    bob.engine.poll_for_test().await;
    assert_eq!(be.lock().unwrap().blob_gets, fetched, "his copies moved; nothing was downloaded");
    assert!(!bob.abs("Docs").exists(), "and left no empty folder behind");
    assert_eq!(bob.read("Shared with me/Finance/untouched.md").as_deref(), Some("as it was\n"));
    assert_eq!(bob.read("Shared with me/Finance/budget.md").as_deref(), Some("line one\nline two\nBob's line\n"));

    // His edit went up as the next revision of the moved file — in the folder, and nowhere else.
    let there = manifest_in(&be, &finance);
    let budget = there.files.values().find(|f| f.path == "budget.md").unwrap();
    assert_eq!((budget.rev, budget.by.as_str()), (3, member_of(&bob).as_str()));
    assert!(paths(&manifest_of(&be)).is_empty(), "Library got nothing back");
    alice.engine.poll_for_test().await;
    assert_eq!(alice.read("My files/Finance/budget.md").as_deref(), Some("line one\nline two\nBob's line\n"));
}

/// An agent's move between sections is the worker's doing, not a Mac's, and
/// reads the same on every Mac: the file where it went, under the id it had,
/// written first, and a tombstone where it was that says where
/// (`moveAcross`, cloud-worker/src/changes.ts). On a Mac of somebody who
/// opens both sections its copy moves and nothing is downloaded; on one of
/// somebody who opens only the old one, its copy is deleted outright.
#[tokio::test]
async fn a_document_an_agent_moves_to_another_section_moves_on_a_mac_in_both_and_leaves_the_others() {
    let be = fake_worker();
    let mut alice = person(&be, "Alice").await;
    let mut bob = person(&be, "Bob").await;
    alice.write("Docs/budget.md", "the numbers\n");
    alice.sync().await;
    let finance = shared_folder(&mut alice, "Finance").await;
    alice.sync().await;
    bob.sync().await;
    assert_eq!(bob.read("Docs/budget.md").as_deref(), Some("the numbers\n"));

    // Alice's agent: `doklin mv Library/Docs/budget "My files/Finance/"`.
    let was = fid_at(&be, "Docs/budget.md");
    worker_writes_in(&be, &finance, |tx| tx.write(&was, "budget.md", "the numbers\n"));
    worker_writes(&be, |tx| tx.moved_to(&was, &finance));
    assert_eq!(manifest_of(&be).tombstones[&was].to.as_deref(), Some(finance.as_str()));

    let fetched = be.lock().unwrap().blob_gets;
    alice.engine.poll_for_test().await;
    assert_eq!(alice.read("My files/Finance/budget.md").as_deref(), Some("the numbers\n"));
    assert!(!alice.abs("Docs").exists(), "her copy moved, and left no empty folder behind");
    assert_eq!(
        *alice.told_moved.lock().unwrap(),
        [("Library/Docs/budget.md".to_string(), None)],
        "Library's history heard it went to another section: it was not deleted from Library"
    );
    assert_eq!(be.lock().unwrap().blob_gets, fetched, "nothing was downloaded to do it");
    let there = manifest_in(&be, &finance);
    let budget = &there.files[&was];
    assert_eq!((budget.rev, budget.by.as_str()), (1, AGENT), "and her Mac wrote nothing back");
    assert_eq!(alice.engine.follow(None, &was).as_deref(), Some("My files/Finance/budget.md"), "a link from before it moved");

    // Finance is not shared with Bob: the file was taken out of his reach.
    // His Mac has not heard of where it went, so it asks before it deletes.
    bob.engine.poll_for_test().await;
    assert!(bob.abs("Docs/budget.md").exists(), "kept until a poll says the section is not his");
    bob.engine.poll_for_test().await;
    assert!(!bob.abs("Docs/budget.md").exists(), "gone from his Mac");
    assert_eq!(
        *bob.told_moved.lock().unwrap(),
        [("Library/Docs/budget.md".to_string(), None)],
        "taken out of his reach, so his history does not offer it back either"
    );
    assert!(!bob.abs("Shared with me").exists());
    assert!(paths(&manifest_of(&be)).is_empty(), "and neither Mac put it back");
}

/// A shared folder copied outside the app carries what says it is shared
/// with it. The copy is an ordinary folder — its files are its section's
/// like any other — and the share is the folder it always was.
#[tokio::test]
async fn a_copy_of_a_shared_folder_made_by_hand_is_an_ordinary_folder() {
    let be = fake_worker();
    let mut alice = person(&be, "Alice").await;
    let bob = person(&be, "Bob").await;
    alice.sync().await;
    alice.write("My files/Finance/q1.md", "quarter 1\n");
    alice.sync().await;
    let finance = share(&mut alice, "My files/Finance", &[&bob]).await.id;
    alice.cycle().await;

    // Finder's Duplicate: everything in it, the hidden marker included.
    let (from, to) = (alice.abs("My files/Finance"), alice.abs("My files/A copy"));
    std::fs::create_dir_all(to.join(".doklin")).unwrap();
    std::fs::copy(from.join("q1.md"), to.join("q1.md")).unwrap();
    std::fs::copy(from.join(".doklin/space.json"), to.join(".doklin/space.json")).unwrap();
    alice.sync().await;
    alice.sync().await;
    assert_eq!(space_of(&alice, &finance).path, "My files/Finance");
    assert_eq!(paths(&manifest_in(&be, &finance)), ["q1.md"]);
    assert_eq!(paths(&manifest_in(&be, &private_of(&alice))), ["A copy/q1.md"], "the copy's files are My files' own");

    // Whenever the folders are looked over again, the copy stops saying it is the share.
    let held: Vec<String> = space::held(alice.root.path(), "w-test").into_iter().map(|h| h.rel).collect();
    assert_eq!(held, ["My files", "My files/Finance"]);
    assert!(space::read_space_marker(&to).is_none());
    assert_eq!(space::read_space_marker(&from).map(|m| m.space), Some(finance));
}

/// What the app does to something shared, it says. A shared folder it moved
/// inside My files sits where it was put, and so does one inside a folder it
/// moved. One file of a shared document it deleted is deleted for everyone;
/// the same file deleted by hand comes back.
#[tokio::test]
async fn what_the_app_does_to_a_share_it_says() {
    let be = fake_worker();
    let mut alice = person(&be, "Alice").await;
    let mut bob = person(&be, "Bob").await;
    alice.sync().await;
    alice.write("My files/Finance/q1.md", "quarter 1\n");
    alice.write("My files/Plan.md", "the plan\n");
    alice.write("My files/Plan.html", "<p>plan</p>\n");
    alice.sync().await;
    let finance = share(&mut alice, "My files/Finance", &[&bob]).await.id;
    let plan = share(&mut alice, "My files/Plan.md", &[&bob]).await.id;
    alice.cycle().await;
    bob.sync().await;
    let hers = private_of(&alice);

    alice.move_in_app("My files/Finance", "My files/Archive/Finance");
    alice.cycle().await;
    assert_eq!(mounts_in(&be, &hers)[&finance].dir, "Archive", "My files says where it sits now");
    assert_eq!(space_of(&alice, &finance).path, "My files/Archive/Finance");
    assert_eq!(space::read_space_marker(&alice.abs("My files/Archive/Finance")).unwrap().dir, "Archive");
    alice.move_in_app("My files/Archive", "My files/Old");
    alice.cycle().await;
    assert_eq!(mounts_in(&be, &hers)[&finance].dir, "Old", "a folder that holds it, moved: it sits where that folder is");
    alice.write("My files/Old/Finance/q2.md", "quarter 2\n");
    alice.cycle().await;
    assert_eq!(paths(&manifest_in(&be, &finance)), ["q1.md", "q2.md"], "and it is the same share there");
    assert!(manifest_in(&be, &finance).tombstones.is_empty());
    assert!(paths(&manifest_in(&be, &hers)).is_empty(), "My files gained nothing by it");

    // One of the document's files, deleted in the app.
    alice.delete("My files/Plan.html");
    alice.touch("My files/Plan.html");
    alice.cycle().await;
    assert_eq!(paths(&manifest_in(&be, &plan)), ["Plan.md"], "deleted for everyone");
    bob.sync().await;
    assert_eq!(bob.read("Shared with me/Plan.html"), None);
    assert_eq!(bob.read("Shared with me/Plan.md").as_deref(), Some("the plan\n"));

    // The same, by hand: it comes back, and nobody else sees a thing.
    bob.write("Shared with me/Plan.html", "<p>again</p>\n");
    bob.cycle().await;
    alice.sync().await;
    assert_eq!(alice.read("My files/Plan.html").as_deref(), Some("<p>again</p>\n"));
    alice.delete("My files/Plan.html");
    alice.cycle().await;
    alice.cycle().await;
    assert_eq!(alice.read("My files/Plan.html").as_deref(), Some("<p>again</p>\n"), "it came back");
    assert_eq!(paths(&manifest_in(&be, &plan)), ["Plan.html", "Plan.md"]);
    assert!(alice.events.of(EV_CONFLICT).is_empty(), "and what was still there is not a conflict");
}

/// Something shared that the app moved to another section while the domain
/// could not be asked sits where it sat: it goes back there, and nobody's
/// access changed.
#[tokio::test]
async fn a_share_moved_to_another_section_offline_goes_back() {
    let be = fake_worker();
    let mut alice = person(&be, "Alice").await;
    let mut carol = person(&be, "Carol").await;
    alice.sync().await;
    alice.write("My files/Plan.md", "the plan\n");
    alice.write("My files/Notes/n.md", "a note\n");
    alice.write("My files/Team/t.md", "team\n");
    alice.sync().await;
    let plan = share(&mut alice, "My files/Plan.md", &[]).await.id;
    let notes = share(&mut alice, "My files/Notes", &[]).await.id;
    let team = share(&mut alice, "My files/Team", &[&carol]).await.id;
    alice.cycle().await;
    carol.sync().await;

    be.lock().unwrap().offline = true;
    alice.move_in_app("My files/Plan.md", "My files/Team/Plan.md");
    alice.move_in_app("My files/Notes", "My files/Team/Notes");
    let _ = alice.engine.cycle().await;
    assert_eq!(alice.read("My files/Plan.md").as_deref(), Some("the plan\n"), "back where it sits");
    assert_eq!(alice.read("My files/Team/Plan.md"), None);
    assert_eq!(alice.read("My files/Notes/n.md").as_deref(), Some("a note\n"));
    assert!(!alice.abs("My files/Team/Notes").exists());
    let told: Vec<serde_json::Value> = alice.events.of(EV_SPACE_MOVED).iter().flat_map(|e| e["moves"].as_array().cloned().unwrap_or_default()).collect();
    assert_eq!(
        told,
        [
            serde_json::json!({ "from": "My files/Team/Plan.md", "to": "My files/Plan.md", "dir": false }),
            serde_json::json!({ "from": "My files/Team/Notes", "to": "My files/Notes", "dir": true }),
        ],
        "and the app is told, so what it has open goes back with them"
    );

    be.lock().unwrap().offline = false;
    alice.sync().await;
    alice.sync().await;
    {
        let b = be.lock().unwrap();
        let hers = private_of(&alice);
        assert_eq!(b.spaces[&plan].parent.as_deref(), Some(hers.as_str()));
        assert_eq!(b.spaces[&notes].parent.as_deref(), Some(hers.as_str()));
    }
    assert_eq!(paths(&manifest_in(&be, &team)), ["t.md"], "nothing of either landed in the folder");
    assert_eq!(manifest_in(&be, &plan).files.len(), 1);
    assert_eq!(manifest_in(&be, &notes).files.len(), 1);
    carol.sync().await;
    assert_eq!(carol.read("Shared with me/Team/Plan.md"), None, "and Carol opens neither");
}

/* ---------- Private libraries ---------- */

/// A file of the workspace by its path there. A private library's folder is
/// at the top, where `Device::ws` reads a first segment as one of Library's.
fn at(d: &Device, rel: &str) -> PathBuf {
    d.root.path().join(rel)
}

fn put(d: &Device, rel: &str, text: &str) {
    let abs = at(d, rel);
    std::fs::create_dir_all(abs.parent().unwrap()).unwrap();
    std::fs::write(abs, text).unwrap();
}

fn got(d: &Device, rel: &str) -> Option<String> {
    std::fs::read_to_string(at(d, rel)).ok()
}

/// The same device again, from the folder and the state it left, speaking
/// as the person it was (`restart` is the superadmin's first device).
fn restart_as(d: Device, be: &SharedWorker) -> Device {
    let me = member_of(&d);
    let name = d.engine.device_name_for_test().to_string();
    let token = be.lock().unwrap().tokens.iter().find(|(_, held)| held.member_id == me).map(|(token, _)| token.clone());
    let Device { root, _state, data, .. } = d;
    device_in(&name, be, root, _state, data, &token.expect("the token they redeemed"))
}

async fn library(d: &mut Device, name: &str, with: &[&Device]) -> SpaceStatus {
    let members: Vec<String> = with.iter().map(|m| member_of(m)).collect();
    d.engine.make_library(name, &members).await.unwrap_or_else(|e| panic!("making {name}: {e}"))
}

/// A private library is a section at the top of the workspace, beside
/// Library: a folder under its own name that syncs between its people's
/// devices and reaches nobody else's. Something in it is shared further as
/// something in My files is.
#[tokio::test]
async fn a_private_library_is_a_folder_at_the_top_that_only_its_people_receive() {
    let be = fake_worker();
    let mut alice = person(&be, "Alice").await;
    let mut bob = person(&be, "Bob").await;
    let mut carol = person(&be, "Carol").await;
    for d in [&mut alice, &mut bob, &mut carol] {
        d.sync().await;
    }

    let made = library(&mut alice, "Founders", &[&bob]).await;
    assert_eq!(
        (made.kind, made.path.as_str(), made.name.as_str(), made.parent.clone(), made.placed),
        (SpaceKind::Team, "Founders", "Founders", None, true),
        "its people place it: they rename, delete and restore it"
    );
    assert_eq!(made.members.len(), 2, "its maker is one of its people");
    let founders = made.id.clone();
    let marker = space::read_space_marker(&at(&alice, "Founders")).expect("its folder is here at once, and says what it is");
    assert!(marker.team && marker.space == founders && marker.dir.is_empty());

    put(&alice, "Founders/Deals/terms.md", "the terms\n");
    alice.cycle().await;
    assert_eq!(paths(&manifest_in(&be, &founders)), ["Deals/terms.md"], "its files are its own section's");
    assert!(paths(&manifest_of(&be)).is_empty(), "nothing of it is Library's");
    assert!(paths(&manifest_in(&be, &private_of(&alice))).is_empty(), "nor My files'");

    // Bob: at the top, under its name — and he is told he was added.
    bob.sync().await;
    assert_eq!(got(&bob, "Founders/Deals/terms.md").as_deref(), Some("the terms\n"));
    let his = space_of(&bob, &founders);
    assert_eq!((his.path.as_str(), his.parent.clone(), his.placed), ("Founders", None, true));
    let page = bob.notifications(None).await.unwrap();
    assert_eq!(page.items[0].text, "Alice added you to “Founders”");
    assert_eq!((page.items[0].path.as_deref(), page.items[0].dir, page.items[0].library), (Some("Founders"), true, true));
    put(&bob, "Founders/Deals/terms.md", "the terms, by Bob\n");
    bob.cycle().await;
    alice.sync().await;
    assert_eq!(got(&alice, "Founders/Deals/terms.md").as_deref(), Some("the terms, by Bob\n"), "everyone in it edits it");

    // Carol: nothing, and no word of it.
    carol.sync().await;
    assert!(!at(&carol, "Founders").exists());
    assert!(carol.status().spaces.iter().all(|s| s.kind == SpaceKind::Private));

    // A link to a note in it says who can open it, and leads each of them to it.
    let link = alice.engine.linked("Founders/Deals/terms.md").unwrap();
    assert_eq!(link.space.as_deref(), Some(founders.as_str()));
    assert_eq!(link.who, "Only the people in “Founders” can open it.");
    assert_eq!(bob.engine.follow(link.space.as_deref(), &link.file).as_deref(), Some("Founders/Deals/terms.md"));
    assert_eq!(carol.engine.follow(link.space.as_deref(), &link.file), None);

    // *Linked from* reads a library as it reads any section: a note in it
    // that links into Library is listed on its people's devices, by its
    // path under the library's folder. Carol's device holds no such note.
    put(&alice, "Library/handbook.md", "# Handbook\n");
    put(&alice, "Founders/notes.md", "See [the handbook](../Library/handbook.md).\n");
    alice.sync().await;
    bob.sync().await;
    carol.sync().await;
    let linked_from = |d: &Device| {
        let asked = d.engine.linkers_ask("Library/handbook.md").expect("a document of Library");
        crate::links::linkers(&crate::links::Cache::default(), &d.root.path().to_string_lossy(), &asked)
    };
    assert_eq!(linked_from(&alice), ["Founders/notes.md"]);
    assert_eq!(linked_from(&bob), ["Founders/notes.md"]);
    assert_eq!(linked_from(&carol), Vec::<String>::new(), "nobody outside a library is told what in it links where");

    // A folder in it is shared with somebody outside it, as one in My files
    // is: it stays where it is for the library's people.
    let deals = alice.engine.share(&at(&alice, "Founders/Deals"), &[member_of(&carol)]).await.unwrap();
    assert_eq!((deals.kind, deals.path.as_str(), deals.parent.as_deref()), (SpaceKind::Folder, "Founders/Deals", Some(founders.as_str())));
    alice.cycle().await;
    assert_eq!(mounts_in(&be, &founders)[&deals.id].dir, "", "the library says where it sits");
    assert_eq!(paths(&manifest_in(&be, &deals.id)), ["terms.md"]);
    bob.sync().await;
    bob.sync().await;
    assert_eq!(got(&bob, "Founders/Deals/terms.md").as_deref(), Some("the terms, by Bob\n"), "in place for him");
    assert_eq!(space_of(&bob, &deals.id).path, "Founders/Deals");
    carol.sync().await;
    assert_eq!(carol.read("Shared with me/Deals/terms.md").as_deref(), Some("the terms, by Bob\n"));
    assert!(!at(&carol, "Founders").exists(), "and the library is still not hers");
    // Share on the library's own folder is its people growing, as on
    // something shared already; nothing in Library is shared at all.
    let same = alice.engine.share(&at(&alice, "Founders"), &[member_of(&carol)]).await.unwrap();
    assert_eq!((same.id.as_str(), same.kind, same.members.len()), (founders.as_str(), SpaceKind::Team, 3));
    carol.sync().await;
    assert_eq!(got(&carol, "Founders/Deals/terms.md").as_deref(), Some("the terms, by Bob\n"), "in place for her too, now");
    assert!(!carol.abs("Shared with me/Deals").exists(), "where it was while she was outside the library");
}

/// A private library is called what its people call it: none of the names
/// Doklin has at the top of a workspace, and no folder a walk never enters.
/// Renamed by any of them, its folder follows on every device — and so it
/// does when the folder is renamed by hand.
#[tokio::test]
async fn a_private_library_is_named_by_its_people_and_its_folder_follows() {
    let be = fake_worker();
    let mut alice = person(&be, "Alice").await;
    let mut bob = person(&be, "Bob").await;
    alice.sync().await;
    bob.sync().await;
    for name in ["Library", "my files", "Shared with me", "private", "Restricted"] {
        let refused = alice.engine.make_library(name, &[]).await.unwrap_err();
        assert_eq!(refused, format!("“{name}” is a name Doklin uses itself. Give the library another name."));
    }
    for name in ["", "a/b", ".hidden"] {
        let refused = alice.engine.make_library(name, &[]).await.unwrap_err();
        assert!(refused.starts_with("A private library needs a name a folder can carry"), "{refused}");
    }
    let refused = alice.engine.make_library("node_modules", &[]).await.unwrap_err();
    assert_eq!(refused, "Doklin does not sync a folder called “node_modules”. Give the library another name.");
    assert!(alice.status().spaces.iter().all(|s| s.kind == SpaceKind::Private), "and nothing was made");

    let founders = library(&mut alice, "Founders", &[&bob]).await.id;
    put(&alice, "Founders/plan.md", "the plan\n");
    alice.cycle().await;
    let twice = alice.engine.make_library("founders", &[]).await.unwrap_err();
    assert_eq!(twice, "You already have a private library called “founders”. Give this one another name.");

    // A folder of that name is already at the top of Bob's, and is not it:
    // the library takes the next name there, and the folder stays his own.
    put(&bob, "Founders/mine.md", "a folder Bob made himself\n");
    bob.sync().await;
    assert_eq!(got(&bob, "Founders 2/plan.md").as_deref(), Some("the plan\n"));
    assert_eq!(space_of(&bob, &founders).path, "Founders 2");
    assert_eq!(space_of(&bob, &founders).name, "Founders", "a name on this device, not a rename");
    assert_eq!(got(&bob, "Founders/mine.md").as_deref(), Some("a folder Bob made himself\n"));
    assert!(space::read_space_marker(&at(&bob, "Founders")).is_none());
    bob.sync().await;
    assert_eq!(be.lock().unwrap().spaces[&founders].name, "Founders");
    assert_eq!(paths(&manifest_in(&be, &founders)), ["plan.md"], "and nothing of his folder went anywhere");

    // Renamed by one of its people: for everyone.
    bob.engine.rename_library(&founders, "Partners").await.unwrap();
    assert_eq!(got(&bob, "Partners/plan.md").as_deref(), Some("the plan\n"), "here at once");
    assert!(!at(&bob, "Founders 2").exists());
    alice.engine.poll_for_test().await;
    assert_eq!(got(&alice, "Partners/plan.md").as_deref(), Some("the plan\n"));
    assert!(!at(&alice, "Founders").exists());
    assert_eq!(space_of(&alice, &founders).name, "Partners");
    assert_eq!(paths(&manifest_in(&be, &founders)), ["plan.md"], "a name, and no file moved");
    let refused = bob.engine.rename_library(&founders, "Library").await.unwrap_err();
    assert!(refused.contains("is a name Doklin uses itself"), "{refused}");

    // Renamed by hand: that is its new name, for everyone.
    std::fs::rename(at(&alice, "Partners"), at(&alice, "Board")).unwrap();
    alice.sync().await;
    assert_eq!(be.lock().unwrap().spaces[&founders].name, "Board");
    bob.engine.poll_for_test().await;
    assert_eq!(got(&bob, "Board/plan.md").as_deref(), Some("the plan\n"));
    // …unless it is a name no library carries: the folder takes its own back.
    std::fs::rename(at(&alice, "Board"), at(&alice, "Private")).unwrap();
    alice.sync().await;
    assert_eq!(got(&alice, "Board/plan.md").as_deref(), Some("the plan\n"));
    assert!(!at(&alice, "Private").exists());
    assert_eq!(be.lock().unwrap().spaces[&founders].name, "Board");
}

/// A private library's folder belongs at the top of the workspace. Moved by
/// hand — into Library, where everyone would otherwise receive it — it goes
/// back before any of it is read as part of where it was dropped, whether
/// the device was running or not, and whether or not the domain could be
/// asked. Deleted by hand, it comes back whole.
#[tokio::test]
async fn a_private_library_moved_or_deleted_by_hand_comes_back() {
    let be = fake_worker();
    let mut alice = person(&be, "Alice").await;
    let mut bob = person(&be, "Bob").await;
    alice.sync().await;
    bob.sync().await;
    let founders = library(&mut alice, "Founders", &[&bob]).await.id;
    put(&alice, "Founders/Deals/terms.md", "the terms\n");
    alice.sync().await;
    bob.sync().await;

    // Dragged into Library while the app runs.
    std::fs::rename(at(&alice, "Founders"), at(&alice, "Library/Founders")).unwrap();
    alice.sync().await;
    assert_eq!(got(&alice, "Founders/Deals/terms.md").as_deref(), Some("the terms\n"), "back at the top");
    assert!(!at(&alice, "Library/Founders").exists());
    assert!(paths(&manifest_of(&be)).is_empty(), "and Library was handed nothing");
    assert_eq!(paths(&manifest_in(&be, &founders)), ["Deals/terms.md"]);
    assert!(manifest_in(&be, &founders).tombstones.is_empty(), "nor was anything of it deleted");

    // Dragged into My files while the app is closed and the domain away: a
    // device that starts knows it by its folder's own word.
    std::fs::rename(at(&alice, "Founders"), at(&alice, "My files/Founders")).unwrap();
    be.lock().unwrap().offline = true;
    let mut alice = restart_as(alice, &be);
    let _ = alice.engine.cycle().await;
    be.lock().unwrap().offline = false;
    alice.sync().await;
    alice.sync().await;
    assert_eq!(got(&alice, "Founders/Deals/terms.md").as_deref(), Some("the terms\n"));
    assert!(!at(&alice, "My files/Founders").exists());
    assert!(paths(&manifest_in(&be, &private_of(&alice))).is_empty(), "My files was handed nothing");
    assert_eq!(paths(&manifest_in(&be, &founders)), ["Deals/terms.md"]);

    // Deleted by hand: it comes back whole, and nobody else sees a thing.
    std::fs::remove_dir_all(at(&alice, "Founders")).unwrap();
    alice.sync().await;
    alice.sync().await;
    assert_eq!(got(&alice, "Founders/Deals/terms.md").as_deref(), Some("the terms\n"));
    assert_eq!(paths(&manifest_in(&be, &founders)), ["Deals/terms.md"]);
    assert!(manifest_in(&be, &founders).tombstones.is_empty());
    bob.sync().await;
    assert_eq!(got(&bob, "Founders/Deals/terms.md").as_deref(), Some("the terms\n"));
}

/// Somebody taken off a private library loses their copy of it; the last
/// person in one cannot leave. Deleted by any of its people it is gone from
/// every device and kept to be restored, by any of them.
#[tokio::test]
async fn a_private_library_leaves_a_device_with_its_person_and_is_deleted_and_restored_by_its_people() {
    let be = fake_worker();
    let mut alice = person(&be, "Alice").await;
    let mut bob = person(&be, "Bob").await;
    let mut carol = person(&be, "Carol").await;
    for d in [&mut alice, &mut bob, &mut carol] {
        d.sync().await;
    }
    let founders = library(&mut alice, "Founders", &[&bob, &carol]).await.id;
    put(&alice, "Founders/plan.md", "the plan\n");
    alice.sync().await;
    bob.sync().await;
    carol.sync().await;
    assert_eq!(got(&carol, "Founders/plan.md").as_deref(), Some("the plan\n"));

    // Taken off by one of its people: her copy goes.
    bob.engine.change_share_member(&founders, &member_of(&carol), false).await.unwrap();
    carol.engine.poll_for_test().await;
    assert!(!at(&carol, "Founders").exists(), "gone from her device");
    assert!(carol.status().spaces.iter().all(|s| s.id != founders));
    let told = carol.events.of(EV_SPACE_LEFT);
    assert_eq!(told.len(), 1, "and she is told");
    assert_eq!(
        (told[0]["name"].as_str(), told[0]["path"].as_str(), told[0]["library"].as_bool()),
        (Some("Founders"), Some("Founders"), Some(true)),
        "that it was a private library, which she is no longer in",
    );
    // Leaving is the same, done by oneself.
    bob.engine.change_share_member(&founders, &member_of(&bob), false).await.unwrap();
    assert!(!at(&bob, "Founders").exists());
    // The last person cannot: a library always has somebody in it.
    let stays = alice.engine.change_share_member(&founders, &member_of(&alice), false).await.unwrap_err();
    assert!(stays.contains("its last person cannot leave"), "{stays}");
    assert_eq!(got(&alice, "Founders/plan.md").as_deref(), Some("the plan\n"));

    // Deleted by any of its people, for all of them; kept, and restored by any.
    alice.engine.change_share_member(&founders, &member_of(&bob), true).await.unwrap();
    bob.sync().await;
    assert_eq!(got(&bob, "Founders/plan.md").as_deref(), Some("the plan\n"));
    bob.engine.delete_share(&founders).await.unwrap();
    assert!(!at(&bob, "Founders").exists());
    let gone = space_of(&bob, &founders);
    assert!(gone.deleted_at.is_some() && gone.path.is_empty() && gone.placed, "listed as something he can restore: {gone:?}");
    alice.engine.poll_for_test().await;
    assert!(!at(&alice, "Founders").exists(), "gone from hers too");
    assert!(space_of(&alice, &founders).deleted_at.is_some());
    carol.engine.poll_for_test().await;
    assert!(carol.status().spaces.iter().all(|s| s.id != founders), "nobody outside it hears of it, deleted or not");
    assert!(carol.engine.restore_share(&founders).await.is_err());
    alice.engine.restore_share(&founders).await.unwrap();
    alice.cycle().await;
    assert_eq!(got(&alice, "Founders/plan.md").as_deref(), Some("the plan\n"), "back at the top, whole");
    bob.sync().await;
    assert_eq!(got(&bob, "Founders/plan.md").as_deref(), Some("the plan\n"));
}

/// A folder that says it is a section is never read as part of the section
/// it was dropped into: its own word is enough, before any list of sections
/// has arrived. Once the domain has said which sections there are, a copy —
/// of a library this person is in, or of one they are not — stops saying so
/// and is an ordinary folder of where it was put.
#[tokio::test]
async fn a_folder_that_says_it_is_a_section_is_not_read_as_part_of_another() {
    // The walk itself, with no list of sections at all.
    let root = tempfile::tempdir().unwrap();
    let marker = space::SpaceMarker { ws_id: "w-1".into(), space: "s-0000aaaa".into(), name: "Founders".into(), dir: String::new(), team: true };
    for rel in ["notes.md", "Founders/terms.md", "Deep/Founders copy/terms.md", "Other/.doklin/x.md"] {
        let abs = root.path().join(rel);
        std::fs::create_dir_all(abs.parent().unwrap()).unwrap();
        std::fs::write(abs, "text\n").unwrap();
    }
    space::write_space_marker(&root.path().join("Founders"), &marker).unwrap();
    space::write_space_marker(&root.path().join("Deep/Founders copy"), &marker).unwrap();
    let this = Reach { ws_id: "w-1".into(), ..Reach::default() };
    let seen = super::scan::scan_section(root.path(), &this).unwrap();
    assert_eq!(seen.files.keys().collect::<Vec<_>>(), ["notes.md"]);
    assert_eq!(seen.fenced, [root.path().join("Deep/Founders copy"), root.path().join("Founders")]);
    for other in [Reach { ws_id: "w-2".into(), ..Reach::default() }, Reach::default()] {
        let seen = super::scan::scan_section(root.path(), &other).unwrap();
        assert_eq!(seen.files.len(), 3, "another workspace's marker, or a walk that goes by none, fences nothing");
        assert!(seen.fenced.is_empty());
    }

    let be = fake_worker();
    let mut alice = person(&be, "Alice").await;
    let mut carol = person(&be, "Carol").await;
    alice.sync().await;
    carol.sync().await;
    let founders = library(&mut alice, "Founders", &[]).await.id;
    put(&alice, "Founders/terms.md", "the terms\n");
    alice.sync().await;
    let copy = |from: &Path, to: &Path| {
        std::fs::create_dir_all(to.join(".doklin")).unwrap();
        std::fs::copy(from.join(".doklin/space.json"), to.join(".doklin/space.json")).unwrap();
        std::fs::copy(from.join("terms.md"), to.join("terms.md")).unwrap();
    };

    // A copy made by one of its people, marker and all: the library is the
    // folder at the top, and the copy an ordinary folder of Library's.
    copy(&at(&alice, "Founders"), &at(&alice, "Library/Founders copy"));
    alice.sync().await;
    assert!(space::read_space_marker(&at(&alice, "Library/Founders copy")).is_none(), "the copy stops saying it is the library");
    assert!(space::read_space_marker(&at(&alice, "Founders")).is_some_and(|m| m.space == founders));
    assert_eq!(paths(&manifest_of(&be)), ["Founders copy/terms.md"], "and syncs as what it is: files somebody put in Library");
    assert_eq!(paths(&manifest_in(&be, &founders)), ["terms.md"]);

    // The same folder handed to somebody who is not in it, and dropped into
    // her My files while her device has not heard from the domain: nothing
    // of it is read. Once it has, it is a folder of hers like any other.
    be.lock().unwrap().offline = true;
    let mut carol = restart_as(carol, &be);
    copy(&at(&alice, "Founders"), &at(&carol, "My files/Founders"));
    let _ = carol.engine.cycle().await;
    assert!(space::read_space_marker(&at(&carol, "My files/Founders")).is_some(), "untouched until the domain has said what it is");
    be.lock().unwrap().offline = false;
    carol.sync().await;
    carol.sync().await;
    assert!(space::read_space_marker(&at(&carol, "My files/Founders")).is_none());
    assert_eq!(paths(&manifest_in(&be, &private_of(&carol))), ["Founders/terms.md"]);
    assert!(carol.status().spaces.iter().all(|s| s.kind == SpaceKind::Private), "and she is in no library for it");
    assert_eq!(paths(&manifest_in(&be, &founders)), ["terms.md"], "which is as it was");
}

/// A private library whose last person is removed from the workspace has
/// nobody: the superadmin is told, in a row that names it — nothing of it
/// is on their device to name it by.
#[tokio::test]
async fn the_superadmin_is_told_of_a_private_library_left_with_nobody() {
    let be = fake_worker();
    let mut ada = device("Ada", &be);
    ada.sync().await;
    let mut alice = person(&be, "Alice").await;
    alice.sync().await;
    let founders = library(&mut alice, "Founders", &[]).await.id;
    ada.engine.poll_for_test().await;
    assert!(ada.status().spaces.iter().all(|s| s.id != founders), "not the superadmin's to see while it has its people");

    FakeRemote::new(&be, "d-owner").delete_member(&member_of(&alice)).await.unwrap();
    ada.engine.probe_worker().await;
    let page = ada.notifications(None).await.unwrap();
    let row = &page.items[0];
    assert_eq!(row.kind, NotificationKind::Unowned);
    assert_eq!(row.text, "“Founders” has nobody in it now: Alice was removed");
    assert_eq!((row.name.as_deref(), row.path.as_deref(), row.dir, row.library), (Some("Founders"), None, false, true));
}

/// The superadmin lists the private libraries left with nobody and takes one
/// over: they are its one person, and it is back on their device with its
/// files and with what was shared from inside it. Nobody else is told there
/// are any.
#[tokio::test]
async fn the_superadmin_takes_over_a_private_library_left_with_nobody() {
    let be = fake_worker();
    let mut ada = device("Ada", &be);
    ada.sync().await;
    let mut alice = person(&be, "Alice").await;
    let mut bob = person(&be, "Bob").await;
    alice.sync().await;
    bob.sync().await;
    let founders = library(&mut alice, "Founders", &[]).await.id;
    put(&alice, "Founders/terms.md", "the terms\n");
    put(&alice, "Founders/Deals/deal.md", "a deal\n");
    alice.sync().await;
    let deals = alice.engine.share(&at(&alice, "Founders/Deals"), &[member_of(&bob)]).await.unwrap().id;
    alice.sync().await;
    assert!(ada.engine.unowned_libraries().await.unwrap().is_empty(), "none while every library has its people");

    FakeRemote::new(&be, "d-owner").delete_member(&member_of(&alice)).await.unwrap();
    ada.engine.probe_worker().await;
    let listed = ada.engine.unowned_libraries().await.unwrap();
    assert_eq!(listed.iter().map(|l| (l.id.as_str(), l.name.as_str())).collect::<Vec<_>>(), [(founders.as_str(), "Founders")]);
    assert!(listed[0].deleted_at > 0, "with when it was left, which is what its thirty days count from");
    assert_eq!(
        bob.engine.unowned_libraries().await.unwrap_err(),
        "Only the workspace's superadmin can take over a private library that has nobody in it."
    );
    assert_eq!(
        bob.engine.adopt_library(&founders).await.unwrap_err(),
        "Only the workspace's superadmin can take over a private library that has nobody in it."
    );
    bob.sync().await;
    assert!(!at(&bob, "Shared with me/Deals").exists(), "what was shared from inside it went with it");

    ada.engine.adopt_library(&founders).await.unwrap();
    let mine = ada.status().spaces.into_iter().find(|s| s.id == founders).expect("the library, in the superadmin's status");
    assert_eq!((mine.kind, mine.path.as_str(), mine.members.clone()), (SpaceKind::Team, "Founders", vec![ADA.to_string()]));
    ada.sync().await;
    ada.sync().await;
    assert_eq!(got(&ada, "Founders/terms.md").as_deref(), Some("the terms\n"));
    assert_eq!(got(&ada, "Founders/Deals/deal.md").as_deref(), Some("a deal\n"), "what was shared from inside it is back with it");
    assert!(ada.status().spaces.iter().any(|s| s.id == deals && s.members == [member_of(&bob)]), "with its people");
    bob.sync().await;
    bob.sync().await;
    assert_eq!(got(&bob, "Shared with me/Deals/deal.md").as_deref(), Some("a deal\n"));

    // It is nobody's to take over twice, and the list and the row are gone.
    assert!(ada.engine.unowned_libraries().await.unwrap().is_empty());
    ada.engine.adopt_library(&founders).await.unwrap();
    assert!(ada.notifications(None).await.unwrap().items.iter().all(|row| row.kind != NotificationKind::Unowned));
    assert_eq!(
        ada.engine.adopt_library("s-0000dead").await.unwrap_err(),
        "That library can't be taken over any more: somebody is in it again, or its thirty days are up."
    );
}

/* ---------- ONE-TIME: from Private and Restricted (layout::from_library) ---------- */
//
// To be deleted with `layout::from_library`.

/// A folder as the build before sharing in place laid it out, with a version
/// store per section keyed by the folder each was in.
fn folder_before_sharing_in_place(data: &Path) -> tempfile::TempDir {
    let tmp = tempfile::tempdir().unwrap();
    let root = tmp.path();
    for (rel, text) in [
        ("Library/notes.md", "notes\n"),
        ("Private/diary.md", "mine\n"),
        ("Private/.doklin/space.json", "{\"wsId\":\"w-test\",\"space\":\"p-0000aaaa\",\"name\":\"Private\"}"),
        ("Restricted/Finance/budget.md", "ours\n"),
        ("Restricted/Finance/.doklin/space.json", "{\"wsId\":\"w-test\",\"space\":\"s-0000bbbb\",\"name\":\"Finance\"}"),
        ("Restricted/Loose/x.md", "a folder that was never a space\n"),
        (".git/HEAD", "ref: refs/heads/main\n"),
    ] {
        let abs = root.join(rel);
        std::fs::create_dir_all(abs.parent().unwrap()).unwrap();
        std::fs::write(abs, text).unwrap();
    }
    write_marker(root, &Marker { domain: "notes.example.com".into(), ws_id: "w-test".into(), layout: Some("library".into()) }).unwrap();
    for (dir, ts) in [("Library", 1), ("Private", 2), ("Restricted/Finance", 3)] {
        let store = crate::versions::store_for_root(data, &root.join(dir));
        let mut index = store.read_index();
        index.snapshots.push(SnapshotRow { ts, reason: Reason::Seed, files: 1, ..Default::default() });
        store.write_index(&index).unwrap();
    }
    tmp
}

#[test]
fn a_folder_from_before_sharing_in_place_is_renamed_into_this_layout() {
    let data = tempfile::tempdir().unwrap();
    let folder = folder_before_sharing_in_place(data.path());
    let root = folder.path();
    assert!(super::layout::ready(root).is_err(), "no engine runs on it as it is");
    assert_eq!(super::layout::from_library(root, data.path()), Ok(true));

    let top: BTreeSet<String> = std::fs::read_dir(root).unwrap().flatten().map(|e| e.file_name().to_string_lossy().to_string()).collect();
    assert_eq!(top, [".doklin", ".git", "Library", "My files", "Shared with me"].map(String::from).into());
    assert_eq!(tree(&root.join("Library")), ["notes.md"]);
    assert_eq!(tree(&root.join("My files")), [".doklin/space.json", "diary.md"]);
    assert_eq!(
        tree(&root.join("Shared with me")),
        ["Finance/.doklin/space.json", "Finance/budget.md", "Loose/x.md"],
        "what was a space is one still; what was not is on this Mac only, as it was"
    );
    assert_eq!(space::read_space_marker(&root.join("Shared with me/Finance")).unwrap().space, "s-0000bbbb");
    assert_eq!(read_marker(root).unwrap().layout.as_deref(), Some(super::layout::MY_FILES));
    assert_eq!(super::layout::ready(root), Ok(()));

    // Each section's history went with it, under its section's key.
    for (section, dir, ts) in [("", "Library", 1), ("p-0000aaaa", "My files", 2), ("s-0000bbbb", "Shared with me/Finance", 3)] {
        let store = crate::versions::store_for_section(data.path(), "w-test", section, &root.join(dir), &Reach::default());
        let index = store.read_index();
        assert_eq!(index.snapshots.iter().map(|row| row.ts).collect::<Vec<_>>(), [ts], "{dir}");
        assert_eq!(index.root, root.join(dir).to_string_lossy(), "{dir}");
    }
    for dir in ["Library", "Private", "Restricted/Finance"] {
        assert!(!crate::versions::store_for_root(data.path(), &root.join(dir)).dir.exists(), "{dir}: no store is left under its old key");
    }
    // Once done, it stays as it is.
    assert_eq!(super::layout::from_library(root, data.path()), Ok(false));

    // A path the app stored under the old names.
    assert_eq!(super::layout::moved_rel("Private/a/b.md").as_deref(), Some("My files/a/b.md"));
    assert_eq!(super::layout::moved_rel("restricted/Finance").as_deref(), Some("Shared with me/Finance"));
    assert_eq!(super::layout::moved_rel("Private").as_deref(), Some("My files"));
    assert_eq!(super::layout::moved_rel("Library/Private/x.md"), None);
}

/// A folder that already holds something called what a section is now called
/// is not touched until that is renamed.
#[test]
fn a_folder_that_already_holds_a_my_files_waits() {
    let data = tempfile::tempdir().unwrap();
    let folder = folder_before_sharing_in_place(data.path());
    let root = folder.path();
    std::fs::create_dir_all(root.join("my files")).unwrap();
    std::fs::write(root.join("my files/stray.md"), "on this Mac only\n").unwrap();
    let before = tree(root);
    let refused = super::layout::from_library(root, data.path()).unwrap_err();
    assert!(refused.contains("“My files”") && refused.contains("Rename it"), "{refused}");
    assert_eq!(tree(root), before, "nothing moved");
    assert_eq!(super::layout::ready(root).unwrap_err(), refused, "and the status says why nothing syncs");

    std::fs::rename(root.join("my files"), root.join("Old files")).unwrap();
    assert_eq!(super::layout::from_library(root, data.path()), Ok(true));
    assert_eq!(tree(&root.join("My files")), [".doklin/space.json", "diary.md"]);
}

/// A Mac that synced under Private and Restricted carries on under My files
/// and Shared with me with nothing downloaded again. The folder its person
/// made goes to their My files, where the domain now says it sits; one
/// shared with them stays under Shared with me.
#[tokio::test]
async fn a_mac_from_before_sharing_in_place_carries_on_without_downloading() {
    let be = fake_worker();
    let owner = FakeRemote::new(&be, "d-owner");
    let a_token = invite_and_redeem(&be, &owner, "alice@example.com", "Alice", "d-alice").await;
    let b_token = invite_and_redeem(&be, &owner, "bob@example.com", "Bob", "d-bob").await;
    let mut alice = device_as("Alice", &be, tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap(), &a_token);
    let mut bob = device_as("Bob", &be, tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap(), &b_token);
    alice.engine.probe_worker().await;
    bob.engine.probe_worker().await;
    alice.sync().await;
    alice.write("doc.md", "everyone's\n");
    alice.write("My files/diary.md", "mine\n");
    alice.write("My files/Finance/q1.md", "quarter 1\n");
    alice.sync().await;
    let finance = share(&mut alice, "My files/Finance", &[&bob]).await.id;
    alice.cycle().await;
    alice.sync().await;
    bob.sync().await;
    bob.sync().await;
    let hers = private_of(&alice);

    // Both Macs as that build left them, and the domain as its hand-run move
    // leaves it: the folder sits in its maker's My files, and no manifest
    // says where.
    {
        let mut b = be.lock().unwrap();
        let mine = &mut b.spaces.get_mut(&hers).unwrap().section;
        mine.manifest.mounts.clear();
        mine.seq += 1;
    }
    let before = |d: Device, token: &str| {
        let Device { root, _state, data, .. } = d;
        let at = root.path();
        if at.join("My files/Finance").is_dir() {
            std::fs::create_dir_all(at.join("Restricted")).unwrap();
            std::fs::rename(at.join("My files/Finance"), at.join("Restricted/Finance")).unwrap();
        }
        if at.join("Shared with me").is_dir() {
            std::fs::rename(at.join("Shared with me"), at.join("Restricted")).unwrap();
        }
        std::fs::rename(at.join("My files"), at.join("Private")).unwrap();
        set_layout(at, Some("library"));
        // …and this build starts on it.
        assert_eq!(super::layout::from_library(at, data.path()), Ok(true));
        assert_eq!(read_marker(at).unwrap().layout.as_deref(), Some(super::layout::MY_FILES));
        device_in(if token == a_token { "Alice" } else { "Bob" }, &be, root, _state, data, token)
    };
    let mut alice = before(alice, &a_token);
    let mut bob = before(bob, &b_token);
    alice.engine.probe_worker().await;
    bob.engine.probe_worker().await;
    assert_eq!(alice.read("Shared with me/Finance/q1.md").as_deref(), Some("quarter 1\n"), "where the rename left it");

    let gets = be.lock().unwrap().blob_gets;
    alice.sync().await;
    alice.sync().await;
    bob.sync().await;
    bob.sync().await;
    assert_eq!(be.lock().unwrap().blob_gets, gets, "nothing is downloaded again");
    assert_eq!(alice.read("My files/Finance/q1.md").as_deref(), Some("quarter 1\n"), "her folder is in her My files");
    assert!(!alice.abs("Shared with me/Finance").exists());
    let told = alice.events.of(EV_SPACE_MOVED);
    assert_eq!(told.len(), 1, "{told:?}");
    assert_eq!(
        told[0]["moves"],
        serde_json::json!([{ "from": "Shared with me/Finance", "to": "My files/Finance", "dir": true }]),
        "what the app has open from it follows"
    );
    assert!(bob.events.of(EV_SPACE_MOVED).is_empty(), "his did not move");
    assert_eq!(space_of(&alice, &finance).path, "My files/Finance");
    assert_eq!(alice.read("My files/diary.md").as_deref(), Some("mine\n"));
    assert_eq!(bob.read("Shared with me/Finance/q1.md").as_deref(), Some("quarter 1\n"), "his stays shared with him");
    assert_eq!(paths(&manifest_in(&be, &hers)), ["diary.md"], "My files took none of the folder's files for its own");
    assert_eq!(paths(&manifest_in(&be, &finance)), ["q1.md"]);
    assert!(manifest_in(&be, &finance).tombstones.is_empty() && manifest_in(&be, &hers).tombstones.len() == 1, "nothing was deleted by it");
    assert_eq!(paths(&manifest_of(&be)), ["doc.md"]);

    // And they sync as before.
    alice.write("My files/Finance/q1.md", "quarter 1, revised\n");
    alice.cycle().await;
    bob.sync().await;
    assert_eq!(bob.read("Shared with me/Finance/q1.md").as_deref(), Some("quarter 1, revised\n"));
}

/// A folder that holds something shared can be shared: each thing inside it
/// stays its own share, and sits in the new one — so the folder's people
/// open all of it.
#[tokio::test]
async fn sharing_a_folder_that_holds_shares_keeps_each_its_own() {
    let be = fake_worker();
    let mut alice = person(&be, "Alice").await;
    let mut bob = person(&be, "Bob").await;
    let mut carol = person(&be, "Carol").await;
    alice.sync().await;
    alice.write("My files/Work/Plan.md", "the plan\n");
    alice.write("My files/Work/Sub/Deep/x.md", "deep\n");
    alice.write("My files/Work/w.md", "work\n");
    alice.sync().await;
    let plan = share(&mut alice, "My files/Work/Plan.md", &[&bob]).await.id;
    let deep = share(&mut alice, "My files/Work/Sub/Deep", &[&bob]).await.id;
    alice.cycle().await;
    let work = share(&mut alice, "My files/Work", &[&carol]).await.id;
    alice.cycle().await;
    alice.cycle().await;
    {
        let b = be.lock().unwrap();
        assert_eq!(b.spaces[&plan].parent.as_deref(), Some(work.as_str()));
        assert_eq!(b.spaces[&deep].parent.as_deref(), Some(work.as_str()));
    }
    assert_eq!(paths(&manifest_in(&be, &work)), ["w.md"], "the folder's own files, and not what is shared inside it");
    let mounts = mounts_in(&be, &work);
    assert_eq!((mounts[&plan].dir.as_str(), mounts[&deep].dir.as_str()), ("", "Sub"));
    assert_eq!(alice.read("My files/Work/Sub/Deep/x.md").as_deref(), Some("deep\n"), "and nothing moved");

    carol.sync().await;
    carol.sync().await;
    assert_eq!(carol.read("Shared with me/Work/w.md").as_deref(), Some("work\n"));
    assert_eq!(carol.read("Shared with me/Work/Plan.md").as_deref(), Some("the plan\n"), "what sits in the folder is hers to open");
    assert_eq!(carol.read("Shared with me/Work/Sub/Deep/x.md").as_deref(), Some("deep\n"));
    bob.sync().await;
    assert_eq!(bob.read("Shared with me/Plan.md").as_deref(), Some("the plan\n"), "Bob has what was shared with him, and not the folder");
    assert!(!bob.abs("Shared with me/Work").exists());
    // Carol edits the document where she has it: it is the same share Bob reads.
    carol.write("Shared with me/Work/Plan.md", "the plan, by Carol\n");
    carol.cycle().await;
    bob.sync().await;
    assert_eq!(bob.read("Shared with me/Plan.md").as_deref(), Some("the plan, by Carol\n"));
}

/// A Mac that quits between writing down that it is sharing something and
/// hearing the domain say so finishes at its next start: the same id is the
/// same share.
#[tokio::test]
async fn a_share_cut_short_is_finished_at_the_next_start() {
    let be = fake_worker();
    let owner = FakeRemote::new(&be, "d-owner");
    let token = invite_and_redeem(&be, &owner, "alice@example.com", "Alice", "d-alice").await;
    let mut alice = device_as("Alice", &be, tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap(), &token);
    alice.engine.probe_worker().await;
    let bob = person(&be, "Bob").await;
    alice.sync().await;
    alice.write("My files/Finance/q1.md", "quarter 1\n");
    alice.sync().await;
    // The domain is unreachable when she shares: the intent is written, nothing is made.
    be.lock().unwrap().offline = true;
    assert!(alice.engine.share(&alice.abs("My files/Finance"), &[member_of(&bob)]).await.is_err());
    assert!(be.lock().unwrap().spaces.values().all(|sp| sp.kind == SpaceKind::Private));
    // …which a refusal clears; a quit does not. Written again as a quit would leave it:
    std::fs::write(
        alice._state.path().join("pending-share.json"),
        format!(
            "{{\"id\":\"s-0badc0de\",\"kind\":\"folder\",\"name\":\"Finance\",\"parent\":\"{}\",\"dir\":\"\",\"was\":\"Finance\",\"members\":[\"{}\"]}}",
            private_of(&alice),
            member_of(&bob)
        ),
    )
    .unwrap();
    be.lock().unwrap().offline = false;
    let Device { root, _state, .. } = alice;
    let mut alice = device_as("Alice", &be, root, _state, &token);
    alice.engine.probe_worker().await;
    alice.sync().await;
    alice.sync().await;
    let made = be.lock().unwrap().spaces.get("s-0badc0de").map(|sp| sp.members.len());
    assert_eq!(made, Some(1), "made at the next start, with the people it was to be shared with");
    assert_eq!(space_of(&alice, "s-0badc0de").path, "My files/Finance", "where the folder is");
    assert_eq!(manifest_in(&be, "s-0badc0de").files.len(), 1);
    assert!(!alice._state.path().join("pending-share.json").exists());
}

/// A file another Mac moved to a section this one has not heard of yet —
/// something its person shared a moment ago — waits for a poll to say
/// whether that section is theirs, rather than be deleted from under an
/// edit. One that is not theirs is then deleted outright.
#[tokio::test]
async fn a_file_moved_to_a_section_not_heard_of_waits_for_the_poll() {
    let be = fake_worker();
    let mut alice = person(&be, "Alice").await;
    let mut air = person_on(&be, "Alice", "Air").await;
    let mut bob = person(&be, "Bob").await;
    alice.sync().await;
    alice.write("My files/Plan.md", "the plan\n");
    alice.write("shared.md", "everyone's\n");
    alice.sync().await;
    air.sync().await;
    bob.sync().await;
    share(&mut alice, "My files/Plan.md", &[]).await;
    alice.cycle().await;
    // Her other Mac hears of the move from My files' manifest before any poll lists the share.
    air.write("My files/Plan.md", "the plan, edited on the Air\n");
    air.cycle().await;
    assert_eq!(air.read("My files/Plan.md").as_deref(), Some("the plan, edited on the Air\n"), "left exactly as it is");
    air.engine.poll_for_test().await;
    air.cycle().await;
    alice.sync().await;
    assert_eq!(alice.read("My files/Plan.md").as_deref(), Some("the plan, edited on the Air\n"), "and her edit carried on in the share");

    // A Library file moved into her My files: Bob's Mac asks, hears it is not his, and lets go.
    std::fs::rename(alice.abs("shared.md"), alice.abs("My files/shared.md")).unwrap();
    alice.cycle().await;
    bob.cycle().await;
    assert_eq!(bob.read("shared.md").as_deref(), Some("everyone's\n"), "until a poll says");
    bob.engine.poll_for_test().await;
    assert_eq!(bob.read("shared.md"), None, "deleted outright: it is out of his reach");
}

/// A published note keeps its address when it moves to another section: the
/// section it left gives the address up, then the one it went to takes it.
#[tokio::test]
async fn a_published_note_keeps_its_address_when_it_changes_section() {
    let be = fake_worker();
    let mut alice = person(&be, "Alice").await;
    alice.write("note.md", "# a note\n");
    alice.sync().await;
    alice.publish("note.md", Some("the-note")).unwrap();
    alice.cycle().await;
    assert!(public_of(&be).contains_key("the-note"));

    std::fs::rename(alice.abs("note.md"), alice.abs("My files/note.md")).unwrap();
    alice.cycle().await;
    assert!(!public_of(&be).contains_key("the-note"), "Library let go of it");
    let hers = manifest_in(&be, &private_of(&alice));
    let page = hers.public.get("the-note").expect("her My files holds the address now");
    assert_eq!(hers.files[&page.file].path, "note.md");
    assert_eq!(alice.page("the-note").unwrap().path, "My files/note.md", "one list, paths as the workspace spells them");
    assert_eq!(alice.phase(), Phase::Idle);
    assert!(alice.events.of(EV_ADDRESS_TAKEN).is_empty());

    // Shared, the page follows its document into the share, at the same address.
    let note = share(&mut alice, "My files/note.md", &[]).await.id;
    alice.cycle().await;
    alice.cycle().await;
    assert!(manifest_in(&be, &note).public.contains_key("the-note"));
    assert!(!manifest_in(&be, &private_of(&alice)).public.contains_key("the-note"));
    assert_eq!(alice.page("the-note").unwrap().path, "My files/note.md");
}

/// An address is one section's for the whole domain. One held by a section
/// on this Mac is refused before anything is asked; one held by a section
/// this Mac cannot see is refused by the domain — the page is dropped, the
/// user is told, and everything else in that cycle still lands.
#[tokio::test]
async fn an_address_another_section_holds_is_refused_and_said_so() {
    let be = fake_worker();
    let mut alice = person(&be, "Alice").await;
    let mut bob = person(&be, "Bob").await;
    bob.sync().await;
    bob.write("My files/mine.md", "bob's\n");
    bob.cycle().await;
    bob.publish("My files/mine.md", Some("bobs-page")).unwrap();
    bob.cycle().await;
    assert!(manifest_in(&be, &private_of(&bob)).public.contains_key("bobs-page"));

    alice.write("a.md", "alice's\n");
    alice.write("b.md", "also hers\n");
    alice.sync().await;
    assert_eq!(alice.publish("a.md", Some("bobs-page")).unwrap(), "bobs-page");
    alice.write("c.md", "written meanwhile\n");
    alice.cycle().await;
    let taken = alice.events.of(EV_ADDRESS_TAKEN);
    assert_eq!(taken.len(), 1);
    assert_eq!((taken[0]["slug"].as_str(), taken[0]["path"].as_str()), (Some("bobs-page"), Some("Library/a.md")));
    assert!(alice.page("bobs-page").is_none(), "the page was not published");
    assert!(!public_of(&be).contains_key("bobs-page"));
    assert_eq!(alice.phase(), Phase::Idle);
    assert!(paths(&manifest_of(&be)).contains(&"c.md".to_string()), "the rest of the cycle landed");

    // On her own Mac the answer is immediate.
    alice.publish("b.md", Some("hers")).unwrap();
    alice.cycle().await;
    alice.write("My files/x.md", "x\n");
    alice.cycle().await;
    let refused = alice.publish("My files/x.md", Some("hers")).unwrap_err();
    assert!(refused.contains("already the address"), "{refused}");
    assert!(alice.engine.queue_set_root(Some("hers".into())).is_ok());
    alice.publish("My files/x.md", Some("only-hers")).unwrap();
    alice.cycle().await;
    let no_home = alice.engine.queue_set_root(Some("only-hers".into())).unwrap_err();
    assert!(no_home.contains("chosen from Library"), "{no_home}");
}

/// A document open in a section says which section: her own other Mac sees
/// the path and the lease as its folders spell them, and somebody who
/// cannot open the section sees that she is here and nothing of what she
/// has open. In a share, each of its people is told by the path they have
/// it at.
#[tokio::test]
async fn presence_and_leases_in_a_section_are_only_for_the_people_who_can_open_it() {
    let be = fake_worker();
    let mut alice = person(&be, "Alice").await;
    let mut air = person_on(&be, "Alice", "Air").await;
    let mut bob = person(&be, "Bob").await;
    let mut carol = person(&be, "Carol").await;
    alice.sync().await;
    alice.write("My files/Diary.md", "dear diary\n");
    alice.write("My files/Work/Plan.md", "the plan\n");
    alice.cycle().await;
    let plan = share(&mut alice, "My files/Work/Plan.md", &[&bob]).await.id;
    alice.cycle().await;
    air.sync().await;
    air.sync().await;
    bob.sync().await;
    carol.sync().await;

    open(&mut alice, "My files/Diary.md");
    alice.engine.poll_for_test().await;
    let beat = beats(&be).last().cloned();
    let hers = private_of(&alice);
    assert!(
        matches!(&beat, Some(Beat::Here { space: Some(s), path: Some(p), .. }) if *s == hers && p == "Diary.md"),
        "the beat names the section and the path inside it: {beat:?}"
    );
    assert!(alice.holds("My files/Diary.md"));
    air.engine.poll_for_test().await;
    let seen = air.status();
    assert_eq!(seen.presence.iter().find(|p| p.device == "Alice").unwrap().path.as_deref(), Some("My files/Diary.md"));
    assert_eq!(seen.leases.len(), 1);
    assert_eq!((seen.leases[0].path.as_str(), seen.leases[0].own), ("my files/diary.md", true));
    bob.engine.poll_for_test().await;
    let outside = bob.status();
    assert_eq!(outside.presence.iter().find(|p| p.device == "Alice").unwrap().path, None, "here, and that is all");
    assert!(outside.leases.is_empty());

    // The shared document: the beat names its own section, and Bob reads it where he has it.
    open(&mut alice, "My files/Work/Plan.md");
    alice.engine.poll_for_test().await;
    let beat = beats(&be).last().cloned();
    assert!(matches!(&beat, Some(Beat::Here { space: Some(s), path: Some(p), .. }) if *s == plan && p == "Plan.md"), "{beat:?}");
    bob.engine.poll_for_test().await;
    assert_eq!(bob.status().presence.iter().find(|p| p.device == "Alice").unwrap().path.as_deref(), Some("Shared with me/Plan.md"));
    assert_eq!(bob.status().leases[0].path, "shared with me/plan.md");
    carol.engine.poll_for_test().await;
    assert_eq!(carol.status().presence.iter().find(|p| p.device == "Alice").unwrap().path, None);
}

/// Each section's history is mirrored into that section's own store on the
/// domain: what was in a My files never reaches the store everyone reads,
/// and a share's store starts when it is shared.
#[tokio::test]
async fn each_sections_history_is_mirrored_into_its_own_store() {
    let be = fake_worker();
    let mut alice = person(&be, "Alice").await;
    alice.write("shared.md", "v1\n");
    alice.sync().await;
    alice.write("My files/diary.md", "secret v1\n");
    alice.write("My files/Plan.md", "plan v1\n");
    alice.cycle().await;
    let hers = private_of(&alice);
    alice.captured(ago(3 * HOUR), Reason::Interval, &[("shared.md", "v1\n")]);
    alice.captured_under(&hers, ago(2 * HOUR), &[("diary.md", "secret v1\n"), ("Plan.md", "plan v1\n")]);
    let plan = share(&mut alice, "My files/Plan.md", &[]).await.id;
    alice.cycle().await;
    alice.captured_under(&plan, ago(HOUR), &[("Plan.md", "plan v2\n")]);
    alice.engine.mirror_versions().await;

    let b = be.lock().unwrap();
    assert_eq!(b.versions_index.as_ref().unwrap().snapshots.len(), 1);
    assert_eq!(b.spaces[&hers].section.versions_index.as_ref().unwrap().snapshots.len(), 1);
    assert_eq!(b.spaces[&plan].section.versions_index.as_ref().unwrap().snapshots.len(), 1);
    let secret = hash_full(b"secret v1\n");
    assert!(b.spaces[&hers].section.version_blobs.contains_key(&secret));
    assert!(!b.version_blobs.contains_key(&secret), "her diary is not in Library's history");
    let before = hash_full(b"plan v1\n");
    assert!(b.spaces[&hers].section.version_blobs.contains_key(&before), "what the plan was before it was shared is My files' history");
    assert!(!b.spaces[&plan].section.version_blobs.contains_key(&before), "and not the share's: its people cannot reach it");
    assert!(b.spaces[&plan].section.version_blobs.contains_key(&hash_full(b"plan v2\n")));
}

#[test]
fn a_space_is_a_folder_that_says_so_and_is_only_deleted_while_it_does() {
    let root = tempfile::tempdir().unwrap();
    let marker = |space: &str, name: &str| space::SpaceMarker { team: false, ws_id: "w-1".into(), space: space.into(), name: name.into(), dir: String::new() };
    for dir in ["My files/Work/Finance/Inner", "Shared with me/Budget", "Shared with me/.hidden", "Library/Dragged", "Elsewhere/Copy"] {
        std::fs::create_dir_all(root.path().join(dir)).unwrap();
    }
    space::write_space_marker(&root.path().join("My files"), &marker("p-00000001", "My files")).unwrap();
    space::write_space_marker(&root.path().join("My files/Work/Finance"), &marker("s-00000002", "Finance")).unwrap();
    space::write_space_marker(&root.path().join("My files/Work/Finance/Inner"), &marker("s-00000003", "Inner")).unwrap();
    space::write_space_marker(&root.path().join("Shared with me/Budget"), &marker("s-00000004", "Budget")).unwrap();
    space::write_space_marker(&root.path().join("Library/Dragged"), &marker("s-00000005", "Dragged")).unwrap();
    space::write_space_marker(&root.path().join("Elsewhere/Copy"), &marker("s-00000002", "Finance")).unwrap();

    // Wherever it is in the three folders, a folder that says it is a space is found — and nowhere else.
    let held = space::held(root.path(), "w-1");
    assert_eq!(
        held.iter().map(|h| h.rel.as_str()).collect::<Vec<_>>(),
        ["Library/Dragged", "My files", "My files/Work/Finance", "My files/Work/Finance/Inner", "Shared with me/Budget"]
    );
    assert!(space::held(root.path(), "w-other").is_empty(), "another workspace's folders are nobody's here");

    // Names: its own, then its owner's, then a number — a folder among folders, a document among documents.
    std::fs::write(root.path().join("Shared with me/Plan.md"), "x").unwrap();
    let shared = root.path().join("Shared with me");
    let free = |name: &str, document: bool| space::free_name(name, "Dave", |cand| space::name_taken(&shared, cand, document));
    assert_eq!((free("Budget", false), free("Budget", true)), ("Budget (Dave)".to_string(), "Budget".to_string()));
    assert_eq!((free("Plan", true), free("Plan", false)), ("Plan (Dave)".to_string(), "Plan".to_string()));
    // Only markdown and html take a document's name: a folder's board, or a
    // sidecar left alone, does not.
    std::fs::write(shared.join("boards.json"), "{}").unwrap();
    std::fs::write(shared.join("Notes.meta.jsonl"), "{}").unwrap();
    assert_eq!((free("boards", true), free("Notes", true)), ("boards".to_string(), "Notes".to_string()));
    std::fs::write(shared.join("boards.md"), "x").unwrap();
    assert_eq!(free("boards", true), "boards (Dave)");
    std::fs::write(shared.join("boards.meta.jsonl"), "x").unwrap();
    let files: Vec<String> = space::document_files(&shared, "BOARDS").iter().map(|p| p.file_name().unwrap().to_string_lossy().to_string()).collect();
    assert_eq!(files, ["boards.md", "boards.meta.jsonl"], "a document's files are it and its comments, never its folder's board");
    assert!(space::names_item("Finance (Bob)", "Finance", "Bob") && space::names_item("Finance 2", "Finance", "Bob"));
    assert!(!space::names_item("Money", "Finance", "Bob"));
    assert!(space::valid_item_name("Q3 plans") && !space::valid_item_name(".hidden") && !space::valid_item_name("a/b") && !space::valid_item_name("a:b"));
    assert!(space::valid_item_name(&"x".repeat(200)) && !space::valid_item_name(&"x".repeat(201)));
    assert_eq!(space::section_dir("my FILES"), Some("My files"));
    assert_eq!(space::section_dir("Private"), None);
    assert_eq!(space::split_name("Plan.meta.jsonl"), ("Plan", ".meta.jsonl"));
    assert_eq!(space::split_name("v1.2.md"), ("v1.2", ".md"));

    // What a section is of a folder: not what is another's inside it; a document, its own files alone.
    let reach = Reach { dirs: vec!["Work/Finance".into()], docs: vec!["Work/Plan".into()], only: None, ws_id: String::new() };
    assert!(reach.holds("Work/other.md") && reach.holds("Work/Planning.md") && reach.holds("Work"));
    assert!(!reach.holds("Work/Finance") && !reach.holds("work/finance/q1.md") && !reach.holds("Work/Plan.md") && !reach.holds("Work/plan.META.jsonl"));
    let boards = Reach { dirs: Vec::new(), docs: vec!["Work/boards".into()], only: None, ws_id: String::new() };
    assert!(!boards.holds("Work/boards.md") && boards.holds("Work/boards.json"), "a document called boards leaves its folder's board");
    let doc = Reach::document("Plan (Dave)", "Plan");
    assert!(doc.holds("Plan.md") && !doc.holds("Planning.md") && !doc.holds("Sub/Plan.md"));
    let named_boards = Reach::document("boards", "boards");
    assert!(named_boards.holds("boards.md") && named_boards.holds("boards.meta.jsonl") && !named_boards.holds("boards.json"));
    assert_eq!(named_boards.local("boards.json"), "boards.json", "a board is never a document's file, renamed or not");
    assert_eq!((doc.local("Plan.html"), doc.stored("Plan (Dave).meta.jsonl")), ("Plan (Dave).html".to_string(), "Plan.meta.jsonl".to_string()));

    // Deleted only inside the workspace, never one of its three folders, and only while it still says it is that space.
    let stray = space::Held { dir: root.path().join("../outside"), rel: "outside".into(), marker: marker("s-00000002", "Finance") };
    assert!(!space::remove_space_dir(root.path(), &stray));
    let mine = held.iter().find(|h| h.rel == "My files").unwrap();
    assert!(!space::remove_space_dir(root.path(), mine), "My files is never deleted on the domain's word");
    let mut finance = held.iter().find(|h| h.rel == "My files/Work/Finance").unwrap().clone();
    finance.marker.space = "s-0000beef".into();
    assert!(!space::remove_space_dir(root.path(), &finance), "the folder says it is another space");
    finance.marker.space = "s-00000002".into();
    assert!(space::remove_space_dir(root.path(), &finance));
    assert!(!root.path().join("My files/Work/Finance").exists());
    assert!(root.path().join("Elsewhere/Copy").exists());
}

/// A folder the disk spells `my files` is the person's My files all the
/// same, and its paths are spelled the way the disk — and so the app —
/// spells them.
#[tokio::test]
async fn my_files_is_found_however_the_disk_spells_it() {
    let be = fake_worker();
    let mut alice = person(&be, "Alice").await;
    alice.write("my files/diary.md", "dear diary\n");
    alice.write("shared.md", "for everyone\n");
    alice.sync().await;
    alice.cycle().await;
    assert_eq!(paths(&manifest_of(&be)), ["shared.md"], "never Library's, whatever its case");
    assert_eq!(paths(&manifest_in(&be, &private_of(&alice))), ["diary.md"]);
    assert_eq!(alice.status().spaces[0].path, "my files");

    open(&mut alice, "my files/diary.md");
    alice.engine.poll_for_test().await;
    assert!(alice.holds("my files/diary.md"));
    assert_eq!(alice.publish("my files/diary.md", Some("diary")).unwrap(), "diary");
    alice.cycle().await;
    assert_eq!(alice.page("diary").unwrap().path, "my files/diary.md");
}

/* ---------- Links ---------- */

/// A link names a file by its section and id: the other person's Mac finds
/// it wherever it is now, after a rename or a move inside its section, and
/// the person who copied it is told who can open it.
#[tokio::test]
async fn a_link_finds_its_file_on_another_mac_after_a_rename() {
    let be = fake_worker();
    let mut alice = person(&be, "Alice").await;
    let mut bob = person(&be, "Bob").await;
    alice.write("Plans/q3.md", "the plan\n");
    assert_eq!(alice.engine.linked("Library/Plans/q3.md"), None, "a file never synced has no id yet");
    alice.sync().await;
    let linked = alice.engine.linked("Library/Plans/q3.md").expect("a link once it has synced");
    assert_eq!(linked.space, None, "the shared workspace is no space");
    assert_eq!(linked.who, "Everyone in Test can open it.");
    assert!(manifest_of(&be).files.contains_key(&linked.file));

    bob.sync().await;
    assert_eq!(bob.engine.follow(None, &linked.file).as_deref(), Some("Library/Plans/q3.md"));
    alice.rename("Plans/q3.md", "Archive/Q3 plan.md");
    alice.sync().await;
    bob.sync().await;
    assert_eq!(bob.engine.follow(None, &linked.file).as_deref(), Some("Library/Archive/Q3 plan.md"));
    assert_eq!(alice.engine.linked("Library/Archive/Q3 plan.md"), Some(linked.clone()), "the same link as before");

    alice.delete("Archive/Q3 plan.md");
    alice.sync().await;
    bob.sync().await;
    assert_eq!(bob.engine.follow(None, &linked.file), None, "a deleted page is found nowhere");
    assert_eq!(bob.engine.follow(None, "f-000000000000"), None);
}

/// What a link is found with outside the engine's task (`located.rs`) is
/// written down by the task between its turns: a page that sync brought is
/// there once the pass that brought it is over, and one renamed since is
/// where the rename put it — with nobody asking the task.
#[tokio::test(start_paused = true)]
async fn the_engine_task_writes_down_where_a_page_is_after_each_pass() {
    let be = fake_worker();
    let mut alice = person(&be, "Alice").await;
    let bob = person(&be, "Bob").await;
    alice.write("Plans/q3.md", "the plan\n");
    alice.sync().await;
    let linked = alice.engine.linked("Library/Plans/q3.md").expect("a link once it has synced");

    let located = bob.engine.located();
    let (cmd_tx, cmd_rx) = tokio::sync::mpsc::unbounded_channel::<EngineCmd>();
    let (_fs_tx, fs_rx) = tokio::sync::mpsc::unbounded_channel();
    let Device { engine, root: root_dir, _state, .. } = bob;
    assert_eq!(located.lock().unwrap().find(None, &linked.file), None, "not on Bob's Mac yet");
    let task = tokio::spawn(engine.run(cmd_rx, fs_rx));
    for _ in 0..20 {
        tokio::task::yield_now().await;
    }
    assert_eq!(located.lock().unwrap().find(None, &linked.file).as_deref(), Some("Library/Plans/q3.md"), "the first pass brought it");

    // Whoever waits on it is told once the poll that brings a change is over.
    let changed = located.lock().unwrap().changed();
    let told = changed.notified();
    tokio::pin!(told);
    alice.rename("Plans/q3.md", "Archive/Q3 plan.md");
    alice.sync().await;
    tokio::time::sleep(POLL_INTERVAL + Duration::from_secs(1)).await;
    assert_eq!(located.lock().unwrap().find(None, &linked.file).as_deref(), Some("Library/Archive/Q3 plan.md"), "a poll later");
    assert!(tokio::time::timeout(Duration::ZERO, &mut told).await.is_ok(), "told of it");

    cmd_tx.send(EngineCmd::Shutdown).unwrap();
    task.await.unwrap();
    drop(root_dir);
}

/// A page on its way here opens the moment its engine writes it down, also
/// between two asks of the domain; a change that isn't it waits on. One
/// that never comes is asked for every four seconds, and a last time once
/// half a minute has gone by, whose words then say why.
#[tokio::test(start_paused = true)]
async fn a_page_on_its_way_opens_the_moment_it_is_written_down() {
    let changed = Arc::new(tokio::sync::Notify::new());
    let asks = std::sync::atomic::AtomicUsize::new(0);
    let ask = || {
        asks.fetch_add(1, Ordering::SeqCst);
        async { Err::<String, String>("that page isn't one you can open".into()) }
    };
    let here: Mutex<Option<String>> = Mutex::new(None);
    let look = || here.lock().unwrap().clone();
    let started = tokio::time::Instant::now();
    let sync = async {
        tokio::time::sleep(Duration::from_secs(1)).await;
        changed.notify_waiters();
        tokio::time::sleep(Duration::from_secs(5)).await;
        *here.lock().unwrap() = Some("/w/Library/q3.md".into());
        changed.notify_waiters();
    };
    let (found, ()) = tokio::join!(super::await_arrival(Some(changed.clone()), ask, look), sync);
    assert_eq!(found.as_deref(), Ok("/w/Library/q3.md"));
    assert_eq!(started.elapsed(), Duration::from_secs(6), "the moment it was written down");
    assert_eq!(asks.load(Ordering::SeqCst), 2, "asked at once, and four seconds on");

    asks.store(0, Ordering::SeqCst);
    let started = tokio::time::Instant::now();
    let never = super::await_arrival(Some(changed.clone()), ask, || None).await;
    assert_eq!(never, Err("that page isn't one you can open".to_string()));
    assert_eq!(started.elapsed(), Duration::from_secs(30));
    assert_eq!(asks.load(Ordering::SeqCst), 9, "at 0, 4, … 28 seconds, and at 30");
}

/// A link into a restricted folder opens only for the people in it, and a
/// link into somebody's Private only on their own devices. For everyone
/// else it finds nothing, exactly as a link to a deleted page does.
#[tokio::test]
async fn a_link_opens_only_for_the_people_who_can_see_its_page() {
    let be = fake_worker();
    let mut alice = person(&be, "Alice").await;
    let mut bob = person(&be, "Bob").await;
    alice.sync().await;
    let finance = shared_folder(&mut alice, "Finance").await;
    alice.write("My files/Finance/budget.md", "numbers\n");
    alice.write("My files/diary.md", "dear diary\n");
    alice.sync().await;
    alice.sync().await;

    let budget = alice.engine.linked("My files/Finance/budget.md").expect("a link");
    assert_eq!(budget.space.as_deref(), Some(finance.as_str()));
    assert_eq!(budget.who, "Only you can open it, on any device of yours.", "shared with nobody yet");
    let diary = alice.engine.linked("My files/diary.md").expect("a link");
    assert_eq!(diary.space, Some(private_of(&alice)));
    assert_eq!(diary.who, "Only you can open it, on any device of yours.");
    assert_eq!(alice.engine.linked("Shared with me/loose.md"), None, "a path in no section has none");

    bob.sync().await;
    assert_eq!(bob.engine.follow(budget.space.as_deref(), &budget.file), None);
    assert_eq!(bob.engine.follow(diary.space.as_deref(), &diary.file), None);
    alice.engine.change_share_member(&finance, &member_of(&bob), true).await.unwrap();
    assert_eq!(alice.engine.linked("My files/Finance/budget.md").unwrap().who, "Only the people “Finance” is shared with can open it.");
    bob.engine.poll_for_test().await;
    assert_eq!(
        bob.engine.follow(budget.space.as_deref(), &budget.file).as_deref(),
        Some("Shared with me/Finance/budget.md"),
        "where he has it"
    );

    let mut air = person_on(&be, "Alice", "Air").await;
    air.sync().await;
    assert_eq!(air.engine.follow(diary.space.as_deref(), &diary.file).as_deref(), Some("My files/diary.md"));
}

/// A file keeps its id when it moves to another section, so a link from
/// before the move — which names the section it was in — opens it where it
/// went, for whoever can open it there. Moved back, it has the same id again
/// where it started, and the tombstone its first move left there is gone.
/// Its making goes with it: a move is not a new document.
#[tokio::test]
async fn a_file_keeps_its_id_and_its_links_when_it_moves_between_sections() {
    let be = fake_worker();
    let mut alice = person(&be, "Alice").await;
    let mut bob = person(&be, "Bob").await;
    let mut carol = person(&be, "Carol").await;
    alice.sync().await;
    let finance = shared_folder(&mut alice, "Finance").await;
    add_to(&be, &finance, &bob);
    alice.write("Docs/budget.md", "the numbers\n");
    alice.sync().await;
    bob.sync().await;
    carol.sync().await;
    let link = alice.engine.linked("Library/Docs/budget.md").expect("a link");
    assert_eq!(link.space, None);
    let made = manifest_of(&be).files[&link.file].made.expect("made");
    let maker = manifest_of(&be).files[&link.file].made_by.clone().expect("by her");
    let making = |d: &Device, path: &str| {
        let f = d.engine.recent(50).files.into_iter().find(|f| f.path == path).expect(path);
        (f.made, f.made_by)
    };

    std::thread::sleep(std::time::Duration::from_millis(5));
    alice.rename("Docs/budget.md", "My files/Finance/budget.md");
    alice.sync().await;
    let there = manifest_in(&be, &finance);
    assert_eq!(there.files.get(&link.file).map(|f| f.path.as_str()), Some("budget.md"), "under the id it had");
    assert_eq!(there.files[&link.file].made, Some(made), "made when it was, in the section it left");
    assert_eq!(making(&alice, "My files/Finance/budget.md"), (Some(made), Some(maker.clone())), "which the move's answer said");
    assert_eq!(manifest_of(&be).tombstones[&link.file].to.as_deref(), Some(finance.as_str()));
    let now = alice.engine.linked("My files/Finance/budget.md").expect("a link");
    assert_eq!((now.space.as_deref(), now.file.as_str()), (Some(finance.as_str()), link.file.as_str()));
    assert_eq!(alice.engine.follow(None, &link.file).as_deref(), Some("My files/Finance/budget.md"));

    let fetched = be.lock().unwrap().blob_gets;
    bob.sync().await;
    assert_eq!(be.lock().unwrap().blob_gets, fetched, "his copy moved with it");
    assert_eq!(bob.engine.follow(None, &link.file).as_deref(), Some("Shared with me/Finance/budget.md"), "the old link");
    assert_eq!(making(&bob, "Shared with me/Finance/budget.md"), (Some(made), Some(maker.clone())));
    carol.sync().await;
    assert!(!carol.abs("Docs/budget.md").exists());
    assert_eq!(carol.engine.follow(None, &link.file), None, "Finance isn't shared with her: the one answer");

    // And back.
    alice.rename("My files/Finance/budget.md", "Docs/budget.md");
    alice.sync().await;
    let shared = manifest_of(&be);
    assert_eq!(shared.files.get(&link.file).map(|f| f.path.as_str()), Some("Docs/budget.md"));
    assert!(!shared.tombstones.contains_key(&link.file), "it came back past its own tombstone");
    assert_eq!(shared.files[&link.file].made, Some(made), "as made as ever");
    assert_eq!(manifest_in(&be, &finance).tombstones[&link.file].to.as_deref(), Some(""), "the shared section");
    bob.sync().await;
    carol.sync().await;
    assert_eq!(carol.read("Docs/budget.md").as_deref(), Some("the numbers\n"));
    for d in [&bob, &carol] {
        assert_eq!(d.engine.follow(Some(&finance), &link.file).as_deref(), Some("Library/Docs/budget.md"));
    }
}

/// A move between sections writes where the file goes before it takes it out
/// of where it was, so for a while — or for good, when the second write
/// failed — one id is in two sections. A link then opens the one in the
/// section it names, else the one in the lowest section id: the shared
/// section's. Every device answers alike.
#[tokio::test]
async fn one_id_in_two_sections_opens_the_one_the_link_names() {
    let be = fake_worker();
    let mut alice = person(&be, "Alice").await;
    let mut bob = person(&be, "Bob").await;
    alice.sync().await;
    let finance = shared_folder(&mut alice, "Finance").await;
    alice.write("Docs/budget.md", "the numbers\n");
    alice.sync().await;
    let fid = fid_at(&be, "Docs/budget.md");
    // The worker's move, stopped after its first write.
    worker_writes_in(&be, &finance, |tx| tx.write(&fid, "budget.md", "the numbers\n"));
    alice.sync().await;
    bob.sync().await;

    assert_eq!(alice.engine.follow(Some(&finance), &fid).as_deref(), Some("My files/Finance/budget.md"));
    assert_eq!(alice.engine.follow(None, &fid).as_deref(), Some("Library/Docs/budget.md"));
    assert_eq!(alice.engine.follow(Some("s-00000000"), &fid).as_deref(), Some("Library/Docs/budget.md"));
    assert_eq!(bob.engine.follow(Some(&finance), &fid).as_deref(), Some("Library/Docs/budget.md"), "Finance isn't shared with Bob");
}

/* ---------- What somebody is told ---------- */

/// A mention, as the worker writes one when the writer's device says so
/// (`tellMentioned`, cloud-worker/src/notifications.ts): `whom` was mentioned
/// by `by` in the file `file` of the section `space`.
fn mention(be: &SharedWorker, by: &str, space: &str, file: &str, whom: &str) {
    be.lock().unwrap().tell(whom, NotificationKind::Mention, by, space, Some(file));
}

/// The rows of every `cloud-notified` a device has emitted, in order.
fn notified(d: &Device) -> Vec<serde_json::Value> {
    d.events.of(EV_NOTIFIED).iter().flat_map(|e| e["items"].as_array().cloned().unwrap_or_default()).collect()
}

/// A device shows its person what is new since it last showed them anything,
/// each notification once: nothing on its first poll, nothing again after a
/// restart, nothing that was read somewhere else or already seen in the list.
/// What it shows is named as the device has it: the poll's pass has brought
/// what was shared by then.
#[tokio::test]
async fn the_first_poll_shows_nothing_and_what_comes_after_is_shown_once() {
    let be = fake_worker();
    let mut alice = person(&be, "Alice").await;
    let mut ada = device("Ada", &be);
    ada.cycle().await;
    alice.write("My files/Old/a.md", "old\n");
    alice.write("My files/Budget.md", "numbers\n");
    alice.write("My files/Plans/q3.md", "the plan\n");
    alice.sync().await;
    share(&mut alice, "My files/Old", &[&ada]).await;
    alice.cycle().await;

    // Shared before this device ever polled: counted, and the list's to show.
    ada.sync().await;
    assert_eq!(ada.status().notifications.unread, 1);
    assert!(ada.events.of(EV_NOTIFIED).is_empty(), "a device's first poll shows nothing");
    ada.engine.poll_for_test().await;
    assert!(ada.events.of(EV_NOTIFIED).is_empty(), "nor does the one after, of the same row");

    // Shared while it is here: shown, by the poll that hears of it.
    share(&mut alice, "My files/Budget.md", &[&ada]).await;
    alice.cycle().await;
    ada.engine.poll_for_test().await;
    let told = notified(&ada);
    assert_eq!(told.len(), 1, "the new one, and not the one from before");
    assert_eq!((told[0]["kind"].as_str(), told[0]["by"].as_str()), (Some("shared"), Some("Alice")));
    assert_eq!(told[0]["actor"].as_str(), Some(member_of(&alice).as_str()));
    assert_eq!((told[0]["name"].as_str(), told[0]["section"].as_str()), (Some("Budget"), Some("Budget")));
    assert_eq!(told[0]["text"].as_str(), Some("Alice shared “Budget” with you"));
    assert_eq!(
        (told[0]["path"].as_str(), told[0]["dir"].as_bool(), told[0]["read"].as_bool()),
        (Some("Shared with me/Budget.md"), Some(false), Some(false)),
        "the same poll brought the document, so it is here to open"
    );
    assert_eq!(ada.events.of(EV_NOTIFIED)[0]["root"].as_str(), Some(ada.root.path().to_string_lossy().as_ref()));
    assert_eq!(ada.events.of(EV_NOTIFIED)[0]["front"].as_bool(), Some(true), "its window has focus: the app says it");
    let status = ada.status().notifications;
    assert_eq!(status.unread, 2);
    assert!(status.latest >= told[0]["at"].as_u64().unwrap());
    ada.engine.poll_for_test().await;
    assert_eq!(notified(&ada).len(), 1, "each once");

    // Restarted: what it showed is written down.
    let Device { root, _state, .. } = ada;
    let mut ada = device_at("Ada", &be, root, _state);
    ada.sync().await;
    assert_eq!(ada.status().notifications.unread, 2);
    assert!(ada.events.of(EV_NOTIFIED).is_empty(), "nothing is shown twice across a restart");

    // Read on another device of hers before this one hears: not shown.
    let plans = share(&mut alice, "My files/Plans", &[&ada]).await.id;
    alice.cycle().await;
    assert_eq!(FakeRemote::new(&be, "d-phone").read_notifications(None).await.unwrap(), 0);
    ada.engine.poll_for_test().await;
    assert!(ada.events.of(EV_NOTIFIED).is_empty());
    assert_eq!(ada.status().notifications, Unread::default(), "read is the person's, on every device");

    // Seen in the list before a poll heard of it: the list showed it.
    alice.engine.change_share_member(&plans, ADA, false).await.unwrap();
    alice.engine.change_share_member(&plans, ADA, true).await.unwrap();
    let page = ada.notifications(None).await.unwrap();
    assert_eq!((page.unread, page.items[0].read, page.items[0].name.as_deref()), (1, false, Some("Plans")));
    assert_eq!(ada.status().notifications.unread, 1, "the status has the page's count at once");
    ada.engine.poll_for_test().await;
    assert!(ada.events.of(EV_NOTIFIED).is_empty());
    let folder = &ada.notifications(None).await.unwrap().items[0];
    assert_eq!((folder.path.as_deref(), folder.dir), (Some("Shared with me/Plans"), true), "a folder, once it is here");
}

/// The list shows the newest page this device last read the moment it
/// opens, before the domain is asked again: named as this device has things
/// now, what was marked read here marked, and a page a poll read to show
/// what is new is that page. Across a restart too, where who did it is named
/// as they were called before the directory is heard again.
#[tokio::test]
async fn the_list_shows_the_page_it_last_read_at_once() {
    let be = fake_worker();
    let mut alice = person(&be, "Alice").await;
    let mut ada = device("Ada", &be);
    ada.cycle().await;
    alice.write("My files/Budget.md", "numbers\n");
    alice.write("My files/Plans/q3.md", "the plan\n");
    alice.sync().await;
    share(&mut alice, "My files/Budget.md", &[&ada]).await;
    alice.cycle().await;
    ada.sync().await;
    assert_eq!(ada.held_notifications(), None, "nothing read yet: the list waits for its domain");

    let page = ada.notifications(None).await.unwrap();
    assert_eq!(ada.held_notifications().as_ref(), Some(&page), "the page as it was read");
    let budget = page.items[0].id.clone();
    ada.read_notifications(Some(&[budget])).await.unwrap();
    let held = ada.held_notifications().unwrap();
    assert!(held.items[0].read, "what was marked read here is marked");
    assert_eq!(held.unread, 0);

    // What is new, shown by a poll: the list has it at once.
    share(&mut alice, "My files/Plans", &[&ada]).await;
    alice.cycle().await;
    ada.engine.poll_for_test().await;
    assert_eq!(notified(&ada).len(), 1);
    let texts = |page: &Notifications| page.items.iter().map(|n| (n.text.clone(), n.read)).collect::<Vec<_>>();
    let said = vec![("Alice shared “Plans” with you".to_string(), false), ("Alice shared “Budget” with you".to_string(), true)];
    assert_eq!(texts(&ada.held_notifications().unwrap()), said);

    // Restarted, its domain asked nothing yet.
    let Device { root, _state, .. } = ada;
    let ada = device_at("Ada", &be, root, _state);
    let held = ada.held_notifications().expect("kept across a restart");
    assert_eq!(texts(&held), said, "Alice is named as she was called");
    assert_eq!((held.items[0].path.as_deref(), held.items[0].dir), (Some("Shared with me/Plans"), true));
    assert_eq!(held.items[1].path.as_deref(), Some("Shared with me/Budget.md"), "where each is on this device");
}

/// Somebody who joined after this device last asked who is here is named in
/// what they tell its person all the same: a notification from an id it
/// cannot name asks the domain who that is, without waiting out the gap a
/// stranger in a manifest waits — once for an id, not once a page.
#[tokio::test]
async fn a_notification_from_somebody_new_asks_who_they_are() {
    let be = fake_worker();
    let mut ada = device("Ada", &be);
    ada.sync().await;
    ada.engine.poll_for_test().await;

    // Cy joins, and shares something with her, inside the gap.
    let mut cy = person(&be, "Cy").await;
    cy.write("My files/Budget.md", "numbers\n");
    cy.sync().await;
    let budget = share(&mut cy, "My files/Budget.md", &[&ada]).await.id;
    cy.cycle().await;
    let before = be.lock().unwrap().meta_calls;
    ada.engine.poll_for_test().await;
    let told = notified(&ada);
    assert_eq!(told.len(), 1);
    assert_eq!(told[0]["text"].as_str(), Some("Cy shared “Budget” with you"), "what is said once names who");
    assert_eq!(be.lock().unwrap().meta_calls, before + 1, "the stranger is what asked");
    assert!(ada.engine.directory(false).await.iter().any(|p| p.name == "Cy"), "and whom a mention can mean has them");
    let page = ada.notifications(None).await.unwrap();
    assert_eq!(page.items[0].by, "Cy");
    assert_eq!(be.lock().unwrap().meta_calls, before + 1, "named now: nobody is asked again");

    // An id nobody can name stays an id, and is asked about once.
    be.lock().unwrap().tell(ADA, NotificationKind::Mention, "m-nobody", &budget, Some("f-none"));
    let page = ada.notifications(None).await.unwrap();
    assert_eq!(page.items[0].by, "m-nobody");
    assert_eq!(be.lock().unwrap().meta_calls, before + 2);
    ada.notifications(None).await.unwrap();
    ada.engine.poll_for_test().await;
    assert_eq!(be.lock().unwrap().meta_calls, before + 2, "once for an id, not once a page or a poll");
}

/// An integration that stopped is a notification about no place, worded by
/// why, and its id has a name wherever one is read; to the apps it is
/// nobody: neither a person nor an agent.
#[tokio::test]
async fn an_integration_that_stopped_says_why_and_is_nobody() {
    let be = fake_worker();
    let mut ada = device("Ada", &be);
    ada.sync().await;
    let stops = |trouble: Option<&str>| {
        let mut b = be.lock().unwrap();
        b.tell(ADA, NotificationKind::Integration, "x-fireflies", "", None);
        b.told.last_mut().unwrap().trouble = trouble.map(String::from);
    };
    stops(Some("key"));
    stops(None);
    let page = ada.notifications(None).await.unwrap();
    let said: Vec<_> = page.items.iter().map(|n| n.text.as_str()).collect();
    assert_eq!(
        said,
        [
            "Fireflies stopped bringing in your notes for a while",
            "Fireflies no longer accepts your API key, so nothing new arrives. Paste a new key",
        ]
    );
    let row = &page.items[1];
    assert_eq!((row.by.as_str(), &row.name, &row.path, &row.section), ("Fireflies", &None, &None, &None));
    let directory = ada.engine.directory(false).await;
    let fireflies = directory.iter().find(|p| p.id == "x-fireflies").expect("named in the directory");
    assert!(fireflies.integration && !fireflies.workspace_agent && fireflies.person.is_none());
    assert_eq!(directory.iter().filter(|p| p.integration).count(), 1);
}

/// What a row is named with is written down once the sections are placed,
/// not only at the end of the task's turn: the list read in the middle of
/// one, while a section's files are already on this device, names it.
#[tokio::test]
async fn a_share_is_named_as_soon_as_it_is_here() {
    let be = fake_worker();
    let mut alice = person(&be, "Alice").await;
    let mut ada = device("Ada", &be);
    ada.sync().await;
    alice.sync().await;
    let finance = shared_folder(&mut alice, "Finance").await;
    alice.write("My files/Finance/q1.md", "the numbers\n");
    alice.sync().await;
    alice.engine.change_share_member(&finance, ADA, true).await.unwrap();
    // Her list, open before her device has heard of the share: what a poll
    // then hears is not news, and it writes nothing down for one.
    let page = ada.engine.notices_list(None).page(None).await.unwrap();
    assert_eq!(page.items.iter().map(|n| n.name.clone()).collect::<Vec<_>>(), vec![None], "the share, not here yet");
    // A poll lists the share, and the pass it runs places it and brings its file.
    ada.sync().await;
    assert_eq!(ada.read("Shared with me/Finance/q1.md").as_deref(), Some("the numbers\n"), "the share's file, here");

    // As the app reads it beside the task, which has not ended its turn.
    let page = ada.engine.notices_list(None).page(None).await.unwrap();
    let shared = page.items.iter().find(|n| n.kind == NotificationKind::Shared).expect("the share's row");
    assert_eq!(
        (shared.name.as_deref(), shared.path.as_deref(), shared.dir),
        (Some("Finance"), Some("Shared with me/Finance"), true),
        "{}",
        shared.text
    );
}

/// A row holds ids alone, so each device names what it is about from what it
/// has: a mention says only which section it is in until its document is on
/// this device, and names the document from then on — wherever it is by then.
#[tokio::test]
async fn a_mention_is_named_only_once_its_document_is_here() {
    let be = fake_worker();
    let mut alice = person(&be, "Alice").await;
    let mut ada = device("Ada", &be);
    ada.sync().await;
    alice.sync().await;
    let finance = shared_folder(&mut alice, "Finance").await;
    alice.engine.change_share_member(&finance, ADA, true).await.unwrap();
    alice.write("Launch notes.md", "@Ada, look\n");
    alice.write("My files/Finance/q1.md", "@Ada, the numbers\n");
    alice.sync().await;
    let launch = fid_at(&be, "Launch notes.md");
    let q1 = manifest_in(&be, &finance).files.keys().next().cloned().expect("q1's id");
    let writer = member_of(&alice);
    mention(&be, &writer, "", &launch, ADA);
    mention(&be, &writer, &finance, &q1, ADA);

    // Her device has heard of neither document, nor yet of the share.
    let page = ada.notifications(None).await.unwrap();
    assert_eq!(page.unread, 3, "the share, and the two mentions");
    let told = |page: &Notifications, kind: NotificationKind| -> Vec<Notification> {
        page.items.iter().filter(|n| n.kind == kind).cloned().collect()
    };
    let mentions = told(&page, NotificationKind::Mention);
    assert_eq!(mentions.len(), 2);
    assert!(mentions.iter().all(|n| n.by == "Alice" && n.name.is_none() && n.path.is_none() && !n.dir));
    assert_eq!(mentions[0].section, None, "newest first: the one in a share no poll has listed here");
    assert_eq!(mentions[0].text, "Alice mentioned you in a document");
    assert_eq!(mentions[1].section.as_deref(), Some("Library"));
    assert_eq!(mentions[1].text, "Alice mentioned you in a document in Library");
    let shared = &told(&page, NotificationKind::Shared)[0];
    assert_eq!((shared.name.as_deref(), shared.path.as_deref()), (None, None));
    assert_eq!(shared.text, "Alice shared something with you");

    // A poll lists the share and its pass brings both documents.
    ada.sync().await;
    let page = ada.notifications(None).await.unwrap();
    let mentions = told(&page, NotificationKind::Mention);
    assert_eq!(
        (mentions[0].name.as_deref(), mentions[0].path.as_deref(), mentions[0].section.as_deref()),
        (Some("q1"), Some("Shared with me/Finance/q1.md"), Some("Finance"))
    );
    assert_eq!(
        (mentions[1].name.as_deref(), mentions[1].path.as_deref(), mentions[1].section.as_deref()),
        (Some("Launch notes"), Some("Library/Launch notes.md"), Some("Library"))
    );
    assert_eq!(mentions[1].text, "Alice mentioned you in “Launch notes”");
    assert_eq!(told(&page, NotificationKind::Shared)[0].text, "Alice shared “Finance” with you");
    assert!(ada.events.of(EV_NOTIFIED).is_empty(), "the list showed them: none is new to a poll");

    // Moved to another section, a document keeps its id, and the row finds it there.
    alice.rename("Launch notes.md", "My files/Finance/Launch notes.md");
    alice.sync().await;
    ada.sync().await;
    let page = ada.notifications(None).await.unwrap();
    assert_eq!(told(&page, NotificationKind::Mention)[1].path.as_deref(), Some("Shared with me/Finance/Launch notes.md"));

    // A mention a poll is the first to hear of is shown named: the pass comes first.
    alice.write("Plan.md", "@Ada\n");
    alice.sync().await;
    mention(&be, &writer, "", &fid_at(&be, "Plan.md"), ADA);
    ada.engine.poll_for_test().await;
    let new = notified(&ada);
    assert_eq!(new.len(), 1);
    assert_eq!(
        (new[0]["kind"].as_str(), new[0]["name"].as_str(), new[0]["path"].as_str()),
        (Some("mention"), Some("Plan"), Some("Library/Plan.md"))
    );
}

/// A mention in a comment on a Drive file is named by the row: the file's
/// name the worker read, "on" it, and the file to open in the Drive's viewer.
#[tokio::test]
async fn a_drive_mention_is_named_by_its_file_and_says_which_to_open() {
    let be = fake_worker();
    let alice = person(&be, "Alice").await;
    let mut ada = device("Ada", &be);
    ada.sync().await;
    let writer = member_of(&alice);
    be.lock().unwrap().drive_names.insert("d-0a1b2c3d4e5f".into(), "logo.svg".into());
    mention(&be, &writer, "", "d-0a1b2c3d4e5f", ADA);
    mention(&be, &writer, "", "d-00000000000f", ADA);
    let page = ada.notifications(None).await.unwrap();
    let (gone, logo) = (&page.items[0], &page.items[1]);
    assert_eq!(logo.text, "Alice mentioned you on logo.svg");
    assert_eq!((logo.name.as_deref(), logo.path.as_deref(), logo.dir), (Some("logo.svg"), None, false));
    assert_eq!(logo.drive, Some(NotificationDrive { space: String::new(), file: Some("d-0a1b2c3d4e5f".into()) }));
    assert_eq!(gone.text, "Alice mentioned you on a file in Library", "a row the worker named nothing says where");
    // As the apps are told it.
    let told = serde_json::to_value(logo).unwrap();
    assert_eq!(told["drive"], serde_json::json!({ "space": "", "file": "d-0a1b2c3d4e5f" }));
    let fid = "f-0a1b2c3d4e5f";
    mention(&be, &writer, "", fid, ADA);
    let page = ada.notifications(None).await.unwrap();
    assert_eq!((page.items[0].drive.as_ref(), serde_json::to_value(&page.items[0]).unwrap()["drive"].is_null()), (None, true));
    assert_eq!(page.items[0].text, "Alice mentioned you in a document in Library", "a document's is as it was");
}

/// Something shared that is a Drive share is named by the row, which the
/// poll never lists: its name, and what to open in the Drive — a folder as
/// a folder, a file in the viewer.
#[tokio::test]
async fn a_drive_share_is_named_by_the_row_and_says_what_to_open() {
    let be = fake_worker();
    let alice = person(&be, "Alice").await;
    let mut ada = device("Ada", &be);
    ada.sync().await;
    let writer = member_of(&alice);
    {
        let mut b = be.lock().unwrap();
        b.drive_shares.insert("s-0000000000a1".into(), ("Partner kit".into(), None));
        b.drive_shares.insert("s-0000000000a2".into(), ("logo.svg".into(), Some("d-0a1b2c3d4e5f".into())));
        b.tell(ADA, NotificationKind::Shared, &writer, "s-0000000000a1", None);
        b.tell(ADA, NotificationKind::Shared, &writer, "s-0000000000a2", None);
    }
    let page = ada.notifications(None).await.unwrap();
    let (file, folder) = (&page.items[0], &page.items[1]);
    assert_eq!(folder.text, "Alice shared “Partner kit” with you");
    assert_eq!((folder.name.as_deref(), folder.path.as_deref(), folder.library), (Some("Partner kit"), None, false));
    assert_eq!(folder.drive, Some(NotificationDrive { space: "s-0000000000a1".into(), file: None }));
    assert_eq!(file.text, "Alice shared “logo.svg” with you");
    assert_eq!(file.drive, Some(NotificationDrive { space: "s-0000000000a2".into(), file: Some("d-0a1b2c3d4e5f".into()) }));
    // As the apps are told it.
    assert_eq!(serde_json::to_value(folder).unwrap()["drive"], serde_json::json!({ "space": "s-0000000000a1", "file": null }));
}

/// A person tag of a Drive file is named by the row too: the documents'
/// sentence with the file's name, "a file" where the worker named none, and
/// the file to open in the viewer.
#[tokio::test]
async fn a_person_tag_of_a_drive_file_is_named_by_its_file_and_says_which_to_open() {
    let be = fake_worker();
    let alice = person(&be, "Alice").await;
    let mut ada = device("Ada", &be);
    ada.sync().await;
    let writer = member_of(&alice);
    be.lock().unwrap().drive_names.insert("d-0a1b2c3d4e5f".into(), "logo.svg".into());
    for file in ["d-0a1b2c3d4e5f", "d-00000000000f"] {
        let mut b = be.lock().unwrap();
        b.tell(ADA, NotificationKind::Tagged, &writer, "", Some(file));
        b.told.last_mut().unwrap().tag = Some("Owner".into());
    }
    let page = ada.notifications(None).await.unwrap();
    let (gone, logo) = (&page.items[0], &page.items[1]);
    assert_eq!(logo.text, "Alice made you Owner of “logo.svg”");
    assert_eq!((logo.kind, logo.name.as_deref(), logo.path.as_deref()), (NotificationKind::Tagged, Some("logo.svg"), None));
    assert_eq!(logo.drive, Some(NotificationDrive { space: String::new(), file: Some("d-0a1b2c3d4e5f".into()) }));
    assert_eq!(gone.text, "Alice made you Owner of a file in Library", "a row the worker named nothing says where");
}

/// The count rides the poll, and nothing else asks for it. A database that
/// cannot answer changes nothing; a mark made here shows at once; and what
/// this person can no longer open is out of the count, and back with it.
#[tokio::test]
async fn the_unread_count_rides_the_poll_and_a_mark_made_here_shows_at_once() {
    let be = fake_worker();
    let mut alice = person(&be, "Alice").await;
    let mut ada = device("Ada", &be);
    ada.sync().await;
    alice.write("a.md", "a\n");
    alice.sync().await;
    let finance = shared_folder(&mut alice, "Finance").await;
    alice.engine.change_share_member(&finance, ADA, true).await.unwrap();
    let (writer, fid) = (member_of(&alice), fid_at(&be, "a.md"));
    for _ in 0..59 {
        mention(&be, &writer, "", &fid, ADA);
    }
    ada.sync().await;
    assert_eq!(ada.status().notifications.unread, 60);
    assert_eq!(notified(&ada).len(), 50, "so many at once: the newest page's worth is shown as new, and no more");

    // Fifty a page, and the page after is asked for with what the first ended on.
    let first = ada.notifications(None).await.unwrap();
    assert_eq!((first.items.len(), first.unread), (50, 60));
    let second = ada.notifications(first.next.as_deref()).await.unwrap();
    assert_eq!((second.items.len(), second.next.as_deref()), (10, None));
    assert_eq!(second.items.last().map(|n| n.kind), Some(NotificationKind::Shared), "the oldest, last");
    assert!(first.items.iter().all(|a| second.items.iter().all(|b| a.id != b.id)));

    // The database down: the poll answers with no count, and the one held stays.
    be.lock().unwrap().d1_down = true;
    ada.engine.poll_for_test().await;
    assert_eq!(ada.status().notifications.unread, 60);
    assert!(ada.notifications(None).await.unwrap_err().contains("database"), "the list says why in a sentence");
    be.lock().unwrap().d1_down = false;

    // One read here: the status has it without a poll.
    let polls = be.lock().unwrap().polls.len();
    assert_eq!(ada.read_notifications(Some(&[first.items[0].id.clone()])).await.unwrap(), 59);
    assert_eq!(ada.status().notifications.unread, 59);
    assert_eq!(ada.read_notifications(Some(&[])).await.unwrap(), 59, "none named is nothing to send");
    assert_eq!(be.lock().unwrap().polls.len(), polls);

    // Taken off the share: its row is out of the count. (The worker deletes
    // that row; one hidden by a deleted share comes back with the share.)
    alice.engine.change_share_member(&finance, ADA, false).await.unwrap();
    ada.engine.poll_for_test().await;
    assert_eq!(ada.status().notifications.unread, 58);

    // All of them.
    assert_eq!(ada.read_notifications(None).await.unwrap(), 0);
    assert_eq!(ada.status().notifications, Unread::default());
    assert!(ada.notifications(None).await.unwrap().items.iter().all(|n| n.read));
    ada.engine.poll_for_test().await;
    assert_eq!(ada.events.of(EV_NOTIFIED).len(), 1, "and nothing read is ever shown as new");
}

/* ---------- Being told while the app is closed ---------- */

/// An iPhone as Apple answered it: an address, and a secret of its own.
fn phone(address: &str, secret: u8) -> Push {
    use base64::Engine as _;
    let secret = base64::engine::general_purpose::STANDARD.encode([secret; 32]);
    Push::On(PushDevice::read(&address.repeat(32), "production", &secret).unwrap())
}

fn say(d: &Device, said: Push) {
    *d.push.lock().unwrap() = said;
}

/// (rows the domain holds, requests about them it was sent).
fn pushes(be: &SharedWorker) -> (usize, u64) {
    let b = be.lock().unwrap();
    (b.push.len(), b.push_requests)
}

/// A device signs up with each domain once, under a key made for that domain
/// from its secret, and says so again only when what it would say changed. A
/// device that is not to be told — the app said so, or it shows no banners —
/// signs off, once. Until the app has said anything, nothing is asked: a Mac,
/// and an iPhone before Apple answered.
#[tokio::test]
async fn a_device_signs_up_to_be_told_while_closed_and_says_so_again_only_when_that_changed() {
    let be = fake_worker();
    let mut a = device("Alice", &be);
    a.sync().await;
    a.engine.keep_push().await;
    assert_eq!(pushes(&be), (0, 0), "nothing said, nothing asked");

    // Apple answered the app, which said so: the next poll signs it up.
    say(&a, phone("a1", 1));
    a.engine.poll_for_test().await;
    assert_eq!(pushes(&be), (1, 1));
    assert!(a.status().push.signed_up);
    let first = be.lock().unwrap().push[OWNER_TOKEN].clone();
    assert_eq!((first.address.as_str(), first.env), ("a1".repeat(32).as_str(), PushEnv::Production));
    let Push::On(device) = phone("a1", 1) else { unreachable!() };
    assert_eq!(first.key, device.key_for(&first.key_id), "the key its secret makes for this domain");
    let kept = std::fs::read_to_string(a._state.path().join("push.json")).unwrap();
    assert!(kept.contains(&first.key_id) && !kept.contains(&first.key), "written down: which key, never the key");

    // In step: every poll after it costs what a poll costs.
    let before = be.lock().unwrap().requests;
    for _ in 0..3 {
        a.engine.poll_for_test().await;
    }
    assert_eq!((pushes(&be), be.lock().unwrap().requests - before), ((1, 1), 3));

    // The app started again: nothing until it says, and then nothing new to say.
    let mut a = restart(a, &be);
    a.sync().await;
    assert_eq!(pushes(&be), (1, 1));
    say(&a, phone("a1", 1));
    a.engine.keep_push().await;
    assert_eq!(pushes(&be), (1, 1), "what the domain holds is what it would say");

    // Apple gave it another address: said again, under the key it has.
    say(&a, phone("a2", 1));
    a.engine.keep_push().await;
    assert_eq!(pushes(&be), (1, 2));
    let second = be.lock().unwrap().push[OWNER_TOKEN].clone();
    assert_eq!((second.address.as_str(), &second.key_id, &second.key), ("a2".repeat(32).as_str(), &first.key_id, &first.key));

    // A secret of another making — the app deleted and put back: another key, under the same id.
    say(&a, phone("a2", 2));
    a.engine.keep_push().await;
    let third = be.lock().unwrap().push[OWNER_TOKEN].clone();
    assert_eq!(pushes(&be), (1, 3));
    assert!(third.key_id == first.key_id && third.key != first.key);

    // No banners on this device: it is not told while closed either.
    a.quiet.store(true, Ordering::Relaxed);
    a.engine.keep_push().await;
    assert_eq!(pushes(&be), (0, 4));
    assert!(!a.status().push.signed_up && !a._state.path().join("push.json").exists());
    a.engine.keep_push().await;
    assert_eq!(pushes(&be), (0, 4), "signed off once");

    // Banners again: a new sign-up, with a key of its own.
    a.quiet.store(false, Ordering::Relaxed);
    a.engine.keep_push().await;
    assert_eq!(pushes(&be), (1, 5));
    assert_ne!(be.lock().unwrap().push[OWNER_TOKEN].key_id, first.key_id);

    // Its person said no to notifications.
    say(&a, Push::Off);
    a.engine.keep_push().await;
    assert_eq!(pushes(&be), (0, 6));
    a.engine.poll_for_test().await;
    assert_eq!(pushes(&be), (0, 6));
}

/// A worker from before any of this has no route to sign up at: it is asked
/// once, the workspace's status says nothing of it, and it is asked again
/// when it says it is another version. A domain that could not be reached is
/// asked by the next poll, one that refused after a while, and what a domain
/// says of the device is the status, as on any request.
#[tokio::test(start_paused = true)]
async fn a_sign_up_the_domain_cannot_take_waits_for_what_would_change_that() {
    let be = fake_worker();
    let mut a = device("Alice", &be);
    a.sync().await;
    say(&a, phone("a1", 1));

    be.lock().unwrap().no_push = true;
    a.engine.keep_push().await;
    assert_eq!(pushes(&be), (0, 1));
    assert_eq!((a.phase(), a.status().error), (Phase::Idle, None), "an older worker is no fault of the workspace's");
    for _ in 0..3 {
        a.engine.poll_for_test().await;
    }
    tokio::time::sleep(PUSH_RETRY * 2).await;
    a.engine.keep_push().await;
    assert_eq!(pushes(&be), (0, 1), "not asked again while it is the worker it was");
    {
        let mut b = be.lock().unwrap();
        b.no_push = false;
        b.worker_version += 1;
    }
    a.engine.keep_push().await;
    assert_eq!(pushes(&be), (0, 1), "nor until it has said so");
    a.engine.probe_worker().await;
    a.engine.keep_push().await;
    assert_eq!(pushes(&be), (1, 2), "updated: signed up");

    // Unreachable: nothing changes, and the next poll that gets through says it.
    say(&a, phone("a2", 1));
    be.lock().unwrap().offline = true;
    a.engine.poll_for_test().await;
    a.engine.keep_push().await;
    assert_eq!(be.lock().unwrap().push[OWNER_TOKEN].address, "a1".repeat(32));
    be.lock().unwrap().offline = false;
    a.engine.poll_for_test().await;
    assert_eq!(be.lock().unwrap().push[OWNER_TOKEN].address, "a2".repeat(32));

    // Refused — the database is down: asked again after a while, not every poll.
    say(&a, phone("a3", 1));
    be.lock().unwrap().d1_down = true;
    let before = pushes(&be).1;
    for _ in 0..3 {
        a.engine.poll_for_test().await;
    }
    assert_eq!(pushes(&be).1, before + 1);
    be.lock().unwrap().d1_down = false;
    a.engine.poll_for_test().await;
    assert_eq!(pushes(&be).1, before + 1, "inside the wait");
    tokio::time::sleep(PUSH_RETRY).await;
    a.engine.poll_for_test().await;
    assert_eq!(pushes(&be).1, before + 2);
    assert_eq!(be.lock().unwrap().push[OWNER_TOKEN].address, "a3".repeat(32));

    // Signing off from a worker that has no such route: there is nothing there to sign off from.
    be.lock().unwrap().no_push = true;
    be.lock().unwrap().worker_version += 1;
    a.engine.probe_worker().await;
    say(&a, Push::Off);
    a.engine.keep_push().await;
    assert!(!a.status().push.signed_up);

    // Asked to slow down: not said again until the wait is over.
    be.lock().unwrap().no_push = false;
    be.lock().unwrap().worker_version += 1;
    a.engine.probe_worker().await;
    say(&a, phone("a4", 1));
    be.lock().unwrap().slowed = 1;
    let before = be.lock().unwrap().requests;
    a.engine.keep_push().await;
    a.engine.keep_push().await;
    assert_eq!(be.lock().unwrap().requests - before, 1);
    assert!(a.status().error.is_some_and(|said| said.contains("slow down")), "and the status says what the domain said");
    tokio::time::sleep(PUSH_RETRY).await;
    a.engine.keep_push().await;
    assert_eq!(be.lock().unwrap().push[OWNER_TOKEN].address, "a4".repeat(32));

    // What the domain says of this device is the status, whichever request hears it.
    say(&a, phone("a5", 1));
    be.lock().unwrap().too_old = Some("Update Doklin to keep syncing with notes.example.com.".into());
    a.engine.keep_push().await;
    assert_eq!(a.phase(), Phase::AppOutdated);
}

/// The status says whether the domain tells phones at all, which is the
/// superadmin's switch as `/api/meta` last said it, and whether this device
/// is one it tells. A device signs up whichever way the switch is, so one
/// turned on again tells it at once. A worker that predates the switch says
/// nothing of it.
#[tokio::test(start_paused = true)]
async fn the_status_says_whether_the_domain_tells_phones_and_whether_this_is_one() {
    let be = fake_worker();
    let mut a = device("Alice", &be);
    a.sync().await;
    assert_eq!(a.status().push, PushStatus { on: Some(true), signed_up: false });

    be.lock().unwrap().push_off = true;
    a.engine.probe_worker().await;
    say(&a, phone("a1", 1));
    a.engine.keep_push().await;
    assert_eq!(a.status().push, PushStatus { on: Some(false), signed_up: true });
    assert_eq!(pushes(&be).0, 1);

    be.lock().unwrap().push_off = false;
    a.engine.probe_worker().await;
    say(&a, Push::Off);
    a.engine.keep_push().await;
    assert_eq!(a.status().push, PushStatus { on: Some(true), signed_up: false });

    be.lock().unwrap().no_push = true;
    a.engine.probe_worker().await;
    a.sync().await;
    assert_eq!(a.status().push.on, None);
}

/// The engine's own task signs up on first contact when the app has already
/// said, and at once when the app says something new.
#[tokio::test(start_paused = true)]
async fn the_engine_task_signs_up_on_first_contact_and_when_the_app_says() {
    let be = fake_worker();
    let a = device("Alice", &be);
    say(&a, phone("a1", 1));
    let (cmd_tx, cmd_rx) = tokio::sync::mpsc::unbounded_channel::<EngineCmd>();
    let (_fs_tx, fs_rx) = tokio::sync::mpsc::unbounded_channel();
    let Device { engine, root, _state, push, .. } = a;
    let task = tokio::spawn(engine.run(cmd_rx, fs_rx));
    for _ in 0..10 {
        tokio::task::yield_now().await;
    }
    assert_eq!(pushes(&be), (1, 1), "said before the engine started: signed up as soon as the domain answered");

    *push.lock().unwrap() = phone("a2", 1);
    cmd_tx.send(EngineCmd::Push).unwrap();
    for _ in 0..10 {
        tokio::task::yield_now().await;
    }
    assert_eq!(be.lock().unwrap().push[OWNER_TOKEN].address, "a2".repeat(32), "without waiting for a poll");

    cmd_tx.send(EngineCmd::Shutdown).unwrap();
    assert_eq!(task.await.unwrap(), Exit::Shutdown);
    drop((root, _state));
}

/// A notification Apple brought while the app was in front is said by the
/// app, not by a banner: the engine of the workspace it is about asks its
/// domain at once what is new, and no other does.
#[tokio::test(start_paused = true)]
async fn a_push_that_came_while_the_app_was_in_front_is_asked_about_at_once() {
    let be = fake_worker();
    let mut alice = person(&be, "Alice").await;
    let mut ada = device("Ada", &be);
    ada.sync().await;
    alice.write("a.md", "a\n");
    alice.sync().await;
    let (writer, fid) = (member_of(&alice), fid_at(&be, "a.md"));
    ada.sync().await;
    ada.engine.poll_for_test().await;
    let ws = ada.status().ws_id;

    let (cmd_tx, cmd_rx) = tokio::sync::mpsc::unbounded_channel::<EngineCmd>();
    let (_fs_tx, fs_rx) = tokio::sync::mpsc::unbounded_channel();
    let Device { engine, root, _state, events, .. } = ada;
    let task = tokio::spawn(engine.run(cmd_rx, fs_rx));
    for _ in 0..20 {
        tokio::task::yield_now().await;
    }
    let said = |events: &Collected| events.of(EV_NOTIFIED).iter().map(|e| e["items"].as_array().map_or(0, Vec::len)).sum::<usize>();
    mention(&be, &writer, "", &fid, ADA);
    for _ in 0..20 {
        tokio::task::yield_now().await;
    }
    assert_eq!(said(&events), 0, "not before a poll");

    cmd_tx.send(EngineCmd::Pushed(Some("w-another".into()))).unwrap();
    for _ in 0..20 {
        tokio::task::yield_now().await;
    }
    assert_eq!(said(&events), 0, "another workspace's is not this engine's to ask about");

    cmd_tx.send(EngineCmd::Pushed(Some(ws))).unwrap();
    for _ in 0..20 {
        tokio::task::yield_now().await;
    }
    assert_eq!(said(&events), 1, "asked at once, without waiting for the poll");

    mention(&be, &writer, "", &fid, ADA);
    cmd_tx.send(EngineCmd::Pushed(None)).unwrap();
    for _ in 0..20 {
        tokio::task::yield_now().await;
    }
    assert_eq!(said(&events), 2, "one that would not open is every workspace's to ask about");

    cmd_tx.send(EngineCmd::Shutdown).unwrap();
    assert_eq!(task.await.unwrap(), Exit::Shutdown);
    drop((root, _state));
}

/// A device that shows no banners says nothing of what is new and reads no
/// page for it; the count still moves. Nothing is kept for when banners are
/// back: what came meanwhile is the list's. And what is announced says
/// whether a window of the workspace has focus, which is what decides between
/// the app's own notice and the device's banner.
#[tokio::test]
async fn a_device_that_shows_no_banners_says_nothing_and_keeps_nothing_for_later() {
    let be = fake_worker();
    let mut alice = person(&be, "Alice").await;
    let mut ada = device("Ada", &be);
    ada.sync().await;
    alice.write("a.md", "a\n");
    alice.sync().await;
    let (writer, fid) = (member_of(&alice), fid_at(&be, "a.md"));
    ada.sync().await;

    ada.quiet.store(true, Ordering::Relaxed);
    mention(&be, &writer, "", &fid, ADA);
    ada.engine.poll_for_test().await;
    assert_eq!(ada.status().notifications.unread, 1, "the bell still counts");
    assert!(ada.events.of(EV_NOTIFIED).is_empty());

    ada.quiet.store(false, Ordering::Relaxed);
    ada.engine.poll_for_test().await;
    assert!(ada.events.of(EV_NOTIFIED).is_empty(), "what came while they were off is not shown late");

    ada.engine.set_focus(false);
    mention(&be, &writer, "", &fid, ADA);
    ada.engine.poll_for_test().await;
    let events = ada.events.of(EV_NOTIFIED);
    assert_eq!(events.len(), 1);
    assert_eq!(events[0]["front"].as_bool(), Some(false), "no window of it has focus: the device's banner says it");
    assert_eq!(events[0]["items"].as_array().map(Vec::len), Some(1));
    assert_eq!(events[0]["items"][0]["text"].as_str(), Some("Alice mentioned you in “a”"));
}

/// Somebody removed is still in the directory, so what they wrote keeps
/// their name, and is marked gone, so nothing offers them.
#[tokio::test]
async fn a_removed_person_is_still_named_and_marked_gone() {
    let be = fake_worker();
    let mut ada = device("Ada", &be);
    let mut bob = person(&be, "Bob").await;
    bob.write("by-bob.md", "Bob's\n");
    bob.sync().await;
    ada.sync().await;
    let bob_id = member_of(&bob);
    assert!(ada.engine.recent(10).people.iter().all(|p| !p.gone));

    FakeRemote::new(&be, "d-owner").delete_member(&bob_id).await.unwrap();
    ada.engine.probe_worker().await;
    let people = ada.engine.recent(10).people;
    let row = people.iter().find(|p| p.id == bob_id).expect("still in the directory");
    assert_eq!((row.name.as_str(), row.gone), ("Bob", true));
    assert!(people.iter().filter(|p| p.id != bob_id).all(|p| !p.gone));
    assert_eq!(ada.engine.name_of(&bob_id), "Bob", "what he wrote is still his by name");
}

/* ---------- Mentions: whom a push newly mentions ---------- */

/// A sidecar that says whom each name means (the name folded, the member),
/// with one thread of these comments.
fn sidecar(people: &[(&str, &str)], comments: &[&str]) -> String {
    let mut out = String::from("{\"doklin\":\"meta\",\"v\":1}\n");
    if !comments.is_empty() {
        let each: Vec<String> = comments
            .iter()
            .map(|body| format!(r#"{{"author":"Ada","at":1,"body":{}}}"#, serde_json::to_string(body).unwrap()))
            .collect();
        out.push_str(&format!("{{\"t\":\"mthread\",\"id\":\"abcd\",\"comments\":[{}]}}\n", each.join(",")));
    }
    for (name, member) in people {
        out.push_str(&format!("{{\"t\":\"person\",\"id\":\"{name}\",\"member\":\"{member}\"}}\n"));
    }
    out
}

/// Every `mentions` request the worker was sent.
fn mention_requests(be: &SharedWorker) -> Vec<Vec<Mentioned>> {
    be.lock().unwrap().mention_requests.clone()
}

/// How many `mention` rows the worker holds for `person`.
fn mentions_told(be: &SharedWorker, person: &str) -> usize {
    be.lock().unwrap().told.iter().filter(|t| t.kind == NotificationKind::Mention && t.member == person).count()
}

/// A push that puts somebody in a person tag tells them, once a tag: by
/// the record the note's sidecar files the line's name under. Taken out,
/// nobody is told, and the same person in the same tag again is nothing
/// new; neither is a line of a tag that is not a person tag.
#[tokio::test]
async fn a_person_put_in_a_person_tag_is_told() {
    let be = fake_worker();
    let mut ada = device("Ada", &be);
    let mut alice = person(&be, "Alice").await;
    let alice_id = member_of(&alice);
    let owner = TagDef { kind: Some("person".into()), ..tag("Owner", &[]) };
    ada.engine.queue_tag(set_tag("Owner", &owner)).unwrap();
    ada.engine.queue_tag(set_tag("status", &tag("status", &["Alice"]))).unwrap();
    ada.write("Plan.md", "The plan\n");
    ada.sync().await;
    alice.sync().await;

    // Put in the tag: the line says her name, the sidecar whom it means.
    ada.write("Plan.md", "---\nowner: Alice\nstatus: Alice\n---\nThe plan\n");
    ada.write("Plan.meta.jsonl", &sidecar(&[("alice", &alice_id)], &[]));
    ada.cycle().await;
    let plan = fid_at(&be, "Plan.md");
    assert_eq!(
        mention_requests(&be),
        vec![vec![Mentioned {
            space: String::new(),
            file: plan.clone(),
            people: vec![],
            tagged: vec![Tagged { tag: "Owner".into(), person: alice_id.clone() }],
        }]],
        "the person tag, as the list spells it, and not the choice tag"
    );
    alice.engine.poll_for_test().await;
    let told = notified(&alice);
    assert_eq!(told.len(), 1);
    assert_eq!(told[0]["kind"].as_str(), Some("tagged"));
    assert_eq!(told[0]["text"].as_str(), Some("Ada made you Owner of “Plan”"));
    assert_eq!(told[0]["path"].as_str(), Some("Library/Plan.md"));

    // The text changes around it, the line stays: nothing new.
    ada.write("Plan.md", "---\nowner: Alice\nstatus: Alice\n---\nThe plan, grown\n");
    ada.cycle().await;
    assert_eq!(mention_requests(&be).len(), 1);

    // Taken out, then put back: only the putting back tells.
    ada.write("Plan.md", "---\nstatus: Alice\n---\nThe plan, grown\n");
    ada.cycle().await;
    assert_eq!(mention_requests(&be).len(), 1, "taken out tells nobody");
    ada.write("Plan.md", "---\nowner: Alice\n---\nThe plan, grown\n");
    ada.cycle().await;
    assert_eq!(mention_requests(&be).len(), 2);
    assert_eq!(
        be.lock().unwrap().told.iter().filter(|t| t.kind == NotificationKind::Tagged && t.member == alice_id).count(),
        1,
        "told again while unread is one row, moved to now"
    );

    // Her own name in a tag of hers tells nobody.
    alice.sync().await;
    alice.write("Mine.md", "---\nowner: Alice\n---\n");
    alice.write("Mine.meta.jsonl", &sidecar(&[("alice", &alice_id)], &[]));
    alice.sync().await;
    assert_eq!(mention_requests(&be).len(), 2);
}

/// A push that leaves a document mentioning somebody more often than this
/// device last synced it tells them: one request after the pass. A mention
/// moved, or typed around, tells nobody; nor is the writer told of their own
/// name. A comment counts as the text does, and its mention is its
/// document's, an html page's too.
#[tokio::test]
async fn a_new_mention_tells_its_person_and_a_moved_one_tells_nobody() {
    let be = fake_worker();
    let mut ada = device("Ada", &be);
    let mut alice = person(&be, "Alice").await;
    let alice_id = member_of(&alice);
    ada.write("Plan.md", "The plan\n");
    ada.write("Page.html", "<p>A page</p>\n");
    ada.sync().await;
    alice.sync().await;
    assert!(mention_requests(&be).is_empty(), "a note that mentions nobody says nothing");

    // Mentioned: the text says the name, the sidecar whom it means.
    ada.write("Plan.md", "The plan, for @Alice and @Ada\n");
    ada.write("Plan.meta.jsonl", &sidecar(&[("ada", ADA), ("alice", &alice_id)], &[]));
    ada.cycle().await;
    let plan = fid_at(&be, "Plan.md");
    assert_eq!(
        mention_requests(&be),
        vec![vec![Mentioned { space: String::new(), file: plan.clone(), people: vec![alice_id.clone()], tagged: vec![] }]],
        "one request, of the document's file, and never the writer"
    );
    alice.engine.poll_for_test().await;
    let told = notified(&alice);
    assert_eq!(told.len(), 1);
    assert_eq!(told[0]["text"].as_str(), Some("Ada mentioned you in “Plan”"));
    assert_eq!(told[0]["path"].as_str(), Some("Library/Plan.md"));

    // Moved, and typed around: as many as before.
    ada.write("Plan.md", "For @Ada.\n\nThe plan, which has grown, is @Alice's too\n");
    ada.cycle().await;
    assert_eq!(mention_requests(&be).len(), 1, "a mention moved tells nobody again");

    // In code it is no mention, so taking it out of the text is one fewer.
    ada.write("Plan.md", "For @Ada.\n\n```\n@Alice\n```\n");
    ada.cycle().await;
    assert_eq!(mention_requests(&be).len(), 1);

    // A comment that mentions her: one more, in the same document. Told
    // again while the first is unread, it is the same row.
    ada.write("Plan.md", "For @Ada.\n\nThe plan is @Alice's too\n");
    ada.cycle().await;
    assert_eq!(mention_requests(&be).len(), 2, "back in the text: new again");
    ada.write("Plan.meta.jsonl", &sidecar(&[("ada", ADA), ("alice", &alice_id)], &["@Alice what do you think?"]));
    ada.cycle().await;
    assert_eq!(mention_requests(&be).len(), 3);
    assert_eq!(mention_requests(&be)[2][0].file, plan, "a comment's mention is its document's");
    assert_eq!(mentions_told(&be, &alice_id), 1, "told again while unread is one row, moved to now");

    // A page has no text to mention in: its comments do, under its own file.
    ada.write("Page.meta.jsonl", &sidecar(&[("alice", &alice_id)], &["cc @Alice"]));
    ada.cycle().await;
    assert_eq!(mention_requests(&be)[3], vec![Mentioned { space: String::new(), file: fid_at(&be, "Page.html"), people: vec![alice_id.clone()], tagged: vec![] }]);
    assert_eq!(mentions_told(&be, &alice_id), 2);

    // A pass that pushes nothing new says nothing, and neither does a poll.
    ada.write("Other.md", "nobody here\n");
    ada.sync().await;
    assert_eq!(mention_requests(&be).len(), 4);
}

/// What a pass could not say is owed: written down with the push, said by
/// the next poll that runs no pass, and still there after a restart.
#[tokio::test]
async fn a_mention_that_could_not_be_said_is_owed_until_it_is() {
    let be = fake_worker();
    let mut ada = device("Ada", &be);
    let alice = person(&be, "Alice").await;
    let alice_id = member_of(&alice);
    ada.write("Plan.md", "The plan\n");
    ada.sync().await;

    be.lock().unwrap().fail_mentions = 2;
    ada.write("Plan.md", "The plan, @Alice\n");
    ada.write("Plan.meta.jsonl", &sidecar(&[("alice", &alice_id)], &[]));
    ada.cycle().await;
    assert_eq!((mention_requests(&be).len(), mentions_told(&be, &alice_id)), (1, 0), "the push landed, and the request did not");
    assert_eq!(ada.phase(), Phase::Idle, "the pass went through all the same");
    ada.engine.poll_for_test().await;
    assert_eq!((mention_requests(&be).len(), mentions_told(&be, &alice_id)), (2, 0), "the poll says it again");

    // Quit meanwhile: it was written down.
    let Device { root, _state, .. } = ada;
    let mut ada = device_at("Ada", &be, root, _state);
    ada.sync().await;
    assert_eq!((mention_requests(&be).len(), mentions_told(&be, &alice_id)), (3, 1));
    ada.sync().await;
    assert_eq!(mention_requests(&be).len(), 3, "said once");
}

/// A pass tells of `MENTION_DOCS` documents at most: more than that is a
/// bulk change made outside the app, and the rest of it pages nobody. The
/// next pass has its own room.
#[tokio::test]
async fn a_bulk_change_tells_of_twenty_documents_a_pass_and_no_more() {
    let be = fake_worker();
    let mut ada = device("Ada", &be);
    let alice = person(&be, "Alice").await;
    let alice_id = member_of(&alice);
    for i in 0..25 {
        ada.write(&format!("n{i:02}.md"), "a note\n");
    }
    ada.sync().await;

    for i in 0..25 {
        ada.write(&format!("n{i:02}.md"), "a note for @Alice\n");
        ada.write(&format!("n{i:02}.meta.jsonl"), &sidecar(&[("alice", &alice_id)], &[]));
    }
    ada.cycle().await;
    let sent = mention_requests(&be);
    assert_eq!((sent.len(), sent[0].len()), (1, 20), "one request, of twenty documents");
    assert_eq!(mentions_told(&be, &alice_id), 20);
    ada.sync().await;
    ada.sync().await;
    assert_eq!(mention_requests(&be).len(), 1, "the rest are not kept for later");

    // One of those it did not tell of, mentioned once more: a pass of its own.
    let left = fid_at(&be, "n24.md");
    assert!(sent[0].iter().all(|item| item.file != left));
    ada.write("n24.md", "a note for @Alice, and @Alice again\n");
    ada.cycle().await;
    assert_eq!(mention_requests(&be)[1], vec![Mentioned { space: String::new(), file: left, people: vec![alice_id.clone()], tagged: vec![] }]);
}

/// Nothing is told of what was already there: a device that joins downloads,
/// and a folder resumed in place sends what it holds on its first pass, as
/// it was. What is written after that is told.
#[tokio::test]
async fn a_join_and_a_folder_resumed_in_place_tell_nobody() {
    let be = fake_worker();
    let mut ada = device("Ada", &be);
    let alice = person(&be, "Alice").await;
    let alice_id = member_of(&alice);
    ada.write("Plan.md", "The plan\n");
    ada.sync().await;
    ada.write("Plan.md", "The plan, @Alice\n");
    ada.write("Plan.meta.jsonl", &sidecar(&[("alice", &alice_id)], &[]));
    ada.sync().await;
    assert_eq!(mention_requests(&be).len(), 1);

    // Another Mac of Ada's joins: everything comes down, and nothing is said.
    let mut air = device("Air", &be);
    air.sync().await;
    assert_eq!(air.read("Plan.md").as_deref(), Some("The plan, @Alice\n"));
    assert_eq!(mention_requests(&be).len(), 1);

    // Ada's folder again, with no sync state: a reinstall. A note written
    // meanwhile goes up on its first pass, and tells nobody.
    let Device { root, .. } = ada;
    let mut ada = device_at("Ada", &be, root, tempfile::tempdir().unwrap());
    ada.write("While away.md", "@Alice, see this\n");
    ada.write("While away.meta.jsonl", &sidecar(&[("alice", &alice_id)], &[]));
    ada.sync().await;
    assert!(manifest_of(&be).files.values().any(|f| f.path == "While away.md"), "it went up");
    assert_eq!(mention_requests(&be).len(), 1, "a first pass tells nobody");

    // From here it is a device like any other.
    ada.write("While away.md", "@Alice, see this. @Alice?\n");
    ada.sync().await;
    assert_eq!(mention_requests(&be).len(), 2);
    assert_eq!(mention_requests(&be)[1][0].file, fid_at(&be, "While away.md"));
}

/// Nobody but its person can open a My files, so a mention there is said to
/// nobody; and a document moved into something shared is a document moved,
/// not written: its mentions were there. One written in it from then on is
/// told, with the share it is in.
#[tokio::test]
async fn a_private_note_and_a_note_moved_in_tell_nobody() {
    let be = fake_worker();
    let mut alice = person(&be, "Alice").await;
    let mut ada = device("Ada", &be);
    ada.sync().await;
    alice.sync().await;
    alice.write("My files/Team/first.md", "the team's\n");
    alice.write("My files/Draft.md", "a draft\n");
    alice.sync().await;
    let team = share(&mut alice, "My files/Team", &[&ada]).await.id;
    alice.sync().await;

    alice.write("My files/Draft.md", "a draft for @Ada\n");
    alice.write("My files/Draft.meta.jsonl", &sidecar(&[("ada", ADA)], &[]));
    alice.sync().await;
    assert!(mention_requests(&be).is_empty(), "nobody else can open a My files");

    alice.move_in_app("My files/Draft.md", "My files/Team/Draft.md");
    alice.move_in_app("My files/Draft.meta.jsonl", "My files/Team/Draft.meta.jsonl");
    alice.sync().await;
    alice.sync().await;
    assert!(paths(&manifest_in(&be, &team)).contains(&"Draft.md".to_string()), "it is the team's now");
    assert!(mention_requests(&be).is_empty(), "moved, not written");

    alice.write("My files/Team/Draft.md", "a draft for @Ada. @Ada?\n");
    alice.sync().await;
    let draft = manifest_in(&be, &team).files.iter().find(|(_, f)| f.path == "Draft.md").map(|(fid, _)| fid.clone()).unwrap();
    assert_eq!(mention_requests(&be), vec![vec![Mentioned { space: team.clone(), file: draft, people: vec![ADA.to_string()], tagged: vec![] }]]);
    ada.sync().await;
    ada.engine.poll_for_test().await;
    let page = ada.notifications(None).await.unwrap();
    let row = page.items.iter().find(|n| n.kind == NotificationKind::Mention).expect("the mention");
    assert_eq!(row.text, "Alice mentioned you in “Draft”");
    assert_eq!(row.path.as_deref(), Some("Shared with me/Team/Draft.md"));
}

/* ---------- Release 1: what syncs, the runaway, pacing, the valves ---------- */

/// Start a device's engine task, the way the app does. Answers the command
/// sender, the task and what the test still needs of the device.
fn run_device(a: Device) -> (tokio::sync::mpsc::UnboundedSender<EngineCmd>, tokio::task::JoinHandle<Exit>, StatusTable, String, Arc<Collected>, tempfile::TempDir) {
    let (cmd_tx, cmd_rx) = tokio::sync::mpsc::unbounded_channel();
    let (fs_tx, fs_rx) = tokio::sync::mpsc::unbounded_channel::<()>();
    std::mem::forget(fs_tx); // a watcher that never fires, and never closes
    let key = a.root.path().to_string_lossy().to_string();
    let Device { engine, root, _state, statuses, events, .. } = a;
    std::mem::forget(_state);
    let task = tokio::spawn(engine.run(cmd_rx, fs_rx));
    (cmd_tx, task, statuses, key, events, root)
}

fn status_of(statuses: &StatusTable, key: &str) -> CloudStatus {
    statuses.lock().unwrap()[key].clone()
}

/// The same device again, from the folder and the sync state it left: a
/// restart.
fn restart(a: Device, be: &SharedWorker) -> Device {
    let Device { root, _state, .. } = a;
    let name = "Alice";
    device_at(name, be, root, _state)
}

#[test]
fn only_documents_their_comments_and_a_folders_board_sync() {
    for yes in ["a.md", "A/B.MD", "x.markdown", "x.mdown", "x.mkd", "page.html", "notes.meta.jsonl", "boards.json", "Work/BOARDS.json"] {
        assert!(crate::syncs(yes), "{yes} syncs");
    }
    for no in ["a.py", "pic.png", "doc.pdf", "data.csv", ".md", "x.htm", "notes.jsonl", "md", "readme", "board.json", "x.json", "boards.json.bak"] {
        assert!(!crate::syncs(no), "{no} stays on its device");
    }
    // Of those, only markdown and html are documents.
    for yes in ["a.md", "A/B.MD", "x.markdown", "x.mdown", "x.mkd", "page.html", "boards.md"] {
        assert!(crate::is_document(yes), "{yes} is a document");
    }
    for no in ["notes.meta.jsonl", "boards.json", "Work/Boards.json", "pic.png"] {
        assert!(!crate::is_document(no), "{no} is no document");
    }
}

#[tokio::test]
async fn a_script_a_picture_and_a_pdf_never_reach_the_worker() {
    let be = fake_worker();
    let mut a = device("Alice", &be);
    a.write("notes.md", "# notes\n");
    a.write("notes.meta.jsonl", "{\"v\":1}\n");
    a.write("page.html", "<h1>page</h1>\n");
    a.write("tool.py", "print('hi')\n");
    a.write("pic.png", "not really a png\n");
    a.write("doc.pdf", "%PDF-1.4\n");
    a.cycle().await;
    let mut paths: Vec<String> = manifest_of(&be).files.values().map(|f| f.path.clone()).collect();
    paths.sort();
    assert_eq!(paths, vec!["notes.md", "notes.meta.jsonl", "page.html"]);
    assert_eq!(be.lock().unwrap().blob_puts, 3);

    // An agent writing more scripts costs nothing at all.
    let before = be.lock().unwrap().requests;
    a.write("tool2.py", "print('again')\n");
    a.engine.pass(super::engine::Which::Dirty, &Default::default()).await.unwrap();
    assert_eq!(be.lock().unwrap().requests, before, "a .py is invisible: no cycle, no request");
    assert_eq!(a.read("tool.py").as_deref(), Some("print('hi')\n"), "and it stays where it is");
}

#[tokio::test]
async fn a_cloned_repository_syncs_its_markdown_and_nothing_else() {
    let be = fake_worker();
    let mut a = device("Alice", &be);
    for i in 0..5_100 {
        a.write(&format!("repo/src/m{}.rs", i), "fn main() {}\n");
    }
    for i in 0..40 {
        a.write(&format!("repo/docs/d{}.md", i), &format!("doc {}\n", i));
    }
    a.cycle().await;
    assert_eq!(a.phase(), Phase::Idle, "{:?}", a.status().error);
    assert_eq!(manifest_of(&be).files.len(), 40);
}

#[tokio::test]
async fn a_picture_from_before_the_rule_leaves_the_state_and_stays_on_disk() {
    let be = fake_worker();
    let mut a = device("Alice", &be);
    a.write("notes.md", "# notes\n");
    a.write("pic.png", "old bytes\n");
    a.cycle().await;
    // What an app from before the rule left: the picture in this device's
    // state, which no list names — one read whole would say it went.
    let unit = a.engine.library_mut();
    unit.state.files.insert(
        "f-png".into(),
        super::unit::FileState { path: "pic.png".into(), rev: 1, hash: hash16(b"old bytes\n"), size: 10, mtime_ms: 1 },
    );
    unit.state.seq = None;
    unit.persist_state();

    let mut a = restart(a, &be);
    assert!(!a.engine.library().state.files.contains_key("f-png"), "forgotten on load");
    a.cycle().await;
    assert_eq!(a.read("pic.png").as_deref(), Some("old bytes\n"), "the file on disk is never touched");
    assert!(manifest_of(&be).tombstones.is_empty(), "nobody deletes anything");
}

#[tokio::test]
async fn a_lost_race_mid_push_resends_no_blob() {
    let be = fake_worker();
    let mut a = device("Alice", &be);
    a.write("seed.md", "seed\n");
    a.cycle().await;
    for i in 0..3 {
        a.write(&format!("new{}.md", i), &format!("new {}\n", i));
    }
    be.lock().unwrap().stale = 1;
    let before = be.lock().unwrap().blob_puts;
    a.cycle().await;
    assert_eq!(be.lock().unwrap().blob_puts - before, 3, "each new file's bytes went up once");
    assert_eq!(manifest_of(&be).files.len(), 4);
    assert!(a.engine.library().state.pending_new.is_empty(), "won, so nothing is pending");
}

#[tokio::test]
async fn a_push_cut_short_resumes_after_a_restart_with_the_same_ids() {
    let be = fake_worker();
    let mut a = device("Alice", &be);
    a.write("seed.md", "seed\n");
    a.cycle().await;
    for i in 0..3 {
        a.write(&format!("new{}.md", i), &format!("new {}\n", i));
    }
    be.lock().unwrap().fail_list_writes = 1;
    assert!(a.engine.cycle().await.is_err());
    let ids: BTreeMap<String, String> = a.engine.library().state.pending_new.clone();
    assert_eq!(ids.len(), 3);
    let sent = be.lock().unwrap().blob_puts;

    let mut a = restart(a, &be);
    a.cycle().await;
    assert_eq!(be.lock().unwrap().blob_puts, sent, "nothing went up twice");
    let m = manifest_of(&be);
    for (path, fid) in &ids {
        assert_eq!(m.files.get(fid).map(|f| f.path.as_str()), Some(path.as_str()), "{path} kept its id");
    }
}

#[tokio::test(start_paused = true)]
async fn a_big_push_lands_in_batches_while_a_colleague_saves_between() {
    let be = fake_worker();
    let mut a = device("Alice", &be);
    let mut b = device("Bob", &be);
    b.write("bob.md", "bob\n");
    b.cycle().await;
    for i in 0..150 {
        a.write(&format!("bulk/n{:03}.md", i), &format!("note {}\n", i));
    }
    a.cycle().await;
    assert_eq!(manifest_of(&be).files.len(), 101, "one batch of a hundred");
    assert_eq!(a.status().usage.waiting, 50);

    b.write("bob.md", "bob, edited between the batches\n");
    b.cycle().await;
    tokio::time::advance(Duration::from_secs(30)).await;
    a.cycle().await;
    let m = manifest_of(&be);
    assert_eq!(m.files.len(), 151);
    assert!(m.files.values().any(|f| f.path == "bob.md" && f.rev == 2), "Bob's save stands");
    assert_eq!(a.status().usage.waiting, 0);
    assert_eq!(be.lock().unwrap().blob_puts, 150 + 2, "no blob sent twice");
}

#[tokio::test(start_paused = true)]
async fn a_big_download_survives_a_stop_halfway() {
    let be = fake_worker();
    let mut a = device("Alice", &be);
    for i in 0..160 {
        a.write(&format!("n{:03}.md", i), &format!("note {}\n", i));
    }
    a.cycle().await;
    tokio::time::advance(Duration::from_secs(30)).await;
    a.cycle().await;
    assert_eq!(manifest_of(&be).files.len(), 160);

    let mut b = device("Bob", &be);
    let gets = be.lock().unwrap().blob_gets;
    b.cycle().await;
    assert_eq!(b.files().len(), 100, "one batch down");
    assert_eq!(b.status().usage.waiting, 60);
    let Device { root, _state, .. } = b;
    let mut b = device_at("Bob", &be, root, _state);
    b.cycle().await;
    assert_eq!(b.files().len(), 160, "the rest after a restart");
    assert_eq!(be.lock().unwrap().blob_gets - gets, 160, "nothing downloaded twice");
    assert!(b.events.of(EV_CONFLICT).is_empty());
    assert_eq!(b.status().usage.waiting, 0);
}

#[tokio::test(start_paused = true)]
async fn many_new_documents_wait_for_a_yes() {
    let be = fake_worker();
    let mut a = device("Alice", &be);
    a.write("kept.md", "kept\n");
    a.cycle().await;
    for i in 0..210 {
        a.write(&format!("Projects/foo/n{:03}.md", i), &format!("note {}\n", i));
    }
    a.cycle().await;
    assert_eq!(a.phase(), Phase::PendingAdds);
    assert_eq!(a.status().pending_adds, 210);
    assert_eq!(manifest_of(&be).files.len(), 1, "held");
    let asked = a.events.of(EV_PENDING_ADDS);
    assert_eq!(asked.len(), 1);
    assert_eq!(asked[0]["count"], 210);
    assert_eq!(asked[0]["folders"][0]["path"], "Library/Projects/foo");

    // Edits still go, and the question is not asked again.
    a.write("kept.md", "kept, edited\n");
    a.cycle().await;
    assert!(manifest_of(&be).files.values().any(|f| f.path == "kept.md" && f.rev == 2));
    assert_eq!(a.events.of(EV_PENDING_ADDS).len(), 1);

    // Not now: they stay, until more arrive.
    a.engine.confirm_adds(false);
    assert_eq!(a.phase(), Phase::Idle);
    a.cycle().await;
    assert_eq!(a.phase(), Phase::Idle);
    assert_eq!(manifest_of(&be).files.len(), 1);
    a.write("Projects/foo/one-more.md", "one more\n");
    a.cycle().await;
    assert_eq!(a.phase(), Phase::PendingAdds, "asked again");
    assert_eq!(a.events.of(EV_PENDING_ADDS).len(), 2);

    // Sync them: they go, a batch at a time, and the question is over.
    a.engine.confirm_adds(true);
    for _ in 0..4 {
        a.cycle().await;
        tokio::time::advance(Duration::from_secs(60)).await;
    }
    assert_eq!(manifest_of(&be).files.len(), 212);
    assert_eq!(a.phase(), Phase::Idle);
    assert_eq!(a.status().pending_adds, 0);
}

#[tokio::test]
async fn past_its_allowance_a_device_sends_its_own_edits_and_holds_the_rest_until_lifted() {
    let be = fake_worker();
    be.lock().unwrap().limits = Some(Limits { device_bulk: Some(1), ..free_limits() });
    let mut a = device("Alice", &be);
    a.write("mine.md", "mine\n");
    a.cycle().await;
    let usage = a.status().usage;
    assert_eq!((usage.mode, usage.cause), (Mode::BulkWaits, Some(Cause::Device)));
    assert!(usage.liftable && !usage.lifted);
    assert!(usage.resumes_at.is_some());

    for i in 0..120 {
        a.write(&format!("bulk/n{:03}.md", i), &format!("note {}\n", i));
    }
    a.write("mine.md", "mine, edited\n");
    a.touch("mine.md");
    a.cycle().await;
    let m = manifest_of(&be);
    assert!(m.files.values().any(|f| f.path == "mine.md" && f.rev == 2), "a person's own edit goes");
    assert_eq!(m.files.len(), 1, "the rest waits");
    assert_eq!(a.status().usage.waiting, 120);

    a.engine.lift_wait();
    a.cycle().await;
    a.cycle().await;
    assert_eq!(manifest_of(&be).files.len(), 121);
    let usage = a.status().usage;
    assert_eq!(usage.mode, Mode::Normal);
    assert!(usage.lifted && !usage.liftable);
}

#[tokio::test]
async fn everyone_near_the_limit_holds_bulk_work_and_nobody_can_lift_it() {
    let be = fake_worker();
    be.lock().unwrap().limits = Some(Limits { fleet_today: Some(61_000), ..free_limits() });
    let mut a = device("Alice", &be);
    a.write("a.md", "a\n");
    a.cycle().await;
    let usage = a.status().usage;
    assert_eq!((usage.mode, usage.cause), (Mode::BulkWaits, Some(Cause::Fleet)));
    assert!(!usage.liftable);
    assert_eq!(usage.fleet_today, Some(61_000));
    assert_eq!(usage.cap, Some(100_000));
    assert_eq!(usage.plan, Some(Plan::Free));
    a.engine.lift_wait();
    assert!(!a.status().usage.lifted);

    be.lock().unwrap().limits = Some(Limits { fleet_today: Some(90_000), ..free_limits() });
    a.engine.poll_for_test().await;
    a.cycle().await;
    assert_eq!(a.status().usage.mode, Mode::Slow);
    assert_eq!(a.engine.poll_gap(), POLL_BACKGROUND, "a poll a minute at most");
}

#[tokio::test]
async fn the_count_of_requests_outlives_a_restart() {
    let be = fake_worker();
    let mut a = device("Alice", &be);
    a.write("a.md", "a\n");
    a.cycle().await;
    let today = a.status().usage.today;
    assert!(today >= 3, "a probe, a fetch, a blob and a write: {today}");
    let mut a = restart(a, &be);
    a.cycle().await;
    assert!(a.status().usage.today > today);
}

#[tokio::test]
async fn a_429_says_so_and_leaves_the_phase() {
    let be = fake_worker();
    let mut a = device("Alice", &be);
    a.write("a.md", "a\n");
    a.cycle().await;
    be.lock().unwrap().slowed = 1;
    a.write("b.md", "b\n");
    assert!(matches!(a.engine.cycle().await, Err(RemoteError::Slowed(60))));
    assert_eq!(a.phase(), Phase::Idle);
    assert_eq!(a.status().error.as_deref(), Some("The domain asked this Mac to slow down."));
}

#[tokio::test]
async fn a_request_cloudflare_cut_off_says_so_and_the_next_pass_sends_it() {
    let be = fake_worker();
    let mut a = device("Alice", &be);
    a.write("a.md", "a\n");
    a.cycle().await;
    be.lock().unwrap().cut_off = 1;
    a.write("b.md", "b\n");
    a.touch("b.md");
    assert!(matches!(a.engine.cycle().await, Err(RemoteError::CutOff)));
    assert_eq!(a.phase(), Phase::Idle, "not an error of the domain's: it goes again by itself");
    assert_eq!(
        a.status().error.as_deref(),
        Some("Cloudflare cut a request off before it finished. Sync tries again in a moment.")
    );
    a.cycle().await;
    assert!(manifest_of(&be).files.values().any(|f| f.path == "b.md"), "sent by the next pass");
    assert_eq!(a.status().error, None);
}

#[tokio::test]
async fn a_device_says_its_requests_today_every_15_minutes() {
    let dir = tempfile::tempdir().unwrap();
    let usage = Usage::at(dir.path());
    assert_eq!(usage.count(), Some(1), "the first request of a day reports");
    assert_eq!(usage.count(), None, "then every 15 minutes");
    usage.save();
    let again = Usage::at(dir.path());
    assert_eq!(again.count(), None, "the last report is kept across a restart");
    assert_eq!(again.today(), 3);
    // A worker before 69 also sends everyone's reported cut-offs: passed over.
    let old: Limits = serde_json::from_value(serde_json::json!({
        "plan": "free", "cap": 100000, "bulkPerSecond": 4, "deviceBulk": 10000, "deviceCeiling": 15000,
        "fleetBulkWaits": 60000, "fleetSlow": 85000, "cliDaily": 5000, "manyNew": 200, "fleetToday": 0,
        "cutOffsToday": 2, "cutOffsWeek": 9,
    }))
    .unwrap();
    assert_eq!(old, free_limits());
}

/// Every client knows Cloudflare's two pages by the same codes.
#[test]
fn every_client_knows_cloudflare_s_pages_by_the_same_codes() {
    let says = |file: &str, source: &str, line: &str| assert!(source.contains(line), "{file} has no `{line}`: change all");
    let cli = include_str!("../../../cli/src/http.rs");
    let web = include_str!("../../../src/web/http.ts");
    for code in ["1027", "1102"] {
        says("cli/src/http.rs", cli, &format!("names_code(body, b\"{code}\")"));
        says("src/web/http.ts", web, &format!("namesCode(text, \"{code}\")"));
    }
}

#[test]
fn cloudflare_s_pages_are_known_by_their_code_and_not_by_a_ray_id() {
    assert!(names_code("error code: 1102", "1102"));
    assert!(names_code("<title>Worker exceeded resource limits | Error 1102</title>", "1102"));
    assert!(names_code("error code: 1027", "1027"));
    assert!(!names_code("<title>Error 1101</title><p>Ray ID: 8f1102ab1027cd34</p>", "1102"));
    assert!(!names_code("<p>Ray ID: 8f1102ab1027cd34</p>", "1027"));
}

#[tokio::test(start_paused = true)]
async fn the_daily_limit_holds_everything_but_a_probe_every_half_hour() {
    let be = fake_worker();
    let (cmd_tx, task, statuses, key, _events, root) = run_device(device("Alice", &be));
    tokio::time::sleep(Duration::from_secs(1)).await;
    be.lock().unwrap().daily_limit = true;
    tokio::time::sleep(Duration::from_secs(20)).await;
    let status = status_of(&statuses, &key);
    assert_eq!(status.phase, Phase::Limited);
    assert!(status.error.as_deref().unwrap().starts_with("Today's Cloudflare requests are used up. Sync resumes at "));
    assert!(status.usage.resumes_at.is_some());

    let before = be.lock().unwrap().requests;
    std::fs::write(root.path().join("Library/typed.md"), "typed\n").unwrap();
    cmd_tx.send(EngineCmd::Touched("Library/typed.md".into())).unwrap();
    tokio::time::sleep(Duration::from_secs(25 * 60)).await;
    assert_eq!(be.lock().unwrap().requests, before, "nothing goes");
    tokio::time::sleep(Duration::from_secs(6 * 60)).await;
    assert_eq!(be.lock().unwrap().requests, before + 1, "one probe at the half hour");

    be.lock().unwrap().daily_limit = false;
    tokio::time::sleep(Duration::from_secs(31 * 60)).await;
    assert_eq!(status_of(&statuses, &key).phase, Phase::Idle);
    assert!(manifest_of(&be).files.values().any(|f| f.path == "typed.md"), "and what waited went");
    cmd_tx.send(EngineCmd::Shutdown).unwrap();
    task.await.unwrap();
}

#[tokio::test(start_paused = true)]
async fn the_retry_clock_backs_off_while_the_domain_is_unreachable() {
    let be = fake_worker();
    let (cmd_tx, task, statuses, key, _events, _root) = run_device(device("Alice", &be));
    tokio::time::sleep(Duration::from_secs(1)).await;
    be.lock().unwrap().offline = true;
    let before = be.lock().unwrap().requests;
    tokio::time::sleep(Duration::from_secs(10 * 60)).await;
    let tried = be.lock().unwrap().requests - before;
    assert!((4..=8).contains(&tried), "15 s, 30 s, 1 min, 2 min, 5 min apart — not forty polls: {tried}");
    be.lock().unwrap().offline = false;
    tokio::time::sleep(Duration::from_secs(11 * 60)).await;
    assert_eq!(status_of(&statuses, &key).phase, Phase::Idle);
    cmd_tx.send(EngineCmd::Shutdown).unwrap();
    task.await.unwrap();
}

#[tokio::test(start_paused = true)]
async fn polls_follow_attention() {
    let be = fake_worker();
    let (cmd_tx, task, _statuses, _key, _events, _root) = run_device(device("Alice", &be));
    let polls = |be: &SharedWorker| be.lock().unwrap().polls.len();
    let last_ttl = |be: &SharedWorker| {
        be.lock().unwrap().polls.iter().rev().find_map(|p| match p {
            Some(Beat::Here { ttl, .. }) => Some(*ttl),
            _ => None,
        })
    };
    tokio::time::sleep(Duration::from_secs(1)).await;
    let start = polls(&be);
    tokio::time::sleep(Duration::from_secs(60)).await;
    assert_eq!(polls(&be) - start, 4, "every 15 s while focused and in use");
    assert_eq!(last_ttl(&be), Some(112_500), "a beat holds two and a half beats");

    cmd_tx.send(EngineCmd::Focus(false)).unwrap();
    tokio::time::sleep(Duration::from_secs(16)).await;
    let start = polls(&be);
    tokio::time::sleep(Duration::from_secs(240)).await;
    assert_eq!(polls(&be) - start, 4, "a minute apart in the background");
    assert_eq!(last_ttl(&be), Some(150_000));

    tokio::time::sleep(AWAY_SOON).await;
    let start = polls(&be);
    tokio::time::sleep(POLL_AWAY * 4).await;
    assert_eq!(polls(&be) - start, 4, "five minutes apart once nobody has been here for half an hour");
    assert_eq!(last_ttl(&be), Some(750_000));

    // Away from the last poll by more than a quick poll's gap.
    tokio::time::sleep(Duration::from_secs(30)).await;
    let start = polls(&be);
    cmd_tx.send(EngineCmd::Focus(true)).unwrap();
    tokio::time::sleep(Duration::from_millis(100)).await;
    assert_eq!(polls(&be) - start, 1, "focus catches up at once");
    tokio::time::sleep(POLL_INTERVAL * 2).await;
    assert_eq!(polls(&be) - start, 3, "and is back to every 15 s");
    cmd_tx.send(EngineCmd::Shutdown).unwrap();
    task.await.unwrap();
}

/// Long enough, after the background polls above, for half an hour of
/// nothing to have passed since the device was last used.
const AWAY_SOON: Duration = Duration::from_secs(30 * 60);

#[tokio::test]
async fn a_picture_cannot_be_published() {
    let be = fake_worker();
    let mut a = device("Alice", &be);
    a.write("pic.png", "png\n");
    a.write("page.html", "<p>page</p>\n");
    a.cycle().await;
    let refused = a.publish("pic.png", None).unwrap_err();
    assert_eq!(refused, "Only markdown and html documents can be published.");
    assert!(a.publish("page.html", None).is_ok());
}

/// What changed lately: every section's documents by when their content
/// last changed, newest first, signed by whoever changed them — an agent
/// with whose it is — and a change made here that has not synced yet as
/// this device's own. A move is not a change, and comment files are not
/// documents.
#[tokio::test]
async fn what_changed_lately_is_every_document_newest_first_with_who_changed_it() {
    let be = fake_worker();
    be.lock().unwrap().agents.insert(AGENT.into(), "Grok bot".into());
    let mut a = device("Alice", &be);
    a.write("old.md", "# Old\n");
    a.write("old.meta.jsonl", "");
    a.cycle().await;
    std::thread::sleep(std::time::Duration::from_millis(5));
    a.write("plan.md", "# Plan\n");
    a.cycle().await;
    let plan = fid_at(&be, "plan.md");
    std::thread::sleep(std::time::Duration::from_millis(5));
    worker_writes(&be, |tx| tx.write(&plan, "plan.md", "# Plan\n\nThe agent's words.\n"));
    a.cycle().await;

    let recent = a.engine.recent(50);
    let paths: Vec<&str> = recent.files.iter().map(|f| f.path.as_str()).collect();
    assert_eq!(paths, ["Library/plan.md", "Library/old.md"], "newest first, and no comment file");
    let top = &recent.files[0];
    assert_eq!((top.by.as_str(), top.rev, top.file_id.as_deref()), (AGENT, 2, Some(plan.as_str())));
    assert_eq!(top.hash.as_deref(), Some(hash16(b"# Plan\n\nThe agent's words.\n").as_str()));
    assert_eq!(top.made_by.as_deref(), Some(ADA), "made by its first write's person, whoever changed it last");
    assert!(top.made.is_some_and(|made| made < top.mtime));
    assert_eq!(recent.files[1].rev, 1, "made and never changed");
    assert_eq!(recent.me.as_deref(), Some(ADA));
    let bot = recent.people.iter().find(|p| p.id == AGENT).expect("the agent is in the directory");
    assert_eq!((bot.name.as_str(), bot.person.as_deref()), ("Grok bot", Some(ADA)), "named, with whose it is");
    assert!(recent.people.iter().any(|p| p.id == ADA && p.person.is_none()));

    // Typed here and not synced yet: this device's, at the file's own time.
    std::thread::sleep(std::time::Duration::from_millis(5));
    a.write("old.md", "# Old\n\nEdited here.\n");
    a.write("new.md", "# New\n");
    let recent = a.engine.recent(50);
    let mine: Vec<(&str, &str, Option<&str>, u64)> =
        recent.files.iter().take(2).map(|f| (f.path.as_str(), f.by.as_str(), f.hash.as_deref(), f.rev)).collect();
    assert!(mine.contains(&("Library/new.md", ADA, None, 0)), "a new file no manifest carries: {:?}", mine);
    assert!(mine.contains(&("Library/old.md", ADA, None, 1)), "an edit not synced yet: {:?}", mine);
    let new = recent.files.iter().find(|f| f.path == "Library/new.md").unwrap();
    assert_eq!((new.made, new.made_by.as_deref()), (Some(new.mtime), Some(ADA)), "made here: its time on disk, this device's person");
    assert_eq!(a.engine.recent(1).files.len(), 1, "at most the limit");

    // A rename moves it, and changes nothing about when it last changed.
    a.cycle().await;
    let before = a.engine.recent(50).files.into_iter().find(|f| f.path == "Library/plan.md").unwrap();
    a.rename("plan.md", "Plans/plan.md");
    a.cycle().await;
    let moved = a.engine.recent(50).files.into_iter().find(|f| f.path == "Library/Plans/plan.md").expect("moved");
    assert_eq!((moved.mtime, moved.by.as_str()), (before.mtime, AGENT), "a move is not an edit: when and who stay");
    assert_eq!((moved.made, moved.made_by), (before.made, before.made_by), "nor a making");

    // A document's automatic tags: its markdown's and its html's, under each.
    std::thread::sleep(std::time::Duration::from_millis(5));
    a.write("Plans/plan.html", "<h1>Plan</h1>");
    a.cycle().await;
    let facts = a.engine.facts();
    let note = &facts["Library/Plans/plan.md"];
    assert_eq!(facts["Library/Plans/plan.html"], *note, "one document");
    assert_eq!((note.created, note.created_by.as_deref()), (moved.made, Some(ADA)), "made when its first file was");
    let html = a.engine.recent(50).files.into_iter().find(|f| f.path == "Library/Plans/plan.html").unwrap();
    assert_eq!((note.edited, note.edited_by.as_deref()), (Some(html.mtime), Some(ADA)), "changed when its last was");
    assert!(!facts.contains_key("Library/old.meta.jsonl"), "comments are no document");

    // Asked of one document, the same — with what was typed a moment ago.
    assert_eq!(a.engine.facts_at("Library/Plans/plan.md").as_ref(), Some(note));
    assert_eq!(a.engine.facts_at("Library/Plans/plan.html").as_ref(), Some(note));
    assert_eq!(a.engine.facts_at("Library/old.md").as_ref(), Some(&facts["Library/old.md"]));
    std::thread::sleep(std::time::Duration::from_millis(5));
    a.write("Plans/plan.md", "# Plan\n\nTyped just now.\n");
    let now = a.engine.facts_at("Library/Plans/plan.md").unwrap();
    assert_eq!((now.created, now.edited_by.as_deref()), (note.created, Some(ADA)));
    assert!(now.edited > note.edited, "at its time on disk");
    a.write("unsent.md", "# Unsent\n");
    assert_eq!(a.engine.facts_at("Library/unsent.md").unwrap().created_by.as_deref(), Some(ADA), "one no list carries yet");
    assert!(a.engine.facts_at("Library/nothing.md").is_none());
}

/// `cloud_documents`: every document on this device, in every section, by
/// path: a note's rendition and sidecar are the note's, a file that is not
/// a document is not listed, and one no manifest carries yet has no id.
#[tokio::test]
async fn the_documents_a_link_can_lead_to_are_every_sections_with_their_ids() {
    let be = fake_worker();
    let mut alice = person(&be, "Alice").await;
    alice.sync().await;
    let finance = shared_folder(&mut alice, "Finance").await;
    alice.write("GTM/launch-plan.md", "# Launch\n");
    alice.write("GTM/launch-plan.html", "<h1>Launch</h1>");
    alice.write("GTM/launch-plan.meta.jsonl", "{\"doklin\":\"meta\",\"v\":1}\n");
    alice.write("GTM/page.html", "<p>a page</p>");
    alice.write("GTM/chart.png", "png");
    alice.write("My files/Finance/budget.md", "the numbers\n");
    alice.sync().await;
    alice.write("GTM/new.md", "not synced yet\n");

    let docs = alice.engine.documents();
    let rows: Vec<(&str, bool, Option<&str>)> =
        docs.iter().map(|d| (d.path.as_str(), d.file_id.is_some(), d.section.as_deref())).collect();
    assert_eq!(
        rows,
        [
            ("Library/GTM/launch-plan.md", true, None),
            ("Library/GTM/new.md", false, None),
            ("Library/GTM/page.html", true, None),
            ("My files/Finance/budget.md", true, Some(finance.as_str())),
        ]
    );
    let launch = docs[0].file_id.clone().unwrap();
    assert_eq!(alice.engine.follow(None, &launch).as_deref(), Some("Library/GTM/launch-plan.md"), "the id the engine follows");
}

/// `cloud_linkers`: the notes on this device that link to a document, from
/// every section — by the record a note's sidecar files, and with none by
/// the path, within a section or into Library — whether or not they have
/// synced yet.
#[tokio::test]
async fn the_notes_that_link_to_a_document_are_read_off_every_section() {
    let be = fake_worker();
    let mut alice = person(&be, "Alice").await;
    alice.sync().await;
    shared_folder(&mut alice, "Finance").await;
    alice.write("GTM/launch-plan.md", "# Launch\n");
    alice.write("GTM/launch-plan.html", "<h1>Launch</h1>");
    alice.write("My files/mine.md", "mine\n");
    alice.sync().await;
    let docs = alice.engine.documents();
    let launch = docs.iter().find(|d| d.path == "Library/GTM/launch-plan.md").and_then(|d| d.file_id.clone()).unwrap();

    // By its path, beside it in Library; by its record, under a path it no
    // longer has; and from something shared, by the path of its html.
    alice.write("Roadmap/q1.md", "See [the plan](../GTM/launch-plan.md#friday).\n");
    alice.write("My files/old.md", "[launch](../Library/Old/launch.md)\n");
    alice.write(
        "My files/old.meta.jsonl",
        &format!("{{\"doklin\":\"meta\",\"v\":1}}\n{{\"t\":\"link\",\"id\":\"../Library/Old/launch.md\",\"file\":\"{launch}\"}}\n"),
    );
    alice.write("My files/Finance/budget.md", "[the page](../../Library/GTM/launch-plan.html) and [mine](../mine.md)\n");

    let cache = crate::links::Cache::default();
    let root = alice.root.path().to_string_lossy().to_string();
    let asked = alice.engine.linkers_ask("Library/GTM/launch-plan.md").expect("a document of Library");
    assert!(asked.files.len() == 2 && asked.files.contains(&launch), "its markdown's id and its html's: {:?}", asked.files);
    assert_eq!(
        crate::links::linkers(&cache, &root, &asked),
        ["Library/Roadmap/q1.md", "My files/Finance/budget.md", "My files/old.md"]
    );

    // A path out of something shared into a My files is not followed: whose
    // My files that is depends on who reads the note.
    let mine = alice.engine.linkers_ask("My files/mine.md").expect("a document of My files");
    assert_eq!(crate::links::linkers(&cache, &root, &mine), Vec::<String>::new());
    assert!(alice.engine.linkers_ask("stray.md").is_none(), "the workspace's top is in no section");
}

/* ---------- One copy of a workspace a device ---------- */

/// The app, as far as a command run on a whole `Core` needs one: nothing is
/// drawn and no folder is open.
struct QuietHost;

impl crate::Host for QuietHost {
    fn emit(&self, _event: &str, _payload: serde_json::Value) {}
    fn open_folders(&self) -> BTreeSet<String> {
        BTreeSet::new()
    }
    fn write_file(&self, path: &Path, bytes: &[u8]) -> Result<(), String> {
        std::fs::write(path, bytes).map_err(|e| e.to_string())
    }
    fn trash(&self, _path: &Path) -> Result<(), String> {
        Err("no trash here".into())
    }
}

/// A worker that refuses every sign-in, as a domain does one it has
/// forgotten. On a loopback address, which the engine speaks plain http to.
fn refusing_worker() -> String {
    use std::io::{Read, Write};
    let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    let endpoint = format!("http://{}", listener.local_addr().unwrap());
    std::thread::spawn(move || {
        for stream in listener.incoming() {
            let Ok(mut stream) = stream else { continue };
            let mut buf = [0u8; 8192];
            let _ = stream.read(&mut buf);
            let body = r#"{"error":"unauthorized"}"#;
            let _ = write!(
                stream,
                "HTTP/1.1 401 Unauthorized\r\ncontent-type: application/json\r\ncontent-length: {}\r\nconnection: close\r\n\r\n{}",
                body.len(),
                body
            );
        }
    });
    endpoint
}

/// A loopback address nothing answers on: the engine hears it offline.
fn silent_endpoint() -> String {
    let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    format!("http://{}", listener.local_addr().unwrap())
}

/// A Mac whose cloud.json already has `endpoint`'s workspace, called
/// company-os, in `root` — its engine started, as at boot.
fn mac_holding(data: &Path, root: &str, endpoint: &str) -> Arc<crate::Core> {
    let mut file = CloudFile::default();
    file.upsert(WorkspaceEntry {
        root: root.into(),
        domain: super::config::domain_of(endpoint).unwrap(),
        endpoint: endpoint.into(),
        ws_id: "w-1".into(),
        name: "company-os".into(),
        token: "a sign-in from before".into(),
    });
    write_cloud_file(data, &file, None).unwrap();
    let core = crate::Core::new(crate::Setup {
        data_dir: data.to_path_buf(),
        home: None,
        join_dir: Some(data.join("joined")),
        anchor: None,
        client: "test".into(),
        device_name: "Ada's Mac".into(),
        device_kind: "Mac".into(),
        watch: false,
        runtime: tokio::runtime::Handle::current(),
        host: Arc::new(QuietHost),
    });
    super::init(&core);
    core
}

/// What a device holds is listed the moment its engine starts — syncing,
/// before its domain has answered anything — so a phone opening shows its
/// workspace rather than the screen for joining one. Nothing the domain
/// says is assumed meanwhile, and what it says, once heard, is the phase.
#[tokio::test(flavor = "multi_thread")]
async fn a_held_workspace_is_listed_before_its_domain_answers() {
    // Takes the connection, never answers.
    let quiet = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    let data = tempfile::tempdir().unwrap();
    let root = tempfile::tempdir().unwrap();
    let root_str = root.path().to_string_lossy().to_string();
    let core = mac_holding(data.path(), &root_str, &format!("http://{}", quiet.local_addr().unwrap()));
    let listed = super::cloud_status(&core).unwrap().all;
    assert_eq!(listed.len(), 1);
    assert_eq!(
        (listed[0].root.as_str(), listed[0].name.as_str(), listed[0].phase),
        (root_str.as_str(), "company-os", Phase::Syncing)
    );
    assert!(listed[0].me_id.is_none() && listed[0].can.is_empty() && listed[0].worker_version.is_none());

    // A domain that isn't there: offline, not syncing for ever.
    let data = tempfile::tempdir().unwrap();
    let root = tempfile::tempdir().unwrap();
    let root_str = root.path().to_string_lossy().to_string();
    let core = mac_holding(data.path(), &root_str, &silent_endpoint());
    let phase = || super::cloud_status(&core).unwrap().all.into_iter().find(|s| s.root == root_str).map(|s| s.phase);
    for _ in 0..200 {
        if phase() == Some(Phase::Offline) {
            break;
        }
        tokio::time::sleep(Duration::from_millis(25)).await;
    }
    assert_eq!(phase(), Some(Phase::Offline));
}

/// A link to a page this Mac holds opens at once, whatever its engine is
/// busy with: here its first contact, with a domain that takes the request
/// and never answers, as a slow one does for seconds. Only a page that isn't
/// here waits on the engine, which asks the domain for it first.
#[tokio::test(flavor = "multi_thread")]
async fn a_link_to_a_held_page_is_found_while_the_engine_waits_on_its_domain() {
    // Takes the connection, never answers.
    let quiet = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    let endpoint = format!("http://{}", quiet.local_addr().unwrap());
    let data = tempfile::tempdir().unwrap();
    let root = tempfile::tempdir().unwrap();
    let root_str = root.path().to_string_lossy().to_string();
    // What this Mac synced when it last ran: Library/Plans/q3.md.
    std::fs::create_dir_all(root.path().join("Library/Plans")).unwrap();
    std::fs::write(root.path().join("Library/Plans/q3.md"), "the plan\n").unwrap();
    let mut state = super::unit::WorkspaceState::default();
    let synced = super::unit::FileState { path: "Plans/q3.md".into(), rev: 1, hash: hash16(b"the plan\n"), size: 9, mtime_ms: 0 };
    state.files.insert("f-q3".into(), synced);
    let state_dir = super::config::state_dir(data.path(), "w-1");
    std::fs::create_dir_all(&state_dir).unwrap();
    super::scan::write_json(&state_dir.join("state.json"), &state).unwrap();
    let core = mac_holding(data.path(), &root_str, &endpoint);

    let domain = super::config::domain_of(&endpoint).unwrap();
    let link = |file: &str| format!("https://doklin.cc/open#d={}&w=w-1&f={}", domain, file);
    let held = root.path().join("Library/Plans/q3.md").to_string_lossy().to_string();
    let target = super::cloud_link_target(&core, link("f-q3")).unwrap();
    assert_eq!((target.root.as_deref(), target.path.as_deref()), (Some(root_str.as_str()), Some(held.as_str())));
    let found = tokio::time::timeout(Duration::from_secs(2), super::cloud_follow_link(&core, link("f-q3")))
        .await
        .expect("found without waiting on the domain");
    assert_eq!(found.as_deref(), Ok(held.as_str()));

    // One this Mac doesn't hold is asked of the engine, still waiting on
    // its domain: nothing yet.
    let missing = super::cloud_link_target(&core, link("f-not-here")).unwrap();
    assert_eq!((missing.root.as_deref(), missing.path), (Some(root_str.as_str()), None));
    assert!(tokio::time::timeout(Duration::from_millis(300), super::cloud_follow_link(&core, link("f-not-here"))).await.is_err());
}

/// A Drive file's link (its `f` starts `d-`) names the file and never a
/// path, so the app opens it in the Drive; followed as a page's it is
/// refused at once, in words. Its Copy link is made from what this device
/// knows, asking nobody.
#[tokio::test(flavor = "multi_thread")]
async fn a_drive_files_link_names_the_file_and_is_never_followed_as_a_page() {
    // Takes the connection, never answers.
    let quiet = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    let endpoint = format!("http://{}", quiet.local_addr().unwrap());
    let data = tempfile::tempdir().unwrap();
    let root = tempfile::tempdir().unwrap();
    let root_str = root.path().to_string_lossy().to_string();
    let core = mac_holding(data.path(), &root_str, &endpoint);
    let domain = super::config::domain_of(&endpoint).unwrap();

    let made = super::cloud_drive_copy_link(&core, root_str.clone(), "s-1a2b3c4d".into(), "d-0a1b2c3d4e5f".into(), Some(3)).unwrap();
    let super::drive::Told::Done(made) = made else { panic!("a link") };
    let link = super::link::PageLink::parse(&made.url).expect("a link");
    assert_eq!((link.ws_id.as_str(), link.space.as_deref(), link.file.as_str(), link.version), ("w-1", Some("s-1a2b3c4d"), "d-0a1b2c3d4e5f", Some(3)));
    assert_eq!(link.domain, domain);
    let newest = super::cloud_drive_copy_link(&core, root_str.clone(), String::new(), "d-0a1b2c3d4e5f".into(), None).unwrap();
    let super::drive::Told::Done(newest) = newest else { panic!("a link") };
    assert_eq!(newest.url, format!("https://doklin.cc/open#d={}&w=w-1&f=d-0a1b2c3d4e5f", domain.replace(':', "%3A")));
    assert!(super::cloud_drive_copy_link(&core, root_str.clone(), String::new(), "f-q3".into(), None).is_err(), "a document has no Drive link");

    let target = super::cloud_link_target(&core, made.url.clone()).unwrap();
    assert_eq!((target.root.as_deref(), target.path.as_deref()), (Some(root_str.as_str()), None));
    let drive = target.drive.expect("the Drive file");
    assert_eq!((drive.space.as_str(), drive.file.as_str(), drive.version), ("s-1a2b3c4d", "d-0a1b2c3d4e5f", Some(3)));
    let said = serde_json::to_value(super::cloud_link_target(&core, newest.url.clone()).unwrap()).unwrap();
    assert_eq!(said["drive"], serde_json::json!({ "space": "", "file": "d-0a1b2c3d4e5f", "version": null }));
    let followed = tokio::time::timeout(Duration::from_secs(2), super::cloud_follow_link(&core, made.url.clone())).await;
    assert_eq!(followed.expect("refused at once"), Err(super::DRIVE_LINK.to_string()));
    let awaited = tokio::time::timeout(Duration::from_secs(2), super::cloud_await_link(&core, made.url.clone())).await;
    assert_eq!(awaited.expect("refused at once"), Err(super::DRIVE_LINK.to_string()));
    // A page's link names no Drive file.
    let page = super::cloud_link_target(&core, format!("https://doklin.cc/open#d={}&w=w-1&f=f-q3", domain)).unwrap();
    assert_eq!(page.drive, None);
}

/// A domain that answers who is here (`/api/meta`) and the Notifications
/// list at once, and takes every other request without ever answering, as
/// a slow one does for seconds: an engine's first pass there never ends.
/// Counts the requests it holds.
fn domain_answering_only_notifications(held: Arc<std::sync::atomic::AtomicUsize>) -> String {
    use std::io::{Read, Write};
    let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    let endpoint = format!("http://{}", listener.local_addr().unwrap());
    let meta = format!(
        r#"{{"version":{MINIMUM_WORKER},"you":{{"role":"member","can":[],"tokenId":"t-1","memberId":"m-ada","name":"Ada"}},"people":[{{"id":"m-ada","name":"Ada"}},{{"id":"m-cy","name":"Cy"}}]}}"#
    );
    let page = r#"{"notifications":[{"id":"n-0123456789abcdef","kind":"mention","actor":"m-cy","space":"","file":"f-q3","at":1700000000000,"read":false}],"unread":1}"#;
    std::thread::spawn(move || {
        let mut kept = Vec::new();
        for stream in listener.incoming() {
            let Ok(mut stream) = stream else { continue };
            // The head, and whatever body it says follows.
            let mut got = Vec::new();
            let mut buf = [0u8; 8192];
            let head_end = loop {
                let n = stream.read(&mut buf).unwrap_or(0);
                if n == 0 {
                    break None;
                }
                got.extend_from_slice(&buf[..n]);
                if let Some(at) = got.windows(4).position(|w| w == b"\r\n\r\n") {
                    break Some(at + 4);
                }
            };
            let Some(head_end) = head_end else { continue };
            let head = String::from_utf8_lossy(&got[..head_end]).to_string();
            let length: usize = head
                .lines()
                .find_map(|line| line.to_ascii_lowercase().strip_prefix("content-length:").map(|n| n.trim().parse().unwrap_or(0)))
                .unwrap_or(0);
            while got.len() < head_end + length {
                let n = stream.read(&mut buf).unwrap_or(0);
                if n == 0 {
                    break;
                }
                got.extend_from_slice(&buf[..n]);
            }
            let line = head.lines().next().unwrap_or_default().to_string();
            let body = if line.starts_with("GET /api/meta ") {
                meta.clone()
            } else if line.starts_with("GET /api/notifications ") {
                page.to_string()
            } else if line.starts_with("POST /api/notifications/read ") {
                r#"{"unread":0}"#.to_string()
            } else {
                held.fetch_add(1, Ordering::SeqCst);
                kept.push(stream);
                continue;
            };
            let _ = write!(
                stream,
                "HTTP/1.1 200 OK\r\ncontent-type: application/json\r\ncontent-length: {}\r\nconnection: close\r\n\r\n{}",
                body.len(),
                body
            );
        }
    });
    endpoint
}

/// The Notifications list is read, named and marked at once, whatever the
/// workspace's engine is busy with: here its first pass, with a domain that
/// takes the pass's requests and never answers, as a slow one does for
/// seconds. A list that asked the engine's task waited out the whole pass
/// before its own request went.
#[tokio::test(flavor = "multi_thread")]
async fn the_notifications_list_never_waits_on_the_engines_pass() {
    let held = Arc::new(std::sync::atomic::AtomicUsize::new(0));
    let endpoint = domain_answering_only_notifications(held.clone());
    let data = tempfile::tempdir().unwrap();
    let root = tempfile::tempdir().unwrap();
    let root_str = root.path().to_string_lossy().to_string();
    // What this Mac synced when it last ran: Library/Plans/q3.md.
    std::fs::create_dir_all(root.path().join("Library/Plans")).unwrap();
    std::fs::write(root.path().join("Library/Plans/q3.md"), "the plan\n").unwrap();
    let mut state = super::unit::WorkspaceState::default();
    let synced = super::unit::FileState { path: "Plans/q3.md".into(), rev: 1, hash: hash16(b"the plan\n"), size: 9, mtime_ms: 0 };
    state.files.insert("f-q3".into(), synced);
    let state_dir = super::config::state_dir(data.path(), "w-1");
    std::fs::create_dir_all(&state_dir).unwrap();
    super::scan::write_json(&state_dir.join("state.json"), &state).unwrap();
    let core = mac_holding(data.path(), &root_str, &endpoint);

    // The engine has heard who is here, and is in its pass, waiting.
    for _ in 0..200 {
        if held.load(Ordering::SeqCst) > 0 {
            break;
        }
        tokio::time::sleep(Duration::from_millis(25)).await;
    }
    assert!(held.load(Ordering::SeqCst) > 0, "the engine's pass is waiting on its domain");

    let page = tokio::time::timeout(Duration::from_secs(2), super::cloud_notifications(&core, root_str.clone(), None))
        .await
        .expect("the list answers without waiting on the pass")
        .unwrap();
    assert_eq!(page.unread, 1);
    let row = &page.items[0];
    assert_eq!(row.text, "Cy mentioned you in “q3”", "named from what the engine last wrote down");
    assert_eq!(row.path.as_deref(), Some("Library/Plans/q3.md"));
    let held = super::cloud_notifications_held(&core, root_str.clone()).unwrap();
    assert_eq!(held.as_ref(), Some(&page), "what the list shows the next time it opens");
    let unread = || super::cloud_status(&core).unwrap().all.into_iter().find(|s| s.root == root_str).map(|s| s.notifications.unread);
    assert_eq!(unread(), Some(1), "the status has the page's count at once");

    let left = tokio::time::timeout(Duration::from_secs(2), super::cloud_notifications_read(&core, root_str.clone(), None))
        .await
        .expect("marking read doesn't wait on the pass either")
        .unwrap();
    assert_eq!(left, 0);
    assert_eq!(unread(), Some(0), "and the status says so at once");
}

#[tokio::test(flavor = "multi_thread")]
async fn a_device_never_trades_a_code_or_a_key_for_a_domain_it_already_holds() {
    let endpoint = refusing_worker();
    let data = tempfile::tempdir().unwrap();
    let root = tempfile::tempdir().unwrap();
    let root_str = root.path().to_string_lossy().to_string();
    let core = mac_holding(data.path(), &root_str, &endpoint);

    // The old copy's engine asks the domain, and hears its sign-in refused.
    let phase = || super::cloud_status(&core).unwrap().all.into_iter().find(|s| s.root == root_str).map(|s| s.phase);
    for _ in 0..200 {
        if phase() == Some(Phase::Revoked) {
            break;
        }
        tokio::time::sleep(Duration::from_millis(25)).await;
    }
    assert_eq!(phase(), Some(Phase::Revoked));

    // What the wizard asks first: where the copy is, and that it has stopped.
    let held = super::cloud_held(&core, format!("{}/", endpoint)).unwrap().expect("this Mac holds the domain");
    assert_eq!((held.root.as_str(), held.name.as_str()), (root_str.as_str(), "company-os"));
    assert!(!held.syncs, "a copy whose sign-in is refused doesn't sync");
    assert!(super::cloud_held(&core, "https://other.example.com".into()).unwrap().is_none());
    assert!(super::cloud_held(&core, "not an address".into()).unwrap().is_none());

    // Neither trade goes out — a redeem that did would hear the refusal and
    // say so — and each says that what it would have spent still works.
    let code = super::cloud_redeem(&core, endpoint.clone(), "dkln-K7QM2-9XVR4-8TBHN-3WGYD".into()).await.unwrap_err();
    assert!(code.starts_with("This Mac already syncs company-os from 127.0.0.1:"), "{}", code);
    assert!(code.ends_with("Stop syncing it here first — the code hasn't been used, so it still works."), "{}", code);
    let key = super::cloud_recover(&core, endpoint.clone(), "k".repeat(64), "ada@example.com".into(), None)
        .await
        .unwrap_err();
    assert!(key.ends_with("the key hasn't been used, so it still works."), "{}", key);

    // Disconnected, the domain is free to trade for again: this time the
    // redeem goes out, and the worker's refusal is what comes back.
    super::cloud_disconnect(&core, root_str.clone()).await.unwrap();
    assert!(super::cloud_held(&core, endpoint.clone()).unwrap().is_none());
    let traded = super::cloud_redeem(&core, endpoint, "dkln-K7QM2-9XVR4-8TBHN-3WGYD".into()).await.unwrap_err();
    assert!(traded.starts_with("that code doesn't work"), "{}", traded);
}

/// `cloud_linkers` asks the domain nothing, and answers for a folder that
/// doesn't sync too: there every link goes by its path.
#[tokio::test(flavor = "multi_thread")]
async fn who_links_to_a_document_is_answered_offline_and_in_a_folder_that_doesnt_sync() {
    let data = tempfile::tempdir().unwrap();
    let root = tempfile::tempdir().unwrap();
    let root_str = root.path().to_string_lossy().to_string();
    let core = mac_holding(data.path(), &root_str, &silent_endpoint());
    let put = |dir: &Path, rel: &str, text: &str| {
        std::fs::create_dir_all(dir.join(rel).parent().unwrap()).unwrap();
        std::fs::write(dir.join(rel), text).unwrap();
    };
    let at = |dir: &Path, rel: &str| dir.join(rel).to_string_lossy().to_string();

    put(root.path(), "Library/plan.md", "# Plan\n");
    put(root.path(), "Library/notes/a.md", "[plan](../plan.md)\n");
    put(root.path(), "stray.md", "in no section\n");
    put(root.path(), "Library/b.md", "[stray](../stray.md)\n");
    let found = super::cloud_linkers(&core, root_str.clone(), at(root.path(), "Library/plan.md")).await.unwrap();
    assert_eq!(found, ["Library/notes/a.md"]);
    let stray = super::cloud_linkers(&core, root_str.clone(), at(root.path(), "stray.md")).await.unwrap();
    assert_eq!(stray, Vec::<String>::new(), "a document in no section");

    let plain = tempfile::tempdir().unwrap();
    let plain_str = plain.path().to_string_lossy().to_string();
    put(plain.path(), "plan.md", "# Plan\n");
    put(plain.path(), "notes/a.md", "[plan](../plan.md)\n");
    put(plain.path(), "notes/b.md", "[plan](plan.md)\n");
    let found = super::cloud_linkers(&core, plain_str.clone(), at(plain.path(), "plan.md")).await.unwrap();
    assert_eq!(found, ["notes/a.md"]);
    assert!(super::cloud_linkers(&core, plain_str, at(root.path(), "stray.md")).await.is_err(), "not in that folder");
}

/// The app moved a document, and the engine says what writing the links
/// around it reads: the file each path names as this device last synced it,
/// so what moved is found before a pass and after one, and the notes other
/// devices are editing, which are left. The walk asks the domain nothing.
/// While something shared is on the move there is nothing to read: a pass
/// says where it sits.
#[tokio::test]
async fn a_move_in_the_app_writes_the_links_around_it() {
    let be = fake_worker();
    let mut alice = person(&be, "Alice").await;
    let mut bob = person(&be, "Bob").await;
    alice.sync().await;
    alice.write("GTM/launch-plan.md", "# Launch\n");
    alice.write("Roadmap/q1.md", "[launch-plan](../GTM/launch-plan.md)\n");
    alice.write("Roadmap/q2.md", "[launch-plan](../GTM/launch-plan.md)\n");
    alice.sync().await;
    bob.sync().await;
    let fid = fid_at(&be, "GTM/launch-plan.md");
    // Bob is editing q2.
    open(&mut bob, "Roadmap/q2.md");
    bob.engine.poll_for_test().await;
    alice.engine.poll_for_test().await;

    alice.move_in_app("GTM/launch-plan.md", "GTM/launch.md");
    let moves = [("Library/GTM/launch-plan.md".to_string(), "Library/GTM/launch.md".to_string())];
    let ask = alice.engine.links_moved_ask(&moves).expect("nothing shared moved");
    assert_eq!(ask.ids.get("library/gtm/launch-plan.md"), Some(&fid), "where it was, until a pass goes through");
    assert!(ask.held.contains("library/roadmap/q2.md"));
    let cache = crate::links::Cache::default();
    let did = crate::links::moved::rewrite(&cache, "/ws", &ask, &|_| {});
    assert_eq!((did.written.as_slice(), did.failed.len()), (["Library/Roadmap/q1.md".to_string()].as_slice(), 0));
    assert_eq!(alice.read("Roadmap/q1.md").as_deref(), Some("[launch](../GTM/launch.md)\n"));
    assert_eq!(crate::sidecar::links_of(&alice.read("Roadmap/q1.meta.jsonl").unwrap()), [("../GTM/launch.md".to_string(), fid.clone())]);
    assert_eq!(alice.read("Roadmap/q2.md").as_deref(), Some("[launch-plan](../GTM/launch-plan.md)\n"), "Bob's to save");

    // The pass that takes the move also takes what was written, as any edit.
    alice.sync().await;
    assert_eq!(fid_at(&be, "GTM/launch.md"), fid, "renamed, the same file");
    let ask = alice.engine.links_moved_ask(&moves).expect("nothing shared moved");
    assert_eq!(ask.ids.get("library/gtm/launch.md"), Some(&fid), "and where it is, after one");
    assert_eq!(crate::links::moved::rewrite(&cache, "/ws", &ask, &|_| {}), Default::default(), "nothing is left to write");
    bob.sync().await;
    assert_eq!(bob.read("Roadmap/q1.md").as_deref(), Some("[launch](../GTM/launch.md)\n"));

    // A share on the move: where it sits is the next pass's to say.
    shared_folder(&mut alice, "Finance").await;
    alice.move_in_app("My files/Finance", "My files/Money");
    let moves = [("My files/Finance".to_string(), "My files/Money".to_string())];
    assert!(alice.engine.links_moved_ask(&moves).is_none());
    alice.sync().await;
    assert!(alice.engine.links_moved_ask(&moves).is_some(), "settled");
}

#[tokio::test(flavor = "multi_thread")]
async fn a_held_copy_whose_folder_is_gone_has_stopped() {
    let endpoint = silent_endpoint();
    let data = tempfile::tempdir().unwrap();
    let root = tempfile::tempdir().unwrap();
    let root_str = root.path().to_string_lossy().to_string();
    let core = mac_holding(data.path(), &root_str, &endpoint);

    let held = super::cloud_held(&core, endpoint.clone()).unwrap().expect("held");
    assert!(held.syncs, "in its folder, and only offline: it syncs again when the domain answers");
    drop(root);
    let held = super::cloud_held(&core, endpoint).unwrap().expect("still held");
    assert!(!held.syncs, "its folder is gone");
}

/* ---------- The Library layout ---------- */

fn set_layout(root: &Path, layout: Option<&str>) {
    let marker = read_marker(root).expect("a marker");
    write_marker(root, &Marker { layout: layout.map(String::from), ..marker }).unwrap();
}

/// Every file under `dir`, hidden ones too, relative to it and sorted.
fn tree(dir: &Path) -> Vec<String> {
    fn walk(base: &Path, at: &Path, out: &mut Vec<String>) {
        for entry in std::fs::read_dir(at).unwrap().flatten() {
            let path = entry.path();
            if path.is_dir() {
                walk(base, &path, out);
            } else {
                out.push(path.strip_prefix(base).unwrap().to_string_lossy().to_string());
            }
        }
    }
    let mut out = Vec::new();
    walk(dir, dir, &mut out);
    out.sort();
    out
}

/// A connected folder before its move into Library: shared files at
/// its top beside `My files/`, `Shared with me/` and hidden folders, and the
/// version store at its root.
fn folder_before_library(data: &Path) -> tempfile::TempDir {
    let tmp = tempfile::tempdir().unwrap();
    let root = tmp.path();
    for (rel, text) in [
        ("notes.md", "notes\n"),
        ("Projects/plan.md", "plan\n"),
        ("node_modules/x/readme.md", "ignored, and still the section's own\n"),
        (".git/HEAD", "ref: refs/heads/main\n"),
        (".obsidian/app.json", "{}\n"),
        ("My files/diary.md", "mine\n"),
        ("Shared with me/Finance/budget.md", "ours\n"),
    ] {
        let abs = root.join(rel);
        std::fs::create_dir_all(abs.parent().unwrap()).unwrap();
        std::fs::write(abs, text).unwrap();
    }
    write_marker(root, &Marker { domain: "notes.example.com".into(), ws_id: "w-test".into(), layout: None }).unwrap();
    let store = crate::versions::store_for_root(data, root);
    let mut index = store.read_index();
    index.snapshots.push(SnapshotRow { ts: 1_700_000_000_000, reason: Reason::Seed, files: 2, ..Default::default() });
    store.write_index(&index).unwrap();
    tmp
}

/// Library's version store, in the workspace the folders of these tests are.
fn librarys_store(data: &Path, root: &Path) -> crate::versions::store::Store {
    crate::versions::store_for_section(data, "w-test", "", &root.join("Library"), &Reach::default())
}

/// The whole move on a folder nothing is watching, as connect and resume
/// run it (`begin`, then `finish`).
fn move_folder(root: &Path, data: &Path) -> Result<(), String> {
    if super::layout::begin(root)? {
        super::layout::finish(root, data)?;
    }
    Ok(())
}

/// What the move leaves, whatever it started from.
fn assert_moved(root: &Path, data: &Path) {
    let top: BTreeSet<String> =
        std::fs::read_dir(root).unwrap().flatten().map(|e| e.file_name().to_string_lossy().to_string()).collect();
    assert_eq!(
        top,
        [".doklin", ".git", ".obsidian", "Library", "My files", "Shared with me"].map(String::from).into(),
        "hidden entries and the other two sections stay where they were"
    );
    let library: Vec<String> = tree(&root.join("Library"));
    assert_eq!(library, ["Projects/plan.md", "node_modules/x/readme.md", "notes.md"]);
    assert_eq!(tree(&root.join("My files")), ["diary.md"]);
    assert_eq!(tree(&root.join(".git")), ["HEAD"]);
    assert_eq!(read_marker(root).unwrap().layout.as_deref(), Some(super::layout::MY_FILES));
    assert!(!root.join(".doklin/moving-into-library").exists());
    let old = crate::versions::store_for_root(data, root);
    assert!(!old.dir.exists(), "the folder's root keeps no store of its own");
    let store = librarys_store(data, root);
    let index = store.read_index();
    assert_eq!(index.snapshots.len(), 1, "its history is Library's now");
    assert_eq!(index.root, root.join("Library").to_string_lossy());
}

#[test]
fn the_move_carries_the_shared_section_into_library_and_leaves_the_rest() {
    let data = tempfile::tempdir().unwrap();
    let folder = folder_before_library(data.path());
    move_folder(folder.path(), data.path()).unwrap();
    assert_moved(folder.path(), data.path());
    // Once moved, it stays as it is.
    move_folder(folder.path(), data.path()).unwrap();
    assert_moved(folder.path(), data.path());
}

/// A move that stopped anywhere — a crash, a power cut — finishes from
/// there, and ends in the same folder.
#[test]
fn the_move_finishes_from_wherever_it_stopped() {
    let staging = |root: &Path| root.join(".doklin/moving-into-library");
    let gather_all = |root: &Path| {
        for name in ["notes.md", "Projects", "node_modules"] {
            std::fs::rename(root.join(name), staging(root).join(name)).unwrap();
        }
    };
    let stops: [(&str, &dyn Fn(&Path, &Path)); 5] = [
        ("after its folder was made", &|root, _| std::fs::create_dir_all(staging(root)).unwrap()),
        ("after it said it was moving", &|root, _| assert!(super::layout::begin(root).unwrap())),
        ("halfway through the renames", &|root, _| {
            super::layout::begin(root).unwrap();
            std::fs::rename(root.join("notes.md"), staging(root).join("notes.md")).unwrap();
            std::fs::rename(root.join("Projects"), staging(root).join("Projects")).unwrap();
        }),
        ("after Library got its name", &|root, _| {
            super::layout::begin(root).unwrap();
            gather_all(root);
            std::fs::rename(staging(root), root.join("Library")).unwrap();
        }),
        ("after the history was re-keyed", &|root, data| {
            super::layout::begin(root).unwrap();
            gather_all(root);
            std::fs::rename(staging(root), root.join("Library")).unwrap();
            let old = crate::versions::store_for_root(data, root);
            std::fs::rename(&old.dir, librarys_store(data, root).dir).unwrap();
        }),
    ];
    for (when, stop) in stops {
        let data = tempfile::tempdir().unwrap();
        let folder = folder_before_library(data.path());
        stop(folder.path(), data.path());
        move_folder(folder.path(), data.path()).unwrap_or_else(|e| panic!("{when}: {e}"));
        assert_moved(folder.path(), data.path());
    }
}

/// Inside Library the name `Library` is reserved, so a folder that already
/// holds something called that does not move — a shared folder carried in
/// under it would read as deleted — until it is renamed.
#[test]
fn a_folder_that_already_holds_a_library_does_not_move() {
    let data = tempfile::tempdir().unwrap();
    let folder = folder_before_library(data.path());
    let root = folder.path();
    std::fs::create_dir_all(root.join("library")).unwrap();
    std::fs::write(root.join("library/old.md"), "a shared folder of that name\n").unwrap();
    let before = tree(root);

    let refused = move_folder(root, data.path()).unwrap_err();
    assert!(refused.contains("already holds something called “Library”"), "{refused}");
    assert_eq!(tree(root), before, "nothing moved");
    assert_eq!(read_marker(root).unwrap().layout, None, "and it has not begun");
    assert!(refused.contains("Rename it"), "{refused}");

    std::fs::rename(root.join("library"), root.join("Books")).unwrap();
    move_folder(root, data.path()).unwrap();
    assert_eq!(tree(&root.join("Library")), ["Books/old.md", "Projects/plan.md", "node_modules/x/readme.md", "notes.md"]);
}

/// Anything at the top of a moved folder but the sections is in no section:
/// it stays on this device, and an edit to it is nothing to sync.
#[tokio::test]
async fn a_stray_at_the_top_syncs_nowhere() {
    let be = fake_worker();
    let mut a = device("Air", &be);
    a.write("doc.md", "doc\n");
    a.cycle().await;
    let calls = be.lock().unwrap().list_writes;
    std::fs::write(a.root.path().join("stray.md"), "on this Mac only\n").unwrap();
    a.engine.touch_activity("stray.md");
    a.cycle().await;
    assert_eq!(be.lock().unwrap().list_writes, calls);
    assert_eq!(paths(&manifest_of(&be)), ["doc.md"]);
    assert!(a.root.path().join("stray.md").exists());
}

/// `Library/` gone from this device — renamed in Finder, or deleted — is a
/// section to bring back, never a folder whose every file was deleted.
#[tokio::test]
async fn a_missing_library_comes_back_whole() {
    let be = fake_worker();
    let mut a = device("Air", &be);
    a.write("doc.md", "doc\n");
    a.write("notes/n.md", "n\n");
    a.cycle().await;
    let calls = be.lock().unwrap().list_writes;

    std::fs::rename(a.library(), a.root.path().join("Library old")).unwrap();
    a.cycle().await;
    assert_eq!(a.read("doc.md").as_deref(), Some("doc\n"));
    assert_eq!(a.read("notes/n.md").as_deref(), Some("n\n"));
    assert!(a.root.path().join("Library old/doc.md").exists(), "the renamed folder is left where it is");

    std::fs::remove_dir_all(a.library()).unwrap();
    a.cycle().await;
    assert_eq!(a.files(), ["doc.md", "notes/n.md"]);

    assert_eq!(be.lock().unwrap().list_writes, calls, "nothing was deleted for anyone");
    assert!(manifest_of(&be).tombstones.is_empty());

    // A file of that name is in the way: said in a sentence, and what was
    // synced is not forgotten on every pass.
    std::fs::remove_dir_all(a.library()).unwrap();
    std::fs::write(a.root.path().join("Library"), "not a folder\n").unwrap();
    a.cycle().await;
    assert_eq!(a.phase(), Phase::Error);
    assert!(a.status().error.unwrap().contains("isn't a folder"));
    assert!(a._state.path().join("state.json").exists());
    std::fs::remove_file(a.root.path().join("Library")).unwrap();
    a.cycle().await;
    assert_eq!(a.files(), ["doc.md", "notes/n.md"]);
    assert_eq!(be.lock().unwrap().list_writes, calls);
}

/// Inside Library a folder is called what its people like: a section's name
/// is its own only at the top of the workspace.
#[tokio::test]
async fn a_folder_with_a_sections_name_inside_library_is_an_ordinary_folder() {
    let be = fake_worker();
    let mut a = device("Air", &be);
    a.write("doc.md", "doc\n");
    for name in ["Library", "My files", "Shared with me"] {
        std::fs::create_dir_all(a.library().join(name)).unwrap();
        std::fs::write(a.library().join(name).join("x.md"), "x\n").unwrap();
    }
    a.cycle().await;
    assert_eq!(paths(&manifest_of(&be)), ["Library/x.md", "My files/x.md", "Shared with me/x.md", "doc.md"]);
    assert_eq!(space::section_dir("library"), Some("Library"));
    assert_eq!(space::section_dir("Library.md"), None, "a name is a section's as a folder, not as a word");
}

/// A folder that is not in the Library layout is never synced: a later
/// build's layout, or a move that has not finished.
#[tokio::test]
async fn a_folder_not_in_the_library_layout_is_never_synced() {
    let be = fake_worker();
    let mut a = device("Air", &be);
    a.write("doc.md", "doc\n");
    set_layout(a.root.path(), Some("shelves"));
    a.cycle().await;
    assert_eq!(a.phase(), Phase::Error);
    assert!(a.status().error.unwrap().contains("newer version of Doklin"));
    assert!(super::layout::begin(a.root.path()).is_err(), "and this build does not move it");

    // Not moved, or not finished: resuming the folder moves it.
    for layout in [None, Some(super::layout::MOVING)] {
        set_layout(a.root.path(), layout);
        a.cycle().await;
        assert!(a.status().error.unwrap().contains("choose Resume syncing this folder"));
    }
    assert!(manifest_of(&be).files.is_empty());
}

/// A joining device's shared section is its `Library/`, there from the
/// start even when the workspace has nothing in it yet.
#[tokio::test]
async fn join_makes_library_even_for_an_empty_workspace() {
    let be = fake_worker();
    let events: Arc<dyn Events> = Arc::new(Collected::default());
    let alice = Arc::new(FakeRemote::new(&be, "d-alice"));
    bind_domain(&alice, "Notes", "Alice's Mac").await.unwrap();
    let parent = tempfile::tempdir().unwrap();
    let dest = parent.path().join("Notes");
    let state = tempfile::tempdir().unwrap();
    seed_download(&alice, &dest.join(LIBRARY_DIR), state.path(), &events, "n").await.unwrap();
    assert!(dest.join(LIBRARY_DIR).is_dir());
}

/// Which folders keep a version history of their own: every folder but a
/// connected workspace that has begun its move — there each section keeps
/// one, by its own key, wherever its folder is.
#[test]
fn each_section_of_a_moved_workspace_keeps_its_own_history() {
    let tmp = tempfile::tempdir().unwrap();
    let root = tmp.path();
    assert!(super::keeps_own_versions(root), "a folder with no marker is a plain folder");
    write_marker(root, &Marker { domain: "notes.example.com".into(), ws_id: "w-test".into(), layout: None }).unwrap();
    assert!(super::keeps_own_versions(root), "not moved yet: the root's store is its own");
    set_layout(root, Some(super::layout::MOVING));
    assert!(!super::keeps_own_versions(root), "nothing versions a folder that is moving");
    set_layout(root, Some(super::layout::MY_FILES));
    assert!(!super::keeps_own_versions(root));

    // A section's store is its own whatever folder it is in: a shared folder that moves keeps its history.
    let data = tempfile::tempdir().unwrap();
    let at = |dir: &str, reach: &Reach| crate::versions::store_for_section(data.path(), "w-test", "s-00000002", &root.join(dir), reach);
    assert_eq!(at("My files/Finance", &Reach::default()).dir, at("My files/Archive/Money", &Reach::default()).dir);
    assert_ne!(at("My files", &Reach::default()).key, crate::versions::store_for_section(data.path(), "w-test", "", &root.join("Library"), &Reach::default()).key);
    // A shared document's is called by the document, and versions its files alone.
    let doc = at("My files/Work", &Reach::document("Plan (Dave)", "Plan"));
    assert_eq!(doc.display(), root.join("My files/Work/Plan (Dave)").to_string_lossy());
    assert_eq!(doc.rel_of(&root.join("My files/Work/Plan (Dave).md")).as_deref(), Some("Plan.md"));
    assert_eq!(doc.rel_of(&root.join("My files/Work/Other.md")), None);
    assert_eq!(doc.abs("Plan.html"), root.join("My files/Work/Plan (Dave).html"));
}

/// At launch a device asks for one poll, which says every section's number,
/// and reads only the lists whose number moved while the app was closed:
/// from far away each read is most of a second, and a workspace has a list
/// per section. Everything else first contact did, it still does: what
/// changed here goes, over the number it holds.
#[tokio::test]
async fn a_launch_reads_only_the_lists_that_moved_while_the_app_was_closed() {
    let be = fake_worker();
    let mut alice = person(&be, "Alice").await;
    let mut bob = person(&be, "Bob").await;
    alice.write("Plans/q3.md", "the plan\n");
    alice.sync().await;
    alice.write("My files/Team/a.md", "a\n");
    alice.sync().await;
    let team = share(&mut alice, "My files/Team", &[&bob]).await.id;
    alice.sync().await;
    alice.sync().await;
    bob.sync().await;
    bob.sync().await;
    assert_eq!(bob.read("Shared with me/Team/a.md").as_deref(), Some("a\n"));
    let reads = || std::mem::take(&mut be.lock().unwrap().list_reads);
    let launch = |d: Device| async {
        let mut d = restart_as(d, &be);
        d.engine.probe_worker().await;
        reads();
        d.engine.first_contact_for_test().await.expect("first contact");
        d
    };

    // Nothing moved while she was away: Library, her My files and Team
    // are where she left them, and her launch reads none of them.
    let alice = launch(alice).await;
    assert_eq!(reads(), Vec::<String>::new(), "a launch with nothing new reads no list");
    assert_eq!(alice.phase(), Phase::Idle);

    // Bob edits Team while she is away, and she edits Library's plan.
    bob.write("Shared with me/Team/a.md", "a, by Bob\n");
    bob.cycle().await;
    alice.write("Plans/q3.md", "the plan, by Alice\n");
    let writes = be.lock().unwrap().list_writes;
    let alice = launch(alice).await;
    assert_eq!(reads(), [team.clone()], "only Team's number moved");
    assert_eq!(alice.read("My files/Team/a.md").as_deref(), Some("a, by Bob\n"), "what Bob wrote arrived");
    assert_eq!(be.lock().unwrap().list_writes, writes + 1, "her edit went, over the number she held");
    bob.sync().await;
    assert_eq!(bob.read("Plans/q3.md").as_deref(), Some("the plan, by Alice\n"));

    // A list that moved between the poll and her change is a stale answer,
    // and read then.
    alice.write("Plans/q3.md", "the plan, again\n");
    be.lock().unwrap().stale = 1;
    let alice = launch(alice).await;
    assert_eq!(reads(), [String::new()], "Library is read once its change is answered stale");
    bob.sync().await;
    assert_eq!(bob.read("Plans/q3.md").as_deref(), Some("the plan, again\n"));
    assert_eq!(alice.phase(), Phase::Idle);

    // A domain that answered the probe and not the poll is a launch that did
    // not get through, said as a pass says it.
    let mut alice = restart_as(alice, &be);
    alice.engine.probe_worker().await;
    be.lock().unwrap().offline = true;
    assert!(alice.engine.first_contact_for_test().await.is_err());
    assert_eq!(alice.phase(), Phase::Offline);
}

/* ---------- Tagging an agent in a comment ---------- */

const BOT: &str = "a-bot";
/// When the comment of these tests was written: a sidecar keeps the
/// milliseconds, a tag does not.
const SAID_AT: u64 = 1_766_500_000_123;

/// Ada's device, her agent *Research bot* with a webhook, and a note.
async fn with_bot(be: &SharedWorker) -> Device {
    {
        let mut b = be.lock().unwrap();
        b.agents.insert(BOT.into(), "Research bot".into());
        b.hooked.insert(BOT.into());
    }
    let mut ada = device("Ada", be);
    ada.write("Plan.md", "The plan.\n");
    ada.sync().await;
    ada
}

/// The app saves a comment on the note at `stem`: its marker, and what it says.
fn comments(d: &Device, stem: &str, thread: &str, body: &str) {
    d.write(&format!("{stem}.md"), &format!("The {{==plan==}}{{>>#{thread}<<}}.\n"));
    let said = serde_json::json!({ "t": "mthread", "id": thread, "comments": [{ "author": "Ada", "at": SAID_AT, "body": body }] });
    d.write(&format!("{stem}.meta.jsonl"), &format!("{{\"doklin\":\"meta\",\"v\":1}}\n{said}\n"));
}

/// What the domain was told an agent was tagged with: (the comment, its words).
fn tags_said(be: &SharedWorker) -> Vec<(u64, String)> {
    be.lock().unwrap().agent_tags.iter().map(|(_, tag, _)| (tag.comment, tag.said.clone())).collect()
}

fn states(tags: &[AgentTag]) -> Vec<&str> {
    tags.iter().map(|tag| tag.state.as_str()).collect()
}

/// A note's history is asked for beside the task, by where the note is now,
/// and a version is read from the section it was kept in, with the sidecar
/// and the view it had then.
#[tokio::test]
async fn a_notes_versions_are_read_from_the_domain_where_each_was_kept() {
    let be = fake_worker();
    let mut ada = person(&be, "Ada").await;
    ada.write("Plan.md", "today\n");
    ada.sync().await;
    let finance = shared_folder(&mut ada, "Finance").await;
    ada.sync().await;
    ada.engine.write_down();
    let desk = ada.engine.history_desk(None);
    let fid = fid_at(&be, "Plan.md");
    assert!(desk.of("Library/Plan.md").await.unwrap().versions.is_empty(), "a domain from before it kept any");

    let side = "{\"doklin\":\"meta\",\"v\":1}\n";
    let old = KeptVersion {
        space: finance.clone(),
        rev: 1,
        hash: hash16(b"before\n"),
        at: 1_000,
        by: BOT.into(),
        meta: Some(format!("f-side/{}", hash16(side.as_bytes()))),
        ..Default::default()
    };
    {
        let mut be = be.lock().unwrap();
        let now = KeptVersion { rev: 2, now: true, hash: hash16(b"today\n"), at: 2_000, ..Default::default() };
        let history = NoteHistory { file: fid.clone(), versions: vec![now, old.clone()] };
        be.note_histories.insert((String::new(), fid.clone()), history);
        let there = be.spaces.get_mut(&finance).unwrap();
        there.section.blobs.insert((fid.clone(), old.hash.clone()), b"before\n".to_vec());
        there.section.blobs.insert(("f-side".into(), hash16(side.as_bytes())), side.as_bytes().to_vec());
    }
    let history = desk.of("Library/Plan.md").await.unwrap();
    assert_eq!((history.file.as_str(), history.versions.len()), (fid.as_str(), 2));
    assert!(desk.of("Library/Nowhere.md").await.unwrap().versions.is_empty(), "on no list yet");

    let at = Kept { space: finance, file: fid.clone(), rev: 1, meta: old.meta.clone(), view: None };
    let then = desk.then(&at, &old.hash, old.at).await.unwrap();
    assert_eq!((then.text.as_str(), then.sidecar.as_deref(), then.view), ("before\n", Some(side), None));
    let now = Kept { space: String::new(), rev: 2, meta: None, ..at.clone() };
    desk.name(&now, Some("Before the launch")).await.unwrap();
    assert_eq!(desk.of("Library/Plan.md").await.unwrap().versions[0].name.as_deref(), Some("Before the launch"));
    let gone = desk.name(&Kept { rev: 9, ..now }, None).await.unwrap_err();
    assert_eq!(gone, "That version isn't kept any more.");

    be.lock().unwrap().says_removed_to_all = true;
    assert!(desk.of("Library/Plan.md").await.is_err(), "a domain that gives no history is not an empty one");
}

#[tokio::test]
async fn an_agent_tagged_in_a_comment_is_called_once_the_domain_has_the_comment() {
    let be = fake_worker();
    let mut ada = with_bot(&be).await;
    let desk = ada.engine.tag_desk(None);
    let directory = ada.engine.directory(false).await;
    assert!(directory.iter().find(|p| p.id == BOT).unwrap().webhook, "one she can tag");

    // Said before the note is even saved, as the app says it.
    assert_eq!(states(&desk.tag("Library/Plan.md", BOT, "c7k2x9", SAID_AT)), ["waiting"]);
    ada.engine.release_tags();
    desk.deliver().await;
    assert!(tags_said(&be).is_empty());
    comments(&ada, "Plan", "c7k2x9", "@Research bot is this right?");
    ada.engine.release_tags();
    desk.deliver().await;
    assert!(tags_said(&be).is_empty(), "on this device alone");

    ada.cycle().await;
    desk.deliver().await;
    assert_eq!(tags_said(&be), [(SAID_AT / 1000 * 1000, "@Research bot is this right?".to_string())]);
    let told = ada.events.of(EV_AGENT_TAGS);
    assert_eq!((told.len(), &told[0]["path"], &told[0]["tags"][0]["state"]), (1, &serde_json::json!("Library/Plan.md"), &serde_json::json!("sent")));
    ada.engine.publish_located();
    assert_eq!(states(&desk.on("Library/Plan.md").await), ["sent"]);
    assert!(desk.on("Library/Other.md").await.is_empty());

    // Once the comment is there, a tag goes at once. Said again, it is the same one.
    assert_eq!(states(&desk.tag("Library/Plan.md", BOT, "c7k2x9", SAID_AT)), ["waiting"]);
    ada.engine.release_tags();
    desk.deliver().await;
    assert_eq!((tags_said(&be).len(), states(&desk.on("Library/Plan.md").await)), (1, vec!["sent"]));
}

#[tokio::test]
async fn a_tag_made_offline_waits_through_a_quit_a_rename_and_an_edit_of_the_comment() {
    let be = fake_worker();
    let mut ada = with_bot(&be).await;
    be.lock().unwrap().offline = true;
    ada.write("New.md", "Written on a train.\n");
    for (stem, thread) in [("Plan", "c7k2x9"), ("New", "c8k2x9")] {
        ada.engine.tag_desk(None).tag(&format!("Library/{stem}.md"), BOT, thread, SAID_AT);
        comments(&ada, stem, thread, "@Research bot is this right?");
    }
    let _ = ada.engine.cycle().await;
    ada.engine.release_tags();
    // The one no list carries yet is followed by the app's word, the other by its id.
    for stem in ["Plan", "New"] {
        ada.move_in_app(&format!("{stem}.meta.jsonl"), &format!("Next/{stem} two.meta.jsonl"));
        ada.move_in_app(&format!("{stem}.md"), &format!("Next/{stem} two.md"));
    }
    comments(&ada, "Next/New two", "c8k2x9", "@research  bot is *this* right?");

    let mut ada = restart(ada, &be);
    let desk = ada.engine.tag_desk(None);
    be.lock().unwrap().offline = false;
    ada.cycle().await;
    desk.deliver().await;
    let mut said: Vec<String> = tags_said(&be).into_iter().map(|(_, said)| said).collect();
    said.sort();
    assert_eq!(said, ["@Research bot is this right?", "@research  bot is *this* right?"], "as each comment reads now");
    ada.engine.publish_located();
    assert_eq!(states(&desk.on("Library/Next/New two.md").await), ["sent"]);
}

#[tokio::test]
async fn a_comment_that_is_gone_or_names_the_agent_no_more_calls_nobody() {
    let be = fake_worker();
    let mut ada = with_bot(&be).await;
    let desk = ada.engine.tag_desk(None);
    be.lock().unwrap().offline = true;
    desk.tag("Library/Plan.md", BOT, "c7k2x9", SAID_AT);
    comments(&ada, "Plan", "c7k2x9", "@Research bot is this right?");
    let _ = ada.engine.cycle().await;
    // Thought better of, before it synced.
    comments(&ada, "Plan", "c7k2x9", "Is this right? The Research bot may know.");
    be.lock().unwrap().offline = false;
    ada.cycle().await;
    desk.deliver().await;
    assert!(tags_said(&be).is_empty());
    assert_eq!(states(&desk.on("Library/Plan.md").await), ["waiting"], "the app may not have saved it yet");
    desk.age_for_test(11 * 60 * 1000);
    ada.engine.release_tags();
    assert!(desk.on("Library/Plan.md").await.is_empty());
}

#[tokio::test]
async fn a_tag_the_domain_does_not_take_is_said_again_and_then_not_delivered() {
    let be = fake_worker();
    let mut ada = with_bot(&be).await;
    let desk = ada.engine.tag_desk(None);
    let wont = || RemoteError::Other("the domain's database isn't answering — try again in a moment".into());
    // Cut short twice, which is no answer, then refused twice.
    be.lock().unwrap().tag_failures = vec![RemoteError::Offline("dropped".into()), RemoteError::CutOff, wont(), wont()];
    desk.tag("Library/Plan.md", BOT, "c7k2x9", SAID_AT);
    comments(&ada, "Plan", "c7k2x9", "@Research bot is this right?");
    ada.cycle().await;
    desk.deliver().await;
    for _ in 0..4 {
        assert!(tags_said(&be).is_empty());
        assert_eq!(states(&desk.on("Library/Plan.md").await), ["waiting"]);
        ada.engine.poll_for_test().await;
        desk.deliver().await;
    }
    assert_eq!(tags_said(&be).len(), 1, "said with the next poll, until it is taken");

    // An agent whose webhook was removed on another device.
    be.lock().unwrap().hooked.clear();
    comments(&ada, "Next", "c9k2x9", "@Research bot and this?");
    desk.tag("Library/Next.md", BOT, "c9k2x9", SAID_AT);
    ada.cycle().await;
    for _ in 0..3 {
        desk.deliver().await;
        ada.engine.poll_for_test().await;
    }
    assert_eq!(states(&desk.on("Library/Next.md").await), ["failed"]);
    let mut ada = restart(ada, &be);
    let desk = ada.engine.tag_desk(None);
    ada.sync().await;
    assert_eq!(states(&desk.on("Library/Next.md").await), ["failed"], "kept, for her to try again");
    be.lock().unwrap().hooked.insert(BOT.into());
    assert_eq!(states(&desk.tag("Library/Next.md", BOT, "c9k2x9", SAID_AT)), ["waiting"]);
    ada.engine.release_tags();
    desk.deliver().await;
    assert_eq!(states(&desk.on("Library/Next.md").await), ["sent"]);
}

/// An agent of hers answered, and one that is not called any more, each
/// worded as cloud-worker/src/notificationWords.ts words it.
#[tokio::test]
async fn an_answer_opens_its_note_and_a_paused_webhook_says_why() {
    let be = fake_worker();
    let ada = with_bot(&be).await;
    let plan = be.lock().unwrap().manifest.files.iter().find(|(_, f)| f.path == "Plan.md").map(|(fid, _)| fid.clone()).unwrap();
    {
        let mut b = be.lock().unwrap();
        b.tell(ADA, NotificationKind::Answered, BOT, "", Some(&plan));
        for trouble in ["limit", "unreachable", "key", "folder"] {
            b.tell(ADA, NotificationKind::Webhook, BOT, "", None);
            b.told.last_mut().unwrap().trouble = Some(trouble.into());
        }
    }
    let page = ada.notifications(None).await.unwrap();
    let said: Vec<_> = page.items.iter().rev().map(|n| n.text.as_str()).collect();
    assert_eq!(
        said,
        [
            "Research bot answered you in “Plan”",
            "Calls to Research bot about files are paused: there were as many today as you allow",
            "Research bot can't be reached, so calls to it about files are paused",
            "The key for Research bot was refused, so calls to it are paused. Paste a new one",
            "You can't open a folder Research bot is called about any more. Choose another one",
        ]
    );
    let answered = page.items.last().unwrap();
    assert_eq!((answered.path.as_deref(), &page.items[0].path, &page.items[0].section), (Some("Library/Plan.md"), &None, &None));
}
