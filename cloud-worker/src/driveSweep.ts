// What removes anything from the Drive, and the one function that removes
// stored bytes (`removeStored`). Only three things remove a version: the
// purge of a file deleted `DELETED_KEPT_MS` ago, the erasing of a section,
// and the wipe.
//
// The daily sweep's Drive duties (`sweepDrive`, called by sweep.ts), in this
// order, each going on the next day from where it stopped:
//
//   1. Purge: what was deleted long enough ago. Bucket first, rows after:
//      the objects its versions name, then the rows, and the section's
//      bytes go down. A file with a version younger than that stays.
//   2. Uploads: abandoned ones dropped, finished ones' rows removed.
//   3. Leftovers: keys the bucket refused to remove, tried again.
//   4. Links: rows past their time deleted.
//
// A run makes at most `DRIVE_SWEEP_CALLS` calls to the bucket, and a round
// trip or two to D1 for each: a big purge continues on the next run.
//
// A bucket may hold a lock the worker cannot see. A removal the bucket
// refuses is never an error: the keys are noted (`drive_leftovers`) and
// tried again, and the wipe passes over them and counts them.

import { bucketOf } from "./driveBytes";
import type { Env } from "./env";
import { DRIVE_PREFIX, driveKey, driveThumbKey } from "./layout";
import { DRIVE_UPLOAD_DONE_KEPT_MS, DRIVE_UPLOAD_KEPT_MS } from "./limits";

/** R2 deletes at most this many keys in one call. */
const DELETE_BATCH = 1000;
/** D1 binds at most 100 values a statement. */
const IN_CHUNK = 90;
/** The files one round of the purge takes, and the versions: two keys each. */
const PURGE_FILES = 40;
const PURGE_VERSIONS = DELETE_BATCH / 2;

/** The calls to the bucket a run has left: every one takes one. */
export type Calls = { take(): boolean; readonly remaining: number };

const chunks = <T>(all: readonly T[], size: number): T[][] =>
  Array.from({ length: Math.ceil(all.length / size) }, (_, i) => all.slice(i * size, (i + 1) * size));

const marks = (n: number, from = 1): string => Array.from({ length: n }, (_, i) => `?${i + from}`).join(", ");

/* ---------- Removing stored bytes ---------- */

/**
 * The one function that removes the Drive's stored bytes: one call to the
 * bucket, for at most 1,000 keys. False when the bucket refused, as it does
 * for a key under a lock: nothing is known then of which keys went.
 */
export async function removeStored(env: Env, keys: readonly string[]): Promise<boolean> {
  if (keys.length === 0) return true;
  try {
    await bucketOf(env).delete([...keys]);
    return true;
  } catch {
    return false;
  }
}

/** Notes keys nothing names any more that are still in the bucket. */
const note = (db: D1Database, keys: readonly string[], now: number): D1PreparedStatement[] =>
  chunks(keys, IN_CHUNK / 2).map((some) =>
    db
      .prepare(`INSERT OR REPLACE INTO drive_leftovers (key, at) VALUES ${some.map((_, i) => `(?${i + 2}, ?1)`).join(", ")}`)
      .bind(now, ...some),
  );

const forget = (db: D1Database, keys: readonly string[]): D1PreparedStatement[] =>
  chunks(keys, IN_CHUNK).map((some) => db.prepare(`DELETE FROM drive_leftovers WHERE key IN (${marks(some.length)})`).bind(...some));

/**
 * Remove keys whose rows are let go of, and keep `drive_leftovers` true to
 * what happened: refused keys are noted for the sweep. `noted`: the keys
 * were noted already, by the batch that let go of them, so the ones that
 * went are struck off.
 */
export async function removeLetGo(env: Env, db: D1Database, keys: readonly string[], now: number, noted = false): Promise<boolean> {
  if (keys.length === 0) return true;
  const removed = await removeStored(env, keys);
  if (removed && noted) await db.batch(forget(db, keys));
  if (!removed && !noted) await db.batch(note(db, keys, now));
  return removed;
}

/* ---------- The purge ---------- */

type DueRow = { space_id: string; file: string; id: string | null; stored: string | null; bytes: number | null; shared: number | null };

/** What hangs on a file beside its versions, each as `t` by its index on
 *  `(space_id, file)`. */
const BY_FILE = [
  "drive_comments AS t INDEXED BY drive_comments_thread",
  "drive_seen AS t INDEXED BY drive_seen_file",
  "drive_links AS t INDEXED BY drive_links_file",
] as const;

/** A version younger than the cutoff (?1) keeps its file (`f`). */
const NO_YOUNG = "NOT EXISTS (SELECT 1 FROM drive_versions y WHERE y.space_id = f.space_id AND y.file = f.id AND y.at >= ?1)";

/** The files to purge: deleted themselves before the cutoff, oldest first,
 *  then the ones a folder deleted before it took. With their versions. */
const DUE_SQL = `WITH own(space_id, id) AS (
    SELECT f.space_id, f.id
      FROM drive_sections s CROSS JOIN drive_files f INDEXED BY drive_files_deleted
        ON f.space_id = s.space_id AND f.deleted_with = '' AND f.deleted_at < ?1
     WHERE ${NO_YOUNG}
     ORDER BY f.deleted_at LIMIT ?2),
  taken(space_id, id) AS (
    SELECT f.space_id, f.id
      FROM drive_sections s
        CROSS JOIN drive_folders g INDEXED BY drive_folders_deleted ON g.space_id = s.space_id AND g.deleted_with = '' AND g.deleted_at < ?1
        CROSS JOIN drive_files f INDEXED BY drive_files_gone ON f.space_id = g.space_id AND f.deleted_with = g.id
     WHERE ${NO_YOUNG}
     LIMIT ?2),
  due(space_id, id) AS (SELECT * FROM own UNION ALL SELECT * FROM taken LIMIT ?2)
SELECT d.space_id, d.id AS file, v.id, v.stored, v.bytes,
       EXISTS (SELECT 1 FROM drive_versions o WHERE o.stored = v.stored AND o.file <> v.file) AS shared
  FROM due d LEFT JOIN drive_versions v ON v.space_id = d.space_id AND v.file = d.id
 LIMIT ?3`;

/** A deleted folder (`g`) whose delete holds no file any more. */
const NO_FILES = "NOT EXISTS (SELECT 1 FROM drive_files f WHERE f.space_id = g.space_id AND f.deleted_with = g.id)";
const OLD_FOLDERS = `drive_sections s CROSS JOIN drive_folders g INDEXED BY drive_folders_deleted
        ON g.space_id = s.space_id AND g.deleted_with = '' AND g.deleted_at < ?1`;

/**
 * Remove what was deleted before `cutoff`: a round takes some files' next
 * versions out of the bucket in one call, then deletes those versions' rows
 * and every row of a file that has no version left. Then the folders whose
 * delete holds nothing more. Answers how many files went.
 */
async function purge(env: Env, db: D1Database, now: number, cutoff: number, calls: Calls, hold: number): Promise<number> {
  let purged = 0;
  while (calls.remaining > hold) {
    const due = (await db.prepare(DUE_SQL).bind(cutoff, PURGE_FILES, PURGE_VERSIONS).all<DueRow>()).results;
    if (due.length === 0) break;
    // One section a round: a statement names its section once.
    const space = due[0].space_id;
    const rows = due.filter((r) => r.space_id === space);
    const versions = rows.flatMap((r) => (r.id === null || r.stored === null ? [] : [{ file: r.file, id: r.id, stored: r.stored, bytes: r.bytes ?? 0, shared: r.shared === 1 }]));
    const files = [...new Set(rows.map((r) => r.file))];
    const keys = [...new Set(versions.flatMap((v) => [...(v.shared ? [] : [driveKey(v.stored)]), driveThumbKey(v.file, v.id)]))];
    if (keys.length > 0) {
      calls.take();
      await removeLetGo(env, db, keys, now);
    }
    const none = "NOT EXISTS (SELECT 1 FROM drive_versions v WHERE v.space_id = ?1 AND v.file = t.FILE)";
    const emptied = (table: string, column: string): string =>
      `FROM ${table} WHERE t.space_id = ?1 AND t.${column} IN (${marks(files.length, 2)}) AND ${none.replace("FILE", column)}`;
    const results = await db.batch([
      ...chunks(versions, IN_CHUNK).flatMap((some) => {
        const ids = some.map((v) => v.id);
        return [
          db.prepare(`DELETE FROM drive_thumbs WHERE space_id = ?1 AND version IN (${marks(ids.length, 2)})`).bind(space, ...ids),
          db.prepare(`DELETE FROM drive_versions WHERE id IN (${marks(ids.length)})`).bind(...ids),
        ];
      }),
      // What hangs on a file goes with its last version, and then its own row.
      ...BY_FILE.map((table) => db.prepare(`DELETE ${emptied(table, "file")}`).bind(space, ...files)),
      db
        .prepare(
          `UPDATE drive_sections SET bytes = bytes - ?${files.length + 2}, files = files - (SELECT COUNT(*) ${emptied("drive_files AS t", "id")})
            WHERE space_id = ?1`,
        )
        .bind(space, ...files, versions.reduce((sum, v) => sum + v.bytes, 0)),
      db.prepare(`DELETE ${emptied("drive_files AS t", "id")}`).bind(space, ...files),
    ]);
    purged += results.at(-1)?.meta.changes ?? 0;
  }
  // The folders a delete took, once it holds no file, and then the folder itself.
  await db.batch([
    db
      .prepare(
        `DELETE FROM drive_folders WHERE (space_id, id) IN (
           SELECT x.space_id, x.id FROM ${OLD_FOLDERS}
             CROSS JOIN drive_folders x INDEXED BY drive_folders_gone ON x.space_id = g.space_id AND x.deleted_with = g.id
            WHERE ${NO_FILES} LIMIT ?2)`,
      )
      .bind(cutoff, DELETE_BATCH),
    db
      .prepare(
        `DELETE FROM drive_folders WHERE (space_id, id) IN (
           SELECT g.space_id, g.id FROM ${OLD_FOLDERS}
            WHERE ${NO_FILES}
              AND NOT EXISTS (SELECT 1 FROM drive_folders x WHERE x.space_id = g.space_id AND x.deleted_with = g.id) LIMIT ?2)`,
      )
      .bind(cutoff, DELETE_BATCH),
  ]);
  return purged;
}

/* ---------- Uploads ---------- */

type UploadRow = { id: string; file: string; r2_upload: string; state: "open" | "stored" };

/** Take uploads' bytes out of the bucket: a multipart upload aborted (a
 *  call each), the stored objects removed (one call). An upload R2 holds no
 *  more is done with. Answers the ones that are out. */
async function dropUploads(env: Env, db: D1Database, rows: readonly UploadRow[], now: number, calls: Calls): Promise<UploadRow[]> {
  const out: UploadRow[] = [];
  for (const row of rows.filter((r) => r.state === "open")) {
    if (!calls.take()) return out;
    await bucketOf(env)
      .resumeMultipartUpload(driveKey(`${row.file}/${row.id}`), row.r2_upload)
      .abort()
      .catch(() => undefined);
    out.push(row);
  }
  const stored = rows.filter((r) => r.state === "stored");
  if (stored.length === 0 || !calls.take()) return out;
  await removeLetGo(env, db, stored.map((r) => driveKey(`${r.file}/${r.id}`)), now);
  return [...out, ...stored];
}

/** The rows of uploads, their parts with them. */
const uploadRowsGo = (db: D1Database, ids: readonly string[]): D1PreparedStatement[] =>
  chunks(ids, IN_CHUNK).flatMap((some) => [
    db.prepare(`DELETE FROM drive_parts WHERE upload IN (${marks(some.length)})`).bind(...some),
    db.prepare(`DELETE FROM drive_uploads WHERE id IN (${marks(some.length)})`).bind(...some),
  ]);

/** Drop the uploads nobody touched for `DRIVE_UPLOAD_KEPT_MS`, and the rows
 *  of the ones that became a version a day ago. Answers how many were dropped. */
async function sweepUploads(env: Env, db: D1Database, now: number, calls: Calls, hold: number): Promise<number> {
  const most = Math.max(0, calls.remaining - hold);
  const { results } = await db
    .prepare("SELECT id, file, r2_upload, state FROM drive_uploads WHERE touched_at < ?1 AND state <> 'done' ORDER BY touched_at LIMIT ?2")
    .bind(now - DRIVE_UPLOAD_KEPT_MS, most)
    .all<UploadRow>();
  const budget: Calls = {
    take: () => calls.remaining > hold && calls.take(),
    get remaining() {
      return calls.remaining - hold;
    },
  };
  const dropped = await dropUploads(env, db, results, now, budget);
  await db.batch([
    ...uploadRowsGo(db, dropped.map((r) => r.id)),
    db.prepare("DELETE FROM drive_uploads WHERE touched_at < ?1 AND state = 'done'").bind(now - DRIVE_UPLOAD_DONE_KEPT_MS),
  ]);
  return dropped.length;
}

/* ---------- Leftovers ---------- */

/**
 * Try the oldest leftover keys again. A call the bucket refuses is split in
 * two and each half tried, while the run has calls: so one key under a lock
 * does not hold the others. A key refused on its own goes to the back of
 * the line. Answers how many went.
 */
async function sweepLeftovers(env: Env, db: D1Database, now: number, calls: Calls): Promise<number> {
  if (calls.remaining === 0) return 0;
  const { results } = await db.prepare("SELECT key FROM drive_leftovers ORDER BY at LIMIT ?1").bind(DELETE_BATCH).all<{ key: string }>();
  const removed: string[] = [];
  const refused: string[] = [];
  const attempt = async (keys: readonly string[]): Promise<void> => {
    if (keys.length === 0 || !calls.take()) return;
    if (await removeStored(env, keys)) removed.push(...keys);
    else if (keys.length === 1) refused.push(keys[0]);
    else {
      const half = Math.ceil(keys.length / 2);
      await attempt(keys.slice(0, half));
      await attempt(keys.slice(half));
    }
  };
  await attempt(results.map((r) => r.key));
  if (removed.length + refused.length > 0) await db.batch([...forget(db, removed), ...note(db, refused, now)]);
  return removed.length;
}

/* ---------- The daily sweep ---------- */

export type DriveSweepReport = { purged: number; uploads: number; leftovers: number };

/**
 * The Drive's duties in one run of the daily sweep. `kept` is how long a
 * deleted file stays; `calls` what the run may ask of the bucket. Each duty
 * leaves the next ones a call or two, so a long purge starves none of them.
 */
export async function sweepDrive(env: Env, db: D1Database, now: number, kept: number, calls: Calls): Promise<DriveSweepReport> {
  const purged = await purge(env, db, now, now - kept, calls, 6);
  const uploads = await sweepUploads(env, db, now, calls, 2);
  const leftovers = await sweepLeftovers(env, db, now, calls);
  await db.prepare("DELETE FROM drive_links WHERE until < ?1").bind(now).run();
  return { purged, uploads, leftovers };
}

/* ---------- Erasing a section ---------- */

type ErasedRow = { file: string; id: string; stored: string; shared: number };

/**
 * Take a section's Drive out of the bucket: its uploads under way, then
 * the objects its versions name that no other section's version names, a
 * call for every 500 versions, each batch's rows deleted as it goes so the
 * next round finds what is left. `done` once nothing of it is in the
 * bucket: its other rows are then `driveRowsGo`'s to delete.
 */
export async function eraseDrive(
  env: Env,
  db: D1Database,
  space: string,
  calls: number,
  now = Date.now(),
): Promise<{ spent: number; purged: number; done: boolean }> {
  let spent = 0;
  let purged = 0;
  const budget: Calls = {
    take: () => spent < calls && (spent += 1) > 0,
    get remaining() {
      return calls - spent;
    },
  };
  for (;;) {
    const { results } = await db
      .prepare("SELECT id, file, r2_upload, state FROM drive_uploads WHERE space_id = ?1 AND state <> 'done' LIMIT ?2")
      .bind(space, IN_CHUNK)
      .all<UploadRow>();
    if (results.length === 0) break;
    const dropped = await dropUploads(env, db, results, now, budget);
    if (dropped.length > 0) await db.batch(uploadRowsGo(db, dropped.map((r) => r.id)));
    if (dropped.length < results.length) return { spent, purged, done: false };
  }
  for (;;) {
    const { results } = await db
      .prepare(
        `SELECT v.file, v.id, v.stored,
                EXISTS (SELECT 1 FROM drive_versions o WHERE o.stored = v.stored AND o.space_id <> v.space_id) AS shared
           FROM drive_versions v WHERE v.space_id = ?1 LIMIT ?2`,
      )
      .bind(space, PURGE_VERSIONS)
      .all<ErasedRow>();
    if (results.length === 0) return { spent, purged, done: true };
    if (!budget.take()) return { spent, purged, done: false };
    const keys = [...new Set(results.flatMap((v) => [...(v.shared === 1 ? [] : [driveKey(v.stored)]), driveThumbKey(v.file, v.id)]))];
    await removeLetGo(env, db, keys, now);
    purged += results.length;
    await db.batch(
      chunks(results.map((v) => v.id), IN_CHUNK).map((ids) => db.prepare(`DELETE FROM drive_versions WHERE id IN (${marks(ids.length)})`).bind(...ids)),
    );
  }
}

/** Every row of a section's Drive, once `eraseDrive` is done with it: one
 *  statement a table, in the batch that deletes the section's own rows. */
export const driveRowsGo = (db: D1Database, space: string): D1PreparedStatement[] => [
  db.prepare("DELETE FROM drive_parts WHERE upload IN (SELECT id FROM drive_uploads WHERE space_id = ?1)").bind(space),
  ...["uploads", "thumbs", "comments", "seen", "links", "folders", "files", "versions", "mounts", "sections"].map((table) =>
    db.prepare(`DELETE FROM drive_${table} WHERE space_id = ?1`).bind(space),
  ),
];

/* ---------- The wipe ---------- */

/** Where a wipe is in the Drive's objects, kept between its rounds: the last
 *  key it passed over, and how many it could not remove. */
const WIPE_KEY = "drive.wipe";
type WipeAt = { after: string; kept: number };

/**
 * A round of the wipe over the Drive's objects: every upload under way
 * aborted, then every object under `drive/`, a listing and a removal at a
 * time. Objects the bucket refuses (a lock) are passed over, not asked for
 * again in this wipe once they stand alone, and counted. `done` once the
 * listing is at its end; `kept` is then how many stay in the bucket.
 */
export async function wipeDrive(env: Env, db: D1Database, calls: Calls): Promise<{ purged: number; done: boolean; kept: number }> {
  const bucket = bucketOf(env);
  let purged = 0;
  for (;;) {
    const { results } = await db
      .prepare("SELECT id, file, r2_upload, state FROM drive_uploads WHERE state = 'open' LIMIT ?1")
      .bind(IN_CHUNK)
      .all<UploadRow>();
    if (results.length === 0) break;
    const dropped = await dropUploads(env, db, results, Date.now(), calls);
    if (dropped.length > 0) await db.batch(uploadRowsGo(db, dropped.map((r) => r.id)));
    if (dropped.length < results.length) return { purged, done: false, kept: 0 };
  }
  const saved = await db.prepare("SELECT value FROM settings WHERE key = ?1").bind(WIPE_KEY).first<string>("value");
  const at: WipeAt = saved ? (JSON.parse(saved) as WipeAt) : { after: "", kept: 0 };
  const was = JSON.stringify(at);
  const list = (limit: number): Promise<R2Objects> => bucket.list({ prefix: DRIVE_PREFIX, limit, ...(at.after === "" ? {} : { startAfter: at.after }) });
  /**
   * Remove keys, in the listing's order, or find which of them the bucket
   * holds on to. False when the round's calls ran out: `at` says how far it
   * got. A bucket that refuses a call may have removed the keys it could,
   * or none (`look` finds out, once a listing); when none went the keys are
   * halved until the ones refused stand alone.
   */
  const settle = async (keys: readonly string[], look: boolean): Promise<boolean> => {
    if (keys.length === 0) return true;
    if (!calls.take()) return false;
    if (await removeStored(env, keys)) {
      purged += keys.length;
      return true;
    }
    if (keys.length === 1) {
      at.kept += 1;
      at.after = keys[0];
      return true;
    }
    if (look) {
      if (!calls.take()) return false;
      const asked = new Set(keys);
      const still = (await list(keys.length)).objects.map((o) => o.key).filter((key) => asked.has(key));
      if (still.length < keys.length) {
        purged += keys.length - still.length;
        at.kept += still.length;
        at.after = keys[keys.length - 1];
        return true;
      }
    }
    const half = Math.ceil(keys.length / 2);
    return (await settle(keys.slice(0, half), false)) && (await settle(keys.slice(half), false));
  };
  for (;;) {
    if (!calls.take()) return { purged, done: false, kept: at.kept };
    const keys = (await list(DELETE_BATCH)).objects.map((o) => o.key);
    if (keys.length === 0) break;
    const settled = await settle(keys, true);
    if (JSON.stringify(at) !== was) {
      await db
        .prepare("INSERT INTO settings (key, value) VALUES (?1, ?2) ON CONFLICT(key) DO UPDATE SET value = excluded.value")
        .bind(WIPE_KEY, JSON.stringify(at))
        .run();
    }
    if (!settled) return { purged, done: false, kept: at.kept };
  }
  await db.prepare("DELETE FROM settings WHERE key = ?1").bind(WIPE_KEY).run();
  return { purged, done: true, kept: at.kept };
}
