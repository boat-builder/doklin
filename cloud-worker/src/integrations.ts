// The integrations: another service's things as notes here.
//
// A person connects their own account with a service, by hand, in Doklin
// (docs/cloud-people-agents.md, *Integrations*). From then on what is ready
// there becomes a note, in the folder they chose: a service with an API key
// of theirs calls this domain when something is (`handleHook`), and one they
// signed in to is asked every so often (checks.ts). How a thing becomes a
// note is connections.ts; what is a service's own, services.ts. These are
// the routes.
//
//   POST   /api/hooks/<hook>                    NO BEARER — the service's calls (`handleHook`): the
//                                               address is a secret of 128 bits, and every call is
//                                               signed. 2xx: heard, and nothing more to send. 503:
//                                               send it again
//
//   GET    /api/integrations                    {connections, others}: the caller's own, and to an
//                                               owner everybody else's, without what they brought in
//   PUT    /api/integrations/<service>/key      {key} → {connection}: the first step, how a key is
//                                               replaced, and how one signed in to goes over to a
//                                               key. 400 when the service does not take it
//   POST   /api/integrations/<service>/sign-in  → {url}: the first step for one signed in to, how it
//                                               is signed in to again, and how one with a key goes
//                                               over to that (granolaSignIn.ts)
//   *      /api/integrations/<service>/signed-in   NO BEARER — where the browser comes back to
//                                               (`handleSignedIn`)
//   PATCH  /api/integrations/<service>          {folder?: {space, dir}, private?, zone?, every?, only?,
//                                               typed?} → {connection}
//   POST   /api/integrations/<service>/folders  → {folders: [{id, name}]}: the ones there, for `only`
//   GET    /api/integrations/<service>/webhook  {url, secret}: what the service is to be given, where
//                                               its key does not do that (services.ts, `open`)
//   POST   /api/integrations/<service>/catch-up → {connection}: what has waited the longest is brought
//                                               in now, one a request; asked again while `waiting`
//                                               goes down. A service that is asked is asked first
//   DELETE /api/integrations/<service>          (204) its person's own
//   DELETE /api/integrations/<service>/<memberId>   an owner's, of anybody's (204)

import type { Auth } from "./auth";
import { checkNow, foldersThere, listedRows, sinceOf } from "./checks";
import { DUE, TURNED_AWAY, bringIn, letGoOf, onlyIn, placeOf, placeOfRow, rowOf, sealedFor, takeUp, untold, type Row, type Run } from "./connections";
import { randomHex } from "./crypto";
import { pathProblem } from "./documents";
import type { Env } from "./env";
import { isFolder } from "./granolaIds";
import {
  SIGN_IN_MS,
  askingPage,
  backIn,
  begin,
  donePage,
  downPage,
  finish,
  giveUp,
  noPage,
  overPage,
  refusedPage,
  stateKey,
  type Begun,
} from "./granolaSignIn";
import { json, readJsonObject } from "./http";
import { HOOK_RE, MAX_PATH_DEPTH, MEMBER_ID_RE, SPACE_ID_RE } from "./layout";
import { oneLineOf } from "./outsideText";
import { can, refusal } from "./roles";
import { withDb } from "./schema";
import { sealer } from "./seal";
import { serviceBy, type Keyed, type Service } from "./services";
import { OPEN_CTE } from "./spaces";
import type { Connection, IntegrationItem, IntegrationWebhook, IntegrationsAnswer, OthersConnection } from "./wire";
import { dbOf } from "./workspace";
import { CHECK_EVERY, GRANOLA, ONLY_MOST, type IntegrationId } from "../../src/integrations";

/** How many the page lists: those that took place last, whichever way round
 *  they came in. */
const RECENT = 10;
/** The largest call read: one says a few words. */
const MAX_CALL_BYTES = 64 * 1024;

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
    const service = serviceBy(row?.service);
    if (!row || row.how !== "key" || !service?.keyed) return nobodys();
    const body = await callIn(request);
    if (!body) return json({ error: "that is too large for a call" }, 413);
    const seal = await sealer(env);
    const secret = await seal.open(row.secret, sealedFor(row.member_id, service, "secret"));
    const signed = secret !== null && (await service.keyed.signed(secret, body, request.headers));
    await db.prepare(`UPDATE connections SET ${signed ? "heard_at" : "unsigned_at"} = ?2 WHERE hook = ?1`).bind(hook, Date.now()).run();
    if (!signed) return json({ error: "that is not signed with this connection's signing secret" }, 401);
    const ready = service.keyed.ready(body);
    if (!ready || row.space_id === null) return heard(200);

    const run: Run = { env, ctx, seal };
    const went = await bringIn(run, service, row.member_id, ready);
    if (went === "again") return callAgain();
    if (went === "done" || went === "waiting") {
      // The service answered and this call wrote nothing, so one that has
      // waited longer may go in on it.
      await later(ctx, takeUp(run, service, row.member_id, ready.item));
    }
    return heard(went === "in" || went === "done" ? 200 : 202);
  } catch {
    return callAgain();
  }
}

/* ---------- Its person's requests ---------- */

/** A connection as its person is shown it: with where its notes go now, and
 *  a folder they can't open any more said before the next one is due. */
async function shown(env: Env, db: D1Database, service: Service, row: Row): Promise<Connection> {
  const [place, [recent, due]] = await Promise.all([
    placeOfRow(env, db, service, row),
    db.batch<Record<string, unknown>>([
      db
        .prepare(
          `SELECT state, why, title, IFNULL(at, told_at) AS at, space_id, file_id FROM connection_items
            WHERE member_id = ?1 AND service = ?2 ORDER BY IFNULL(at, told_at) DESC, item LIMIT ${RECENT}`,
        )
        .bind(row.member_id, service.id),
      db.prepare(`SELECT COUNT(*) AS n FROM connection_items i WHERE ${DUE} AND i.member_id = ?2 AND i.service = ?3`).bind(Date.now(), row.member_id, service.id),
    ]),
  ]);
  const lost = row.space_id !== null && place === null;
  const trouble = lost ? "folder" : row.trouble === "folder" ? null : row.trouble;
  return {
    service: service.id,
    how: row.how,
    account: { name: row.account_name, email: row.account_email },
    madeAt: row.made_at,
    folder: place ? { space: place.where.space, dir: place.dir } : row.space_id === null ? null : { space: row.space_id, dir: row.dir },
    private: row.private === 1,
    heardAt: row.heard_at,
    unsigned: (row.unsigned_at ?? 0) > (row.heard_at ?? 0),
    ...(row.how === "signin" ? { checks: { every: row.every, last: row.checked_at, next: row.check_at } } : {}),
    only: onlyIn(row),
    typed: row.typed === 1,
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

const notConnected = (service: Service): Response => json({ error: `${service.name} is not connected` }, 404);

/** `connection` in the answer: the row as it is now. */
async function answered(env: Env, db: D1Database, service: Service, member: string): Promise<Response> {
  const row = await rowOf(db, member, service);
  return row ? json({ connection: await shown(env, db, service, row) }) : notConnected(service);
}

/** What an account that has just answered puts right. */
const ANSWERED = "trouble IN ('key', 'signin', 'down')";

/** The notification that notes stopped arriving, gone once nothing is wrong. */
const toldOnlyIfWrong = (db: D1Database, member: string, service: Service): D1PreparedStatement =>
  db
    .prepare(
      `DELETE FROM notifications WHERE member_id = ?1 AND kind = 'integration' AND actor = ?3
         AND EXISTS (SELECT 1 FROM connections c WHERE c.member_id = ?1 AND c.service = ?2 AND c.trouble IS NULL)`,
    )
    .bind(member, service.id, service.author);

/** After the answer, where there is something to do it after it. */
async function later(ctx: ExecutionContext | undefined, work: Promise<unknown>): Promise<void> {
  const done = work.catch(() => undefined);
  if (ctx) ctx.waitUntil(done);
  else await done;
}

/**
 * The first step, how a key is replaced, and how a connection signed in to
 * goes over to one. Where its person made the webhook, the address and the
 * secret stay as they are: the service has them. Where the key makes it,
 * each key makes its own, at an address of its own: so what is ready while
 * one takes over from the other is told to one of the two that is good. The
 * other is deleted then. And what was ready before that and nobody was told
 * of, since the last check or while a key was refused, is listed once.
 */
async function putKey(run: Run, url: URL, service: Service, keyed: Keyed, member: string, body: Record<string, unknown>): Promise<Response> {
  const { env, ctx, seal } = run;
  const key = typeof body.key === "string" ? body.key.trim() : "";
  const fresh = randomHex(HOOK_BYTES);
  const opened = await keyed.open(key, `${url.origin}/api/hooks/${fresh}`);
  const down = json({ error: `${service.name} isn't answering. Try again in a moment.` }, 503);
  if (opened === "down") return down;
  if ("no" in opened) return json({ error: opened.no }, 400);

  const { account, webhook } = opened;
  const place = sealedFor(member, service, "secret");
  const db = await dbOf(env);
  let old: Row | undefined;
  try {
    const was = webhook ? null : await rowOf(db, member, service);
    const kept = was !== null && was.how === "key" && (await seal.open(was.secret, place)) !== null;
    const secret = kept ? was.secret : await seal.seal(webhook?.secret ?? randomHex(SECRET_BYTES), place);
    const [before] = await db.batch<Row>([
      db.prepare("SELECT * FROM connections WHERE member_id = ?1 AND service = ?2").bind(member, service.id),
      db
        .prepare(
          `INSERT INTO connections (member_id, service, how, hook, hook_id, secret, key, account_name, account_email, made_at)
             VALUES (?1, ?2, 'key', ?3, ?4, ?5, ?6, ?7, ?8, ?9)
           ON CONFLICT (member_id, service) DO UPDATE SET
             how = 'key', hook = excluded.hook, hook_id = excluded.hook_id,
             key = excluded.key, account_name = excluded.account_name, account_email = excluded.account_email,
             heard_at = CASE WHEN secret = excluded.secret THEN heard_at END,
             unsigned_at = CASE WHEN secret = excluded.secret THEN unsigned_at END,
             secret = excluded.secret, check_at = NULL, checked_at = IFNULL(checked_at, trouble_at),
             trouble_at = CASE WHEN NOT ${ANSWERED} THEN trouble_at END, trouble = CASE WHEN NOT ${ANSWERED} THEN trouble END`,
        )
        .bind(
          member,
          service.id,
          was?.hook ?? fresh,
          webhook?.id ?? "",
          secret,
          await seal.seal(key, sealedFor(member, service, "key")),
          account.name,
          account.email,
          Date.now(),
        ),
      toldOnlyIfWrong(db, member, service),
    ]);
    old = before.results[0];
  } catch (e) {
    if (webhook) await later(ctx, Promise.resolve(keyed.close?.(key, webhook.id)));
    throw e;
  }
  if (old) {
    await later(ctx, letGoOf(seal, service, old, key));
    const now = Date.now();
    const missed = (await keyed.madeSince?.(key, account.email, sinceOf(old, now))) ?? [];
    if (missed === "down") return down;
    await db.batch([
      listedRows(db, member, service, missed, now),
      db.prepare("UPDATE connections SET checked_at = NULL WHERE member_id = ?1 AND service = ?2 AND how = 'key'").bind(member, service.id),
    ]);
  }
  return answered(env, db, service, member);
}

/** The folders `only` names, or null when it is no such list. */
function onlyOf(only: unknown): { id: string; name: string }[] | null {
  if (!Array.isArray(only) || only.length > ONLY_MOST) return null;
  const folders = only.map((raw) => {
    const { id, name } = (raw ?? {}) as Record<string, unknown>;
    return typeof id === "string" && isFolder(id) && typeof name === "string" ? { id, name: oneLineOf(name).slice(0, 200) } : null;
  });
  return folders.every((one) => one !== null) ? folders : null;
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
async function patch(env: Env, service: Service, member: string, body: Record<string, unknown>): Promise<Response> {
  const db = await dbOf(env);
  const { folder, private: isPrivate, zone, every, only, typed } = body;
  if (isPrivate !== undefined && typeof isPrivate !== "boolean") return json({ error: "private must be true or false" }, 400);
  if (zone !== undefined && (typeof zone !== "string" || !isZone(zone))) return json({ error: "zone is a time zone's name, like Asia/Kolkata" }, 400);
  if (every !== undefined && !CHECK_EVERY.includes(every as number)) return json({ error: `every is one of ${CHECK_EVERY.join(", ")} minutes` }, 400);
  if (typed !== undefined && typeof typed !== "boolean") return json({ error: "typed must be true or false" }, 400);
  const limited = only === undefined ? undefined : onlyOf(only);
  if (limited === null) return json({ error: `only is a list of folders, {id, name}, ${ONLY_MOST} at most` }, 400);
  const sets: D1PreparedStatement[] = [];
  const set = (sql: string, ...values: unknown[]): void =>
    void sets.push(db.prepare(`UPDATE connections SET ${sql} WHERE member_id = ?1 AND service = ?2`).bind(member, service.id, ...values));
  if (folder !== undefined) {
    const { space, dir } = folder !== null && typeof folder === "object" ? (folder as Record<string, unknown>) : {};
    if (typeof space !== "string" || (space !== "" && !SPACE_ID_RE.test(space)) || typeof dir !== "string") {
      return json({ error: "folder is {space, dir}: a section's id, and a folder of it" }, 400);
    }
    const problem = dir === "" ? null : pathProblem(dir);
    if (problem) return json({ error: problem }, 400);
    if (dir.split("/").length >= MAX_PATH_DEPTH) return json({ error: "That folder is too deep to put a note in. Choose one further up." }, 400);
    const now = Date.now();
    const place = await placeOf(env, db, member, service, { space, dir, since: now });
    if (!place) return json({ error: "You can't open that folder any more. Choose another one." }, 409);
    sets.push(
      db
        .prepare(
          `UPDATE connections SET space_id = ?3, dir = ?4, chosen_at = ?5, check_at = CASE WHEN how = 'signin' THEN ?5 END,
             trouble_at = CASE WHEN ${TURNED_AWAY} THEN trouble_at END, trouble = CASE WHEN ${TURNED_AWAY} THEN trouble END
            WHERE member_id = ?1 AND service = ?2`,
        )
        .bind(member, service.id, place.where.space, place.dir, now),
      toldOnlyIfWrong(db, member, service),
    );
  }
  if (isPrivate !== undefined) set("private = ?3", isPrivate ? 1 : 0);
  if (zone !== undefined) set("zone = ?3", zone);
  if (typed !== undefined) set("typed = ?3", typed ? 1 : 0);
  // As long after the last check as the new time says, or now.
  if (every !== undefined) set("every = ?3, check_at = CASE WHEN check_at IS NOT NULL THEN max(?4, IFNULL(checked_at, 0) + ?3 * 60000) END", every, Date.now());
  // What the folders hold from before counts too, so it is looked at now.
  if (limited !== undefined) set("folders = ?3, check_at = CASE WHEN check_at IS NOT NULL THEN ?4 END", JSON.stringify(limited), Date.now());
  if (sets.length > 0) await db.batch(sets);
  return answered(env, db, service, member);
}

/** What the service is to be given, for its person to copy. */
async function webhook(env: Env, url: URL, service: Service, member: string): Promise<Response> {
  const row = await rowOf(await dbOf(env), member, service);
  if (!row || row.how !== "key") return notConnected(service);
  if (row.hook_id !== "") return json({ error: `${service.name} has this already: the key told it.` }, 404);
  const secret = await (await sealer(env)).open(row.secret, sealedFor(member, service, "secret"));
  if (secret === null) return json({ error: "The signing secret can't be read any more. Update the key, and there is a new one." }, 409);
  const answer: IntegrationWebhook = { url: `${url.origin}/api/hooks/${row.hook}`, secret };
  return json(answer);
}

/** A connection gone, its key with it, and what is known of what it brought
 *  in. The notes stay. The address the service still calls is nobody's from
 *  here. */
async function disconnect(run: Run, service: Service, member: string): Promise<Response> {
  const db = await dbOf(run.env);
  const was = await rowOf(db, member, service);
  if (!was) return notConnected(service);
  await db.batch([
    db.prepare("DELETE FROM connections WHERE member_id = ?1 AND service = ?2").bind(member, service.id),
    db.prepare("DELETE FROM connection_items WHERE member_id = ?1 AND service = ?2").bind(member, service.id),
    untold(db, member, service),
  ]);
  await later(run.ctx, letGoOf(run.seal, service, was));
  return new Response(null, { status: 204 });
}

/** What a person has connected: read before they are removed, since their
 *  connections go with them, and let go of at the services after. */
export const connectionsOf = async (env: Env, member: string): Promise<Row[]> =>
  (await withDb(env, (db) => db.prepare("SELECT * FROM connections WHERE member_id = ?1").bind(member).all<Row>()))?.results ?? [];

export async function letGoOfThese(env: Env, ctx: ExecutionContext | undefined, rows: readonly Row[]): Promise<void> {
  if (rows.length === 0) return;
  await later(
    ctx,
    sealer(env).then((seal) =>
      Promise.all(
        rows.map((row) => {
          const service = serviceBy(row.service);
          return service && letGoOf(seal, service, row);
        }),
      ),
    ),
  );
}

/** The caller's own connections, and for an owner everybody else's: whose,
 *  and the folder when the owner can open it. */
async function list(env: Env, auth: Auth): Promise<Response> {
  const db = await dbOf(env);
  const { results: rows } = await db.prepare("SELECT * FROM connections WHERE member_id = ?1 ORDER BY made_at, service").bind(auth.memberId).all<Row>();
  const connections = await Promise.all(
    rows.flatMap((row) => {
      const service = serviceBy(row.service);
      return service ? [shown(env, db, service, row)] : [];
    }),
  );
  const answer: IntegrationsAnswer = { connections, others: [] };
  if (can(auth.role, "integrations.manage")) {
    const { results } = await db
      .prepare(
        `WITH RECURSIVE ${OPEN_CTE}
         SELECT c.member_id, c.service, c.made_at, c.space_id, c.dir, (c.space_id = '' OR c.space_id IN (SELECT id FROM open)) AS opens
           FROM connections c WHERE c.member_id <> ?1 ORDER BY c.made_at, c.member_id, c.service`,
      )
      .bind(auth.memberId)
      .all<{ member_id: string; service: string; made_at: number; space_id: string | null; dir: string; opens: number }>();
    answer.others = results.map(
      (r): OthersConnection => ({
        service: r.service as IntegrationId,
        member: r.member_id,
        madeAt: r.made_at,
        folder: r.space_id === null || !r.opens ? null : { space: r.space_id, dir: r.dir },
        ...(r.space_id !== null && !r.opens ? { hidden: true as const } : {}),
      }),
    );
  }
  return json(answer);
}

/* ---------- Signing in to a service ---------- */

/** What a sign-in on its way is sealed for. */
const begunBy = (key: string): string => `sign-in ${key}`;

/** The first step for a service signed in to: the page there, for the app to
 *  open in a browser. */
async function signIn(env: Env, url: URL, service: Service, member: string): Promise<Response> {
  const started = await begin(url.origin);
  if (!started) return json({ error: `${service.name} isn't answering. Try again in a moment.` }, 503);
  const db = await dbOf(env);
  const key = await stateKey(started.state);
  const sealed = await (await sealer(env)).seal(JSON.stringify(started.begun), begunBy(key));
  await db.batch([
    db.prepare("DELETE FROM connection_sign_ins WHERE (member_id = ?1 AND service = ?2) OR made_at < ?3").bind(member, service.id, Date.now() - SIGN_IN_MS),
    db.prepare("INSERT INTO connection_sign_ins (state, member_id, service, begun, made_at) VALUES (?1, ?2, ?3, ?4, ?5)").bind(key, member, service.id, sealed, Date.now()),
  ]);
  return json({ url: started.url });
}

/** The person whose sign-in `key` is, while it is good and they are here. */
const WHOSE_SQL = `SELECT s.member_id, s.begun, m.name, m.email FROM connection_sign_ins s JOIN members m ON m.id = s.member_id AND m.disabled = 0
  WHERE s.state = ?1 AND s.made_at > ?2`;

/** Where the browser comes back to from the service's page: asked whose it
 *  is (GET), and on yes, the connection is made (POST). */
export async function handleSignedIn(request: Request, env: Env, url: URL, ctx: ExecutionContext | undefined): Promise<Response> {
  const service = serviceBy(GRANOLA.id)!;
  if (request.method !== "GET" && request.method !== "POST") return json({ error: "method not allowed" }, 405);
  const yes = request.method === "POST";
  // The page's own button, and nobody else's: a browser says where a form is from.
  if (yes && (request.headers.get("origin") ?? "null") !== url.origin) return overPage();
  const back = backIn(yes ? await request.formData().catch(() => new FormData()) : url.searchParams);
  if (!back) return overPage();
  try {
    const db = await dbOf(env);
    const key = await stateKey(back.state);
    const whose = await db.prepare(WHOSE_SQL).bind(key, Date.now() - SIGN_IN_MS).first<{ member_id: string; begun: string; name: string; email: string }>();
    if (!whose) return overPage();
    if (!yes && back.code !== "") return askingPage(back, whose, url.host);
    // Good once, whatever comes of it.
    const used = await db.prepare("DELETE FROM connection_sign_ins WHERE state = ?1").bind(key).run();
    if (used.meta.changes === 0) return overPage();
    if (back.code === "") return noPage();

    const seal = await sealer(env);
    const begun = await seal.open(whose.begun, begunBy(key));
    const tokens = begun === null ? "key" : await finish(url.origin, JSON.parse(begun) as Begun, back.code);
    if (tokens === "down") return downPage();
    if (tokens === "key") return overPage();
    const reach = await service.signedIn!.reach(tokens.access);
    const account = typeof reach === "string" ? reach : await reach.account();
    if (typeof account === "string") {
      await later(ctx, giveUp(tokens));
      return account === "down" ? downPage() : refusedPage();
    }
    const member = whose.member_id;
    const now = Date.now();
    const [before] = await db.batch<Row>([
      db.prepare("SELECT * FROM connections WHERE member_id = ?1 AND service = ?2").bind(member, service.id),
      db
        .prepare(
          `INSERT INTO connections (member_id, service, how, hook, secret, key, account_name, account_email, made_at)
             VALUES (?1, ?2, 'signin', ?3, '', ?4, ?5, ?6, ?7)
           ON CONFLICT (member_id, service) DO UPDATE SET
             how = 'signin', secret = '', hook_id = '', key = excluded.key, account_name = excluded.account_name, account_email = excluded.account_email,
             check_at = CASE WHEN space_id IS NOT NULL THEN ?7 END, checked_at = IFNULL(checked_at, trouble_at),
             trouble_at = CASE WHEN NOT ${ANSWERED} THEN trouble_at END, trouble = CASE WHEN NOT ${ANSWERED} THEN trouble END`,
        )
        .bind(member, service.id, randomHex(HOOK_BYTES), await seal.seal(JSON.stringify(tokens), sealedFor(member, service, "key")), account.name, account.email, now),
      toldOnlyIfWrong(db, member, service),
    ]);
    // A key it had until now, with the webhook that made.
    const [old] = before.results;
    if (old?.how === "key") await later(ctx, letGoOf(seal, service, old));
    return donePage();
  } catch {
    return downPage();
  }
}

/** The folders its person has at the service. */
async function folders(run: Run, service: Service, member: string): Promise<Response> {
  const row = await rowOf(await dbOf(run.env), member, service);
  if (!row) return notConnected(service);
  const byKey = row.how === "key";
  const key = byKey ? await run.seal.open(row.key, sealedFor(member, service, "key")) : null;
  const there = !byKey ? await foldersThere(run, service, member) : key && service.keyed?.folders ? await service.keyed.folders(key) : "key";
  if (typeof there !== "string") return json({ folders: there });
  if (there === "gone") return notConnected(service);
  if (there === "key") {
    return json({ error: byKey ? `${service.name} no longer accepts your API key. Update it, and then choose.` : `${service.name} signed you out. Sign in again, and then choose.` }, 409);
  }
  if (there === "busy") return json({ error: `${service.name} is being checked right now. Try again in a moment.` }, 503, { "retry-after": "5" });
  return json({ error: `${service.name} isn't answering. Try again in a moment.` }, 503);
}

/* ---------- The routes ---------- */

/** `/api/integrations/…`, a person's (roles.ts: `integrations.own`). */
export async function handleIntegrations(request: Request, env: Env, url: URL, ctx: ExecutionContext | undefined, parts: string[], auth: Auth): Promise<Response> {
  const method = request.method;
  const notThat = (): Response => json({ error: "method not allowed" }, 405);
  const nothing = (): Response => json({ error: "there is no such integration" }, 404);
  const [, , named, what] = parts;
  if (parts.length === 2) return method === "GET" ? list(env, auth) : notThat();
  const service = serviceBy(named);
  if (!service || parts.length > 4) return nothing();
  const member = auth.memberId;

  const read = async (then: (body: Record<string, unknown>) => Promise<Response>): Promise<Response> => {
    const body = await readJsonObject(request);
    return body ? then(body) : json({ error: "invalid json body" }, 400);
  };
  const running = async (): Promise<Run> => ({ env, ctx, seal: await sealer(env) });
  if (what === undefined) {
    if (method === "PATCH") return read((body) => patch(env, service, member, body));
    return method === "DELETE" ? disconnect(await running(), service, member) : notThat();
  }
  const { keyed, signedIn } = service;
  if (what === "key" && keyed) return method === "PUT" ? read(async (body) => putKey(await running(), url, service, keyed, member, body)) : notThat();
  if (what === "webhook" && keyed) return method === "GET" ? webhook(env, url, service, member) : notThat();
  if (what === "sign-in" && signedIn) return method === "POST" ? signIn(env, url, service, member) : notThat();
  if (what === "folders" && (signedIn || keyed?.folders)) return method === "POST" ? folders(await running(), service, member) : notThat();
  if (what === "catch-up") {
    if (method !== "POST") return notThat();
    const run = await running();
    if ((await rowOf(await dbOf(env), member, service))?.how === "signin") await checkNow(run, service, member);
    else await takeUp(run, service, member);
    return answered(env, await dbOf(env), service, member);
  }
  if (!MEMBER_ID_RE.test(what)) return nothing();
  if (method !== "DELETE") return notThat();
  if (what !== member && !can(auth.role, "integrations.manage")) return json({ error: refusal("integrations.manage") }, 403);
  return disconnect(await running(), service, what);
}
