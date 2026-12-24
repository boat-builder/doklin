// Asking a service that does not call: one its person signed in to
// (services.ts, `signedIn`). Every so many minutes, as they choose, what they
// made there is listed, and each thing that is new becomes a note
// (connections.ts).
//
// What is listed is everything of the last week, or since the last check that
// was answered if that is longer ago, and never from before the account was
// connected. A row for each (`connection_items`) says which are new: so a
// check that was cut off, or a thing its person put in a chosen folder a day
// late, is made good by the next one. One that waited for its summary is read
// again only once the service says it changed.
//
// One request asks at a time (`checking_until`), since what renews a sign-in
// is good once: two that used it at a time would sign the person out. A check
// that can't be done now is tried again in half an hour, and one that has not
// been answered for a day is told to its person (`down`).
//
// A run of the timer (everyFive.ts) checks a couple of accounts and brings in
// what its queries pay for; what is new and still to be brought in has the
// account checked again on the next run.

import { BRING_IN_QUERIES, DUE, bringIn, rowOf, sealedFor, troubled, untold, waited, type Row, type Run } from "./connections";
import type { Env } from "./env";
import { giveUp, goodFor, renew, tokensIn, type Tokens } from "./granolaSignIn";
import type { Unread } from "./meeting";
import { UNCOUNTED, type Queries } from "./schema";
import { sealer } from "./seal";
import { serviceBy, type Reach, type Service } from "./services";
import { dbOf } from "./workspace";

const MINUTE_MS = 60 * 1000;
const DAY_MS = 24 * 60 * MINUTE_MS;

/** How long one request holds an account it asks: longer than one lasts. */
const CHECKING_MS = 2 * MINUTE_MS;
/** How soon one that could not be checked is tried again. */
const RETRY_MS = 30 * MINUTE_MS;
/** How far back what is new is looked for, at the least. */
const LOOK_BACK_MS = 7 * DAY_MS;
/** How long a service may not answer before its person is told. */
const QUIET_MS = DAY_MS;
/** How many accounts a run of the timer checks. */
const ACCOUNTS = 2;
/** How many things one check brings in. */
const AT_ONCE = 2;
/** The queries a check makes, at most, but for bringing things in. */
const CHECK_QUERIES = 6;

/* ---------- The account ---------- */

/** What opens an account now, renewed when it is about to end, or `anew`. */
async function accessTo(run: Run, service: Service, row: Row, now: number, anew = false): Promise<Tokens | "key" | "down"> {
  const place = sealedFor(row.member_id, service, "key");
  const held = tokensIn(await run.seal.open(row.key, place));
  if (!held) return "key";
  if (!anew && goodFor(held, now)) return held;
  const next = await renew(held);
  if (typeof next === "string") return next;
  const sealed = await run.seal.seal(JSON.stringify(next), place);
  const kept = await (await dbOf(run.env))
    .prepare("UPDATE connections SET key = ?3 WHERE member_id = ?1 AND service = ?2 AND key = ?4")
    .bind(row.member_id, service.id, sealed, row.key)
    .run();
  // Signed in to again, or disconnected, meanwhile: that is what counts.
  if (kept.meta.changes === 0) return "down";
  row.key = sealed;
  return next;
}

/** The account of `row`, open to be asked things. One that turns away a sign-in it
 *  should still take is asked once more with the next. */
async function reachOf(run: Run, service: Service, row: Row, now: number): Promise<Reach | Unread> {
  if (!service.signedIn) return "key";
  for (const anew of [false, true]) {
    const access = await accessTo(run, service, row, now, anew);
    if (typeof access === "string") return access;
    const reach = await service.signedIn.reach(access.access);
    if (reach !== "key") return reach;
  }
  return "key";
}

/** The connections a check has something to ask for. */
const CHECKED = "how = 'signin' AND space_id IS NOT NULL AND trouble IS NOT 'signin'";

const letGo = (db: D1Database, member: string, service: Service): D1PreparedStatement =>
  db.prepare("UPDATE connections SET checking_until = 0 WHERE member_id = ?1 AND service = ?2").bind(member, service.id);

/** The folders its person has at the service, to choose from. `busy`: a
 *  check is under way. */
export async function foldersThere(run: Run, service: Service, member: string): Promise<{ id: string; name: string }[] | Unread | "busy"> {
  const db = await dbOf(run.env);
  const now = Date.now();
  const row = await db
    .prepare("UPDATE connections SET checking_until = ?4 WHERE member_id = ?1 AND service = ?2 AND how = 'signin' AND checking_until < ?3 RETURNING *")
    .bind(member, service.id, now, now + CHECKING_MS)
    .first<Row>();
  if (!row) return (await rowOf(db, member, service))?.how === "signin" ? "busy" : "gone";
  try {
    const reach = await reachOf(run, service, row, now);
    return typeof reach === "string" ? reach : await reach.folders();
  } finally {
    await letGo(db, member, service).run();
  }
}

/** A connection that ends lets go of its account at the service too. */
export async function signOut(run: Run, service: Service, row: Row): Promise<void> {
  const held = row.how === "signin" ? tokensIn(await run.seal.open(row.key, sealedFor(row.member_id, service, "key"))) : null;
  if (held) await giveUp(held);
}

/* ---------- A check ---------- */

/** What the service listed, as rows: new ones wait, and one that waits for
 *  its summary, or was given up without, waits anew once it changed. */
const LISTED_SQL = `INSERT INTO connection_items (member_id, service, item, state, told_at, changed_at)
  SELECT ?1, ?2, json_extract(value, '$.item'), 'waiting', ?3, json_extract(value, '$.changed') FROM json_each(?4) WHERE true
  ON CONFLICT (member_id, service, item) DO UPDATE SET state = 'waiting', why = NULL, changed_at = excluded.changed_at
    WHERE why = 'summary' AND changed_at IS NOT excluded.changed_at`;

/**
 * One check of `member`'s account: what is new there listed, and at most
 * `most` things brought in. With `fresh` false, the list is asked for only
 * when nothing that was listed still waits for its first try: for a page that
 * asks again until everything is in. What became notes, or null when it was
 * not checked: another request does, or it can't be.
 */
export async function check(run: Run, service: Service, member: string, { most, fresh, queries }: { most: number; fresh: boolean; queries: Queries }): Promise<number | null> {
  const db = await dbOf(run.env);
  const now = Date.now();
  // The next one is written first, in case this request is cut off.
  const later = now + RETRY_MS;
  const row = await db
    .prepare(`UPDATE connections SET checking_until = ?4, check_at = ?5 WHERE member_id = ?1 AND service = ?2 AND checking_until < ?3 AND ${CHECKED} RETURNING *`)
    .bind(member, service.id, now, now + CHECKING_MS, later)
    .first<Row>();
  if (!row) return null;
  let next = Math.min(later, now + row.every * MINUTE_MS);
  let brought = 0;
  try {
    const list = fresh || !(await db.prepare(`SELECT ${UNTRIED} AS waits`).bind(member, service.id).first<{ waits: number }>())?.waits;
    const reach = await reachOf(run, service, row, now);
    const listed = typeof reach === "string" ? reach : list ? await reach.list(sinceOf(row, now), onlyIn(row).map((one) => one.id)) : [];
    if (typeof reach === "string" || typeof listed === "string") {
      if (reach === "key" || listed === "key") {
        // Unless its person signed in again while the old one was refused.
        if ((await rowOf(db, member, service))?.key === row.key) await db.batch(troubled(db, member, service, "signin", now));
      } else if (row.trouble === null && now - Math.max(row.checked_at ?? 0, row.chosen_at ?? 0) > row.every * MINUTE_MS + QUIET_MS) {
        await db.batch(troubled(db, member, service, "down", now));
      }
      return null;
    }
    const answers = await db.batch<{ item: string }>([
      ...(listed.length > 0 ? [db.prepare(LISTED_SQL).bind(member, service.id, now, JSON.stringify(listed))] : []),
      ...(list ? [db.prepare("UPDATE connections SET checked_at = ?3 WHERE member_id = ?1 AND service = ?2").bind(member, service.id, now)] : []),
      ...(row.trouble === "down"
        ? [
            db.prepare("UPDATE connections SET trouble = NULL, trouble_at = NULL WHERE member_id = ?1 AND service = ?2 AND trouble = 'down'").bind(member, service.id),
            untold(db, member, service),
          ]
        : []),
      db
        .prepare(`SELECT i.item FROM connection_items i WHERE ${DUE} AND i.member_id = ?2 AND i.service = ?3 ORDER BY i.why IS NOT NULL, i.told_at LIMIT ${most}`)
        .bind(now, member, service.id),
    ]);
    for (const { item } of answers.at(-1)!.results) {
      if (queries.remaining < BRING_IN_QUERIES + 1) break;
      const went = await bringIn(run, service, member, waited(item), reach.read);
      if (went === "in") brought += 1;
      if (went === "stuck") break;
    }
    next = now + row.every * MINUTE_MS;
    return brought;
  } finally {
    // At once when something new still waits; and what its person asked for
    // meanwhile, another folder or another time, counts if it is sooner.
    await db
      .prepare(
        `UPDATE connections SET checking_until = 0,
           check_at = CASE WHEN ${UNTRIED} THEN ?4 WHEN check_at = ?5 THEN ?3 ELSE min(check_at, ?3) END
          WHERE member_id = ?1 AND service = ?2`,
      )
      .bind(member, service.id, next, now, later)
      .run();
  }
}

/** Whether something listed waits for its first try. */
const UNTRIED = `EXISTS (SELECT 1 FROM connection_items i WHERE i.member_id = ?1 AND i.service = ?2 AND i.state = 'waiting' AND i.why IS NULL)`;

/** From when on what is listed counts. */
const sinceOf = (row: Row, now: number): number => Math.max(row.made_at, Math.min(row.checked_at ?? now, now - LOOK_BACK_MS));

/** The folders there a connection is limited to; none is all of them. */
export function onlyIn(row: Row): { id: string; name: string }[] {
  try {
    return JSON.parse(row.folders) as { id: string; name: string }[];
  } catch {
    return [];
  }
}

/** The timer's (everyFive.ts): the accounts whose time it is. */
export async function checkDue(env: Env, now: number, queries: Queries): Promise<string | null> {
  const db = await dbOf(env);
  const { results } = await db
    .prepare(`SELECT member_id, service FROM connections WHERE check_at <= ?1 AND checking_until < ?1 AND ${CHECKED} ORDER BY check_at LIMIT ${ACCOUNTS}`)
    .bind(now)
    .all<{ member_id: string; service: string }>();
  if (results.length === 0) return null;
  const run: Run = { env, ctx: undefined, seal: await sealer(env) };
  let [checked, brought] = [0, 0];
  for (const due of results) {
    const service = serviceBy(due.service);
    if (!service || queries.remaining < CHECK_QUERIES) continue;
    const went = await check(run, service, due.member_id, { most: AT_ONCE, fresh: true, queries });
    if (went !== null) [checked, brought] = [checked + 1, brought + went];
  }
  return `checks: ${checked} of ${results.length} accounts answered, ${brought} brought in`;
}

/** A page's: one thing a request, since a request has the queries for one. */
export const checkNow = (run: Run, service: Service, member: string): Promise<number | null> =>
  check(run, service, member, { most: 1, fresh: false, queries: UNCOUNTED });
