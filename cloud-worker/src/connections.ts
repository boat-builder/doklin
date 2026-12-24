// A connection, and how a thing of the service it is with becomes a note:
// what holds for any service (services.ts), however it is reached.
//
// What a connection may do is what its person may: a note is written where
// they can open the folder at that moment, and nowhere once they can't
// (`placeOf`). It is signed with the integration's id, never theirs
// (src/integrations.ts).
//
// One thing is one note. Each is a row (`connection_items`) one request
// holds while it brings it in, and its file's id is made from the thing's
// own (`noteIdOf`): a call sent twice, one cut off after the note was
// stored, a second connection into the same section, all end at the note
// that is there — or was, for one that was deleted stays so. It is written
// once and never again: from then on it is its readers' to edit.
//
// A thing that can't be brought in now waits. A service that calls sends its
// call again for a few hours while it is told 503; after that, and for what
// only its person can put right (`IntegrationTrouble`: they are told once,
// when it starts), what waits is taken up by the next call that arrives, by
// the page when something was put right, and by the daily run (sweep.ts), for
// a week. For a service that is asked (checks.ts), each check takes up what
// waits.
//
// The text is from outside the workspace: what anyone could put in an
// invitation, or say. It is made to do nothing in a note (outsideText.ts),
// and an agent that reads one is told whose words they are
// (`x-doklin-from`, agentDocs.ts).

import { Refusal, commit, isFull, type Committed } from "./commit";
import { StoredIndex, nameOf } from "./documents";
import type { Env } from "./env";
import { FileList, readHead } from "./files";
import { SIGN_IN_MS, giveUp, tokensIn } from "./granolaSignIn";
import { blobKey, contentTypeOf } from "./layout";
import { noteIdOf, noteOf, saysSomething } from "./meeting";
import type { Queries } from "./schema";
import { sealer, type Sealer } from "./seal";
import { mirrorAfter } from "./search";
import { serviceBy, type Reach, type Ready, type Service } from "./services";
import { isDocSpace, openSpace, sharedEnv, spaceEnv, type Where } from "./spaces";
import { callAfter } from "./webhooks";
import type { IntegrationItem, IntegrationTrouble } from "./wire";
import { dbOf, dirOf } from "./workspace";

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;

/** How long one request holds a thing it is bringing in: longer than one
 *  lasts, and gone by the second time a service sends a call again. */
const CLAIM_MS = 60_000;
/** How long a meeting waits for its summary before it is a note without. */
const SUMMARY_WAIT_MS = 20 * HOUR_MS;
/** How long anything waits. */
const GIVE_UP_MS = 7 * DAY_MS;
/** How long a row is kept once nothing waits on it. */
const ITEMS_KEPT_MS = 90 * DAY_MS;
/** The queries bringing one thing in makes, at most, for the daily run to
 *  plan by; and the calls to the bucket. */
export const BRING_IN_QUERIES = 24;
export const BRING_IN_CALLS = 4;

/* ---------- The rows ---------- */

/** A connection as its row holds it; `secret` and `key` sealed. */
export type Row = {
  member_id: string;
  service: string;
  hook: string;
  /** The webhook the worker made at the service, by its id there; "" for one
   *  its person made, and for none. */
  hook_id: string;
  secret: string;
  key: string;
  account_name: string;
  account_email: string;
  space_id: string | null;
  dir: string;
  chosen_at: number | null;
  private: number;
  zone: string;
  made_at: number;
  heard_at: number | null;
  unsigned_at: number | null;
  trouble: IntegrationTrouble | null;
  trouble_at: number | null;
  /** How its account is reached: by an API key, or signed in to. */
  how: "key" | "signin";
  /** One signed in to is asked for what is new (checks.ts): every so many
   *  minutes, next at `check_at` and last at `checked_at`; `checking_until`
   *  is one request's hold on it. With a key, `checked_at` is null, but for
   *  as long as what was ready before the key is still to be listed. */
  every: number;
  check_at: number | null;
  checked_at: number | null;
  checking_until: number;
  /** The folders there it is limited to, as JSON: [{id, name}], [] for none. */
  folders: string;
  typed: number;
};

/** What each sealed column is sealed for: its own row. */
export const sealedFor = (member: string, service: Service, column: "secret" | "key"): string => `${member} ${service.id} ${column}`;

/** The folders there a connection is limited to; none is all of them. */
export function onlyIn(row: Row): { id: string; name: string }[] {
  try {
    return JSON.parse(row.folders) as { id: string; name: string }[];
  } catch {
    return [];
  }
}

export const rowOf = (db: D1Database, member: string, service: Service): Promise<Row | null> =>
  db.prepare("SELECT * FROM connections WHERE member_id = ?1 AND service = ?2").bind(member, service.id).first<Row>();

/** What can be taken up again at ?1, of the rows `i`: waiting, held by no
 *  request, and not merely for its summary. */
export const DUE = `i.state = 'waiting' AND i.claimed_until < ?1 AND NOT (i.why IS 'summary' AND i.told_at > ?1 - ${SUMMARY_WAIT_MS})`;

/** The person's notification that notes stopped arriving, gone: from here
 *  they do again, or it is about something else. */
export const untold = (db: D1Database, member: string, service: Service): D1PreparedStatement =>
  db.prepare("DELETE FROM notifications WHERE member_id = ?1 AND kind = 'integration' AND actor = ?2").bind(member, service.author);

/** The service takes what its person gave it no longer: a folder does not put
 *  that right, a new key or signing in again does. */
export const TURNED_AWAY = "trouble IN ('key', 'signin')";

/** `trouble` is why nothing arrives, from now: its person is told of it
 *  once, however many things then wait on it. */
export const troubled = (db: D1Database, member: string, service: Service, trouble: IntegrationTrouble, now: number): D1PreparedStatement[] => {
  const starts = "EXISTS (SELECT 1 FROM connections c WHERE c.member_id = ?1 AND c.service = ?2 AND c.trouble IS NOT ?3)";
  return [
    db
      .prepare(`DELETE FROM notifications WHERE member_id = ?1 AND kind = 'integration' AND actor = ?4 AND ${starts}`)
      .bind(member, service.id, trouble, service.author),
    db
      .prepare(`INSERT INTO notifications (member_id, kind, actor, space_id, at) SELECT ?1, 'integration', ?4, '', ?5 WHERE ${starts}`)
      .bind(member, service.id, trouble, service.author, now),
    db
      .prepare("UPDATE connections SET trouble = ?3, trouble_at = ?4 WHERE member_id = ?1 AND service = ?2 AND trouble IS NOT ?3")
      .bind(member, service.id, trouble, now),
  ];
};

/** What becomes of a thing a request held, which lets go of it. */
type Settled = {
  state: IntegrationItem["state"];
  why?: IntegrationItem["why"];
  title?: string;
  at?: number;
  note?: { space: string; file: string };
};
const settled = (db: D1Database, member: string, service: Service, item: string, s: Settled): D1PreparedStatement =>
  db
    .prepare(
      `UPDATE connection_items SET state = ?4, why = ?5, title = ?6, at = ?7, space_id = ?8, file_id = ?9, claimed_until = 0
        WHERE member_id = ?1 AND service = ?2 AND item = ?3`,
    )
    .bind(member, service.id, item, s.state, s.why ?? null, s.title ?? null, s.at ?? null, s.note?.space ?? null, s.note?.file ?? null);

/* ---------- Where a note goes ---------- */

type Place = { where: Where; dir: string };

/** The section `space` as `member` opens it for documents now, or null when
 *  they can't: "" is Library, everyone's. */
async function sectionFor(env: Env, member: string, space: string): Promise<Where | null> {
  if (space === "") return { space: "", mount: "", env: sharedEnv(env) };
  const opened = await openSpace(env, { memberId: member }, space);
  if (opened === null) throw new Error("the database could not say");
  if (opened === "none" || !isDocSpace(opened) || opened.kind === "document") return null;
  return { space, mount: "", env: spaceEnv(env, opened) };
}

/** How many shared folders deep a folder is looked for. */
const MAX_SHARES_DEEP = 8;

/**
 * Where the notes of a connection go now, or null when its person can't
 * open that. A folder is a section and a path, and both can have moved on
 * since they were chosen:
 *
 *   · it, or a folder it is in, was shared: it is that share's now, and
 *     everyone who opens the share reads what arrives, as its person meant
 *     when they shared it;
 *   · it was renamed, or moved within its section: it is gone, and the last
 *     notes written since it was chosen (two at least: one alone may just
 *     have been filed away) are all together in another. That one is it.
 *
 * It is never followed into another section, whose people nobody chose. A
 * folder nobody made yet is where it is said to be: the first note makes it.
 */
export async function placeOf(env: Env, db: D1Database, member: string, service: Service, chosen: { space: string; dir: string; since: number }): Promise<Place | null> {
  let { space, dir } = chosen;
  for (let deep = 0; deep < MAX_SHARES_DEEP; deep += 1) {
    const where = await sectionFor(env, member, space);
    if (!where) return null;
    if (dir === "") return { where, dir };
    const key = dir.toLowerCase();
    const { results } = await db
      .prepare(
        `SELECT m.id, m.dir, s.name FROM mounts m JOIN spaces s ON s.id = m.id
          WHERE m.space_id = ?1 AND s.kind = 'folder' AND s.deleted_at IS NULL`,
      )
      .bind(space)
      .all<{ id: string; dir: string; name: string }>();
    const share = results
      .map((r) => ({ id: r.id, path: r.dir === "" ? r.name : `${r.dir}/${r.name}` }))
      .find(({ path }) => key === path.toLowerCase() || key.startsWith(`${path.toLowerCase()}/`));
    if (share) {
      space = share.id;
      dir = dir.slice(share.path.length + 1);
      continue;
    }
    const head = await readHead(db, space);
    if (!head) return null;
    if (await new StoredIndex(new FileList(db, head)).isFolder(dir)) return { where, dir };
    const last = await db
      .prepare(
        `SELECT f.path FROM connection_items i JOIN files f ON f.space_id = i.space_id AND f.fid = i.file_id AND f.gone = 0
          WHERE i.member_id = ?1 AND i.service = ?2 AND i.state = 'in' AND i.space_id = ?3 AND i.told_at >= ?4
          ORDER BY i.told_at DESC LIMIT 5`,
      )
      .bind(member, service.id, space, chosen.since)
      .all<{ path: string }>();
    const dirs = new Set(last.results.map((r) => dirOf(r.path)));
    const [only] = dirs;
    return { where, dir: last.results.length > 1 && dirs.size === 1 && only !== "" ? only : dir };
  }
  return null;
}

/** Where the notes of `row` go now, or null when nowhere: its person can't
 *  open the folder, or chose none. */
export const placeOfRow = async (env: Env, db: D1Database, service: Service, row: Row): Promise<Place | null> =>
  row.space_id === null ? null : placeOf(env, db, row.member_id, service, { space: row.space_id, dir: row.dir, since: row.chosen_at ?? 0 });

/* ---------- The note ---------- */

/** The longest a note's name is after its day: in characters, and in the
 *  bytes a Mac's file name is limited by. */
const MAX_TITLE = 100;
const MAX_TITLE_BYTES = 200;

/** The day `at` is where its person is: 2026-12-23. */
function dayIn(at: number, zone: string): string {
  const parts = new Intl.DateTimeFormat("en-US", { timeZone: zone || "UTC", year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(new Date(at));
  const of = (type: string): string => parts.find((p) => p.type === type)?.value ?? "";
  return `${of("year")}-${of("month")}-${of("day")}`;
}

/** What a note is called: its day, then its title as a file's name can hold
 *  it, and never one that reads as another kind of file. */
function noteName(title: string, at: number, zone: string): string {
  const chars = [...title.replace(/\s*[/\\:]\s*/g, (sep) => (/\s/.test(sep) ? " - " : "-"))].slice(0, MAX_TITLE);
  while (new TextEncoder().encode(chars.join("")).byteLength > MAX_TITLE_BYTES) chars.pop();
  const words = chars.join("").replace(/[\s.]+$/, "");
  const name = `${dayIn(at, zone)} ${words || "Meeting"}`;
  return nameOf(name).version === null ? name : name.replace(/\.(?=[^.]*$)/, " ");
}

/** How many notes of one name a folder is asked about before the next is
 *  told apart by its own id. */
const SAME_NAME = 4;

/** Write the note `fid`, called `name`, in its place. One that is there, or
 *  was, is left as it is. */
const write = (service: Service, place: Place, name: string, fid: string, text: string): Promise<Committed<unknown> | Refusal> =>
  commit(place.where.env, service.author, async (tx) => {
    if ((await tx.file(fid)) || (await tx.tombstone(fid))) return null;
    const folder = place.dir === "" ? "" : `${place.dir}/`;
    for (let n = 1; n <= SAME_NAME; n += 1) {
      const last = n === SAME_NAME;
      const stem = await tx.index.spelled(`${folder}${name}${n === 1 ? "" : ` ${last ? fid.slice(2, 8) : n}`}`);
      const doc = await tx.index.doc(stem);
      if (!last && (doc.mds.length > 0 || doc.html || doc.meta || doc.view)) continue;
      const path = `${stem}.md`;
      const problem = await tx.index.placeProblem(path);
      if (problem) return new Refusal(409, problem);
      await tx.write(fid, path, new TextEncoder().encode(text), contentTypeOf(path));
      break;
    }
    return null;
  });

/* ---------- Bringing one in ---------- */

export type Run = { env: Env; ctx: ExecutionContext | undefined; seal: Sealer };

/** How it went. `in`: its note was written. `done`: there is nothing to do,
 *  as it was before or is left out. `waiting`: not now, and the service need
 *  not call again. `stuck`: the same, and so will the next one be. `again`:
 *  the service had better call again. */
export type Outcome = "in" | "done" | "waiting" | "stuck" | "again";

/** A thing nobody just said is ready: it waited. */
export const waited = (item: string): Ready => ({ item, summarized: false, again: false });

/**
 * Bring one thing in for `member`: hold its row, read it, and write its
 * note. The answer to a call waits for all of it, so that a call answered
 * with a 2xx is one nothing can be lost of. `read` is how, for an account
 * signed in to (checks.ts), which its key alone does not say.
 */
export async function bringIn(run: Run, service: Service, member: string, asked: Ready, read?: Reach["read"], now = Date.now()): Promise<Outcome> {
  const { env } = run;
  const { item } = asked;
  const db = await dbOf(env);
  const hold = "claimed_until = ?5 WHERE state = 'waiting' AND claimed_until < ?4";
  const held = await db
    .prepare(
      asked.again
        ? `UPDATE connection_items SET ${hold} AND member_id = ?1 AND service = ?2 AND item = ?3 RETURNING told_at`
        : `INSERT INTO connection_items (member_id, service, item, state, told_at, claimed_until) VALUES (?1, ?2, ?3, 'waiting', ?4, ?5)
             ON CONFLICT (member_id, service, item) DO UPDATE SET ${hold} RETURNING told_at`,
    )
    .bind(member, service.id, item, now, now + CLAIM_MS)
    .first<{ told_at: number }>();
  if (!held) {
    const there = await db
      .prepare("SELECT 1 AS there FROM connection_items WHERE member_id = ?1 AND service = ?2 AND item = ?3 AND state = 'waiting'")
      .bind(member, service.id, item)
      .first();
    return there ? "again" : "done";
  }
  const settle = async (s: Settled, ...also: D1PreparedStatement[]): Promise<void> => {
    await db.batch([settled(db, member, service, item, s), ...also]);
  };

  const before = await rowOf(db, member, service);
  const key = before && !read && (await run.seal.open(before.key, sealedFor(member, service, "key")));
  const wanted = before && { email: before.account_email, only: onlyIn(before).map((one) => one.id) };
  const meeting = read ? await read(item) : key && wanted && service.keyed ? await service.keyed.read(key, item, wanted) : "key";
  if (meeting === "gone") {
    // A test's, deleted there since, or not this connection's: nothing waits on it.
    await db.prepare("DELETE FROM connection_items WHERE member_id = ?1 AND service = ?2 AND item = ?3").bind(member, service.id, item).run();
    return "done";
  }
  if (meeting === "down" || meeting === "refused") {
    await settle({ state: "waiting", why: "down" });
    return meeting === "down" ? "again" : "waiting";
  }
  const longEnough = now - held.told_at >= SUMMARY_WAIT_MS;
  if (meeting === "unready") {
    await settle(longEnough ? { state: "left", why: "summary" } : { state: "waiting", why: "summary" });
    return longEnough ? "done" : "again";
  }

  // The row again: reading a meeting takes a while, and its person may have
  // chosen another folder meanwhile, or disconnected, or been removed.
  const row = await rowOf(db, member, service);
  if (!row) return "done";
  if (meeting === "key") {
    // Unless a new key came in while the old one was being refused.
    if (before && row.key !== before.key) {
      await settle({ state: "waiting", why: "down" });
      return "again";
    }
    const why = row.how === "signin" ? "signin" : "key";
    await settle({ state: "waiting", why }, ...troubled(db, member, service, why, now));
    return "stuck";
  }
  if (meeting.private && row.private === 0) {
    await settle({ state: "left", why: "private", at: meeting.at });
    return "done";
  }
  const name = noteName(meeting.title, meeting.at, row.zone);
  const known = { title: name, at: meeting.at };
  if (row.typed === 0) meeting.typed = "";
  if (!saysSomething(meeting) || (meeting.summaryComing && !longEnough)) {
    if (read && longEnough) {
      // Nothing is asked about it again until the service lists it changed.
      await settle({ state: "left", why: "summary", ...known });
      return "done";
    }
    await settle({ state: "waiting", why: "summary", ...known });
    return asked.summarized ? "again" : "waiting";
  }

  const place = await placeOfRow(env, db, service, row);
  if (!place) {
    await settle({ state: "waiting", why: "folder", ...known }, ...troubled(db, member, service, "folder", now));
    return "stuck";
  }
  const fid = await noteIdOf(service.id, item, place.where.space);
  const text = noteOf(meeting, service.look);
  const made = await write(service, place, name, fid, text);
  if (made instanceof Refusal) {
    if (made.status >= 500) {
      await settle({ state: "waiting", why: "down", ...known });
      return "again";
    }
    const trouble = isFull(made) ? "full" : "folder";
    await settle({ state: "waiting", why: trouble, ...known }, ...troubled(db, member, service, trouble, now));
    return "stuck";
  }
  await settle(
    { state: "in", ...known, note: { space: place.where.space, file: fid } },
    ...(place.where.space === row.space_id && place.dir === row.dir
      ? []
      : [
          // Where it is now, unless its person chose another meanwhile.
          db
            .prepare("UPDATE connections SET space_id = ?3, dir = ?4 WHERE member_id = ?1 AND service = ?2 AND space_id = ?5 AND dir = ?6")
            .bind(member, service.id, place.where.space, place.dir, row.space_id, row.dir),
        ]),
    ...(row.trouble === null
      ? []
      : [
          db.prepare("UPDATE connections SET trouble = NULL, trouble_at = NULL WHERE member_id = ?1 AND service = ?2").bind(member, service.id),
          untold(db, member, service),
        ]),
  );
  callAfter({ env, ctx: run.ctx }, made.calls);
  const hash = made.changes && (await made.changes.after.file(fid))?.file.hash;
  await mirrorAfter({ env: place.where.env, ctx: run.ctx }, made, hash ? new Map([[blobKey(fid, hash), text]]) : undefined);
  return "in";
}

/** Bring in what has waited the longest for `member`: one, since a request
 *  has the queries for one. */
export async function takeUp(run: Run, service: Service, member: string, but = ""): Promise<void> {
  const db = await dbOf(run.env);
  const next = await db
    .prepare(`SELECT i.item FROM connection_items i WHERE ${DUE} AND i.member_id = ?2 AND i.service = ?3 AND i.item <> ?4 ORDER BY i.told_at LIMIT 1`)
    .bind(Date.now(), member, service.id, but)
    .first<{ item: string }>();
  if (next) await bringIn(run, service, member, waited(next.item));
}

/** A connection that ends, or is made another way, lets go of its account at
 *  the service: the tokens of a sign-in are given up, and the webhook made
 *  there with a key is deleted, with that key or, if it is taken no longer,
 *  with `newer`, another of the same person's. */
export async function letGoOf(seal: Sealer, service: Service, row: Row, newer?: string): Promise<void> {
  const held = await seal.open(row.key, sealedFor(row.member_id, service, "key"));
  if (row.how === "signin") {
    const tokens = tokensIn(held);
    if (tokens) await giveUp(tokens);
    return;
  }
  if (row.hook_id === "") return;
  for (const key of [held, newer]) if (key && (await service.keyed?.close?.(key, row.hook_id))) return;
}

/* ---------- The daily run ---------- */

/** The connections' part of the daily run (sweep.ts): rows past their time
 *  go, what has waited a week is given up, and the one thing that has waited
 *  the longest is tried again, of the services that call: the others' are
 *  tried with each check. How many became notes. */
export async function sweepConnections(env: Env, now: number, calls: { take(): boolean; readonly remaining: number }, queries: Queries): Promise<number> {
  if (queries.remaining < 1) return 0;
  const db = await dbOf(env);
  const [, , , , due] = await db.batch<{ member_id: string; service: string; item: string }>([
    db
      .prepare(
        `DELETE FROM connection_items
          WHERE (state <> 'waiting' AND told_at < ?1)
             OR NOT EXISTS (SELECT 1 FROM connections c WHERE c.member_id = connection_items.member_id AND c.service = connection_items.service)`,
      )
      .bind(now - ITEMS_KEPT_MS),
    db.prepare("UPDATE connection_items SET state = 'left' WHERE state = 'waiting' AND told_at < ?1").bind(now - GIVE_UP_MS),
    db.prepare("UPDATE connection_items SET claimed_until = 0 WHERE claimed_until > 0 AND claimed_until < ?1").bind(now),
    db.prepare("DELETE FROM connection_sign_ins WHERE made_at < ?1").bind(now - SIGN_IN_MS),
    db
      .prepare(
        `SELECT i.member_id, i.service, i.item FROM connection_items i JOIN connections c ON c.member_id = i.member_id AND c.service = i.service
          WHERE ${DUE} AND c.how = 'key' AND c.trouble IS NOT 'key' ORDER BY i.told_at LIMIT 1`,
      )
      .bind(now),
  ]);
  const [next] = due.results;
  const service = serviceBy(next?.service);
  if (!next || !service || queries.remaining < BRING_IN_QUERIES || calls.remaining < BRING_IN_CALLS) return 0;
  for (let i = 0; i < BRING_IN_CALLS; i += 1) calls.take();
  const run: Run = { env, ctx: undefined, seal: await sealer(env) };
  return (await bringIn(run, service, next.member_id, waited(next.item), undefined, now)) === "in" ? 1 : 0;
}
