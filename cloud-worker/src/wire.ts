// What the worker's answers carry, as types and nothing else: this file
// imports nothing of the runtime, so the browser version (src/web/) reads the
// worker's answers with the very types the worker writes them with. A file
// list's own types are manifest.ts's, which is as free of the runtime.
// The engine and the iPhone read the same answers with their own
// (engine/src/cloud/remote.rs, ios/DoklinKit): change all of them together.

import type { Mount, PublicEntry } from "./manifest";
import type { Action, PersonRole } from "./roles";
import type { IntegrationId } from "../../src/integrations";
import type { DocFacts, TagDef, TagFilter } from "../../src/tags";

/** A row of a section's file list as a device reads it (`GET /api/files`,
 *  syncFiles.ts) and sends it in a change, without `seq`: a file, or — with
 *  `gone`, when it went — one removed, whose `to` says where it moved. */
export type WireRow = {
  id: string;
  path: string;
  rev: number;
  seq: number;
  hash?: string;
  size?: number;
  mtime?: number;
  by: string;
  /** When a live file was made and by whom, as the domain keeps it: never
   *  sent back, which a change ignores. None from before it kept them. */
  made?: number;
  madeBy?: string;
  gone?: number;
  to?: string;
};

/** `GET /api/files`: a page of the rows changed since a number — every row,
 *  `whole`, when the device had none or its number is older than the oldest
 *  removal kept. `seq`, the list's name and whichever whole parts changed,
 *  on the last page alone; `next` on every other. */
export type FilesAnswer = {
  files: WireRow[];
  whole?: true;
  next?: string;
  seq?: number;
  name?: string | null;
  pages?: Record<string, PublicEntry>;
  mounts?: Record<string, Mount>;
  tags?: TagDef[] | null;
};

/** `POST /api/files`, stored: the change's own number, and when each file
 *  it left live was made and by whom — which a device that holds the list
 *  with its own change cannot know of a file it added. One kept from before
 *  the making was recorded is not named. A change of nothing answers the
 *  number alone. */
export type FilesStored = {
  seq: number;
  making?: Record<string, { made: number; madeBy: string }>;
};

/** A version of a note (noteVersions.ts): what it said at the revision
 *  `rev`, and who wrote that and when. Its text is the stored copy
 *  `<file>/<hash>` of the section `space`, and its sidecar and its view then
 *  are `meta` and `view`, each `<file id>/<hash>` there. `now`: what the note
 *  says now. `name`: what somebody called it. `from`: the earlier version it
 *  says the same as, which was restored. */
export type NoteVersion = {
  space: string;
  rev: number;
  hash: string;
  size: number;
  at: number;
  by: string;
  now?: true;
  meta?: string;
  view?: string;
  name?: string;
  from?: { rev: number; at: number; by: string };
};

/** `GET /api/history?space=&file=`: a note's versions, newest first — what it
 *  says now, then what it said before, in every section its reader can open. */
export type NoteHistory = { space: string; file: string; versions: NoteVersion[] };

/** The binding: one domain, one workspace (`workspace.json`). */
export type WorkspaceRecord = {
  id: string;
  name: string;
  createdAt: string;
  createdBy: { deviceId: string | null; deviceName: string };
};

/* ---------- Sections ---------- */

/** `private` a person's My files; `team` a private library, a few people's
 *  as Library is everyone's; `folder` and `document` something shared from
 *  the documents. What every list of the documents' sections names. */
export type SpaceKind = "private" | "team" | "folder" | "document";

/** What a row of `spaces` holds: one of the documents' sections, or `drive`,
 *  a Drive share, which no list of the documents' sections names
 *  (docs/drive.md). Only the worker and the Drive's own answers see it. */
export type AnySpaceKind = SpaceKind | "drive";

/**
 * A section of the workspace beside Library, as the person asking sees it.
 * Sections are a tree: its roots are each person's My files and the private
 * libraries; a share sits in one of those, or in another share, and whoever
 * can open the section it sits in can open it.
 */
export type Space<Kind extends AnySpaceKind = SpaceKind> = {
  id: string;
  kind: Kind;
  /** A private library's name or a shared folder's, or a shared document's
   *  as its list last spelled it. */
  name: string;
  /** Who made it. */
  by: string;
  createdAt: number;
  /** The number of its list's last change (`sections.seq`, files.ts). */
  seq: number;
  /** The section it sits in: null for a My files and for a private library,
   *  which sit in none — and to somebody who cannot open that section, who
   *  is told nothing of where it is. */
  parent: string | null;
  /** Whose My files it is in, in the end: what tells two shares of one name
   *  apart. "" for a private library and for what sits in one, which are
   *  nobody's, and when the database cannot say. */
  owner: string;
  /** The people it is shared with, by member id — a My files holds its one,
   *  and a private library its people, never none while it is live. */
  members: string[];
  /** The workspace agents on a private library, by agent id: each opens it
   *  as one of its people does. Empty for anything else. */
  agents: string[];
  /** Everyone else who can open it, because they can open the section it
   *  sits in: its owner is one. Named, and nothing more is said of them. */
  above: string[];
  /** When it was deleted, for one that can still be restored. It is told
   *  only to somebody who can restore it, and holds no file list to sync. */
  deletedAt?: number;
};

/** A section of either kind, as the worker reads one: a Drive share's
 *  routes answer with it. */
export type AnySpace = Space | Space<"drive">;

/** A private library with nobody on it, as the superadmin is told of it
 *  (`GET /api/spaces/unowned`): they can take it over until the sweep erases
 *  it, thirty days after `deletedAt`. */
export type Unowned = { id: string; name: string; by: string; createdAt: number; deletedAt: number };

/* ---------- The day's limits ---------- */

export type Plan = "free" | "paid";

/** What the Drive takes: the largest file and what every section's Drive
 *  may hold together, both the superadmin's to set, and an upload's part.
 *  The engine reads the same (`DriveLimits`, engine/src/cloud/pace.rs):
 *  change both. */
export type DriveLimits = { maxFileBytes: number; capBytes: number; partBytes: number };

export type Limits = {
  plan: Plan;
  /** The account's requests a day; null on a plan with no such limit. */
  cap: number | null;
  /** How fast a device's bulk lane refills, in requests a second. */
  bulkPerSecond: number;
  /** A device's requests today — all of them, not only bulk — past which its bulk waits for tomorrow. */
  deviceBulk: number | null;
  /** A device's requests today past which it goes slow. */
  deviceCeiling: number;
  /** Everyone's requests today past which every device's bulk waits. */
  fleetBulkWaits: number | null;
  /** Everyone's requests today past which every device goes slow. */
  fleetSlow: number | null;
  /** One agent machine's requests a day. */
  cliDaily: number;
  /** New documents in one pass from which a device asks before syncing them. */
  manyNew: number;
  /** The Drive's limits (docs/drive.md, *Limits and settings*). */
  drive: DriveLimits;
  /** Everyone's requests today, as they reported them; null when the database could not say. */
  fleetToday: number | null;
};

/* ---------- Who is here ---------- */

/** One device, as the poll reports it. `name` is the Mac's; `memberId` is
 *  whose it is, and the app puts a person's name to it. `path` is what they
 *  have open, in `space` when that is not the shared workspace — both absent
 *  when it is in a space the caller is not in. */
export type PresenceEntry = { memberId: string; name: string; path?: string; space?: string; ts: number };
export type PresenceMap = Record<string, PresenceEntry>;

/** One held document. `path` is the lease's key — relative to its space and
 *  lowercased, so two spellings of one file on a case-insensitive disk are
 *  one lock. `space` is set when it is not the shared workspace. `name` is
 *  the holder's Mac. */
export type LeaseEntry = {
  path: string;
  space?: string;
  deviceId: string;
  memberId: string;
  name: string;
  until: number;
};

/* ---------- What somebody is told ---------- */

/** `shared`: something was shared with them, or they were added to a private
 *  library. `mention`: they were mentioned in a document. `tagged`: they
 *  were put in a document's person tag. `unowned`: a private library was
 *  left with nobody, said to the superadmin. `answered`: their own agent
 *  answered a comment they tagged it in. `webhook`: their own agent is no
 *  longer called, or not about everything it was. */
export type NotificationKind = "shared" | "mention" | "tagged" | "unowned" | "integration" | "answered" | "webhook";

/**
 * One notification, as its reader is told it: ids, and no name of anything.
 * The app names the thing as its person can open it now.
 */
export type Notification = {
  id: string;
  kind: NotificationKind;
  /** Who did it: a person's id, an agent's, an `integration` one's
   *  integration (`x-…`), or a `webhook` one's agent. */
  actor: string;
  /** What it is about: for `shared` the share or the private library, for
   *  `mention`, `tagged` and `answered` the section the document is in (""
   *  the shared workspace), for `unowned` the private library. */
  space: string;
  /** An `unowned` one's library, by name: its reader cannot open it, so no
   *  list of theirs names it. And a Drive share's, which the poll never
   *  lists. */
  name?: string;
  /** A `shared` one about a Drive share: what it shares. */
  drive?: DriveShareKind;
  /** A `mention`'s, a `tagged` or an `answered` one's document, by its
   *  file's id; a shared Drive file's `d-` id. */
  file?: string;
  /** A `tagged` one's tag, by the name it had then. */
  tag?: string;
  /** An `integration` one: why its notes stopped arriving. A `webhook` one:
   *  why its agent is not called. */
  trouble?: IntegrationTrouble | WebhookTrouble;
  at: number;
  read: boolean;
};

/** What the poll says of the caller's notifications: how many are unread
 *  (100 at most: `UNREAD_MOST`, unread.ts), and when the newest of
 *  those was written (0 when none is). */
export type Unread = { unread: number; latest: number };

/** `GET /api/notifications`: one page, newest first. */
export type NotificationsAnswer = {
  notifications: Notification[];
  unread: number;
  /** There are older ones: ask again with `before` set to this. */
  next?: string;
};

/* ---------- Searching ---------- */

/** One document `GET /api/web/search` found: its section and its file there
 *  (the markdown, or the html of a document that has no markdown). */
export type SearchHit = {
  space: string;
  fid: string;
  path: string;
  /** The lines that hold the text, a markdown file's numbered as the file
   *  numbers them. */
  matches: { line?: number; text: string }[];
  /** Matching lines beyond the ones in `matches`. */
  moreLines?: number;
  /** Its name holds the text. */
  inName?: true;
  /** Its text does not, on any line: the text was said in a comment. */
  inComments?: true;
  /** When it was made and last changed, and by whom (src/tags.ts). */
  facts: DocFacts;
};

/** `GET /api/web/search`, answered `200`. */
export type SearchAnswer = {
  query: string;
  results: SearchHit[];
  /** Every document that matched, listed or not. */
  total: number;
  truncated?: true;
  /** Documents too large to search. */
  notSearched?: { space: string; path: string }[];
  /** There are sections beyond what one request opens: ask again with
   *  `after` set to this. */
  next?: number;
  /** The Drive files found, on the first page (no `after`) unless
   *  `only=docs` (docs/drive.md, *Tags, descriptions and search*), and
   *  how many matched past them. */
  drive?: DriveFound[];
  driveMore?: number;
};

/** The same, answered `202`: the search's mirror has `pending` documents
 *  still to read, and the caller asks again. */
export type SearchIndexing = { indexing: true; pending: number };

/* ---------- Who links to a document ---------- */

/** `GET /api/web/links`, answered `200`: the notes that link to the
 *  document, each by its section and its markdown file there. A `202` is a
 *  search's (`SearchIndexing`). */
export type LinkersAnswer = {
  to: { space: string; fid: string }[];
  /** There are sections beyond what one request opens: ask again with
   *  `after` set to this. */
  next?: number;
};

/* ---------- The links around a move ---------- */

/**
 * What became of the links a move left stale, in one round of writing them
 * (linkRewrite.ts): under `links` in a move's answer, and the answer of
 * `POST links`. `rewritten`: the notes this round wrote. `left`: the notes
 * that link to what moved and were not looked at yet — null when nobody can
 * say, and the asker asks `POST links`. `next` is where the next round
 * starts, while any are left. `skipped`: the notes left alone because
 * somebody has them open, said once, by the round that starts at the start.
 * The CLI reads the same (`Links`, cli/src/commands.rs): change both.
 */
export type LinksAnswer = { rewritten: number; left: number | null; next?: string; skipped?: number };

/* ---------- The answers ---------- */

/** One row of the directory: a person, a personal agent with whose it is
 *  (`person`), a workspace agent (`workspaceAgent`), or an integration
 *  (`integration`), which `GET /api/meta` lists apart (`integrations`).
 *  `gone` is a person who was removed: still the name on what they wrote,
 *  and offered nowhere. `webhook` is on the caller's own agents that have
 *  one, and on nobody else's: the ones they can tag in a comment. */
export type DirectoryEntry = { id: string; name: string; person?: string; workspaceAgent?: true; integration?: true; gone?: true; webhook?: true };

/** Who a credential is, and what it may do. An agent's is never told so
 *  here (it is answered on the document API alone): `agent` and a null
 *  `email` are what the credential's type allows, not what this carries. */
export type Who = {
  role: PersonRole | "agent";
  can: Action[];
  tokenId: string;
  memberId: string;
  email: string | null;
  name: string;
};

/** `GET /api/meta`, to a person's device. */
export type MetaAnswer = {
  version: number;
  workspace: WorkspaceRecord | null;
  /** The database's schema version; null where none is bound. */
  d1: number | null;
  you: Who;
  superadmin: { id: string; name: string } | null;
  people: DirectoryEntry[];
  /** The integrations by the ids their notes are signed with, whether
   *  anybody connected one or not. Apart from `people`: an app from before
   *  there were any reads a row there that is no agent's as a person. */
  integrations: { id: string; name: string }[];
  limits: Limits;
  /** Whether this domain tells phones whose app is closed (push.ts): the
   *  superadmin's to say, and true until they say otherwise. */
  push: boolean;
};

/** Why an integration's notes stopped arriving, for its person to put right:
 *  the service takes its key no longer, or signed them out (`signin`), its
 *  folder can't be opened, or the section the folder is in holds all the
 *  documents it may. And `down`, which is not theirs to: the service has not
 *  answered for a day. */
export type IntegrationTrouble = "key" | "signin" | "folder" | "full" | "down";

/** One thing a service said is ready: a meeting. `in` is a note now,
 *  `waiting` is on its way, `left` was left out. `title` is null for one
 *  that was private, and for one the worker has not been able to read. */
export type IntegrationItem = {
  state: "in" | "waiting" | "left";
  /** Not for one that is `in`. `private`: left out as the switch says;
   *  `summary`: its summary is still being made; `down`: the service did not
   *  give it. */
  why?: "private" | "summary" | "down" | IntegrationTrouble;
  title: string | null;
  /** When it took place, or, until that is known, when it was said to be ready. */
  at: number;
  /** The note it became: its section ("" Library) and its file there. */
  note?: { space: string; file: string };
};

/** Somebody's own connection, as they are shown it (integrations.ts). It is
 *  made in steps: the key or the sign-in (it exists), the folder (`folder`),
 *  and for a service that calls its first signed call (`heardAt`). */
export type Connection = {
  service: IntegrationId;
  /** How the account is reached: by an API key, and the service calls, or
   *  signed in to, and it is asked (`checks`). */
  how: "key" | "signin";
  /** The account, as the service names it: either may be "". */
  account: { name: string; email: string };
  madeAt: number;
  /** Where its notes go: a section ("" Library) and a folder of it ("" its
   *  top), which nobody may have made yet. */
  folder: { space: string; dir: string } | null;
  /** Whether private things are brought in too. */
  private: boolean;
  /** When the service last called, with its calls signed as they should be. */
  heardAt: number | null;
  /** Its last call was not: the signing secret there is another one, or none. */
  unsigned: boolean;
  /** For one signed in to: how often it is asked for what is new, in minutes
   *  (`CHECK_EVERY`, src/integrations.ts), when it last answered, and when it
   *  is asked next. */
  checks?: { every: number; last: number | null; next: number | null };
  /** The folders at the service it is limited to; none is everything. */
  only: { id: string; name: string }[];
  /** Whether what its person typed at the service is in the notes too. */
  typed: boolean;
  trouble: IntegrationTrouble | null;
  /** Since when. */
  troubleAt: number | null;
  /** How many things are on their way that can be asked for again now
   *  (`POST …/catch-up`). */
  waiting: number;
  /** The last ones, newest first. */
  recent: IntegrationItem[];
};

/** Somebody else's connection, as an owner is shown it. `folder` is null
 *  while they have chosen none, and `hidden` when it is one the owner can't
 *  open. */
export type OthersConnection = { service: IntegrationId; member: string; madeAt: number; folder: { space: string; dir: string } | null; hidden?: true };

/** `GET /api/integrations`: the caller's own, and to an owner the others'. */
export type IntegrationsAnswer = { connections: Connection[]; others: OthersConnection[] };

/** `GET /api/integrations/<service>/webhook`: what its person gives the
 *  service, to call the domain by. */
export type IntegrationWebhook = { url: string; secret: string };

/** `POST /api/integrations/<service>/sign-in`: the page to open. */
export type IntegrationSignIn = { url: string };

/** `POST /api/integrations/<service>/folders`: its person's folders there. */
export type IntegrationFolders = { folders: { id: string; name: string }[] };

/* ---------- An agent's webhook (webhooks.ts) ---------- */

/** Where a bot that Doklin calls runs: Grok Bot, Claude, or an address of
 *  its person's own (webhookSend.ts, `SERVICES`). */
export type WebhookServiceId = "grok" | "claude" | "other";

/** Why an agent is not called, for its person to put right. All but `folder`
 *  pause its calls about files. `limit`: there were as many in a day as its
 *  person lets there be. `unreachable`: nothing answered for an hour. `key`:
 *  its service refuses the key. `folder`: its person can't open one of its
 *  folders any more. */
export type WebhookPause = "limit" | "unreachable" | "key";
export type WebhookTrouble = WebhookPause | "folder";

/** A folder an agent is called about: a section ("" Library) and a folder of
 *  it ("" the whole of it), and what of three it is called for. `lost`: its
 *  person can't open it any more, and nothing in it is told. */
export type WebhookFolder = { space: string; dir: string; added: boolean; changed: boolean; removed: boolean; lost?: true };

/** An agent's webhook, as its person is shown it: never its address or its key. */
export type Webhook = {
  service: WebhookServiceId;
  /** The service's name, or for an address of one's own its host. */
  name: string;
  host: string;
  madeAt: number;
  /** How many calls about files a day, at which they pause; and today's. */
  most: number;
  today: number;
  paused: WebhookPause | null;
  pausedAt: number | null;
  /** Since when nothing answers there, while it is still tried; null while
   *  it does. */
  failingAt: number | null;
  folders: WebhookFolder[];
};

/** Somebody else's agent's, as an owner is shown it. */
export type OthersWebhook = { service: WebhookServiceId; name: string };

/** One call. A `tag` names its note, its thread and its comment, by when
 *  that was written; one about `files` how many of each, and the folder of
 *  its agent's they were all in, when it was one. `trying`: it was not
 *  answered and is tried again. `failed`: it is not, for `why`. */
export type WebhookCall = {
  id: string;
  kind: "tag" | "files";
  state: "sent" | "trying" | "failed";
  why?: "down" | "key";
  at: number;
  note?: { space: string; file: string };
  thread?: string;
  comment?: number;
  added?: number;
  changed?: number;
  removed?: number;
  folder?: { space: string; dir: string };
};

/** `GET /api/auth/agents/<id>/webhook`, and what every change of it answers:
 *  the webhook (null: none), how many notes wait to be told of while its calls
 *  are paused, its last calls, newest first, and what setting one up takes,
 *  service by service. No app holds a list of the services of its own. */
export type WebhookAnswer = { webhook: Webhook | null; waiting: number; recent: WebhookCall[]; services: WebhookSetup[] };

/** A service as an app walks a person through it: its name, "" for an
 *  address of one's own, and a line on it; what a call runs there (`runs`);
 *  what it calls its key, and whether it may have none (`keyless`); its page, where it has one to open in a browser; and, a
 *  sentence or two each, what to do with `lines` (what the bot is to be
 *  told), where the address and the key are, and where a login goes, for one
 *  that starts on a new computer each time. */
export type WebhookSetup = {
  id: WebhookServiceId;
  name: string;
  note: string;
  runs: "routine" | "task" | "bot";
  key: "key" | "token";
  keyless: boolean;
  page: string | null;
  lines: string;
  paste: string;
  find: string;
  login: string | null;
};

/** `POST /api/auth/agents/<id>/tags` and, for one note, `GET
 *  /api/auth/agents/tags`: the caller's own tags of their own agents. */
export type AgentTag = { agent: string; thread: string; comment: number; state: "sent" | "trying" | "failed"; why?: "down" | "key"; at: number };

/** `POST /api/auth/agents/<id>/logins`: a login to be kept as a secret where
 *  the agent runs, told this once. */
export type AgentLogin = { login: string; machine: { id: string; host: string; createdAt: number } };

/** `GET /api/worker` (update.ts), the superadmin's: what this worker runs,
 *  whether it holds a Cloudflare token to update itself with, the latest
 *  release (null when GitHub couldn't say), and the update under way or the
 *  last one. An app newer than the worker reads it, as it must to update
 *  it, so this only gains fields, and one an older worker leaves out reads
 *  as null. Change all three: engine/src/cloud/remote.rs `WorkerAnswer`,
 *  ios/DoklinKit/…/Payloads.swift. */
export type WorkerAnswer = {
  version: number;
  connected: boolean;
  /** The worker's name on Cloudflare: the one it found when it was
   *  connected, before that the one its domain names (the token is made for
   *  it). null only from a worker before v62, which apps still read to
   *  update it. */
  script: string | null;
  latest: { worker: number; tag: string } | null;
  update: {
    /** `stopped`: left mid-way for longer than Cloudflare keeps what it was
     *  sent; the next update starts over. */
    phase: "files" | "staged" | "switched" | "failed" | "stopped";
    worker: number;
    tag: string;
    files: number;
    sent: number;
    /** Who started it: a member id. */
    by: string;
    at: number;
    /** Why it failed, a sentence. */
    error: string | null;
  } | null;
};

/* ---------- What the Cloudflare account has used (GET /api/usage, usage.ts) ---------- */

/** One number, this domain's and the whole Cloudflare account's, which this
 *  domain's is part of: the plan's allowances are the account's, shared by
 *  every worker, database and bucket on it. */
export type UsageShare = { domain: number; account: number };

/** One UTC day: Cloudflare's daily allowances start again at its start. */
export type UsageDay = {
  /** "2026-12-11". */
  day: string;
  /** Requests answered by a worker. */
  requests: UsageShare;
  /** This domain's worker's requests Cloudflare stopped part-way — on
   *  Workers Free, those past 10 ms of CPU — by its own count. */
  cutOff: number;
  /** CPU a request of this domain's worker took, in ms: the median, and the
   *  slowest 1%'s least. Null on a day it answered nothing. */
  cpuMedian: number | null;
  cpuSlowest: number | null;
  /** D1 rows read and written. */
  rowsRead: UsageShare;
  rowsWritten: UsageShare;
};

/** How much the plan allows before Cloudflare stops it (Free) or bills it
 *  (Paid), and over how long: a UTC day, or a UTC month. */
export type UsageAllowance = { amount: number; per: "day" | "month" };

/** The plan's allowances (limits.ts `ALLOWANCES`, their one source). */
export type UsageAllowances = {
  requests: UsageAllowance;
  rowsRead: UsageAllowance;
  rowsWritten: UsageAllowance;
  /** Bytes one database may hold. */
  database: number;
  /** Bytes every database on the account may hold together: Free's limit,
   *  Paid's before it is billed. */
  databases: number;
  /** Bytes R2 holds before it is billed, on either plan. */
  bucket: number;
  /** R2 operations a month before they are billed, on either plan: class A
   *  writes and lists, class B reads. */
  classA: number;
  classB: number;
  /** CPU one request may take before Cloudflare stops it, in ms; null on a
   *  plan that gives far more than Doklin's requests take. */
  cpuMs: number | null;
};

/** `GET /api/usage`, the superadmin's and the owners' (`usage.see`): what
 *  the Cloudflare account has used, as Cloudflare's analytics count it, set
 *  against the plan the superadmin said it is on. Change all three:
 *  engine/src/cloud/remote.rs `UsageAnswer`, ios/DoklinKit/…/Payloads.swift. */
export type UsageAnswer = {
  plan: Plan;
  /** When Cloudflare was asked, ms. Its counts lag a few minutes behind. */
  at: number;
  /** Today and the 30 days before it, oldest first: every day of the
   *  month so far is among them. */
  days: UsageDay[];
  /** Bytes in the domain's database, and in every database on the account. */
  database: UsageShare;
  /** Bytes in the domain's bucket, and in every bucket on the account. */
  bucket: UsageShare;
  /** Objects in the domain's bucket. */
  objects: number;
  /** The UTC month R2's operations are counted from: "2026-12-01". */
  month: string;
  classA: UsageShare;
  classB: UsageShare;
  allowances: UsageAllowances;
};

/** `GET|POST /api/poll`. When the database cannot say, `presence` is empty
 *  and `leases`, `spaces` and `notifications` are null: nobody holds
 *  anything, and nothing is known of the sections or of what is unread. */
export type PollAnswer = {
  /** The number of Library's last change (`sections.seq`, files.ts): what
   *  says whether there is anything to read. */
  seq: number;
  presence: PresenceMap;
  leases: LeaseEntry[] | null;
  spaces: Space[] | null;
  notifications: Unread | null;
  limits: Limits;
};

/* ---------- The Drive ---------- */

// The store for files that are not documents (drive*.ts). The engine
// (engine/src/cloud/drive.rs), the app (src/drive.ts), the iPhone
// (Models/Drive.swift) and the CLI (cli/src/drive.rs) read these answers
// with their own types: change all.

/** The icon a Drive file is shown by. */
export type DriveKind =
  | "image"
  | "vector"
  | "pdf"
  | "video"
  | "audio"
  | "design"
  | "text"
  | "sheet"
  | "slides"
  | "archive"
  | "font"
  | "file";

/** How the viewer shows a Drive file: `preview` by its larger thumbnail,
 *  `html` as its page, in a sandboxed frame (src/drivePage.ts), `none` by
 *  its thumbnail or icon, with Download. */
export type DriveView = "image" | "preview" | "svg" | "pdf" | "video" | "audio" | "html" | "none";

/** A version's thumbnail: `none` its type has none, or it is past the size;
 *  `self` an SVG the apps draw themselves; `pending` not made yet; `made`;
 *  `failed` Cloudflare could not read it, never tried again; `later` the
 *  month's allowance was used up, tried again once it is back. `small` is a
 *  `data:`-ready base64 WebP, there once one was `made` (when it is small
 *  enough); `w` and `h` the picture's own size when Cloudflare said it. */
export type DriveThumbState = "none" | "self" | "pending" | "made" | "failed" | "later";
export type DriveThumb = { state: DriveThumbState; small?: string; w?: number; h?: number };

/** A Drive folder. `parent` is "" at its section's top. */
export type DriveFolder = {
  id: string;
  parent: string;
  name: string;
  by: string;
  at: number;
  deletedAt?: number;
  deletedBy?: string;
};

/** One of a Drive file's tags, in the list's order: named as the list
 *  spells it, `known` as a note's (`noteTagOf`, src/tags.ts), `person` the
 *  member id a person tag's row holds. */
export type DriveTag = { name: string; value: string; known: boolean; person?: string };

/** A Drive file, as its current version is. `space` is "" for Library;
 *  `type` its name's extension; `version` the current version's number;
 *  `seen` the newest version the person asking opened or uploaded (null:
 *  none), absent for an agent. `tags` are its listed tags; the automatic
 *  four are its own fields (createdAt, createdBy, at, by). */
export type DriveFile = {
  id: string;
  space: string;
  folder: string;
  name: string;
  size: number;
  type: string;
  kind: DriveKind;
  view: DriveView;
  version: number;
  sha256: string;
  by: string;
  at: number;
  createdBy: string;
  createdAt: number;
  description: string;
  tags: DriveTag[];
  thumb: DriveThumb;
  seen?: number | null;
  /** Its comment threads that are not resolved; absent when none is. */
  threads?: number;
  deletedAt?: number;
  deletedBy?: string;
};

/** A Drive file a search found: the folders it is in, in its section;
 *  `inName` when its name holds the text; `line` the first line of its
 *  description that holds it. */
export type DriveFound = DriveFile & { trail: { id: string; name: string }[]; inName?: true; line?: string };

/** `GET /api/drive/search`: a page of what was found, how many matched past
 *  it, and the filters as they were read. */
export type DriveSearchAnswer = { files: DriveFound[]; more: number; where: TagFilter[] };

/** One tag a file's `POST D/files/<id>/tags` sets, or removes (`value`
 *  null): a person tag's person by `person`, the member id the app picked. */
export type DriveTagSet = { name: string; value: string | null; person?: string };

/** Its answer: the file as it is now, and whom it told, by member id. */
export type DriveTagged = { file: DriveFile; told?: string[] };

/** What a Drive share shares. */
export type DriveShareKind = "folder" | "file";

/** A Drive share, where it sits or in Shared with me: `by` who made it,
 *  `owner` whose My files it is in at the end ("" in a private library),
 *  `people` the member ids it is shared with, and for a shared file its row. */
export type DriveShare = {
  id: string;
  kind: DriveShareKind;
  name: string;
  by: string;
  owner: string;
  people: string[];
  file?: DriveFile;
  /** In a section's Recently deleted (`GET D/deleted`): when it was deleted. */
  deletedAt?: number;
};

/** A section with a Drive, as the Drive lists its places. `path` is what
 *  *Copy path* starts with for what is in it: where it is as an agent's
 *  `doklin drive` names it, after `drive:` (`drive:Library`). Absent from a
 *  worker before 76. */
export type DrivePlace = { space: string; kind: "library" | "private" | "team"; name: string; people: string[]; path?: string };

/** `GET /api/drive/places`: the sections with a Drive the caller can open,
 *  and what others shared with them that they open through no section, each
 *  with its `path` as a section has its own. */
export type DrivePlaces = { sections: DrivePlace[]; shared: (DriveShare & { path?: string })[] };

/** One version of a Drive file: `version` is the number people see, `id`
 *  what the bucket and the caches are keyed by, `madeFrom` the number Make
 *  current took it from. */
export type DriveVersion = {
  id: string;
  version: number;
  size: number;
  sha256: string;
  by: string;
  at: number;
  madeFrom?: number;
  thumb: DriveThumb;
};

/** An upload under way: `file` is the file its bytes are stored under,
 *  `received` the parts that landed, which a resume skips. */
export type DriveUpload = {
  id: string;
  file: string;
  size: number;
  partBytes: number;
  parts: number;
  received: number[];
  state: "open" | "stored" | "done";
};

/** A link for another tool: an address that hands one version of a file to
 *  whoever has it until `until`. `url` is told once, by the answer that
 *  makes the link. A `view` link is an app's own player's. */
export type DriveLink = {
  id: string;
  kind: "download" | "view";
  file: string;
  version: number;
  by: string;
  at: number;
  until: number;
  url?: string;
};

/** One comment on a Drive file: `by` a person's id or an agent's, `body` as
 *  it was written, mentions as `@` and a name; `people` whom those names
 *  mean (`name` folded, `id` a member's), absent when none. Change both:
 *  src/drive.ts and DoklinKit's Drive.swift. */
export type DriveComment = { id: string; by: string; at: number; body: string; people?: { name: string; id: string }[] };

/** A thread of comments on a Drive file, by the id of the comment that began
 *  it: `version` the number of the file's current version when it began,
 *  `resolved` who marked it done and when. Its comments oldest first. */
export type DriveThread = {
  id: string;
  version: number;
  resolved?: { by: string; at: number };
  comments: DriveComment[];
};

/** A comment written (`POST D/files/<id>/comments`): its thread, its id and
 *  the version it is on, and whom it mentions, as an agent's document
 *  comment is answered (agentPeople.ts). */
export type DriveCommented = {
  thread: string;
  comment: string;
  version: number;
  mentions?: string[];
  newMentions?: string[];
  notMentions?: { name: string; why: string }[];
};

/** What a restore left in Recently deleted: the deleted folder the restored
 *  thing was taken with, and how many files stay in it. */
export type DriveRest = { folder: string; files: number };

/** The storage view (`GET /api/drive/storage`, the superadmin's): what the
 *  Drive holds, by state, by section and by who uploaded. `hidden` is every
 *  private library the superadmin is not in: one number, and no name. */
export type DriveStorage = {
  used: number;
  capBytes: number;
  states: { current: number; older: number; deleted: number };
  sections: { space: string; kind: "library" | "team"; name: string; bytes: number; files: number }[];
  myFiles: { bytes: number; files: number };
  hidden: { bytes: number };
  people: { id: string; bytes: number }[];
};

/** The version a refusal to replace a file names: the one that is current. */
export type DriveCurrent = { version: number; by: string; byName: string; at: number; size: number };

/** A commit's answer (`POST D/uploads/<id>/commit`): the file as it is now
 *  and, unless nothing changed, the version the upload became. */
export type DriveCommitted = {
  file: DriveFile;
  version?: DriveVersion;
  created: boolean;
  unchanged?: true;
  keptBoth?: true;
  restored?: true;
  usedIn: { space: string; file: string; path: string }[];
};
