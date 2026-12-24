// An agent's webhook: Doklin calls a person's own agent, where it runs.
//
// A person sets it up by hand, for an agent of theirs (docs/cloud-people-
// agents.md, *Webhooks*): the address and the key its service gave them. It
// is then called for two things. A *tag*: they tagged it in a comment, which
// is sent the moment the comment is there. And *files*: notes were added,
// changed or removed in the folders they chose (webhookFiles.ts keeps what
// happened, as it does). What a call says, and how each service is called,
// is webhookSend.ts's.
//
//   GET    /api/auth/agents/<id>/webhook           → WebhookAnswer
//   PUT    /api/auth/agents/<id>/webhook           {service, url, key} | {key}: a test call, and once it
//                                                  is taken, stored. 422 when it was not, with why
//   POST   /api/auth/agents/<id>/webhook           {most}: how many calls about files a day
//   DELETE /api/auth/agents/<id>/webhook
//   POST   /api/auth/agents/<id>/webhook/test      a test call; 422 as above
//   POST   /api/auth/agents/<id>/webhook/resume    calls about files start again
//   PUT    /api/auth/agents/<id>/webhook/folders   {space, dir, added, changed, removed}
//   DELETE /api/auth/agents/<id>/webhook/folders?space=&dir=
//   GET    /api/auth/agents/<id>/webhook/folder?space=&dir=
//                                                  {added}: the notes made there in thirty days
//          (each but the last answers a WebhookAnswer)
//   POST   /api/auth/agents/<id>/tags              {space, file, thread, comment, said} → AgentTag;
//                                                  asked again, it is tried again unless it was sent
//   GET    /api/auth/agents/tags?space=&file=      {tags: [AgentTag]}: the caller's, on one note
//   POST   /api/auth/agents/<id>/logins            {name?} → AgentLogin
//
//   GET|PUT|DELETE /api/agent/calls                the agent's own: its folders, by their paths, and
//                                                  how its calls are going. Never the address, the
//                                                  key, the limit or a pause: those are its person's
//
// A tag is its person's own act, and only theirs: the route is a person's,
// for an agent of theirs, and what it sends is what they say they wrote. A
// comment's record is never read for one, since any editor of a note can
// write what it likes in it. So nobody spends another's calls.
//
// Calls about files are at least five minutes apart (`GAP_MS`), and carry
// what happened in between. What is due at once is called about after the
// change that made it so (`callAfter`); the rest by a run every five minutes
// (`callDue`, a duty of everyFive.ts), which also tries again what was not
// taken. After as many as its person lets there be in a day they pause until
// they resume them, whatever day it is by then. After an hour of no answer,
// or once the key is refused, they pause until that is put right. What
// happens during a pause waits, and goes in the first call after it. Tags
// count for none of this, and are sent in any pause.
//
// Every call about files asks again what the agent's person can open: a
// folder they were taken off is told of no more, and they are told once.
//
// A call says the same id when it is made again, so a bot whose answer was
// lost can tell: a tag's is its comment's, one about files is made of what
// it tells, and while one is tried again it tells the same.

import type { Call as AgentCall } from "./agentCall";
import { agentOwner, createAgentToken } from "./agents";
import type { Auth } from "./auth";
import { readWorkspace } from "./bucket";
import { Refusal } from "./commit";
import { sha256Hex } from "./crypto";
import { StoredIndex, pathProblem } from "./documents";
import type { Env } from "./env";
import { FileList, readHead } from "./files";
import { json, readJsonObject } from "./http";
import { AGENT_ID_RE, ID_RE, SPACE_ID_RE, validName } from "./layout";
import { storedPath } from "./mount";
import type { Queries } from "./schema";
import { sealer, type Sealer } from "./seal";
import { sharedEnv } from "./spaces";
import { addressOf, countsOf, filesCall, fitting, keyOf, send, serviceName, serviceOf, setups, tagCall, testCall, whyNot, type Line, type Told } from "./webhookSend";
import { Sight, type Spot } from "./webhookSight";
import type { AgentLogin, AgentTag, OthersWebhook, Webhook, WebhookAnswer, WebhookCall, WebhookFolder, WebhookPause, WebhookServiceId, WebhookTrouble } from "./wire";
import { basename, dbOf } from "./workspace";
import { pageLinkUrl } from "../../src/pageLink";

const MINUTE_MS = 60 * 1000;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;

/** How far apart two calls about files are at the least; and how much
 *  sooner the run every five minutes may come round. */
const GAP_MS = 5 * MINUTE_MS;
const EARLY_MS = 30 * 1000;
/** How long nothing may answer before they pause, and a tag is given up. */
const GIVE_UP_MS = HOUR_MS;
/** How long after a note was told of it is told as changed, at the least. */
const CHANGED_AGAIN_MS = HOUR_MS;
/** How long one run holds an agent's calls about files. */
const CLAIM_MS = MINUTE_MS;
/** How many calls about files a day there may be until its person says, and
 *  the most they may say. */
const MOST = 30;
const MOST_EVER = 500;
/** How long a tag refused for its key waits for a new one. */
const TAG_KEPT_MS = DAY_MS;
/** How long a call is listed. */
const CALLS_KEPT_MS = 90 * DAY_MS;
const RECENT = 10;
const MAX_FOLDERS = 50;
/** The longest a comment is told: its thread has the rest. */
const MAX_SAID = 20_000;
/** How many notes one read takes up, and how many reads one call is worth. */
const NOTES_READ = 200;
const READS = 3;
/** The queries one agent's call about files makes at the most, and a tag. */
const FILES_QUERIES = 4 + 3 * READS;
const TAG_QUERIES = 3;

/* ---------- The rows ---------- */

/** A webhook as its row holds it; `url` and `key` sealed. `member` is whose
 *  agent it is. */
type Row = {
  agent_id: string;
  service: WebhookServiceId;
  url: string;
  key: string;
  host: string;
  domain: string;
  made_at: number;
  most: number;
  day: number;
  calls: number;
  files_at: number;
  failing_at: number | null;
  paused: WebhookPause | null;
  paused_at: number | null;
  claimed_until: number;
  member: string;
};
type FolderRow = { agent_id: string; space_id: string; dir: string; dir_key: string; added: number; changed: number; removed: number; lost_at: number | null };

const MEMBER = "(SELECT a.member_id FROM agents a WHERE a.id = webhooks.agent_id) AS member";
const rowStatement = (db: D1Database, agent: string): D1PreparedStatement => db.prepare(`SELECT *, ${MEMBER} FROM webhooks WHERE agent_id = ?1`).bind(agent);
const foldersStatement = (db: D1Database, agent: string): D1PreparedStatement =>
  db.prepare("SELECT * FROM webhook_folders WHERE agent_id = ?1 ORDER BY at, space_id, dir_key").bind(agent);

const sealedFor = (agent: string, column: "url" | "key"): string => `${agent} webhook ${column}`;

/** Where a webhook is, opened; null when the bucket's key is not the one it
 *  was sealed with. */
async function lineOf(row: Row, seal: Sealer): Promise<Line | null> {
  const url = await seal.open(row.url, sealedFor(row.agent_id, "url"));
  const key = await seal.open(row.key, sealedFor(row.agent_id, "key"));
  return url === null || key === null ? null : { service: row.service, url, key };
}

const dayOf = (now: number): number => Math.floor(now / DAY_MS);
const callsToday = (row: Row, now: number): number => (row.day === dayOf(now) ? row.calls : 0);

/** Its person told, once, that it is not called: until that is put right
 *  (`untold`). */
const told = (db: D1Database, row: Row, trouble: WebhookTrouble, now: number): D1PreparedStatement =>
  db
    .prepare(
      `INSERT INTO notifications (member_id, kind, actor, space_id, tag, at)
       SELECT ?1, 'webhook', ?2, '', ?3, ?4
        WHERE NOT EXISTS (SELECT 1 FROM notifications n WHERE n.member_id = ?1 AND n.kind = 'webhook' AND n.actor = ?2 AND n.tag = ?3)`,
    )
    .bind(row.member, row.agent_id, trouble, now);
const untold = (db: D1Database, row: Row, ...troubles: WebhookTrouble[]): D1PreparedStatement =>
  db
    .prepare("DELETE FROM notifications WHERE member_id = ?1 AND kind = 'webhook' AND actor = ?2 AND tag IN (SELECT value FROM json_each(?3))")
    .bind(row.member, row.agent_id, JSON.stringify(troubles));

/** It took a call: whatever kept it from being called is over, but for a
 *  limit, which only its person lifts. */
const reached = (db: D1Database, row: Row): D1PreparedStatement[] => [
  db
    .prepare(
      `UPDATE webhooks SET failing_at = NULL, paused_at = CASE WHEN paused IS 'limit' THEN paused_at END, paused = CASE WHEN paused IS 'limit' THEN 'limit' END
        WHERE agent_id = ?1`,
    )
    .bind(row.agent_id),
  untold(db, row, "unreachable", "key"),
];

/** Its key was refused: nothing is called about files until there is
 *  another. */
const refused = (db: D1Database, row: Row, now: number): D1PreparedStatement[] => [
  db
    .prepare("UPDATE webhooks SET paused = 'key', paused_at = ?2, claimed_until = 0 WHERE agent_id = ?1 AND paused IS NOT 'limit' AND paused IS NOT 'key'")
    .bind(row.agent_id, now),
  told(db, row, "key", now),
];

/** Everything a webhook is, for the agents `of` says, bound from ?1. */
export const webhookGone = (db: D1Database, of: string, ...binds: unknown[]): D1PreparedStatement[] => [
  ...["webhook_calls", "webhook_files", "webhook_folders", "webhooks"].map((table) => db.prepare(`DELETE FROM ${table} WHERE agent_id IN (${of})`).bind(...binds)),
  db.prepare(`DELETE FROM notifications WHERE kind IN ('webhook', 'answered') AND actor IN (${of})`).bind(...binds),
];

/** An id for a call, made of what it is about. */
const callId = async (...about: unknown[]): Promise<string> => `call-${(await sha256Hex(JSON.stringify(about))).slice(0, 12)}`;

/* ---------- A tag ---------- */

type TagRow = { agent_id: string; id: string; at: number; space_id: string; file_id: string; thread: string; comment: number; said: string };

/** What every tag of one run is sent with. */
type Sending = { env: Env; db: D1Database; seal: Sealer; now: number; sights: Map<string, Promise<Sight>> };

const sightOf = (s: Sending, member: string): Promise<Sight> => {
  let sight = s.sights.get(member);
  if (!sight) s.sights.set(member, (sight = Sight.of(s.db, member)));
  return sight;
};

/** Send one tag, and say in its row how it went. */
async function sendTag(s: Sending, row: Row, tag: TagRow): Promise<Pick<AgentTag, "state" | "why">> {
  const { db, now } = s;
  const settle = async (state: AgentTag["state"], why: "down" | "key" | null, ...also: D1PreparedStatement[]): Promise<Pick<AgentTag, "state" | "why">> => {
    await db.batch([
      db
        .prepare("UPDATE webhook_calls SET state = ?3, why = ?4, next_at = ?5, said = CASE WHEN ?3 = 'sent' THEN NULL ELSE said END WHERE agent_id = ?1 AND id = ?2")
        .bind(tag.agent_id, tag.id, state, why, state === "trying" ? now + GAP_MS : null),
      ...also,
    ]);
    return { state, ...(why === null ? {} : { why }) };
  };
  const [note, workspace, line] = await Promise.all([
    db.prepare("SELECT path FROM files WHERE space_id = ?1 AND fid = ?2 AND gone = 0").bind(tag.space_id, tag.file_id).first<{ path: string }>(),
    readWorkspace(sharedEnv(s.env)),
    lineOf(row, s.seal),
  ]);
  const sight = await sightOf(s, row.member);
  // The note went, or its person can't open it any more, while it waited.
  if (!note || !workspace || !sight.opens(tag.space_id)) return settle("failed", null);
  const went = line
    ? await send(
        line,
        tagCall(tag.id, {
          path: sight.named({ space: tag.space_id, path: note.path }),
          link: pageLinkUrl({ domain: row.domain, workspace: workspace.id, space: tag.space_id, file: tag.file_id }),
          thread: tag.thread,
          comment: tag.said,
          readers: sight.readers(tag.space_id, workspace.name),
        }),
      )
    : ({ went: "key" } as const);
  if (went.went === "sent") return settle("sent", null, ...reached(db, row));
  if (went.went === "key") return settle("failed", "key", ...refused(db, row, now));
  return settle(now - tag.at >= GIVE_UP_MS ? "failed" : "trying", "down");
}

/** A tag, from the person who wrote it. */
async function postTag(env: Env, agent: string, body: Record<string, unknown>): Promise<Response> {
  const { space, file, thread, comment, said } = body;
  if (
    typeof space !== "string" ||
    (space !== "" && !SPACE_ID_RE.test(space)) ||
    typeof file !== "string" ||
    !ID_RE.test(file) ||
    typeof thread !== "string" ||
    !/^[\w-]{1,64}$/.test(thread) ||
    !Number.isSafeInteger(comment) ||
    typeof said !== "string" ||
    said.trim() === ""
  ) {
    return json({ error: "a tag is {space, file, thread, comment, said}: the note, the thread, when the comment was written and what it says" }, 400);
  }
  const db = await dbOf(env);
  const row = await rowStatement(db, agent).first<Row>();
  if (!row) return json({ error: "That agent has no webhook, so nothing can call it." }, 409);
  const now = Date.now();
  const s: Sending = { env, db, seal: await sealer(env), now, sights: new Map() };
  const sight = await sightOf(s, row.member);
  if (!sight.opens(space)) return json({ error: "there is no such note" }, 404);
  const id = await callId(agent, space, file, thread, comment);
  const held = await db
    .prepare(
      `INSERT INTO webhook_calls (agent_id, id, kind, state, at, next_at, space_id, file_id, thread, comment, said)
         SELECT ?1, ?2, 'tag', 'trying', ?3, ?4, ?5, ?6, ?7, ?8, ?9
          WHERE EXISTS (SELECT 1 FROM files WHERE space_id = ?5 AND fid = ?6 AND gone = 0)
       ON CONFLICT (agent_id, id) DO UPDATE SET
         at = CASE WHEN state = 'failed' THEN excluded.at ELSE at END, state = 'trying', why = NULL, next_at = excluded.next_at, said = excluded.said
         WHERE state <> 'sent'
       RETURNING agent_id, id, at, space_id, file_id, thread, comment, said`,
    )
    .bind(agent, id, now, now + CLAIM_MS, space, file, thread, comment, said.slice(0, MAX_SAID))
    .first<TagRow>();
  if (held) {
    const went = await sendTag(s, row, held);
    return json({ agent, thread, comment: Number(comment), at: held.at, ...went } satisfies AgentTag);
  }
  // Sent before, or on a note that is not there.
  const before = await db.prepare("SELECT at FROM webhook_calls WHERE agent_id = ?1 AND id = ?2").bind(agent, id).first<{ at: number }>();
  return before
    ? json({ agent, thread, comment: Number(comment), state: "sent", at: before.at } satisfies AgentTag)
    : json({ error: "there is no such note" }, 404);
}

/** The caller's tags on one note, for the line only they see under each. */
async function tagsOn(env: Env, auth: Auth, url: URL): Promise<Response> {
  const space = url.searchParams.get("space") ?? "";
  const file = url.searchParams.get("file") ?? "";
  const db = await dbOf(env);
  const { results } = await db
    .prepare(
      `SELECT c.agent_id, c.thread, c.comment, c.state, c.why, c.at FROM webhook_calls c JOIN agents a ON a.id = c.agent_id
        WHERE c.kind = 'tag' AND c.space_id = ?1 AND c.file_id = ?2 AND a.member_id = ?3 ORDER BY c.at DESC LIMIT 200`,
    )
    .bind(space, file, auth.memberId)
    .all<{ agent_id: string; thread: string; comment: number; state: AgentTag["state"]; why: "down" | "key" | null; at: number }>();
  const tags = results.map((r): AgentTag => ({ agent: r.agent_id, thread: r.thread, comment: r.comment, state: r.state, ...(r.why === null ? {} : { why: r.why }), at: r.at }));
  return json({ tags });
}

/** Whether `agent` was tagged in the thread, by its person: whom its answer
 *  there is for. */
export async function wasTagged(db: D1Database, agent: string, space: string, file: string, thread: string): Promise<boolean> {
  const row = await db
    .prepare("SELECT 1 AS was FROM webhook_calls WHERE kind = 'tag' AND space_id = ?1 AND file_id = ?2 AND thread = ?3 AND agent_id = ?4 LIMIT 1")
    .bind(space, file, thread, agent)
    .first();
  return row !== null;
}

/* ---------- What to tell of files ---------- */

/** A note something happened to, as `webhook_files` keeps it. */
type Kept = { space_id: string; fid: string; was: string | null; was_hash: string | null; now: string | null; now_hash: string | null; rev: number; called_at: number | null; at: number };
type Live = { space_id: string; fid: string; path: string };

/** What becomes of a kept row: told of, nothing to tell, or not yet (`due`). */
type Settled = { kept: Kept; called: boolean; due: number | null };

/** One note's part of a call: what is said of it, and the rows it is said
 *  from. `folders`: the ones it is about. */
type Telling = { said: Told[]; rows: Kept[]; folders: FolderRow[] };

const holds = (f: FolderRow, spots: readonly Spot[]): boolean =>
  spots.some((s) => s.space === f.space_id && (f.dir_key === "" || s.path.toLowerCase().startsWith(`${f.dir_key}/`)));

/**
 * What happened to one note, as the folders `folders` see it: `rows` is what
 * is kept of it, one a section it was in, and `live` where it is. Each folder
 * is asked whether it had the note before and has it now. One that has it is
 * asked too where the note is this moment: an agent may have moved it since,
 * which nobody is told of. Null when there is nothing to tell.
 */
function tellingOf(rows: readonly Kept[], live: Live | undefined, folders: readonly FolderRow[], sight: Sight, linkTo: (at: Live) => string): Telling | null {
  const from = rows.filter((r) => r.was !== null).sort((a, b) => a.at - b.at)[0];
  const to = rows.filter((r) => r.now !== null).sort((a, b) => b.at - a.at)[0];
  const before = from ? sight.along({ space: from.space_id, path: from.was! }) : [];
  const after = to ? sight.along({ space: to.space_id, path: to.now! }) : [];
  const here = live && sight.opens(live.space_id) ? live : undefined;
  const now = here ? sight.along({ space: here.space_id, path: here.path }) : [];
  const edited = from && to && (from.was_hash !== to.now_hash || basename(from.was!) !== basename(to.now!));
  const about = new Map<Told["change"], FolderRow[]>();
  for (const f of folders) {
    const had = holds(f, before);
    const has = holds(f, after);
    const change = had && !has ? "removed" : has && holds(f, now) ? (had ? (edited ? "changed" : null) : "added") : null;
    if (change && f[change]) about.set(change, [...(about.get(change) ?? []), f]);
  }
  // Told as new, or as gone, it is not told as changed too.
  if (about.size > 1) about.delete("changed");
  if (about.size === 0) return null;
  const said: Told[] = [];
  const link = here ? { link: linkTo(here) } : {};
  if (about.has("removed")) said.push({ change: "removed", path: sight.named({ space: from!.space_id, path: from!.was! }), ...link });
  for (const change of ["added", "changed"] as const) {
    if (about.has(change)) said.push({ change, path: sight.named({ space: here!.space_id, path: here!.path }), ...link });
  }
  return { said, rows: [...rows], folders: [...about.values()].flat() };
}

/** Say of kept rows what became of them. One that something happened to
 *  since it was read keeps when it is due, over what was told. */
const settleRows = (db: D1Database, agent: string, rows: readonly Settled[], now: number): D1PreparedStatement =>
  db
    .prepare(
      `UPDATE webhook_files SET
         due = CASE WHEN webhook_files.rev = j.rev THEN j.due ELSE webhook_files.due END,
         was = CASE WHEN j.due IS NULL THEN j.path ELSE was END,
         was_hash = CASE WHEN j.due IS NULL THEN j.hash ELSE was_hash END,
         called_at = CASE WHEN j.called THEN ?3 ELSE called_at END
         FROM (SELECT json_extract(value, '$[0]') AS space, json_extract(value, '$[1]') AS id, json_extract(value, '$[2]') AS rev, json_extract(value, '$[3]') AS due,
                      json_extract(value, '$[4]') AS path, json_extract(value, '$[5]') AS hash, json_extract(value, '$[6]') AS called FROM json_each(?2)) AS j
        WHERE webhook_files.agent_id = ?1 AND webhook_files.space_id = j.space AND webhook_files.fid = j.id`,
    )
    .bind(agent, JSON.stringify(rows.map((r) => [r.kept.space_id, r.kept.fid, r.kept.rev, r.due, r.kept.now, r.kept.now_hash, r.called ? 1 : 0])), now);

/** What is due to be told by `cutoff`, for one call and more, in as many
 *  `reads` as are left. */
async function tellings(db: D1Database, agent: string, folders: readonly FolderRow[], sight: Sight, linkTo: (at: Live) => string, cutoff: number, now: number, reads: { left: number }): Promise<Telling[]> {
  for (; reads.left > 0; reads.left -= 1) {
    // Every row of a note that has one due: a move between two sections is
    // told from both.
    const { results: kept } = await db
      .prepare(
        `SELECT space_id, fid, was, was_hash, now, now_hash, rev, called_at, at FROM webhook_files
          WHERE agent_id = ?1 AND due IS NOT NULL
            AND fid IN (SELECT fid FROM webhook_files WHERE agent_id = ?1 AND due <= ?2 GROUP BY fid ORDER BY MIN(due), fid LIMIT ${NOTES_READ})
          ORDER BY due, fid`,
      )
      .bind(agent, cutoff)
      .all<Kept>();
    if (kept.length === 0) return [];
    const notes = new Map<string, Kept[]>();
    for (const r of kept) notes.set(r.fid, [...(notes.get(r.fid) ?? []), r]);
    const { results: found } = await db
      .prepare("SELECT space_id, fid, path FROM files INDEXED BY files_fid WHERE fid IN (SELECT value FROM json_each(?1)) AND gone = 0")
      .bind(JSON.stringify([...notes.keys()]))
      .all<Live>();
    const live = new Map(found.map((f) => [f.fid, f]));
    const out: Telling[] = [];
    const settled: Settled[] = [];
    for (const [fid, rows] of notes) {
      const telling = tellingOf(rows, live.get(fid), folders, sight, linkTo);
      const called = Math.max(0, ...rows.map((r) => r.called_at ?? 0));
      if (!telling) settled.push(...rows.map((r) => ({ kept: r, called: false, due: null })));
      else if (telling.said[0].change === "changed" && now < called + CHANGED_AGAIN_MS) {
        settled.push(...rows.map((r) => ({ kept: r, called: false, due: called + CHANGED_AGAIN_MS })));
      } else out.push(telling);
    }
    if (settled.length > 0) await settleRows(db, agent, settled, now).run();
    if (out.length > 0 || notes.size < NOTES_READ) return out;
  }
  return [];
}

/* ---------- Calling about files ---------- */

/** Mark the folders its person can't open any more, or can again, and tell
 *  them. */
function lostAndFound(db: D1Database, row: Row, folders: readonly FolderRow[], sight: Sight, now: number): D1PreparedStatement[] {
  const lost = folders.filter((f) => f.lost_at === null && !sight.opens(f.space_id));
  const found = folders.filter((f) => f.lost_at !== null && sight.opens(f.space_id));
  const mark = (at: number | null) => (f: FolderRow) =>
    db.prepare("UPDATE webhook_folders SET lost_at = ?4 WHERE agent_id = ?1 AND space_id = ?2 AND dir_key = ?3").bind(f.agent_id, f.space_id, f.dir_key, at);
  return [
    ...lost.map(mark(now)),
    ...found.map(mark(null)),
    ...(lost.length > 0 ? [told(db, row, "folder", now)] : found.length > 0 && folders.every((f) => sight.opens(f.space_id)) ? [untold(db, row, "folder")] : []),
  ];
}

/** Whether an agent can be called about files at the time `at` binds. */
const freeAt = (at: string): string => `paused IS NULL AND claimed_until <= ${at} AND files_at <= ${at} - ${GAP_MS - EARLY_MS}`;

/**
 * Call one agent about what is due, if it can be called now: one call, with
 * as many notes as fit it. One run at a time does (`claimed_until`), and
 * what the call told is settled with how it went.
 */
async function callAbout(s: Sending, agent: string): Promise<void> {
  const { db, now } = s;
  const row = await db
    .prepare(`UPDATE webhooks SET claimed_until = ?2 + ${CLAIM_MS} WHERE agent_id = ?1 AND ${freeAt("?2")} RETURNING *, ${MEMBER}`)
    .bind(agent, now)
    .first<Row>();
  if (!row) return;
  const release = db.prepare("UPDATE webhooks SET claimed_until = 0 WHERE agent_id = ?1").bind(agent);
  const [folders, sight, workspace] = await Promise.all([
    foldersStatement(db, agent)
      .all<FolderRow>()
      .then((r) => r.results),
    sightOf(s, row.member),
    readWorkspace(sharedEnv(s.env)),
  ]);
  const marks = lostAndFound(db, row, folders, sight, now);
  const linkTo = (at: Live): string => pageLinkUrl({ domain: row.domain, workspace: workspace?.id ?? "", space: at.space_id, file: at.fid });
  const reads = { left: READS };
  const due = (cutoff: number) => tellings(db, agent, folders, sight, linkTo, cutoff, now, reads);
  // A call that is tried again tells what it told, so that it is the same
  // call to a bot that took it and whose answer was lost.
  let all = await due(row.failing_at ?? now);
  if (all.length === 0 && row.failing_at !== null) all = await due(now);
  if (all.length === 0) {
    await db.batch([release, ...marks]);
    return;
  }

  const fits = fitting(all.flatMap((t) => t.said));
  let room = fits;
  const these = all.filter((t) => (room -= t.said.length) >= 0 || t === all[0]);
  const files = these.flatMap((t) => t.said);
  const rows = these.flatMap((t) => t.rows);
  const nth = callsToday(row, now) + 1;
  const last = nth >= row.most;
  const id = await callId(agent, ...rows.map((r) => [r.space_id, r.fid, r.rev, r.at]));
  const line = await lineOf(row, s.seal);
  const went = line ? await send(line, filesCall(id, files, all.length - these.length, last ? nth : null)) : ({ went: "key" } as const);

  if (went.went === "sent") {
    const counts = countsOf(files);
    const about = new Set(these.flatMap((t) => t.folders));
    const [only] = about.size === 1 ? about : [];
    await db.batch([
      settleRows(db, agent, rows.map((kept) => ({ kept, called: true, due: null })), now),
      ...reached(db, row),
      db
        .prepare("UPDATE webhooks SET day = ?2, calls = ?3, files_at = ?4, claimed_until = 0, paused = ?5, paused_at = ?6 WHERE agent_id = ?1")
        .bind(agent, dayOf(now), nth, now, last ? "limit" : null, last ? now : null),
      db
        .prepare(
          `INSERT OR REPLACE INTO webhook_calls (agent_id, id, kind, state, at, space_id, dir, added, changed, removed)
           VALUES (?1, ?2, 'files', 'sent', ?3, ?4, ?5, ?6, ?7, ?8)`,
        )
        .bind(agent, id, now, only?.space_id ?? null, only?.dir ?? null, counts.added, counts.changed, counts.removed),
      ...(last ? [told(db, row, "limit", now)] : []),
      ...marks,
    ]);
    return;
  }
  const since = row.failing_at ?? now;
  const over = went.went === "down" && now - since >= GIVE_UP_MS;
  await db.batch([
    db
      .prepare(
        `UPDATE webhooks SET files_at = ?2, failing_at = ?3, claimed_until = 0, paused = CASE WHEN ?4 THEN 'unreachable' ELSE paused END,
                paused_at = CASE WHEN ?4 THEN ?2 ELSE paused_at END WHERE agent_id = ?1`,
      )
      .bind(agent, now, went.went === "down" ? since : null, over ? 1 : 0),
    ...(over ? [told(db, row, "unreachable", now)] : []),
    ...(went.went === "key" ? refused(db, row, now) : []),
    ...marks,
  ]);
}

/** How many agents the change that made something due at once calls itself:
 *  its request has made queries of its own. */
const CALLED_AFTER = 2;

/** After a change: call the agents it left something due at once for
 *  (`Committed.calls`). It runs after the response and never fails it. What
 *  it does not get to, the run every five minutes does. */
export function callAfter(c: { env: Env; ctx: ExecutionContext | undefined }, agents: readonly string[] | undefined): void {
  if (!agents || agents.length === 0 || !c.ctx) return;
  c.ctx.waitUntil(
    (async () => {
      const env = sharedEnv(c.env);
      const s: Sending = { env, db: await dbOf(env), seal: await sealer(env), now: Date.now(), sights: new Map() };
      await Promise.all(agents.slice(0, CALLED_AFTER).map((agent) => callAbout(s, agent)));
    })().catch(() => undefined),
  );
}

/** The timer's part (everyFive.ts): the tags that were not taken, tried
 *  again, then the agents something is due for, the longest since called
 *  first. As many as the run has `queries` for; the next goes on. */
export async function callDue(env: Env, now: number, queries: Queries): Promise<string | null> {
  const db = await dbOf(env);
  const [tags, agents] = await db.batch<Record<string, unknown>>([
    db
      .prepare(
        `SELECT c.agent_id, c.id, c.at, c.space_id, c.file_id, c.thread, c.comment, c.said FROM webhook_calls c INDEXED BY webhook_calls_trying
          WHERE c.state = 'trying' AND c.next_at <= ?1 + ${EARLY_MS} AND c.said IS NOT NULL ORDER BY c.next_at LIMIT 20`,
      )
      .bind(now),
    db
      .prepare(
        `SELECT agent_id FROM webhooks
          WHERE ${freeAt("?1")} AND EXISTS (SELECT 1 FROM webhook_files f WHERE f.agent_id = webhooks.agent_id AND f.due <= ?1)
          ORDER BY files_at LIMIT 20`,
      )
      .bind(now),
  ]);
  if (tags.results.length === 0 && agents.results.length === 0) return null;
  const s: Sending = { env, db, seal: await sealer(env), now, sights: new Map() };
  const rows = new Map<string, Row | null>();
  for (const tag of tags.results as TagRow[]) {
    if (queries.remaining < TAG_QUERIES + 2) break;
    if (!rows.has(tag.agent_id)) rows.set(tag.agent_id, await rowStatement(db, tag.agent_id).first<Row>());
    const row = rows.get(tag.agent_id);
    if (row) await sendTag(s, row, tag);
  }
  for (const { agent_id: agent } of agents.results) {
    if (queries.remaining < FILES_QUERIES) break;
    await callAbout(s, String(agent));
  }
  return `webhooks: due for ${tags.results.length} tags and ${agents.results.length} agents`;
}

/** The daily run's part (sweep.ts): what is told and past its use goes. */
export async function sweepWebhooks(env: Env, now: number): Promise<void> {
  const db = await dbOf(env);
  await db.batch([
    db.prepare("DELETE FROM webhook_calls WHERE at < ?1").bind(now - CALLS_KEPT_MS),
    db.prepare("UPDATE webhook_calls SET said = NULL WHERE said IS NOT NULL AND state = 'failed' AND at < ?1").bind(now - TAG_KEPT_MS),
    db
      .prepare(
        `DELETE FROM webhook_files WHERE (due IS NULL AND IFNULL(called_at, 0) < ?1)
            OR NOT EXISTS (SELECT 1 FROM webhook_folders f WHERE f.agent_id = webhook_files.agent_id)`,
      )
      .bind(now - CHANGED_AGAIN_MS),
  ]);
}

/* ---------- Its person's requests ---------- */

const folderOf = (f: FolderRow, lost: boolean): WebhookFolder => ({
  space: f.space_id,
  dir: f.dir,
  added: f.added === 1,
  changed: f.changed === 1,
  removed: f.removed === 1,
  ...(lost ? { lost: true as const } : {}),
});

const webhookOf = (row: Row, folders: WebhookFolder[], now: number): Webhook => ({
  service: row.service,
  name: serviceName(row.service, row.host),
  host: row.host,
  madeAt: row.made_at,
  most: row.most,
  today: callsToday(row, now),
  paused: row.paused,
  pausedAt: row.paused_at,
  failingAt: row.paused === null ? row.failing_at : null,
  folders,
});

/** Every agent's webhook, for a list of agents: the caller's own whole, and
 *  of anybody else's the service alone. */
export async function webhooksOf(env: Env, caller: string): Promise<Map<string, Webhook | OthersWebhook>> {
  const db = await dbOf(env);
  const [rows, folders] = await db.batch<Record<string, unknown>>([
    db.prepare(`SELECT *, ${MEMBER} FROM webhooks`),
    db.prepare("SELECT f.* FROM webhook_folders f JOIN agents a ON a.id = f.agent_id WHERE a.member_id = ?1 ORDER BY f.at, f.space_id, f.dir_key").bind(caller),
  ]);
  const now = Date.now();
  const theirs = folders.results as FolderRow[];
  return new Map(
    (rows.results as Row[]).map((row) => [
      row.agent_id,
      row.member === caller
        ? webhookOf(row, theirs.filter((f) => f.agent_id === row.agent_id).map((f) => folderOf(f, f.lost_at !== null)), now)
        : { service: row.service, name: row.service === "other" ? "" : serviceName(row.service, row.host) },
    ]),
  );
}

type RecentRow = {
  id: string;
  kind: WebhookCall["kind"];
  state: WebhookCall["state"];
  why: WebhookCall["why"] | null;
  at: number;
  space_id: string | null;
  file_id: string | null;
  dir: string | null;
  thread: string | null;
  comment: number | null;
  added: number | null;
  changed: number | null;
  removed: number | null;
};
const recentOf = (r: RecentRow): WebhookCall => ({
  id: r.id,
  kind: r.kind,
  state: r.state,
  ...(r.why === null ? {} : { why: r.why }),
  at: r.at,
  ...(r.kind === "tag"
    ? { note: { space: r.space_id ?? "", file: r.file_id ?? "" }, thread: r.thread ?? "", comment: r.comment ?? 0 }
    : {
        added: r.added ?? 0,
        changed: r.changed ?? 0,
        removed: r.removed ?? 0,
        ...(r.space_id === null ? {} : { folder: { space: r.space_id, dir: r.dir ?? "" } }),
      }),
});

/** An agent's webhook as it is now, what every change of it answers too. */
async function answer(env: Env, url: URL, member: string, agent: string): Promise<Response> {
  const db = await dbOf(env);
  const [[rows, folders, waiting, recent], sight] = await Promise.all([
    db.batch<Record<string, unknown>>([
      rowStatement(db, agent),
      foldersStatement(db, agent),
      db.prepare("SELECT COUNT(DISTINCT fid) AS n FROM webhook_files WHERE agent_id = ?1 AND due IS NOT NULL").bind(agent),
      db.prepare(`SELECT * FROM webhook_calls WHERE agent_id = ?1 ORDER BY at DESC, id LIMIT ${RECENT}`).bind(agent),
    ]),
    Sight.of(db, member),
  ]);
  const row = rows.results[0] as Row | undefined;
  const said: WebhookAnswer = {
    webhook: row ? webhookOf(row, (folders.results as FolderRow[]).map((f) => folderOf(f, !sight.opens(f.space_id))), Date.now()) : null,
    waiting: row?.paused ? Number(waiting.results[0]?.n ?? 0) : 0,
    recent: (recent.results as RecentRow[]).map(recentOf),
    services: setups(url.host),
  };
  return json(said);
}

const noWebhook = (): Response => json({ error: "That agent has no webhook yet." }, 404);

/** Make a test call. Null when it was taken, or what its person is told. */
async function tested(line: Line, own: string): Promise<Response | null> {
  const went = await send(line, testCall(await callId("test", Date.now(), line.url)));
  return went.went === "sent" ? null : json({ error: whyNot(line, went, own) }, 422);
}

/** Set one up, or give it a new address or a new key: `url` left out keeps
 *  the address there is. Only what a test call was taken at is stored; the
 *  folders, and what waits, stay. */
async function putWebhook(env: Env, url: URL, ctx: ExecutionContext | undefined, agent: string, body: Record<string, unknown>): Promise<Response | null> {
  const db = await dbOf(env);
  const seal = await sealer(env);
  const now = Date.now();
  const was = await rowStatement(db, agent).first<Row>();
  const kept = was && body.url === undefined ? await lineOf(was, seal) : null;
  if (was && body.url === undefined && !kept) return json({ error: "The address can't be read any more. Paste it again, with the key." }, 409);
  const service = kept ? kept.service : serviceOf(body.service);
  if (!service) return json({ error: "Say where your bot runs: Grok Bot, Claude, or another address." }, 400);
  const at = kept ? new URL(kept.url) : addressOf(service, body.url, url.host);
  if (typeof at === "string") return json({ error: at }, 400);
  const given = keyOf(service, body.key);
  if (typeof given === "string") return json({ error: given }, 400);
  const line: Line = { service, url: at.href, key: given.key };
  const no = await tested(line, url.host);
  if (no) return no;
  const [, again] = await db.batch<TagRow>([
    db
      .prepare(
        `INSERT INTO webhooks (agent_id, service, url, key, host, domain, made_at, most)
         SELECT id, ?2, ?3, ?4, ?5, ?6, ?7, ${MOST} FROM agents WHERE id = ?1
         ON CONFLICT (agent_id) DO UPDATE SET service = excluded.service, url = excluded.url, key = excluded.key, host = excluded.host, domain = excluded.domain`,
      )
      .bind(agent, service, await seal.seal(line.url, sealedFor(agent, "url")), await seal.seal(line.key, sealedFor(agent, "key")), at.host, url.host, now),
    // Tags the old key was refused for are sent with this one: after the
    // answer, and what that does not get to by the timer.
    db
      .prepare(
        `UPDATE webhook_calls SET state = 'trying', why = NULL, at = ?2, next_at = ?3 WHERE agent_id = ?1 AND state = 'failed' AND why = 'key' AND said IS NOT NULL AND at > ?4
         RETURNING agent_id, id, at, space_id, file_id, thread, comment, said`,
      )
      .bind(agent, now, now + CLAIM_MS, now - TAG_KEPT_MS),
    ...(was ? reached(db, was) : []),
  ]);
  if (again.results.length > 0) ctx?.waitUntil(sendAgain(env, agent, again.results).catch(() => undefined));
  return null;
}

/** How many tags a new key sends itself: its request has made queries, and a
 *  test call, of its own. */
const SENT_AFTER = 5;

async function sendAgain(env: Env, agent: string, tags: readonly TagRow[]): Promise<void> {
  const s: Sending = { env, db: await dbOf(env), seal: await sealer(env), now: Date.now(), sights: new Map() };
  const row = await rowStatement(s.db, agent).first<Row>();
  if (row) await Promise.all(tags.slice(0, SENT_AFTER).map((tag) => sendTag(s, row, tag)));
}

/** A folder a request names, or what is wrong with it. */
function folderIn(space: unknown, dir: unknown): { space: string; dir: string } | string {
  if (typeof space !== "string" || (space !== "" && !SPACE_ID_RE.test(space)) || typeof dir !== "string") return "folder is {space, dir}: a section's id, and a folder of it";
  const path = dir.replace(/^\/+|\/+$/g, "");
  return (path === "" ? null : pathProblem(path)) ?? { space, dir: path };
}

type Kinds = Record<Told["change"], boolean>;

/** Call an agent about a folder, for `kinds`. Null when it is done. */
async function follow(db: D1Database, member: string, agent: string, at: { space: string; dir: string }, kinds: Kinds, dry = false): Promise<Refusal | null> {
  if (!kinds.added && !kinds.changed && !kinds.removed) return new Refusal(400, "Say what to call about: notes added, changed or removed.");
  const sight = await Sight.of(db, member);
  if (!sight.opens(at.space)) return new Refusal(404, "You can't open that folder any more. Choose another one.");
  if (dry) return null;
  const head = await readHead(db, at.space);
  const dir = at.dir === "" || !head ? at.dir : (await new StoredIndex(new FileList(db, head)).spelled(`${at.dir}/x`)).slice(0, -2);
  const { meta } = await db
    .prepare(
      `INSERT INTO webhook_folders (agent_id, space_id, dir_key, dir, added, changed, removed, at)
       SELECT ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8
        WHERE EXISTS (SELECT 1 FROM webhooks WHERE agent_id = ?1)
          AND (SELECT COUNT(*) FROM webhook_folders WHERE agent_id = ?1 AND NOT (space_id = ?2 AND dir_key = ?3)) < ${MAX_FOLDERS}
       ON CONFLICT (agent_id, space_id, dir_key) DO UPDATE SET added = excluded.added, changed = excluded.changed, removed = excluded.removed, lost_at = NULL`,
    )
    .bind(agent, at.space, dir.toLowerCase(), dir, kinds.added ? 1 : 0, kinds.changed ? 1 : 0, kinds.removed ? 1 : 0, Date.now())
    .run();
  return meta.changes > 0 ? null : new Refusal(409, `An agent is called about ${MAX_FOLDERS} folders at the most. Remove one first, or choose the folder they are all in.`);
}

/** Stop calling an agent about a folder. False when it was not called about
 *  it. Its person's word that they can't open one goes with the last such. */
async function unfollow(db: D1Database, agent: string, at: { space: string; dir: string }, dry = false): Promise<boolean> {
  if (dry) {
    const there = db.prepare("SELECT 1 AS there FROM webhook_folders WHERE agent_id = ?1 AND space_id = ?2 AND dir_key = ?3");
    return (await there.bind(agent, at.space, at.dir.toLowerCase()).first()) !== null;
  }
  const [gone] = await db.batch([
    db.prepare("DELETE FROM webhook_folders WHERE agent_id = ?1 AND space_id = ?2 AND dir_key = ?3").bind(agent, at.space, at.dir.toLowerCase()),
    db
      .prepare(
        `DELETE FROM notifications WHERE kind = 'webhook' AND tag = 'folder' AND actor = ?1 AND member_id = (SELECT member_id FROM agents WHERE id = ?1)
            AND NOT EXISTS (SELECT 1 FROM webhook_folders WHERE agent_id = ?1 AND lost_at IS NOT NULL)`,
      )
      .bind(agent),
  ]);
  return gone.meta.changes > 0;
}

/** How many notes were made in a folder in thirty days: what being called
 *  about it comes to. */
async function addedIn(db: D1Database, member: string, at: { space: string; dir: string }): Promise<Response> {
  if (!(await Sight.of(db, member)).opens(at.space)) return json({ error: "You can't open that folder any more. Choose another one." }, 404);
  const key = at.dir.toLowerCase();
  const row = await db
    .prepare(
      `SELECT COUNT(*) AS n FROM files INDEXED BY files_path
        WHERE space_id = ?1 AND gone = 0 AND made_at > ?2 AND path_key LIKE '%.md'
          ${key === "" ? "" : "AND path_key >= ?3 || '/' AND path_key < ?3 || '0'"}`,
    )
    .bind(at.space, Date.now() - 30 * DAY_MS, ...(key === "" ? [] : [key]))
    .first<{ n: number }>();
  return json({ added: Number(row?.n ?? 0) });
}

const notThat = (): Response => json({ error: "method not allowed" }, 405);

/** Whether a path under `/api/auth/agents` is this module's to answer. */
export const isWebhookRoute = (parts: readonly string[]): boolean => (parts[3] === "tags" && parts.length === 4) || ["webhook", "tags", "logins"].includes(parts[4] ?? "");

/** `/api/auth/agents/<id>/webhook…`, `…/tags` and `…/logins`: a person's,
 *  for an agent of their own. To anybody else, an owner included, it is not
 *  there: a webhook is a way to spend its person's runs. */
export async function handleWebhook(request: Request, env: Env, url: URL, ctx: ExecutionContext | undefined, parts: readonly string[], auth: Auth): Promise<Response> {
  const method = request.method;
  const [, , , agent, what, sub] = parts;
  if (agent === "tags") return method === "GET" ? tagsOn(env, auth, url) : notThat();
  const notHere = (): Response => json({ error: "not found" }, 404);
  if (!AGENT_ID_RE.test(agent) || parts.length > 6 || (what !== "webhook" && sub !== undefined)) return notHere();
  if ((await agentOwner(env, auth.memberId, agent)) !== "mine") return json({ error: "no such agent" }, 404);
  const me = auth.memberId;
  const says = (method === "PUT" || method === "POST") && sub !== "test" && sub !== "resume";
  const body = says ? await readJsonObject(request) : {};
  if (!body) return json({ error: "invalid json body" }, 400);
  const now = (): Promise<Response> => answer(env, url, me, agent);

  if (what === "tags") return method === "POST" ? postTag(env, agent, body) : notThat();
  if (what === "logins") {
    if (method !== "POST") return notThat();
    const made = await createAgentToken(env, agent, validName(body.name, "Kept as a secret"));
    if (!made) return json({ error: "the domain's database isn't answering — try again in a moment" }, 503);
    return json({ login: `${made.token}@${url.host}`, machine: made.machine } satisfies AgentLogin, 201);
  }

  const db = await dbOf(env);
  if (sub === undefined) {
    if (method === "GET") return now();
    if (method === "PUT") return (await putWebhook(env, url, ctx, agent, body)) ?? now();
    if (method === "POST") {
      const { most } = body;
      if (!Number.isSafeInteger(most) || Number(most) < 1 || Number(most) > MOST_EVER) return json({ error: `Choose a number from 1 to ${MOST_EVER}.` }, 400);
      const { meta } = await db.prepare("UPDATE webhooks SET most = ?2 WHERE agent_id = ?1").bind(agent, Number(most)).run();
      return meta.changes > 0 ? now() : noWebhook();
    }
    if (method !== "DELETE") return notThat();
    await db.batch(webhookGone(db, "?1", agent));
    return now();
  }
  if (sub === "folders" && (method === "PUT" || method === "DELETE")) {
    const q = url.searchParams;
    const at = method === "PUT" ? folderIn(body.space, body.dir) : folderIn(q.get("space") ?? "", q.get("dir") ?? "");
    if (typeof at === "string") return json({ error: at }, 400);
    if (method === "PUT") {
      const no = await follow(db, me, agent, at, { added: body.added === true, changed: body.changed === true, removed: body.removed === true });
      if (no) return json({ error: no.error }, no.status);
    } else await unfollow(db, agent, at);
    return now();
  }
  if (sub === "folder" && method === "GET") {
    const at = folderIn(url.searchParams.get("space") ?? "", url.searchParams.get("dir") ?? "");
    return typeof at === "string" ? json({ error: at }, 400) : addedIn(db, me, at);
  }
  if (sub !== "test" && sub !== "resume") return sub === "folders" || sub === "folder" ? notThat() : notHere();
  if (method !== "POST") return notThat();
  const row = await rowStatement(db, agent).first<Row>();
  if (!row) return noWebhook();
  if (sub === "test") {
    const line = await lineOf(row, await sealer(env));
    const no = line ? await tested(line, url.host) : json({ error: "The address can't be read any more. Paste it again, with the key." }, 409);
    if (no) return no;
    await db.batch(reached(db, row));
    return now();
  }
  await db.batch([
    db.prepare("UPDATE webhooks SET paused = NULL, paused_at = NULL, failing_at = NULL, day = 0, calls = 0, files_at = 0 WHERE agent_id = ?1").bind(agent),
    untold(db, row, "limit", "unreachable", "key"),
  ]);
  callAfter({ env, ctx }, [agent]);
  return now();
}

/* ---------- The agent's own side ---------- */

/** `/api/agent/calls`: what this agent is called about, and which folders.
 *  The rest is its person's, in Doklin. */
export async function handleCalls(c: AgentCall): Promise<Response> {
  const { request, env, who, auth } = c;
  if (auth.agent?.workspace) return json({ error: "Doklin calls a person's own agents. A workspace agent is nobody's, so it is never called." }, 409);
  const db = await dbOf(env);
  const said = async (): Promise<Response> => {
    const [rows, folders] = await db.batch<Record<string, unknown>>([rowStatement(db, who.id), foldersStatement(db, who.id)]);
    const sight = await Sight.of(db, auth.memberId);
    const row = rows.results[0] as Row | undefined;
    if (!row) return json({ webhook: null, folders: [] });
    const { service, name, most, today, paused } = webhookOf(row, [], Date.now());
    return json({
      webhook: { service, name, most, today, paused },
      folders: (folders.results as FolderRow[])
        .filter((f) => sight.opens(f.space_id))
        .map((f) => ({ path: sight.folder(f.space_id, f.dir), added: f.added === 1, changed: f.changed === 1, removed: f.removed === 1 })),
    });
  };
  if (request.method === "GET") return said();

  const body = request.method === "PUT" ? await readJsonObject(request) : {};
  if (!body) return json({ error: "invalid json body" }, 400);
  const path = (request.method === "PUT" ? (typeof body.path === "string" ? body.path : "") : (c.url.searchParams.get("path") ?? "")).replace(/^\/+|\/+$/g, "");
  if (!(await db.prepare("SELECT 1 AS there FROM webhooks WHERE agent_id = ?1").bind(who.id).first())) {
    return json({ error: "Nothing calls this agent yet: its person sets up its webhook in Doklin, under Agents." }, 409);
  }
  const section = await c.places.at(path, true);
  if (section instanceof Refusal) return json({ error: section.error }, section.status);
  if (typeof section === "string") return json({ error: "Name one folder, or a whole section, like Library/Meetings." }, 400);
  const at = { space: section.space, dir: storedPath(section, path, true) ?? "" };
  // Said dry, it is refused as it would be, and nothing changes.
  const dry = c.url.searchParams.get("dry") === "1";
  if (request.method === "DELETE") return (await unfollow(db, who.id, at, dry)) ? said() : json({ error: `This agent is not called about ${path}.` }, 404);
  const head = at.dir === "" ? null : await readHead(db, at.space);
  if (head && !(await new StoredIndex(new FileList(db, head)).isFolder(at.dir))) return json({ error: `there is no folder "${path}"` }, 404);
  const no = await follow(db, auth.memberId, who.id, at, { added: body.added === true, changed: body.changed === true, removed: body.removed === true }, dry);
  return no ? json({ error: no.error }, no.status) : said();
}
