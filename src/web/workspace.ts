// The browser version's picture of the workspace: what the worker last said,
// held in memory, and what the UI is told of it.
//
// A browser keeps no copy of the workspace. It holds the file list of every
// section its person can open — Library, their My files, and everything
// shared by them or with them — read by number as a Mac's engine reads it
// (engine/src/cloud/list.rs; the worker's side, cloud-worker/src/syncFiles.ts:
// change all three), and reads a document's stored copy when
// the document is opened. From those and the poll it tells the UI what the
// engine tells it on a Mac: one `CloudStatus` (src/cloud.ts), the tree, and
// what changed somewhere else. What is here is what the worker holds; what
// this page has yet to send is saving.ts's.
//
// The poll carries this browser's beat, as a Mac's does: that it is here,
// and which document it is editing — which is its claim on that document.
// One tab of a browser asks and beats for all of them (tabs.ts).
//
// Paths. The UI names a document by an absolute path, as on a disk. Here
// that is the workspace's name as a root, then the path the Mac app would
// give the same file under its folder (`Engine::reconcile_spaces`,
// engine/src/cloud/engine.rs — change both): Library's files are under
// `Library`, this person's own under `My files`, a private library's under
// a folder of its own name at the top, and something shared is where it
// sits — in the folder of the section it is in that that section's
// list names (`mounts`), when this person can open that section, and
// under `Shared with me` when they cannot. A shared folder's files are under
// that folder; a shared document's are in the folder it sits in, under the
// name it wears there. A path in none of those is in no section. What is
// sent to the worker is the section's id and the path inside the section.

import { DRIVE_FILE_ID_RE, LIBRARY_FOLDER, MY_FILES_FOLDER, RESERVED_TOPS, SHARED_FOLDER, syncs, validPath } from "../../cloud-worker/src/layout";
import type { ManifestFile, Mount, PublicEntry } from "../../cloud-worker/src/manifest";
import { shownPath, splitName, storedPath, type At } from "../../cloud-worker/src/mount";
import { integrationText, notificationText, webhookText } from "../../cloud-worker/src/notificationWords";
import type {
  FilesAnswer,
  Limits,
  MetaAnswer,
  Notification as NotificationRow,
  NotificationsAnswer,
  PollAnswer,
  Space,
  Unowned,
  Unread,
  WireRow,
} from "../../cloud-worker/src/wire";
import type { DocumentChange, TreeNode } from "../backend";
import { factsOf, type DocFacts, type TagDef } from "../tags";
import { isBoardsFile } from "../boards";
import type {
  CloudAppliedEvent,
  CloudConflictEvent,
  CloudNotification,
  CloudNotifications,
  CloudNotifiedEvent,
  CloudSpace,
  CloudSpaceLeftEvent,
  CloudSpaceMovedEvent,
  CloudStatus,
  CloudUsage,
  DirectoryPerson,
  LeaseHolder,
  PresenceDevice,
  PublicPage,
} from "../cloud";
import { isShare } from "../cloud";
import { documentsOf, type WorkspaceDocument } from "../docLinks";
import { changeOf } from "../docFiles";
import { HTML_EXT_RE, MD_EXT_RE, htmlSiblingOf, isDocumentPart, mdSiblingOf } from "../metaFile";
import { Refused, Unreachable, ask, askJson, deviceId, deviceName, nextDay, send, usedToday } from "./http";
import { tabs, type Tabs } from "./tabs";

/** How often the worker is asked whether anything moved, by attention: the
 *  engine's numbers (`poll_gap`, engine/src/cloud/engine.rs — change both).
 *  Every poll is a request against the account's day. */
const POLL_ACTIVE_MS = 15_000;
/** The tab is in the background, or nothing was done in it for `IDLE_AFTER_MS`. */
const POLL_BACKGROUND_MS = 60_000;
/** Nothing was done in it for `AWAY_AFTER_MS`. */
const POLL_AWAY_MS = 5 * 60_000;
const IDLE_AFTER_MS = 5 * 60_000;
const AWAY_AFTER_MS = 30 * 60_000;

/** How often a poll carries the beat, and how long a beat says it holds: two
 *  and a half of the gaps to the next one, within the worker's bounds
 *  (`PRESENCE_BEAT`, `beat_ttl`, engine.rs — change both). */
const BEAT_MS = 45_000;
const BEAT_TTL_MIN_MS = 90_000;
const BEAT_TTL_MAX_MS = 15 * 60_000;
/** A document is being edited for this long after it was last opened or
 *  written here (`ACTIVITY_FRESH`, engine.rs): after it, the beat names none
 *  and the claim on it lapses. */
const ACTIVITY_FRESH_MS = 5 * 60_000;

/** How old what is known of the people may be before somebody about to pick
 *  one has the domain asked again (`DIRECTORY_MIN_GAP`,
 *  engine/src/cloud/engine.rs — change both). */
const DIRECTORY_MIN_GAP_MS = 5 * 60_000;

/** How many stored copies are kept in memory. The browser's own cache keeps
 *  the rest: a copy never changes under its address. */
const TEXTS_KEPT = 64;

/** Where this browser keeps when the newest notification it has shown was
 *  written, for one workspace (`Shown`, engine/src/cloud/engine.rs): shared
 *  by its tabs, so the one that takes over asking shows nothing twice. */
const shownKey = (wsId: string): string => `doklin:web:notified:${wsId}`;
/** Set while this browser shows no banners. The browser's, as a Mac's is the
 *  Mac's: one for every workspace opened in it. */
const QUIET_KEY = "doklin:web:quiet";

type Entry = { fid: string; file: ManifestFile };

/** A section's file list as this page holds it: its files by id — one gone
 *  is one no longer held — its pages, where its shares sit, and the
 *  workspace's tags, Library's alone. */
type List = {
  name: string | null;
  files: Record<string, ManifestFile>;
  public: Record<string, PublicEntry>;
  mounts: Record<string, Mount>;
  tags: TagDef[] | null;
};

const emptyList = (): List => ({ name: null, files: {}, public: {}, mounts: {}, tags: null });

/** A live row as a list holds it. */
const fileOf = (row: WireRow): ManifestFile => ({
  path: row.path,
  rev: row.rev,
  hash: row.hash ?? "",
  size: row.size ?? 0,
  ...(row.mtime === undefined ? {} : { mtime: row.mtime }),
  by: row.by,
  ...(row.made === undefined || row.madeBy === undefined ? {} : { made: row.made, madeBy: row.madeBy }),
});

/** One section as this browser holds it. */
type Section = {
  /** The space's id; "" is Library. */
  id: string;
  space: Space | null;
  /** Where its files are in the tree (`At`, cloud-worker/src/mount.ts): the
   *  folder they are under and, for a shared document, the name it wears
   *  there. Said by `settle`; `placed` is false until it has. */
  at: At;
  placed: boolean;
  /** The number its list was read at. */
  seq: number;
  list: List;
  /** Its files by the path the section stores them under. */
  files: Map<string, Entry>;
};

/** A file as a section stores it. `space` is the section's id, "" the
 *  shared workspace. */
export type StoredFile = { space: string; fid: string; file: ManifestFile };

/** A section's list as it was read — `fresh` null when nothing changed
 *  since the one held — or that the section is gone. */
type ReadSection =
  | { id: string; space: Space | null; seq: number; held: Section | undefined; fresh: List | null }
  | { id: string; gone: true };

/** A name as a folder can carry it (`sanitize_folder_name`, engine/src/cloud/config.rs). */
const folderName = (name: string): string =>
  name
    .replace(/[/:\\\0]/g, "-")
    .trim()
    .replace(/^\.+|\.+$/g, "") || "Workspace";

const join = (dir: string, rel: string): string => (dir === "" ? rel : rel === "" ? dir : `${dir}/${rel}`);
const nameIn = (path: string): string => path.slice(path.lastIndexOf("/") + 1);
const dirIn = (path: string): string => (path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : "");
const byName = <T extends { name: string }>(a: T, b: T): number => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0);

function indexOf(list: List): Map<string, Entry> {
  const files = new Map<string, Entry>();
  for (const [fid, file] of Object.entries(list.files)) {
    if (typeof file?.path !== "string" || !syncs(file.path)) continue;
    files.set(file.path, { fid, file });
  }
  return files;
}

/** A new share's id (`share_id`, engine/src/cloud/engine.rs; `SHARE_ID_RE`,
 *  cloud-worker/src/layout.ts): the device mints it, so asking twice for one
 *  share makes one. */
export const shareId = (): string =>
  `s-${[...crypto.getRandomValues(new Uint8Array(4))].map((b) => b.toString(16).padStart(2, "0")).join("")}`;

type Listeners<T> = Set<(value: T) => void>;
const hear = <T>(set: Listeners<T>, cb: (value: T) => void) => {
  set.add(cb);
  return () => void set.delete(cb);
};
const tell = <T>(set: Listeners<T>, value: T) => {
  for (const cb of set) cb(value);
};

export class Workspace {
  /** The workspace's root, as the UI names it. */
  readonly root: string;
  readonly wsId: string;
  readonly name: string;
  private readonly people = new Map<string, string>();
  private readonly sections = new Map<string, Section>();
  /** The name each share's item wears where it sits, kept while it sits
   *  there and is called the same: a name never changes under an open
   *  document for anything another share does. */
  private readonly worn = new Map<string, { home: string; name: string; shown: string }>();
  /** Shares made on this page that no poll has listed yet: an answer asked
   *  for before one was made says nothing of it, which would otherwise read
   *  as it no longer being shared with this person. */
  private readonly entering = new Map<string, Space>();
  /** Deleted shares this person can still restore, as the last poll listed them. */
  private deleted: Space[] = [];
  private poll: PollAnswer | null = null;
  /** What is unread of this person's notifications, as the domain last
   *  said: a poll, a page read here, a mark made here. */
  private unread: Unread = { unread: 0, latest: 0 };
  /** The newest page of the list this page last read, as the domain gave
   *  it: what the list shows the moment it opens (`heldNotifications`). Kept
   *  while the page is open, as nothing of a workspace is kept between
   *  loads. */
  private heldPage: NotificationsAnswer | null = null;
  private limits: Limits;
  private phase: CloudStatus["phase"] = "idle";
  private error: string | null = null;
  private lastSyncMs: number | null = null;
  private said = "";

  /** How often what is held of the sections' files has changed: what the
   *  worker answered about them stands until it does (`turn`). */
  private turns = 0;

  private watched: string[] = [];
  private readonly texts = new Map<string, Promise<string>>();
  /** Folders made on this page that hold nothing yet, workspace-relative. A
   *  folder is its documents everywhere else: one with none is only here. */
  private readonly made = new Set<string>();
  /** What this page has yet to send (saving.ts): whether anything waits,
   *  and why something could not be sent. */
  private outbox: () => { waiting: boolean; error: string | null } = () => ({ waiting: false, error: null });
  /** Told each time an answer of the domain's has been taken in. */
  private taken: () => void = () => {};

  private readonly statusHeard: Listeners<CloudStatus[]> = new Set();
  private readonly changeHeard: Listeners<DocumentChange> = new Set();
  private readonly appliedHeard: Listeners<CloudAppliedEvent> = new Set();
  private readonly conflictHeard: Listeners<CloudConflictEvent> = new Set();
  private readonly spaceLeftHeard: Listeners<CloudSpaceLeftEvent> = new Set();
  private readonly spaceMovedHeard: Listeners<CloudSpaceMovedEvent> = new Set();
  private readonly notifiedHeard: Listeners<CloudNotifiedEvent> = new Set();

  /** When the domain was last asked who is here, answered or not. */
  private peopleAt = Date.now();
  /** Who did something this person was told of, whom the domain asked then
   *  did not name: asked about once (`learnActors`). */
  private readonly unnamed = new Set<string>();

  private tabs: Tabs | null = null;
  private timer: number | null = null;
  private passing: Promise<void> | null = null;
  private activeAt = Date.now();
  private hiddenAt: number | null = null;
  private waitUntil = 0;

  /** The document this tab is editing, and when it was last opened or
   *  written: what the beat names while that is fresh. */
  private activity: { abs: string; at: number } | null = null;
  /** A *Take over* waiting for the beat that carries it. */
  private taking: string | null = null;
  /** When the last beat was sent from this tab, and the document it named
   *  ("" for none). Null: this tab owes one. */
  private lastBeat: { at: number; named: string } | null = null;
  /** The last beat sent ahead of the clock: what for, and when. */
  private hurried: { key: string; at: number } | null = null;

  private constructor(
    private meta: MetaAnswer,
    workspace: NonNullable<MetaAnswer["workspace"]>,
  ) {
    this.wsId = workspace.id;
    this.name = workspace.name;
    this.root = `/${folderName(workspace.name)}`;
    this.limits = meta.limits;
    this.learnNames(meta);
  }

  /** The workspace this domain holds, read whole: every section's list.
   *  Rejects with the reason as a sentence when there is none to show. */
  static async open(meta: MetaAnswer): Promise<Workspace> {
    if (!meta.workspace) throw new Error("This domain holds no workspace yet. It is set up from the Doklin app.");
    const ws = new Workspace(meta, meta.workspace);
    let poll = await askJson<PollAnswer>("GET", "/api/poll");
    // A person who has only ever signed in from a browser has no My files
    // yet: a Mac makes it when it joins, and so does this.
    if (poll.spaces && !poll.spaces.some((s) => s.kind === "private")) {
      await ask("PUT", "/api/spaces/private");
      poll = await askJson<PollAnswer>("GET", "/api/poll");
    }
    await ws.take(poll);
    return ws;
  }

  /** The Drive's limits, as the domain last said them. */
  driveLimits(): Limits["drive"] {
    return this.limits.drive;
  }

  /* ---------- Names and places ---------- */

  /** A `by` in words. An id nobody can name stays an id. */
  nameOf(by: string): string {
    return this.people.get(by) ?? by;
  }

  /** What everything that signs work here is called, by its id: people,
   *  agents and integrations (`Meta::names`, engine/src/cloud/remote.rs). */
  private learnNames(meta: MetaAnswer): void {
    for (const p of [...meta.people, ...meta.integrations]) this.people.set(p.id, p.name);
  }

  /** The person at this browser, by their id. */
  get me(): string {
    return this.meta.you.memberId;
  }

  /** Ask the domain again who this browser is and who is here: a role is the
   *  person's, and an owner can change it while this page is open; somebody
   *  invited, or an agent added, has a name from then on. What the page was
   *  told when it opened is replaced, and the status says so. */
  async probe(): Promise<MetaAnswer> {
    this.peopleAt = Date.now();
    const meta = await askJson<MetaAnswer>("GET", "/api/meta");
    this.meta = meta;
    this.learnNames(meta);
    this.restate();
    return meta;
  }

  /** Where a section's item is in the tree: a folder — Library, My files, a
   *  shared folder — by its path; a shared document by its path without an
   *  extension. */
  private itemOf(section: Section): string {
    return section.at.named ? join(section.at.mount, section.at.named.shown) : section.at.mount;
  }

  /** What a shared document is called: as its list names its files, and
   *  as its space is named until it holds one. */
  private documentName(section: Section): string {
    const paths = Object.values(section.list.files).map((f) => f.path);
    const named = paths.find((path) => !isDocumentPart(path)) ?? paths[0];
    return named === undefined ? folderName(section.space?.name ?? "") : splitName(nameIn(named))[0];
  }

  /**
   * Say where every section is in the tree, the sections things sit in
   * before what sits in them. Something shared wears its own name where it
   * sits; where that is taken there, its name and its owner's; then a number
   * (`free_name`, engine/src/cloud/space.rs — change both). A private
   * library is at the top of the workspace under its name, and the second
   * of one name under a number: nobody owns one, and none is called what
   * Doklin calls a folder there itself (`place_folder`, engine.rs — change
   * both).
   *
   * Answers what is somewhere else than it was, for the documents open from
   * it to follow.
   */
  private settle(): CloudSpaceMovedEvent["moves"] {
    const moves: CloudSpaceMovedEvent["moves"] = [];
    const done: Section[] = [];
    /** The names taken straight in the folder `home`: by what the sections
     *  placed so far hold there, less `own` — the item being placed, where
     *  the section it sits in still holds files of it. */
    const takenIn = (home: string, own: string | null): Set<string> => {
      const taken = new Set<string>();
      for (const s of done) {
        if (s.at.named) {
          if (s.at.mount === home) taken.add(s.at.named.shown.toLowerCase());
          continue;
        }
        if (s.space && s.space.kind !== "private" && dirIn(s.at.mount) === home) taken.add(nameIn(s.at.mount).toLowerCase());
        const inside = s.at.mount === home ? "" : home.startsWith(`${s.at.mount}/`) ? home.slice(s.at.mount.length + 1) : null;
        if (inside === null) continue;
        for (const path of s.files.keys()) {
          const rest = inside === "" ? path : path.startsWith(`${inside}/`) ? path.slice(inside.length + 1) : null;
          if (rest === null) continue;
          const first = rest.split("/", 1)[0];
          const name = rest.includes("/") ? first : splitName(first)[0];
          if (own !== null && join(s.at.mount, join(inside, name)).toLowerCase() === own) continue;
          taken.add(name.toLowerCase());
        }
      }
      return taken;
    };
    const put = (section: Section, at: At) => {
      const was = section.placed ? { at: section.at, item: this.itemOf(section) } : null;
      section.at = at;
      section.placed = true;
      done.push(section);
      if (!was || was.item === this.itemOf(section)) return;
      if (!at.named) {
        moves.push({ from: was.item, to: at.mount, dir: true });
        return;
      }
      for (const path of section.files.keys()) {
        moves.push({ from: shownPath(was.at, path), to: shownPath(at, path), dir: false });
      }
    };

    const rest: Section[] = [];
    for (const section of this.sections.values()) {
      if (!section.space) put(section, { mount: LIBRARY_FOLDER });
      else if (section.space.kind === "private") put(section, { mount: MY_FILES_FOLDER });
      else rest.push(section);
    }
    rest.sort((a, b) => (a.space?.createdAt ?? 0) - (b.space?.createdAt ?? 0) || (a.id < b.id ? -1 : 1));
    while (rest.length > 0) {
      // One whose section is not placed yet waits for it; one whose section
      // this person does not hold has none to wait for.
      const at = rest.findIndex((s) => {
        const parent = s.space?.parent ?? null;
        return parent === null || !this.sections.has(parent) || done.some((d) => d.id === parent);
      });
      const [section] = rest.splice(Math.max(at, 0), 1);
      const space = section.space as Space;
      const around = space.parent === null ? undefined : done.find((d) => d.id === space.parent && !d.at.named);
      const mount = around?.list.mounts[space.id];
      const team = space.kind === "team";
      const home = around ? join(around.at.mount, mount?.dir ?? "") : team ? "" : SHARED_FOLDER;
      const name = space.kind === "document" ? this.documentName(section) : folderName(space.name);
      const kept = this.worn.get(space.id);
      let shown = kept?.shown ?? name;
      if (!kept || kept.home !== home || kept.name !== name) {
        const taken = takenIn(home, around && mount?.was ? join(around.at.mount, mount.was).toLowerCase() : null);
        if (team) for (const top of RESERVED_TOPS) taken.add(top);
        const owner = this.people.get(space.owner);
        const names = [name, ...(owner ? [`${name} (${folderName(owner)})`] : [])];
        for (let n = 2; names.every((candidate) => taken.has(candidate.toLowerCase())); n += 1) names.push(`${name} ${n}`);
        shown = names.find((candidate) => !taken.has(candidate.toLowerCase())) as string;
        this.worn.set(space.id, { home, name, shown });
      }
      put(section, space.kind === "document" ? { mount: home, named: { stored: name, shown } } : { mount: join(home, shown) });
    }
    return moves;
  }

  /** A path under the root, relative to it ("" is the root); null outside it. */
  private relOf(abs: string): string | null {
    if (abs === this.root) return "";
    return abs.startsWith(`${this.root}/`) ? abs.slice(this.root.length + 1) : null;
  }

  /** The section a workspace-relative path is in, and the path as that
   *  section stores it; null for a path in no section. The deepest section
   *  that holds it: a shared document's before the folder it sits in, a
   *  shared folder's before the section around it. */
  private placeOf(rel: string): { section: Section; path: string } | null {
    let best: { section: Section; path: string } | null = null;
    for (const section of this.sections.values()) {
      const { at } = section;
      if (at.named) {
        // Of the folder a shared document sits in, only its own files.
        const own = dirIn(rel).toLowerCase() === at.mount.toLowerCase() && splitName(nameIn(rel))[0].toLowerCase() === at.named.shown.toLowerCase();
        const path = own ? storedPath(at, rel, false) : null;
        if (path !== null) return { section, path };
        continue;
      }
      const path = storedPath(at, rel, true);
      if (path !== null && (!best || at.mount.length > best.section.at.mount.length)) best = { section, path };
    }
    return best;
  }

  /** The stored file at an absolute path, with its section. */
  private fileAt(abs: string): { section: Section; entry: Entry } | null {
    const rel = this.relOf(abs);
    const place = rel === null ? null : this.placeOf(rel);
    const entry = place?.section.files.get(place.path);
    return place && entry ? { section: place.section, entry } : null;
  }

  /** Where an absolute path is: the section, and the path as that section
   *  stores it ("" is the section itself). Null for a path in no section. */
  place(abs: string): { space: string; path: string } | null {
    const rel = this.relOf(abs);
    const place = rel === null ? null : this.placeOf(rel);
    return place ? { space: place.section.id, path: place.path } : null;
  }

  /** A path under the root, as sentences and events name it; null outside it. */
  rel(abs: string): string | null {
    return this.relOf(abs);
  }

  /** The share whose own item is at an absolute path: a shared folder at
   *  that folder, a shared document at any of its files. */
  shareAt(abs: string, kind: "file" | "dir"): Space | null {
    const rel = this.relOf(abs);
    if (rel === null) return null;
    const at = (kind === "dir" ? rel : join(dirIn(rel), splitName(nameIn(rel))[0])).toLowerCase();
    for (const section of this.sections.values()) {
      const wanted = kind === "dir" ? "folder" : "document";
      if (section.space?.kind === wanted && this.itemOf(section).toLowerCase() === at) return section.space;
    }
    return null;
  }

  /** The shares that sit inside a folder, at any depth, by their ids. */
  sharesUnder(abs: string): string[] {
    const rel = this.relOf(abs);
    if (rel === null) return [];
    return [...this.sections.values()]
      .filter((s) => s.space && isShare(s.space) && this.itemOf(s).toLowerCase().startsWith(`${rel.toLowerCase()}/`))
      .map((s) => s.id);
  }

  /** A held section's space, by its id. */
  spaceOf(id: string): Space | null {
    return this.sections.get(id)?.space ?? null;
  }

  /** What is at the top of a section: each folder by its name, each
   *  document by one file of it — its markdown, where it has one. */
  topOf(id: string): { name: string; dir: boolean }[] {
    const paths = [...(this.sections.get(id)?.files.keys() ?? [])];
    const dirs = new Set(paths.filter((p) => p.includes("/")).map((p) => p.split("/", 1)[0]));
    const flat = paths.filter((p) => !p.includes("/"));
    const documents = flat.filter(
      (p) => !isDocumentPart(p) && !(HTML_EXT_RE.test(p) && flat.some((q) => MD_EXT_RE.test(q) && q.replace(MD_EXT_RE, "") === p.replace(HTML_EXT_RE, ""))),
    );
    return [...[...dirs].map((name) => ({ name, dir: true })), ...documents.map((name) => ({ name, dir: false }))];
  }

  /** Every share with files a carry left behind (`leftOf`): its id, whether
   *  it is a folder, where its item is, and where those files are. */
  leftovers(): { id: string; dir: boolean; item: string; from: { space: string; path: string } }[] {
    return [...this.sections.values()].flatMap((section) => {
      const from = section.space && isShare(section.space) ? this.leftOf(section.id) : null;
      if (!from) return [];
      const dir = !section.at.named;
      const item = dir ? join(this.root, section.at.mount) : join(this.root, shownPath(section.at, nameIn(from.path)));
      return [{ id: section.id, dir, item, from }];
    });
  }

  /** Where the files of a share still are in the section it sits in, when a
   *  carry left some behind: the item as that section stores it — a
   *  folder's path, a document's file. Null when none are. */
  leftOf(id: string): { space: string; path: string } | null {
    const section = this.sections.get(id);
    const around = section?.space?.parent ? this.sections.get(section.space.parent) : undefined;
    const was = around?.list.mounts[id]?.was;
    if (!section || !around || was === undefined) return null;
    if (!section.at.named) {
      return [...around.files.keys()].some((p) => p.startsWith(`${was}/`)) ? { space: around.id, path: was } : null;
    }
    const files = [...around.files.keys()].filter((p) => join(dirIn(p), splitName(nameIn(p))[0]) === was);
    const file = files.find((p) => MD_EXT_RE.test(p)) ?? files.find((p) => !isDocumentPart(p));
    return file === undefined ? null : { space: around.id, path: file };
  }

  /** Where a section's item is, by the section's id: a folder's absolute
   *  path, a shared document's without an extension. Null for one not held. */
  itemAt(space: string): string | null {
    const section = this.sections.get(space);
    return section ? join(this.root, this.itemOf(section)) : null;
  }

  /** A number that changes whenever what is held of the sections' files
   *  does: by an answer of the domain's, or by something this page wrote.
   *  While it stands this page knows of no change to them, so what the
   *  worker answered about them is kept and not asked for again. */
  get turn(): number {
    return this.turns;
  }

  /** The file stored at an absolute path, or null. */
  stored(abs: string): StoredFile | null {
    const found = this.fileAt(abs);
    return found ? { space: found.section.id, fid: found.entry.fid, file: found.entry.file } : null;
  }

  /** The document a file id names, by its absolute path; null when no
   *  section this person can open holds it. `space` is the section's id, ""
   *  Library.
   *
   *  A file keeps its id when it moves to another section, so the id is
   *  looked for in every section, `space` first. While a move is half done
   *  one id is in two sections: then `space` wins, else the lowest section
   *  id, which is Library's. The engine looks the same way
   *  (`Located::find`, engine/src/cloud/located.rs): change both. */
  pathOfFile(space: string, fid: string): string | null {
    const ids = [...this.sections.keys()].sort();
    for (const id of [space, ...ids.filter((id) => id !== space)]) {
      const section = this.sections.get(id);
      const file = section?.list.files[fid];
      if (section && file && section.files.has(file.path)) return `${this.root}/${shownPath(section.at, file.path)}`;
    }
    return null;
  }

  /** Each document's automatic tags as the lists held here say them
   *  (`factsOf`, src/tags.ts), under the path of every file it is made of:
   *  a note's markdown and its html are one document (`facts_by_file`,
   *  engine/src/cloud/status.rs — change both). A page's writes are sent as
   *  they are made, so nothing here is unsynced. */
  facts(): Map<string, DocFacts> {
    const documents = new Map<string, { path: string; file: ManifestFile }[]>();
    for (const section of this.sections.values()) {
      if (!section.placed) continue;
      for (const { file } of section.files.values()) {
        const path = `${this.root}/${shownPath(section.at, file.path)}`;
        const ext = /\.(md|markdown|mdown|mkd|html)$/i.exec(path);
        if (!ext) continue;
        const key = path.slice(0, ext.index).toLowerCase();
        documents.set(key, [...(documents.get(key) ?? []), { path, file }]);
      }
    }
    const out = new Map<string, DocFacts>();
    for (const files of documents.values()) {
      const facts = factsOf(files.map((f) => f.file));
      for (const f of files) out.set(f.path, facts);
    }
    return out;
  }

  /* ---------- Reading ---------- */

  /** A stored copy's text. A copy never changes under its address, so one
   *  read is kept, and a text this page wrote is kept without a read. */
  textOf(copy: { space: string; fid: string; hash: string }, known?: string): Promise<string> {
    const key = `${copy.space}/${copy.fid}/${copy.hash}`;
    const kept = this.texts.get(key);
    if (kept) return kept;
    const at = copy.space === "" ? "/api/blobs" : `/api/spaces/${copy.space}/blobs`;
    const read = known !== undefined ? Promise.resolve(known) : ask("GET", `${at}/${copy.fid}/${copy.hash}`).then((res) => res.text());
    this.texts.set(key, read);
    read.catch(() => this.texts.delete(key));
    if (this.texts.size > TEXTS_KEPT) this.texts.delete(this.texts.keys().next().value as string);
    return read;
  }

  /** The html rendition beside a markdown document, by its path. */
  renditionOf(abs: string): string | null {
    if (!MD_EXT_RE.test(abs)) return null;
    const sibling = htmlSiblingOf(abs);
    return this.fileAt(sibling) ? sibling : null;
  }

  /** The markdown note beside an html document, whose rendition it is, by
   *  its path. */
  noteOf(abs: string): string | null {
    if (!HTML_EXT_RE.test(abs)) return null;
    const sibling = mdSiblingOf(abs);
    return this.fileAt(sibling) ? sibling : null;
  }

  /** Whether a file or a folder is at an absolute path. */
  exists(abs: string): boolean {
    const rel = this.relOf(abs);
    if (rel === null) return false;
    if (rel === "" || this.fileAt(abs)) return true;
    return this.dirs().has(rel);
  }

  /** Whether a folder holds a stored file, at any depth. */
  holdsFiles(abs: string): boolean {
    const rel = this.relOf(abs);
    if (rel === null) return false;
    for (const path of this.placed()) if (rel === "" || path.startsWith(`${rel}/`)) return true;
    return false;
  }

  /* ---------- Folders with nothing in them ---------- */

  /** Make a folder: on this page only, until a document is in it. */
  makeFolder(abs: string): void {
    const rel = this.relOf(abs);
    if (rel) this.made.add(rel);
  }

  /** A folder was moved or removed: the empty ones made here go with it.
   *  `to` null: removed. */
  movedFolder(from: string, to: string | null): void {
    const was = this.relOf(from);
    const now = to === null ? null : this.relOf(to);
    if (was === null) return;
    for (const dir of [...this.made]) {
      if (dir !== was && !dir.startsWith(`${was}/`)) continue;
      this.made.delete(dir);
      if (now !== null) this.made.add(`${now}${dir.slice(was.length)}`);
    }
  }

  /* ---------- The tree ---------- */

  /** Every file as the tree places it: its workspace-relative path. */
  private *placed(): Generator<string> {
    for (const section of this.sections.values()) {
      for (const path of section.files.keys()) yield shownPath(section.at, path);
    }
  }

  /** Every folder there is: one holding a document, each section's own, and
   *  the empty ones made on this page. */
  private dirs(): Set<string> {
    const dirs = new Set<string>();
    const add = (dir: string) => {
      for (let d = dir; d !== "" && !dirs.has(d); d = dirIn(d)) dirs.add(d);
    };
    for (const section of this.sections.values()) add(section.at.mount);
    for (const path of this.placed()) add(dirIn(path));
    for (const dir of this.made) add(dir);
    return dirs;
  }

  /** Every document of the workspace, in every section this person can open,
   *  by workspace-relative path, with its file id (`Documents.documents`). */
  documents(): WorkspaceDocument[] {
    const all: WorkspaceDocument[] = [];
    for (const section of this.sections.values()) {
      for (const [path, entry] of section.files) {
        if (isBoardsFile(path)) continue;
        all.push({ path: shownPath(section.at, path), fileId: entry.fid, section: section.id === "" ? null : section.id });
      }
    }
    return documentsOf(all);
  }

  /** The documents under a folder, as the Mac's tree lists them (`walk`,
   *  src-tauri/src/lib.rs): folders first, each by name; an html file beside
   *  a markdown file of its name folded into that row; no sidecars. */
  tree(abs: string): TreeNode {
    const top = this.relOf(abs);
    const dirs = this.dirs();
    if (top === null || (top !== "" && !dirs.has(top))) throw new Error(`There is no folder at ${abs}.`);
    const under = new Map<string, { dirs: string[]; files: string[] }>();
    const at = (dir: string) => {
      let row = under.get(dir);
      if (!row) under.set(dir, (row = { dirs: [], files: [] }));
      return row;
    };
    for (const dir of dirs) at(dirIn(dir)).dirs.push(dir);
    for (const path of this.placed()) at(dirIn(path)).files.push(path);

    const node = (dir: string): TreeNode => {
      const row = at(dir);
      const names = row.files.map(nameIn);
      const stems = (ext: RegExp) => new Set(names.filter((n) => ext.test(n)).map((n) => n.replace(ext, "")));
      const markdown = stems(MD_EXT_RE);
      const html = stems(HTML_EXT_RE);
      const files: TreeNode[] = [];
      let board = false;
      for (const path of row.files) {
        const name = nameIn(path);
        // A document's sidecar and view go with it, never rows of their own.
        if (isDocumentPart(name)) continue;
        // How the folder is shown, never a row of its own.
        if (isBoardsFile(name)) {
          board = true;
          continue;
        }
        // An html file beside a markdown file of its stem is that document's rendition.
        if (HTML_EXT_RE.test(name) && markdown.has(name.replace(HTML_EXT_RE, ""))) continue;
        files.push({
          kind: "file",
          name,
          path: `${this.root}/${path}`,
          paired: MD_EXT_RE.test(name) && html.has(name.replace(MD_EXT_RE, "")),
          supported: true,
        });
      }
      return {
        kind: "dir",
        name: dir === "" ? nameIn(this.root) : nameIn(dir),
        path: join(this.root, dir),
        children: [...row.dirs.map(node).sort(byName), ...files.sort(byName)],
        ...(board ? { board } : {}),
      };
    };
    return node(top);
  }

  /* ---------- Boards ---------- */

  /** The `boards.json` a folder holds, whatever its case: in the section
   *  the folder is in. Null when it holds none. */
  boardIn(absDir: string): StoredFile | null {
    const rel = this.relOf(absDir);
    const place = rel === null ? null : this.placeOf(rel);
    if (!place) return null;
    for (const [path, entry] of place.section.files) {
      if (dirIn(path) === place.path && isBoardsFile(path)) return { space: place.section.id, fid: entry.fid, file: entry.file };
    }
    return null;
  }

  /** What a folder's markdown notes are at, directly in it: a key that
   *  moves whenever one of them is added, removed or changed. */
  notesKey(absDir: string): string | null {
    const rel = this.relOf(absDir);
    const place = rel === null ? null : this.placeOf(rel);
    if (!place) return null;
    const keys: string[] = [];
    for (const [path, entry] of place.section.files) {
      if (dirIn(path) === place.path && MD_EXT_RE.test(path)) keys.push(`${entry.fid}:${entry.file.hash}`);
    }
    return `${place.section.id}/${keys.sort().join(",")}`;
  }

  /** Every folder under `abs` that holds a `boards.json`, `abs` itself left
   *  out, by absolute path. */
  boardFolders(abs: string): string[] {
    const top = this.relOf(abs);
    if (top === null) return [];
    const out = new Set<string>();
    for (const path of this.placed()) {
      const dir = dirIn(path);
      if (isBoardsFile(path) && dir !== top && (top === "" || dir.startsWith(`${top}/`))) out.add(join(this.root, dir));
    }
    return [...out].sort();
  }

  /* ---------- What the UI is told ---------- */

  onStatus(cb: (statuses: CloudStatus[]) => void) {
    return hear(this.statusHeard, cb);
  }
  onChange(cb: (change: DocumentChange) => void) {
    return hear(this.changeHeard, cb);
  }
  onApplied(cb: (e: CloudAppliedEvent) => void) {
    return hear(this.appliedHeard, cb);
  }
  onConflict(cb: (e: CloudConflictEvent) => void) {
    return hear(this.conflictHeard, cb);
  }
  onSpaceLeft(cb: (e: CloudSpaceLeftEvent) => void) {
    return hear(this.spaceLeftHeard, cb);
  }
  onSpaceMoved(cb: (e: CloudSpaceMovedEvent) => void) {
    return hear(this.spaceMovedHeard, cb);
  }
  onNotified(cb: (e: CloudNotifiedEvent) => void) {
    return hear(this.notifiedHeard, cb);
  }

  /** What this page has yet to send, asked each time the status is said. */
  setOutbox(probe: () => { waiting: boolean; error: string | null }): void {
    this.outbox = probe;
  }

  /** Have `cb` called after each answer of the domain's is taken in. */
  onTaken(cb: () => void): void {
    this.taken = cb;
  }

  /** Two changes to one document overlapped, and both versions were kept. */
  conflicted(e: CloudConflictEvent): void {
    tell(this.conflictHeard, e);
  }

  /** Files changed, by their absolute paths: the tree is told, and each
   *  document on screen that one of them belongs to. */
  changed(files: string[]): void {
    const paths = files.flatMap((file) => this.relOf(file) ?? []);
    if (paths.length > 0) tell(this.appliedHeard, { root: this.root, paths });
    for (const file of files) {
      const present = this.fileAt(file) !== null;
      for (const path of this.watched) {
        const change = changeOf(path, file, present);
        if (change) tell(this.changeHeard, change);
      }
    }
  }

  /** The documents on screen, by path: `onChange` speaks only of these. */
  watch(paths: string[]): void {
    this.watched = paths;
  }

  /** How this browser's requests stand against the day's limits (`mode`,
   *  engine/src/cloud/pace.rs). A browser sends nothing in bulk, so the one
   *  thing the limits change for it is how often it asks. */
  private usage(): CloudUsage {
    const l = this.limits;
    const today = usedToday();
    const cause =
      today >= l.deviceCeiling ? "device" : l.fleetSlow !== null && (l.fleetToday ?? 0) >= l.fleetSlow ? "fleet" : null;
    return {
      mode: cause ? "slow" : "normal",
      cause,
      today,
      fleetToday: l.fleetToday,
      cap: l.cap,
      plan: l.plan,
      resumesAt: cause || this.phase === "limited" ? nextDay() : null,
      waiting: 0,
      liftable: false,
      lifted: false,
    };
  }

  private pages(): PublicPage[] {
    const pages: PublicPage[] = [];
    for (const section of this.sections.values()) {
      const files = section.list.files;
      for (const [slug, e] of Object.entries(section.list.public)) {
        // A page of a file the list does not hold is no page here, as
        // on a Mac (`effective_public`, engine/src/cloud/unit.rs).
        const file = Object.prototype.hasOwnProperty.call(files, e.file) ? files[e.file] : undefined;
        if (!file) continue;
        pages.push({
          slug,
          path: shownPath(section.at, file.path),
          title: e.title ?? null,
          desc: e.desc ?? null,
          by: this.nameOf(e.by),
          at: e.at,
          root: e.root === true,
        });
      }
    }
    return pages.sort((a, b) => a.path.localeCompare(b.path) || a.slug.localeCompare(b.slug));
  }

  /** The section whose public map holds an address: its id, "" for the
   *  shared workspace — and for an address none of the sections held has. */
  pageSpace(slug: string): string {
    for (const section of this.sections.values()) if (Object.prototype.hasOwnProperty.call(section.list.public, slug)) return section.id;
    return "";
  }

  /** Everybody else here, named as the engine names them (`presence_of`,
   *  engine.rs): a person by their name; this person's own other device, and
   *  one nobody can name, by the device's. */
  private presence(): PresenceDevice[] {
    const mine = deviceId();
    const me = this.meta.you.memberId;
    const here: PresenceDevice[] = [];
    for (const [id, e] of Object.entries(this.poll?.presence ?? {})) {
      if (id === mine) continue;
      const section = e.path === undefined ? undefined : this.sections.get(e.space ?? "");
      here.push({
        deviceId: id,
        memberId: e.memberId,
        name: (e.memberId === me ? undefined : this.people.get(e.memberId)) ?? e.name,
        device: e.name,
        path: section && e.path !== undefined ? shownPath(section.at, e.path) : null,
        ts: e.ts,
      });
    }
    const order = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
    return here.sort((a, b) => order(a.name, b.name) || order(a.device, b.device) || order(a.deviceId, b.deviceId));
  }

  /** The documents another device holds (`lease_holders`, engine.rs). None
   *  while the domain is not answering: a lock nobody can confirm is no lock. */
  private leases(): LeaseHolder[] {
    if (this.phase !== "idle") return [];
    const mine = deviceId();
    const me = this.meta.you.memberId;
    const held: LeaseHolder[] = [];
    for (const l of this.poll?.leases ?? []) {
      const section = this.sections.get(l.space ?? "");
      if (l.deviceId === mine || !section) continue;
      const own = l.memberId === me;
      held.push({
        path: shownPath(section.at, l.path).toLowerCase(),
        deviceId: l.deviceId,
        memberId: l.memberId,
        name: (own ? undefined : this.people.get(l.memberId)) ?? l.name,
        device: l.name,
        own,
        until: l.until,
      });
    }
    return held;
  }

  private spaces(): CloudSpace[] {
    const told = (space: Space, path: string): CloudSpace => ({
      id: space.id,
      kind: space.kind,
      name: space.name,
      path,
      by: this.nameOf(space.by),
      owner: space.owner,
      parent: space.parent,
      placed: space.kind === "private" || space.kind === "team" || space.parent !== null,
      members: space.members,
      agents: space.agents,
      above: space.above,
      deletedAt: space.deletedAt ?? null,
    });
    const spaces: CloudSpace[] = [];
    for (const section of this.sections.values()) {
      if (section.space) spaces.push(told(section.space, this.itemOf(section)));
    }
    // What was deleted and can still be restored is nowhere in the tree.
    for (const space of this.deleted) spaces.push(told(space, ""));
    return spaces;
  }

  status(): CloudStatus {
    const you = this.meta.you;
    // What waits to be sent shows as a Mac's own unsent changes do; a save
    // the worker would not take is an error until it is taken.
    const out = this.outbox();
    const settled = this.phase === "idle";
    return {
      root: this.root,
      domain: location.host,
      endpoint: location.origin,
      wsId: this.wsId,
      name: this.name,
      phase: settled && out.error ? "error" : settled && out.waiting ? "syncing" : this.phase,
      lastSyncMs: this.lastSyncMs,
      error: this.error ?? out.error,
      pendingDeletes: 0,
      pendingAdds: 0,
      usage: this.usage(),
      me: you.name,
      meId: you.memberId,
      can: you.can,
      superadmin: this.meta.superadmin?.name ?? null,
      workerVersion: this.meta.version,
      // A browser keeps no history of its own and mirrors none.
      versions: { mirrored: 0, cloud: 0, lastMirrorMs: null, horizonDays: null },
      public: this.pages(),
      presence: this.presence(),
      leases: this.leases(),
      spaces: this.spaces(),
      tags: this.tagList(),
      notifications: this.unread,
      // A browser is never told while it is closed, and signs up for nothing.
      push: { on: this.meta.push, signedUp: false },
    };
  }

  /** Say the status again when it is not what was last said. When it was
   *  last in step counts to the minute, and today's requests not at all:
   *  both move with every pass. */
  restate(): void {
    const status = this.status();
    const said = JSON.stringify({
      ...status,
      lastSyncMs: Math.floor((status.lastSyncMs ?? 0) / 60_000),
      usage: { ...status.usage, today: 0 },
    });
    if (said === this.said) return;
    this.said = said;
    tell(this.statusHeard, [status]);
  }

  /* ---------- Keeping in step ---------- */

  /** Read one section's list: nothing when the one held is at `seq`, else
   *  what changed since the number it is at, a page at a time (null: ask
   *  whatever it is at now) — every row, whole, for a section not held, or
   *  held at a number the domain no longer keeps changes since. */
  private async readSection(id: string, space: Space | null, seq: number | null): Promise<ReadSection> {
    const held = this.sections.get(id);
    if (held && held.seq === seq) return { id, space, seq, held, fresh: null };
    const at = id === "" ? "/api/files" : `/api/spaces/${id}/files`;
    const since = held?.seq ?? 0;
    let list: List | null = null;
    let whole = false;
    let rows = 0;
    let after: string | null = null;
    for (;;) {
      let page: FilesAnswer;
      try {
        page = await askJson<FilesAnswer>("GET", `${at}?since=${since}${after === null ? "" : `&after=${encodeURIComponent(after)}`}`);
      } catch (e) {
        // Gone since it was named: this person was taken out of it, or it was deleted.
        if (e instanceof Refused && e.status === 404 && id !== "") return { id, gone: true };
        throw e;
      }
      // The first page that says so starts the list over, from nothing.
      if (page.whole && !whole) {
        whole = true;
        list = emptyList();
      }
      list ??= held ? { ...held.list, files: { ...held.list.files } } : emptyList();
      rows += page.files.length;
      for (const row of page.files) {
        if (row.gone === undefined) list.files[row.id] = fileOf(row);
        else delete list.files[row.id];
      }
      if (page.next !== undefined) {
        after = page.next;
        continue;
      }
      const now = page.seq ?? since;
      const parts = page.pages !== undefined || page.mounts !== undefined || page.tags !== undefined;
      if (held && !whole && rows === 0 && !parts && now === held.seq) return { id, space, seq: now, held, fresh: null };
      if (page.name !== undefined) list.name = page.name;
      if (page.pages !== undefined) list.public = page.pages;
      if (page.mounts !== undefined) list.mounts = page.mounts;
      if (page.tags !== undefined) list.tags = page.tags;
      return { id, space, seq: now, held, fresh: list };
    }
  }

  /** Put the sections that were read in place of the ones held, and say what
   *  changed. With `only`, the sections not read are left as they are;
   *  without, they are ones this person can no longer open. */
  private adopt(read: ReadSection[], only: boolean): void {
    const before = new Map(this.sections);
    const first = before.size === 0;
    const changed: string[] = [];
    const kept = new Set<string>();
    const fresh: { section: Section; old: Map<string, Entry>; was: At | null }[] = [];
    for (const r of read) {
      if ("gone" in r) continue;
      kept.add(r.id);
      const list = r.fresh ?? r.held?.list;
      if (!list) continue;
      const section: Section = {
        id: r.id,
        space: r.space,
        at: r.held?.at ?? { mount: "" },
        placed: r.held?.placed ?? false,
        seq: r.seq,
        list,
        files: r.fresh ? indexOf(r.fresh) : (r.held as Section).files,
      };
      this.sections.set(r.id, section);
      if (r.fresh) fresh.push({ section, old: r.held?.files ?? new Map<string, Entry>(), was: r.held?.placed ? r.held.at : null });
    }
    if (fresh.length > 0) this.turns += 1;
    for (const [id, section] of before) {
      if (kept.has(id) || (only && !read.some((r) => r.id === id))) continue;
      changed.push(...this.drop(section, true));
    }
    // Where each is, now that what says so was read; then what changed, by
    // where it is now — and, for what is gone, by where it was.
    const moves = this.settle();
    for (const { section, old, was } of fresh) {
      for (const [path, e] of section.files) {
        if (old.get(path)?.file.hash !== e.file.hash) changed.push(shownPath(section.at, path));
      }
      for (const path of old.keys()) if (!section.files.has(path)) changed.push(shownPath(was ?? section.at, path));
    }
    // A folder made here that a document now sits in is a folder like any other.
    for (const dir of [...this.made]) if (this.holdsFiles(join(this.root, dir))) this.made.delete(dir);
    // Nothing is said of the first reading: it is what the app opens on.
    if (first) return;
    if (moves.length > 0) tell(this.spaceMovedHeard, { root: this.root, moves });
    if (changed.length > 0 || moves.length > 0) {
      this.changed([...changed, ...moves.flatMap((m) => [m.from, m.to])].map((rel) => `${this.root}/${rel}`));
    }
  }

  /** Let go of a section this person can no longer open, and answer what was
   *  in it, as the tree placed it. `said`: the app is told it left (it is
   *  not, of one made a moment ago and taken back). */
  private drop(section: Section, said: boolean): string[] {
    this.sections.delete(section.id);
    this.turns += 1;
    this.worn.delete(section.id);
    this.entering.delete(section.id);
    if (said && section.space && section.space.kind !== "private") {
      tell(this.spaceLeftHeard, {
        root: this.root,
        name: section.space.name,
        path: this.itemOf(section),
        library: section.space.kind === "team",
      });
    }
    return [...section.files.keys()].map((path) => shownPath(section.at, path));
  }

  /** Take in what a poll says: read every list that moved, drop the
   *  sections this person can no longer open, and say what changed. */
  private async take(poll: PollAnswer): Promise<void> {
    this.limits = poll.limits;
    for (const space of poll.spaces ?? []) this.entering.delete(space.id);
    // A deleted share holds no list to read: it is only listed, for
    // whoever can restore it.
    if (poll.spaces) this.deleted = poll.spaces.filter((s) => s.deletedAt !== undefined);
    // Null: the database could not say. What is held stays as it is.
    const listed = poll.spaces?.filter((s) => s.deletedAt === undefined) ?? [...this.sections.values()].flatMap((s) => (s.space ? [s.space] : []));
    const spaces = [...listed, ...[...this.entering.values()].filter((made) => !listed.some((s) => s.id === made.id))];
    const read = await Promise.all([
      this.readSection("", null, poll.seq),
      ...spaces.map((space) => this.readSection(space.id, space, space.seq)),
    ]);
    this.adopt(read, false);
    this.poll = poll;
    // Null: the database could not say. The count held stays as it is.
    if (poll.notifications) this.unread = poll.notifications;
    this.phase = "idle";
    this.error = null;
    this.lastSyncMs = Date.now();
    this.restate();
    this.taken();
  }

  /** The person's own My files, by its section's id: none before they have one. */
  mine(): string[] {
    return [...this.sections.values()].filter((s) => s.space?.kind === "private").map((s) => s.id);
  }

  /** Read sections again now, by their ids: after a change this page made
   *  to them that it cannot work out for itself. */
  async reread(spaces: string[]): Promise<void> {
    const read = await Promise.all(
      [...new Set(spaces)].flatMap((id) => {
        const held = this.sections.get(id);
        return held ? [this.readSection(id, held.space, null)] : [];
      }),
    );
    this.adopt(read, true);
    this.restate();
  }

  /* ---------- Notifications ---------- */

  /** A section in words: Library, My files, or what a private library or a
   *  share is called. Null for one this page does not hold (`section_name`,
   *  engine.rs). */
  private sectionName(id: string): string | null {
    if (id === "") return LIBRARY_FOLDER;
    const space = this.sections.get(id)?.space;
    if (!space) return null;
    return space.kind === "private" ? MY_FILES_FOLDER : space.name;
  }

  /** A notification as the UI is told it: the domain's row, which holds ids
   *  alone, with what it is about named from the lists held. Something
   *  shared is its share, where it sits in the tree — a private library its
   *  folder; a mention, or a person tag, is its document, in whichever
   *  section it is now.
   *  What is not held has no path, and a document no name: the row says its
   *  section. A private library left with nobody is not held at all, and is
   *  named by the row itself. The engine names one the same way (`named`,
   *  engine/src/cloud/notices.rs): change both. So does the worker, for a
   *  phone whose app is closed (`pushTold`, cloud-worker/src/push.ts). */
  private named(row: NotificationRow): CloudNotification {
    let name: string | null = null;
    let path: string | null = null;
    let dir = false;
    const library = row.kind === "unowned" || this.sections.get(row.space)?.space?.kind === "team";
    // A mention in a comment on a Drive file, or a person tag of one: its
    // `file` a `d-` id, its name the worker's (docs/drive.md,
    // *Comments* and *Tags, descriptions and search*). A Drive share, which
    // no list held names: the worker's name, and its file when it shares one.
    const onFile = (row.kind === "mention" || row.kind === "tagged") && row.file !== undefined && DRIVE_FILE_ID_RE.test(row.file);
    const driveShare = row.kind === "shared" && row.drive !== undefined;
    const drive =
      onFile || driveShare
        ? { space: row.space, file: row.file !== undefined && DRIVE_FILE_ID_RE.test(row.file) ? row.file : null }
        : null;
    if (row.kind === "unowned" || driveShare) {
      name = row.name ?? null;
    } else if (row.kind === "shared") {
      const section = this.sections.get(row.space);
      name = this.sectionName(row.space);
      if (section && !section.at.named) {
        path = section.at.mount;
        dir = true;
      } else if (section) {
        // A shared document's own file: its markdown, else its html.
        const files = [...section.files.keys()].filter((p) => !isDocumentPart(p));
        const file = files.find((p) => MD_EXT_RE.test(p)) ?? files[0];
        path = file === undefined ? null : shownPath(section.at, file);
      }
    } else if (drive !== null) {
      name = row.name ?? null;
    } else {
      const abs = row.file === undefined ? null : this.pathOfFile(row.space, row.file);
      path = abs === null ? null : this.relOf(abs);
      name = path === null ? null : splitName(nameIn(path))[0];
    }
    if (row.kind === "integration" || row.kind === "webhook") {
      // About no place: it opens the integration's page, or the agent's.
      const by = this.nameOf(row.actor);
      const text = (row.kind === "integration" ? integrationText : webhookText)(by, row.trouble ?? null);
      return { id: row.id, kind: row.kind, actor: row.actor, by, text, name, path, dir, section: null, library, drive, at: row.at, read: row.read };
    }
    const by = this.nameOf(row.actor);
    const section = this.sectionName(row.space);
    const text = notificationText(row.kind, by, name, section, library, row.tag ?? null, onFile);
    return { id: row.id, kind: row.kind, actor: row.actor, by, text, name, path, dir, section, library, drive, at: row.at, read: row.read };
  }

  /** When the newest notification this browser has shown was written; null
   *  when it has shown none yet. */
  private shownAt(): number | null {
    try {
      const kept = localStorage.getItem(shownKey(this.wsId));
      const at = kept === null ? Number.NaN : Number(kept);
      return Number.isFinite(at) ? at : null;
    } catch {
      return null;
    }
  }

  private setShown(at: number): void {
    try {
      localStorage.setItem(shownKey(this.wsId), String(at));
    } catch {
      // A browser that keeps nothing shows nothing as new: each load is its first.
    }
  }

  /** The domain said how many are unread, outside a poll: a page read, or a
   *  mark made. `newest` is the newest unread one's time where the answer
   *  showed it (`Notices::hear_unread`, engine/src/cloud/notices.rs). */
  private heardUnread(unread: number, newest?: number): void {
    this.unread = { unread, latest: unread === 0 ? 0 : (newest ?? this.unread.latest) };
    this.restate();
  }

  /** One page of what this person was told, newest first, each row named
   *  (`List::page`, engine/src/cloud/notices.rs — change both).
   *  The newest page read is this browser showing it: nothing in it is then
   *  shown as new. It is also what the list shows the next time it opens. */
  async notifications(before: string | null): Promise<CloudNotifications> {
    const at = before === null ? "/api/notifications" : `/api/notifications?before=${encodeURIComponent(before)}`;
    const page = await askJson<NotificationsAnswer>("GET", at);
    if (before === null) this.setShown(Math.max(this.shownAt() ?? 0, page.notifications[0]?.at ?? 0));
    this.heardUnread(page.unread, before === null ? page.notifications.find((n) => !n.read)?.at : undefined);
    await this.learnActors(page.notifications);
    if (before === null) this.heldPage = page;
    return this.namedPage(page);
  }

  /** The newest page this page last read, each row named from what is held
   *  now, at once and asking the domain nothing: what the list shows the
   *  moment it opens, while `notifications` reads the page again. Null
   *  before it has read one (`List::held`, engine/src/cloud/notices.rs). */
  heldNotifications(): CloudNotifications | null {
    return this.heldPage === null ? null : this.namedPage(this.heldPage);
  }

  private namedPage(page: NotificationsAnswer): CloudNotifications {
    return { items: page.notifications.map((n) => this.named(n)), unread: page.unread, next: page.next ?? null };
  }

  /** Ask who is here again when one of `rows` is from somebody this browser
   *  cannot name: a person invited, or an agent added, since it last asked.
   *  A notification is a sentence that says who, and a banner says it once,
   *  so this waits out no gap: whoever just did something is here, and the
   *  answer names them. An id it does not name is asked about once, never
   *  once a page (`learn_actors`, engine/src/cloud/notices.rs and engine.rs —
   *  change all three). */
  private async learnActors(rows: NotificationRow[]): Promise<void> {
    const strangers = [...new Set(rows.map((row) => row.actor))].filter((actor) => !this.people.has(actor) && !this.unnamed.has(actor));
    if (strangers.length === 0) return;
    try {
      await this.probe();
    } catch {
      return;
    }
    for (const actor of strangers) if (!this.people.has(actor)) this.unnamed.add(actor);
  }

  /** Mark notifications read: the ones named, or — null — every one shown,
   *  in the held page too (`List::read`, engine/src/cloud/notices.rs).
   *  Resolves to how many are unread after. */
  async notificationsRead(ids: string[] | null): Promise<number> {
    if (ids !== null && ids.length === 0) return this.unread.unread;
    const { unread } = await askJson<{ unread: number }>("POST", "/api/notifications/read", {
      body: ids === null ? { all: true } : { ids },
      again: true,
    });
    this.heardUnread(unread);
    const held = this.heldPage;
    if (held !== null) {
      const marked = held.notifications.map((n) => (ids === null || ids.includes(n.id) ? { ...n, read: true } : n));
      this.heldPage = { ...held, notifications: marked, unread };
    }
    return unread;
  }

  /** Show this person what they were told since this browser last showed
   *  them anything, each once: a poll whose newest unread notification is
   *  newer than that reads the newest page and says which rows are new. A
   *  browser's first poll shows nothing, a page that cannot be read is
   *  asked for again by the next poll, and a browser that shows no banners
   *  reads no page and says nothing (`show_new`, engine.rs — change both).
   *  The page read is the one the list shows the moment it opens. Asked
   *  only by the tab that asks for its browser. */
  private async showNew(heard: Unread): Promise<void> {
    const shown = this.shownAt();
    if (shown === null || (heard.latest > shown && !this.banners())) {
      this.setShown(heard.latest);
      return;
    }
    if (heard.latest <= shown) return;
    let page: NotificationsAnswer;
    try {
      page = await askJson<NotificationsAnswer>("GET", "/api/notifications");
    } catch {
      return;
    }
    const fresh = page.notifications.filter((n) => !n.read && n.at > shown);
    await this.learnActors(fresh);
    const items = fresh.map((n) => this.named(n));
    this.setShown(Math.max(heard.latest, page.notifications[0]?.at ?? 0));
    this.heldPage = page;
    this.heardUnread(page.unread, page.notifications.find((n) => !n.read)?.at);
    if (items.length > 0) tell(this.notifiedHeard, { root: this.root, items, front: document.hasFocus() });
  }

  /** The workspace's people, whom a mention can mean, with its agents and
   *  integrations, for the names of what they wrote. `fresh`
   *  is somebody about to pick one: the domain is asked again first when
   *  it was last asked a while ago, once a gap at most
   *  (`Engine::directory`, engine/src/cloud/engine.rs). */
  async directory(fresh: boolean): Promise<DirectoryPerson[]> {
    if (fresh && Date.now() - this.peopleAt >= DIRECTORY_MIN_GAP_MS) await this.probe().catch(() => {});
    const people = this.meta.people.map((p) => ({
      id: p.id,
      name: p.name,
      person: p.person ?? null,
      workspaceAgent: p.workspaceAgent === true,
      integration: false,
      gone: p.gone === true,
      webhook: p.webhook === true,
    }));
    const integrations = this.meta.integrations.map((p) => ({ ...p, person: null, workspaceAgent: false, integration: true, gone: false, webhook: false }));
    return [...people, ...integrations];
  }

  /** Whether this browser shows banners for what its person is told: they
   *  show until it is turned off (`cloud_banners`, engine/src/cloud/mod.rs). */
  banners(): boolean {
    try {
      return localStorage.getItem(QUIET_KEY) === null;
    } catch {
      return true;
    }
  }

  /** Show them, or stop. A browser that keeps nothing keeps showing them. */
  setBanners(on: boolean): void {
    try {
      if (on) localStorage.removeItem(QUIET_KEY);
      else localStorage.setItem(QUIET_KEY, "1");
    } catch {
      // Nothing to keep it in.
    }
  }

  /* ---------- Sharing ---------- */

  /** A call about a share; `gone` is what is said when the domain knows
   *  nothing of what it named. */
  private async aboutSpace<T>(asked: Promise<T>, gone: string): Promise<T> {
    try {
      return await asked;
    } catch (e) {
      if (e instanceof Refused && e.status === 404) throw new Error(gone);
      throw e;
    }
  }

  /** Ask the domain what this person can open now, and take it in: after
   *  something done here that changes it more than this page can work out. */
  private async asked(): Promise<void> {
    await this.take(await askJson<PollAnswer>("GET", "/api/poll"));
  }

  /** Have the domain make a share or a private library under an id minted
   *  here. An id somebody else holds is not this one: another is minted. */
  private async minted(body: Record<string, unknown>): Promise<Space> {
    for (let tries = 0; ; tries += 1) {
      try {
        return (await askJson<{ space: Space }>("POST", "/api/spaces", { body: { id: shareId(), ...body } })).space;
      } catch (e) {
        if (!(e instanceof Refused && e.body.code === "id_taken") || tries >= 2) throw e;
      }
    }
  }

  /** Make a private library called `name` for this person and `members`,
   *  and hold it from now on rather than from the next poll. It starts
   *  empty, at the top of the workspace under its name (`settle`). */
  async makeLibrary(name: string, members: string[]): Promise<Space> {
    const made = await this.minted({ kind: "team", name, members });
    this.entering.set(made.id, made);
    this.adopt([await this.readSection(made.id, made, null)], true);
    this.restate();
    return made;
  }

  /**
   * Make a share of the folder or the document at `was` in the section
   * `parent` — as that section stores it: a folder's path, a document's
   * without its extension — with `members`, and hold it from now on rather
   * than from the next poll. The domain writes where it sits into that
   * section's list; its files are still that section's until they are
   * carried (saving.ts).
   */
  async makeShare(kind: "folder" | "document", name: string, parent: string, was: string, members: string[]): Promise<Space> {
    const made = await this.minted({ kind, name, parent, dir: dirIn(was), was, members });
    this.entering.set(made.id, made);
    const around = this.sections.get(parent);
    this.adopt(
      await Promise.all([
        ...(around ? [this.readSection(parent, around.space, null)] : []),
        this.readSection(made.id, made, null),
      ]),
      true,
    );
    this.restate();
    return made;
  }

  /** Share something with one more person, or stop. Stopping with this
   *  person is leaving it: unless they open it through the folder it sits
   *  in, it goes from this page with them. */
  async shareMember(id: string, member: string, add: boolean): Promise<void> {
    const at = `/api/spaces/${encodeURIComponent(id)}/members/${encodeURIComponent(member)}`;
    const section = this.sections.get(id);
    if (add) {
      const { space } = await this.aboutSpace(
        askJson<{ space: Space }>("PUT", at),
        "That person is not in this workspace any more, or what you are sharing is gone.",
      );
      if (section) section.space = space;
    } else {
      await this.aboutSpace(ask("DELETE", at), "That is not there any more, or it is no longer shared with you.");
      if (member === this.me && section?.space?.parent === null) this.leave(id, true);
      else if (section?.space) {
        const off = (ids: string[]) => ids.filter((m) => m !== member);
        section.space = { ...section.space, members: off(section.space.members), agents: off(section.space.agents) };
      }
    }
    this.restate();
  }

  /** Rename a shared folder, for everyone it is shared with; or a private
   *  library, for everyone in it. */
  async renameShare(id: string, name: string): Promise<void> {
    const { space } = await this.aboutSpace(
      askJson<{ space: Space }>("PATCH", `/api/spaces/${encodeURIComponent(id)}`, { body: { name } }),
      "That is not there any more, or it is no longer shared with you.",
    );
    const section = this.sections.get(id);
    if (section) section.space = space;
    this.adopt([], true);
    this.restate();
  }

  /** Say where a share sits from now on: the folder `dir` of the section
   *  `parent` — the one it is in already, or another, whose people then open
   *  it too. */
  async placeShare(id: string, parent: string, dir: string): Promise<void> {
    const section = this.sections.get(id);
    const gone = "That is not there any more, or it is no longer shared with you.";
    if (section?.space?.parent === parent) {
      await this.aboutSpace(
        ask("PUT", `/api/web/mount?space=${encodeURIComponent(parent)}&id=${encodeURIComponent(id)}`, { body: { dir } }),
        gone,
      );
      await this.reread([parent]);
      return;
    }
    await this.aboutSpace(ask("PATCH", `/api/spaces/${encodeURIComponent(id)}`, { body: { parent, dir } }), gone);
    await this.asked();
  }

  /** Delete something shared for everyone it is shared with. The domain
   *  keeps it thirty days, unless it holds nothing: then it is erased, a
   *  request's worth at a time. `quiet`: nothing is said of its going, for
   *  one made a moment ago that is being taken back. */
  async deleteShare(id: string, quiet = false): Promise<void> {
    for (let remaining = true; remaining; ) {
      const round = await this.aboutSpace(
        askJson<{ kept?: boolean; remaining?: boolean }>("DELETE", `/api/spaces/${encodeURIComponent(id)}`),
        "That is not there any more, or it is no longer shared with you.",
      );
      remaining = round.kept !== true && round.remaining === true;
    }
    // What is shared from inside it went with it.
    const inside = (around: string): string[] =>
      [...this.sections.values()].filter((s) => s.space?.parent === around).flatMap((s) => [...inside(s.id), s.id]);
    for (const child of inside(id)) this.leave(child, false);
    this.leave(id, !quiet);
    if (quiet) this.restate();
    else await this.asked().catch(() => this.restate());
  }

  /** Bring a deleted share back, as it was. */
  async restoreShare(id: string): Promise<void> {
    await this.aboutSpace(
      ask("POST", `/api/spaces/${encodeURIComponent(id)}/restore`),
      "That can't be restored any more: its thirty days are up, or it was restored already.",
    );
    await this.asked();
  }

  /** The private libraries left with nobody, oldest first: the
   *  superadmin's to ask, and refused to anyone else. */
  /** The workspace's tags: Library's list's. */
  tagList(): TagDef[] {
    return this.sections.get("")?.list.tags ?? [];
  }

  async unownedLibraries(): Promise<Unowned[]> {
    return (await askJson<{ libraries: Unowned[] }>("GET", "/api/spaces/unowned")).libraries;
  }

  /** Take one over: this person, the superadmin, is its one person from
   *  now on, and it is back with what was shared from inside it. */
  async adoptLibrary(id: string): Promise<void> {
    await this.aboutSpace(
      ask("POST", `/api/spaces/${encodeURIComponent(id)}/adopt`),
      "That library can't be taken over any more: somebody is in it again, or its thirty days are up.",
    );
    await this.asked();
  }

  /** Something shared is gone from this page by something done on it: now
   *  rather than at the next poll. */
  private leave(id: string, said: boolean): void {
    const section = this.sections.get(id);
    if (!section) return;
    const gone = this.drop(section, said);
    if (gone.length > 0) this.changed(gone.map((rel) => `${this.root}/${rel}`));
  }

  /**
   * Files this page wrote, as the worker says the list now has them
   * (`{fid, …entry}`, cloud-worker/src/webDocs.ts), put into the list held.
   * `seq` is the write's own number: straight after the one held, the list
   * held is at it now and nothing is asked for; past it, another change came
   * between, which the next poll reads.
   */
  keep(space: string, files: (ManifestFile & { fid: string })[], seq: number): void {
    const section = this.sections.get(space);
    if (!section) return;
    for (const { fid, ...file } of files) {
      const old = section.list.files[fid];
      if (old && old.path !== file.path) section.files.delete(old.path);
      section.list.files[fid] = file;
      if (syncs(file.path)) section.files.set(file.path, { fid, file });
    }
    if (seq === section.seq + 1) section.seq = seq;
    this.turns += 1;
    for (const dir of [...this.made]) if (this.holdsFiles(join(this.root, dir))) this.made.delete(dir);
  }

  /* ---------- The beat ---------- */

  /** The document this tab is editing, as the worker is told it: its
   *  section, and its path there. Null when there is none, the last touch
   *  is no longer fresh, or the path is one the worker would not record. */
  private editing(now: number): { space: string; path: string; key: string } | null {
    if (!this.activity || now - this.activity.at >= ACTIVITY_FRESH_MS) return null;
    const place = this.place(this.activity.abs);
    if (!place || !validPath(place.path)) return null;
    return { ...place, key: `${place.space}/${place.path}` };
  }

  /** Whether the document being edited is owed a claim now: *Take over* was
   *  asked, or the last poll said nobody holds it (`claim_owed`, engine.rs).
   *  Not when the domain could not say who holds what. */
  private claimOwed(editing: { space: string; path: string }): boolean {
    if (this.taking !== null && this.taking === this.activity?.abs) return true;
    const key = editing.path.toLowerCase();
    return this.poll?.leases != null && !this.poll.leases.some((l) => l.path === key && (l.space ?? "") === editing.space);
  }

  /** Whether the next poll carries a beat: on a cadence, at once when the
   *  document being edited is another, and at once when it is there to claim. */
  private beatDue(now: number): boolean {
    const editing = this.editing(now);
    return (
      this.lastBeat === null ||
      now - this.lastBeat.at >= BEAT_MS ||
      this.lastBeat.named !== (editing?.key ?? "") ||
      (editing !== null && this.claimOwed(editing))
    );
  }

  /** Ask ahead of the clock when a beat is owed for something that just
   *  happened here — and once for it, not until the worker agrees: a claim
   *  it will not record would otherwise be asked for without end. */
  private hurry(): void {
    const now = Date.now();
    const editing = this.editing(now);
    const key = `${editing?.key ?? ""}|${this.taking ?? ""}`;
    const moved = this.lastBeat !== null && this.lastBeat.named !== (editing?.key ?? "");
    if (!this.tabs?.leading() || !(moved || (editing !== null && this.claimOwed(editing)))) return;
    if (this.hurried && this.hurried.key === key && now - this.hurried.at < BEAT_MS) return;
    this.hurried = { key, at: now };
    // After the ask that is under way, if one is: it was made before this.
    void (this.passing ?? Promise.resolve()).then(() => this.pass()).then(() => this.schedule());
  }

  /** Which document this tab is editing (its absolute path), or none. */
  setActivity(abs: string | null): void {
    if (abs === (this.activity?.abs ?? null)) return;
    this.activity = abs === null ? null : { abs, at: Date.now() };
    this.hurry();
  }

  /** A document was written here: typing is what keeps a document this
   *  browser's, not only having opened it. */
  touch(abs: string): void {
    this.activeAt = Date.now();
    if (this.activity?.abs !== abs) return;
    this.activity.at = Date.now();
    this.hurry();
  }

  /** *Take over* a document another device holds: it is the one being
   *  edited from this moment, and the next beat claims it. */
  takeOver(abs: string): void {
    this.activity = { abs, at: Date.now() };
    this.taking = abs;
    this.hurry();
  }

  /** Ask the worker whether anything moved, when this is the tab that asks
   *  for its browser (tabs.ts). */
  pass(): Promise<void> {
    if (this.tabs && !this.tabs.leading()) return Promise.resolve();
    return this.ask();
  }

  /** What is on the worker now, taken in before this resolves: for somebody
   *  waiting on something that isn't held yet. An ask that is under way may
   *  have been answered before it was there, so this one is made after it. */
  async catchUp(): Promise<void> {
    await this.passing;
    await this.ask();
  }

  /** Ask the worker whether anything moved, and take in what did; the beat
   *  rides along when one is owed. One at a time: a second ask joins the
   *  first. */
  private ask(): Promise<void> {
    this.passing ??= (async () => {
      try {
        const now = Date.now();
        const editing = this.editing(now);
        const taking = editing !== null && this.taking !== null && this.taking === this.activity?.abs;
        const beat = this.beatDue(now)
          ? { name: deviceName(), ...(editing ? { path: editing.path, space: editing.space } : {}), take: taking, ttl: this.beatTtl(now) }
          : null;
        const poll = await askJson<PollAnswer>(beat ? "POST" : "GET", "/api/poll", beat ? { body: beat, again: true } : {});
        if (beat) {
          // From when it was sent: the next is then owed a little early
          // rather than a poll late.
          this.lastBeat = { at: now, named: editing?.key ?? "" };
          if (taking) this.taking = null;
        }
        await this.take(poll);
        this.tabs?.tell(poll);
        // After what moved was read: a document somebody was mentioned in
        // is then held, and has a name.
        if (poll.notifications) void this.showNew(poll.notifications);
      } catch (e) {
        if (e instanceof Unreachable) {
          this.phase = "offline";
        } else if (e instanceof Refused && e.dailyLimit) {
          this.phase = "limited";
        } else if (e instanceof Refused && e.status === 429) {
          // Asked to slow down: nothing is wrong, it asks again later.
          this.waitUntil = Date.now() + (e.retryAfter ?? 60) * 1000;
        } else if (e instanceof Refused && e.cutOff) {
          // Cloudflare's, not the domain's: the next ask goes as it would
          // have, and Cloudflare usage counts it.
        } else if (!(e instanceof Refused && e.status === 401)) {
          this.phase = "error";
          this.error = e instanceof Error ? e.message : String(e);
        }
        this.restate();
      } finally {
        this.passing = null;
      }
    })();
    return this.passing;
  }

  /** How long until the next ask, by attention; null while the tab has been
   *  out of sight so long that it stops asking until it is looked at again. */
  private gap(now: number): number | null {
    if (this.hiddenAt !== null && now - this.hiddenAt >= AWAY_AFTER_MS) return null;
    const idle = now - this.activeAt;
    const focused = this.hiddenAt === null && document.hasFocus();
    const gap = idle >= AWAY_AFTER_MS ? POLL_AWAY_MS : !focused || idle >= IDLE_AFTER_MS ? POLL_BACKGROUND_MS : POLL_ACTIVE_MS;
    const slow = this.usage().mode === "slow" || this.phase === "limited";
    return Math.max(slow ? Math.max(gap, POLL_BACKGROUND_MS) : gap, this.waitUntil - now);
  }

  /** How long the beat sent now holds. */
  private beatTtl(now: number): number {
    const gap = Math.max(this.gap(now) ?? POLL_AWAY_MS, BEAT_MS) * 2.5;
    return Math.min(Math.max(gap, BEAT_TTL_MIN_MS), BEAT_TTL_MAX_MS);
  }

  private schedule(): void {
    if (this.timer !== null) clearTimeout(this.timer);
    this.timer = null;
    if (!this.tabs?.leading()) return;
    const gap = this.gap(Date.now());
    if (gap !== null) this.timer = window.setTimeout(() => void this.pass().then(() => this.schedule()), gap);
  }

  /** Start keeping in step, for as long as the page lives. */
  follow(): void {
    this.tabs = tabs({
      // This tab asks for its browser from now on. Which document the
      // browser was last said to be editing is another tab's to know, so a
      // beat is owed; and what is held here may be as old as that tab's
      // last answer.
      lead: () => {
        this.lastBeat = null;
        void this.pass().then(() => this.schedule());
      },
      follow: () => this.schedule(),
      heard: (poll) => void this.take(poll).catch(() => {}),
    });
    const used = () => {
      const idle = Date.now() - this.activeAt;
      this.activeAt = Date.now();
      this.tabs?.claim();
      // Back after a while: what is on screen may be old.
      if (idle >= IDLE_AFTER_MS) void this.pass().then(() => this.schedule());
    };
    for (const event of ["pointerdown", "keydown", "wheel"]) addEventListener(event, used, { passive: true, capture: true });
    addEventListener("focus", () => {
      this.tabs?.claim();
      this.schedule();
    });
    addEventListener("blur", () => this.schedule());
    document.addEventListener("visibilitychange", () => {
      const away = this.hiddenAt !== null && Date.now() - this.hiddenAt >= POLL_BACKGROUND_MS;
      this.hiddenAt = document.hidden ? Date.now() : null;
      if (!document.hidden && away) void this.pass().then(() => this.schedule());
      else this.schedule();
    });
    // The page is going: the others stop showing this browser now rather
    // than when its last beat lapses. Best effort, and only from the tab
    // that beats; another tab of this browser beats again when it takes over.
    addEventListener("pagehide", () => {
      if (this.tabs?.leading() && this.lastBeat !== null) {
        void send("POST", "/api/poll", { body: { leave: true }, keepalive: true }).catch(() => {});
      }
    });
    this.hiddenAt = document.hidden ? Date.now() : null;
  }
}
