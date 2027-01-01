// What the app asks of the platform it runs on. The UI is written against
// this file and nothing beneath it; the Mac answers it through Tauri
// (src/mac/backend.ts), and nothing else under src/ imports `@tauri-apps/*`
// (eslint holds it).
//
// Three rules shape it:
//
//   A document is asked for as a document. A note is its text, its sidecar
//   (comment threads, table widths) and, beside a markdown note, an html
//   rendition: one thing to open, save, move, copy and delete. Which files
//   that is, in what order they are written and where a deleted one goes are
//   the backend's to know. A path names a document; it is never taken apart
//   here to find the files beside it.
//
//   What a platform cannot do is absent, not refused. A group marked optional
//   below is one a backend may not have: the UI asks for the group where the
//   feature comes into view (a button, a menu row, a shortcut) and shows
//   nothing when it is not there. Nothing asks which platform this is.
//
//   Nothing is called before `installBackend`: the entry installs a backend
//   and then renders, so no module may ask at import time.

import type {
  AgentScope,
  CloudAddressTakenEvent,
  CloudAgentAdded,
  CloudAgentLists,
  CloudAgentLogin,
  CloudAgentTag,
  CloudAgentTagsEvent,
  CloudAppliedEvent,
  CloudConflictEvent,
  CloudDeviceCode,
  CloudHeld,
  CloudInvited,
  CloudMarker,
  CloudMember,
  CloudNotification,
  CloudNotifications,
  CloudNotifiedEvent,
  DirectoryPerson,
  CloudPageLink,
  CloudPastedInvite,
  CloudPendingAddsEvent,
  CloudPendingDeletesEvent,
  CloudPeople,
  CloudPlan,
  CloudProbe,
  CloudProgressEvent,
  CloudRecentFiles,
  CloudRedeemed,
  CloudRemovedEvent,
  CloudSpace,
  CloudSpaceLeftEvent,
  CloudSpaceMovedEvent,
  CloudStatus,
  CloudUnowned,
  EveryPage,
  WebhookAsk,
  WorkerProgress,
} from "./cloud";
import type { Connection, IntegrationFolders, IntegrationWebhook, IntegrationsAnswer, UsageAnswer, WebhookAnswer, WorkerAnswer } from "../cloud-worker/src/wire";
import type { IntegrationId } from "./integrations";
import type { WorkspaceDocument } from "./docLinks";
import type {
  DriveAim,
  DriveAnswer,
  DriveAt,
  DriveCommented,
  DriveCounts,
  DriveDeletedPage,
  DriveDrag,
  DriveFile,
  DriveFileAnswer,
  DriveFileInfo,
  DriveFolder,
  DriveFolderAnswer,
  DriveFound,
  DriveListing,
  DriveLoading,
  DrivePerson,
  DrivePlaces,
  DriveSearch,
  DriveSearchAnswer,
  DriveShown,
  DriveSource,
  DriveState,
  DriveUploaded,
  DriveUploadJob,
  DriveVersionsPage,
  DriveStorage,
  DriveLimits,
  DriveTagSet,
  DriveTagged,
  DriveThread,
  LinksAnswer,
} from "./drive";
import type { DocFacts, TagDef, TagFilter } from "./tags";
import type { StoredTab } from "./tabs";
import type {
  DeletedFile,
  ExportReport,
  FileHistory,
  RestoreReport,
  SnapshotDiff,
  SnapshotMeta,
  StoreInfo,
  VersionAt,
  VersionsAppliedEvent,
  VersionsProgressEvent,
  VersionsStatus,
} from "./versions";

/** Stops a listener. Safe to call more than once. */
export type Unsubscribe = () => void;

/* ---------- Documents ---------- */

declare const revBrand: unique symbol;
/** What a document's text was read at. It goes back with the save made from
 *  that text, which then lands only if nothing else wrote in between. Only
 *  the backend that handed one out can read it. */
export type Rev = { readonly [revBrand]: true };

export type EntryKind = "file" | "dir";

/** A document's own text: markdown, or html for a document that is html alone. */
export type DocumentText = { text: string; rev: Rev };

export type OpenedDocument = DocumentText & {
  /** The sidecar's text; null when the document has none yet. */
  meta: string | null;
  /** The note's custom view (`<stem>.view`, docs/views.md), as its file's
   *  text, unread; null when it has none. */
  view: string | null;
  /** The html rendition beside a markdown document, by its path; null when
   *  there is none. Read like any document's text. */
  rendition: string | null;
  /** Beside an html document, the markdown note it is the rendition of, by
   *  its path; null when the html is a document of its own. The document is
   *  that note's: what shows it shows the note, on its page. */
  note: string | null;
};

/** The text moved on since it was read: `current` is what it is at now.
 *  Nothing was written. */
export class SaveConflict extends Error {
  constructor(readonly current: Rev) {
    super("The document changed since it was read.");
    this.name = "SaveConflict";
  }
}

export type Saved = {
  /** What the text is at now; null when the save carried no text. */
  rev: Rev | null;
};

/** The parts of a document that travel with it. */
export type DocumentPart = "rendition" | "meta" | "view";

/** A part that did not follow its document through a move, a copy or a
 *  delete, and why. The document itself went through. */
export type LeftBehind = { part: DocumentPart; error: string };

export type Restored = {
  /** Whether anything came back. */
  restored: boolean;
  failed: { path: string; error: string }[];
};

export type Removed = {
  left: LeftBehind[];
  /** Puts back what was removed; null where a delete cannot be taken back. */
  undo: (() => Promise<Restored>) | null;
};

/** A watched document changed somewhere else: its text, its sidecar, its
 *  view (`view`: written, made or removed), or the other half of a pair,
 *  written, come or gone.
 *  `rendition`: the html beside a markdown note; `rendition` is the one
 *  there now, null once it went. Never said of a document that is html
 *  alone: there the html is its text.
 *  `note`: a markdown note came beside a document that was html alone. The
 *  html is that note's rendition from now on, and the document is the note,
 *  at `note`. */
export type DocumentChange =
  | { path: string; part: "text" | "meta" | "view" }
  | { path: string; part: "rendition"; rendition: string | null }
  | { path: string; part: "note"; note: string };

/** The tree's rows.
 *  `paired`: a markdown row with an html rendition folded into it.
 *  `supported: false`: a file that is not a document, listed only when every
 *  file is asked for.
 *  `board`: the folder holds a `boards.json` (src/boards.ts). */
export type TreeNode =
  | { kind: "file"; name: string; path: string; paired?: boolean; supported?: boolean }
  | { kind: "dir"; name: string; path: string; children: TreeNode[]; board?: boolean };

/** `line`: null in a document whose lines are not numbered (html, searched
 *  as the text it shows). */
export type SearchMatch = { line: number | null; column: number; preview: string };
/** `named`: the document's name holds the query. `facts`: when the
 *  document was made and last changed, and by whom; none where the backend
 *  cannot say (a folder that doesn't sync). */
export type FileMatches = { path: string; name: string; named: boolean; matches: SearchMatch[]; facts?: DocFacts | null };
/** `more`: documents that matched and are not among `files`, where the
 *  backend lists only the first of many. */
export type SearchResults = {
  files: FileMatches[];
  more: number;
  /** The Drive files the same words and filters find, and how many more
   *  matched: only where the backend's one search answers both (a browser,
   *  asked with `drive`). A Mac searches documents on the device, and the
   *  Drive is asked on its own (`Drive.search`). */
  drive?: DriveFound[];
  driveMore?: number;
};

export interface Documents {
  /** Everything a document is shown from. Rejects when there is none at `path`. */
  open(path: string): Promise<OpenedDocument>;
  /** A document's text alone. Rejects when there is none at `path`. */
  read(path: string): Promise<DocumentText>;
  /** A document's sidecar alone; null when it has none. */
  meta(path: string): Promise<string | null>;
  /** A note's view alone, as `open` gives it; null when it has none. Read
   *  again when `onChange` says its `view` changed. */
  view(path: string): Promise<string | null>;
  /** Take a note's view away: the note is shown plain from then on, on
   *  every device. The note itself is not touched. Resolves when there is
   *  none to take. A Mac puts it in the Trash; in a browser, history keeps
   *  it. */
  removeView(path: string): Promise<void>;
  /** Write a document's text, its sidecar, or both as one save. The text
   *  lands only over `over` (null: over whatever is there) and rejects with
   *  `SaveConflict` otherwise. The sidecar is last writer wins. Both land, or
   *  the save rejects: the sidecar is written before the text, and on a
   *  rejection it may hold the new text's records beside the old ones, which
   *  nothing uses until a text does. */
  save(path: string, parts: { text?: string; meta?: string }, over: Rev | null): Promise<Saved>;
  /** Whether a file or a folder is at `path`. */
  exists(path: string): Promise<boolean>;
  /** The documents under `root`; with `all`, every file. */
  tree(root: string, all?: boolean): Promise<TreeNode>;
  /** Every document of the workspace at `root`, in every section, by its
   *  workspace-relative path, each with its file id where it has one: what a
   *  link to a document is resolved against. A folder that doesn't sync
   *  lists its tree, with no ids. */
  documents(root: string): Promise<WorkspaceDocument[]>;
  /** The notes that link to the document at `path`, in every section of the
   *  workspace at `root`, by their workspace-relative paths as `documents`
   *  lists them. A link to its html rendition is a link to it; a link of its
   *  own is not one. Read where this backend keeps the notes: on a Mac its
   *  disk (`cloud_linkers`, engine/src/links/), in a browser the worker's
   *  index (`getLinks`, cloud-worker/src/webDocs.ts), which holds nothing
   *  this page has yet to send. */
  linkers(root: string, path: string): Promise<string[]>;
  /** A note saved here may link to other documents than it did, and
   *  `linkers` says so from now on: on a Mac once it is written, in a
   *  browser once it was sent. `path`: the note's. A change made anywhere
   *  else is `Cloud.onApplied`'s to say. */
  onLinksSaved(cb: (path: string) => void): Unsubscribe;
  /** An empty document, or a folder. */
  create(path: string, kind: EntryKind): Promise<void>;
  /** Move or rename; a document's parts go with it. Rejects when nothing moved. */
  move(from: string, to: string, kind: EntryKind): Promise<LeftBehind[]>;
  /** `move` took `from` to `to` within the folder open at `root`: the links
   *  that left stale are written, in the notes that link to what moved and
   *  in the notes that moved, each as a save writes it (`linksToSave`,
   *  src/docLinks.ts). A Mac writes the notes on its disk
   *  (`cloud_links_moved`, engine/src/links/moved.rs); in a browser the
   *  worker writes them, with the move and in the requests after it
   *  (`Saving.relink`, src/web/saving.ts), and this resolves at once. A
   *  note on screen is heard of through `onChange` either way, and is no
   *  change to it: its editor shows the same links (`readsAs`,
   *  src/linkMark.ts). A note somebody is editing on another device is left
   *  for that device's next save. Resolves to the notes that could not be
   *  written. */
  relink(root: string, from: string, to: string, kind: EntryKind): Promise<string[]>;
  /** Duplicate; a document's parts go with it. Rejects when nothing was copied. */
  copy(from: string, to: string, kind: EntryKind): Promise<LeftBehind[]>;
  /** Delete; a document's parts go with it. Rejects when nothing was deleted. */
  remove(path: string, kind: EntryKind): Promise<Removed>;
  /** Whether a delete here can be taken back (`Removed.undo`). Where it
   *  cannot, the app asks before it deletes. */
  readonly removeUndoes: boolean;
  /** The documents on screen, by path, all of them, each time the set
   *  changes. `onChange` speaks only of these, and of every file each one is
   *  or can come to have: a sidecar, a view or the other half of a pair that
   *  is not there yet is heard of when it comes, and one that goes when it
   *  goes. */
  watch(paths: string[]): Promise<void>;
  onChange(cb: (change: DocumentChange) => void): Unsubscribe;
  /** The documents whose name or text holds `query`, among the notes that
   *  have every one of `tags` (src/tags.ts: tokens split off the text, spelled
   *  as the tag list spells them), and the documents whose facts hold an
   *  automatic tag's. With tags and no query, every such document, with no
   *  lines. A filter of Created or Edited carries its day's span where this
   *  device is (`withSpans`), which a browser sends as its time zone.
   *  `drive`: the workspace's search asks, which lists Drive files too
   *  (`SearchResults.drive`). */
  search(root: string, query: string, caseSensitive: boolean, tags: TagFilter[], opts?: { drive?: boolean }): Promise<SearchResults>;
  /** The automatic tags of the document at `path` in the workspace at
   *  `root` (`DocFacts`, src/tags.ts): on a Mac as its engine holds the list
   *  (`cloud_facts_of`), in a browser as this page does, with what has not
   *  reached the domain yet this person's, a moment ago. Null for a folder
   *  that doesn't sync. */
  facts(root: string, path: string): Promise<DocFacts | null>;
  /** When the text read at `rev` was written, where the document is a file
   *  of this device. */
  writtenAt?(rev: Rev): number;
  /** Whether a search can be told to match case. */
  readonly searchByCase: boolean;
  /** Whether its search answers the Drive's files too (`SearchResults.drive`):
   *  a browser's. Where it does not, the Drive is asked beside it. */
  readonly searchesDrive?: boolean;
}

/* ---------- Boards ---------- */

/** A folder's `boards.json` (src/boards.ts) as read: its text, and what it
 *  was read at. */
export type BoardsText = { text: string; rev: Rev };

/** A note's tag pair, as its frontmatter spells it: `keyedLines`'s pairs
 *  (src/tags.ts). */
export type CardPair = { name: string; value: string };

/** How a folder is shown as a board. Only the apps read this file: it is
 *  never a document, and agents never see it. */
export interface Boards {
  /** The folder's `boards.json`, whatever its case; null when it has none. */
  read(dir: string): Promise<BoardsText | null>;
  /** Write `text`, made from `base` (what `read` gave; null: there was no
   *  file). When the file moved on since, the two are merged by record and
   *  the merge is written: a board's write never conflicts. Resolves to the
   *  file as written. Rejects, with a sentence, when the file went since
   *  it was read: the folder was shown as a folder somewhere else. */
  write(dir: string, text: string, base: BoardsText | null): Promise<BoardsText>;
  /** *Show as Folder*: the file goes as a document goes, and the folder's
   *  history keeps it. */
  remove(dir: string): Promise<void>;
  /** Every folder under `root` that holds a `boards.json`: what a tag's
   *  rename rewrites. */
  folders(root: string): Promise<string[]>;
  /** The tag pairs of every markdown note directly in `dir`, by file name:
   *  never one read or request per note. */
  cards(dir: string): Promise<Record<string, CardPair[]>>;
}

/* ---------- The file clipboard ---------- */

/** What Paste would paste, for every window of the app: what Cut or Copy in
 *  the tree parked, or files another app (Finder) copied since then
 *  (`elsewhere`, never a cut). */
export type FileClipboardPayload = { items: { path: string; kind: EntryKind }[]; cut: boolean; elsewhere: boolean };

export interface FileClipboard {
  /** Read afresh each time: what another app copies tells nobody. */
  get(): Promise<FileClipboardPayload | null>;
  set(items: FileClipboardPayload["items"], cut: boolean): Promise<void>;
  clear(): Promise<void>;
  onChange(cb: (clip: FileClipboardPayload | null) => void): Unsubscribe;
}

/* ---------- The cloud ----------
   What a backend answers of a workspace it shows: its status, what changed
   in it, who is editing what, a page's link, and publishing. The types, and
   what each status means, are src/cloud.ts's. What only some backends have —
   a copy of the workspace on the device, the way onto a device, the domain's
   upkeep, who may open what — is in the optional groups further down. */

export interface Cloud {
  /** Every connected workspace's status. */
  status(): Promise<CloudStatus[]>;
  onStatus(cb: (statuses: CloudStatus[]) => void): Unsubscribe;
  onApplied(cb: (e: CloudAppliedEvent) => void): Unsubscribe;
  onConflict(cb: (e: CloudConflictEvent) => void): Unsubscribe;
  onSpaceLeft(cb: (e: CloudSpaceLeftEvent) => void): Unsubscribe;
  /** Something shared is somewhere else on this device now: what is open
   *  from where it was is where it is. */
  onSpaceMoved(cb: (e: CloudSpaceMovedEvent) => void): Unsubscribe;

  /** Which document this window is editing (its path), or none: what
   *  presence reports, and the document this device claims the lease on. */
  setActivity(path: string | null): Promise<void>;
  /** *Take over* a document another device holds: claimed on the next beat,
   *  and the device it is taken from goes view-only on its next poll. The
   *  banner clears when the status says the lease moved. */
  takeOver(root: string, path: string): Promise<void>;
  /** The link to the document at `path`. Waits for one made a moment ago,
   *  which has no id until the workspace has taken it in. */
  link(path: string): Promise<CloudPageLink>;
  /** Where a link to a page (`link`'s) leads on this device: the file's
   *  path. Null for an address that is no such link, which is the web's to
   *  open. Rejects, with the reason as a sentence, for one that opens
   *  nothing here. */
  follow(url: string): Promise<string | null>;
  /** A link to a page of this workspace that isn't on this device yet (a
   *  `link` show), waited for as sync brings it: the file's path once it is
   *  here. Rejects, with the reason as a sentence, once it has been waited
   *  for long enough. */
  awaitPage(url: string): Promise<string>;

  /** Publish a document (only a document has a page); resolves to the slug.
   *  Rejects when the address asked for is another page's, where the backend
   *  knows at once (`CloudSync.onAddressTaken` is where it does not). */
  publish(path: string, opts?: { slug?: string; title?: string; desc?: string }): Promise<string>;
  unpublish(root: string, slug: string): Promise<void>;
  setRoot(root: string, slug: string | null): Promise<void>;
  /** Every public address on the domain (an owner's to read). */
  pages(root: string): Promise<{ pages: EveryPage[] }>;
  /** Take a page down, whoever published it (an owner's to do). */
  pageTakeDown(root: string, slug: string): Promise<void>;

  /** Change the workspace's tags: the tag that was `at` — or a new one, at
   *  the end, when none is called that — is now `def`, in its place. In the
   *  status once this resolves; of two changes of one tag, the later wins.
   *  Rejects with a sentence for a tag the list can't hold. Nothing here
   *  changes a note. */
  setTag(root: string, at: string, def: TagDef): Promise<void>;
  /** Take a tag out of the list. The notes that have it keep their line,
   *  which is then plain frontmatter. */
  removeTag(root: string, name: string): Promise<void>;

  /** The workspace's people and agents, as this device holds them: whom a
   *  mention can mean (`peopleOf`, src/docPeople.ts). `fresh`: somebody is about
   *  to pick one (the `@` list opened), so the domain is asked again first
   *  when what is held is a few minutes old; a person invited since is then
   *  in it. */
  directory(root: string, fresh: boolean): Promise<DirectoryPerson[]>;

  /** What this person was told, newest first, a page at a time: the newest,
   *  or the one after a page (`before`: that page's `next`). Only what they
   *  can open now is in it; how many are unread is the status's
   *  (`CloudStatus.notifications`). */
  notifications(root: string, before?: string | null): Promise<CloudNotifications>;
  /** The newest page this device last read, each row named as it has things
   *  now, at once and asking the domain nothing: what the list shows the
   *  moment it opens, while `notifications` reads the page again. Null before
   *  it has read one. A Mac keeps it on disk; a browser while the page is
   *  open, as it keeps nothing of a workspace between loads. */
  notificationsHeld(root: string): Promise<CloudNotifications | null>;
  /** Mark notifications read, by their ids, or — `null` — every one shown.
   *  Read is the person's, on every device of theirs. Resolves to how many
   *  are unread after; the status says so at once. */
  notificationsRead(root: string, ids: string[] | null): Promise<number>;
  /** There is something new. With `front`, this workspace's window has
   *  focus and the app says it (a toast); without, the device's own banner
   *  has said it, where it shows one, and choosing that banner arrives as a
   *  `Show`. */
  onNotified(cb: (e: CloudNotifiedEvent) => void): Unsubscribe;
  /** Whether this device shows banners for what is new: toasts and its own
   *  banners both, for every workspace on it. They show until turned off. */
  banners(): Promise<boolean>;
  /** Show them, or stop. While they are off nothing is kept to show later:
   *  the list has what came, and the unread count still moves. */
  setBanners(on: boolean): Promise<void>;
}

/* ---------- What a platform may not have ---------- */

/** Bringing a workspace onto this device: making one from a folder, joining
 *  one with a line, getting back into one with its Cloudflare account. */
export interface CloudSetup {
  /** 32 random bytes, hex: a fresh key for the domain, which the setup and
   *  recovery prompts have an agent put on the worker. Traded once, by
   *  `recover`, for this device's own sign-in. */
  mintToken(): Promise<string>;
  probe(endpoint: string, token: string): Promise<CloudProbe>;
  /** The marker a folder carries, or null: the wizard's "resume" outcome. */
  marker(root: string): Promise<CloudMarker | null>;
  /** The copy of `endpoint`'s workspace this device already has, if any:
   *  asked before a code or a key is traded, since the trade refuses one
   *  held here. */
  held(endpoint: string): Promise<CloudHeld | null>;
  /** Split one paste into the address and the code. No domain is touched. */
  parseInvite(text: string): Promise<CloudPastedInvite>;
  /** Trade an invite code for this device's own credential. The order is
   *  inverted from every other entrance (redeem first, probe with what it
   *  minted), because an invitee cannot ask a domain anything until they
   *  hold a token. */
  redeem(endpoint: string, code: string): Promise<CloudRedeemed>;
  /** Trade the key an agent just put on the worker for this device's own
   *  sign-in, as the superadmin: `email`'s person, who becomes it. The key
   *  works once, so a step after this that fails is retried with the token,
   *  never the key. */
  recover(endpoint: string, key: string, email: string, name: string | null): Promise<CloudRedeemed>;
  /** Bind a fresh domain to `root` and upload everything; resolves to the workspace id. */
  connect(root: string, endpoint: string, token: string, name: string): Promise<string>;
  /** Download a domain's workspace into `~/Doklin/<name>` (no folder is
   *  asked for) and start syncing it; resolves to the new folder. */
  join(endpoint: string, token: string): Promise<string>;
  /** Adopt a folder carrying the domain's marker in place; resolves to the workspace id. */
  resume(root: string, endpoint: string, token: string): Promise<string>;
  onProgress(cb: (e: CloudProgressEvent) => void): Unsubscribe;
}

/** This device's own copy of a workspace, and the sync that keeps it in
 *  step: what is held back for a word, what is paused, what is forgotten. */
export interface CloudSync {
  syncNow(root: string): Promise<void>;
  pause(root: string, paused: boolean): Promise<void>;
  /** Stop syncing here and end this device's sign-in. The folder stays. */
  disconnect(root: string): Promise<void>;
  confirmDeletes(root: string): Promise<void>;
  /** Answer the many-new-documents question: `sync` sends them (and lifts
   *  the day's wait for them); false ("Not now") leaves them here until it
   *  asks again. */
  confirmAdds(root: string, sync: boolean): Promise<void>;
  /** Send what this device's spent allowance holds back, now. Holds until
   *  the next 00:00 UTC, so it is never asked twice in a day. */
  liftWait(root: string): Promise<void>;
  onPendingDeletes(cb: (e: CloudPendingDeletesEvent) => void): Unsubscribe;
  onPendingAdds(cb: (e: CloudPendingAddsEvent) => void): Unsubscribe;
  /** A page queued here asked for an address that turned out to be taken. */
  onAddressTaken(cb: (e: CloudAddressTakenEvent) => void): Unsubscribe;
  /** Every workspace taken off this device since the app started. The event
   *  says so as it happens; this answers a window that was not listening
   *  yet. */
  removed(): Promise<CloudRemovedEvent[]>;
  onRemoved(cb: (e: CloudRemovedEvent) => void): Unsubscribe;
  /** ONE-TIME, to be deleted with the engine's `from_library`
   *  (engine/src/cloud/layout.rs): the workspace folders whose `Private` and
   *  `Restricted` became `My files` and `Shared with me` since the app
   *  started. The paths stored about them follow (`fromLibraryLayout`). */
  layoutMoved(): Promise<string[]>;
  /** What changed lately in the workspace at `root`, at most `limit` documents. */
  recent(root: string, limit?: number | null): Promise<CloudRecentFiles>;
}

/** The domain's own upkeep, which is its superadmin's. */
export interface CloudDomain {
  /** Tell the domain which Cloudflare plan the account is on; the new
   *  limits arrive in the next status. */
  setPlan(root: string, plan: CloudPlan): Promise<void>;
  /** Say whether the domain tells phones whose app is closed; what it says
   *  now arrives in the next status (`CloudStatus.push`). */
  setWorkspacePush(root: string, on: boolean): Promise<void>;
  /** Erase everything on the workspace's domain and forget it here. */
  wipe(root: string): Promise<Wiped>;
}

/** The domain's worker updating itself to the latest Doklin release, with a
 *  Cloudflare token it keeps as its own secret (cloud-worker/src/update.ts):
 *  the superadmin's. */
export interface CloudWorker {
  /** What the worker runs, whether it holds a token, the latest release,
   *  and the update under way or the last one. */
  status(root: string): Promise<WorkerAnswer>;
  /** Hand the worker what the superadmin pasted from Cloudflare: the token,
   *  or the command Cloudflare shows to test it. This device keeps neither. */
  connect(root: string, paste: string): Promise<WorkerAnswer>;
  /** Update it to the latest release, `onProgress` hearing each step, and
   *  answer its status after. Throws the sentence that stopped it; until the
   *  switch nothing changed for anybody. */
  update(root: string, onProgress: (p: WorkerProgress) => void): Promise<WorkerAnswer>;
}

/** What the domain's Cloudflare account has used, as Cloudflare's analytics
 *  count it, against its plan's allowances (cloud-worker/src/usage.ts): the
 *  superadmin's and the owners' to see. Asked only while the view is open. */
export interface CloudUsage {
  read(root: string): Promise<UsageAnswer>;
}

/** Who may open a workspace and what each may do in it: its people and
 *  their devices, and its agents. */
export interface CloudAccess {
  /** Who is on this workspace and what each of them holds: the People
   *  view's whole answer, this device's own role included. */
  people(root: string): Promise<CloudPeople>;
  /** Invite someone to a connected workspace by email (an owner's to do).
   *  The code is minted and hashed on this device; only its sha256 goes up. */
  invite(root: string, email: string, name: string | null, days: number | null): Promise<CloudInvited>;
  /** Withdraw a code nobody has traded in yet. The person's row stays. */
  withdrawInvite(root: string, inviteId: string): Promise<void>;
  /** Make someone an owner, or a member again. Every device they are signed
   *  in on carries the new role on its next request. */
  setRole(root: string, memberId: string, role: "owner" | "member"): Promise<CloudMember>;
  /** Take a person off the workspace: their row, their pending invite and
   *  every device they signed in on. Each of those deletes its copy when it
   *  hears. */
  revokePerson(root: string, memberId: string): Promise<void>;
  /** A one-time code for another device of this person's own. Whoever
   *  pastes its line joins as them, on a sign-in of its own. */
  deviceCode(root: string): Promise<CloudDeviceCode>;
  /** Sign one device out (one's own, or as an owner anybody's), leaving the
   *  person and their other devices alone. It takes effect on that device's
   *  very next request, and that device deletes its copy. */
  revokeDevice(root: string, tokenId: string): Promise<void>;

  /** The agents this person sees: their own personal agents (an owner,
   *  everyone's), and, to an owner, the workspace agents. */
  agents(root: string): Promise<CloudAgentLists>;
  /** Add an agent and mint the line its first machine logs in with: a
   *  personal agent of this person's, or (`workspace`, an owner's to do) a
   *  workspace agent. */
  agentAdd(root: string, name: string, scopes: AgentScope[], workspace: boolean): Promise<CloudAgentAdded>;
  /** A new login code for an agent: for another machine, or after the last
   *  one ran out. Whatever code it had stops working. */
  agentCode(root: string, agentId: string): Promise<CloudAgentLogin>;
  /** Rename an agent or change what it may do; it finds out on its next request. */
  agentUpdate(root: string, agentId: string, name: string | null, scopes: AgentScope[] | null): Promise<void>;
  /** Remove an agent and log every one of its machines out. */
  agentRemove(root: string, agentId: string): Promise<void>;
  /** Log one machine out, leaving the agent and its other machines alone. */
  agentRevokeMachine(root: string, agentId: string, tokenId: string): Promise<void>;
}

/** What changes of a connection: any of them. */
export type IntegrationChange = {
  /** Where its notes go: a section ("" Library) and a folder of it ("" its
   *  top), which nobody need have made yet. */
  folder?: { space: string; dir: string };
  /** Whether private things are brought in too. */
  private?: boolean;
  /** Whether what this person typed at the service is in its notes too. */
  typed?: boolean;
  /** How often one that is asked for what is new is, in minutes
   *  (`CHECK_EVERY`, src/integrations.ts). */
  every?: number;
  /** The folders at the service it is limited to; none is everything. */
  only?: Connection["only"];
  /** The time zone this person is in, by name: whose days its notes are
   *  called by. */
  zone?: string;
};

/** Integrations: another service's things as notes here. This person
 *  connects their own account; the domain brings the notes in
 *  (cloud-worker/src/integrations.ts), and they arrive as any other does.
 *  What each step is refused with is a sentence. */
export interface CloudIntegrations {
  /** This person's connections, and to an owner everybody else's, whose and
   *  where. */
  list(root: string): Promise<IntegrationsAnswer>;
  /** Connect with the API key this person made in the service, or replace
   *  the key. It goes to the domain and is never shown again. */
  key(root: string, service: IntegrationId, key: string): Promise<Connection>;
  /** Open the service's own page in the browser, for this person to sign in
   *  to it there. Their connection is made, or taken up again, once they
   *  have: `list` says when. */
  signIn(root: string, service: IntegrationId): Promise<void>;
  change(root: string, service: IntegrationId, change: IntegrationChange): Promise<Connection>;
  /** The folders this person has at a service they signed in to. */
  folders(root: string, service: IntegrationId): Promise<IntegrationFolders["folders"]>;
  /** What this person gives the service, to call the domain by. */
  webhook(root: string, service: IntegrationId): Promise<IntegrationWebhook>;
  /** Bring in the one thing that has waited the longest, of a service that
   *  is asked for what is new after asking it. Asked again for as long as
   *  `waiting` goes down. */
  catchUp(root: string, service: IntegrationId): Promise<Connection>;
  /** Disconnect this person's account, or, with `memberId`, as an owner that
   *  person's. The notes stay. */
  disconnect(root: string, service: IntegrationId, memberId: string | null): Promise<void>;
}

/** Calling your own agents: where Doklin calls one and what about, which its
 *  page under Agents sets up, and tagging one in a comment. The domain keeps
 *  the address and the key and makes the calls
 *  (cloud-worker/src/webhooks.ts). */
export interface CloudWebhooks {
  /** An agent's webhook, shown or changed: resolves to it as it is then. What
   *  a change is refused with is a sentence. */
  webhook(root: string, agent: string, ask: WebhookAsk): Promise<WebhookAnswer>;
  /** How many files were added to a folder (a section, "" Library, and a
   *  folder of it, "" the whole of it) in the last thirty days. */
  added(root: string, agent: string, folder: { space: string; dir: string }): Promise<number>;
  /** A login for an agent that starts on a new computer each time, to be kept
   *  as a secret where it runs: told once. */
  login(root: string, agent: string): Promise<string>;
  /** You tagged an agent of yours in a comment of the note at `path`, in a
   *  thread, written at `comment`; or want a tag that was not delivered tried
   *  again. The agent is called once the domain has the comment. Resolves to
   *  the note's tags. */
  tag(path: string, agent: string, thread: string, comment: number): Promise<CloudAgentTag[]>;
  /** Your tags on the note at `path`, asked of the domain; what this device
   *  knows of them when it can't be asked. */
  tags(path: string): Promise<CloudAgentTag[]>;
  onTags(cb: (e: CloudAgentTagsEvent) => void): Unsubscribe;
}

/** Sharing: a folder or a document of your own with the people you pick,
 *  who has it, deleting it for everyone and bringing it back; and private
 *  libraries, whose people are added, taken off, and whose deleting and
 *  restoring go the same way. Who there is to share with is
 *  `CloudAccess.people`, so what offers these asks for both groups. */
export interface CloudShares {
  /** Share the folder or the document at `path` with `members` (member
   *  ids). It stays where it is; the people it is shared with find it under
   *  Shared with me. Something shared already gets those people as well.
   *  Resolves to it as the status lists it. */
  share(root: string, path: string, members: string[]): Promise<CloudSpace>;
  /** Share it with one more person (`add`), or stop — with yourself, which
   *  is leaving it. Whoever opens it through the folder it sits in cannot
   *  be taken off: the refusal says so. */
  shareMember(root: string, id: string, memberId: string, add: boolean): Promise<void>;
  /** Delete something shared for everyone it is shared with: for whoever
   *  can open the folder it sits in. It is kept thirty days. */
  shareDelete(root: string, id: string): Promise<void>;
  /** Bring a deleted share back as it was: its files, its people, its
   *  history. */
  shareRestore(root: string, id: string): Promise<void>;
  /** Make a private library called `name`: a section of its own beside
   *  Library, for this person and `members` (member ids) and nobody else.
   *  A name the workspace cannot give it is refused in a sentence. Resolves
   *  to it as the status lists it. */
  libraryNew(root: string, name: string, members: string[]): Promise<CloudSpace>;
  /** Rename a private library, for everyone in it. */
  libraryRename(root: string, id: string, name: string): Promise<void>;
  /** The private libraries left with nobody — the last person of each was
   *  removed from the workspace — oldest first. The superadmin's to see
   *  (`libraries.recover`); refused in a sentence to anyone else. */
  librariesUnowned(root: string): Promise<CloudUnowned[]>;
  /** Take one over: this person, the superadmin, becomes the one person in
   *  it, and it is back with its history and what was shared from inside
   *  it. */
  libraryAdopt(root: string, id: string): Promise<void>;
}

/** A sign-in the page itself holds, where there is no copy of the workspace
 *  on the device to disconnect: a browser's. */
export interface Session {
  /** End it. Text not yet sent goes first where it can; the page then
   *  starts again, signed out. */
  signOut(): Promise<void>;
}

/** A document's history: every version of it, who made each, and putting
 *  one back (src/versions.ts has the types). On a Mac the domain's versions
 *  and the ones the store beside the folder holds, as one list; in a
 *  browser the domain's. */
export interface History {
  /** Whether a document like the one at `path` has a history here: a
   *  browser's is of notes, which the domain keeps. */
  keeps(path: string): boolean;
  /** Every version, newest first, with what was typed here last among
   *  them. Waits for the domain, so long. */
  list(path: string): Promise<FileHistory>;
  /** The ones this device holds, at once: what there is to show while
   *  `list` waits. Absent: it holds none. */
  here?(path: string): Promise<FileHistory>;
  /** One version's text. */
  read(root: string, version: VersionAt): Promise<string>;
  /** Call a version something, or nothing (null). One with a name is kept
   *  for good. `current`: it is the document as it is now. */
  name(root: string, version: VersionAt, current: boolean, name: string | null): Promise<void>;
  /** Put an earlier version back at `path`, with its comments and its view
   *  as they were then. It is a new version: the one it replaces stays in
   *  the history, and is what this resolves to (null: there was none),
   *  whose own restore is the Undo. */
  restore(root: string, path: string, version: VersionAt): Promise<VersionAt | null>;
}

/** The version store beside each folder of this device (src/versions.ts has
 *  the types and what they mean): the folder as it was, what was deleted
 *  from it, and how far back it keeps. */
export interface Versions {
  /** Every version store's status. */
  status(): Promise<VersionsStatus[]>;
  onStatus(cb: (statuses: VersionsStatus[]) => void): Unsubscribe;
  /** History put files back: `paths` are the ones it wrote. */
  onApplied(cb: (e: VersionsAppliedEvent) => void): Unsubscribe;
  onProgress(cb: (e: VersionsProgressEvent) => void): Unsubscribe;
  /** A folder's retained snapshots, newest first. */
  snapshots(root: string): Promise<SnapshotMeta[]>;
  /** The kill switch. Nothing already captured is touched. */
  setEnabled(enabled: boolean): Promise<void>;
  /** What restoring one snapshot would do to the folder as it is now: the
   *  three lists the workspace timeline shows before anything happens. */
  snapshotDiff(root: string, ts: number): Promise<SnapshotDiff>;
  /** Every file this folder's history holds and the folder itself does not,
   *  most recently seen first. */
  deleted(root: string): Promise<DeletedFile[]>;
  /** Put a whole moment back, or with `paths` the part of it the user
   *  ticked. Like the file restore it captures the state it leaves first, so
   *  the whole thing is undone by restoring `preRestoreTs` with the same
   *  paths. */
  restoreSnapshot(root: string, ts: number, paths?: string[] | null): Promise<RestoreReport>;
  /** How far back this folder keeps, null for forever. Written into the
   *  store's own index, so two folders can answer differently. */
  setHorizon(root: string, days: number | null): Promise<void>;
  /** How far back the *bucket* keeps: one CAS on the cloud index, so every
   *  device agrees. Rejects when the folder isn't connected. */
  setCloudHorizon(root: string, days: number | null): Promise<void>;
  /** Every version store on this device, newest first. */
  stores(): Promise<StoreInfo[]>;
  /** Delete one store outright. Refused while its folder is open. */
  forget(key: string): Promise<void>;
  /** One archive of the folder and its whole history, written into `dest`. */
  export(root: string, dest: string): Promise<ExportReport>;
}

/** The Drive (docs/drive.md, src/drive.ts): the store for files that
 *  are not documents, for the workspace at `root`. `space` is the section
 *  whose Drive is meant: "" Library, else a private library's, a My files'
 *  or a Drive share's id. A refusal the app asks its person about throws
 *  `DriveRefused` (told by its `code`); any other failure an `Error` whose
 *  message is a sentence. Optional: a backend with no domain to reach has
 *  none. */
export interface Drive {
  /** Whether there is a Drive to show, and its limits. */
  state(root: string): Promise<DriveState>;
  places(root: string): Promise<DrivePlaces>;
  /** Every live folder of a section. */
  folders(root: string, space: string): Promise<DriveFolder[]>;
  /** What is directly in `folder` ("" the top): a page of its files, the
   *  page after `after`. */
  list(root: string, space: string, folder: string, after?: string | number): Promise<DriveListing>;
  deleted(root: string, space: string, after?: string | number): Promise<DriveDeletedPage>;
  file(root: string, space: string, id: string): Promise<DriveFileInfo>;
  versions(root: string, space: string, id: string, after?: string | number): Promise<DriveVersionsPage>;
  folderNew(root: string, space: string, parent: string, name: string): Promise<DriveFolder>;
  /** Rename a folder, or move it inside its section. */
  folderChange(root: string, space: string, id: string, change: { name?: string; parent?: string }): Promise<DriveFolder>;
  folderDelete(root: string, space: string, id: string): Promise<DriveCounts>;
  folderRestore(root: string, space: string, id: string): Promise<DriveFolderAnswer>;
  /** Move a folder to another section (`to.space` "" Library). */
  folderMove(root: string, space: string, id: string, to: { space: string; folder: string }): Promise<DriveFolder>;
  /** Rename a file, move it inside its section, or write its description
   *  ("" clears it; no edit: the file's version stays). A rename answers
   *  the first round of its links' words too (`links`). */
  fileChange(
    root: string,
    space: string,
    id: string,
    change: { name?: string; folder?: string; description?: string },
  ): Promise<DriveFileAnswer>;
  /** Set a file's tags, or remove them (`value` null), in one change, held
   *  to the workspace's list as a note's are. Answers the file as it is
   *  now, and whom the change told (`told`, member ids). No edit either. */
  tags(root: string, space: string, id: string, set: DriveTagSet[]): Promise<DriveTagged>;
  /** Search the Drive: a page of the files found, each with where it is.
   *  A Mac that cannot reach the domain throws "Drive files can't be
   *  searched offline." */
  search(root: string, ask: DriveSearch): Promise<DriveSearchAnswer>;
  /** A tag of the list was renamed (`from` → `to`), or with `value` one of
   *  its values (`[old, new]`, `to` then the tag's name as it is): the
   *  Drive files' rows follow, in every section. A tag's rename calls it
   *  between rewriting the notes and changing the list. */
  renameTag(root: string, from: string, to: string, value?: [string, string]): Promise<void>;
  /** The next round of a rename's links: the named links that showed
   *  `from` say `to`. `after` is the round before's `next`. */
  linksWords(root: string, space: string, file: string, from: string, to: string, after?: string): Promise<LinksAnswer>;
  /** *Copy link*: the link to a file, as it is copied and pasted into a
   *  note; `version` pins it to that version (*Links*). */
  copyLink(root: string, space: string, id: string, version?: number): Promise<string>;
  fileDelete(root: string, space: string, id: string): Promise<DriveFile>;
  fileRestore(root: string, space: string, id: string): Promise<DriveFileAnswer>;
  fileMove(root: string, space: string, id: string, to: { space: string; folder: string }): Promise<DriveFile>;
  /** *Make current*: `version`'s bytes as the newest version, while the
   *  current one is `ifRev`. */
  makeCurrent(root: string, space: string, id: string, version: number, ifRev: number): Promise<DriveFile>;
  /** The person opened that version of the file. */
  seen(root: string, space: string, file: string, version: number): Promise<void>;
  /** A file's comment threads, oldest first, each one's comments oldest
   *  first (*Comments*). */
  comments(root: string, space: string, file: string): Promise<DriveThread[]>;
  /** Write a comment on a file: a new thread, or a reply to `thread`.
   *  `people` is whom the `@` list picked, by the name written for each. */
  comment(
    root: string,
    space: string,
    file: string,
    body: string,
    opts?: { thread?: string; people?: DrivePerson[] },
  ): Promise<DriveCommented>;
  /** Mark a thread resolved, or open it again; answers it as it is now. */
  resolveThread(root: string, space: string, thread: string, resolved: boolean): Promise<DriveThread>;
  /** Remove a thread and every comment of it. */
  removeThread(root: string, space: string, thread: string): Promise<void>;

  /** What the Drive holds, by state, by section and by who uploaded: the
   *  superadmin's (`workspace.manage`), for the Cloud window's Drive storage. */
  storage(root: string): Promise<DriveStorage>;
  /** Set the Drive's limits, either or both, in bytes: the superadmin's.
   *  Answers the limits as they are now; outside their bounds it throws
   *  the worker's sentence and nothing is set. */
  setLimits(root: string, limits: { maxFileBytes?: number; capBytes?: number }): Promise<DriveLimits>;

  /** Share a Drive folder or file of the section `parent` with `members`:
   *  it becomes a Drive share, shown where it sat (`DriveListing.shares`). */
  share(root: string, parent: string, item: { folder: string } | { file: string }, members: string[]): Promise<void>;
  shareMember(root: string, id: string, memberId: string, add: boolean): Promise<void>;
  shareRename(root: string, id: string, name: string): Promise<void>;
  /** Put a Drive share in a folder of a section, its own or another it may
   *  sit in (a My files, a private library, a shared Drive folder): the
   *  people of the section it sits in move it. */
  sharePlace(root: string, id: string, to: { space: string; folder: string }): Promise<void>;
  shareDelete(root: string, id: string): Promise<void>;
  shareRestore(root: string, id: string): Promise<void>;

  /** The uploads on this device, and as they change. */
  uploads(root: string): Promise<DriveUploadJob[]>;
  onUploads(cb: (root: string, uploads: DriveUploadJob[]) => void): Unsubscribe;
  /** An upload landed. */
  onUploaded(cb: (e: DriveUploaded) => void): Unsubscribe;
  /** Add an upload to this device's list; it goes when its turn comes.
   *  `reserve` (a file put into a note, aimed by name): the upload is
   *  started with the domain before the answer, which then says the id the
   *  new file will have (`reserved`); a refusal of the start (a limit) is
   *  thrown as `DriveRefused`. */
  upload(root: string, source: DriveSource, aim: DriveAim, reserve?: boolean): Promise<DriveUploadJob>;
  pause(root: string, id: string, paused: boolean): Promise<void>;
  cancel(root: string, id: string): Promise<void>;
  /** Answer the question an upload stopped at, and send it on. */
  answer(root: string, id: string, answer: DriveAnswer): Promise<void>;
  /** The picture of the file an upload is sending, for the question that
   *  shows "yours" beside theirs; null when it is no picture this device
   *  shows. */
  uploadPicture(root: string, id: string): Promise<string | null>;
  /** Ask for files to upload; null when the question was dismissed. */
  pickFiles(): Promise<DriveSource[] | null>;
  /** Files dragged over the window from another app. */
  onDrag(cb: (drag: DriveDrag) => void): Unsubscribe;
  /** A file the page was handed and this device has no place for yet (one
   *  pasted into a note, a screenshot among them), as something `upload`
   *  can read: a browser's is the `File` itself, a Mac keeps a copy of it
   *  for the upload (*Files in notes*). */
  held(root: string, file: File): Promise<DriveSource>;

  /** A version, ready to show in an `<img>` or a `<video>`: downloaded
   *  first where this device keeps a copy (`onLoading`). */
  show(root: string, at: DriveAt): Promise<DriveShown>;
  /** A version of an HTML file, as the address its page is framed from
   *  (`view` `html`): served as a page, under the sandbox its frame has
   *  too (src/drivePage.ts). Downloaded first where this device keeps a
   *  copy, as `show` is. */
  page(root: string, at: DriveAt): Promise<string>;
  /** Bytes `start` to `end` (exclusive) of a version: what the PDF reader
   *  reads it by. */
  read(root: string, at: DriveAt, start: number, end: number): Promise<Uint8Array>;
  /** A version's larger thumbnail, ready for an `<img>`; null when it has none. */
  preview(root: string, space: string, id: string, version: number): Promise<string | null>;
  /** A version arriving on this device. */
  onLoading(cb: (e: DriveLoading) => void): Unsubscribe;
  /** *Download*: a copy of the version where this device keeps downloads,
   *  asked where on a Mac. False when the question was dismissed. */
  download(root: string, at: DriveAt): Promise<boolean>;
  /** *Open*: the version in the app this device opens its type with.
   *  Absent where there is none to hand it to: a browser. */
  readonly openInApp?: (root: string, at: DriveAt) => Promise<void>;
}

/** What erasing a domain did: how many objects went, and how many Drive
 *  files a bucket lock held in the bucket, which is not empty while any
 *  are (`Wiped`, engine/src/cloud/flows.rs: change both). */
export type Wiped = { purged: number; driveKept: number };

/** What a window opens with. */
export type WindowInit = {
  isMain: boolean;
  folder: string | null;
  file: string | null;
  tabs: StoredTab[];
  activeId: string | null;
  restored: boolean;
};

/** Something an open from outside the app asked this window to show
 *  (`Show` in src-tauri/src/external_open.rs — change both): a file, a
 *  folder, or — `path` being the workspace's — its Notifications list, one
 *  notification, opened as its row in the list opens it (a banner chosen),
 *  or a link to a page that isn't on this device yet, opened once it is
 *  here (`Cloud.awaitPage`). */
export type Show =
  | { path: string; kind: "file" | "folder" | "notifications" }
  | { path: string; kind: "notification"; item: CloudNotification }
  | { path: string; kind: "link"; url: string };

/** Opens from outside the app that land in this window: a link followed, a
 *  document handed over by whatever opens those here, a banner chosen. */
export interface Shows {
  /** What has been asked for since this was last asked. Rejects, with the
   *  reason as a sentence, when what was asked for cannot be shown. */
  take(): Promise<Show[]>;
  /** There is something to take. */
  onArrive(cb: () => void): Unsubscribe;
}

/** The device's own banners, where it has to be asked before it shows one:
 *  a browser. Absent where the device asks by itself, the first time one
 *  would show. */
export interface BannerAsk {
  /** Whether there is still something to ask: the device has neither
   *  allowed them nor refused. */
  open(): boolean;
  /** Ask it, on a click. Resolves to whether it allowed them. */
  ask(): Promise<boolean>;
}

/** A browser's own Back and Forward. Each step a tab takes by a link
 *  followed in it is an entry in the browser's history, so the browser's
 *  Back — its button, a swipe, a key — takes the tab in front back a step. */
export interface BrowserHistory {
  /** The tab in front took a step: the browser gets an entry for it. */
  took(): void;
  /** Go back (-1) or forward (1) through the browser, when it has an entry
   *  of the app's that way: the step then comes back through `onStep`.
   *  False when it has none, and the app takes the step itself. */
  go(by: -1 | 1): boolean;
  /** The browser moved an entry of the app's back (-1) or forward (1). */
  onStep(cb: (by: -1 | 1) => void): Unsubscribe;
}

/** A page that can go at any moment, with no window of the app's own to
 *  ask first (`Windows` has that): a browser's tab. */
export interface Leaving {
  /** The page is going out of use — left for another, hidden, closing.
   *  `flush` is called at once and must hand the backend what the app still
   *  holds before it first waits for anything: there may be no later. */
  onLeave(flush: () => Promise<unknown>): Unsubscribe;
}

/** What a window says it is showing, so another open of the same thing
 *  finds it and a quit can bring it back. */
export type WindowContent = { folder: string | null; tabs: StoredTab[]; activeId: string | null };

/** A request to close the window; `preventDefault` keeps it open. */
export type CloseRequest = { preventDefault(): void };

/** The app's own windows: more than one of them, each restored at launch,
 *  each asked before it goes. */
export interface Windows {
  /** Who this window is and what it opens with. Answers once. */
  init(): Promise<WindowInit>;
  /** The folder a launch from outside asked the main window for. Answers once. */
  pendingFolder(): Promise<string | null>;
  report(content: WindowContent): void;
  /** Show a file or a folder in a window of its own: the one already
   *  showing it, or a new one. */
  openInNew(target: { folder: string } | { file: string }): Promise<void>;
  /** Bring the app's next window (or the one before) to the front. */
  focusNext(backward: boolean): void;
  /** The window's own chrome (menus, dialogs, tooltips): pinned light or
   *  dark, or null to follow the system. */
  setTheme(theme: "light" | "dark" | null): void;
  onCloseRequested(cb: (request: CloseRequest) => void | Promise<void>): Unsubscribe;
  /** Ask the window to close, as its close button would. */
  close(): void;
  /** Close it now, asking nothing. */
  destroy(): void;
  /** The app is quitting: it waits, briefly, for `flush` to settle in every window. */
  onQuit(flush: () => Promise<unknown>): Unsubscribe;
  /** The Edit menu's *Add Tag…* was chosen with this window in front. */
  onAddTag(cb: () => void): Unsubscribe;
  /** The File menu's *New Private Library…* was. */
  onNewLibrary(cb: () => void): Unsubscribe;
  /** The File menu's *Version History* was, by the menu or its ⌥⇧⌘H. */
  onVersionHistory(cb: () => void): Unsubscribe;
  /** The Edit menu's *Copy as Markdown* was, by the menu or its ⇧⌘C. `cb`
   *  is run as the choice is heard, which is what lets it copy. */
  onCopyAsMarkdown(cb: () => void): Unsubscribe;
  /** Move the window with the pointer that is down on it. */
  startDragging(): void;
  toggleMaximize(): void;
}

/** Notes that have no file yet: each is a buffer of the app's own, read and
 *  saved as a document at its path. */
export interface UntitledNotes {
  /** Where the buffers live. */
  dir(): Promise<string>;
  /** Delete a note's buffer and what was kept beside it. */
  discard(path: string): Promise<void>;
  /** The buffers no window has open; `open` are the ones this window does. */
  orphans(open: string[]): Promise<string[]>;
}

/** What bringing a folder in did: the documents that came, and the names of
 *  the files left out for being no document. */
export type BroughtIn = { documents: number; leftOut: string[] };

/** Files dragged over the window from another app (Finder): where the
 *  pointer is, in the page's own pixels, and on the drop what was dropped. */
export type FileDrag =
  | { type: "over"; x: number; y: number }
  | { type: "drop"; x: number; y: number; items: FileClipboardPayload["items"] }
  | { type: "leave" };

/** This computer's own files and folders, outside any workspace. */
export interface LocalFiles {
  /** Ask for a folder; null when the question was dismissed. */
  pickFolder(): Promise<string | null>;
  /** Ask for a document. */
  pickDocument(): Promise<string | null>;
  /** Ask where to save a note, offering `defaultPath`. */
  pickSaveAs(defaultPath: string): Promise<string | null>;
  /** Show a file or a folder where it lives. */
  reveal(path: string): Promise<void>;
  /** Copy the folder `from` in at `to` (a free name), holding only its
   *  documents and their comments; a folder with none is not made. */
  bringFolder(from: string, to: string): Promise<BroughtIn>;
  onFileDrag(cb: (drag: FileDrag) => void): Unsubscribe;
}

/** How far an update has got: the download in [0, 1], then installed and
 *  about to restart. */
export type UpdateProgress = { phase: "downloading"; fraction: number } | { phase: "installing" };

/** A newer release, found by `Updater.check`. */
export type AvailableUpdate = {
  version: string;
  notes: string;
  /** Download, verify and install it, then restart into it. */
  install(onProgress: (p: UpdateProgress) => void): Promise<void>;
};

export interface Updater {
  /** The running app's version. */
  version(): Promise<string>;
  /** The newer release, if there is one. */
  check(): Promise<AvailableUpdate | null>;
}

/* ---------- The whole of it ---------- */

export interface Backend {
  readonly documents: Documents;
  readonly boards: Boards;
  readonly cloud: Cloud;
  readonly fileClipboard: FileClipboard;
  /** Hand a web or mail address to whatever opens those here. */
  openExternal(url: string): Promise<void>;
  /** The name comments written here are signed with where no workspace
   *  names the person (`signsAs`, src/cloud.ts): a Mac's own name. */
  authorName(): Promise<string>;
  /** What the window, or the browser's tab, is called. */
  setTitle(title: string): void;
  /** What this device is in a sentence, after "this": "Mac", "browser". */
  readonly device: string;

  /** Paste what the device's clipboard holds where the page's selection is:
   *  the paste the device's own Paste makes (⌘V), for a Paste chosen from
   *  one of the app's menus. Absent where a page cannot ask for one: there
   *  the menu reads the clipboard through the page, which the browser may
   *  ask the person about, or refuse. */
  readonly paste?: () => Promise<void>;

  /** The one workspace this backend is for, by its root, where there is only
   *  one: the app opens it at start and offers no other. */
  readonly home?: string;
  /** A page of the platform's own that arbitrary html is shown in, where the
   *  app's page may not be handed markup that runs script: framed, it asks
   *  for the markup (`{ doklin: "frame-ready" }`) and is posted it
   *  (`{ doklin: "frame-html", html }`). Absent: the frame is given the
   *  markup itself. */
  readonly htmlFrame?: string;
  /** The sealed page a custom view's island is drawn in
   *  (public/island.html; docs/views.md, *Islands*): an address of the
   *  app's own, framed with its block's data posted in. Absent: islands
   *  are not drawn, and each says so. */
  readonly islandPage?: string;

  readonly setup?: CloudSetup;
  readonly sync?: CloudSync;
  readonly domain?: CloudDomain;
  readonly worker?: CloudWorker;
  readonly usage?: CloudUsage;
  readonly access?: CloudAccess;
  readonly integrations?: CloudIntegrations;
  readonly webhooks?: CloudWebhooks;
  readonly shares?: CloudShares;
  readonly session?: Session;
  readonly history?: History;
  readonly versions?: Versions;
  readonly shows?: Shows;
  readonly bannerAsk?: BannerAsk;
  readonly leaving?: Leaving;
  readonly browserHistory?: BrowserHistory;
  readonly windows?: Windows;
  readonly untitled?: UntitledNotes;
  readonly localFiles?: LocalFiles;
  readonly updater?: Updater;
  readonly drive?: Drive;
}

/** The backend the app runs on. Set once, by the entry, before anything renders. */
export let backend: Backend;

export function installBackend(b: Backend): void {
  backend = b;
}
