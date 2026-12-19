// Links between documents, for agents.
//
// An agent holds no copy of the workspace and never sees a sidecar or an
// id, so the worker does for it what the app does for a person:
//
//   · a read shows each link that has a record where its document is now,
//     and a named link saying its document's name now, as the agent's
//     person can open them; anything else is as stored (`shownNote`);
//   · a write keeps each link's record under the destination now written,
//     and gives a link the agent wrote one, by its path in its person's view
//     (`linksWritten`) — then what a save writes decides (`linksToSave`,
//     src/docLinks.ts), so a link into a section the note's readers are not
//     all in is stored as it was;
//   · `GET links` says what a document links to and what links to it;
//   · a move writes the links around it, in the notes its person's own
//     devices would write (linkRewrite.ts), and `POST links` goes on with
//     the ones its request did not reach;
//   · a comment links a document the way a note does (`linksInWords`,
//     src/docLinks.ts). Its words are stored as written and never rewritten,
//     so a comment the agent writes gets each link's record at once, by its
//     path in its person's view (`commentLinksWritten`), and a read of the
//     comments says beside each what its links open now (`commentLinks`).
//
// The rules of a link — its key, its record, its words — are
// src/docLinks.ts's; where a link is in a note's text is noteLinks.ts's.
//
//   GET  /api/agent/links?path=&from=1&to=1[&after=]
//   POST /api/agent/links   {from, to, kind, after?}

import { cursorOf, inSection, notBound, openTree, refuse, type Call } from "./agentCall";
import { driveFileFor, postDriveWords } from "./agentDrive";
import type { Section } from "./agentPlace";
import { readWorkspace } from "./bucket";
import { Refusal } from "./commit";
import { MD_EXTENSIONS, docExists, locate, nameOf, pathProblem, type Doc, type Entry, type Index } from "./documents";
import type { Env } from "./env";
import { json, readJsonObject } from "./http";
import { DRIVE_FILE_ID_RE, LIBRARY_FOLDER, blobKey } from "./layout";
import { rewriteLinks, type Moved, type Relinker } from "./linkRewrite";
import { storedPath } from "./mount";
import { driveLinkOf, labelOf, linksIn, mayLinkToDocuments, pathTarget, replaced, type WrittenLink } from "./noteLinks";
import { linkersOf } from "./search";
import { MAX_SECTIONS_READ, sharedEnv, spaceOf } from "./spaces";
import { isHtmlPath, isMarkdownPath } from "./workspace";
import {
  documentName,
  isNamedLink,
  linkKey,
  linksForSidecar,
  linksInWords,
  linksToSave,
  markdownDestination,
  shownLink,
  type DocumentIndex,
  type NoteLink,
  type WorkspaceDocument,
} from "../../src/docLinks";
import { parseEntityMeta, type EntityMeta, type LinkRecord } from "../../src/metaFile";
import { pageLinkOf } from "../../src/pageLink";

/** The section a call is answered in, as a document's `section` names it:
 *  null for Library. */
export const sectionOfCall = (c: Pick<Call, "env">): string | null => spaceOf(c.env) || null;

/** A section's files under the names its person uses, and the section a
 *  document of it says it is in: null for Library. */
type SectionFiles = { index: Index; section: string | null };

/** What one section answers for a set of ids and of paths: each document
 *  among them — a note, or an html page that is no note's rendition, the
 *  rule a list of them is made by (`documentsOf`, src/docLinks.ts). */
async function documentsIn(held: SectionFiles, ids: readonly string[], paths: readonly string[]): Promise<{ byPath: Map<string, WorkspaceDocument>; byId: Map<string, WorkspaceDocument> }> {
  const [at, files] = await Promise.all([held.index.atAll(paths), held.index.files(ids)]);
  const found = [...at, ...files].filter((e): e is Entry => e !== null);
  // An html page is a document of its own only when no note has its name.
  const pages = found.filter((e) => isHtmlPath(e.file.path));
  const stems = pages.map((e) => nameOf(e.file.path).stem);
  const notes = await held.index.atAll(stems.flatMap((stem) => MD_EXTENSIONS.map((ext) => `${stem}.${ext}`)));
  const renditions = new Set(stems.filter((_, i) => notes.slice(i * MD_EXTENSIONS.length, (i + 1) * MD_EXTENSIONS.length).some((e) => e !== null)).map((s) => s.toLowerCase()));
  const documentOf = (e: Entry | null): WorkspaceDocument | undefined => {
    if (!e) return undefined;
    const path = e.file.path;
    if (!isMarkdownPath(path) && (!isHtmlPath(path) || renditions.has(nameOf(path).stem.toLowerCase()))) return undefined;
    return { path, fileId: e.fid, section: held.section };
  };
  const byPath = new Map<string, WorkspaceDocument>();
  paths.forEach((p, i) => {
    const doc = documentOf(at[i]);
    if (doc) byPath.set(p.toLowerCase(), doc);
  });
  const byId = new Map<string, WorkspaceDocument>();
  for (const e of found) {
    const doc = documentOf(e);
    if (doc) byId.set(e.fid, doc);
  }
  return { byPath, byId };
}

/**
 * The documents an agent's person can open, read a section at a time as
 * links need them: the call's own section and Library first, then the
 * section a path names, and — for an id found in none of those — every
 * section the person is in. Each section is asked only for the ids and the
 * paths a request names, so a note's links cost what they name, never a
 * walk over every file. The index it answers knows those and no others:
 * every caller names up front each id and path it will look up.
 */
export class PersonDocs {
  /** By space, "" Library. */
  private readonly held = new Map<string, SectionFiles>();

  constructor(private readonly c: Call) {}

  /** The call's own section as it is now: a write's, in the change it makes. */
  own(index: Index): this {
    this.held.set(spaceOf(this.c.env), { index, section: sectionOfCall(this.c) });
    return this;
  }

  private async load(section: Section): Promise<void> {
    if (this.held.has(section.space)) return;
    const tree = await openTree(inSection(this.c, section));
    if (tree) this.held.set(section.space, { index: tree.index, section: section.space || null });
  }

  /** The documents that cover `ids` and `paths` (paths as the person names
   *  them, `Library/…`), as an index. A document this person cannot open is
   *  not in it. */
  async index(ids: readonly string[], paths: readonly string[]): Promise<DocumentIndex> {
    if (!this.held.has(spaceOf(this.c.env))) {
      const tree = await openTree(this.c);
      if (tree) this.held.set(spaceOf(this.c.env), { index: tree.index, section: sectionOfCall(this.c) });
    }
    const library = await this.c.places.at(LIBRARY_FOLDER);
    if (!(library instanceof Refusal) && typeof library !== "string") await this.load(library);
    for (const path of paths) {
      const at = await this.c.places.at(path);
      if (at instanceof Refusal || typeof at === "string") continue;
      await this.load(at);
    }
    const byPath = new Map<string, WorkspaceDocument>();
    const byId = new Map<string, WorkspaceDocument>();
    const take = (found: { byPath: Map<string, WorkspaceDocument>; byId: Map<string, WorkspaceDocument> }): void => {
      for (const [key, doc] of found.byPath) if (!byPath.has(key)) byPath.set(key, doc);
      for (const [fid, doc] of found.byId) {
        const had = byId.get(fid);
        if (!had || (doc.section ?? "") < (had.section ?? "")) byId.set(fid, doc);
      }
    };
    const asked = new Set<string>();
    for (const [space, held] of this.held) {
      asked.add(space);
      take(await documentsIn(held, ids, paths));
    }
    const missing = ids.filter((id) => !byId.has(id));
    if (missing.length > 0) {
      let opened = 0;
      for (const section of (await this.c.places.all()) ?? []) {
        if (asked.has(section.space)) continue;
        if ((opened += 1) > MAX_SECTIONS_READ) break;
        await this.load(section);
        const held = this.held.get(section.space);
        if (held) take(await documentsIn(held, missing, []));
      }
    }
    return {
      get list(): WorkspaceDocument[] {
        // Nothing the worker asks of a link reads every document (`sectionOf`
        // and `documentsFor`, src/docLinks.ts, are the apps').
        throw new Error("the worker's index of documents holds only what a request named");
      },
      byPath: { get: (key) => byPath.get(key), has: (key) => byPath.has(key) },
      byId: { get: (fid) => byId.get(fid), has: (fid) => byId.has(fid) },
    };
  }
}

/** What to write over a link so it reads `to`. */
function editsTo(link: WrittenLink, to: { href: string; words: string }): { at: readonly [number, number]; text: string }[] {
  if (!link.at) return [];
  return [
    ...(to.href !== link.href ? [{ at: link.at.dest, text: markdownDestination(to.href) }] : []),
    ...(to.words !== link.words ? [{ at: link.at.label, text: labelOf(to.words) }] : []),
  ];
}

/**
 * The note at `path` (as its person names it) as an agent reads it: each
 * link that has a record pointing where its document is now, and a named
 * one saying its document's name now — when the agent's person can open it.
 * Every other link is as stored.
 */
export async function shownNote(person: PersonDocs, path: string, text: string, records: readonly LinkRecord[]): Promise<string> {
  if (records.length === 0) return text;
  const filed = new Map(records.map((r) => [r.id, r.file]));
  const recorded = linksIn(text).flatMap((link) => {
    const key = linkKey(link.href);
    const file = key === null ? undefined : filed.get(key);
    return file === undefined || !link.at ? [] : [{ link, file }];
  });
  if (recorded.length === 0) return text;
  const docs = await person.index(
    recorded.map((r) => r.file),
    [],
  );
  return replaced(
    text,
    recorded.flatMap(({ link, file }) => {
      const doc = docs.byId.get(file);
      return doc ? editsTo(link, shownLink(path, link, doc)) : [];
    }),
  );
}

/** A destination's path, and what follows it (`#…`, `?…`). */
function cut(href: string): [string, string] {
  const at = href.search(/[#?]/);
  return at < 0 ? [href, ""] : [href.slice(0, at), href.slice(at)];
}

/**
 * What an agent's write of the note at `note.path` stores, given the text
 * it sends and the note as stored ("" for a new one) with its records.
 *
 * A link of the stored note that has a record is known by its destination
 * as stored or as a read showed it, and is taken back to the form the note
 * has, as the editor hands its links to a save (`writeLinks`,
 * src/linkMark.ts): words the agent changed stay its own. A link the
 * stored note did not have is the agent's own, and gets a record by its
 * path in its person's view, in any section, as a link picked in the
 * editor does. One that was there without a record is left to the rule for
 * those. Answers the text to store and the records its sidecar is to hold.
 */
export async function linksWritten(
  person: PersonDocs,
  note: { path: string; section: string | null },
  sent: string,
  stored: { text: string; records: readonly LinkRecord[] },
): Promise<{ text: string; records: LinkRecord[] }> {
  type Known = { link: WrittenLink; file: string; shown: { href: string; words: string } | null; raw: { dest: string; label: string } | null };
  // A text that links to no document is stored as sent, whatever the note held.
  if (!mayLinkToDocuments(sent)) return { text: sent, records: [] };
  const links = linksIn(sent);
  const keys = links.map((l) => linkKey(l.href));
  if (keys.every((k) => k === null)) return { text: sent, records: [] };
  const filed = new Map(stored.records.map((r) => [r.id, r.file]));
  const byKey = new Map<string, Known>();
  const withoutRecord = new Set<string>();
  for (const link of linksIn(stored.text)) {
    const key = linkKey(link.href);
    if (key === null) continue;
    const file = filed.get(key);
    if (file === undefined) withoutRecord.add(key);
    else if (!byKey.has(key)) {
      const raw = link.at ? { dest: stored.text.slice(...link.at.dest), label: stored.text.slice(...link.at.label) } : null;
      byKey.set(key, { link, file, shown: null, raw });
    }
  }
  // Every document the save below may look up: each record's, and where
  // each link's path leads from the note.
  const docs = await person.index(
    [...new Set([...stored.records.map((r) => r.file), ...[...byKey.values()].map((k) => k.file)])],
    [...new Set(keys.flatMap((k) => (k === null ? [] : (pathTarget(k, note.path) ?? []))))],
  );

  // Where a read showed each stored link.
  const byShown = new Map<string, Known>();
  for (const k of byKey.values()) {
    const doc = docs.byId.get(k.file);
    if (!doc) continue;
    k.shown = shownLink(note.path, k.link, doc);
    const key = linkKey(k.shown.href);
    if (key !== null && !byShown.has(key)) byShown.set(key, k);
  }
  const known = keys.map((key) => (key === null ? null : (byKey.get(key) ?? byShown.get(key) ?? null)));
  const asSaved: NoteLink[] = links.map((l, i): NoteLink => {
    const key = keys[i];
    const k = known[i];
    if (key === null) return { href: l.href, words: l.words };
    if (k) {
      const words = l.words === (k.shown?.words ?? k.link.words) ? k.link.words : l.words;
      const href = byKey.get(key) === k ? l.href : cut(k.link.href)[0] + cut(l.href)[1];
      return { href, words };
    }
    if (withoutRecord.has(key)) return { href: l.href, words: l.words };
    const target = pathTarget(key, note.path);
    const doc = target === null ? undefined : docs.byPath.get(target.toLowerCase());
    return doc?.fileId ? { href: l.href, words: l.words, made: doc.fileId } : { href: l.href, words: l.words };
  });
  const saved = linksToSave(note, asSaved, [...stored.records], docs);

  // Written over the agent's own text, so whatever else it changed stays;
  // a link that could not be placed keeps what it sent, and its record says so.
  const fileOf = new Map(saved.records.map((r) => [r.id, r.file]));
  const edits: { at: readonly [number, number]; text: string }[] = [];
  const records: LinkRecord[] = [];
  links.forEach((l, i) => {
    const out = saved.links[i];
    const file = fileOf.get(linkKey(out.href) ?? "");
    const k = known[i];
    if (l.at) {
      if (out.href !== l.href) edits.push({ at: l.at.dest, text: k?.raw && out.href === k.link.href ? k.raw.dest : markdownDestination(out.href) });
      if (out.words !== l.words) edits.push({ at: l.at.label, text: k?.raw && out.words === k.link.words ? k.raw.label : labelOf(out.words) });
    }
    const key = l.at ? linkKey(out.href) : keys[i];
    if (file !== undefined && key !== null && !records.some((r) => r.id === key)) records.push({ id: key, file });
  });
  return { text: replaced(sent, edits), records };
}

/* ---------- GET links ---------- */

/** A link of a document, as `links --from` answers it and as a comment's
 *  links are answered: the document it opens, as `doklin` names it, or
 *  `closed` — which says no more. */
export type From =
  | { words: string; path: string }
  | { words: string; closed: true }
  // A Drive file (`d-`): the path `doklin drive` names it by, and the version a link pins.
  | { words: string; path: string; drive: true; version?: number }
  | { words: string; drive: true };

/** What a link opens, to be found: a file by its id ("" for none), else a
 *  path; `key` is the destination a link to a document writes. */
type Ask = { words: string; key?: string; id?: string; path?: string | null; drive?: string; version?: number | null };

/** Each of `asks` as an answer says it, in order, each said once: a deleted
 *  file, one in a section the agent's person is not in and one that never
 *  was are each `closed`, alike. */
function opened(asks: readonly Ask[], docs: DocumentIndex, drives: ReadonlyMap<string, string | null> = new Map()): From[] {
  const out: From[] = [];
  const said = new Set<string>();
  for (const a of asks) {
    if (a.drive !== undefined) {
      const path = a.drive === "" ? "" : drives.get(a.drive);
      const entry: From =
        path === null || path === undefined
          ? { words: a.words, drive: true }
          : path === ""
            ? { words: a.words, closed: true }
            : { words: a.words, path, drive: true, ...(a.version ? { version: a.version } : {}) };
      const once = JSON.stringify(entry);
      if (!said.has(once)) {
        said.add(once);
        out.push(entry);
      }
      continue;
    }
    const found = a.id !== undefined ? docs.byId.get(a.id) : a.path ? docs.byPath.get(a.path.toLowerCase()) : undefined;
    // The words a read shows: a named link's are its document's name now.
    const words = found && a.key !== undefined && isNamedLink(a.words, a.key) ? documentName(found.path) : a.words;
    const entry: From = found ? { words, path: nameOf(found.path).stem } : { words, closed: true };
    const once = JSON.stringify(entry);
    if (said.has(once)) continue;
    said.add(once);
    out.push(entry);
  }
  return out;
}

const blobText = async (env: Env, e: Entry): Promise<string | null> => {
  const obj = await env.DATA.get(blobKey(e.fid, e.file.hash));
  return obj ? obj.text() : null;
};

/** Each link of a document's markdown to another document, in order, each
 *  said once: its text's, then its comments' (`linksInWords`), which link a
 *  document as the text does and go by the same records. */
async function linksFrom(c: Call, doc: Doc, files: Index): Promise<From[] | Refusal> {
  if (!doc.md) return [];
  const [text, metaText] = await Promise.all([blobText(c.env, doc.md), doc.meta ? blobText(c.env, doc.meta) : Promise.resolve(null)]);
  if (text === null) return new Refusal(503, "its content has not finished syncing — try again in a moment");
  const meta = parseEntityMeta(metaText ?? "");
  const filed = new Map(meta.links.map((r) => [r.id, r.file]));
  const said = [...meta.mthreads, ...meta.hthreads].flatMap((t) => t.comments.map((c) => c.body));
  const host = c.url.host.toLowerCase();
  let workspace: Promise<string | null> | undefined;
  const asks: Ask[] = [];
  for (const link of [...(mayLinkToDocuments(text) ? linksIn(text) : []), ...said.flatMap(linksInWords)]) {
    const drive = driveLinkOf(link.href);
    if (drive) {
      if (drive.domain !== host) continue;
      workspace ??= readWorkspace(sharedEnv(c.env)).then((w) => w?.id ?? null);
      asks.push({ words: link.words, drive: drive.workspace === (await workspace) ? drive.file : "", version: drive.version });
      continue;
    }
    const page = pageLinkOf(link.href);
    if (page) {
      if (page.domain !== host) continue;
      workspace ??= readWorkspace(sharedEnv(c.env)).then((w) => w?.id ?? null);
      asks.push({ words: link.words, id: page.workspace === (await workspace) ? page.file : "" });
      continue;
    }
    const key = linkKey(link.href);
    if (key === null) continue;
    const file = filed.get(key);
    asks.push(file !== undefined ? { words: link.words, key, id: file } : { words: link.words, key, path: pathTarget(key, doc.md.file.path) });
  }
  const docs = await new PersonDocs(c).own(files).index(
    asks.flatMap((a) => (a.id ? [a.id] : [])),
    asks.flatMap((a) => (a.path ? [a.path] : [])),
  );
  return opened(asks, docs, await drivePaths(c, asks));
}

/** How many Drive files one answer looks up: each is a few questions to the
 *  database, and a request has fifty. A link past them says it is to the
 *  Drive, and no more. */
const DRIVE_LOOKUPS = 10;

/** Where each Drive file `asks` names is, as the agent names it: a live file
 *  it can open; none for one deleted, one it cannot open, one purged and one
 *  that never was, alike; null for one not looked up. */
async function drivePaths(c: Call, asks: readonly Ask[]): Promise<Map<string, string | null>> {
  const out = new Map<string, string | null>();
  for (const id of new Set(asks.flatMap((a) => (a.drive ? [a.drive] : [])))) {
    if (out.size >= DRIVE_LOOKUPS) out.set(id, null);
    else {
      const found = await driveFileFor(c, id);
      out.set(id, found && found.file.deleted_at === null ? found.path : "");
    }
  }
  return out;
}

/* ---------- A comment's links ---------- */

/** The links to documents a comment's words write, each as what it opens is
 *  to be found: by the record its destination has, else by its path from
 *  the document the comment is on (`from`, as its person names it). */
function asksOf(body: string, from: string, filed: ReadonlyMap<string, string>): Ask[] {
  return linksInWords(body).flatMap((link): Ask[] => {
    const key = linkKey(link.href);
    if (key === null) return [];
    const file = filed.get(key);
    return [file !== undefined ? { words: link.words, key, id: file } : { words: link.words, key, path: pathTarget(key, from) }];
  });
}

const idsOf = (asks: readonly Ask[]): string[] => asks.flatMap((a) => (a.id ? [a.id] : []));
const pathsOf = (asks: readonly Ask[]): string[] => asks.flatMap((a) => (a.path ? [a.path] : []));

/**
 * What the links of each of `bodies` open for the agent's person, in the
 * order of `bodies`: the comments on the document at `from`, read by its
 * link records. A comment with no link to a document answers none, and
 * nothing is read when none has one.
 */
export async function commentLinks(person: PersonDocs, from: string, bodies: readonly string[], records: readonly LinkRecord[]): Promise<From[][]> {
  const filed = new Map(records.map((r) => [r.id, r.file]));
  const asks = bodies.map((body) => asksOf(body, from, filed));
  const all = asks.flat();
  if (all.length === 0) return asks.map(() => []);
  const docs = await person.index(idsOf(all), pathsOf(all));
  return asks.map((mine) => opened(mine, docs));
}

/**
 * What an agent's comment `said` on the document at `on.path` does about
 * the documents it links, given that document's sidecar: each link that has
 * no record yet gets one by its path in its person's view, in any section,
 * as a link the agent writes in a note does (`linksWritten`), since nothing
 * rewrites a comment later. Answers the link records the sidecar is to hold
 * (every one it had stays: this is no write of the text) and what each of
 * the comment's links opens. Nothing is read for a comment that links no
 * document.
 */
export async function commentLinksWritten(
  person: PersonDocs,
  on: { path: string; section: string | null },
  meta: EntityMeta,
  said: string,
): Promise<{ records: LinkRecord[]; links: From[] }> {
  const filed = new Map(meta.links.map((r) => [r.id, r.file]));
  const asks = asksOf(said, on.path, filed);
  if (asks.length === 0) return { records: meta.links, links: [] };
  const docs = await person.index(idsOf(asks), pathsOf(asks));
  const made: LinkRecord[] = [];
  for (const a of asks) {
    const doc = a.path ? docs.byPath.get(a.path.toLowerCase()) : undefined;
    if (a.key !== undefined && doc?.fileId && !made.some((r) => r.id === a.key)) made.push({ id: a.key, file: doc.fileId });
  }
  return { records: linksForSidecar(null, [said], [...made, ...meta.links], on, docs), links: opened(asks, docs) };
}

/**
 * What a document links to (`from`) and the documents that link to it
 * (`to`); with neither flag, both. `from` lists each link of its markdown to
 * another document, with its words: a deleted file, one in a section the
 * agent's person is not in and one that never was are each `closed`, alike.
 * `to` lists the documents its person can open that link to it, from the
 * `links` index (search.ts), caught up first as a search is; one they cannot
 * read is neither listed nor counted. A document they cannot open is one
 * that does not exist: the call is answered in its section (agentApi.ts).
 */
export async function getLinks(c: Call): Promise<Response> {
  const q = c.url.searchParams;
  const path = q.get("path") ?? "";
  const from = q.get("from") === "1";
  const to = q.get("to") === "1";
  const tree = await openTree(c);
  if (!tree) return notBound();
  const at = await locate(tree.index, path, null);
  if (at instanceof Refusal) return refuse(at);
  if (!docExists(at.doc)) return json({ error: `there is no document at "${path}"` }, 404);
  const doc = at.doc;
  const answer: Record<string, unknown> = { path: doc.stem };

  if (to || !from) {
    const all = await c.places.all();
    if (all === null) return json({ error: "this domain's database is not answering — try again in a moment" }, 503);
    const targets = [doc.md?.fid, doc.html?.fid].filter((f): f is string => f !== undefined);
    const after = cursorOf(c.url);
    const sections = all.slice(after);
    const found = await linkersOf(c.env, sections, targets);
    if (found instanceof Refusal) return refuse(found);
    if ("indexing" in found) return json({ indexing: true, pending: found.indexing }, 202);
    answer.to = found.linkers.map((l) => ({ path: nameOf(l.path).stem }));
    // More sections than one request opens: the rest are the next request's.
    if (found.left.length > 0) answer.next = after + sections.length - found.left.length;
  }
  if (from || !to) {
    const links = await linksFrom(c, doc, tree.index);
    if (links instanceof Refusal) return refuse(links);
    answer.from = links;
  }
  return json(answer);
}

/* ---------- The links around a move ---------- */

/** An agent, as who has links written: its person's My files is the one
 *  written in beside Library (a workspace agent has none), and it holds no
 *  note open itself. */
export const relinker = (c: Pick<Call, "who" | "auth">): Relinker => ({
  by: c.who.id,
  member: c.auth.agent?.workspace ? null : c.auth.memberId,
  device: null,
});

/** A move as `move` answers it (`kind`, `from`, `to`: paths as the agent's
 *  person names them, a document's without its extension), in the sections
 *  those paths are in. */
export function movedOf(kind: unknown, from: unknown, to: unknown, source: Section, dest: Section): Moved {
  const end = (section: Section, path: unknown) => ({
    space: section.space,
    env: section.env,
    path: storedPath(section, typeof path === "string" ? path : "", true) ?? "",
  });
  return { kind: kind === "folder" ? "folder" : "document", from: end(source, from), to: end(dest, to) };
}

/**
 * Go on writing the links around a move that was made: `from`, `to` and
 * `kind` as `move` answered them, `after` its `links.next` (or the last
 * answer's here). Answers what `move` answers under `links`: `{rewritten,
 * left, next?, skipped?}`, to be asked again while `left` is not 0. A `202`
 * while the index of links catches up, as a search's.
 */
export async function postLinks(c: Call): Promise<Response> {
  const body = await readJsonObject(c.request);
  if (!body) return json({ error: "invalid json body" }, 400);
  // A Drive file's rename names the file by its id (agentDrive.ts).
  if (typeof body.file === "string" && DRIVE_FILE_ID_RE.test(body.file)) {
    const round = await postDriveWords(c, body);
    return round instanceof Refusal ? refuse(round) : round;
  }
  const { from, to, kind, after } = body;
  if (typeof from !== "string" || typeof to !== "string" || (kind !== "document" && kind !== "folder") || (after !== undefined && typeof after !== "string")) {
    return json({ error: 'say what moved, as `move` answered it: {from, to, kind: "document" | "folder", after?}' }, 400);
  }
  const problem = pathProblem(from.replace(/^\/+|\/+$/g, "")) ?? pathProblem(to.replace(/^\/+|\/+$/g, ""));
  if (problem) return json({ error: problem }, 400);
  const source = await c.places.of(from, kind === "folder");
  if (source instanceof Refusal) return refuse(source);
  const dest = await c.places.of(to, kind === "folder");
  if (dest instanceof Refusal) return refuse(dest);
  const stem = (path: string): string => (kind === "document" ? nameOf(path).stem : path).replace(/^\/+|\/+$/g, "");
  const round = await rewriteLinks(relinker(c), movedOf(kind, stem(from), stem(to), source, dest), { after });
  if (round === "nothing") return json({ error: `there is nothing at "${to}" — say where it is now, as \`move\` answered it` }, 404);
  if (round instanceof Refusal) return refuse(round);
  if ("indexing" in round) return json({ indexing: true, pending: round.indexing }, 202);
  return json(round);
}
