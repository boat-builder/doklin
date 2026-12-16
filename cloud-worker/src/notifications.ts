// What somebody is told: a row per person told, in D1 (`notifications`).
//
// Four kinds. `shared`: something was shared with them, or they were added
// to a private library, written by the people routes in the batch that puts
// them on it (spaces.ts). `mention`: they were mentioned in a document, said
// by whoever wrote the mention (`tellMentioned`). `tagged`: they were put in
// a document's person tag, said the same way, with the tag's name: the one
// thing a row holds that is no id, since the tag may be gone or renamed by
// the time it is read. `unowned`: a private
// library was left with nobody, written for the superadmin in the batch that
// removed its last person from the workspace (`emptiedBy`, spaces.ts); its
// actor is that person.
//
// The rule: a notification shows only while its reader can open what it is
// about. A row holds ids (the section, and for a mention the document's
// file) and no document's name: each app names the
// thing as its person can open it now. Taken off a share, or the share
// deleted, its rows are out of the list and the count, and back when it is.
//
// An `unowned` one is the exception that the superadmin is: they cannot open
// the library, and are told of it by name. It shows while the library still
// has nobody — until they take it over, or the sweep erases it.
//
// Read is the person's, not the device's: `read_at` is on the row.
//
// The poll carries the count (`unreadStatement`, unread.ts): one more read
// in the batch it already sends, so the list costs no request until
// something is new.
//
// A phone whose app is closed is told as the row is written (push.ts):
// whoever writes rows says which, and `pushAfter` sends them on. An
// `unowned` one is in the superadmin's list and is never sent to a phone.
// And when its person reads some somewhere else, it is told what is left
// (`readAfter`).
//
// A person's only. An agent's token is answered none of these, and neither
// is a browser's `mentions`: its save says whom it mentions.
//
//   GET  /api/notifications[?before=<next>]   {notifications: [{id, kind, actor, space, file?,
//                                             tag?, at, read}], unread, next?}: 50 a page, newest
//                                             first; `next` is the `before` of the page after;
//                                             `unread` says 100 at most
//   POST /api/notifications/read              {ids: [id]} | {all: true} → {unread}; the person's
//                                             other phones are told what is left (push.ts)
//   POST /api/notifications/mentions          {items: [{space, file, people: [memberId],
//                                             tagged?: [{tag, person: memberId}]}]} → 202: the
//                                             documents this device just synced a new mention
//                                             in, or a person newly put in a person tag of, and
//                                             whom: 20 documents at most (`MENTION_DOCS`), and of
//                                             each the first 50 people and 50 tags. What is no
//                                             member's id is nobody, and is passed over: the ids
//                                             come out of sidecars, which any editor can write

import type { Auth } from "./auth";
import type { Env } from "./env";
import { json, readJsonObject } from "./http";
import { ID_RE, MEMBER_ID_RE, NOTIFICATION_ID_RE, SPACE_ID_RE } from "./layout";
import { pushAfter, pushTold, readAfter, type Told } from "./push";
import { idsOf, withDb } from "./schema";
import { listOpenSpaces } from "./spaces";
import { OPEN, SHOWN, unreadFrom, unreadStatement } from "./unread";
import type { Notification, NotificationsAnswer } from "./wire";
import { MENTION_DOCS } from "../../src/docPeople";
import { NAME_MAX } from "../../src/tags";

/** How many one page lists. */
const PAGE = 50;
/** How many people one document of a `mentions` request tells: the first
 *  of them. How many documents one request names is `MENTION_DOCS`. */
const MAX_MENTIONED = 50;
/** How many ids one `read` request names. */
const MAX_READ_IDS = 100;

/* ---------- Reading ---------- */

type Row = {
  id: string;
  kind: string;
  actor: string;
  space_id: string;
  file_id: string;
  at: number;
  read_at: number | null;
  /** An `unowned` one's library, by name. */
  name: string | null;
  /** A `tagged` one's tag. */
  tag: string | null;
};

const toNotification = (r: Row): Notification => ({
  id: r.id,
  kind: r.kind === "mention" || r.kind === "tagged" || r.kind === "unowned" ? r.kind : "shared",
  actor: r.actor,
  space: r.space_id,
  ...(r.file_id ? { file: r.file_id } : {}),
  ...(r.kind === "unowned" && r.name !== null ? { name: r.name } : {}),
  ...(r.kind === "tagged" && r.tag !== null ? { tag: r.tag } : {}),
  at: Number(r.at),
  read: r.read_at !== null,
});

/** Where a page ends, as the next request says it: the last row's time and
 *  its id, which tells rows of one millisecond apart. */
const CURSOR_RE = /^(\d{1,16})\.(n-[a-f0-9]{16})$/;

/** One page of the caller's notifications, newest first, and how many are
 *  unread. Null when the database cannot say. */
async function listNotifications(
  env: Env,
  auth: Auth,
  before: { at: number; id: string } | null,
): Promise<NotificationsAnswer | null> {
  return withDb(env, async (db) => {
    const [page, unread] = await db.batch([
      db
        .prepare(
          `${OPEN}
           SELECT id, kind, actor, space_id, file_id, tag, at, read_at,
                  CASE kind WHEN 'unowned' THEN (SELECT s.name FROM spaces s WHERE s.id = space_id) END AS name
             FROM notifications
            WHERE member_id = ?1 AND ${SHOWN}${before ? " AND (at, id) < (?2, ?3)" : ""}
            ORDER BY at DESC, id DESC LIMIT ${PAGE + 1}`,
        )
        .bind(auth.memberId, ...(before ? [before.at, before.id] : [])),
      unreadStatement(db, auth.memberId),
    ]);
    const rows = (page?.results ?? []) as Row[];
    const shown = rows.slice(0, PAGE);
    const last = shown.at(-1);
    return {
      notifications: shown.map(toNotification),
      unread: unreadFrom(unread).unread,
      ...(rows.length > PAGE && last ? { next: `${last.at}.${last.id}` } : {}),
    };
  });
}

/** Mark the caller's notifications read: the ones named, or every one they
 *  are shown. How many are unread after, and whether any was unread before.
 *  Null when the database cannot say. */
async function markRead(
  env: Env,
  auth: Auth,
  ids: readonly string[] | "all",
  now = Date.now(),
): Promise<{ unread: number; changed: boolean } | null> {
  return withDb(env, async (db) => {
    const mark =
      ids === "all"
        ? db
            .prepare(`${OPEN} UPDATE notifications SET read_at = ?2 WHERE member_id = ?1 AND read_at IS NULL AND ${SHOWN}`)
            .bind(auth.memberId, now)
        : db
            .prepare(
              `UPDATE notifications SET read_at = ?2
                WHERE member_id = ?1 AND read_at IS NULL AND id IN (SELECT value FROM json_each(?3))`,
            )
            .bind(auth.memberId, now, JSON.stringify(ids));
    const results = await db.batch([mark, unreadStatement(db, auth.memberId)]);
    return { unread: unreadFrom(results[1]).unread, changed: (results[0]?.meta.changes ?? 0) > 0 };
  });
}

/* ---------- Mentions ---------- */

/** A person tag that now names somebody: the tag, as the list spells its
 *  name, and the person. */
export type Tagged = { tag: string; person: string };

/** A document somebody was newly mentioned in, or put in a person tag of:
 *  its section ("" the shared workspace), its file, the people mentioned,
 *  and each person tag with whom it now names. */
export type Mentioned = { space: string; file: string; people: readonly string[]; tagged?: readonly Tagged[] };

/**
 * Tell people they were mentioned, or put in a person tag. Each person
 * named gets a `mention` row, and a `tagged` row for each tag, when they can
 * open the document's section. A person is never told of what they wrote
 * themself; an agent's own person is told like anybody, since what an agent
 * writes its person did not. A section the writer cannot open is passed
 * over: it is not theirs to speak of.
 *
 * One person mentioned by one writer in one document, again, while the row
 * that said so is unread: that row's `at` moves, and no second one is made.
 * The same of one put in one tag again.
 *
 * Answers which rows that left written — by whom, and their ids, the moved
 * one's like a new one's — for whoever sends them on to a phone
 * (`pushAfter`). Null when the database could not take it.
 */
export async function tellMentioned(env: Env, auth: Auth, items: readonly Mentioned[], now = Date.now()): Promise<Told | null> {
  const actor = auth.agent?.id ?? auth.memberId;
  const spaces = await listOpenSpaces(env, auth);
  if (spaces === null) return null;
  const opens = new Map(spaces.map((s) => [s.id, new Set([...s.members, ...s.above])]));
  const writer = auth.agent ? null : auth.memberId;
  // A row to write: whom (p), the section (s), the file (f), its kind (k),
  // and a `tagged` one's tag (t, else "").
  const told = new Map<string, { p: string; s: string; f: string; k: "mention" | "tagged"; t: string }>();
  for (const item of items) {
    // Everyone here can open the shared workspace.
    const can = item.space === "" ? null : opens.get(item.space);
    if (can === undefined) continue;
    const may = (p: string) => MEMBER_ID_RE.test(p) && p !== writer && !(can && !can.has(p));
    for (const p of item.people.slice(0, MAX_MENTIONED).filter(may)) {
      told.set(`mention ${p} ${item.space} ${item.file}`, { p, s: item.space, f: item.file, k: "mention", t: "" });
    }
    for (const { tag, person: p } of (item.tagged ?? []).slice(0, MAX_MENTIONED).filter((t) => may(t.person))) {
      told.set(`tagged ${p} ${item.space} ${item.file} ${tag}`, { p, s: item.space, f: item.file, k: "tagged", t: tag });
    }
  }
  if (told.size === 0) return { actor, ids: [] };
  const list = JSON.stringify([...told.values()]);
  // Both bind the list as ?1, the writer as ?2 and the clock as ?3.
  const SAME = `n.read_at IS NULL AND n.kind = json_extract(j.value, '$.k') AND n.actor = ?2
                AND n.member_id = json_extract(j.value, '$.p') AND n.space_id = json_extract(j.value, '$.s')
                AND n.file_id = json_extract(j.value, '$.f') AND coalesce(n.tag, '') = json_extract(j.value, '$.t')`;
  const done = await withDb(env, (db) =>
    db.batch([
      db
        .prepare(
          `UPDATE notifications AS n SET at = ?3
            WHERE n.read_at IS NULL AND n.member_id IN (SELECT json_extract(value, '$.p') FROM json_each(?1))
              AND EXISTS (SELECT 1 FROM json_each(?1) j WHERE ${SAME})
           RETURNING id`,
        )
        .bind(list, actor, now),
      // `members` is the check that they are here: nobody removed is told.
      db
        .prepare(
          `INSERT INTO notifications (member_id, kind, actor, space_id, file_id, tag, at)
           SELECT m.id, json_extract(j.value, '$.k'), ?2, json_extract(j.value, '$.s'), json_extract(j.value, '$.f'),
                  nullif(json_extract(j.value, '$.t'), ''), ?3
             FROM json_each(?1) j JOIN members m ON m.id = json_extract(j.value, '$.p')
            WHERE m.disabled = 0 AND NOT EXISTS (SELECT 1 FROM notifications n WHERE ${SAME})
           RETURNING id`,
        )
        .bind(list, actor, now),
    ]),
  );
  return done === null ? null : { actor, ids: done.flatMap(idsOf) };
}

/**
 * After a write the worker made that newly mentions somebody, or puts them
 * in a person tag: tell them. Runs after the response where the runtime
 * allows it, and never fails the write it follows.
 */
export async function tellAfter(c: { env: Env; ctx: ExecutionContext | undefined }, auth: Auth, items: readonly Mentioned[]): Promise<void> {
  const some = items.filter((item) => item.people.length > 0 || (item.tagged?.length ?? 0) > 0);
  if (some.length === 0) return;
  const work = tellMentioned(c.env, auth, some)
    .then((told) => (told ? pushTold(c.env, told) : undefined))
    .catch(() => undefined);
  if (c.ctx) c.ctx.waitUntil(work);
  else await work;
}

/** A person tag as a `mentions` request says it: a tag's name, as the rules
 *  allow one (src/tags.ts), and a person's id. */
export const isTagged = (t: unknown): t is Tagged => {
  if (t === null || typeof t !== "object") return false;
  const { tag, person } = t as Record<string, unknown>;
  return typeof tag === "string" && tag.length > 0 && [...tag].length <= NAME_MAX && typeof person === "string";
};

/** `items` as a `mentions` request carries them, or null when it is not that. */
function mentionedIn(body: Record<string, unknown>): Mentioned[] | null {
  const items: unknown = body.items;
  if (!Array.isArray(items) || items.length === 0 || items.length > MENTION_DOCS) return null;
  const out: Mentioned[] = [];
  for (const item of items as unknown[]) {
    if (item === null || typeof item !== "object") return null;
    const { space, file, people, tagged } = item as Record<string, unknown>;
    if (typeof space !== "string" || (space !== "" && !SPACE_ID_RE.test(space))) return null;
    if (typeof file !== "string" || !ID_RE.test(file)) return null;
    if (!Array.isArray(people) || !people.every((p): p is string => typeof p === "string")) return null;
    if (tagged !== undefined && !(Array.isArray(tagged) && tagged.every(isTagged))) return null;
    out.push({ space, file, people, ...(tagged === undefined ? {} : { tagged }) });
  }
  return out;
}

/* ---------- The routes ---------- */

const noDatabase = (): Response => json({ error: "the domain's database isn't answering — try again in a moment" }, 503);
const methodNotAllowed = (): Response => json({ error: "method not allowed" }, 405);

export async function handleNotifications(
  request: Request,
  env: Env,
  url: URL,
  ctx: ExecutionContext | undefined,
  parts: readonly string[],
  auth: Auth,
): Promise<Response> {
  const method = request.method;

  if (parts.length === 2) {
    if (method !== "GET") return methodNotAllowed();
    const raw = url.searchParams.get("before");
    const cursor = raw === null ? null : CURSOR_RE.exec(raw);
    if (raw !== null && !cursor) return json({ error: "before is the `next` of the page before" }, 400);
    const page = await listNotifications(env, auth, cursor ? { at: Number(cursor[1]), id: cursor[2] } : null);
    return page === null ? noDatabase() : json(page);
  }

  if (parts.length === 3 && parts[2] === "read") {
    if (method !== "POST") return methodNotAllowed();
    const body = await readJsonObject(request);
    if (!body) return json({ error: "invalid json body" }, 400);
    const ids: unknown = body.ids;
    const named =
      Array.isArray(ids) &&
      ids.length > 0 &&
      ids.length <= MAX_READ_IDS &&
      ids.every((id): id is string => typeof id === "string" && NOTIFICATION_ID_RE.test(id));
    if (body.all !== true && !named) {
      return json({ error: `the body is {"all": true}, or {"ids": […]} with at most ${MAX_READ_IDS} notification ids` }, 400);
    }
    const read = await markRead(env, auth, body.all === true ? "all" : (ids as string[]));
    if (read === null) return noDatabase();
    // What was read already tells no phone anything new.
    if (read.changed) await readAfter({ env, ctx }, { memberId: auth.memberId, tokenId: auth.tokenId });
    return json({ unread: read.unread });
  }

  if (parts.length === 3 && parts[2] === "mentions") {
    if (method !== "POST") return methodNotAllowed();
    const body = await readJsonObject(request);
    if (!body) return json({ error: "invalid json body" }, 400);
    const items = mentionedIn(body);
    if (!items) {
      return json(
        {
          error: `items is at most ${MENTION_DOCS} of {space, file, people, tagged?}: a section's id ("" the shared workspace), a file's id, member ids, and {tag, person} for each person tag`,
        },
        400,
      );
    }
    const told = await tellMentioned(env, auth, items);
    if (told === null) return noDatabase();
    await pushAfter({ env, ctx }, told);
    return json({}, 202);
  }

  return json({ error: "not found" }, 404);
}
