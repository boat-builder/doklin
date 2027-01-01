// What the engine answers and what its events carry, as Swift reads them.
// Mirrors engine/src/cloud/status.rs (and the records of remote.rs it
// nests) and engine/src/versions/status.rs, history.rs and workspace.rs,
// as src/cloud.ts and src/versions.ts do for the Mac — change all three.
// Only what the phone reads is here.
//
// Every key is always present in what the engine writes; an optional field
// is one the engine writes as null. Times are milliseconds since 1970.

import Foundation

/* ---------- The cloud: the status that is the whole model ---------- */

/// A whole status list — `cloud-status`'s workspaces, `versions-status`'s
/// stores — as the engine numbered it when it took it. The event and the
/// command's answer arrive in no promised order, so a list older than the
/// newest heard is dropped (`Workspaces.heard`).
struct StatusList<Row: Decodable>: Decodable {
    let seq: UInt64
    let all: [Row]
}

public enum CloudPhase: String, Decodable, Sendable {
    case idle
    case syncing
    case offline
    case paused
    case pendingDeletes = "pending-deletes"
    /// Many new documents appeared at once: they wait for a yes
    /// (`cloud_confirm_adds`); edits, moves and deletions go on.
    case pendingAdds = "pending-adds"
    case revoked
    case workerOutdated = "worker-outdated"
    /// The domain's worker turns this app away until it is updated: a
    /// release marked mandatory. `error` is the worker's sentence.
    case appOutdated = "app-outdated"
    /// Today's Cloudflare requests are used up: nothing is sent until the
    /// next UTC day. `error` says so in a sentence.
    case limited
    case error
}

/// One connected workspace, as the engine sees it now: `cloud-status`
/// carries every one of them on every change.
public struct CloudStatus: Decodable, Equatable, Sendable, Identifiable {
    /// The folder on this device, absolute.
    public let root: String
    public let domain: String
    public let endpoint: String
    public let wsId: String
    public let name: String
    public let phase: CloudPhase
    public let lastSyncMs: Int?
    public let error: String?
    public let pendingDeletes: Int
    /// New documents held until this person says to sync them.
    public let pendingAdds: Int
    /// How today's requests stand, and what that holds back.
    public let usage: CloudUsage
    /// Who this device works as here, in words.
    public let me: String
    /// The same person by member id; null until the domain has said.
    public let meId: String?
    /// What this device may do here (`work`, `people.invite`, …). Empty
    /// means not known yet, never "nothing".
    public let can: [String]
    /// The workspace's superadmin, by name — whom to ask for what only they
    /// can do. Null until the domain has said.
    public let superadmin: String?
    public let workerVersion: Int?
    public let `public`: [PublicPage]
    /// The workspace's tags, in order: the shared list with the changes made
    /// on this device that haven't gone up yet — so a tag made here shows at
    /// once.
    public let tags: [TagDef]
    public let presence: [PresenceDevice]
    public let leases: [LeaseHolder]
    /// This person's sections besides Library: their My files, and everything
    /// shared — by them, or with them.
    public let spaces: [SpaceStatus]
    /// What is unread of this person's notifications, as the domain last
    /// said. The list itself is `cloud_notifications`.
    public let notifications: CloudUnread
    /// Being told while the app is closed.
    public let push: CloudPush

    public var id: String { root }

    /// Whether this device may do `action`. A status from before the domain
    /// answered knows nothing yet, and says yes: the engine refuses in words
    /// what the domain would.
    public func may(_ action: String) -> Bool {
        can.isEmpty || can.contains(action)
    }
}

/// Whether this domain tells phones whose app is closed: the superadmin's
/// switch (`cloud_set_workspace_push`), null until the domain has said and
/// from a worker that predates it. And whether this device signed up here
/// to be one of them. Mirrors `PushStatus` (engine/src/cloud/status.rs ⇄
/// `CloudPush`, src/cloud.ts): change all three.
public struct CloudPush: Decodable, Equatable, Sendable {
    public let on: Bool?
    public let signedUp: Bool
}

/// How many notifications are unread (100 at most: a badge says "99+" from
/// there), and when the newest of those was written, 0 when none is.
/// Mirrors `Unread` (engine/src/cloud/manifest.rs ⇄ `CloudUnread`,
/// src/cloud.ts): change all three.
public struct CloudUnread: Decodable, Equatable, Sendable {
    public let unread: Int
    public let latest: Int
}

/// How the engine paces this workspace today.
public enum UsageMode: String, Decodable, Sendable {
    case normal
    /// Big changes wait for the next UTC day; edits go on.
    case bulkWaits = "bulk-waits"
    /// Polls once a minute and sends no big changes; edits still go out.
    case slow
}

/// Whose spending put the workspace in its mode.
public enum UsageCause: String, Decodable, Sendable {
    /// This device's own allowance: it may lift the wait for today.
    case device
    /// Everyone's together: nobody can lift it.
    case fleet
}

/// The Cloudflare plan the domain's numbers come from.
public enum CloudPlan: String, Decodable, Sendable, CaseIterable {
    case free
    case paid
}

/// `CloudStatus.usage`: this device's requests today on the domain, and what
/// the day's limits hold back.
public struct CloudUsage: Decodable, Equatable, Sendable {
    public let mode: UsageMode
    public let cause: UsageCause?
    /// This device's requests today (UTC day) on this domain.
    public let today: Int
    /// Everyone's, as the domain last said; null when it could not.
    public let fleetToday: Int?
    /// The account's daily requests; null when there is no such limit.
    public let cap: Int?
    /// Null until the domain has said.
    public let plan: CloudPlan?
    /// The next 00:00 UTC, when the mode is not `normal` or the phase is
    /// `limited`.
    public let resumesAt: Int?
    /// Changes held back: uploads not sent and downloads owed.
    public let waiting: Int
    /// The cause is this device's own allowance and it was not lifted today.
    public let liftable: Bool
    /// This device's wait was lifted today (`cloud_lift_wait`).
    public let lifted: Bool
}

public enum SpaceKind: String, Decodable, Sendable {
    /// This person's My files.
    case `private`
    /// A private library: a section of its own beside Library, which the
    /// people in it have and nobody else.
    case team
    /// A folder shared where it is.
    case folder
    /// One document shared where it is: its markdown, its html and its comments.
    case document
}

/// One section of a workspace beside Library, as this device has it: this
/// person's My files, a private library they are in, or something shared —
/// with them, or by them. Mirrors `SpaceStatus` (engine/src/cloud/status.rs)
/// and `CloudSpace` (src/cloud.ts): change all three.
public struct SpaceStatus: Decodable, Equatable, Sendable, Identifiable {
    public let id: String
    public let kind: SpaceKind
    public let name: String
    /// Where its item is on this device, workspace-relative: a folder, or a
    /// document without its extension — `My files`, `My files/Work/Plans`,
    /// `Shared with me/Budget`, `Founders` (a private library). Empty for
    /// one that is not here: a share just heard of, and a deleted one.
    public let path: String
    /// Who made it, in words.
    public let by: String
    /// Whose My files it is in, in the end, by member id. Empty for a
    /// private library and what sits in one, which are nobody's.
    public let owner: String
    /// The section it sits in; null for My files and a private library,
    /// which sit in none, and for a share whose folder this person cannot
    /// open.
    public let parent: String?
    /// Whether this person places it — moves it, deletes it, restores it:
    /// they can open the folder it sits in. A private library's people
    /// delete and restore it; nobody moves it.
    public let placed: Bool
    /// The people it is shared with, by member id — for a private library,
    /// the people in it.
    public let members: [String]
    /// The workspace agents on it, by agent id: only ever a private
    /// library's.
    public let agents: [String]
    /// Everyone else who can open it, through the folder it sits in.
    public let above: [String]
    /// When it was deleted, for one that can still be restored.
    public let deletedAt: Int?

    /// Whether it is something shared — a folder, or one document — as
    /// against My files and a private library, which are sections in their
    /// own right (`isShare`, src/cloud.ts; `SpaceEntry::is_share`,
    /// engine/src/cloud/manifest.rs).
    public var isShare: Bool { kind == .folder || kind == .document }
}

/// A private library left with nobody, as the superadmin is told of it: its
/// last person was removed from the workspace. Theirs to take over until
/// the domain erases it, thirty days after `deletedAt`. Mirrors
/// `UnownedLibrary` (engine/src/cloud/remote.rs), `Unowned`
/// (cloud-worker/src/wire.ts) and `CloudUnowned` (src/cloud.ts): change all
/// four.
public struct UnownedLibrary: Decodable, Equatable, Sendable, Identifiable {
    public let id: String
    public let name: String
    /// Who made it, by member id.
    public let by: String
    public let createdAt: Int
    public let deletedAt: Int
}

/// A public address as this device believes it is: the page of one
/// document, which lives as long as the document does.
public struct PublicPage: Decodable, Equatable, Sendable, Identifiable {
    public let slug: String
    /// The document it shows, workspace-relative.
    public let path: String
    public let title: String?
    public let desc: String?
    public let by: String
    public let at: Int
    /// The page the domain's own address shows.
    public let root: Bool

    public var id: String { slug }
}

/// Another device here now.
public struct PresenceDevice: Decodable, Equatable, Sendable, Identifiable {
    public let deviceId: String
    public let memberId: String
    /// Who is here, in words: the person, or the device when it is yours.
    public let name: String
    public let device: String
    public let path: String?
    public let ts: Int

    public var id: String { deviceId }
}

/// A document another device holds: here it opens view-only.
public struct LeaseHolder: Decodable, Equatable, Sendable {
    /// Workspace-relative and lowercased.
    public let path: String
    public let deviceId: String
    public let memberId: String
    public let name: String
    public let device: String
    /// The holder is you, on another device.
    public let own: Bool
    public let until: Int
}

/// A workspace taken off this device: an owner took its access away, or it
/// was signed out from another device. `cloud-removed`, and `cloud_removed`.
public struct Removed: Decodable, Equatable, Sendable {
    public let root: String
    public let name: String
    public let domain: String
    /// False when the copy could not be deleted.
    public let deleted: Bool
    public let at: Int
}

/* ---------- Joining ---------- */

/// `cloud_parse_invite`: whatever of a line was found in what was pasted.
public struct Pasted: Decodable, Equatable, Sendable {
    public let endpoint: String?
    public let code: String?
}

/// `cloud_redeem`: this device's own sign-in, and who it is.
public struct Redeemed: Decodable, Sendable {
    public let endpoint: String
    public let token: String
    public let memberId: String
    public let email: String
    public let name: String
}

/* ---------- People, devices and agents ---------- */

/// `cloud_people`: everything the People and Devices screens show.
public struct People: Decodable, Equatable, Sendable {
    /// `superadmin`, `owner` or `member`.
    public let role: String
    /// Which of `members` is you.
    public let me: String
    public let can: [String]
    /// This device's own id.
    public let deviceId: String
    /// The row of `devices` that is this device's sign-in.
    public let tokenId: String
    public let members: [MemberRecord]
    public let invites: [InviteRecord]
    public let devices: [DeviceRecord]
}

public struct MemberRecord: Decodable, Equatable, Sendable, Identifiable {
    public let id: String
    public let email: String
    public let name: String
    /// `superadmin`, `owner` or `member`. The one superadmin nobody changes
    /// or removes.
    public let role: String
    public let createdAt: Int
    public let lastSeenAt: Int?
    public let devices: Int
}

public struct InviteRecord: Decodable, Equatable, Sendable, Identifiable {
    public let id: String
    public let memberId: String
    public let email: String
    public let name: String
    public let createdAt: Int
    public let expiresAt: Int
}

public struct DeviceRecord: Decodable, Equatable, Sendable, Identifiable {
    /// What `tokenId` names.
    public let id: String
    public let memberId: String
    public let email: String
    public let deviceId: String?
    public let deviceName: String?
    public let createdAt: Int
}

/// `cloud_invite`: the code, the one time it exists in the clear.
public struct Invited: Decodable, Sendable {
    public let code: String
    /// The line to send: `doklin-invite <address> <code>`.
    public let blob: String
    public let invite: InviteRecord
}

/// `cloud_link`: what *Copy link* puts on the clipboard — a link that opens
/// the file in Doklin for anybody who can see it — and who that is, as a
/// sentence. Mirrors `PageLinkCopy` (engine/src/cloud/status.rs ⇄
/// `CloudPageLink`, src/cloud.ts): change all three.
public struct PageLinkCopy: Decodable, Equatable, Sendable {
    public let url: String
    public let who: String
}

/// `cloud_recent`: a workspace's documents by when their content last
/// changed, newest first, across its sections — what Recent lists — with the
/// directory their `by`s are read with. Mirrors `RecentFiles`
/// (engine/src/cloud/status.rs ⇄ `CloudRecentFiles`, src/cloud.ts): change
/// all three.
public struct RecentFiles: Decodable, Equatable, Sendable {
    public let files: [RecentFile]
    /// People, then agents, each agent with whose it is.
    public let people: [DirectoryPerson]
    /// Who this device works as, by member id; null until the domain has said.
    public let me: String?

    public init(files: [RecentFile], people: [DirectoryPerson], me: String?) {
        self.files = files
        self.people = people
        self.me = me
    }
}

public struct RecentFile: Decodable, Hashable, Sendable {
    /// Workspace-relative.
    public let path: String
    /// Null for a file made here that no file list carries yet.
    public let fileId: String?
    /// The list's content address: the first 16 hex of the sha256, so a
    /// prefix of a version's hash. Null for a change not synced yet.
    public let hash: String?
    /// When its content last changed, ms. A move is not a change.
    public let mtime: Int
    /// A member id (`m-…`) or an agent's (`a-…`); empty when this device's
    /// own change was made before the domain said who it is.
    public let by: String
    /// 1: made and never changed — or moved in from another section, which
    /// is a new file there. 0: not synced yet.
    public let rev: Int
    /// The space it is in; null for Library.
    public let section: String?
    /// When it was made and by whom, as the domain keeps them; for one made
    /// here that no list carries yet, its time on disk and this device's
    /// person. Null each for a file from before the domain kept them.
    public let made: Int?
    public let madeBy: String?

    public init(
        path: String, fileId: String?, hash: String?, mtime: Int, by: String, rev: Int, section: String?,
        made: Int? = nil, madeBy: String? = nil
    ) {
        self.path = path
        self.fileId = fileId
        self.hash = hash
        self.mtime = mtime
        self.by = by
        self.rev = rev
        self.section = section
        self.made = made
        self.madeBy = madeBy
    }
}

/// `cloud_documents`: a document of the workspace on this device, in any
/// section — what a link to a document is resolved against. A note's html
/// rendition is part of the note. Mirrors `WorkspaceDocument`
/// (engine/src/cloud/status.rs ⇄ src/docLinks.ts): change all three.
public struct WorkspaceDocument: Decodable, Hashable, Sendable {
    /// Workspace-relative.
    public let path: String
    /// Null for a file no file list carries yet.
    public let fileId: String?
    /// The space it is in; null for Library.
    public let section: String?

    public init(path: String, fileId: String?, section: String?) {
        self.path = path
        self.fileId = fileId
        self.section = section
    }
}

/// `cloud_link_target`: which workspace a link to a page is in, its folder
/// here when this device has joined it, and the page's own path here when it
/// is on this device. Mirrors `LinkTarget` (engine/src/cloud/status.rs ⇄
/// `CloudLinkTarget`, src/cloud.ts): change all three.
public struct PageLinkTarget: Decodable, Equatable, Sendable {
    public let domain: String
    public let wsId: String
    public let root: String?
    /// Absolute; nil until the page is here, and for a Drive file's link.
    public let path: String?
    /// The Drive file a Drive file's link names (its `f` starts `d-`), which
    /// opens in the Drive, never as a page; nil for a link to a page.
    public let drive: DriveTarget?
}

/// One row of the workspace's directory: a person, a personal agent with
/// whose it is (`person`), a workspace agent (`workspaceAgent`, which is
/// nobody's), or an integration (`integration`: another service, whose notes
/// it signs). Mirrors `DirectoryPerson` (engine/src/cloud/status.rs ⇄
/// src/cloud.ts): change all three.
public struct DirectoryPerson: Decodable, Equatable, Sendable {
    public let id: String
    public let name: String
    /// For a personal agent, whose it is (a member id).
    public let person: String?
    /// A workspace agent: nobody's — never a person, and never mentioned.
    public let workspaceAgent: Bool
    /// An integration: it signs what it brought in, and nothing else is it
    /// offered for.
    public let integration: Bool
    /// A person who was removed: still the name on what they wrote, and
    /// offered nowhere.
    public let gone: Bool
    /// An agent of this person's own that they can tag in a comment: it has
    /// a webhook.
    public let webhook: Bool

    public init(
        id: String, name: String, person: String?, workspaceAgent: Bool = false, integration: Bool = false, gone: Bool = false,
        webhook: Bool = false
    ) {
        self.id = id
        self.name = name
        self.person = person
        self.workspaceAgent = workspaceAgent
        self.integration = integration
        self.gone = gone
        self.webhook = webhook
    }

    /// One of the workspace's people, not an agent of either kind and not
    /// an integration (`isPerson`, src/docPeople.ts).
    public var isPerson: Bool { person == nil && !workspaceAgent && !integration }
}

public enum NotificationKind: String, Decodable, Sendable {
    /// Something was shared with this person, or they were added to a
    /// private library.
    case shared
    /// They were mentioned in a document.
    case mention
    /// They were put in a person tag, a document's or a Drive file's.
    case tagged
    /// A private library was left with nobody in it: said to the
    /// superadmin, who can take it over.
    case unowned
    /// This person's own connection with a service stopped bringing notes
    /// in: `actor` is the integration, and its page puts it right.
    case integration
    /// An agent of this person's own answered a comment they tagged it in.
    case answered
    /// This person's own agent is not called any more, or not about files:
    /// `actor` is the agent, and its webhook's page puts it right.
    case webhook
}

/// One notification. The domain's row holds ids alone; what it is about is
/// named here as this device has it now. Mirrors `Notification`
/// (engine/src/cloud/status.rs ⇄ `CloudNotification`, src/cloud.ts): change
/// all three.
public struct CloudNotification: Decodable, Equatable, Sendable, Identifiable {
    public let id: String
    public let kind: NotificationKind
    /// Who did it: a member id, an agent's or an integration's.
    public let actor: String
    /// The same, in words.
    public let by: String
    /// The whole of it as one sentence, "Maya shared “Q3 plan” with you":
    /// what a row and a banner both say.
    public let text: String
    /// What it is about, by name: what was shared, or the document the
    /// mention is in. Null while this device cannot say: a document that is
    /// not here yet, a share not heard of.
    public let name: String?
    /// Where that is on this device, workspace-relative: a shared folder, or
    /// a document's file. Null while it is not here.
    public let path: String?
    /// `path` is a folder.
    public let dir: Bool
    /// The section the row names, in words: `Library`, `My files`, or what a
    /// share is called — what a mention says of where it is while `name` is
    /// null. For something shared, the share itself. Null for a section not
    /// heard of yet.
    public let section: String?
    /// It is about a private library itself: this person was added to one,
    /// or one was left with nobody in it.
    public let library: Bool
    /// A mention in a comment on a Drive file ("Maya mentioned you on
    /// logo.svg"), or a person tag set on one (`tagged`: "Maya made you
    /// Owner of “logo.svg”"): the file to open in the Drive's viewer, with
    /// its comments or its Details. Something shared that is a Drive share
    /// ("Maya shared “Partner kit” with you"): the share, and its file when
    /// it shares one. Nil for every other row, whose `path` says where it is.
    public let drive: NotificationDrive?
    public let at: Int
    /// Read by this person, here or on another device of theirs. The list
    /// marks a row read as it is opened, before the domain has answered.
    public internal(set) var read: Bool
}

/// What in the Drive a notification opens: for a mention or a person tag
/// the file, `space` the section it is in now ("" Library) and `file` its
/// `d-` id; for a Drive share `space` the share, and `file` its file when it
/// shares one (nil for a folder). Mirrors `NotificationDrive`
/// (engine/src/cloud/status.rs) and `CloudNotification` (src/cloud.ts):
/// change all three.
public struct NotificationDrive: Decodable, Equatable, Hashable, Sendable {
    public let space: String
    public let file: String?

    public init(space: String, file: String?) {
        self.space = space
        self.file = file
    }
}

/// `cloud_notifications`: one page, newest first; `cloud_notifications_held`:
/// the newest page this device last read, or null. Mirrors `Notifications`
/// (engine/src/cloud/status.rs ⇄ `CloudNotifications`, src/cloud.ts): change
/// all three.
public struct CloudNotifications: Decodable, Equatable, Sendable {
    public let items: [CloudNotification]
    /// How many are unread, 100 at most.
    public let unread: Int
    /// There are older ones: the `before` of the page after.
    public let next: String?
}

/// `cloud_device_code`: a code for another device of yours.
public struct DeviceCode: Decodable, Equatable, Sendable {
    public let code: String
    /// The line to paste on the other device.
    public let blob: String
    public let expiresAt: Int
}

/* ---------- Integrations ---------- */

/// Where an integration's notes go: a section ("" Library) and a folder of
/// it ("" its top), which nobody may have made yet.
public struct IntegrationFolder: Decodable, Hashable, Sendable {
    public let space: String
    public let dir: String

    public init(space: String, dir: String) {
        self.space = space
        self.dir = dir
    }
}

/// The account a connection is with, as its service names it: either may
/// be "".
public struct IntegrationAccount: Decodable, Equatable, Sendable {
    public let name: String
    public let email: String
}

/// The note a thing became: its section and its file there, which is what a
/// link to a page names it by.
public struct IntegrationNote: Decodable, Equatable, Sendable {
    public let space: String
    public let file: String
}

/// One thing a service said is ready (`IntegrationItem`,
/// cloud-worker/src/wire.ts): `in` is a note now, `waiting` is on its way,
/// `left` was left out.
public struct IntegrationItem: Decodable, Equatable, Sendable {
    public let state: String
    /// Not for one that is `in`.
    public let why: String?
    /// Nil for one that was private, and for one not read yet.
    public let title: String?
    public let at: Int
    public let note: IntegrationNote?
}

/// When a service that calls nobody is asked for what is new
/// (`IntegrationChecks`, cloud-worker/src/wire.ts).
public struct IntegrationChecks: Decodable, Equatable, Sendable {
    /// How often, in minutes.
    public let every: Int
    /// When it last answered, and when it is asked next.
    public let last: Int?
    public let next: Int?
}

/// A folder this person has at a service.
public struct OutsideFolder: Decodable, Equatable, Sendable, Identifiable {
    public let id: String
    public let name: String
}

/// This person's own connection with a service. Mirrors `Connection`
/// (cloud-worker/src/wire.ts, whose words say what each is ⇄
/// engine/src/cloud/remote.rs): change all three.
public struct IntegrationConnection: Decodable, Equatable, Sendable {
    public let service: String
    /// How its account is reached: `key`, or `signin` for one signed in to.
    public let how: String
    public let account: IntegrationAccount
    public let madeAt: Int
    public let folder: IntegrationFolder?
    /// Whether private things are brought in too.
    public let `private`: Bool
    /// When the service last called, with its calls signed as they should be.
    public let heardAt: Int?
    /// Its last call was not.
    public let unsigned: Bool
    /// Nil for a service that calls.
    public let checks: IntegrationChecks?
    /// The folders there that things come from, none for all of them.
    public let only: [OutsideFolder]
    /// Whether what its person typed there is in the notes too.
    public let typed: Bool
    /// `key`, `signin`, `folder`, `full` or `down`: why its notes stopped
    /// arriving.
    public let trouble: String?
    public let troubleAt: Int?
    /// How many things can be asked for again now.
    public let waiting: Int
    /// The last ones, newest first.
    public let recent: [IntegrationItem]
}

/// Somebody else's connection, as an owner is shown it (`OthersConnection`,
/// cloud-worker/src/wire.ts).
public struct OthersConnection: Decodable, Equatable, Sendable, Identifiable {
    public let service: String
    /// Whose, by member id.
    public let member: String
    public let madeAt: Int
    /// Nil while they have chosen none, and for one this person can't open
    /// (`hidden`).
    public let folder: IntegrationFolder?
    public let hidden: Bool?

    public var id: String { "\(service) \(member)" }
}

/// `cloud_integrations`: this person's own connections, and to an owner
/// everybody else's.
public struct Integrations: Decodable, Equatable, Sendable {
    public var connections: [IntegrationConnection]
    public let others: [OthersConnection]
}

/// What a service is to be given to call the domain by.
public struct IntegrationWebhook: Decodable, Equatable, Sendable {
    public let url: String
    public let secret: String
}

/* ---------- Agents ---------- */

/// An agent: a personal agent is a person's and sees what they see; a
/// workspace agent is nobody's, made by an owner, and sees Library and the
/// private libraries it is on.
public struct AgentRecord: Decodable, Equatable, Sendable, Identifiable {
    public let id: String
    public let name: String
    /// From `read`, `comment`, `edit`, `publish`.
    public let scopes: [String]
    public let createdAt: Int
    public let lastUsedAt: Int?
    /// Whose it is: one of the workspace's people; nil for a workspace
    /// agent.
    public let memberId: String?
    /// Whether that is this person. Never a workspace agent.
    public let mine: Bool
    public let machines: [AgentMachine]
    /// A login code nobody has used yet: only ever on an agent of this
    /// person's own, or on a workspace agent, listed to an owner.
    public let code: AgentCode?
    /// Where it is called: nil for one that is not. A workspace agent never
    /// is.
    public let webhook: AgentWebhook?
}

/// `cloud_agents`: the personal agents this person sees (their own; an
/// owner's, everyone's), and the workspace agents — nil for anyone but an
/// owner, who alone makes and keeps them. Mirrors `AgentLists`
/// (engine/src/cloud/remote.rs ⇄ `CloudAgentLists`, src/cloud.ts): change
/// all three.
public struct AgentLists: Decodable, Equatable, Sendable {
    public let agents: [AgentRecord]
    public let workspaceAgents: [AgentRecord]?
}

/// A machine an agent is logged in on.
public struct AgentMachine: Decodable, Equatable, Sendable, Identifiable {
    public let id: String
    public let host: String
    public let createdAt: Int
}

/// A login code waiting to be used.
public struct AgentCode: Decodable, Equatable, Sendable {
    public let id: String
    public let createdAt: Int
    public let expiresAt: Int
}

/// A login for an agent, the one time its code is in the clear.
public struct AgentLogin: Decodable, Equatable, Sendable {
    /// `doklin login <address> <code>`.
    public let line: String
    public let code: String
    public let expiresAt: Int
}

public struct AgentAdded: Decodable, Sendable {
    public let agent: AgentRecord
    public let login: AgentLogin
}

/* ---------- An agent's webhook ---------- */

/// Where an agent is called, on its row: this person's own whole, and of
/// somebody else's, which an owner is shown, the service alone.
public enum AgentWebhook: Decodable, Equatable, Sendable {
    case own(Webhook)
    case others(OthersWebhook)

    private enum Whole: String, CodingKey { case folders }

    public init(from decoder: Decoder) throws {
        let whole = try decoder.container(keyedBy: Whole.self).contains(.folders)
        self = whole ? .own(try Webhook(from: decoder)) : .others(try OthersWebhook(from: decoder))
    }
}

/// The webhook of an agent of this person's own: never its address or its
/// key. Mirrors `Webhook` (cloud-worker/src/wire.ts, whose words say what
/// each is, and which the engine hands on as it came): change both, as for
/// the types below.
public struct Webhook: Decodable, Equatable, Sendable {
    public enum Pause: String, Decodable, Sendable {
        /// There were as many calls about files in a day as its person lets
        /// there be.
        case limit
        /// Nothing answered for an hour.
        case unreachable
        /// Its service refuses the key.
        case key
    }

    /// `WebhookSetup.id` of its service.
    public let service: String
    /// The service's name, or for an address of one's own its host.
    public let name: String
    public let host: String
    /// How many calls about files a day, at which they pause; and today's.
    public let most: Int
    public let today: Int
    public let paused: Pause?
    /// Since when nothing answers there, while it is still tried.
    public let failingAt: Int?
    public let folders: [WebhookFolder]
}

/// Somebody else's agent's: "" for an address of its person's own.
public struct OthersWebhook: Decodable, Equatable, Sendable {
    public let name: String
}

/// A folder an agent is called about: a section ("" Library) and a folder of
/// it ("" the whole of it), and what of three it is called for.
public struct WebhookFolder: Decodable, Equatable, Hashable, Sendable {
    public let space: String
    public let dir: String
    public var added: Bool
    public var changed: Bool
    public var removed: Bool
    /// Its person can't open it any more, and nothing in it is told.
    public let lost: Bool?

    public init(space: String, dir: String, added: Bool, changed: Bool, removed: Bool, lost: Bool? = nil) {
        self.space = space
        self.dir = dir
        self.added = added
        self.changed = changed
        self.removed = removed
        self.lost = lost
    }
}

/// One call: of a `tag`, with its note, or about `files`, with how many of
/// each, and the folder they were all in, when it was one.
public struct WebhookCall: Decodable, Equatable, Sendable, Identifiable {
    public enum Kind: String, Decodable, Sendable { case tag, files }

    public let id: String
    public let kind: Kind
    public let state: AgentTag.State
    public let why: AgentTag.Why?
    public let at: Int
    public let note: IntegrationNote?
    public let added: Int?
    public let changed: Int?
    public let removed: Int?
    public let folder: IntegrationFolder?
}

/// A service as this app walks a person through it, in the domain's words:
/// no app holds a list of the services of its own.
public struct WebhookSetup: Decodable, Equatable, Sendable, Identifiable {
    public let id: String
    /// "" for an address of one's own.
    public let name: String
    public let note: String
    /// What a call runs there: `routine`, `task` or `bot`.
    public let runs: String
    /// What it calls its key, `key` or `token`, and whether it may have none.
    public let key: String
    public let keyless: Bool
    /// Its page, where it has one to open in a browser.
    public let page: String?
    /// What the bot is to be told, and what to do with it.
    public let lines: String
    public let paste: String
    /// Where the address and the key are.
    public let find: String
    /// Where a login goes, for a bot that starts on a new computer each time.
    public let login: String?
}

/// `cloud_webhook`: the webhook as it is now (nil: none), how many files wait
/// to be told of while its calls are paused, its last calls, newest first,
/// and what setting one up takes, service by service.
public struct WebhookAnswer: Decodable, Equatable, Sendable {
    public let webhook: Webhook?
    public let waiting: Int
    public let recent: [WebhookCall]
    public let services: [WebhookSetup]
}

/// What a person does with the webhook of one of their agents. Mirrors
/// `WebhookAsk` (engine/src/cloud/webhooks.rs ⇄ src/cloud.ts): change all
/// three.
public enum WebhookAsk: Equatable, Sendable {
    case show, test, resume, remove
    /// Set it up, or change it: kept once a test call was taken. Without a
    /// `url`, a new key for the address it has.
    case set(service: String, url: String?, key: String)
    case most(Int)
    case follow(WebhookFolder)
    case unfollow(IntegrationFolder)

    var json: JSONValue {
        switch self {
        case .show: return .object(["do": "show"])
        case .test: return .object(["do": "test"])
        case .resume: return .object(["do": "resume"])
        case .remove: return .object(["do": "remove"])
        case .set(let service, let url, let key):
            return .object(["do": "set", "service": .string(service), "url": .optional(url), "key": .string(key)])
        case .most(let most):
            return .object(["do": "most", "most": .int(most)])
        case .follow(let folder):
            return .object([
                "do": "follow", "space": .string(folder.space), "dir": .string(folder.dir), "added": .bool(folder.added),
                "changed": .bool(folder.changed), "removed": .bool(folder.removed),
            ])
        case .unfollow(let folder):
            return .object(["do": "unfollow", "space": .string(folder.space), "dir": .string(folder.dir)])
        }
    }
}

/// `cloud_agent_tags`: what became of this person's tag of an agent of their
/// own in a comment. Mirrors `AgentTag` (cloud-worker/src/wire.ts ⇄
/// engine/src/cloud/remote.rs) and `CloudAgentTag` (src/cloud.ts): change all
/// four.
public struct AgentTag: Decodable, Equatable, Sendable {
    public enum State: String, Decodable, Sendable {
        /// Its comment is not on the domain yet: this device's word alone.
        case waiting
        case sent, trying, failed
    }

    /// Nothing answered, or the key was refused.
    public enum Why: String, Decodable, Sendable { case down, key }

    public let agent: String
    public let thread: String
    /// When the comment was written, in whole seconds as milliseconds.
    public let comment: Int
    public let state: State
    public let why: Why?

    public init(agent: String, thread: String, comment: Int, state: State, why: Why? = nil) {
        self.agent = agent
        self.thread = thread
        self.comment = comment
        self.state = state
        self.why = why
    }
}

/// `cloud-agent-tags`: something became of a tag on the note at `path`
/// (workspace-relative). Every tag of it.
public struct CloudAgentTags: Decodable, Equatable, Sendable {
    public let root: String
    public let path: String
    public let tags: [AgentTag]
}

/* ---------- Pages ---------- */

/// `cloud_pages`: every public address of the domain this person may see.
public struct EveryPages: Decodable, Equatable, Sendable {
    public let pages: [EveryPage]
}

public struct EveryPage: Decodable, Equatable, Sendable, Identifiable {
    public let slug: String
    public let title: String
    public let by: String
    public let at: Int
    /// In Library, rather than another section.
    public let shared: Bool

    public var id: String { slug }
}

/// `cloud_links_moved`: the notes whose links a move left stale and the
/// engine wrote (workspace-relative), and the ones it could not write.
public struct LinksRewritten: Decodable, Sendable {
    public let written: [String]
    public let failed: [String]
}

/* ---------- Cloud events beside the status ---------- */

/// `cloud-applied`: sync wrote these files (workspace-relative).
public struct CloudApplied: Decodable, Sendable {
    public let root: String
    public let paths: [String]
}

/// `cloud-conflict`: both sides changed a file; theirs is beside it.
public struct CloudConflict: Decodable, Sendable {
    public let root: String
    public let path: String
    public let by: String
    public let conflictPath: String
}

/// `cloud-pending-deletes`: a deletion large enough to wait for a yes.
public struct CloudPendingDeletes: Decodable, Sendable {
    public let root: String
    public let count: Int
    public let total: Int
    public let paths: [String]
}

/// `cloud-pending-adds`: so many new documents that they wait for a yes.
public struct CloudPendingAdds: Decodable, Equatable, Sendable {
    public let root: String
    public let count: Int
    /// Where they are, workspace-relative, most first, at most 5.
    public let folders: [AddedFolder]
}

public struct AddedFolder: Decodable, Equatable, Sendable {
    /// Workspace-relative: `Library` for those directly in it.
    public let path: String
    public let count: Int
}

/// `cloud-space-left`: something shared left this device — it is no longer
/// shared with this person, or it was deleted — or a private library did
/// (`library`), which this person is no longer in. `path` is where it was,
/// workspace-relative: a folder, or a document without its extension.
public struct CloudSpaceLeft: Decodable, Sendable {
    public let root: String
    public let name: String
    public let path: String
    public let library: Bool
}

/// `cloud-space-moved`: something shared is somewhere else on this device
/// now, or called something else — sync moved it where it sits, or renamed
/// it as somebody renamed it. What is open from `from` is at `to`.
public struct CloudSpaceMoved: Decodable, Sendable {
    public let root: String
    public let moves: [SpaceMove]
}

public struct SpaceMove: Decodable, Equatable, Sendable {
    /// Workspace-relative, as is `to`.
    public let from: String
    public let to: String
    /// A folder; otherwise one file.
    public let dir: Bool

    public init(from: String, to: String, dir: Bool) {
        self.from = from
        self.to = to
        self.dir = dir
    }
}

/// `cloud-progress`: a join's download, file by file; or, `kind` "worker",
/// the domain's worker updating itself, a `step` at a time
/// (engine/src/cloud/worker.rs).
public struct CloudProgress: Decodable, Sendable {
    public let root: String
    public let kind: String
    public let done: Int
    public let total: Int
    /// The worker's update only: files, stage, check, switch or done.
    public let step: String?
}

/// What the domain's worker says of itself and its updates
/// (`cloud_worker_status`, `_connect`, `_update`): the `WorkerAnswer` of
/// cloud-worker/src/wire.ts and engine/src/cloud/remote.rs — change all three.
public struct WorkerAnswer: Decodable, Equatable, Sendable {
    /// The version it runs.
    public let version: Int
    /// It holds a Cloudflare token to update itself with.
    public let connected: Bool
    /// Its name on Cloudflare, which the token is made for. nil from a
    /// worker before v62: an app reads older workers to update them, so this
    /// answer only gains fields.
    public let script: String?
    /// The latest Doklin release's worker; nil when GitHub didn't say.
    public let latest: WorkerRelease?
    /// The update under way, or the last one.
    public let update: WorkerUpdateRow?

    public init(version: Int, connected: Bool, script: String?, latest: WorkerRelease?, update: WorkerUpdateRow?) {
        self.version = version
        self.connected = connected
        self.script = script
        self.latest = latest
        self.update = update
    }
}

public struct WorkerRelease: Decodable, Equatable, Sendable {
    public let worker: Int
    public let tag: String

    public init(worker: Int, tag: String) {
        self.worker = worker
        self.tag = tag
    }
}

/// `phase`: files, staged, switched, failed, or stopped (left mid-way past
/// what Cloudflare keeps).
public struct WorkerUpdateRow: Decodable, Equatable, Sendable {
    public let phase: String
    public let worker: Int
    public let tag: String
    public let files: Int
    public let sent: Int
    public let by: String
    public let at: Int
    public let error: String?

    public init(phase: String, worker: Int, tag: String, files: Int, sent: Int, by: String, at: Int, error: String?) {
        self.phase = phase
        self.worker = worker
        self.tag = tag
        self.files = files
        self.sent = sent
        self.by = by
        self.at = at
        self.error = error
    }
}

/// What the domain's Cloudflare account has used, as Cloudflare's analytics
/// count it, against the plan the superadmin said it is on (`cloud_usage`,
/// the superadmin's and the owners'): the `UsageAnswer` of
/// cloud-worker/src/wire.ts and engine/src/cloud/remote.rs — change all three.
public struct UsageAnswer: Decodable, Equatable, Sendable {
    public let plan: CloudPlan
    /// When Cloudflare was asked, ms. Its counts lag a few minutes behind.
    public let at: Int
    /// Today and the 30 UTC days before it, oldest first: every day of the
    /// month so far is among them.
    public let days: [UsageDay]
    /// Bytes in the domain's database, and in every database on the account.
    public let database: UsageShare
    /// Bytes in the domain's bucket, and in every bucket on the account.
    public let bucket: UsageShare
    /// Objects in the domain's bucket.
    public let objects: Int
    /// The UTC month R2's operations are counted from: "2026-12-01".
    public let month: String
    public let classA: UsageShare
    public let classB: UsageShare
    public let allowances: UsageAllowances
}

/// One number, this domain's and the whole Cloudflare account's, which this
/// domain's is part of: the plan's allowances are the account's.
public struct UsageShare: Decodable, Equatable, Sendable {
    public let domain: Int
    public let account: Int

    public init(domain: Int, account: Int) {
        self.domain = domain
        self.account = account
    }
}

/// One UTC day: Cloudflare's daily allowances start again at its start.
public struct UsageDay: Decodable, Equatable, Sendable {
    /// "2026-12-11".
    public let day: String
    /// Requests answered by a worker.
    public let requests: UsageShare
    /// This domain's worker's requests Cloudflare stopped part-way, by its
    /// own count.
    public let cutOff: Int
    /// CPU a request of this domain's worker took, in ms: the median, and
    /// the slowest 1%'s least. nil on a day it answered nothing.
    public let cpuMedian: Double?
    public let cpuSlowest: Double?
    /// D1 rows read and written.
    public let rowsRead: UsageShare
    public let rowsWritten: UsageShare
}

/// How much the plan allows before Cloudflare stops it (Free) or bills it
/// (Paid), and over how long: "day" or "month", UTC.
public struct UsageAllowance: Decodable, Equatable, Sendable {
    public let amount: Int
    public let per: String
}

/// The plan's allowances (cloud-worker/src/limits.ts `ALLOWANCES`, their one
/// source).
public struct UsageAllowances: Decodable, Equatable, Sendable {
    public let requests: UsageAllowance
    public let rowsRead: UsageAllowance
    public let rowsWritten: UsageAllowance
    /// Bytes one database may hold.
    public let database: Int
    /// Bytes every database on the account may hold together.
    public let databases: Int
    /// Bytes R2 holds before it is billed, on either plan.
    public let bucket: Int
    /// R2 operations a month before they are billed: class A writes and
    /// lists, class B reads.
    public let classA: Int
    public let classB: Int
    /// CPU one request may take before Cloudflare stops it, in ms; nil on a
    /// plan that gives far more than Doklin's requests take.
    public let cpuMs: Int?
}

/// `cloud-notified`: what this person was told since this device last showed
/// them anything, newest first. Each notification is in one of these at most,
/// and a device that shows no banners (`cloud_set_banners`) hears none.
public struct CloudNotified: Decodable, Sendable {
    public let root: String
    public let items: [CloudNotification]
    /// The workspace is in front (`cloud_set_focus`).
    public let front: Bool
}

/// `cloud-address-taken`: a page asked for an address another has.
public struct CloudAddressTaken: Decodable, Sendable {
    public let root: String
    public let slug: String
    public let path: String
}

/* ---------- Versions ---------- */

public enum VersionsPhase: String, Decodable, Sendable {
    case idle
    case capturing
    case tooLarge = "too-large"
    case disabled
    case error
}

/// One version store: a section's — Library, My files, something shared.
public struct VersionsStatus: Decodable, Equatable, Sendable, Identifiable {
    /// What the store is called to everything that names one: its section's
    /// folder — or, for a shared document's, the document's path without its
    /// extension. Absolute.
    public let root: String
    public let key: String
    public let phase: VersionsPhase
    public let error: String?
    public let snapshots: Int
    public let oldestMs: Int?
    public let newestMs: Int?
    public let lastCaptureMs: Int?
    public let horizonDays: Int?

    public var id: String { key }
}

/// Where the domain keeps one version. Handed back as it came. Mirrored by
/// `Kept` in engine/src/cloud/kept.rs and src/versions.ts: change all three.
public struct Kept: Codable, Hashable, Sendable {
    public let space: String
    public let file: String
    public let rev: Int
    /// The hashes of the note's sidecar and its view then, where it had them.
    public let meta: String?
    public let view: String?

    public init(space: String, file: String, rev: Int, meta: String? = nil, view: String? = nil) {
        self.space = space
        self.file = file
        self.rev = rev
        self.meta = meta
        self.view = view
    }
}

/// A version as it is named back to the engine: a row of the list, or what
/// a restore answered to undo it with (`VersionAt`,
/// engine/src/versions/history.rs: change both).
public struct VersionAt: Codable, Hashable, Sendable {
    public let ts: Int
    public let hash: String
    /// Store-relative, as it was called then.
    public let path: String
    public let kept: Kept?

    public init(ts: Int, hash: String, path: String, kept: Kept? = nil) {
        self.ts = ts
        self.hash = hash
        self.path = path
        self.kept = kept
    }

    var json: JSONValue {
        .object([
            "ts": .int(ts), "hash": .string(hash), "path": .string(path),
            "kept": kept.map {
                .object([
                    "space": .string($0.space), "file": .string($0.file), "rev": .int($0.rev), "meta": .optional($0.meta),
                    "view": .optional($0.view),
                ])
            } ?? .null,
        ])
    }
}

/// `versions_history`: every version of one document, newest first.
public struct FileHistory: Decodable, Equatable, Sendable {
    /// The store the document is in: what reading, naming and restoring one
    /// of these names.
    public let root: String
    public let versions: [FileVersion]
    /// The domain did not answer: versions made by other people and on
    /// other devices may be missing.
    public let partial: Bool
}

/// One version of a document, as its history lists it. Mirrored by
/// engine/src/versions/history.rs and src/versions.ts: change all three.
public struct FileVersion: Decodable, Hashable, Sendable, Identifiable {
    public enum Source: String, Decodable, Sendable {
        /// A snapshot on this device.
        case local
        /// One another device mirrored.
        case cloud
        /// The domain's own (`kept`).
        case domain
    }

    public let ts: Int
    public let hash: String
    public let size: Int
    /// Who made it, as the domain says: a person's or an agent's id.
    public let by: String?
    /// For a snapshot, which says no more: the device that took it.
    public let device: String?
    /// What somebody called it. A named version is never thinned out.
    public let label: String?
    public let pinned: Bool
    /// When the version it was restored from was made.
    public let restoredFrom: Int?
    /// Store-relative, as it was called then.
    public let path: String
    public let source: Source
    public let kept: Kept?
    /// The document as it is now: the first of the list, and no other.
    public let current: Bool

    public var id: String { "\(ts)-\(hash)-\(kept.map { String($0.rev) } ?? "")" }
    /// What names it back to the engine.
    public var at: VersionAt { VersionAt(ts: ts, hash: hash, path: path, kept: kept) }
}

/// `versions_snapshots`: one moment of the whole folder.
public struct SnapshotMeta: Decodable, Equatable, Sendable, Identifiable {
    public let ts: Int
    public let reason: String
    public let files: Int
    public let bytes: Int
    public let pinned: Bool
    public let label: String?
    public let restoredFrom: Int?
    /// What changed against the moment before; null on the oldest.
    public let delta: SnapshotDelta?

    public var id: Int { ts }
}

public struct SnapshotDelta: Decodable, Equatable, Sendable {
    public let added: Int
    public let removed: Int
    public let changed: Int
}

/// `versions_snapshot_diff`: how a moment and the folder now disagree.
/// Paths are store-relative.
public struct SnapshotDiff: Decodable, Equatable, Sendable {
    public let changed: [ChangedFile]
    /// Here now and not then: a restore removes these.
    public let added: [String]
    /// There then and not now: a restore brings these back.
    public let missing: [String]
}

public struct ChangedFile: Decodable, Equatable, Sendable {
    public let path: String
    public let thenHash: String
    public let nowHash: String
}

/// `versions_deleted`: a file that was in the folder and is not now.
public struct DeletedFile: Decodable, Equatable, Sendable, Identifiable {
    /// Store-relative: where it was last, which is where a restore brings it
    /// back — renamed or moved since that snapshot, its new name.
    public let path: String
    public let lastSeenMs: Int
    public let hash: String
    public let size: Int

    public var id: String { path }
    /// Its content then, as a version: what reads it and brings it back.
    var at: VersionAt { VersionAt(ts: lastSeenMs, hash: hash, path: path) }
}

/// `versions_restore_file`: how to undo the restore just made.
public struct RestoreOutcome: Decodable, Equatable, Sendable {
    /// The document as it was a moment ago; nil when there was none: one
    /// that was deleted.
    public let replaced: VersionAt?
}

/// `versions_restore_snapshot`.
public struct RestoreReport: Decodable, Equatable, Sendable {
    public let written: Int
    /// Removed outright: a phone has no trash.
    public let trashed: Int
    public let preRestoreTs: Int?
}

/// `versions-applied`: a restore wrote these files (absolute paths).
public struct VersionsApplied: Decodable, Sendable {
    public let root: String
    public let paths: [String]
}
