// The documents around a Drive file: which link to it (*Used in*), and the
// words of their links after a rename (docs/drive.md, *Links*).
//
// A note links to a Drive file as it links to a document: a named link whose
// destination is the file's *Copy link*, with a record in the note's sidecar
// naming the file's id (`{"t":"link","id":…,"file":"d-…"}`). The `links`
// index (search.ts) holds a Drive file as a target as it holds a document's
// files — a link whose record names it, or a *Copy link* of this workspace
// that names it — so "which documents link to this file" is one look-up by
// target, filtered by the sections the caller can open. No path leads to a
// Drive file, so nothing here goes by one.
//
// The index is caught up as a search's is, a little at a time: the sections
// most likely to hold the file's linkers — Library, the section the file is
// in and the caller's own My files — each time a file's *Used in* is read or
// it is renamed (`CATCH_UP_READS`). A note on a Mac that nobody has searched since it
// changed is listed once the index has read it.
//
// A rename leaves every link working: the destination holds ids only. What
// goes stale is a named link's words, when they are the name it had. So the
// worker writes them, in rounds, as it writes the links around a document's
// move (linkRewrite.ts, *The links around a move* in cloud-worker/README.md):
// never in the rename's own change, a section's notes in one write of their
// own, a note somebody has open on another device left alone, as many as a
// request's calls to the bucket allow, and `next` where the following round
// starts (`POST D/links/words`, an agent's `POST links`). Only the words of a
// link that showed the old name change, and nothing else of the note: not
// its destination, not its sidecar, never a comment. The notes written are
// the ones *Used in* lists to the renamer: every section they can open, by
// the index. A move changes no link.

import type { Auth } from "./auth";
import { readWorkspace } from "./bucket";
import { Refusal, commit, type Committed } from "./commit";
import type { Env } from "./env";
import { blobKey, contentTypeOf } from "./layout";
import type { Relinker } from "./linkRewrite";
import { nameOf } from "./documents";
import { shownPath } from "./mount";
import { driveLinkOf, labelOf, linksIn, replaced } from "./noteLinks";
import { withDb } from "./schema";
import { catchUpOpen, mirrorAfter, type OpenSection } from "./search";
import { listOpenSpaces, sharedEnv, spaceEnv, type Where } from "./spaces";
import type { LinksAnswer } from "./wire";
import { isMarkdownPath, openWorkspace } from "./workspace";

/** How many documents *Used in* lists at most; past it, `usedInMore`. */
export const USED_IN_MAX = 50;
/** Stale documents a read of *Used in*, or a rename, catches the index up by. */
const CATCH_UP_READS = 8;
/** Calls to the bucket a round of words may make when it is all its request
 *  does, and in the request that renamed the file. */
const ROUND_CALLS = 32;
const ROUND_CALLS_AFTER_RENAME = 24;
/** A note costs its text read and written; a section's write two more. */
const NOTE_CALLS = 2;
const WRITE_CALLS = 2;
/** Notes one round asks the index about. */
const ROUND_ROWS = 500;

/** A document that links to a Drive file: its section, its markdown file
 *  there, and that file's path as the section stores it. */
export type UsedIn = { space: string; file: string; path: string };

/** Every section a person can open, Library first, as a search reads them
 *  (webDocs.ts, `sectionsFrom`). Null when the database cannot say. */
export async function personSections(env: Env, auth: Auth): Promise<Where[] | null> {
  const shared = sharedEnv(env);
  const spaces = await listOpenSpaces(shared, auth);
  if (spaces === null) return null;
  return [{ space: "", mount: "", env: shared }, ...spaces.map((s) => ({ space: s.id, mount: "", env: spaceEnv(shared, s) }))];
}

/** Catch the index up a little in the sections most likely to link to a
 *  file of `space`: Library, that section when it holds documents, and the
 *  caller's own My files. Whatever comes of it, the index is read as it is
 *  after: a request never waits on it. A private library or a share is read
 *  up by a search there, and by every change the worker makes in it. */
async function catchUpAround(env: Env, sections: readonly Where[], space: string, budget = CATCH_UP_READS): Promise<number> {
  try {
    const open: OpenSection[] = [];
    for (const section of sections.filter((s) => s.space === "" || s.space === space || s.space.startsWith("p-"))) {
      const ws = await openWorkspace(section.env);
      if (ws) open.push({ section, ws });
    }
    const up = await catchUpOpen(env, open, budget);
    return up instanceof Refusal || "indexing" in up ? budget : up.reads;
  } catch {
    return budget;
  }
}

/**
 * The documents in `sections` that link to the Drive file `file` (of the
 * section `space`), by the `links` index, caught up a little first: at most
 * `USED_IN_MAX` of them, by path, and whether there are more. Each `shown`
 * is its path as the caller names it, `sections` saying where each section
 * is. Null when the database cannot say.
 */
export async function usedInOf(
  env: Env,
  sections: readonly Where[],
  file: string,
  space: string,
  opts: { catchUp?: boolean } = {},
): Promise<{ usedIn: (UsedIn & { shown: string })[]; more: boolean } | null> {
  if (sections.length === 0) return { usedIn: [], more: false };
  if (opts.catchUp !== false) await catchUpAround(env, sections, space);
  const rows = await withDb(env, async (db) =>
    (
      await db
        .prepare(
          `SELECT l.space_id AS space, l.fid AS file, f.path AS path FROM links l
             JOIN files f ON f.space_id = l.space_id AND f.fid = l.fid AND f.gone = 0
            WHERE l.target = ?1 AND l.space_id IN (SELECT value FROM json_each(?2))
            ORDER BY f.path_key, l.space_id LIMIT ?3`,
        )
        .bind(file, JSON.stringify(sections.map((s) => s.space)), USED_IN_MAX + 1)
        .all<UsedIn>()
    ).results,
  );
  if (rows === null) return null;
  const where = new Map(sections.map((s) => [s.space, s]));
  const usedIn = rows
    .filter((r) => isMarkdownPath(r.path))
    .slice(0, USED_IN_MAX)
    .map((r) => ({ space: r.space, file: r.file, path: r.path, shown: shownPath(where.get(r.space)!, r.path) }));
  return { usedIn, more: rows.length > USED_IN_MAX };
}

/** *Used in* as an agent is answered it: each document's path as its
 *  person names it, without its extension (`doklin read` takes it). */
export const agentUsedIn = (found: { usedIn: { shown: string }[] }): { path: string }[] =>
  found.usedIn.map((u) => ({ path: nameOf(u.shown).stem }));

/* ---------- The words of the links around a rename ---------- */

/** Nothing to write, and nothing left. */
const NONE: LinksAnswer = { rewritten: 0, left: 0 };
/** Nobody can say: the asker asks again. */
const UNKNOWN: LinksAnswer = { rewritten: 0, left: null };

type Note = { space: string; fid: string; path: string };
const keyOf = (n: Pick<Note, "space" | "fid">): string => `${n.space}/${n.fid}`;

/** Where a round starts: after the note `after` names ("<space>/<fid>"). */
function startOf(after: string | undefined): [string, string] {
  if (after === undefined) return ["", ""];
  const slash = after.indexOf("/");
  return slash < 0 ? ["", ""] : [after.slice(0, slash), after.slice(slash + 1)];
}

/** `text` with the words of each named link to the Drive file `file` that
 *  showed `from` saying `to`; null when there is none. */
export function renamedWords(text: string, workspace: string, file: string, from: string, to: string): string | null {
  const edits: { at: readonly [number, number]; text: string }[] = [];
  for (const link of linksIn(text)) {
    const drive = driveLinkOf(link.href);
    if (!drive || drive.file !== file || drive.workspace !== workspace || link.words !== from || !link.at) continue;
    edits.push({ at: link.at.label, text: labelOf(to) });
  }
  return edits.length === 0 ? null : replaced(text, edits);
}

/**
 * One round of writing the words of the links around the rename of the
 * Drive file `file` (of the section `space`) from `from` to `to`: the notes
 * the index names in `sections` from `after` on (`LinksAnswer.next`), as
 * many as `calls` allow, each section's in one write. `dry`: how many notes
 * it would look at, none read.
 */
export async function driveWords(
  who: Relinker,
  sections: readonly Where[],
  file: string,
  space: string,
  from: string,
  to: string,
  opts: { after?: string; dry?: boolean; calls?: number; catchUp?: number } = {},
): Promise<LinksAnswer | Refusal> {
  if (from === to || sections.length === 0) return NONE;
  let calls = opts.calls ?? ROUND_CALLS;
  // The round that starts them catches the index up; the ones after go on from it.
  if (!opts.dry && opts.after === undefined) calls -= await catchUpAround(sections[0].env, sections, space, opts.catchUp ?? CATCH_UP_READS);
  const [afterSpace, afterFid] = startOf(opts.after);
  const env = sections[0].env;
  const found = await withDb(env, async (db) => {
    const among = JSON.stringify(sections.map((s) => s.space));
    const [notes, leases] = await db.batch([
      db
        .prepare(
          `SELECT l.space_id AS space, l.fid AS fid, f.path AS path FROM links l
             JOIN files f ON f.space_id = l.space_id AND f.fid = l.fid AND f.gone = 0
            WHERE l.target = ?1 AND l.space_id IN (SELECT value FROM json_each(?2))
              AND (l.space_id > ?3 OR (l.space_id = ?3 AND l.fid > ?4))
            ORDER BY l.space_id, l.fid LIMIT ?5`,
        )
        .bind(file, among, afterSpace, afterFid, ROUND_ROWS),
      db
        .prepare(`SELECT space_id AS space, path, device_id AS device FROM leases WHERE until > ?1 AND space_id IN (SELECT value FROM json_each(?2))`)
        .bind(Date.now(), among),
    ]);
    return {
      notes: (notes.results as Note[]).filter((n) => isMarkdownPath(n.path)),
      leases: leases.results as { space: string; path: string; device: string }[],
    };
  });
  if (found === null) return new Refusal(503, "this needs the domain's database, which isn't answering — try again in a moment");
  // A note somebody has open on another device is left alone: its link
  // still opens the file, and its words are theirs to change.
  const held = new Set(found.leases.filter((l) => l.device !== who.device).map((l) => `${l.space}/${l.path.toLowerCase()}`));
  const todo = found.notes.filter((n) => !held.has(`${n.space}/${n.path.toLowerCase()}`));
  const skipped = opts.after === undefined ? found.notes.length - todo.length : 0;
  const answer = (rewritten: number, looked: number): LinksAnswer => {
    const left = todo.length - looked;
    return {
      rewritten,
      left,
      ...(left > 0 && looked > 0 ? { next: keyOf(todo[looked - 1]) } : left > 0 && opts.after !== undefined ? { next: opts.after } : {}),
      ...(skipped > 0 ? { skipped } : {}),
    };
  };
  if (opts.dry || todo.length === 0) return answer(0, 0);

  const workspace = (await readWorkspace(sharedEnv(env)))?.id ?? null;
  calls -= 1;
  if (workspace === null) return NONE;
  const where = new Map(sections.map((s) => [s.space, s]));
  let rewritten = 0;
  let looked = 0;
  while (looked < todo.length) {
    const here = todo[looked].space;
    let end = looked;
    while (end < todo.length && todo[end].space === here) end += 1;
    if (calls < WRITE_CALLS + NOTE_CALLS) break;
    calls -= WRITE_CALLS;
    const section = where.get(here)!;
    const known = new Map<string, string>();
    const notes = todo.slice(looked, end);
    const done: Committed<{ looked: number; rewritten: number }> | Refusal = await commit(section.env, who.by, async (tx) => {
      const out = { looked: 0, rewritten: 0 };
      known.clear();
      let left = calls;
      for (const note of notes) {
        if (left < NOTE_CALLS) break;
        out.looked += 1;
        const row = await tx.file(note.fid);
        if (!row || !isMarkdownPath(row.path)) continue;
        left -= 1;
        const text = await tx.readText(note.fid);
        // Not stored yet: a sync in flight, whose device writes it whole.
        if (text === null) continue;
        const next = renamedWords(text, workspace, file, from, to);
        if (next === null) continue;
        left -= 1;
        const stored = await tx.write(note.fid, row.path, new TextEncoder().encode(next), contentTypeOf(row.path));
        known.set(blobKey(note.fid, stored.hash), next);
        out.rewritten += 1;
      }
      return out;
    }, { quiet: true });
    if (done instanceof Refusal) {
      if (rewritten === 0 && looked === 0) return done;
      break;
    }
    calls -= done.value.looked * NOTE_CALLS;
    rewritten += done.value.rewritten;
    looked += done.value.looked;
    // Before the answer: the asker's next round reads the index.
    await mirrorAfter({ env: section.env, ctx: undefined }, done, known);
    if (done.value.looked < notes.length) break;
  }
  return answer(rewritten, looked);
}

/** A round in the request that renamed the file. Whatever comes of it the
 *  rename was made: a round that could not be made, or could not say, is
 *  one the asker asks for again (`left` null). */
export async function wordsAfterRename(
  who: Relinker,
  sections: readonly Where[] | null,
  file: string,
  space: string,
  from: string,
  to: string,
  dry = false,
): Promise<LinksAnswer> {
  if (from === to) return NONE;
  if (sections === null) return UNKNOWN;
  try {
    const round = await driveWords(who, sections, file, space, from, to, { dry, calls: ROUND_CALLS_AFTER_RENAME, catchUp: 4 });
    return round instanceof Refusal ? UNKNOWN : round;
  } catch {
    return UNKNOWN;
  }
}
