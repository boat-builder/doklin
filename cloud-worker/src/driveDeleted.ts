// Deleting and restoring in the Drive, and Recently deleted.
//
// A delete marks rows and removes nothing: `deleted_at`, `deleted_by`, and
// `deleted_with`, which says how. A file or folder deleted itself carries
// '' and is what Recently deleted lists. A folder's delete marks everything
// live beneath it in the same batch, each row with that folder's id, so the
// folder shows once and its restore brings back exactly what it took. The
// daily sweep removes what was deleted `DELETED_KEPT_MS` ago (driveSweep.ts).
//
// A restore never needs its folder restored first (`remakeAbove`): for each
// folder above the restored thing that is deleted, top down, it takes the
// live folder of that name in that place or makes one. The restored thing
// leaves what it was deleted with, so the deleted folder it came from stays
// in Recently deleted with the rest. An upload that restores a deleted file
// (driveUploads.ts) remakes the folders above it the same way.

import { AGAIN_MS } from "./changes";
import { Refusal } from "./commit";
import {
  NOBODY,
  FOLDER_COLS,
  TOO_MANY_FOLDERS,
  driveFailed,
  fileById,
  fileByName,
  fileReadBy,
  holdsShared,
  fitProblem,
  folderById,
  folderByName,
  folderGuard,
  foldersGuard,
  heldByAnother,
  keepBothName,
  keyOf,
  nameGuard,
  newFolderId,
  notFound,
  sharedOnItsOwn,
  trailRead,
  whereIs,
  type Crumb,
  type DriveCaller,
  type DriveSection,
  type FileRow,
  type FolderRow,
  type TrailRow,
} from "./driveFiles";
import { textRow } from "./driveTags";
import { extOf } from "./driveTypes";
import { DRIVE_FILE_ID_RE, DRIVE_FOLDER_ID_RE, MAX_PATH_DEPTH } from "./layout";
import { DRIVE_MAX_FOLDERS, DRIVE_PAGE_ROWS } from "./limits";

/** How often a restore goes round when its batch finds things changed under it. */
const RESTORE_TRIES = 3;

const busy = (): Refusal => new Refusal(503, "The Drive is busy: this restore lost its turn several times. Ask again.");

/** A live folder and every live folder beneath it, as the rows of a
 *  recursive `sub(id, depth)`: ?1 the section, ?2 the folder, ?3 how deep a
 *  path goes. Each step reads one folder's rows by their index. */
export const LIVE_SUB = `WITH RECURSIVE sub(id, depth) AS (
    SELECT id, 0 FROM drive_folders WHERE space_id = ?1 AND id = ?2 AND deleted_at IS NULL
    UNION ALL
    SELECT f.id, sub.depth + 1
      FROM sub CROSS JOIN drive_folders f INDEXED BY drive_folders_name ON f.space_id = ?1 AND f.parent = sub.id AND f.deleted_at IS NULL
     WHERE sub.depth < ?3)`;

/** Fails its batch (`shared`, `drive_guard`) when a live Drive share sits
 *  in the folder ?2 of the section ?1 or beneath it: nothing that holds a
 *  share is deleted or moved to another section. One read of the mounts by
 *  their place for each folder of the subtree. */
export const shareGuard = (db: D1Database, section: DriveSection, folder: string): D1PreparedStatement =>
  db
    .prepare(
      `${LIVE_SUB}
       INSERT INTO drive_guard (shared)
       SELECT 1 WHERE EXISTS (SELECT 1 FROM sub CROSS JOIN drive_mounts m INDEXED BY drive_mounts_place ON m.parent = ?1 AND m.folder = sub.id
                                JOIN spaces s ON s.id = m.space_id WHERE s.deleted_at IS NULL)`,
    )
    .bind(section.space, folder, MAX_PATH_DEPTH);

/** Whether a live Drive share sits in a folder or beneath it: what a dry
 *  run reads, where a change is guarded in its batch (`shareGuard`). */
export async function holdsShare(db: D1Database, section: DriveSection, folder: string): Promise<boolean> {
  const found = await db
    .prepare(
      `${LIVE_SUB}
       SELECT 1 AS there FROM sub CROSS JOIN drive_mounts m INDEXED BY drive_mounts_place ON m.parent = ?1 AND m.folder = sub.id
         JOIN spaces s ON s.id = m.space_id WHERE s.deleted_at IS NULL LIMIT 1`,
    )
    .bind(section.space, folder, MAX_PATH_DEPTH)
    .first();
  return found !== null;
}

/** A deleted folder and the folders beneath it that the same delete took:
 *  ?1 the section, ?2 the folder, ?3 how deep a path goes, ?4 what took them. */
const TAKEN_SUB = `WITH RECURSIVE sub(id, depth) AS (
    SELECT CAST(?2 AS TEXT), 0
    UNION ALL
    SELECT f.id, sub.depth + 1
      FROM sub CROSS JOIN drive_folders f INDEXED BY drive_folders_gone ON f.space_id = ?1 AND f.deleted_with = ?4 AND f.parent = sub.id
     WHERE sub.depth < ?3)`;

/* ---------- Deleting ---------- */

/**
 * Put a file in Recently deleted. `again`: the request is one sent again, so
 * a file its caller deleted a moment ago is the one it deleted.
 */
export async function deleteFile(
  db: D1Database,
  section: DriveSection,
  caller: DriveCaller,
  id: string,
  again: boolean,
  now = Date.now(),
): Promise<FileRow | Refusal> {
  const row = await fileById(db, section, caller, id);
  if (!row) return notFound();
  if (row.deleted_at !== null) return again && row.deleted_by === caller.id && row.deleted_at >= now - AGAIN_MS ? row : notFound();
  if (section.file === id) return sharedOnItsOwn(row.name);
  const marked = await db
    .prepare("UPDATE drive_files SET deleted_at = ?3, deleted_by = ?4, deleted_with = '' WHERE space_id = ?1 AND id = ?2 AND deleted_at IS NULL")
    .bind(section.space, id, now, caller.id)
    .run();
  if (marked.meta.changes === 0) return notFound();
  return { ...row, deleted_at: now, deleted_by: caller.id, deleted_with: "" };
}

/** How many live files a folder holds, itself and everything beneath it. */
export async function filesWithin(db: D1Database, section: DriveSection, folder: string): Promise<number> {
  const n = await db
    .prepare(
      `${LIVE_SUB}
       SELECT COUNT(*) AS n FROM drive_files INDEXED BY drive_files_name
        WHERE space_id = ?1 AND deleted_at IS NULL AND folder IN (SELECT id FROM sub)`,
    )
    .bind(section.space, folder, MAX_PATH_DEPTH)
    .first<number>("n");
  return n ?? 0;
}

/**
 * Delete a folder with everything in it: one batch marks its files and its
 * folders, each with the folder that took it. Answers how many of each, the
 * folder itself among them.
 */
export async function deleteFolder(
  db: D1Database,
  section: DriveSection,
  caller: DriveCaller,
  id: string,
  again: boolean,
  now = Date.now(),
): Promise<{ folder: FolderRow; folders: number; files: number } | Refusal> {
  const row = await folderById(db, section, id);
  if (!row) return notFound();
  if (row.deleted_at !== null) {
    if (!again || row.deleted_with !== "" || row.deleted_by !== caller.id || row.deleted_at < now - AGAIN_MS) return notFound();
    const took = await db
      .prepare(
        `SELECT (SELECT COUNT(*) FROM drive_folders WHERE space_id = ?1 AND deleted_with = ?2) AS folders,
                (SELECT COUNT(*) FROM drive_files WHERE space_id = ?1 AND deleted_with = ?2) AS files`,
      )
      .bind(section.space, id)
      .first<{ folders: number; files: number }>();
    return { folder: row, folders: (took?.folders ?? 0) + 1, files: took?.files ?? 0 };
  }
  let marked: D1Result[];
  try {
    marked = await db.batch([
      shareGuard(db, section, id),
      db
        .prepare(
          `${LIVE_SUB}
         UPDATE drive_files INDEXED BY drive_files_name SET deleted_at = ?4, deleted_by = ?5, deleted_with = ?2
          WHERE space_id = ?1 AND deleted_at IS NULL AND folder IN (SELECT id FROM sub)`,
        )
        .bind(section.space, id, MAX_PATH_DEPTH, now, caller.id),
      db
        .prepare(
          `${LIVE_SUB}
         UPDATE drive_folders SET deleted_at = ?4, deleted_by = ?5, deleted_with = CASE WHEN id = ?2 THEN '' ELSE ?2 END
          WHERE space_id = ?1 AND id IN (SELECT id FROM sub)`,
        )
        .bind(section.space, id, MAX_PATH_DEPTH, now, caller.id),
    ]);
  } catch (e) {
    if (driveFailed(e) === "shared") return holdsShared(row.name);
    throw e;
  }
  const [, files, folders] = marked;
  if (folders.meta.changes === 0) return notFound();
  return {
    folder: { ...row, deleted_at: now, deleted_by: caller.id, deleted_with: "" },
    folders: folders.meta.changes,
    files: files.meta.changes,
  };
}

/* ---------- Recently deleted ---------- */

/** Where a page of Recently deleted starts: the time and the id of the last
 *  thing the page before carried. */
function cursorOf(after: string | null): { at: number; id: string } | Refusal {
  if (after === null) return { at: Number.MAX_SAFE_INTEGER, id: "~" };
  const m = /^(\d{1,15})\.([dg]-[a-f0-9]{12})$/.exec(after);
  return m ? { at: Number(m[1]), id: m[2] } : new Refusal(400, "after is the next of the page before.");
}

/**
 * A page of a section's Recently deleted, newest first: what was deleted
 * itself, never what a folder's delete took with it.
 */
export async function listDeleted(
  db: D1Database,
  section: DriveSection,
  caller: DriveCaller,
  after: string | null,
): Promise<{ folders: FolderRow[]; files: FileRow[]; next?: string } | Refusal> {
  const from = cursorOf(after);
  if (from instanceof Refusal) return from;
  const [fileRows, folderRows] = await db.batch<FileRow | FolderRow>([
    db
      .prepare(
        `${fileReadBy("drive_files_deleted")} WHERE f.space_id = ?1 AND f.deleted_with = '' AND f.deleted_at <= ?3 AND (f.deleted_at < ?3 OR f.id < ?4)
          ORDER BY f.deleted_at DESC, f.id DESC LIMIT ?5`,
      )
      .bind(section.space, caller.person ?? "", from.at, from.id, DRIVE_PAGE_ROWS + 1),
    db
      .prepare(
        `SELECT ${FOLDER_COLS} FROM drive_folders INDEXED BY drive_folders_deleted
          WHERE space_id = ?1 AND deleted_with = '' AND deleted_at <= ?2 AND (deleted_at < ?2 OR id < ?3)
          ORDER BY deleted_at DESC, id DESC LIMIT ?4`,
      )
      .bind(section.space, from.at, from.id, DRIVE_PAGE_ROWS + 1),
  ]);
  const all = [
    ...(fileRows.results as FileRow[]).map((row) => ({ file: row, folder: null, at: row.deleted_at ?? 0, id: row.id })),
    ...(folderRows.results as FolderRow[]).map((row) => ({ file: null, folder: row, at: row.deleted_at ?? 0, id: row.id })),
  ].sort((a, b) => b.at - a.at || (a.id < b.id ? 1 : -1));
  const shown = all.slice(0, DRIVE_PAGE_ROWS);
  const last = shown[shown.length - 1];
  return {
    folders: shown.flatMap((x) => (x.folder ? [x.folder] : [])),
    files: shown.flatMap((x) => (x.file ? [x.file] : [])),
    ...(all.length > DRIVE_PAGE_ROWS ? { next: `${last.at}.${last.id}` } : {}),
  };
}

/** The folders several folders are in, deleted or not: one round trip. */
export async function trailsOf(db: D1Database, section: DriveSection, folders: readonly string[]): Promise<Map<string, Crumb[]>> {
  const ids = [...new Set(folders)].filter((id) => id !== "");
  const trails = new Map<string, Crumb[]>([["", []]]);
  if (ids.length === 0) return trails;
  const read = await db.batch<TrailRow>(ids.map((id) => trailRead(db, section, id)));
  ids.forEach((id, i) => trails.set(id, read[i].results.map((r) => ({ id: r.id, name: r.name }))));
  return trails;
}

/* ---------- Restoring ---------- */

/** Where a restored thing goes: the live folder it lands in, the folders
 *  down to it, and what its batch writes to get there: the folders it
 *  makes, guarded by the ones it took. */
export type Remade = { folder: string; trail: Crumb[]; made: number; writes: D1PreparedStatement[] };

/**
 * The live folder a thing that was in `folder` comes back to. For each
 * folder above it that is deleted, top down, the live folder of that name
 * in that place, or a new one by the restorer. A folder that is in the
 * section no more (it moved to another one) is passed over: what is left
 * of the way hangs from the top.
 */
export async function remakeAbove(db: D1Database, section: DriveSection, caller: DriveCaller, folder: string, now: number): Promise<Remade> {
  const chain = folder === "" ? [] : (await trailRead(db, section, folder).all<TrailRow>()).results;
  const trail: Crumb[] = [];
  const writes: D1PreparedStatement[] = [];
  let at = "";
  let made = 0;
  for (const above of chain) {
    if (made === 0) {
      if (above.deleted_at === null && above.parent === at) {
        at = above.id;
        trail.push({ id: above.id, name: above.name });
        continue;
      }
      const live = await folderByName(db, section, at, above.name);
      if (live) {
        at = live.id;
        trail.push({ id: live.id, name: live.name });
        continue;
      }
    }
    let name = above.name;
    if (made === 0) {
      // The first one made goes into a folder that is there: a file may hold its name.
      if (await fileByName(db, section, NOBODY, at, name)) name = await keepBothName(db, section, at, name);
      writes.push(...folderGuard(db, section, at), nameGuard(db, section, at, name));
    }
    const id = newFolderId();
    writes.push(
      db
        .prepare(
          `INSERT INTO drive_folders (space_id, id, parent, name, name_key, by_id, at, placed_by, placed_at)
           VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?6, ?7)`,
        )
        .bind(section.space, id, at, name, keyOf(name), caller.id, now),
    );
    at = id;
    trail.push({ id, name });
    made += 1;
  }
  if (made === 0) writes.push(...folderGuard(db, section, at));
  return { folder: at, trail, made, writes };
}

/** What a restore left behind: the deleted folder the restored thing was
 *  taken with, and how many files stay in it. */
export type Rest = { folder: string; files: number };

const restRead = (db: D1Database, section: DriveSection, took: string): D1PreparedStatement =>
  db.prepare("SELECT COUNT(*) AS n FROM drive_files WHERE space_id = ?1 AND deleted_with = ?2").bind(section.space, took);

const countOf = (result: D1Result | undefined): number => Number((result?.results?.[0] as { n?: unknown } | undefined)?.n ?? 0);

export type RestoredFile = { file: FileRow; trail: Crumb[]; renamedFrom?: string; rest?: Rest };

/**
 * Bring a deleted file back where it was, under its name or, when that is
 * taken now, a "Keep both" name. A file that is not deleted is answered as
 * it is. `dry`: what it would do, with nothing done.
 */
export async function restoreFile(
  db: D1Database,
  section: DriveSection,
  caller: DriveCaller,
  id: string,
  dry = false,
  now = Date.now(),
): Promise<RestoredFile | Refusal> {
  for (let round = 0; round < RESTORE_TRIES; round += 1) {
    const row = await fileById(db, section, caller, id);
    if (!row) return notFound();
    if (row.deleted_at === null) return { file: row, trail: (await whereIs(db, section, row.folder))?.trail ?? [] };
    const to = await remakeAbove(db, section, caller, row.folder, now);
    const taken = to.made === 0 && (await heldByAnother(db, section, to.folder, row.name, id));
    const name = taken ? await keepBothName(db, section, to.folder, row.name) : row.name;
    const unfit = fitProblem(to.trail, name, "file");
    if (unfit) return unfit;
    const took = row.deleted_with ? row.deleted_with : null;
    const file: FileRow = {
      ...row,
      folder: to.folder,
      name,
      name_key: keyOf(name),
      ext: extOf(name),
      placed_by: caller.id,
      placed_at: now,
      deleted_at: null,
      deleted_by: null,
      deleted_with: null,
    };
    const answer = (left: number): RestoredFile => ({
      file,
      trail: to.trail,
      ...(name === row.name ? {} : { renamedFrom: row.name }),
      ...(took === null ? {} : { rest: { folder: took, files: left } }),
    });
    if (dry) return answer(took === null ? 0 : countOf(await restRead(db, section, took).all()) - 1);
    try {
      const results = await db.batch([
        db
          .prepare(
            `INSERT INTO guard_fail (stale)
             SELECT 1 WHERE NOT EXISTS (SELECT 1 FROM drive_files WHERE space_id = ?1 AND id = ?2 AND deleted_at = ?3)`,
          )
          .bind(section.space, id, row.deleted_at),
        ...(to.made > 0 ? [foldersGuard(db, section, to.made)] : []),
        ...to.writes,
        nameGuard(db, section, to.folder, name, id),
        db
          .prepare(
            `UPDATE drive_files SET folder = ?3, name = ?4, name_key = ?5, ext = ?6, placed_by = ?7, placed_at = ?8,
                    deleted_at = NULL, deleted_by = NULL, deleted_with = NULL
              WHERE space_id = ?1 AND id = ?2`,
          )
          .bind(section.space, id, to.folder, name, file.name_key, file.ext, caller.id, now),
        ...(name === row.name ? [] : [textRow(db, section.space, id, name, row.description)]),
        ...(took === null ? [] : [restRead(db, section, took)]),
      ]);
      return answer(took === null ? 0 : countOf(results.at(-1)));
    } catch (e) {
      const failed = driveFailed(e);
      if (failed === "full") return new Refusal(400, TOO_MANY_FOLDERS);
      if (failed === null) throw e;
    }
  }
  return busy();
}

export type RestoredFolder = { folder: FolderRow; trail: Crumb[]; restored: { folders: number; files: number }; renamedFrom?: string; rest?: Rest };

/**
 * Bring a deleted folder back with what its delete took: everything beneath
 * it that went with it. A folder taken by another's delete comes back with
 * its own part of that, and the rest stays deleted. A folder that is not
 * deleted is answered as it is.
 */
export async function restoreFolder(
  db: D1Database,
  section: DriveSection,
  caller: DriveCaller,
  id: string,
  dry = false,
  now = Date.now(),
): Promise<RestoredFolder | Refusal> {
  for (let round = 0; round < RESTORE_TRIES; round += 1) {
    const row = await folderById(db, section, id);
    if (!row) return notFound();
    if (row.deleted_at === null || row.deleted_with === null) {
      return { folder: row, trail: (await whereIs(db, section, row.parent))?.trail ?? [], restored: { folders: 0, files: 0 } };
    }
    const took = row.deleted_with === "" ? row.id : row.deleted_with;
    const to = await remakeAbove(db, section, caller, row.parent, now);
    const taken = to.made === 0 && (await heldByAnother(db, section, to.folder, row.name, id));
    const name = taken ? await keepBothName(db, section, to.folder, row.name) : row.name;
    const unfit = fitProblem(to.trail, name, "folder");
    if (unfit) return unfit;
    const folder: FolderRow = {
      ...row,
      parent: to.folder,
      name,
      name_key: keyOf(name),
      placed_by: caller.id,
      placed_at: now,
      deleted_at: null,
      deleted_by: null,
      deleted_with: null,
    };
    const answer = (folders: number, files: number, left: number): RestoredFolder => ({
      folder,
      trail: to.trail,
      restored: { folders, files },
      ...(name === row.name ? {} : { renamedFrom: row.name }),
      ...(took === row.id ? {} : { rest: { folder: took, files: left } }),
    });
    const sub = [section.space, id, MAX_PATH_DEPTH, took] as const;
    if (dry) {
      const would = await db
        .prepare(
          `${TAKEN_SUB}
           SELECT (SELECT COUNT(*) FROM sub) AS folders,
                  (SELECT COUNT(*) FROM drive_files INDEXED BY drive_files_gone
                    WHERE space_id = ?1 AND deleted_with = ?4 AND folder IN (SELECT id FROM sub)) AS files,
                  (SELECT COUNT(*) FROM drive_files WHERE space_id = ?1 AND deleted_with = ?4) AS every`,
        )
        .bind(...sub)
        .first<{ folders: number; files: number; every: number }>();
      return answer(would?.folders ?? 1, would?.files ?? 0, (would?.every ?? 0) - (would?.files ?? 0));
    }
    try {
      const results = await db.batch([
        db
          .prepare(
            `INSERT INTO guard_fail (stale)
             SELECT 1 WHERE NOT EXISTS (SELECT 1 FROM drive_folders WHERE space_id = ?1 AND id = ?2 AND deleted_at = ?3)`,
          )
          .bind(section.space, id, row.deleted_at),
        // The folders that come back, and the ones made above them, within what a section holds.
        db
          .prepare(
            `${TAKEN_SUB}
             INSERT INTO guard_fail (full)
             SELECT 1 WHERE (SELECT COUNT(*) FROM drive_folders INDEXED BY drive_folders_name WHERE space_id = ?1 AND deleted_at IS NULL)
                            + (SELECT COUNT(*) FROM sub) + ?5 > ?6`,
          )
          .bind(...sub, to.made, DRIVE_MAX_FOLDERS),
        ...to.writes,
        nameGuard(db, section, to.folder, name, id),
        db
          .prepare(
            `${TAKEN_SUB}
             UPDATE drive_files INDEXED BY drive_files_gone SET deleted_at = NULL, deleted_by = NULL, deleted_with = NULL
              WHERE space_id = ?1 AND deleted_with = ?4 AND folder IN (SELECT id FROM sub)`,
          )
          .bind(...sub),
        db
          .prepare(
            `${TAKEN_SUB}
             UPDATE drive_folders SET deleted_at = NULL, deleted_by = NULL, deleted_with = NULL
              WHERE space_id = ?1 AND id IN (SELECT id FROM sub WHERE depth > 0) AND deleted_with = ?4`,
          )
          .bind(...sub),
        db
          .prepare(
            `UPDATE drive_folders SET parent = ?3, name = ?4, name_key = ?5, placed_by = ?6, placed_at = ?7,
                    deleted_at = NULL, deleted_by = NULL, deleted_with = NULL
              WHERE space_id = ?1 AND id = ?2`,
          )
          .bind(section.space, id, to.folder, name, folder.name_key, caller.id, now),
        restRead(db, section, took),
      ]);
      const [files, folders] = [results.at(-4), results.at(-3)];
      return answer((folders?.meta.changes ?? 0) + 1, files?.meta.changes ?? 0, countOf(results.at(-1)));
    } catch (e) {
      const failed = driveFailed(e);
      if (failed === "full") return new Refusal(400, TOO_MANY_FOLDERS);
      if (failed === null) throw e;
    }
  }
  return busy();
}

/** Restore whatever an id names: a file's (`d-`) or a folder's (`g-`). */
export async function restoreById(
  db: D1Database,
  section: DriveSection,
  caller: DriveCaller,
  id: string,
  dry = false,
): Promise<({ kind: "file" } & RestoredFile) | ({ kind: "folder" } & RestoredFolder) | Refusal> {
  if (DRIVE_FILE_ID_RE.test(id)) {
    const file = await restoreFile(db, section, caller, id, dry);
    return file instanceof Refusal ? file : { kind: "file", ...file };
  }
  if (!DRIVE_FOLDER_ID_RE.test(id)) return notFound();
  const folder = await restoreFolder(db, section, caller, id, dry);
  return folder instanceof Refusal ? folder : { kind: "folder", ...folder };
}

/* ---------- By path ---------- */

/** A deleted file or folder a path names. */
export type Gone = { kind: "file"; file: FileRow } | { kind: "folder"; folder: FolderRow };

/**
 * The newest deleted thing that had a path: its names from the section's
 * top. A name on the way is the live folder of that name, else the newest
 * deleted one; the last is a deleted file or folder, whether it was deleted
 * itself or a folder's delete took it.
 */
export async function findDeleted(db: D1Database, section: DriveSection, caller: DriveCaller, names: readonly string[]): Promise<Gone | null> {
  let at = "";
  /** What took the folder the walk is in: "" while it is in live folders. */
  let took = "";
  const goneFolder = (parent: string, name: string): Promise<FolderRow | null> =>
    db
      .prepare(
        `SELECT ${FOLDER_COLS} FROM drive_folders INDEXED BY drive_folders_gone
          WHERE space_id = ?1 AND deleted_with IN ('', ?2) AND parent = ?3 AND name_key = ?4
          ORDER BY deleted_at DESC LIMIT 1`,
      )
      .bind(section.space, took, parent, keyOf(name))
      .first<FolderRow>();
  for (const name of names.slice(0, -1)) {
    const live = took === "" ? await folderByName(db, section, at, name) : null;
    const folder = live ?? (await goneFolder(at, name));
    if (!folder) return null;
    at = folder.id;
    if (folder.deleted_with === "") took = folder.id;
  }
  const last = names[names.length - 1];
  const file = await db
    .prepare(
      `${fileReadBy("drive_files_gone")} WHERE f.space_id = ?1 AND f.deleted_with IN ('', ?3) AND f.folder = ?4 AND f.name_key = ?5
        ORDER BY f.deleted_at DESC LIMIT 1`,
    )
    .bind(section.space, caller.person ?? "", took, at, keyOf(last))
    .first<FileRow>();
  const folder = await goneFolder(at, last);
  if (file && (!folder || (file.deleted_at ?? 0) >= (folder.deleted_at ?? 0))) return { kind: "file", file };
  return folder ? { kind: "folder", folder } : null;
}
