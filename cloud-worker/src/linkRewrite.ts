// Writing the links a move left stale, for a mover that holds no copy of
// the workspace.
//
// A rename or a move leaves the notes around it saying the old path, and a
// named link the old name (movedLinks.ts). A device writes them itself, in
// the notes it holds (`rewrite`, engine/src/links/moved.rs). A browser and
// an agent hold none: the worker writes them after the move it made for
// them (changes.ts), by the same rule (`afterMove`).
//
// Never in the move's own write. A browser holds each section's file list
// and is answered the number of a change it made (`seq`, webDocs.ts): a move
// that also rewrote the notes around it would change files it was not told
// of. So the notes are written after, each section's in one write of its
// own, which a browser and a Mac take in as any change made somewhere else.
//
// Which notes: the ones the `links` index names (search.ts), so nothing is
// read to find them. They are in the section the thing is in now, and, when
// that is Library, in the mover's own My files — the two places whose notes
// every device of the mover's would write. Somebody else's My files is not
// the mover's to write in. A private library is where Library is, at the top
// of the workspace, so its notes' links into Library are written when one of
// them moves in it; a move in Library leaves them as written, as it leaves
// the notes of every section but the mover's own My files, and their records
// still open what moved. A share is written for the links inside it and no
// others: where it sits is each person's own (`linkMount`, search.ts), so
// the path between one of its notes and Library is not the worker's to say,
// and such a link is left as it was written. A record still opens it.
//
// The index is read up before the move, not after (`indexBeforeMove`). A
// link with a record is in it by its file, whenever its note is read. A link
// with none is in it by the path it had when its note was read, and after
// the move that path leads nowhere: read then, nothing would say the link
// had led to what moved. A move changes no note, so what the index held
// before it is what linked where; and a move asked for while the index has
// more to read than a request reads is not made yet (`202`, as a search's)
// — when its asker said it waits (`wait`). One that did not is made at
// once: the routes answered `200` to every move before links were written,
// and whoever asks as it did then reads any `2xx` as "moved".
// What moved between sections was read again where it went, so its own
// notes are all looked at.
//
// How many: a request may call the bucket fifty times, the move's own calls
// among them, and a note costs up to four (its text and its sidecar, read
// and written). So one request writes a round of them (`ROUND_CALLS`) and
// answers how many it has yet to look at; the asker asks again from `next`
// until none are left (`POST links`, agentLinks.ts and webDocs.ts). A dry
// run counts them and reads none.
//
// A note somebody has open on another device is left alone (presence.ts):
// its links still open what moved, by their records, and the next save of
// it writes them where their documents are.
//
// What a note's links name is looked up as they are read (`Held`): a lookup
// answers from the rows in hand, and notes the ones it lacks; those are read
// in one question to each section, and the note's links are read again,
// until a reading asks for nothing it lacks. A note's text is parsed once.

import { Refusal, commit, newFileId, type Committed, type Tx } from "./commit";
import { ChangedIndex, MD_EXTENSIONS, docExists, nameOf, type Entry, type Index } from "./documents";
import type { Env } from "./env";
import { blobKey, contentTypeOf } from "./layout";
import { afterMove, isStandIn, standIn, type NotePlace } from "./movedLinks";
import { madeBefore, notePages, settleMove } from "./moves";
import { carryPages } from "./changes";
import { withDb } from "./schema";
import { catchUpOpen, linkMount, mirrorAfter, type OpenSection } from "./search";
import { kindOf, sharedEnv, spaceEnv } from "./spaces";
import type { LinksAnswer } from "./wire";
import { isHtmlPath, isMarkdownPath, openWorkspace, type Workspace } from "./workspace";
import { linksIn } from "./noteLinks";
import { relativePath, type DocumentIndex, type WorkspaceDocument } from "../../src/docLinks";
import { emptyMeta, metaFileOf, metaIsEmpty, parseEntityMeta, serializeEntityMeta, type LinkRecord } from "../../src/metaFile";

/** Calls to the bucket a round may make when it is all its request does… */
export const ROUND_CALLS = 32;
/** …and in the request that made the move, which has made its own. */
export const ROUND_CALLS_AFTER_MOVE = 28;
/** Stale documents the index is caught up by in the request that made the
 *  move: more than that and the asker asks again. */
const INDEX_READS_AFTER_MOVE = 6;
/** The calls a note costs at most: its text and its sidecar, read and written. */
const NOTE_CALLS = 4;
/** File ids one statement asks the index about (D1 binds a hundred values). */
const IDS_PER_STATEMENT = 80;

/** One end of a move: a section, and the path there as the section stores
 *  it — a document's without its extension, a folder's, "" a section's top. */
export type End = { space: string; env: Env; path: string };

/** What moved. Within a section, a file now at `to`, or under it, was at
 *  `from`: the rule a device goes by too (`was_at`, engine/src/links/moved.rs)
 *  — and true because a folder is never moved onto another (`moveWithin`,
 *  changes.ts). Between sections, a folder goes in parts and `to` may have
 *  held files of its own: what moved is what the section it left says went
 *  there (`Tombstone.to`), from the path it says. */
export type Moved = { kind: "document" | "folder"; from: End; to: End };

/** Who has the links written. */
export type Relinker = {
  /** What the writes are signed with. */
  by: string;
  /** The person: their own My files is written in beside Library. Null for
   *  a workspace agent, which has none. */
  member: string | null;
  /** Their own device, whose hold on a note does not leave it alone. */
  device: string | null;
};

/** Nothing to write, and nothing left. */
const NONE: LinksAnswer = { rewritten: 0, left: 0 };
/** Nobody can say yet: the asker asks again. */
const UNKNOWN: LinksAnswer = { rewritten: 0, left: null };

/** A file of what moved: where it is now, and where it was, each as its
 *  section stores it. */
type Step = { now: string; was: string };

/** A path at or under `a`, as it is at or under `b`: "" a section's top. */
function swapped(path: string, a: string, b: string): string {
  if (a === "") return b === "" ? path : `${b}/${path}`;
  const rest = path.slice(a.length);
  return b === "" ? rest.slice(1) : `${b}${rest}`;
}

/** The files of the document or the folder at `at`. */
async function partsAt(index: Index, kind: Moved["kind"], at: string): Promise<Entry[]> {
  if (kind === "folder") return at === "" ? index.all() : index.under(at);
  const doc = await index.doc(at);
  return [doc.md, doc.html, doc.meta].filter((e): e is Entry => e !== null);
}

/**
 * A section's files as a round holds them: a lookup answers from what is in
 * hand, at once — null for what is not, which it notes — and `answer` reads
 * every one noted since, in one question to the section. Whoever looked
 * something up looks again after it (`settled`).
 */
export class Held {
  private readonly byKey = new Map<string, Entry | null>();
  private readonly byId = new Map<string, Entry | null>();
  private readonly keys = new Set<string>();
  private readonly ids = new Set<string>();

  constructor(readonly index: Index) {}

  /** The file at `path`, whatever its case: null when there is none, or
   *  when it is not in hand yet. */
  at(path: string): Entry | null {
    const key = path.toLowerCase();
    const hit = this.byKey.get(key);
    if (hit === undefined) this.keys.add(key);
    return hit ?? null;
  }

  /** The file `fid`: null when there is none, or it is not in hand yet. */
  file(fid: string): Entry | null {
    const hit = this.byId.get(fid);
    if (hit === undefined) this.ids.add(fid);
    return hit ?? null;
  }

  /** Have `fids` in hand by the next `answer`. */
  want(fids: Iterable<string>): void {
    for (const fid of fids) if (!this.byId.has(fid)) this.ids.add(fid);
  }

  /** Read what was looked up and is not in hand. False when there was nothing. */
  async answer(): Promise<boolean> {
    if (this.keys.size === 0 && this.ids.size === 0) return false;
    const keys = [...this.keys];
    const ids = [...this.ids];
    this.keys.clear();
    this.ids.clear();
    const [at, files] = await Promise.all([this.index.atAll(keys), this.index.files(ids)]);
    keys.forEach((key, i) => this.byKey.set(key, at[i]));
    ids.forEach((fid, i) => this.byId.set(fid, files[i]));
    return true;
  }
}

/** Read what any section was asked and lacks. False when none lacked anything. */
async function answered(around: Around): Promise<boolean> {
  const asked = await Promise.all([...around.files.values()].map((held) => held.answer()));
  return asked.some(Boolean);
}

/** How many times a note's links are read before it is left as it is: each
 *  reading but the last finds something it did not have in hand. */
const MAX_READINGS = 6;

/** Whether a note in `viewer` reads a document in `space` by a path: its
 *  own section's, and Library's from a My files or a private library, which
 *  are beside it on every device (`tops`: the private libraries in hand). */
const sees = (viewer: string, space: string, tops: ReadonlySet<string>): boolean =>
  space === viewer || (space === "" && (viewer.startsWith("p-") || tops.has(viewer)));

/** A file's path as links are written from it and to it. */
const placed = (space: string, path: string, tops: ReadonlySet<string>): string => `${linkMount(space, tops.has(space))}/${path}`;

/** What moved, as the walk needs it: each file by its id, and the two
 *  sections. */
type Around = {
  from: string;
  to: string;
  steps: ReadonlyMap<string, Step>;
  /** Every section in hand, as it is once the move is made: by space, each
   *  in the form it stores its paths. */
  files: Map<string, Held>;
  /** The ones of them that are private libraries. */
  tops: ReadonlySet<string>;
};

/** Where the file `fid` of `space` was before the move. */
function wasAt(around: Around, space: string, fid: string, path: string): { space: string; path: string } {
  const step = space === around.to ? around.steps.get(fid) : undefined;
  return step ? { space: around.from, path: step.was } : { space, path };
}

/**
 * The documents a note in `viewer` can link to, before the move or after
 * it. A note's html version is given a stand-in id (movedLinks.ts): the one
 * it has where it was, in both lists, so a link to it by its path follows it.
 * Looked up as a link asks for one (`DocumentIndex`, src/docLinks.ts), in
 * the rows in hand (`Held`): a note's links cost what they name, never a
 * walk over every section's files. Nothing a moved note's links ask reads
 * the list of every document.
 */
function documents(around: Around, viewer: string, when: "before" | "after"): DocumentIndex {
  /** The document `e` of `space` is, as `viewer` sees it then — or none. */
  const documentOf = (space: string, e: Entry | null): WorkspaceDocument | undefined => {
    if (!e) return undefined;
    const md = isMarkdownPath(e.file.path);
    if (!md && !isHtmlPath(e.file.path)) return undefined;
    const was = wasAt(around, space, e.fid, e.file.path);
    const at = when === "before" ? was : { space, path: e.file.path };
    if (!sees(viewer, at.space, around.tops)) return undefined;
    const held = around.files.get(space)!;
    const stem = nameOf(e.file.path).stem;
    const rendition = !md && MD_EXTENSIONS.some((ext) => held.at(`${stem}.${ext}`) !== null);
    return {
      path: placed(at.space, at.path, around.tops),
      fileId: rendition ? standIn(placed(was.space, was.path, around.tops)) : e.fid,
      section: at.space || null,
    };
  };
  // Where each file that moved was, by its path there, lower-cased.
  let wasHere: Map<string, string> | undefined;
  const movedFrom = (path: string): string | undefined => {
    wasHere ??= new Map([...around.steps].map(([fid, step]) => [step.was.toLowerCase(), fid]));
    return wasHere.get(path);
  };
  /** The file at a placed path, lower-cased, before the move: one that moved
   *  away from it, or one that is there still and did not move. */
  const wasAtPath = (key: string): { space: string; e: Entry } | null => {
    for (const [space, index] of around.files) {
      const mount = `${linkMount(space, around.tops.has(space)).toLowerCase()}/`;
      if (!key.startsWith(mount) || !sees(viewer, space, around.tops)) continue;
      const path = key.slice(mount.length);
      const away = space === around.from ? movedFrom(path) : undefined;
      if (away !== undefined) {
        const e = around.files.get(around.to)!.file(away);
        if (e) return { space: around.to, e };
      }
      const e = index.at(path);
      if (e && !(space === around.to && around.steps.has(e.fid))) return { space, e };
    }
    return null;
  };
  /** The file at a placed path, lower-cased, once the move is made. */
  const nowAtPath = (key: string): { space: string; e: Entry } | null => {
    for (const [space, index] of around.files) {
      const mount = `${linkMount(space, around.tops.has(space)).toLowerCase()}/`;
      if (!key.startsWith(mount) || !sees(viewer, space, around.tops)) continue;
      const e = index.at(key.slice(mount.length));
      if (e) return { space, e };
    }
    return null;
  };
  const byPath = (key: string): WorkspaceDocument | undefined => {
    const hit = when === "before" ? wasAtPath(key) : nowAtPath(key);
    const doc = hit ? documentOf(hit.space, hit.e) : undefined;
    return doc && doc.path.toLowerCase() === key ? doc : undefined;
  };
  const byId = (id: string): WorkspaceDocument | undefined => {
    if (isStandIn(id)) {
      // A note's html, by where it was.
      const hit = wasAtPath(id.slice(1));
      const doc = hit ? documentOf(hit.space, hit.e) : undefined;
      return doc?.fileId === id ? doc : undefined;
    }
    let found: WorkspaceDocument | undefined;
    for (const [space, index] of around.files) {
      const doc = documentOf(space, index.file(id));
      if (doc?.fileId === id && (!found || (doc.section ?? "") < (found.section ?? ""))) found = doc;
    }
    return found;
  };
  return {
    get list(): WorkspaceDocument[] {
      // Only the apps ask it (`sectionOf` and `documentsFor`, src/docLinks.ts).
      throw new Error("a round's documents are looked up one by one");
    },
    byPath: { get: (key) => byPath(key.toLowerCase()), has: (key) => byPath(key.toLowerCase()) !== undefined },
    byId: { get: byId, has: (id) => byId(id) !== undefined },
  };
}

/** A note to look at: its section and its file there. */
type Candidate = { space: string; fid: string };

/** A note as `next` names it: neither a space's id nor a file's holds a slash. */
const keyOf = (c: Candidate): string => `${c.space}/${c.fid}`;

/**
 * The notes of `walked` whose links the move made stale, of the rows the
 * index holds for them: a row is a note and a file it links to. A link is
 * stale when the path it would be written with — from where the note is, to
 * where the file is — is not what it was, or when the file can be written
 * to by its path now and could not before, or the other way round. In the
 * order they are written: section by section as `walked` has them, each by
 * its file's id.
 */
export async function staleNotes(rows: readonly { space: string; fid: string; target: string }[], around: Around, walked: readonly string[]): Promise<Candidate[]> {
  // Every file the rows name, from every section in hand: one question each.
  const named = rows.flatMap((row) => [row.fid, row.target]);
  for (const held of around.files.values()) held.want(named);
  await answered(around);
  const find = (fid: string, from: string): { space: string; path: string } | null => {
    const first = [from, "", ...around.files.keys()];
    for (const space of first) {
      const file = around.files.get(space)?.file(fid);
      if (file) return { space, path: file.file.path };
    }
    return null;
  };
  const said = (note: { space: string; path: string }, doc: { space: string; path: string }): string | null =>
    sees(note.space, doc.space, around.tops)
      ? relativePath(placed(note.space, note.path, around.tops), placed(doc.space, doc.path, around.tops))
      : null;
  const stale = new Map<string, Candidate>();
  for (const row of rows) {
    if (!walked.includes(row.space) || stale.has(keyOf(row))) continue;
    const note = around.files.get(row.space)?.file(row.fid)?.file;
    if (!note || !isMarkdownPath(note.path)) continue;
    const doc = find(row.target, row.space);
    if (!doc) continue;
    const noteNow = { space: row.space, path: note.path };
    const before = said(wasAt(around, row.space, row.fid, note.path), wasAt(around, doc.space, row.target, doc.path));
    if (said(noteNow, doc) !== before) stale.set(keyOf(row), { space: row.space, fid: row.fid });
  }
  return [...stale.values()].sort(inOrder(walked));
}

/** The order notes are written in: section by section as `walked` has them,
 *  each by its file's id. */
const inOrder =
  (walked: readonly string[]) =>
  (a: Candidate, b: Candidate): number =>
    walked.indexOf(a.space) - walked.indexOf(b.space) || (a.fid < b.fid ? -1 : a.fid > b.fid ? 1 : 0);

/** The calls a round has left, and what it read: a write that lost a race
 *  is made again (commit.ts), and reads nothing twice. */
class Calls {
  private readonly read = new Map<string, string | null>();
  private readonly put = new Set<string>();

  constructor(private left: number) {}

  has(calls: number): boolean {
    return this.left >= calls;
  }

  spend(calls: number): void {
    this.left -= calls;
  }

  /** A file's text as the list in hand names it. */
  async text(tx: Tx, fid: string): Promise<string | null> {
    const key = blobKey(fid, (await tx.file(fid))!.hash);
    if (!this.read.has(key)) {
      this.left -= 1;
      this.read.set(key, await tx.readText(fid));
    }
    return this.read.get(key) ?? null;
  }

  wrote(key: string): void {
    if (this.put.has(key)) return;
    this.put.add(key);
    this.left -= 1;
  }
}

const sameRecords = (a: readonly LinkRecord[], b: readonly LinkRecord[]): boolean =>
  a.length === b.length && a.every((r) => b.some((o) => o.id === r.id && o.file === r.file));

/** What one section's write did: the notes it looked at, in order, and the
 *  ones of them it wrote. */
type Written = { looked: number; rewritten: number };

/**
 * Look at `notes` of one section, in order, for as long as `calls` last,
 * and write the ones the move left stale: the text, and the sidecar's link
 * records with it, as an agent's own write of a note does (`writeVersion`,
 * agentDocs.ts). `known` takes what was written, by the key it is stored
 * under.
 */
async function writeNotes(tx: Tx, space: string, notes: readonly string[], around: Around, calls: Calls, known: Map<string, string>): Promise<Written> {
  const here: Around = { ...around, files: new Map(around.files).set(space, new Held(tx.index)) };
  const index = tx.index;
  const lists = new Map<string, DocumentIndex>();
  const docs = (viewer: string, when: "before" | "after"): DocumentIndex => {
    const key = `${when} ${viewer}`;
    let list = lists.get(key);
    if (!list) lists.set(key, (list = documents(here, viewer, when)));
    return list;
  };
  const encode = (text: string): Uint8Array => new TextEncoder().encode(text);
  known.clear();
  const done: Written = { looked: 0, rewritten: 0 };
  for (const fid of notes) {
    if (!calls.has(NOTE_CALLS)) break;
    done.looked += 1;
    const file = await tx.file(fid);
    // Gone, or no longer a note, since the index was read.
    if (!file || !isMarkdownPath(file.path)) continue;
    const text = await calls.text(tx, fid);
    // Not stored yet: a sync still in flight, whose device writes it whole.
    if (text === null) continue;
    const sidecar = await index.at(metaFileOf(file.path));
    const meta = sidecar ? parseEntityMeta((await calls.text(tx, sidecar.fid)) ?? "") : emptyMeta();

    const was = wasAt(here, space, fid, file.path);
    const before: NotePlace = { path: placed(was.space, was.path, around.tops), section: was.space || null };
    const after: NotePlace = { path: placed(space, file.path, around.tops), section: space || null };
    // What its comments say: a link in one keeps its record (movedLinks.ts).
    const said = [...meta.mthreads, ...meta.hthreads].flatMap((t) => t.comments.map((c) => c.body));
    const links = linksIn(text);
    const read = () => afterMove({ before, after }, { text, records: meta.links, said }, { before: docs(was.space, "before"), after: docs(space, "after") }, links);
    let next = read();
    let readings = 1;
    while (await answered(here)) {
      // What it named that was not in hand is now: read it again.
      if ((readings += 1) > MAX_READINGS) break;
      next = read();
    }
    if (readings > MAX_READINGS || !next) continue;

    if (next.text !== text) {
      const stored = await tx.write(fid, file.path, encode(next.text), contentTypeOf(file.path));
      calls.wrote(blobKey(fid, stored.hash));
      known.set(blobKey(fid, stored.hash), next.text);
    }
    if (!sameRecords(meta.links, next.records)) {
      const held = { ...meta, links: next.records };
      if (metaIsEmpty(held)) {
        if (sidecar) await tx.remove(sidecar.fid);
      } else {
        const path = sidecar?.file.path ?? metaFileOf(file.path);
        const id = sidecar?.fid ?? newFileId();
        const said = serializeEntityMeta(held);
        const stored = await tx.write(id, path, encode(said), contentTypeOf(path));
        calls.wrote(blobKey(id, stored.hash));
        known.set(blobKey(id, stored.hash), said);
      }
    }
    done.rewritten += 1;
  }
  return done;
}

type Open = { space: string; env: Env; ws: Workspace };

/** The calls opening a section makes at most: its row in the database,
 *  and for Library the workspace's own record. */
const openCalls = (space: string): number => (space === "" ? 2 : 1);

/** The sections whose notes are written for a move to `to`: the one the
 *  thing is in now, and the mover's own My files beside Library. */
function walkedBy(who: Relinker, to: Pick<End, "space" | "env">): { space: string; env: Env }[] {
  const walked = [{ space: to.space, env: to.env }];
  if (to.space === "" && who.member !== null) {
    const mine = `p-${who.member.slice(2)}`;
    walked.push({ space: mine, env: spaceEnv(sharedEnv(to.env), { id: mine, kind: "private", parent: null }) });
  }
  return walked;
}

/**
 * Before a move is made: the index of links read up to the sections as
 * they are — the ones whose notes the move will have written, and for a dry
 * run the one the thing leaves, whose index says what its own notes link to.
 * `{ indexing }`: there was more to read than this request reads, the move
 * is not to be made yet, and its asker, who said it waits, asks again.
 * `{ spent }`: go on — these calls to the bucket were made for it. Also
 * when the database cannot say: a move does not wait on what may never
 * answer, and its `links` will say that nobody knows.
 */
export async function indexBeforeMove(
  who: Relinker,
  from: Pick<End, "space" | "env">,
  to: Pick<End, "space" | "env">,
  dry = false,
): Promise<{ indexing: number } | { spent: number }> {
  if (kindOf(from.env) === "document" || kindOf(to.env) === "document") return { spent: 0 };
  const sections = walkedBy(who, to);
  if (dry && !sections.some((s) => s.space === from.space)) sections.push({ space: from.space, env: from.env });
  let spent = 0;
  try {
    const open: OpenSection[] = [];
    for (const s of sections) {
      spent += openCalls(s.space);
      const ws = await openWorkspace(s.env);
      if (ws) open.push({ section: { space: s.space, mount: "", env: s.env }, ws });
    }
    const up = await catchUpOpen(to.env, open);
    if (up instanceof Refusal) return { spent };
    if ("indexing" in up) return up;
    // A move between sections has calls for itself and no others (`acrossCalls`, changes.ts).
    if (up.reads > 0 && from.space !== to.space && !dry) return { indexing: 0 };
    return { spent: spent + up.reads };
  } catch {
    return { spent };
  }
}

/**
 * One round of writing the links around `moved`: the notes from `after` on
 * (`LinksAnswer.next`; the start when there is none), as many as `calls`
 * allow. With `dry` the move is not made yet: the answer is how many notes
 * it would write, and no note is read or written. `{ indexing }` when the
 * index of links has more to read than this request reads (search.ts): the
 * asker asks again. "nothing" when there is nothing where the move is said
 * to have put it.
 */
export async function rewriteLinks(
  who: Relinker,
  moved: Moved,
  opts: { after?: string; dry?: boolean; calls?: number; indexReads?: number } = {},
): Promise<LinksAnswer | { indexing: number } | "nothing" | Refusal> {
  const round = await roundOf(who, moved, opts);
  // Where the links are, for the move asked again (moves.ts).
  if (!opts.dry && typeof round === "object" && "left" in round) await settleMove(moved.to.env, moved.to, round);
  return round;
}

async function roundOf(
  who: Relinker,
  moved: Moved,
  opts: { after?: string; dry?: boolean; calls?: number; indexReads?: number },
): Promise<LinksAnswer | { indexing: number } | "nothing" | Refusal> {
  const { from, to } = moved;
  // A shared document is one document: nothing in its section links by a path.
  if (kindOf(from.env) === "document" || kindOf(to.env) === "document") return NONE;
  const calls = new Calls(opts.calls ?? ROUND_CALLS);
  const across = from.space !== to.space;

  const opened = new Map<string, Open>();
  const open = async (space: string, env: Env): Promise<Open | null> => {
    const have = opened.get(space);
    if (have) return have;
    calls.spend(openCalls(space));
    const ws = await openWorkspace(env);
    if (!ws) return null;
    const section = { space, env, ws };
    opened.set(space, section);
    return section;
  };
  const there = await open(to.space, to.env);
  const source = await open(from.space, from.env);
  if (!there || !source) return "nothing";

  // What moved: where each file is, and where it was.
  const steps = new Map<string, Step>();
  if (opts.dry) {
    for (const e of await partsAt(source.ws.index, moved.kind, from.path)) {
      steps.set(e.fid, { was: e.file.path, now: swapped(e.file.path, from.path, to.path) });
    }
  } else if (!across) {
    for (const e of await partsAt(there.ws.index, moved.kind, to.path)) {
      steps.set(e.fid, { now: e.file.path, was: swapped(e.file.path, to.path, from.path) });
    }
  } else {
    const arrived = await partsAt(there.ws.index, moved.kind, to.path);
    const left = await source.ws.section.rows(arrived.map((e) => e.fid));
    const prefix = from.path === "" ? "" : `${from.path.toLowerCase()}${moved.kind === "folder" ? "/" : "."}`;
    for (const e of arrived) {
      const gone = left.get(e.fid);
      if (gone?.gone && gone.to === to.space && gone.path.toLowerCase().startsWith(prefix)) steps.set(e.fid, { now: e.file.path, was: gone.path });
    }
  }
  if (steps.size === 0) return "nothing";

  // The mover's own My files, beside Library; and Library, which the notes
  // of a My files and of a private library link into.
  const walked: string[] = [];
  for (const section of walkedBy(who, to)) if (await open(section.space, section.env)) walked.push(section.space);
  const beside = (end: End): boolean => end.space.startsWith("p-") || kindOf(end.env) === "team";
  if (beside(to) || beside(from)) await open("", sharedEnv(to.env));
  const tops = new Set([...opened].filter(([, o]) => kindOf(o.env) === "team").map(([space]) => space));

  const around: Around = { from: from.space, to: to.space, steps, files: new Map(), tops };
  for (const [space, section] of opened) around.files.set(space, new Held(section.ws.index));
  if (opts.dry) {
    // As the sections are once the move is made.
    const leaving = new ChangedIndex(source.ws.index);
    const arriving = across ? new ChangedIndex(there.ws.index) : leaving;
    const files = await source.ws.index.files([...steps.keys()]);
    for (const e of files) {
      if (!e) continue;
      await leaving.set(e.fid, null);
      await arriving.set(e.fid, { ...e.file, path: steps.get(e.fid)!.now });
    }
    around.files.set(from.space, new Held(leaving));
    around.files.set(to.space, new Held(arriving));
  }

  // The index, whole for every section it is asked about: a note it has yet
  // to read may link to what moved. Before a move that is the section the
  // thing is still in, too: its index holds what its own notes link to.
  const asked = opts.dry && across ? [...walked, from.space] : walked;
  const up = await catchUpOpen(
    to.env,
    asked.map((space) => ({ section: { space, mount: "", env: opened.get(space)!.env }, ws: opened.get(space)!.ws })),
    opts.indexReads,
  );
  if (up instanceof Refusal || "indexing" in up) return up;
  calls.spend(up.reads);

  const documentsMoved = [...steps].filter(([, s]) => isMarkdownPath(s.now) || isHtmlPath(s.now)).map(([fid]) => fid);
  const notesMoved = documentsMoved.filter((fid) => isMarkdownPath(steps.get(fid)!.now));
  const leased = [...new Set([from.space, ...walked])];
  const found = await withDb(to.env, async (db) => {
    const among = (n: number): string => Array.from({ length: n }, () => "?").join(",");
    const rows: D1PreparedStatement[] = [];
    for (const [column, ids] of [
      ["target", documentsMoved],
      ["fid", notesMoved],
    ] as const) {
      for (let i = 0; i < ids.length; i += IDS_PER_STATEMENT) {
        const chunk = ids.slice(i, i + IDS_PER_STATEMENT);
        rows.push(
          db
            .prepare(`SELECT space_id AS space, fid, target FROM links WHERE space_id IN (${among(asked.length)}) AND ${column} IN (${among(chunk.length)})`)
            .bind(...asked, ...chunk),
        );
      }
    }
    const leases = db
      .prepare(`SELECT space_id AS space, path, device_id AS device FROM leases WHERE until > ? AND space_id IN (${among(leased.length)})`)
      .bind(Date.now(), ...leased);
    const [held, ...linked] = await db.batch([leases, ...rows]);
    return {
      leases: held.results as { space: string; path: string; device: string }[],
      rows: linked.flatMap((r) => r.results as { space: string; fid: string; target: string }[]),
    };
  });
  if (found === null) return new Refusal(503, "this needs the domain's database, which isn't answering — try again in a moment");

  // A row of a note that is to move is of the note where it will be.
  const rows = opts.dry && across ? found.rows.map((r) => (r.space === from.space && steps.has(r.fid) ? { ...r, space: to.space } : r)) : found.rows;
  const stale = await staleNotes(rows, around, walked);
  // What moved between sections was read into the index where it went: a
  // link with no record in it is in no row, so each of its notes is looked at.
  if (across && !opts.dry) {
    const have = new Set(stale.map(keyOf));
    for (const fid of notesMoved) if (!have.has(keyOf({ space: to.space, fid }))) stale.push({ space: to.space, fid });
    stale.sort(inOrder(walked));
    around.files.get(to.space)!.want(notesMoved);
    await answered(around);
  }

  // A note somebody has open — where it is, or where it was — is left alone.
  // One the mover's own device has open is theirs to have written, and is
  // written first: by the request that made the move, so the page that
  // shows it reads it again with the move's own answer, not under what is
  // typed into it some rounds later.
  const leasedTo = (devices: readonly { space: string; path: string; device: string }[]): ((c: Candidate) => boolean) => {
    const held = new Set(devices.map((l) => `${l.space}/${l.path}`));
    return (c) => {
      const path = around.files.get(c.space)!.file(c.fid)!.file.path;
      const was = wasAt(around, c.space, c.fid, path);
      return held.has(`${c.space}/${path.toLowerCase()}`) || held.has(`${was.space}/${was.path.toLowerCase()}`);
    };
  };
  const isOpen = leasedTo(found.leases.filter((l) => l.device !== who.device));
  const isOwn = leasedTo(found.leases.filter((l) => l.device === who.device));
  const todo = stale.filter((c) => !isOpen(c));
  const skipped = stale.length - todo.length;
  const own = todo.filter(isOwn);
  const others = todo.filter((c) => !isOwn(c));
  // From the note after the one `after` names — which may be gone since: the order says where that is.
  const order = (key: string): [number, string] => {
    const slash = key.indexOf("/");
    return [walked.indexOf(key.slice(0, slash)), key.slice(slash + 1)];
  };
  const past = (c: Candidate, key: string): boolean => {
    const [section, fid] = order(key);
    return walked.indexOf(c.space) > section || (walked.indexOf(c.space) === section && c.fid > fid);
  };
  const first = opts.after === undefined ? own : [];
  const rest = [...first, ...(opts.after === undefined ? others : others.filter((c) => past(c, opts.after!)))];
  const answer = (rewritten: number, looked: number): LinksAnswer => {
    const left = rest.length - looked;
    // Where the next round starts is a place in the order of the others.
    const next = looked > first.length ? keyOf(rest[looked - 1]) : opts.after;
    return {
      rewritten,
      left,
      ...(left > 0 && next !== undefined ? { next } : {}),
      ...(skipped > 0 && opts.after === undefined ? { skipped } : {}),
    };
  };
  if (opts.dry || rest.length === 0) return answer(0, 0);

  // In the order of `rest`, a write for each run of notes of one section.
  let rewritten = 0;
  let looked = 0;
  while (looked < rest.length) {
    const space = rest[looked].space;
    let end = looked;
    while (end < rest.length && rest[end].space === space) end += 1;
    const notes = rest.slice(looked, end).map((c) => c.fid);
    // The write's own two calls, and a note's.
    if (!calls.has(2 + NOTE_CALLS)) break;
    calls.spend(2);
    const env = opened.get(space)!.env;
    const known = new Map<string, string>();
    const done: Committed<Written> | Refusal = await commit(env, who.by, (tx) => writeNotes(tx, space, notes, around, calls, known));
    if (done instanceof Refusal) {
      if (rewritten === 0) return done;
      break;
    }
    rewritten += done.value.rewritten;
    looked += done.value.looked;
    // Before the answer, not after it: the asker's next round reads the index.
    await mirrorAfter({ env, ctx: undefined }, done, known);
    if (done.value.looked < notes.length) break;
  }
  return answer(rewritten, looked);
}

/**
 * A round in the request that made the move. Whatever comes of it the move
 * was made, and its answer says so: a round that could not be made, or
 * could not say, is one the asker asks for again (`left` null). `spent` is
 * the calls to the bucket the request has made beyond a write's two: the
 * move's own between sections (`acrossCalls`, changes.ts), and the index's
 * before it (`indexBeforeMove`).
 */
export async function linksAfterMove(
  who: Relinker,
  moved: Moved,
  opts: { dry?: boolean; spent?: number; after?: string } = {},
): Promise<LinksAnswer> {
  const calls = opts.dry ? ROUND_CALLS : ROUND_CALLS_AFTER_MOVE - (opts.spent ?? 0);
  if (calls < 2 + NOTE_CALLS) return UNKNOWN;
  try {
    const round = await rewriteLinks(who, moved, {
      dry: opts.dry,
      calls,
      after: opts.after,
      indexReads: opts.dry ? undefined : INDEX_READS_AFTER_MOVE,
    });
    if (round === "nothing") return NONE;
    return round instanceof Refusal || "indexing" in round ? UNKNOWN : round;
  } catch {
    return UNKNOWN;
  }
}

/**
 * The same move asked again by whoever made it (moves.ts): its answer never
 * reached them — Cloudflare stopped the request, past its CPU limit — and
 * now nothing is at `from`, because the move was made. Answered as the move
 * was, with its links written on from where the last round left off, and
 * the pages of a move between sections carried where it went when they had
 * not been. Null when no such move is noted, or what it moved is no longer
 * where it went. `paths` is what each end was asked as, as its section
 * stores it — a document is noted without its extension, and a move into a
 * folder names the folder — and `kind` what was asked to move, when the
 * asker said.
 */
export async function movedAgain(
  who: Relinker & { origin: string },
  from: { space: string; env: Env; paths: string[] },
  to: { space: string; env: Env; paths: string[] },
  kind?: Moved["kind"],
): Promise<Record<string, unknown> | null> {
  const note = await madeBefore(from.env, who.by, from.space, from.paths);
  if (!note || note.to.space !== to.space || (kind !== undefined && note.kind !== kind)) return null;
  const went = note.to.path.toLowerCase();
  const into = went.includes("/") ? went.slice(0, went.lastIndexOf("/")) : "";
  if (!to.paths.some((p) => p.toLowerCase() === went || p.toLowerCase() === into)) return null;
  const ws = await openWorkspace(to.env);
  const there = ws && (note.kind === "document" ? docExists(await ws.index.doc(note.to.path)) : await ws.index.isFolder(note.to.path));
  if (!there) return null;
  let unpublished: string[] = [];
  if (note.pages) {
    unpublished = await carryPages({ by: who.by, ctx: undefined, origin: who.origin }, { space: to.space, mount: "", env: to.env }, note.pages);
    await notePages(to.env, note.to, null);
  }
  const moved: Moved = {
    kind: note.kind,
    from: { space: from.space, env: from.env, path: note.from.path },
    to: { space: to.space, env: to.env, path: note.to.path },
  };
  const links = note.done ? NONE : await linksAfterMove(who, moved, { after: note.after ?? undefined });
  // Nothing is where it was, so nothing of it is left to move.
  const { remaining: _remaining, ...answer } = note.answer;
  return { ...answer, ...(unpublished.length > 0 ? { unpublished } : {}), links };
}
