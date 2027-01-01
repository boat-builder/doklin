// Drive shares: a folder or one file of a My files' or a private library's
// Drive, shared with people as a document's folder or a document is
// (spaces.ts). It stays where it is for its owner, and shows in Shared with
// me in the Drive of each person it is shared with, never among their
// documents.
//
// A Drive share is a space of kind `drive`, in the same access tree as every
// other (`spaces.parent`, `space_members`, `OPEN_CTE`), so the documents'
// gate is its gate. Its own kind keeps it out of every list of places for
// documents (`SPACES_SQL`), and it has no file list: its Drive is its rows.
//
// Making one is a change of rows, never of bytes: what the folder holds
// that is live, with everything live beneath it, goes to the share's top —
// or the one file goes into it — as a move to another section takes it
// (driveMoves.ts); the folder's own row goes, the share being that folder
// now. Where it sits is `drive_mounts`: its parent and that Drive's folder,
// where its name is held as a file's is (`nameGuard`, driveFiles.ts).
//
// A shared file holds that one file and nothing else (`DriveSection.file`):
// its file's name is the share's, and its file is deleted and moved to
// another section only as the share.

import type { Auth } from "./auth";
import { Refusal } from "./commit";
import { LIVE_SUB } from "./driveDeleted";
import {
  FILE_READ,
  ONE_FILE,
  driveFailed,
  fileById,
  folderById,
  folderGuard,
  heldByAnother,
  keepBothName,
  keyOf,
  nameGuard,
  notFound,
  placeName,
  shareNamed,
  shareSpot,
  shareTaken,
  takenRefusal,
  toFile,
  trailOf,
  type DriveCaller,
  type DriveSection,
  type FileRow,
} from "./driveFiles";
import { BY_FILE } from "./driveMoves";
import { rowsMoved, rowsMovedWith, textRow } from "./driveTags";
import { extOf } from "./driveTypes";
import type { Env } from "./env";
import { DRIVE_PATH, LIBRARY_FOLDER, MAX_PATH_DEPTH, MEMBER_ID_RE, MY_FILES_FOLDER, SHARED_FOLDER } from "./layout";
import { listDirectory } from "./members";
import { driveShareNames, libraryNames } from "./shownNames";
import { OPEN_CTE, peopleHere, readSpace, tellShared, toldIn, type Shared } from "./spaces";
import type { AnySpace, DrivePlace, DrivePlaces, DriveShare, Space } from "./wire";
import { dbOf } from "./workspace";
import type { TagDef } from "../../src/tags";

/** How deep a chain of shares is followed (spaces.ts). */
const MAX_DEPTH = 32;

/** Where a Drive share may sit, and what it is told elsewhere. */
const NOT_THERE = "A Drive share sits in a My files, a private library or a shared Drive folder.";

/**
 * A section's Drive, for a space the caller has opened: a My files', a
 * private library's, or a Drive share's, which says it is one and, for a
 * shared file, which file. Null for a share from the documents, which has
 * none.
 */
export async function driveSection(db: D1Database, space: AnySpace): Promise<DriveSection | null> {
  if (space.kind === "private" || space.kind === "team") return { space: space.id, name: space.name };
  if (space.kind !== "drive") return null;
  const item = await db.prepare("SELECT item FROM drive_mounts WHERE space_id = ?1").bind(space.id).first<string>("item");
  if (item === null) return null;
  return { space: space.id, name: space.name, shared: true, ...(item.startsWith("d-") ? { file: item } : {}) };
}

/* ---------- Making one ---------- */

/** What a Drive share is made from. The device that makes it mints `id`;
 *  `parent` is the section its item is in, which the caller has opened. */
export type DriveShareAsk = {
  id: string;
  parent: AnySpace;
  item: { folder: string } | { file: string };
  people: readonly string[];
};

const memberRow = (db: D1Database, person: string, share: string, me: string, now: number): D1PreparedStatement =>
  db.prepare("INSERT OR IGNORE INTO space_members (member_id, space_id, added_by, added_at) VALUES (?, ?, ?, ?)").bind(person, share, me, now);

/**
 * Share a folder or a file of a Drive. The caller is not one of its people:
 * they can open the section it sits in, and that is how they open it. Each
 * person it is now shared with is told so, but the ones who could open it
 * already. `{ unknown }` lists the ids that are not people here.
 *
 * Asked again by its maker — the same id, or the same item from another of
 * their devices, whose id is another — it is the same share, with these
 * people added. "taken" when the id is anybody else's, or something else.
 */
export async function makeDriveShare(
  db: D1Database,
  auth: Auth,
  ask: DriveShareAsk,
  now = Date.now(),
): Promise<Shared | { unknown: string[] } | "taken" | Refusal> {
  const me = auth.memberId;
  const from = await driveSection(db, ask.parent);
  if (!from) return new Refusal(400, NOT_THERE);
  if (from.file !== undefined) return new Refusal(400, ONE_FILE);
  const wanted = [...new Set(ask.people)].filter((id) => id !== me);
  const here = await peopleHere(db, wanted);
  const unknown = wanted.filter((id) => !here.has(id));
  if (unknown.length > 0) return { unknown };

  const item = "folder" in ask.item ? ask.item.folder : ask.item.file;
  const { results: same } = await db
    .prepare(
      `SELECT s.id, s.kind, s.parent, s.created_by, s.deleted_at, m.item FROM spaces s LEFT JOIN drive_mounts m ON m.space_id = s.id WHERE s.id = ?1
       UNION ALL
       SELECT s.id, s.kind, s.parent, s.created_by, s.deleted_at, m.item
         FROM drive_mounts m INDEXED BY drive_mounts_item JOIN spaces s ON s.id = m.space_id
        WHERE m.item = ?2 AND s.created_by = ?3 AND s.deleted_at IS NULL AND m.space_id <> ?1`,
    )
    .bind(ask.id, item, me)
    .all<{ id: string; kind: string; parent: string | null; created_by: string; deleted_at: number | null; item: string | null }>();
  const mine = same.find((r) => r.id === ask.id);
  if (mine) {
    const ours = mine.created_by === me && mine.kind === "drive" && mine.parent === ask.parent.id && mine.item === item && mine.deleted_at === null;
    return ours ? join(db, auth, ask.id, wanted, now) : "taken";
  }
  const twin = same.find((r) => r.id !== ask.id);
  if (twin) return join(db, auth, twin.id, wanted, now);

  const opens = new Set([...ask.parent.members, ...ask.parent.above]);
  const tell = tellShared(db, me, ask.id, wanted.filter((id) => !opens.has(id)), now);
  let name: string;
  let place: string;
  let moves: D1PreparedStatement[];
  if ("folder" in ask.item) {
    const folder = await folderById(db, from, ask.item.folder);
    if (!folder || folder.deleted_at !== null) return notFound();
    [name, place] = [folder.name, folder.parent];
    moves = [
      db
        .prepare(
          `INSERT INTO guard_fail (stale)
           SELECT 1 WHERE NOT EXISTS (SELECT 1 FROM drive_folders WHERE space_id = ?1 AND id = ?2 AND parent = ?3 AND name = ?4 AND deleted_at IS NULL)`,
        )
        .bind(from.space, folder.id, folder.parent, folder.name),
      ...folderMoves(db, from.space, folder.id, ask.id),
    ];
  } else {
    const file = await fileById(db, from, { id: me, person: me, tags: [] }, ask.item.file);
    if (!file || file.deleted_at !== null) return notFound();
    [name, place] = [file.name, file.folder];
    moves = [
      db
        .prepare(
          `INSERT INTO guard_fail (stale)
           SELECT 1 WHERE NOT EXISTS (SELECT 1 FROM drive_files WHERE space_id = ?1 AND id = ?2 AND folder = ?3 AND name = ?4 AND deleted_at IS NULL)`,
        )
        .bind(from.space, file.id, file.folder, file.name),
      ...fileMoves(db, from.space, file.id, ask.id),
    ];
  }
  const batch = [
    db
      .prepare("INSERT INTO spaces (id, kind, name, created_by, created_at, parent) VALUES (?1, 'drive', ?2, ?3, ?4, ?5)")
      .bind(ask.id, name, me, now, ask.parent.id),
    db
      .prepare("INSERT INTO drive_mounts (space_id, parent, folder, item, name_key) VALUES (?1, ?2, ?3, ?4, ?5)")
      .bind(ask.id, ask.parent.id, place, item, keyOf(name)),
    ...moves,
    ...tell,
    ...wanted.map((person) => memberRow(db, person, ask.id, me, now)),
  ];
  let answers: D1Result[];
  try {
    answers = await db.batch(batch);
  } catch (e) {
    if (/UNIQUE constraint failed:\s*spaces\.id/.test(e instanceof Error ? e.message : String(e))) return "taken";
    if (driveFailed(e) !== "stale") throw e;
    return new Refusal(409, `${name} was moved, renamed or deleted a moment ago. Look again, then share it.`, { code: "moved_on" });
  }
  const made = await readSpace(db, auth, ask.id);
  if (!made) throw new Error("the share did not land");
  return { space: made, told: toldIn(batch, answers, tell) };
}

/** A share made already, with `people` added to it: each told, but the ones
 *  who could open it already. */
async function join(db: D1Database, auth: Auth, id: string, people: readonly string[], now: number): Promise<Shared | "taken"> {
  const share = await readSpace(db, auth, id);
  if (!share) return "taken";
  const fresh = people.filter((p) => !share.members.includes(p));
  const tell = tellShared(db, auth.memberId, id, fresh.filter((p) => !share.above.includes(p)), now);
  const batch = [...tell, ...fresh.map((person) => memberRow(db, person, id, auth.memberId, now))];
  const told = batch.length > 0 ? toldIn(batch, await db.batch(batch), tell) : [];
  return { space: (await readSpace(db, auth, id)) ?? share, told };
}

/**
 * What takes a folder's live contents from the section ?1 to the share ?4
 * (the folder ?2): its files and folders, and what hangs on the files, as
 * `moveFolder` takes them, with what was directly in it at the share's top;
 * the shares sitting in it, sitting where they were in the new one; then the
 * folder's own row. In this order: each reads the folders where they still
 * are.
 */
function folderMoves(db: D1Database, from: string, folder: string, share: string): D1PreparedStatement[] {
  const sub = [from, folder, MAX_PATH_DEPTH, share] as const;
  const moved = `${LIVE_SUB},
    moved(id) AS (
      SELECT f.id FROM drive_files f INDEXED BY drive_files_name
       WHERE f.space_id = ?1 AND f.deleted_at IS NULL AND f.folder IN (SELECT id FROM sub))`;
  const bytes = "(SELECT COALESCE(SUM(v.bytes), 0) FROM drive_versions v WHERE v.space_id = ?1 AND v.file IN (SELECT id FROM moved))";
  const mounted = "SELECT m.space_id FROM sub CROSS JOIN drive_mounts m INDEXED BY drive_mounts_place ON m.parent = ?1 AND m.folder = sub.id";
  return [
    db
      .prepare(
        `${moved}
         INSERT INTO drive_sections (space_id, bytes, files) SELECT ?4, ${bytes}, (SELECT COUNT(*) FROM moved) WHERE true
         ON CONFLICT (space_id) DO UPDATE SET bytes = bytes + excluded.bytes, files = files + excluded.files`,
      )
      .bind(...sub),
    db
      .prepare(`${moved} UPDATE drive_sections SET bytes = bytes - ${bytes}, files = files - (SELECT COUNT(*) FROM moved) WHERE space_id = ?1`)
      .bind(from, folder, MAX_PATH_DEPTH),
    db
      .prepare(
        `${moved}
         UPDATE drive_thumbs SET space_id = ?4
          WHERE space_id = ?1 AND version IN (SELECT v.id FROM drive_versions v WHERE v.space_id = ?1 AND v.file IN (SELECT id FROM moved))`,
      )
      .bind(...sub),
    ...BY_FILE.map((table) =>
      db.prepare(`${moved} UPDATE ${table} SET space_id = ?4 WHERE space_id = ?1 AND file IN (SELECT id FROM moved)`).bind(...sub),
    ),
    ...rowsMovedWith(db, moved, sub),
    db.prepare(`${LIVE_SUB} UPDATE spaces SET parent = ?4 WHERE id IN (${mounted})`).bind(...sub),
    db
      .prepare(`${LIVE_SUB} UPDATE drive_mounts SET parent = ?4, folder = CASE folder WHEN ?2 THEN '' ELSE folder END WHERE space_id IN (${mounted})`)
      .bind(...sub),
    db
      .prepare(
        `${moved} UPDATE drive_files SET space_id = ?4, folder = CASE folder WHEN ?2 THEN '' ELSE folder END
          WHERE space_id = ?1 AND id IN (SELECT id FROM moved)`,
      )
      .bind(...sub),
    db
      .prepare(
        `${LIVE_SUB} UPDATE drive_folders SET space_id = ?4, parent = CASE parent WHEN ?2 THEN '' ELSE parent END
          WHERE space_id = ?1 AND id IN (SELECT id FROM sub) AND id <> ?2`,
      )
      .bind(...sub),
    db.prepare("DELETE FROM drive_folders WHERE space_id = ?1 AND id = ?2").bind(from, folder),
  ];
}

/** What takes one file from the section ?1 to the share ?3, at its top, as
 *  `moveFile` takes it. */
function fileMoves(db: D1Database, from: string, file: string, share: string): D1PreparedStatement[] {
  const bytes = "(SELECT COALESCE(SUM(bytes), 0) FROM drive_versions WHERE space_id = ?1 AND file = ?2)";
  return [
    db
      .prepare(
        `INSERT INTO drive_sections (space_id, bytes, files) SELECT ?3, ${bytes}, 1 WHERE true
         ON CONFLICT (space_id) DO UPDATE SET bytes = bytes + excluded.bytes, files = files + 1`,
      )
      .bind(from, file, share),
    db.prepare(`UPDATE drive_sections SET bytes = bytes - ${bytes}, files = files - 1 WHERE space_id = ?1`).bind(from, file),
    db
      .prepare(
        `UPDATE drive_thumbs SET space_id = ?3
          WHERE space_id = ?1 AND version IN (SELECT id FROM drive_versions WHERE space_id = ?1 AND file = ?2)`,
      )
      .bind(from, file, share),
    ...BY_FILE.map((table) => db.prepare(`UPDATE ${table} SET space_id = ?3 WHERE space_id = ?1 AND file = ?2`).bind(from, file, share)),
    ...rowsMoved(db, from, share, JSON.stringify([file])),
    db.prepare("UPDATE drive_files SET space_id = ?3, folder = '' WHERE space_id = ?1 AND id = ?2").bind(from, file, share),
  ];
}

/* ---------- Changing one ---------- */

/** A file's description as it is, for the `search_text` row a rename
 *  writes. */
const descriptionHeld = async (db: D1Database, space: string, file: string): Promise<string> =>
  (await db.prepare("SELECT description FROM drive_files WHERE space_id = ?1 AND id = ?2").bind(space, file).first<{ description: string }>())
    ?.description ?? "";

/** Rename a Drive share, and a shared file's file with it: its name is held
 *  where it sits. Null when it is so. */
export async function renameDriveShare(db: D1Database, share: Space<"drive">, name: string, by: string, now = Date.now()): Promise<Refusal | null> {
  if (name === share.name) return null;
  const spot = await shareSpot(db, share.id);
  if (!spot) return notFound();
  const file = spot.item.startsWith("d-") ? spot.item : null;
  const said = file ? await descriptionHeld(db, share.id, file) : "";
  try {
    await db.batch([
      ...shareNamed(db, share.id, name),
      ...(file
        ? [
            db
              .prepare("UPDATE drive_files SET name = ?3, name_key = ?4, ext = ?5, placed_by = ?6, placed_at = ?7 WHERE space_id = ?1 AND id = ?2")
              .bind(share.id, file, name, keyOf(name), extOf(name), by, now),
            textRow(db, share.id, file, name, said),
          ]
        : []),
    ]);
  } catch (e) {
    if (driveFailed(e) !== "clash") throw e;
    return shareTaken(db, share.id, name);
  }
  return null;
}

/**
 * Put a Drive share in the folder `folder` ("" the top) of the Drive `to`:
 * of the section it sits in, or of another the caller opened, which the
 * route has checked is not the share itself or beneath it. Its name is
 * held there. Null when it is so.
 */
export async function placeDriveShare(db: D1Database, share: Space<"drive">, to: DriveSection, folder: string): Promise<Refusal | null> {
  const trail = await trailOf(db, to, folder);
  if (trail === null) return notFound();
  try {
    await db.batch([
      ...folderGuard(db, to, folder),
      nameGuard(db, to, folder, share.name, share.id),
      db.prepare("UPDATE drive_mounts SET parent = ?2, folder = ?3 WHERE space_id = ?1").bind(share.id, to.space, folder),
      db.prepare("UPDATE spaces SET parent = ?2 WHERE id = ?1").bind(share.id, to.space),
    ]);
  } catch (e) {
    const failed = driveFailed(e);
    if (failed === "clash") return takenRefusal(db, to, folder, share.name, placeName(to, trail));
    if (failed === "stale") return notFound();
    throw e;
  }
  return null;
}

/**
 * What goes in the batch that restores a deleted Drive share: it sits where
 * it sat, or at its section's top when that folder is gone, under its name
 * or, when something there holds it now, a "Keep both" name — a shared
 * file's file renamed with it.
 */
export async function placedAgain(db: D1Database, share: Space<"drive">, now = Date.now()): Promise<D1PreparedStatement[]> {
  const spot = await shareSpot(db, share.id);
  if (!spot) return [];
  const live = spot.folder === "" || (await folderById(db, spot.section, spot.folder))?.deleted_at === null;
  const folder = live ? spot.folder : "";
  const taken = await heldByAnother(db, spot.section, folder, share.name, share.id);
  const name = taken ? await keepBothName(db, spot.section, folder, share.name) : share.name;
  const file = spot.item.startsWith("d-") ? spot.item : null;
  return [
    ...folderGuard(db, spot.section, folder),
    db.prepare("UPDATE drive_mounts SET folder = ?2 WHERE space_id = ?1").bind(share.id, folder),
    ...shareNamed(db, share.id, name),
    ...(file && name !== share.name
      ? [
          db
            .prepare("UPDATE drive_files SET name = ?3, name_key = ?4, ext = ?5, placed_at = ?6 WHERE space_id = ?1 AND id = ?2")
            .bind(share.id, file, name, keyOf(name), extOf(name), now),
          textRow(db, share.id, file, name, await descriptionHeld(db, share.id, file)),
        ]
      : []),
  ];
}

/* ---------- Listing ---------- */

type ShareRow = {
  id: string;
  name: string;
  created_by: string;
  item: string;
  folder: string;
  members: string | null;
  root: string | null;
  deleted_at: number | null;
};

const SHARE_COLS = `s.id, s.name, s.created_by, m.item, m.folder, s.deleted_at,
       (SELECT group_concat(x.member_id) FROM space_members x WHERE x.space_id = s.id) AS members`;

const toShare = (r: ShareRow, root: string | null, files: ReadonlyMap<string, FileRow>, caller: DriveCaller): DriveShare => {
  const file = files.get(r.id);
  return {
    id: r.id,
    kind: r.item.startsWith("d-") ? "file" : "folder",
    name: r.name,
    by: r.created_by,
    owner: root?.startsWith("p-") ? `m-${root.slice(2)}` : "",
    people: (r.members ?? "").split(",").filter((id) => MEMBER_ID_RE.test(id)).sort(),
    ...(file ? { file: toFile(file, caller) } : {}),
    ...(r.deleted_at !== null ? { deletedAt: Number(r.deleted_at) } : {}),
  };
};

/** A Drive share sitting in a section, and the folder it sits in. */
export type Sitting = DriveShare & { folder: string };

/**
 * The live Drive shares sitting in a section's Drive: in the folder
 * `folder` ("" the top), or in any folder of it (null). With `deleted`, the
 * deleted ones instead, newest first: its Recently deleted's, each restored
 * whole by `POST /api/spaces/<id>/restore`. One round trip.
 */
export async function sharesIn(
  db: D1Database,
  section: DriveSection,
  caller: DriveCaller,
  folder: string | null,
  deleted = false,
): Promise<Sitting[]> {
  if (section.space === "" || section.file !== undefined) return [];
  const one = folder === null ? "" : "AND m.folder = ?3";
  const state = deleted ? "s.deleted_at IS NOT NULL" : "s.deleted_at IS NULL";
  const order = deleted ? "s.deleted_at DESC, s.id DESC" : "m.name_key";
  const [rows, root, files] = await db.batch<ShareRow | { id: string } | FileRow>([
    db
      .prepare(
        `SELECT ${SHARE_COLS}, NULL AS root FROM drive_mounts m INDEXED BY drive_mounts_place JOIN spaces s ON s.id = m.space_id
          WHERE m.parent = ?1 ${one.replace("?3", "?2")} AND ${state} ORDER BY ${order}`,
      )
      .bind(section.space, ...(folder === null ? [] : [folder])),
    db
      .prepare(
        `WITH RECURSIVE up(id, parent, n) AS (
           SELECT id, parent, 0 FROM spaces WHERE id = ?1
           UNION ALL
           SELECT s.id, s.parent, up.n + 1 FROM up JOIN spaces s ON s.id = up.parent WHERE up.n < ${MAX_DEPTH})
         SELECT id FROM up WHERE parent IS NULL`,
      )
      .bind(section.space),
    db
      .prepare(
        `${FILE_READ}
          WHERE (f.space_id, f.id) IN (SELECT m.space_id, m.item FROM drive_mounts m INDEXED BY drive_mounts_place JOIN spaces s ON s.id = m.space_id
                                        WHERE m.parent = ?1 ${one} AND m.item LIKE 'd-%' AND ${state})
            AND f.deleted_at IS NULL`,
      )
      .bind(section.space, caller.person ?? "", ...(folder === null ? [] : [folder])),
  ]);
  const top = (root.results[0] as { id: string } | undefined)?.id ?? null;
  const held = new Map((files.results as FileRow[]).map((f) => [f.space_id, f]));
  return (rows.results as ShareRow[]).map((r) => ({ ...toShare(r, top, held, caller), folder: r.folder }));
}

/**
 * What others shared with the caller that they open through no section they
 * can open — the top of their Shared with me — oldest first, a shared file
 * with its row. A workspace agent is on none.
 */
export async function sharedWith(db: D1Database, auth: Auth, caller: DriveCaller): Promise<DriveShare[]> {
  const { results } = await db
    .prepare(
      `WITH RECURSIVE ${OPEN_CTE},
         mine(id) AS (
           SELECT s.id FROM space_members x JOIN spaces s ON s.id = x.space_id
            WHERE x.member_id = ?1 AND s.kind = 'drive' AND s.deleted_at IS NULL AND s.parent NOT IN (SELECT id FROM open)),
         up(id, anc, parent, n) AS (
           SELECT s.id, s.id, s.parent, 0 FROM mine JOIN spaces s ON s.id = mine.id
           UNION ALL
           SELECT up.id, a.id, a.parent, up.n + 1 FROM up JOIN spaces a ON a.id = up.parent WHERE up.n < ${MAX_DEPTH})
       SELECT ${SHARE_COLS}, (SELECT u.anc FROM up u WHERE u.id = s.id AND u.parent IS NULL) AS root
         FROM mine JOIN spaces s ON s.id = mine.id JOIN drive_mounts m ON m.space_id = s.id
        ORDER BY s.created_at, s.id`,
    )
    .bind(auth.memberId)
    .all<ShareRow>();
  const shared = results.filter((r) => r.item.startsWith("d-")).map((r) => r.id);
  const files =
    shared.length === 0
      ? []
      : (
          await db
            .prepare(
              `${FILE_READ} WHERE (f.space_id, f.id) IN (SELECT m.space_id, m.item FROM drive_mounts m WHERE m.space_id IN (SELECT value FROM json_each(?1)))
                 AND f.deleted_at IS NULL`,
            )
            .bind(JSON.stringify(shared), caller.person ?? "")
            .all<FileRow>()
        ).results;
  const held = new Map(files.map((f) => [f.space_id, f]));
  return results.map((r) => toShare(r, r.root, held, caller));
}

/** The Drive's places for a person: Library, their My files (made or not
 *  yet), their private libraries by name, and their Shared with me. Each
 *  says its path as the person's agent names it (agentPlace.ts). */
export async function drivePlaces(env: Env, auth: Auth, tags: readonly TagDef[]): Promise<DrivePlaces> {
  const db = await dbOf(env);
  const me = auth.memberId;
  const caller: DriveCaller = { id: me, person: me, tags };
  const { results } = await db
    .prepare(
      `SELECT s.id, s.name, (SELECT group_concat(x.member_id) FROM space_members x WHERE x.space_id = s.id) AS members
         FROM space_members m JOIN spaces s ON s.id = m.space_id
        WHERE m.member_id = ?1 AND s.kind = 'team' AND s.deleted_at IS NULL
        ORDER BY s.created_at, s.id`,
    )
    .bind(me)
    .all<{ id: string; name: string; members: string | null }>();
  const called = libraryNames(results);
  const teams = results
    .map(
      (t): DrivePlace => ({
        space: t.id,
        kind: "team",
        name: t.name,
        people: (t.members ?? "").split(",").filter((id) => MEMBER_ID_RE.test(id)).sort(),
        path: `${DRIVE_PATH}${called.get(t.id) ?? t.name}`,
      }),
    )
    .sort((a, b) => a.name.localeCompare(b.name) || (a.space < b.space ? -1 : 1));
  const shared = await sharedWith(db, auth, caller);
  const shown = await driveShareNames(shared, async () => new Map((await listDirectory(env))?.map((p) => [p.id, p.name])));
  return {
    sections: [
      { space: "", kind: "library", name: LIBRARY_FOLDER, people: [], path: `${DRIVE_PATH}${LIBRARY_FOLDER}` },
      { space: `p-${me.slice(2)}`, kind: "private", name: MY_FILES_FOLDER, people: [me], path: `${DRIVE_PATH}${MY_FILES_FOLDER}` },
      ...teams,
    ],
    shared: shared.map((s) => ({ ...s, path: `${DRIVE_PATH}${SHARED_FOLDER}/${shown.get(s.id) ?? s.name}` })),
  };
}
