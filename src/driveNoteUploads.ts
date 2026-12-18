// A file put into a note from outside the Drive (docs/drive-plan.md, *Files
// in notes*, *Uploading*): dropped or pasted from another app, a screenshot
// among them, or chosen in the picker. It is uploaded to the Drive and the
// note links to it at once.
//
// - **Where it goes.** The note's section, in the Drive folder at the path
//   of the note's folder there (`Library/Marketing/plan.md` → Library's
//   Drive, `Marketing`), each folder made when missing. A note with no
//   place in a section with a Drive (untitled, or in something shared)
//   uploads to the top of the person's My files.
// - **The link.** The upload is started with the domain before anything is
//   written (`reserve`), so the answer says the id the new file will have
//   and the note links to that id. A refused start writes nothing and
//   throws the worker's sentence. A name taken there is kept beside it
//   (`keepBoth`): a note never makes a version of another file.
// - **While it uploads** the block asks here what its job is doing
//   (`noteUploads.of`). A start over that was answered another id rewrites
//   the open notes' links (`renameFileId`).
//
// Every platform need goes through `backend.drive`, so the iPhone's editor
// uploads the same way.

import type { EditorView } from "@milkdown/kit/prose/view";
import { backend } from "./backend";
import { folderWithin } from "./docLinks";
import type { DriveFolder, DrivePlaces, DriveSource, DriveUploadJob } from "./drive";
import { insertDriveFile, renameFileId, type DriveForm } from "./driveEmbed";
import { driveLinkUrl } from "./driveLink";
import { driveLinks, type DriveHome } from "./driveLinks";
import { NOTE_HAS_NO_DRIVE } from "./driveWords";

/** Where a note is, as its links know it (`LinkContext.note`). */
export type NotePlace = { path: string; section: string | null } | null;

/** A folder of the Drive an upload goes to: its section, its id ("" the
 *  top), and what it is called ("Library / Marketing"). */
export type UploadPlace = { space: string; folder: string; words: string };

/* ---------- Where a note's files go ---------- */

/** The Drive folder that matches a note's folder, without making any:
 *  `path` is what is still to be made under `folder`. Throws the sentence
 *  for a workspace with nowhere to put it. */
async function matchOf(root: string, note: NotePlace): Promise<{ place: UploadPlace; make: string[] }> {
  const drive = backend.drive;
  if (!drive) throw new Error(NOTE_HAS_NO_DRIVE);
  const places: DrivePlaces = await drive.places(root);
  const space = note ? (note.section ?? "") : null;
  const section = space === null ? undefined : places.sections.find((s) => s.space === space);
  if (!note || !section) {
    const mine = places.sections.find((s) => s.kind === "private");
    if (!mine) throw new Error(NOTE_HAS_NO_DRIVE);
    return { place: { space: mine.space, folder: "", words: mine.name }, make: [] };
  }
  const names = folderWithin(note.path, note.section !== null).split("/").filter(Boolean);
  const folders: DriveFolder[] = names.length > 0 ? await drive.folders(root, section.space) : [];
  let parent = "";
  let at = 0;
  for (; at < names.length; at += 1) {
    const found = folders.find((f) => f.parent === parent && f.deletedAt === undefined && f.name.toLowerCase() === names[at].toLowerCase());
    if (!found) break;
    parent = found.id;
  }
  return { place: { space: section.space, folder: parent, words: [section.name, ...names].join(" / ") }, make: names.slice(at) };
}

/** Where a note's files go, in words, for the picker: nothing is made. */
export async function notePlaceWords(note: NotePlace): Promise<string> {
  const home = driveLinks.home();
  if (!home) throw new Error(NOTE_HAS_NO_DRIVE);
  return (await matchOf(home.root, note)).place.words;
}

/** The folder a note's files go to, each folder of the way made when it is
 *  missing. */
async function placeFor(root: string, note: NotePlace): Promise<UploadPlace> {
  const drive = backend.drive;
  const { place, make } = await matchOf(root, note);
  let folder = place.folder;
  for (const name of make) folder = (await drive!.folderNew(root, place.space, folder, name)).id;
  return { ...place, folder };
}

/* ---------- The uploads a note shows ---------- */

type Listener = () => void;
const listeners = new Set<Listener>();
/** The uploads of this device that were reserved an id, by that id. */
let byFile = new Map<string, DriveUploadJob>();
/** The id each upload was last seen reserved: a change is a start over. */
const reservedOf = new Map<string, string>();
let watching: { root: string; stop: () => void } | null = null;

function take(root: string, jobs: DriveUploadJob[]): void {
  if (root !== driveLinks.home()?.root) return;
  const next = new Map<string, DriveUploadJob>();
  const moved: [string, string][] = [];
  for (const job of jobs) {
    if (job.reserved === undefined) continue;
    next.set(job.reserved, job);
    const was = reservedOf.get(job.id);
    reservedOf.set(job.id, job.reserved);
    if (was !== undefined && was !== job.reserved) moved.push([was, job.reserved]);
  }
  for (const id of [...reservedOf.keys()]) if (!jobs.some((job) => job.id === id)) reservedOf.delete(id);
  // An upload that left the list landed, or was cancelled: what its file
  // is now is read again.
  for (const file of byFile.keys()) if (!next.has(file)) driveLinks.forget(file);
  byFile = next;
  // After the list is this one: a block under its new id finds its upload.
  for (const [was, now] of moved) {
    const place = placesOf.get(was);
    if (place !== undefined) placesOf.set(now, place);
    renameFileId(was, now);
  }
  listeners.forEach((l) => l());
}

/** Hear of this workspace's uploads, from the first note that shows. */
function watch(home: DriveHome): void {
  const drive = backend.drive;
  if (!drive || watching?.root === home.root) return;
  watching?.stop();
  byFile = new Map();
  reservedOf.clear();
  const { root } = home;
  const unUploads = drive.onUploads((r, jobs) => take(r, jobs));
  const unUploaded = drive.onUploaded((e) => {
    if (e.root !== root) return;
    // The file as it landed: its block shows it without asking.
    const place = e.job.reserved !== undefined ? placesOf.get(e.job.reserved) : undefined;
    driveLinks.saw(e.committed.file, place);
    if (place === undefined) void driveLinks.read({ space: e.committed.file.space, file: e.committed.file.id, version: null }, true);
  });
  watching = {
    root,
    stop: () => {
      unUploads();
      unUploaded();
    },
  };
  void drive.uploads(root).then(
    (jobs) => watching?.root === root && take(root, jobs),
    () => {},
  );
}

/** Where each file uploaded from here goes, in words, by its id. */
const placesOf = new Map<string, string>();

export const noteUploads = {
  /** The upload that is to become `file`, while there is one. */
  of(file: string): DriveUploadJob | null {
    const home = driveLinks.home();
    if (home) watch(home);
    return byFile.get(file) ?? null;
  },
  subscribe(l: Listener): () => void {
    listeners.add(l);
    return () => void listeners.delete(l);
  },
};

/* ---------- Uploading into a note ---------- */

/**
 * Upload `sources` into the note shown by `view` and write each at `pos`:
 * a block on an empty line, a chip in a sentence (`form` "link": always a
 * chip). `note` is where the note is; `to` another folder of the Drive than
 * the note's own (the picker's *Change*). Each file is written once its
 * upload was started and its id is known; one that is refused writes
 * nothing, and its sentence is thrown after the others were tried.
 */
export async function uploadIntoNote(
  view: EditorView,
  pos: number,
  sources: DriveSource[],
  note: NotePlace,
  opts: { to?: UploadPlace; form?: DriveForm } = {},
): Promise<void> {
  const drive = backend.drive;
  const home = driveLinks.home();
  if (!drive || !home) throw new Error(NOTE_HAS_NO_DRIVE);
  if (sources.length === 0) return;
  watch(home);
  const place = opts.to ?? (await placeFor(home.root, note));
  // Where the next one goes: after the one before, whatever was typed since.
  let at = pos;
  const follow = (tr: { mapping: { map: (pos: number, assoc?: number) => number } }) => (at = tr.mapping.map(at, 1));
  const unfollow = trackSteps(view, follow);
  let refused: unknown = null;
  try {
    for (const source of sources) {
      let job: DriveUploadJob;
      try {
        job = await drive.upload(home.root, source, { space: place.space, folder: place.folder, name: source.name, keepBoth: true }, true);
      } catch (e) {
        refused ??= e;
        continue;
      }
      if (job.reserved === undefined || view.isDestroyed) continue;
      byFile.set(job.reserved, job);
      reservedOf.set(job.id, job.reserved);
      placesOf.set(job.reserved, place.words);
      const url = driveLinkUrl({ domain: home.domain, workspace: home.workspace, space: place.space, file: job.reserved, version: null });
      insertDriveFile(view, at, { url, name: job.name }, opts.form ?? "auto");
      at = view.state.selection.to;
    }
  } finally {
    unfollow();
  }
  listeners.forEach((l) => l());
  if (refused) throw refused instanceof Error ? refused : new Error(String(refused));
}

/* A place in a note kept through what is typed while an upload starts. */
const followers = new WeakMap<EditorView, Set<(tr: { mapping: { map: (pos: number, assoc?: number) => number } }) => void>>();

function trackSteps(view: EditorView, follow: (tr: { mapping: { map: (pos: number, assoc?: number) => number } }) => void): () => void {
  let set = followers.get(view);
  if (!set) followers.set(view, (set = new Set()));
  set.add(follow);
  return () => void set.delete(follow);
}

/** The editor tells of each change to its document (driveEmbedView.ts's
 *  plugin), so a place waited at stays where it was. */
export function noteChanged(view: EditorView, tr: { mapping: { map: (pos: number, assoc?: number) => number } }): void {
  followers.get(view)?.forEach((follow) => follow(tr));
}
