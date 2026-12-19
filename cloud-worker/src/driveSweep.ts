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
//   2. Uploads: abandoned ones dropped, finished ones' rows removed; and
//      links' rows past their time deleted, in the same batch.
//   3. Thumbnails: `pending` ones an hour old, `later` ones once their
//      month has turned (driveThumbs.ts), each with `THUMB_CALLS` calls:
//      read in the uploads' batch, written in the leftovers' read.
//   4. Leftovers: keys the bucket refused to remove, tried again.
//
// A run makes at most `DRIVE_SWEEP_CALLS` calls to the bucket and
// `DRIVE_SWEEP_QUERIES` queries to D1 (limits.ts), every round trip one: a
// purge round is a call and a batch, which deletes what the call removed
// and reads the next round's files; the uploads are a read and a batch, and
// so are the leftovers. Each duty leaves the ones after it theirs and stops
// before a step it cannot pay for, and a big purge continues on the next run.
//
// A bucket may hold a lock the worker cannot see. A removal the bucket
// refuses is never an error: the keys are noted (`drive_leftovers`) and
// tried again, and the wipe passes over them and counts them.

import { bucketOf } from "./driveBytes";
import type { Env } from "./env";
import { sweepThumbs, sweepThumbsMost, waitingOf, waitingRead } from "./driveThumbs";
import { DRIVE_PREFIX, driveKey, driveThumbKey } from "./layout";
import { DRIVE_UPLOAD_DONE_KEPT_MS, DRIVE_UPLOAD_KEPT_MS } from "./limits";
import { UNCOUNTED, leaving, type Queries } from "./schema";

/** R2 deletes at most this many keys in one call. */
const DELETE_BATCH = 1000;
/** D1 binds at most 100 values a statement. */
const IN_CHUNK = 90;
/** The files one round of the purge takes, and the versions: two keys each. */
const PURGE_FILES = 40;
const PURGE_VERSIONS = DELETE_BATCH / 2;

/** The calls to the bucket a run has left: every one takes one. */
export type Calls = { take(): boolean; readonly remaining: number };

/** The queries the uploads' duty and the leftovers' each make: a read and a
 *  batch. A purge round makes one. */
const DUTY_QUERIES = 2;

const chunks = <T>(all: readonly T[], size: number): T[][] =>
  Array.from({ length: Math.ceil(all.length / size) }, (_, i) => all.slice(i * size, (i + 1) * size));

const marks = (n: number, from = 1): string => Array.from({ length: n }, (_, i) => `?${i + from}`).join(", ");

/* ---------- Removing stored bytes ---------- */

/** An object to remove: its key, and when it was stored, as near as the
 *  rows say (ms). Only the order of `made` is read. */
export type Held = { key: string; made: number };

/** A run's calls, or `most` of them: what one step may spend. */
export const within = (calls: Calls, most: number): Calls => {
  let spent = 0;
  return {
    take: () => spent < most && calls.take() && (spent += 1) > 0,
    get remaining() {
      return Math.min(calls.remaining, most - spent);
    },
  };
};

/** Every call it may make, for a request: none is counted. */
export const UNMETERED: Calls = { take: () => true, remaining: Number.MAX_SAFE_INTEGER };

/** What one run has learnt of a lock: objects stored before `free` are not
 *  held, after `held` they are. A lock holds by age, so what the run learns
 *  stays true while it lasts. */
export type LockSeen = { free: number; held: number };
export const lockUnseen = (): LockSeen => ({ free: -Infinity, held: Infinity });

/**
 * The one function that removes the Drive's stored bytes. Answers what went
 * and what is still there.
 *
 * A bucket lock the worker cannot see refuses a key deleted on its own with
 * an error (R2's 10069), but among several keys R2 passes over a held one
 * and answers as if it went. A lock holds by age (or holds everything), so
 * under `drive/` the youngest key not known to be free goes alone first:
 * gone, nothing older is held; refused, the line between held and free is
 * found by halving, one key a call. What is free then goes in one call,
 * with the thumbnails, which sit outside `drive/` and are never held. `seen`
 * carries the line from one call to the next of a run. What `calls` leaves
 * no call for stays, and is answered as such.
 */
export async function removeStored(env: Env, items: readonly Held[], calls: Calls, seen: LockSeen = lockUnseen()): Promise<{ gone: string[]; kept: Held[] }> {
  const bucket = bucketOf(env);
  const gone: string[] = [];
  const kept: Held[] = [];
  // One key on its own: gone, held, or not asked (no call left).
  const alone = async (h: Held): Promise<"gone" | "held" | "unasked"> => {
    if (!calls.take()) return "unasked";
    try {
      await bucket.delete(h.key);
      gone.push(h.key);
      return "gone";
    } catch {
      return "held";
    }
  };
  const unique = [...new Map(items.map((h) => [h.key, h])).values()];
  const thumbs = unique.filter((h) => !h.key.startsWith(DRIVE_PREFIX));
  const held = unique.filter((h) => h.key.startsWith(DRIVE_PREFIX)).sort((a, b) => a.made - b.made || (a.key < b.key ? -1 : 1));
  // [lo, hi) is not known yet: before lo is free, from hi on held. Two
  // objects of the same age are never taken to be on the same side.
  let lo = held.findIndex((h) => h.made >= seen.free);
  if (lo < 0) lo = held.length;
  let hi = held.findIndex((h) => h.made > seen.held);
  if (hi < 0) hi = held.length;
  const free: Held[] = [...thumbs, ...held.slice(0, lo)];
  if (lo < hi && calls.remaining > 0) {
    // The youngest not known, alone: gone, everything up to it is free.
    const youngest = held[hi - 1];
    const first = await alone(youngest);
    if (first === "gone") {
      seen.free = Math.max(seen.free, youngest.made);
      free.push(...held.slice(lo, hi - 1));
      lo = hi;
    } else if (first === "held") {
      hi -= 1;
      seen.held = Math.min(seen.held, youngest.made);
      // Halving, while a call is left for the free ones after.
      while (lo < hi && calls.remaining > 1) {
        const mid = Math.floor((lo + hi) / 2);
        if ((await alone(held[mid])) === "gone") {
          seen.free = Math.max(seen.free, held[mid].made);
          free.push(...held.slice(lo, mid));
          lo = mid + 1;
        } else {
          seen.held = Math.min(seen.held, held[mid].made);
          hi = mid;
        }
      }
    }
  }
  // Not known still: kept, and tried again another day.
  kept.push(...held.slice(lo));
  for (const some of chunks(free, DELETE_BATCH)) {
    let removed = calls.take();
    if (removed) {
      try {
        await bucket.delete(some.map((h) => h.key));
      } catch {
        removed = false;
      }
    }
    if (removed) gone.push(...some.map((h) => h.key));
    else kept.push(...some);
  }
  return { gone, kept };
}

/** Notes objects nothing names any more that are still in the bucket. */
const note = (db: D1Database, items: readonly Held[]): D1PreparedStatement[] =>
  chunks(items, IN_CHUNK / 2).map((some) =>
    db
      .prepare(`INSERT OR REPLACE INTO drive_leftovers (key, made) VALUES ${some.map((_, i) => `(?${2 * i + 1}, ?${2 * i + 2})`).join(", ")}`)
      .bind(...some.flatMap((h) => [h.key, h.made])),
  );

const forget = (db: D1Database, keys: readonly string[]): D1PreparedStatement[] =>
  chunks(keys, IN_CHUNK).map((some) => db.prepare(`DELETE FROM drive_leftovers WHERE key IN (${marks(some.length)})`).bind(...some));

/**
 * Remove objects whose rows are let go of, and keep `drive_leftovers` true
 * to what happened: what stays is noted for the sweep. `noted`: they were
 * noted already, by the batch that let go of them, so what went is struck
 * off.
 */
export async function removeLetGo(env: Env, db: D1Database, items: readonly Held[], noted = false): Promise<boolean> {
  if (items.length === 0) return true;
  const { gone, kept } = await removeStored(env, items, UNMETERED);
  const writes = noted ? forget(db, gone) : note(db, kept);
  if (writes.length > 0) await db.batch(writes);
  return kept.length === 0;
}

/* ---------- The purge ---------- */

type DueRow = { space_id: string; file: string; id: string | null; stored: string | null; bytes: number | null; at: number | null; shared: number | null };

/** The objects some versions name, and their thumbnails, to remove: each
 *  object once, as old as the oldest version that names it. */
function heldBy(versions: readonly { stored: string; at: number; shared: boolean }[]): Held[] {
  const made = new Map<string, number>();
  for (const v of versions) if (!v.shared) made.set(v.stored, Math.min(made.get(v.stored) ?? v.at, v.at));
  return [...made].flatMap(([stored, at]) => [
    { key: driveKey(stored), made: at },
    { key: driveThumbKey(stored), made: at },
  ]);
}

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
SELECT d.space_id, d.id AS file, v.id, v.stored, v.bytes, v.at,
       EXISTS (SELECT 1 FROM drive_versions o WHERE o.stored = v.stored AND o.file <> v.file) AS shared
  FROM due d LEFT JOIN drive_versions v ON v.space_id = d.space_id AND v.file = d.id
 LIMIT ?3`;

/** A deleted folder (`g`) whose delete holds no file any more. */
const NO_FILES = "NOT EXISTS (SELECT 1 FROM drive_files f WHERE f.space_id = g.space_id AND f.deleted_with = g.id)";
const OLD_FOLDERS = `drive_sections s CROSS JOIN drive_folders g INDEXED BY drive_folders_deleted
        ON g.space_id = s.space_id AND g.deleted_with = '' AND g.deleted_at < ?1`;

/**
 * Remove what was deleted before `cutoff`. A round takes some files' next
 * versions out of the bucket (`removeStored`), then one batch deletes those
 * versions' rows and every row of a file that has no version left, notes
 * the keys the bucket refused, deletes the folders whose delete holds
 * nothing more, and reads the next round's files. Each round costs a query
 * and the calls it needs; it runs while the run has more than `hold` calls and any
 * `queries`. Answers how many files went.
 */
async function purge(env: Env, db: D1Database, cutoff: number, calls: Calls, hold: number, queries: Queries, seen: LockSeen): Promise<number> {
  if (queries.remaining === 0) return 0;
  const due = (): D1PreparedStatement => db.prepare(DUE_SQL).bind(cutoff, PURGE_FILES, PURGE_VERSIONS);
  // The folders a delete took, once it holds no file, and then the folder itself.
  const folders = (): D1PreparedStatement[] => [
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
  ];
  let next = (await db.batch<DueRow>([...folders(), due()])).at(-1)?.results ?? [];
  let purged = 0;
  while (next.length > 0 && calls.remaining > hold && queries.remaining > 0) {
    // One section a round: a statement names its section once.
    const space = next[0].space_id;
    const rows = next.filter((r) => r.space_id === space);
    const versions = rows.flatMap((r) =>
      r.id === null || r.stored === null ? [] : [{ file: r.file, id: r.id, stored: r.stored, bytes: r.bytes ?? 0, at: r.at ?? 0, shared: r.shared === 1 }],
    );
    const files = [...new Set(rows.map((r) => r.file))];
    const { kept: refused } = await removeStored(env, heldBy(versions), within(calls, calls.remaining - hold), seen);
    const none = "NOT EXISTS (SELECT 1 FROM drive_versions v WHERE v.space_id = ?1 AND v.file = t.FILE)";
    const emptied = (table: string, column: string): string =>
      `FROM ${table} WHERE t.space_id = ?1 AND t.${column} IN (${marks(files.length, 2)}) AND ${none.replace("FILE", column)}`;
    const gone = db.prepare(`DELETE ${emptied("drive_files AS t", "id")}`).bind(space, ...files);
    const statements = [
      ...note(db, refused),
      ...chunks(versions, IN_CHUNK).flatMap((some) => {
        const ids = some.map((v) => v.id);
        return [
          db.prepare(`DELETE FROM drive_thumbs WHERE space_id = ?1 AND version IN (${marks(ids.length, 2)})`).bind(space, ...ids),
          db.prepare(`DELETE FROM drive_versions WHERE id IN (${marks(ids.length)})`).bind(...ids),
        ];
      }),
      // What hangs on a file goes with its last version, and then its own row.
      ...BY_FILE.map((table) => db.prepare(`DELETE ${emptied(table, "file")}`).bind(space, ...files)),
      // Its tags and its words for search.
      ...["tags", "search_text"].map((table) => db.prepare(`DELETE ${emptied(`${table} AS t`, "fid")}`).bind(space, ...files)),
      // Its mentions: a Drive file's id is the workspace's, whichever section a row says.
      db
        .prepare(
          `DELETE FROM notifications AS t INDEXED BY notifications_file
            WHERE t.file_id IN (${marks(files.length, 2)}) AND ${none.replace("FILE", "file_id")}`,
        )
        .bind(space, ...files),
      db
        .prepare(
          `UPDATE drive_sections SET bytes = bytes - ?${files.length + 2}, files = files - (SELECT COUNT(*) ${emptied("drive_files AS t", "id")})
            WHERE space_id = ?1`,
        )
        .bind(space, ...files, versions.reduce((sum, v) => sum + v.bytes, 0)),
      gone,
      ...folders(),
      due(),
    ];
    const answers = await db.batch<DueRow>(statements);
    purged += answers[statements.indexOf(gone)]?.meta.changes ?? 0;
    next = answers.at(-1)?.results ?? [];
  }
  return purged;
}

/* ---------- Uploads ---------- */

type UploadRow = { id: string; file: string; r2_upload: string; state: "open" | "stored"; touched_at: number };

/** Take uploads' bytes out of the bucket: a multipart upload aborted (a
 *  call each), the stored objects removed (one call). An upload R2 holds no
 *  more is done with. Answers the ones that are out, and the keys of theirs
 *  the bucket refused to remove (`uploadsGo` deletes and notes them). */
async function dropUploads(env: Env, rows: readonly UploadRow[], calls: Calls, seen: LockSeen = lockUnseen()): Promise<{ out: UploadRow[]; refused: Held[] }> {
  const out: UploadRow[] = [];
  for (const row of rows.filter((r) => r.state === "open")) {
    if (!calls.take()) return { out, refused: [] };
    await bucketOf(env)
      .resumeMultipartUpload(driveKey(`${row.file}/${row.id}`), row.r2_upload)
      .abort()
      .catch(() => undefined);
    out.push(row);
  }
  const stored = rows.filter((r) => r.state === "stored");
  if (stored.length === 0 || calls.remaining === 0) return { out, refused: [] };
  const { kept } = await removeStored(env, stored.map((r) => ({ key: driveKey(`${r.file}/${r.id}`), made: r.touched_at })), calls, seen);
  return { out: [...out, ...stored], refused: kept };
}

/** The rows of dropped uploads, their parts with them, and their keys the
 *  bucket refused noted. */
const uploadsGo = (db: D1Database, dropped: { out: readonly UploadRow[]; refused: readonly Held[] }): D1PreparedStatement[] => [
  ...chunks(dropped.out.map((r) => r.id), IN_CHUNK).flatMap((some) => [
    db.prepare(`DELETE FROM drive_parts WHERE upload IN (${marks(some.length)})`).bind(...some),
    db.prepare(`DELETE FROM drive_uploads WHERE id IN (${marks(some.length)})`).bind(...some),
  ]),
  ...note(db, dropped.refused),
];

/** Drop the uploads nobody touched for `DRIVE_UPLOAD_KEPT_MS`. Answers how
 *  many were dropped, and the statements that delete their rows and the
 *  rows of the ones that became a version a day ago, for the caller's batch. */
async function sweepUploads(env: Env, db: D1Database, now: number, calls: Calls, hold: number, seen: LockSeen): Promise<{ dropped: number; statements: D1PreparedStatement[] }> {
  const most = Math.max(0, calls.remaining - hold);
  const { results } = await db
    .prepare("SELECT id, file, r2_upload, state, touched_at FROM drive_uploads WHERE touched_at < ?1 AND state <> 'done' ORDER BY touched_at LIMIT ?2")
    .bind(now - DRIVE_UPLOAD_KEPT_MS, most)
    .all<UploadRow>();
  const budget: Calls = {
    take: () => calls.remaining > hold && calls.take(),
    get remaining() {
      return calls.remaining - hold;
    },
  };
  const dropped = await dropUploads(env, results, budget, seen);
  return {
    dropped: dropped.out.length,
    statements: [
      ...uploadsGo(db, dropped),
      db.prepare("DELETE FROM drive_uploads WHERE touched_at < ?1 AND state = 'done'").bind(now - DRIVE_UPLOAD_DONE_KEPT_MS),
    ],
  };
}

/* ---------- Leftovers ---------- */

/**
 * Try the leftover objects again, the oldest first (`removeStored`): a lock
 * lets the oldest go first. Answers how many went. `before` are the
 * thumbnails' writes, sent with the read.
 */
async function sweepLeftovers(env: Env, db: D1Database, calls: Calls, queries: Queries, before: D1PreparedStatement[], seen: LockSeen): Promise<number> {
  if (calls.remaining === 0 || queries.remaining < DUTY_QUERIES) {
    if (before.length > 0 && queries.remaining > 0) await db.batch(before);
    return 0;
  }
  const read = db.prepare("SELECT key, made FROM drive_leftovers ORDER BY made LIMIT ?1").bind(DELETE_BATCH);
  const results = ((await db.batch([...before, read])).at(-1)?.results ?? []) as Held[];
  const { gone } = await removeStored(env, results, calls, seen);
  if (gone.length > 0) await db.batch(forget(db, gone));
  return gone.length;
}

/* ---------- The daily sweep ---------- */

export type DriveSweepReport = { purged: number; uploads: number; thumbs: number; leftovers: number };

/**
 * The Drive's duties in one run of the daily sweep. `kept` is how long a
 * deleted file stays; `calls` what the run may ask of the bucket, `queries`
 * what it may ask of D1. Each duty leaves the next ones a call or two and
 * the queries they make, so a long purge starves none of them: the uploads,
 * with the links past their time in their batch, the thumbnails, then the
 * leftovers.
 */
export async function sweepDrive(env: Env, db: D1Database, now: number, kept: number, calls: Calls, queries: Queries): Promise<DriveSweepReport> {
  // What the run learns of a lock, shared by its duties.
  const seen = lockUnseen();
  const purged = await purge(env, db, now - kept, calls, 6, leaving(queries, 2 * DUTY_QUERIES), seen);
  let uploads = 0;
  let thumbs = { taken: 0, writes: [] as D1PreparedStatement[] };
  if (leaving(queries, DUTY_QUERIES).remaining >= DUTY_QUERIES) {
    const swept = await sweepUploads(env, db, now, calls, 2, seen);
    const most = sweepThumbsMost(calls.remaining);
    const answers = await db.batch([
      ...swept.statements,
      db.prepare("DELETE FROM drive_links WHERE until < ?1").bind(now),
      ...(most > 0 ? [waitingRead(db, now, most)] : []),
    ]);
    uploads = swept.dropped;
    if (most > 0) thumbs = await sweepThumbs(env, db, waitingOf(answers.at(-1)?.results ?? [], most), now, calls);
  }
  const leftovers = await sweepLeftovers(env, db, calls, queries, thumbs.writes, seen);
  return { purged, uploads, thumbs: thumbs.taken, leftovers };
}

/* ---------- Erasing a section ---------- */

type ErasedRow = { file: string; id: string; stored: string; at: number; shared: number };

/**
 * Take a section's Drive out of the bucket: its uploads under way, then
 * the objects its versions name that no other section's version names, a
 * call for every 500 versions. A round is one batch: it deletes the rows of
 * what the round took out and reads what is left, so the next round finds
 * it; it runs while `queries` has one. `done` once nothing of it is in the
 * bucket: its other rows are then `driveRowsGo`'s to delete.
 */
export async function eraseDrive(
  env: Env,
  db: D1Database,
  space: string,
  calls: number,
  queries: Queries = UNCOUNTED,
): Promise<{ spent: number; purged: number; done: boolean }> {
  let spent = 0;
  let purged = 0;
  const budget: Calls = {
    take: () => spent < calls && (spent += 1) > 0,
    get remaining() {
      return calls - spent;
    },
  };
  /** Run `writes`, and read what is left of it to take out. */
  const round = async (writes: D1PreparedStatement[]): Promise<{ uploads: UploadRow[]; versions: ErasedRow[] }> => {
    const answers = await db.batch([
      ...writes,
      db.prepare("SELECT id, file, r2_upload, state, touched_at FROM drive_uploads WHERE space_id = ?1 AND state <> 'done' LIMIT ?2").bind(space, IN_CHUNK),
      db
        .prepare(
          `SELECT v.file, v.id, v.stored, v.at,
                  EXISTS (SELECT 1 FROM drive_versions o WHERE o.stored = v.stored AND o.space_id <> v.space_id) AS shared
             FROM drive_versions v WHERE v.space_id = ?1 LIMIT ?2`,
        )
        .bind(space, PURGE_VERSIONS),
    ]);
    return { uploads: (answers.at(-2)?.results ?? []) as UploadRow[], versions: (answers.at(-1)?.results ?? []) as ErasedRow[] };
  };
  if (queries.remaining === 0) return { spent, purged, done: false };
  let left = await round([]);
  for (;;) {
    if (left.uploads.length === 0 && left.versions.length === 0) return { spent, purged, done: true };
    if (queries.remaining === 0) return { spent, purged, done: false };
    if (left.uploads.length > 0) {
      const dropped = await dropUploads(env, left.uploads, budget);
      const writes = uploadsGo(db, dropped);
      if (dropped.out.length < left.uploads.length) {
        if (writes.length > 0) await db.batch(writes);
        return { spent, purged, done: false };
      }
      left = await round(writes);
      continue;
    }
    if (budget.remaining === 0) return { spent, purged, done: false };
    const { kept } = await removeStored(env, heldBy(left.versions.map((v) => ({ ...v, shared: v.shared === 1 }))), budget);
    purged += left.versions.length;
    left = await round([
      ...note(db, kept),
      ...chunks(left.versions.map((v) => v.id), IN_CHUNK).map((ids) => db.prepare(`DELETE FROM drive_versions WHERE id IN (${marks(ids.length)})`).bind(...ids)),
    ]);
  }
}

/** Every row of a section's Drive, once `eraseDrive` is done with it: one
 *  statement a table, in the batch that deletes the section's own rows. */
export const driveRowsGo = (db: D1Database, space: string): D1PreparedStatement[] => [
  db.prepare("DELETE FROM drive_parts WHERE upload IN (SELECT id FROM drive_uploads WHERE space_id = ?1)").bind(space),
  // The mentions on its files, whichever section each row says: before the files' rows.
  db
    .prepare("DELETE FROM notifications INDEXED BY notifications_file WHERE file_id IN (SELECT id FROM drive_files WHERE space_id = ?1)")
    .bind(space),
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
 * aborted, then every object under `drive/`, a listing, a removal and a
 * listing again at a time. Objects the bucket holds (a lock) are passed
 * over, not asked for again in this wipe, and counted. `done` once the
 * listing is at its end; `kept` is then how many stay in the bucket.
 */
export async function wipeDrive(env: Env, db: D1Database, calls: Calls): Promise<{ purged: number; done: boolean; kept: number }> {
  const bucket = bucketOf(env);
  let purged = 0;
  for (;;) {
    const { results } = await db
      .prepare("SELECT id, file, r2_upload, state, touched_at FROM drive_uploads WHERE state = 'open' LIMIT ?1")
      .bind(IN_CHUNK)
      .all<UploadRow>();
    if (results.length === 0) break;
    const dropped = await dropUploads(env, results, calls);
    const writes = uploadsGo(db, dropped);
    if (writes.length > 0) await db.batch(writes);
    if (dropped.out.length < results.length) return { purged, done: false, kept: 0 };
  }
  const saved = await db.prepare("SELECT value FROM settings WHERE key = ?1").bind(WIPE_KEY).first<string>("value");
  const at: WipeAt = saved ? (JSON.parse(saved) as WipeAt) : { after: "", kept: 0 };
  const list = (limit: number): Promise<R2Objects> => bucket.list({ prefix: DRIVE_PREFIX, limit, ...(at.after === "" ? {} : { startAfter: at.after }) });
  // A window of the listing at a time: removed in one call, then listed
  // again, since R2 passes over a held key among several without a word.
  // What is still there was held: counted, and passed over.
  for (;;) {
    if (calls.remaining < 3) return { purged, done: false, kept: at.kept };
    calls.take();
    const keys = (await list(DELETE_BATCH)).objects.map((o) => o.key);
    if (keys.length === 0) break;
    calls.take();
    await bucket.delete(keys).catch(() => undefined);
    calls.take();
    const last = keys[keys.length - 1];
    const still = (await list(keys.length)).objects.filter((o) => o.key <= last).length;
    purged += keys.length - still;
    at.kept += still;
    at.after = last;
    await db
      .prepare("INSERT INTO settings (key, value) VALUES (?1, ?2) ON CONFLICT(key) DO UPDATE SET value = excluded.value")
      .bind(WIPE_KEY, JSON.stringify(at))
      .run();
  }
  await db.prepare("DELETE FROM settings WHERE key = ?1").bind(WIPE_KEY).run();
  return { purged, done: true, kept: at.kept };
}
