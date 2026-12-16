// The daily sweep (a cron trigger, index.ts): every stored copy of a file —
// blobs/<fileId>/<hash>, in the shared workspace and in every space — that
// its section's file list (files.ts) does not point at, and that has been
// stored for more than a day, is deleted.
//
// The file list is the one word on what is live, so this one rule covers
// every way a copy is left behind: a file deleted, a version replaced, an
// upload whose change never landed, a push cut short and never resumed. The
// worker is the one place that sees every list and the whole bucket, so it
// is the one that collects; no device deletes a copy.
//
// The day is the grace a copy needs between its upload and the change that
// names it: a push uploads first and sends its change after, and a lost race
// retries. The engine remembers an upload for half of it
// (`UPLOADED_TTL_MS`, engine/src/cloud/unit.rs) and uploads again after, so a
// copy it still counts on is never one this takes. Change both.
//
// A run is bounded: Workers Free allows 50 calls to the bucket in one
// invocation, and this makes at most SWEEP_CALLS. Reading a file list is a
// call to the database, not the bucket. Each day starts further
// round the sections (SWEEP_STRIDE of them), so one that a run did not reach
// is reached on a later one: every shared document is a section, and a
// bucket soon holds more than a run goes through. The version store
// (versions/) is not this: it has its own grace and its own collector
// (engine/src/cloud/versions.rs).
//
// The same run ends what is over (`sweepShares`), first: a share deleted
// thirty days ago is erased — what it stored, then its rows — and so is a
// shared document that never got its document, a day after it was made: the
// device that was sharing it never finished, and nobody can see it. And
// before any of it, what people were told ninety days ago goes
// (notifications.ts): one statement, and no call to the bucket.
//
// The Drive's duties ride the same run (driveSweep.ts), after the shares and
// before the copies, with calls of their own (`DRIVE_SWEEP_CALLS`): what was
// deleted thirty days ago is purged, abandoned uploads are dropped, and keys
// the bucket would not let go of are tried again.

import { sweepDrive } from "./driveSweep";
import type { Env } from "./env";
import { BLOBS_PREFIX, SPACES_PREFIX, SPACE_ID_RE } from "./layout";
import { DRIVE_SWEEP_CALLS } from "./limits";
import { withDb } from "./schema";
import { dropMount } from "./mounts";
import { eraseSpace, parentIdOf, spaceStore } from "./spaces";

/** How long a copy no file list names is left alone. */
export const SWEEP_MIN_AGE_MS = 24 * 60 * 60 * 1000;
/** Calls to the bucket one run may make for the documents — with the
 *  Drive's `DRIVE_SWEEP_CALLS`, under Workers Free's 50. */
export const SWEEP_CALLS = 28;
/** How far round the sections each day's run starts from the last one's. */
export const SWEEP_STRIDE = 10;
/** How long a deleted share can be restored (`deleted_at`, schema.ts), and
 *  a deleted Drive file. */
export const DELETED_KEPT_MS = 30 * 24 * 60 * 60 * 1000;
/** How long a notification is kept, read or not. */
export const NOTIFICATIONS_KEPT_MS = 90 * 24 * 60 * 60 * 1000;
/** Calls to the bucket a run spends on erasing what is over, at most. */
const ERASE_CALLS = 12;
/** R2 deletes at most this many keys in one call. */
const DELETE_BATCH = 1000;
const DAY_MS = 24 * 60 * 60 * 1000;

export type SweepReport = {
  /** The sections the bucket holds: the shared workspace and each space. */
  sections: number;
  /** Those this run went all the way through. */
  swept: number;
  /** Copies deleted. */
  deleted: number;
  /** Sections passed over because the database holds no file list of
   *  them, or could not answer: a list it cannot read never names nothing. */
  unreadable: number;
  /** Shares erased: deleted thirty days ago, or never given a document. */
  erased: number;
  /** The Drive: files purged, uploads dropped, leftover keys removed. */
  drive: { purged: number; uploads: number; leftovers: number };
};

/** The calls one run has left: every bucket call takes one. */
class Budget {
  constructor(private left: number) {}
  take(): boolean {
    if (this.left <= 0) return false;
    this.left -= 1;
    return true;
  }
  get remaining(): number {
    return this.left;
  }
}

type Outcome = "swept" | "cut" | "unreadable";

export async function sweep(env: Env, now: number): Promise<SweepReport> {
  const budget = new Budget(SWEEP_CALLS);
  const report: SweepReport = { sections: 0, swept: 0, deleted: 0, unreadable: 0, erased: 0, drive: { purged: 0, uploads: 0, leftovers: 0 } };
  await withDb(env, (db) => db.prepare("DELETE FROM notifications WHERE at < ?").bind(now - NOTIFICATIONS_KEPT_MS).run());
  await sweepShares(env, now, budget, report);
  await eraseUnfilled(env, now, budget, report);
  // The Drive's duties, with calls of their own. A database that cannot
  // answer leaves them for tomorrow.
  const drive = await withDb(env, (db) => sweepDrive(env, db, now, DELETED_KEPT_MS, new Budget(DRIVE_SWEEP_CALLS)));
  if (drive) report.drive = drive;

  // The shared workspace, then every space the bucket holds a prefix for.
  const sections: string[] = [""];
  let cursor: string | undefined;
  do {
    if (!budget.take()) return report;
    const page = await env.DATA.list({ prefix: SPACES_PREFIX, delimiter: "/", cursor });
    for (const p of page.delimitedPrefixes) {
      const id = p.slice(SPACES_PREFIX.length, -1);
      if (SPACE_ID_RE.test(id)) sections.push(id);
    }
    cursor = page.truncated ? page.cursor : undefined;
  } while (cursor);
  sections.sort();
  report.sections = sections.length;

  const start = (Math.floor(now / DAY_MS) * SWEEP_STRIDE) % sections.length;
  for (let i = 0; i < sections.length; i++) {
    const id = sections[(start + i) % sections.length];
    const outcome = await sweepSection(id === "" ? env : spaceStore(env, id), id, now, budget, report);
    if (outcome === "unreadable") report.unreadable += 1;
    if (outcome === "swept") report.swept += 1;
    if (outcome === "cut" || budget.remaining === 0) break;
  }
  return report;
}

/**
 * Erase the shares deleted thirty days ago — the top one of each tree that
 * was deleted together; what was beneath it goes with it. One that takes
 * more calls than a run has for this is finished by the next day's: its rows
 * go last, so it is found again.
 */
async function sweepShares(env: Env, now: number, budget: Budget, report: SweepReport): Promise<void> {
  const over = await withDb(env, async (db) => {
    const { results } = await db
      .prepare(
        `SELECT s.id FROM spaces s
          WHERE s.deleted_at IS NOT NULL AND s.deleted_at < ?1
            AND NOT EXISTS (SELECT 1 FROM spaces p WHERE p.id = s.parent AND p.deleted_at IS NOT NULL)
          ORDER BY s.deleted_at LIMIT 20`,
      )
      .bind(now - DELETED_KEPT_MS)
      .all<{ id: string }>();
    return results;
  });
  let left = ERASE_CALLS;
  for (const share of over ?? []) {
    if (left < 4) return;
    const parent = await parentIdOf(env, share.id);
    const erased = await eraseSpace(env, share.id, left - 2);
    if (!erased) return;
    for (let i = 0; i < erased.spent; i += 1) budget.take();
    left -= erased.spent;
    if (erased.remaining) continue;
    report.erased += 1;
    // The section it sat in stops saying where.
    if (parent) await dropMount(env, parent, share.id);
  }
}

/**
 * Erase the shared documents that never got their document: made more than
 * a day ago, and their file list holds no file — the device that was sharing
 * one did not finish, and nobody can see it. Read off the database, not the
 * bucket, which may hold nothing of one at all. One whose list is not in the
 * database yet is not one of them.
 */
async function eraseUnfilled(env: Env, now: number, budget: Budget, report: SweepReport): Promise<void> {
  const unfilled = await withDb(env, async (db) => {
    const { results } = await db
      .prepare(
        `SELECT s.id FROM spaces s JOIN sections c ON c.space_id = s.id
          WHERE s.kind = 'document' AND s.deleted_at IS NULL AND s.created_at < ?1 AND c.files = 0
          LIMIT 10`,
      )
      .bind(now - SWEEP_MIN_AGE_MS)
      .all<{ id: string }>();
    return results;
  });
  for (const { id } of unfilled ?? []) {
    if (budget.remaining < 2) return;
    const parent = await parentIdOf(env, id);
    const erased = await eraseSpace(env, id, 2);
    for (let i = 0; i < (erased?.spent ?? 0); i += 1) budget.take();
    if (!erased || erased.remaining) return;
    report.erased += 1;
    if (parent) await dropMount(env, parent, id);
  }
}

/**
 * One section (`env` scoped to it, `id` its id): list its copies, then read
 * its file list, then delete what the list does not name and is past the
 * grace. The list is read after the listing, so a change that lands
 * meanwhile and names a copy keeps it. One call is held back while listing
 * — one delete — so a long listing still collects what it found.
 */
async function sweepSection(env: Env, id: string, now: number, budget: Budget, report: SweepReport): Promise<Outcome> {
  const old: string[] = [];
  let cursor: string | undefined;
  let cut = false;
  do {
    if (budget.remaining <= 1) {
      cut = true;
      break;
    }
    budget.take();
    const page = await env.DATA.list({ prefix: BLOBS_PREFIX, cursor });
    for (const obj of page.objects) {
      if (now - obj.uploaded.getTime() > SWEEP_MIN_AGE_MS) old.push(obj.key);
    }
    cursor = page.truncated ? page.cursor : undefined;
  } while (cursor);
  if (old.length === 0) return cut ? "cut" : "swept";

  const named = await namedCopies(env, id);
  if (named === null) return "unreadable";

  const gone = old.filter((key) => !named.has(key));
  for (let i = 0; i < gone.length; i += DELETE_BATCH) {
    if (!budget.take()) return "cut";
    const batch = gone.slice(i, i + DELETE_BATCH);
    await env.DATA.delete(batch);
    report.deleted += batch.length;
  }
  return cut ? "cut" : "swept";
}

/**
 * The copies a section's file list points at — `blobs/<fileId>/<hash>` for
 * every file it holds. A section with no list yet, or a database that cannot
 * say, is null, and the section is left alone rather than swept on a guess.
 */
async function namedCopies(env: Env, id: string): Promise<Set<string> | null> {
  return withDb(env, async (db) => {
    const [head, live] = await db.batch<{ fid: string; hash: string }>([
      db.prepare("SELECT 1 FROM sections WHERE space_id = ?1").bind(id),
      db.prepare("SELECT fid, hash FROM files WHERE space_id = ?1 AND gone = 0").bind(id),
    ]);
    if (head.results.length === 0) return null;
    return new Set(live.results.map((r) => `${BLOBS_PREFIX}${r.fid}/${r.hash}`));
  });
}
