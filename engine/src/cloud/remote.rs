//! Everything the engine says to the worker, behind one trait so the whole
//! engine — merges, conflicts, tombstones, the public map, the flows — runs
//! in tests against an in-memory fake with the worker's CAS semantics
//! (tests.rs), and in the app against `HttpRemote`: the sync API of
//! cloud-worker/README.md, JSON over HTTPS with this device's token as bearer.
//! Nothing outside this module holds a token or opens a connection.

use std::collections::BTreeMap;
use std::time::Duration;

use serde::{Deserialize, Serialize};
use serde_json::json;

use super::manifest::{Beat, Change, ListPage, PollResponse, SpaceEntry, SpaceKind, Stored};
use super::pace::{Limits, Usage};
use super::push::SignUp;
use super::kept::NoteHistory;
use super::versions::VersionsIndex;

/* ---------- What the worker knows ---------- */

/// `workspace.json` — the binding, as `/api/meta` and a `409` report it.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceRecord {
    pub id: String,
    pub name: String,
    #[serde(default)]
    pub created_at: String,
    #[serde(default)]
    pub created_by: CreatedBy,
}

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CreatedBy {
    #[serde(default)]
    pub device_id: Option<String>,
    #[serde(default)]
    pub device_name: String,
}

/// `GET /api/meta`: liveness, the credential, "is this domain bound", and
/// identity: who this bearer is and what everyone here is called.
#[derive(Clone, Debug, Default, Deserialize)]
pub struct Meta {
    pub version: u32,
    #[serde(default)]
    pub workspace: Option<WorkspaceRecord>,
    /// Who the bearer is. None when it is the domain's key, which is
    /// nobody's sign-in: the setup wizard probes with it before trading it
    /// for one of its own (`HttpRemote::recover`).
    #[serde(default)]
    pub you: Option<Identity>,
    /// The workspace's superadmin — whom to ask for what only they can do.
    /// None on a domain nobody has traded a key on yet.
    #[serde(default)]
    pub superadmin: Option<Person>,
    /// The directory: every person's id and display name, and nothing else.
    /// The People list — addresses, devices, roles — is a route of its own.
    #[serde(default)]
    pub people: Vec<Person>,
    /// The integrations, by the ids their notes are signed with, connected
    /// here or not (src/integrations.ts). Apart from `people`: they are
    /// nobody.
    #[serde(default)]
    pub integrations: Vec<Person>,
    /// The domain's plan's limits (`super::pace`), for a bearer that is
    /// somebody's sign-in. A worker that answers none predates them.
    #[serde(default)]
    pub limits: Option<Limits>,
    /// Whether the domain tells phones whose app is closed: the superadmin's
    /// switch (`PUT /api/settings/push`). None from a worker that predates it.
    #[serde(default)]
    pub push: Option<bool>,
}

impl Meta {
    /// What everything that signs work here is called, by its id: people,
    /// agents and integrations. What a `by` and a notification's actor are
    /// read with.
    pub fn names(&self) -> BTreeMap<String, String> {
        self.people.iter().chain(&self.integrations).map(|p| (p.id.clone(), p.name.clone())).collect()
    }
}

/// Who the bearer is. `member_id` is the id this Mac's work is signed with.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Identity {
    /// `superadmin`, `owner` or `member` — the role this person holds.
    pub role: String,
    /// What that role may do, as the worker's one table spells it
    /// (cloud-worker/src/roles.ts) — what the app hides the rest by.
    pub can: Vec<String>,
    /// Which row of the signed-in devices this credential is (`t-…`). What
    /// keeps the app from offering to sign out the Mac it is running on.
    pub token_id: String,
    pub member_id: String,
    #[serde(default)]
    pub email: Option<String>,
    #[serde(default)]
    pub name: String,
}

/// One row of the directory: an id, and what to call it — and for an agent,
/// whose it is, or that it is a workspace agent, nobody's.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
pub struct Person {
    #[serde(default)]
    pub id: String,
    #[serde(default)]
    pub name: String,
    /// A personal agent's person, by member id. A worker before 23 says none.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub person: Option<String>,
    /// A workspace agent: nobody's, and what a private library's people can
    /// put on it. Said only of one that is.
    #[serde(default, rename = "workspaceAgent", skip_serializing_if = "std::ops::Not::not")]
    pub workspace_agent: bool,
    /// One of the asker's own agents that they can tag in a comment: it has
    /// a webhook to be called at. Said only of one that does.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub webhook: bool,
    /// A person who was removed: still the name on what they wrote, and
    /// offered nowhere. Said only of one who is.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub gone: bool,
}

/* ---------- What somebody is told ---------- */

/// What a notification says happened (`NotificationKind`,
/// cloud-worker/src/wire.ts).
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum NotificationKind {
    /// Something was shared with them, or they were added to a private
    /// library.
    Shared,
    /// They were mentioned in a document.
    Mention,
    /// They were put in a document's person tag (`tag`).
    Tagged,
    /// A private library was left with nobody: said to the superadmin, who
    /// can take it over.
    Unowned,
    /// What an integration of theirs brings in stopped arriving
    /// (`trouble`): the actor is the integration.
    Integration,
    /// An agent of theirs answered in a thread they tagged it in: the actor
    /// is the agent.
    Answered,
    /// An agent of theirs is not called any more (`trouble`): the actor is
    /// the agent.
    Webhook,
}

/// One notification as the worker tells it: ids, and no name of anything
/// (`Notification`, cloud-worker/src/wire.ts). The engine names the thing as
/// this device has it (`notices::named`). Kept as it came where the newest
/// page the list read is kept (`notices::Held`).
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct NotificationRecord {
    pub id: String,
    /// As the worker spells it: one this app does not know is a kind from a
    /// newer worker, and its row is left out (`kind`).
    pub kind: String,
    /// Who did it: a member id, or an agent's.
    pub actor: String,
    /// What it is about: the share, or the section a mention's document is
    /// in — `""` the shared workspace.
    #[serde(default)]
    pub space: String,
    /// A mention's document, by its file's id; a shared Drive file's `d-` id.
    #[serde(default)]
    pub file: Option<String>,
    /// An `unowned` one's library, by name: its reader cannot open it, so
    /// nothing this device holds names it.
    #[serde(default)]
    pub name: Option<String>,
    /// A `tagged` one's tag, by the name it had then.
    #[serde(default)]
    pub tag: Option<String>,
    /// A `shared` one about a Drive share: what it shares, `folder` or
    /// `file`. Its name is `name`, and a file's id `file`.
    #[serde(default)]
    pub drive: Option<String>,
    /// An `integration` or a `webhook` one's reason (`IntegrationTrouble`,
    /// `WebhookTrouble`, cloud-worker/src/wire.ts). None once it is settled.
    #[serde(default)]
    pub trouble: Option<String>,
    pub at: u64,
    #[serde(default)]
    pub read: bool,
}

impl NotificationRecord {
    pub fn kind(&self) -> Option<NotificationKind> {
        serde_json::from_value(serde_json::Value::String(self.kind.clone())).ok()
    }
}

/// `GET /api/notifications`: one page, newest first (`NotificationsAnswer`,
/// cloud-worker/src/wire.ts).
#[derive(Clone, Debug, Default, PartialEq, Deserialize)]
pub struct NotificationsPage {
    #[serde(default)]
    pub notifications: Vec<NotificationRecord>,
    #[serde(default)]
    pub unread: u32,
    /// There are older ones: the `before` of the page after.
    #[serde(default)]
    pub next: Option<String>,
}

/// A document a push of this device newly mentions people in, or puts
/// people in a person tag of, as `POST /api/notifications/mentions` is told
/// of it (`Mentioned`, cloud-worker/src/notifications.ts): its section
/// (`""` the shared workspace), the file people open, the member ids it
/// mentions, and each person tag with whom it now names.
#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct Mentioned {
    pub space: String,
    pub file: String,
    pub people: Vec<String>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub tagged: Vec<Tagged>,
}

/// A person tag that now names somebody (`Tagged`,
/// cloud-worker/src/notifications.ts).
#[derive(Clone, Debug, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
pub struct Tagged {
    pub tag: String,
    pub person: String,
}

/// What a won bind answers with.
#[derive(Clone, Debug)]
pub struct Bound {
    pub workspace: WorkspaceRecord,
}

/* ---------- Who the workspace's people are ---------- */

/// A person, as the identity routes describe one. Never a credential: the
/// app is told who holds one, never what it is.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MemberRecord {
    pub id: String,
    #[serde(default)]
    pub email: String,
    #[serde(default)]
    pub name: String,
    /// `superadmin`, `owner` or `member`. It is the person's, and every
    /// device they are signed in on carries it: an owner makes another by
    /// changing this. The one superadmin is nobody's to change or remove.
    #[serde(default)]
    pub role: String,
    #[serde(default)]
    pub created_at: u64,
    /// When a Mac of theirs last beat, and before any has, when they first
    /// traded a code in. `None`: nobody has ever signed in as them.
    #[serde(default)]
    pub last_seen_at: Option<u64>,
    /// How many Macs this person is signed in on, counted by the members
    /// route. Zero on a record that came from somewhere else — a redeem
    /// answers with the person, not with a census of them.
    #[serde(default)]
    pub devices: u32,
}

/// A pending invite, as `POST /api/auth/invites` answers. The code is not in
/// it and never comes back from the worker — the app is the only place it
/// ever exists in the clear.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct InviteRecord {
    pub id: String,
    #[serde(default)]
    pub member_id: String,
    #[serde(default)]
    pub email: String,
    #[serde(default)]
    pub name: String,
    #[serde(default)]
    pub created_at: u64,
    #[serde(default)]
    pub expires_at: u64,
}

/// What a redeemed code answers with: this device's own token, handed over
/// exactly once — the domain keeps only its sha256 from here on.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RedeemedToken {
    pub token: String,
    #[serde(default)]
    pub token_id: String,
    #[serde(default)]
    pub member: MemberRecord,
}

/// One signed-in device — a Mac, an iPhone — as `GET /api/auth/devices`
/// lists it. Never the credential: its person, and an owner, are told who
/// holds one and may take it away, never what it is — a list of tokens would
/// be a list of keys.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DeviceRecord {
    pub id: String,
    #[serde(default)]
    pub member_id: String,
    #[serde(default)]
    pub email: String,
    /// The `x-doklin-device` id that redeemed it — how a device recognizes
    /// its own row in the list.
    #[serde(default)]
    pub device_id: Option<String>,
    #[serde(default)]
    pub device_name: Option<String>,
    #[serde(default)]
    pub created_at: u64,
}

/* ---------- Tagging an agent ---------- */

/// A tag of an agent in a comment, as the domain is told it
/// (`POST /api/auth/agents/<id>/tags`): the note, the thread, when the
/// comment was written and what it says.
#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct NewAgentTag {
    /// The section the note is in, `""` Library.
    pub space: String,
    pub file: String,
    pub thread: String,
    pub comment: u64,
    pub said: String,
}

/// What became of one, for the line only its person sees (`AgentTag`,
/// cloud-worker/src/wire.ts): `sent`, `trying` or `failed`, and from this
/// device alone `waiting`, while its comment is not on the domain
/// (agent_tags.rs).
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct AgentTag {
    pub agent: String,
    pub thread: String,
    pub comment: u64,
    pub state: String,
    /// `down` or `key`: why it is tried again, or was not delivered.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub why: Option<String>,
    pub at: u64,
}

/* ---------- Integrations ---------- */

/// Where an integration's notes go: a section ("" Library) and a folder of
/// it ("" its top), which nobody may have made yet.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
pub struct IntegrationFolder {
    #[serde(default)]
    pub space: String,
    #[serde(default)]
    pub dir: String,
}

/// The account a connection is with, as its service names it: either may be
/// "".
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
pub struct IntegrationAccount {
    #[serde(default)]
    pub name: String,
    #[serde(default)]
    pub email: String,
}

/// The note a thing became: its section and its file there, which is what a
/// link to a page names it by (link.rs).
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
pub struct IntegrationNote {
    #[serde(default)]
    pub space: String,
    #[serde(default)]
    pub file: String,
}

/// One thing a service said is ready: `in` is a note now, `waiting` is on
/// its way, `left` was left out (`IntegrationItem`,
/// cloud-worker/src/wire.ts).
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
pub struct IntegrationItem {
    #[serde(default)]
    pub state: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub why: Option<String>,
    #[serde(default)]
    pub title: Option<String>,
    #[serde(default)]
    pub at: u64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub note: Option<IntegrationNote>,
}

/// How often a service that is asked for what is new is, in minutes, when it
/// last answered, and when it is asked next.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
pub struct IntegrationChecks {
    #[serde(default)]
    pub every: u32,
    #[serde(default)]
    pub last: Option<u64>,
    #[serde(default)]
    pub next: Option<u64>,
}

/// A folder at the service, not here.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
pub struct OutsideFolder {
    #[serde(default)]
    pub id: String,
    #[serde(default)]
    pub name: String,
}

/// This person's own connection with a service (`Connection`,
/// cloud-worker/src/wire.ts, whose words say what each is). The apps are told
/// it as it came: the frontend reads it with the worker's own type, the
/// iPhone with its own (`Connection`, Payloads.swift): change all three.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Connection {
    #[serde(default)]
    pub service: String,
    #[serde(default)]
    pub how: String,
    #[serde(default)]
    pub account: IntegrationAccount,
    #[serde(default)]
    pub made_at: u64,
    #[serde(default)]
    pub folder: Option<IntegrationFolder>,
    #[serde(default)]
    pub private: bool,
    #[serde(default)]
    pub heard_at: Option<u64>,
    #[serde(default)]
    pub unsigned: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub checks: Option<IntegrationChecks>,
    #[serde(default)]
    pub only: Vec<OutsideFolder>,
    #[serde(default)]
    pub typed: bool,
    #[serde(default)]
    pub trouble: Option<String>,
    #[serde(default)]
    pub trouble_at: Option<u64>,
    #[serde(default)]
    pub waiting: u32,
    #[serde(default)]
    pub recent: Vec<IntegrationItem>,
}

/// Somebody else's connection, as an owner is shown it: whose, and the
/// folder, unless it is one the owner can't open (`hidden`).
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OthersConnection {
    #[serde(default)]
    pub service: String,
    #[serde(default)]
    pub member: String,
    #[serde(default)]
    pub made_at: u64,
    #[serde(default)]
    pub folder: Option<IntegrationFolder>,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub hidden: bool,
}

/// `GET /api/integrations`: this person's own connections, and to an owner
/// everybody else's.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
pub struct Integrations {
    #[serde(default)]
    pub connections: Vec<Connection>,
    #[serde(default)]
    pub others: Vec<OthersConnection>,
}

/// What changes of a connection: any of them.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
pub struct IntegrationChange {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub folder: Option<IntegrationFolder>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub private: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub typed: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub every: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub only: Option<Vec<OutsideFolder>>,
    /// The time zone its person is in, by name: the days its notes are
    /// called by.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub zone: Option<String>,
}

/// What a service is to be given to call the domain by. Shown to its person
/// and kept nowhere here.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
pub struct IntegrationWebhook {
    #[serde(default)]
    pub url: String,
    #[serde(default)]
    pub secret: String,
}

/* ---------- Agents ---------- */

/// An agent as the domain lists one: an identity that is not a person, which
/// belongs to one — or, a workspace agent, to nobody — with what it may do,
/// the machines it is logged in on and the login code nobody has used yet.
/// Never a credential.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentRecord {
    pub id: String,
    #[serde(default)]
    pub name: String,
    /// `read`, `comment`, `edit`, `publish` — the ones its person ticked.
    /// `read` is always among them.
    #[serde(default)]
    pub scopes: Vec<String>,
    #[serde(default)]
    pub created_at: u64,
    /// When it last made a request, to the hour. None until it has.
    #[serde(default)]
    pub last_used_at: Option<u64>,
    /// Whose it is: the member it belongs to. None for a workspace agent.
    #[serde(default)]
    pub member_id: Option<String>,
    /// Whether that is whoever asked. An agent that is somebody else's is
    /// listed to an owner, who may remove it and nothing more.
    #[serde(default)]
    pub mine: bool,
    #[serde(default)]
    pub machines: Vec<AgentMachine>,
    /// The login code nobody has used yet — only ever on one the asker may
    /// log in: their own, or for an owner a workspace agent.
    #[serde(default)]
    pub code: Option<AgentCode>,
    /// Where it is called, as the domain said it (`Webhook` of the asker's
    /// own, `OthersWebhook` of somebody else's, cloud-worker/src/wire.ts).
    #[serde(default)]
    pub webhook: Option<serde_json::Value>,
}

/// `GET /api/auth/agents`: the asker's personal agents — for an owner
/// everybody's — and, to an owner alone, the workspace agents (None to
/// anybody else, who may not manage them).
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentLists {
    #[serde(default)]
    pub agents: Vec<AgentRecord>,
    #[serde(default)]
    pub workspace_agents: Option<Vec<AgentRecord>>,
}

/// One machine an agent is logged in on: what `doklin login` left there,
/// named by what the machine calls itself.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentMachine {
    pub id: String,
    #[serde(default)]
    pub host: String,
    #[serde(default)]
    pub created_at: u64,
}

/// A login code nobody has traded in yet. The code is not in it and never
/// comes back from the worker.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentCode {
    pub id: String,
    #[serde(default)]
    pub created_at: u64,
    #[serde(default)]
    pub expires_at: u64,
}

/// One public page, as an owner is told of it: what its address tells the
/// internet, and nothing of the section it was published from.
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EveryPage {
    pub slug: String,
    #[serde(default)]
    pub title: String,
    /// Who published it, as a name.
    #[serde(default)]
    pub by: String,
    #[serde(default)]
    pub at: u64,
    /// In the shared workspace, where everyone here can open its file.
    #[serde(default)]
    pub shared: bool,
}

/// `GET /api/pages`.
#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EveryPages {
    #[serde(default)]
    pub pages: Vec<EveryPage>,
}

/// One round of `POST /api/admin/wipe`; repeat while `remaining`. The last
/// says how many Drive files a bucket lock held (`driveKept`).
#[derive(Clone, Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WipeRound {
    #[serde(default)]
    pub purged: u64,
    #[serde(default)]
    pub remaining: bool,
    #[serde(default)]
    pub drive_kept: u64,
}

/// What a share is made from (`POST /api/spaces`).
#[derive(Clone, Debug)]
pub struct NewShare {
    /// Minted by this device: the same id again is the same share.
    pub id: String,
    /// `Folder` or `Document`.
    pub kind: SpaceKind,
    pub name: String,
    /// The section its item sits in.
    pub parent: String,
    /// The folder of that section the item is in, `""` its top.
    pub dir: String,
    /// Where the item is in that section now: a folder's path, a document's
    /// without its extension.
    pub was: String,
    /// The people to share it with, by member id.
    pub members: Vec<String>,
}

/// What a private library is made from (`POST /api/spaces`, `kind: "team"`).
/// It sits in no section, so it is its name and its people.
#[derive(Clone, Debug)]
pub struct NewLibrary {
    /// Minted by this device: the same id again is the same library.
    pub id: String,
    pub name: String,
    /// The people in it beside its maker, by member id.
    pub members: Vec<String>,
}

/// `DELETE /api/spaces/<id>`: a share that held something is kept, to be
/// restored; one that held nothing is erased, in rounds — repeat while
/// `remaining`.
#[derive(Clone, Debug, Deserialize)]
pub struct DeleteRound {
    #[serde(default)]
    pub kept: bool,
    #[serde(default)]
    pub remaining: bool,
}

/// A private library left with nobody, as the superadmin is told of it
/// (`GET /api/spaces/unowned`): theirs to take over until the sweep erases
/// it, thirty days after `deleted_at`. Mirrors `Unowned`
/// (cloud-worker/src/wire.ts), `CloudUnowned` (src/cloud.ts) and the
/// iPhone's `UnownedLibrary` (ios/DoklinKit, Payloads.swift): change all
/// four.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UnownedLibrary {
    pub id: String,
    #[serde(default)]
    pub name: String,
    /// Who made it, by member id.
    #[serde(default)]
    pub by: String,
    #[serde(default)]
    pub created_at: u64,
    #[serde(default)]
    pub deleted_at: u64,
}

/* ---------- Errors ---------- */

#[derive(Clone, Debug)]
pub enum RemoteError {
    /// Transport-level failure — the domain is unreachable, not wrong.
    Offline(String),
    /// Token rejected: the domain does not know it — a rotated secret, a
    /// wiped domain. Never a database that could not answer: the worker says
    /// that with a `503` (cloud-worker/src/api.ts).
    Unauthorized,
    /// An owner took this credential away: the person was removed, or this
    /// Mac signed out (`401 {removed: true}`). The one refusal that has this
    /// Mac delete its copy of the workspace, so it is
    /// never inferred — only read off the worker's own word.
    Removed,
    /// The caller's role may not do that (cloud-worker/src/roles.ts).
    Forbidden,
    /// Not bound, or the object is gone.
    NotFound,
    /// `409 {code: "stale"}` on a change of a file list: a row it was made
    /// over, or a part it replaces, changed since it was read. Nothing was
    /// stored; the list is read again and the change made again over it.
    /// `412` on the version index, the same of its etag.
    Conflict,
    /// `410`: this app is older than the release the domain's worker marks
    /// mandatory (cloud-worker/src/clients.ts; change both) — update the app.
    /// The worker's sentence, which says so.
    TooOld(String),
    /// `409` on a bind: the domain already holds this workspace.
    AlreadyBound(WorkspaceRecord),
    /// `409 {taken}` on a change of a file list: these public addresses are
    /// another section's on this domain, so the change naming them was not
    /// stored.
    Taken(Vec<String>),
    /// `409 {code: "id_taken"}` on a share: the id this device minted is
    /// somebody else's. Mint another.
    IdTaken,
    /// `429`: the worker's loop catcher says this device is sending too
    /// much. The number is how many seconds it asked for (`Retry-After`).
    Slowed(u64),
    /// Cloudflare's own page for an account past its daily requests (error
    /// 1027): nothing on this domain answers until 00:00 UTC.
    DailyLimit,
    /// Cloudflare's own page for a request it cut off (error 1102: on
    /// Workers Free, past 10 ms of CPU). The request may have landed: what
    /// sync sends is safe to send again — a change by the rows it was made
    /// over, a blob by its hash — and the next pass does.
    CutOff,
    Other(String),
}

impl RemoteError {
    /// An answer about this device or its account, not about the request
    /// that heard it: this app is too old, its sign-in is unknown or was
    /// taken away, the account's day is used up, the domain asks it to slow
    /// down. Whichever request hears one, it is the status
    /// (`Engine::heard_failure`): an idle device sends nothing but polls. The
    /// browser reads a `410` the same way on every request
    /// (`src/web/http.ts`), and so does `doklin` (`cli/src/http.rs`). Not
    /// `Offline`: a dropped connection is not the domain's word.
    pub fn about_this_device(&self) -> bool {
        matches!(
            self,
            RemoteError::TooOld(_)
                | RemoteError::Unauthorized
                | RemoteError::Removed
                | RemoteError::DailyLimit
                | RemoteError::Slowed(_)
        )
    }
}

impl std::fmt::Display for RemoteError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            RemoteError::Offline(m) => write!(f, "offline: {}", m),
            RemoteError::Unauthorized => write!(f, "unauthorized"),
            RemoteError::Removed => write!(f, "your access to this workspace was removed"),
            RemoteError::Forbidden => write!(f, "only an owner can do that"),
            RemoteError::NotFound => write!(f, "not found"),
            RemoteError::Conflict => write!(f, "changed since it was read"),
            RemoteError::TooOld(m) => write!(f, "{}", m),
            RemoteError::AlreadyBound(w) => write!(f, "already bound to \"{}\"", w.name),
            RemoteError::Taken(slugs) => write!(f, "already taken on this domain: {}", slugs.join(", ")),
            RemoteError::IdTaken => write!(f, "that id is taken"),
            RemoteError::Slowed(_) => write!(f, "the domain asked this device to slow down"),
            RemoteError::DailyLimit => write!(f, "today's Cloudflare requests are used up"),
            RemoteError::CutOff => write!(
                f,
                "Cloudflare cut that request off — past the CPU a request may use on Workers Free. Try again in a moment"
            ),
            RemoteError::Other(m) => write!(f, "{}", m),
        }
    }
}

pub type RemoteResult<T> = Result<T, RemoteError>;

/* ---------- The trait ---------- */

/// Everything the engine needs from the worker. Methods return
/// `impl Future + Send` (rather than plain `async fn`) so the engine's task
/// stays spawnable on the multithreaded runtime.
pub trait Remote: Send + Sync + 'static {
    /// What this remote — and every space remote made from it — has sent
    /// today: counted as each request goes out.
    fn usage(&self) -> &Usage;
    fn meta(&self) -> impl std::future::Future<Output = RemoteResult<Meta>> + Send;
    fn bind(
        &self,
        name: &str,
        device_name: &str,
    ) -> impl std::future::Future<Output = RemoteResult<Bound>> + Send;
    /// The 15-second poll. With no beat it is a `GET` and writes nothing;
    /// with one it is a `POST` that also says this Mac is here, or leaving.
    fn poll(&self, beat: Option<&Beat>) -> impl std::future::Future<Output = RemoteResult<PollResponse>> + Send;

    /* ----- notifications ----- */

    /// `GET /api/notifications`: one page of what this person was told,
    /// newest first — the newest, or the one a page's `next` leads to
    /// (`before`). Only what they can open now is in it.
    fn notifications(
        &self,
        before: Option<&str>,
    ) -> impl std::future::Future<Output = RemoteResult<NotificationsPage>> + Send;

    /// `POST /api/notifications/read`: mark these read, or — with none named
    /// — every one this person is shown. Read is the person's, on every
    /// device of theirs. Answers how many are unread after.
    fn read_notifications(
        &self,
        ids: Option<&[String]>,
    ) -> impl std::future::Future<Output = RemoteResult<u32>> + Send;

    /// `POST /api/notifications/mentions`: the documents this device just
    /// synced a new mention in, and whom each mentions — `MENTION_DOCS` of
    /// them at most. The domain tells each of those people who can open the
    /// document, and never this device's own person.
    fn tell_mentioned(&self, items: &[Mentioned]) -> impl std::future::Future<Output = RemoteResult<()>> + Send;

    /// `POST /api/auth/agents/<agent>/tags`: this person tagged an agent of
    /// theirs, and the domain calls it. Answers once its service has, or did
    /// not in time. Said twice, it is called once.
    fn tag_agent(&self, agent: &str, tag: &NewAgentTag) -> impl std::future::Future<Output = RemoteResult<AgentTag>> + Send;

    /// `GET /api/auth/agents/tags`: this person's tags on one note.
    fn agent_tags(&self, space: &str, file: &str) -> impl std::future::Future<Output = RemoteResult<Vec<AgentTag>>> + Send;

    /// `GET /api/history`: the versions the domain keeps of a note, newest
    /// first, in every section this person can open. `NotFound` for a file
    /// that is no note there, and from a worker from before this.
    fn note_history(&self, space: &str, file: &str) -> impl std::future::Future<Output = RemoteResult<NoteHistory>> + Send;

    /// `PUT /api/history/name`: call a version something, or nothing again.
    fn name_version(
        &self,
        space: &str,
        file: &str,
        rev: u64,
        name: Option<&str>,
    ) -> impl std::future::Future<Output = RemoteResult<()>> + Send;

    /// `PUT /api/push`: this device signs up to be told while its app is
    /// closed — where Apple reaches it, and the key what it is sent is
    /// sealed with. Said again, it takes the place of what was said.
    /// `NotFound` from a worker from before this.
    fn push_sign_up(&self, sign_up: &SignUp) -> impl std::future::Future<Output = RemoteResult<()>> + Send;

    /// `DELETE /api/push`: no longer.
    fn push_sign_off(&self) -> impl std::future::Future<Output = RemoteResult<()>> + Send;

    /* ----- spaces ----- */

    /// This credential again, with every sync call — the file list, the
    /// blobs, the version store — aimed at one space: `/api/spaces/<id>/…`,
    /// the same routes behind the domain's check of who can open it. A
    /// `NotFound` from one means this person cannot open it any more, or it
    /// is gone; the two are one answer.
    fn space(&self, id: &str) -> Self
    where
        Self: Sized;

    /// `PUT /api/spaces/private`: this person's My files, made if it was not
    /// there. Answers the same space every time.
    fn ensure_private(&self) -> impl std::future::Future<Output = RemoteResult<SpaceEntry>> + Send;

    /// `POST /api/spaces`: share a folder or a document with the people
    /// named — people already in the workspace. Its maker is not one of
    /// them: they open it because they open the section it sits in.
    fn create_space(&self, share: &NewShare) -> impl std::future::Future<Output = RemoteResult<SpaceEntry>> + Send;

    /// `POST /api/spaces`, `kind: "team"`: make a private library, with its
    /// maker and the people named in it.
    fn create_library(&self, library: &NewLibrary) -> impl std::future::Future<Output = RemoteResult<SpaceEntry>> + Send;

    /// `PATCH /api/spaces/<id> {name}`: rename a shared folder or a private
    /// library, for everyone.
    fn rename_space(&self, id: &str, name: &str) -> impl std::future::Future<Output = RemoteResult<()>> + Send;

    /// `PATCH /api/spaces/<id> {parent, dir}`: the share sits in another
    /// section now, in that folder of it.
    fn move_space(
        &self,
        id: &str,
        parent: &str,
        dir: &str,
    ) -> impl std::future::Future<Output = RemoteResult<SpaceEntry>> + Send;

    /// `PUT /api/spaces/<id>/members/<member>`: share it with one more
    /// person. Answers the share as it now is.
    fn add_space_member(
        &self,
        id: &str,
        member: &str,
    ) -> impl std::future::Future<Output = RemoteResult<SpaceEntry>> + Send;

    /// `DELETE /api/spaces/<id>/members/<member>`: stop sharing it with a
    /// person, the caller included.
    fn remove_space_member(
        &self,
        id: &str,
        member: &str,
    ) -> impl std::future::Future<Output = RemoteResult<()>> + Send;

    /// `DELETE /api/spaces/<id>`: delete a share for everyone.
    fn delete_space(&self, id: &str) -> impl std::future::Future<Output = RemoteResult<DeleteRound>> + Send;

    /// `POST /api/spaces/<id>/restore`: a deleted share back, as it was.
    fn restore_space(&self, id: &str) -> impl std::future::Future<Output = RemoteResult<SpaceEntry>> + Send;

    /// `GET /api/spaces/unowned`: the private libraries left with nobody,
    /// oldest first. The superadmin's to ask; `Forbidden` to anyone else.
    fn unowned_libraries(&self) -> impl std::future::Future<Output = RemoteResult<Vec<UnownedLibrary>>> + Send;

    /// `POST /api/spaces/<id>/adopt`: the superadmin becomes the one person
    /// of a private library that has nobody, and it is restored with what
    /// was shared from inside it. `NotFound` for one that has people again,
    /// or that the sweep has erased.
    fn adopt_library(&self, id: &str) -> impl std::future::Future<Output = RemoteResult<SpaceEntry>> + Send;
    /// `GET /api/files`: one page of this section's file list — the rows
    /// changed since `since`, after the page `after` names (`super::list`).
    fn list_page(&self, since: u64, after: Option<&str>) -> impl std::future::Future<Output = RemoteResult<ListPage>> + Send;
    /// `POST /api/files`: store a change of this section's file list,
    /// answering its number and the making of the files it left live.
    /// `Conflict` when a row it was made over, or a part it replaces,
    /// changed since; `Taken` when an address it names is another section's.
    fn post_change(&self, change: &Change) -> impl std::future::Future<Output = RemoteResult<Stored>> + Send;
    fn get_blob(
        &self,
        file_id: &str,
        hash: &str,
    ) -> impl std::future::Future<Output = RemoteResult<Vec<u8>>> + Send;
    fn put_blob(
        &self,
        file_id: &str,
        hash: &str,
        bytes: Vec<u8>,
        content_type: &str,
    ) -> impl std::future::Future<Output = RemoteResult<()>> + Send;
    /* ----- the version store ----- */

    /// The index and its etag; None when the workspace has never mirrored.
    fn get_versions_index(
        &self,
    ) -> impl std::future::Future<Output = RemoteResult<Option<(VersionsIndex, String)>>> + Send;
    /// CAS the index. `base_etag` is `versions::NO_INDEX` ("*") to create
    /// one; a lost race is `RemoteError::Conflict`.
    fn put_versions_index(
        &self,
        base_etag: &str,
        index: &VersionsIndex,
    ) -> impl std::future::Future<Output = RemoteResult<String>> + Send;
    /// The snapshot's bytes, gzip'd as the device wrote them.
    fn get_version_snapshot(
        &self,
        id: &str,
    ) -> impl std::future::Future<Output = RemoteResult<Vec<u8>>> + Send;
    fn put_version_snapshot(
        &self,
        id: &str,
        gz: Vec<u8>,
    ) -> impl std::future::Future<Output = RemoteResult<()>> + Send;
    fn delete_version_snapshot(&self, id: &str) -> impl std::future::Future<Output = RemoteResult<()>> + Send;
    /// One page of the version blob inventory: (hash, uploaded-at ms) plus
    /// the cursor for the next page, if there is one.
    fn list_version_blobs(
        &self,
        cursor: Option<&str>,
    ) -> impl std::future::Future<Output = RemoteResult<(Vec<(String, u64)>, Option<String>)>> + Send;
    fn get_version_blob(&self, hash: &str) -> impl std::future::Future<Output = RemoteResult<Vec<u8>>> + Send;
    fn put_version_blob(
        &self,
        hash: &str,
        gz: Vec<u8>,
    ) -> impl std::future::Future<Output = RemoteResult<()>> + Send;
    fn delete_version_blob(&self, hash: &str) -> impl std::future::Future<Output = RemoteResult<()>> + Send;

    fn wipe(&self) -> impl std::future::Future<Output = RemoteResult<WipeRound>> + Send;

    /* ----- people ----- */

    /// `POST /api/auth/invites` (owner): put a pending invite on `email`,
    /// creating that person if the address is new, and replacing whatever
    /// invite they had. Only `sha256(code)` goes up — the code itself never
    /// leaves the app.
    fn create_invite(
        &self,
        email: &str,
        name: Option<&str>,
        code_hash: &str,
        expires_at: u64,
    ) -> impl std::future::Future<Output = RemoteResult<InviteRecord>> + Send;

    /// `POST /api/auth/join`: trade a code for this device's own token. The
    /// one call made with **no bearer at all**, because answering it is how
    /// a Mac gets one — so it is also the one call whose `Unauthorized` says
    /// "that code is no good", not "that token is".
    fn redeem(
        &self,
        code: &str,
        device_name: &str,
    ) -> impl std::future::Future<Output = RemoteResult<RedeemedToken>> + Send;

    /// `GET /api/auth/members`: everyone, with a role, a device count and a
    /// last-seen — the People list, which every person here may read.
    fn list_members(&self) -> impl std::future::Future<Output = RemoteResult<Vec<MemberRecord>>> + Send;

    /// `PATCH /api/auth/members/<id>` (owner): make someone an owner, or a
    /// member again. Every Mac they are signed in on carries the new role on
    /// its next request. The worker refuses the caller's own row and the
    /// superadmin's, with a sentence that says which.
    fn set_member_role(
        &self,
        id: &str,
        role: &str,
    ) -> impl std::future::Future<Output = RemoteResult<MemberRecord>> + Send;

    /// `DELETE /api/auth/members/<id>` (owner): the person and every
    /// credential they hold, in one batch. Each of their Macs is told so on
    /// its next request, and deletes its copy. Refused, like a role change,
    /// for the caller's own row and the superadmin's.
    fn delete_member(&self, id: &str) -> impl std::future::Future<Output = RemoteResult<()>> + Send;

    /// `GET /api/auth/invites` (owner): the pending, unexpired ones.
    fn list_invites(&self) -> impl std::future::Future<Output = RemoteResult<Vec<InviteRecord>>> + Send;

    /// `DELETE /api/auth/invites/<id>` (owner): withdraw a code before
    /// anybody trades it in.
    fn delete_invite(&self, id: &str) -> impl std::future::Future<Output = RemoteResult<()>> + Send;

    /// `POST /api/auth/devices/code`: a one-time code for another device of
    /// this person's own, replacing the pending code they had. Only
    /// `sha256(code)` goes up. `POST /api/auth/join` redeems it, as it does
    /// an invite — to the domain it is one, for somebody already here.
    fn device_code(
        &self,
        code_hash: &str,
        expires_at: u64,
    ) -> impl std::future::Future<Output = RemoteResult<()>> + Send;

    /// `GET /api/auth/devices`: this person's signed-in devices — for an
    /// owner, everybody's.
    fn list_devices(&self) -> impl std::future::Future<Output = RemoteResult<Vec<DeviceRecord>>> + Send;

    /// `DELETE /api/auth/devices/<id>` (its person, or an owner — but a
    /// superadmin's device is theirs alone): sign one device out. It takes effect on that device's very next request — the
    /// bearer resolves through the table, so there is no session to expire —
    /// and that device deletes its copy when it hears.
    fn sign_out_device(&self, id: &str) -> impl std::future::Future<Output = RemoteResult<()>> + Send;

    /// `DELETE /api/auth/session`: this device ending its own sign-in. The
    /// domain forgets it and tells it to delete nothing — leaving is not
    /// being shown the door.
    fn end_session(&self) -> impl std::future::Future<Output = RemoteResult<()>> + Send;
}

/* ---------- HTTP remote (the real worker) ---------- */

#[derive(Clone)]
pub struct HttpRemote {
    client: reqwest::Client,
    endpoint: String,
    token: String,
    device_id: String,
    app: String,
    /// `spaces/<id>/` when this remote is one space's (`Remote::space`), and
    /// empty for the shared workspace: what the sync routes sit under.
    scope: String,
    /// Where each request is counted. A remote made for one command, before
    /// a workspace has sync state, counts into a counter nobody keeps.
    usage: Usage,
}

impl HttpRemote {
    /// `app` is what `x-doklin-client` says: which app speaks, and which
    /// version of it (`Setup::client`).
    pub fn new(endpoint: &str, token: &str, device_id: &str, app: &str) -> Self {
        HttpRemote {
            client: http_client(),
            endpoint: endpoint.trim_end_matches('/').to_string(),
            token: token.to_string(),
            device_id: device_id.to_string(),
            app: app.to_string(),
            scope: String::new(),
            usage: Usage::default(),
        }
    }

    /// The same remote, counting into `usage` — the workspace's own count.
    pub fn counted(self, usage: Usage) -> Self {
        HttpRemote { usage, ..self }
    }

    fn url(&self, tail: &str) -> String {
        format!("{}/api/{}", self.endpoint, tail)
    }

    /// A sync route — file list, blobs, versions — of whichever section this
    /// remote is aimed at.
    fn sync_url(&self, tail: &str) -> String {
        format!("{}/api/{}{}", self.endpoint, self.scope, tail)
    }

    /// The two headers every request carries: which device speaks
    /// (presence, the binding's `createdBy`) and which app version (a worker
    /// turns away one older than its minimum, `410`). Never authority —
    /// `redeem` sends these and nothing else, because it has nothing else to
    /// send.
    fn tags(&self, req: reqwest::RequestBuilder) -> reqwest::RequestBuilder {
        req.header("x-doklin-device", &self.device_id)
            .header("x-doklin-client", &self.app)
    }

    /// The bearer, plus the attribution headers — and the one place every
    /// request with a bearer is counted. Every so often one also says how
    /// many this device has sent today (`x-doklin-used`), which is how the
    /// domain knows what everyone together has spent.
    fn auth(&self, req: reqwest::RequestBuilder) -> reqwest::RequestBuilder {
        let req = self.tags(req).header("authorization", format!("Bearer {}", self.token));
        match self.usage.count() {
            Some(used) => req.header("x-doklin-used", used.to_string()),
            None => req,
        }
    }
}

impl HttpRemote {
    /// `DELETE /api/auth/<kind>/<id>` — the shape all three revocations
    /// take. A `404` is left as it is: the caller decides whether "already
    /// gone" is the same as done (mod.rs: it is).
    fn revoke<'a>(&'a self, kind: &str, id: &str) -> impl std::future::Future<Output = RemoteResult<()>> + Send + 'a {
        let url = self.url(&format!("auth/{}/{}", kind, id));
        async move {
            let res = self.auth(self.client.delete(url)).send().await.map_err(transport_err)?;
            status_of(res).await.map(|_| ())
        }
    }

    /// One of the identity lists, by its route and the key its body carries.
    fn list_of<'a, T: serde::de::DeserializeOwned + 'a>(
        &'a self,
        kind: &'static str,
    ) -> impl std::future::Future<Output = RemoteResult<Vec<T>>> + Send + 'a {
        let url = self.url(&format!("auth/{}", kind));
        async move {
            let res = self.auth(self.client.get(url)).send().await.map_err(transport_err)?;
            let res = status_of(res).await?;
            read_list(res, kind).await
        }
    }
}

/// Trading the domain's key. Inherent rather than part of [`Remote`] for the
/// reason the agent routes below are: the engine never trades — the
/// manager's commands do (mod.rs), holding an `HttpRemote` whose bearer is
/// the key.
impl HttpRemote {
    /// `POST /api/auth/recover`: trade the key this remote holds for this
    /// device's own sign-in, as the superadmin — `email`'s person, who
    /// becomes it. The key works once: a spent one, like a wrong one, is
    /// `Unauthorized`.
    pub async fn recover(&self, email: &str, name: Option<&str>, device_name: &str) -> RemoteResult<RedeemedToken> {
        let body = json!({ "email": email, "name": name, "deviceId": self.device_id, "deviceName": device_name });
        let res = self
            .auth(self.client.post(self.url("auth/recover")))
            .header("content-type", "application/json")
            .body(serde_json::to_vec(&body).unwrap_or_default())
            .send()
            .await
            .map_err(transport_err)?;
        let res = status_of(res).await?;
        res.json::<RedeemedToken>().await.map_err(transport_err)
    }
}

/// A person's agent routes (`/api/auth/agents…`). Inherent rather than part
/// of [`Remote`]: that trait is what the *engine* needs, so that it can run
/// against an in-memory worker, and the engine never manages agents — only
/// the People view's commands do (mod.rs), and they hold an `HttpRemote`.
impl HttpRemote {
    /// `GET /api/auth/agents`: the agents the asker may see, each with its
    /// machines and pending code.
    pub async fn list_agents(&self) -> RemoteResult<AgentLists> {
        let res = self.auth(self.client.get(self.url("auth/agents"))).send().await.map_err(transport_err)?;
        let res = status_of(res).await?;
        res.json::<AgentLists>()
            .await
            .map_err(|e| RemoteError::Other(format!("the domain's agents didn't parse: {}", e)))
    }

    /// `POST /api/auth/agents`: add an agent with its first login code on
    /// it — the asker's own, or with `workspace` a workspace agent, which
    /// only an owner makes. Only `sha256(code)` goes up, as with an invite.
    pub async fn create_agent(
        &self,
        name: &str,
        scopes: &[String],
        code_hash: &str,
        expires_at: u64,
        workspace: bool,
    ) -> RemoteResult<AgentRecord> {
        let body = json!({ "name": name, "scopes": scopes, "codeHash": code_hash, "expiresAt": expires_at, "workspace": workspace });
        let v = self.post_json("auth/agents", &body).await?;
        serde_json::from_value(v.get("agent").cloned().unwrap_or_default())
            .map_err(|e| RemoteError::Other(format!("the domain's answer wasn't an agent: {}", e)))
    }

    /// `POST /api/auth/agents/<id>`: rename it, or change what it may do.
    /// Takes effect on the agent's next request.
    pub async fn update_agent(&self, id: &str, name: Option<&str>, scopes: Option<&[String]>) -> RemoteResult<()> {
        let mut body = serde_json::Map::new();
        if let Some(name) = name {
            body.insert("name".into(), json!(name));
        }
        if let Some(scopes) = scopes {
            body.insert("scopes".into(), json!(scopes));
        }
        self.post_json(&format!("auth/agents/{}", id), &serde_json::Value::Object(body)).await.map(|_| ())
    }

    /// `POST /api/auth/agents/<id>/code`: a fresh login code, replacing any
    /// the agent had — for another machine, or after the first ran out.
    pub async fn new_agent_code(&self, id: &str, code_hash: &str, expires_at: u64) -> RemoteResult<AgentCode> {
        let body = json!({ "codeHash": code_hash, "expiresAt": expires_at });
        let v = self.post_json(&format!("auth/agents/{}/code", id), &body).await?;
        serde_json::from_value(v.get("code").cloned().unwrap_or_default())
            .map_err(|e| RemoteError::Other(format!("the domain's answer wasn't a login code: {}", e)))
    }

    /// `DELETE /api/auth/agents/<id>`: the agent and every token it holds.
    pub async fn delete_agent(&self, id: &str) -> RemoteResult<()> {
        self.revoke("agents", id).await
    }

    /// `DELETE /api/auth/agents/<id>/tokens/<tid>`: log one machine out.
    pub async fn delete_agent_machine(&self, agent_id: &str, token_id: &str) -> RemoteResult<()> {
        self.revoke(&format!("agents/{}/tokens", agent_id), token_id).await
    }

    /// `PUT /api/settings/plan`: the Cloudflare plan the domain's account is
    /// on, which the worker derives every limit from. The superadmin's.
    pub async fn set_plan(&self, plan: &str) -> RemoteResult<()> {
        let body = serde_json::to_vec(&json!({ "plan": plan })).unwrap_or_default();
        let res = self
            .auth(self.client.put(self.url("settings/plan")))
            .header("content-type", "application/json")
            .body(body)
            .send()
            .await
            .map_err(transport_err)?;
        status_of(res).await.map(|_| ())
    }

    /// `PUT /api/settings/push`: whether the domain tells phones whose app is
    /// closed. The superadmin's.
    pub async fn set_workspace_push(&self, on: bool) -> RemoteResult<()> {
        let body = serde_json::to_vec(&json!({ "on": on })).unwrap_or_default();
        let res = self
            .auth(self.client.put(self.url("settings/push")))
            .header("content-type", "application/json")
            .body(body)
            .send()
            .await
            .map_err(transport_err)?;
        status_of(res).await.map(|_| ())
    }

    /// `GET /api/pages`: every public address on the domain, whichever
    /// section published the page — an owner's to read.
    pub async fn list_every_page(&self) -> RemoteResult<EveryPages> {
        let res = self.auth(self.client.get(self.url("pages"))).send().await.map_err(transport_err)?;
        let res = status_of(res).await?;
        res.json::<EveryPages>().await.map_err(transport_err)
    }

    /// `DELETE /api/pages/<slug>`: take a page down, whoever published it.
    pub async fn take_down_page(&self, slug: &str) -> RemoteResult<()> {
        let res = self.auth(self.client.delete(self.url(&format!("pages/{}", slug)))).send().await.map_err(transport_err)?;
        status_of(res).await.map(|_| ())
    }

    /// POST a JSON body with the bearer and read the JSON answer.
    async fn post_json(&self, tail: &str, body: &serde_json::Value) -> RemoteResult<serde_json::Value> {
        let res = self
            .auth(self.client.post(self.url(tail)))
            .header("content-type", "application/json")
            .body(serde_json::to_vec(body).unwrap_or_default())
            .send()
            .await
            .map_err(transport_err)?;
        let res = status_of(res).await?;
        res.json::<serde_json::Value>().await.map_err(transport_err)
    }
}

/// A person's integrations (`/api/integrations…`). Inherent for the reason
/// the agent routes are: the engine brings nothing in, the domain does. Only
/// the Integrations page's commands call these (integrations.rs).
impl HttpRemote {
    /// `GET /api/integrations`.
    pub async fn list_integrations(&self) -> RemoteResult<Integrations> {
        self.integration(reqwest::Method::GET, "", None).await
    }

    /// `PUT /api/integrations/<service>/key`: connect with `key`, or replace
    /// the one there is. A key the service refuses is refused in a sentence.
    pub async fn set_integration_key(&self, service: &str, key: &str) -> RemoteResult<Connection> {
        self.connection(reqwest::Method::PUT, &format!("/{}/key", service), Some(json!({ "key": key }))).await
    }

    /// `POST /api/integrations/<service>/sign-in`: the page to sign in to
    /// the service on. Coming back from it makes the connection.
    pub async fn sign_in_integration(&self, service: &str) -> RemoteResult<String> {
        #[derive(Deserialize)]
        struct Answer {
            url: String,
        }
        self.integration::<Answer>(reqwest::Method::POST, &format!("/{}/sign-in", service), Some(json!({}))).await.map(|answer| answer.url)
    }

    /// `POST /api/integrations/<service>/folders`: this person's folders at
    /// a service they signed in to.
    pub async fn integration_folders(&self, service: &str) -> RemoteResult<Vec<OutsideFolder>> {
        #[derive(Deserialize)]
        struct Answer {
            folders: Vec<OutsideFolder>,
        }
        self.integration::<Answer>(reqwest::Method::POST, &format!("/{}/folders", service), Some(json!({}))).await.map(|answer| answer.folders)
    }

    /// `PATCH /api/integrations/<service>`.
    pub async fn update_integration(&self, service: &str, change: &IntegrationChange) -> RemoteResult<Connection> {
        self.connection(reqwest::Method::PATCH, &format!("/{}", service), Some(json!(change))).await
    }

    /// `GET /api/integrations/<service>/webhook`.
    pub async fn integration_webhook(&self, service: &str) -> RemoteResult<IntegrationWebhook> {
        self.integration(reqwest::Method::GET, &format!("/{}/webhook", service), None).await
    }

    /// `POST /api/integrations/<service>/catch-up`: the one thing that has
    /// waited the longest is brought in, after a service that is asked for
    /// what is new was.
    pub async fn catch_up_integration(&self, service: &str) -> RemoteResult<Connection> {
        self.connection(reqwest::Method::POST, &format!("/{}/catch-up", service), Some(json!({}))).await
    }

    /// `DELETE /api/integrations/<service>`: this person's own, or with
    /// `member`, an owner's to do, that person's.
    pub async fn delete_integration(&self, service: &str, member: Option<&str>) -> RemoteResult<()> {
        let tail = member.map(|member| format!("/{}", member)).unwrap_or_default();
        let request = self.request(reqwest::Method::DELETE, &format!("integrations/{}{}", service, tail));
        status_of(request.send().await.map_err(transport_err)?).await.map(|_| ())
    }

    /// A call whose answer is `{connection}`.
    async fn connection(&self, method: reqwest::Method, tail: &str, body: Option<serde_json::Value>) -> RemoteResult<Connection> {
        #[derive(Deserialize)]
        struct Answer {
            connection: Connection,
        }
        self.integration::<Answer>(method, tail, body).await.map(|answer| answer.connection)
    }

    async fn integration<T: serde::de::DeserializeOwned>(
        &self,
        method: reqwest::Method,
        tail: &str,
        body: Option<serde_json::Value>,
    ) -> RemoteResult<T> {
        let mut request = self.request(method, &format!("integrations{}", tail));
        if let Some(body) = body {
            request = request.header("content-type", "application/json").body(serde_json::to_vec(&body).unwrap_or_default());
        }
        let res = status_of(request.send().await.map_err(transport_err)?).await?;
        res.json::<T>().await.map_err(|e| RemoteError::Other(format!("the domain's integrations didn't parse: {}", e)))
    }
}

impl HttpRemote {
    /// A call about one agent of this person's (`/api/auth/agents/<id>/…`),
    /// answered as it came: the webhook routes' (webhooks.rs).
    pub(crate) async fn agent_call(
        &self,
        method: reqwest::Method,
        agent: &str,
        tail: &str,
        query: &[(&str, &str)],
        body: Option<serde_json::Value>,
    ) -> RemoteResult<serde_json::Value> {
        let mut request = self.request(method, &format!("auth/agents/{}/{}", agent, tail)).query(query);
        if let Some(body) = body {
            request = request.header("content-type", "application/json").body(serde_json::to_vec(&body).unwrap_or_default());
        }
        let res = status_of(request.send().await.map_err(transport_err)?).await?;
        res.json().await.map_err(transport_err)
    }
}

/// The worker updating itself (cloud-worker/src/update.ts): the
/// superadmin's. Inherent for the reason the agent routes are — the engine
/// never updates a worker; the Worker page's command does (worker.rs).
impl HttpRemote {
    /// `GET /api/worker`: what the worker runs, whether it holds a
    /// Cloudflare token, the latest release, and its update.
    pub async fn worker_status(&self) -> Result<WorkerAnswer, StepFailure> {
        let res = self.auth(self.client.get(self.url("worker"))).send().await;
        self.worker_answer(res).await
    }

    /// `PUT /api/worker/cloudflare`: what the superadmin pasted — a token,
    /// or Cloudflare's command that tests it.
    pub async fn worker_connect(&self, paste: &str) -> Result<WorkerAnswer, StepFailure> {
        let res = self
            .auth(self.client.put(self.url("worker/cloudflare")))
            .header("content-type", "application/json")
            .body(serde_json::to_vec(&json!({ "paste": paste })).unwrap_or_default())
            .send()
            .await;
        self.worker_answer(res).await
    }

    /// `POST /api/worker/update…`: one step of an update — `update`,
    /// `update/file`, `update/stage` or `update/switch` — and its answer.
    pub async fn worker_step<T: serde::de::DeserializeOwned>(&self, step: &str, body: serde_json::Value) -> Result<T, StepFailure> {
        let res = self
            .auth(self.client.post(self.url(&format!("worker/{}", step))))
            .header("content-type", "application/json")
            .body(serde_json::to_vec(&body).unwrap_or_default())
            .send()
            .await;
        self.worker_answer(res).await
    }

    /// `GET /api/usage`: what the Cloudflare account has used, the
    /// superadmin's and the owners' to see (cloud-worker/src/usage.ts).
    pub async fn usage(&self) -> Result<UsageAnswer, StepFailure> {
        let res = self.auth(self.client.get(self.url("usage"))).send().await;
        self.worker_answer(res).await
    }

    /// `GET /api/meta` of a version Cloudflare sends nobody to yet, reached
    /// by the override `header` names — or, with none, of whichever version
    /// answers: the WORKER_VERSION it runs and its database's schema, or
    /// what it answered instead. It says nothing of
    /// which app asks — a new worker may turn this app away, and that is no
    /// answer about the worker (cloud-worker/src/clients.ts).
    pub async fn meta_of(&self, header: Option<&str>) -> Result<(u32, Option<u32>), String> {
        let req = self
            .client
            .get(self.url("meta"))
            .header("x-doklin-device", &self.device_id)
            .header("authorization", format!("Bearer {}", self.token));
        let req = match header {
            Some(header) => req.header("cloudflare-workers-version-overrides", header),
            None => req,
        };
        let res = req.send().await.map_err(|e| format!("it couldn't be reached ({})", e))?;
        let status = res.status().as_u16();
        let v: serde_json::Value = res.json().await.unwrap_or_default();
        if status != 200 {
            return Err(match body_error(&v) {
                Some(said) => format!("it answered {}: {}", status, said),
                None => format!("it answered {}", status),
            });
        }
        let version = v.get("version").and_then(|n| n.as_u64()).and_then(|n| u32::try_from(n).ok());
        let d1 = v.get("d1").and_then(|n| n.as_u64()).and_then(|n| u32::try_from(n).ok());
        version.map(|n| (n, d1)).ok_or_else(|| "it answered something that isn't Doklin's worker".to_string())
    }

    /// The answer of a route where the worker asks Cloudflare or GitHub for
    /// the caller (its update, the account's usage): its JSON, or why not
    /// and whether asking again may help.
    async fn worker_answer<T: serde::de::DeserializeOwned>(&self, res: reqwest::Result<reqwest::Response>) -> Result<T, StepFailure> {
        let res = res.map_err(|e| StepFailure::Again(format!("the domain couldn't be reached ({})", e)))?;
        let status = res.status().as_u16();
        // The worker's own sentences: 422 is what was pasted, 502 and 503
        // Cloudflare or GitHub not answering it just now.
        if matches!(status, 409 | 422 | 502 | 503) {
            let body = res.text().await.unwrap_or_default();
            let v: serde_json::Value = serde_json::from_str(&body).unwrap_or_default();
            if v.is_null() && names_code(&body, CUT_OFF_CODE) {
                return Err(StepFailure::Again("Cloudflare cut the request short".into()));
            }
            let said = body_error(&v).unwrap_or_else(|| format!("the domain answered {}", status));
            return Err(if status >= 502 { StepFailure::Again(said) } else { StepFailure::Said(said) });
        }
        let res = status_of(res).await.map_err(|e| match e {
            RemoteError::Offline(m) => StepFailure::Again(m),
            RemoteError::CutOff => StepFailure::Again("Cloudflare cut the request short".into()),
            RemoteError::Slowed(n) => StepFailure::Slowed(n),
            other => StepFailure::Remote(other),
        })?;
        res.json::<T>().await.map_err(|_| StepFailure::Said("the domain's worker answered something this app doesn't read".into()))
    }
}

/// Why a worker-update route didn't answer.
#[derive(Debug)]
pub enum StepFailure {
    /// Asking again may help: the domain, Cloudflare or GitHub couldn't
    /// just now, or a request was cut short.
    Again(String),
    /// The domain asks this device to slow down for so many seconds.
    Slowed(u64),
    /// The worker's sentence: asking again won't change it.
    Said(String),
    /// An answer about this device or its sign-in.
    Remote(RemoteError),
}

/// `GET /api/worker` (cloud-worker/src/update.ts `status`; change all
/// three: cloud-worker/src/wire.ts, ios/DoklinKit/…/Payloads.swift).
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkerAnswer {
    pub version: u32,
    pub connected: bool,
    /// The worker's name on Cloudflare, which the token is made for. None
    /// from a worker before v62: an app reads older workers to update them,
    /// so this answer only gains fields.
    pub script: Option<String>,
    pub latest: Option<WorkerRelease>,
    pub update: Option<WorkerUpdateRow>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkerRelease {
    pub worker: u32,
    pub tag: String,
}

/// The update under way, or the last one. `phase`: files | staged |
/// switched | failed | stopped (left mid-way past what Cloudflare keeps).
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkerUpdateRow {
    pub phase: String,
    pub worker: u32,
    pub tag: String,
    pub files: u64,
    pub sent: u64,
    pub by: String,
    pub at: u64,
    pub error: Option<String>,
}

/// `GET /api/usage` (cloud-worker/src/usage.ts): what the Cloudflare account
/// has used, as its analytics count it, against the plan's allowances. The
/// engine only carries it to the Cloudflare usage page. Change all three:
/// cloud-worker/src/wire.ts `UsageAnswer`, ios/DoklinKit/…/Payloads.swift.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UsageAnswer {
    pub plan: super::pace::Plan,
    /// When Cloudflare was asked, ms.
    pub at: u64,
    /// Today and the 30 UTC days before it, oldest first.
    pub days: Vec<UsageDay>,
    /// Bytes in the domain's database, and in every database on the account.
    pub database: UsageShare,
    /// Bytes in the domain's bucket, and in every bucket on the account.
    pub bucket: UsageShare,
    pub objects: u64,
    /// The UTC month R2's operations are counted from: "2026-12-01".
    pub month: String,
    pub class_a: UsageShare,
    pub class_b: UsageShare,
    pub allowances: UsageAllowances,
}

/// One number, the domain's and the whole account's it is part of.
#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
pub struct UsageShare {
    pub domain: u64,
    pub account: u64,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UsageDay {
    /// "2026-12-11", a UTC day.
    pub day: String,
    pub requests: UsageShare,
    /// The domain's worker's requests Cloudflare cut off.
    pub cut_off: u64,
    /// CPU per request of the domain's worker, ms: the median and the
    /// slowest 1%'s least. None on a day it answered nothing.
    pub cpu_median: Option<f64>,
    pub cpu_slowest: Option<f64>,
    pub rows_read: UsageShare,
    pub rows_written: UsageShare,
}

/// How much the plan allows, and over a UTC "day" or "month".
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct UsageAllowance {
    pub amount: u64,
    pub per: String,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UsageAllowances {
    pub requests: UsageAllowance,
    pub rows_read: UsageAllowance,
    pub rows_written: UsageAllowance,
    pub database: u64,
    pub databases: u64,
    pub bucket: u64,
    pub class_a: u64,
    pub class_b: u64,
    /// None on a plan that gives far more than Doklin's requests take.
    pub cpu_ms: Option<u64>,
}

fn http_client() -> reqwest::Client {
    crate::https::builder()
        .timeout(Duration::from_secs(60))
        .connect_timeout(Duration::from_secs(10))
        .build()
        .expect("reqwest client")
}

pub(crate) fn transport_err(e: reqwest::Error) -> RemoteError {
    RemoteError::Offline(e.to_string())
}

fn body_error(v: &serde_json::Value) -> Option<String> {
    v.get("error").and_then(|e| e.as_str()).map(String::from)
}

/// `{ "<key>": [...] }` — the shape every identity list answers with. A key
/// that is missing reads as an empty list: a domain with nobody on it and a
/// domain that named the array differently are not worth telling apart here,
/// because the routes that answer this are the ones `list_members` already
/// proved exist.
async fn read_list<T: serde::de::DeserializeOwned>(res: reqwest::Response, key: &str) -> RemoteResult<Vec<T>> {
    let v = res.json::<serde_json::Value>().await.map_err(transport_err)?;
    serde_json::from_value(v.get(key).cloned().unwrap_or_else(|| json!([])))
        .map_err(|e| RemoteError::Other(format!("the domain's {} didn't parse: {}", key, e)))
}

/// `{ "space": {...} }` — what the spaces routes answer a change with.
fn read_space_value(v: serde_json::Value) -> RemoteResult<SpaceEntry> {
    serde_json::from_value(v.get("space").cloned().unwrap_or_default())
        .map_err(|e| RemoteError::Other(format!("the domain's answer about that folder didn't parse: {}", e)))
}

async fn read_space(res: reqwest::Response) -> RemoteResult<SpaceEntry> {
    read_space_value(res.json::<serde_json::Value>().await.map_err(transport_err)?)
}

async fn status_of(res: reqwest::Response) -> RemoteResult<reqwest::Response> {
    let status = res.status().as_u16();
    if matches!(status, 200..=299 | 304) {
        return Ok(res);
    }
    let retry_after = retry_after_of(&res);
    let body = res.text().await.unwrap_or_default();
    Err(failure_of(status, retry_after, &body))
}

/// The seconds a refusal asks its caller to wait (`Retry-After`).
pub(crate) fn retry_after_of(res: &reqwest::Response) -> Option<u64> {
    res.headers().get("retry-after").and_then(|v| v.to_str().ok()).and_then(|v| v.trim().parse::<u64>().ok())
}

/// What an answer that is not a success means, by its status and its body.
pub(crate) fn failure_of(status: u16, retry_after: Option<u64>, body: &str) -> RemoteError {
    let v: serde_json::Value = serde_json::from_str(body).unwrap_or_default();
    // Cloudflare answers for an account past its daily requests before the
    // worker runs, with a page of its own, and for a request it cut off with
    // another. Their statuses are not documented, so each is known by what
    // it says.
    if v.is_null() && names_code(body, DAILY_LIMIT_CODE) {
        return RemoteError::DailyLimit;
    }
    if v.is_null() && names_code(body, CUT_OFF_CODE) {
        return RemoteError::CutOff;
    }
    // The worker's own sentence for a status whose body carries one, so what
    // the user reads is what the worker said ("this domain has no database —
    // update the worker") rather than a code with a sentence stapled to it.
    let said = |fallback: &str| body_error(&v).unwrap_or_else(|| fallback.to_string());
    match status {
        // 422 is something pasted that another service would not take: a
        // bot's key (cloud-worker/src/webhooks.ts).
        400 | 422 => RemoteError::Other(said("the domain refused that")),
        // Two refusals share the status, and only the body tells them apart:
        // `removed: true` is said of a credential an owner took away, and of
        // nothing else. Anything that is not exactly that — no body, a
        // proxy's page — is the ordinary one.
        401 => match v.get("removed").and_then(|r| r.as_bool()) {
            Some(true) => RemoteError::Removed,
            _ => RemoteError::Unauthorized,
        },
        403 => RemoteError::Forbidden,
        404 => RemoteError::NotFound,
        409 => {
            let taken: Option<Vec<String>> = v.get("taken").cloned().and_then(|t| serde_json::from_value(t).ok());
            match v.get("workspace").cloned().and_then(|w| serde_json::from_value(w).ok()) {
                Some(record) => RemoteError::AlreadyBound(record),
                None => match taken.filter(|slugs| !slugs.is_empty()) {
                    Some(slugs) => RemoteError::Taken(slugs),
                    None => match v.get("code").and_then(|c| c.as_str()) {
                        Some("stale") => RemoteError::Conflict,
                        Some("id_taken") => RemoteError::IdTaken,
                        _ => RemoteError::Other(said("conflict")),
                    },
                },
            }
        }
        // Every route's, before anything else is looked at: the domain's
        // worker answers nothing this old (cloud-worker/src/clients.ts).
        410 => RemoteError::TooOld(said("this Doklin is too old for the domain — update it")),
        412 => RemoteError::Conflict,
        429 => RemoteError::Slowed(retry_after.unwrap_or(60)),
        // Identity is the database, so a deployment with no `DB` binding says
        // so here rather than pretending nobody has been invited.
        503 => RemoteError::Other(said("the domain is unavailable")),
        code => RemoteError::Other(format!(
            "http {}: {}",
            code,
            body_error(&v).unwrap_or_else(|| body.chars().take(200).collect())
        )),
    }
}

/// Cloudflare's error for an account's Workers past their daily requests.
const DAILY_LIMIT_CODE: &str = "1027";
/// Cloudflare's error for a request that went past the CPU or memory a
/// Worker may use.
const CUT_OFF_CODE: &str = "1102";

/// Whether Cloudflare's error page names this code: the number on its own
/// ("error code: 1102", "Error 1102"), not digits inside another, such as
/// the page's Ray ID. `doklin` and the browser know the two pages the same
/// way (cli/src/http.rs, `names_code`; src/web/http.ts, `namesCode`). Change
/// all three.
pub(crate) fn names_code(body: &str, code: &str) -> bool {
    let word = |c: Option<char>| c.is_some_and(|c| c.is_ascii_alphanumeric());
    body.match_indices(code)
        .any(|(at, _)| !word(body[..at].chars().next_back()) && !word(body[at + code.len()..].chars().next()))
}

impl HttpRemote {
    /// A request to `/api/<tail>` with the bearer, counted: what the Drive's
    /// client builds its own on (drive.rs).
    pub(crate) fn request(&self, method: reqwest::Method, tail: &str) -> reqwest::RequestBuilder {
        self.auth(self.client.request(method, self.url(tail)))
    }

}

impl Remote for HttpRemote {
    fn usage(&self) -> &Usage {
        &self.usage
    }

    fn meta(&self) -> impl std::future::Future<Output = RemoteResult<Meta>> + Send {
        async move {
            let res = self.auth(self.client.get(self.url("meta"))).send().await.map_err(transport_err)?;
            let res = status_of(res).await.map_err(|e| match e {
                // Only a worker answers /api/meta; anything else lives here.
                RemoteError::NotFound => RemoteError::Other("no Doklin cloud worker answers at that address".into()),
                other => other,
            })?;
            let v = res.json::<serde_json::Value>().await.map_err(|_| {
                RemoteError::Other("that address isn't a Doklin cloud worker".into())
            })?;
            serde_json::from_value::<Meta>(v)
                .map_err(|_| RemoteError::Other("that address isn't a Doklin cloud worker".into()))
        }
    }

    fn bind(
        &self,
        name: &str,
        device_name: &str,
    ) -> impl std::future::Future<Output = RemoteResult<Bound>> + Send {
        let body = json!({ "name": name, "deviceName": device_name });
        async move {
            let res = self
                .auth(self.client.post(self.url("workspace")))
                .header("content-type", "application/json")
                .body(serde_json::to_vec(&body).unwrap_or_default())
                .send()
                .await
                .map_err(transport_err)?;
            let res = status_of(res).await?;
            let workspace: WorkspaceRecord = res
                .json()
                .await
                .map_err(|_| RemoteError::Other("bind returned no workspace record".into()))?;
            if workspace.id.is_empty() {
                return Err(RemoteError::Other("bind returned no workspace id".into()));
            }
            Ok(Bound { workspace })
        }
    }

    fn poll(&self, beat: Option<&Beat>) -> impl std::future::Future<Output = RemoteResult<PollResponse>> + Send {
        let body = beat.map(Beat::body);
        async move {
            let req = match &body {
                None => self.client.get(self.url("poll")),
                Some(body) => self
                    .client
                    .post(self.url("poll"))
                    .header("content-type", "application/json")
                    .body(serde_json::to_vec(body).unwrap_or_default()),
            };
            let res = self.auth(req).send().await.map_err(transport_err)?;
            let res = status_of(res).await?;
            res.json::<PollResponse>().await.map_err(transport_err)
        }
    }

    fn notifications(
        &self,
        before: Option<&str>,
    ) -> impl std::future::Future<Output = RemoteResult<NotificationsPage>> + Send {
        let url = self.url("notifications");
        let before = before.map(String::from);
        async move {
            let mut req = self.client.get(url);
            if let Some(before) = &before {
                req = req.query(&[("before", before)]);
            }
            let res = self.auth(req).send().await.map_err(transport_err)?;
            let res = status_of(res).await?;
            res.json::<NotificationsPage>().await.map_err(transport_err)
        }
    }

    fn read_notifications(
        &self,
        ids: Option<&[String]>,
    ) -> impl std::future::Future<Output = RemoteResult<u32>> + Send {
        let body = match ids {
            Some(ids) => json!({ "ids": ids }),
            None => json!({ "all": true }),
        };
        async move {
            let v = self.post_json("notifications/read", &body).await?;
            Ok(v.get("unread").and_then(|n| n.as_u64()).unwrap_or(0) as u32)
        }
    }

    fn tell_mentioned(&self, items: &[Mentioned]) -> impl std::future::Future<Output = RemoteResult<()>> + Send {
        let body = json!({ "items": items });
        async move { self.post_json("notifications/mentions", &body).await.map(|_| ()) }
    }

    fn tag_agent(&self, agent: &str, tag: &NewAgentTag) -> impl std::future::Future<Output = RemoteResult<AgentTag>> + Send {
        let (path, body) = (format!("auth/agents/{}/tags", agent), json!(tag));
        async move { serde_json::from_value(self.post_json(&path, &body).await?).map_err(|e| RemoteError::Other(e.to_string())) }
    }

    fn agent_tags(&self, space: &str, file: &str) -> impl std::future::Future<Output = RemoteResult<Vec<AgentTag>>> + Send {
        #[derive(Deserialize)]
        struct Answer {
            tags: Vec<AgentTag>,
        }
        let request = self.request(reqwest::Method::GET, "auth/agents/tags").query(&[("space", space), ("file", file)]);
        async move {
            let res = status_of(request.send().await.map_err(transport_err)?).await?;
            res.json::<Answer>().await.map(|answer| answer.tags).map_err(transport_err)
        }
    }

    fn note_history(&self, space: &str, file: &str) -> impl std::future::Future<Output = RemoteResult<NoteHistory>> + Send {
        let request = self.request(reqwest::Method::GET, "history").query(&[("space", space), ("file", file)]);
        async move {
            let res = status_of(request.send().await.map_err(transport_err)?).await?;
            res.json::<NoteHistory>().await.map_err(transport_err)
        }
    }

    fn name_version(
        &self,
        space: &str,
        file: &str,
        rev: u64,
        name: Option<&str>,
    ) -> impl std::future::Future<Output = RemoteResult<()>> + Send {
        let request = self
            .request(reqwest::Method::PUT, "history/name")
            .header("content-type", "application/json")
            .body(json!({ "space": space, "file": file, "rev": rev, "name": name }).to_string());
        async move { status_of(request.send().await.map_err(transport_err)?).await.map(|_| ()) }
    }

    fn push_sign_up(&self, sign_up: &SignUp) -> impl std::future::Future<Output = RemoteResult<()>> + Send {
        let body = serde_json::to_vec(sign_up).unwrap_or_default();
        async move {
            let res = self
                .auth(self.client.put(self.url("push")))
                .header("content-type", "application/json")
                .body(body)
                .send()
                .await
                .map_err(transport_err)?;
            status_of(res).await.map(|_| ())
        }
    }

    fn push_sign_off(&self) -> impl std::future::Future<Output = RemoteResult<()>> + Send {
        async move {
            let res = self.auth(self.client.delete(self.url("push"))).send().await.map_err(transport_err)?;
            status_of(res).await.map(|_| ())
        }
    }

    fn space(&self, id: &str) -> Self {
        HttpRemote { scope: format!("spaces/{}/", id), ..self.clone() }
    }

    fn ensure_private(&self) -> impl std::future::Future<Output = RemoteResult<SpaceEntry>> + Send {
        async move {
            let res =
                self.auth(self.client.put(self.url("spaces/private"))).send().await.map_err(transport_err)?;
            read_space(status_of(res).await?).await
        }
    }

    fn create_space(&self, share: &NewShare) -> impl std::future::Future<Output = RemoteResult<SpaceEntry>> + Send {
        let body = json!({
            "id": share.id,
            "kind": share.kind,
            "name": share.name,
            "parent": share.parent,
            "dir": share.dir,
            "was": share.was,
            "members": share.members,
        });
        async move { read_space_value(self.post_json("spaces", &body).await?) }
    }

    fn create_library(&self, library: &NewLibrary) -> impl std::future::Future<Output = RemoteResult<SpaceEntry>> + Send {
        let body = json!({
            "id": library.id,
            "kind": SpaceKind::Team,
            "name": library.name,
            "members": library.members,
        });
        async move { read_space_value(self.post_json("spaces", &body).await?) }
    }

    fn move_space(
        &self,
        id: &str,
        parent: &str,
        dir: &str,
    ) -> impl std::future::Future<Output = RemoteResult<SpaceEntry>> + Send {
        let url = self.url(&format!("spaces/{}", id));
        let body = serde_json::to_vec(&json!({ "parent": parent, "dir": dir })).unwrap_or_default();
        async move {
            let res = self
                .auth(self.client.patch(url))
                .header("content-type", "application/json")
                .body(body)
                .send()
                .await
                .map_err(transport_err)?;
            read_space(status_of(res).await?).await
        }
    }

    fn restore_space(&self, id: &str) -> impl std::future::Future<Output = RemoteResult<SpaceEntry>> + Send {
        let tail = format!("spaces/{}/restore", id);
        async move { read_space_value(self.post_json(&tail, &json!({})).await?) }
    }

    fn unowned_libraries(&self) -> impl std::future::Future<Output = RemoteResult<Vec<UnownedLibrary>>> + Send {
        #[derive(Deserialize)]
        struct Answer {
            #[serde(default)]
            libraries: Vec<UnownedLibrary>,
        }
        async move {
            let res = self.auth(self.client.get(self.url("spaces/unowned"))).send().await.map_err(transport_err)?;
            let res = status_of(res).await?;
            Ok(res.json::<Answer>().await.map_err(transport_err)?.libraries)
        }
    }

    fn adopt_library(&self, id: &str) -> impl std::future::Future<Output = RemoteResult<SpaceEntry>> + Send {
        let tail = format!("spaces/{}/adopt", id);
        async move { read_space_value(self.post_json(&tail, &json!({})).await?) }
    }

    fn add_space_member(
        &self,
        id: &str,
        member: &str,
    ) -> impl std::future::Future<Output = RemoteResult<SpaceEntry>> + Send {
        let url = self.url(&format!("spaces/{}/members/{}", id, member));
        async move {
            let res = self.auth(self.client.put(url)).send().await.map_err(transport_err)?;
            read_space(status_of(res).await?).await
        }
    }

    fn remove_space_member(
        &self,
        id: &str,
        member: &str,
    ) -> impl std::future::Future<Output = RemoteResult<()>> + Send {
        let url = self.url(&format!("spaces/{}/members/{}", id, member));
        async move {
            let res = self.auth(self.client.delete(url)).send().await.map_err(transport_err)?;
            status_of(res).await.map(|_| ())
        }
    }

    fn delete_space(&self, id: &str) -> impl std::future::Future<Output = RemoteResult<DeleteRound>> + Send {
        let url = self.url(&format!("spaces/{}", id));
        async move {
            let res = self.auth(self.client.delete(url)).send().await.map_err(transport_err)?;
            let res = status_of(res).await?;
            res.json::<DeleteRound>().await.map_err(transport_err)
        }
    }

    fn rename_space(&self, id: &str, name: &str) -> impl std::future::Future<Output = RemoteResult<()>> + Send {
        let url = self.url(&format!("spaces/{}", id));
        let body = serde_json::to_vec(&json!({ "name": name })).unwrap_or_default();
        async move {
            let res = self
                .auth(self.client.patch(url))
                .header("content-type", "application/json")
                .body(body)
                .send()
                .await
                .map_err(transport_err)?;
            status_of(res).await.map(|_| ())
        }
    }

    fn list_page(&self, since: u64, after: Option<&str>) -> impl std::future::Future<Output = RemoteResult<ListPage>> + Send {
        let mut query = vec![("since", since.to_string())];
        if let Some(after) = after {
            query.push(("after", after.to_string()));
        }
        async move {
            let req = self.client.get(self.sync_url("files")).query(&query);
            let res = self.auth(req).send().await.map_err(transport_err)?;
            let res = status_of(res).await?;
            res.json::<ListPage>().await.map_err(|e| RemoteError::Other(format!("unreadable file list: {}", e)))
        }
    }

    fn post_change(&self, change: &Change) -> impl std::future::Future<Output = RemoteResult<Stored>> + Send {
        let body = serde_json::to_vec(change).unwrap_or_default();
        async move {
            let res = self
                .auth(self.client.post(self.sync_url("files")))
                .header("content-type", "application/json")
                .body(body)
                .send()
                .await
                .map_err(transport_err)?;
            let res = status_of(res).await?;
            res.json::<Stored>()
                .await
                .map_err(|e| RemoteError::Other(format!("the domain's answer to a stored change is unreadable: {}", e)))
        }
    }

    fn get_blob(
        &self,
        file_id: &str,
        hash: &str,
    ) -> impl std::future::Future<Output = RemoteResult<Vec<u8>>> + Send {
        let url = self.sync_url(&format!("blobs/{}/{}", file_id, hash));
        async move {
            let res = self.auth(self.client.get(url)).send().await.map_err(transport_err)?;
            let res = status_of(res).await?;
            Ok(res.bytes().await.map_err(transport_err)?.to_vec())
        }
    }

    fn put_blob(
        &self,
        file_id: &str,
        hash: &str,
        bytes: Vec<u8>,
        content_type: &str,
    ) -> impl std::future::Future<Output = RemoteResult<()>> + Send {
        let url = self.sync_url(&format!("blobs/{}/{}", file_id, hash));
        let ct = content_type.to_string();
        async move {
            let res = self
                .auth(self.client.put(url))
                .header("content-type", ct)
                .body(bytes)
                .send()
                .await
                .map_err(transport_err)?;
            status_of(res).await.map(|_| ())
        }
    }

    fn get_versions_index(
        &self,
    ) -> impl std::future::Future<Output = RemoteResult<Option<(VersionsIndex, String)>>> + Send {
        async move {
            let res =
                self.auth(self.client.get(self.sync_url("versions/index"))).send().await.map_err(transport_err)?;
            match status_of(res).await {
                Ok(res) => {
                    let etag = res
                        .headers()
                        .get("x-versions-etag")
                        .and_then(|v| v.to_str().ok())
                        .unwrap_or_default()
                        .to_string();
                    let index = res
                        .json::<VersionsIndex>()
                        .await
                        .map_err(|e| RemoteError::Other(format!("unreadable versions index: {}", e)))?;
                    Ok(Some((index, etag)))
                }
                Err(RemoteError::NotFound) => Ok(None),
                Err(e) => Err(e),
            }
        }
    }

    fn put_versions_index(
        &self,
        base_etag: &str,
        index: &VersionsIndex,
    ) -> impl std::future::Future<Output = RemoteResult<String>> + Send {
        let body = serde_json::to_vec(index).unwrap_or_default();
        let base = base_etag.to_string();
        async move {
            let res = self
                .auth(self.client.put(self.sync_url("versions/index")))
                .header("x-base-etag", base)
                .header("content-type", "application/json")
                .body(body)
                .send()
                .await
                .map_err(transport_err)?;
            let res = status_of(res).await?;
            let v = res.json::<serde_json::Value>().await.map_err(transport_err)?;
            Ok(v.get("etag").and_then(|e| e.as_str()).unwrap_or_default().to_string())
        }
    }

    fn get_version_snapshot(&self, id: &str) -> impl std::future::Future<Output = RemoteResult<Vec<u8>>> + Send {
        let url = self.sync_url(&format!("versions/snapshots/{}", id));
        async move {
            let res = self.auth(self.client.get(url)).send().await.map_err(transport_err)?;
            let res = status_of(res).await?;
            Ok(res.bytes().await.map_err(transport_err)?.to_vec())
        }
    }

    fn put_version_snapshot(
        &self,
        id: &str,
        gz: Vec<u8>,
    ) -> impl std::future::Future<Output = RemoteResult<()>> + Send {
        let url = self.sync_url(&format!("versions/snapshots/{}", id));
        async move {
            let res = self
                .auth(self.client.put(url))
                .header("content-type", "application/gzip")
                .body(gz)
                .send()
                .await
                .map_err(transport_err)?;
            status_of(res).await.map(|_| ())
        }
    }

    fn delete_version_snapshot(&self, id: &str) -> impl std::future::Future<Output = RemoteResult<()>> + Send {
        let url = self.sync_url(&format!("versions/snapshots/{}", id));
        async move {
            let res = self.auth(self.client.delete(url)).send().await.map_err(transport_err)?;
            status_of(res).await.map(|_| ())
        }
    }

    fn list_version_blobs(
        &self,
        cursor: Option<&str>,
    ) -> impl std::future::Future<Output = RemoteResult<(Vec<(String, u64)>, Option<String>)>> + Send {
        let cursor = cursor.map(String::from);
        async move {
            let mut req = self.client.get(self.sync_url("versions/blobs"));
            if let Some(c) = &cursor {
                req = req.query(&[("cursor", c.as_str())]);
            }
            let res = self.auth(req).send().await.map_err(transport_err)?;
            let res = status_of(res).await?;
            let v = res.json::<serde_json::Value>().await.map_err(transport_err)?;
            let blobs = v
                .get("blobs")
                .and_then(|b| b.as_array())
                .map(|arr| {
                    arr.iter()
                        .filter_map(|b| {
                            let hash = b.get("hash")?.as_str()?.to_string();
                            let uploaded = b
                                .get("uploaded")
                                .and_then(|u| u.as_str())
                                .and_then(|s| chrono::DateTime::parse_from_rfc3339(s).ok())
                                .map(|d| d.timestamp_millis() as u64)
                                .unwrap_or(0);
                            Some((hash, uploaded))
                        })
                        .collect()
                })
                .unwrap_or_default();
            let next = v.get("cursor").and_then(|c| c.as_str()).map(String::from);
            Ok((blobs, next))
        }
    }

    fn get_version_blob(&self, hash: &str) -> impl std::future::Future<Output = RemoteResult<Vec<u8>>> + Send {
        let url = self.sync_url(&format!("versions/blobs/{}", hash));
        async move {
            let res = self.auth(self.client.get(url)).send().await.map_err(transport_err)?;
            let res = status_of(res).await?;
            Ok(res.bytes().await.map_err(transport_err)?.to_vec())
        }
    }

    fn put_version_blob(&self, hash: &str, gz: Vec<u8>) -> impl std::future::Future<Output = RemoteResult<()>> + Send {
        let url = self.sync_url(&format!("versions/blobs/{}", hash));
        async move {
            let res = self
                .auth(self.client.put(url))
                .header("content-type", "application/gzip")
                .body(gz)
                .send()
                .await
                .map_err(transport_err)?;
            status_of(res).await.map(|_| ())
        }
    }

    fn delete_version_blob(&self, hash: &str) -> impl std::future::Future<Output = RemoteResult<()>> + Send {
        let url = self.sync_url(&format!("versions/blobs/{}", hash));
        async move {
            let res = self.auth(self.client.delete(url)).send().await.map_err(transport_err)?;
            status_of(res).await.map(|_| ())
        }
    }

    fn wipe(&self) -> impl std::future::Future<Output = RemoteResult<WipeRound>> + Send {
        async move {
            let res = self
                .auth(self.client.post(self.url("admin/wipe")))
                .header("content-type", "application/json")
                .body(r#"{"confirm":"wipe"}"#)
                .send()
                .await
                .map_err(transport_err)?;
            let res = status_of(res).await?;
            res.json::<WipeRound>().await.map_err(transport_err)
        }
    }

    fn create_invite(
        &self,
        email: &str,
        name: Option<&str>,
        code_hash: &str,
        expires_at: u64,
    ) -> impl std::future::Future<Output = RemoteResult<InviteRecord>> + Send {
        let body = json!({ "email": email, "name": name, "codeHash": code_hash, "expiresAt": expires_at });
        async move {
            let res = self
                .auth(self.client.post(self.url("auth/invites")))
                .header("content-type", "application/json")
                .body(serde_json::to_vec(&body).unwrap_or_default())
                .send()
                .await
                .map_err(transport_err)?;
            let res = status_of(res).await?;
            let v = res.json::<serde_json::Value>().await.map_err(transport_err)?;
            serde_json::from_value(v.get("invite").cloned().unwrap_or_default())
                .map_err(|e| RemoteError::Other(format!("the domain's answer wasn't an invite: {}", e)))
        }
    }

    fn redeem(
        &self,
        code: &str,
        device_name: &str,
    ) -> impl std::future::Future<Output = RemoteResult<RedeemedToken>> + Send {
        // No bearer: this is the route above the worker's auth gate. The
        // device id rides in the body rather than the header it usually
        // does, because nothing has authenticated it to read a header from.
        let body = json!({ "code": code, "deviceId": self.device_id, "deviceName": device_name });
        async move {
            let res = self
                .tags(self.client.post(self.url("auth/join")))
                .header("content-type", "application/json")
                .body(serde_json::to_vec(&body).unwrap_or_default())
                .send()
                .await
                .map_err(transport_err)?;
            let res = status_of(res).await?;
            res.json::<RedeemedToken>().await.map_err(transport_err)
        }
    }
    fn list_members(&self) -> impl std::future::Future<Output = RemoteResult<Vec<MemberRecord>>> + Send {
        self.list_of("members")
    }

    fn set_member_role(
        &self,
        id: &str,
        role: &str,
    ) -> impl std::future::Future<Output = RemoteResult<MemberRecord>> + Send {
        let url = self.url(&format!("auth/members/{}", id));
        let body = json!({ "role": role });
        async move {
            let res = self
                .auth(self.client.patch(url))
                .header("content-type", "application/json")
                .body(serde_json::to_vec(&body).unwrap_or_default())
                .send()
                .await
                .map_err(transport_err)?;
            let res = status_of(res).await?;
            let v = res.json::<serde_json::Value>().await.map_err(transport_err)?;
            serde_json::from_value(v.get("member").cloned().unwrap_or_default())
                .map_err(|e| RemoteError::Other(format!("the domain's answer wasn't a person: {}", e)))
        }
    }

    fn delete_member(&self, id: &str) -> impl std::future::Future<Output = RemoteResult<()>> + Send {
        self.revoke("members", id)
    }

    fn list_invites(&self) -> impl std::future::Future<Output = RemoteResult<Vec<InviteRecord>>> + Send {
        self.list_of("invites")
    }

    fn delete_invite(&self, id: &str) -> impl std::future::Future<Output = RemoteResult<()>> + Send {
        self.revoke("invites", id)
    }

    fn device_code(
        &self,
        code_hash: &str,
        expires_at: u64,
    ) -> impl std::future::Future<Output = RemoteResult<()>> + Send {
        let body = json!({ "codeHash": code_hash, "expiresAt": expires_at });
        async move {
            let res = self
                .auth(self.client.post(self.url("auth/devices/code")))
                .header("content-type", "application/json")
                .body(serde_json::to_vec(&body).unwrap_or_default())
                .send()
                .await
                .map_err(transport_err)?;
            status_of(res).await.map(|_| ())
        }
    }

    fn list_devices(&self) -> impl std::future::Future<Output = RemoteResult<Vec<DeviceRecord>>> + Send {
        self.list_of("devices")
    }

    fn sign_out_device(&self, id: &str) -> impl std::future::Future<Output = RemoteResult<()>> + Send {
        self.revoke("devices", id)
    }

    fn end_session(&self) -> impl std::future::Future<Output = RemoteResult<()>> + Send {
        let url = self.url("auth/session");
        async move {
            let res = self.auth(self.client.delete(url)).send().await.map_err(transport_err)?;
            status_of(res).await.map(|_| ())
        }
    }
}
