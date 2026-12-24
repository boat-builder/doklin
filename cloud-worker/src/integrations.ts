// The integrations: another service's things as notes here.
//
// A person connects their own account with a service, by hand, in Doklin
// (docs/cloud-people-agents.md, *Integrations*). From then on the service
// calls this domain when something is ready, and the worker reads it with
// that person's key and writes one note of it, in the folder they chose.
// Nothing is asked of the service otherwise: it is never polled for what is
// new. Fireflies is the one there is (fireflies.ts has everything that is
// its own: how its calls are signed, how a meeting is read, what the note
// says).
//
//   POST   /api/hooks/<hook>                    NO BEARER — the service's calls (`handleHook`): the
//                                               address is a secret of 128 bits, and every call is
//                                               signed. 2xx: heard, and nothing more to send. 503:
//                                               send it again
//
//   GET    /api/integrations                    {connections, others}: the caller's own, and to an
//                                               owner everybody else's, without what they brought in
//   PUT    /api/integrations/<service>/key      {key} → {connection}: the first step, and how a key
//                                               is replaced. 400 when the service does not take it
//   PATCH  /api/integrations/<service>          {folder?: {space, dir}, private?, zone?} → {connection}
//   GET    /api/integrations/<service>/webhook  {url, secret}: what the service is to be given
//   POST   /api/integrations/<service>/catch-up → {connection}: what has waited the longest is brought
//                                               in now, one a request; asked again while `waiting`
//                                               goes down
//   DELETE /api/integrations/<service>          (204) its person's own
//   DELETE /api/integrations/<service>/<memberId>   an owner's, of anybody's (204)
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
// A thing that can't be brought in now waits. The service sends its call
// again for a few hours while it is told 503; after that, and for what only
// its person can put right (`IntegrationTrouble`: they are told once, when
// it starts), what waits is taken up by the next call that arrives, by the
// page when something was put right, and by the daily run (sweep.ts), for a
// week.
//
// The text is from outside the workspace: what anyone could put in an
// invitation, or say. It is made to do nothing in a note (outsideText.ts),
// and an agent that reads one is told whose words they are
// (`x-doklin-from`, agentDocs.ts).

import type { Auth } from "./auth";
import { Refusal, commit, isFull, type Committed } from "./commit";
import { randomHex } from "./crypto";
import { StoredIndex, nameOf, pathProblem } from "./documents";
import type { Env } from "./env";
import { FileList, readHead } from "./files";
import { accountOf, noteIdOf, noteOf, readMeeting, readyIn, saysSomething, signedBy } from "./fireflies";
import { json, readJsonObject } from "./http";
import { HOOK_RE, MAX_PATH_DEPTH, MEMBER_ID_RE, SPACE_ID_RE, blobKey, contentTypeOf } from "./layout";
import { can, refusal } from "./roles";
import type { Queries } from "./schema";
import { sealer, type Sealer } from "./seal";
import { mirrorAfter } from "./search";
import { OPEN_CTE, isDocSpace, openSpace, sharedEnv, spaceEnv, type Where } from "./spaces";
import type { Connection, IntegrationItem, IntegrationTrouble, IntegrationWebhook, IntegrationsAnswer, OthersConnection } from "./wire";
import { callAfter } from "./webhooks";
import { dbOf, dirOf } from "./workspace";
import { FIREFLIES } from "../../src/integrations";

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
/** How many the page lists. */
const RECENT = 10;
/** The largest call read: one says a few words. */
const MAX_CALL_BYTES = 64 * 1024;
/** The queries bringing one thing in makes, at most, for the daily run to
 *  plan by; and the calls to the bucket. */
export const BRING_IN_QUERIES = 24;
export const BRING_IN_CALLS = 4;

/* ---------- The rows ---------- */

/** A connection as its row holds it; `secret` and `key` sealed. */
type Row = {
  member_id: string;
  service: string;
  hook: string;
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
};

/** What each sealed column is sealed for: its own row. */
const sealedFor = (member: string, column: "secret" | "key"): string => `${member} ${FIREFLIES.id} ${column}`;

const rowOf = (db: D1Database, member: string): Promise<Row | null> =>
  db.prepare("SELECT * FROM connections WHERE member_id = ?1 AND service = ?2").bind(member, FIREFLIES.id).first<Row>();

/** What can be taken up again at ?1, of the rows `i`: waiting, held by no
 *  request, and not merely for its summary. */
const DUE = `i.state = 'waiting' AND i.claimed_until < ?1 AND NOT (i.why IS 'summary' AND i.told_at > ?1 - ${SUMMARY_WAIT_MS})`;

/** The person's notification that notes stopped arriving, gone: from here
 *  they do again, or it is about something else. */
const untold = (db: D1Database, member: string): D1PreparedStatement =>
  db.prepare("DELETE FROM notifications WHERE member_id = ?1 AND kind = 'integration' AND actor = ?2").bind(member, FIREFLIES.author);

/** `trouble` is why nothing arrives, from now: its person is told of it
 *  once, however many things then wait on it. */
const troubled = (db: D1Database, member: string, trouble: IntegrationTrouble, now: number): D1PreparedStatement[] => {
  const starts = "EXISTS (SELECT 1 FROM connections c WHERE c.member_id = ?1 AND c.service = ?2 AND c.trouble IS NOT ?3)";
  return [
    db
      .prepare(`DELETE FROM notifications WHERE member_id = ?1 AND kind = 'integration' AND actor = ?4 AND ${starts}`)
      .bind(member, FIREFLIES.id, trouble, FIREFLIES.author),
    db
      .prepare(`INSERT INTO notifications (member_id, kind, actor, space_id, at) SELECT ?1, 'integration', ?4, '', ?5 WHERE ${starts}`)
      .bind(member, FIREFLIES.id, trouble, FIREFLIES.author, now),
    db
      .prepare("UPDATE connections SET trouble = ?3, trouble_at = ?4 WHERE member_id = ?1 AND service = ?2 AND trouble IS NOT ?3")
      .bind(member, FIREFLIES.id, trouble, now),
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
const settled = (db: D1Database, member: string, item: string, s: Settled): D1PreparedStatement =>
  db
    .prepare(
      `UPDATE connection_items SET state = ?4, why = ?5, title = ?6, at = ?7, space_id = ?8, file_id = ?9, claimed_until = 0
        WHERE member_id = ?1 AND service = ?2 AND item = ?3`,
    )
    .bind(member, FIREFLIES.id, item, s.state, s.why ?? null, s.title ?? null, s.at ?? null, s.note?.space ?? null, s.note?.file ?? null);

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
async function placeOf(env: Env, db: D1Database, member: string, chosen: { space: string; dir: string; since: number }): Promise<Place | null> {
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
      .bind(member, FIREFLIES.id, space, chosen.since)
      .all<{ path: string }>();
    const dirs = new Set(last.results.map((r) => dirOf(r.path)));
    const [only] = dirs;
    return { where, dir: last.results.length > 1 && dirs.size === 1 && only !== "" ? only : dir };
  }
  return null;
}

/** Where the notes of `row` go now, or null when nowhere: its person can't
 *  open the folder, or chose none. */
const placeOfRow = async (env: Env, db: D1Database, row: Row): Promise<Place | null> =>
  row.space_id === null ? null : placeOf(env, db, row.member_id, { space: row.space_id, dir: row.dir, since: row.chosen_at ?? 0 });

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
const write = (place: Place, name: string, fid: string, text: string): Promise<Committed<unknown> | Refusal> =>
  commit(place.where.env, FIREFLIES.author, async (tx) => {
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

type Run = { env: Env; ctx: ExecutionContext | undefined; seal: Sealer };

/** How it went. `in`: its note was written. `done`: there is nothing to do,
 *  as it was before or is left out. `waiting`: not now, and the service need
 *  not call again. `stuck`: the same, and so will the next one be. `again`:
 *  the service had better call again. */
type Outcome = "in" | "done" | "waiting" | "stuck" | "again";

/** `summarized`: the service said its summary is there. `again`: it was
 *  ready before, so only one that still waits is of any interest. */
type Asked = { item: string; summarized: boolean; again: boolean };

/**
 * Bring one thing in for `member`: hold its row, read it, and write its
 * note. The answer to a call waits for all of it, so that a call answered
 * with a 2xx is one nothing can be lost of.
 */
async function bringIn(run: Run, member: string, asked: Asked, now = Date.now()): Promise<Outcome> {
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
    .bind(member, FIREFLIES.id, item, now, now + CLAIM_MS)
    .first<{ told_at: number }>();
  if (!held) {
    const there = await db
      .prepare("SELECT 1 AS there FROM connection_items WHERE member_id = ?1 AND service = ?2 AND item = ?3 AND state = 'waiting'")
      .bind(member, FIREFLIES.id, item)
      .first();
    return there ? "again" : "done";
  }
  const settle = async (s: Settled, ...also: D1PreparedStatement[]): Promise<void> => {
    await db.batch([settled(db, member, item, s), ...also]);
  };

  const before = await rowOf(db, member);
  const key = before && (await run.seal.open(before.key, sealedFor(member, "key")));
  const meeting = key ? await readMeeting(key, item) : "key";
  if (meeting === "gone") {
    // A test's, or deleted there since: nothing waits on it.
    await db.prepare("DELETE FROM connection_items WHERE member_id = ?1 AND service = ?2 AND item = ?3").bind(member, FIREFLIES.id, item).run();
    return "done";
  }
  if (meeting === "down" || meeting === "refused") {
    await settle({ state: "waiting", why: "down" });
    return meeting === "down" ? "again" : "waiting";
  }

  // The row again: reading a meeting takes a while, and its person may have
  // chosen another folder meanwhile, or disconnected, or been removed.
  const row = await rowOf(db, member);
  if (!row) return "done";
  if (meeting === "key") {
    // Unless a new key came in while the old one was being refused.
    if (before && row.key !== before.key) {
      await settle({ state: "waiting", why: "down" });
      return "again";
    }
    await settle({ state: "waiting", why: "key" }, ...troubled(db, member, "key", now));
    return "stuck";
  }
  if (meeting.private && row.private === 0) {
    await settle({ state: "left", why: "private", at: meeting.at });
    return "done";
  }
  const name = noteName(meeting.title, meeting.at, row.zone);
  const known = { title: name, at: meeting.at };
  const waited = now - held.told_at >= SUMMARY_WAIT_MS;
  if (!saysSomething(meeting) || (meeting.summaryComing && !waited)) {
    await settle({ state: "waiting", why: "summary", ...known });
    return asked.summarized ? "again" : "waiting";
  }

  const place = await placeOfRow(env, db, row);
  if (!place) {
    await settle({ state: "waiting", why: "folder", ...known }, ...troubled(db, member, "folder", now));
    return "stuck";
  }
  const fid = await noteIdOf(item, place.where.space);
  const text = noteOf(meeting);
  const made = await write(place, name, fid, text);
  if (made instanceof Refusal) {
    if (made.status >= 500) {
      await settle({ state: "waiting", why: "down", ...known });
      return "again";
    }
    const trouble = isFull(made) ? "full" : "folder";
    await settle({ state: "waiting", why: trouble, ...known }, ...troubled(db, member, trouble, now));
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
            .bind(member, FIREFLIES.id, place.where.space, place.dir, row.space_id, row.dir),
        ]),
    ...(row.trouble === null
      ? []
      : [
          db.prepare("UPDATE connections SET trouble = NULL, trouble_at = NULL WHERE member_id = ?1 AND service = ?2").bind(member, FIREFLIES.id),
          untold(db, member),
        ]),
  );
  callAfter({ env, ctx: run.ctx }, made.calls);
  const hash = made.changes && (await made.changes.after.file(fid))?.file.hash;
  await mirrorAfter({ env: place.where.env, ctx: run.ctx }, made, hash ? new Map([[blobKey(fid, hash), text]]) : undefined);
  return "in";
}

/** Bring in what has waited the longest for `member`: one, since a request
 *  has the queries for one. */
async function takeUp(run: Run, member: string, but = ""): Promise<void> {
  const db = await dbOf(run.env);
  const next = await db
    .prepare(`SELECT i.item FROM connection_items i WHERE ${DUE} AND i.member_id = ?2 AND i.service = ?3 AND i.item <> ?4 ORDER BY i.told_at LIMIT 1`)
    .bind(Date.now(), member, FIREFLIES.id, but)
    .first<{ item: string }>();
  if (next) await bringIn(run, member, { item: next.item, summarized: false, again: false });
}

/* ---------- The service's calls ---------- */

/** The call's body, or null when it is no call's. */
async function callIn(request: Request): Promise<Uint8Array | null> {
  const said = Number(request.headers.get("content-length") ?? 0);
  if (said > MAX_CALL_BYTES) return null;
  const body = new Uint8Array(await request.arrayBuffer());
  return body.byteLength > MAX_CALL_BYTES ? null : body;
}

/** Heard, and not to be sent again: `status` 202 when it waits here. */
const heard = (status: 200 | 202): Response => json({}, status);
const callAgain = (): Response => json({ error: "not now — call again" }, 503, { "retry-after": "30" });

export async function handleHook(request: Request, env: Env, ctx: ExecutionContext | undefined, hook: string): Promise<Response> {
  if (request.method !== "POST") return json({ error: "method not allowed" }, 405);
  const nobodys = (): Response => json({ error: "nothing is connected here" }, 404);
  if (!HOOK_RE.test(hook)) return nobodys();
  const under = env.DEVICE_LIMIT ? await env.DEVICE_LIMIT.limit({ key: hook }).then((o) => o.success, () => true) : true;
  if (!under) return json({ error: "too many calls" }, 429, { "retry-after": "60" });
  try {
    const db = await dbOf(env);
    const row = await db.prepare("SELECT * FROM connections WHERE hook = ?1").bind(hook).first<Row>();
    if (!row) return nobodys();
    const body = await callIn(request);
    if (!body) return json({ error: "that is too large for a call" }, 413);
    const seal = await sealer(env);
    const secret = await seal.open(row.secret, sealedFor(row.member_id, "secret"));
    const signed = secret !== null && (await signedBy(secret, body, request.headers.get("x-hub-signature")));
    await db.prepare(`UPDATE connections SET ${signed ? "heard_at" : "unsigned_at"} = ?2 WHERE hook = ?1`).bind(hook, Date.now()).run();
    if (!signed) return json({ error: "that is not signed with this connection's signing secret" }, 401);
    const ready = readyIn(body);
    if (!ready || row.space_id === null) return heard(200);

    const run: Run = { env, ctx, seal };
    const went = await bringIn(run, row.member_id, ready);
    if (went === "again") return callAgain();
    if (went === "done" || went === "waiting") {
      // The service answered and this call wrote nothing, so one that has
      // waited longer may go in on it.
      const rest = takeUp(run, row.member_id, ready.item).catch(() => undefined);
      if (ctx) ctx.waitUntil(rest);
      else await rest;
    }
    return heard(went === "in" || went === "done" ? 200 : 202);
  } catch {
    return callAgain();
  }
}

/* ---------- Its person's requests ---------- */

/** A connection as its person is shown it: with where its notes go now, and
 *  a folder they can't open any more said before the next one is due. */
async function shown(env: Env, db: D1Database, row: Row): Promise<Connection> {
  const [place, [recent, due]] = await Promise.all([
    placeOfRow(env, db, row),
    db.batch<Record<string, unknown>>([
      db
        .prepare(
          `SELECT state, why, title, IFNULL(at, told_at) AS at, space_id, file_id FROM connection_items
            WHERE member_id = ?1 AND service = ?2 ORDER BY told_at DESC, item LIMIT ${RECENT}`,
        )
        .bind(row.member_id, FIREFLIES.id),
      db.prepare(`SELECT COUNT(*) AS n FROM connection_items i WHERE ${DUE} AND i.member_id = ?2 AND i.service = ?3`).bind(Date.now(), row.member_id, FIREFLIES.id),
    ]),
  ]);
  const lost = row.space_id !== null && place === null;
  const trouble = lost ? "folder" : row.trouble === "folder" ? null : row.trouble;
  return {
    service: FIREFLIES.id,
    account: { name: row.account_name, email: row.account_email },
    madeAt: row.made_at,
    folder: place ? { space: place.where.space, dir: place.dir } : row.space_id === null ? null : { space: row.space_id, dir: row.dir },
    private: row.private === 1,
    heardAt: row.heard_at,
    unsigned: (row.unsigned_at ?? 0) > (row.heard_at ?? 0),
    trouble,
    troubleAt: trouble !== null && trouble === row.trouble ? row.trouble_at : null,
    waiting: Number(due.results[0]?.n ?? 0),
    recent: recent.results.map((r) => itemOf(r as ItemRow)),
  };
}

type ItemRow = { state: IntegrationItem["state"]; why: IntegrationItem["why"] | null; title: string | null; at: number; space_id: string | null; file_id: string | null };
const itemOf = (r: ItemRow): IntegrationItem => ({
  state: r.state,
  ...(r.why === null ? {} : { why: r.why }),
  title: r.title,
  at: Number(r.at),
  ...(r.space_id === null || r.file_id === null ? {} : { note: { space: r.space_id, file: r.file_id } }),
});

const notConnected = (): Response => json({ error: `${FIREFLIES.name} is not connected` }, 404);

/** `connection` in the answer: the row as it is now. */
async function answered(env: Env, db: D1Database, member: string): Promise<Response> {
  const row = await rowOf(db, member);
  return row ? json({ connection: await shown(env, db, row) }) : notConnected();
}

/** What a key is refused with, for the person who pasted it. */
const KEY_REFUSED = `${FIREFLIES.name} doesn't accept that key. Copy it again from ${FIREFLIES.name}, under Integrations, ${FIREFLIES.name} API.`;

/** The first step, and how a key is replaced. The address and the secret
 *  stay as they are for a key that is: the service has them. */
async function putKey(env: Env, member: string, body: Record<string, unknown>): Promise<Response> {
  const key = typeof body.key === "string" ? body.key.trim() : "";
  const account = key === "" ? "key" : await accountOf(key);
  if (account === "key") return json({ error: KEY_REFUSED }, 400);
  if (account === "down") return json({ error: `${FIREFLIES.name} isn't answering. Try again in a moment.` }, 503);
  if (typeof account === "string") return json({ error: `That key may not read your meetings. Make one in ${FIREFLIES.name} that may.` }, 400);

  const db = await dbOf(env);
  const seal = await sealer(env);
  const was = await rowOf(db, member);
  const kept = was !== null && (await seal.open(was.secret, sealedFor(member, "secret"))) !== null;
  const secret = kept ? was.secret : await seal.seal(randomHex(SECRET_BYTES), sealedFor(member, "secret"));
  await db.batch([
    db
      .prepare(
        `INSERT INTO connections (member_id, service, hook, secret, key, account_name, account_email, made_at)
           VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)
         ON CONFLICT (member_id, service) DO UPDATE SET
           key = excluded.key, account_name = excluded.account_name, account_email = excluded.account_email,
           heard_at = CASE WHEN secret = excluded.secret THEN heard_at END,
           unsigned_at = CASE WHEN secret = excluded.secret THEN unsigned_at END,
           secret = excluded.secret,
           trouble_at = CASE WHEN trouble IS NOT 'key' THEN trouble_at END,
           trouble = nullif(trouble, 'key')`,
      )
      .bind(member, FIREFLIES.id, was?.hook ?? randomHex(HOOK_BYTES), secret, await seal.seal(key, sealedFor(member, "key")), account.name, account.email, Date.now()),
    ...(was?.trouble === "key" ? [untold(db, member)] : []),
  ]);
  return answered(env, db, member);
}

/** The address a service calls, and what it signs with: 128 bits each. */
const HOOK_BYTES = 16;
const SECRET_BYTES = 16;

const isZone = (zone: string): boolean => {
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: zone });
    return zone !== "" && zone.length <= 64;
  } catch {
    return false;
  }
};

/** The second step, and the settings: any of them. */
async function patch(env: Env, member: string, body: Record<string, unknown>): Promise<Response> {
  const db = await dbOf(env);
  const { folder, private: isPrivate, zone } = body;
  if (isPrivate !== undefined && typeof isPrivate !== "boolean") return json({ error: "private must be true or false" }, 400);
  if (zone !== undefined && (typeof zone !== "string" || !isZone(zone))) return json({ error: "zone is a time zone's name, like Asia/Kolkata" }, 400);
  const sets: D1PreparedStatement[] = [];
  if (folder !== undefined) {
    const { space, dir } = folder !== null && typeof folder === "object" ? (folder as Record<string, unknown>) : {};
    if (typeof space !== "string" || (space !== "" && !SPACE_ID_RE.test(space)) || typeof dir !== "string") {
      return json({ error: "folder is {space, dir}: a section's id, and a folder of it" }, 400);
    }
    const problem = dir === "" ? null : pathProblem(dir);
    if (problem) return json({ error: problem }, 400);
    if (dir.split("/").length >= MAX_PATH_DEPTH) return json({ error: "That folder is too deep to put a note in. Choose one further up." }, 400);
    const now = Date.now();
    const place = await placeOf(env, db, member, { space, dir, since: now });
    if (!place) return json({ error: "You can't open that folder any more. Choose another one." }, 409);
    sets.push(
      db
        .prepare(
          `UPDATE connections SET space_id = ?3, dir = ?4, chosen_at = ?5,
             trouble_at = CASE WHEN trouble IS 'key' THEN trouble_at END, trouble = CASE WHEN trouble IS 'key' THEN trouble END
            WHERE member_id = ?1 AND service = ?2`,
        )
        .bind(member, FIREFLIES.id, place.where.space, place.dir, now),
      db
        .prepare(
          `DELETE FROM notifications WHERE member_id = ?1 AND kind = 'integration' AND actor = ?3
             AND EXISTS (SELECT 1 FROM connections c WHERE c.member_id = ?1 AND c.service = ?2 AND c.trouble IS NULL)`,
        )
        .bind(member, FIREFLIES.id, FIREFLIES.author),
    );
  }
  if (isPrivate !== undefined) {
    sets.push(db.prepare("UPDATE connections SET private = ?3 WHERE member_id = ?1 AND service = ?2").bind(member, FIREFLIES.id, isPrivate ? 1 : 0));
  }
  if (zone !== undefined) sets.push(db.prepare("UPDATE connections SET zone = ?3 WHERE member_id = ?1 AND service = ?2").bind(member, FIREFLIES.id, zone));
  if (sets.length > 0) await db.batch(sets);
  return answered(env, db, member);
}

/** What the service is to be given, for its person to copy. */
async function webhook(env: Env, url: URL, member: string): Promise<Response> {
  const row = await rowOf(await dbOf(env), member);
  if (!row) return notConnected();
  const secret = await (await sealer(env)).open(row.secret, sealedFor(member, "secret"));
  if (secret === null) return json({ error: "The signing secret can't be read any more. Update the key, and there is a new one." }, 409);
  const answer: IntegrationWebhook = { url: `${url.origin}/api/hooks/${row.hook}`, secret };
  return json(answer);
}

/** A connection gone, its key with it, and what is known of what it brought
 *  in. The notes stay. The address the service still calls is nobody's from
 *  here. */
async function disconnect(env: Env, member: string): Promise<Response> {
  const db = await dbOf(env);
  const [gone] = await db.batch([
    db.prepare("DELETE FROM connections WHERE member_id = ?1 AND service = ?2").bind(member, FIREFLIES.id),
    db.prepare("DELETE FROM connection_items WHERE member_id = ?1 AND service = ?2").bind(member, FIREFLIES.id),
    untold(db, member),
  ]);
  return gone.meta.changes > 0 ? new Response(null, { status: 204 }) : notConnected();
}

/** The caller's own connections, and for an owner everybody else's: whose,
 *  and the folder when the owner can open it. */
async function list(env: Env, auth: Auth): Promise<Response> {
  const db = await dbOf(env);
  const own = await rowOf(db, auth.memberId);
  const answer: IntegrationsAnswer = { connections: own ? [await shown(env, db, own)] : [], others: [] };
  if (can(auth.role, "integrations.manage")) {
    const { results } = await db
      .prepare(
        `WITH RECURSIVE ${OPEN_CTE}
         SELECT c.member_id, c.made_at, c.space_id, c.dir, (c.space_id = '' OR c.space_id IN (SELECT id FROM open)) AS opens
           FROM connections c WHERE c.member_id <> ?1 AND c.service = ?2 ORDER BY c.made_at, c.member_id`,
      )
      .bind(auth.memberId, FIREFLIES.id)
      .all<{ member_id: string; made_at: number; space_id: string | null; dir: string; opens: number }>();
    answer.others = results.map(
      (r): OthersConnection => ({
        service: FIREFLIES.id,
        member: r.member_id,
        madeAt: r.made_at,
        folder: r.space_id === null || !r.opens ? null : { space: r.space_id, dir: r.dir },
        ...(r.space_id !== null && !r.opens ? { hidden: true as const } : {}),
      }),
    );
  }
  return json(answer);
}

/** `/api/integrations/…`, a person's (roles.ts: `integrations.own`). */
export async function handleIntegrations(request: Request, env: Env, url: URL, ctx: ExecutionContext | undefined, parts: string[], auth: Auth): Promise<Response> {
  const method = request.method;
  const notThat = (): Response => json({ error: "method not allowed" }, 405);
  const [, , service, what] = parts;
  if (parts.length === 2) return method === "GET" ? list(env, auth) : notThat();
  if (service !== FIREFLIES.id || parts.length > 4) return json({ error: "there is no such integration" }, 404);

  const read = async (then: (body: Record<string, unknown>) => Promise<Response>): Promise<Response> => {
    const body = await readJsonObject(request);
    return body ? then(body) : json({ error: "invalid json body" }, 400);
  };
  if (what === undefined) {
    if (method === "PATCH") return read((body) => patch(env, auth.memberId, body));
    return method === "DELETE" ? disconnect(env, auth.memberId) : notThat();
  }
  if (what === "key") return method === "PUT" ? read((body) => putKey(env, auth.memberId, body)) : notThat();
  if (what === "webhook") return method === "GET" ? webhook(env, url, auth.memberId) : notThat();
  if (what === "catch-up") {
    if (method !== "POST") return notThat();
    await takeUp({ env, ctx, seal: await sealer(env) }, auth.memberId);
    return answered(env, await dbOf(env), auth.memberId);
  }
  if (!MEMBER_ID_RE.test(what)) return json({ error: "there is no such integration" }, 404);
  if (method !== "DELETE") return notThat();
  if (what !== auth.memberId && !can(auth.role, "integrations.manage")) return json({ error: refusal("integrations.manage") }, 403);
  return disconnect(env, what);
}

/* ---------- The daily run ---------- */

/** The connections' part of the daily run (sweep.ts): rows past their time
 *  go, what has waited a week is given up, and the one thing that has waited
 *  the longest is tried again. How many became notes. */
export async function sweepConnections(env: Env, now: number, calls: { take(): boolean; readonly remaining: number }, queries: Queries): Promise<number> {
  if (queries.remaining < 1) return 0;
  const db = await dbOf(env);
  const [, , , due] = await db.batch<{ member_id: string; item: string }>([
    db
      .prepare(
        `DELETE FROM connection_items
          WHERE (state <> 'waiting' AND told_at < ?1)
             OR NOT EXISTS (SELECT 1 FROM connections c WHERE c.member_id = connection_items.member_id AND c.service = connection_items.service)`,
      )
      .bind(now - ITEMS_KEPT_MS),
    db.prepare("UPDATE connection_items SET state = 'left' WHERE state = 'waiting' AND told_at < ?1").bind(now - GIVE_UP_MS),
    db.prepare("UPDATE connection_items SET claimed_until = 0 WHERE claimed_until > 0 AND claimed_until < ?1").bind(now),
    db
      .prepare(
        `SELECT i.member_id, i.item FROM connection_items i JOIN connections c ON c.member_id = i.member_id AND c.service = i.service
          WHERE ${DUE} AND c.trouble IS NOT 'key' ORDER BY i.told_at LIMIT 1`,
      )
      .bind(now),
  ]);
  const [next] = due.results;
  if (!next || queries.remaining < BRING_IN_QUERIES || calls.remaining < BRING_IN_CALLS) return 0;
  for (let i = 0; i < BRING_IN_CALLS; i += 1) calls.take();
  const run: Run = { env, ctx: undefined, seal: await sealer(env) };
  return (await bringIn(run, next.member_id, { item: next.item, summarized: false, again: false }, now)) === "in" ? 1 : 0;
}
