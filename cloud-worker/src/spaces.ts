// Spaces: one person's My files, a private library, or something shared from
// either.
//
// A space is a small workspace of its own beside Library. Its blobs and its
// version history live under `spaces/<id>/` in the bucket, its file list in
// the database by its id, and
// the routes that serve it are Library's own handlers, handed an `Env` whose
// bucket is that prefix (`spaceEnv`).
//
// Spaces are a tree, and it has two kinds of root. One is each person's My
// files: the space `p-<their member id's hex>`, made the first time one of
// their devices asks for it (`ensurePrivate`), with one person on it and
// never another. The other is a private library (`team`): a section a few
// people have as everyone has Library, made by any of them (`createTeam`),
// with its people on it and never nobody. Every other space is a share — a
// folder, or one document — and sits in the section its item is in: a My
// files, a private library, or another share (`spaces.parent`). Library
// holds none.
//
// So there is one question, asked once, before anything under a space
// (`openSpace`): is this person on it, or on anything above it? Whoever can
// open a folder can open what sits in it; `space_members` holds only the
// people a share itself is shared with, and a private library's own.
// Changing who can open something is a change to these rows and to nothing
// else: no file moves.
//
// To anybody who cannot open it — an owner of the workspace included — a
// space does not exist: every route answers what it answers for an id nobody
// ever minted. Somebody a share is shared with, who cannot open the section
// it sits in, is told nothing of where it sits (`parent` is null to them).
//
// A deleted share stays thirty days (`deleted_at`, and sweep.ts): it and
// every share beneath it are marked, nobody opens them, and whoever can open
// the section it sat in can restore it whole. A private library is deleted
// and restored the same way, by its own people.
//
// A private library is nobody's in particular, so it cannot be left with
// nobody: its last person does not leave it (`removeFromSpace`). The one way
// it loses everyone is that its last person is removed from the workspace
// (`emptiedBy`). It is then marked deleted like any other, the superadmin is
// told (`unowned`, notifications.ts), and for those thirty days they can
// take it over (`adoptTeam`) — the one thing anybody outside a private
// library is ever told of it.
//
// A private library may also have workspace agents on it (agents.ts): a row
// under the agent's own `a-` id, so it opens the library, and what sits in
// it, exactly as a person on it does. Its people put one on and take it off;
// nothing shared is ever shared with one. An agent is never somebody: every
// rule above that asks whether a library still has anybody counts people
// (`m-` ids) alone, so a library left with only an agent has nobody. `Space`
// lists the two apart (`members`, `agents`).

import type { Auth } from "./auth";
import { driveRowsGo, eraseDrive } from "./driveSweep";
import type { Env } from "./env";
import { makeSection, readHead } from "./files";
import { AGENT_ID_RE, MEMBER_ID_RE, MY_FILES_FOLDER, spacePrefix } from "./layout";
import { ERASE_QUERIES } from "./limits";
import { Budget, UNCOUNTED, idsOf, leaving, metered, withDb, type Queries } from "./schema";
import type { AnySpace, Space, SpaceKind, Unowned } from "./wire";
import { isDocumentPart, partSuffixOf } from "../../src/metaFile";

/* ---------- A space's part of the bucket ---------- */

/**
 * The bucket as one space sees it: every key under `prefix`, and a listing
 * that answers keys relative to it. Only the five calls the worker makes.
 */
function scoped(bucket: R2Bucket, prefix: string): R2Bucket {
  const part = {
    head: (key: string) => bucket.head(prefix + key),
    get: (key: string, options?: R2GetOptions) => bucket.get(prefix + key, options),
    put: (key: string, value: Parameters<R2Bucket["put"]>[1], options?: R2PutOptions) =>
      bucket.put(prefix + key, value, options),
    delete: (keys: string | string[]) =>
      bucket.delete(typeof keys === "string" ? prefix + keys : keys.map((key) => prefix + key)),
    list: async ({ startAfter, ...options }: R2ListOptions = {}) => {
      const page = await bucket.list({
        ...options,
        prefix: prefix + (options.prefix ?? ""),
        ...(startAfter === undefined ? {} : { startAfter: prefix + startAfter }),
      });
      // Field by field: a listed object is not a plain one to spread.
      const objects = page.objects.map((o) => ({
        key: o.key.slice(prefix.length),
        version: o.version,
        size: o.size,
        etag: o.etag,
        httpEtag: o.httpEtag,
        uploaded: o.uploaded,
        httpMetadata: o.httpMetadata,
        customMetadata: o.customMetadata,
      }));
      return { ...page, objects };
    },
  };
  return part as unknown as R2Bucket;
}

/** What `spaceEnv` is told of a space: which kind it is, and whether the
 *  caller can open the section it sits in. */
type Opened = Pick<Space, "id" | "kind" | "parent"> | Pick<Space<"drive">, "id" | "kind" | "parent">;

/** The `Env` a space's routes run with: `DATA` is that space alone. Never a
 *  Drive share's: it has no file list, and nothing lists it as a place for
 *  documents (`SPACES_SQL`). */
export function spaceEnv(env: Env, space: Opened): Env {
  if (space.kind === "drive") throw new Error("a Drive share has no file list");
  const whole = env.SPACE?.whole ?? env.DATA;
  const placed = space.kind === "private" || space.kind === "team" || space.parent !== null;
  return { ...env, DATA: scoped(whole, spacePrefix(space.id)), SPACE: { id: space.id, whole, kind: space.kind, placed } };
}

/** A space's `Env` for work that asks nothing of who is asking: the sweep,
 *  a public page, an owner taking a page down. */
export const spaceStore = (env: Env, id: string): Env => spaceEnv(env, { id, kind: "folder", parent: "" });

/** The `Env` of the shared workspace, from whichever one is in hand. */
export function sharedEnv(env: Env): Env {
  if (!env.SPACE) return env;
  const { SPACE, ...rest } = env;
  return { ...rest, DATA: SPACE.whole };
}

/** The space `env` is scoped to; "" is the shared workspace. */
export const spaceOf = (env: Env): string => env.SPACE?.id ?? "";

/** Which kind of section `env` is scoped to. */
export const kindOf = (env: Env): SpaceKind | "library" => env.SPACE?.kind ?? "library";

/** A section of the workspace as somewhere to work: its part of the bucket,
 *  and the folder its paths are under as the caller names them — "" when the
 *  caller names them as the section stores them. */
export type Where = {
  /** "" the shared workspace; a space's id otherwise. */
  space: string;
  mount: string;
  /** For a shared document whose name is taken where its person sees it:
   *  the name it is stored under, and the one it is shown by (mount.ts). */
  named?: { stored: string; shown: string };
  env: Env;
};

/** How many sections beside the shared workspace one request opens: each is
 *  a read or two of the bucket, and a request has a budget of those. A route
 *  that would need more says which it left out. */
export const MAX_SECTIONS_READ = 8;

/* ---------- Reading ---------- */

export type SpaceRow = {
  id: string;
  kind: string;
  name: string;
  created_by: string;
  created_at: number;
  seq: number;
  deleted_at: number | null;
  /** Null when the caller cannot open it. */
  parent: string | null;
  members: string | null;
  above: string | null;
  /** The space at the top of its chain: a My files, or a private library. */
  root: string | null;
};

/** How deep a chain of shares is followed. */
const MAX_DEPTH = 32;

/** The spaces the caller (?1) can open — the ones they are on, and every
 *  live share beneath those — as the rows of a recursive `open(id)`. For any
 *  statement that asks what somebody may be told (presence.ts). */
export const OPEN_CTE = `open(id) AS (
    SELECT s.id FROM space_members m JOIN spaces s ON s.id = m.space_id
     WHERE m.member_id = ?1 AND s.deleted_at IS NULL
    UNION
    SELECT c.id FROM open o JOIN spaces c ON c.parent = o.id WHERE c.deleted_at IS NULL)`;

const COLUMNS = "s.id, s.kind, s.name, s.created_by, s.created_at, IFNULL((SELECT seq FROM sections WHERE space_id = s.id), 0) AS seq, s.deleted_at";
const MEMBERS = "(SELECT group_concat(x.member_id) FROM space_members x WHERE x.space_id = s.id) AS members";

/** Every space the caller (their member id, bound as ?1) can open, each with
 *  everyone who can, and the deleted ones they can restore: the shares that
 *  sat in a section they can open, and the private libraries they are on.
 *  One statement, so the poll can carry it in the batch it already sends
 *  (presence.ts).
 *
 *  Never a Drive share (`kind = 'drive'`, driveShares.ts): this is every
 *  list of places for documents — the poll, the document tree, sync — and
 *  an app that knows no Drive would show one as an empty shared folder. A
 *  statement that lists spaces without naming a kind says so too. */
export const SPACES_SQL = `WITH RECURSIVE ${OPEN_CTE},
  listed(id) AS (
    SELECT id FROM open
    UNION ALL
    SELECT d.id FROM open o JOIN spaces d ON d.parent = o.id WHERE d.deleted_at IS NOT NULL
    UNION ALL
    SELECT t.id FROM space_members m JOIN spaces t ON t.id = m.space_id
     WHERE m.member_id = ?1 AND t.kind = 'team' AND t.deleted_at IS NOT NULL),
  up(id, anc) AS (
    SELECT s.id, s.parent FROM listed l JOIN spaces s ON s.id = l.id WHERE s.parent IS NOT NULL
    UNION
    SELECT u.id, a.parent FROM up u JOIN spaces a ON a.id = u.anc WHERE a.parent IS NOT NULL)
SELECT ${COLUMNS},
       CASE WHEN s.parent IN (SELECT id FROM open) THEN s.parent END AS parent,
       ${MEMBERS},
       (SELECT group_concat(DISTINCT x.member_id) FROM up u JOIN space_members x ON x.space_id = u.anc WHERE u.id = s.id) AS above,
       COALESCE((SELECT u.anc FROM up u JOIN spaces a ON a.id = u.anc WHERE u.id = s.id AND a.parent IS NULL), s.id) AS root
  FROM listed l JOIN spaces s ON s.id = l.id
 WHERE s.kind <> 'drive'
 ORDER BY s.created_at, s.id`;

/** One space (?2) as the caller (?1) sees it, when they are on it or on
 *  anything above it. `via` is the nearest step up at which they are: 0 on
 *  the space itself. */
const ONE_SQL = `WITH RECURSIVE chain(id, parent, n) AS (
    SELECT id, parent, 0 FROM spaces WHERE id = ?2
    UNION ALL
    SELECT s.id, s.parent, c.n + 1 FROM chain c JOIN spaces s ON s.id = c.parent WHERE c.n < ${MAX_DEPTH}),
  mine(n) AS (SELECT c.n FROM chain c JOIN space_members x ON x.space_id = c.id WHERE x.member_id = ?1)
SELECT ${COLUMNS},
       CASE WHEN EXISTS (SELECT 1 FROM mine WHERE n > 0) THEN s.parent END AS parent,
       ${MEMBERS},
       (SELECT group_concat(DISTINCT x.member_id) FROM chain c JOIN space_members x ON x.space_id = c.id WHERE c.n > 0) AS above,
       (SELECT c.id FROM chain c WHERE c.parent IS NULL) AS root
  FROM spaces s
 WHERE s.id = ?2 AND EXISTS (SELECT 1 FROM mine)`;

const ids = (list: string | null): string[] => (list ?? "").split(",").filter(Boolean).sort();

/** A row of `space_members` that is a person's, as a condition on its
 *  `member_id` column: the rest are workspace agents'. */
const A_PERSON = (column: string): string => `${column} LIKE 'm-%'`;

export const toSpace = (r: SpaceRow): AnySpace => {
  const on = ids(r.members);
  const members = on.filter((id) => MEMBER_ID_RE.test(id));
  const told = {
    id: r.id,
    name: r.name,
    by: r.created_by,
    createdAt: Number(r.created_at),
    seq: Number(r.seq),
    parent: r.parent ?? null,
    owner: r.root?.startsWith("p-") ? `m-${r.root.slice(2)}` : "",
    members,
    agents: on.filter((id) => AGENT_ID_RE.test(id)),
    above: ids(r.above).filter((id) => MEMBER_ID_RE.test(id) && !members.includes(id)),
    ...(r.deleted_at == null ? {} : { deletedAt: Number(r.deleted_at) }),
  };
  if (r.kind === "drive") return { ...told, kind: "drive" };
  return { ...told, kind: r.kind === "private" || r.kind === "team" || r.kind === "document" ? r.kind : "folder" };
};

/** One of the documents' sections: what their lists name, never a Drive share. */
export const isDocSpace = (space: AnySpace): space is Space => space.kind !== "drive";

/** The statement behind `listSpaces`, for a batch of the caller's own. */
export const spacesStatement = (db: D1Database, auth: Auth): D1PreparedStatement =>
  db.prepare(SPACES_SQL).bind(auth.memberId);

/** The spaces the caller can open — their My files once it exists, their
 *  private libraries, and the shares — and the deleted ones they can restore.
 *  Null when the database cannot say. */
export async function listSpaces(env: Env, auth: Auth): Promise<Space[] | null> {
  return withDb(env, async (db) => {
    const { results } = await spacesStatement(db, auth).all<SpaceRow>();
    return results.map(toSpace).filter(isDocSpace);
  });
}

/** The live ones of `listSpaces`: what there is to read and to search. */
export async function listOpenSpaces(env: Env, auth: Auth): Promise<Space[] | null> {
  const all = await listSpaces(env, auth);
  return all === null ? null : all.filter((s) => s.deletedAt === undefined);
}

/** Whom a section is opened as: a credential's person, or the one a row of
 *  the worker's own is for (a connection's, integrations.ts). */
type Asker = Pick<Auth, "memberId">;

export async function readSpace(db: D1Database, auth: Asker, id: string): Promise<AnySpace | null> {
  const row = await spaceStatement(db, auth, id).first<SpaceRow>();
  return row ? toSpace(row) : null;
}

/** The statement behind `readSpace`: the gate's, for a read that goes to
 *  the database in the same trip (`opensList`). */
export const spaceStatement = (db: D1Database, auth: Asker, id: string): D1PreparedStatement =>
  db.prepare(ONE_SQL).bind(auth.memberId, id);

/** What the gate makes of the space as the caller sees it. */
const gated = (space: AnySpace | null): AnySpace | "none" => (space && space.deletedAt === undefined ? space : "none");

/**
 * The gate. The space, when the caller can open it; "none" when they cannot —
 * which is also the answer for a space that does not exist and for a deleted
 * one, so the three cannot be told apart; null when the database cannot say.
 */
export async function openSpace(env: Env, auth: Asker, id: string): Promise<AnySpace | "none" | null> {
  return withDb(env, async (db) => gated(await readSpace(db, auth, id)));
}

/** Whether the gate's answer (`spaceStatement`) lets the caller at the
 *  space's list of documents: one they can open, and never a Drive share,
 *  which has none. */
export const opensList = (answer: D1Result): boolean => {
  const row = answer.results[0] as SpaceRow | undefined;
  const space = gated(row ? toSpace(row) : null);
  return space !== "none" && isDocSpace(space);
};

/**
 * Whether somebody can open a section now, asked of the rows and of nobody's
 * credential: `who` is a person's id, or an agent's, which opens what its
 * person does (a workspace agent, Library and the private libraries it is
 * on). "" is Library, which everyone here opens. For what was made by
 * somebody and is honoured only while they could still reach it (a Drive
 * link, driveLinks.ts).
 */
export async function canOpen(db: D1Database, who: string, space: string): Promise<boolean> {
  let as = who;
  if (AGENT_ID_RE.test(who)) {
    const agent = await db.prepare("SELECT member_id FROM agents WHERE id = ?1").bind(who).first<{ member_id: string | null }>();
    if (!agent) return false;
    as = agent.member_id ?? who;
  }
  if (MEMBER_ID_RE.test(as)) {
    const here = await db.prepare("SELECT 1 AS here FROM members WHERE id = ?1 AND disabled = 0").bind(as).first();
    if (!here) return false;
  }
  if (space === "") return true;
  const row = await db.prepare(ONE_SQL).bind(as, space).first<SpaceRow>();
  return row !== null && row.deleted_at == null;
}

/** A deleted space, for whoever can restore it: for a share somebody who can
 *  open the section it sat in, for a private library one of its people.
 *  "none" otherwise. */
export async function openDeleted(env: Env, auth: Auth, id: string): Promise<AnySpace | "none" | null> {
  return withDb(env, async (db) => {
    const space = await readSpace(db, auth, id);
    const theirs = space !== null && (space.kind === "team" ? space.members.includes(auth.memberId) : space.parent !== null);
    return space && space.deletedAt !== undefined && theirs ? space : ("none" as const);
  });
}

/* ---------- Making ---------- */

// A space's empty list (`makeSection`, files.ts) goes in the batch that
// writes its row: a space is never named without a list to sync.

/**
 * The caller's own My files, made if this is the first time they ask. Asking
 * again changes nothing: the id is the person's, and both rows are
 * insert-or-ignore.
 */
export async function ensurePrivate(env: Env, auth: Auth): Promise<Space | null> {
  return withDb(env, async (db) => {
    const me = auth.memberId;
    const id = `p-${me.slice(2)}`;
    const have = await readSpace(db, auth, id);
    if (have && isDocSpace(have)) return have;
    const now = Date.now();
    await db.batch([
      makeSection(db, id, MY_FILES_FOLDER),
      db
        .prepare("INSERT OR IGNORE INTO spaces (id, kind, name, created_by, created_at) VALUES (?, 'private', ?, ?, ?)")
        .bind(id, MY_FILES_FOLDER, me, now),
      db
        .prepare("INSERT OR IGNORE INTO space_members (member_id, space_id, added_by, added_at) VALUES (?, ?, ?, ?)")
        .bind(me, id, me, now),
    ]);
    const made = await readSpace(db, auth, id);
    if (!made || !isDocSpace(made)) throw new Error("the space did not land");
    return made;
  });
}

/** How many ids one `IN (…)` carries: D1 binds at most 100 values a statement. */
const IN_CHUNK = 90;

/** Which of these ids are people here now (not removed). */
export async function peopleHere(db: D1Database, ids: readonly string[]): Promise<Set<string>> {
  const here = new Set<string>();
  for (let i = 0; i < ids.length; i += IN_CHUNK) {
    const chunk = ids.slice(i, i + IN_CHUNK);
    const { results } = await db
      .prepare(`SELECT id FROM members WHERE disabled = 0 AND id IN (${chunk.map(() => "?").join(", ")})`)
      .bind(...chunk)
      .all<{ id: string }>();
    for (const r of results) here.add(r.id);
  }
  return here;
}

/** Which of these ids are workspace agents. */
async function workspaceAgentsHere(db: D1Database, ids: readonly string[]): Promise<Set<string>> {
  const here = new Set<string>();
  for (let i = 0; i < ids.length; i += IN_CHUNK) {
    const chunk = ids.slice(i, i + IN_CHUNK);
    const { results } = await db
      .prepare(`SELECT id FROM agents WHERE member_id IS NULL AND id IN (${chunk.map(() => "?").join(", ")})`)
      .bind(...chunk)
      .all<{ id: string }>();
    for (const r of results) here.add(r.id);
  }
  return here;
}

/**
 * Tell people something is now shared with them: a `shared` notification
 * (notifications.ts) for each of `people` who is here and is not on the
 * share yet. It goes in the batch that puts them on it, ahead of their rows,
 * so nobody is told twice of one share and nobody is told of one they are
 * not on. `people` leaves out whoever could open it already.
 *
 * It answers the ids of the rows it wrote, which is how whoever sends them
 * on to a phone knows them (`toldIn`, and `pushAfter` in push.ts).
 */
export const tellShared = (db: D1Database, me: string, share: string, people: readonly string[], now: number): D1PreparedStatement[] =>
  people.length === 0
    ? []
    : [
        db
          .prepare(
            `INSERT INTO notifications (member_id, kind, actor, space_id, at)
             SELECT m.id, 'shared', ?2, ?3, ?4
               FROM json_each(?1) j JOIN members m ON m.id = j.value
              WHERE m.disabled = 0
                AND NOT EXISTS (SELECT 1 FROM space_members x WHERE x.member_id = m.id AND x.space_id = ?3)
             RETURNING id`,
          )
          .bind(JSON.stringify(people), me, share, now),
      ];

/** The rows `tell` (what `tellShared` gave) wrote in the batch it ran in,
 *  by their ids: `answers` are that batch's, one for each of `batch`. */
export const toldIn = (batch: readonly D1PreparedStatement[], answers: readonly D1Result[], tell: readonly D1PreparedStatement[]): string[] =>
  tell.flatMap((statement) => idsOf(answers[batch.indexOf(statement)]));

/** A share or a private library as it now is, and the rows that told the
 *  people newly on it, by their ids. */
export type Shared = { space: AnySpace; told: string[] };

/** What a share is made from. The device that makes it mints `id`. */
export type ShareAsk = {
  id: string;
  kind: "folder" | "document";
  name: string;
  /** The section its item sits in — one the caller has opened. */
  parent: Space;
  people: readonly string[];
  /** Run once everything is checked and before the rows are written: what
   *  must be true by the time anybody is told of the share. */
  first?: () => Promise<void>;
};

/**
 * Share a folder or a document: a space in the section its item sits in,
 * with whoever the caller named on it — who must already be people here.
 * The caller is not one of them: they can open the section it sits in, and
 * that is how they open it. `{ unknown }` lists the ids that are not people
 * here, and nothing was made.
 *
 * The same id from its maker again is the same share, with these people
 * added: a device that never heard the first answer asks again. "taken" when
 * the id is anybody else's, or was this person's for something else.
 *
 * Each person it is now shared with is told so, but the ones who could open
 * it already because they can open the section it sits in. `told` is those
 * rows.
 */
export async function createSpace(
  env: Env,
  auth: Auth,
  ask: ShareAsk,
  now = Date.now(),
): Promise<Shared | { unknown: string[] } | "taken" | null> {
  return withDb(env, async (db) => {
    const me = auth.memberId;
    const wanted = [...new Set(ask.people)].filter((id) => id !== me);
    const here = await peopleHere(db, wanted);
    const unknown = wanted.filter((id) => !here.has(id));
    if (unknown.length > 0) return { unknown };

    const opens = new Set([...ask.parent.members, ...ask.parent.above]);
    const tell = tellShared(db, me, ask.id, wanted.filter((id) => !opens.has(id)), now);
    const people = [
      ...tell,
      ...wanted.map((person) =>
        db
          .prepare("INSERT OR IGNORE INTO space_members (member_id, space_id, added_by, added_at) VALUES (?, ?, ?, ?)")
          .bind(person, ask.id, me, now),
      ),
    ];
    const there = await db
      .prepare("SELECT kind, parent, created_by, deleted_at FROM spaces WHERE id = ?")
      .bind(ask.id)
      .first<{ kind: string; parent: string | null; created_by: string; deleted_at: number | null }>();
    let batch = people;
    if (there) {
      const same = there.created_by === me && there.kind === ask.kind && there.parent === ask.parent.id && there.deleted_at === null;
      if (!same) return "taken" as const;
      await ask.first?.();
    } else {
      await ask.first?.();
      batch = [
        makeSection(db, ask.id, ask.name),
        db
          .prepare("INSERT INTO spaces (id, kind, name, created_by, created_at, parent) VALUES (?, ?, ?, ?, ?, ?)")
          .bind(ask.id, ask.kind, ask.name, me, now, ask.parent.id),
        ...people,
      ];
    }
    const told = batch.length > 0 ? toldIn(batch, await db.batch(batch), tell) : [];
    const made = await readSpace(db, auth, ask.id);
    if (!made) throw new Error("the space did not land");
    return { space: made, told };
  });
}

/** Whether the caller is on another live private library called `name`, in
 *  any case: two of one name would be two folders of one name side by side.
 *  Only their own are asked — what they cannot open is never told them, by a
 *  refusal either. */
async function namedAlready(db: D1Database, me: string, name: string, but: string): Promise<boolean> {
  const { results } = await db
    .prepare(
      `SELECT s.name FROM space_members m JOIN spaces s ON s.id = m.space_id
        WHERE m.member_id = ?1 AND s.kind = 'team' AND s.deleted_at IS NULL AND s.id <> ?2`,
    )
    .bind(me, but)
    .all<{ name: string }>();
  return results.some((r) => r.name.toLowerCase() === name.toLowerCase());
}

/** What a private library is made from. The device that makes it mints
 *  `id`. `people` may name workspace agents too. */
export type TeamAsk = { id: string; name: string; people: readonly string[] };

/**
 * Make a private library: a section at the top of the workspace, with the
 * caller and whoever they named on it — who must already be people here, or
 * workspace agents. `{ unknown }` lists the ids that are neither, and nothing
 * was made. "named" when the caller already has one called that.
 *
 * The same id from its maker again is the same library, with these people
 * added, while its maker is still on it. "taken" when the id is anybody
 * else's, or is something else.
 *
 * Everyone but its maker is told they were added: `told` is those rows.
 */
export async function createTeam(
  env: Env,
  auth: Auth,
  ask: TeamAsk,
  now = Date.now(),
): Promise<Shared | { unknown: string[] } | "taken" | "named" | null> {
  return withDb(env, async (db) => {
    const me = auth.memberId;
    const wanted = [...new Set(ask.people)].filter((id) => id !== me);
    const here = await peopleHere(db, wanted.filter((id) => MEMBER_ID_RE.test(id)));
    const bots = await workspaceAgentsHere(db, wanted.filter((id) => AGENT_ID_RE.test(id)));
    const unknown = wanted.filter((id) => !here.has(id) && !bots.has(id));
    if (unknown.length > 0) return { unknown };

    const on = (person: string): D1PreparedStatement =>
      db
        .prepare("INSERT OR IGNORE INTO space_members (member_id, space_id, added_by, added_at) VALUES (?, ?, ?, ?)")
        .bind(person, ask.id, me, now);
    // An agent is never told anything.
    const tell = tellShared(db, me, ask.id, [...here], now);
    const people = [...tell, ...wanted.map(on)];
    const there = await db
      .prepare(
        `SELECT s.kind, s.deleted_at,
                EXISTS (SELECT 1 FROM space_members x WHERE x.space_id = s.id AND x.member_id = ?2) AS mine
           FROM spaces s WHERE s.id = ?1 AND s.created_by = ?2`,
      )
      .bind(ask.id, me)
      .first<{ kind: string; deleted_at: number | null; mine: number }>();
    let batch = people;
    if (there) {
      if (there.kind !== "team" || there.deleted_at !== null || !there.mine) return "taken" as const;
    } else {
      if (await db.prepare("SELECT 1 AS there FROM spaces WHERE id = ?").bind(ask.id).first()) return "taken" as const;
      if (await namedAlready(db, me, ask.name, ask.id)) return "named" as const;
      batch = [
        makeSection(db, ask.id, ask.name),
        db
          .prepare("INSERT INTO spaces (id, kind, name, created_by, created_at) VALUES (?, 'team', ?, ?, ?)")
          .bind(ask.id, ask.name, me, now),
        on(me),
        ...people,
      ];
    }
    const told = batch.length > 0 ? toldIn(batch, await db.batch(batch), tell) : [];
    const made = await readSpace(db, auth, ask.id);
    if (!made) throw new Error("the space did not land");
    return { space: made, told };
  });
}

/* ---------- Changing ---------- */

/** Rename a shared folder or a private library. The space as it now is —
 *  "named" for a private library when the caller already has one called
 *  that. */
export async function renameSpace(env: Env, auth: Auth, space: AnySpace, name: string): Promise<AnySpace | "named" | null> {
  return withDb(env, async (db) => {
    if (space.kind === "team" && (await namedAlready(db, auth.memberId, name, space.id))) return "named" as const;
    await db.prepare("UPDATE spaces SET name = ? WHERE id = ?").bind(name, space.id).run();
    return (await readSpace(db, auth, space.id)) ?? { ...space, name };
  });
}

/** Whether the section `to` is the share `id` itself, or beneath it: a
 *  folder never sits inside itself. Null when the database cannot say. */
export async function isInside(env: Env, to: string, id: string): Promise<boolean | null> {
  return withDb(env, async (db) => {
    const found = await db
      .prepare(
        `WITH RECURSIVE chain(id, parent, n) AS (
           SELECT id, parent, 0 FROM spaces WHERE id = ?1
           UNION ALL
           SELECT s.id, s.parent, c.n + 1 FROM chain c JOIN spaces s ON s.id = c.parent WHERE c.n < ${MAX_DEPTH})
         SELECT 1 AS inside FROM chain WHERE id = ?2`,
      )
      .bind(to, id)
      .first();
    return found !== null;
  });
}

/**
 * Put a share in another section: its item was moved there. `to` is a
 * section the caller has opened, and not one beneath the share (`isInside`).
 * Who can open the share changes with it, and nothing else does: where in
 * that section it sits is the section's file list's to say (`mounts`).
 */
export async function moveSpace(env: Env, auth: Auth, space: AnySpace, to: AnySpace): Promise<AnySpace | null> {
  return withDb(env, async (db) => {
    await db.prepare("UPDATE spaces SET parent = ?1 WHERE id = ?2").bind(to.id, space.id).run();
    return (await readSpace(db, auth, space.id)) ?? space;
  });
}

/**
 * Share something with one more person, who is told so unless they could
 * open it already: `told` is that row, or nothing. "missing" when that id is
 * not a person here; adding someone already on it changes nothing, and tells
 * nobody.
 *
 * Or put a workspace agent on a private library — on nothing else — which
 * is told nothing: "missing" when that id is not one.
 */
export async function addToSpace(
  env: Env,
  auth: Auth,
  space: AnySpace,
  person: string,
  at = Date.now(),
): Promise<Shared | "missing" | null> {
  if (AGENT_ID_RE.test(person)) {
    if (space.kind !== "team") return "missing";
    return withDb(env, async (db) => {
      await db
        .prepare(
          `INSERT OR IGNORE INTO space_members (member_id, space_id, added_by, added_at)
           SELECT id, ?2, ?3, ?4 FROM agents WHERE id = ?1 AND member_id IS NULL`,
        )
        .bind(person, space.id, auth.memberId, at)
        .run();
      const now = await readSpace(db, auth, space.id);
      return now && now.agents.includes(person) ? { space: now, told: [] } : ("missing" as const);
    });
  }
  return withDb(env, async (db) => {
    const tell = tellShared(db, auth.memberId, space.id, space.above.includes(person) ? [] : [person], at);
    const batch = [
      ...tell,
      // `SELECT … FROM members` is the check: no row for a person who is not here.
      db
        .prepare(
          `INSERT OR IGNORE INTO space_members (member_id, space_id, added_by, added_at)
           SELECT id, ?2, ?3, ?4 FROM members WHERE id = ?1 AND disabled = 0`,
        )
        .bind(person, space.id, auth.memberId, at),
    ];
    const told = toldIn(batch, await db.batch(batch), tell);
    const now = await readSpace(db, auth, space.id);
    return now && now.members.includes(person) ? { space: now, told } : ("missing" as const);
  });
}

/**
 * Stop sharing something with a person — anyone on it, themselves included
 * — or take a workspace agent off a private library.
 * "above" when they open it because they can open the section it sits in:
 * nothing in a folder is kept from that folder's people. What they had open
 * there stops being theirs in the same batch, and so does having been told
 * it was shared with them: shared with them again, they are told again. A
 * share with nobody left on it stays what it is.
 *
 * A private library is nobody's but its people's, so "last" for the only
 * person on one: it is deleted, or somebody else is added first. The row
 * goes only while another is there, which is what holds when two leave at
 * once.
 */
export async function removeFromSpace(
  env: Env,
  space: AnySpace,
  person: string,
): Promise<true | "missing" | "above" | "last" | null> {
  if (AGENT_ID_RE.test(person)) {
    if (!space.agents.includes(person)) return "missing";
    const off = await withDb(env, (db) =>
      db.prepare("DELETE FROM space_members WHERE space_id = ?1 AND member_id = ?2").bind(space.id, person).run(),
    );
    return off === null ? null : true;
  }
  if (!space.members.includes(person)) return space.above.includes(person) ? "above" : "missing";
  return withDb(env, async (db) => {
    const team = space.kind === "team";
    const another = team
      ? ` AND EXISTS (SELECT 1 FROM space_members x WHERE x.space_id = ?1 AND x.member_id <> ?2 AND ${A_PERSON("x.member_id")})`
      : "";
    // The rest runs only once the person is off it.
    const off = "NOT EXISTS (SELECT 1 FROM space_members x WHERE x.space_id = ?1 AND x.member_id = ?2)";
    await db.batch([
      db.prepare(`DELETE FROM space_members WHERE space_id = ?1 AND member_id = ?2${another}`).bind(space.id, person),
      db.prepare(`DELETE FROM leases WHERE space_id = ?1 AND member_id = ?2 AND ${off}`).bind(space.id, person),
      db
        .prepare(`UPDATE presence SET space_id = '', path = NULL WHERE space_id = ?1 AND member_id = ?2 AND ${off}`)
        .bind(space.id, person),
      db
        .prepare(`DELETE FROM notifications WHERE space_id = ?1 AND member_id = ?2 AND kind = 'shared' AND ${off}`)
        .bind(space.id, person),
    ]);
    if (!team) return true as const;
    const still = await db
      .prepare("SELECT 1 AS there FROM space_members WHERE space_id = ?1 AND member_id = ?2")
      .bind(space.id, person)
      .first();
    return still ? ("last" as const) : (true as const);
  });
}

/** What a shared document is called: its file's name without the extension.
 *  Null for a list that holds no document. */
export function documentNameOf(paths: readonly string[]): string | null {
  const named = paths.find((p) => !isDocumentPart(p)) ?? paths[0];
  if (named === undefined) return null;
  const base = named.slice(named.lastIndexOf("/") + 1);
  const part = partSuffixOf(base);
  if (part) return base.slice(0, -part.length);
  const dot = base.lastIndexOf(".");
  return dot > 0 ? base.slice(0, dot) : base;
}

/* ---------- Deleting ---------- */

/** A share and every share beneath it, as the rows of a recursive `sub(id)`
 *  for the id bound as ?1. */
const SUB_CTE = `WITH RECURSIVE sub(id) AS (
    SELECT ?1
    UNION
    SELECT c.id FROM sub s JOIN spaces c ON c.parent = s.id)`;

/** Whether a space holds anything: a file of its own, a share, or a Drive
 *  file, live or deleted. */
async function holdsAnything(db: D1Database, id: string): Promise<boolean> {
  const child = await db.prepare("SELECT 1 AS there FROM spaces WHERE parent = ? LIMIT 1").bind(id).first();
  if (child) return true;
  if (((await readHead(db, id))?.files ?? 0) > 0) return true;
  return ((await db.prepare("SELECT files FROM drive_sections WHERE space_id = ?").bind(id).first<number>("files")) ?? 0) > 0;
}

/**
 * Delete a share or a private library. One that holds something is marked,
 * with every share beneath it, and kept: nobody opens it, and whoever can
 * open the section it sat in — a private library's own people — can restore
 * it for thirty days (sweep.ts). One that holds nothing — its item was moved
 * out, or it never got one — has nothing to restore and is erased now,
 * batched as `eraseSpace` is, on `ERASE_QUERIES` of D1's queries counted as
 * the sweep counts them (`metered`): the caller repeats while `remaining`.
 */
export async function deleteSpace(
  env: Env,
  space: AnySpace,
): Promise<{ kept: true } | { kept: false; purged: number; remaining: boolean } | null> {
  const holds = await withDb(env, (db) => holdsAnything(db, space.id));
  if (holds === null) return null;
  if (!holds) {
    const queries = new Budget(ERASE_QUERIES);
    const run: Env = env.DB ? { ...env, DB: metered(env.DB, queries) } : env;
    const erased = await eraseSpace(run, space.id, 40, queries);
    return erased === null ? null : { kept: false, purged: erased.purged, remaining: erased.remaining };
  }
  const marked = await withDb(env, (db) =>
    db.batch([
      db.prepare(`${SUB_CTE} DELETE FROM leases WHERE space_id IN (SELECT id FROM sub)`).bind(space.id),
      db.prepare(`${SUB_CTE} UPDATE presence SET space_id = '', path = NULL WHERE space_id IN (SELECT id FROM sub)`).bind(space.id),
      db
        .prepare(`${SUB_CTE} UPDATE spaces SET deleted_at = ?2 WHERE deleted_at IS NULL AND id IN (SELECT id FROM sub)`)
        .bind(space.id, Date.now()),
    ]),
  );
  return marked === null ? null : { kept: true };
}

/** Bring a deleted share or private library back, with every share that was
 *  deleted with it: its people, what it stored and its addresses are as they
 *  were. "orphan" for a share when the section it sat in is itself deleted.
 *  `placed` is what goes in the batch that brings it back: where a Drive
 *  share sits now (driveShares.ts). */
export async function restoreSpace(
  env: Env,
  auth: Auth,
  space: AnySpace,
  placed: (db: D1Database) => Promise<D1PreparedStatement[]> = async () => [],
): Promise<AnySpace | "orphan" | null> {
  return withDb(env, async (db) => {
    const parent =
      space.kind === "team"
        ? { gone: null }
        : await db
            .prepare("SELECT p.deleted_at AS gone FROM spaces s JOIN spaces p ON p.id = s.parent WHERE s.id = ?")
            .bind(space.id)
            .first<{ gone: number | null }>();
    if (!parent || parent.gone !== null) return "orphan" as const;
    await db.batch([
      ...(await placed(db)),
      db
        .prepare(`${SUB_CTE} UPDATE spaces SET deleted_at = NULL WHERE deleted_at = ?2 AND id IN (SELECT id FROM sub)`)
        .bind(space.id, space.deletedAt ?? 0),
    ]);
    return (await readSpace(db, auth, space.id)) ?? "orphan";
  });
}

/* ---------- A private library with nobody ---------- */

/** No one is on the space aliased `s`: no person — an agent left on it is
 *  nobody. */
const NOBODY = `NOT EXISTS (SELECT 1 FROM space_members x WHERE x.space_id = s.id AND ${A_PERSON("x.member_id")})`;

/** The private libraries with nobody on them, as a condition on a row's
 *  `space_id`: what an `unowned` notification is about for as long as it
 *  shows (`SHOWN`, unread.ts). */
export const UNOWNED_SQL = `space_id IN (SELECT s.id FROM spaces s WHERE s.kind = 'team' AND s.deleted_at IS NOT NULL AND ${NOBODY})`;

/**
 * What goes in the batch that removes `person` from the workspace
 * (`removeMember`, members.ts), ahead of the statement that takes them off
 * what they are on: every live private library they are the last person on
 * is marked deleted, with every share beneath it, and the superadmin is told
 * of each. `here` is that batch's guard over a member's id, so these run or
 * do not with the rest of it.
 */
export function emptiedBy(db: D1Database, person: string, here: string, now: number): D1PreparedStatement[] {
  const last = `s.kind = 'team' AND s.deleted_at IS NULL AND ?1 ${here}
       AND EXISTS (SELECT 1 FROM space_members x WHERE x.space_id = s.id AND x.member_id = ?1)
       AND NOT EXISTS (SELECT 1 FROM space_members x WHERE x.space_id = s.id AND x.member_id <> ?1 AND ${A_PERSON("x.member_id")})`;
  const emptied = `WITH RECURSIVE emptied(id) AS (
    SELECT s.id FROM spaces s WHERE ${last}
    UNION
    SELECT c.id FROM emptied e JOIN spaces c ON c.parent = e.id)`;
  return [
    db
      .prepare(
        `INSERT INTO notifications (member_id, kind, actor, space_id, at)
         SELECT a.member_id, 'unowned', ?1, s.id, ?2 FROM spaces s JOIN superadmin a WHERE ${last}`,
      )
      .bind(person, now),
    db.prepare(`${emptied} DELETE FROM leases WHERE space_id IN (SELECT id FROM emptied)`).bind(person),
    db.prepare(`${emptied} UPDATE presence SET space_id = '', path = NULL WHERE space_id IN (SELECT id FROM emptied)`).bind(person),
    // Last of these: it is what the others' `emptied` is read by.
    db
      .prepare(`${emptied} UPDATE spaces SET deleted_at = ?2 WHERE deleted_at IS NULL AND id IN (SELECT id FROM emptied)`)
      .bind(person, now),
  ];
}

/** Every private library with nobody on it, oldest first: what the
 *  superadmin can take over before the sweep erases it. Null when the
 *  database cannot say. */
export async function listUnowned(env: Env): Promise<Unowned[] | null> {
  return withDb(env, async (db) => {
    const { results } = await db
      .prepare(
        `SELECT s.id, s.name, s.created_by, s.created_at, s.deleted_at FROM spaces s
          WHERE s.kind = 'team' AND s.deleted_at IS NOT NULL AND ${NOBODY}
          ORDER BY s.deleted_at, s.id`,
      )
      .all<{ id: string; name: string; created_by: string; created_at: number; deleted_at: number }>();
    return results.map((r) => ({
      id: r.id,
      name: r.name,
      by: r.created_by,
      createdAt: Number(r.created_at),
      deletedAt: Number(r.deleted_at),
    }));
  });
}

/**
 * Take over a private library that has nobody: the caller — the superadmin,
 * as the route has checked — becomes its one person, and it is restored with
 * every share that was deleted with it, and with any workspace agent that
 * was on it still on it. "none" for anything else: an id
 * nobody minted, a library that has people, one the sweep has erased. Asked
 * twice, the second is answered the library as it now is.
 */
export async function adoptTeam(env: Env, auth: Auth, id: string): Promise<AnySpace | "none" | null> {
  return withDb(env, async (db) => {
    const me = auth.memberId;
    const gone = await db
      .prepare(`SELECT s.deleted_at FROM spaces s WHERE s.id = ?1 AND s.kind = 'team' AND s.deleted_at IS NOT NULL AND ${NOBODY}`)
      .bind(id)
      .first<{ deleted_at: number }>();
    if (gone) {
      // Each statement after the first runs only when the first put them on it.
      const mine = "EXISTS (SELECT 1 FROM space_members x WHERE x.space_id = ?1 AND x.member_id = ?2)";
      await db.batch([
        db
          .prepare(
            `INSERT INTO space_members (member_id, space_id, added_by, added_at)
             SELECT ?2, s.id, ?2, ?3 FROM spaces s WHERE s.id = ?1 AND s.kind = 'team' AND s.deleted_at IS NOT NULL AND ${NOBODY}`,
          )
          .bind(id, me, Date.now()),
        db.prepare(`DELETE FROM notifications WHERE space_id = ?1 AND kind = 'unowned' AND ${mine}`).bind(id, me),
        db
          .prepare(
            `WITH RECURSIVE sub(id) AS (
               SELECT ?1
               UNION
               SELECT c.id FROM sub s JOIN spaces c ON c.parent = s.id)
             UPDATE spaces SET deleted_at = NULL WHERE deleted_at = ?3 AND id IN (SELECT id FROM sub) AND ${mine}`,
          )
          .bind(id, me, gone.deleted_at),
      ]);
    }
    const now = await readSpace(db, auth, id);
    return now && now.kind === "team" && now.deletedAt === undefined && now.members.includes(me) ? now : ("none" as const);
  });
}

/** The queries erasing each space beneath a space makes at the least: its
 *  Drive's read and its rows' batch. */
const SPACE_QUERIES = 2;
/** The queries erasing a space makes at the least: what is beneath it read,
 *  then its own. */
export const ERASE_LEAST_QUERIES = 1 + SPACE_QUERIES;

/**
 * Erase a space and every space beneath it: everything they stored, then
 * their rows. Batched to one request's subrequest budget, the way the wipe
 * is — `calls` is how many it may make to the bucket, `spent` how many it
 * made — and the caller repeats while `remaining`. `queries` is what a run
 * on a budget of them may make to D1 (the sweep's): a space it could not
 * finish is not begun. A space's rows go in the round that empties it,
 * never before: the rows are how the next round finds it. Its Drive goes
 * with it, by its rows (driveSweep.ts): the uploads under way, the objects
 * its versions name, then its rows.
 */
export async function eraseSpace(
  env: Env,
  id: string,
  calls = 40,
  queries: Queries = UNCOUNTED,
): Promise<{ purged: number; remaining: boolean; spent: number } | null> {
  const whole = env.SPACE?.whole ?? env.DATA;
  if (queries.remaining < ERASE_LEAST_QUERIES) return { purged: 0, remaining: true, spent: 0 };
  const all = await withDb(env, async (db) => {
    const { results } = await db.prepare(`${SUB_CTE} SELECT id FROM sub`).bind(id).all<{ id: string }>();
    return results.map((r) => r.id);
  });
  if (all === null) return null;
  let purged = 0;
  let spent = 0;
  // Beneath first, so a round that stops early leaves nothing without a parent.
  for (const one of all.reverse()) {
    if (queries.remaining < SPACE_QUERIES) return { purged, remaining: true, spent };
    const prefix = spacePrefix(one);
    let empty = false;
    while (!empty && spent + 2 <= calls) {
      const batch = await whole.list({ prefix, limit: 1000 });
      spent += 1;
      const keys = batch.objects.map((o) => o.key);
      if (keys.length > 0) {
        await whole.delete(keys);
        spent += 1;
        purged += keys.length;
      }
      empty = keys.length === 0 || (!batch.truncated && keys.length < 1000);
    }
    if (!empty) return { purged, remaining: true, spent };
    const drive = await withDb(env, (db) => eraseDrive(env, db, one, calls - spent, leaving(queries, 1)));
    if (drive === null) return null;
    spent += drive.spent;
    purged += drive.purged;
    if (!drive.done) return { purged, remaining: true, spent };
    const done = await withDb(env, (db) =>
      db.batch([
        ...driveRowsGo(db, one),
        db.prepare("DELETE FROM leases WHERE space_id = ?").bind(one),
        db.prepare("UPDATE presence SET space_id = '', path = NULL WHERE space_id = ?").bind(one),
        ...["files", "note_versions", "pages", "mounts", "search_text", "links", "tags", "search_at", "sections"].map((table) =>
          db.prepare(`DELETE FROM ${table} WHERE space_id = ?`).bind(one),
        ),
        db.prepare("DELETE FROM notifications WHERE space_id = ?").bind(one),
        db.prepare("DELETE FROM space_members WHERE space_id = ?").bind(one),
        db.prepare("DELETE FROM spaces WHERE id = ?").bind(one),
      ]),
    );
    if (done === null) return null;
  }
  return { purged, remaining: false, spent };
}
