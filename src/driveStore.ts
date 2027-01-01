// What a window's Drive view holds between its two halves: the places in the
// sidebar (DriveSidebar.tsx) and the folder beside them (DriveView.tsx) are
// mounted apart, and both read this. One per window, for the workspace the
// window shows.
//
// Everything here is read when the Drive is shown, on a refresh the person
// asks for, and after a change this client made (docs/drive.md, rule
// 9): no timer, and nothing in the poll.

import { createContext, useSyncExternalStore } from "react";
import { backend } from "./backend";
import type { DriveCrumb, DriveFile, DriveFolder, DriveLimits, DriveListing, DrivePlace, DrivePlaces, DriveShare, DriveUse } from "./drive";
import type { Person } from "./docPeople";
import type { DriveTarget } from "./driveLink";
import { driveLinks } from "./driveLinks";
import { NOTE_LINK_COPIED, notePathCopied, SHARED_WITH_ME } from "./driveWords";
import type { TagDef } from "./tags";

/** Where the Drive view is: a folder of a section (a Drive share is a
 *  section of its own, `space` its id), Shared with me, or Recently deleted
 *  — every section's in one list, or what one deleted folder took (`inside`). */
export type DriveSpot =
  | { at: "folder"; space: string; folder: string }
  | { at: "shared" }
  | { at: "deleted"; inside?: { space: string; folder: DriveFolder } };

/** Where a Drive share sits, as far as this window saw: the section and
 *  folder its owner keeps it in, with the way down to that folder (itself
 *  the last, none at the top), or Shared with me. */
export type ShareSeat = { space: string; folder: string; way: DriveCrumb[] } | "shared";

export type DriveHeld = {
  root: string | null;
  /** The workspace's name, for "Everyone in Boat Builder". */
  workspace: string;
  status: "loading" | "needs-worker" | "ready" | "failed";
  /** Why it failed, a sentence. */
  error: string | null;
  limits: DriveLimits | null;
  places: DrivePlaces | null;
  /** Every live folder of a section, by the section's id. */
  folders: Record<string, DriveFolder[]>;
  /** The Drive shares this window has seen, by id, and where each sits. */
  shares: Record<string, DriveShare>;
  seats: Record<string, ShareSeat>;
  /** How many things are in Recently deleted, over every section; `more`
   *  when a section's first page was not all of it. Null until read. */
  deleted: { count: number; more: boolean } | null;
  spot: DriveSpot;
  /** A file to select once its folder is shown (Show versions, Undo). */
  select: string | null;
  /** A link's file to open in the viewer once the Drive shows: a Drive link
   *  clicked in a note, or opened from outside the app (*Links*). `seq`
   *  tells one ask from the next. `told`: the file of a notification, which
   *  says one sentence when it is gone; `comments`: a mention's, opened with
   *  its Comments showing (*Comments*); `details`: a person tag's, with its
   *  Details showing. `from`: opened from the workspace's
   *  search, which the viewer's Back then says and returns to. `page`: a
   *  PDF's page to open at (an embed's, *Files in notes*). */
  opening: (DriveTarget & { seq: number; how: "viewer" | "folder"; comments?: boolean; details?: boolean; told?: boolean; from?: "search"; page?: number }) | null;
  /** The file whose Used in the panel is to bring into view (Show the
   *  documents). */
  showUses: string | null;
  /** Counts the changes made away from the folder shown (the panel shared
   *  a file): the folder reads its listing again when it moves. */
  epoch: number;
  /** What the Drive just said, newest last. */
  notes: DriveNote[];
};

/** A note, never a question: one sentence, and at most one thing to do
 *  about it (Show versions, Undo). It leaves at `until`, set when it is
 *  said, so a later note never keeps an earlier one (and its Undo) up. */
export type DriveNote = { id: number; text: string; tone: "info" | "error"; action?: { label: string; run: () => void }; until: number };

/** How long a note stays: longer when it offers something to do. */
const NOTE_MS = 7000;
const NOTE_WITH_ACTION_MS = 14000;

const EMPTY: DriveHeld = {
  root: null,
  workspace: "",
  status: "loading",
  error: null,
  limits: null,
  places: null,
  folders: {},
  shares: {},
  seats: {},
  deleted: null,
  spot: { at: "folder", space: "", folder: "" },
  select: null,
  opening: null,
  showUses: null,
  epoch: 0,
  notes: [],
};

let held: DriveHeld = EMPTY;
let noteSeq = 0;
let openSeq = 0;
const listeners = new Set<() => void>();

const set = (change: Partial<DriveHeld>): void => {
  held = { ...held, ...change };
  listeners.forEach((l) => l());
};

const subscribe = (l: () => void): (() => void) => {
  listeners.add(l);
  return () => listeners.delete(l);
};

const errText = (e: unknown): string => (e instanceof Error ? e.message : String(e));

/** Where this window's Drive was last, per workspace: back there when the
 *  window shows the Drive again. The window's own, as its mode is. */
const SPOT_KEY = "doklin:drive-spot";

function readSpot(root: string): DriveSpot {
  try {
    const all = JSON.parse(sessionStorage.getItem(SPOT_KEY) || "{}") as Record<string, DriveSpot>;
    const spot = all[root];
    if (spot && spot.at === "folder" && typeof spot.space === "string" && typeof spot.folder === "string") return spot;
    if (spot && spot.at === "shared") return spot;
  } catch {
    // Unreadable: the Drive opens at Library's top.
  }
  return { at: "folder", space: "", folder: "" };
}

function writeSpot(root: string, spot: DriveSpot): void {
  try {
    const all = JSON.parse(sessionStorage.getItem(SPOT_KEY) || "{}") as Record<string, DriveSpot>;
    // Recently deleted is not somewhere to come back to.
    all[root] = spot.at === "deleted" ? { at: "folder", space: "", folder: "" } : spot;
    sessionStorage.setItem(SPOT_KEY, JSON.stringify(all));
  } catch {
    // Not kept: the Drive opens at Library's top next time.
  }
}

/** The sections' folders, each read on its own: one that fails leaves its
 *  section without a tree, never the Drive without its places. */
async function readFolders(root: string, sections: DrivePlace[]): Promise<Record<string, DriveFolder[]>> {
  const drive = backend.drive;
  if (!drive) return {};
  const lists = await Promise.all(
    sections.map((s) => drive.folders(root, s.space).then((f) => [s.space, f] as const, () => [s.space, [] as DriveFolder[]] as const)),
  );
  return Object.fromEntries(lists);
}

async function readDeleted(root: string, sections: DrivePlace[]): Promise<{ count: number; more: boolean }> {
  const drive = backend.drive;
  if (!drive) return { count: 0, more: false };
  const pages = await Promise.all(sections.map((s) => drive.deleted(root, s.space).catch(() => null)));
  return {
    count: pages.reduce((n, p) => n + (p ? p.folders.length + p.files.length + (p.shares?.length ?? 0) : 0), 0),
    more: pages.some((p) => p?.next !== undefined),
  };
}

const withShares = (shares: Record<string, DriveShare>, seats: Record<string, ShareSeat>, more: DriveShare[], seat: ShareSeat) => {
  if (more.length === 0) return { shares, seats };
  const nextShares = { ...shares };
  const nextSeats = { ...seats };
  for (const share of more) {
    nextShares[share.id] = share;
    nextSeats[share.id] = seat;
  }
  return { shares: nextShares, seats: nextSeats };
};

export const driveStore = {
  get: (): DriveHeld => held,

  /** The Drive is shown for `root`: read whether there is one, then its
   *  places, each section's folders and what is deleted. A worker from
   *  before the Drive is asked nothing more (rule 7). */
  async open(root: string, workspace: string): Promise<void> {
    const drive = backend.drive;
    if (!drive) return;
    const fresh = held.root !== root;
    // A link to open was asked for before the Drive showed: it is kept.
    set(fresh ? { ...EMPTY, root, workspace, spot: readSpot(root), opening: held.opening } : { workspace });
    try {
      const state = await drive.state(root);
      if (held.root !== root) return;
      if (state.state !== "ready") {
        set({ status: state.state === "needs-worker" ? "needs-worker" : "loading", limits: null });
        return;
      }
      set({ limits: state.limits ?? null });
      await driveStore.refresh();
    } catch (e) {
      if (held.root === root) set({ status: "failed", error: errText(e) });
    }
  },

  /** Read the places, the folders and the deleted count again. */
  async refresh(): Promise<void> {
    const drive = backend.drive;
    const root = held.root;
    if (!drive || !root || held.status === "needs-worker") return;
    try {
      const places = await drive.places(root);
      if (held.root !== root) return;
      set({ status: "ready", error: null, places, ...withShares(held.shares, held.seats, places.shared, "shared") });
      const [folders, deleted] = await Promise.all([readFolders(root, places.sections), readDeleted(root, places.sections)]);
      if (held.root !== root) return;
      set({ folders: { ...held.folders, ...folders }, deleted });
    } catch (e) {
      if (held.root === root) set({ status: held.places ? "ready" : "failed", error: errText(e) });
    }
  },

  /** A section's folders changed here: read them again. */
  async refreshFolders(space: string): Promise<void> {
    const drive = backend.drive;
    const root = held.root;
    if (!drive || !root) return;
    const folders = await drive.folders(root, space).catch(() => null);
    if (folders && held.root === root) set({ folders: { ...held.folders, [space]: folders } });
  },

  /** Something was deleted or restored here: count again. */
  async refreshDeleted(): Promise<void> {
    const root = held.root;
    if (!root || !held.places) return;
    const deleted = await readDeleted(root, held.places.sections);
    if (held.root === root) set({ deleted });
  },

  /** Shared with me changed here (somebody left a share): read the places. */
  async refreshPlaces(): Promise<void> {
    const drive = backend.drive;
    const root = held.root;
    if (!drive || !root) return;
    const places = await drive.places(root).catch(() => null);
    if (places && held.root === root) set({ places, ...withShares(held.shares, held.seats, places.shared, "shared") });
  },

  /** The shares a folder's listing named: they sit in that folder. */
  sawShares(space: string, { shares, folder }: Pick<DriveListing, "shares" | "folder">): void {
    if (shares.length > 0) set(withShares(held.shares, held.seats, shares, { space, folder: folder.id, way: wayInto(folder) }));
  },

  go(spot: DriveSpot, select: string | null = null): void {
    if (held.root) writeSpot(held.root, spot);
    set({ spot, select });
  },
  /** Show `spot` of `root`'s Drive: now when it is the one held, else once
   *  it is shown (a shared folder a notification is about). */
  show(root: string, spot: DriveSpot): void {
    writeSpot(root, spot);
    if (held.root === root) set({ spot, select: null });
  },

  /** The folder shown changed from somewhere else: read it again. */
  touch(): void {
    set({ epoch: held.epoch + 1 });
  },

  /** Say something: at most three stay up. */
  note(text: string, action?: DriveNote["action"], tone: DriveNote["tone"] = "info"): void {
    noteSeq += 1;
    // Said twice in a row (the panel and the folder both heard of it), it
    // is one note.
    const before = held.notes.filter((n) => n.text !== text);
    const until = Date.now() + (action ? NOTE_WITH_ACTION_MS : NOTE_MS);
    set({ notes: [...before.slice(-2), { id: noteSeq, text, tone, action, until }] });
  },
  /** A failure, in its own sentence. */
  fail(e: unknown): void {
    driveStore.note(errText(e), undefined, "error");
  },
  dismissNote(id: number): void {
    set({ notes: held.notes.filter((n) => n.id !== id) });
  },

  /** The file asked for was selected. */
  selected(): void {
    if (held.select !== null) set({ select: null });
  },

  /** Open a link's file in the viewer, or (`how` "folder": *Show in Drive*)
   *  select it in its folder, once the Drive shows. `page`: the page of a
   *  PDF to open at (its block in a note was turned to it). */
  openLink(target: DriveTarget, how: "viewer" | "folder" = "viewer", page?: number): void {
    openSeq += 1;
    set({ opening: { ...target, seq: openSeq, how, page } });
  },
  /** Open the file a notification is about in the viewer, once the Drive
   *  shows: a mention's with its Comments showing, a person tag's with its
   *  Details, a shared file's with neither. */
  openTold(space: string, file: string, panel: "comments" | "details" | null): void {
    openSeq += 1;
    set({
      opening: { space, file, version: null, seq: openSeq, how: "viewer", comments: panel === "comments", details: panel === "details", told: true },
    });
  },
  /** Open a file the workspace's search found in the viewer, once the
   *  Drive shows. */
  openFound(space: string, file: string): void {
    openSeq += 1;
    set({ opening: { space, file, version: null, seq: openSeq, how: "viewer", from: "search" } });
  },
  /** The link asked for was taken up. */
  opened(): void {
    if (held.opening !== null) set({ opening: null });
  },

  /** Bring a file's Used in into view, once its panel shows. */
  showUses(file: string | null): void {
    if (held.showUses !== file) set({ showUses: file });
  },

  /** *Copy link*: the file's link, or one pinned to `version`, on the
   *  clipboard, and the note that says so. */
  async copyLink(file: DriveFile, version?: number): Promise<void> {
    const drive = backend.drive;
    const root = held.root;
    if (!drive || !root) return;
    try {
      const url = await drive.copyLink(root, file.space, file.id, version);
      await navigator.clipboard.writeText(url);
      // Pasted into a note a moment later, it is named at once.
      driveLinks.saw(file, sectionOf(held, file.space) ? placeOf(held, file) : undefined);
      driveStore.note(NOTE_LINK_COPIED);
    } catch (e) {
      driveStore.fail(e);
    }
  },

  /** *Copy path*: the path (`drivePath`) on the clipboard, and the note that
   *  says it. Nothing is waited for, so the write starts inside the click. */
  copyPath(path: string): void {
    navigator.clipboard.writeText(path).then(
      () => driveStore.note(notePathCopied(path)),
      (e) => driveStore.fail(e),
    );
  },
};

export function useDriveStore(): DriveHeld {
  return useSyncExternalStore(subscribe, driveStore.get);
}

/* ---------- What the app around the Drive does for it ---------- */

/** The window the Drive is in: it opens a document that links to a file
 *  (*Used in*), and says where that document is. */
export type DriveHost = {
  /** Open the document, in the tab in front or (`newTab`) in one of its own. */
  openDocument: (use: DriveUse, newTab: boolean) => void;
  /** The document's path in the workspace as this window knows it now
   *  (`Library/GTM/launch-plan.md`); the answer's own when it does not. */
  documentPath: (use: DriveUse) => string;
  /** Show the documents in the Drive's place: a file dragged out of it
   *  rested on a tab. */
  showDocuments: () => void;
  /** The workspace's tags, which a file takes as a note does. */
  tags: TagDef[];
  /** *New tag…* from a file's panel: the documents' dialog, after which
   *  the file gets the new tag's value (`give`; a sentence when it could
   *  not). Absent where the window has no such dialog. */
  newTag?: (ask: NewFileTag) => void;
  /** A chip's *Edit…*: the tag's editor. */
  editTag?: (name: string) => void;
  /** The viewer opened from the workspace's search was closed: back there. */
  backToSearch: () => void;
};

/** What a file's *New tag…* hands the window: whom a person tag can name,
 *  and how the file gets the tag once it is made. */
export type NewFileTag = {
  people: { list: Person[]; readers: ReadonlySet<string> | null };
  give: (def: TagDef, value: string, person?: Person) => Promise<string | null>;
};

export const DriveHostContext = createContext<DriveHost | null>(null);

/* ---------- Reading what is held ---------- */

/** The section a space is: one of the places, else nothing (a Drive share). */
export const sectionOf = (held: DriveHeld, space: string): DrivePlace | null =>
  held.places?.sections.find((s) => s.space === space) ?? null;

/** A section's name, or a share's. */
export const spaceName = (held: DriveHeld, space: string): string =>
  sectionOf(held, space)?.name ?? held.shares[space]?.name ?? "";

/** The folders from a section's top down to `folder`, by the folders held. */
export function folderTrail(held: DriveHeld, space: string, folder: string): DriveFolder[] {
  const byId = new Map((held.folders[space] ?? []).map((f) => [f.id, f]));
  const trail: DriveFolder[] = [];
  for (let at = byId.get(folder); at && trail.length < 64; at = byId.get(at.parent)) trail.unshift(at);
  return trail;
}

/** The way down to a folder as its listing says it, the folder itself the
 *  last: none at a space's top. */
export const wayInto = ({ id, name, trail }: DriveListing["folder"]): DriveCrumb[] => (id === "" ? [] : [...trail, { id, name }]);

/** The way down to the folder a share sits in: by the folders held, which
 *  are read again after a change, else as its listing said when the share
 *  was seen (the folders inside a share are not held). */
function seatWay(held: DriveHeld, seat: Exclude<ShareSeat, "shared">): DriveCrumb[] {
  const trail = folderTrail(held, seat.space, seat.folder);
  return trail.length > 0 ? trail : seat.way;
}

/** One step of the way to a spot, as the header's trail shows it. */
export type TrailStep = { name: string; spot: DriveSpot };

/** The way from the Drive's top to a folder of a space: its section, or for
 *  a share where the share sits and then the share, then the folders down
 *  to it. `within` is the listing's own trail inside the space, which the
 *  folders held may not name (a share's). */
export function trailTo(held: DriveHeld, space: string, within: { id: string; name: string }[], sharedName: string): TrailStep[] {
  const steps: TrailStep[] = [];
  const section = sectionOf(held, space);
  if (section) steps.push({ name: section.name, spot: { at: "folder", space, folder: "" } });
  else {
    const seat = held.seats[space];
    const share = held.shares[space];
    if (seat === "shared" || !seat) steps.push({ name: sharedName, spot: { at: "shared" } });
    else {
      steps.push(...trailTo(held, seat.space, seatWay(held, seat), sharedName));
    }
    steps.push({ name: share?.name ?? "", spot: { at: "folder", space, folder: "" } });
  }
  for (const crumb of within) steps.push({ name: crumb.name, spot: { at: "folder", space, folder: crumb.id } });
  return steps;
}

/** The names of the people who can open what is in a space, besides the
 *  reader: nobody for Library (everyone can) and for a My files. */
export function othersIn(held: DriveHeld, space: string, me: string | null, plain: (id: string) => string): string[] {
  const section = sectionOf(held, space);
  if (section) return section.kind === "team" ? section.people.filter((p) => p !== me).map(plain) : [];
  const share = held.shares[space];
  if (!share) return [];
  const seat = held.seats[space];
  // Whoever has the place it sits in can open it too.
  const above = seat && seat !== "shared" ? sectionOf(held, seat.space)?.people ?? [] : [];
  const ids = [...new Set([share.owner, ...above, ...share.people])].filter((p) => p !== "" && p !== me);
  return ids.map(plain);
}

/** Who can open what is in a space, by member id: null when everyone in the
 *  workspace can (Library), and when this window cannot say (a share it
 *  has not seen, places not read yet). What a comment's `@` list puts
 *  first, and what says a mention would reach nobody. */
export function readersOf(held: DriveHeld, space: string, me: string | null): ReadonlySet<string> | null {
  const section = sectionOf(held, space);
  if (section) {
    if (section.kind === "library") return null;
    return new Set(section.kind === "team" ? section.people : me ? [me] : section.people);
  }
  const share = held.shares[space];
  if (!share) return null;
  const seat = held.seats[space];
  if (seat && seat !== "shared") {
    const above = sectionOf(held, seat.space);
    // It sits in Library: everyone can open it.
    if (above?.kind === "library") return null;
    return new Set([share.owner, ...(above?.people ?? []), ...share.people].filter((p) => p !== ""));
  }
  return new Set([share.owner, ...share.people].filter((p) => p !== ""));
}

/** Where a file of a section is, in words: "Library / Brand". */
export function placeOf(held: DriveHeld, file: Pick<DriveFile, "space" | "folder">): string {
  return trailTo(held, file.space, folderTrail(held, file.space, file.folder), SHARED_WITH_ME)
    .map((step) => step.name)
    .join(" / ");
}

/** The path of a space's top as an agent's `doklin drive` names it. A
 *  section and what is in Shared with me say their own (`path`, GET places:
 *  the worker names them, as two can have one name); a share that sits in a
 *  folder is under it. */
function topPath(held: DriveHeld, space: string): string | null {
  const section = sectionOf(held, space);
  if (section) return section.path ?? null;
  const seat = held.seats[space];
  const share = held.shares[space];
  if (!seat || !share) return null;
  if (seat === "shared") return held.places?.shared.find((s) => s.id === space)?.path ?? null;
  const above = topPath(held, seat.space);
  return above === null ? null : [above, ...seatWay(held, seat).map((f) => f.name), share.name].join("/");
}

/** What *Copy path* puts on the clipboard for something in the Drive:
 *  `drive:Library/Brand/logo.svg`, and `drive:Library/Brand/` for a folder
 *  (docs/drive.md, *Paths*). `way` is the names from the space's top down
 *  to it, its own the last; none for a section or a share itself, whose
 *  space it is. Null when the window cannot say: a share it has not seen,
 *  or a worker from before the paths. The iPhone's is `DrivePath`
 *  (ios/DoklinKit) — change both. */
export function drivePath(held: DriveHeld, space: string, way: readonly string[], isFolder: boolean): string | null {
  const top = topPath(held, space);
  return top === null ? null : `${[top, ...way].join("/")}${isFolder ? "/" : ""}`;
}

/** A file's: `trail` is the way down to its folder. A shared file is its
 *  share, whose path is the file's own. */
export const driveFilePath = (held: DriveHeld, file: Pick<DriveFile, "space" | "name">, trail: readonly DriveCrumb[]): string | null =>
  held.shares[file.space]?.kind === "file"
    ? drivePath(held, file.space, [], false)
    : drivePath(held, file.space, [...trail.map((f) => f.name), file.name], false);
