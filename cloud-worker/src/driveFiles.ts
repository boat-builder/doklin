// The Drive's rows: a section's folders and files, their versions and what
// each person has seen of them. Every read here is of the rows it asks
// about and every change one batch, guarded in the batch by what it was made
// over (`guard_fail`, schema.ts): a name another took meanwhile, a folder
// that moved or a version that came in is a refusal, never a second row.
//
// Nothing here touches the bucket: an upload does (driveUploads.ts), a
// download (driveBytes.ts) and the sweep (driveSweep.ts). Deleting and
// restoring are driveDeleted.ts, a move to another section driveMoves.ts.

import { AGAIN_MS } from "./changes";
import { Refusal } from "./commit";
import { randomHex } from "./crypto";
import { THUMB_COLS, copyWrite, thumbOf, type ThumbCols } from "./driveThumbs";
import { textRow } from "./driveTags";
import { extOf, typeOf } from "./driveTypes";
import { failedOn } from "./files";
import { LIBRARY_FOLDER, MAX_ITEM_NAME_LEN, MAX_PATH_DEPTH, MAX_PATH_LEN, MY_FILES_FOLDER, validItemName } from "./layout";
import { DRIVE_MAX_FOLDERS, DRIVE_PAGE_ROWS } from "./limits";
import type { DriveCurrent, DriveFile, DriveFolder, DriveTag, DriveVersion } from "./wire";
import { noteTagOf, type TagDef } from "../../src/tags";

/** A section's Drive: `space` is "" for Library, `name` what its top goes by.
 *  A Drive share's (driveShares.ts) says it is one (`shared`), and a shared
 *  file's names its one file (`file`): for an agent, whose paths name that
 *  file by the share's own path, `name` is that path. */
export type DriveSection = { space: string; name: string; shared?: true; file?: string };

/** What a shared file is told of anything but its one file. */
export const ONE_FILE = "A shared file holds that one file and nothing else.";

/** What a folder that holds a Drive share is told of a delete or a move to
 *  another section (`drive_guard`). */
export const holdsShared = (name: string): Refusal =>
  new Refusal(409, `${name} holds something shared. Stop sharing it or move it out first.`, { code: "shared" });

/** What the one file of a shared file is told of a delete or a move to
 *  another section: those are the share's. */
export const sharedOnItsOwn = (name: string): Refusal =>
  new Refusal(409, `${name} is shared on its own: delete or move the share, or leave it.`, { code: "shared" });

/** Library's Drive, which everyone here can open. */
export const LIBRARY_DRIVE: DriveSection = { space: "", name: LIBRARY_FOLDER };

/** Who is asking: `id` signs what they change (a member's id, or an
 *  agent's); `person` is whose *seen* it is, null for an agent, which has
 *  none; `tags` the workspace's tag list, which a file's rows of `tags` are
 *  shown by (`toFile`): read once a request, by whatever answers a file. */
export type DriveCaller = { id: string; person: string | null; tags: readonly TagDef[] };

/** Somebody the worker reads rows for, who is answered no file. */
export const NOBODY: DriveCaller = { id: "", person: null, tags: [] };

/** A folder on the way from a section's top to something, nearest last. */
export type Crumb = { id: string; name: string };

export const notFound = (): Refusal => new Refusal(404, "not found");

const NAME_RULE = `A name in the Drive is one a file can carry: no slashes or colons, not starting with a dot, and at most ${MAX_ITEM_NAME_LEN} characters.`;
const TOO_DEEP = `That is too deep: a path in the Drive has at most ${MAX_PATH_DEPTH} names, the file's among them.`;
const TOO_LONG = `That path is too long: a path in the Drive has at most ${MAX_PATH_LEN.toLocaleString("en-US")} characters.`;
export const TOO_MANY_FOLDERS = `A section's Drive holds ${DRIVE_MAX_FOLDERS.toLocaleString("en-US")} folders at most.`;
const INTO_ITSELF = "A folder cannot be moved into itself.";

/** What a name is the same by: lower-cased as JavaScript does it, as a
 *  document's `path_key` is. */
export const keyOf = (name: string): string => name.toLowerCase();

/** A name the Drive takes, or the refusal that says the rule. */
export function nameOf(raw: unknown): string | Refusal {
  return validItemName(raw) ?? new Refusal(400, NAME_RULE);
}

export const newDriveFileId = (): string => `d-${randomHex(6)}`;
export const newFolderId = (): string => `g-${randomHex(6)}`;
export const newVersionId = (): string => `v-${randomHex(8)}`;

/* ---------- Rows ---------- */

export type FolderRow = {
  id: string;
  parent: string;
  name: string;
  name_key: string;
  by_id: string;
  at: number;
  placed_by: string;
  placed_at: number;
  deleted_at: number | null;
  deleted_by: string | null;
  /** How it was deleted: "" itself, else the folder whose delete took it. */
  deleted_with: string | null;
};

export type FileRow = {
  space_id: string;
  id: string;
  folder: string;
  name: string;
  name_key: string;
  ext: string;
  n: number;
  version_id: string;
  size: number;
  sha256: string;
  by_id: string;
  at: number;
  created_by: string;
  created_at: number;
  description: string;
  placed_by: string;
  placed_at: number;
  deleted_at: number | null;
  deleted_by: string | null;
  deleted_with: string | null;
  /** The newest version the person asking saw; null when none, and for an agent. */
  seen: number | null;
  /** Its comment threads not resolved, where the row was read with them (`FILE_READ`). */
  threads?: number;
  /** Its rows of `tags`, as JSON [[name, value, member]] (`TAGS_COL`); absent
   *  where the row was not read with them, as a file just made has none. */
  tags?: string | null;
} & ThumbCols;

export type VersionRow = {
  id: string;
  n: number;
  size: number;
  sha256: string;
  stored: string;
  by_id: string;
  at: number;
  made_from: number | null;
} & ThumbCols;

export const FOLDER_COLS = "id, parent, name, name_key, by_id, at, placed_by, placed_at, deleted_at, deleted_by, deleted_with";

/** A file's rows of the `tags` table, for `drive_files f`: what `toFile`
 *  shows by the list. A file's tags are these rows themselves
 *  (docs/drive-plan.md, *D1*). */
export const TAGS_COL = `(SELECT json_group_array(json_array(g.name, g.value, g.member)) FROM tags g
            WHERE g.space_id = f.space_id AND g.fid = f.id) AS tags`;

/** A file's row with what its asker saw of it: ?1 the section, ?2 the person
 *  ('' for an agent, whom no row names). */
export const FILE_READ = `SELECT f.space_id, f.id, f.folder, f.name, f.name_key, f.ext, f.n, f.version_id, f.size, f.sha256, f.by_id, f.at,
          f.created_by, f.created_at, f.description, f.placed_by, f.placed_at, f.deleted_at, f.deleted_by, f.deleted_with, s.n AS seen,
          (SELECT COUNT(*) FROM drive_comments c INDEXED BY drive_comments_thread
            WHERE c.space_id = f.space_id AND c.file = f.id AND c.id = c.thread AND c.resolved_at IS NULL) AS threads,
          ${TAGS_COL}, ${THUMB_COLS}
     FROM drive_files f
     LEFT JOIN drive_seen s ON s.member_id = ?2 AND s.space_id = f.space_id AND s.file = f.id
     LEFT JOIN drive_thumbs t ON t.space_id = f.space_id AND t.version = f.version_id`;

/** `FILE_READ`, by the index named: for what is read of deleted files,
 *  whose indexes the planner does not pick over the section's own. */
export const fileReadBy = (index: "drive_files_deleted" | "drive_files_gone"): string =>
  FILE_READ.replace("FROM drive_files f", `FROM drive_files f INDEXED BY ${index}`);

/** A version's row with its thumbnail's, from `drive_versions v`. */
export const VERSION_READ = `SELECT v.id, v.n, v.size, v.sha256, v.stored, v.by_id, v.at, v.made_from, ${THUMB_COLS}
     FROM drive_versions v LEFT JOIN drive_thumbs t ON t.space_id = v.space_id AND t.version = v.id`;

export const toFolder = (r: FolderRow): DriveFolder => ({
  id: r.id,
  parent: r.parent,
  name: r.name,
  by: r.by_id,
  at: r.at,
  ...(r.deleted_at === null ? {} : { deletedAt: r.deleted_at, ...(r.deleted_by === null ? {} : { deletedBy: r.deleted_by }) }),
});

/** A file's rows of `tags` as its tags: the listed ones, in the list's
 *  order, named as the list spells them. A row whose name the list no
 *  longer has is not shown. */
export function tagsOf(raw: string | null | undefined, list: readonly TagDef[]): DriveTag[] {
  if (!raw || list.length === 0) return [];
  let rows: unknown;
  try {
    rows = JSON.parse(raw);
  } catch {
    return [];
  }
  if (!Array.isArray(rows)) return [];
  const held = new Map<string, { value: string; member: string | null }>();
  for (const row of rows) {
    if (!Array.isArray(row) || typeof row[0] !== "string" || typeof row[1] !== "string") continue;
    held.set(row[0], { value: row[1], member: typeof row[2] === "string" ? row[2] : null });
  }
  const out: DriveTag[] = [];
  for (const def of list) {
    const row = held.get(def.name.toLowerCase());
    const tag = row ? noteTagOf(def, row.value) : null;
    if (!row || !tag) continue;
    out.push(def.kind === "person" && row.member ? { ...tag, person: row.member } : tag);
  }
  return out;
}

export function toFile(r: FileRow, caller: DriveCaller): DriveFile {
  const type = typeOf(r.ext);
  return {
    id: r.id,
    space: r.space_id,
    folder: r.folder,
    name: r.name,
    size: r.size,
    type: r.ext,
    kind: type.kind,
    view: type.view,
    version: r.n,
    sha256: r.sha256,
    by: r.by_id,
    at: r.at,
    createdBy: r.created_by,
    createdAt: r.created_at,
    description: r.description,
    tags: tagsOf(r.tags, caller.tags),
    thumb: thumbOf(r.ext, r.size, r),
    ...(caller.person === null ? {} : { seen: r.seen }),
    ...(r.threads ? { threads: Number(r.threads) } : {}),
    ...(r.deleted_at === null ? {} : { deletedAt: r.deleted_at, ...(r.deleted_by === null ? {} : { deletedBy: r.deleted_by }) }),
  };
}

/** A version of a file whose type is `ext`. */
export const toVersion = (r: Omit<VersionRow, "stored">, ext: string): DriveVersion => ({
  id: r.id,
  version: r.n,
  size: r.size,
  sha256: r.sha256,
  by: r.by_id,
  at: r.at,
  ...(r.made_from === null ? {} : { madeFrom: r.made_from }),
  thumb: thumbOf(ext, r.size, r),
});

/* ---------- Reading ---------- */

/** A file by its id, deleted or not; null when the section has none. */
export function fileById(db: D1Database, section: DriveSection, caller: DriveCaller, id: string): Promise<FileRow | null> {
  return db
    .prepare(`${FILE_READ} WHERE f.space_id = ?1 AND f.id = ?3`)
    .bind(section.space, caller.person ?? "", id)
    .first<FileRow>();
}

/** The live file of a name in a folder. */
export function fileByName(db: D1Database, section: DriveSection, caller: DriveCaller, folder: string, name: string): Promise<FileRow | null> {
  return db
    .prepare(`${FILE_READ} WHERE f.space_id = ?1 AND f.folder = ?3 AND f.name_key = ?4 AND f.deleted_at IS NULL`)
    .bind(section.space, caller.person ?? "", folder, keyOf(name))
    .first<FileRow>();
}

/** A folder by its id, deleted or not. */
export function folderById(db: D1Database, section: DriveSection, id: string): Promise<FolderRow | null> {
  return db.prepare(`SELECT ${FOLDER_COLS} FROM drive_folders WHERE space_id = ?1 AND id = ?2`).bind(section.space, id).first<FolderRow>();
}

/** The live folder of a name in a folder. */
export function folderByName(db: D1Database, section: DriveSection, parent: string, name: string): Promise<FolderRow | null> {
  return db
    .prepare(`SELECT ${FOLDER_COLS} FROM drive_folders WHERE space_id = ?1 AND parent = ?2 AND name_key = ?3 AND deleted_at IS NULL`)
    .bind(section.space, parent, keyOf(name))
    .first<FolderRow>();
}

/** A folder and the folders it is in, by their keys, the folder itself
 *  first: no deeper than a path goes, so a loop could not hold it. Here and
 *  in every walk of the tree the join is a CROSS JOIN, which SQLite never
 *  reorders, and a walk down names its index: each step reads the rows of
 *  one folder, never the section's rows against the step's own. */
export const trailRead = (db: D1Database, section: DriveSection, folder: string): D1PreparedStatement =>
  db
    .prepare(
      `WITH RECURSIVE up(id, name, parent, deleted_at, deleted_with, depth) AS (
         SELECT id, name, parent, deleted_at, deleted_with, 0 FROM drive_folders WHERE space_id = ?1 AND id = ?2
         UNION ALL
         SELECT f.id, f.name, f.parent, f.deleted_at, f.deleted_with, up.depth + 1
           FROM up CROSS JOIN drive_folders f ON f.space_id = ?1 AND f.id = up.parent
          WHERE up.depth < ?3
       )
       SELECT id, name, parent, deleted_at, deleted_with FROM up ORDER BY depth DESC`,
    )
    .bind(section.space, folder, MAX_PATH_DEPTH);

export type TrailRow = Crumb & { parent: string; deleted_at: number | null; deleted_with: string | null };

/** Where a folder is: the folders from the section's top down to it, itself
 *  last, and whether all of them are live. "" is the top: nothing, and
 *  live. Null for a folder that is not there. A deleted folder's trail may
 *  start below the top: what it was in moved to another section since. */
export function whereOf(folder: string, rows: readonly TrailRow[]): { trail: Crumb[]; live: boolean } | null {
  if (folder === "") return { trail: [], live: true };
  if (rows.length === 0) return null;
  return { trail: rows.map(({ id, name }) => ({ id, name })), live: rows.every((r) => r.deleted_at === null) };
}

export async function whereIs(db: D1Database, section: DriveSection, folder: string): Promise<{ trail: Crumb[]; live: boolean } | null> {
  if (folder === "") return whereOf(folder, []);
  return whereOf(folder, (await trailRead(db, section, folder).all<TrailRow>()).results);
}

/** The trail of a live folder, or null: one that is not there, and one that
 *  is deleted or under a deleted one, are one answer. */
export async function trailOf(db: D1Database, section: DriveSection, folder: string): Promise<Crumb[] | null> {
  const at = await whereIs(db, section, folder);
  return at?.live ? at.trail : null;
}

/** Why something does not fit under a trail, or null: a folder leaves room
 *  for a file in it. */
export function fitProblem(trail: readonly Crumb[], name: string, kind: "file" | "folder", below = 0): Refusal | null {
  const names = trail.length + 1 + below + (kind === "folder" ? 1 : 0);
  if (names > MAX_PATH_DEPTH) return new Refusal(400, TOO_DEEP);
  const length = trail.reduce((sum, c) => sum + c.name.length + 1, 0) + name.length;
  return length > MAX_PATH_LEN ? new Refusal(400, TOO_LONG) : null;
}

/** Every live folder of a section: its whole tree is one answer. */
export async function listFolders(db: D1Database, section: DriveSection): Promise<DriveFolder[]> {
  const { results } = await db
    .prepare(`SELECT ${FOLDER_COLS} FROM drive_folders WHERE space_id = ?1 AND deleted_at IS NULL ORDER BY parent, name_key`)
    .bind(section.space)
    .all<FolderRow>();
  return results.map(toFolder);
}

/** The live folders directly in one, by name. */
const foldersIn = (db: D1Database, section: DriveSection, parent: string): D1PreparedStatement =>
  db
    .prepare(`SELECT ${FOLDER_COLS} FROM drive_folders WHERE space_id = ?1 AND parent = ?2 AND deleted_at IS NULL ORDER BY name_key`)
    .bind(section.space, parent);

export type Listing = {
  folder: { id: string; name: string; trail: Crumb[] };
  /** On the first page alone. */
  folders?: FolderRow[];
  files: FileRow[];
  next?: string;
};

/**
 * What is directly in a folder ("" the top): its folders, and a page of its
 * files by name. `after` is the page before's `next`: the last name it
 * carried, as names are compared.
 */
export async function listFolder(
  db: D1Database,
  section: DriveSection,
  caller: DriveCaller,
  folder: string,
  after: string | null,
): Promise<Listing | Refusal> {
  const files = db
    .prepare(`${FILE_READ} WHERE f.space_id = ?1 AND f.folder = ?3 AND f.deleted_at IS NULL AND f.name_key > ?4 ORDER BY f.name_key LIMIT ?5`)
    .bind(section.space, caller.person ?? "", folder, after ?? "", DRIVE_PAGE_ROWS + 1);
  // One round trip; the folders ride the first page alone.
  const [trail, page, inside] = await db.batch<TrailRow | FolderRow | FileRow>([
    trailRead(db, section, folder),
    files,
    ...(after === null ? [foldersIn(db, section, folder)] : []),
  ]);
  const at = whereOf(folder, trail.results as TrailRow[]);
  if (!at) return notFound();
  if (!at.live) return listTaken(db, section, caller, trail.results as TrailRow[], after);
  const rows = page.results as FileRow[];
  const more = rows.length > DRIVE_PAGE_ROWS;
  const shown = more ? rows.slice(0, DRIVE_PAGE_ROWS) : rows;
  return {
    folder: { id: folder, name: at.trail.at(-1)?.name ?? section.name, trail: at.trail.slice(0, -1) },
    ...(inside ? { folders: inside.results as FolderRow[] } : {}),
    files: shown,
    ...(more ? { next: shown[shown.length - 1].name_key } : {}),
  };
}

/**
 * What a deleted folder's delete took that is directly in it: the folder is
 * the last of `trail`, and what took it either itself or the folder it was
 * deleted with. What was deleted from it before that is not here: it is in
 * Recently deleted on its own.
 */
async function listTaken(
  db: D1Database,
  section: DriveSection,
  caller: DriveCaller,
  trail: readonly TrailRow[],
  after: string | null,
): Promise<Listing | Refusal> {
  const folder = trail[trail.length - 1];
  if (folder.deleted_with === null) return notFound();
  const took = folder.deleted_with === "" ? folder.id : folder.deleted_with;
  const [page, inside] = await db.batch<FolderRow | FileRow>([
    db
      .prepare(`${fileReadBy("drive_files_gone")} WHERE f.space_id = ?1 AND f.deleted_with = ?3 AND f.folder = ?4 AND f.name_key > ?5 ORDER BY f.name_key LIMIT ?6`)
      .bind(section.space, caller.person ?? "", took, folder.id, after ?? "", DRIVE_PAGE_ROWS + 1),
    ...(after === null
      ? [
          db
            .prepare(`SELECT ${FOLDER_COLS} FROM drive_folders WHERE space_id = ?1 AND deleted_with = ?2 AND parent = ?3 ORDER BY name_key`)
            .bind(section.space, took, folder.id),
        ]
      : []),
  ]);
  const rows = page.results as FileRow[];
  const more = rows.length > DRIVE_PAGE_ROWS;
  const shown = more ? rows.slice(0, DRIVE_PAGE_ROWS) : rows;
  return {
    folder: { id: folder.id, name: folder.name, trail: trail.slice(0, -1).map(({ id, name }) => ({ id, name })) },
    ...(inside ? { folders: inside.results as FolderRow[] } : {}),
    files: shown,
    ...(more ? { next: shown[shown.length - 1].name_key } : {}),
  };
}

/** Every live folder beneath one ("" the top), each with its path from
 *  there, by path. */
export async function foldersBeneath(db: D1Database, section: DriveSection, folder: string): Promise<(FolderRow & { path: string })[]> {
  const { results } = await db
    .prepare(
      `WITH RECURSIVE tree(id, path, key, depth) AS (
         SELECT f.id, f.name, f.name_key, 1 FROM drive_folders f INDEXED BY drive_folders_name WHERE f.space_id = ?1 AND f.parent = ?2 AND f.deleted_at IS NULL
         UNION ALL
         SELECT f.id, tree.path || '/' || f.name, tree.key || '/' || f.name_key, tree.depth + 1
           FROM tree CROSS JOIN drive_folders f INDEXED BY drive_folders_name ON f.space_id = ?1 AND f.parent = tree.id AND f.deleted_at IS NULL
          WHERE tree.depth < ?3
       )
       SELECT ${FOLDER_COLS.split(", ").map((c) => `f.${c}`).join(", ")}, tree.path AS path
         FROM tree CROSS JOIN drive_folders f ON f.space_id = ?1 AND f.id = tree.id
        ORDER BY tree.key`,
    )
    .bind(section.space, folder, MAX_PATH_DEPTH)
    .all<FolderRow & { path: string }>();
  return results;
}

/**
 * A page of every live file in a folder or beneath it, by path: each with
 * the folders between that folder and it (`under`, "" or ending in `/`).
 * A deep listing goes over the folder's whole tree for each page, as a
 * document's does; `offset` is how many files the pages before carried.
 */
export async function filesBeneath(
  db: D1Database,
  section: DriveSection,
  folder: string,
  offset: number,
): Promise<{ files: (FileRow & { under: string })[]; next?: number }> {
  const { results } = await db
    .prepare(
      `WITH RECURSIVE tree(id, path, key, depth) AS (
         SELECT CAST(?2 AS TEXT), '', '', 0
         UNION ALL
         SELECT f.id, tree.path || f.name || '/', tree.key || f.name_key || '/', tree.depth + 1
           FROM tree CROSS JOIN drive_folders f INDEXED BY drive_folders_name ON f.space_id = ?1 AND f.parent = tree.id AND f.deleted_at IS NULL
          WHERE tree.depth < ?3
       )
       SELECT f.space_id, f.id, f.folder, f.name, f.name_key, f.ext, f.n, f.version_id, f.size, f.sha256, f.by_id, f.at,
              f.created_by, f.created_at, f.description, f.placed_by, f.placed_at, f.deleted_at, f.deleted_by, f.deleted_with, NULL AS seen,
              ${TAGS_COL}, ${THUMB_COLS}, tree.path AS under
         FROM tree CROSS JOIN drive_files f INDEXED BY drive_files_name ON f.space_id = ?1 AND f.folder = tree.id AND f.deleted_at IS NULL
              LEFT JOIN drive_thumbs t ON t.space_id = f.space_id AND t.version = f.version_id
        ORDER BY tree.key || f.name_key
        LIMIT ?4 OFFSET ?5`,
    )
    .bind(section.space, folder, MAX_PATH_DEPTH, DRIVE_PAGE_ROWS + 1, offset)
    .all<FileRow & { under: string }>();
  const more = results.length > DRIVE_PAGE_ROWS;
  return { files: more ? results.slice(0, DRIVE_PAGE_ROWS) : results, ...(more ? { next: offset + DRIVE_PAGE_ROWS } : {}) };
}

/** A file's versions, newest first, a page of them: `after` is the page
 *  before's `next`, the last number it carried. */
export async function listVersions(
  db: D1Database,
  section: DriveSection,
  file: Pick<FileRow, "id" | "ext">,
  after: number | null,
  rows = DRIVE_PAGE_ROWS,
): Promise<{ versions: DriveVersion[]; next?: number }> {
  const { results } = await db
    .prepare(`${VERSION_READ} WHERE v.space_id = ?1 AND v.file = ?2 AND v.n < ?3 ORDER BY v.n DESC LIMIT ?4`)
    .bind(section.space, file.id, after ?? Number.MAX_SAFE_INTEGER, rows + 1)
    .all<VersionRow>();
  const shown = results.slice(0, rows);
  return { versions: shown.map((v) => toVersion(v, file.ext)), ...(results.length > rows ? { next: shown[shown.length - 1].n } : {}) };
}

/** One version of a file. */
export function versionOf(db: D1Database, section: DriveSection, file: string, n: number): Promise<VersionRow | null> {
  return db
    .prepare(`${VERSION_READ} WHERE v.space_id = ?1 AND v.file = ?2 AND v.n = ?3`)
    .bind(section.space, file, n)
    .first<VersionRow>();
}

/** The names people and agents go by, for the ids rows are signed with.
 *  Somebody gone has none. */
export async function namesFor(db: D1Database, ids: readonly string[]): Promise<Map<string, string>> {
  const names = new Map<string, string>();
  const distinct = [...new Set(ids)];
  // D1 binds at most 100 values a statement.
  for (let i = 0; i < distinct.length; i += 90) {
    const some = distinct.slice(i, i + 90);
    const marks = some.map((_, k) => `?${k + 1}`).join(", ");
    const { results } = await db
      .prepare(`SELECT id, name FROM members WHERE id IN (${marks}) UNION ALL SELECT id, name FROM agents WHERE id IN (${marks})`)
      .bind(...some)
      .all<{ id: string; name: string }>();
    for (const r of results) names.set(r.id, r.name);
  }
  return names;
}

/** What somebody whose row is gone is called in a sentence. */
export const SOMEBODY = "Somebody";

/** The version a refusal to replace a file names. */
export async function currentOf(db: D1Database, file: FileRow): Promise<DriveCurrent> {
  const byName = (await namesFor(db, [file.by_id])).get(file.by_id) ?? SOMEBODY;
  return { version: file.n, by: file.by_id, byName, at: file.at, size: file.size };
}

/* ---------- Names ---------- */

/** Which guard a Drive batch failed on, from D1's error: a name another row
 *  holds is a `clash` whichever table refused it, and a row that is there
 *  already (a version's number, a file's id) is `stale`. Null for any other
 *  error, which goes up as it is. */
export function driveFailed(e: unknown): "stale" | "clash" | "full" | "shared" | null {
  const failed = failedOn(e);
  if (failed === "stale" || failed === "clash" || failed === "full") return failed;
  const text = e instanceof Error ? e.message : String(e);
  if (/CHECK constraint failed:\s*shared/.test(text)) return "shared";
  if (/UNIQUE constraint failed:\s*drive_(?:files|folders)\.space_id, drive_(?:files\.folder|folders\.parent)/.test(text)) return "clash";
  return /UNIQUE constraint failed:\s*drive_/.test(text) ? "stale" : null;
}

/** A live Drive share sitting in the folder ?2 of the section ?1 under the
 *  name key ?3, but the share ?4: a condition, one point read. */
const SHARE_HOLDS = `EXISTS (SELECT 1 FROM drive_mounts m INDEXED BY drive_mounts_place JOIN spaces s ON s.id = m.space_id
                     WHERE m.parent = ?1 AND m.folder = ?2 AND m.name_key = ?3 AND m.space_id <> ?4 AND s.deleted_at IS NULL)`;

/** Fails its batch (`clash`) when a live folder or file of the folder, or a
 *  Drive share sitting there, holds the name: three point reads. `but` is
 *  the row that may hold it, being the one renamed, or the share. */
export const nameGuard = (db: D1Database, section: DriveSection, folder: string, name: string, but = ""): D1PreparedStatement =>
  db
    .prepare(
      `INSERT INTO guard_fail (clash)
       SELECT 1 WHERE EXISTS (SELECT 1 FROM drive_folders WHERE space_id = ?1 AND parent = ?2 AND name_key = ?3 AND deleted_at IS NULL AND id <> ?4)
                   OR EXISTS (SELECT 1 FROM drive_files WHERE space_id = ?1 AND folder = ?2 AND name_key = ?3 AND deleted_at IS NULL AND id <> ?4)
                   OR ${SHARE_HOLDS}`,
    )
    .bind(section.space, folder, keyOf(name), but);

/** The live Drive share sitting in a folder under a name, when there is one. */
export function shareByName(db: D1Database, section: DriveSection, folder: string, name: string): Promise<{ id: string; name: string } | null> {
  return db
    .prepare(
      `SELECT m.space_id AS id, s.name FROM drive_mounts m INDEXED BY drive_mounts_place JOIN spaces s ON s.id = m.space_id
        WHERE m.parent = ?1 AND m.folder = ?2 AND m.name_key = ?3 AND s.deleted_at IS NULL`,
    )
    .bind(section.space, folder, keyOf(name))
    .first<{ id: string; name: string }>();
}

/** Fails its batch (`stale`) unless the folder is live. The top always is. */
export const folderGuard = (db: D1Database, section: DriveSection, folder: string): D1PreparedStatement[] =>
  folder === ""
    ? []
    : [
        db
          .prepare(
            `INSERT INTO guard_fail (stale)
             SELECT 1 WHERE NOT EXISTS (SELECT 1 FROM drive_folders WHERE space_id = ?1 AND id = ?2 AND deleted_at IS NULL)`,
          )
          .bind(section.space, folder),
      ];

/** The refusal for a name that is taken: what holds it, and where. `here`
 *  for an upload, whose asker is looking at the folder. */
export async function takenRefusal(
  db: D1Database,
  section: DriveSection,
  folder: string,
  name: string,
  where: string | "here",
): Promise<Refusal> {
  const held = await folderByName(db, section, folder, name);
  const file = held ? null : await fileByName(db, section, NOBODY, folder, name);
  const share = held || file ? null : await shareByName(db, section, folder, name);
  const what = held ? "folder" : file ? "file" : share ? "shared item" : "file";
  const called = held?.name ?? file?.name ?? share?.name ?? name;
  return new Refusal(409, `A ${what} named ${called} is already ${where === "here" ? "here" : `in ${where}`}.`, { code: "exists" });
}

/** Whether a live folder or file other than `but` holds a name in a
 *  folder: what a dry run reads, where a change is guarded in its batch. */
export async function heldByAnother(db: D1Database, section: DriveSection, folder: string, name: string, but: string): Promise<boolean> {
  const held =
    (await folderByName(db, section, folder, name))?.id ??
    (await fileByName(db, section, NOBODY, folder, name))?.id ??
    (await shareByName(db, section, folder, name))?.id;
  return held !== undefined && held !== but;
}

/** What a folder is called where a sentence says "in …": its name, or its
 *  section's for the top. */
export const placeName = (section: DriveSection, trail: readonly Crumb[]): string => trail.at(-1)?.name ?? section.name;

/**
 * The first "Keep both" name that is free in a folder: `<stem> 2<.ext>`,
 * then 3… One read of the names that start as it does.
 */
export async function keepBothName(db: D1Database, section: DriveSection, folder: string, name: string): Promise<string> {
  const dot = name.lastIndexOf(".");
  const [stem, ext] = dot <= 0 ? [name, ""] : [name.slice(0, dot), name.slice(dot)];
  const named = (n: number): string => {
    const tail = ` ${n}${ext}`;
    return `${[...stem].slice(0, Math.max(1, MAX_ITEM_NAME_LEN - [...tail].length)).join("")}${tail}`;
  };
  const prefix = keyOf(named(2)).slice(0, -keyOf(`2${ext}`).length);
  const { results } = await db
    .prepare(
      `SELECT name_key FROM drive_files WHERE space_id = ?1 AND folder = ?2 AND deleted_at IS NULL AND name_key >= ?3 AND name_key < ?4
       UNION ALL
       SELECT name_key FROM drive_folders WHERE space_id = ?1 AND parent = ?2 AND deleted_at IS NULL AND name_key >= ?3 AND name_key < ?4
       UNION ALL
       SELECT m.name_key FROM drive_mounts m INDEXED BY drive_mounts_place JOIN spaces s ON s.id = m.space_id
        WHERE m.parent = ?1 AND m.folder = ?2 AND m.name_key >= ?3 AND m.name_key < ?4 AND s.deleted_at IS NULL`,
    )
    .bind(section.space, folder, prefix, `${prefix}￿`)
    .all<{ name_key: string }>();
  const taken = new Set(results.map((r) => r.name_key));
  let n = 2;
  while (taken.has(keyOf(named(n)))) n += 1;
  return named(n);
}

/* ---------- Folders ---------- */

/** Fails its batch (`full`) when `more` folders would be past what a section holds. */
export const foldersGuard = (db: D1Database, section: DriveSection, more: number): D1PreparedStatement =>
  db
    .prepare(
      `INSERT INTO guard_fail (full)
       SELECT 1 WHERE (SELECT COUNT(*) FROM drive_folders INDEXED BY drive_folders_name WHERE space_id = ?1 AND deleted_at IS NULL) + ?2 > ?3`,
    )
    .bind(section.space, more, DRIVE_MAX_FOLDERS);

/** A section's own row, there from its first folder or upload on: what the
 *  sweep and the storage view find a Drive by. */
export const sectionRow = (db: D1Database, section: DriveSection): D1PreparedStatement =>
  db.prepare("INSERT OR IGNORE INTO drive_sections (space_id, bytes, files) VALUES (?1, 0, 0)").bind(section.space);

/**
 * A new folder in `parent` ("" the top). `again`: the request is one sent
 * again, so a folder of that name its caller made a moment ago is the one
 * it made, and is answered.
 */
export async function makeFolder(
  db: D1Database,
  section: DriveSection,
  caller: DriveCaller,
  parent: string,
  rawName: unknown,
  again: boolean,
  now = Date.now(),
): Promise<FolderRow | Refusal> {
  if (section.file !== undefined) return new Refusal(400, ONE_FILE);
  const name = nameOf(rawName);
  if (name instanceof Refusal) return name;
  const trail = await trailOf(db, section, parent);
  if (trail === null) return notFound();
  const unfit = fitProblem(trail, name, "folder");
  if (unfit) return unfit;
  const row: FolderRow = {
    id: newFolderId(),
    parent,
    name,
    name_key: keyOf(name),
    by_id: caller.id,
    at: now,
    placed_by: caller.id,
    placed_at: now,
    deleted_at: null,
    deleted_by: null,
    deleted_with: null,
  };
  try {
    await db.batch([
      foldersGuard(db, section, 1),
      sectionRow(db, section),
      ...folderGuard(db, section, parent),
      nameGuard(db, section, parent, name),
      db
        .prepare(
          `INSERT INTO drive_folders (space_id, id, parent, name, name_key, by_id, at, placed_by, placed_at)
           VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?6, ?7)`,
        )
        .bind(section.space, row.id, parent, name, row.name_key, caller.id, now),
    ]);
  } catch (e) {
    const failed = driveFailed(e);
    if (failed === "full") return new Refusal(400, TOO_MANY_FOLDERS);
    if (failed === "stale") return notFound();
    if (failed !== "clash") throw e;
    const held = await folderByName(db, section, parent, name);
    if (again && held && held.by_id === caller.id && held.at >= now - AGAIN_MS) return held;
    return takenRefusal(db, section, parent, name, placeName(section, trail));
  }
  return row;
}

/** How many folders deep a folder's own tree goes beneath it. */
export async function depthBelow(db: D1Database, section: DriveSection, folder: string): Promise<number> {
  const deepest = await db
    .prepare(
      `WITH RECURSIVE down(id, depth) AS (
         SELECT CAST(?2 AS TEXT), 0
         UNION ALL
         SELECT f.id, down.depth + 1
           FROM down CROSS JOIN drive_folders f INDEXED BY drive_folders_name ON f.space_id = ?1 AND f.parent = down.id AND f.deleted_at IS NULL
          WHERE down.depth < ?3
       )
       SELECT MAX(depth) AS depth FROM down`,
    )
    .bind(section.space, folder, MAX_PATH_DEPTH)
    .first<number>("depth");
  return deepest ?? 0;
}

/**
 * Rename a folder, move it to another folder of its section, or both: the
 * one row. A request that asks for what the row already says is answered
 * with it.
 */
export async function placeFolder(
  db: D1Database,
  section: DriveSection,
  caller: DriveCaller,
  id: string,
  to: { name?: unknown; parent?: string },
  dry = false,
  now = Date.now(),
): Promise<FolderRow | Refusal> {
  const row = await folderById(db, section, id);
  if (!row || row.deleted_at !== null) return notFound();
  const name = to.name === undefined ? row.name : nameOf(to.name);
  if (name instanceof Refusal) return name;
  const parent = to.parent ?? row.parent;
  if (name === row.name && parent === row.parent) return row;
  if (parent === id) return new Refusal(400, INTO_ITSELF);
  const trail = await trailOf(db, section, parent);
  if (trail === null) return notFound();
  if (trail.some((c) => c.id === id)) return new Refusal(400, INTO_ITSELF);
  const unfit = fitProblem(trail, name, "folder", parent === row.parent ? 0 : await depthBelow(db, section, id));
  if (unfit) return unfit;
  const placed: FolderRow = { ...row, parent, name, name_key: keyOf(name), placed_by: caller.id, placed_at: now };
  if (dry) return (await heldByAnother(db, section, parent, name, id)) ? takenRefusal(db, section, parent, name, placeName(section, trail)) : placed;
  try {
    await db.batch([
      // The row as it was read, and its new folder live.
      db
        .prepare(
          `INSERT INTO guard_fail (stale)
           SELECT 1 WHERE NOT EXISTS (SELECT 1 FROM drive_folders WHERE space_id = ?1 AND id = ?2 AND parent = ?3 AND name = ?4 AND deleted_at IS NULL)`,
        )
        .bind(section.space, id, row.parent, row.name),
      ...folderGuard(db, section, parent),
      // Two moves at once must not put each folder in the other.
      db
        .prepare(
          `INSERT INTO guard_fail (stale)
           WITH RECURSIVE up(id, parent, depth) AS (
             SELECT id, parent, 0 FROM drive_folders WHERE space_id = ?1 AND id = ?2
             UNION ALL
             SELECT f.id, f.parent, up.depth + 1 FROM up CROSS JOIN drive_folders f ON f.space_id = ?1 AND f.id = up.parent WHERE up.depth < ?4
           )
           SELECT 1 FROM up WHERE id = ?3 LIMIT 1`,
        )
        .bind(section.space, parent, id, 2 * MAX_PATH_DEPTH),
      nameGuard(db, section, parent, name, id),
      db
        .prepare("UPDATE drive_folders SET parent = ?3, name = ?4, name_key = ?5, placed_by = ?6, placed_at = ?7 WHERE space_id = ?1 AND id = ?2")
        .bind(section.space, id, parent, name, keyOf(name), caller.id, now),
    ]);
  } catch (e) {
    const failed = driveFailed(e);
    if (failed === "clash") return takenRefusal(db, section, parent, name, placeName(section, trail));
    if (failed === "stale") return new Refusal(409, `${row.name} was moved or renamed a moment ago. Look again, then move it.`, { code: "moved_on" });
    throw e;
  }
  return placed;
}

/* ---------- Files ---------- */

/**
 * Rename a file, move it to another folder of its section, or both: the one
 * row, its id and its versions as they were. Its type follows its name.
 */
export async function placeFile(
  db: D1Database,
  section: DriveSection,
  caller: DriveCaller,
  id: string,
  to: { name?: unknown; folder?: string },
  dry = false,
  now = Date.now(),
): Promise<FileRow | Refusal> {
  const row = await fileById(db, section, caller, id);
  if (!row || row.deleted_at !== null) return notFound();
  const name = to.name === undefined ? row.name : nameOf(to.name);
  if (name instanceof Refusal) return name;
  const folder = to.folder ?? row.folder;
  if (name === row.name && folder === row.folder) return row;
  // A shared file's one file stays at its top, and its name is the share's,
  // held where the share sits.
  const one = section.file === id;
  if (one && folder !== "") return new Refusal(400, ONE_FILE);
  const trail = await trailOf(db, section, folder);
  if (trail === null) return notFound();
  const unfit = fitProblem(trail, name, "file");
  if (unfit) return unfit;
  const placed: FileRow = { ...row, folder, name, name_key: keyOf(name), ext: extOf(name), placed_by: caller.id, placed_at: now };
  const taken = (): Promise<Refusal> => (one ? shareTaken(db, section.space, name) : takenRefusal(db, section, folder, name, placeName(section, trail)));
  if (dry) return (one ? await shareNameHeld(db, section.space, name) : await heldByAnother(db, section, folder, name, id)) ? taken() : placed;
  try {
    await db.batch([
      db
        .prepare(
          `INSERT INTO guard_fail (stale)
           SELECT 1 WHERE NOT EXISTS (SELECT 1 FROM drive_files WHERE space_id = ?1 AND id = ?2 AND folder = ?3 AND name = ?4 AND deleted_at IS NULL)`,
        )
        .bind(section.space, id, row.folder, row.name),
      ...folderGuard(db, section, folder),
      nameGuard(db, section, folder, name, id),
      db
        .prepare(
          "UPDATE drive_files SET folder = ?3, name = ?4, name_key = ?5, ext = ?6, placed_by = ?7, placed_at = ?8 WHERE space_id = ?1 AND id = ?2",
        )
        .bind(section.space, id, folder, name, keyOf(name), extOf(name), caller.id, now),
      ...(name === row.name ? [] : [textRow(db, section.space, id, name, row.description)]),
      ...(one ? shareNamed(db, section.space, name) : []),
    ]);
  } catch (e) {
    const failed = driveFailed(e);
    if (failed === "clash") return taken();
    if (failed === "stale") return new Refusal(409, `${row.name} was moved or renamed a moment ago. Look again, then move it.`, { code: "moved_on" });
    throw e;
  }
  return placed;
}

/* ---------- A Drive share's name ---------- */

/** Where a Drive share sits: its parent's Drive, by the name a sentence
 *  gives it, and that Drive's folder. */
export async function shareSpot(db: D1Database, share: string): Promise<{ section: DriveSection; folder: string; item: string } | null> {
  const row = await db
    .prepare(
      `SELECT m.parent, m.folder, m.item, p.kind, p.name FROM drive_mounts m JOIN spaces p ON p.id = m.parent WHERE m.space_id = ?1`,
    )
    .bind(share)
    .first<{ parent: string; folder: string; item: string; kind: string; name: string }>();
  if (!row) return null;
  return { section: { space: row.parent, name: row.kind === "private" ? MY_FILES_FOLDER : row.name }, folder: row.folder, item: row.item };
}

/** Whether something else holds `name` where the share sits. */
export async function shareNameHeld(db: D1Database, share: string, name: string): Promise<boolean> {
  const spot = await shareSpot(db, share);
  return spot !== null && (await heldByAnother(db, spot.section, spot.folder, name, share));
}

/** The refusal for a share's new name that something else holds where it sits. */
export async function shareTaken(db: D1Database, share: string, name: string): Promise<Refusal> {
  const spot = await shareSpot(db, share);
  if (!spot) return notFound();
  const trail = (await trailOf(db, spot.section, spot.folder)) ?? [];
  return takenRefusal(db, spot.section, spot.folder, name, placeName(spot.section, trail));
}

/**
 * What names a Drive share `name`, in the batch that renames it: the name
 * held where it sits (`clash` when something else there holds it), then
 * the share's own name and its key there. A shared file's file is renamed
 * by the batch's caller.
 */
export const shareNamed = (db: D1Database, share: string, name: string): D1PreparedStatement[] => [
  db
    .prepare(
      `INSERT INTO guard_fail (clash)
       SELECT 1 FROM drive_mounts m WHERE m.space_id = ?1 AND (
         EXISTS (SELECT 1 FROM drive_folders f WHERE f.space_id = m.parent AND f.parent = m.folder AND f.name_key = ?2 AND f.deleted_at IS NULL)
         OR EXISTS (SELECT 1 FROM drive_files f WHERE f.space_id = m.parent AND f.folder = m.folder AND f.name_key = ?2 AND f.deleted_at IS NULL)
         OR EXISTS (SELECT 1 FROM drive_mounts o INDEXED BY drive_mounts_place JOIN spaces s ON s.id = o.space_id
                     WHERE o.parent = m.parent AND o.folder = m.folder AND o.name_key = ?2 AND o.space_id <> ?1 AND s.deleted_at IS NULL))`,
    )
    .bind(share, keyOf(name)),
  db.prepare("UPDATE spaces SET name = ?2 WHERE id = ?1").bind(share, name),
  db.prepare("UPDATE drive_mounts SET name_key = ?2 WHERE space_id = ?1").bind(share, keyOf(name)),
];

/** A person's *seen* of a file, moved up to `n` and never back: one
 *  statement of a batch. */
export const seenWrite = (db: D1Database, section: DriveSection, person: string, file: string, n: number): D1PreparedStatement =>
  db
    .prepare(
      `INSERT INTO drive_seen (member_id, space_id, file, n) VALUES (?1, ?2, ?3, ?4)
       ON CONFLICT (member_id, space_id, file) DO UPDATE SET n = MAX(n, excluded.n)`,
    )
    .bind(person, section.space, file, n);

/** A person opened a version of a file. */
export async function markSeen(db: D1Database, section: DriveSection, person: string, file: string, n: number): Promise<Refusal | null> {
  const row = await fileById(db, section, { id: person, person, tags: [] }, file);
  if (!row || row.deleted_at !== null || n > row.n) return notFound();
  await seenWrite(db, section, person, file, n).run();
  return null;
}

/**
 * Make current: an older version's bytes as a new newest version, naming
 * its stored object again. `ifRev` is the current number the history
 * showed. `again`: the request is one sent again, so a newest version its
 * caller made from that one a moment ago is the one it made.
 */
export async function makeCurrent(
  db: D1Database,
  section: DriveSection,
  caller: DriveCaller,
  id: string,
  n: number,
  ifRev: number,
  again: boolean,
  now = Date.now(),
  dry = false,
): Promise<FileRow | Refusal> {
  const row = await fileById(db, section, caller, id);
  if (!row || row.deleted_at !== null) return notFound();
  const movedOn = async (file: FileRow): Promise<Refusal> => {
    const current = await currentOf(db, file);
    return new Refusal(409, `${file.name} moved on: ${current.byName} uploaded version ${current.version}. Look at its versions again.`, {
      code: "moved_on",
      current,
    });
  };
  if (row.n !== ifRev) {
    if (again && row.by_id === caller.id && row.at >= now - AGAIN_MS) {
      const newest = await versionOf(db, section, id, row.n);
      if (newest?.made_from === n) return row;
    }
    return movedOn(row);
  }
  if (n === row.n) return row;
  const from = await versionOf(db, section, id, n);
  if (!from) return notFound();
  const version = newVersionId();
  const made: FileRow = {
    ...row,
    n: row.n + 1,
    version_id: version,
    size: from.size,
    sha256: from.sha256,
    by_id: caller.id,
    at: now,
    seen: caller.person === null ? null : Math.max(row.seen ?? 0, row.n + 1),
    // Its object's thumbnail, as the version it was made from has it.
    thumb_state: from.thumb_state,
    thumb_small: from.thumb_small,
    thumb_w: from.thumb_w,
    thumb_h: from.thumb_h,
  };
  // A dry run: the file as the change would leave it, after the same refusals.
  if (dry) return made;
  try {
    await db.batch([
      db
        .prepare(
          `INSERT INTO guard_fail (stale)
           SELECT 1 WHERE NOT EXISTS (SELECT 1 FROM drive_files WHERE space_id = ?1 AND id = ?2 AND n = ?3 AND deleted_at IS NULL)`,
        )
        .bind(section.space, id, row.n),
      db
        .prepare(
          `INSERT INTO drive_versions (space_id, file, n, id, size, sha256, stored, bytes, by_id, at, made_from)
           VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, 0, ?8, ?9, ?10)`,
        )
        .bind(section.space, id, row.n + 1, version, from.size, from.sha256, from.stored, caller.id, now, n),
      copyWrite(db, section.space, from.id, version),
      db
        .prepare("UPDATE drive_files SET n = ?3, version_id = ?4, size = ?5, sha256 = ?6, by_id = ?7, at = ?8 WHERE space_id = ?1 AND id = ?2")
        .bind(section.space, id, row.n + 1, version, from.size, from.sha256, caller.id, now),
      ...(caller.person === null ? [] : [seenWrite(db, section, caller.person, id, row.n + 1)]),
    ]);
  } catch (e) {
    if (driveFailed(e) !== "stale") throw e;
    const newer = await fileById(db, section, caller, id);
    return newer && newer.deleted_at === null ? movedOn(newer) : notFound();
  }
  return made;
}
