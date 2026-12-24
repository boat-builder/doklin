//! The engine's side of the frontend contract:
//! the status that is the frontend's entire model, the events, and the
//! small result types the commands answer with. Mirrored in TypeScript by
//! src/cloud.ts and in Swift by ios/DoklinKit/Sources/DoklinKit/Engine/
//! Payloads.swift — change all three.

use std::collections::BTreeMap;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};

use serde::Serialize;

use super::manifest::{SpaceKind, Unread};
use super::pace::{Cause, Mode, Plan};
use super::remote::{AgentRecord, DeviceRecord, InviteRecord, MemberRecord, NotificationKind, WorkspaceRecord};
use super::tags::{facts_of, DocFacts, FileFacts, TagDef};

/// `StatusList<CloudStatus>` — the whole model, on every change.
pub const EV_STATUS: &str = "cloud-status";
/// `{root, paths}` — sync wrote these files; refresh the tree, reload tabs.
pub const EV_APPLIED: &str = "cloud-applied";
/// `{root, path, by, conflictPath}`.
pub const EV_CONFLICT: &str = "cloud-conflict";
/// `{root, count, total, paths}`.
pub const EV_PENDING_DELETES: &str = "cloud-pending-deletes";
/// `{root, count, folders: [{path, count}]}` — this many new documents
/// appeared in one pass and wait for a yes (`cloud_confirm_adds`). Folders
/// workspace-relative, most first, at most five.
pub const EV_PENDING_ADDS: &str = "cloud-pending-adds";
/// `{root, name, path, library}` — something shared, or a private library
/// (`library`), left this device: this person was taken off it, or it was
/// deleted. `path` is where it was, workspace-relative.
pub const EV_SPACE_LEFT: &str = "cloud-space-left";
/// `{root, moves: [{from, to, dir}]}` — something shared is somewhere else
/// on this device now, or called something else: sync moved it where it
/// sits, renamed it as somebody renamed it, or followed it where it was
/// moved by hand. Workspace-relative; `dir` for a folder, else one file. What
/// the app has open from `from` is at `to`.
pub const EV_SPACE_MOVED: &str = "cloud-space-moved";
/// `{root, kind: "upload" | "download", done, total}`: a connect's upload or
/// a join's download, file by file — or `{root, kind: "worker", step, done,
/// total}`, the domain's worker updating itself (worker.rs).
pub const EV_PROGRESS: &str = "cloud-progress";
/// A `Removed` — an owner took this Mac's access away, and the workspace's
/// copy here is gone.
pub const EV_REMOVED: &str = "cloud-removed";
/// `{root, slug, path}` — a page asked for an address that is another
/// section's on this domain, and was not published.
pub const EV_ADDRESS_TAKEN: &str = "cloud-address-taken";
/// `{root, items: Notification[], front}` — what this person was told since
/// this device last showed them anything, newest first. Each once, on one
/// poll; nothing on a device's first, and nothing on a device that shows no
/// banners (`cloud_set_banners`). `front`: a window of the workspace has
/// focus, so the app says it itself; otherwise the device's own banner does.
pub const EV_NOTIFIED: &str = "cloud-notified";
/// `{root, uploads: [UploadJob]}` — the Drive's uploads on this device, on
/// every change and as bytes go: the whole list (drive_uploads.rs).
pub const EV_DRIVE_UPLOADS: &str = "cloud-drive-uploads";
/// `{root, job: UploadJob, committed: DriveCommitted}` — an upload became a
/// version (or was the version already there), and left the list.
pub const EV_DRIVE_UPLOADED: &str = "cloud-drive-uploaded";
/// `{root, file, version, done, total}` — a Drive file arriving in the
/// cache: bytes of version number `version` so far, of how many.
pub const EV_DRIVE_LOADING: &str = "cloud-drive-loading";

/// `{root, path, tags: [AgentTag]}` — what became of a tag of an agent on
/// the note at `path`, workspace-relative: every tag of it (agent_tags.rs).
pub const EV_AGENT_TAGS: &str = "cloud-agent-tags";

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum Phase {
    Idle,
    Syncing,
    Offline,
    Paused,
    PendingDeletes,
    /// The many-new-documents valve is holding: they stay on this device
    /// until the person says (`cloud_confirm_adds`).
    PendingAdds,
    Revoked,
    WorkerOutdated,
    /// The domain's worker turns this app away until it is updated
    /// (`RemoteError::TooOld`): the app asks for the update, and nothing
    /// syncs meanwhile.
    AppOutdated,
    /// Cloudflare's daily requests for the account are used up: nothing is
    /// sent until 00:00 UTC but a probe every half hour.
    Limited,
    Error,
}

/// The browser version has no engine and makes this itself, from the
/// file lists and the poll (`status`, src/web/workspace.ts): what a field
/// means here it means there. Change both.
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CloudStatus {
    pub root: String,
    pub domain: String,
    pub endpoint: String,
    pub ws_id: String,
    pub name: String,
    pub phase: Phase,
    pub last_sync_ms: Option<u64>,
    pub error: Option<String>,
    pub pending_deletes: u32,
    /// New documents the valve is holding.
    pub pending_adds: u32,
    /// What this device has spent today, and what that means for its sync.
    pub usage: UsageStatus,
    /// What this Mac signs work with here, in words: the person the domain
    /// says it is, empty until it has said. What a surface compares a `by`
    /// against to know whether somebody *else* did a thing.
    pub me: String,
    /// The same person as the domain's id for them — which of a folder's
    /// `members` is this Mac. None until the domain has said.
    pub me_id: Option<String>,
    /// What this Mac's credential may do here, in the words of the worker's
    /// role table (`work`, `people.invite`, …) — what every surface hides
    /// the rest by. Empty until the domain has answered once.
    pub can: Vec<String>,
    /// The workspace's superadmin, by name — whom a surface says to ask for
    /// what only they can do (an update of the worker). None until the
    /// domain has said.
    pub superadmin: Option<String>,
    /// What `/api/meta` last reported; null until the worker answered once.
    pub worker_version: Option<u32>,
    /// The version store's mirror.
    pub versions: VersionsMirror,
    /// The public map as this device believes it: the last applied list
    /// overlaid with the ops queued here — so a page the user just
    /// published shows up immediately, not a CAS later.
    pub public: Vec<PublicPage>,
    /// The workspace's tags, in order, as this device believes them: the
    /// shared workspace's list with the changes queued here made — so a tag
    /// made here shows at once.
    pub tags: Vec<TagDef>,
    /// Every other device here, from the last poll.
    pub presence: Vec<PresenceDevice>,
    /// The documents another Mac holds, from the same poll.
    /// An editor showing one of these opens view-only. Empty when this
    /// Mac cannot hear the domain — a lock nobody can confirm is no lock.
    pub leases: Vec<LeaseHolder>,
    /// This person's sections besides the shared workspace — their Private
    /// and the restricted folders they are in — that have a folder on this
    /// Mac.
    pub spaces: Vec<SpaceStatus>,
    /// How many of this person's notifications are unread (100 at most), and
    /// when the newest of those was written, 0 when none is: as the last
    /// poll that could say said, and as a page read or a mark made here
    /// since left it. The list itself is `cloud_notifications`.
    pub notifications: Unread,
    /// Being told while the app is closed (`super::push`).
    pub push: PushStatus,
}

/// `CloudStatus.push`: whether this domain tells phones whose app is closed,
/// and whether this device is one it tells.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PushStatus {
    /// The superadmin's switch (`cloud_set_workspace_push`). None until the
    /// domain has said, and for a worker that predates it.
    pub on: Option<bool>,
    /// This device signed up here, and has not signed off. Only a phone
    /// ever does: a Mac's is always false.
    pub signed_up: bool,
}

/// `CloudStatus.usage`: this device's requests today on this domain, and
/// the mode they put its sync in (`super::pace`).
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UsageStatus {
    pub mode: Mode,
    /// Whose spending put it there: this device's, or everyone's together.
    pub cause: Option<Cause>,
    pub today: u64,
    pub fleet_today: Option<u64>,
    /// The account's daily requests; None on Workers Paid, or before the
    /// domain has said.
    pub cap: Option<u64>,
    pub plan: Option<Plan>,
    /// The next 00:00 UTC (epoch ms), while the mode is not `normal` or the
    /// phase is `limited`: when what waits goes again.
    pub resumes_at: Option<u64>,
    /// Changes held back: uploads not sent and downloads owed.
    pub waiting: u32,
    /// This device's own allowance is what holds them, and its person has
    /// not lifted it today (`cloud_lift_wait`).
    pub liftable: bool,
    pub lifted: bool,
}

/// One section of the workspace beside Library, as this device has it: this
/// person's My files, or something shared — with them, or by them.
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SpaceStatus {
    pub id: String,
    pub kind: SpaceKind,
    pub name: String,
    /// Where its item is on this device, workspace-relative: a folder, or a
    /// document without its extension — `My files`, `My files/Work/Plans`,
    /// `Shared with me/Budget`, `Founders` (a private library). Empty for
    /// one that is not here: a share just heard of, and a deleted one.
    pub path: String,
    /// Who made it, in words — resolved like every other `by`.
    pub by: String,
    /// Whose My files it is in, in the end, by member id.
    pub owner: String,
    /// The section it sits in; None for My files and a private library,
    /// which sit in none, and for a share this person cannot open the
    /// folder of.
    pub parent: Option<String>,
    /// Whether this person places it — moves it, deletes it, restores it:
    /// they can open the folder it sits in. A private library's people
    /// delete and restore it; nobody moves it.
    pub placed: bool,
    /// The people it is shared with, by member id — for a private library,
    /// the people in it.
    pub members: Vec<String>,
    /// The workspace agents on a private library, by agent id.
    pub agents: Vec<String>,
    /// Everyone else who can open it, through the folder it sits in.
    pub above: Vec<String>,
    /// When it was deleted, for one that can still be restored.
    pub deleted_at: Option<u64>,
}

/// Where one section of a connected workspace is on this device, and what
/// of that folder it is — for whatever walks a section without the engine:
/// each section's version store is its own.
#[derive(Clone, Debug, PartialEq)]
pub struct SectionAt {
    /// The workspace, and the section in it: `""` Library.
    pub ws_id: String,
    pub id: String,
    /// Its folder — for a shared document, the one the document sits in.
    pub root: std::path::PathBuf,
    pub reach: super::space::Reach,
    /// For something shared, when this person can open the section it sits
    /// in: that section, and the path its item had there when it was shared
    /// (`Mount::was`) — where its history from before that is.
    pub from: Option<(String, String)>,
}

/// Every connected workspace's sections, keyed by the workspace's root: each
/// engine keeps its own row.
pub type SectionTable = Arc<Mutex<BTreeMap<String, Vec<SectionAt>>>>;

/// How much of this device's version history is in the bucket, and how much
/// is up there in total.
#[derive(Clone, Copy, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct VersionsMirror {
    pub mirrored: u64,
    pub cloud: u64,
    pub last_mirror_ms: Option<u64>,
    /// How far back the bucket keeps, `null` for forever — the second of the
    /// two horizons. Meaningful once `last_mirror_ms` is set; before that no
    /// pass has read the cloud index and the surface says as much.
    pub horizon_days: Option<u32>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PublicPage {
    pub slug: String,
    /// The document it shows, workspace-relative, whichever section it is in.
    pub path: String,
    pub title: Option<String>,
    pub desc: Option<String>,
    /// Who published it, in words: the engine resolves the list's member
    /// id through the workspace's directory before it gets here, so no
    /// surface has to hold a second answer to "who is m-1a2b3c4d".
    pub by: String,
    pub at: u64,
    pub root: bool,
}

/// `cloud_recent`: the workspace's documents by when their content last
/// changed, newest first, across every section this device holds — what a
/// phone's Home lists. Mirrored in ios/DoklinKit (`Payloads.swift`,
/// `RecentFiles`) and src/cloud.ts (`CloudRecentFiles`): change all three.
#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RecentFiles {
    pub files: Vec<RecentFile>,
    /// The directory every `by` is read with: people, then agents with
    /// whose they are.
    pub people: Vec<DirectoryPerson>,
    /// Who this device works as, by member id; null until the domain has said.
    pub me: Option<String>,
}

#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RecentFile {
    /// Workspace-relative, as this device's folders spell it.
    pub path: String,
    /// Null for a file made here that no list carries yet.
    pub file_id: Option<String>,
    /// The list's content address (`hash16`): the first 16 hex of the
    /// sha256, so a prefix of the version store's. Null for a change made
    /// here that has not synced.
    pub hash: Option<String>,
    /// When its content last changed, ms (a move is not a change).
    pub mtime: u64,
    /// Who changed it: a member id or an agent's.
    pub by: String,
    /// 1 is a file nobody has changed since it was made — or one moved here
    /// from another section, which is a new file there. 0: not synced yet.
    pub rev: u64,
    /// The space it is in; null for the shared workspace.
    pub section: Option<String>,
    /// When it was made and by whom, as the domain keeps them (a move
    /// between sections keeps them); for one made here that no list carries
    /// yet, its time on disk and this device's person. Null each for a file
    /// from before the domain kept them.
    pub made: Option<u64>,
    pub made_by: Option<String>,
}

/// `cloud_documents`: a document of the workspace on this device, in any
/// section: what a link to a document is resolved against, and what the
/// editor's `@` list picks from. A markdown note's html rendition is part of
/// the note, not a document of its own. Mirrored in src/docLinks.ts and
/// ios/DoklinKit (`Payloads.swift`), both `WorkspaceDocument`: change all
/// three.
#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceDocument {
    /// Workspace-relative, as this device's folders spell it.
    pub path: String,
    /// Null for a file no list carries yet, and in a folder that
    /// doesn't sync.
    pub file_id: Option<String>,
    /// The space it is in; null for the shared workspace.
    pub section: Option<String>,
}

/// Which of `files` are documents: markdown, and html that is not a markdown
/// note's rendition (`<stem>.html` beside `<stem>.md`), sorted by path. The
/// app's rule (`documentsOf`, src/docLinks.ts): change both.
pub fn documents_of(files: impl IntoIterator<Item = WorkspaceDocument>) -> Vec<WorkspaceDocument> {
    const MARKDOWN: [&str; 4] = [".md", ".markdown", ".mdown", ".mkd"];
    let stem = |path: &str, ext: &str| path[..path.len() - ext.len()].to_lowercase();
    let files: Vec<WorkspaceDocument> = files.into_iter().collect();
    let notes: std::collections::HashSet<String> = files
        .iter()
        .filter_map(|f| {
            let lower = f.path.to_lowercase();
            MARKDOWN.iter().find(|ext| lower.ends_with(*ext)).map(|ext| stem(&f.path, ext))
        })
        .collect();
    let mut out: Vec<WorkspaceDocument> = files
        .into_iter()
        .filter(|f| {
            let lower = f.path.to_lowercase();
            MARKDOWN.iter().any(|ext| lower.ends_with(ext))
                || (lower.ends_with(".html") && !notes.contains(&stem(&f.path, ".html")))
        })
        .collect();
    out.sort_by(|a, b| a.path.cmp(&b.path));
    out
}

/// `cloud_facts`: each document's automatic tags as this device holds
/// them (`facts_of`, tags.rs), under the path of every file it is made of
/// — a note's markdown and its html rendition are one document, made when
/// the first was and changed when the last was. A browser groups its own
/// (`facts`, src/web/workspace.ts — change both).
pub fn facts_by_file(files: impl IntoIterator<Item = RecentFile>) -> BTreeMap<String, DocFacts> {
    const EXTENSIONS: [&str; 5] = [".md", ".markdown", ".mdown", ".mkd", ".html"];
    let mut documents: BTreeMap<String, Vec<RecentFile>> = BTreeMap::new();
    for f in files {
        let lower = f.path.to_lowercase();
        let Some(ext) = EXTENSIONS.iter().find(|ext| lower.ends_with(*ext)) else { continue };
        documents.entry(lower[..lower.len() - ext.len()].to_string()).or_default().push(f);
    }
    let mut out = BTreeMap::new();
    for files in documents.into_values() {
        let facts = facts_of(
            &files
                .iter()
                .map(|f| FileFacts { made: f.made, made_by: f.made_by.clone(), mtime: Some(f.mtime), by: Some(f.by.clone()) })
                .collect::<Vec<_>>(),
        );
        for f in files {
            out.insert(f.path, facts.clone());
        }
    }
    out
}

/// `cloud_link_target`: which workspace a link to a page is in, and where
/// this device holds it — what an app needs to open the page at once, or
/// to say "it is on its way" rather than "you are not in that workspace"
/// before the file is here. Mirrored by `PageLinkTarget`
/// (ios/DoklinKit/Sources/DoklinKit/Engine/Payloads.swift) and
/// `CloudLinkTarget` (src/cloud.ts): change all three.
#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LinkTarget {
    pub domain: String,
    pub ws_id: String,
    /// The workspace's folder on this device; null when it isn't connected.
    pub root: Option<String>,
    /// The file's absolute path, when it is on this device; null when it is
    /// not here yet, the workspace isn't connected, or the link is to a
    /// Drive file.
    pub path: Option<String>,
    /// The Drive file a link to one names (its `f` starts `d-`), which the
    /// app opens in the Drive; null for a link to a page. Mirrored by
    /// `src/cloud.ts` and `Payloads.swift` too: change all three.
    pub drive: Option<DriveLinkTarget>,
}

/// The Drive file a link names: its section as the link says it ("" for
/// Library; the file is looked for in every section, this one first), its
/// id, and the version it pins (null: the newest).
#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct DriveLinkTarget {
    pub space: String,
    pub file: String,
    pub version: Option<u64>,
}

/// One row of the workspace's directory (`GET /api/meta` `people`).
#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DirectoryPerson {
    pub id: String,
    pub name: String,
    /// For a personal agent, whose it is (a member id).
    pub person: Option<String>,
    /// A workspace agent: nobody's — never a person, and never mentioned.
    pub workspace_agent: bool,
    /// An agent of this device's person that they can tag in a comment: it
    /// has a webhook to be called at (agent_tags.rs).
    pub webhook: bool,
    /// An integration, by the id its notes are signed with: nobody, so never
    /// a person and never mentioned.
    pub integration: bool,
    /// A person who was removed: still the name on what they wrote, and
    /// offered nowhere.
    pub gone: bool,
}

/// `cloud_notifications`: one page of what this person was told, newest
/// first, and `cloud_notifications_held`: the newest page this device last
/// read, shown the moment the list opens. Mirrored in src/cloud.ts and ios/DoklinKit (`Payloads.swift`), both
/// `CloudNotifications`: change all three.
#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Notifications {
    pub items: Vec<Notification>,
    /// How many are unread, 100 at most.
    pub unread: u32,
    /// There are older ones: what `cloud_notifications` takes as `before`
    /// for the page after.
    pub next: Option<String>,
}

/// One notification, as `cloud_notifications` and `cloud-notified` tell it:
/// the domain's row, which holds ids alone — and, of a private library left
/// with nobody, its name — with what it is about named as this device has
/// it now. Mirrored in src/cloud.ts and ios/DoklinKit
/// (`Payloads.swift`), both `CloudNotification`: change all three. A browser
/// names its own the same way (`named`, src/web/workspace.ts): change both.
#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Notification {
    pub id: String,
    pub kind: NotificationKind,
    /// Who did it: a member id, or an agent's.
    pub actor: String,
    /// The same in words, resolved like every other `by`.
    pub by: String,
    /// The whole of it as one sentence, "Maya shared “Q3 plan” with you":
    /// what a row, a toast and a banner all say.
    pub text: String,
    /// What it is about, by name: what was shared, or the document a mention
    /// is in. Null while this device cannot say: a document that is not here
    /// yet, a share not heard of.
    pub name: Option<String>,
    /// Where that is on this device, workspace-relative: a shared folder, or
    /// a document's file. Null while it is not here.
    pub path: Option<String>,
    /// `path` is a folder.
    pub dir: bool,
    /// The section the row names, in words — `Library`, `My files`, or what
    /// a share is called: what a mention says of where it is while its
    /// document has no name here. For something shared, the share itself.
    /// Null for one this device has not heard of.
    pub section: Option<String>,
    /// What it is about is a private library: one this person was added to,
    /// or one left with nobody. A row says so where it would say `Shared
    /// with me` of something shared.
    pub library: bool,
    /// A mention in a comment on a Drive file, or a person tag of one: the
    /// file to open in the Drive's viewer. Something shared that is a Drive
    /// share: the share, and a shared file its file. Null for every other row.
    pub drive: Option<NotificationDrive>,
    pub at: u64,
    pub read: bool,
}

/// What in the Drive a notification opens: for a mention or a person tag
/// the file, `space` the section it is in now ("" the shared workspace) and
/// `file` its `d-` id; for a Drive share, `space` the share, and `file` its
/// file when it shares one (none for a folder, which opens as a folder).
/// Mirrored with `CloudNotification` (src/cloud.ts) and `NotificationDrive`
/// (Payloads.swift): change all three.
#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct NotificationDrive {
    pub space: String,
    pub file: Option<String>,
}

/// Another Mac here now. Resolved by the engine like every other `by`: the
/// worker says whose Mac it is, the directory says what they are called.
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PresenceDevice {
    pub device_id: String,
    /// Whose Mac it is.
    pub member_id: String,
    /// Who is here, in words: the person — or, when it is *your* other Mac,
    /// or nobody the directory can name, the Mac. "Ada is editing" says
    /// nothing to Ada; "MacBook Air is editing" does.
    pub name: String,
    /// The Mac's own name, whoever's it is.
    pub device: String,
    pub path: Option<String>,
    pub ts: u64,
}

/// A document another Mac holds. Resolved like a `PresenceDevice`: the
/// person when the directory can name them, the Mac when it is your own
/// other one (`own`) or nobody it can.
#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LeaseHolder {
    /// The lease's key: workspace-relative — as this Mac's folders spell the
    /// section it is in — and lowercased.
    pub path: String,
    pub device_id: String,
    pub member_id: String,
    pub name: String,
    pub device: String,
    /// True when the holder is you, on another Mac.
    pub own: bool,
    /// When it lapses unless renewed, by the domain's clock.
    pub until: u64,
}

/// A workspace taken off this Mac because an owner took its access away —
/// the `cloud-removed` event's payload, and a row of `cloud_removed`.
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Removed {
    pub root: String,
    pub name: String,
    pub domain: String,
    /// False when the folder could not be deleted — it no longer says it is
    /// that workspace, or the disk refused — so the notice can say so.
    pub deleted: bool,
    /// When, in ms: with `root`, what lets a window tell one it has already
    /// shown from one it has not.
    pub at: u64,
}

/// `cloud_probe`: what a domain answered before anything is touched.
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Probe {
    pub worker_version: u32,
    /// The version this app was built against — the badge compares the two.
    pub bundled_version: u32,
    pub workspace: Option<WorkspaceRecord>,
}

/// `cloud_redeem` and `cloud_recover`: this Mac's own credential, and who the
/// domain says the person holding it is. The token goes straight into
/// `cloud_join`, `cloud_connect` (a fresh domain), or `cloud_resume` when the
/// open folder is already that workspace.
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Redeemed {
    /// Normalized, so the caller probes the address the worker answered on.
    pub endpoint: String,
    pub token: String,
    pub member_id: String,
    pub email: String,
    pub name: String,
}

/// `cloud_held`: the copy of a domain's workspace this device already has.
/// A device holds one per domain, so a code or a key traded for a second
/// would buy a sign-in nothing could use.
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HeldWorkspace {
    pub root: String,
    pub name: String,
    pub domain: String,
    /// False when that copy can't sync any more: the domain no longer takes
    /// this device's sign-in, or its folder is gone.
    pub syncs: bool,
}

/// `cloud_invite`: the invite the domain now holds, plus the code itself —
/// the one moment it exists in the clear. The panel shows it once; nothing
/// on this Mac or on the domain can produce it again.
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Invited {
    pub code: String,
    /// The one line to send: address and code together (`cloud/invite.rs`).
    pub blob: String,
    pub invite: InviteRecord,
}

/// `cloud_device_code`: a fresh code for another device of this person's own
/// — a Mac, an iPhone — and the line that carries it. Shown once; the domain
/// keeps only its sha256, and the device that redeems it gets a sign-in of
/// its own.
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DeviceCode {
    pub code: String,
    /// The one line to paste on the other device: address and code together
    /// (`cloud/invite.rs`), the line an invite is.
    pub blob: String,
    pub expires_at: u64,
}

/// `cloud_link`: what *Copy link* puts on the clipboard, and what it tells
/// the person who copied it.
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PageLinkCopy {
    /// The link (`cloud/link.rs`).
    pub url: String,
    /// Who can open it, as a sentence: "Only the people in “Finance” can
    /// open it."
    pub who: String,
}

/// `cloud_people`: everything the People view shows.
///
/// Who this Mac is here, and what it may do, is asked rather than remembered:
/// `/api/meta` answers both, and nothing on disk records a role — it is the
/// person's, and an owner can change it while this Mac is asleep.
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct People {
    /// `superadmin`, `owner` or `member`.
    pub role: String,
    /// The person this Mac is, by member id — which row in `members` is
    /// "you".
    pub me: String,
    /// What that role may do, in the worker's words (`people.invite`, …).
    pub can: Vec<String>,
    /// This Mac's own device id, so the list can mark which Mac is this one.
    pub device_id: String,
    /// The row in `devices` that is the credential this Mac syncs with.
    /// Never offered for signing out: that would delete the copy in hand.
    pub token_id: String,
    /// Everyone, newest last.
    pub members: Vec<MemberRecord>,
    /// The pending, unexpired invites. Empty for whoever may not invite.
    pub invites: Vec<InviteRecord>,
    /// The signed-in devices: this person's own, and for an owner
    /// everybody's.
    pub devices: Vec<DeviceRecord>,
}

/// A fresh login code for an agent, and the line that carries it — the one
/// moment the code exists in the clear. Shown once; the domain keeps only
/// its sha256.
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentLogin {
    /// The whole command to run on the agent's machine:
    /// `doklin login https://notes.example.com dkla-…`.
    pub line: String,
    pub code: String,
    pub expires_at: u64,
}

/// `cloud_agent_add`: the agent the domain now holds, and how it logs in.
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentAdded {
    pub agent: AgentRecord,
    pub login: AgentLogin,
}

/* ---------- Event sink (the host in an app, a collector in tests) ---------- */

pub trait Events: Send + Sync + 'static {
    fn emit_json(&self, event: &str, payload: serde_json::Value);
}

/// Every connected workspace's status, keyed by root — shared by the
/// engines (who write their own row) and the `cloud_status` command.
pub type StatusTable = Arc<Mutex<BTreeMap<String, CloudStatus>>>;

/// A whole status list — the workspaces', or the version stores' — numbered
/// as it was taken. An app hears these from the event and from the command
/// in no promised order, so it keeps the list with the highest number and
/// drops an older one heard after it (src/mac/backend.ts `statusLists`,
/// Payloads.swift `StatusList`).
#[derive(Clone, Debug, Serialize)]
pub struct StatusList<T> {
    pub seq: u64,
    pub all: Vec<T>,
}

/// The last number a status list was given, of either kind.
static LISTED: AtomicU64 = AtomicU64::new(0);

/// Every row of `table`, numbered while it is held, so a list taken later
/// has a higher number. A poisoned table lists nothing, as number 0, which
/// no app takes over a list it has.
pub fn list_of<T: Clone>(table: &Mutex<BTreeMap<String, T>>) -> StatusList<T> {
    match table.lock() {
        Ok(rows) => StatusList { seq: LISTED.fetch_add(1, Ordering::Relaxed) + 1, all: rows.values().cloned().collect() },
        Err(_) => StatusList { seq: 0, all: Vec::new() },
    }
}

/// Emit the whole model.
pub fn emit_statuses(events: &dyn Events, table: &StatusTable) {
    events.emit_json(EV_STATUS, serde_json::to_value(list_of(table)).unwrap_or_default());
}
