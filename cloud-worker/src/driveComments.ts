// Comments on a Drive file (docs/drive-plan.md, *Comments*): threads on the
// whole file, each a comment that begins it and the replies to it, in D1
// (`drive_comments`) and nowhere else. Anyone who can open the file reads,
// writes, resolves and removes one, as with a document's.
//
//   GET    D/files/<id>/comments  {threads: [thread]}: oldest thread first, each comment
//                                 with `people`, whom its @ names mean, absent when none
//   POST   D/files/<id>/comments  {body, thread?, people?: [{name, id}]} → 201 {thread, comment,
//                                 version, mentions?, newMentions?, notMentions?}
//   POST   D/comments/<thread>    {resolved: boolean} → {thread}
//   DELETE D/comments/<thread>    {removed: <thread>}: the thread and every comment of it
//
// An agent's routes (agentDrive.ts) are these by path.
//
// A thread is the id of the comment that began it; `resolved_*` are on that
// comment. Each comment keeps the number of the file's current version when
// it was written; a thread says its first comment's. A comment's mentions are
// its own (`people`): whom each `@` name means, by the rule of a comment on a
// document (`commentPeople`, agentPeople.ts). Whom it newly mentions is told
// in the batch that writes it (`tellOfFile`, notifications.ts).
//
// A file in Recently deleted has no comments to read or write: 404, as for a
// file that is not there. Its comments stay with it, move with it to another
// section (driveMoves.ts) and are removed when it is purged (driveSweep.ts).
// Every read of a file's comments names `drive_comments_thread`.

import { commentPeople, type MeantName } from "./agentPeople";
import { AGAIN_MS } from "./changes";
import { Refusal } from "./commit";
import { randomHex } from "./crypto";
import { driveFailed, fileById, notFound, type DriveCaller, type DriveSection, type FileRow } from "./driveFiles";
import { DRIVE_COMMENT_ID_RE, MEMBER_ID_RE } from "./layout";
import { DRIVE_COMMENT_CHARS } from "./limits";
import { listDirectory } from "./members";
import { tellOfFile, toldOfFile, wouldTellOfFile } from "./notifications";
import type { Env } from "./env";
import type { Told } from "./push";
import type { DirectoryEntry, DriveCommented, DriveThread } from "./wire";

export const newCommentId = (): string => `c-${randomHex(6)}`;

type CommentRow = {
  id: string;
  file: string;
  thread: string;
  n: number;
  by_id: string;
  at: number;
  body: string;
  people: string;
  resolved_at: number | null;
  resolved_by: string | null;
};

const COLS = "id, file, thread, n, by_id, at, body, people, resolved_at, resolved_by";

/** A file's comments, by its section and id, as ?1 and ?2. */
const FILE_ROWS = `SELECT ${COLS} FROM drive_comments INDEXED BY drive_comments_thread WHERE space_id = ?1 AND file = ?2`;

/** Whom a comment's names mean, as kept with it: `[{name, id}]`, the name
 *  folded as `@` lists fold it. What is not that is passed over. */
function peopleRead(raw: string | null): MeantName[] {
  try {
    return pickedOf(JSON.parse(raw ?? "[]"));
  } catch {
    return [];
  }
}

/** The comments of the threads in `rows`, as threads: oldest first, each with
 *  its comments oldest first. */
function threadsOf(rows: readonly CommentRow[]): DriveThread[] {
  const order = (a: CommentRow, b: CommentRow): number => a.at - b.at || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
  const by = new Map<string, CommentRow[]>();
  for (const r of rows) by.set(r.thread, [...(by.get(r.thread) ?? []), r]);
  const threads: { head: CommentRow; thread: DriveThread }[] = [];
  for (const [id, some] of by) {
    const head = some.find((r) => r.id === id);
    // A reply whose thread is gone is no thread.
    if (!head) continue;
    const comments = [...some].sort(order);
    threads.push({
      head,
      thread: {
        id,
        version: Number(head.n),
        ...(head.resolved_at === null ? {} : { resolved: { by: head.resolved_by ?? "", at: Number(head.resolved_at) } }),
        comments: comments.map((c) => {
          const people = peopleRead(c.people);
          return { id: c.id, by: c.by_id, at: Number(c.at), body: c.body, ...(people.length > 0 ? { people } : {}) };
        }),
      },
    });
  }
  return threads.sort((a, b) => order(a.head, b.head)).map((t) => t.thread);
}

/** A file of the section that is not deleted, or the one 404. */
async function liveFile(db: D1Database, section: DriveSection, caller: DriveCaller, id: string): Promise<FileRow | Refusal> {
  if (section.file !== undefined && section.file !== id) return notFound();
  const file = await fileById(db, section, caller, id);
  return file && file.deleted_at === null ? file : notFound();
}

/** A file's comment threads, oldest first. */
export async function listThreads(db: D1Database, section: DriveSection, caller: DriveCaller, id: string): Promise<{ file: FileRow; threads: DriveThread[] } | Refusal> {
  const file = await liveFile(db, section, caller, id);
  if (file instanceof Refusal) return file;
  const { results } = await db.prepare(`${FILE_ROWS} ORDER BY thread, at`).bind(section.space, id).all<CommentRow>();
  return { file, threads: threadsOf(results) };
}

/** One thread of a file, oldest comment first, as ?1, ?2 and ?3. */
const THREAD_ROWS = `${FILE_ROWS} AND thread = ?3 ORDER BY at`;

/** A thread by its id: the comment that began it and its file, which the
 *  caller can open and is not deleted. */
async function threadHead(
  db: D1Database,
  section: DriveSection,
  caller: DriveCaller,
  thread: string,
  onFile?: string,
): Promise<{ head: CommentRow; file: FileRow } | Refusal> {
  if (!DRIVE_COMMENT_ID_RE.test(thread)) return notFound();
  const head = await db.prepare(`SELECT ${COLS} FROM drive_comments WHERE space_id = ?1 AND id = ?2`).bind(section.space, thread).first<CommentRow>();
  if (!head || head.thread !== head.id || (onFile !== undefined && head.file !== onFile)) return notFound();
  const file = await liveFile(db, section, caller, head.file);
  return file instanceof Refusal ? file : { head, file };
}

/* ---------- Writing ---------- */

/** What a comment's body is refused for, or null. */
export function bodyProblem(body: unknown): Refusal | null {
  if (typeof body !== "string" || body.trim() === "") return new Refusal(400, "A comment needs something to say.");
  const chars = [...body].length;
  if (chars > DRIVE_COMMENT_CHARS) {
    return new Refusal(
      400,
      `A comment is at most ${DRIVE_COMMENT_CHARS.toLocaleString("en-US")} characters; this one has ${chars.toLocaleString("en-US")}.`,
    );
  }
  return null;
}

/** The people an app's `@` list picked, as a body says them: `[{name, id}]`,
 *  a member id each. What is not that is nobody, passed over. */
export function pickedOf(raw: unknown): MeantName[] {
  if (!Array.isArray(raw)) return [];
  return raw.slice(0, 50).flatMap((p: unknown) => {
    const { name, id } = (p ?? {}) as { name?: unknown; id?: unknown };
    return typeof name === "string" && typeof id === "string" && MEMBER_ID_RE.test(id) ? [{ name, id }] : [];
  });
}

/** A comment to write: its words, the thread it answers (none: it begins
 *  one), and whom an app's `@` list picked. */
export type CommentAsk = { body: unknown; thread?: unknown; people: readonly MeantName[] };

/** What a dry run says would be written: the thread it answers, the
 *  version it would be on, and whom it would mention and tell. */
export type WouldComment = Omit<DriveCommented, "thread" | "comment"> & { thread?: string };

export type Written =
  | {
      /** What the route answers. */
      answer: DriveCommented;
      /** The rows that told whom it mentions, for the phones (`pushAfter`). */
      told: Told | null;
    }
  | { dry: true; answer: WouldComment };

/**
 * Write a comment on a file: a new thread, or a reply to one of its threads.
 * The comment and the notifications of whom it newly mentions are one batch.
 * `again`: the request was sent again (`x-doklin-again`), and the same
 * writer's same words, within `AGAIN_MS`, as the last comment of the thread
 * it answers — or the one comment of a new thread — are that comment,
 * answered as said and not written twice.
 */
export async function writeComment(
  env: Env,
  db: D1Database,
  section: DriveSection,
  caller: DriveCaller,
  id: string,
  ask: CommentAsk,
  opts: { again: boolean; dry?: boolean },
  now = Date.now(),
): Promise<Written | Refusal> {
  const problem = bodyProblem(ask.body);
  if (problem) return problem;
  const body = ask.body as string;
  let thread: string | null = null;
  if (ask.thread !== undefined && ask.thread !== null && ask.thread !== "") {
    if (typeof ask.thread !== "string" || !DRIVE_COMMENT_ID_RE.test(ask.thread)) return notFound();
    thread = ask.thread;
  }
  const file = await liveFile(db, section, caller, id);
  if (file instanceof Refusal) return file;
  const rows = thread === null ? null : (await db.prepare(THREAD_ROWS).bind(section.space, id, thread).all<CommentRow>()).results;
  if (rows !== null && !rows.some((r) => r.id === thread)) return notFound();

  let everyone: Promise<DirectoryEntry[] | null> | undefined;
  const directory = (): Promise<DirectoryEntry[] | null> => (everyone ??= listDirectory(env));
  const mention = (people: readonly string[]) => ({ space: section.space, file: id, actor: caller.id, writer: caller.person, people });

  if (opts.again && !opts.dry) {
    const said = await saidAgain(db, section, caller, id, rows, body, now);
    if (said) {
      const people = await commentPeople(directory, body, JSON.parse(said.people) as MeantName[]);
      const told = await toldSince(db, mention(people.mentioned), said.at);
      return { answer: { thread: said.thread, comment: said.id, version: Number(said.n), ...people.answer(told) }, told: null };
    }
  }

  const people = await commentPeople(directory, body, ask.people);
  if (opts.dry) {
    const told = await wouldTellOfFile(db, mention(people.mentioned));
    return { dry: true, answer: { ...(thread === null ? {} : { thread }), version: file.n, ...people.answer(told) } };
  }

  const comment = newCommentId();
  const tell = tellOfFile(db, mention(people.mentioned), now);
  let results: D1Result[];
  try {
    results = await db.batch([
      // The file is still there, and so is the thread it answers.
      db
        .prepare(
          `INSERT INTO guard_fail (stale)
           SELECT 1 WHERE NOT EXISTS (SELECT 1 FROM drive_files WHERE space_id = ?1 AND id = ?2 AND deleted_at IS NULL)
                       OR (?3 IS NOT NULL AND NOT EXISTS (SELECT 1 FROM drive_comments WHERE space_id = ?1 AND id = ?3))`,
        )
        .bind(section.space, id, thread),
      db
        .prepare(
          `INSERT INTO drive_comments (space_id, id, file, thread, n, by_id, at, body, people)
           SELECT ?1, ?3, ?2, ?4, f.n, ?5, ?6, ?7, ?8 FROM drive_files f WHERE f.space_id = ?1 AND f.id = ?2
           RETURNING n`,
        )
        .bind(section.space, id, comment, thread ?? comment, caller.id, now, body, JSON.stringify(people.records)),
      ...tell,
    ]);
  } catch (e) {
    if (driveFailed(e) === "stale") return notFound();
    throw e;
  }
  const version = Number((results[1]?.results?.[0] as { n?: unknown } | undefined)?.n ?? file.n);
  const told = toldOfFile(results.slice(2));
  return {
    answer: { thread: thread ?? comment, comment, version, ...people.answer(told.people) },
    told: told.ids.length > 0 ? { actor: caller.id, ids: told.ids } : null,
  };
}

/** The comment a request sent again wrote, if it did: the caller's same
 *  words within `AGAIN_MS`, the last of the thread (`rows`), or the one
 *  comment of a thread of the file. */
async function saidAgain(
  db: D1Database,
  section: DriveSection,
  caller: DriveCaller,
  id: string,
  rows: readonly CommentRow[] | null,
  body: string,
  now: number,
): Promise<CommentRow | null> {
  const same = (r: CommentRow | undefined): r is CommentRow => r !== undefined && r.by_id === caller.id && r.body === body && r.at >= now - AGAIN_MS;
  if (rows !== null) {
    const last = [...rows].sort((a, b) => a.at - b.at || (a.id < b.id ? -1 : 1)).at(-1);
    return same(last) ? last : null;
  }
  const alone = await db
    .prepare(
      `SELECT ${COLS} FROM drive_comments AS t INDEXED BY drive_comments_thread
        WHERE t.space_id = ?1 AND t.file = ?2 AND t.id = t.thread AND t.by_id = ?3 AND t.at >= ?4 AND t.body = ?5
          AND NOT EXISTS (SELECT 1 FROM drive_comments r INDEXED BY drive_comments_thread
                           WHERE r.space_id = ?1 AND r.file = ?2 AND r.thread = t.id AND r.id <> t.id)
        ORDER BY t.at DESC LIMIT 1`,
    )
    .bind(section.space, id, caller.id, now - AGAIN_MS, body)
    .first<CommentRow>();
  return same(alone ?? undefined) ? alone : null;
}

/** Who of a comment's people was told of it: a mention of the file by its
 *  writer at or after the comment's time. */
async function toldSince(db: D1Database, m: { file: string; actor: string; people: readonly string[] }, at: number): Promise<string[]> {
  if (m.people.length === 0) return [];
  const { results } = await db
    .prepare(
      `SELECT DISTINCT member_id FROM notifications
        WHERE member_id IN (SELECT value FROM json_each(?1)) AND kind = 'mention' AND actor = ?2 AND file_id = ?3 AND at >= ?4`,
    )
    .bind(JSON.stringify(m.people), m.actor, m.file, at)
    .all<{ member_id: string }>();
  return results.map((r) => r.member_id);
}

/* ---------- Resolving and removing ---------- */

/** One thread as it is, read by its file's index. */
async function readThread(db: D1Database, section: DriveSection, file: string, thread: string): Promise<DriveThread | null> {
  const { results } = await db.prepare(THREAD_ROWS).bind(section.space, file, thread).all<CommentRow>();
  return threadsOf(results)[0] ?? null;
}

/**
 * Mark a thread resolved, or not. Says what is to be so: a thread resolved
 * already keeps who resolved it and when, and the answer is the same every
 * time it is asked. A dry run answers the thread as it would be. `onFile`:
 * the file it must be on, as an agent names it by the file's path.
 */
export async function resolveThread(
  db: D1Database,
  section: DriveSection,
  caller: DriveCaller,
  thread: string,
  resolved: boolean,
  opts: { dry?: boolean; onFile?: string } = {},
  now = Date.now(),
): Promise<{ thread: DriveThread; file: FileRow } | Refusal> {
  const found = await threadHead(db, section, caller, thread, opts.onFile);
  if (found instanceof Refusal) return found;
  if (opts.dry) {
    const as = await readThread(db, section, found.file.id, thread);
    if (!as) return notFound();
    const { resolved: was, ...rest } = as;
    return {
      file: found.file,
      thread: resolved ? { ...rest, resolved: was ?? { by: caller.id, at: now } } : rest,
    };
  }
  const set = resolved
    ? db
        .prepare("UPDATE drive_comments SET resolved_at = ?3, resolved_by = ?4 WHERE space_id = ?1 AND id = ?2 AND resolved_at IS NULL")
        .bind(section.space, thread, now, caller.id)
    : db.prepare("UPDATE drive_comments SET resolved_at = NULL, resolved_by = NULL WHERE space_id = ?1 AND id = ?2").bind(section.space, thread);
  const [, read] = await db.batch<CommentRow>([set, db.prepare(THREAD_ROWS).bind(section.space, found.file.id, thread)]);
  const as = threadsOf(read.results)[0];
  return as ? { thread: as, file: found.file } : notFound();
}

/** Remove a thread and every comment of it. Answers the thread's id; a
 *  thread that is not there is 404. */
export async function removeThread(db: D1Database, section: DriveSection, caller: DriveCaller, thread: string): Promise<{ removed: string } | Refusal> {
  const found = await threadHead(db, section, caller, thread);
  if (found instanceof Refusal) return found;
  await db
    .prepare("DELETE FROM drive_comments INDEXED BY drive_comments_thread WHERE space_id = ?1 AND file = ?2 AND thread = ?3")
    .bind(section.space, found.file.id, thread)
    .run();
  return { removed: thread };
}

/** The ids a thread's people are named by: its writers and who resolved it. */
export const peopleOf = (threads: readonly DriveThread[]): string[] =>
  threads.flatMap((t) => [...t.comments.map((c) => c.by), ...(t.resolved ? [t.resolved.by] : [])]);
