// The frontend's half of the cloud contract: the types the engine's status
// event and commands carry, and what the UI reads out of them. The commands
// and events themselves are `Cloud` in src/backend.ts. No `fetch` anywhere:
// the Rust engine is the only code that holds a token or talks to a domain.
// Mirrored by engine/src/cloud/status.rs and the iPhone's Payloads.swift —
// change all three.

import { COMPATIBILITY_DATE, LIBRARIES_FROM, WORKER_VERSION } from "virtual:cloud-worker-version";
import type { AgentTag, OthersWebhook, Webhook, WebhookServiceId } from "../cloud-worker/src/wire";
import { HTML_EXT_RE, isDocumentPart, partSuffixOf } from "./metaFile";
import type { TagDef } from "./tags";

/** The worker version this app was built for — parsed out of the worker's
 *  source at build time (vite.config.ts), never typed here. A domain whose
 *  worker reports less is "behind" and gets the update badge. */
export const BUNDLED_WORKER_VERSION: number = WORKER_VERSION;
/** The Workers runtime date the setup prompt writes into wrangler.toml. */
export const WORKER_COMPATIBILITY_DATE: string = COMPATIBILITY_DATE;

export type CloudPhase =
  | "idle"
  | "syncing"
  | "offline"
  | "paused"
  | "pending-deletes"
  | "pending-adds"
  | "revoked"
  | "worker-outdated"
  | "app-outdated"
  | "limited"
  | "error";

/** The Cloudflare plan the superadmin says the account is on — what every
 *  limit is derived from (cloud-worker/src/limits.ts). */
export type CloudPlan = "free" | "paid";

/** How this Mac’s requests stand against the day’s limits. Mirrors `UsageStatus` in
 *  status.rs and Payloads.swift — change all three. */
export type CloudUsage = {
  /** `bulk-waits`: big changes wait for the next UTC day while edits go on.
   *  `slow`: everything goes out about once a minute until then. */
  mode: "normal" | "bulk-waits" | "slow";
  /** Whose spend set the mode: this Mac's own, or everyone's together. */
  cause: "device" | "fleet" | null;
  /** This Mac's requests to the domain today (UTC day). */
  today: number;
  /** Everyone's, roughly, as the domain last summed it; null when it could not. */
  fleetToday: number | null;
  /** The account's daily requests; null on Workers Paid. */
  cap: number | null;
  /** Null until the domain has said. */
  plan: CloudPlan | null;
  /** The next 00:00 UTC (ms), set when the mode is not `normal` or the phase
   *  is `limited`. */
  resumesAt: number | null;
  /** Changes held back: uploads not sent and downloads owed. */
  waiting: number;
  /** This Mac's own allowance is what holds them, and it was not lifted today. */
  liftable: boolean;
  /** This Mac's person lifted the wait for today. */
  lifted: boolean;
};

/** One published page, as the engine believes it (the file list plus this
 *  Mac's not-yet-synced edits). Only a document has a page, and it lives as
 *  long as its document: deleting the document stops it. */
export type PublicPage = {
  slug: string;
  /** The document it shows, workspace-relative. */
  path: string;
  title: string | null;
  desc: string | null;
  /** Who published it, in words. The engine resolves the list's member
   *  id through the workspace's directory before this gets here, so nothing
   *  in the frontend holds a second answer to "who is m-1a2b3c4d". */
  by: string;
  at: number;
  root: boolean;
};

/** Another Mac here now. Mirrors `PresenceDevice` in status.rs — change both. */
export type PresenceDevice = {
  deviceId: string;
  /** Whose Mac it is. */
  memberId: string;
  /** Who is here, in words: the person — or the Mac, when it is your own
   *  other Mac or nobody the workspace can name yet. The engine resolves it. */
  name: string;
  /** The Mac's own name, whoever's it is. */
  device: string;
  /** Workspace-relative path being edited; null = here, idle. */
  path: string | null;
  ts: number;
};

/** A document another Mac holds — open there, so it
 *  opens view-only here. Mirrors `LeaseHolder` in status.rs — change both. */
export type LeaseHolder = {
  /** The lease's key: workspace-relative and lowercased, so match it with
   *  `leaseFor` rather than comparing a path to it. */
  path: string;
  deviceId: string;
  memberId: string;
  /** Who holds it, in words — resolved like a presence row: the person, or
   *  the Mac when it is your own other one or nobody the workspace can name. */
  name: string;
  /** The holder's Mac. */
  device: string;
  /** True when the holder is you, on another Mac. */
  own: boolean;
  /** When it lapses unless renewed, by the domain's clock. */
  until: number;
};

/** How much of this Mac's version history is in the bucket, and how much is
 *  up there in total. Mirrored by engine/src/cloud/status.rs. */
export type VersionsMirror = {
  mirrored: number;
  cloud: number;
  lastMirrorMs: number | null;
  /** How far back the bucket keeps, null for forever — the second of the two
   *  horizons. Meaningful once `lastMirrorMs` is set; before that no pass has
   *  read the cloud index. */
  horizonDays: number | null;
};

/** The role a person holds (cloud-worker/src/roles.ts). */
export type CloudRole = "superadmin" | "owner" | "member";

/** What a role may do on a workspace, in the words of the worker's one table
 *  (cloud-worker/src/roles.ts) — the domain says which of these this Mac
 *  holds, and every surface hides the rest by it. */
export type CloudAction =
  | "work"
  | "people.see"
  | "people.invite"
  | "people.recover"
  | "people.remove"
  | "people.roles"
  | "agents.own"
  | "agents.manage"
  | "integrations.own"
  | "integrations.manage"
  | "devices.own"
  | "pages.manage"
  | "libraries.recover"
  | "usage.see"
  | "workspace.manage";

export type CloudStatus = {
  root: string;
  domain: string;
  endpoint: string;
  wsId: string;
  name: string;
  phase: CloudPhase;
  lastSyncMs: number | null;
  error: string | null;
  pendingDeletes: number;
  /** New documents the many-new-documents valve is holding. */
  pendingAdds: number;
  /** Today's requests and what the limits are doing to sync. */
  usage: CloudUsage;
  /** Who this Mac signs work with here, in words: the person the domain
   *  says it is. What a `by` is compared against to know whether somebody
   *  *else* did a thing. */
  me: string;
  /** The same person as the domain's id for them — which of a folder's
   *  `members` is you. Null until the domain has said. */
  meId: string | null;
  /** What this Mac's credential may do here, as the domain last said. Empty
   *  until it has answered. Ask it with `mayOn`. */
  can: string[];
  /** The workspace's superadmin, by name — whom to ask for what only they
   *  can do. Null until the domain has said. */
  superadmin: string | null;
  /** What the domain's /api/meta last reported; null until it answered. */
  workerVersion: number | null;
  /** The version store's mirror. */
  versions: VersionsMirror;
  public: PublicPage[];
  presence: PresenceDevice[];
  /** The documents another Mac holds. Empty when the engine cannot hear the
   *  domain: a lock nobody can confirm is no lock. */
  leases: LeaseHolder[];
  /** This person's sections besides Library: their My files, and everything
   *  shared — by them, or with them. */
  spaces: CloudSpace[];
  /** The workspace's tags, in order, as this device believes them: the
   *  shared workspace's list with the changes made here and not yet sent
   *  (`tags` in status.rs; a browser's own, src/web/workspace.ts). */
  tags: TagDef[];
  /** What is unread of this person's notifications, as the domain last
   *  said. The list itself is `Cloud.notifications`. */
  notifications: CloudUnread;
  /** Being told while the app is closed (`push` in status.rs; a browser's
   *  own, src/web/workspace.ts). */
  push: CloudPush;
};

/** Whether this domain tells phones whose app is closed: the superadmin's
 *  switch (`CloudDomain.setWorkspacePush`), null until the domain has said
 *  and from a worker that predates it. And whether this device signed up to
 *  be one of them, which only a phone does. Mirrors `PushStatus`
 *  (engine/src/cloud/status.rs ⇄ Payloads.swift): change all three. */
export type CloudPush = { on: boolean | null; signedUp: boolean };

/** What the switch is called. The iPhone's Settings says the same
 *  (`PushWords.label`, Models/Push.swift): change both. */
export const PUSH_LABEL = "Notify iPhones when Doklin is closed";

/** What is said under the switch: what it does and what passes through
 *  whom, or, to somebody who cannot change it, that it is off and whose it
 *  is to turn on. The iPhone's Settings says the same (`PushWords.hint`):
 *  change both. */
export function pushHint(on: boolean, manages: boolean, superadmin: string | null): string {
  if (on || manages) {
    return "A mention or a share reaches an iPhone or iPad whose app is closed. Each notification is sealed for the device it goes to and passes through push.doklin.cc to Apple. Neither can read it.";
  }
  return `Off for this workspace: an iPhone or iPad hears of a mention or a share only when Doklin is opened. Turning it on is the superadmin’s — ${
    superadmin ? `ask ${superadmin}` : "whoever set the domain up"
  }.`;
}

/** How many notifications are unread (100 at most: a bell shows "99+" from
 *  there), and when the newest of those was written, 0 when none is: it
 *  moves when there is something new to read. Mirrors `Unread`
 *  (engine/src/cloud/manifest.rs ⇄ Payloads.swift): change all three. */
export type CloudUnread = { unread: number; latest: number };

/** A count of unread notifications as a badge says it: two digits at most. */
export const unreadLabel = (unread: number): string => (unread > 99 ? "99+" : String(unread));

/** One notification: something was shared with this person — or they were
 *  added to a private library — they were mentioned in a document, they
 *  were put in a document's person tag (`tagged`), their connection with
 *  another service stopped bringing in notes (`integration`), their agent
 *  answered a comment they tagged it in (`answered`) or is no longer called
 *  (`webhook`), or, for the superadmin, a private library was left with
 *  nobody (`unowned`). The domain's row holds ids alone; what it is about is named here as this
 *  device has it now. Mirrors `Notification` (engine/src/cloud/status.rs ⇄
 *  Payloads.swift): change all three. */
export type CloudNotification = {
  id: string;
  kind: "shared" | "mention" | "tagged" | "unowned" | "integration" | "answered" | "webhook";
  /** Who did it: a member id, an agent's, or an integration's. */
  actor: string;
  /** The same, as a name. */
  by: string;
  /** The whole of it as one sentence, "Maya shared “Q3 plan” with you":
   *  what a row, a toast and a banner all say. */
  text: string;
  /** What it is about, by name: what was shared, or the document the
   *  mention is in. Null while this device cannot say: a document that is
   *  not here yet, a share not heard of. */
  name: string | null;
  /** Where that is on this device, workspace-relative: a shared folder, or
   *  a document's file. Null while it is not here. */
  path: string | null;
  /** `path` is a folder. */
  dir: boolean;
  /** The section the row names, in words — `Library`, `My files`, or what a
   *  share is called: what a mention says of where it is while `name` is
   *  null. For something shared, the share itself. Null for a section not
   *  heard of yet. */
  section: string | null;
  /** What it is about is a private library: one this person was added to,
   *  or one left with nobody. */
  library: boolean;
  /** What in the Drive it opens. A mention in a comment on a Drive file
   *  ("Maya mentioned you on logo.svg") or a person tag of one: the file, in
   *  the viewer (`space` the section it is in now, "" Library; `file` its
   *  `d-` id). Something shared that is a Drive share ("Maya shared “Partner
   *  kit” with you"): `space` the share, `file` its file when it shares one,
   *  null for a folder. Null for every other row, whose `path` says where it
   *  is. Mirrors `NotificationDrive` (engine/src/cloud/status.rs,
   *  Payloads.swift): change all three. */
  drive: { space: string; file: string | null } | null;
  at: number;
  read: boolean;
};

/** Whether an author's id (a notification's `actor`) is an agent's, which is
 *  drawn as one. The iPhone's is `WhoWords.isAgent` (ios/DoklinKit). */
export const isAgentId = (id: string): boolean => id.startsWith("a-");

/** Where a row of the Notifications list says what it is about is: a
 *  private library, what others shared, or the section a mention's document
 *  is in. The iPhone's rows say the same (`NotificationWords.sub`,
 *  ios/DoklinKit) — change both. */
export const notificationPlace = (item: CloudNotification): string | null =>
  item.library ? "Private library" : item.kind === "shared" ? SHARED_DIR : item.section;

/** What choosing a notification says when what it is about cannot be opened
 *  here: it is not on this `device` ("Mac") yet — or it is a private library
 *  left with nobody, which nobody opens. The iPhone says the same
 *  (`NotificationWords.notHere`, ios/DoklinKit) — change both. */
export const notificationNotHere = (item: CloudNotification, device: string): string =>
  item.kind === "unowned"
    ? `${item.name === null ? "That private library" : `“${item.name}”`} has nobody in it now. It is kept for 30 days, then erased.`
    : `${item.name === null ? "That" : `“${item.name}”`} isn't on this ${device} yet. It opens once sync has brought it.`;

/** How what is new is said, in a toast or a banner: each notification on
 *  its own up to this many at once, and past it one line for them all
 *  (`EACH_MOST`, src-tauri/src/banners.rs: change both). */
export const NOTIFIED_EACH = 3;

/** That one line (`many`, src-tauri/src/banners.rs: change both). */
export const newNotifications = (count: number): string => `${count} new notifications`;

/** `Cloud.notifications`: one page, newest first. Mirrors `Notifications`
 *  (engine/src/cloud/status.rs ⇄ Payloads.swift): change all three. */
export type CloudNotifications = {
  items: CloudNotification[];
  /** How many are unread, 100 at most. */
  unread: number;
  /** There are older ones: what the page after is asked for with. */
  next: string | null;
};

/** One section of a workspace beside Library: this person's My files
 *  (`private`), a private library they are in (`team`), or something shared
 *  — a folder, or one document. The kind is the worker's (`SpaceKind`,
 *  cloud-worker/src/wire.ts ⇄ engine/src/cloud/manifest.rs ⇄ this ⇄ the
 *  iPhone's Payloads.swift — change all four). Mirrors `SpaceStatus` in
 *  status.rs and `SpaceStatus` in the iPhone's Payloads.swift — change all
 *  three. */
export type CloudSpace = {
  id: string;
  kind: "private" | "team" | "folder" | "document";
  name: string;
  /** Where its item is on this device, workspace-relative: a folder, or a
   *  document without its extension — `My files`, `My files/Work/Plans`,
   *  `Shared with me/Budget`, `Founders` (a private library). Empty for one
   *  that is not here: a share just heard of, and a deleted one. */
  path: string;
  /** Who made it, as a name. */
  by: string;
  /** Whose My files it is in, in the end, by member id. None for a private
   *  library, and for what sits in one. */
  owner: string;
  /** The section it sits in; null for My files and a private library, which
   *  sit in none, and for a share whose folder this person cannot open. */
  parent: string | null;
  /** Whether this person places it — moves it, deletes it, restores it:
   *  they can open the folder it sits in. A private library's people delete
   *  and restore it; nobody moves it. */
  placed: boolean;
  /** The people it is shared with, by member id — for a private library,
   *  the people in it. */
  members: string[];
  /** The workspace agents on it, by agent id: only ever a private
   *  library's. */
  agents: string[];
  /** Everyone else who can open it, through the folder it sits in. */
  above: string[];
  /** When it was deleted (ms), for one that can still be restored. */
  deletedAt: number | null;
};

/** A private library left with nobody, as the superadmin is told of it: its
 *  last person was removed from the workspace. Theirs to take over until the
 *  domain erases it, thirty days after `deletedAt`. Mirrors `Unowned`
 *  (cloud-worker/src/wire.ts) and `UnownedLibrary` (engine/src/cloud/remote.rs;
 *  ios/DoklinKit, Payloads.swift): change all four. */
export type CloudUnowned = {
  id: string;
  name: string;
  /** Who made it, by member id. */
  by: string;
  createdAt: number;
  deletedAt: number;
};

export type CloudWorkspaceRecord = {
  id: string;
  name: string;
  createdAt: string;
  createdBy: { deviceId: string | null; deviceName: string };
};

/** What a domain answered before anything was touched. */
export type CloudProbe = {
  workerVersion: number;
  /** The worker version this app was built against. */
  bundledVersion: number;
  workspace: CloudWorkspaceRecord | null;
};

/** The hidden `.doklin/cloud.json` a connected folder carries — secret-free.
 *  `layout` is `LAYOUT_NOW` once the folder holds its sections side by
 *  side, Library's files in `Library/`; absent before it has moved. */
export type CloudMarker = { domain: string; wsId: string; layout?: string };

/** `CloudMarker.layout` for a folder laid out as this build syncs it
 *  (`MY_FILES`, engine/src/cloud/layout.rs — change both). */
export const LAYOUT_NOW = "my-files";

/** `cloudHeld`: the copy of a domain's workspace this Mac already has. One
 *  per domain, so a code or a key traded for a second would buy nothing.
 *  `syncs` is false when that copy can't sync any more — the domain no
 *  longer takes this Mac's sign-in, or its folder is gone. */
export type CloudHeld = { root: string; name: string; domain: string; syncs: boolean };

/** A fresh code for another device of this person's own, and the line that
 *  carries it — the line an invite is. Shown once. */
export type CloudDeviceCode = { code: string; blob: string; expiresAt: number };

/** `cloudLink`: what *Copy link* puts on the clipboard — a link that opens
 *  the file in Doklin for anybody who can see it — and who that is, as a
 *  sentence. Mirrors `PageLinkCopy` (engine/src/cloud/status.rs ⇄
 *  Payloads.swift): change all three. */
export type CloudPageLink = { url: string; who: string };

/** `cloud_link_target`: which workspace a link is in, its folder on this
 *  device (null: not connected), the page's absolute path when it is here,
 *  and for a Drive file's link (its `f` starts `d-`) the file it names,
 *  which opens in the Drive and never has a path. Mirrors `LinkTarget`
 *  (engine/src/cloud/status.rs ⇄ `PageLinkTarget`, Payloads.swift): change
 *  all three. */
export type CloudLinkTarget = {
  domain: string;
  wsId: string;
  root: string | null;
  path: string | null;
  /** `space` "" is Library; `version` null opens the newest. */
  drive: { space: string; file: string; version: number | null } | null;
};

/** `cloudRecent`: a workspace's documents by when their content last
 *  changed, newest first, across its sections, with the directory their
 *  `by`s are read with — what the iPhone's Home lists. Mirrors `RecentFiles`
 *  (engine/src/cloud/status.rs ⇄ Payloads.swift): change all three. */
export type CloudRecentFiles = {
  files: CloudRecentFile[];
  /** People, then agents, each agent with whose it is. */
  people: DirectoryPerson[];
  /** Who this device works as, by member id; null until the domain has said. */
  me: string | null;
};

/** One row of the workspace's directory: a person, a personal agent with
 *  whose it is (`person`), a workspace agent (`workspaceAgent`, whose is
 *  nobody's), or an integration (`integration`), which signs the notes it
 *  brings in and is nobody. `gone`: a person who was removed, still the name on what they
 *  wrote and offered nowhere. Mirrors `DirectoryPerson`
 *  (engine/src/cloud/status.rs ⇄ Payloads.swift): change all three. */
export type DirectoryPerson = {
  id: string;
  name: string;
  person: string | null;
  workspaceAgent: boolean;
  integration: boolean;
  gone: boolean;
  /** An agent of your own that you can tag in a comment: it has a webhook. */
  webhook: boolean;
};

export type CloudRecentFile = {
  /** Workspace-relative. */
  path: string;
  /** Null for a file made here that no file list carries yet. */
  fileId: string | null;
  /** The list's content address; null for a change not synced yet. */
  hash: string | null;
  /** When its content last changed, ms. A move is not a change. */
  mtime: number;
  /** A member id or an agent's. */
  by: string;
  /** 1: made and never changed (or moved in from another section). 0: not synced yet. */
  rev: number;
  /** The space it is in; null for Library. */
  section: string | null;
  /** When it was made and by whom, as the domain keeps them; for one made
   *  here that no list carries yet, its time on disk and this device's
   *  person. Null each for a file from before the domain kept them. */
  made: number | null;
  madeBy: string | null;
};

/** The two halves of an invite found in one paste — either may be missing,
 *  and the redeem screen fills what it finds. */
export type CloudPastedInvite = { endpoint: string | null; code: string | null };

/** What a redeemed code or a traded key answers with: this Mac's own
 *  credential, and who the domain says the person holding it is. The token
 *  goes straight into `cloudJoin`, `cloudConnect` or `cloudResume`. */
export type CloudRedeemed = {
  endpoint: string;
  token: string;
  memberId: string;
  email: string;
  name: string;
};

/** A pending invite, as the domain holds it. The code is not in it: the
 *  worker keeps only `sha256(code)` and cannot hand one back. */
export type CloudInvite = {
  id: string;
  memberId: string;
  email: string;
  name: string;
  createdAt: number;
  expiresAt: number;
};

/** `cloudInvite`: the invite the domain now holds, plus the code itself —
 *  the one moment it exists in the clear. Show it once; nothing can produce
 *  it again. */
export type CloudInvited = { code: string; blob: string; invite: CloudInvite };

/** A person on a workspace. Never a credential: the app is told who holds
 *  one, never what it is. */
export type CloudMember = {
  id: string;
  email: string;
  name: string;
  /** The person's role, carried by every device they are signed in on. An
   *  owner makes another by changing it. The one superadmin — whoever last
   *  recovered the workspace with its Cloudflare account — nobody changes or
   *  removes. */
  role: CloudRole;
  createdAt: number;
  /** When a Mac of theirs last beat, to the hour — and, before any has, when
   *  they first traded a code in. Null means nobody has ever signed in as
   *  them: they are invited, and that is all. */
  lastSeenAt: number | null;
  /** How many devices this person is signed in on. */
  devices: number;
};

/** One signed-in device: a Mac, an iPhone. */
export type CloudDevice = {
  id: string;
  memberId: string;
  email: string;
  deviceId: string | null;
  deviceName: string | null;
  createdAt: number;
};

/** `cloudPeople`: everything the People view draws. Who this Mac is here and
 *  what it may do is asked of the domain each time the view opens, never
 *  remembered — a role is the person's, and an owner can change it. */
export type CloudPeople = {
  role: CloudRole;
  /** Which of `members` is you. */
  me: string;
  /** What that role may do — the buttons this view offers. */
  can: string[];
  /** This Mac's own device id, so the list can mark which Mac is this one. */
  deviceId: string;
  /** Which of `devices` is the credential this Mac syncs with. Never offered
   *  for signing out. */
  tokenId: string;
  /** Everyone on the workspace. */
  members: CloudMember[];
  /** Codes nobody has used yet. Empty for whoever may not invite. */
  invites: CloudInvite[];
  /** The signed-in devices: this person's own, and for an owner everybody's. */
  devices: CloudDevice[];
};

/** What an agent may do. `read` is always held. */
export type AgentScope = "read" | "comment" | "edit" | "publish";

/** One machine an agent is logged in on, by what the machine calls itself. */
export type CloudAgentMachine = { id: string; host: string; createdAt: number };

/** An agent: an identity that is not a person. A personal agent is a
 *  person's and sees what they see; a workspace agent is nobody's, made by an
 *  owner, and sees Library and the private libraries it is on. Never a
 *  credential — `code` says a login code is waiting, not what it is. */
export type CloudAgent = {
  id: string;
  name: string;
  scopes: AgentScope[];
  createdAt: number;
  /** When it last made a request, to the hour. Null until it has. */
  lastUsedAt: number | null;
  /** Whose it is: one of the workspace's people; null for a workspace
   *  agent. */
  memberId: string | null;
  /** Whether that is you. Somebody else's is listed to an owner, who may
   *  remove it and nothing more. */
  mine: boolean;
  machines: CloudAgentMachine[];
  /** A login code nobody has used yet — only ever on an agent of your own,
   *  or on a workspace agent, listed to an owner. */
  code: { id: string; createdAt: number; expiresAt: number } | null;
  /** Where it is called: your own's whole, and of somebody else's the
   *  service alone. Null for one that is not called; a workspace agent, which
   *  never is, says nothing. */
  webhook?: Webhook | OthersWebhook | null;
};

/** What you do with the webhook of one of your agents. Mirrors `WebhookAsk`
 *  (engine/src/cloud/webhooks.rs ⇄ Payloads.swift): change all three. */
export type WebhookAsk =
  | { do: "show" | "test" | "resume" | "remove" }
  /** Set it up, or change it. `url` null: a new key for the address it has. */
  | { do: "set"; service: WebhookServiceId; url: string | null; key: string }
  | { do: "most"; most: number }
  | { do: "follow"; space: string; dir: string; added: boolean; changed: boolean; removed: boolean }
  | { do: "unfollow"; space: string; dir: string };

/** What became of your tag of an agent in a comment (`AgentTag`,
 *  cloud-worker/src/wire.ts), or `waiting`: its comment is not on the domain
 *  yet, so nothing was called (engine/src/cloud/agent_tags.rs,
 *  src/web/agentTags.ts). `comment` is when the comment was written, in whole
 *  seconds as milliseconds. */
export type CloudAgentTag = Omit<AgentTag, "state"> & { state: AgentTag["state"] | "waiting" };

/** Something became of a tag on the note at `path`, workspace-relative:
 *  every tag of it. */
export type CloudAgentTagsEvent = { root: string; path: string; tags: CloudAgentTag[] };

/** A freshly minted login code and the line that carries it — the one moment
 *  the code exists in the clear. Show it once; nothing can produce it again. */
export type CloudAgentLogin = { line: string; code: string; expiresAt: number };

export type CloudAgentAdded = { agent: CloudAgent; login: CloudAgentLogin };

/** `cloudAgents`: the personal agents this person sees (their own; an
 *  owner's, everyone's), and the workspace agents — null for anyone but an
 *  owner, who alone makes and keeps them. Mirrors `AgentLists`
 *  (engine/src/cloud/remote.rs ⇄ the iPhone's Payloads.swift): change all
 *  three. */
export type CloudAgentLists = { agents: CloudAgent[]; workspaceAgents: CloudAgent[] | null };

export type CloudAppliedEvent = { root: string; paths: string[] };
/** `by` is a name, not an id: the engine resolves it, because the conflict
 *  copy it names is a real file on disk and had to be called something.
 *  Both paths are workspace-relative. */
export type CloudConflictEvent = { root: string; path: string; by: string; conflictPath: string };
export type CloudPendingDeletesEvent = { root: string; count: number; total: number; paths: string[] };
/** The many-new-documents valve is holding `count` new documents. `folders`
 *  are workspace-relative (`Library` for the files straight in it), most
 *  first, at most 5. */
export type CloudPendingAddsEvent = { root: string; count: number; folders: { path: string; count: number }[] };
/** A page asked for an address another section holds on this domain, and was
 *  not published. `path` is workspace-relative. */
export type CloudAddressTakenEvent = { root: string; slug: string; path: string };
/** Something shared left this device: it is no longer shared with you, or
 *  it was deleted — or a private library did (`library`), which this person
 *  is no longer in. `path` is where it was, workspace-relative — a folder,
 *  or a document without its extension. */
export type CloudSpaceLeftEvent = { root: string; name: string; path: string; library: boolean };
/** What is said of one that left, unless giving it up was done here. The
 *  iPhone says the same (`ShareWords.left`, ios/DoklinKit) — change both. */
export const spaceLeftText = (e: CloudSpaceLeftEvent, device: string): string =>
  `“${e.name}” is no longer on this ${device} — ${e.library ? "you are no longer in it" : "it is no longer shared with you"}, or it was deleted.`;
/** Something shared is somewhere else on this device now, or called
 *  something else: sync moved it where it sits, renamed it as somebody
 *  renamed it, or followed it where it was moved outside the app. Paths are
 *  workspace-relative; `dir` for a folder, else one file. */
export type CloudSpaceMovedEvent = { root: string; moves: { from: string; to: string; dir: boolean }[] };
export type CloudProgressEvent =
  | { root: string; kind: "upload" | "download"; done: number; total: number }
  | ({ root: string; kind: "worker" } & WorkerProgress);
/** Where the domain's worker updating itself is (engine/src/cloud/worker.rs,
 *  src/web/worker.ts; change both): sending the release's files, staging
 *  the new version, checking it, switching to it, done — `done` of `total`,
 *  which is the files and the three steps after. */
export type WorkerProgress = { step: "files" | "stage" | "check" | "switch" | "done"; done: number; total: number };
/** What an update of the worker under way is doing, in a line (`WorkerWords.step`,
 *  ios/DoklinKit/Sources/DoklinKit/Models/WorkerUpdate.swift: change both). */
export function workerStepLine(p: WorkerProgress): string {
  const files = p.total - 3;
  switch (p.step) {
    case "files":
      return `Sending the new worker’s files — ${Math.min(p.done, files)} of ${files}…`;
    case "stage":
      return "Putting the new worker beside the running one…";
    case "check":
      return "Checking that the new worker answers as it should…";
    case "switch":
      return "Switching everyone to the new worker…";
    case "done":
      return "Done.";
  }
}
/** What this person was told since this device last showed them anything,
 *  newest first. Each notification is in one of these at most; none is for
 *  what was there before the device first heard, was read somewhere else
 *  first, or was first seen in the list, and a device that shows no banners
 *  (`Cloud.setBanners`) hears none. `front`: a window of the workspace has
 *  focus, and the app says it itself (a toast); otherwise the device's own
 *  banner has said it, where it shows one. */
export type CloudNotifiedEvent = { root: string; items: CloudNotification[]; front: boolean };
/** An owner took this Mac's access to a workspace away, and its copy here is
 *  gone: the folder, and what Doklin kept for it. `deleted` is false when the
 *  folder could not be removed — the notice says so rather than pretending.
 *  `at` is when (ms): with `root`, how a window knows one it already showed. */
export type CloudRemovedEvent = { root: string; name: string; domain: string; deleted: boolean; at: number };

/** One public page as an owner is told of it: what its address tells anyone,
 *  and nothing of the section it was published from. */
export type EveryPage = {
  slug: string;
  title: string;
  /** Who published it, as a name. */
  by: string;
  at: number;
  /** In Library, where everyone here can open its file. */
  shared: boolean;
};

/* ---------- Derivations ---------- */

/** The status of the workspace opened at `root`, if it is connected. */
export function cloudForWorkspace(statuses: CloudStatus[], root: string | null): CloudStatus | null {
  if (!root) return null;
  return statuses.find((s) => s.root === root) ?? null;
}

/** The name a comment written in a workspace is signed with: the person's,
 *  as the domain names them, as a browser and an agent sign. Null outside a
 *  workspace, and until the domain has named them (`me` is their member id
 *  while the engine has no name for it). The iPhone signs the same way
 *  (`CommentsModel.author`, ios/DoklinKit) — change both. */
export function signsAs(cloud: Pick<CloudStatus, "me" | "meId"> | null): string | null {
  return cloud && cloud.me !== "" && cloud.me !== cloud.meId ? cloud.me : null;
}

/* ---------- Sections ---------- */

/** Which part of a workspace a path is in, and so who can open it. */
export type Place =
  /** Everyone in the workspace: Library. */
  | { kind: "library" }
  /** Only you, on every device of yours: your My files, and nothing shared. */
  | { kind: "mine"; space: CloudSpace }
  /** A private library, and nothing in it that is shared further: the
   *  people in it, and nobody else. */
  | { kind: "team"; space: CloudSpace }
  /** Something shared — the folder or the document `space` is, or anything
   *  inside that folder: the people it is shared with, and whoever can open
   *  the folder it sits in. */
  | { kind: "share"; space: CloudSpace }
  /** In no section, so it stays on this device and syncs nowhere until it
   *  is moved: the workspace's folder itself and anything else at its top
   *  that is no private library's folder, and what is under `Shared with
   *  me` that nobody shared. */
  | { kind: "nowhere" };

/** Whether a section is something shared — a folder, or one document — as
 *  against My files and a private library, which are sections in their own
 *  right (`SpaceEntry::is_share`, engine/src/cloud/manifest.rs). */
export const isShare = (space: Pick<CloudSpace, "kind">): boolean => space.kind === "folder" || space.kind === "document";

/** Library's folder, at the top of a connected workspace beside `My files`
 *  and `Shared with me`. Said in four places: this, `LIBRARY_DIR` in
 *  engine/src/cloud/space.rs, `LIBRARY_FOLDER` in
 *  cloud-worker/src/layout.ts, and `TreeModel.libraryFolder` in the
 *  iPhone's Tree.swift (ios/DoklinKit) — change all four. */
export const LIBRARY_DIR = "Library";
/** A person's own files, and what others shared with them: the other two
 *  folders at the top (`MY_FILES_DIR` and `SHARED_DIR`,
 *  engine/src/cloud/space.rs; `MY_FILES_FOLDER` and `SHARED_FOLDER`,
 *  cloud-worker/src/layout.ts; the iPhone's Tree.swift — change all four). */
export const MY_FILES_DIR = "My files";
export const SHARED_DIR = "Shared with me";

/** The three section folders every connected workspace has at its top,
 *  spelled as `doklin` spells them. Compared without case, as the disk
 *  compares them. A private library's folder is beside them, under its own
 *  name. */
const SECTION_DIRS = [LIBRARY_DIR, MY_FILES_DIR, SHARED_DIR];
const SECTION_TOP = new Set(SECTION_DIRS.map((s) => s.toLowerCase()));

/** A document's path without its extension: its markdown, its html, its
 *  comments and its view are one document, under one name (`split_name`,
 *  engine/src/cloud/space.rs; `splitName`, cloud-worker/src/mount.ts;
 *  `Sections.documentStem`, ios/DoklinKit — change all four). */
export function documentStem(path: string): string {
  const slash = path.lastIndexOf("/");
  const name = path.slice(slash + 1);
  const part = partSuffixOf(name);
  if (part) return path.slice(0, path.length - part.length);
  const dot = name.lastIndexOf(".");
  return dot > 0 ? path.slice(0, slash + 1 + dot) : path;
}

/** Whether `path` names one of a document's files: its markdown, its html,
 *  its comments or its view. Anything else that only begins like a document
 *  — a picture beside it, a folder called `Plan.1` — is not that document. */
const isDocumentFile = (path: string): boolean => MD_EXT_RE.test(path) || HTML_EXT_RE.test(path) || isDocumentPart(path);

/** The share whose own item is at `rel` (workspace-relative): a shared
 *  folder at that folder, a shared document at any of its files. The iPhone
 *  asks the same (`Sections.share(at:)`) — change both. */
export function shareAt(cloud: Pick<CloudStatus, "spaces"> | null, rel: string, isDir: boolean): CloudSpace | null {
  if (!isDir && !isDocumentFile(rel)) return null;
  const at = (isDir ? rel : documentStem(rel)).toLowerCase();
  const kind = isDir ? "folder" : "document";
  return cloud?.spaces.find((s) => s.kind === kind && s.path !== "" && s.path.toLowerCase() === at) ?? null;
}

/** The section `rel` — workspace-relative — is in: the deepest one that
 *  holds it, a shared document's before the folder it sits in. Names are
 *  compared without case, as the disk compares them. The iPhone asks the
 *  same (`Sections.place`) — change both. */
export function placeOf(cloud: Pick<CloudStatus, "spaces"> | null, rel: string): Place {
  if (!cloud) return { kind: "library" };
  const lower = rel.toLowerCase();
  const stem = documentStem(lower);
  let found: CloudSpace | null = null;
  for (const s of cloud.spaces) {
    if (s.path === "") continue;
    const at = s.path.toLowerCase();
    // A shared document holds its own files, and is itself where it is.
    const holds =
      s.kind === "document" ? lower === at || (stem === at && isDocumentFile(lower)) : lower === at || lower.startsWith(`${at}/`);
    // A document is deeper than the folder it is in, whatever their lengths.
    const deeper = !found || (s.kind === "document" && found.kind !== "document") || (found.kind !== "document" && s.path.length > found.path.length);
    if (holds && deeper) found = s;
  }
  if (found) return { kind: found.kind === "private" ? "mine" : found.kind === "team" ? "team" : "share", space: found };
  return lower.split("/", 1)[0] === LIBRARY_DIR.toLowerCase() ? { kind: "library" } : { kind: "nowhere" };
}

/** The id of the section `rel` is in, as a document's `section` names it
 *  (src/docLinks.ts): null for Library, and for a path in no section. */
export function sectionIdOf(cloud: Pick<CloudStatus, "spaces"> | null, rel: string): string | null {
  const place = placeOf(cloud, rel);
  return place.kind === "library" || place.kind === "nowhere" ? null : place.space.id;
}

/** Everyone who can open what is in `place`, by member id; null for
 *  Library, which is everyone (`Sections.people` on the iPhone — change
 *  both). */
export function audienceOf(cloud: Pick<CloudStatus, "meId">, place: Place): string[] | null {
  if (place.kind === "library") return null;
  if (place.kind === "nowhere") return [];
  if (place.kind === "mine") return cloud.meId ? [cloud.meId] : [];
  // A private library's people are its own; something shared also opens to
  // whoever can open the folder it sits in.
  return [...new Set([...place.space.members, ...place.space.above])];
}

/** Who can open what is in `place`, in a few words: the line under a
 *  document's title, and in the Share dialog. The engine says the same of a
 *  link (`Engine::linked`), and the iPhone of a note (`Sections.audience`)
 *  — change all three. */
export function audienceLine(cloud: CloudStatus, place: Place): string {
  if (place.kind === "library") return `Everyone in ${cloud.name}`;
  if (place.kind === "nowhere") return `Only on this device`;
  const others = (audienceOf(cloud, place) ?? []).filter((id) => id !== cloud.meId).length;
  if (others === 0) return "Only you";
  return `You and ${others} ${others === 1 ? "other" : "others"}`;
}

/** What *Copy path* puts on the clipboard: `rel` (workspace-relative) as
 *  `doklin` names it, for a person to hand an agent. Its section comes first,
 *  spelled the CLI's way; a folder ends in `/`; a document loses its
 *  extension, as its md and html versions are one document (`nameOf`,
 *  cloud-worker/src/documents.ts): `Library/GTM/launch-plan`,
 *  `My files/Finance/Q3/`. A private library goes by its name
 *  (`Founders/Deals/terms`), whatever its folder is called on this device —
 *  unless this person is in two of that name, which `doklin` tells apart by
 *  a number as this device does. Null for a path in no section, which no
 *  agent can reach. The iPhone's is `Sections.agentPath` (ios/DoklinKit) —
 *  change both. */
export function agentPath(cloud: CloudStatus, rel: string, isDir: boolean): string | null {
  if (placeOf(cloud, rel).kind === "nowhere") return null;
  const [top, ...rest] = rel.split("/");
  const library = cloud.spaces.find((s) => s.kind === "team" && s.path !== "" && s.path.toLowerCase() === top.toLowerCase());
  const alone =
    library &&
    !cloud.spaces.some((s) => s.kind === "team" && s.deletedAt === null && s.id !== library.id && s.name.toLowerCase() === library.name.toLowerCase());
  const section = alone ? library.name : (SECTION_DIRS.find((s) => s.toLowerCase() === top.toLowerCase()) ?? top);
  const path = [section, ...rest].join("/");
  return isDir ? `${path}/` : path.replace(MD_EXT_RE, "").replace(/\.html$/i, "");
}

/** Where a path inside a folder (`rel`, relative to it) is once connecting
 *  the folder has moved its files into Library: a path under a section's
 *  name or a hidden entry stays where it is, and anything else is in Library
 *  now — the rule the engine's move follows (engine/src/cloud/layout.rs),
 *  for the paths the app keeps outside the folder. */
export function toLibraryLayout(rel: string): string {
  const top = rel.split("/", 1)[0];
  if (top === "" || top.startsWith(".") || SECTION_TOP.has(top.toLowerCase())) return rel;
  return `${LIBRARY_DIR}/${rel}`;
}

/** ONE-TIME, to be deleted with the engine's `from_library`
 *  (engine/src/cloud/layout.rs, whose `moved_rel` this mirrors, as
 *  `Sections.fromLibraryLayout` does on the iPhone — change all three):
 *  where a path the app stored under the layout before sharing in
 *  place is now. What was under `Private/` is under `My files/`, and what
 *  was under `Restricted/` is under `Shared with me/`. */
export function fromLibraryLayout(rel: string): string {
  const slash = rel.indexOf("/");
  const top = (slash < 0 ? rel : rel.slice(0, slash)).toLowerCase();
  const now = top === "private" ? MY_FILES_DIR : top === "restricted" ? SHARED_DIR : null;
  return now === null ? rel : slash < 0 ? now : `${now}${rel.slice(slash)}`;
}

/** Library's folder in the connected workspace at `root`: where the shared
 *  section's files and its version history are. */
export const libraryDirOf = (root: string): string => `${root}/${LIBRARY_DIR}`;

/** Who gains sight of something moved from one place to another —
 *  "Everyone in Acme", "All 3 people who can open “Finance”", "Both people
 *  in “Founders”" (a private library) — or null when nobody does, which is
 *  every move that keeps the audience or narrows it. The iPhone asks the
 *  same (`Sections.wider`, ios/DoklinKit) — change both. */
export function widerAudience(cloud: CloudStatus, from: Place, to: Place): string | null {
  const after = audienceOf(cloud, to);
  const before = audienceOf(cloud, from);
  if (before === null || to.kind === "nowhere" || to.kind === "mine") return null;
  if (after === null) return `Everyone in ${cloud.name}`;
  if ((from.kind === "share" || from.kind === "team") && from.kind === to.kind && from.space.id === to.space.id) return null;
  if (!after.some((m) => !before.includes(m) && m !== cloud.meId)) return null;
  const people = after.length === 2 ? "Both people" : `All ${after.length} people`;
  if (to.kind === "team") return `${people} in “${to.space.name}”`;
  return `${people} who can open “${to.kind === "share" ? to.space.name : ""}”`;
}

/** What the row of something shared says of it: with how many people, or
 *  that it is somebody else's, shared with this person. `count` is the
 *  number its mark shows, null where it shows none.
 *
 *  Inside a private library only the people outside the library count: the
 *  library's own open it shared or not, so a share with nobody else on it
 *  has no mark there (null). Its own list is kept all the same, and moved
 *  out of the library it is shared as it was. The iPhone says the line under
 *  the row's name (`ShareWords.mark`, ios/DoklinKit) — change both. */
export function sharedMark(cloud: Pick<CloudStatus, "spaces"> | null, share: CloudSpace): { line: string; count: number | null } | null {
  if (!share.placed) return { line: "Shared with you", count: null };
  const at = share.path.toLowerCase();
  const library = cloud?.spaces.find(
    (s) => s.kind === "team" && s.path !== "" && s.deletedAt === null && at.startsWith(`${s.path.toLowerCase()}/`),
  );
  const n = library ? share.members.filter((m) => !library.members.includes(m)).length : share.members.length;
  if (library) {
    return n === 0 ? null : { line: `Shared with ${n} ${n === 1 ? "person" : "people"} outside “${library.name}”`, count: n };
  }
  return n === 0
    ? { line: "Shared with nobody yet", count: null }
    : { line: `Shared with ${n} ${n === 1 ? "person" : "people"}`, count: n };
}

/* ---------- Private libraries ---------- */

/** Whether *New library…* is offered here: the domain's worker is one that
 *  turns away every iPhone build too old to show a library
 *  (`LIBRARIES_FROM`, cloud-worker/src/version.ts). Not before the domain
 *  has said which worker it runs. The iPhone holds it back the same way
 *  (`Libraries.mayMake`, ios/DoklinKit) — change both. */
export function mayMakeLibrary(cloud: CloudStatus | null): boolean {
  return !!cloud && cloud.workerVersion != null && cloud.workerVersion >= LIBRARIES_FROM;
}

/** What asking for a new library says where none can be made yet. */
export const libraryNeedsWorker = (cloud: CloudStatus): string =>
  cloud.workerVersion == null
    ? `${cloud.domain} has not answered yet, so a private library cannot be made. Try again in a moment.`
    : `A private library needs a newer worker on ${cloud.domain}. Once it is updated, under Worker in the Cloud window, you can make one.`;

/** A private library this person is in, live: what its heading's menu and
 *  its People dialog are about (`Libraries.library`, ios/DoklinKit — change
 *  both). */
export const libraryOf = (cloud: Pick<CloudStatus, "spaces"> | null, id: string): CloudSpace | null =>
  cloud?.spaces.find((s) => s.id === id && s.kind === "team" && s.deletedAt === null) ?? null;

/** The private libraries this person was in that were deleted and can still
 *  be restored, the most recently deleted first: any of a library's people
 *  restores it (`DeletedShare.libraries`, ios/DoklinKit — change both). */
export const deletedLibraries = (cloud: Pick<CloudStatus, "spaces"> | null): CloudSpace[] =>
  (cloud?.spaces ?? [])
    .filter((s) => s.kind === "team" && s.deletedAt !== null)
    .sort((a, b) => (b.deletedAt ?? 0) - (a.deletedAt ?? 0));

/** Whether a role may do `action`, from an answer that states what it may —
 *  the People view's. The one question asked before a button is drawn. */
export function may(who: { can: string[] }, action: CloudAction): boolean {
  return who.can.includes(action);
}

/** Whether this Mac may make a new code for somebody the workspace already
 *  lists. Once anybody has signed in as a person, a code for them is theirs to
 *  make, or the superadmin's (`people.recover`) — the domain refuses anyone
 *  else's. Until then they are only invited, and whoever may invite may
 *  replace the code. The worker's `createInvite` decides, and the iPhone asks
 *  the same (`mayInviteAgain`, ios/DoklinKit) — change all three. */
export function mayInviteAgain(people: CloudPeople, memberId: string): boolean {
  if (!may(people, "people.invite")) return false;
  const person = people.members.find((m) => m.id === memberId);
  const signedIn = !!person && (person.role === "superadmin" || person.lastSeenAt != null);
  return !signedIn || may(people, "people.recover") || people.me === memberId;
}

/** The same question of a workspace's status, whose `can` is empty until the
 *  domain has answered: a control shows once the domain says it may. */
export function mayOn(cloud: CloudStatus | null, action: CloudAction): boolean {
  return !!cloud && cloud.can.includes(action);
}

/** The lease another Mac holds on the document at `absPath`, with the status
 *  of the workspace it is in — or null when nobody else holds it, which is
 *  also the answer for a document in no connected workspace. Paths are
 *  compared lowercased, as the worker keys them (presence.ts `leaseKey`). */
export function leaseFor(
  statuses: CloudStatus[],
  absPath: string | null,
): { status: CloudStatus; lease: LeaseHolder } | null {
  if (!absPath) return null;
  for (const status of statuses) {
    const prefix = status.root.endsWith("/") ? status.root : `${status.root}/`;
    if (!absPath.startsWith(prefix)) continue;
    const key = absPath.slice(prefix.length).toLowerCase();
    const lease = (status.leases ?? []).find((l) => l.path === key);
    if (lease) return { status, lease };
  }
  return null;
}

/** What the view-only banner says about a lease. The holder may be a Mac, an
 *  iPhone or a browser. The iPhone says the same (ios/Doklin/DocumentView.swift)
 *  — change both. */
export function leaseLine(lease: LeaseHolder): string {
  return lease.own ? `Open on your other device, ${lease.name} — view only` : `${lease.name} is editing — view only`;
}

/** Bring what has just opened at the top of a list into view: the row that
 *  asked for it may be a screen further down. After the frame, so that it is
 *  there to scroll to. */
export function revealSoon(el: { current: HTMLElement | null }): void {
  requestAnimationFrame(() => el.current?.scrollIntoView({ block: "nearest" }));
}

/** The engine's words as a sentence: it answers a refusal as a phrase —
 *  `that code doesn't work` — which may start with an address, left as it
 *  is. The iPhone makes it one where it comes in (`DoklinError.sentence`,
 *  ios/DoklinKit/Sources/DoklinKit/Models/Storage.swift): change both. */
export function asSentence(words: string): string {
  const said = words.trim();
  if (said === "") return "";
  const first = said.split(/\s/, 1)[0];
  const begun = /.\../.test(first) ? said : said[0].toUpperCase() + said.slice(1);
  return /[.?!]$/.test(begun) ? begun : `${begun}.`;
}

/** "just now", "2 min ago", "3 h ago", "12 d ago". The iPhone writes times
 *  the same (`Clock`, ios/DoklinKit) — change both, with `timeUntil`. */
export function timeAgo(ms: number, now = Date.now()): string {
  const secs = Math.max(0, Math.round((now - ms) / 1000));
  if (secs < 45) return "just now";
  const mins = Math.round(secs / 60);
  if (mins < 60) return `${mins} min ago`;
  const hours = Math.round(mins / 60);
  if (hours < 24) return `${hours} h ago`;
  return `${Math.round(hours / 24)} d ago`;
}

/** When something was, as a list says it: how long ago within a week
 *  ("3 h ago", `timeAgo`), else its day ("Dec 3", "Dec 3, 2025" in another
 *  year, as the locale writes it). The iPhone writes it the same
 *  (`Clock.agoOrDay`, ios/DoklinKit) — change both. */
export function agoOrDay(ms: number, now = Date.now()): string {
  if (now - ms < 7 * 24 * 3600 * 1000) return timeAgo(ms, now);
  const at = new Date(ms);
  const year = at.getFullYear() === new Date(now).getFullYear() ? undefined : "numeric";
  return at.toLocaleDateString(undefined, { day: "numeric", month: "short", year });
}

/** How long something has left: "6 days", "3 h", "12 min", "any moment now".
 *  What a pending invite's expiry is written with. The iPhone writes it the
 *  same (`Clock.left`, ios/DoklinKit) — change both. */
export function timeUntil(ms: number, now = Date.now()): string {
  const secs = Math.round((ms - now) / 1000);
  if (secs < 60) return "any moment now";
  const mins = Math.round(secs / 60);
  if (mins < 60) return `${mins} min`;
  const hours = Math.round(mins / 60);
  if (hours < 36) return `${hours} h`;
  const days = Math.round(hours / 24);
  return `${days} day${days === 1 ? "" : "s"}`;
}

/** A time within the next day as this Mac's clock shows it: "05:30", "5:30 AM". */
export function clockTime(ms: number): string {
  return new Date(ms).toLocaleTimeString(undefined, { timeStyle: "short" });
}

/** The local day `at` falls on, as days before `now`'s: 0 today, 1
 *  yesterday. */
function daysAgo(at: number, now: number): number {
  const day = (ms: number) => {
    const d = new Date(ms);
    return Date.UTC(d.getFullYear(), d.getMonth(), d.getDate());
  };
  return Math.round((day(now) - day(at)) / 86_400_000);
}

const dated = (at: number, now: number): string =>
  new Date(at).toLocaleDateString(undefined, {
    day: "numeric",
    month: "short",
    ...(new Date(at).getFullYear() === new Date(now).getFullYear() ? {} : { year: "numeric" }),
  });

/** When something was, inside a sentence: "today at 14:32", "yesterday at
 *  09:31", "on Dec 3". */
export function whenAt(at: number, now = Date.now()): string {
  const days = daysAgo(at, now);
  return days === 0 ? `today at ${clockTime(at)}` : days === 1 ? `yesterday at ${clockTime(at)}` : `on ${dated(at, now)}`;
}

/** The same at the end of a row: "Today 14:32", "Yesterday 09:31", "Dec 3". */
export function whenRow(at: number, now = Date.now()): string {
  const days = daysAgo(at, now);
  return days === 0 ? `Today ${clockTime(at)}` : days === 1 ? `Yesterday ${clockTime(at)}` : dated(at, now);
}

/** "1 change", "1,240 changes". */
const counted = (n: number, one: string, many: string) => `${n.toLocaleString()} ${n === 1 ? one : many}`;

/* ---------- The day's limits ----------
   The words are the surfaces' own (the engine says only the mode). The
   iPhone says the same — the mode lines, the plan's name, the
   many-new-documents question — in
   ios/DoklinKit/Sources/DoklinKit/Models/Limits.swift: change both. Its sync
   line spans the screen, so it carries the whole words (`waitWords`); only
   the Mac's footer, a corner of the sidebar, says them short (`heldWords`). */

/** What the day's limits are doing to sync right now. `waits`: big changes
 *  are held until the next UTC day, by this Mac's spend or everyone's.
 *  `sending`: this Mac's person lifted the wait and they are on their way.
 *  `slow`: everything goes out about once a minute until then. */
export type UsageState =
  | { kind: "normal" }
  | { kind: "waits"; cause: "device" | "fleet"; waiting: number; until: string | null }
  | { kind: "sending"; waiting: number }
  | { kind: "slow"; until: string | null };

export function usageState(u: CloudUsage): UsageState {
  const until = u.resumesAt == null ? null : clockTime(u.resumesAt);
  if (u.mode === "slow") return { kind: "slow", until };
  const cause = u.cause ?? "device";
  // A lift lets go of this Mac's own wait, never everyone's.
  if (u.mode === "bulk-waits" && !(u.lifted && cause === "device")) {
    return { kind: "waits", cause, waiting: u.waiting, until };
  }
  if (u.lifted && u.waiting > 0) return { kind: "sending", waiting: u.waiting };
  return { kind: "normal" };
}

/** "412 changes wait until 05:30". */
export function waitWords(waiting: number, until: string | null): string {
  return `${counted(waiting, "change waits", "changes wait")}${until ? ` until ${until}` : ""}`;
}

/** The footer's "412 held until 05:30": the sidebar's default width cuts
 *  `waitWords` off before its time. */
export function heldWords(waiting: number, until: string | null): string {
  return `${waiting.toLocaleString()} held${until ? ` until ${until}` : ""}`;
}

/** "Sending 412 changes…". */
export const sendingWords = (waiting: number): string => `Sending ${counted(waiting, "change", "changes")}…`;

/** The footer's words for a mode that changes what sync does, in place of
 *  "Synced" and "Syncing…" — or null when the day's limits change nothing
 *  anybody would notice. `whole` is the same said in full, for its tooltip. */
export function usageWords(u: CloudUsage): { tone: SyncTone; text: string; whole: string } | null {
  const state = usageState(u);
  switch (state.kind) {
    case "waits":
      return state.waiting > 0
        ? { tone: "warn", text: heldWords(state.waiting, state.until), whole: waitWords(state.waiting, state.until) }
        : null;
    case "sending": {
      const text = sendingWords(state.waiting);
      return { tone: "busy", text, whole: text };
    }
    case "slow":
      return { tone: "warn", text: "Sync is slower today", whole: "Sync is slower today" };
    case "normal":
      return null;
  }
}

/** Cloudflare usage's quiet line under the plan: "This Mac today: 1,240
 *  requests · everyone ≈ 8,900 of 100,000". A number the domain could not
 *  give is left out. `device` is what this one is called (`Backend.device`).
 *  The iPhone says the same (`LimitWords.usageLine`) — change both. */
export function usageLine(u: CloudUsage, device: string): string {
  const mine = `This ${device} today: ${counted(u.today, "request", "requests")}`;
  if (u.fleetToday == null) return mine;
  return `${mine} · everyone ≈ ${u.fleetToday.toLocaleString()}${u.cap == null ? "" : ` of ${u.cap.toLocaleString()}`}`;
}

/** The plan in words, as Cloudflare names it. */
export const planName = (plan: CloudPlan): string => (plan === "paid" ? "Workers Paid" : "Free");

/** What the plan means for sync, under it on Cloudflare usage. The iPhone
 *  says the same (`LimitWords.planNote`) — change both. */
export const planNote = (plan: CloudPlan | null): string =>
  plan === "paid"
    ? "Workers Paid lifts the daily limits; the worker still slows a device that loops."
    : "Doklin paces sync to stay inside Cloudflare’s free daily allowances. Workers Paid lifts the daily limits.";

/** The many-new-documents question: "212 new documents appeared in
 *  Library/Projects. Sync them?" — one folder by its path, several by how
 *  many, and no place at all when only the count is known (a window that
 *  opened after the event). The event lists at most 5 folders, so counts
 *  that fall short mean more. */
export function addsQuestion(count: number, folders: { path: string; count: number }[] | null): string {
  let where = "";
  if (folders && folders.length === 1) {
    where = ` in ${folders[0].path}`;
  } else if (folders && folders.length > 1) {
    const listed = folders.reduce((n, f) => n + f.count, 0);
    where = listed >= count ? ` in ${folders.length} folders` : ` in more than ${folders.length} folders`;
  }
  return `${counted(count, "new document", "new documents")} appeared${where}. Sync ${count === 1 ? "it" : "them"}?`;
}

/** When the next 00:00 UTC is on this Mac's clock, as `limited` waits for it. */
const resumesWords = (s: CloudStatus): string =>
  s.usage.resumesAt == null ? " for today" : ` until ${clockTime(s.usage.resumesAt)}`;

/** The phase in words, lowercase: "synced 2 min ago", "paused", "offline — synced 3 h ago". */
export function phaseLine(s: CloudStatus, now = Date.now()): string {
  const synced = s.lastSyncMs == null ? "not synced yet" : `synced ${timeAgo(s.lastSyncMs, now)}`;
  switch (s.phase) {
    case "idle":
      return synced;
    case "syncing":
      return "syncing…";
    case "offline":
      return `offline — ${synced}`;
    case "paused":
      return "paused";
    case "pending-deletes":
      return `${s.pendingDeletes} deletion${s.pendingDeletes === 1 ? "" : "s"} waiting for your go`;
    case "pending-adds":
      return `${counted(s.pendingAdds, "new document", "new documents")} waiting for your go`;
    case "revoked":
      return "this Mac's token isn't accepted";
    case "worker-outdated":
      return "waiting on a worker update";
    case "app-outdated":
      return "this Doklin is too old for the domain";
    case "limited":
      return `Cloudflare’s requests are used up${resumesWords(s)}`;
    case "error":
      return s.error ?? "error";
  }
}

/** One line for the phase: "Synced 2 min ago · notes.example.com". */
export function describeCloud(s: CloudStatus, now = Date.now()): string {
  const phase = phaseLine(s, now);
  return `${phase.charAt(0).toUpperCase() + phase.slice(1)} · ${s.domain}`;
}

/* ---------- Live status, in one vocabulary ----------
   Green is live or in sync, the accent is working, amber is waiting (on you,
   the network or the worker), red is broken. Every state pairs its colour
   with words, and only a state in motion animates. */

export type SyncTone = "live" | "busy" | "quiet" | "warn" | "error";

/** The workspace's sync in a few words, for the sidebar footer:
 *  "Synced", "Syncing…", "2 deletions to confirm", "412 changes wait until
 *  05:30". The full line (describeCloud) is the tooltip. */
export function syncWords(s: CloudStatus): { tone: SyncTone; text: string } {
  switch (s.phase) {
    case "idle":
      return usageWords(s.usage) ?? { tone: "live", text: s.lastSyncMs == null ? "Not synced yet" : "Synced" };
    case "syncing":
      return usageWords(s.usage) ?? { tone: "busy", text: "Syncing…" };
    case "offline":
      return { tone: "quiet", text: "Offline" };
    case "paused":
      return { tone: "quiet", text: "Sync paused" };
    case "pending-deletes":
      return {
        tone: "warn",
        text: `${s.pendingDeletes} deletion${s.pendingDeletes === 1 ? "" : "s"} to confirm`,
      };
    // The iPhone's words are in Limits.swift — change both.
    case "pending-adds":
      return {
        tone: "warn",
        text: `${counted(s.pendingAdds, "new document", "new documents")} — Sync ${s.pendingAdds === 1 ? "it" : "them"}?`,
      };
    case "worker-outdated":
      return { tone: "warn", text: "Worker update needed" };
    case "app-outdated":
      return { tone: "error", text: "Update Doklin" };
    case "limited":
      return { tone: "warn", text: `Cloudflare’s requests are used up${resumesWords(s)}` };
    case "revoked":
      return { tone: "error", text: "Not signed in" };
    case "error":
      return { tone: "error", text: "Can't sync" };
  }
}

/** Where a note's own page stands — the Live chip's five states.
 *  `publish`: no page of its own. `live`: up to date. `updating`: edits
 *  from here are still on their way. `stale`: sync has stopped short of the
 *  page (offline, paused, a held deletion, a worker that needs updating,
 *  today's requests used up, an error), so it keeps what it had. Held new
 *  documents stop nothing else: edits still go out. `offline`: the domain
 *  doesn't accept this Mac's token, so it can't update the page. The iPhone
 *  decides the same (Publishing.swift) — change both. */
export type PageState = "publish" | "live" | "updating" | "stale" | "offline";

export function pageState(s: CloudStatus | null, page: PublicPage | null, pending: boolean): PageState {
  if (!s || !page) return "publish";
  if (s.phase === "revoked") return "offline";
  if (s.phase !== "idle" && s.phase !== "syncing" && s.phase !== "pending-adds") return "stale";
  return pending ? "updating" : "live";
}

/** Why a page is in the state it is, in a sentence — the popover's line and
 *  the chip's tooltip. Null for a page that is simply live. */
export function pageStateLine(s: CloudStatus, state: PageState, now = Date.now()): string | null {
  switch (state) {
    case "publish":
    case "live":
      return null;
    case "updating":
      return "Your latest changes appear once synced.";
    case "offline":
      return `${s.domain} doesn't accept this Mac's token, so it can't update the page.`;
    case "stale":
      switch (s.phase) {
        case "offline":
          return `Offline, so the page keeps what it had (${s.lastSyncMs == null ? "not synced yet" : `synced ${timeAgo(s.lastSyncMs, now)}`}).`;
        case "paused":
          return "Sync is paused, so the page keeps what it had.";
        case "pending-deletes":
          return "Sync is holding a deletion for your go, and the page waits with it.";
        case "worker-outdated":
          return `${s.domain} needs a worker update before the page changes again.`;
        case "app-outdated":
          return `${s.domain} turns this Doklin away until it is updated, so the page keeps what it had.`;
        case "limited":
          return "Today’s Cloudflare requests are used up, so the page keeps what it had.";
        default:
          return `Sync stopped: ${s.error ?? "an error"}.`;
      }
  }
}

/** The first line of the Cloud window's Version history page: how much of this
 *  folder's history the domain is holding. History is never gated on the
 *  cloud, so a domain that holds none yet is a note, not a warning. */
export function versionsLine(s: CloudStatus, now = Date.now()): string {
  const { mirrored, cloud, lastMirrorMs } = s.versions;
  if (cloud === 0) {
    return `Nothing on ${s.domain} yet — this Mac’s history goes up within the hour.`;
  }
  const mine = mirrored >= cloud ? "all from this Mac" : `${mirrored} from this Mac`;
  const when = lastMirrorMs == null ? "" : ` · checked ${timeAgo(lastMirrorMs, now)}`;
  return `${cloud} snapshot${cloud === 1 ? "" : "s"} on ${s.domain}, ${mine}${when}`;
}

/** The domain's worker is behind the version this app was built for — the
 *  update badge. A worker-outdated pause counts even before the version is known. */
export function workerBehind(s: CloudStatus): boolean {
  return s.phase === "worker-outdated" || (s.workerVersion != null && s.workerVersion < BUNDLED_WORKER_VERSION);
}

/** The domain's worker is newer than this app: Doklin is what needs updating. */
export function workerAhead(s: CloudStatus): boolean {
  return s.workerVersion != null && s.workerVersion > BUNDLED_WORKER_VERSION;
}

/** Where the workspace opens in a browser, or null while the domain's worker
 *  is not known to be the one this app was built for, which serves it. */
export function browserAddress(s: CloudStatus): string | null {
  return s.workerVersion == null || workerBehind(s) ? null : `${s.endpoint}/app`;
}

/** What an invite's line is sent as: the line, then where the workspace opens
 *  in a browser for somebody with no Doklin app. The sentence comes after
 *  the line because a paste is read for the first address in it
 *  (`parse_pasted`, engine/src/cloud/invite.rs). */
export function inviteToSend(line: string, s: CloudStatus): string {
  const at = browserAddress(s);
  return at === null ? line : `${line}\nNo Doklin app? Open ${at} and paste the line above.`;
}

/** Whether the gear's badge should light for the cloud: some connected
 *  workspace's worker is behind. */
export const cloudNeedsAttention = (statuses: CloudStatus[]): boolean => statuses.some(workerBehind);

/** The Cloud window's pages (CloudPanel.tsx), in the order its rail lists
 *  them. The iPhone's Settings groups the same things under the same names
 *  (ios/Doklin/WorkspaceSettings.swift): change both. */
export type CloudPage =
  | "sync"
  | "pages"
  | "history"
  | "notify"
  | "integrations"
  | "people"
  | "devices"
  | "agents"
  | "usage"
  | "drive"
  | "worker"
  | "delete";

/** Where the Cloud window opens when nothing asked for a page: on the
 *  worker when it is behind and this person can update it — the gear's
 *  badge said so — else on Sync, which leads with whatever is waiting. */
export function cloudOpening(cloud: CloudStatus | null, updatesWorker: boolean): CloudPage {
  return cloud && updatesWorker && mayOn(cloud, "workspace.manage") && workerBehind(cloud) ? "worker" : "sync";
}

/* ---------- Publishing ---------- */

/** A slug's grammar — the same rule the engine, the worker and the iPhone
 *  (ios/DoklinKit/Sources/DoklinKit/Models/Publishing.swift) check; change all. */
export const SLUG_RE = /^[a-z0-9][a-z0-9-]{2,63}$/;
/** Slugs the worker's own routes speak for; `app` is the browser version's.
 *  The engine's list (`RESERVED_SLUGS`, engine/src/cloud/manifest.rs), the
 *  worker's (cloud-worker/src/layout.ts) and the iPhone's (Publishing.swift)
 *  are this one: change all four. */
export const RESERVED_SLUGS: ReadonlySet<string> = new Set([
  "api",
  "__web",
  "raw",
  "og.png",
  "robots.txt",
  "favicon.ico",
  "apple-touch-icon.png",
  "join",
  "app",
]);

/** Why a typed slug can't be one, or null when it can. The engine says the same
 *  things; the iPhone checks with a port (Publishing.swift `slugProblem`) — change both. */
export function slugProblem(raw: string): string | null {
  const s = raw.trim().toLowerCase();
  if (!SLUG_RE.test(s)) {
    return "3 to 64 characters: lowercase letters, digits and dashes, starting with a letter or digit";
  }
  if (RESERVED_SLUGS.has(s)) return `"${s}" is taken by the site itself`;
  return null;
}

const MD_EXT_RE = /\.(md|markdown|mdown|mkd)$/i;

/** A path inside the workspace, relative to its root ("" is the root itself); null when it lies outside. */
export function relPathIn(root: string, abs: string): string | null {
  if (abs === root) return "";
  return abs.startsWith(`${root}/`) ? abs.slice(root.length + 1) : null;
}

/** The address of a public page: its slug under the domain. */
export const pageUrl = (s: CloudStatus, page: PublicPage): string => `${s.endpoint}/${page.slug}`;

/** The page published for exactly this document, if any. */
export function pageForPath(s: CloudStatus, rel: string): PublicPage | null {
  return s.public.find((p) => p.path === rel) ?? null;
}

/** The documents with a page, by workspace-relative path — the sidebar's dots. */
export function publishedByPath(s: CloudStatus | null): Map<string, PublicPage> {
  const out = new Map<string, PublicPage>();
  for (const p of s?.public ?? []) if (!out.has(p.path)) out.set(p.path, p);
  return out;
}

/** The absolute paths with a page in this status (none when the workspace
 *  isn't connected). */
export function livePathsOf(s: CloudStatus | null): Set<string> {
  const out = new Set<string>();
  if (!s) return out;
  for (const rel of publishedByPath(s).keys()) out.add(`${s.root}/${rel}`);
  return out;
}
