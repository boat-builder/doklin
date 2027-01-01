// The bucket's layout, the grammar of the ids,
// hashes, slugs and paths that appear in it, and the caps on what the worker
// stores.
//
//   workspace.json              the binding: one domain, one workspace (written create-only)
//   manifest.json               on a domain bound before worker 63: {"version":8}, which turns
//                               away a worker or app from before then. Nothing reads it
//   blobs/<fileId>/<hash>       immutable file content, addressed by (a prefix of) its sha256;
//                               a day after no file list names it, the daily sweep takes it (sweep.ts)
//   versions/index.json         the mirrored version store's retained set (versions.ts)
//   versions/snapshots/<id>     one workspace state, gzip'd; immutable
//   versions/blobs/<hash>       one file's content, gzip'd; immutable
//   spaces/<spaceId>/…          a person's My files, or something shared (a folder, or one
//                               document): the same kinds of object again — blobs/, versions/ —
//                               under its own prefix
//   keys/seal                   32 random bytes, made the first time something is sealed: what
//                               the database's sealed columns open with (seal.ts)
//
// Nothing public is stored here: public pages are rendered from blobs/. No
// list of files is either: each section's is rows in the D1 database
// (files.ts), where one change is one atomic batch. And nobody is stored
// here: people, their tokens and their invites live in the
// D1 database beside the bucket (schema.ts, members.ts) — a blob store cannot
// hold a UNIQUE email or delete a credential atomically. So do presence and
// leases (presence.ts): a row per device is atomic where one shared object
// read and rewritten with no CAS is not.

import { isBoardsFile } from "../../src/boards";
import { META_SUFFIX, VIEW_SUFFIX } from "../../src/metaFile";

export const WORKSPACE_KEY = "workspace.json";

export const BLOBS_PREFIX = "blobs/";
export const VERSIONS_PREFIX = "versions/";
export const VERSIONS_INDEX_KEY = "versions/index.json";
export const VERSION_SNAPSHOTS_PREFIX = "versions/snapshots/";
export const VERSION_BLOBS_PREFIX = "versions/blobs/";
export const SPACES_PREFIX = "spaces/";
export const SEAL_KEY = "keys/seal";

export const blobKey = (fileId: string, hash: string): string => `${BLOBS_PREFIX}${fileId}/${hash}`;
export const versionSnapshotKey = (id: string): string => `${VERSION_SNAPSHOTS_PREFIX}${id}.json.gz`;
export const versionBlobKey = (hash: string): string => `${VERSION_BLOBS_PREFIX}${hash}`;
/** Everything one space stores. The trailing slash is what keeps `s-1` from covering `s-10`. */
export const spacePrefix = (spaceId: string): string => `${SPACES_PREFIX}${spaceId}/`;
/** The Drive's files, every section's under the one prefix: a key never
 *  names a section, so a move to another copies no byte. */
export const DRIVE_PREFIX = "drive/";
/** Where a Drive version's bytes are, from what its row says holds them
 *  (`stored`, `<file id>/<version id>`). */
export const driveKey = (stored: string): string => `${DRIVE_PREFIX}${stored}`;
/** The larger thumbnail of what a version row names (`stored`): one per
 *  stored object, so a version *Make current* made shares its source's. It
 *  sits outside `drive/`, so that a bucket lock on the files never holds one,
 *  and goes when its object does. */
export const DRIVE_THUMBS_PREFIX = "drive-thumbs/";
export const driveThumbKey = (stored: string): string => `${DRIVE_THUMBS_PREFIX}${stored}`;

/** File, device and workspace ids — what the engine mints. */
export const ID_RE = /^[a-z0-9][a-z0-9_-]{2,63}$/;
/** A space: `p-` a person's My files, `s-` a share — a folder, or one
 *  document. A share's id is minted by the device that makes it. */
export const SPACE_ID_RE = /^[sp]-[a-f0-9]{8}$/;
/** A share's id alone. */
export const SHARE_ID_RE = /^s-[a-f0-9]{8}$/;
/** A person: what a file list's `by`, a space's people, presence and leases
 *  name one by. An email never enters any of them. */
export const MEMBER_ID_RE = /^m-[a-f0-9]{8}$/;
/** An agent: what it signs its changes with. */
export const AGENT_ID_RE = /^a-[a-f0-9]{8}$/;
/** An integration (src/integrations.ts): what the notes it brings in are
 *  signed with. Whose connection brought one in is not said. */
export const INTEGRATION_ID_RE = /^x-[a-z][a-z0-9-]{1,30}$/;
/** What a service calls a connection by (`/api/hooks/<it>`): minted by the
 *  worker, and known to the service and the person who set it up. */
export const HOOK_RE = /^[a-f0-9]{32}$/;
/** A sign-in with a service on its way (granolaSignIn.ts): what the service
 *  hands back to say which. Minted by the worker, good once. */
export const SIGN_IN_RE = /^[a-f0-9]{64}$/;
/** A Drive file's id, a Drive folder's, and a version's, which is also the
 *  upload's that becomes it: minted by the worker. The `d-` alone says a
 *  file id is the Drive's, never a document's (`f-`, `newFileId`). */
export const DRIVE_FILE_ID_RE = /^d-[a-f0-9]{12}$/;
export const DRIVE_FOLDER_ID_RE = /^g-[a-f0-9]{12}$/;
export const DRIVE_VERSION_ID_RE = /^v-[a-f0-9]{16}$/;
/** A comment on a Drive file, and the thread it begins: minted by the worker. */
export const DRIVE_COMMENT_ID_RE = /^c-[a-f0-9]{12}$/;
/** A notification, as its table mints one (schema.ts). */
export const NOTIFICATION_ID_RE = /^n-[a-f0-9]{16}$/;
/** A content address: a hex prefix (16 characters and up) of the blob's sha256. */
export const BLOB_HASH_RE = /^[a-f0-9]{16,64}$/;
/** A mirrored snapshot: the millisecond it was taken, then the device that took it. */
export const SNAPSHOT_ID_RE = /^\d{13}-[a-z0-9][a-z0-9_-]{2,63}$/;
/** The version store's content address: the WHOLE sha256, never a prefix. */
export const VERSION_HASH_RE = /^[a-f0-9]{64}$/;
/** A public page's slug: the one path segment under the domain. */
export const SLUG_RE = /^[a-z0-9][a-z0-9-]{2,63}$/;
/** Slugs the worker's own routes speak for. Several cannot match SLUG_RE
 *  anyway; the set says what is taken. `app` is the browser version's: every
 *  public address starts with a slug, so no page can be anywhere under /app.
 *  Mirrored by the engine (`RESERVED_SLUGS`, engine/src/cloud/manifest.rs),
 *  the app (src/cloud.ts) and the iPhone (Publishing.swift): change all four. */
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

// Crockford's base32: no I, no L, no O, no U — so a code cannot spell a word
// and cannot be mistyped into a different valid one. I and L read back as 1,
// O as 0, which is the whole reason he dropped them.
const CROCKFORD = /^[0-9ABCDEFGHJKMNPQRSTVWXYZ]{20}$/;

/**
 * A code as it is hashed: the twenty Crockford characters, uppercase, no
 * prefix and no dashes. `dkln-K7QM2-9XVR4-8TBHN-3WGYD` and
 * `dkln k7qm2 9xvr4 8tbhn 3wgyd` and the bare twenty all canonicalize to the
 * same string, so a code that survived an autocorrect, a line wrap or a
 * spreadsheet still redeems. Null when it is not a code.
 *
 * `prefix` is the four letters the code announces itself with, uppercase:
 * `DKLN` for an invite, `DKLA` for an agent's login code (agents.ts). A code
 * wearing the other kind's prefix is not a code here — the two are stored in
 * different tables, and saying so at the door beats a lookup that misses.
 *
 * This is a wire contract, not a convenience: the app hashes the canonical
 * form when it mints a code, and the worker hashes the canonical form when it
 * redeems one. The two have to agree character for character.
 */
export function canonicalCode(raw: unknown, prefix: string): string | null {
  if (typeof raw !== "string") return null;
  const bare = raw.trim().toUpperCase().replace(/[^0-9A-Z]/g, "");
  // The prefix only comes off a string long enough to have carried one. (A
  // bare code can never begin with either prefix — L is not in the alphabet
  // — but the length guard says so without depending on that.)
  const body = bare.length === 24 && bare.startsWith(prefix) ? bare.slice(4) : bare;
  const canonical = body.replace(/[IL]/g, "1").replace(/O/g, "0");
  return CROCKFORD.test(canonical) ? canonical : null;
}

/** An invite code as it is hashed (see `canonicalCode`). */
export const normalizeCode = (raw: unknown): string | null => canonicalCode(raw, "DKLN");

/* Caps. The app has matching limits on what it is willing to walk
   (MAX_TREE_DEPTH / MAX_TREE_ENTRIES in src-tauri), so the worker never
   accepts a workspace the app couldn't hold. */
export const MAX_FILE_BYTES = 25 * 1024 * 1024;
/** The most a device sends as one change to a file list (syncFiles.ts). */
export const MAX_CHANGE_BYTES = 4 * 1024 * 1024;
export const MAX_MANIFEST_FILES = 5000;
export const MAX_TOMBSTONES = 10_000;
export const MAX_PUBLIC_ENTRIES = 5000;
export const MAX_PATH_LEN = 1024;
export const MAX_PATH_DEPTH = 12;
export const MAX_NAME_LEN = 80;
/** The longest name a shared folder or document carries: what a disk allows
 *  a file's name to be, less its extension (`MAX_ITEM_NAME_LEN`,
 *  engine/src/cloud/space.rs — change both). */
export const MAX_ITEM_NAME_LEN = 200;
/** An address is allowed to be long; RFC 5321 caps a path at 254 characters. */
export const MAX_EMAIL_LEN = 254;
export const MAX_TITLE_LEN = 300;
export const MAX_DESC_LEN = 600;
/** The most documents one search answers with (search.ts). */
export const SEARCH_LIMIT_MAX = 30;

/** How long a deleted share can be restored (`deleted_at`, schema.ts), and
 *  a deleted Drive file. Here, not in sweep.ts, so the apps' Recently
 *  deleted counts its days from the same number (src/driveWords.ts). */
export const DELETED_KEPT_MS = 30 * 24 * 60 * 60 * 1000;
/** The shortest a beat keeps a device "here", and how long one holds that
 *  says nothing: a beat says how long it holds (`ttl`, presence.ts), clamped
 *  to these two. */
export const PRESENCE_TTL_MS = 90_000;
/** The longest: a device polling seldom (idle, in the background) stays
 *  listed as around, and one that quit without saying so drops out within
 *  this. */
export const MAX_PRESENCE_TTL_MS = 15 * 60_000;
/* The version store's caps. A snapshot is a gzip'd map of the whole
   workspace, so it is bounded by the manifest's own file ceiling; a version
   blob is one file and gets the same cap as a synced one. */
export const MAX_VERSIONS_INDEX_BYTES = 1024 * 1024;
export const MAX_VERSION_SNAPSHOT_BYTES = 4 * 1024 * 1024;
export const MAX_VERSION_BLOB_BYTES = MAX_FILE_BYTES;
export const MAX_VERSION_SNAPSHOTS = 2000;

/** What a document's name ends in: markdown or html. Lowercased ASCII-only,
 *  as the engine lowercases it (`DOCUMENT_SUFFIXES`, engine/src/lib.rs —
 *  change both). */
const DOCUMENT_SUFFIXES = [".md", ".markdown", ".mdown", ".mkd", ".html"] as const;

/** What a file's name has to end in for Doklin to sync it: a document, a
 *  document's comments (`<stem>.meta.jsonl`), or a note's custom view
 *  (`<stem>.view`). */
const SYNCED_SUFFIXES = [...DOCUMENT_SUFFIXES, META_SUFFIX, VIEW_SUFFIX] as const;

const endsIn = (path: string, suffixes: readonly string[]): boolean => {
  const name = path.slice(path.lastIndexOf("/") + 1).replace(/[A-Z]/g, (c) => c.toLowerCase());
  return suffixes.some((suffix) => name.length > suffix.length && name.endsWith(suffix));
};

/**
 * Whether Doklin syncs the file at `path`: a document, a document's
 * comments, a note's view, or a folder's `boards.json` (src/boards.ts), named exactly that
 * in any case. Everything else — a picture, a PDF, a script an agent wrote,
 * a cloned repository's sources — stays on its device: no change of a file
 * list may name one (manifest.ts), and the document API and the public
 * pages never see one (workspace.ts). Mirrored by the engine (`syncs`,
 * engine/src/lib.rs): change both. A `boards.json` is never a document:
 * only the apps read it, and no agent surface shows it (documents.ts).
 */
export function syncs(path: string): boolean {
  return isBoardsFile(path) || endsIn(path, SYNCED_SUFFIXES);
}

/** Whether the file at `path` is a document: a markdown or an html file. Of
 *  the files that sync, only a document has a page; a sidecar and a view are
 *  its document's, and `boards.json` its folder's (`is_document`,
 *  engine/src/lib.rs — change both). */
export const isDocument = (path: string): boolean => endsIn(path, DOCUMENT_SUFFIXES);

/** What each kind of file that syncs is stored as. */
const CONTENT_TYPES: Record<string, string> = {
  md: "text/markdown; charset=utf-8",
  markdown: "text/markdown; charset=utf-8",
  mdown: "text/markdown; charset=utf-8",
  mkd: "text/markdown; charset=utf-8",
  html: "text/html; charset=utf-8",
  json: "application/json",
  jsonl: "application/json",
  view: "text/plain; charset=utf-8",
};

/** What a blob is stored as — the engine's own table (`content_type_for`, scan.rs). */
export const contentTypeOf = (path: string): string =>
  CONTENT_TYPES[path.slice(path.lastIndexOf(".") + 1).toLowerCase()] ?? "application/octet-stream";

/** What a path outside `syncs` is told, wherever it is refused. */
export const UNSYNCED_SENTENCE = "Doklin syncs markdown and html documents only";

/** A path relative to the workspace root: forward slashes, no traversal, bounded depth and length. */
export function validPath(p: unknown): p is string {
  if (typeof p !== "string" || p.length === 0 || p.length > MAX_PATH_LEN) return false;
  if (p.includes("\0") || p.includes("\\")) return false;
  const segs = p.split("/");
  if (segs.length > MAX_PATH_DEPTH) return false;
  return segs.every((seg) => seg.length > 0 && seg !== "." && seg !== "..");
}

/** A human-facing name, trimmed and capped — the fallback when blank or not a string. */
export function validName(raw: unknown, fallback: string): string {
  const name = typeof raw === "string" ? raw.trim().slice(0, MAX_NAME_LEN) : "";
  return name || fallback;
}


/** The folders a workspace's three headings are at: on disk, in a browser,
 *  and in every path an agent types. `Library` is everyone's; `My files` the
 *  person's own; `Shared with me` holds what others shared with them, each
 *  item under its own name. Mirrored by the engine (`LIBRARY_DIR`,
 *  `MY_FILES_DIR`, `SHARED_DIR`, engine/src/cloud/space.rs), the app
 *  (`SECTION_DIRS`, src/cloud.ts) and the iPhone (`TreeModel`,
 *  ios/DoklinKit/Sources/DoklinKit/Models/Tree.swift): change all four. */
export const LIBRARY_FOLDER = "Library";
export const MY_FILES_FOLDER = "My files";
export const SHARED_FOLDER = "Shared with me";

/** The names no private library carries, lower-cased: the three headings
 *  its folder sits beside, and the two an older Doklin had there (`RENAMED`,
 *  agentPlace.ts). A path's first folder is one of these or a private
 *  library, and never both. A browser places a library by this list
 *  (`settle`, src/web/workspace.ts); the engine has its own (`RESERVED_TOPS`,
 *  engine/src/cloud/space.rs): change both. */
export const RESERVED_TOPS: ReadonlySet<string> = new Set(
  [LIBRARY_FOLDER, MY_FILES_FOLDER, SHARED_FOLDER, "Private", "Restricted"].map((name) => name.toLowerCase()),
);

/** What a path in the Drive starts with where it stands alone (*Copy path*):
 *  `drive:Library/Brand/logo.svg`. Documents and the Drive have folders of
 *  one name in the same sections, so the path by itself does not say which
 *  is meant. No section's name holds a colon (`validItemName`), so no
 *  document's path starts with it. A Drive command takes a path with it and
 *  without (`inDrive`); every other answers that it is the Drive's. */
export const DRIVE_PATH = "drive:";

/** A path said to be the Drive's, without what says so: null for one that
 *  does not say it. */
export const inDrive = (path: string): string | null =>
  path.slice(0, DRIVE_PATH.length).toLowerCase() === DRIVE_PATH ? path.slice(DRIVE_PATH.length).replace(/^\/+/, "") : null;

/** A name a shared folder or document can carry on a disk: one path segment,
 *  trimmed and capped, not hidden. Null when it is not one. */
export function validItemName(raw: unknown): string | null {
  const name = typeof raw === "string" ? raw.trim() : "";
  if ([...name].length > MAX_ITEM_NAME_LEN || name.includes("/") || name.includes(":") || name.startsWith(".")) return null;
  return validPath(name) ? name : null;
}
