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
// `cutOffsToday` and `cutOffsWeek` are the same kind of number: each client's
// own count of its requests Cloudflare cut off (`x-doklin-cut`, a `cut_offs`
// row per credential and day). On Workers Free a request past 10 ms of CPU is
// stopped and answered with Cloudflare's error page — the worker never knows,
// so only whoever was answered can say. Shown in the Cloud panel, so whoever
// looks after the domain sees it happen.

import type { Env } from "./env";
import { withDb } from "./schema";
import type { Limits, Plan, UsageAllowances } from "./wire";

/** What every client reports and the database sums: none of it the plan's. */
type Reported = Pick<Limits, "fleetToday" | "cutOffsToday" | "cutOffsWeek">;

/** Requests a day the whole account answers on Workers Free. */
const FREE_REQUESTS = 100_000;

const TABLE: Readonly<Record<Plan, Omit<Limits, "plan" | keyof Reported>>> = {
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

export const limitsFor = (plan: Plan, reported: Reported = NOT_SAID): Limits => ({ plan, ...TABLE[plan], ...reported });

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
  db.prepare("SELECT value FROM settings WHERE key = 'plan'"),
  db.prepare("SELECT COALESCE(SUM(requests), 0) AS n FROM usage WHERE day = ?").bind(dayOf(now)),
  db
    .prepare("SELECT COALESCE(SUM(CASE WHEN day = ?1 THEN count END), 0) AS today, COALESCE(SUM(count), 0) AS week FROM cut_offs WHERE day > ?1 - ?2")
    .bind(dayOf(now), CUT_OFF_DAYS),
];

/** `limits` out of the results of `limitsReads`, in the order it made them. */
export function limitsFrom([plan, fleet, cut]: D1Result[]): Limits {
  const value = (plan?.results?.[0] as { value?: unknown } | undefined)?.value;
  const count = (result: D1Result | undefined, name: string): number | null => {
    const row = result?.results?.[0] as Record<string, unknown> | undefined;
    const n = Number(row?.[name]);
    return row && Number.isFinite(n) ? n : null;
  };
  return limitsFor(isPlan(value) ? value : "free", {
    fleetToday: count(fleet, "n"),
    cutOffsToday: count(cut, "today"),
    cutOffsWeek: count(cut, "week"),
  });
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
