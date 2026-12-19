// A move to another section of the Drive: one batch of rows and no byte. A
// Drive key never names a section (layout.ts), so what moves is the file's
// row and what hangs on it: its versions, thumbnails, comments, *seen* rows
// and links take the other section, and both sections' `bytes` and `files`
// change. The id stays. A folder goes with every live folder and file
// beneath it, by the same statements over its subtree; what was deleted
// from it stays in the Recently deleted of the section it was deleted in.
//
// A name taken where it goes is refused before anything changes. Whether
// the caller can open the two sections is the route's to ask (the gate).

import { Refusal } from "./commit";
import { LIVE_SUB, holdsShare, shareGuard } from "./driveDeleted";
import {
  ONE_FILE,
  TOO_MANY_FOLDERS,
  depthBelow,
  driveFailed,
  fileById,
  fitProblem,
  folderById,
  folderGuard,
  heldByAnother,
  holdsShared,
  keyOf,
  nameGuard,
  nameOf,
  notFound,
  placeFile,
  placeFolder,
  placeName,
  sharedOnItsOwn,
  takenRefusal,
  trailOf,
  type DriveCaller,
  type DriveSection,
  type FileRow,
  type FolderRow,
} from "./driveFiles";
import { rowsMoved, rowsMovedWith, textRow } from "./driveTags";
import { extOf } from "./driveTypes";
import { MAX_PATH_DEPTH } from "./layout";
import { DRIVE_MAX_FOLDERS } from "./limits";

const movedOn = (name: string): Refusal =>
  new Refusal(409, `${name} was moved or renamed a moment ago. Look again, then move it.`, { code: "moved_on" });

/** The tables whose rows are a file's, each read by its index on `(space_id, file)`. */
export const BY_FILE = [
  "drive_versions",
  "drive_comments INDEXED BY drive_comments_thread",
  "drive_seen INDEXED BY drive_seen_file",
  "drive_links INDEXED BY drive_links_file",
] as const;

/**
 * Move a file to a folder of another section ("" its top), under its name
 * or `to.name`. A file that is there already is answered where it is: the
 * rows say the move was made.
 */
export async function moveFile(
  db: D1Database,
  from: DriveSection,
  to: DriveSection,
  caller: DriveCaller,
  id: string,
  dest: { folder: string; name?: unknown },
  dry = false,
  now = Date.now(),
): Promise<FileRow | Refusal> {
  if (from.space === to.space) return placeFile(db, from, caller, id, dest, dry, now);
  const row = await fileById(db, from, caller, id);
  if (!row || row.deleted_at !== null) {
    const there = row ? null : await fileById(db, to, caller, id);
    return there && there.deleted_at === null && there.folder === dest.folder ? there : notFound();
  }
  if (from.file === id) return sharedOnItsOwn(row.name);
  if (to.file !== undefined) return new Refusal(400, ONE_FILE);
  const name = dest.name === undefined ? row.name : nameOf(dest.name);
  if (name instanceof Refusal) return name;
  const trail = await trailOf(db, to, dest.folder);
  if (trail === null) return notFound();
  const unfit = fitProblem(trail, name, "file");
  if (unfit) return unfit;
  const taken = (): Promise<Refusal> => takenRefusal(db, to, dest.folder, name, placeName(to, trail));
  const moved: FileRow = {
    ...row,
    space_id: to.space,
    folder: dest.folder,
    name,
    name_key: keyOf(name),
    ext: extOf(name),
    placed_by: caller.id,
    placed_at: now,
  };
  if (dry) return (await heldByAnother(db, to, dest.folder, name, id)) ? taken() : moved;
  const bytes = "(SELECT COALESCE(SUM(bytes), 0) FROM drive_versions WHERE space_id = ?1 AND file = ?2)";
  try {
    await db.batch([
      db
        .prepare(
          `INSERT INTO guard_fail (stale)
           SELECT 1 WHERE NOT EXISTS (SELECT 1 FROM drive_files WHERE space_id = ?1 AND id = ?2 AND folder = ?3 AND name = ?4 AND deleted_at IS NULL)`,
        )
        .bind(from.space, id, row.folder, row.name),
      ...folderGuard(db, to, dest.folder),
      nameGuard(db, to, dest.folder, name),
      // The two sections' sums first: they read the versions where they still are.
      db
        .prepare(
          `INSERT INTO drive_sections (space_id, bytes, files) SELECT ?3, ${bytes}, 1 WHERE true
           ON CONFLICT (space_id) DO UPDATE SET bytes = bytes + excluded.bytes, files = files + 1`,
        )
        .bind(from.space, id, to.space),
      db.prepare(`UPDATE drive_sections SET bytes = bytes - ${bytes}, files = files - 1 WHERE space_id = ?1`).bind(from.space, id),
      db
        .prepare(
          `UPDATE drive_thumbs SET space_id = ?3
            WHERE space_id = ?1 AND version IN (SELECT id FROM drive_versions WHERE space_id = ?1 AND file = ?2)`,
        )
        .bind(from.space, id, to.space),
      ...BY_FILE.map((table) => db.prepare(`UPDATE ${table} SET space_id = ?3 WHERE space_id = ?1 AND file = ?2`).bind(from.space, id, to.space)),
      ...rowsMoved(db, from.space, to.space, JSON.stringify([id])),
      ...(name === row.name ? [] : [textRow(db, to.space, id, name, row.description)]),
      db
        .prepare(
          `UPDATE drive_files SET space_id = ?3, folder = ?4, name = ?5, name_key = ?6, ext = ?7, placed_by = ?8, placed_at = ?9
            WHERE space_id = ?1 AND id = ?2`,
        )
        .bind(from.space, id, to.space, dest.folder, name, moved.name_key, moved.ext, caller.id, now),
    ]);
  } catch (e) {
    const failed = driveFailed(e);
    if (failed === "clash") return taken();
    if (failed === "stale") return movedOn(row.name);
    throw e;
  }
  return moved;
}

/** The live files in a folder and beneath it, beside `LIVE_SUB`'s folders,
 *  as the rows of `moved(id)`. */
const MOVED = `${LIVE_SUB},
  moved(id) AS (
    SELECT f.id FROM drive_files f INDEXED BY drive_files_name
     WHERE f.space_id = ?1 AND f.deleted_at IS NULL AND f.folder IN (SELECT id FROM sub))`;

/**
 * Move a folder, with every live folder and file beneath it, to a folder of
 * another section ("" its top), under its name or `to.name`. One that is
 * there already is answered where it is.
 */
export async function moveFolder(
  db: D1Database,
  from: DriveSection,
  to: DriveSection,
  caller: DriveCaller,
  id: string,
  dest: { parent: string; name?: unknown },
  dry = false,
  now = Date.now(),
): Promise<FolderRow | Refusal> {
  if (from.space === to.space) return placeFolder(db, from, caller, id, dest, dry, now);
  const row = await folderById(db, from, id);
  if (!row || row.deleted_at !== null) {
    const there = row ? null : await folderById(db, to, id);
    return there && there.deleted_at === null && there.parent === dest.parent ? there : notFound();
  }
  if (to.file !== undefined) return new Refusal(400, ONE_FILE);
  const name = dest.name === undefined ? row.name : nameOf(dest.name);
  if (name instanceof Refusal) return name;
  const trail = await trailOf(db, to, dest.parent);
  if (trail === null) return notFound();
  const unfit = fitProblem(trail, name, "folder", await depthBelow(db, from, id));
  if (unfit) return unfit;
  const taken = (): Promise<Refusal> => takenRefusal(db, to, dest.parent, name, placeName(to, trail));
  const moved: FolderRow = { ...row, parent: dest.parent, name, name_key: keyOf(name), placed_by: caller.id, placed_at: now };
  const sub = [from.space, id, MAX_PATH_DEPTH, to.space] as const;
  const bytes = "(SELECT COALESCE(SUM(v.bytes), 0) FROM drive_versions v WHERE v.space_id = ?1 AND v.file IN (SELECT id FROM moved))";
  const full = db
    .prepare(
      `${LIVE_SUB}
       INSERT INTO guard_fail (full)
       SELECT 1 WHERE (SELECT COUNT(*) FROM drive_folders INDEXED BY drive_folders_name WHERE space_id = ?4 AND deleted_at IS NULL)
                      + (SELECT COUNT(*) FROM sub) > ?5`,
    )
    .bind(...sub, DRIVE_MAX_FOLDERS);
  if (dry) {
    if (await holdsShare(db, from, id)) return holdsShared(row.name);
    if (await heldByAnother(db, to, dest.parent, name, id)) return taken();
    const room = await db
      .prepare(
        `${LIVE_SUB}
         SELECT (SELECT COUNT(*) FROM drive_folders INDEXED BY drive_folders_name WHERE space_id = ?4 AND deleted_at IS NULL)
                + (SELECT COUNT(*) FROM sub) AS n`,
      )
      .bind(...sub)
      .first<number>("n");
    return (room ?? 0) > DRIVE_MAX_FOLDERS ? new Refusal(400, TOO_MANY_FOLDERS) : moved;
  }
  try {
    await db.batch([
      db
        .prepare(
          `INSERT INTO guard_fail (stale)
           SELECT 1 WHERE NOT EXISTS (SELECT 1 FROM drive_folders WHERE space_id = ?1 AND id = ?2 AND parent = ?3 AND name = ?4 AND deleted_at IS NULL)`,
        )
        .bind(from.space, id, row.parent, row.name),
      shareGuard(db, from, id),
      ...folderGuard(db, to, dest.parent),
      nameGuard(db, to, dest.parent, name),
      full,
      // The two sections' sums first: they read the versions where they still are.
      db
        .prepare(
          `${MOVED}
           INSERT INTO drive_sections (space_id, bytes, files) SELECT ?4, ${bytes}, (SELECT COUNT(*) FROM moved) WHERE true
           ON CONFLICT (space_id) DO UPDATE SET bytes = bytes + excluded.bytes, files = files + excluded.files`,
        )
        .bind(...sub),
      db
        .prepare(`${MOVED} UPDATE drive_sections SET bytes = bytes - ${bytes}, files = files - (SELECT COUNT(*) FROM moved) WHERE space_id = ?1`)
        .bind(from.space, id, MAX_PATH_DEPTH),
      db
        .prepare(
          `${MOVED}
           UPDATE drive_thumbs SET space_id = ?4
            WHERE space_id = ?1 AND version IN (SELECT v.id FROM drive_versions v WHERE v.space_id = ?1 AND v.file IN (SELECT id FROM moved))`,
        )
        .bind(...sub),
      ...BY_FILE.map((table) =>
        db.prepare(`${MOVED} UPDATE ${table} SET space_id = ?4 WHERE space_id = ?1 AND file IN (SELECT id FROM moved)`).bind(...sub),
      ),
      ...rowsMovedWith(db, MOVED, sub),
      db.prepare(`${MOVED} UPDATE drive_files SET space_id = ?4 WHERE space_id = ?1 AND id IN (SELECT id FROM moved)`).bind(...sub),
      db
        .prepare(
          `${LIVE_SUB}
           UPDATE drive_folders
              SET space_id = ?4,
                  parent = CASE WHEN id = ?2 THEN ?5 ELSE parent END,
                  name = CASE WHEN id = ?2 THEN ?6 ELSE name END,
                  name_key = CASE WHEN id = ?2 THEN ?7 ELSE name_key END,
                  placed_by = CASE WHEN id = ?2 THEN ?8 ELSE placed_by END,
                  placed_at = CASE WHEN id = ?2 THEN ?9 ELSE placed_at END
            WHERE space_id = ?1 AND id IN (SELECT id FROM sub)`,
        )
        .bind(...sub, dest.parent, name, moved.name_key, caller.id, now),
    ]);
  } catch (e) {
    const failed = driveFailed(e);
    if (failed === "clash") return taken();
    if (failed === "full") return new Refusal(400, TOO_MANY_FOLDERS);
    if (failed === "shared") return holdsShared(row.name);
    if (failed === "stale") return movedOn(row.name);
    throw e;
  }
  return moved;
}
