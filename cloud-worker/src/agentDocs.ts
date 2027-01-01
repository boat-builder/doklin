// The document routes of the document API: what a
// folder holds, a document's content and what is known about it, and the
// three ways an agent changes the tree — write, remove, move.
//
//   GET    /api/agent/tree?dir=&deep=1[&where=][&after=]
//   GET    /api/agent/doc?path=&v=md|html[&clean=1][&info=1]
//   GET    /api/agent/search?q=&dir=&limit=[&where=][&after=][&only=docs|drive][&kind=][&type=]
//                                    documents, and Drive files (`drive`, `driveMore`, agentDrive.ts)
//   PUT    /api/agent/doc?path=&v=[&force=1][&dry=1]      if-rev: <n> | *
//   DELETE /api/agent/doc?path=&v=[&dry=1]
//   GET    /api/agent/view?path=                           a note's custom view
//   PUT    /api/agent/view?path=[&force=1][&dry=1]         if-rev: <n> | *
//   DELETE /api/agent/view?path=[&dry=1]
//   POST   /api/agent/move                                 {from, to, dryRun?, wait?}
//
// Every path names a document (documents.ts, `locate`) — by its stem or by a
// version's full name — or, for a move, a folder: the CLI sends what was
// typed and is told what it turned out to be. Nothing else is here: the one
// other file that syncs, a folder's `boards.json`, is the apps' alone
// (documents.ts).
//
// Every change goes through `commit` (commit.ts), so a document's files land
// in one write of the file list or not at all, and the public map is kept
// true in that same write. What a removal or a move does to the list is not this
// file's: a person in a browser makes the same ones (changes.ts).
//
// A call is answered in the section its path is in (agentPlace.ts), with
// every path under the folder that section is at. Three routes look at more
// than one: a listing or a search of a folder that holds something shared —
// the workspace itself and `Shared with me` are two — and a move from one
// section to another. A note's links are read and written as they are now,
// wherever their documents are (agentLinks.ts).
//
// Something shared is its people's, and an agent does not change who can
// open anything. So it renames a shared folder or document, and moves one
// inside the section it sits in; deleting one, moving one anywhere else, and
// moving a folder that holds one to another section are refused with a
// sentence: its person does those in Doklin, which says who gains or loses
// what first.
//
// A listing's notes carry their tags, and `where=name:value` (repeatable, or
// a name alone for any value) narrows a listing or a search to the notes
// that have them, from the index the search catch-up keeps (search.ts). A
// write of a note is held to the tag list where it changes a tag's line
// (tagList.ts).
//
// A note's custom view (docs/views.md) is read, written and removed by the
// note's name on a route of its own, never by its file's: a worker from
// before views answers the route 404, which a client reads as "too old",
// where a flag it did not know would have written the view over the note. A view Doklin cannot read
// is refused with the reader's sentence; one that does not fit its note is
// stored as sent, and the answer says what does not fit (`fitOf`), as the
// answer to every write of a note with a view does: that is when an agent
// can fix it.

import { PAGE, change, cursorOf, inSection, notBound, openTree, refuse, type Call } from "./agentCall";
import { itemPath, takenIn, type Section, type SectionRow, type Shared } from "./agentPlace";
import { readWorkspace } from "./bucket";
import { PAGE_ROWS } from "./files";
import {
  acrossCalls,
  moveAcross,
  moveWithin,
  removeDocument,
  removeVersion,
  removeView,
  removedAgain,
  repointPages,
  sentAgain,
  versionPath,
} from "./changes";
import { Refusal, newFileId, type Tx } from "./commit";
import {
  Index,
  VERSION_WORD,
  addressesOf,
  basename,
  byName,
  dirOf,
  docExists,
  docRow,
  htmlBehind,
  listFolder,
  listPage,
  locate,
  nameOf,
  noDocument,
  noFolder,
  pathProblem,
  primaryOf,
  versionFlag,
  type Doc,
  type Entry,
  type DocRow,
  type Listing,
  type Named,
  type Version,
  type ViewInfo,
} from "./documents";
import type { Env } from "./env";
import { PersonDocs, linksWritten, movedOf, relinker, sectionOfCall, shownNote } from "./agentLinks";
import { notesOn } from "./agentNotes";
import { driveFolder, findDrive, noDriveFolder, searchForAgent } from "./agentDrive";
import { asksSomething, driveAskOf } from "./driveTags";
import { mentionsBefore, peopleWritten } from "./agentPeople";
import { json, readJsonObject } from "./http";
import { indexBeforeMove, linksAfterMove, movedAgain } from "./linkRewrite";
import { moveNotes } from "./moves";
import {
  DRIVE_FILE_ID_RE,
  ID_RE,
  MAX_FILE_BYTES,
  SHARED_FOLDER,
  SPACE_ID_RE,
  blobKey,
  contentTypeOf,
  inDrive,
  validItemName,
} from "./layout";
import type { PublicEntry } from "./manifest";
import { listDirectory } from "./members";
import { tellAfter, type Tagged } from "./notifications";
import { shownPath, storedPath } from "./mount";
import { askOf, catchUpOpen, limitOf, mirrorAfter, misfitsIn, pairsIn, searchIn, type HeldPair, type OpenSection } from "./search";
import { renameSpace, sharedEnv, spaceOf } from "./spaces";
import type { DirectoryEntry } from "./wire";
import { filtersOf, listedFilters, peopleKept, readTagList, readyFilters, tagsKept, todayOf } from "./tagList";
import { isHtmlPath } from "./workspace";
import { isBoardsFile } from "../../src/boards";
import { documentName, linksForSidecar } from "../../src/docLinks";
import { proseOf, samePeople } from "../../src/docPeople";
import { CRITIC_BLOCK_RE, parseSpans, stripComments } from "../../src/criticMarkup";
import {
  META_SUFFIX,
  emptyMeta,
  metaFileOf,
  metaIsEmpty,
  parseEntityMeta,
  serializeEntityMeta,
  type EntityMeta,
  type LinkRecord,
  viewFileOf,
} from "../../src/metaFile";
import {
  autoKindNamed,
  factsHold,
  isAutoTag,
  keyedLines,
  noteTagOf,
  noteTags,
  valueHolds,
  type DocFacts,
  type NoteTag,
  type TagDef,
  type TagFilter,
} from "../../src/tags";
import { integrationBy } from "../../src/integrations";
import { readView, VIEW_MAX_BYTES } from "../../src/viewFile";
import { inspectParts } from "../../src/viewTemplate";
import { fitOf, viewFit, noteOutline } from "../../src/viewFit";

/** A header value that survives the wire: paths are not always ASCII. */
const headerText = (s: string): string => encodeURIComponent(s);

/** Text out of bytes, or null when they are not UTF-8. */
function utf8(bytes: Uint8Array): string | null {
  try {
    return new TextDecoder("utf-8", { fatal: true, ignoreBOM: false }).decode(bytes);
  } catch {
    return null;
  }
}

/* ---------- Reading ---------- */

const sameName = (a: string, b: string): boolean => a.toLowerCase() === b.toLowerCase();

const under = (path: string, dir: string): boolean => dir === "" || path.toLowerCase().startsWith(`${dir.toLowerCase()}/`);
const noDatabase = (): Response => json({ error: "this domain's database is not answering — try again in a moment" }, 503);

/** A listing's cursor counts sections in this many: section × span + the
 *  files of it listed already. More than a section can hold, and a whole
 *  number, which is what a client takes a cursor for (cli/src/commands.rs,
 *  `Pages::all`). */
const SECTION_SPAN = 2 ** 32;

/** The sections whose files are at or under a folder: the one the folder is
 *  in, then whatever is shared beneath it, in the order of their paths. */
function sectionsUnder(all: readonly Section[], at: Section | "workspace" | "shared", dir: string): Section[] {
  if (at === "workspace") return [...all];
  if (at === "shared") return all.filter((s) => s.share && under(itemPath(s.share), SHARED_FOLDER));
  return [at, ...all.filter((s) => s.share && s.space !== at.space && under(itemPath(s.share), dir))];
}

/**
 * What something shared puts in a listing of `dir` without being opened:
 * the folders between `dir` and it, itself when it is a folder, and — when
 * the listing is not deep and it is a document right there — a row that
 * says only that it is there, and shared.
 */
function impliedBy(share: Shared, kind: Section["kind"], dir: string, deep: boolean, listing: Listing & { documents: Row[] }): void {
  const item = itemPath(share);
  if (!under(item, dir)) return;
  const segs = item.slice(dir === "" ? 0 : dir.length + 1).split("/");
  const upTo = (n: number): string => item.slice(0, item.length - segs.slice(n).join("/").length - (n < segs.length ? 1 : 0));
  const last = kind === "folder" ? segs.length : segs.length - 1;
  for (let i = 1; i <= last && (deep || i === 1); i += 1) {
    const folder = upTo(i);
    if (!listing.folders.some((f) => sameName(f, folder))) listing.folders.push(folder);
  }
  if (!deep && kind === "document" && segs.length === 1) listing.documents.push({ path: item, shared: true });
}

/** A listing's row: a document with its versions, or one shared right there
 *  that a listing which is not deep does not open. */
type Row = (DocRow | { path: string; shared: true }) & { tags?: NoteTag[] };

export async function getTree(c: Call): Promise<Response> {
  const { url, places } = c;
  const dir = (url.searchParams.get("dir") ?? "").replace(/^\/+|\/+$/g, "");
  const deep = url.searchParams.get("deep") === "1";
  const after = cursorOf(url);
  const asked = filtersOf(url.searchParams, "where");
  if (asked instanceof Refusal) return refuse(asked);
  const at = await places.at(dir, true);
  if (at instanceof Refusal) return refuse(at);
  if (at === "workspace" && !(await readWorkspace(c.env))) return notBound();

  const listing: Listing & { documents: Row[]; sections?: SectionRow[] } = { dir, folders: [], documents: [] };
  // What is shared changes a listing only where there is some: a section
  // nothing is shared from is read alone, as it always was.
  const all = await places.all();
  if (all === null) return noDatabase();
  const within = sectionsUnder(all, at, dir);
  if (at === "workspace") {
    // The sections themselves, and who can open each: said once, on the first page.
    const sections = await places.sections();
    if (sections === null) return noDatabase();
    listing.folders.push(...sections.map((s) => s.path));
    if (after === 0) listing.sections = sections;
  }
  if (after === 0) {
    for (const s of within) if (s.share && (at === "workspace" ? deep : true)) impliedBy(s.share, s.kind, dir, deep, listing);
  }

  // The folder's own section, and with `deep` everything shared beneath it:
  // as many sections as a request opens, and a page of files from them
  // (`PAGE_ROWS`). The cursor says where the next request goes on: which
  // section, and how many of its files are listed already.
  const reading = typeof at === "string" ? (deep ? within : []) : deep ? within : [at];
  let section = Math.floor(after / SECTION_SPAN);
  let offset = after % SECTION_SPAN;
  let files = 0;
  let opens = 0;
  const opened: OpenSection[] = [];
  // Each folder once, whatever its case.
  const listed = new Set(listing.folders.map((f) => f.toLowerCase()));
  const add = (inside: Listing): void => {
    for (const folder of inside.folders) {
      if (listed.has(folder.toLowerCase())) continue;
      listed.add(folder.toLowerCase());
      listing.folders.push(folder);
    }
    listing.documents.push(...inside.documents);
  };
  while (section < reading.length && opens < PAGE && files < PAGE_ROWS) {
    const s = reading[section];
    opens += 1;
    const ws = await places.open(s);
    if (!ws) {
      if (s.kind === "shared") return notBound();
      section += 1;
      offset = 0;
      continue;
    }
    opened.push({ section: s, ws });
    const own = typeof at !== "string" && s.space === at.space;
    const where = own ? dir : s.mount;
    if (!(own ? deep : s.kind !== "document")) {
      add(await listFolder(ws.tree(s), where));
      section += 1;
      offset = 0;
      continue;
    }
    const limit = PAGE_ROWS - files;
    const page = await listPage(ws.tree(s), where, offset, limit);
    add(page.listing);
    files += page.files;
    if (page.files < limit) {
      section += 1;
      offset = 0;
    } else offset += page.files;
  }
  // A section is there with nothing in it; any other folder is what is in it.
  const nothing = listing.folders.length + listing.documents.length === 0;
  if (nothing && after === 0 && typeof at !== "string" && !sameName(dir, at.mount)) {
    const own = opened.find(({ section: s }) => s.space === at.space);
    return refuse(own ? await noFolder(own.ws.tree(at), dir) : new Refusal(404, `there is no folder "${dir}"`));
  }
  listing.folders.sort(byName);
  listing.documents.sort((a, b) => byName(a.path, b.path));
  const next = section < reading.length ? { next: section * SECTION_SPAN + offset } : {};
  return withTags(c, listing, opened, asked, next);
}

/** A note's tags from what the index holds for it, as `noteTags` reads them
 *  from its text: in the list's order, spelled as the list spells them. */
function tagsHeld(pairs: Map<string, HeldPair>, list: readonly TagDef[]): NoteTag[] {
  const out: NoteTag[] = [];
  for (const def of list) {
    const pair = pairs.get(def.name.toLowerCase());
    const tag = pair === undefined ? null : noteTagOf(def, pair.value);
    if (tag) out.push(tag);
  }
  return out;
}

/** Whether a listed document holds every filter: a note's pairs, as the
 *  index holds them, its lines' filters, and its facts the four automatic
 *  tags'. A row that only says something is shared there holds none. */
const holds = (row: Row, pairs: Map<string, HeldPair> | undefined, where: readonly TagFilter[]): boolean =>
  where.every((f) => {
    if (autoKindNamed(f.name)) return !("shared" in row) && factsHold(row, f);
    const pair = pairs?.get(f.name.toLowerCase());
    return valueHolds(pair?.value ?? null, f, pair?.member ?? undefined);
  });

/** A document's facts with whoever made and last changed it named, beside
 *  their ids, as the directory names them. */
const namedFacts = (facts: DocFacts, names: ReadonlyMap<string, string>): DocFacts & { createdByName?: string; editedByName?: string } => ({
  ...facts,
  ...(facts.createdBy && names.has(facts.createdBy) ? { createdByName: names.get(facts.createdBy) } : {}),
  ...(facts.editedBy && names.has(facts.editedBy) ? { editedByName: names.get(facts.editedBy) } : {}),
});

/** A listing's row with its facts named (`namedFacts`). */
const namedRow = (row: Row, names: ReadonlyMap<string, string>): Row => ("shared" in row ? row : { ...row, ...namedFacts(row, names) });

/** A filter as a caller is told it was read: the day of Created or Edited
 *  without the span it was compared with. */
const said = ({ span: _span, ...f }: TagFilter): TagFilter => f;

/**
 * A listing with each note's tags, as the index holds them — and with
 * `where`, only the documents that have them, once the index has caught up
 * (a `202` while it reads, as a search's) when one asks after a note's
 * lines. Without `where` the index is not waited for: `tagsBehind` says it
 * has not read the latest changes yet. A note with a custom view says
 * whether the view fits it, from the same index (`misfitsIn`), and
 * `fitBehind` the same of that. Every document says who made it and who
 * last changed it, by name.
 */
async function withTags(
  c: Call,
  listing: Listing & { documents: Row[] },
  opened: readonly OpenSection[],
  asked: readonly TagFilter[],
  extra: Record<string, unknown>,
): Promise<Response> {
  if (listing.documents.length === 0 && asked.length === 0) return json({ ...listing, ...extra });
  const [list, names] = await Promise.all([readTagList(c.env), namesOf(c.env)]);
  const listed = listedFilters(asked, list, todayOf(c.url.searchParams));
  if (listed instanceof Refusal) return refuse(listed);
  const where = await readyFilters(c.env, c.auth, c.url.searchParams, listed, list);
  const answer = (documents: Row[], more: Record<string, unknown> = {}): Response =>
    json({
      ...listing,
      // Narrowed to documents, the folders they are in say nothing.
      ...(where.length > 0 ? { folders: [], where: where.map(said) } : {}),
      documents: documents.map((row) => namedRow(row, names)),
      ...extra,
      ...more,
    });
  const lined = where.filter((f) => !autoKindNamed(f.name));
  const viewed = listing.documents.some((row) => !("shared" in row) && row.view);
  // No tag a note's lines hold is listed or asked after, and no note has a
  // view: the index is not read.
  if (!list.some((d) => !isAutoTag(d)) && !viewed) return answer(listing.documents.filter((row) => holds(row, undefined, where)));
  if (lined.length > 0) {
    const up = await catchUpOpen(c.env, opened);
    if (up instanceof Refusal) return refuse(up);
    if ("indexing" in up) return json({ indexing: true, pending: up.indexing }, 202);
  }
  const tagged = list.some((d) => !isAutoTag(d));
  const held = await pairsIn(c.env, opened, tagged ? list.map((d) => d.name.toLowerCase()) : []);
  if (held === null) {
    if (lined.length > 0) return json({ error: "this needs the domain's database, which isn't answering — try again in a moment" }, 503);
    return answer(listing.documents.filter((row) => holds(row, undefined, where)), { tagsBehind: true, ...(viewed ? { fitBehind: true } : {}) });
  }
  // A row's note: its markdown file, in the first section that holds it
  // where the listing names it. Asked of each section once, for the rows
  // listed, not built for every file the sections have.
  const notes = listing.documents.map((row) => {
    if ("shared" in row || !row.md) return null;
    const dir = dirOf(row.path);
    return dir ? `${dir}/${row.md.file}` : row.md.file;
  });
  const asking = notes.filter((p): p is string => p !== null);
  const keys = new Map<string, string>();
  for (const { section, ws } of opened) {
    const found = await ws.tree(section).atAll(asking);
    asking.forEach((path, i) => {
      const e = found[i];
      if (e && !keys.has(path.toLowerCase())) keys.set(path.toLowerCase(), `${section.space}/${e.fid}`);
    });
  }
  // Whether each view fits its note, for the notes that have one.
  const viewedKeys = listing.documents.flatMap((row, i) => {
    const key = !("shared" in row) && row.view && notes[i] !== null ? keys.get(notes[i]!.toLowerCase()) : undefined;
    return key === undefined ? [] : [key];
  });
  const fit = viewedKeys.length > 0 ? await misfitsIn(c.env, opened, viewedKeys) : { fits: new Map<string, boolean>(), behind: false };
  const documents: Row[] = [];
  for (const [i, row] of listing.documents.entries()) {
    const note = notes[i];
    const key = note === null ? undefined : keys.get(note.toLowerCase());
    const pairs = key === undefined ? undefined : held.pairs.get(key);
    const tags = pairs ? tagsHeld(pairs, list) : [];
    if (!holds(row, pairs, where)) continue;
    const fits = key === undefined || !fit ? undefined : fit.fits.get(key);
    const shown = !("shared" in row) && row.view && fits !== undefined ? { ...row, view: { ...row.view, fits } } : row;
    documents.push(tags.length > 0 ? { ...shown, tags } : shown);
  }
  const behind = lined.length === 0;
  return answer(documents, {
    ...(behind && held.behind ? { tagsBehind: true } : {}),
    ...(viewedKeys.length > 0 && (!fit || (behind && fit.behind)) ? { fitBehind: true } : {}),
  });
}

/**
 * Where a link to a page leads, as this agent's person names the path. A
 * link (engine/src/cloud/link.rs) names its workspace, the space its file is
 * in ("" the shared workspace) and the file's id — never a path, so that a
 * rename or a move keeps it and no folder's name is in it. A document found
 * comes back as the tree names it, by its stem; a sidecar or a board's file
 * leads nowhere.
 *
 * A space this person is not in, a file deleted, one that never was and a
 * link from another workspace on this domain are all one answer, the same
 * a Mac gives: what is not shared with you is never told apart from nothing.
 */
export async function getFind(c: Call): Promise<Response> {
  const q = c.url.searchParams;
  const fid = q.get("file") ?? "";
  const space = q.get("space") ?? "";
  const workspace = q.get("workspace") ?? "";
  if (!ID_RE.test(fid) || !ID_RE.test(workspace) || (space !== "" && !SPACE_ID_RE.test(space))) {
    return json({ error: "a link names its workspace, its section and its file by their ids — pass them as the link has them" }, 400);
  }
  const nothing = json(
    { error: "there is no page at that link this agent can open — it was deleted, or it is somewhere this agent cannot see" },
    404,
  );
  const bound = await readWorkspace(c.env);
  if (!bound) return notBound();
  if (bound.id !== workspace) return nothing;
  // A Drive file's id (`d-`): the Drive's, in whichever section holds it now.
  if (DRIVE_FILE_ID_RE.test(fid)) {
    const found = await findDrive(c, fid, q.get("v"));
    return found ? json(found) : nothing;
  }
  const all = await c.places.all();
  if (all === null) return noDatabase();
  // A file keeps its id when it moves to another section — and something
  // shared is a section of its own — so the id is looked for where the link
  // names, then wherever that section says it went (`Tombstone.to`), then in
  // the rest, as many as a request opens. While a move is half done one id
  // is in two sections: then the named one wins, else the lowest section
  // id, which is the shared workspace's — as on a Mac (`Located::find`,
  // engine/src/cloud/located.rs). Change both.
  const order = [...all].sort((a, b) => (a.space === space ? -1 : b.space === space ? 1 : a.space < b.space ? -1 : 1));
  const seen = new Set<string>();
  let opened = 0;
  for (let i = 0; i < order.length && opened < PAGE; i += 1) {
    const section = order[i];
    if (seen.has(section.space)) continue;
    seen.add(section.space);
    opened += 1;
    const ws = await c.places.open(section);
    if (!ws) {
      if (section.kind === "shared") return notBound();
      continue;
    }
    const row = await ws.section.row(fid);
    if (!row || row.gone) {
      // Where it went from here is looked at next.
      const went = row?.to ?? undefined;
      const there = went === undefined ? -1 : order.findIndex((s) => s.space === went);
      if (there > i) order.splice(i + 1, 0, ...order.splice(there, 1));
      continue;
    }
    if (row.path.toLowerCase().endsWith(META_SUFFIX) || isBoardsFile(row.path)) continue;
    const tree = ws.tree(section);
    const shown = (await tree.file(fid))!.file.path;
    const { stem } = nameOf(shown);
    const alone = (await tree.doc(stem)).mds.length <= 1;
    return json({ path: alone ? stem : shown });
  }
  return nothing;
}

/** Which documents are called this or contain this text (search.ts): in a
 *  folder's own section and whatever is shared beneath it; the workspace
 *  itself is every section, and `Shared with me` everything shared with the
 *  person. */
export async function getSearch(c: Call): Promise<Response> {
  const { env, url, places } = c;
  const typed = (url.searchParams.get("dir") ?? "").replace(/^\/+|\/+$/g, "");
  const asked = filtersOf(url.searchParams, "where");
  if (asked instanceof Refusal) return refuse(asked);
  const list = asked.length > 0 || url.searchParams.has("sort") ? await readTagList(env) : [];
  let where: TagFilter[] = [];
  if (asked.length > 0) {
    const listed = listedFilters(asked, list, todayOf(url.searchParams));
    if (listed instanceof Refusal) return refuse(listed);
    where = await readyFilters(env, c.auth, url.searchParams, listed, list);
  }
  // Documents, Drive files or both: a kind or a type is the Drive's alone,
  // and so is a folder said to be there (`drive:`).
  const q = url.searchParams;
  const inside = inDrive(typed);
  const only = q.get("kind") || q.get("type") || (inside !== null && q.get("only") !== "docs") ? "drive" : q.get("only") === "docs" || q.get("only") === "drive" ? q.get("only") : null;
  const dir = only === "drive" ? (inside ?? typed) : typed;
  const first = cursorOf(url) === 0;
  const driveAsk = only !== "docs" && first ? driveAskOf(q, where, list) : null;
  if (driveAsk instanceof Refusal) return refuse(driveAsk);
  // The Drive's files, on the first page: the Drive's search reads D1 alone, all of it at once.
  const driveOf = async (): Promise<{ drive: Record<string, unknown>[]; driveMore: number } | Refusal | null> =>
    driveAsk === null ? null : searchForAgent(c, dir, { ...driveAsk, limit: limitOf(q), after: 0 });
  if (only === "drive") {
    if (driveAsk !== null && !asksSomething(driveAsk)) return refuse(new Refusal(400, "say what to search for"));
    const drive = await driveOf();
    if (drive instanceof Refusal) return refuse(drive);
    if (drive?.drive.length === 0 && !(await driveFolder(c, dir))) return refuse(noDriveFolder(dir));
    return json({ query: (q.get("q") ?? "").trim(), dir, ...(where.length > 0 ? { where: where.map(said) } : {}), results: [], total: 0, ...(drive ?? { drive: [], driveMore: 0 }) });
  }
  const ask = askOf(url.searchParams, dir, where);
  if (ask instanceof Refusal) return refuse(ask);
  const at = await places.at(dir, true);
  if (at instanceof Refusal) return refuse(at);
  const all = await places.all();
  if (all === null) {
    return json({ error: "search needs this domain's database, which isn't answering — try again in a moment" }, 503);
  }
  const after = cursorOf(url);
  const sections = sectionsUnder(all, at, dir).slice(after);

  const found = await searchIn(env, sections, ask);
  if (found instanceof Refusal) return refuse(found);
  if ("indexing" in found) return json({ indexing: true, pending: found.indexing }, 202);
  const drive = await driveOf();
  if (drive instanceof Refusal) return refuse(drive);
  // Nothing found where nothing is: said, or a folder mistyped reads as a
  // text that is nowhere in it.
  const nothing = after === 0 && found.total === 0 && found.left.length === 0 && (drive === null || drive.drive.length === 0);
  if (nothing && typeof at !== "string" && !sameName(dir, at.mount) && sections.length === 1 && !(await driveFolder(c, dir))) {
    const ws = await places.open(at);
    if (ws && !(await ws.tree(at).isFolder(dir))) return refuse(await noFolder(ws.tree(at), dir));
  }
  const names = found.hits.length > 0 ? await namesOf(env) : new Map<string, string>();
  const results = found.hits.map((hit) => ({
    path: nameOf(hit.path).stem,
    version: isHtmlPath(hit.path) ? "html" : "md",
    matches: hit.matches,
    ...(hit.moreLines > 0 ? { moreLines: hit.moreLines } : {}),
    ...(hit.inName ? { inName: true } : {}),
    ...(hit.inComments ? { inComments: true } : {}),
    ...namedFacts(hit.facts, names),
  }));
  return json({
    query: ask.query,
    dir,
    ...(where.length > 0 ? { where: where.map(said) } : {}),
    results,
    total: found.total,
    ...(found.total > results.length ? { truncated: true } : {}),
    // Too large to mirror — said, rather than silently never found.
    ...(found.notSearched.length > 0 ? { notSearched: found.notSearched.map(({ path }) => nameOf(path).stem) } : {}),
    // More sections than one request opens: the rest are the next request's.
    ...(found.left.length > 0 ? { next: after + sections.length - found.left.length } : {}),
    ...(drive ?? {}),
  });
}

/** Which version a read means: the one asked for, else the markdown, else the html. */
async function versionToRead(index: Index, at: Named, typed: string): Promise<{ version: Version; entry: Entry } | Refusal> {
  const { doc } = at;
  if (!docExists(doc)) return noDocument(index, typed);
  const version: Version = at.asked ?? (doc.md ? "md" : "html");
  const entry = version === "md" ? doc.md : doc.html;
  if (entry) return { version, entry };
  return version === "html"
    ? new Refusal(404, `${doc.stem} has no html version`, { code: "no_html" })
    : new Refusal(404, `${doc.stem} has only an html version — writing one with --md adds a markdown version`, { code: "no_md" });
}

/** The note whose view a request names: a document's markdown. */
async function viewedNote(index: Index, at: Named, typed: string): Promise<Entry | Refusal> {
  const { doc } = at;
  if (!docExists(doc)) return noDocument(index, typed);
  if (at.asked === "html") return new Refusal(400, `a custom view is its note's — name ${doc.stem}, not its html version`);
  if (!doc.md) return new Refusal(400, `${doc.stem} has only an html version, and a custom view is a note's`, { code: "no_md" });
  return doc.md;
}

/** Whether a view fits its note, as an answer says it. */
export const fitAnswer = (problems: string[]): { fits: boolean; problems: string[] } => ({ fits: problems.length === 0, problems });

export async function getDoc(c: Call): Promise<Response> {
  const { env, url } = c;
  const path = url.searchParams.get("path") ?? "";
  const flag = versionFlag(url.searchParams.get("v"));
  if (flag instanceof Refusal) return refuse(flag);
  const ws = await openTree(c);
  if (!ws) return notBound();
  const at = await locate(ws.index, path, flag);
  if (at instanceof Refusal) return refuse(at);

  if (url.searchParams.get("info") === "1") {
    if (!docExists(at.doc)) return refuse(await noDocument(ws.index, path));
    return json(await docInfo(env, await ws.ws.pages(), url.origin, at.doc));
  }
  const picked = await versionToRead(ws.index, at, path);
  if (picked instanceof Refusal) return refuse(picked);
  // A note whose links have records reads as they are now.
  let show: ((text: string) => Promise<string>) | null = null;
  if (picked.version === "md" && at.doc.meta) {
    const records = parseEntityMeta((await blobText(env, at.doc.meta)) ?? "").links;
    const note = picked.entry.file.path;
    if (records.length > 0) {
      const person = new PersonDocs(c).own(ws.index);
      show = (text) => shownNote(person, note, text, records);
    }
  }
  return content(
    env,
    picked.entry,
    {
      kind: "document",
      path: at.doc.stem,
      version: picked.version,
      htmlBehind: htmlBehind(at.doc),
      viewed: picked.version === "md" && at.doc.view !== null,
    },
    picked.version === "md" && url.searchParams.get("clean") === "1",
    show,
  );
}

const blobText = async (env: Env, e: Entry): Promise<string | null> => {
  const obj = await env.DATA.get(blobKey(e.fid, e.file.hash));
  return obj ? obj.text() : null;
};

/** A note's custom view, by the note's name. */
export async function getView(c: Call): Promise<Response> {
  const path = c.url.searchParams.get("path") ?? "";
  const ws = await openTree(c);
  if (!ws) return notBound();
  const at = await locate(ws.index, path, null);
  if (at instanceof Refusal) return refuse(at);
  const note = await viewedNote(ws.index, at, path);
  if (note instanceof Refusal) return refuse(note);
  if (!at.doc.view) return refuse(new Refusal(404, `${at.doc.stem} has no custom view — writing one with --view makes it`, { code: "no_view" }));
  return content(c.env, at.doc.view, { kind: "view", path: at.doc.stem }, false, null);
}

// Read-only helpers. They share the normal view read's path/permission
// checks, including the agent's folder scope. Never enter a write transaction.
export async function previewView(c: Call): Promise<Response> {
  const path = c.url.searchParams.get("path") ?? "";
  const action = c.url.searchParams.get("action");
  const ws = await openTree(c);
  if (!ws) return notBound();
  const at = await locate(ws.index, path, null);
  if (at instanceof Refusal) return refuse(at);
  const note = await viewedNote(ws.index, at, path);
  if (note instanceof Refusal) return refuse(note);
  const file = await blobText(c.env, note);
  if (file === null) return json({ error: "The note has not finished syncing." }, 503);
  const title = documentName(note.file.path);
  if (action === "inspect") {
    const { root, problems } = noteOutline(file, title);
    const parts = inspectParts(root);
    return json({
      parts, problems, installed: !!at.doc.view,
      structure: root.children.filter(n => !n.classes.includes("title") && !n.classes.includes("tags"))
        .map(n => ({ kind: n.tag, classes: n.classes, blocks: n.tag === "section" ? n.children[1].children.length : n.children.length })),
      hint: parts.length ? "Use {{#each sections}}, {{#each items}} or {{#each rows}} with {{#each cells}} where available. Include headers." :
        "CSS alone needs no markers. To target a template, put <!-- part: products --> above a block or heading.",
    });
  }
  if (action === "scaffold") {
    const view = [
      "<view>", "<style>",
      "  .note { color: var(--text-1); background: var(--canvas); }",
      "  .note h2 { border-bottom: 1px solid var(--border); padding-bottom: .4em; }",
      "  .note blockquote { border-left: 3px solid var(--link); padding-left: 1em; }",
      "  @media (max-width: 480px) { .note h2 { font-size: 1.25em; } }",
      "</style>", "</view>",
    ].join("\n");
    const problems = fitOf(view, file, title);
    if (problems.length) return json({ error: problems.join("\n"), problems }, 400);
    return json({ view });
  }
  if (action !== "validate") return json({ error: "Use inspect, scaffold or validate." }, 400);
  const proposed = c.url.searchParams.get("proposed") === "1";
  if (!proposed && !at.doc.view) return json({ error: "No installed view. Provide a proposed view with --from <file> or --stdin." }, 404);
  if (proposed && Number(c.request.headers.get("content-length")) > VIEW_MAX_BYTES)
    return json({ error: "A view file holds at most 256 KB." }, 413);
  const view = proposed ? await c.request.text() : await blobText(c.env, at.doc.view!);
  if (view === null) return json({ error: "The view has not finished syncing." }, 503);
  return json(fitAnswer(fitOf(view, file, title)));
}

/** What a read answers besides the bytes: a version of a document — and
 *  whether it is a note with a custom view — or a note's view. */
type Read = { kind: "document"; path: string; version: Version; htmlBehind: boolean; viewed: boolean } | { kind: "view"; path: string };

/** A version's bytes, or a view's, with what the caller needs to know about
 *  them in headers — or its text, shown as `show` says. */
export async function content(
  env: Env,
  entry: Entry,
  what: Read,
  clean: boolean,
  show: ((text: string) => Promise<string>) | null,
): Promise<Response> {
  const obj = await env.DATA.get(blobKey(entry.fid, entry.file.hash));
  if (!obj) return json({ error: "its content has not finished syncing — try again in a moment" }, 503);
  const headers: Record<string, string> = {
    "content-type": contentTypeOf(entry.file.path),
    "cache-control": "no-store",
    "x-doklin-kind": what.kind,
    "x-doklin-path": headerText(what.path),
    "x-doklin-file": headerText(entry.file.path),
    "x-doklin-rev": String(entry.file.rev),
  };
  // What a note brought in from another service says is that service's word,
  // and the word of whoever was heard there (integrations.ts).
  const from = integrationBy(entry.file.madeBy);
  if (from) headers["x-doklin-from"] = from.name;
  if (what.kind === "document") {
    headers["x-doklin-version"] = what.version;
    if (what.htmlBehind) headers["x-doklin-html-behind"] = "1";
    if (what.viewed) headers["x-doklin-view"] = "1";
  }
  if (!clean && !show) return new Response(obj.body, { headers: { ...headers, "content-length": String(obj.size) } });
  const text = show ? await show(await obj.text()) : await obj.text();
  return new Response(clean ? stripComments(text) : text, { headers });
}

/** Display names for the ids a file list signs with — empty when the database cannot say. */
export async function namesOf(env: Env): Promise<Map<string, string>> {
  return new Map(((await listDirectory(env)) ?? []).map((p) => [p.id, p.name]));
}

/**
 * Everything known about a document without reading its text — and what a
 * link to it names (engine/src/cloud/link.rs): its workspace, its section
 * ("" the shared workspace) and the file people open, the markdown when it
 * has one. The ids, never the link: its form is the CLI's to write.
 */
async function docInfo(env: Env, pages: Readonly<Record<string, PublicEntry>>, origin: string, doc: Doc): Promise<Record<string, unknown>> {
  // The note's text, read once for its tags and its view, and only for those.
  let read: Promise<string | null> | undefined;
  const noteText = (): Promise<string | null> => (read ??= doc.md ? blobText(env, doc.md) : Promise.resolve(null));
  const [names, metaText, workspace, tags, fit] = await Promise.all([
    namesOf(env),
    doc.meta
      ? env.DATA.get(blobKey(doc.meta.fid, doc.meta.file.hash)).then((o) => (o ? o.text() : ""))
      : Promise.resolve(""),
    readWorkspace(sharedEnv(env)),
    tagsOfNote(env, doc, noteText),
    fitOfNote(env, doc, noteText),
  ]);
  const meta = parseEntityMeta(metaText);
  const row = docRow(doc);
  const addresses = addressesOf(pages, origin, doc);
  const opened = primaryOf(doc);
  const named = <T extends { by: string | null }>(v: T | undefined) =>
    v ? { ...v, ...(v.by && names.has(v.by) ? { byName: names.get(v.by) } : {}) } : undefined;
  return {
    kind: "document",
    ...row,
    ...namedFacts(row, names),
    ...(row.md ? { md: named(row.md) } : {}),
    ...(row.html ? { html: named(row.html) } : {}),
    ...(row.view ? { view: { ...named(row.view)!, ...fit } satisfies ViewInfo } : {}),
    comments: meta.mthreads.length + meta.hthreads.length,
    ...(tags.length > 0 ? { tags } : {}),
    ...(addresses.length > 0 ? { public: addresses } : {}),
    ...(workspace && opened ? { linkTo: { workspace: workspace.id, space: spaceOf(env), file: opened.fid } } : {}),
  };
}

/** A note's tags, read from its text as it is now — none for a document
 *  with no markdown, or when the list or the text can't be read yet. */
async function tagsOfNote(env: Env, doc: Doc, noteText: () => Promise<string | null>): Promise<NoteTag[]> {
  if (!doc.md) return [];
  const list = await readTagList(env);
  if (list.length === 0) return [];
  const text = await noteText();
  return text === null ? [] : noteTags(text, list);
}

/** Whether a note's custom view fits it now, and what does not — nothing
 *  said for a document with no view, or one not finished syncing. */
async function fitOfNote(env: Env, doc: Doc, noteText: () => Promise<string | null>): Promise<{ fits: boolean; problems: string[] } | Record<string, never>> {
  if (!doc.md || !doc.view) return {};
  const [text, viewText] = await Promise.all([noteText(), blobText(env, doc.view)]);
  return text === null || viewText === null ? {} : fitAnswer(fitOf(viewText, text, documentName(doc.md.file.path)));
}

/* ---------- Writing ---------- */

export type Precondition = number | "new" | null;

export function precondition(request: Request, force: boolean): Precondition | Refusal {
  const raw = request.headers.get("if-rev")?.trim() ?? "";
  if (raw === "") return null;
  if (force) return new Refusal(400, "say which revision you read, or force — not both");
  if (raw === "*") return "new";
  if (/^\d{1,15}$/.test(raw)) return Number(raw);
  return new Refusal(400, "if-rev is a revision number, or * for something that must not exist yet");
}

/** Rule 4: no silent overwrite. Creating needs nothing; replacing needs the
 *  revision that was read, or an explicit force. */
function checkRevision(pre: Precondition, force: boolean, current: Entry | null, label: string): Refusal | null {
  if (pre === "new") {
    return current ? new Refusal(409, `${label} already exists, at revision ${current.file.rev}`, { rev: current.file.rev }) : null;
  }
  if (typeof pre === "number") {
    if (!current) return new Refusal(409, `${label} is gone — it was removed after you read it`, { rev: null });
    return current.file.rev === pre
      ? null
      : new Refusal(409, `${label} is at revision ${current.file.rev}, not ${pre} — it changed after you read it. Read it again, then write.`, {
          rev: current.file.rev,
        });
  }
  if (current && !force) {
    return new Refusal(
      409,
      `${label} already exists, at revision ${current.file.rev} — pass the revision you read (--if-rev ${current.file.rev}) to replace it, or --force`,
      { rev: current.file.rev, code: "needs_rev" },
    );
  }
  return null;
}

export async function putDoc(c: Call): Promise<Response> {
  const { request, url } = c;
  const path = url.searchParams.get("path") ?? "";
  const flag = versionFlag(url.searchParams.get("v"));
  if (flag instanceof Refusal) return refuse(flag);
  const force = url.searchParams.get("force") === "1";
  const pre = precondition(request, force);
  if (pre instanceof Refusal) return refuse(pre);
  const bytes = new Uint8Array(await request.arrayBuffer());
  if (bytes.byteLength > MAX_FILE_BYTES) return json({ error: "that is too large — a file may be 25 MB" }, 413);

  // Read once for every attempt; the section written to is the change's own.
  const person = new PersonDocs(c);
  let listed: Promise<TagDef[]> | undefined;
  const tagList = (): Promise<TagDef[]> => (listed ??= readTagList(c.env));
  let everyone: Promise<DirectoryEntry[] | null> | undefined;
  const directory = (): Promise<DirectoryEntry[] | null> => (everyone ??= listDirectory(c.env));
  const done = await change(
    c,
    async (tx) => {
      const at = await locate(tx.index, path, flag);
      if (at instanceof Refusal) return at;
      const value = await writeVersion(tx, tx.index, at, bytes, pre, force, person.own(tx.index), sectionOfCall(c), tagList, directory);
      return value;
    },
    url.searchParams.get("dry") === "1",
  );
  if (done instanceof Refusal) return refuse(done);
  await mirrorAfter(c, done);
  const { created, told, ...answer } = done.value;
  if (done.wrote && told) await tellAfter(c, c.auth, [{ space: spaceOf(c.env), ...told }]);
  return json({ ...answer, created, ...(done.wrote ? {} : { written: false }) }, created && done.wrote ? 201 : 200);
}

/** Create or replace a note's custom view (`writeView`). */
export async function putView(c: Call): Promise<Response> {
  const { request, url } = c;
  const path = url.searchParams.get("path") ?? "";
  const force = url.searchParams.get("force") === "1";
  const pre = precondition(request, force);
  if (pre instanceof Refusal) return refuse(pre);
  const bytes = new Uint8Array(await request.arrayBuffer());
  if (bytes.byteLength > MAX_FILE_BYTES) return json({ error: "that is too large — a file may be 25 MB" }, 413);
  const done = await change(
    c,
    async (tx) => {
      const at = await locate(tx.index, path, null);
      return at instanceof Refusal ? at : writeView(tx, at, path, bytes, pre, force);
    },
    url.searchParams.get("dry") === "1",
  );
  if (done instanceof Refusal) return refuse(done);
  await mirrorAfter(c, done);
  const { created, ...answer } = done.value;
  return json({ ...answer, created, ...(done.wrote ? {} : { written: false }) }, created && done.wrote ? 201 : 200);
}

/** What a write of an html version is told. The version is from before
 *  custom views: it is read, shown, commented on and removed until its
 *  document is moved to a view, and never written
 *  (docs/custom-views-plan.md, *The html that is left*). `doklin` says the
 *  same before it asks (`HTML_CLOSED`, cli/src/commands.rs): change both. */
const HTML_CLOSED =
  "Doklin no longer writes html versions — a designed page is now a custom view of its note (doklin help views), and doklin help html says what to do with the html that is here";

/** What a write of the markdown is told when it leaves an html version
 *  saying what an older text said: a note beside the ones on its text
 *  (agentNotes.ts), on every such write until the page is moved to a view.
 *  It sends the agent to its person, since a page is not an agent's to remove
 *  unasked. */
const HTML_BEHIND_NOTE =
  "It still has an html version, from before custom views, which goes on saying what an older text said. Doklin no longer writes html: tell the person you work for, and move the page to a custom view when they say so (doklin help html).";

/** Whom a write newly mentions or puts in a person tag, by the document's
 *  file: for who is told. */
export type Told = { file: string; people: string[]; tagged: Tagged[] };

/** What a write answers, and beside it what is not said: whom it tells. */
type Written = Record<string, unknown> & { created: boolean; told?: Told };

async function writeVersion(
  tx: Tx,
  index: Index,
  at: Named,
  bytes: Uint8Array,
  pre: Precondition,
  force: boolean,
  person: PersonDocs,
  section: string | null,
  tagList: () => Promise<TagDef[]>,
  directory: () => Promise<DirectoryEntry[] | null>,
): Promise<Written | Refusal> {
  const { doc } = at;
  // An html version is from before custom views: read, shown and removed,
  // never written (docs/custom-views-plan.md, *The html that is left*).
  if (at.asked === "html") return new Refusal(400, HTML_CLOSED, { code: "html_closed" });
  if (!at.asked && !doc.md && doc.html) {
    // The one place a default would do harm: text sent for an html page
    // stored as the note beside it.
    return new Refusal(
      400,
      `${doc.stem} has only an html version, which Doklin no longer writes — say --md to give it a note beside the page (doklin help html)`,
      { code: "html_only" },
    );
  }
  const version: Version = "md";
  const current = doc.md;
  const label = `the ${VERSION_WORD[version]} version of ${doc.stem}`;
  const stale = checkRevision(pre, force, current, label);
  if (stale) {
    // A revision guards against writing over what somebody else wrote. A
    // write that would change nothing writes over nothing: what it sends is
    // what is stored — as it is when a write is sent again after Cloudflare
    // stopped it once it had landed — and it is answered as unchanged.
    const again = await writeVersion(tx, index, at, bytes, null, true, person, section, tagList, directory);
    return again instanceof Refusal || tx.changed ? stale : again;
  }

  const text = utf8(bytes);
  if (text === null) return new Refusal(400, `a ${VERSION_WORD[version]} version is text — that is not UTF-8`);
  const target = await versionPath(index, at, version);
  if (target instanceof Refusal) return target;

  // The version as it is now, when the write could take a comment's place from it.
  let now: string | null = "";
  if (current) now = await tx.readText(current.fid);
  if (now === null) return new Refusal(503, "its content has not finished syncing — try again in a moment");

  // A note's links as a read showed them, which is what an agent sends back.
  const meta = doc.meta ? parseEntityMeta((await tx.readText(doc.meta.fid)) ?? "") : emptyMeta();
  const shown = await shownNote(person, target, now, meta.links);
  // Compared with what the agent read; the text as stored passes too.
  const lost = markersKept(shown, text, doc.stem);
  if (lost && (shown === now || markersKept(now, text, doc.stem))) return lost;
  const untagged = await tagsChecked(tagList, directory, meta, now, text);
  if (untagged) return untagged;
  const written = await linksWritten(person, { path: target, section }, text, { text: now, records: meta.links });
  // The people it mentions, and its person tags name (agentPeople.ts): an
  // html page's own text holds none.
  const list = keyedLines(written.text).length > 0 || keyedLines(now).length > 0 ? await tagList() : [];
  const people = await peopleWritten(
    directory,
    mentionsBefore({ md: current ? now : null, meta }, list),
    { md: written.text, meta },
    proseOf(written.text),
    list,
  );
  const done = await finish(tx, doc, version, current, target, written.text === text ? bytes : new TextEncoder().encode(written.text));
  // What the text does in Doklin that its Markdown doesn't say (agentNotes.ts).
  const notes = notesOn(current ? now : null, written.text, String(done.path));
  // And what the write left behind it: a page that nothing writes any more.
  if (done.htmlBehind) notes.push(HTML_BEHIND_NOTE);
  // Whether its view still fits it: said by the write that may have changed that.
  const viewText = doc.view ? await tx.readText(doc.view.fid) : null;
  const value: Written = {
    ...done,
    ...people.answer,
    ...(notes.length > 0 ? { notes } : {}),
    ...(viewText !== null ? { view: fitAnswer(fitOf(viewText, written.text, documentName(target))) } : {}),
  };
  const file = (await tx.index.at(target))?.fid;
  if (file !== undefined && (people.told.length > 0 || people.tagged.length > 0)) {
    value.told = { file, people: people.told, tagged: people.tagged };
  }
  // The sidecar in the same write: what a note is linked by, and whom it
  // mentions, never land apart from its text. A record a comment's link
  // goes by stays, though the text has no such link (`linksForSidecar`).
  const said = [...meta.mthreads, ...meta.hthreads].flatMap((t) => t.comments.map((c) => c.body));
  const links = linksForSidecar(written.records, said, meta.links, { path: target, section }, null);
  if (!sameRecords(meta.links, links) || !samePeople(meta.people, people.records)) {
    await saveSidecar(tx, doc, target, { ...meta, links, people: people.records });
  }
  return value;
}

/**
 * Create or replace a note's custom view: refused, with the reader's
 * sentence, when Doklin cannot read it; stored as sent when it reads, with
 * what does not fit the note said beside it. Replacing needs the view's own
 * revision, as a version's write does.
 */
async function writeView(tx: Tx, at: Named, typed: string, bytes: Uint8Array, pre: Precondition, force: boolean): Promise<Written | Refusal> {
  const note = await viewedNote(tx.index, at, typed);
  if (note instanceof Refusal) return note;
  const current = at.doc.view;
  const stale = checkRevision(pre, force, current, `the custom view of ${at.doc.stem}`);
  if (stale) {
    // The same as a version's: what would change nothing is answered as unchanged.
    const again = await writeView(tx, at, typed, bytes, null, true);
    return again instanceof Refusal || tx.changed ? stale : again;
  }
  const text = utf8(bytes);
  if (text === null) return new Refusal(400, "a custom view is text — that is not UTF-8");
  const read = readView(text);
  if (!read.ok) return new Refusal(400, read.problem, { code: "view" });
  const noteText = await tx.readText(note.fid);
  if (noteText === null) return new Refusal(503, "its note has not finished syncing — try again in a moment");
  // Beside its note, named as the note's sidecar is.
  const target = current?.file.path ?? viewFileOf(note.file.path);
  const file = await tx.write(current?.fid ?? newFileId(), target, bytes, contentTypeOf(target));
  return {
    kind: "view",
    path: at.doc.stem,
    file: basename(file.path),
    rev: file.rev,
    size: file.size,
    created: !current,
    ...(current?.file.hash === file.hash ? { unchanged: true } : {}),
    ...fitAnswer(viewFit(read.view, noteText, documentName(note.file.path))),
  };
}

/** A note's sidecar as `next` says, in the write of its text: removed when
 *  it would hold nothing. */
export async function saveSidecar(tx: Tx, doc: Doc, target: string, next: EntityMeta): Promise<void> {
  if (metaIsEmpty(next)) {
    if (doc.meta) await tx.remove(doc.meta.fid);
  } else {
    const metaPath = doc.meta?.file.path ?? metaFileOf(target);
    await tx.write(doc.meta?.fid ?? newFileId(), metaPath, new TextEncoder().encode(serializeEntityMeta(next)), contentTypeOf(metaPath));
  }
}

/**
 * What the tag list says of a note's new text (tagList.ts): it keeps to the
 * list where the write changes a tag's line, and a person tag's names
 * somebody it can (`peopleKept`): by a name the note's records already file,
 * or one exactly one person here has. The list is read only for a write that
 * changes a keyed line, and the directory only for one that changes a
 * person tag's.
 */
async function tagsChecked(
  tagList: () => Promise<TagDef[]>,
  directory: () => Promise<DirectoryEntry[] | null>,
  meta: EntityMeta,
  now: string,
  text: string,
): Promise<Refusal | null> {
  const before = keyedLines(now);
  const after = keyedLines(text);
  if (after.every((l, i) => before[i] && before[i].key === l.key && before[i].value === l.value)) return null;
  const list = await tagList();
  return tagsKept(now, text, list) ?? (await peopleKept(now, text, list, directory, new Set(meta.people.map((r) => r.id))));
}

/** Whether two sets of link records say the same. */
const sameRecords = (a: readonly LinkRecord[], b: readonly LinkRecord[]): boolean =>
  a.length === b.length && a.every((r) => b.some((o) => o.id === r.id && o.file === r.file));

/** Store a version's new bytes, and answer what the write did. */
export async function finish(
  tx: Tx,
  doc: Doc,
  version: Version,
  current: Entry | null,
  target: string,
  bytes: Uint8Array,
): Promise<Written> {
  const before = current?.file.hash;
  const fid = current?.fid ?? newFileId();
  const file = await tx.write(fid, target, bytes, contentTypeOf(target));
  // An html-only document that gains its markdown: its page becomes the
  // markdown's, which is what gives it the MD/HTML switch.
  if (version === "md" && !current && doc.html) await repointPages(tx, doc.html.fid, { fid, file });

  const after: Doc = { ...doc, [version]: { fid, file } };
  return {
    kind: "document",
    // From the file, not the request: a new document's name is spelled as it landed.
    path: nameOf(file.path).stem,
    version,
    file: basename(file.path),
    rev: file.rev,
    size: file.size,
    created: !current,
    ...(before === file.hash ? { unchanged: true } : {}),
    ...(htmlBehind(after) ? { htmlBehind: true } : {}),
  };
}

/* ---------- What a write may not do to comments ---------- */
//
// Nothing. Threads are started, answered and removed by the comments routes,
// which change the text and the sidecar together; a write of content leaves
// every thread where it was, or is refused. No flag gets past this — not
// --force, which is about revisions.

type Marker = { whole: string; id: string | null; words: string };

const markersOf = (md: string): Marker[] =>
  [...md.matchAll(CRITIC_BLOCK_RE)].map((m) => ({ whole: m[0], id: parseSpans(m[2]).id, words: m[1] }));

/** What of `of` is not in `from`, counting repeats. */
function missing(of: readonly Marker[], from: readonly Marker[]): Marker[] {
  const left = new Map<string, number>();
  for (const m of from) left.set(m.whole, (left.get(m.whole) ?? 0) + 1);
  return of.filter((m) => {
    const n = left.get(m.whole) ?? 0;
    if (n > 0) left.set(m.whole, n - 1);
    return n === 0;
  });
}

const quoted = (words: string): string => {
  const flat = words.replace(/\s+/g, " ").trim();
  return `"${flat.length > 40 ? `${flat.slice(0, 40)}…` : flat}"`;
};

const commentRm = (stem: string, thread: string): string =>
  `\`doklin comment rm ${/\s/.test(stem) ? `"${stem}"` : stem} ${thread}\``;

const andList = (items: readonly string[]): string =>
  items.length < 2 ? items.join("") : `${items.slice(0, -1).join(", ")} and ${items[items.length - 1]}`;

/**
 * A markdown thread's place is a marker in the text, `{==words==}{>>#id<<}`.
 * The new text must carry exactly the markers the old one did, each as it
 * was, words and all; it may move one with its words. Compared as written,
 * so a marker of any shape — a stray, a hand-written one — is kept like
 * the rest.
 */
function markersKept(before: string, after: string, stem: string): Refusal | null {
  const was = markersOf(before);
  const now = markersOf(after);
  const gone = missing(was, now);
  const added = missing(now, was);
  if (gone.length === 0 && added.length === 0) return null;
  // A marker that is gone while one with its id is new was changed, not removed.
  const twin = (m: Marker, among: readonly Marker[]): Marker | undefined => (m.id === null ? undefined : among.find((o) => o.id === m.id));
  const name = (m: Marker): string => (m.id === null ? `the comment on ${quoted(m.words)}` : `comment #${m.id} (on ${quoted(m.words)})`);
  const ids = (ms: readonly Marker[]): string[] => [...new Set(ms.map((m) => m.id).filter((id): id is string => id !== null))];
  const removed = gone.filter((m) => !twin(m, added));
  const changed = gone.filter((m) => twin(m, added));
  const invented = added.filter((m) => !twin(m, gone));
  const parts = [
    ...(removed.length > 0 ? [`remove the marker${removed.length > 1 ? "s" : ""} of ${andList(removed.map(name))}`] : []),
    ...changed.map((m) => `change ${twin(m, added)?.words === m.words ? "the marker" : "the words"} of ${name(m)}`),
    ...(invented.length > 0
      ? [`add ${invented.length > 1 ? "comment markers" : "a comment marker"}${ids(invented).length > 0 ? ` (${ids(invented).map((id) => `#${id}`).join(", ")})` : ""}`]
      : []),
  ];
  const fix =
    gone.length > 0
      ? `keep every marker exactly as \`doklin read\` shows it (it may move with its words), or remove the thread first with ${commentRm(stem, gone.length === 1 && gone[0].id ? gone[0].id : "<thread>")}`
      : "start a thread with `doklin comment` instead of writing a marker";
  return new Refusal(400, `this write would ${andList(parts)} — ${fix}`, {
    code: "comments",
    ...(gone.length > 0 ? { threads: ids(gone) } : {}),
    ...(added.length > 0 ? { added: ids(added) } : {}),
  });
}

/* ---------- Removing ---------- */

export async function deleteDoc(c: Call): Promise<Response> {
  const { url } = c;
  const path = url.searchParams.get("path") ?? "";
  const flag = versionFlag(url.searchParams.get("v"));
  if (flag instanceof Refusal) return refuse(flag);
  if (!flag && c.section?.kind === "document") return refuse(sharedStays(c, itemPath(c.section.share!), "delete"));

  const dry = url.searchParams.get("dry") === "1";
  const done = await change(
    c,
    async (tx) => {
      const at = await locate(tx.index, path, flag);
      if (at instanceof Refusal) return at;
      const { doc } = at;
      // Sent again by whoever removed it a moment ago: answered as it was.
      const again = async () => (dry || !sentAgain(c.request) ? null : await removedAgain(tx, { stem: doc.stem, version: flag }));
      if (!docExists(doc)) return (await again()) ?? noDocument(tx.index, path);
      const gone = flag && !(flag === "md" ? doc.md : doc.html) ? await again() : null;
      if (gone) return gone;
      // A version is removed only when the flag says so: `rm plan.md` means
      // the document, exactly as `mv plan.md` does.
      return flag ? removeVersion(tx, doc, flag) : removeDocument(tx, doc, url.origin);
    },
    dry,
  );
  if (done instanceof Refusal) return refuse(done);
  await mirrorAfter(c, done);
  // A removal sent again writes nothing either, and is answered as it was.
  return json({ ...done.value, ...(dry ? { removed: false } : {}) });
}

/** Remove a note's custom view; the note stays as it is. */
export async function deleteView(c: Call): Promise<Response> {
  const { url } = c;
  const path = url.searchParams.get("path") ?? "";
  const dry = url.searchParams.get("dry") === "1";
  const done = await change(
    c,
    async (tx) => {
      const at = await locate(tx.index, path, null);
      if (at instanceof Refusal) return at;
      const note = await viewedNote(tx.index, at, path);
      return note instanceof Refusal ? note : removeView(tx, at.doc, !dry && sentAgain(c.request));
    },
    dry,
  );
  if (done instanceof Refusal) return refuse(done);
  await mirrorAfter(c, done);
  return json({ ...done.value, ...(dry ? { removed: false } : {}) });
}

/* ---------- Moving ---------- */

/** Who does in Doklin what an agent may not: its person, and for a
 *  workspace agent — which opens something shared only through a private
 *  library it is on — that library's people. */
const personOf = (c: Pick<Call, "auth">): string => (c.auth.agent?.workspace ? "one of the library's people" : "its person");

/** What an agent is told when it would change who can open something shared. */
function sharedStays(c: Pick<Call, "auth">, item: string, verb: "delete" | "move"): Refusal {
  const who = personOf(c);
  return new Refusal(
    409,
    verb === "delete"
      ? `"${item}" is shared with people — an agent does not delete something shared. ${c.auth.agent?.workspace ? "One of the library's people deletes it" : "Its person deletes it, or leaves it,"} in Doklin.`
      : `"${item}" is shared with people — an agent renames it, or moves it inside the folder it sits in. Moving it anywhere else changes who can open it: ${who} does that in Doklin.`,
    { code: "shared" },
  );
}

export async function postMove(c: Call): Promise<Response> {
  const body = await readJsonObject(c.request);
  if (!body) return json({ error: "invalid json body" }, 400);
  const rawFrom = typeof body.from === "string" ? body.from : "";
  const rawTo = typeof body.to === "string" ? body.to : "";
  const dryRun = body.dryRun === true;
  const wait = body.wait === true;
  const from = trimSlashes(rawFrom);
  const to = trimSlashes(rawTo);
  const problem = pathProblem(from) ?? pathProblem(to);
  if (problem) return json({ error: problem }, 400);
  // What was typed says what is meant, as `mv` reads it: a trailing slash
  // names a folder, and a destination that is a folder means "into it".
  const what = rawFrom.endsWith("/") ? "folder" : "either";
  const source = await c.places.of(rawFrom, what === "folder");
  if (source instanceof Refusal) return refuse(source);
  // Something shared, named itself: a document's section is the document.
  if (source.share && (source.kind === "document" || sameName(from, source.mount))) {
    return moveShared(c, source, source.share, rawTo, dryRun);
  }
  if (sameName(from, source.mount)) {
    const error =
      source.kind === "team"
        ? `"${source.mount}" is a private library, not a folder to move — move what is in it. Its people rename it in Doklin.`
        : `${source.mount} is a section of this workspace, not a folder to move — move what is in it`;
    return json({ error }, 400);
  }
  const dest = await c.places.of(rawTo, true);
  if (dest instanceof Refusal) return refuse(dest);
  const intoSection = sameName(to, dest.mount);
  // The links around the move are written after it, from an index of links
  // read up before it (linkRewrite.ts): while that has more to read than a
  // request reads the answer is `202`, nothing has moved, and the asker asks
  // again — as a search's. Only for an asker that said it would (`wait`):
  // this route answered every move it made with a `200` before links were
  // written, and a `doklin` of then, or a script, reads any `2xx` as "moved".
  // Without `wait` the move is made at once, as it was then, at the cost of
  // the links only the index's unread part could have told of — which is
  // also what an asker does once its waiting gets nowhere.
  const who = relinker(c);
  const indexed = (dest: Section) => (wait ? indexBeforeMove(who, source, dest, dryRun) : { spent: 0 });
  // Each move is noted before it is stored, and one whose answer never
  // reached the agent — Cloudflare stopped the request — is answered when
  // it is asked again, though nothing is at `from` by then (moves.ts).
  const notesTo = (dest: Section) =>
    moveNotes(c.env, c.who.id, (answer) => {
      const m = movedOf(answer.kind, answer.from, answer.to, source, dest);
      return { kind: m.kind, from: { space: m.from.space, path: m.from.path }, to: { space: m.to.space, path: m.to.path } };
    });
  const again = async (refused: Refusal, dest: Section): Promise<Response> => {
    const was = storedPath(source, from, true);
    const now = storedPath(dest, to, true);
    const answer =
      refused.status === 404 && !dryRun && sentAgain(c.request) && was !== null && now !== null
        ? await movedAgain(
            { ...who, origin: c.url.origin },
            { space: source.space, env: source.env, paths: [was, nameOf(was).stem] },
            { space: dest.space, env: dest.env, paths: [now, nameOf(now).stem] },
            what === "folder" ? "folder" : undefined,
          )
        : null;
    return answer ? json(answer) : refuse(refused);
  };

  if (source.space !== dest.space) {
    // What is shared beneath a folder would go with it, to people who could
    // then open it — or away from people who can.
    const tree = await openTree(inSection(c, source));
    const held = Object.values((await tree?.ws.mounts()) ?? {}).find((m) => {
      const dir = shownPath(source, m.dir);
      return sameName(dir, from) || under(dir, from);
    });
    if (held) {
      return json(
        {
          error: `"${from}" holds something shared — moving it to another section changes who can open that. ${c.auth.agent?.workspace ? "One of the library's people" : "Its person"} moves it in Doklin.`,
          code: "shared",
        },
        409,
      );
    }
    const into = async (there: Index): Promise<boolean> => rawTo.endsWith("/") || intoSection || (await there.isFolder(to));
    const ready = await indexed(dest);
    if ("indexing" in ready) return json({ indexing: true, pending: ready.indexing }, 202);
    // The mirrors are caught up before the answer, not after it: the links are read from them.
    const moved = await moveAcross(
      { by: c.who.id, ctx: undefined, origin: c.url.origin },
      source,
      dest,
      { from, to, what, into },
      dryRun,
      notesTo(dest),
    );
    if (moved instanceof Refusal) return again(moved, dest);
    const links = await linksAfterMove(who, movedOf(moved.kind, moved.from, moved.to, source, dest), {
      dry: dryRun,
      spent: acrossCalls(moved.files) + ready.spent,
    });
    return json({ ...moved, links });
  }
  // "Into it" — unless the destination is the very thing being moved, typed
  // in another case: that is a rename of its name, not a move inside itself.
  const into = async (there: Index): Promise<boolean> => rawTo.endsWith("/") || (!sameName(to, from) && (intoSection || (await there.isFolder(to))));
  const here = inSection(c, source);
  const notes = notesTo(source);
  const move = (dry: boolean) => change(here, async (tx) => moveWithin(tx, { from, to, what, into }), dry, notes.landing);
  const ready = await indexed(source);
  if ("indexing" in ready) {
    // Not made yet — and one that would be refused is refused now, not after the wait.
    const would = await move(true);
    return would instanceof Refusal ? again(would, source) : json({ indexing: true, pending: ready.indexing }, 202);
  }
  const done = await move(dryRun);
  if (done instanceof Refusal) return again(done, source);
  // A move changes no text, but it moves the number the mirror is whole at:
  // before the answer, because the links around the move are read from it.
  await mirrorAfter({ env: here.env, ctx: undefined }, done);
  const links =
    done.wrote || dryRun
      ? await linksAfterMove(who, movedOf(done.value.kind, done.value.from, done.value.to, source, source), { dry: dryRun, spent: ready.spent })
      : null;
  return json({ ...done.value, ...(links ? { links } : {}), ...(done.wrote ? {} : { moved: false }) });
}

/**
 * Rename something shared, or move it to another folder of the section it
 * sits in. Its name is its own: a folder's in the database, a document's its
 * file's. Where it sits is the section it sits in's to say (`mounts`), so
 * only somebody who can open that section moves it.
 */
async function moveShared(c: Call, section: Section, share: Shared, rawTo: string, dryRun: boolean): Promise<Response> {
  const item = itemPath(share);
  const to = trimSlashes(rawTo);
  if (sameName(to, item) && to === item) return json({ kind: section.kind, from: item, to: item, files: 0, moved: false });
  const parent = share.parent;
  const container = parent ? await c.places.open(parent) : null;
  // "Into it": a trailing slash, or a folder that is there.
  const all = (await c.places.all()) ?? [];
  const folderThere =
    !sameName(to, item) &&
    (all.some((s) => s.kind !== "document" && sameName(s.mount, to)) ||
      (parent !== null &&
        container !== null &&
        (all.some((s) => s.share && s.space !== section.space && under(itemPath(s.share), to)) || (await container.tree(parent).isFolder(to)))));
  const into = rawTo.endsWith("/") || folderThere;
  const dir = into ? to : to.includes("/") ? to.slice(0, to.lastIndexOf("/")) : "";
  const typed = into ? share.shown : to.slice(to.lastIndexOf("/") + 1);
  const name = validItemName(section.kind === "document" ? nameOf(typed).stem : typed);
  if (!name) return json({ error: "that is not a name a shared folder or document can carry" }, 400);

  const moving = !sameName(dir, share.dir);
  if (moving) {
    // The folder it goes to has to be one of the section it sits in.
    const there = dir === "" ? null : await c.places.at(dir, true);
    const sameSection = parent !== null && there !== null && typeof there !== "string" && !(there instanceof Refusal) && there.space === parent.space;
    if (!sameSection) return refuse(sharedStays(c, item, "move"));
  }
  const renaming = name !== share.shown;
  if (!moving && !renaming) return json({ kind: section.kind, from: item, to: item, files: 0, moved: false });

  // Nothing there may have its name already.
  if (parent && container) {
    const stored = storedPath(parent, dir, true);
    const taken = stored === null ? null : await takenIn(container.section, stored, [name]);
    const among = section.kind === "document" ? taken?.documents : taken?.folders;
    const other = all.some(
      (s) => s.share && s.space !== section.space && s.kind === section.kind && sameName(s.share.dir, dir) && sameName(s.share.shown, name),
    );
    if (other || among?.has(name.toLowerCase())) {
      return json({ error: `"${dir}/${name}" is already there` }, 409);
    }
  } else if (all.some((s) => s.share && s.space !== section.space && s.kind === section.kind && sameName(s.share.dir, dir) && sameName(s.share.shown, name))) {
    return json({ error: `"${dir}/${name}" is already there` }, 409);
  }
  const answer = { kind: section.kind, from: item, to: `${dir}/${name}`, shared: true };
  if (dryRun) return json({ ...answer, moved: false });

  if (moving && parent) {
    const placed = await change(inSection(c, parent), async (tx) => {
      const mounts = await tx.mounts();
      const now = mounts[share.space.id];
      mounts[share.space.id] = { ...now, dir, rev: (now?.rev ?? 0) + 1, by: tx.by };
      tx.touch();
      return true;
    });
    if (placed instanceof Refusal) return refuse(placed);
  }
  if (renaming && section.kind === "folder") {
    const renamed = await renameSpace(c.env, c.places.auth, share.space, name);
    if (renamed === null) return noDatabase();
  }
  if (renaming && section.kind === "document") {
    // Its files are in its own section, at the folder it sat in when this began.
    const here = inSection(c, section);
    const done = await change(here, async (tx) =>
      moveWithin(tx, { from: item, to: `${share.dir}/${name}`, what: "document", into: () => false }),
    );
    if (done instanceof Refusal) return refuse(done);
    await mirrorAfter(here, done);
  }
  return json(answer);
}

const trimSlashes = (p: string): string => p.replace(/^\/+|\/+$/g, "");

/** The document a whole-document route means — comments, publishing — or why
 *  there is none. Shared so each says "no such document" the same way. */
export async function documentAt(index: Index, path: string): Promise<Doc | Refusal> {
  const at = await locate(index, path, null);
  if (at instanceof Refusal) return at;
  if (!docExists(at.doc)) return noDocument(index, path);
  return at.doc;
}
