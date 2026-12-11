// The moves a browser or an agent asked for, noted before each is stored.
//
// A move is two pieces of work: the move itself (one write of the file list,
// or a few between sections) and the links around it, written after it in rounds
// (linkRewrite.ts). Cloudflare can stop a request between the two — on
// Workers Free past 10 ms of CPU — and its asker is answered nothing but
// Cloudflare's error page. It sends the same move again, and by then
// nothing is at `from`. So a move is noted here first, in its change's last
// step before the file list is stored (`commit`'s `before`), and the note
// says three things:
//
//   · That this mover made it. The same move from the same mover, asked
//     again within `KEPT_MS`, is answered with what the move answered and a
//     round of its links — never "there is nothing at …" (`madeBefore`),
//     while what moved is still where it went.
//   · Where its links are. Each round says how many are left and where the
//     next starts (`settleMove`, from `rewriteLinks`): the move asked again
//     goes on from there, and once none are left it writes none.
//   · What was not finished of a move between sections: the pages taken
//     out of where it was and not yet carried to where it is (`pages`).
//
// A note is the database's and nobody's to read: an asker learns of one only
// as the answer to its own move sent again. Best effort, all of it — a move
// is made whether or not its note could be written, and is then a move as
// it was before notes.

import type { MoveNotes } from "./changes";
import type { Env } from "./env";
import type { PublicEntry } from "./manifest";
import { withDb } from "./schema";
import type { LinksAnswer } from "./wire";

/** How long a note answers the same move asked again. */
export const KEPT_MS = 24 * 60 * 60 * 1000;

/** One end of a noted move: a section, and the path there as it stores it —
 *  a document's without its extension. */
export type NotedEnd = { space: string; path: string };

/** A move as it is noted. */
export type Noted = {
  kind: "document" | "folder";
  from: NotedEnd;
  to: NotedEnd;
  /** Who moved it: what the change was signed with. */
  by: string;
  /** What the move answered, links aside. */
  answer: Record<string, unknown>;
};

/** A note as it is read back. */
export type NoteRow = Noted & {
  /** Where the next round of its links starts; none when at the start. */
  after: string | null;
  /** No link is left to write. */
  done: boolean;
  /** The pages of a move between sections not yet where it went. */
  pages: [string, PublicEntry][] | null;
};

const key = (path: string): string => path.toLowerCase();

/** Note a move about to be stored. A later move to the same place takes its place. */
export async function noteMove(env: Env, moved: Noted, now = Date.now()): Promise<void> {
  await withDb(env, (db) =>
    db
      .prepare(
        `INSERT OR REPLACE INTO moves (to_space, to_key, to_path, from_space, from_key, from_path, kind, by, answer, pages, at, after, done)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, NULL, 0)`,
      )
      .bind(
        moved.to.space,
        key(moved.to.path),
        moved.to.path,
        moved.from.space,
        key(moved.from.path),
        moved.from.path,
        moved.kind,
        moved.by,
        JSON.stringify(moved.answer),
        now,
      )
      .run(),
  );
}

/** Say which pages a move between sections took out of where it was, before
 *  they are carried to where it went (null: carried). */
export async function notePages(env: Env, to: NotedEnd, pages: readonly [string, PublicEntry][] | null): Promise<void> {
  await withDb(env, (db) =>
    db
      .prepare("UPDATE moves SET pages = ? WHERE to_space = ? AND to_key = ?")
      .bind(pages === null ? null : JSON.stringify(pages), to.space, key(to.path))
      .run(),
  );
}

/** What a move notes of itself, by whoever made it (`by`): `ends` says
 *  where its answer's paths are, as their sections store them. Within a
 *  section `landing` is the whole of it, its write's `before`. */
export function moveNotes(env: Env, by: string, ends: (answer: Record<string, unknown>) => Pick<Noted, "kind" | "from" | "to">): MoveNotes {
  return {
    landing: (answer) => noteMove(env, { ...ends(answer), by, answer }),
    pages: (answer, pages) => notePages(env, ends(answer).to, pages),
  };
}

/** Where the links of the move to `to` are after a round: done once none are
 *  left, else where the next round starts. Notes a day old go. */
export async function settleMove(env: Env, to: NotedEnd, round: LinksAnswer, now = Date.now()): Promise<void> {
  if (round.left === null) return;
  await withDb(env, (db) =>
    db.batch([
      round.left === 0
        ? db.prepare("UPDATE moves SET done = 1, after = NULL WHERE to_space = ? AND to_key = ?").bind(to.space, key(to.path))
        : db.prepare("UPDATE moves SET after = ? WHERE to_space = ? AND to_key = ? AND done = 0").bind(round.next ?? null, to.space, key(to.path)),
      db.prepare("DELETE FROM moves WHERE at < ?").bind(now - KEPT_MS),
    ]),
  );
}

type Row = {
  to_space: string;
  to_path: string;
  from_space: string;
  from_path: string;
  kind: string;
  by: string;
  answer: string;
  pages: string | null;
  after: string | null;
  done: number;
};

function rowOf(r: Row): NoteRow | null {
  try {
    const answer: unknown = JSON.parse(r.answer);
    const pages: unknown = r.pages === null ? null : JSON.parse(r.pages);
    if (answer === null || typeof answer !== "object" || (r.kind !== "document" && r.kind !== "folder")) return null;
    return {
      kind: r.kind,
      from: { space: r.from_space, path: r.from_path },
      to: { space: r.to_space, path: r.to_path },
      by: r.by,
      answer: answer as Record<string, unknown>,
      after: r.after,
      done: Number(r.done) === 1,
      pages: Array.isArray(pages) ? (pages as [string, PublicEntry][]) : null,
    };
  } catch {
    return null;
  }
}

/** The latest move `by` made from any of `from` (a path, as the section
 *  stores it, and what else it may have been called: a document named with
 *  its extension is noted without it) in the last `KEPT_MS`: what the same
 *  move asked again is. Null when there is none, or no database. */
export async function madeBefore(env: Env, by: string, space: string, from: readonly string[], now = Date.now()): Promise<NoteRow | null> {
  const keys = [...new Set(from.map(key))];
  if (keys.length === 0) return null;
  const row = await withDb(env, (db) =>
    db
      .prepare(
        `SELECT * FROM moves WHERE from_space = ? AND from_key IN (${keys.map(() => "?").join(", ")}) AND by = ? AND at >= ?
          ORDER BY at DESC LIMIT 1`,
      )
      .bind(space, ...keys, by, now - KEPT_MS)
      .first<Row>(),
  );
  return row ? rowOf(row) : null;
}
