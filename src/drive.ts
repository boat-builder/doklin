// The Drive as the app holds it (docs/drive.md): the store for files
// that are not documents, beside the documents and never inside them.
//
// The shapes are the worker's (`DriveFile`…, cloud-worker/src/wire.ts),
// imported, never retyped; the engine (engine/src/cloud/drive.rs), the iPhone
// (Models/Drive.swift) and the CLI (cli/src/drive.rs) read the same answers
// with types of their own: change all. A file's `kind`, its `view` and a
// refusal's words are the worker's (rule 8): nothing here holds the file-type
// table or a limit.
//
// The UI asks `backend.drive` (src/backend.ts) and nothing beneath it: on the
// Mac every call and every byte goes through the engine (src/mac/backend.ts),
// in a browser through src/web/http.ts (src/web/drive.ts).

import type { TagFilter } from "./tags";
import type {
  DriveCurrent,
  DriveFile,
  DriveFolder,
  DriveKind,
  DriveLimits,
  DriveLink,
  DriveRest,
  DriveShare,
  DriveThumb,
  DriveVersion,
  DriveView,
  LinksAnswer,
} from "../cloud-worker/src/wire";

export type {
  DriveComment,
  DriveCommented,
  DriveCurrent,
  DriveFile,
  DriveFolder,
  DriveFound,
  DriveKind,
  DriveLimits,
  DriveLink,
  DrivePlace,
  DrivePlaces,
  DriveRest,
  DriveSearchAnswer,
  DriveShare,
  DriveStorage,
  DriveTag,
  DriveTagSet,
  DriveTagged,
  DriveThread,
  DriveThumb,
  DriveVersion,
  DriveView,
  LinksAnswer,
} from "../cloud-worker/src/wire";

/** Whom a comment's `@` name means, as an app's `@` list picked it
 *  (`people` of a comment written, and of one read). */
export type DrivePerson = { name: string; id: string };

/* ---------- Answers ---------- */

/** A refusal the worker gave a `code`: a question for the person (`exists`,
 *  `deleted`, `unseen`), or something the app says in its own words
 *  (`too_large`, `full`, `shared`, `moved_on`, `upload_gone`). A refusal is
 *  told by its `code`, never by its words; `message` is the worker's
 *  sentence, and `body` its whole answer (`file`, `current`…). Every other
 *  failure is a plain `Error` whose message is a sentence. */
export class DriveRefused extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly body: Record<string, unknown>,
  ) {
    super(message);
    this.name = "DriveRefused";
  }
  /** The file a question is about, when the answer names one. */
  get file(): DriveFile | null {
    const file = this.body.file;
    return file && typeof file === "object" ? (file as DriveFile) : null;
  }
  /** The version that is current, for `unseen` and `moved_on`. */
  get current(): DriveCurrent | null {
    const current = this.body.current;
    return current && typeof current === "object" ? (current as DriveCurrent) : null;
  }
}

/** The refusal's code when `e` is one. */
export const refusalCode = (e: unknown): string | null => (e instanceof DriveRefused ? e.code : null);

/** Whether the workspace has a Drive to show. `needs-worker`: its worker is
 *  from before the Drive, and the view says to update it (rule 7). */
export type DriveState = {
  state: "unknown" | "needs-worker" | "ready";
  limits?: DriveLimits;
};

/** One folder of the way down to something. */
export type DriveCrumb = { id: string; name: string };

/** `GET D/list`: what is directly in a folder, one page of its files. `next`
 *  asks for the page after; `folders` and `shares` ride the first alone. */
export type DriveListing = {
  folder: { id: string; name: string; trail: DriveCrumb[] };
  folders: DriveFolder[];
  files: DriveFile[];
  shares: DriveShare[];
  next?: string | number;
};

/** `GET D/deleted`: Recently deleted, newest first, and where each was:
 *  its folder's id ("" the top) → the way down to it. `shares`: the Drive
 *  shares deleted there (on the first page), each with the folder it sat
 *  in and `deletedAt`, restored whole by `Drive.shareRestore`. */
export type DriveDeletedPage = {
  folders: DriveFolder[];
  files: DriveFile[];
  trails: Record<string, DriveCrumb[]>;
  shares?: (DriveShare & { folder: string })[];
  next?: string | number;
};

/** A document that links to a Drive file: its section ("" Library), its
 *  file's id and its path (*Links*). */
export type DriveUse = { space: string; file: string; path: string };

/** `GET D/files/<id>`. */
export type DriveFileInfo = {
  file: DriveFile;
  trail: DriveCrumb[];
  usedIn: DriveUse[];
  usedInMore?: boolean;
  links: DriveLink[];
};

export type DriveVersionsPage = { versions: DriveVersion[]; next?: string | number };

/** What a search of the Drive asks (*Tags, descriptions and search*): the
 *  files whose name or description holds `q`, that hold every filter of
 *  `where` (the documents' grammar, one filter each: `Status:Final`,
 *  `Due:<=2026-12-20`, a name alone; `whereOf` writes one), of `kind` and of
 *  `type` (an extension) — everywhere this person opens, or with `within`
 *  in that folder (`folder` "" a section's top) and everything beneath it.
 *  `after` is how many files the pages before carried. The backend says the
 *  day and the time zone here. */
export type DriveSearch = {
  q?: string;
  where?: string[];
  kind?: DriveKind;
  type?: string;
  within?: { space: string; folder: string };
  sort?: string;
  limit?: number;
  after?: number;
};

/** A filter as a search's `where` says it. A person's is said by their
 *  member id when it names one of Created by or Edited by (the worker
 *  holds those to the id), else by the name, which the worker finds. */
export const whereOf = (f: Pick<TagFilter, "name" | "value" | "op">): string =>
  f.value === null ? f.name : `${f.name}:${f.op ?? ""}${f.value}`;

/** `in=`: a section, or a folder of it. */
export const withinOf = (within: { space: string; folder: string }): string =>
  within.folder === "" ? within.space : `${within.space}:${within.folder}`;

/** The time zone here, as a search says it (`zone=`): a day of Created or
 *  Edited is the whole of it where this device is. */
export const zoneHere = (): string => Intl.DateTimeFormat().resolvedOptions().timeZone;

/** How many folders and files a folder's delete took, or its restore brought back. */
export type DriveCounts = { folders: number; files: number };

export type DriveFolderAnswer = { folder: DriveFolder; restored?: DriveCounts; rest?: DriveRest };
/** `links`: a rename's first round of the links whose words showed the old
 *  name (*Links*); `Drive.linksWords` goes on while it has a `next`. */
export type DriveFileAnswer = { file: DriveFile; rest?: DriveRest; links?: LinksAnswer };

/** A commit's answer: the file as it is now and, unless nothing changed,
 *  the version the upload became. */
export type DriveCommitted = {
  file: DriveFile;
  version?: DriveVersion;
  created: boolean;
  unchanged?: boolean;
  keptBoth?: boolean;
  restored?: boolean;
  usedIn: DriveUse[];
};

/* ---------- Uploads ---------- */

/** A file on this device to upload: a Mac's by its path, a browser's by the
 *  `File` it was given. Only the backend that made one reads `handle`.
 *  `size` is null where it is read only when the upload is added (a Mac). */
export type DriveSource = { name: string; size: number | null; readonly handle: unknown };

/** Where an upload is aimed, and the answers its person already gave
 *  (*Replacing a file*): `file` a new version of that file (a drop onto
 *  it, or *Replace*), else a file called `name` (the source's own name when
 *  none is said) in `folder` ("" the top). */
export type DriveAim = {
  space: string;
  file?: string;
  folder?: string;
  name?: string;
  ifRev?: number;
  keepBoth?: boolean;
  restore?: boolean;
};

/** An answer to the question an upload stopped at: `file` is *Replace*,
 *  `ifRev` *Make yours the newest*, `keepBoth` and `restore` their own. An
 *  empty answer tries it again as it is (*Try again*). */
export type DriveAnswer = { file?: string; ifRev?: number; keepBoth?: boolean; restore?: boolean };

/** Why an upload is uploading and not moving. */
export type DriveStall = "offline" | "bulk-waits";

/** The refusal an upload stopped at, as the engine keeps it. */
export type DriveQuestion = { status: number; code: string; error: string; body: Record<string, unknown> };

/** One upload on this device (`UploadJob`, engine/src/cloud/drive_uploads.rs;
 *  a browser's tab keeps the same: change both). */
export type DriveUploadJob = {
  id: string;
  space: string;
  file?: string;
  folder?: string;
  name: string;
  size: number;
  ifRev?: number;
  keepBoth: boolean;
  restore: boolean;
  /** The id the new file is to have, once the domain answered the start
   *  of an upload aimed by name (*Files in notes*): what a note links to
   *  while it uploads. A start over may be answered another, said here. */
  reserved?: string;
  state: "waiting" | "uploading" | "paused" | "asking" | "failed";
  /** Bytes the domain holds, and those on their way. */
  sent: number;
  stalled?: DriveStall;
  question?: DriveQuestion;
  error?: string;
};

/** An upload landed: the job as it was, and the commit's answer. */
export type DriveUploaded = { root: string; job: DriveUploadJob; committed: DriveCommitted };

/** Files dragged over the window from another app: where the pointer is,
 *  in the page's own pixels, and on the drop what can be uploaded. `folders`
 *  counts what was dropped that is a folder, which the Drive does not take. */
export type DriveDrag =
  | { type: "over"; x: number; y: number }
  | { type: "drop"; x: number; y: number; sources: DriveSource[]; folders: number }
  | { type: "leave" };

/* ---------- Bytes ---------- */

/** A version of a file, as the viewer and Download name it. */
export type DriveAt = { space: string; file: string; version: number; name: string };

/** A version arriving: bytes so far of `total`. */
export type DriveLoading = { root: string; file: string; version: number; done: number; total: number | null };

/** A version ready to show: an address an `<img>` or a `<video>` may load,
 *  and its size. Never framed, never navigated to (*Downloads*, the trap). */
export type DriveShown = { url: string; size: number };

/* ---------- What the UI holds ---------- */

/** Where the Drive view is: a folder of a section, Shared with me, or
 *  Recently deleted of a section. A Drive share is a section of its own:
 *  `space` its id. */
export type DrivePlaceRef =
  | { at: "folder"; space: string; folder: string }
  | { at: "shared" }
  | { at: "deleted"; space: string };

/** Whether the person asking has opened the file's current version: the
 *  dot (*What the apps show*). An agent's upload shows it to its person too,
 *  so only "I uploaded it" (`seen` at it) clears it. */
export const unseen = (file: DriveFile): boolean => file.seen !== undefined && (file.seen ?? 0) < file.version;

/** A thumbnail's small picture, ready for an `<img>`. */
export const thumbSrc = (thumb: DriveThumb): string | null =>
  thumb.small ? `data:image/webp;base64,${thumb.small}` : null;

/** The extension as a tile shows it under the icon: "SVG". */
export const extLabel = (file: Pick<DriveFile, "type">): string => file.type.toUpperCase();

/** How a file's block in a note shows it (*Files in notes*): as the viewer
 *  does, but an HTML file's page is the viewer's alone, and its block is
 *  its card (`none`), which opens the viewer. */
export const viewInNote = (view: DriveView): DriveView => (view === "html" ? "none" : view);

/** Whether a file's type can be see-through, for the viewer's Backdrop. */
export const seeThrough = (file: Pick<DriveFile, "type" | "view">): boolean =>
  file.view === "svg" || ["png", "webp", "gif", "avif"].includes(file.type);
