// What somebody is told: a row per person told, in D1 (`notifications`).
//
// Seven kinds. `shared`: something was shared with them, or they were added
// to a private library, written by the people routes in the batch that puts
// them on it (spaces.ts, driveShares.ts). One about a Drive share carries
// its name and what it shares (`drive`), and a shared file's `d-` id
// (`file`): the poll never lists a Drive share, so no app could name it or
// open its file. `mention`: they were mentioned in a document, said
// by whoever wrote the mention (`tellMentioned`), or in a comment on a Drive
// file, written in the batch that writes the comment (`tellOfFile`): its
// `file_id` is the file's `d-` id, and the list answers the section the file
// is in now and its name, which no app could say. `tagged`: they were put in
// a document's person tag, said the same way as a document's mention, with
// the tag's name: the one thing a row holds that is no id, since the tag may
// be gone or renamed by the time it is read. `unowned`: a private
// library was left with nobody, written for the superadmin in the batch that
// removed its last person from the workspace (`emptiedBy`, spaces.ts); its
// actor is that person. `integration`: what their connection with another
// service brings in stopped arriving (integrations.ts), for a reason they
// can put right, which the list says as it is now (`trouble`); its actor is
// the integration, and it goes when that is put right. `answered`: their
// own agent answered in a thread they tagged it in (webhooks.ts), a note's
// like a mention. `webhook`: their own agent is no longer called, or not
// about a folder they can't open now, for a reason its row says where a
// `tagged` one says its tag (`trouble`); its actor is the agent, and it goes
// when that is put right.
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
// `unowned` one is in the superadmin's list and is never sent to a phone,
// and neither is an `integration` or a `webhook` one.
// And when its person reads some somewhere else, it is told what is left
// (`readAfter`).
//
// A person's only. An agent's token is answered none of these, and neither
// is a browser's `mentions`: its save says whom it mentions.
//
//   GET  /api/notifications[?before=<next>]   {notifications: [{id, kind, actor, space, file?,
//                                             name?, drive?, tag?, trouble?, at, read}], unread, next?}: 50 a page, newest
//                                             first; `next` is the `before` of the page after;
//                                             `unread` says 100 at most. A mention on a Drive file
//                                             (`file` a `d-` id) says the file's name in `name`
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
import { DRIVE_FILE_ID_RE, ID_RE, MEMBER_ID_RE, NOTIFICATION_ID_RE, SPACE_ID_RE } from "./layout";
import { pushAfter, pushTold, readAfter, type Told } from "./push";
import { idsOf, withDb } from "./schema";
import { listOpenSpaces } from "./spaces";
import { DRIVE_MENTION, OPEN, SHOWN, unreadFrom, unreadStatement } from "./unread";
import type { IntegrationTrouble, Notification, NotificationKind, NotificationsAnswer, WebhookTrouble } from "./wire";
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
  /** What it is about: its section, or a Drive file's where the file is now. */
  place: string;
  file_id: string;
  at: number;
  read_at: number | null;
  /** An `unowned` one's library, a Drive share's, or a Drive file's a
   *  mention is on, by name. */
  name: string | null;
  /** A `shared` one's Drive share: what it shares. */
  drive: "folder" | "file" | null;
  /** A `tagged` one's tag; a `webhook` one's trouble. */
  tag: string | null;
  /** An `integration` one: what its reader is to put right. */
  trouble: IntegrationTrouble | null;
};

const KINDS: readonly string[] = ["mention", "tagged", "unowned", "integration", "answered", "webhook"] satisfies NotificationKind[];

const toNotification = (r: Row): Notification => ({
  id: r.id,
  kind: KINDS.includes(r.kind) ? (r.kind as NotificationKind) : "shared",
  actor: r.actor,
  space: r.place,
  ...(r.file_id ? { file: r.file_id } : {}),
  ...(r.name !== null ? { name: r.name } : {}),
  ...(r.drive !== null ? { drive: r.drive } : {}),
  ...(r.kind === "tagged" && r.tag !== null ? { tag: r.tag } : {}),
  ...(r.trouble !== null ? { trouble: r.trouble } : r.kind === "webhook" && r.tag !== null ? { trouble: r.tag as WebhookTrouble } : {}),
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
           SELECT id, kind, actor, at, read_at, tag,
                  CASE kind WHEN 'shared' THEN (SELECT m.item FROM drive_mounts m
                                                 WHERE m.space_id = notifications.space_id AND m.item LIKE 'd-%')
                            ELSE file_id END AS file_id,
                  CASE WHEN ${DRIVE_MENTION} THEN (SELECT f.space_id FROM drive_files f WHERE f.id = notifications.file_id)
                       ELSE space_id END AS place,
                  CASE kind WHEN 'shared' THEN (SELECT CASE WHEN m.item LIKE 'd-%' THEN 'file' ELSE 'folder' END
                                                  FROM drive_mounts m WHERE m.space_id = notifications.space_id) END AS drive,
                  CASE WHEN kind = 'unowned' OR (kind = 'shared' AND EXISTS (SELECT 1 FROM drive_mounts m WHERE m.space_id = notifications.space_id))
                       THEN (SELECT s.name FROM spaces s WHERE s.id = notifications.space_id)
                       WHEN ${DRIVE_MENTION} THEN (SELECT f.name FROM drive_files f WHERE f.id = notifications.file_id) END AS name,
                  CASE kind WHEN 'integration' THEN (SELECT c.trouble FROM connections c
                                                      WHERE c.member_id = ?1 AND 'x-' || c.service = notifications.actor) END AS trouble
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
 *  and each person tag with whom it now names. `answers`: whom the comment
 *  that was written answers, its writer an agent of theirs they tagged
 *  there; they are told that, and not that it mentions them too. */
export type Mentioned = { space: string; file: string; people: readonly string[]; tagged?: readonly Tagged[]; answers?: string };

/**
 * Tell people they were mentioned, or put in a person tag. Each person
 * named gets a `mention` row, and a `tagged` row for each tag, when they can
 * open the document's section, and the person a comment answers an
 * `answered` one. A person is never told of what they wrote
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
  const told = new Map<string, { p: string; s: string; f: string; k: "mention" | "tagged" | "answered"; t: string }>();
  for (const item of items) {
    // Everyone here can open the shared workspace.
    const can = item.space === "" ? null : opens.get(item.space);
    if (can === undefined) continue;
    const may = (p: string) => MEMBER_ID_RE.test(p) && p !== writer && !(can && !can.has(p));
    const { answers } = item;
    if (answers !== undefined && may(answers)) {
      told.set(`answered ${answers} ${item.space} ${item.file}`, { p: answers, s: item.space, f: item.file, k: "answered", t: "" });
    }
    for (const p of item.people.slice(0, MAX_MENTIONED).filter((p) => may(p) && p !== answers)) {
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

/* ---------- Mentions on a Drive file ----------
   A comment on a Drive file is written by the worker, which tells whom it
   mentions in the batch that writes it (driveComments.ts): every rule of a
   document's mention holds. Only a person here is told, never an agent;
   never the writer, though an agent's own person is told like anybody; only
   who can open the file's section; nothing in a My files. The same person,
   writer and file again, while the row that said so is unread, moves that
   row's `at` (and its section, where the file is now). */

/** Who a mention on a file in the section ?1 tells, of the member ids ?2
 *  (JSON), the writer ?3 ("" for an agent) never: as the rows `told(id)`.
 *  A person opens a section when they are on it or on a section above it,
 *  each one on the way not deleted (`OPEN_CTE`, spaces.ts); Library is
 *  everyone's; a My files tells nobody. */
const TOLD_CTE = `WITH RECURSIVE chain(id) AS (
    SELECT id FROM spaces WHERE id = ?1 AND deleted_at IS NULL AND kind <> 'private'
    UNION
    SELECT p.id FROM chain c JOIN spaces s ON s.id = c.id JOIN spaces p ON p.id = s.parent WHERE p.deleted_at IS NULL),
  told(id) AS (
    SELECT m.id FROM json_each(?2) j JOIN members m ON m.id = j.value
     WHERE m.disabled = 0 AND m.id <> ?3
       AND (?1 = '' OR m.id IN (SELECT x.member_id FROM space_members x WHERE x.space_id IN (SELECT id FROM chain))))`;

/** A mention on a Drive file: the file's section and id, who wrote it (a
 *  person's id or an agent's), the person writing (null for an agent), and
 *  whom it mentions, by member id. Or, with `tag`, whom a change newly put
 *  in that person tag of the file (driveTags.ts): a `tagged` row each, by
 *  the same rules. */
export type FileMention = { space: string; file: string; actor: string; writer: string | null; people: readonly string[]; tag?: string };

const toldBinds = (m: FileMention): unknown[] => [m.space, JSON.stringify([...new Set(m.people)].filter((p) => MEMBER_ID_RE.test(p))), m.writer ?? ""];

/** The statements that tell the people of a mention on a Drive file, for the
 *  batch that writes the comment: each answers `id, member_id` of the rows
 *  it left unread for them, the moved one's like a new one's. None when it
 *  mentions nobody. */
export function tellOfFile(db: D1Database, m: FileMention, now: number): D1PreparedStatement[] {
  if (m.people.length === 0) return [];
  // Both bind the section as ?1, the people as ?2, the writer as ?3, the actor as ?4, the file as ?5, the
  // clock as ?6, the kind as ?7 and a `tagged` one's tag as ?8 ('' for a mention).
  const binds = [...toldBinds(m), m.actor, m.file, now, m.tag === undefined ? "mention" : "tagged", m.tag ?? ""];
  const SAME = "n.read_at IS NULL AND n.kind = ?7 AND n.actor = ?4 AND n.file_id = ?5 AND coalesce(n.tag, '') = ?8";
  return [
    db
      .prepare(
        `${TOLD_CTE}
         UPDATE notifications AS n SET at = ?6, space_id = ?1
          WHERE ${SAME} AND n.member_id IN (SELECT id FROM told)
         RETURNING id, member_id`,
      )
      .bind(...binds),
    db
      .prepare(
        `${TOLD_CTE}
         INSERT INTO notifications (member_id, kind, actor, space_id, file_id, tag, at)
         SELECT t.id, ?7, ?4, ?1, ?5, nullif(?8, ''), ?6 FROM told t
          WHERE NOT EXISTS (SELECT 1 FROM notifications n WHERE n.member_id = t.id AND ${SAME})
         RETURNING id, member_id`,
      )
      .bind(...binds),
  ];
}

/** Who of a mention on a Drive file would be told, by member id: what a dry
 *  run answers. */
export async function wouldTellOfFile(db: D1Database, m: FileMention): Promise<string[]> {
  if (m.people.length === 0) return [];
  const { results } = await db.prepare(`${TOLD_CTE} SELECT id FROM told`).bind(...toldBinds(m)).all<{ id: string }>();
  return results.map((r) => r.id);
}

/** What `tellOfFile`'s statements answered: the rows' ids, for the phones,
 *  and whom they are for. */
export function toldOfFile(results: readonly (D1Result | undefined)[]): { ids: string[]; people: string[] } {
  const rows = results.flatMap((r) => (r?.results ?? []) as { id?: unknown; member_id?: unknown }[]);
  return {
    ids: rows.flatMap((r) => (typeof r.id === "string" ? [r.id] : [])),
    people: [...new Set(rows.flatMap((r) => (typeof r.member_id === "string" ? [r.member_id] : [])))],
  };
}

/**
 * After a write the worker made that newly mentions somebody, or puts them
 * in a person tag: tell them. Runs after the response where the runtime
 * allows it, and never fails the write it follows.
 */
export async function tellAfter(c: { env: Env; ctx: ExecutionContext | undefined }, auth: Auth, items: readonly Mentioned[]): Promise<void> {
  const some = items.filter((item) => item.people.length > 0 || (item.tagged?.length ?? 0) > 0 || item.answers !== undefined);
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
    // A Drive file's mentions are its comments', which the worker writes and tells of itself.
    if (DRIVE_FILE_ID_RE.test(file)) continue;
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
