// The Drive, for a note edited on the iPhone (docs/drive-plan.md, *Files in
// notes*): what the editor's Drive blocks ask of `backend.drive`
// (src/backend.ts), asked of the app over the editor's bridge. The app
// answers through its own Drive client (ios/Doklin/NoteEditorDrive.swift),
// so the page reaches no domain and holds no token.
//
// The calls and their arguments are a contract with `NoteEditorDrive.call`
// (change both): state, places, folders {space}, folderNew {space, parent,
// name}, file {space, id}, fileRestore {space, id}, seen {space, file,
// version}, copyLink {space, id, version}, uploads, upload {path, aim,
// reserve}, pause {id, paused}, cancel {id}, uploadPicture {id}, held
// {name, bytes}, show {at}, read {at, start, end}, preview {space, id,
// version}, download {at}, directory. Each is answered once, by its `id`.
//
// Bytes are never drawn from the bridge. `show`, `preview` and
// `uploadPicture` answer an address under `/drive/` of the app's own scheme
// (`DriveServed`, ios/DoklinKit: change both), which an `<img>`, a `<video>`
// and an `<audio>` load like any picture of the note, a player by ranges.
// Two things do cross as base64, since a message holds no bytes: the ranges
// of a PDF its reader asks for (`read`), and a file pasted into the note on
// its way to the app's own copy (`held`).

import type { Backend, Drive } from "../backend";
import type { DirectoryPerson } from "../cloud";
import {
  DriveRefused,
  type DriveAim,
  type DriveAt,
  type DriveFileAnswer,
  type DriveFileInfo,
  type DriveFolder,
  type DriveLoading,
  type DrivePlaces,
  type DriveShown,
  type DriveSource,
  type DriveState,
  type DriveUploadJob,
  type DriveUploaded,
} from "../drive";

/** What the page asks the app: one call, answered by its `id`. */
export type DriveAsk = { kind: "drive"; id: number; call: string; args: Record<string, unknown> };

/** What the app answers a call with: what was asked for, the worker's
 *  refusal, or a sentence. */
export type DriveAnswered =
  | { ok: unknown }
  | { refused: { status: number; code: string; error: string; body: Record<string, unknown> } }
  | { error: string };

/** A file the app keeps a copy of for an upload: `handle` is where. */
export type Staged = { name: string; size: number; path: string };

type Waiting = { done: (value: unknown) => void; failed: (reason: unknown) => void };

let post: (ask: DriveAsk) => void = () => {};
let asked = 0;
const waiting = new Map<number, Waiting>();

function ask<T>(call: string, args: Record<string, unknown> = {}): Promise<T> {
  return new Promise<T>((done, failed) => {
    asked += 1;
    waiting.set(asked, { done: done as (value: unknown) => void, failed });
    post({ kind: "drive", id: asked, call, args });
  });
}

/** The app answered a call. */
export function driveAnswer(id: number, answer: DriveAnswered): void {
  const waited = waiting.get(id);
  if (!waited) return;
  waiting.delete(id);
  if ("ok" in answer) waited.done(answer.ok);
  else if ("refused" in answer) {
    const { status, code, error, body } = answer.refused;
    waited.failed(new DriveRefused(status, code, error, body));
  } else waited.failed(new Error(answer.error));
}

/* ---------- What the engine says ---------- */

const onUploads = new Set<(root: string, uploads: DriveUploadJob[]) => void>();
const onUploaded = new Set<(e: DriveUploaded) => void>();
const onLoading = new Set<(e: DriveLoading) => void>();

function hear<T>(set: Set<T>, cb: T): () => void {
  set.add(cb);
  return () => void set.delete(cb);
}

/** The app passes on what the engine said of this workspace's Drive, as
 *  the engine said it: `uploads` (the whole list), `uploaded`, `loading`. */
export function driveEvent(name: string, payload: string): void {
  let told: unknown;
  try {
    told = JSON.parse(payload);
  } catch {
    return;
  }
  if (name === "uploads") {
    const e = told as { root: string; uploads: DriveUploadJob[] };
    onUploads.forEach((cb) => cb(e.root, e.uploads));
  } else if (name === "uploaded") onUploaded.forEach((cb) => cb(told as DriveUploaded));
  else if (name === "loading") onLoading.forEach((cb) => cb(told as DriveLoading));
}

/* ---------- Bytes over the bridge ---------- */

function fromBase64(text: string): Uint8Array {
  const raw = atob(text);
  const bytes = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i += 1) bytes[i] = raw.charCodeAt(i);
  return bytes;
}

function toBase64(bytes: Uint8Array): string {
  let raw = "";
  const step = 0x8000;
  for (let i = 0; i < bytes.length; i += step) raw += String.fromCharCode(...bytes.subarray(i, i + step));
  return btoa(raw);
}

/** A file the app staged, as something `upload` can read. */
export const staged = (file: Staged): DriveSource => ({ name: file.name, size: file.size, handle: file.path });

/* ---------- The Drive ---------- */

/** The part of `Drive` a note's blocks use. The picker is the app's own
 *  (ios/Doklin/NoteAdding.swift), so nothing here lists a folder. */
type NoteDrive = Pick<
  Drive,
  | "state"
  | "places"
  | "folders"
  | "folderNew"
  | "file"
  | "fileRestore"
  | "seen"
  | "copyLink"
  | "uploads"
  | "onUploads"
  | "onUploaded"
  | "upload"
  | "pause"
  | "cancel"
  | "uploadPicture"
  | "onDrag"
  | "held"
  | "show"
  | "read"
  | "preview"
  | "onLoading"
  | "download"
>;

// The app knows which workspace the note is in: no call names its root.
const drive: NoteDrive = {
  state: () => ask<DriveState>("state"),
  places: () => ask<DrivePlaces>("places"),
  folders: (_root, space) => ask<DriveFolder[]>("folders", { space }),
  folderNew: (_root, space, parent, name) => ask<DriveFolder>("folderNew", { space, parent, name }),
  file: (_root, space, id) => ask<DriveFileInfo>("file", { space, id }),
  fileRestore: (_root, space, id) => ask<DriveFileAnswer>("fileRestore", { space, id }),
  seen: (_root, space, file, version) => ask<void>("seen", { space, file, version }),
  copyLink: (_root, space, id, version) => ask<string>("copyLink", { space, id, version: version ?? null }),
  uploads: () => ask<DriveUploadJob[]>("uploads"),
  onUploads: (cb) => hear(onUploads, cb),
  onUploaded: (cb) => hear(onUploaded, cb),
  upload: (_root, source: DriveSource, aim: DriveAim, reserve) =>
    ask<DriveUploadJob>("upload", { path: String(source.handle), aim, reserve: reserve === true }),
  pause: (_root, id, paused) => ask<void>("pause", { id, paused }),
  cancel: (_root, id) => ask<void>("cancel", { id }),
  uploadPicture: (_root, id) => ask<string | null>("uploadPicture", { id }),
  // Nothing is dragged over an iPhone's note from another app.
  onDrag: () => () => {},
  held: async (_root, file) =>
    staged(await ask<Staged>("held", { name: file.name, bytes: toBase64(new Uint8Array(await file.arrayBuffer())) })),
  show: (_root, at: DriveAt) => ask<DriveShown>("show", { at }),
  read: async (_root, at, start, end) => fromBase64(await ask<string>("read", { at, start, end })),
  preview: (_root, space, id, version) => ask<string | null>("preview", { space, id, version }),
  onLoading: (cb) => hear(onLoading, cb),
  download: (_root, at) => ask<boolean>("download", { at }),
};

/** The backend the editor's Drive blocks ask (`backend.drive`, and
 *  `backend.cloud.directory` for who did something): the only parts of one
 *  this page has. `send` posts a message to the app. */
export function noteBackend(send: (ask: DriveAsk) => void): Backend {
  post = send;
  const cloud = { directory: () => ask<DirectoryPerson[]>("directory") };
  return { drive, cloud } as unknown as Backend;
}
