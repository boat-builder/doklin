// The Drive files this window's notes link to (docs/drive-plan.md, *Links*):
// what a Drive link's chip, its card and a click on it know of the file.
//
// A link holds only ids. Its file is read when a note that shows the link is
// shown, when its card opens and when it is clicked (rule 9): no timer. An
// id is looked for in the section the link says first, then in every other
// the reader can open, since a file keeps its id when it moves to another
// section. A file in Recently deleted says so; a section the reader cannot
// open, a purged file and a file that never was are one answer.
//
// One per window, for the workspace the window shows (`setHome`), as
// driveStore.ts is.

import { backend } from "./backend";
import type { DirectoryPerson } from "./cloud";
import { DriveRefused, type DriveFile, type DrivePlaces } from "./drive";
import { driveTargetIn, type DriveTarget } from "./driveLink";
import { named, type DriveNames } from "./drivePeople";
import { NEEDS_WORKER, SHARED_WITH_ME } from "./driveWords";

/** What is known of a link's file. `found` and `deleted` carry its row and
 *  where it is ("Library / Brand"); `closed` is the one answer for a file
 *  this person cannot open; `failed` is a read that did not get through. */
export type DriveLinked =
  | { state: "loading" }
  | { state: "found"; file: DriveFile; place: string; read: number }
  | { state: "deleted"; file: DriveFile; place: string; read: number }
  | { state: "closed"; read: number }
  | { state: "failed"; error: string; read: number };

/** The workspace this window shows: its folder here, its domain, its id,
 *  and the domain's id for this person (null until it has said). */
export type DriveHome = { root: string; domain: string; workspace: string; me: string | null };

/** How a link's file is shown: in the viewer (a click on the link), or
 *  selected in its folder (*Show in Drive*). */
export type DriveShowHow = "viewer" | "folder";

/** How long what was read of a file is shown before a card reads it again. */
const FRESH_MS = 20_000;

let home: DriveHome | null = null;
let places: Promise<DrivePlaces | null> | null = null;
let people: Promise<DirectoryPerson[]> | null = null;
let shower: ((target: DriveTarget, how: DriveShowHow, page?: number) => void) | null = null;
const known = new Map<string, DriveLinked>();
const reading = new Map<string, Promise<DriveLinked>>();
const listeners = new Set<() => void>();

const tell = (): void => listeners.forEach((l) => l());

/* The files this device put into a note, uploaded into one or opened in the
   viewer lately (*Files in notes*, the picker's Recent): this device's own
   list, one per workspace, newest first. Only ids are kept; what each file
   is now is read as any link's is. */
const RECENT_MOST = 12;
const recentKey = (at: DriveHome): string => `doklin:drive-recent:${at.domain.trim().toLowerCase()}:${at.workspace}`;

function readRecent(at: DriveHome): { space: string; file: string }[] {
  try {
    const kept: unknown = JSON.parse(localStorage.getItem(recentKey(at)) ?? "[]");
    if (!Array.isArray(kept)) return [];
    return kept.filter(
      (r): r is { space: string; file: string } => !!r && typeof (r as { space?: unknown }).space === "string" && typeof (r as { file?: unknown }).file === "string",
    );
  } catch {
    return [];
  }
}

/** Whether a failure says the file is not there for this person: the
 *  worker's `404`, which the engine and a browser both hand over as a
 *  refusal (`gone`). */
const notThere = (e: unknown): boolean => e instanceof DriveRefused && e.status === 404;

const errText = (e: unknown): string => (e instanceof Error ? e.message : String(e));

async function readPlaces(root: string): Promise<DrivePlaces | null> {
  const drive = backend.drive;
  if (!drive) return null;
  if (!places) {
    const asked = drive.places(root).catch(() => null);
    places = asked;
    // One that failed is asked again the next time.
    void asked.then((got) => {
      if (got === null && places === asked) places = null;
    });
  }
  return places;
}

/** Where a file is, in words: its section, or its share, then the folders
 *  down to it. */
function placeWords(held: DrivePlaces | null, space: string, trail: { name: string }[]): string {
  const section = held?.sections.find((s) => s.space === space);
  const share = section ? null : held?.shared.find((s) => s.id === space);
  const top = section ? [section.name] : share ? [SHARED_WITH_ME, ...(share.kind === "folder" ? [share.name] : [])] : [];
  return [...top, ...trail.map((t) => t.name)].join(" / ");
}

async function find(at: DriveHome, target: DriveTarget): Promise<DriveLinked> {
  const drive = backend.drive;
  if (!drive) return { state: "closed", read: Date.now() };
  const state = await drive.state(at.root).catch(() => null);
  // A worker from before the Drive is asked nothing (rule 7).
  if (state && state.state !== "ready") return { state: "failed", error: NEEDS_WORKER, read: Date.now() };
  const tried = new Set<string>();
  const tryIn = async (space: string): Promise<DriveLinked | null> => {
    if (tried.has(space)) return null;
    tried.add(space);
    try {
      const info = await drive.file(at.root, space, target.file);
      const place = placeWords(await readPlaces(at.root), info.file.space, info.trail);
      return { state: info.file.deletedAt === undefined ? "found" : "deleted", file: info.file, place, read: Date.now() };
    } catch (e) {
      if (notThere(e)) return null;
      return { state: "failed", error: errText(e), read: Date.now() };
    }
  };
  const first = await tryIn(target.space);
  if (first) return first;
  // Moved to another section since the link was made: every other the
  // reader can open, then what is shared with them.
  const held = await readPlaces(at.root);
  for (const space of [...(held?.sections.map((s) => s.space) ?? []), ...(held?.shared.map((s) => s.id) ?? [])]) {
    const got = await tryIn(space);
    if (got) return got;
  }
  return { state: "closed", read: Date.now() };
}

export const driveLinks = {
  /** The workspace this window shows, or none: what was read of another's
   *  files is dropped. */
  setHome(next: DriveHome | null): void {
    if (home?.root === next?.root && home?.domain === next?.domain && home?.workspace === next?.workspace) {
      // The same workspace: only who this person is may have been heard.
      if (home && next) home.me = next.me;
      return;
    }
    home = next;
    places = null;
    people = null;
    known.clear();
    reading.clear();
    tell();
  },
  home: (): DriveHome | null => home,

  /** The target of a Drive link of this window's workspace; null for any
   *  other address, and where the window has no Drive. */
  ours(url: string): DriveTarget | null {
    // No home, no backend asked: an editor outside the app has neither.
    return home && backend?.drive ? driveTargetIn(url, home) : null;
  },

  /** Who did something, in words ("You", "Maya"): the workspace's names,
   *  read once when a card first needs one. */
  async names(): Promise<DriveNames> {
    const at = home;
    if (!at) return named([], null);
    if (!people) {
      const asked = backend.cloud.directory(at.root, false).catch((): DirectoryPerson[] => []);
      people = asked;
      void asked.then((rows) => {
        if (rows.length === 0 && people === asked) people = null;
      });
    }
    return named(await people, at.me);
  },

  /** The window's way to show a link's file, and the asking of it. */
  setShower(show: ((target: DriveTarget, how: DriveShowHow, page?: number) => void) | null): void {
    shower = show;
  },
  /** `page`: the page of a PDF its block in a note was turned to, for the
   *  viewer to open at. */
  show(target: DriveTarget, how: DriveShowHow, page?: number): void {
    shower?.(target, how, page);
  },

  /** What is known of a file now, without asking. */
  get: (file: string): DriveLinked | undefined => known.get(file),

  /** What is known of a link's file, read when it is not known yet. */
  want(target: DriveTarget): DriveLinked {
    const have = known.get(target.file);
    if (have) return have;
    void driveLinks.read(target);
    return known.get(target.file) ?? { state: "loading" };
  },

  /** Read a link's file again, unless it was read a moment ago (`fresh`
   *  false) or is being read. */
  read(target: DriveTarget, fresh = false): Promise<DriveLinked> {
    const at = home;
    if (!at) return Promise.resolve({ state: "closed", read: Date.now() });
    const have = known.get(target.file);
    if (!fresh && have && have.state !== "loading" && have.state !== "failed" && Date.now() - have.read < FRESH_MS) {
      return Promise.resolve(have);
    }
    const going = reading.get(target.file);
    if (going) return going;
    if (!have) known.set(target.file, { state: "loading" });
    const asked = find(at, target).then((got) => {
      if (home !== at) return got;
      reading.delete(target.file);
      known.set(target.file, got);
      tell();
      return got;
    });
    reading.set(target.file, asked);
    return asked;
  },

  /** This device used a file: put it into a note, or opened it in the
   *  viewer. It leads the picker's Recent. */
  used(target: Pick<DriveTarget, "space" | "file">): void {
    const at = home;
    if (!at) return;
    const next = [{ space: target.space, file: target.file }, ...readRecent(at).filter((r) => r.file !== target.file)].slice(0, RECENT_MOST);
    try {
      localStorage.setItem(recentKey(at), JSON.stringify(next));
    } catch {
      // No storage: nothing is recent.
    }
  },
  /** The files this device used lately in this workspace, newest first. */
  recent(): DriveTarget[] {
    return home ? readRecent(home).map((r) => ({ ...r, version: null })) : [];
  },

  /** The Drive showed this file: its row as it is now, and where it is
   *  when the Drive said. A link copied a moment ago is named at once. */
  saw(file: DriveFile, place?: string): void {
    const have = known.get(file.id);
    const kept = place ?? (have && (have.state === "found" || have.state === "deleted") ? have.place : null);
    if (kept === null) return;
    known.set(file.id, { state: file.deletedAt === undefined ? "found" : "deleted", file, place: kept, read: Date.now() });
    tell();
  },

  /** A file changed where this window cannot say how (deleted, restored,
   *  moved): read the next time it is wanted. */
  forget(file: string): void {
    if (known.delete(file)) tell();
  },

  subscribe(l: () => void): () => void {
    listeners.add(l);
    return () => listeners.delete(l);
  },
};
