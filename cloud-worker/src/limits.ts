// What a domain's devices and agents may spend in a day, and what they have
// spent — the one source of these numbers. The engine and the CLI hold none
// of their own: every poll, `/api/meta`, the agent's `me` and its login carry
// `limits` for the domain's plan, and a client keeps the last answer. The
// shape is a contract (`Limits`, engine/src/cloud/pace.rs; the CLI reads
// `cliDaily`, cli/src/usage.rs) — change all.
//
// What they protect: on Workers Free the whole Cloudflare account answers
// `cap` requests a day, every Worker on it together, and past that every
// request gets Cloudflare's error page until 00:00 UTC. A request the worker
// refuses has been counted already, so these are numbers for a client to stop
// sending by. The worker's own loop catchers (`DEVICE_LIMIT`, `AGENT_LIMIT`,
// api.ts) only catch a loop; they never keep the account inside its day.
//
// The plan is the superadmin's to say (`settings`, key `plan`); until they
// do, and whenever the database cannot answer, it is Free — the tighter
// numbers. `fleetToday` is everyone's own report of their requests today
// (`x-doklin-used`, one `usage` row per credential): a number a client
// reports wrongly can only make devices slower. Public page views and other
// Workers on the account are not in it; the fleet thresholds leave that room.
//
// `drive` is what the Drive takes (docs/drive-plan.md, *Limits and settings*):
// the largest file and what every section's Drive may hold together, both the
// superadmin's to set (`settings`, keys `drive.maxFile` and `drive.cap`), and
// an upload's part. Every other number of the Drive is below too, the
// worker's to apply: no client holds one.
//
// `cutOffsToday` and `cutOffsWeek` are the same kind of number: each client's
// own count of its requests Cloudflare cut off (`x-doklin-cut`, a `cut_offs`
// row per credential and day). On Workers Free a request past 10 ms of CPU is
// stopped and answered with Cloudflare's error page — the worker never knows,
// so only whoever was answered can say. Shown in the Cloud panel, so whoever
// looks after the domain sees it happen.

import type { Env } from "./env";
import { withDb } from "./schema";
import type { DriveLimits, Limits, Plan, UsageAllowances } from "./wire";

/** What every client reports and the database sums: none of it the plan's. */
type Reported = Pick<Limits, "fleetToday" | "cutOffsToday" | "cutOffsWeek">;

/* ---------- The Drive's numbers ---------- */

/** The folders one section's Drive holds, so its folder tree is one answer. */
export const DRIVE_MAX_FOLDERS = 2000;
/** The files a page of a Drive folder's listing carries. */
export const DRIVE_PAGE_ROWS = 100;
/** An upload's part: every one but the last is exactly this long. R2 wants
 *  them equal and at least 5 MiB, and Workers Free takes a body of 100 MB. */
export const DRIVE_PART_BYTES = 50_000_000;
/** The parts R2 takes of one upload: with a part's length, the largest file
 *  a superadmin can allow. */
export const DRIVE_MOST_PARTS = 10_000;
/** The largest Drive file, and what every section's Drive may hold together,
 *  until the superadmin says otherwise. */
export const DRIVE_MAX_FILE_BYTES = 10_000_000_000;
export const DRIVE_CAP_BYTES = 100_000_000_000;
/** The least a superadmin can set the cap to. */
export const DRIVE_MIN_CAP_BYTES = 1_000_000_000;
/** How long an upload nobody touches is kept before the sweep drops it, and
 *  how long a finished one answers its commit again. */
export const DRIVE_UPLOAD_KEPT_MS = 2 * 24 * 60 * 60 * 1000;
export const DRIVE_UPLOAD_DONE_KEPT_MS = 24 * 60 * 60 * 1000;
/** A download link's life in hours, when its maker says none, and the most
 *  they can say. */
export const DRIVE_LINK_HOURS = 24;
export const DRIVE_LINK_MOST_HOURS = 72;
/** How long a `view` link, an app's own player's, lasts. */
export const DRIVE_VIEW_LINK_MS = 6 * 60 * 60 * 1000;
/** Calls to the bucket the Drive's duties make in one run of the daily
 *  sweep. With `SWEEP_CALLS` (sweep.ts) under Workers Free's 50. */
export const DRIVE_SWEEP_CALLS = 16;
/** Queries to D1 the Drive's duties make in one run of the daily sweep, at
 *  most: a share of the run's `D1_QUERIES_PER_INVOCATION`. */
export const DRIVE_SWEEP_QUERIES = 15;
/** The thumbnails one run of the daily sweep makes, at most, inside the
 *  Drive's calls and queries: `later` ones once their month has passed,
 *  `pending` ones `DRIVE_THUMB_PENDING_MS` old. */
export const DRIVE_SWEEP_THUMBS = 4;
/** The waiting thumbnails a commit that made one also takes, after its
 *  answer: so a month's backlog clears as people upload. */
export const DRIVE_THUMBS_BESIDE = 2;
/** How old a `pending` thumbnail is before it is taken again: its maker was
 *  cut off, or Cloudflare could not answer then. */
export const DRIVE_THUMB_PENDING_MS = 60 * 60 * 1000;
/** The largest image the Images binding is given, and the largest video
 *  Media Transformations is: Cloudflare's own limits. Larger: no thumbnail. */
export const DRIVE_IMAGE_THUMB_BYTES = 20_000_000;
export const DRIVE_VIDEO_THUMB_BYTES = 100_000_000;
/** The box each thumbnail fits in: the small one, sent with every listing,
 *  and the larger one, `preview`'s. */
export const DRIVE_THUMB_SMALL_PX = 192;
export const DRIVE_THUMB_LARGE_PX = 1280;
/** The small thumbnail is kept in D1 only up to this many bytes of WebP. */
export const DRIVE_THUMB_SMALL_BYTES = 8000;
/** An SVG up to this size is drawn by the apps themselves (`self`). */
export const DRIVE_SVG_SELF_BYTES = 1_000_000;
/** The longest comment on a Drive file, in characters. */
export const DRIVE_COMMENT_CHARS = 10_000;
/** The longest description of a Drive file, in characters. */
export const DRIVE_DESC_MAX = 1_000;
/** Queries to D1 erasing what is over makes, at most: in a run of the daily
 *  sweep, where the shares leave one document's erasing of it for the
 *  documents never filled, and in a `DELETE /api/spaces/<id>` that erases
 *  one holding nothing. */
export const ERASE_QUERIES = 20;

/** What the Drive takes until the superadmin says otherwise. */
export const DRIVE_LIMITS: DriveLimits = { maxFileBytes: DRIVE_MAX_FILE_BYTES, capBytes: DRIVE_CAP_BYTES, partBytes: DRIVE_PART_BYTES };

const DRIVE_MAX_FILE_KEY = "drive.maxFile";
const DRIVE_CAP_KEY = "drive.cap";

/** A size as a sentence says one: decimal units, one decimal at most. */
export function sayBytes(bytes: number): string {
  for (const [unit, size] of [["GB", 1e9], ["MB", 1e6], ["KB", 1e3]] as const) {
    if (bytes >= size) return `${Math.round((bytes / size) * 10) / 10} ${unit}`;
  }
  return `${bytes} bytes`;
}

/** Why a largest file or a cap is not one a superadmin can set, or null. */
const maxFileProblem = (n: unknown): string | null =>
  typeof n === "number" && Number.isSafeInteger(n) && n >= DRIVE_PART_BYTES && n <= DRIVE_MOST_PARTS * DRIVE_PART_BYTES
    ? null
    : `The largest file the Drive takes is set between ${sayBytes(DRIVE_PART_BYTES)} and ${sayBytes(DRIVE_MOST_PARTS * DRIVE_PART_BYTES)}.`;
const capProblem = (n: unknown): string | null =>
  typeof n === "number" && Number.isSafeInteger(n) && n >= DRIVE_MIN_CAP_BYTES
    ? null
    : `The Drive holds at least ${sayBytes(DRIVE_MIN_CAP_BYTES)}: set its limit to that or more.`;

/** The Drive's limits out of `settings` rows: a value that is not one a
 *  superadmin could have set is the default. */
function driveLimitsFrom(rows: readonly { key?: unknown; value?: unknown }[]): DriveLimits {
  const said = (key: string, problem: (n: unknown) => string | null, otherwise: number): number => {
    const value = rows.find((r) => r.key === key)?.value;
    const n = typeof value === "string" && /^\d{1,16}$/.test(value) ? Number(value) : null;
    return n !== null && problem(n) === null ? n : otherwise;
  };
  return {
    maxFileBytes: said(DRIVE_MAX_FILE_KEY, maxFileProblem, DRIVE_MAX_FILE_BYTES),
    capBytes: said(DRIVE_CAP_KEY, capProblem, DRIVE_CAP_BYTES),
    partBytes: DRIVE_PART_BYTES,
  };
}

const SETTINGS_READ = `SELECT key, value FROM settings WHERE key IN ('plan', '${DRIVE_MAX_FILE_KEY}', '${DRIVE_CAP_KEY}')`;

/** The Drive's limits as they are now, for a route that applies them. */
export async function readDriveLimits(db: D1Database): Promise<DriveLimits> {
  return driveLimitsFrom((await db.prepare(SETTINGS_READ).all<{ key: string; value: string }>()).results);
}

/** The queries one Worker invocation may make to D1 on Workers Free: a
 *  statement run on its own is one, a batch is one, whatever it holds. Past
 *  it D1 refuses every query the invocation makes. The daily sweep's run
 *  makes at most this many, every round trip of it counted (sweep.ts). */
export const D1_QUERIES_PER_INVOCATION = 50;

/** Requests a day the whole account answers on Workers Free. */
const FREE_REQUESTS = 100_000;

const TABLE: Readonly<Record<Plan, Omit<Limits, "plan" | "drive" | keyof Reported>>> = {
  free: {
    cap: FREE_REQUESTS,
    bulkPerSecond: 4,
    deviceBulk: 10_000,
    deviceCeiling: 15_000,
    fleetBulkWaits: 60_000,
    fleetSlow: 85_000,
    cliDaily: 5_000,
    manyNew: 200,
  },
  // 10M requests a month are included and the rest is billed, never cut off:
  // what is left is a ceiling on a device gone wrong.
  paid: {
    cap: null,
    bulkPerSecond: 20,
    deviceBulk: null,
    deviceCeiling: 200_000,
    fleetBulkWaits: null,
    fleetSlow: null,
    cliDaily: 50_000,
    manyNew: 200,
  },
};

export const isPlan = (v: unknown): v is Plan => typeof v === "string" && Object.hasOwn(TABLE, v);

/** What each plan allows the whole account, as the usage view sets what it
 *  used against (usage.ts): Cloudflare's pricing pages, Workers, D1 and R2.
 *  Free stops a request, a query or a write past its day's allowance until
 *  00:00 UTC and cuts a request off past 10 ms of CPU; Paid bills past its
 *  month's. R2's free allowance is the same on both. */
export const ALLOWANCES: Readonly<Record<Plan, UsageAllowances>> = {
  free: {
    requests: { amount: FREE_REQUESTS, per: "day" },
    rowsRead: { amount: 5_000_000, per: "day" },
    rowsWritten: { amount: 100_000, per: "day" },
    database: 500e6,
    databases: 5e9,
    bucket: 10e9,
    classA: 1_000_000,
    classB: 10_000_000,
    cpuMs: 10,
  },
  paid: {
    requests: { amount: 10_000_000, per: "month" },
    rowsRead: { amount: 25_000_000_000, per: "month" },
    rowsWritten: { amount: 50_000_000, per: "month" },
    database: 10e9,
    databases: 5e9,
    bucket: 10e9,
    classA: 1_000_000,
    classB: 10_000_000,
    cpuMs: null,
  },
};

const NOT_SAID: Reported = { fleetToday: null, cutOffsToday: null, cutOffsWeek: null };

export const limitsFor = (plan: Plan, reported: Reported = NOT_SAID, drive: DriveLimits = DRIVE_LIMITS): Limits => ({
  plan,
  ...TABLE[plan],
  drive,
  ...reported,
});

/** What a client is told when the database cannot say: Free, and nothing reported. */
export const UNKNOWN_LIMITS: Limits = limitsFor("free");

/** The UTC day a moment is in — what `usage.day` holds and the reset is at. */
export const dayOf = (ms: number): number => Math.floor(ms / 86_400_000);

/** How many UTC days a cut-off is counted for: today and the six before.
 *  Every client keeps as many (pace.rs, cli/src/usage.rs, src/web/http.ts):
 *  change all, as a test in the engine holds them. */
export const CUT_OFF_DAYS = 7;

/** The three reads `limits` is made of. They ride any batch a route already
 *  makes — the poll's, so a poll costs no round trip more — and are read back
 *  by `limitsFrom` from the batch's results. */
export const limitsReads = (db: D1Database, now: number): D1PreparedStatement[] => [
  db.prepare(SETTINGS_READ),
  db.prepare("SELECT COALESCE(SUM(requests), 0) AS n FROM usage WHERE day = ?").bind(dayOf(now)),
  db
    .prepare("SELECT COALESCE(SUM(CASE WHEN day = ?1 THEN count END), 0) AS today, COALESCE(SUM(count), 0) AS week FROM cut_offs WHERE day > ?1 - ?2")
    .bind(dayOf(now), CUT_OFF_DAYS),
];

/** `limits` out of the results of `limitsReads`, in the order it made them. */
export function limitsFrom([settings, fleet, cut]: D1Result[]): Limits {
  const rows = (settings?.results ?? []) as { key?: unknown; value?: unknown }[];
  const value = rows.find((r) => r.key === "plan")?.value;
  const count = (result: D1Result | undefined, name: string): number | null => {
    const row = result?.results?.[0] as Record<string, unknown> | undefined;
    const n = Number(row?.[name]);
    return row && Number.isFinite(n) ? n : null;
  };
  return limitsFor(
    isPlan(value) ? value : "free",
    { fleetToday: count(fleet, "n"), cutOffsToday: count(cut, "today"), cutOffsWeek: count(cut, "week") },
    driveLimitsFrom(rows),
  );
}

/** The domain's `limits` on a route that makes no batch of its own. */
export async function readLimits(env: Env, now = Date.now()): Promise<Limits> {
  return (await withDb(env, async (db) => limitsFrom(await db.batch(limitsReads(db, now))))) ?? UNKNOWN_LIMITS;
}

/** Say which plan the account is on, and answer the numbers it now has.
 *  Null when the database could not take it. */
export async function setPlan(env: Env, plan: Plan, now = Date.now()): Promise<Limits | null> {
  return withDb(env, async (db) => {
    const results = await db.batch([
      db
        .prepare("INSERT INTO settings (key, value) VALUES ('plan', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value")
        .bind(plan),
      ...limitsReads(db, now),
    ]);
    return limitsFrom(results.slice(1));
  });
}

/**
 * Set the largest file the Drive takes, what it holds, or both, and answer
 * the limits as they now are. A sentence when a number is outside its
 * bounds; null when the database could not take it. A cap below what is
 * stored is taken: uploads are refused until the Drive is under it.
 */
export async function setDriveLimits(
  env: Env,
  to: { maxFileBytes?: unknown; capBytes?: unknown },
  now = Date.now(),
): Promise<Limits | string | null> {
  if (to.maxFileBytes === undefined && to.capBytes === undefined) return "Say maxFileBytes, capBytes or both, in bytes.";
  const problem = (to.maxFileBytes === undefined ? null : maxFileProblem(to.maxFileBytes)) ?? (to.capBytes === undefined ? null : capProblem(to.capBytes));
  if (problem) return problem;
  return withDb(env, async (db) => {
    const set = (key: string, value: unknown): D1PreparedStatement[] =>
      value === undefined
        ? []
        : [db.prepare("INSERT INTO settings (key, value) VALUES (?1, ?2) ON CONFLICT(key) DO UPDATE SET value = excluded.value").bind(key, String(value))];
    const writes = [...set(DRIVE_MAX_FILE_KEY, to.maxFileBytes), ...set(DRIVE_CAP_KEY, to.capBytes)];
    const results = await db.batch([...writes, ...limitsReads(db, now)]);
    return limitsFrom(results.slice(writes.length));
  });
}

/** How often one credential's report is written. A client reports at most
 *  every 15 minutes; one that reports on every request costs no more than a
 *  row a minute. */
const USAGE_GRAIN_MS = 60_000;

/** The caller's requests today from `x-doklin-used`, or null when the header
 *  is missing or is not a count. */
export function usedOf(request: Request): number | null {
  const raw = request.headers.get("x-doklin-used")?.trim() ?? "";
  return /^\d{1,9}$/.test(raw) ? Number(raw) : null;
}

/** The caller's own count of its requests Cloudflare cut off, by UTC day,
 *  from `x-doklin-cut`: `<day>:<count>` pairs, comma-separated, for the days
 *  of the last week it had any. Null when the header is missing or says
 *  nothing this can count. */
export function cutOffsOf(request: Request, now = Date.now()): Map<number, number> | null {
  const raw = request.headers.get("x-doklin-cut")?.trim() ?? "";
  if (raw === "") return null;
  const today = dayOf(now);
  const days = new Map<number, number>();
  for (const pair of raw.split(",").slice(0, CUT_OFF_DAYS)) {
    const m = /^\s*(\d{1,6}):(\d{1,6})\s*$/.exec(pair);
    if (!m) return null;
    const day = Number(m[1]);
    if (day > today || day <= today - CUT_OFF_DAYS) continue;
    days.set(day, Number(m[2]));
  }
  return days.size > 0 ? days : null;
}

/**
 * Record a credential's report of its requests cut off: a row per day it
 * names, replaced — so a report sent again counts once — and rows past the
 * week swept in the same batch. Best effort, as `recordUsage`.
 */
export async function recordCutOffs(env: Env, who: string, days: ReadonlyMap<number, number>, now = Date.now()): Promise<void> {
  await withDb(env, (db) =>
    db.batch([
      ...[...days].map(([day, count]) =>
        db
          .prepare("INSERT INTO cut_offs (who, day, count) VALUES (?, ?, ?) ON CONFLICT(who, day) DO UPDATE SET count = excluded.count")
          .bind(who, day, count),
      ),
      db.prepare("DELETE FROM cut_offs WHERE day <= ?").bind(dayOf(now) - CUT_OFF_DAYS),
    ]),
  );
}

/**
 * Record a credential's report of its requests today: its own row, replaced
 * — never added to, so a report sent twice counts once — and yesterday's rows
 * swept in the same batch, so the table holds today's reports and no more.
 * Best effort: a report that does not land is the next one's to make.
 */
export async function recordUsage(env: Env, who: string, requests: number, now = Date.now()): Promise<void> {
  const day = dayOf(now);
  await withDb(env, (db) =>
    db.batch([
      db
        .prepare(
          `INSERT INTO usage (who, day, requests, at) VALUES (?1, ?2, ?3, ?4)
           ON CONFLICT(who) DO UPDATE SET day = excluded.day, requests = excluded.requests, at = excluded.at
           WHERE usage.day <> excluded.day OR usage.at <= excluded.at - ?5`,
        )
        .bind(who, day, requests, now, USAGE_GRAIN_MS),
      db.prepare("DELETE FROM usage WHERE day < ?").bind(day),
    ]),
  );
}
