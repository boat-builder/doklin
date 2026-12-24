// What an agent is called about, kept as it happens: the notes a change
// adds, changes and removes in a folder its person chose
// (docs/cloud-people-agents.md, *Webhooks*).
//
// It is written in the change's own batch (files.ts), so nothing that
// happened is missed and nothing that did not is told. For a note, a row per
// agent (`webhook_files`): where it was before the first thing that has not
// been told, and where the last one left it. What is told is the difference
// when a call is made (webhooks.ts), so a note made and deleted in between,
// or moved out and back, is nothing at all.
//
// Only what a person did in Doklin counts, and what an integration brought
// in. An agent's write calls no agent, whoever it belongs to, so two of them
// can't set each other off; nor does a write of Doklin's own, as the links
// around a move are; nor what another program did to the files of a Mac,
// which may well be an agent. Who says so: a change made here says who made
// it (`commit`), and a device says it of each file it sends (`hand`,
// syncFiles.ts). One that says nothing calls nobody.
//
// A folder is followed when it is renamed or moves within its section,
// whoever did that and however (`followFolders`).
//
// A section with no such folder, in it or in one it sits in, costs a change
// one look at an index and no row.

import type { RowChange } from "./files";
import { isMarkdownPath } from "./workspace";

const MINUTE_MS = 60 * 1000;
/** How long nobody has typed in a note before it is told of. */
export const TYPING_MS = 5 * MINUTE_MS;
/** How long one half of a move between two sections waits for the other. */
export const ACROSS_MS = MINUTE_MS;

/** Who a row's change is told as: a person's, which waits until they are done
 *  with it, or an integration's, whose notes are written whole. */
export type Teller = "person" | "integration";

/** What a change signed `by` is told as: nobody's, for an agent's. */
export const tellerOf = (by: string): Teller | undefined => (by.startsWith("m-") ? "person" : by.startsWith("x-") ? "integration" : undefined);

const dirOf = (path: string): string => path.slice(0, Math.max(0, path.lastIndexOf("/")));
const keyOf = (path: string): string => path.toLowerCase();

/** A note, as `KEEP_SQL` takes it: its file, where it was and what it said,
 *  where it is and what it says now, when that can be told, and the two
 *  places again as keys. */
type Happened = [
  fid: string,
  was: string | null,
  wasHash: string | null,
  now: string | null,
  nowHash: string | null,
  due: number,
  wasKey: string | null,
  nowKey: string | null,
];

/** When what became of a note can be told. */
function dueOf(r: RowChange, now: number): number {
  if (r.tells === "integration") return now;
  if ("gone" in r.now) return r.now.gone.to === undefined ? now : now + ACROSS_MS;
  const { file } = r.now;
  const typed = now + TYPING_MS;
  // Written, or renamed: somebody may not be done with it.
  if (r.was && (r.was.hash !== file.hash || dirOf(r.was.path) === dirOf(file.path))) return typed;
  // Put somewhere else, or new here: from when it was last typed in, by the
  // clock of whoever typed, which is held to this one's.
  const settled = file.mtime === undefined ? typed : file.mtime + TYPING_MS;
  return Math.min(typed, Math.max(settled, r.was ? now : now + ACROSS_MS));
}

function happenedIn(rows: readonly RowChange[], now: number): Happened[] {
  const out: Happened[] = [];
  for (const r of rows) {
    if (!r.tells) continue;
    const was = r.was && isMarkdownPath(r.was.path) ? r.was : null;
    const file = "file" in r.now && isMarkdownPath(r.now.file.path) ? r.now.file : null;
    if (!was && !file) continue;
    if (was && file && was.path === file.path && was.hash === file.hash) continue;
    out.push([r.fid, was?.path ?? null, was?.hash ?? null, file?.path ?? null, file?.hash ?? null, dueOf(r, now), was && keyOf(was.path), file && keyOf(file.path)]);
  }
  return out;
}

/** Whether the folder `f` holds what is at the key `$[n]` of `h`. */
const holds = (n: number): string => `substr(json_extract(h.value, '$[${n}]'), 1, length(f.dir_key) + 1) = f.dir_key || '/'`;

/** Keep what happened for each agent called about a folder it touched: a
 *  folder of the section ?1 itself, or any of a section it sits in, which
 *  may hold it (webhooks.ts knows where). Answers whom it can be told at
 *  once. */
const KEEP_SQL = `WITH RECURSIVE up(id) AS (
    SELECT ?1
    UNION
    SELECT s.parent FROM up JOIN spaces s ON s.id = up.id WHERE s.parent IS NOT NULL)
  INSERT INTO webhook_files (agent_id, space_id, fid, was, was_hash, now, now_hash, due, at)
  SELECT DISTINCT f.agent_id, ?1, json_extract(h.value, '$[0]'), json_extract(h.value, '$[1]'), json_extract(h.value, '$[2]'),
         json_extract(h.value, '$[3]'), json_extract(h.value, '$[4]'), json_extract(h.value, '$[5]'), ?3
    FROM webhook_folders f JOIN json_each(?2) AS h
   WHERE f.space_id IN (SELECT id FROM up) AND (f.space_id <> ?1 OR f.dir_key = '' OR ${holds(6)} OR ${holds(7)})
  ON CONFLICT (agent_id, space_id, fid) DO UPDATE SET
    was = CASE WHEN due IS NULL THEN excluded.was ELSE was END,
    was_hash = CASE WHEN due IS NULL THEN excluded.was_hash ELSE was_hash END,
    now = excluded.now, now_hash = excluded.now_hash, due = excluded.due, rev = rev + 1, at = excluded.at
  RETURNING CASE WHEN due <= ?3 THEN agent_id END AS agent_id`;

/** Two folders that are one: where every note of the first went, each under
 *  the name it had. */
type Renamed = [wasKey: string, dir: string, dirKey: string, was: string];

/**
 * The folders a change may have renamed or moved: every note it took out of
 * one went, under its own name, into one other. One note alone may just have
 * been filed away, so it takes two — or whoever made the change saying the
 * folder was moved (`folders`, by where each was).
 */
function renamedIn(rows: readonly RowChange[], folders: readonly string[]): Renamed[] {
  const went = new Map<string, { was: string; dir: string; notes: number } | null>();
  const said = folders.map(keyOf);
  for (const r of rows) {
    if (!r.was || !("file" in r.now) || !isMarkdownPath(r.was.path)) continue;
    const from = r.was.path.split("/");
    const to = r.now.file.path.split("/");
    if (dirOf(keyOf(r.was.path)) === dirOf(keyOf(r.now.file.path))) continue;
    // The folder it was in and the one it is in, then the ones those are in,
    // for as long as what is beneath them has the same name.
    while (from.length > 1 && to.length > 1 && keyOf(from.pop()!) === keyOf(to.pop()!)) {
      const was = from.join("/");
      const dir = to.join("/");
      const seen = went.get(keyOf(was));
      if (seen === undefined) went.set(keyOf(was), { was, dir, notes: 1 });
      else if (seen !== null && keyOf(seen.dir) === keyOf(dir)) seen.notes += 1;
      else went.set(keyOf(was), null);
    }
  }
  return [...went].flatMap(([key, one]): Renamed[] =>
    one && (one.notes > 1 || said.some((f) => key === f || key.startsWith(`${f}/`))) ? [[key, one.dir, keyOf(one.dir), one.was]] : [],
  );
}

const RENAMED = `(SELECT json_extract(value, '$[0]') AS was_key, json_extract(value, '$[1]') AS dir, json_extract(value, '$[2]') AS dir_key,
                         json_extract(value, '$[3]') AS was_dir FROM json_each(?2)) AS p`;

/** The folders agents are called about that this change renamed, by their new
 *  names. Only one it left nothing in, for one that held nothing but what it
 *  brought: what is still in the old one, or was in the new one before, says
 *  they are two. */
const followFolders = (db: D1Database, space: string, rows: readonly RowChange[], renamed: readonly Renamed[]): D1PreparedStatement =>
  db
    .prepare(
      `UPDATE OR REPLACE webhook_folders SET dir = p.dir, dir_key = p.dir_key
         FROM ${RENAMED}
        WHERE webhook_folders.space_id = ?1 AND webhook_folders.dir_key = p.was_key
          AND NOT EXISTS (SELECT 1 FROM files INDEXED BY files_path
                           WHERE space_id = ?1 AND gone = 0 AND path_key >= p.was_key || '/' AND path_key < p.was_key || '0')
          AND NOT EXISTS (SELECT 1 FROM files INDEXED BY files_path
                           WHERE space_id = ?1 AND gone = 0 AND path_key >= p.dir_key || '/' AND path_key < p.dir_key || '0'
                             AND fid NOT IN (SELECT value FROM json_each(?3)))`,
    )
    .bind(space, JSON.stringify(renamed), JSON.stringify(rows.map((r) => r.fid)));

/** Where a note was, or is, once the folder it is kept in goes by its new
 *  name. */
const followed = (column: "was" | "now"): string =>
  `CASE WHEN substr(${column}, 1, length(p.was_dir) + 1) = p.was_dir || '/' THEN p.dir || substr(${column}, length(p.was_dir) + 1) ELSE ${column} END`;

/** And what is kept of the notes in such a folder is where they were in it by
 *  that name: they neither left it nor came. */
const followNotes = (db: D1Database, space: string, renamed: readonly Renamed[]): D1PreparedStatement =>
  db
    .prepare(
      `UPDATE webhook_files SET was = ${followed("was")}, now = ${followed("now")}
         FROM ${RENAMED}
        WHERE webhook_files.space_id = ?1 AND due IS NOT NULL
          AND EXISTS (SELECT 1 FROM webhook_folders f
                       WHERE f.agent_id = webhook_files.agent_id AND f.space_id = ?1 AND f.dir_key = p.dir_key)
          AND p.was_dir || '/' IN (substr(was, 1, length(p.was_dir) + 1), substr(now, 1, length(p.was_dir) + 1))`,
    )
    .bind(space, JSON.stringify(renamed));

/**
 * What a change's batch ends with, once its rows are written: the folders it
 * renamed are followed, and what it did to notes is kept for the agents that
 * are called about them. Keeping it answers whom there is something to
 * call about at once (`agent_id`; `storedAnswer`, files.ts). None for a
 * change that is nobody's to be told of and moves nothing.
 */
export function webhookStatements(db: D1Database, space: string, rows: readonly RowChange[], folders: readonly string[], now: number): D1PreparedStatement[] {
  const statements: D1PreparedStatement[] = [];
  const renamed = renamedIn(rows, folders);
  if (renamed.length > 0) statements.push(followFolders(db, space, rows, renamed));
  const happened = happenedIn(rows, now);
  if (happened.length > 0) statements.push(db.prepare(KEEP_SQL).bind(space, JSON.stringify(happened), now));
  if (renamed.length > 0) statements.push(followNotes(db, space, renamed));
  return statements;
}
