// Reaching a phone whose app is closed.
//
// The apps hear of a notification on their next poll, and a closed app
// polls nothing. Apple wakes a phone only for whoever holds the app's push
// key, which is Doklin's and is at Doklin's relay (relay/), never here. So a
// device signs up with where Apple reaches it and a key it made for this
// workspace alone; and when a row is written for its person (notifications.ts,
// spaces.ts), the worker words it as the apps do, seals the words with that
// key, and hands the sealed bytes to the relay to pass on.
//
// And when a person reads some of theirs (`POST /api/notifications/read`),
// their other devices are told what is left unread, sealed the same way: a
// phone takes down the banners of the rest and counts again (`pushRead`).
//
// What leaves the domain: the device's address, which kind of notification
// it is (or that it is word of a read), its id, and bytes neither the relay
// nor Apple has the key to. No name of anybody or anything, and nothing of
// the workspace's but those.
//
// Best effort, like Apple's own delivery: a notification that could not be
// sent is in its person's list all the same, and is never queued.
//
//   PUT    /api/push            {address, env: "production" | "sandbox", key, keyId} → 204: this
//                               device is told while its app is closed. `address` is the token
//                               Apple gave the app there, lower-case hex; `key` 32 bytes in
//                               base64, and `keyId` the 16 hex digits the device knows it by.
//                               Said again, it takes the place of what was said. A person's
//                               device only: never a browser, never an agent
//   DELETE /api/push            → 204: no longer
//   PUT    /api/settings/push   superadmin; {on: boolean} → {push}: whether this domain tells
//                               phones at all. On until they say otherwise

import type { Auth } from "./auth";
import { readWorkspace } from "./bucket";
import type { Env } from "./env";
import { json, readJsonObject } from "./http";
import { DRIVE_FILE_ID_RE, LIBRARY_FOLDER, MY_FILES_FOLDER } from "./layout";
import { splitName } from "./mount";
import { notificationText } from "./notificationWords";
import { withDb } from "./schema";
import { MAX_SECTIONS_READ, sharedEnv, spaceStore } from "./spaces";
import { UNREAD_MOST, leftFrom, leftStatement, unreadFrom, unreadStatement } from "./unread";
import { basename, openWorkspace } from "./workspace";
import { ADDRESS_RE, KEY_ID_LENGTH, KEY_ID_RE, MOST, fits, type Environment, type Kind, type Push, type Result } from "../../relay/src/apns";

/** Doklin's relay: the one address this worker ever sends to. */
export const RELAY = "https://push.doklin.cc/v1/push";

/** How long the relay is given to answer. */
const RELAY_WAIT = 15_000;

/** How many notifications one telling sends to phones: the first of them.
 *  The rest are in their people's lists, as all of them are. */
const MOST_TOLD = 200;

/** How long a banner's sentence is, in characters: a banner shows four
 *  lines, and Apple takes 4096 bytes of notification in all — which this
 *  many characters, a workspace's name and the ids always fit in. */
const MOST_TEXT = 300;

/** Rows just written: who did it, and which, by the ids the statements that
 *  wrote them answered (`idsOf`, schema.ts). Never by when: two requests of
 *  one person's can read the same millisecond. */
export type Told = { actor: string; ids: readonly string[] };

/**
 * What a phone unseals: the row, the words for it, and what its banner and
 * the app's badge need (README.md, *Push*). A field is added, never changed:
 * a phone reads the ones it knows.
 */
export type Sealed = {
  v: 1;
  /** The notification's id: what the app opens, and marks read. */
  id: string;
  /** The workspace's id, and its name: the banner's title. */
  ws: string;
  title: string;
  kind: Kind;
  /** What it is about, as the row says it: the section ("" the shared
   *  workspace) and, for a mention or a person tag, the document's file. */
  space: string;
  file?: string;
  /** A `shared` one about a Drive share: what it shares. It opens in the
   *  Drive (docs/drive.md). */
  drive?: "folder" | "file";
  /** The sentence. */
  text: string;
  at: number;
  /** How many of this person's are unread in this workspace, this one
   *  counted. */
  unread: number;
};

/**
 * What a phone unseals when its person has read some of theirs somewhere
 * else (README.md, *Push*): what is left unread here, never what was read.
 * iOS hands an app only the newest of these it holds, so the newest is the
 * whole of it: the app takes down every banner of this workspace's that is
 * not of one of `left`, and counts `unread`.
 */
export type SealedRead = {
  v: 1;
  kind: "read";
  /** The workspace's id. */
  ws: string;
  /** When this was worked out, by the clock a notification's `at` is by.
   *  Apple hands these over late and in no promised order, so a phone
   *  leaves the banner of a notification written after it be, and does not
   *  count by it once something written later has said the count. */
  at: number;
  /** How many of this person's are unread in this workspace then. */
  unread: number;
  /** Their ids, newest first: `UNREAD_MOST` at most, which is all the count
   *  says. */
  left: string[];
  /** Where `left` stops short of all of them: when the oldest in it was
   *  written. A notification written then or before may be unread too, so a
   *  phone leaves its banner be. */
  since?: number;
};

/* ---------- Sealing ---------- */

const fromBase64 = (text: string): Uint8Array => {
  const raw = atob(text);
  const bytes = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i += 1) bytes[i] = raw.charCodeAt(i);
  return bytes;
};
const toBase64 = (bytes: Uint8Array): string => {
  let s = "";
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s);
};

/**
 * `payload`, sealed with a device's key: AES-256-GCM under a nonce of its
 * own, as base64 of the nonce (12 bytes), then the sealed bytes, then the
 * tag (16) — what CryptoKit calls a sealed box's `combined`. Null when `key`
 * is no key. verify-harness/push-fixture.json is one, with the key that
 * opens it and how a device makes that key (engine/src/cloud/push.rs):
 * every side is held to it.
 */
export async function seal(key: string, payload: Sealed | SealedRead): Promise<string | null> {
  try {
    const secret = await crypto.subtle.importKey("raw", fromBase64(key), "AES-GCM", false, ["encrypt"]);
    const nonce = crypto.getRandomValues(new Uint8Array(12));
    const sealed = new Uint8Array(
      await crypto.subtle.encrypt({ name: "AES-GCM", iv: nonce }, secret, new TextEncoder().encode(JSON.stringify(payload))),
    );
    const out = new Uint8Array(nonce.length + sealed.length);
    out.set(nonce);
    out.set(sealed, nonce.length);
    return toBase64(out);
  } catch {
    return null;
  }
}

/* ---------- The relay ---------- */

/** Hand the relay one request's worth. Every one of them is `later` when it
 *  could not be reached, or answered something else. */
async function hand(pushes: readonly Push[]): Promise<Result[]> {
  const later = (): Result[] => pushes.map(() => "later");
  try {
    const res = await fetch(RELAY, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ pushes }),
      signal: AbortSignal.timeout(RELAY_WAIT),
    });
    if (res.status !== 200) {
      await res.body?.cancel();
      return later();
    }
    const results = ((await res.json()) as { results?: unknown }).results;
    return Array.isArray(results) && results.length === pushes.length ? (results as Result[]) : later();
  } catch {
    return later();
  }
}

/**
 * Send these through the relay (`POST /v1/push`, relay/src/index.ts: change
 * both), `MOST` a request, and answer the addresses that are no longer the
 * app's. What was not sent now is tried once more, and then let go.
 */
async function sendPushes(pushes: readonly Push[]): Promise<Set<string>> {
  const gone = new Set<string>();
  let left = [...pushes];
  for (let attempt = 0; attempt < 2 && left.length > 0; attempt += 1) {
    const again: Push[] = [];
    for (let i = 0; i < left.length; i += MOST) {
      const chunk = left.slice(i, i + MOST);
      const results = await hand(chunk);
      chunk.forEach((push, n) => {
        if (results[n] === "gone") gone.add(push.to);
        else if (results[n] === "later") again.push(push);
      });
    }
    left = again;
  }
  return gone;
}

/* ---------- Telling ---------- */

/** A row just written, once for each device of its person's that signed up
 *  and is still signed in. Binds the rows' ids as ?1. Only what somebody did
 *  for its person — shared something
 *  with them, added them to a private library, mentioned them, put them in
 *  a person tag, answered them, for an agent of theirs: a private library left with nobody (`unowned`) waits in
 *  the superadmin's list, and is no banner. */
const TOLD_SQL = `
SELECT n.id, n.member_id, n.kind, n.space_id, n.file_id, n.tag, n.at,
       CASE WHEN n.kind IN ('mention', 'tagged') AND substr(n.file_id, 1, 2) = 'd-'
            THEN (SELECT f.name FROM drive_files f WHERE f.id = n.file_id) END AS drive_name,
       d.token_id, d.address, d.env, d.key, d.key_id
  FROM notifications n
  JOIN push_devices d ON d.member_id = n.member_id
  JOIN tokens t ON t.member_id = d.member_id AND t.id = d.token_id
 WHERE n.id IN (SELECT value FROM json_each(?1)) AND n.read_at IS NULL
   AND n.kind IN ('shared', 'mention', 'tagged', 'answered')
 ORDER BY n.id, d.token_id LIMIT ${MOST_TOLD}`;

type ToldRow = {
  id: string;
  member_id: string;
  kind: string;
  space_id: string;
  file_id: string;
  tag: string | null;
  at: number;
  /** A mention on a Drive file, or a person tag of one: the file's name, from its row. */
  drive_name: string | null;
  token_id: string;
  address: string;
  env: string;
  key: string;
  key_id: string;
};

type Found = {
  rows: ToldRow[];
  /** Who did it, in words. */
  by: string;
  /** The sections the rows are about, by id. */
  spaces: Map<string, { kind: string; name: string; item: string | null }>;
  /** How many each person has unread. */
  unread: Map<string, number>;
};

/** What the database says of what was just written: null when nothing is to
 *  be sent — the superadmin said so, or none of these people has a device
 *  that signed up. */
async function found(db: D1Database, told: Told): Promise<Found | null> {
  const [setting, devices] = await db.batch([
    db.prepare("SELECT value FROM settings WHERE key = 'push'"),
    db.prepare(TOLD_SQL).bind(JSON.stringify(told.ids)),
  ]);
  if ((setting?.results?.[0] as { value?: unknown } | undefined)?.value === "off") return null;
  const rows = (devices?.results ?? []) as ToldRow[];
  if (rows.length === 0) return null;

  const people = [...new Set(rows.map((r) => r.member_id))];
  const sections = [...new Set(rows.map((r) => r.space_id).filter(Boolean))];
  const [who, named, ...counts] = await db.batch([
    db.prepare("SELECT name FROM members WHERE id = ?1 UNION ALL SELECT name FROM agents WHERE id = ?1").bind(told.actor),
    db
      .prepare(
        `SELECT s.id, s.kind, s.name, m.item FROM spaces s LEFT JOIN drive_mounts m ON m.space_id = s.id
          WHERE s.id IN (SELECT value FROM json_each(?1))`,
      )
      .bind(JSON.stringify(sections)),
    ...people.map((person) => unreadStatement(db, person)),
  ]);
  return {
    rows,
    // An id nobody can name stays an id, as it does in the apps.
    by: String((who?.results?.[0] as { name?: unknown } | undefined)?.name ?? told.actor),
    spaces: new Map(((named?.results ?? []) as { id: string; kind: string; name: string; item: string | null }[]).map((s) => [s.id, s])),
    unread: new Map(people.map((person, i) => [person, unreadFrom(counts[i]).unread])),
  };
}

const clipped = (text: string): string => {
  const chars = [...text];
  return chars.length > MOST_TEXT ? `${chars.slice(0, MOST_TEXT - 1).join("")}…` : text;
};

/**
 * Tell the phones of whoever the rows `told` names were written for. Each
 * row is worded as the apps word it (`named`,
 * engine/src/cloud/engine.rs, and src/web/workspace.ts): a share or a
 * private library by its name, a mention, a person tag or an answer by its document's
 * as its section's file list has it now —
 * of `MAX_SECTIONS_READ` sections at most, and by its section's past that.
 * An address the relay says is no longer the app's is forgotten.
 *
 * Never throws, and says nothing of how it went: what could not be sent is
 * in the list.
 */
export async function pushTold(env: Env, told: Told): Promise<void> {
  if (told.ids.length === 0) return;
  try {
    // Whichever section the write was in, this is the workspace's.
    const root = sharedEnv(env);
    const said = await withDb(root, (db) => found(db, told));
    if (!said) return;
    const record = await readWorkspace(root);
    if (!record) return;

    const sectionName = (id: string): string | null => {
      if (id === "") return LIBRARY_FOLDER;
      const space = said.spaces.get(id);
      if (!space) return null;
      return space.kind === "private" ? MY_FILES_FOLDER : space.name;
    };
    // A mention's document, by the name its file has now.
    const documents = new Map<string, Awaited<ReturnType<typeof openWorkspace>>>();
    const documentName = async (space: string, file: string): Promise<string | null> => {
      if (!documents.has(space)) {
        if (documents.size >= MAX_SECTIONS_READ) return null;
        documents.set(space, await openWorkspace(space === "" ? root : spaceStore(root, space)).catch(() => null));
      }
      const path = (await documents.get(space)?.file(file))?.file.path;
      return path === undefined ? null : splitName(basename(path))[0];
    };

    const pushes: Push[] = [];
    const devices = new Map<string, string>();
    for (const row of said.rows) {
      const kind: Kind = row.kind === "mention" || row.kind === "tagged" || row.kind === "answered" ? row.kind : "shared";
      const section = sectionName(row.space_id);
      const library = said.spaces.get(row.space_id)?.kind === "team";
      // A Drive share opens in the Drive: what it shares.
      const item = kind === "shared" ? said.spaces.get(row.space_id)?.item : null;
      const drive = item ? (item.startsWith("d-") ? "file" : "folder") : null;
      // A mention on a Drive file, or a person tag of one, is named by its row; a document's by its
      // section's file list.
      const onFile = kind !== "shared" && DRIVE_FILE_ID_RE.test(row.file_id);
      const name =
        kind === "shared" ? section : onFile ? row.drive_name : row.file_id ? await documentName(row.space_id, row.file_id) : null;
      const sealed = await seal(row.key, {
        v: 1,
        id: row.id,
        ws: record.id,
        title: record.name,
        kind,
        space: row.space_id,
        ...(row.file_id ? { file: row.file_id } : {}),
        ...(drive ? { drive } : {}),
        text: clipped(notificationText(kind, said.by, name, section, library, row.tag, onFile)),
        at: Number(row.at),
        unread: said.unread.get(row.member_id) ?? 0,
      });
      if (sealed === null) continue;
      const to: Environment = row.env === "sandbox" ? "sandbox" : "production";
      const push: Push = { to: row.address, env: to, kind, id: row.id, sealed, key: row.key_id };
      // The relay refuses a whole request for one it cannot pass on.
      if (!fits(push)) continue;
      pushes.push(push);
      devices.set(row.address, row.token_id);
    }

    await forget(root, await sendPushes(pushes), devices);
  } catch {
    // Best effort.
  }
}

/** Forget the addresses the relay said are no longer the app's. `devices`
 *  says whose sign-in each was sent for: only where that sign-in still has
 *  that address, since a device that signed up again meanwhile has another. */
async function forget(root: Env, gone: ReadonlySet<string>, devices: ReadonlyMap<string, string>): Promise<void> {
  if (gone.size === 0) return;
  await withDb(root, (db) =>
    db.batch(
      [...gone].map((address) =>
        db.prepare("DELETE FROM push_devices WHERE token_id = ?1 AND address = ?2").bind(devices.get(address) ?? "", address),
      ),
    ),
  );
}

/**
 * After rows were written: tell the phones. Runs after the response where
 * the runtime allows it, and never fails the request it follows.
 */
export async function pushAfter(c: { env: Env; ctx: ExecutionContext | undefined }, told: Told): Promise<void> {
  if (told.ids.length === 0) return;
  const work = pushTold(c.env, told);
  if (c.ctx) c.ctx.waitUntil(work);
  else await work;
}

/* ---------- Read somewhere else ---------- */

/** Who just read some of theirs: the person, and the sign-in that said so. */
export type Reader = { memberId: string; tokenId: string };

/** A person's devices that signed up and are still signed in, but the one
 *  that is asking: it knows what it read. Binds the person as ?1 and the
 *  asking sign-in as ?2. */
const OTHERS_SQL = `
SELECT d.token_id, d.address, d.env, d.key, d.key_id
  FROM push_devices d
  JOIN tokens t ON t.member_id = d.member_id AND t.id = d.token_id
 WHERE d.member_id = ?1 AND d.token_id <> ?2
 ORDER BY d.token_id LIMIT ${MOST_TOLD}`;

/** What a `read` is known by at the relay and at Apple: one for each of a
 *  device's keys, so the newest for a workspace takes the place of the one
 *  before it. */
const readId = (keyId: string): string => `read-${keyId}`;

/**
 * Tell a person's other phones what they have left unread, now that they
 * read some here: each takes down the banners of the rest, and its icon
 * counts again. Sent as what shows nothing and only wakes the app, which
 * iOS does when it chooses and never for an app its person swiped away
 * (relay/README.md): a phone not told is put right by its next
 * notification, or when its app is opened.
 *
 * Never throws, and says nothing of how it went.
 */
export async function pushRead(env: Env, reader: Reader, now = Date.now()): Promise<void> {
  try {
    const root = sharedEnv(env);
    const said = await withDb(root, async (db) => {
      const [setting, others, left] = await db.batch([
        db.prepare("SELECT value FROM settings WHERE key = 'push'"),
        db.prepare(OTHERS_SQL).bind(reader.memberId, reader.tokenId),
        leftStatement(db, reader.memberId),
      ]);
      if ((setting?.results?.[0] as { value?: unknown } | undefined)?.value === "off") return null;
      const rows = (others?.results ?? []) as Pick<ToldRow, "token_id" | "address" | "env" | "key" | "key_id">[];
      return rows.length === 0 ? null : { rows, left: leftFrom(left) };
    });
    if (!said) return;
    const record = await readWorkspace(root);
    if (!record) return;

    const { left } = said;
    const oldest = left.at(-1);
    const payload: SealedRead = {
      v: 1,
      kind: "read",
      ws: record.id,
      at: now,
      unread: left.length,
      left: left.map((row) => row.id),
      // As many as the count says: there may be more, older than these.
      ...(left.length >= UNREAD_MOST && oldest ? { since: oldest.at } : {}),
    };
    const pushes: Push[] = [];
    const devices = new Map<string, string>();
    for (const row of said.rows) {
      const sealed = await seal(row.key, payload);
      if (sealed === null) continue;
      const push: Push = { to: row.address, env: row.env === "sandbox" ? "sandbox" : "production", kind: "read", id: readId(row.key_id), sealed, key: row.key_id };
      if (!fits(push)) continue;
      pushes.push(push);
      devices.set(row.address, row.token_id);
    }
    await forget(root, await sendPushes(pushes), devices);
  } catch {
    // Best effort.
  }
}

/**
 * After a person's notifications were marked read: tell their other
 * phones. Runs after the response where the runtime allows it, and never
 * fails the request it follows.
 */
export async function readAfter(c: { env: Env; ctx: ExecutionContext | undefined }, reader: Reader): Promise<void> {
  const work = pushRead(c.env, reader);
  if (c.ctx) c.ctx.waitUntil(work);
  else await work;
}

/* ---------- Signing up ---------- */

/** 32 bytes, in base64. */
const KEY_RE = /^[A-Za-z0-9+/]{43}=$/;

const noDatabase = (): Response => json({ error: "the domain's database isn't answering — try again in a moment" }, 503);

/** Whether this domain tells phones at all: the superadmin's to say, and
 *  yes until they say otherwise — and where the database cannot say. */
export async function readPush(env: Env): Promise<boolean> {
  const value = await withDb(env, (db) => db.prepare("SELECT value FROM settings WHERE key = 'push'").first<string>("value"));
  return value !== "off";
}

/** Say whether this domain tells phones. Null when the database could not
 *  take it. */
export async function setPush(env: Env, on: boolean): Promise<boolean | null> {
  const done = await withDb(env, (db) =>
    db
      .prepare("INSERT INTO settings (key, value) VALUES ('push', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value")
      .bind(on ? "on" : "off")
      .run(),
  );
  return done === null ? null : on;
}

export async function handlePush(request: Request, env: Env, auth: Auth): Promise<Response> {
  if (request.method === "DELETE") {
    const done = await withDb(env, (db) => db.prepare("DELETE FROM push_devices WHERE token_id = ?").bind(auth.tokenId).run());
    return done === null ? noDatabase() : new Response(null, { status: 204 });
  }
  if (request.method !== "PUT") return json({ error: "method not allowed" }, 405);

  const body = await readJsonObject(request);
  if (!body) return json({ error: "invalid json body" }, 400);
  const { address, env: service, key, keyId } = body;
  if (typeof address !== "string" || !ADDRESS_RE.test(address)) {
    return json({ error: "address is where Apple reaches this device: the token it gave the app, in lower-case hex" }, 400);
  }
  if (service !== "production" && service !== "sandbox") return json({ error: 'env is "production" or "sandbox"' }, 400);
  if (typeof key !== "string" || !KEY_RE.test(key)) return json({ error: "key is 32 bytes, in base64" }, 400);
  if (typeof keyId !== "string" || !KEY_ID_RE.test(keyId)) return json({ error: `keyId is ${KEY_ID_LENGTH} hex digits` }, 400);

  const done = await withDb(env, (db) =>
    db.batch([
      // An address is one device's: a sign-in it had before this one — the
      // app deleted and put back — is not told as well.
      db.prepare("DELETE FROM push_devices WHERE address = ?1 AND token_id <> ?2").bind(address, auth.tokenId),
      db
        .prepare(
          `INSERT INTO push_devices (token_id, member_id, address, env, key, key_id, at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)
           ON CONFLICT(token_id) DO UPDATE SET member_id = excluded.member_id, address = excluded.address,
             env = excluded.env, key = excluded.key, key_id = excluded.key_id, at = excluded.at`,
        )
        .bind(auth.tokenId, auth.memberId, address, service, key, keyId, Date.now()),
    ]),
  );
  return done === null ? noDatabase() : new Response(null, { status: 204 });
}
