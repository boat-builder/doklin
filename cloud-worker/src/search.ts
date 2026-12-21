// Search: which documents are called this or contain this text, with the
// lines — the question the app's own search asks (`search_workspace`,
// src-tauri/src/lib.rs), answered for a caller that has no copy of the folder.
//
//   GET /api/agent/search?q=&dir=&limit=      an agent's (agentDocs.ts)
//   GET /api/web/search?q=&limit=             a person's in a browser (webDocs.ts)
//
// A Worker cannot read every document on every search: each is a blob read,
// and a workspace holds thousands. So the text is mirrored into D1, one row per
// document, lower-cased, and a search is one scan there (`instr`). The rows
// that match — at most `limit` of them — are then read from the bucket to cut
// the matching lines.
//
// There is one mirror per section — the shared workspace's, and one for each
// space — so a search scans the text of the sections its caller's person can
// see and of no other. Searching the workspace itself covers every one of
// them, as many a request as one can open (`left` is the rest, and the
// caller asks again for those).
//
// A mirror is derived and lazy:
//
//   · Each row records the content hashes it was read from (`signature`),
//     and `search_at` the section's number every row was current at. The
//     files changed since that number (`changedSince`, files.ts) are the
//     only ones that can be stale: comparing their documents' hashes with
//     the rows says which are; no text is read to find out, and a mirror
//     already at the section's number asks nothing more.
//   · A mirror with no number yet — the first search in a section — or one
//     whose number is older than the oldest delete the list still holds
//     (`horizon`) walks every file instead, a part at a time
//     (`search_at.walk`), and then reads what changed since it began.
//   · A search catches the mirror up before it answers. A few stale
//     documents are read in the same request; more than that and the answer
//     is `202` with how many are left, and the caller asks again.
//   · A change the worker itself makes — an agent's, or a person's in a
//     browser — catches up straight away, so they find what they just wrote:
//     over a mirror that was current at the number before it, by the
//     documents it touched alone. A change made on a Mac is caught up by
//     the next search — deliberately not on the Mac's own save, which would
//     spend a database write on every save for a mirror nobody may ask.
//   · Until somebody searches there is no mirror, and nothing here costs
//     anything.
//
// A document's name is read off the file list, not the mirror: it is never
// stale, a rename costs the mirror nothing, and a document found by its name
// alone costs no read.
//
// It is the database or nothing: a database that cannot answer is a 503 to a
// search, and costs nothing else.
//
// The same catch-up keeps the `links` index: for each note it reads, the
// files it links to (`targetsOf`), so "which documents link to this one" is
// one query too (`linkersOf`, for `doklin links --to`). A move the worker
// makes asks it which notes to write (linkRewrite.ts), and has it read up
// first: a link with no record is in it by the path it had when its note
// was read, which a move makes a path to nowhere. And the `tags`
// index: each note's frontmatter pairs (`pairsOf`), so a search or a listing
// narrows by `status:Doing` in one query (`taggedIn`, `pairsIn`). And, for a
// note with a custom view, whether the view still fits it
// (`search_text.misfit`, `fitOf` in src/viewFit.ts), so a listing says which
// no longer do without reading a note (`misfitsIn`).
//
// Trap: both tables hold a Drive file's rows too, under its `d-` id — its
// tags themselves, and its name and description (driveTags.ts) — which no
// catch-up here derives. So nothing here drops or reads a row whose `fid`
// is a `d-` id (`DOCUMENT_ROW`): cloud-worker/README.md says the same,
// change both.

import { Refusal, type Changes, type Committed } from "./commit";
import { MD_EXTENSIONS, byName, nameOf, type Entry, type Index } from "./documents";
import type { Env } from "./env";
import { PAGE_ROWS, changedSince, keyOf, type FileList, type Row } from "./files";
import { textOf } from "./htmlText";
import { LIBRARY_FOLDER, MY_FILES_FOLDER, SEARCH_LIMIT_MAX, SHARED_FOLDER, blobKey } from "./layout";
import { shownPath } from "./mount";
import { linksIn, mayLinkToDocuments, pathTarget } from "./noteLinks";
import { ensureSchema, withDb } from "./schema";
import { MAX_SECTIONS_READ, sharedEnv, spaceOf, type Where } from "./spaces";
import { basename, isHtmlPath, isMarkdownPath, openWorkspace, type Workspace } from "./workspace";
import { stripComments } from "../../src/criticMarkup";
import { documentName, linkKey, linksInWords } from "../../src/docLinks";
import { foldName } from "../../src/docPeople";
import { META_SUFFIX, VIEW_SUFFIX, parseEntityMeta, partSuffixOf } from "../../src/metaFile";
import { pageLinkOf } from "../../src/pageLink";
import { autoKindNamed, factsHold, factsOf, keyedLines, valueHolds, type DocFacts, type TagFilter } from "../../src/tags";
import { fitOf } from "../../src/viewFit";

/** A document whose text and comments together pass this is not mirrored —
 *  D1 holds a row of two megabytes at most — and is listed as not searchable. */
const MAX_MIRRORED_BYTES = 1024 * 1024;
/** Blob reads one catch-up may make, and the text it may carry. */
const CATCH_UP_READS = 36;
const CATCH_UP_BYTES = 1024 * 1024;
/** Stale documents a search still catches up and answers in one request. */
const INLINE_READS = 8;
const DEFAULT_LIMIT = 20;
/** Matching lines shown per document. */
const MAX_LINES = 5;
const LINE_PREVIEW = 200;
const READ_CONCURRENCY = 6;
/** Reads of the bucket one search makes at most: catching up, and cutting
 *  lines. */
const SEARCH_READS = 44;

/** Where a section's mirror is (`search_at`): every row current at the
 *  section's number `seq` — or, while a walk over every file goes on, once
 *  it ends: `walk` the path key it has reached ("" at its start), `walked`
 *  how many files it has passed. */
type State = { seq: number; walk: string | null; walked: number };

/** Files a walk compares in one part, and parts one request walks. */
const WALK_ROWS = 500;
const WALK_PARTS = 4;
/** Changed files a catch-up reads at most: past that, walking every file
 *  costs less. */
const CHANGES_ROWS = 2 * PAGE_ROWS;

/** What a document is read for, as one word in each row's signature: when it
 *  changes (a note's comments came to be read for their links), every row
 *  is stale, and each document is read again as a search or a move goes by. */
const READ_FOR = "r2";

/** A row of `search_text`, `links` or `tags` that is a document's: a Drive
 *  file's (`d-`) is driveTags.ts's, never the mirror's. */
const DOCUMENT_ROW = "substr(fid, 1, 2) <> 'd-'";

/** Content a caller holds, by the key it is stored under (`blobKey`). */
export type Known = ReadonlyMap<string, string>;
const NOTHING_KNOWN: Known = new Map();

/** One document as search sees it: keyed by its markdown file, or by its
 *  html when it has no markdown. A note's view is read only to say whether
 *  it fits, and is in the signature only where there is one, with the
 *  note's name (the title the view sees: a rename can change whether it
 *  fits). A note with none is read from what it was before views were. */
type Searchable = { text: Entry; meta: Entry | null; view: Entry | null; signature: string };

const isDocumentPath = (path: string): boolean => isMarkdownPath(path) || isHtmlPath(path);

/**
 * The documents among `fids`, as search keys them, by file id. A file that
 * is none is not in the answer: a sidecar, a board's file, an html beside
 * its markdown — that document's other version, not a document of its own —
 * or one gone. Two questions to the section, however many files.
 */
async function documentsAmong(index: Index, fids: Iterable<string>): Promise<Map<string, Searchable>> {
  const entries = (await index.files([...new Set(fids)])).filter((e): e is Entry => e !== null && isDocumentPath(e.file.path));
  const asked = entries.flatMap((e) => {
    const { stem } = nameOf(e.file.path);
    return [`${stem}${META_SUFFIX}`, ...(isMarkdownPath(e.file.path) ? [`${stem}${VIEW_SUFFIX}`] : MD_EXTENSIONS.map((ext) => `${stem}.${ext}`))];
  });
  const near = await index.atAll(asked);
  const out = new Map<string, Searchable>();
  let at = 0;
  for (const e of entries) {
    const meta = near[at++];
    let rendition = false;
    let view: Entry | null = null;
    if (isMarkdownPath(e.file.path)) view = near[at++];
    else for (const _ of MD_EXTENSIONS) rendition = near[at++] !== null || rendition;
    const signature = `${READ_FOR}.${e.file.hash}.${meta?.file.hash ?? ""}${view ? `.${view.file.hash}.${documentName(e.file.path)}` : ""}`;
    if (!rendition) out.set(e.fid, { text: e, meta, view, signature });
  }
  return out;
}

/** The files at the names of the documents a file at each of `paths` is
 *  part of — its own, or its sidecar's or its view's note — in `index`: what
 *  a change to them may have changed for search. */
async function documentsNear(index: Index, paths: readonly string[]): Promise<string[]> {
  const names = paths.flatMap((path) => {
    const part = partSuffixOf(path);
    const stem = part ? path.slice(0, -part.length) : nameOf(path).stem;
    return [...MD_EXTENSIONS.map((ext) => `${stem}.${ext}`), `${stem}.html`];
  });
  return (await index.atAll(names)).flatMap((e) => (e ? [e.fid] : []));
}

/**
 * The documents a change may have changed for search, by file id: the ones
 * of every name its files had before it and have after — a note it wrote,
 * the html beside one it moved, a sidecar's note. Whatever else the mirror
 * holds the change did not touch.
 */
async function touchedDocuments(changes: Changes): Promise<Set<string>> {
  const out = new Set(changes.touched);
  const paths: string[] = [];
  for (const index of [changes.before, changes.after]) {
    for (const e of await index.files(changes.touched)) if (e) paths.push(e.file.path);
  }
  for (const index of [changes.before, changes.after]) for (const fid of await documentsNear(index, paths)) out.add(fid);
  return out;
}

const among = (n: number): string => Array.from({ length: n }, () => "?").join(",");

async function mapLimited<T, R>(items: readonly T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array<R>(items.length);
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(limit, items.length) }, async () => {
      while (next < items.length) {
        const i = next++;
        out[i] = await fn(items[i]);
      }
    }),
  );
  return out;
}

/** The bytes a document is read from: its text, its comments, its view. */
const sizeOf = (w: Searchable): number => w.text.file.size + (w.meta?.file.size ?? 0) + (w.view?.file.size ?? 0);

const blobText = async (env: Env, e: Entry): Promise<string | null> => {
  const obj = await env.DATA.get(blobKey(e.fid, e.file.hash));
  return obj ? obj.text() : null;
};

/** What a document says, as search reads it: its text without comment
 *  markers (or an html page's visible text), then every comment body. */
function folded(path: string, text: string, metaText: string | null): string {
  const said = isMarkdownPath(path) ? stripComments(text) : textOf(text);
  const meta = metaText === null ? null : parseEntityMeta(metaText);
  const bodies = meta ? [...meta.mthreads, ...meta.hthreads].flatMap((t) => t.comments.map((c) => c.body)) : [];
  return [said, ...bodies].join("\n").toLowerCase();
}

/* ---------- What a note links to ---------- */

/** What a note's links are read against: Library's files, as it stores
 *  their paths, and the workspace's id, which a *Copy link* to one of its
 *  pages names. */
type Around = { library: Index | null; workspace: string | null };

/**
 * The folder a section's notes are read from, for what a link of theirs
 * means by its path: Library and a My files are where every person has
 * them, and a private library (`top`: a space of kind `team`, which only
 * the route that opened it can say) is at the top of the workspace beside
 * Library, under a name of its own that no path is held to. A share is
 * where no path names it: where it sits is each person's own
 * (agentPlace.ts). Whoever writes a note's links for the worker reads them
 * from the same place (linkRewrite.ts).
 */
export const linkMount = (space: string, top: boolean): string =>
  space === "" ? LIBRARY_FOLDER : space.startsWith("p-") ? MY_FILES_FOLDER : top ? "\u0000" : `${SHARED_FOLDER}/\u0000`;

/** What a note's links name, before any of it is looked up: the files they
 *  name by id, and the paths in the note's own section and in Library that
 *  they name, as each stores them. */
type Named = { fids: string[]; own: string[]; library: string[] };

/**
 * What the note at `path` in `space` links to, for the `links` index: the
 * links of its text and of every comment on it (`linksInWords`,
 * src/docLinks.ts), which links a document as the text does and shares its
 * records. A link with a record names its file; so does a *Copy link* to a
 * page of this workspace. A link without either goes by its path, under rule 3 of
 * what a save writes (`linksToSave`, src/docLinks.ts): only into the note's
 * own section or into Library, never from outside into a My files or
 * something shared. Where a share is is each person's own (agentPlace.ts),
 * so a path that names one, the note's own included, is not followed. A
 * private library (`top`) is at the top of the workspace on every device,
 * as Library and a My files are, under a name of its own that a path cannot
 * be held to. The paths are looked up after (`targetsOf`), every note's of
 * a round at once.
 */
function namedBy(space: string, top: boolean, path: string, text: string, metaText: string | null, workspace: string | null): Named {
  const meta = metaText === null ? null : parseEntityMeta(metaText);
  const records = meta?.links ?? [];
  const said = meta ? [...meta.mthreads, ...meta.hthreads].flatMap((t) => t.comments.map((c) => c.body)) : [];
  const hrefs = [...(mayLinkToDocuments(text) ? linksIn(text) : []), ...said.flatMap(linksInWords)].map((link) => link.href);
  const mount = linkMount(space, top);
  const out: Named = { fids: [], own: [], library: [] };
  for (const href of hrefs) {
    const key = linkKey(href);
    const record = key === null ? undefined : records.find((r) => r.id === key);
    // A *Copy link* names its file — a document's, or a Drive file's (`d-`),
    // which is a target as a document is — when it is of this workspace;
    // one of another is followed by its record alone.
    const page = pageLinkOf(href);
    if (page) {
      if (workspace !== null && page.workspace === workspace && page.file !== "") out.fids.push(page.file);
      else if (record) out.fids.push(record.file);
      continue;
    }
    if (key === null) continue;
    if (record) {
      out.fids.push(record.file);
      continue;
    }
    const target = pathTarget(key, `${mount}/${path}`)?.toLowerCase();
    if (target === undefined) continue;
    if (target.startsWith(`${mount.toLowerCase()}/`)) out.own.push(target.slice(mount.length + 1));
    else if (target.startsWith(`${LIBRARY_FOLDER.toLowerCase()}/`)) out.library.push(target.slice(LIBRARY_FOLDER.length + 1));
  }
  return out;
}

/** The files each of `named` links to: the paths of all of them looked up
 *  at once, in the note's own section and in Library. */
async function targetsOf(named: readonly Named[], own: Index, library: Index | null): Promise<string[][]> {
  const mine = await own.atAll(named.flatMap((n) => n.own));
  const theirs = library ? await library.atAll(named.flatMap((n) => n.library)) : [];
  let i = 0;
  let j = 0;
  return named.map((n) => {
    const out = new Set(n.fids);
    for (const _ of n.own) {
      const e = mine[i++];
      if (e) out.add(e.fid);
    }
    for (const _ of n.library) {
      const e = theirs[j++];
      if (e) out.add(e.fid);
    }
    return [...out];
  });
}

/** The notes `rows` names, read again, made to hold in the `links` index
 *  exactly what each links to now. Only what changed is written: the rows a
 *  note no longer has go, the new ones are added, and a row that stays is
 *  left alone, because D1 counts every row it writes against its daily
 *  allowance, each index entry too. A note re-read for its words, or for a
 *  link written to where a moved document is now, writes nothing here. */
function linkRows(db: D1Database, space: string, rows: readonly { fid: string; targets: readonly string[] }[]): D1PreparedStatement[] {
  const pairs = (r: (typeof rows)[number]) => r.targets.filter((t) => t !== r.fid).map((t) => [r.fid, t]);
  const out: D1PreparedStatement[] = [];
  for (let i = 0; i < rows.length; i += 50) {
    const chunk = rows.slice(i, i + 50);
    out.push(
      db
        .prepare(
          `DELETE FROM links WHERE space_id = ?1 AND fid IN (SELECT value FROM json_each(?2))
             AND NOT EXISTS (SELECT 1 FROM json_each(?3) AS k
                             WHERE json_extract(k.value, '$[0]') = links.fid AND json_extract(k.value, '$[1]') = links.target)`,
        )
        .bind(space, JSON.stringify(chunk.map((r) => r.fid)), JSON.stringify(chunk.flatMap(pairs))),
    );
  }
  // A statement for each 33 (D1 binds at most a hundred values); a row
  // already there is ignored, not written again.
  const all = rows.flatMap((r) => pairs(r).map((p) => [space, ...p]));
  for (let i = 0; i < all.length; i += 33) {
    const chunk = all.slice(i, i + 33);
    out.push(
      db.prepare(`INSERT OR IGNORE INTO links (space_id, fid, target) VALUES ${chunk.map(() => "(?, ?, ?)").join(", ")}`).bind(...chunk.flat()),
    );
  }
  return out;
}

/* ---------- A note's pairs ---------- */

/** `member`: whom the value names, by the person record the note's
 *  sidecar files it under; null where none does. */
type Pair = { name: string; value: string; member: string | null };

/** A note's frontmatter pairs, for the `tags` index: for each name, lower-
 *  cased, the first line keyed by it, when that line is a pair — the line a
 *  tag is read from (src/tags.ts, `matchesTags`) — with whom its value
 *  names, by its sidecar's records (`metaText`), which a filter of a person
 *  tag is held to. */
function pairsOf(text: string, metaText: string | null): Pair[] {
  const records = metaText === null ? [] : (parseEntityMeta(metaText)?.people ?? []);
  const filed = new Map<string, string>();
  for (const r of records) if (!filed.has(r.id)) filed.set(r.id, r.member);
  const seen = new Set<string>();
  const out: Pair[] = [];
  for (const line of keyedLines(text)) {
    const name = line.key.toLowerCase();
    if (seen.has(name)) continue;
    seen.add(name);
    if (line.value !== null) out.push({ name, value: line.value, member: filed.get(foldName(line.value)) ?? null });
  }
  return out;
}

/** The notes `rows` names, read again, made to hold in the `tags` index
 *  exactly their pairs now, writing only what changed, as `linkRows` does: a
 *  pair whose value changed goes and comes back with the new one. */
function pairRows(db: D1Database, space: string, rows: readonly { fid: string; pairs: readonly Pair[] }[]): D1PreparedStatement[] {
  const out: D1PreparedStatement[] = [];
  for (let i = 0; i < rows.length; i += 50) {
    const chunk = rows.slice(i, i + 50);
    out.push(
      db
        .prepare(
          `DELETE FROM tags WHERE space_id = ?1 AND fid IN (SELECT value FROM json_each(?2))
             AND NOT EXISTS (SELECT 1 FROM json_each(?3) AS k
                             WHERE json_extract(k.value, '$[0]') = tags.fid AND json_extract(k.value, '$[1]') = tags.name
                               AND json_extract(k.value, '$[2]') = tags.value
                               AND json_extract(k.value, '$[3]') IS tags.member)`,
        )
        .bind(
          space,
          JSON.stringify(chunk.map((r) => r.fid)),
          JSON.stringify(chunk.flatMap((r) => r.pairs.map((p) => [r.fid, p.name, p.value, p.member]))),
        ),
    );
  }
  // A statement for each 16; a pair already there is ignored, not written again.
  const all = rows.flatMap((r) => r.pairs.map((p) => [space, r.fid, p.name, p.value, p.value.toLowerCase(), p.member]));
  for (let i = 0; i < all.length; i += 16) {
    const chunk = all.slice(i, i + 16);
    out.push(
      db
        .prepare(
          `INSERT OR IGNORE INTO tags (space_id, fid, name, value, folded, member) VALUES ${chunk.map(() => "(?, ?, ?, ?, ?, ?)").join(", ")}`,
        )
        .bind(...chunk.flat()),
    );
  }
  return out;
}

/** Where each of these spaces' mirrors is; a space nobody has searched has
 *  no entry. */
async function readStates(db: D1Database, spaces: readonly string[]): Promise<Map<string, State>> {
  const { results } = await db
    .prepare("SELECT space_id, seq, walk, walked FROM search_at WHERE space_id IN (SELECT value FROM json_each(?1))")
    .bind(JSON.stringify(spaces))
    .all<{ space_id: string; seq: number; walk: string | null; walked: number }>();
  return new Map(results.map((r) => [r.space_id, { seq: Number(r.seq), walk: r.walk, walked: Number(r.walked) }]));
}

const stateRow = (db: D1Database, space: string, s: State): D1PreparedStatement =>
  db.prepare("INSERT OR REPLACE INTO search_at (space_id, seq, walk, walked) VALUES (?1, ?2, ?3, ?4)").bind(space, s.seq, s.walk, s.walked);

/** Whether a mirror is whole at the section's number `seq`. */
const wholeAt = (state: State | undefined, seq: number): boolean => state !== undefined && state.walk === null && state.seq === seq;

/** What the mirror's rows of `fids` in `space` were read from
 *  (`Searchable.signature`). A row with no signature is one to read again. */
async function signaturesOf(db: D1Database, space: string, fids: readonly string[]): Promise<Map<string, string | null>> {
  const out = new Map<string, string | null>();
  if (fids.length === 0) return out;
  const { results } = await db
    .prepare("SELECT fid, signature FROM search_text WHERE space_id = ?1 AND fid IN (SELECT value FROM json_each(?2))")
    .bind(space, JSON.stringify(fids))
    .all<{ fid: string; signature: string | null }>();
  for (const r of results) out.set(r.fid, r.signature);
  return out;
}

/**
 * Bring the mirror's rows of `docs` up to them, and drop its rows of
 * `others` — files that are no document now: read what is stale, as many as
 * `maxReads` allows and always one, text, links and pairs alike. Answers the
 * statements that store it, to go in one batch with where the mirror then
 * is, so a row and the record of it never disagree; how many documents are
 * still stale; and how many blobs it read. `around` is asked for once, when
 * a note is read. `known` is content the caller holds, by the key it is
 * stored under: what it has just written is mirrored without being read
 * back.
 */
async function mirrorRound(
  env: Env,
  db: D1Database,
  index: Index,
  docs: ReadonlyMap<string, Searchable>,
  others: readonly string[],
  maxReads: number,
  around: () => Promise<Around>,
  known: Known,
): Promise<{ statements: D1PreparedStatement[]; pending: number; reads: number }> {
  const space = spaceOf(env);
  // Whether the space is a private library is the route's to say, which
  // opened it (`spaceEnv`): an id alone does not tell one from a share.
  const top = env.SPACE?.kind === "team";
  const held = await signaturesOf(db, space, [...docs.keys(), ...others]);
  const stale = [...docs].filter(([fid, w]) => held.get(fid) !== w.signature);
  const dead = others.filter((fid) => held.has(fid));
  if (stale.length === 0 && dead.length === 0) return { statements: [], pending: 0, reads: 0 };
  // This request has read what it can: the next one goes on from here.
  if (stale.length > 0 && maxReads <= 0) return { statements: [], pending: stale.length, reads: 0 };

  // As many as this round's budget allows — and always one, however large.
  const round: [string, Searchable][] = [];
  let reads = 0;
  let bytes = 0;
  for (const item of stale) {
    const w = item[1];
    const size = sizeOf(w);
    const tooLarge = size > MAX_MIRRORED_BYTES;
    const cost = tooLarge ? 0 : [w.text, w.meta, w.view].filter((e) => e !== null && !known.has(blobKey(e.fid, e.file.hash))).length;
    if (round.length > 0 && (reads + cost > maxReads || bytes + (tooLarge ? 0 : size) > CATCH_UP_BYTES)) break;
    reads += cost;
    bytes += tooLarge ? 0 : size;
    round.push(item);
  }

  const context = round.some(([, w]) => isMarkdownPath(w.text.file.path)) ? await around() : { library: null, workspace: null };
  const texts = await mapLimited(round, READ_CONCURRENCY, async ([fid, w]) => {
    if (sizeOf(w) > MAX_MIRRORED_BYTES) {
      return { fid, w, text: null as string | null, named: null as Named | null, pairs: [] as Pair[], misfit: null as number | null };
    }
    const held = (e: Entry): Promise<string | null> => {
      const have = known.get(blobKey(e.fid, e.file.hash));
      return have === undefined ? blobText(env, e) : Promise.resolve(have);
    };
    const none = Promise.resolve(null);
    const [text, metaText, viewText] = await Promise.all([held(w.text), w.meta ? held(w.meta) : none, w.view ? held(w.view) : none]);
    // A blob that is not there yet is a sync still in flight: leave the row
    // stale, and the next catch-up reads it.
    if (text === null || (w.view && viewText === null)) return null;
    const path = w.text.file.path;
    const md = isMarkdownPath(path);
    return {
      fid,
      w,
      text: folded(path, text, metaText),
      named: md ? namedBy(space, top, path, text, metaText, context.workspace) : null,
      pairs: md ? pairsOf(text, metaText) : [],
      misfit: md && viewText !== null ? (fitOf(viewText, text, documentName(path)).length > 0 ? 1 : 0) : null,
    };
  });
  const got = texts.filter((t): t is NonNullable<typeof t> => t !== null);
  const linked = await targetsOf(
    got.map((t) => t.named ?? { fids: [], own: [], library: [] }),
    index,
    context.library,
  );

  const statements: D1PreparedStatement[] = [];
  const read = got.map((row, i) => ({ fid: row.fid, targets: linked[i], pairs: row.pairs }));
  for (const row of got) {
    statements.push(
      db
        .prepare("INSERT OR REPLACE INTO search_text (space_id, fid, signature, folded, misfit) VALUES (?, ?, ?, ?, ?)")
        .bind(space, row.fid, row.w.signature, row.text, row.misfit),
    );
  }
  // A note gone links to nothing and holds nothing; what a note read again
  // links to and holds replaces what it did, row by row.
  if (dead.length > 0) {
    const gone = JSON.stringify(dead);
    statements.push(
      db.prepare("DELETE FROM links WHERE space_id = ?1 AND fid IN (SELECT value FROM json_each(?2))").bind(space, gone),
      db.prepare("DELETE FROM tags WHERE space_id = ?1 AND fid IN (SELECT value FROM json_each(?2))").bind(space, gone),
    );
  }
  statements.push(...linkRows(db, space, read), ...pairRows(db, space, read));
  if (dead.length > 0) {
    statements.push(
      db.prepare("DELETE FROM search_text WHERE space_id = ?1 AND fid IN (SELECT value FROM json_each(?2))").bind(space, JSON.stringify(dead)),
    );
  }
  return { statements, pending: stale.length - round.length + (round.length - got.length), reads };
}

/** What a walk that has passed every file drops: the mirror's rows of files
 *  no longer there. Each document it passed it compared already. A Drive
 *  file's rows are in no file list, and are never the mirror's to drop. */
const unlisted = (db: D1Database, space: string): D1PreparedStatement[] =>
  ["search_text", "links", "tags"].map((table) =>
    db
      .prepare(`DELETE FROM ${table} WHERE space_id = ?1 AND ${DOCUMENT_ROW} AND fid NOT IN (SELECT fid FROM files WHERE space_id = ?1 AND gone = 0)`)
      .bind(space),
  );

/**
 * Bring the mirror of the space `env` is scoped to towards its list as
 * `section` read it: by the files changed since the mirror's number, or by
 * a walk over every one when it has none (`State`). Answers how many
 * documents are still stale, at least one while it is not whole, and how
 * many blobs this round read. `near` is more documents that may be stale:
 * what a change the worker made touched (`mirrorAfter`), by where its files
 * were before as well as where they are.
 */
async function catchUp(
  env: Env,
  db: D1Database,
  section: FileList,
  index: Index,
  state: State | undefined,
  maxReads: number,
  around: () => Promise<Around>,
  known: Known = NOTHING_KNOWN,
  near: ReadonlySet<string> = new Set(),
): Promise<{ pending: number; reads: number }> {
  const head = section.head;
  const space = head.space;
  // A mirror never caught up, or one from before the oldest delete the list
  // still says, walks every file.
  let at: State = state && !(state.walk === null && state.seq < head.horizon) ? state : { seq: head.seq, walk: "", walked: 0 };
  const statements: D1PreparedStatement[] = [];
  const store = async (pending: number): Promise<{ pending: number; reads: number }> => {
    if (at !== state) statements.push(stateRow(db, space, at));
    if (statements.length > 0) await db.batch(statements);
    return { pending, reads };
  };
  let reads = 0;

  for (let part = 0; at.walk !== null; part += 1) {
    if (part === WALK_PARTS || (part > 0 && reads >= maxReads)) return store(Math.max(1, head.files - at.walked));
    const rows = await section.walk(at.walk, WALK_ROWS);
    const files = rows.filter((r) => isDocumentPath(r.path)).map((r) => r.fid);
    const docs = await documentsAmong(index, files);
    const round = await mirrorRound(env, db, index, docs, files.filter((fid) => !docs.has(fid)), maxReads - reads, around, known);
    statements.push(...round.statements);
    reads += round.reads;
    if (round.pending > 0) return store(round.pending + Math.max(0, head.files - at.walked - rows.length));
    if (rows.length === WALK_ROWS) {
      at = { ...at, walk: keyOf(rows[rows.length - 1].path), walked: at.walked + rows.length };
    } else {
      statements.push(...unlisted(db, space));
      at = { seq: at.seq, walk: null, walked: 0 };
    }
  }
  if (at.seq >= head.seq) return store(0);

  // What changed since the mirror's number.
  const changed: Row[] = [];
  let more: { seq: number; fid: string } | null = null;
  do {
    const page = await changedSince(db, space, at.seq, more);
    changed.push(...page.rows);
    more = page.more;
  } while (more && changed.length < CHANGES_ROWS);
  if (more) {
    // So much that walking every file costs less: the next round does.
    at = { seq: head.seq, walk: "", walked: 0 };
    return store(head.files);
  }
  const candidates = new Set([...near, ...changed.map((r) => r.fid), ...(await documentsNear(index, changed.map((r) => r.path)))]);
  const docs = await documentsAmong(index, candidates);
  const round = await mirrorRound(env, db, index, docs, [...candidates].filter((fid) => !docs.has(fid)), maxReads - reads, around, known);
  statements.push(...round.statements);
  reads += round.reads;
  if (round.pending === 0) at = { seq: head.seq, walk: null, walked: 0 };
  return store(round.pending);
}

/**
 * After a change made through the document API: catch the mirror of the
 * section it was made in up to the change — when there is a mirror. Runs
 * after the response where the runtime allows it, and never fails the
 * change it follows. `known` is what the change wrote, when its caller
 * holds it (`mirrorRound`).
 */
export async function mirrorAfter(
  c: { env: Env; ctx: ExecutionContext | undefined },
  done: Committed<unknown>,
  known?: Known,
): Promise<void> {
  const changes = done.changes;
  if (!changes) return;
  const work = (async (): Promise<void> => {
    const db = c.env.DB;
    if (!db) return;
    try {
      if ((await ensureSchema(c.env)) == null) return;
      const space = spaceOf(c.env);
      const state = (await readStates(db, [space])).get(space);
      // Nobody has searched here, so there is no mirror to keep — or a search
      // has caught it up already.
      if (!state || (state.walk === null && state.seq >= done.seq)) return;
      const touched = await touchedDocuments(changes);
      if (wholeAt(state, done.seq - 1)) {
        // Whole at the number the change was made over: stale only where the change was.
        const docs = await documentsAmong(changes.after, touched);
        const around = () => aroundOf(c.env, space === "" ? changes.after : null);
        const others = [...touched].filter((fid) => !docs.has(fid));
        const round = await mirrorRound(c.env, db, changes.after, docs, others, INLINE_READS, around, known ?? NOTHING_KNOWN);
        const statements = round.statements;
        if (round.pending === 0) statements.push(stateRow(db, space, { seq: done.seq, walk: null, walked: 0 }));
        if (statements.length > 0) await db.batch(statements);
        return;
      }
      const ws = await openWorkspace(c.env);
      if (!ws) return;
      const around = () => aroundOf(c.env, space === "" ? ws.index : null);
      await catchUp(c.env, db, ws.section, ws.index, state, INLINE_READS, around, known, touched);
    } catch {
      // the next search catches up instead
    }
  })();
  if (c.ctx) c.ctx.waitUntil(work);
  else await work;
}

/** What a section's notes are read against (`Around`): Library's files —
 *  `library` when they are in hand — and the workspace's id. */
async function aroundOf(env: Env, library: Index | null): Promise<Around> {
  const shared = await openWorkspace(sharedEnv(env));
  return { library: library ?? shared?.index ?? null, workspace: shared?.record?.id ?? null };
}

/** A section its caller has opened already, to catch its mirror up and read
 *  its index (a listing, agentDocs.ts). */
export type OpenSection = { section: Where; ws: Workspace };

const unavailable = (): Refusal => new Refusal(503, "search needs this domain's database, which isn't answering — try again in a moment");

/**
 * Open `sections` — as many as a request opens, `left` the rest — and catch
 * their mirrors up. `{ indexing }` when there was more to read than one
 * request reads; `reads` is what this one read.
 */
async function caughtUp(
  env: Env,
  sections: readonly Where[],
): Promise<{ open: OpenSection[]; left: Where[]; reads: number; db: D1Database } | { indexing: number } | Refusal> {
  const covered = sections.slice(0, 1 + MAX_SECTIONS_READ);
  const left = sections.slice(covered.length);
  const open: OpenSection[] = [];
  for (const section of covered) {
    const ws = await openWorkspace(section.env);
    if (ws) open.push({ section, ws });
    else if (section.space === "") return new Refusal(404, "this domain holds no workspace yet");
  }
  const up = await catchUpOpen(env, open);
  return up instanceof Refusal || "indexing" in up ? up : { open, left, reads: up.reads, db: up.db };
}

/** Catch the mirrors of sections already open up, as a search does before
 *  it answers. `{ indexing }` when there was more to read than one request
 *  reads; `reads` is what this one read. `budget` is the blobs it may read:
 *  fewer for a request that has other calls to the bucket to make. */
export async function catchUpOpen(
  env: Env,
  open: readonly OpenSection[],
  budget = CATCH_UP_READS,
): Promise<{ reads: number; db: D1Database } | { indexing: number } | Refusal> {
  const db = env.DB;
  if (!db) return unavailable();
  const shared = open.find((o) => o.section.space === "")?.ws;
  let around: Promise<Around> | undefined;
  const aroundOnce = (): Promise<Around> =>
    (around ??= shared ? Promise.resolve({ library: shared.index, workspace: shared.record?.id ?? null }) : aroundOf(env, null));
  try {
    if ((await ensureSchema(env)) == null) return unavailable();
    let reads = 0;
    if (open.length > 0) {
      const states = await readStates(db, open.map((o) => o.section.space));
      let pending = 0;
      for (const { section, ws } of open) {
        const state = states.get(section.space);
        if (wholeAt(state, ws.seq)) continue;
        const round = await catchUp(section.env, db, ws.section, ws.index, state, budget - reads, aroundOnce);
        pending += round.pending;
        reads += round.reads;
      }
      // A round that read more than a handful has used this request's
      // budget; the answer comes on the next one.
      if (pending > 0 || reads > INLINE_READS) return { indexing: pending };
    }
    return { reads, db };
  } catch {
    return unavailable();
  }
}

/* ---------- Tags ---------- */

/** The column of a file's row an automatic tag reads: when it was made or
 *  last changed, or by whom. */
const AUTO_COLUMNS = { created: "made_at", createdBy: "made_by", edited: "mtime", editedBy: "by_id" } as const;

/**
 * The documents of `spaces` a filter of an automatic tag may find, as the
 * files whose own row holds it: a document's made and changed are its first
 * and its last version's (`factsOf`), and that version holds the filter
 * whenever the document does. Each is its markdown when it has one. What the
 * document holds is `factsHold`'s to say. A walk of each section's names.
 */
async function madeIn(db: D1Database, index: Index, space: string, f: TagFilter): Promise<string[]> {
  const kind = autoKindNamed(f.name)!;
  const column = AUTO_COLUMNS[kind];
  let holds: string;
  let params: unknown[] = [];
  if (f.value === null) holds = `${column} IS NOT NULL`;
  else if (kind === "createdBy" || kind === "editedBy") {
    // A name nobody here has is held to its words, which no row's id is.
    const who = f.person ?? f.value;
    holds = f.op === "!=" ? `${column} <> ?2` : `${column} = ?2`;
    params = [who];
  } else if (!f.span) return [];
  else {
    const [start, next] = f.span;
    [holds, params] = {
      "=": [`${column} >= ?2 AND ${column} < ?3`, [start, next]],
      "!=": [`(${column} < ?2 OR ${column} >= ?3)`, [start, next]],
      "<": [`${column} < ?2`, [start]],
      "<=": [`${column} < ?2`, [next]],
      ">": [`${column} >= ?2`, [next]],
      ">=": [`${column} >= ?2`, [start]],
    }[f.op ?? "="] as [string, unknown[]];
  }
  const { results } = await db
    .prepare(`SELECT fid, path FROM files INDEXED BY files_path WHERE space_id = ?1 AND gone = 0 AND ${holds}`)
    .bind(space, ...params)
    .all<{ fid: string; path: string }>();
  const docs = results.filter((r) => isDocumentPath(r.path));
  // An html beside its markdown is that document's other version: the
  // document is found by its markdown.
  const pages = docs.filter((r) => isHtmlPath(r.path));
  const asked = pages.flatMap((r) => MD_EXTENSIONS.map((ext) => `${nameOf(r.path).stem}.${ext}`));
  const near = asked.length > 0 ? await index.atAll(asked) : [];
  const fids = new Set(docs.filter((r) => !isHtmlPath(r.path)).map((r) => r.fid));
  pages.forEach((r, i) => {
    const md = near.slice(i * MD_EXTENSIONS.length, (i + 1) * MD_EXTENSIONS.length).find((e): e is Entry => e !== null);
    fids.add(md ? md.fid : r.fid);
  });
  return [...fids];
}

/** The facts of the documents found, by their file ids: each from its file
 *  and, for a note, the html beside it, read in one question. */
async function factsAmong(index: Index, docs: ReadonlyMap<string, Searchable>): Promise<Map<string, DocFacts>> {
  const notes = [...docs].filter(([, d]) => isMarkdownPath(d.text.file.path));
  const html = notes.length > 0 ? await index.atAll(notes.map(([, d]) => `${nameOf(d.text.file.path).stem}.html`)) : [];
  const out = new Map<string, DocFacts>();
  for (const [fid, d] of docs) out.set(fid, factsOf([d.text.file]));
  notes.forEach(([fid, d], i) => {
    const page = html[i];
    if (page) out.set(fid, factsOf([d.text.file, page.file]));
  });
  return out;
}

/** The notes of `spaces` whose pairs hold every filter, keyed
 *  `<space>/<fid>`: a name lower-cased, and a value as `valueHolds` asks —
 *  whatever its case, a day before or after, another value, or any value
 *  for a filter with none (src/tags.ts, `matchesTags`). */
async function taggedIn(db: D1Database, spaces: readonly string[], filters: readonly TagFilter[]): Promise<Set<string>> {
  const names = [...new Set(filters.map((f) => f.name.toLowerCase()))];
  const { results } = await db
    .prepare(
      `SELECT space_id, fid, name, folded, member FROM tags
        WHERE space_id IN (${among(spaces.length)}) AND name IN (${among(names.length)}) AND ${DOCUMENT_ROW}`,
    )
    .bind(...spaces, ...names)
    .all<{ space_id: string; fid: string; name: string; folded: string; member: string | null }>();
  const held = new Map<string, Map<string, { folded: string; member: string | null }>>();
  for (const r of results) {
    const key = `${r.space_id}/${r.fid}`;
    let pairs = held.get(key);
    if (!pairs) held.set(key, (pairs = new Map()));
    pairs.set(r.name, { folded: r.folded, member: r.member });
  }
  const out = new Set<string>();
  for (const [key, pairs] of held) {
    const holds = filters.every((f) => {
      const pair = pairs.get(f.name.toLowerCase());
      return valueHolds(pair?.folded ?? null, f, pair?.member ?? undefined);
    });
    if (holds) out.add(key);
  }
  return out;
}

/** A note's pair as the `tags` index holds it: the value as the note
 *  spells it, and whom it names (`pairsOf`). */
export type HeldPair = { value: string; member: string | null };

/**
 * What the `tags` index holds for the notes of `open`, for the names asked
 * (lower-cased): `<space>/<fid>` → name → the pair. `behind` when a
 * section's index is not whole at its list now — what a listing says rather
 * than waits for. Null when the database can't say.
 */
export async function pairsIn(
  env: Env,
  open: readonly OpenSection[],
  names: readonly string[],
): Promise<{ pairs: Map<string, Map<string, HeldPair>>; behind: boolean } | null> {
  if (open.length === 0 || names.length === 0) return { pairs: new Map(), behind: false };
  return withDb(env, async (db) => {
    const spaces = open.map((o) => o.section.space);
    const states = await readStates(db, spaces);
    const behind = open.some((o) => !wholeAt(states.get(o.section.space), o.ws.seq));
    const pairs = new Map<string, Map<string, HeldPair>>();
    // D1 binds at most a hundred values: the sections, and the names in rounds.
    for (let i = 0; i < names.length; i += 80) {
      const chunk = names.slice(i, i + 80);
      const { results } = await db
        .prepare(
          `SELECT space_id, fid, name, value, member FROM tags
            WHERE space_id IN (${among(spaces.length)}) AND name IN (${among(chunk.length)}) AND ${DOCUMENT_ROW}`,
        )
        .bind(...spaces, ...chunk)
        .all<{ space_id: string; fid: string; name: string; value: string; member: string | null }>();
      for (const r of results) {
        const key = `${r.space_id}/${r.fid}`;
        let held = pairs.get(key);
        if (!held) pairs.set(key, (held = new Map()));
        held.set(r.name, { value: r.value, member: r.member });
      }
    }
    return { pairs, behind };
  });
}

/**
 * Which of the notes `keys` (`<space>/<fid>`, in the sections `open`) have
 * a custom view that no longer fits them, as the index last read them: true
 * where it fits, false where it does not, nothing where it has not been
 * read with its view. `behind` as `pairsIn` says it. Null when the database
 * cannot answer.
 */
export async function misfitsIn(
  env: Env,
  open: readonly OpenSection[],
  keys: readonly string[],
): Promise<{ fits: Map<string, boolean>; behind: boolean } | null> {
  if (open.length === 0 || keys.length === 0) return { fits: new Map(), behind: false };
  return withDb(env, async (db) => {
    const states = await readStates(db, open.map((o) => o.section.space));
    const behind = open.some((o) => !wholeAt(states.get(o.section.space), o.ws.seq));
    const fits = new Map<string, boolean>();
    // A question per section, on the rows' own key; the files as one list,
    // since D1 binds at most a hundred values.
    const bySpace = new Map<string, string[]>();
    for (const key of keys) {
      const cut = key.lastIndexOf("/");
      const space = key.slice(0, cut);
      bySpace.set(space, [...(bySpace.get(space) ?? []), key.slice(cut + 1)]);
    }
    for (const [space, fids] of bySpace) {
      const { results } = await db
        .prepare("SELECT fid, misfit FROM search_text WHERE space_id = ?1 AND fid IN (SELECT value FROM json_each(?2)) AND misfit IS NOT NULL")
        .bind(space, JSON.stringify(fids))
        .all<{ fid: string; misfit: number }>();
      for (const r of results) fits.set(`${space}/${r.fid}`, r.misfit === 0);
    }
    return { fits, behind };
  });
}

export type Match = { line?: number; text: string };

/** The lines of a document that contain the needle. Markdown lines are
 *  numbered as the file numbers them; an html page's are its text, unnumbered. */
function matchingLines(path: string, text: string, needle: string): { matches: Match[]; total: number } {
  const md = isMarkdownPath(path);
  const lines = (md ? text : textOf(text)).split("\n");
  const matches: Match[] = [];
  let total = 0;
  lines.forEach((raw, i) => {
    const line = md ? stripComments(raw) : raw;
    if (!line.toLowerCase().includes(needle)) return;
    total += 1;
    if (matches.length < MAX_LINES) matches.push({ ...(md ? { line: i + 1 } : {}), text: line.trim().slice(0, LINE_PREVIEW) });
  });
  return { matches, total };
}

/** Whether a document is called something holding the needle: its file name
 *  without the extension, as the sidebar shows it — not its folders'. */
const isCalled = (path: string, needle: string): boolean => basename(nameOf(path).stem).toLowerCase().includes(needle);

/** A document a search found: by its name, by its mirror row — `text` when
 *  the row holds the needle, `big` when it was too large to mirror — or both;
 *  `tagged` when its pairs hold every tag asked for; `facts`, its automatic
 *  tags. */
type Found = { doc: Searchable; section: Where; path: string; named: boolean; row: "text" | "big" | null; tagged: boolean; facts: DocFacts };

/** What to search for: one line of text, in the documents under `dir` ("" is
 *  everything the sections hold), at most `limit` of them — and only notes
 *  that have `tags`. Tags with no text find every such note, listed with no
 *  lines: that costs no reads, so no limit holds it. */
export type Ask = { query: string; dir: string; limit: number; tags: TagFilter[] };

/** What a request's `q` and `limit` ask for, beside the tags it narrows by,
 *  or why they ask for nothing. */
export function askOf(params: URLSearchParams, dir: string, tags: TagFilter[]): Ask | Refusal {
  const query = (params.get("q") ?? "").trim();
  if (query === "" && tags.length === 0) return new Refusal(400, "say what to search for");
  if (/[\r\n]/.test(query)) return new Refusal(400, "search for text within one line");
  return { query, dir, limit: limitOf(params), tags };
}

/** A search's `limit`: how many it shows of what it found. */
export function limitOf(params: URLSearchParams): number {
  const asked = Number(params.get("limit") ?? DEFAULT_LIMIT);
  return Number.isInteger(asked) && asked > 0 ? Math.min(asked, SEARCH_LIMIT_MAX) : DEFAULT_LIMIT;
}

/** One document a search found. */
export type Hit = {
  /** The section it is in, and its file there: the markdown, or the html of
   *  a document that has no markdown. */
  space: string;
  fid: string;
  /** That file's path, as the caller names paths. */
  path: string;
  matches: Match[];
  /** Matching lines beyond the ones in `matches`. */
  moreLines: number;
  /** Its name holds the text. */
  inName: boolean;
  /** Its text does not, on any line: the text was said in a comment. */
  inComments: boolean;
  /** When it was made and last changed, and by whom (src/tags.ts). */
  facts: DocFacts;
};

export type Searched = {
  hits: Hit[];
  /** Every document that matched, shown or not. */
  total: number;
  /** Documents too large to mirror, and not found by name either — or, when
   *  tags were asked for, whatever their name: never searched, and said so. */
  notSearched: { space: string; path: string }[];
  /** Sections beyond what one request opens. */
  left: Where[];
};

/**
 * Search `sections`. `{ indexing }` when the mirror had more to catch up on
 * than one request reads — that many documents are left, and the caller asks
 * again.
 */
export async function searchIn(
  env: Env,
  sections: readonly Where[],
  { query, dir, limit, tags }: Ask,
): Promise<Searched | { indexing: number } | Refusal> {
  const needle = query.toLowerCase();
  const up = await caughtUp(env, sections);
  if (up instanceof Refusal || "indexing" in up) return up;
  const { open, left, db } = up;

  const spent = up.reads;
  let rows: { space_id: string; fid: string; big: number }[] = [];
  let tagged: Set<string> | null = null;
  // Filters of a note's lines are the tags index's; the four automatic
  // tags are every document's facts, from the file list.
  const auto = tags.filter((f) => autoKindNamed(f.name) !== null);
  const lined = tags.filter((f) => autoKindNamed(f.name) === null);
  try {
    if (open.length > 0) {
      const spaces = open.map((o) => o.section.space);
      // With no text, only the rows too large to mirror: what is said not searched.
      const found = await db
        .prepare(
          `SELECT space_id, fid, folded IS NULL AS big FROM search_text
            WHERE space_id IN (${among(spaces.length)}) AND ${DOCUMENT_ROW} AND (folded IS NULL${needle === "" ? "" : " OR instr(folded, ?) > 0"})`,
        )
        .bind(...spaces, ...(needle === "" ? [] : [needle]))
        .all<{ space_id: string; fid: string; big: number }>();
      rows = found.results;
      if (lined.length > 0) tagged = await taggedIn(db, spaces, lined);
      else if (auto.length > 0 && needle === "") {
        // Nothing else to find documents by: those whose files say so.
        tagged = new Set();
        for (const { section, ws } of open) {
          for (const fid of await madeIn(db, ws.index, section.space, auto[0])) tagged.add(`${section.space}/${fid}`);
        }
      }
    }
  } catch {
    return unavailable();
  }

  const prefix = dir ? `${dir.toLowerCase()}/` : "";
  const docs = new Map<string, Found>();
  const found = (section: Where, fid: string, doc: Searchable): Found => {
    const k = `${section.space}/${fid}`;
    let f = docs.get(k);
    if (!f) docs.set(k, (f = { doc, section, path: shownPath(section, doc.text.file.path), named: false, row: null, tagged: false, facts: factsOf([doc.text.file]) }));
    return f;
  };
  // The documents found, by section: by their names, read off the list —
  // the files whose paths hold the text, then their names — by their rows,
  // and by their tags.
  const asked = new Map(open.map((o) => [o.section.space, new Set<string>()]));
  const named = new Set<string>();
  try {
    for (const { section, ws } of open) {
      if (needle === "") continue;
      for (const r of await ws.section.holding(needle)) {
        if (!isCalled(r.path, needle)) continue;
        asked.get(section.space)!.add(r.fid);
        named.add(`${section.space}/${r.fid}`);
      }
    }
  } catch {
    return unavailable();
  }
  for (const r of rows) asked.get(r.space_id)?.add(r.fid);
  for (const key of tagged ?? []) {
    const slash = key.indexOf("/");
    asked.get(key.slice(0, slash))?.add(key.slice(slash + 1));
  }
  for (const { section, ws } of open) {
    const among = await documentsAmong(ws.index, asked.get(section.space)!);
    const facts = await factsAmong(ws.index, among);
    for (const [fid, doc] of among) {
      const key = `${section.space}/${fid}`;
      const f = found(section, fid, doc);
      f.named = named.has(key);
      f.tagged = tagged?.has(key) ?? false;
      f.facts = facts.get(fid)!;
    }
  }
  for (const r of rows) {
    const f = docs.get(`${r.space_id}/${r.fid}`);
    if (f) f.row = Number(r.big) !== 0 ? "big" : "text";
  }
  const inDir = [...docs.values()].filter((r) => r.path.toLowerCase().startsWith(prefix));
  // What a document is called first: whoever typed a name is after that one.
  const matched = inDir
    .filter((r) => (tagged === null || r.tagged) && auto.every((f) => factsHold(r.facts, f)) && (needle === "" || r.named || r.row === "text"))
    .sort((a, b) => Number(b.named) - Number(a.named) || byName(a.path, b.path));
  // Only a row's lines cost a read; a name alone is already in the list.
  const shown: Found[] = [];
  let reads = Math.max(1, SEARCH_READS - spent);
  for (const hit of matched) {
    if (needle !== "" && shown.length === limit) break;
    if (hit.row === "text") {
      if (reads === 0) break;
      reads -= 1;
    }
    shown.push(hit);
  }

  const hits = await mapLimited(shown, READ_CONCURRENCY, async ({ doc, section, path, named, row, facts }): Promise<Hit> => {
    const text = row === "text" ? await blobText(section.env, doc.text) : null;
    const { matches, total } = text === null ? { matches: [], total: 0 } : matchingLines(path, text, needle);
    return {
      space: section.space,
      fid: doc.text.fid,
      path,
      matches,
      moreLines: total - matches.length,
      inName: named,
      inComments: row === "text" && total === 0,
      facts,
    };
  });
  return {
    hits,
    total: matched.length,
    notSearched: inDir
      .filter((r) => r.row === "big" && (tags.length > 0 || !r.named))
      .map((r) => ({ space: r.section.space, path: r.path })),
    left,
  };
}

/** A document that links to another: its section, its markdown file there,
 *  and that file's path as the caller names paths. */
export type Linker = { space: string; fid: string; path: string };

/**
 * The documents in `sections` that link to any of `targets` — the files of
 * one document — from the `links` index, caught up first, in the order of
 * the paths their caller names them by. A document gone since is none, and
 * so is the one whose files `targets` are. A device says the same of the
 * notes it holds (`linkers`, engine/src/links/mod.rs): change both.
 */
export async function linkersOf(
  env: Env,
  sections: readonly Where[],
  targets: readonly string[],
): Promise<{ linkers: Linker[]; left: Where[] } | { indexing: number } | Refusal> {
  const up = await caughtUp(env, sections);
  if (up instanceof Refusal || "indexing" in up) return up;
  const { open, left, db } = up;
  if (open.length === 0 || targets.length === 0) return { linkers: [], left };
  let rows: { space_id: string; fid: string }[];
  try {
    const found = await db
      .prepare(
        `SELECT DISTINCT space_id, fid FROM links
          WHERE target IN (${targets.map(() => "?").join(",")}) AND space_id IN (${open.map(() => "?").join(",")})`,
      )
      .bind(...targets, ...open.map((o) => o.section.space))
      .all<{ space_id: string; fid: string }>();
    rows = found.results;
  } catch {
    return new Refusal(503, "this needs the domain's database, which isn't answering — try again in a moment");
  }
  const linkers: Linker[] = [];
  for (const { section, ws } of open) {
    const mine = rows.filter((r) => r.space_id === section.space && !targets.includes(r.fid)).map((r) => r.fid);
    if (mine.length === 0) continue;
    for (const [fid, doc] of await documentsAmong(ws.index, mine)) {
      linkers.push({ space: section.space, fid, path: shownPath(section, doc.text.file.path) });
    }
  }
  linkers.sort((a, b) => byName(a.path, b.path));
  return { linkers, left };
}
