// Links written inside a note, and the documents they lead to.
//
// The click gesture lives in linkOpen.ts; this is where a link goes. In a
// folder of markdown files a link to another note is a relative path:
// `[launch-plan](../GTM/launch-plan.md)`. In a workspace that syncs, the
// note's sidecar also holds, for each such link, the id of the file it
// means (a `link` record, src/metaFile.ts), so the link still finds its file
// after a rename or a move, and its words follow the file's name when they
// are that name. The note's text is what decides which links there are; a
// record only adds an id.
//
// Pure string work, so it can be tested without a filesystem
// (verify-harness/doclinks.test.mjs). The worker imports it too. The
// iPhone has a port of it (ios/DoklinKit/Sources/DoklinKit/Markdown/Links.swift),
// held to the same cases (verify-harness/links-fixture.json): its reader
// resolves links with `linkKey`, `resolveLink`, `shownWords` and `hrefOf`;
// its comments write and file theirs with `linksInWords`, `hrefOf`,
// `markdownDestination`, `wordsLink`, `wordsRecord`, `opensForReaders` and
// `linksForSidecar`; and the `@` list of a comment's field offers documents
// with `documentsFor`, `sectionName`, `folderWithin`, `whoCanOpen` and
// `pickNotice`. Change both. The engine has its own port of what it writes
// a note's links by after a move (engine/src/links/), `hrefOf`,
// `linksInWords` and `linksForSidecar` among it, held to the same cases:
// change both there too.

import type { LinkRecord, PersonRecord } from "./metaFile";
import { driveDestinationOf, driveDestinationUrl } from "./pageLink";

// Fold "." and ".." out of a slash path, the way the filesystem would. A ".."
// that walks past an absolute root is dropped; on a relative path it is kept,
// so the result stays a truthful (if unopenable) path rather than a wrong one.
export function normalizePath(p: string): string {
  const absolute = p.startsWith("/");
  const out: string[] = [];
  for (const seg of p.split("/")) {
    if (!seg || seg === ".") continue;
    if (seg === "..") {
      if (out.length > 0 && out[out.length - 1] !== "..") out.pop();
      else if (!absolute) out.push("..");
      continue;
    }
    out.push(seg);
  }
  return (absolute ? "/" : "") + out.join("/");
}

export const dirOf = (p: string) => {
  const i = Math.max(p.lastIndexOf("/"), p.lastIndexOf("\\"));
  return i > 0 ? p.slice(0, i) : p;
};

/**
 * Resolve a link's href against the note it was written in — "./other.md",
 * "../archive/x.md", "/Users/me/notes/x.md", "file:///…". Returns null when
 * the target can't be placed: an external URL, or a relative link in a
 * document that has no path of its own (an untitled note).
 *
 * A #fragment or ?query is dropped — opening the document is as far as a link
 * between files takes us.
 */
export function linkTargetPath(href: string, fromPath: string | null): string | null {
  let raw = href.trim();
  if (/^file:\/\//i.test(raw)) raw = raw.slice("file://".length);
  else if (/^[a-z][a-z0-9+.-]*:/i.test(raw)) return null; // some other scheme: not a path
  raw = raw.split("#")[0].split("?")[0];
  if (!raw) return null;
  try {
    raw = decodeURIComponent(raw);
  } catch {
    // a malformed escape sequence — take the path as written
  }
  if (raw.startsWith("/")) return normalizePath(raw);
  if (!fromPath) return null;
  return normalizePath(`${dirOf(fromPath)}/${raw}`);
}

/* ---------- Links to documents ---------- */

/** A document of the workspace that a link can lead to, as a backend lists
 *  them (`Documents.documents`, src/backend.ts). A markdown note's html
 *  rendition is part of the note, not a document of its own. Mirrors
 *  `WorkspaceDocument` (engine/src/cloud/status.rs ⇄ Payloads.swift): change
 *  all three. */
export type WorkspaceDocument = {
  /** Workspace-relative: `Library/GTM/launch-plan.md`. */
  path: string;
  /** Null for one no file list carries yet, and in a folder that doesn't sync. */
  fileId: string | null;
  /** The section it is in; null for Library, the shared one. */
  section: string | null;
};

const DOCUMENT_RE = /\.(md|markdown|mdown|mkd|html)$/i;

/** Whether a path names a document: markdown or html. */
export const isDocumentPath = (p: string): boolean => DOCUMENT_RE.test(p);

const MARKDOWN_RE = /\.(md|markdown|mdown|mkd)$/i;

/** Which of `files` are documents: markdown, and html that is not a
 *  markdown note's rendition (`<stem>.html` beside `<stem>.md`), sorted by
 *  path. The engine's rule (`documents_of`, engine/src/cloud/status.rs):
 *  change both. */
export function documentsOf(files: WorkspaceDocument[]): WorkspaceDocument[] {
  const notes = new Set(files.filter((f) => MARKDOWN_RE.test(f.path)).map((f) => f.path.replace(MARKDOWN_RE, "").toLowerCase()));
  return files
    .filter((f) => MARKDOWN_RE.test(f.path) || (/\.html$/i.test(f.path) && !notes.has(f.path.slice(0, -".html".length).toLowerCase())))
    .sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
}

/** The folder a workspace-relative path is in; "" at the top. */
const folderOf = (p: string): string => {
  const i = p.lastIndexOf("/");
  return i < 0 ? "" : p.slice(0, i);
};

/** A destination's path, and what follows it (`#…` or `?…`, kept as written). */
function splitDestination(href: string): { path: string; rest: string } {
  const at = href.search(/[#?]/);
  return at < 0 ? { path: href, rest: "" } : { path: href.slice(0, at), rest: href.slice(at) };
}

/* ---------- Links to Drive files ---------- */

// A note links a Drive file with the file's *Copy link* as the destination,
// `[logo.svg](https://doklin.cc/open#…&f=d-…)`, written by a paste or by a
// drag from the Drive. Its sidecar files it as a document's link is filed:
// `{"t":"link","id":<the link as Copy link writes it>,"file":"d-…"}`, the
// file being the one the link names; a pinned link (`&v=`) is another
// destination, so another record. No path leads to a Drive file, so a
// Drive link's key leads to the file (`keyTarget`'s `drive`), never to a
// path, and opens no document (`resolveLink`): the app opens it in the
// Drive. docs/drive-plan.md, *Links (phase 14)*.

/** Where a Drive link's key leads: the file's section as the link says it
 *  ("" for Library; the file is looked for in every section, this one
 *  first), its id, and the version it pins (null: the newest). */
export type DriveKeyTarget = { drive: { space: string; file: string; version: number | null } };

/** The Drive file a key names; null for any other key. */
export function driveOfKey(key: string): DriveKeyTarget["drive"] | null {
  const link = driveDestinationOf(key);
  return link ? { space: link.space, file: link.file, version: link.version } : null;
}

/**
 * The key a link's record is filed under: its destination's path, decoded,
 * with `.` and `..` folded (`./a.md` and `a.md` are one); for a Drive file's
 * *Copy link*, the link as Copy link writes it (`driveDestinationUrl`). Null when
 * the link is not to a document of the workspace or a Drive file: another
 * address with a scheme (the web, a page's *Copy link*, `file:`), a
 * `#heading` of this note, a path from a disk's root, or a file that is not
 * a document.
 */
export function linkKey(href: string): string | null {
  const drive = driveDestinationOf(href);
  if (drive) return driveDestinationUrl(drive);
  const raw = href.trim();
  if (/^[a-z][a-z0-9+.-]*:/i.test(raw) || raw.startsWith("//")) return null;
  let path = splitDestination(raw).path;
  if (!path || path.startsWith("/")) return null;
  try {
    path = decodeURIComponent(path);
  } catch {
    // a malformed escape sequence: the path as written
  }
  const key = normalizePath(path);
  return key && isDocumentPath(key) ? key : null;
}

/** Where a key leads from the note at `from`: a path, workspace-relative,
 *  or for a Drive link's key the Drive file (never a path); null when it
 *  climbs out of the workspace. */
export function keyTarget(key: string, from: string): string | DriveKeyTarget | null {
  const drive = driveOfKey(key);
  return drive ? { drive } : keyPath(key, from);
}

/** Where a key leads from the note at `from` as a path, workspace-relative:
 *  `keyTarget` for the callers that follow a path alone. Null when it climbs
 *  out of the workspace, and for a Drive link's key. */
export function keyPath(key: string, from: string): string | null {
  if (driveOfKey(key)) return null;
  const folder = folderOf(from);
  const path = normalizePath(folder ? `${folder}/${key}` : key);
  return path === "" || path === ".." || path.startsWith("../") ? null : path;
}

/** The path from the note at `from` to the document at `to`, between their
 *  folders; both are workspace-relative. It is the key a link from one to
 *  the other is filed under, and the destination the note writes for it is
 *  this as `hrefOf` says it. */
export function relativePath(from: string, to: string): string {
  const mine = folderOf(from).split("/").filter(Boolean);
  const theirs = to.split("/");
  let same = 0;
  while (same < mine.length && same < theirs.length - 1 && mine[same] === theirs[same]) same += 1;
  return [...mine.slice(same).map(() => ".."), ...theirs.slice(same)].join("/");
}

const ESCAPED: Record<string, string> = { "%": "%25", "#": "%23", "?": "%3F" };

/** A path as a link's destination says it: `%`, `#` and `?` percent-encoded,
 *  since in a destination `#` begins a heading, `?` a query and `%` an
 *  escape, and a name may hold any of them (a note called "Brief #5"). So
 *  `linkKey` reads the path back whatever it holds, and so does any other
 *  reader of markdown. Nothing else is encoded: a space is markdown's to
 *  write (`markdownDestination`). The engine's `href_of` and the iPhone's
 *  `DocLinks.href(of:)` (Links.swift) are this: change all three. */
export function hrefOf(path: string): string {
  return path.replace(/[%#?]/g, (c) => ESCAPED[c]);
}

/** A destination as markdown writes it: inside `<…>` when it holds a space
 *  or anything else that would end it there. */
export function markdownDestination(href: string): string {
  return /[\s()<>]/.test(href) ? `<${href.replace(/[\\<>]/g, (c) => `\\${c}`)}>` : href;
}

/** A document's name as a link to it says it: its file name without the
 *  extension. */
export function documentName(path: string): string {
  return (path.slice(path.lastIndexOf("/") + 1) || path).replace(DOCUMENT_RE, "");
}

/** A name as a link's words write it: `[` and `]` escaped. */
export function linkWords(name: string): string {
  return name.replace(/[\\[\]]/g, (c) => `\\${c}`);
}

/** What a document is found by: a `Map` is one, and so is the worker's,
 *  which looks a document up in its section's index as it is asked for one
 *  rather than listing them all first (cloud-worker/src/agentLinks.ts). */
export type Lookup<V> = { get(key: string): V | undefined; has(key: string): boolean };

/** The documents a link can open, by file id and by path (lower-cased). An
 *  id in two sections (a move between sections half done) is the shared
 *  section's, else the one in the lowest section id: every device answers
 *  alike, as `Located::find` does (engine/src/cloud/located.rs). */
export type DocumentIndex = {
  readonly list: WorkspaceDocument[];
  byId: Lookup<WorkspaceDocument>;
  byPath: Lookup<WorkspaceDocument>;
};

export function indexDocuments(docs: WorkspaceDocument[]): DocumentIndex {
  const byId = new Map<string, WorkspaceDocument>();
  const byPath = new Map<string, WorkspaceDocument>();
  for (const doc of docs) {
    byPath.set(doc.path.toLowerCase(), doc);
    if (doc.fileId === null) continue;
    const held = byId.get(doc.fileId);
    if (!held || (doc.section ?? "") < (held.section ?? "")) byId.set(doc.fileId, doc);
  }
  return { list: docs, byId, byPath };
}

/* ---------- Sections ---------- */

/** The section the document at `path` is in: the one the list says, else —
 *  for a note the list does not hold yet — that of the listed document
 *  nearest above it: in its own folder, or failing that in the closest
 *  folder around it. Something shared is a section wherever it sits, so a
 *  path's first folder does not say. Null for Library, and for a folder
 *  that doesn't sync. An app that knows where its sections are asks that
 *  instead (`placeOf`, src/cloud.ts). */
export function sectionOf(path: string, docs: DocumentIndex): string | null {
  const known = docs.byPath.get(path.toLowerCase());
  if (known) return known.section;
  const folder = folderOf(path).toLowerCase();
  let nearest: WorkspaceDocument | null = null;
  for (const doc of docs.list) {
    const around = folderOf(doc.path).toLowerCase();
    // At the very top of a folder that doesn't sync there is no section.
    if (around === "" || (around !== folder && !folder.startsWith(`${around}/`))) continue;
    if (!nearest || around.length > folderOf(nearest.path).length) nearest = doc;
  }
  return nearest?.section ?? null;
}

/** Where a document is, as a person calls it: "Library", "My files", a
 *  private library's name, or — for what somebody shared with them — its
 *  own name. */
export function sectionName(path: string): string {
  const [top, next] = path.split("/");
  return top === "Shared with me" && next ? documentName(next) : top;
}

/** A document's folder below its section's folder at the top of the
 *  workspace: "GTM" for `Library/GTM/launch-plan.md`, "Finance" for
 *  `Shared with me/Finance/budget.md`, "Deals" for `Founders/Deals/terms.md`
 *  in the private library Founders. A private library's folder goes by the
 *  library's name, which no path says, so the caller says when the document
 *  is in a section (`inSection`): only the three fixed folders are known by
 *  their names. */
export function folderWithin(path: string, inSection = false): string {
  const parts = path.split("/").slice(0, -1);
  const skip = inSection || ["Library", "My files", "Shared with me"].includes(parts[0]) ? 1 : 0;
  return parts.slice(skip).join("/");
}

/** A share or a private library as far as a sentence about it goes: what it
 *  is called, whether this person alone can open it, and whether it is a
 *  private library — which has people in it, where a share is shared with
 *  them. */
export type ShareNamed = { name: string; alone: boolean; library?: boolean };

/** Who can open a document, as a sentence: `share` is the share it is in,
 *  when the app knows. The engine says it in the same words (`linked`,
 *  engine/src/cloud/engine.rs), and so do the browser (`linkTo`,
 *  src/web/address.ts) and the iPhone's comment fields, which name no
 *  share (`DocLinks.whoCanOpen`, Links.swift): change all four. */
export function whoCanOpen(doc: WorkspaceDocument, workspace: string, share: ShareNamed | null): string {
  if (doc.section === null) return `Everyone in ${workspace} can open it.`;
  if (doc.section.startsWith("p-") || share?.alone) return "Only you can open it, on any device of yours.";
  if (share?.library) return `Only the people in “${share.name}” can open it.`;
  return share ? `Only the people “${share.name}” is shared with can open it.` : "Only the people it is shared with can open it.";
}

/** Whether a link from a note in section `from` to `doc` opens for everyone
 *  who reads the note: `doc` is in Library, or in the note's own section. */
export const opensForReaders = (doc: WorkspaceDocument, from: string | null): boolean =>
  doc.section === null || doc.section === from;

/** What picking `doc` for a note in section `from` tells the author, when
 *  the people who read the note are not all people who can open it: its
 *  name and its folder are in the note's text for all of them to see.
 *  `share` is the share or the private library `doc` is in, when the app
 *  knows. */
export function pickNotice(doc: WorkspaceDocument, from: string | null, share: ShareNamed | null = null): string | null {
  // Nobody but its owner reads a note in their My files.
  if (doc.section === null || doc.section === from || from?.startsWith("p-")) return null;
  const name = documentName(doc.path);
  if (doc.section.startsWith("p-")) {
    return `Everyone who can read this note can see “${name}”, but only you can open it.`;
  }
  if (share?.library) {
    return `Everyone who can read this note can see “${name}”, but only the people in “${share.name}” can open it.`;
  }
  return `Everyone who can read this note can see “${name}”, but only the people it is shared with can open it.`;
}

/* ---------- The list `@` opens ---------- */

/**
 * The documents the `@` list offers the note at `note` for `query`, best
 * first. With nothing typed: the note's own folder, then what changed
 * lately (`recent`, workspace-relative paths, latest first), then the rest.
 * With a query: names that start with it, then a word of the name that
 * does, then names that hold it, then folders that do; within each, what
 * changed lately first. The note itself is never offered.
 */
export function documentsFor(query: string, note: string | null, docs: DocumentIndex, recent: string[]): WorkspaceDocument[] {
  const q = query.trim().toLowerCase();
  const late = new Map(recent.map((p, i) => [p.toLowerCase(), i]));
  const lateness = (d: WorkspaceDocument) => late.get(d.path.toLowerCase()) ?? Number.MAX_SAFE_INTEGER;
  const own = note === null ? null : folderOf(note).toLowerCase();
  const tier = (d: WorkspaceDocument): number => {
    const name = documentName(d.path).toLowerCase();
    if (q === "") return own !== null && folderOf(d.path).toLowerCase() === own ? 0 : 1;
    if (name.startsWith(q)) return 0;
    if (name.split(/[\s\-_.,;:()[\]]+/).some((w) => w.startsWith(q))) return 1;
    if (name.includes(q)) return 2;
    return folderOf(d.path).toLowerCase().includes(q) ? 3 : -1;
  };
  return docs.list
    .filter((d) => note === null || d.path.toLowerCase() !== note.toLowerCase())
    .map((d) => ({ d, t: tier(d), l: lateness(d), n: documentName(d.path).toLowerCase() }))
    .filter((r) => r.t >= 0)
    .sort((a, b) => a.t - b.t || a.l - b.l || (a.n < b.n ? -1 : a.n > b.n ? 1 : 0) || (a.d.path < b.d.path ? -1 : 1))
    .map((r) => r.d);
}

/** What a link opens. `record`: it has one, and the id decides, never its
 *  path, which may be somebody else's file; `doc` null is a link that opens
 *  nothing here: a file deleted, in a section this person is not in, or
 *  never there, all alike. `path`: it has none, and goes by its path, as
 *  every link did before records. */
export type ResolvedLink =
  | { by: "record"; key: string; doc: WorkspaceDocument | null }
  | { by: "path"; key: string; path: string | null; doc: WorkspaceDocument | null };

/** What the link `href` in the note at `from` opens; null for a link that is
 *  not to a document (`linkKey`), which goes as it always did, and for a
 *  Drive file's link, which the app opens in the Drive. */
export function resolveLink(href: string, from: string, records: LinkRecord[], docs: DocumentIndex): ResolvedLink | null {
  const key = linkKey(href);
  if (key === null || driveOfKey(key)) return null;
  const record = records.find((r) => r.id === key);
  if (record) return { by: "record", key, doc: docs.byId.get(record.file) ?? null };
  const path = keyPath(key, from);
  return { by: "path", key, path, doc: path === null ? null : (docs.byPath.get(path.toLowerCase()) ?? null) };
}

/** Whether a link's words are its destination's file name: a named link,
 *  whose words are its document's name and follow it. */
export const isNamedLink = (words: string, key: string): boolean => words === documentName(key);

/** The words a link shows: a named link's are its document's name now, any
 *  other words are the author's. */
export function shownWords(words: string, resolved: ResolvedLink): string {
  return resolved.doc && isNamedLink(words, resolved.key) ? documentName(resolved.doc.path) : words;
}

/** A link to a document as it reads in the note at `from` with its
 *  document at `doc`: the destination from this note to where the document
 *  is now (its `#…` kept, and the destination as written when it already
 *  leads there), and a named link's words the document's name now. */
export function shownLink(from: string, link: { href: string; words: string }, doc: WorkspaceDocument): { href: string; words: string } {
  const key = linkKey(link.href);
  if (key === null || driveOfKey(key)) return link;
  const now = relativePath(from, doc.path);
  return {
    href: now === key ? link.href : hrefOf(now) + splitDestination(link.href.trim()).rest,
    words: isNamedLink(link.words, key) ? documentName(doc.path) : link.words,
  };
}

/* ---------- Links in a comment's words ---------- */

// A comment links a document the way a note does: `[words](destination)`,
// the destination from the comment's document to the other, so that people
// and agents learn one kind of link. A comment's words are otherwise plain,
// and nothing else in them is markdown. The record that finds the file again
// is one of its document's (`linksForSidecar`), as a mention's is.
//
// The iPhone ports `linksInWords`, `wordsLink`, `wordsRecord` and `linksForSidecar`
// (ios/DoklinKit/…/Markdown/Links.swift), and the engine `linksInWords` and
// `linksForSidecar` (engine/src/links/words.rs), held to the same cases
// (verify-harness/links-fixture.json): change all three. The worker runs
// this module itself (`agentLinks.ts`, `movedLinks.ts`).

/** A link found in a comment's words: where its `[` is and where it ends,
 *  in UTF-16 units, and its words and destination with markdown's
 *  backslashes read. */
export type FoundLink = { at: number; end: number; words: string; href: string };

/** What a backslash escapes in markdown: ASCII punctuation. */
const ESCAPABLE = /[!-/:-@[-`{-~]/;
const isBlank = (ch: string) => ch === " " || ch === "\t";

/**
 * The links `text` writes, in order: `[words](destination)` on one line.
 * The words may hold brackets in pairs; the destination is one run with no
 * space in it (brackets in pairs), or anything inside `<…>`; spaces may
 * stand either side of it. A backslash before punctuation is read past, in
 * both. No title, and words that are blank are no link.
 */
export function linksInWords(text: string): FoundLink[] {
  const found: FoundLink[] = [];
  let i = 0;
  while (i < text.length) {
    if (text[i] === "\\") {
      i += 2;
      continue;
    }
    const link = text[i] === "[" ? linkAt(text, i) : null;
    if (link) {
      found.push(link);
      i = link.end;
    } else i += 1;
  }
  return found;
}

/** The link whose `[` is at `at`, when `text` writes one there. */
function linkAt(text: string, at: number): FoundLink | null {
  // The words: to the `]` that closes the first `[`.
  let words = "";
  let depth = 1;
  let i = at + 1;
  for (; i < text.length; i += 1) {
    const ch = text[i];
    if (ch === "\n") return null;
    if (ch === "\\" && i + 1 < text.length && ESCAPABLE.test(text[i + 1])) {
      words += text[i + 1];
      i += 1;
      continue;
    }
    if (ch === "[") depth += 1;
    else if (ch === "]" && (depth -= 1) === 0) break;
    words += ch;
  }
  if (i >= text.length || text[i + 1] !== "(" || words.trim() === "") return null;
  i += 2;
  while (i < text.length && isBlank(text[i])) i += 1;
  // The destination.
  let href = "";
  if (text[i] === "<") {
    for (i += 1; ; i += 1) {
      const ch = text[i];
      if (ch === undefined || ch === "\n" || ch === "<") return null;
      if (ch === ">") break;
      if (ch === "\\" && i + 1 < text.length && ESCAPABLE.test(text[i + 1])) {
        href += text[i + 1];
        i += 1;
      } else href += ch;
    }
    i += 1;
  } else {
    let open = 0;
    for (; i < text.length; i += 1) {
      const ch = text[i];
      // A space or a control character ends it, as in markdown.
      if (ch.charCodeAt(0) <= 0x20 || (ch === ")" && open === 0)) break;
      if (ch === "\\" && i + 1 < text.length && ESCAPABLE.test(text[i + 1])) {
        href += text[i + 1];
        i += 1;
        continue;
      }
      if (ch === "(") open += 1;
      else if (ch === ")") open -= 1;
      href += ch;
    }
    if (open !== 0) return null;
  }
  while (i < text.length && isBlank(text[i])) i += 1;
  if (href === "" || text[i] !== ")") return null;
  return { at, end: i + 1, words, href };
}

/** A link to `doc` as a comment on the document at `from` writes it: its
 *  name as the words, the path between the two as the destination. */
export function wordsLink(from: string, doc: WorkspaceDocument): string {
  const words = documentName(doc.path).replace(/[\\[\]]/g, (c) => `\\${c}`);
  return `[${words}](${markdownDestination(hrefOf(relativePath(from, doc.path)))})`;
}

/** The record a document picked in a comment's box files, so that the link
 *  `wordsLink` writes is to that file whatever is at its path later; null
 *  for a document with no file id yet (never synced), which a path finds. */
export function wordsRecord(from: string, doc: WorkspaceDocument): LinkRecord | null {
  const id = linkKey(hrefOf(relativePath(from, doc.path)));
  return id !== null && doc.fileId ? { id, file: doc.fileId } : null;
}

/**
 * The link records a document's sidecar is to hold: the ones its text uses
 * (`note`, as its editor said them) and one for each document a comment on
 * it links (`bodies`), found by the record there is (`records`), else by its
 * path where that is the same file for everyone who reads it (rule 3 of
 * `linksToSave`: in the document's own section or in Library); a Drive
 * file's link files the file it names. A comment
 * keeps the words it was written with, so its record stays under the
 * destination it says, through a rename or a move.
 *
 * `note` null is a write that is not of the text (a comment alone changed):
 * every record there is stays, since nothing here says which the text uses.
 */
export function linksForSidecar(
  note: LinkRecord[] | null,
  bodies: string[],
  records: LinkRecord[],
  from: { path: string; section: string | null },
  docs: DocumentIndex | null,
): LinkRecord[] {
  const kept = new Map<string, string>();
  for (const r of note ?? records) if (!kept.has(r.id)) kept.set(r.id, r.file);
  const filed = new Map(records.map((r) => [r.id, r.file]));
  for (const body of bodies) {
    for (const link of linksInWords(body)) {
      const key = linkKey(link.href);
      if (key === null || kept.has(key)) continue;
      // A Drive file's link names its file itself.
      let file = driveOfKey(key)?.file ?? filed.get(key);
      if (file === undefined) {
        const path = keyPath(key, from.path);
        const doc = path === null ? undefined : docs?.byPath.get(path.toLowerCase());
        if (doc?.fileId && opensForReaders(doc, from.section)) file = doc.fileId;
      }
      if (file !== undefined) kept.set(key, file);
    }
  }
  return [...kept].map(([id, file]) => ({ id, file })).sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}

/* ---------- The editor's form ---------- */

// What the editor hands the app for a note is its markdown with one more
// line at the end: the records the note's sidecar is to hold, of its links
// and of the people it mentions (src/docPeople.ts), in an html comment. The
// app splits it off before anything is written (`splitLinkRecords`), so it
// never reaches a file, a clipboard or a person. A private-use character
// marks it as the editor's own.
const RECORDS_LINE = "<!--\u{E000}doklin-records ";

/** The records line the editor ends its markdown with: empty for none. */
export function recordsLine(links: LinkRecord[], people: PersonRecord[]): string {
  if (links.length === 0 && people.length === 0) return "";
  const said = { links: links.map((r) => [r.id, r.file]), people: people.map((r) => [r.id, r.member]) };
  return `${RECORDS_LINE}${JSON.stringify(said).replace(/>/g, "\\u003e")}-->`;
}

const pairs = (rows: unknown): [string, string][] =>
  Array.isArray(rows)
    ? rows.filter((r): r is [string, string] => Array.isArray(r) && typeof r[0] === "string" && typeof r[1] === "string" && r[0] !== "" && r[1] !== "")
    : [];

/** `text` with the records line it ends with taken off, and the records;
 *  null when it ends with none. */
export function takeRecordsLine(text: string): { rest: string; records: LinkRecord[]; people: PersonRecord[] } | null {
  const at = text.lastIndexOf(RECORDS_LINE);
  if (at < 0) return null;
  const body = text.slice(at + RECORDS_LINE.length).trimEnd();
  if (!body.endsWith("-->")) return null;
  let said: unknown;
  try {
    said = JSON.parse(body.slice(0, -3));
  } catch {
    return null;
  }
  if (!said || typeof said !== "object" || Array.isArray(said)) return null;
  const { links, people } = said as { links?: unknown; people?: unknown };
  return {
    rest: text.slice(0, at),
    records: pairs(links).map(([id, file]) => ({ id, file })),
    people: pairs(people).map(([id, member]) => ({ id, member })),
  };
}

/** The editor's markdown split into the note's markdown and the records its
 *  sidecar is to hold (none when it has no records line). */
export function splitLinkRecords(editorMarkdown: string): { md: string; records: LinkRecord[]; people: PersonRecord[] } {
  const taken = takeRecordsLine(editorMarkdown);
  if (!taken || !taken.rest.endsWith("\n\n")) return { md: editorMarkdown, records: [], people: [] };
  return { md: taken.rest.slice(0, -1), records: taken.records, people: taken.people };
}

/* ---------- What a save writes ---------- */

/** A link in a note as the editor hands it to a save: its destination and
 *  words as they are written now, and, for one made in this editor (picked
 *  from the `@` list, or pasted from another note), the file id it was made
 *  with. */
export type NoteLink = { href: string; words: string; made?: string };

/** What the save writes for each link, in the same order, and the records
 *  the note's sidecar is to hold. */
export type SavedLinks = { links: { href: string; words: string }[]; records: LinkRecord[] };

/**
 * What a save writes for the links of the note at `note.path`, in section
 * `note.section` (null: Library), given the records it was read with.
 *
 * 1. A link made in this editor gets a record from the id it was made with.
 * 2. A link that has a record keeps it, written from where its document is
 *    now: its destination, and a named link's words.
 * 3. A link with no record gets one by its path, but only when that path
 *    leads into the note's own section or into Library, the same file for
 *    everyone who reads the note. Into a My files or something shared from
 *    outside it may name another person's folder on another device, so no
 *    id is guessed for it.
 * 4. Writing back never reveals: a link whose document is in a section other
 *    than the note's own and other than Library is written back as it was,
 *    unless it was made in this editor just now. So a move into something
 *    shared, or a rename there, never puts its new name or folder into notes
 *    that people who cannot open it read.
 *
 * A Drive file's link is written back as it was, and its record is the file
 * its link names: the link itself says that file to whoever reads it.
 */
export function linksToSave(
  note: { path: string; section: string | null },
  links: NoteLink[],
  records: LinkRecord[],
  docs: DocumentIndex,
): SavedLinks {
  const filed = new Map(records.map((r) => [r.id, r.file]));
  const out: SavedLinks = { links: [], records: [] };
  const recorded = new Set<string>();
  const record = (key: string, file: string) => {
    if (recorded.has(key)) return;
    recorded.add(key);
    out.records.push({ id: key, file });
  };
  const opensForAll = (doc: WorkspaceDocument) => opensForReaders(doc, note.section);
  // Written from where `doc` is now, the fragment kept; a named link's
  // words follow its name.
  const current = (link: NoteLink, doc: WorkspaceDocument) => ({
    ...shownLink(note.path, link, doc),
    key: relativePath(note.path, doc.path),
  });
  for (const link of links) {
    const key = linkKey(link.href);
    if (key === null) {
      out.links.push({ href: link.href, words: link.words });
      continue;
    }
    // A Drive file's link names its file: written as it is, its record that
    // file's.
    const drive = driveOfKey(key);
    if (drive) {
      out.links.push({ href: link.href, words: link.words });
      record(key, drive.file);
      continue;
    }
    const made = link.made !== undefined ? docs.byId.get(link.made) : undefined;
    const file = link.made ?? filed.get(key);
    if (file !== undefined) {
      const doc = made ?? docs.byId.get(file);
      const written = doc && (link.made !== undefined || opensForAll(doc)) ? current(link, doc) : null;
      out.links.push(written ? { href: written.href, words: written.words } : { href: link.href, words: link.words });
      record(written?.key ?? key, file);
      continue;
    }
    out.links.push({ href: link.href, words: link.words });
    const byPath = fileByPath(note, key, docs);
    if (byPath !== null) record(key, byPath);
  }
  return out;
}

/**
 * The file a link with no record gets one of (rule 3 of `linksToSave`): the
 * document its path leads to from the note, when everyone who reads the
 * note can open it. The editor reads such a link in as that document
 * (src/linkMark.ts), so it follows a rename like any other from then on.
 */
export function fileByPath(note: { path: string; section: string | null }, key: string, docs: DocumentIndex): string | null {
  const path = keyPath(key, note.path);
  const doc = path === null ? undefined : docs.byPath.get(path.toLowerCase());
  return doc?.fileId && opensForReaders(doc, note.section) ? doc.fileId : null;
}
