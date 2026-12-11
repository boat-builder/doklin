// Search: which documents are called this or contain this text, with the
// lines — the question the app's own search asks (`search_workspace`,
// src-tauri/src/lib.rs), answered for a caller that has no copy of the folder.
//
//   GET /api/agent/search?q=&dir=&limit=      an agent's (agentDocs.ts)
//   GET /api/web/search?q=&limit=             a person's in a browser (webDocs.ts)
//
// A Worker cannot read every document on every search: each is a blob read,
// and a request may make fifty. So the text is mirrored into D1, one row per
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
//     and `search_state` the manifest etag every row was current at.
//     Comparing them with the manifest says what is stale; no text is read
//     to find out, and a mirror already at the manifest asks nothing more.
//   · A search catches the mirror up before it answers. A few stale
//     documents are read in the same request; more than that and the answer
//     is `202` with how many are left, and the caller asks again.
//   · A change the worker itself makes — an agent's, or a person's in a
//     browser — catches up straight away, so they find what they just wrote:
//     over a mirror that was current at the version the change was made to,
//     by the rows of the documents it touched alone. A change made on a Mac
//     is caught up by the next search, which compares every row —
//     deliberately not on the Mac's own manifest PUT, which would spend a
//     database write on every save for a mirror nobody may ask.
//   · Until somebody searches there is no mirror, and nothing here costs
//     anything.
//
// A document's name is read off the manifest, not the mirror: it is never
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
// narrows by `status:Doing` in one query (`taggedIn`, `pairsIn`).

import { Refusal, type Changes, type Committed } from "./commit";
import { byName, nameOf, type Entry, type Index } from "./documents";
import type { Env } from "./env";
import { textOf } from "./htmlText";
import { LIBRARY_FOLDER, MY_FILES_FOLDER, SEARCH_LIMIT_MAX, SHARED_FOLDER, blobKey } from "./layout";
import { shownPath } from "./mount";
import { linksIn, mayLinkToDocuments } from "./noteLinks";
import { ensureSchema, withDb } from "./schema";
import { MAX_SECTIONS_READ, sharedEnv, spaceOf, type Where } from "./spaces";
import { basename, isHtmlPath, isMarkdownPath, openWorkspace, type Workspace } from "./workspace";
import { stripComments } from "../../src/criticMarkup";
import { keyTarget, linkKey, linksInWords } from "../../src/docLinks";
import { META_SUFFIX, parseEntityMeta } from "../../src/metaFile";
import { pageLinkOf } from "../../src/pageLink";
import { keyedLines, type TagFilter } from "../../src/tags";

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
/** Reads of the bucket one search makes at most, of the fifty a request may:
 *  opening its sections, catching up, and cutting lines. */
const SEARCH_READS = 44;

/** Where a section's mirror is: the manifest etag it was last whole at, "" when it is not. */
type State = { etag: string };

/** What a document is read for, as one word in each row's signature: when it
 *  changes (a note's comments came to be read for their links), every row
 *  is stale, and each document is read again as a search or a move goes by. */
const READ_FOR = "r2";

/** Content a caller holds, by the key it is stored under (`blobKey`). */
export type Known = ReadonlyMap<string, string>;
const NOTHING_KNOWN: Known = new Map();

/** One document as search sees it: keyed by its markdown file, or by its
 *  html when it has no markdown. */
type Searchable = { text: Entry; meta: Entry | null; signature: string };

/** The document `e` is, as search keys one — or none: a sidecar, a board's
 *  file, or an html beside its markdown, which is that document's other
 *  version and not a document of its own. */
function searchableOf(index: Index, e: Entry | null): Searchable | null {
  if (!e) return null;
  const md = isMarkdownPath(e.file.path);
  if (!md && !isHtmlPath(e.file.path)) return null;
  const { stem } = nameOf(e.file.path);
  if (!md && index.doc(stem).md) return null;
  const meta = index.at(`${stem}${META_SUFFIX}`);
  return { text: e, meta, signature: `${READ_FOR}.${e.file.hash}.${meta?.file.hash ?? ""}` };
}

/** A section's documents as search keys them, by file id: one looked up as
 *  it is asked for, and all of them — a walk — only when a catch-up or a
 *  search needs every one, and then once for each version of the section's
 *  manifest an isolate holds. */
type Searchables = { get(fid: string): Searchable | null; all(): ReadonlyMap<string, Searchable> };

const everySearchable = new WeakMap<Index, Map<string, Searchable>>();

function searchables(index: Index): Searchables {
  return {
    get: (fid) => searchableOf(index, index.file(fid)),
    all: () => {
      let out = everySearchable.get(index);
      if (!out) {
        out = new Map();
        for (const e of index.all()) {
          const doc = searchableOf(index, e);
          if (doc) out.set(e.fid, doc);
        }
        everySearchable.set(index, out);
      }
      return out;
    },
  };
}

/**
 * The documents a change may have changed for search, by file id: the ones
 * of every name its files had before it and have after — a note it wrote,
 * the html beside one it moved, a sidecar's note. Whatever else the mirror
 * holds the change did not touch.
 */
function touchedDocuments(changes: Changes): Set<string> {
  const out = new Set<string>();
  for (const fid of changes.touched) {
    out.add(fid);
    for (const index of [changes.before, changes.after]) {
      const path = index.file(fid)?.file.path;
      if (path === undefined) continue;
      const lower = path.toLowerCase();
      const stem = lower.endsWith(META_SUFFIX) ? path.slice(0, -META_SUFFIX.length) : nameOf(path).stem;
      for (const ix of [changes.before, changes.after]) {
        const doc = ix.doc(stem);
        for (const e of [...doc.mds, doc.html]) if (e) out.add(e.fid);
      }
    }
  }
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

/**
 * The files the note at `path` in `space` links to, for the `links` index:
 * the links of its text and of every comment on it (`linksInWords`,
 * src/docLinks.ts), which links a document as the text does and shares its
 * records. A link with a record names its file; so does a *Copy link* to a
 * page of this workspace. A link without either goes by its path, under rule 3 of
 * what a save writes (`linksToSave`, src/docLinks.ts): only into the note's
 * own section or into Library, never from outside into a My files or
 * something shared. Where a share is is each person's own (agentPlace.ts),
 * so a path that names one, the note's own included, is not followed. A
 * private library (`top`) is at the top of the workspace on every device,
 * as Library and a My files are, under a name of its own that a path cannot
 * be held to.
 */
function targetsOf(
  space: string,
  top: boolean,
  path: string,
  text: string,
  metaText: string | null,
  own: Index,
  library: Index | null,
  workspace: string | null,
): string[] {
  const meta = metaText === null ? null : parseEntityMeta(metaText);
  const records = meta?.links ?? [];
  const said = meta ? [...meta.mthreads, ...meta.hthreads].flatMap((t) => t.comments.map((c) => c.body)) : [];
  const hrefs = [...(mayLinkToDocuments(text) ? linksIn(text) : []), ...said.flatMap(linksInWords)].map((link) => link.href);
  const mount = linkMount(space, top);
  const out = new Set<string>();
  for (const href of hrefs) {
    const page = pageLinkOf(href);
    if (page) {
      if (workspace !== null && page.workspace === workspace && page.file !== "") out.add(page.file);
      continue;
    }
    const key = linkKey(href);
    if (key === null) continue;
    const record = records.find((r) => r.id === key);
    if (record) {
      out.add(record.file);
      continue;
    }
    const target = keyTarget(key, `${mount}/${path}`)?.toLowerCase();
    if (target === undefined) continue;
    const inOwn = target.startsWith(`${mount.toLowerCase()}/`);
    const inLibrary = !inOwn && target.startsWith(`${LIBRARY_FOLDER.toLowerCase()}/`);
    const fid = inOwn
      ? own.at(target.slice(mount.length + 1))?.fid
      : inLibrary
        ? library?.at(target.slice(LIBRARY_FOLDER.length + 1))?.fid
        : undefined;
    if (fid !== undefined) out.add(fid);
  }
  return [...out];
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

type Pair = { name: string; value: string };

/** A note's frontmatter pairs, for the `tags` index: for each name, lower-
 *  cased, the first line keyed by it, when that line is a pair — the line a
 *  tag is read from (src/tags.ts, `matchesTags`). */
function pairsOf(text: string): Pair[] {
  const seen = new Set<string>();
  const out: Pair[] = [];
  for (const line of keyedLines(text)) {
    const name = line.key.toLowerCase();
    if (seen.has(name)) continue;
    seen.add(name);
    if (line.value !== null) out.push({ name, value: line.value });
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
                               AND json_extract(k.value, '$[2]') = tags.value)`,
        )
        .bind(space, JSON.stringify(chunk.map((r) => r.fid)), JSON.stringify(chunk.flatMap((r) => r.pairs.map((p) => [r.fid, p.name, p.value])))),
    );
  }
  // A statement for each 20; a pair already there is ignored, not written again.
  const all = rows.flatMap((r) => r.pairs.map((p) => [space, r.fid, p.name, p.value, p.value.toLowerCase()]));
  for (let i = 0; i < all.length; i += 20) {
    const chunk = all.slice(i, i + 20);
    out.push(
      db
        .prepare(`INSERT OR IGNORE INTO tags (space_id, fid, name, value, folded) VALUES ${chunk.map(() => "(?, ?, ?, ?, ?)").join(", ")}`)
        .bind(...chunk.flat()),
    );
  }
  return out;
}

/** Where each of these spaces' mirrors is; a space nobody has searched has
 *  no entry. */
async function readStates(db: D1Database, spaces: readonly string[]): Promise<Map<string, State>> {
  const { results } = await db
    .prepare(`SELECT space_id, etag FROM search_state WHERE space_id IN (${spaces.map(() => "?").join(",")})`)
    .bind(...spaces)
    .all<{ space_id: string; etag: string }>();
  return new Map(results.map((r) => [r.space_id, { etag: r.etag }]));
}

/** What the mirror's rows in `space` were read from (`Searchable.signature`):
 *  of the rows `fids` names, or of every row when it is null. A row with no
 *  signature is one to read again. */
async function signaturesOf(db: D1Database, space: string, fids: readonly string[] | null): Promise<Map<string, string | null>> {
  const out = new Map<string, string | null>();
  const rows = async (sql: string, ...values: string[]): Promise<void> => {
    const { results } = await db.prepare(sql).bind(space, ...values).all<{ fid: string; signature: string | null }>();
    for (const r of results) out.set(r.fid, r.signature);
  };
  if (fids === null) await rows("SELECT fid, signature FROM search_text WHERE space_id = ?");
  // D1 binds at most a hundred values: the space, and the files in rounds.
  else
    for (let i = 0; i < fids.length; i += 90) {
      const chunk = fids.slice(i, i + 90);
      await rows(`SELECT fid, signature FROM search_text WHERE space_id = ? AND fid IN (${among(chunk.length)})`, ...chunk);
    }
  return out;
}

/**
 * Bring the mirror of the space `env` is scoped to towards its manifest:
 * read what is stale, drop what is gone, and record what the rows now hold —
 * text, links and pairs alike, in one batch, so a row and the record of it never
 * disagree. Answers how many documents are still stale and how many blobs
 * this round read. `around` is asked for once, when a note is read. `known`
 * is content the caller holds, by the key it is stored under: what it has
 * just written is mirrored without being read back. `touched` is the only
 * documents that can be stale — a change's, when the mirror was whole at the
 * version it was made to (`mirrorAfter`) — and without it every one is
 * compared.
 */
async function catchUp(
  env: Env,
  db: D1Database,
  etag: string,
  index: Index,
  state: State,
  maxReads: number,
  around: () => Promise<Around>,
  known: Known = NOTHING_KNOWN,
  touched?: ReadonlySet<string>,
): Promise<{ pending: number; reads: number }> {
  const space = spaceOf(env);
  // Whether the space is a private library is the route's to say, which
  // opened it (`spaceEnv`): an id alone does not tell one from a share.
  const top = env.SPACE?.kind === "team";
  const docs = searchables(index);
  let stale: [string, Searchable][];
  let dead: string[];
  if (touched) {
    const held = await signaturesOf(db, space, [...touched]);
    stale = [...touched].flatMap((fid): [string, Searchable][] => {
      const w = docs.get(fid);
      return w && held.get(fid) !== w.signature ? [[fid, w]] : [];
    });
    dead = [...held.keys()].filter((fid) => docs.get(fid) === null);
  } else {
    const held = await signaturesOf(db, space, null);
    const want = docs.all();
    stale = [...want].filter(([fid, w]) => held.get(fid) !== w.signature);
    dead = [...held.keys()].filter((fid) => !want.has(fid));
  }
  if (stale.length === 0 && dead.length === 0) {
    if (state.etag !== etag) {
      await db.prepare("INSERT OR REPLACE INTO search_state (space_id, etag) VALUES (?, ?)").bind(space, etag).run();
    }
    return { pending: 0, reads: 0 };
  }
  // This request has read what it can: the next one goes on from here.
  if (stale.length > 0 && maxReads <= 0) return { pending: stale.length, reads: 0 };

  // As many as this round's budget allows — and always one, however large.
  const round: [string, Searchable][] = [];
  let reads = 0;
  let bytes = 0;
  for (const item of stale) {
    const w = item[1];
    const size = w.text.file.size + (w.meta?.file.size ?? 0);
    const tooLarge = size > MAX_MIRRORED_BYTES;
    const cost = tooLarge ? 0 : [w.text, w.meta].filter((e) => e !== null && !known.has(blobKey(e.fid, e.file.hash))).length;
    if (round.length > 0 && (reads + cost > maxReads || bytes + (tooLarge ? 0 : size) > CATCH_UP_BYTES)) break;
    reads += cost;
    bytes += tooLarge ? 0 : size;
    round.push(item);
  }

  const context = round.some(([, w]) => isMarkdownPath(w.text.file.path)) ? await around() : { library: null, workspace: null };
  const rows = await mapLimited(round, READ_CONCURRENCY, async ([fid, w]) => {
    if (w.text.file.size + (w.meta?.file.size ?? 0) > MAX_MIRRORED_BYTES) {
      return { fid, w, text: null as string | null, targets: [] as string[], pairs: [] as Pair[] };
    }
    const held = (e: Entry): Promise<string | null> => {
      const have = known.get(blobKey(e.fid, e.file.hash));
      return have === undefined ? blobText(env, e) : Promise.resolve(have);
    };
    const [text, metaText] = await Promise.all([held(w.text), w.meta ? held(w.meta) : Promise.resolve(null)]);
    // A blob that is not there yet is a sync still in flight: leave the row
    // stale, and the next catch-up reads it.
    if (text === null) return null;
    const path = w.text.file.path;
    const md = isMarkdownPath(path);
    const targets = md ? targetsOf(space, top, path, text, metaText, index, context.library, context.workspace) : [];
    return { fid, w, text: folded(path, text, metaText), targets, pairs: md ? pairsOf(text) : [] };
  });

  const statements: D1PreparedStatement[] = [];
  const read: { fid: string; targets: string[]; pairs: Pair[] }[] = [];
  let missed = 0;
  for (const row of rows) {
    if (row === null) {
      missed += 1;
      continue;
    }
    read.push(row);
    statements.push(
      db
        .prepare("INSERT OR REPLACE INTO search_text (space_id, fid, signature, folded) VALUES (?, ?, ?, ?)")
        .bind(space, row.fid, row.w.signature, row.text),
    );
  }
  // A note gone links to nothing and holds nothing; what a note read again
  // links to and holds replaces what it did, row by row.
  for (let i = 0; i < dead.length; i += 50) {
    const chunk = dead.slice(i, i + 50);
    const among = chunk.map(() => "?").join(",");
    statements.push(
      db.prepare(`DELETE FROM links WHERE space_id = ? AND fid IN (${among})`).bind(space, ...chunk),
      db.prepare(`DELETE FROM tags WHERE space_id = ? AND fid IN (${among})`).bind(space, ...chunk),
    );
  }
  statements.push(...linkRows(db, space, read), ...pairRows(db, space, read));
  for (let i = 0; i < dead.length; i += 50) {
    const chunk = dead.slice(i, i + 50);
    statements.push(
      db.prepare(`DELETE FROM search_text WHERE space_id = ? AND fid IN (${chunk.map(() => "?").join(",")})`).bind(space, ...chunk),
    );
  }
  const pending = stale.length - round.length + missed;
  statements.push(
    db.prepare("INSERT OR REPLACE INTO search_state (space_id, etag) VALUES (?, ?)").bind(space, pending === 0 ? etag : ""),
  );
  await db.batch(statements);
  return { pending, reads };
}

/**
 * After a change made through the document API: catch the mirror of the
 * section it was made in up to the manifest that change just stored — when
 * there is a mirror. Runs after the response where the runtime allows it,
 * and never fails the change it follows. `known` is what the change wrote,
 * when its caller holds it (`catchUp`).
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
      if (!state || state.etag === done.etag) return;
      const around = () => aroundOf(c.env, space === "" ? changes.after : null);
      // A mirror that was whole at the version the change was made to is
      // stale only where the change was.
      const touched = state.etag === done.over ? touchedDocuments(changes) : undefined;
      await catchUp(c.env, db, done.etag, changes.after, state, INLINE_READS, around, known, touched);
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

/** A section opened for reading its mirror: its tree and the documents in it. */
type Opened = { section: Where; ws: Workspace; want: Searchables };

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
): Promise<{ open: Opened[]; left: Where[]; reads: number; db: D1Database } | { indexing: number } | Refusal> {
  const covered = sections.slice(0, 1 + MAX_SECTIONS_READ);
  const left = sections.slice(covered.length);
  const open: Opened[] = [];
  for (const section of covered) {
    const ws = await openWorkspace(section.env);
    if (ws) open.push({ section, ws, want: searchables(ws.index) });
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
        const state = states.get(section.space) ?? { etag: "" };
        if (state.etag === ws.etag) continue;
        const round = await catchUp(section.env, db, ws.etag, ws.index, state, budget - reads, aroundOnce);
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

/** The notes of `spaces` whose pairs hold every filter, keyed
 *  `<space>/<fid>`: a name lower-cased, and a value whatever its case, or
 *  any value for a filter with none (src/tags.ts, `matchesTags`). */
async function taggedIn(db: D1Database, spaces: readonly string[], filters: readonly TagFilter[]): Promise<Set<string>> {
  const names = [...new Set(filters.map((f) => f.name.toLowerCase()))];
  const { results } = await db
    .prepare(`SELECT space_id, fid, name, folded FROM tags WHERE space_id IN (${among(spaces.length)}) AND name IN (${among(names.length)})`)
    .bind(...spaces, ...names)
    .all<{ space_id: string; fid: string; name: string; folded: string }>();
  const held = new Map<string, Map<string, string>>();
  for (const r of results) {
    const key = `${r.space_id}/${r.fid}`;
    let pairs = held.get(key);
    if (!pairs) held.set(key, (pairs = new Map()));
    pairs.set(r.name, r.folded);
  }
  const out = new Set<string>();
  for (const [key, pairs] of held) {
    const holds = filters.every((f) => {
      const folded = pairs.get(f.name.toLowerCase());
      return folded !== undefined && (f.value === null || folded === f.value.toLowerCase());
    });
    if (holds) out.add(key);
  }
  return out;
}

/**
 * What the `tags` index holds for the notes of `open`, for the names asked
 * (lower-cased): `<space>/<fid>` → name → the value as the note spells it.
 * `behind` when a section's index is not whole at its manifest now — what a
 * listing says rather than waits for. Null when the database can't say.
 */
export async function pairsIn(
  env: Env,
  open: readonly OpenSection[],
  names: readonly string[],
): Promise<{ pairs: Map<string, Map<string, string>>; behind: boolean } | null> {
  if (open.length === 0 || names.length === 0) return { pairs: new Map(), behind: false };
  return withDb(env, async (db) => {
    const spaces = open.map((o) => o.section.space);
    const states = await readStates(db, spaces);
    const behind = open.some((o) => states.get(o.section.space)?.etag !== o.ws.etag);
    const pairs = new Map<string, Map<string, string>>();
    // D1 binds at most a hundred values: the sections, and the names in rounds.
    for (let i = 0; i < names.length; i += 80) {
      const chunk = names.slice(i, i + 80);
      const { results } = await db
        .prepare(`SELECT space_id, fid, name, value FROM tags WHERE space_id IN (${among(spaces.length)}) AND name IN (${among(chunk.length)})`)
        .bind(...spaces, ...chunk)
        .all<{ space_id: string; fid: string; name: string; value: string }>();
      for (const r of results) {
        const key = `${r.space_id}/${r.fid}`;
        let held = pairs.get(key);
        if (!held) pairs.set(key, (held = new Map()));
        held.set(r.name, r.value);
      }
    }
    return { pairs, behind };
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
 *  `tagged` when its pairs hold every tag asked for. */
type Found = { doc: Searchable; section: Where; path: string; named: boolean; row: "text" | "big" | null; tagged: boolean };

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
  const asked = Number(params.get("limit") ?? DEFAULT_LIMIT);
  const limit = Number.isInteger(asked) && asked > 0 ? Math.min(asked, SEARCH_LIMIT_MAX) : DEFAULT_LIMIT;
  return { query, dir, limit, tags };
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

  const spent = 2 * open.length + up.reads;
  let rows: { space_id: string; fid: string; big: number }[] = [];
  let tagged: Set<string> | null = null;
  try {
    if (open.length > 0) {
      const spaces = open.map((o) => o.section.space);
      // With no text, only the rows too large to mirror: what is said not searched.
      const found = await db
        .prepare(
          `SELECT space_id, fid, folded IS NULL AS big FROM search_text
            WHERE space_id IN (${among(spaces.length)}) AND (folded IS NULL${needle === "" ? "" : " OR instr(folded, ?) > 0"})`,
        )
        .bind(...spaces, ...(needle === "" ? [] : [needle]))
        .all<{ space_id: string; fid: string; big: number }>();
      rows = found.results;
      if (tags.length > 0) tagged = await taggedIn(db, spaces, tags);
    }
  } catch {
    return unavailable();
  }

  const prefix = dir ? `${dir.toLowerCase()}/` : "";
  const docs = new Map<string, Found>();
  const found = (section: Where, fid: string, doc: Searchable): Found => {
    const k = `${section.space}/${fid}`;
    let f = docs.get(k);
    if (!f) docs.set(k, (f = { doc, section, path: shownPath(section, doc.text.file.path), named: false, row: null, tagged: false }));
    return f;
  };
  for (const { section, want } of open) {
    for (const [fid, doc] of want.all()) {
      if (needle !== "" && isCalled(doc.text.file.path, needle)) found(section, fid, doc).named = true;
      if (tagged?.has(`${section.space}/${fid}`)) found(section, fid, doc).tagged = true;
    }
  }
  const bySpace = new Map(open.map((o) => [o.section.space, o]));
  for (const r of rows) {
    const from = bySpace.get(r.space_id);
    const doc = from?.want.get(r.fid);
    if (from && doc) found(from.section, r.fid, doc).row = Number(r.big) !== 0 ? "big" : "text";
  }
  const inDir = [...docs.values()].filter((r) => r.path.toLowerCase().startsWith(prefix));
  // What a document is called first: whoever typed a name is after that one.
  const matched = inDir
    .filter((r) => (tagged === null || r.tagged) && (needle === "" || r.named || r.row === "text"))
    .sort((a, b) => Number(b.named) - Number(a.named) || byName(a.path, b.path));
  // Only a row's lines cost a read; a name alone is already in the manifest.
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

  const hits = await mapLimited(shown, READ_CONCURRENCY, async ({ doc, section, path, named, row }): Promise<Hit> => {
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
    };
  });
  return {
    hits,
    total: matched.length,
    notSearched: inDir
      .filter((r) => r.row === "big" && (tagged !== null || !r.named))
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
  const bySpace = new Map(open.map((o) => [o.section.space, o]));
  const linkers: Linker[] = [];
  for (const r of rows) {
    const from = bySpace.get(r.space_id);
    const doc = from?.want.get(r.fid);
    if (!from || !doc || targets.includes(r.fid)) continue;
    linkers.push({ space: r.space_id, fid: r.fid, path: shownPath(from.section, doc.text.file.path) });
  }
  linkers.sort((a, b) => byName(a.path, b.path));
  return { linkers, left };
}
