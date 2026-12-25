// A document, as the document API speaks of one.
//
// On disk, and in the file list, a document is up to four files that share a
// stem: `plan.md`, its optional `plan.html` rendition, `plan.meta.jsonl`
// holding its comment threads (src/metaFile.ts), and `plan.view`, the note's
// custom view (docs/views.md). The app has always treated them as one thing.
// Here that becomes the only view an agent gets: one name, up to two
// *versions* — markdown and html — and never the sidecar; a note's view is
// asked for by the note's name and `view=1`, never by its file's. Doklin
// syncs one file more (`syncs`, layout.ts): a folder's `boards.json`
// (src/boards.ts), which only the apps read. To an agent a board folder is
// notes with tags: no listing names the file, and it has no document's name,
// so `locate` refuses it to every route that reads or writes one.
//
// Everything in this file is a reading of the section's file list (files.ts):
// which files make up the document a path names, which version a request
// means, what a folder holds. Nothing here reads a blob or writes anything.

import { Refusal } from "./commit";
import { UNSYNCED_SENTENCE, validPath } from "./layout";
import { fileOf, type Row, type FileList } from "./files";
import type { ManifestFile, PublicEntry } from "./manifest";
import { shownPath, storedPath, type At } from "./mount";
import { MD_EXT_RE, basename, dirOf, isHtmlPath } from "./workspace";
import { isBoardsFile } from "../../src/boards";
import { META_SUFFIX, VIEW_SUFFIX, isDocumentPart, partSuffixOf } from "../../src/metaFile";
import { factsOf, type DocFacts } from "../../src/tags";

export type Version = "md" | "html";
export const VERSION_WORD: Record<Version, string> = { md: "markdown", html: "html" };

export type Entry = { fid: string; file: ManifestFile };

/** The extensions the app opens as a note, in the order it prefers them. */
export const MD_EXTENSIONS = ["md", "markdown", "mdown", "mkd"] as const;

/** Folder names a device's scan never descends into (`is_hidden_or_ignored`,
 *  engine/src/lib.rs; `isHiddenOrIgnored` in the iPhone app's Files.swift).
 *  A file put under one would sync to nobody. Change all three. */
const IGNORED_NAMES: ReadonlySet<string> = new Set(["node_modules", "target", "dist", "build", "__pycache__"]);
/** Whether a folder called `name` is one no device's scan looks into. */
export const ignoredName = (name: string): boolean => IGNORED_NAMES.has(name);
/** The engine's own in-flight writes (`TMP_SUFFIX`, engine/src/cloud/scan.rs). */
const TMP_SUFFIX = ".doklin-sync-tmp";

/** How much older than its markdown an html version may be before it is
 *  called behind. Two files written together are stamped a moment apart. */
const HTML_BEHIND_SLACK_MS = 2000;

/** Why a path cannot be used, or null. Stricter than the file list's own
 *  grammar: these are the paths a Mac's scan would never see. A path that
 *  names a file which is not a document is `locate`'s to refuse: this one
 *  also checks folders, whose names may have dots. */
export function pathProblem(path: string): string | null {
  if (!validPath(path)) {
    return "that is not a path in a workspace — use forward slashes, with no leading slash and no . or .. segments";
  }
  for (const seg of path.split("/")) {
    if (seg.startsWith(".")) return `"${seg}" is hidden — Doklin does not sync names that begin with a dot`;
    if (IGNORED_NAMES.has(seg)) return `"${seg}" is a folder Doklin does not sync`;
    if (seg.endsWith(TMP_SUFFIX)) return `"${seg}" is a name Doklin keeps for its own in-flight writes`;
  }
  if (path.toLowerCase().endsWith(META_SUFFIX)) {
    return "that file is where Doklin keeps a document's comments — read and write them with the comments commands";
  }
  if (path.toLowerCase().endsWith(VIEW_SUFFIX)) return "that file is a note's custom view — name the note, and ask for its view: --view";
  return null;
}

/** A path split into the document it names and the version its extension picks. */
export function nameOf(path: string): { stem: string; version: Version | null } {
  const md = MD_EXT_RE.exec(path);
  if (md) return { stem: path.slice(0, -md[0].length), version: "md" };
  if (isHtmlPath(path)) return { stem: path.slice(0, -".html".length), version: "html" };
  return { stem: path, version: null };
}

/** The version a request picked — by its flag, or by the extension it typed —
 *  or null when it picked none, or a refusal when the two disagree. */
export function askedVersion(path: string, flag: Version | null): Version | null | Refusal {
  const typed = nameOf(path).version;
  if (flag && typed && flag !== typed) {
    return new Refusal(
      400,
      `${basename(path)} names the ${VERSION_WORD[typed]} version — drop the flag, or name the document without its extension`,
    );
  }
  return flag ?? typed;
}

/** A version as a request names one — `md`, `html`, or nothing — or a refusal
 *  when it is anything else. */
export function versionFlag(raw: unknown): Version | null | Refusal {
  if (raw === null || raw === undefined || raw === "") return null;
  if (raw === "md" || raw === "html") return raw;
  return new Refusal(400, 'a version is "md" or "html"');
}

/** Whether a name ends the way a file of some other kind does (`chart.png`,
 *  `backup.7z`): a dot, then letters and digits with a letter among them. A
 *  dot in a document's own name is none: `Push test 17.06`, `v1.2`,
 *  `Notes for Dr. Lee`. */
export const hasExtension = (path: string): boolean => /[^.]\.(?=[0-9]*[A-Za-z])[A-Za-z0-9]+$/.test(basename(path));

/** The files that make up one document. `mds` is every markdown file with
 *  the stem — more than one is the ambiguous case; `md` is the one meant. */
export type Doc = {
  /** The path without an extension, in the case the files carry. */
  stem: string;
  md: Entry | null;
  mds: Entry[];
  html: Entry | null;
  /** The sidecar holding its comment threads. Never shown to an agent. */
  meta: Entry | null;
  /** The note's custom view (docs/views.md). */
  view: Entry | null;
};

export const docExists = (doc: Doc): boolean => doc.md !== null || doc.html !== null;
/** Every file a document is: its versions, its sidecar and its view, which
 *  go wherever it goes. */
export const filesOf = (doc: Doc): Entry[] => [doc.md, doc.html, doc.meta, doc.view].filter((e): e is Entry => e !== null);
/** The file a document is known by: its markdown, or its html when it has none. */
export const primaryOf = (doc: Doc): Entry | null => doc.md ?? doc.html;

/* ---------- Finding files by path ---------- */

const byKey = (a: Entry, b: Entry): number => {
  const x = a.file.path.toLowerCase();
  const y = b.file.path.toLowerCase();
  return x < y ? -1 : x > y ? 1 : 0;
};

/**
 * The files of a section, findable the way a case-insensitive disk finds
 * them: by path whatever its case, and by the folders they are in. A request
 * asks it again and again — which document a path names, what a folder
 * holds, how a folder is spelled — and each question reads the rows it is
 * about and no others: the section's own list in D1 (`StoredIndex`, over
 * files.ts), a change made on top of it (`ChangedIndex`, commit.ts), and the
 * same under the names of a caller that names paths under the folder a
 * section is at (`MountedIndex`).
 */
export abstract class Index {
  /** The file `fid`, or null when there is none. */
  async file(fid: string): Promise<Entry | null> {
    return (await this.files([fid]))[0];
  }
  /** The files `fids`, null where there is none: one question, however many. */
  abstract files(fids: readonly string[]): Promise<(Entry | null)[]>;
  /** The files at `paths`, whatever the case each is typed in: one
   *  question, however many paths. */
  abstract atAll(paths: readonly string[]): Promise<(Entry | null)[]>;
  /** Every file under a folder, by path. "" is no folder. */
  abstract under(dir: string): Promise<Entry[]>;
  /** The first file under the folder `dir` by path, leaving out `except`;
   *  "" asks of the whole section. */
  abstract first(dir: string, except?: ReadonlySet<string>): Promise<Entry | null>;
  /** The files directly in the folder `dir` ("" the top), and for each
   *  folder directly in it the first file beneath it by path. */
  abstract children(dir: string): Promise<{ files: Entry[]; folders: Entry[] }>;
  /** The files beneath `dir` ("" all of them) by path from the `offset`th
   *  on: `limit` of them, and any more that a document's files would
   *  otherwise be split by (`FileList.page`, files.ts). */
  abstract page(dir: string, offset: number, limit: number): Promise<Entry[]>;
  /** How many files there are. */
  abstract get size(): number;
  /** Every file: the one question about all of them, which a request asks
   *  only of a section it lists whole. */
  abstract all(): Promise<Entry[]>;

  /** The file at `path`, whatever the case it is typed in. */
  async at(path: string): Promise<Entry | null> {
    return (await this.atAll([path]))[0];
  }

  /** Whether anything lives under `dir` — which makes `dir` a folder. */
  async isFolder(dir: string): Promise<boolean> {
    return dir !== "" && (await this.first(dir)) !== null;
  }

  /** How the files in the folder `dir` spell it, or null when it holds none. */
  async spelling(dir: string): Promise<string | null> {
    const first = dir === "" ? null : await this.first(dir);
    return first ? first.file.path.slice(0, dir.length) : null;
  }

  /** The document with this stem — which may turn out to have no files. */
  async doc(stem: string): Promise<Doc> {
    const found = await this.atAll([...MD_EXTENSIONS.map((ext) => `${stem}.${ext}`), `${stem}.html`, `${stem}${META_SUFFIX}`, `${stem}${VIEW_SUFFIX}`]);
    const mds = found.slice(0, MD_EXTENSIONS.length).filter((e): e is Entry => e !== null);
    const [html, meta, view] = found.slice(MD_EXTENSIONS.length);
    const known = mds[0] ?? html;
    return {
      stem: known ? nameOf(known.file.path).stem : stem,
      md: mds[0] ?? null,
      mds,
      html,
      meta,
      view,
    };
  }

  /**
   * `path` with its folders spelled the way the workspace already spells
   * them: a new file typed under `projects/` goes into `Projects/` when that
   * is the folder there is. On a Mac's case-insensitive disk it would land
   * there whatever the list said, and the engine — which matches paths
   * exactly — would have to rename it to agree. The name itself, and any
   * folder that does not exist yet, stay as typed.
   */
  async spelled(path: string): Promise<string> {
    const segs = path.split("/");
    for (let i = segs.length - 1; i >= 1; i -= 1) {
      const spelled = await this.spelling(segs.slice(0, i).join("/"));
      if (spelled !== null) return `${spelled}/${segs.slice(i).join("/")}`;
    }
    return path;
  }

  /**
   * Why nothing can be created at `path`: a file is in the way of one of its
   * folders, or a folder already has its name. Null when the place is free.
   * (A file already AT the path is the caller's question, not this one.)
   */
  async placeProblem(path: string): Promise<string | null> {
    const segs = path.split("/");
    const dirs = segs.slice(1).map((_, i) => segs.slice(0, i + 1).join("/"));
    const inTheWay = (await this.atAll(dirs)).find((e): e is Entry => e !== null);
    if (inTheWay) return `"${inTheWay.file.path}" is a file, so nothing can be put inside it`;
    if (await this.isFolder(path)) return `"${path}" is already a folder`;
    return null;
  }
}

const entryOf = (r: Row): Entry => ({ fid: r.fid, file: fileOf(r) });

/** The folder directly in `dir` that `path`, beneath it, is in, as `path`
 *  spells it. */
const childFolder = (path: string, dir: string): string =>
  path
    .split("/")
    .slice(0, (dir === "" ? 0 : dir.split("/").length) + 1)
    .join("/");

/** `limit` of `sorted` from the `offset`th on, and as many more as share
 *  the start of the last one's name up to its first dot (`FileList.page`). */
function pageOf(sorted: readonly Entry[], offset: number, limit: number): Entry[] {
  const out = sorted.slice(offset, offset + limit);
  if (out.length < limit) return out;
  const last = out[out.length - 1].file.path.toLowerCase();
  const slash = last.lastIndexOf("/");
  const dot = last.indexOf(".", slash + 2);
  const start = `${dot < 0 ? last : last.slice(0, dot)}.`;
  for (const e of sorted.slice(offset + limit)) {
    if (!e.file.path.toLowerCase().startsWith(start)) break;
    out.push(e);
  }
  return out;
}

/** A section's own list, as one request reads it (files.ts): each question
 *  reads the rows it is about, once. */
export class StoredIndex extends Index {
  constructor(readonly section: FileList) {
    super();
  }

  async files(fids: readonly string[]): Promise<(Entry | null)[]> {
    const rows = await this.section.rows(fids);
    return fids.map((fid) => {
      const row = rows.get(fid);
      return row && !row.gone ? entryOf(row) : null;
    });
  }

  async atAll(paths: readonly string[]): Promise<(Entry | null)[]> {
    return (await this.section.at(paths)).map((r) => (r ? entryOf(r) : null));
  }

  async under(dir: string): Promise<Entry[]> {
    return dir === "" ? [] : (await this.section.under(dir)).map(entryOf);
  }

  async first(dir: string, except?: ReadonlySet<string>): Promise<Entry | null> {
    const row = await this.section.first(dir, except);
    return row ? entryOf(row) : null;
  }

  async children(dir: string): Promise<{ files: Entry[]; folders: Entry[] }> {
    const { files, folders } = await this.section.children(dir);
    return { files: files.map(entryOf), folders: folders.map(entryOf) };
  }

  async page(dir: string, offset: number, limit: number): Promise<Entry[]> {
    return (await this.section.page(dir, offset, limit)).map(entryOf);
  }

  get size(): number {
    return this.section.head.files;
  }

  async all(): Promise<Entry[]> {
    return (await this.section.under("")).map(entryOf);
  }
}

/**
 * An index with a change on top of it, as the change goes: the files it
 * wrote and moved where they are now, the ones it removed gone. What it
 * asks costs what the change touched — the files it changed, and the
 * folders it asks about — never the whole list.
 */
export class ChangedIndex extends Index {
  /** By id: the file as the change left it, null where it removed it. */
  private readonly changed = new Map<string, ManifestFile | null>();
  /** The changed files by path, lower-cased. */
  private readonly byLower = new Map<string, string>();
  private count: number;

  constructor(private readonly base: Index) {
    super();
    this.count = base.size;
  }

  /** What the change did to `fid`: its file now, or null for removed. */
  async set(fid: string, file: ManifestFile | null): Promise<void> {
    const before = await this.file(fid);
    const prev = this.changed.get(fid);
    if (prev) {
      // Its path goes to another file the change put there too, if any: a
      // clash the change check refuses, and never one it fails to see.
      const key = prev.path.toLowerCase();
      if (this.byLower.get(key) === fid) {
        this.byLower.delete(key);
        for (const [other, f] of this.changed) {
          if (other !== fid && f?.path.toLowerCase() === key) {
            this.byLower.set(key, other);
            break;
          }
        }
      }
    }
    this.changed.set(fid, file);
    if (file) {
      const key = file.path.toLowerCase();
      if (!this.byLower.has(key)) this.byLower.set(key, fid);
    }
    this.count += (file ? 1 : 0) - (before ? 1 : 0);
  }

  /** Every file the change touched, by id: as it left it, or null. */
  get changes(): ReadonlyMap<string, ManifestFile | null> {
    return this.changed;
  }

  async files(fids: readonly string[]): Promise<(Entry | null)[]> {
    const below = await this.base.files(fids.filter((fid) => !this.changed.has(fid)));
    let i = 0;
    return fids.map((fid) => {
      if (!this.changed.has(fid)) return below[i++];
      const file = this.changed.get(fid);
      return file ? { fid, file } : null;
    });
  }

  async atAll(paths: readonly string[]): Promise<(Entry | null)[]> {
    const was = await this.base.atAll(paths);
    return paths.map((path, i) => {
      const hit = was[i];
      if (hit && !this.changed.has(hit.fid)) return hit;
      const fid = this.byLower.get(path.toLowerCase());
      return fid ? { fid, file: this.changed.get(fid)! } : null;
    });
  }

  /** The changed files beneath `dir` now ("" every one). */
  private around(dir: string): Entry[] {
    const prefix = dir === "" ? "" : `${dir.toLowerCase()}/`;
    const now: Entry[] = [];
    for (const [fid, file] of this.changed) if (file && file.path.toLowerCase().startsWith(prefix)) now.push({ fid, file });
    return now.sort(byKey);
  }

  async under(dir: string): Promise<Entry[]> {
    if (dir === "") return [];
    const kept = (await this.base.under(dir)).filter((e) => !this.changed.has(e.fid));
    return [...kept, ...this.around(dir)].sort(byKey);
  }

  async first(dir: string, except: ReadonlySet<string> = new Set()): Promise<Entry | null> {
    const left = new Set([...except, ...this.changed.keys()]);
    const kept = await this.base.first(dir, left);
    const now = this.around(dir).find((e) => !except.has(e.fid)) ?? null;
    if (!kept) return now;
    if (!now) return kept;
    return byKey(kept, now) <= 0 ? kept : now;
  }

  async children(dir: string): Promise<{ files: Entry[]; folders: Entry[] }> {
    const below = await this.base.children(dir);
    const files = below.files.filter((e) => !this.changed.has(e.fid));
    const folders = new Map<string, Entry>();
    for (const e of below.folders) {
      const folder = childFolder(e.file.path, dir);
      // A folder whose first file the change moved may hold others still.
      const first = this.changed.has(e.fid) ? await this.first(folder) : e;
      if (first) folders.set(folder.toLowerCase(), first);
    }
    for (const e of this.around(dir)) {
      const folder = childFolder(e.file.path, dir);
      if (folder.length === e.file.path.length) files.push(e);
      else if (!folders.has(folder.toLowerCase())) folders.set(folder.toLowerCase(), e);
    }
    return { files, folders: [...folders.values()] };
  }

  async page(dir: string, offset: number, limit: number): Promise<Entry[]> {
    return pageOf(dir === "" ? await this.all() : await this.under(dir), offset, limit);
  }

  get size(): number {
    return this.count;
  }

  async all(): Promise<Entry[]> {
    const kept = (await this.base.all()).filter((e) => !this.changed.has(e.fid));
    const now = [...this.changed].flatMap(([fid, file]) => (file ? [{ fid, file }] : []));
    return [...kept, ...now].sort(byKey);
  }
}

/** `index` without the files `fids`: where they are not, as a move sees the
 *  place it moves them to. */
export async function without(index: Index, fids: Iterable<string>): Promise<Index> {
  const out = new ChangedIndex(index);
  for (const fid of fids) await out.set(fid, null);
  return out;
}

/**
 * An index under the names a caller uses (mount.ts): paths in, and paths
 * out, under the folder its section is at. Nothing is copied — a path is
 * said one way or the other as it is asked about.
 */
export class MountedIndex extends Index {
  private readonly shown = new WeakMap<ManifestFile, ManifestFile>();

  constructor(
    private readonly inner: Index,
    private readonly place: At,
  ) {
    super();
  }

  private show(e: Entry | null): Entry | null {
    if (!e) return null;
    let file = this.shown.get(e.file);
    if (!file) this.shown.set(e.file, (file = { ...e.file, path: shownPath(this.place, e.file.path) }));
    return { fid: e.fid, file };
  }

  async files(fids: readonly string[]): Promise<(Entry | null)[]> {
    return (await this.inner.files(fids)).map((e) => this.show(e));
  }

  async atAll(paths: readonly string[]): Promise<(Entry | null)[]> {
    const stored = paths.map((p) => storedPath(this.place, p, false));
    const asked = stored.filter((p): p is string => p !== null);
    const found = await this.inner.atAll(asked);
    let i = 0;
    return stored.map((p) => (p === null ? null : this.show(found[i++])));
  }

  async under(dir: string): Promise<Entry[]> {
    const stored = storedPath(this.place, dir, true);
    if (stored === null) return [];
    return (stored === "" ? await this.inner.all() : await this.inner.under(stored)).map((e) => this.show(e)!);
  }

  async first(dir: string, except?: ReadonlySet<string>): Promise<Entry | null> {
    const stored = storedPath(this.place, dir, true);
    if (stored === null) return null;
    return this.show(await this.inner.first(stored, except));
  }

  async children(dir: string): Promise<{ files: Entry[]; folders: Entry[] }> {
    const stored = storedPath(this.place, dir, true);
    if (stored === null) return { files: [], folders: [] };
    const { files, folders } = await this.inner.children(stored);
    return { files: files.map((e) => this.show(e)!), folders: folders.map((e) => this.show(e)!) };
  }

  async page(dir: string, offset: number, limit: number): Promise<Entry[]> {
    const stored = storedPath(this.place, dir, true);
    if (stored === null) return [];
    return (await this.inner.page(stored, offset, limit)).map((e) => this.show(e)!);
  }

  get size(): number {
    return this.inner.size;
  }

  async all(): Promise<Entry[]> {
    return (await this.inner.all()).map((e) => this.show(e)!);
  }
}

/** `index` under the names `at` says paths by: itself, at a section's own top. */
export const mountedIndex = (index: Index, at: At): Index => (at.mount === "" && !at.named ? index : new MountedIndex(index, at));

/** The document a path names, which may not exist yet. */
export type Named = {
  doc: Doc;
  /** The version the request picked — by flag or by extension — if it picked one. */
  asked: Version | null;
  /** Where a markdown or an html version of it would be created. */
  mdPath: string;
  htmlPath: string;
};

/** The refusal for a path with no document at it: what is there instead,
 *  when the documents have a folder of that name. */
export const noDocument = async (index: Index, path: string): Promise<Refusal> =>
  new Refusal(404, (await index.isFolder(path)) ? `"${path}" is a folder, not a document — doklin ls lists it` : `there is no document at "${path}"`);

/** The same for a path with no folder at it. */
export const noFolder = async (index: Index, dir: string): Promise<Refusal> =>
  new Refusal(404, docExists(await index.doc(nameOf(dir).stem)) ? `"${dir}" is a document, not a folder — doklin info says what it has` : `there is no folder "${dir}"`);

/**
 * Resolve a path, and an optional version flag, to the document they name.
 *
 *   Projects/plan        the document, whichever versions it has
 *   Projects/plan.md     the document, and its markdown version
 *   Projects/plan.html   the document, and its html version
 *   Projects/chart.png   refused: not a document, and Doklin syncs nothing else
 *   Projects/v1.2        the document: a dot in a name is no extension
 *
 * A name that ends the way a file of another kind does (`hasExtension`) is
 * refused — unless a document or a folder has that name (`node.js` for
 * `node.js.md`, or a folder called `acme.com`), or a version flag says it
 * is one.
 */
export async function locate(index: Index, path: string, flag: Version | null): Promise<Named | Refusal> {
  const problem = pathProblem(path);
  if (problem) return new Refusal(400, problem);
  const named = nameOf(path);
  const asked = askedVersion(path, flag);
  if (asked instanceof Refusal) return asked;
  const doc = await index.doc(named.stem);

  if (named.version === null && !asked && hasExtension(path) && !docExists(doc) && !(await index.isFolder(path))) {
    return new Refusal(
      400,
      `${UNSYNCED_SENTENCE} — "${basename(path)}" is neither. Name a document: plan or plan.md. For a document really called "${basename(path)}", say --md. Files of other kinds are in the Drive: doklin help drive.`,
    );
  }

  if (named.version === "md") {
    // The markdown file named in full is the one meant, when it is there.
    const exact = doc.mds.find((e) => e.file.path.toLowerCase() === path.toLowerCase());
    if (exact) doc.md = exact;
  } else if (doc.mds.length > 1) {
    const names = doc.mds.map((e) => basename(e.file.path)).join(", ");
    return new Refusal(409, `more than one markdown file is called "${basename(doc.stem)}" (${names}) — name the one you mean in full`, {
      candidates: doc.mds.map((e) => e.file.path),
    });
  }
  return {
    doc,
    asked,
    mdPath: doc.md?.file.path ?? (named.version === "md" ? path : `${doc.stem}.md`),
    htmlPath: doc.html?.file.path ?? `${doc.stem}.html`,
  };
}

/* ---------- What a listing says ---------- */

export type VersionInfo = {
  /** The file's own name, extension included. */
  file: string;
  rev: number;
  size: number;
  /** When its content last changed, epoch ms. */
  changed: number | null;
  /** Who changed it: a member or agent id, as the file list carries it. */
  by: string | null;
  /** When the file was made and by whom; null for one from before the
   *  domain kept it. */
  made: number | null;
  madeBy: string | null;
};

/** A note's custom view, as a listing or `info` says it: its file, and
 *  whether it fits the note where that is known (`fitOf`, src/viewFit.ts) —
 *  `info` with what does not, a listing from the search index (search.ts). */
export type ViewInfo = VersionInfo & { fits?: boolean; problems?: string[] };

export type DocRow = {
  path: string;
  md?: VersionInfo;
  html?: VersionInfo;
  /** The html version is older than the markdown it was made from. */
  htmlBehind?: true;
  /** The note's custom view: only a note with markdown has one. */
  view?: ViewInfo;
} & DocFacts;

export type Listing = { dir: string; folders: string[]; documents: DocRow[] };

const versionInfo = (e: Entry): VersionInfo => ({
  file: basename(e.file.path),
  rev: e.file.rev,
  size: e.file.size,
  changed: e.file.mtime ?? null,
  by: e.file.by ?? null,
  made: e.file.made ?? null,
  madeBy: e.file.madeBy ?? null,
});

/** A document's automatic tags, from its versions (src/tags.ts). */
export const factsOfDoc = (doc: Pick<Doc, "md" | "html">): DocFacts =>
  factsOf([doc.md, doc.html].flatMap((e) => (e ? [e.file] : [])));

/** Whether the html version is behind the markdown: made before the markdown
 *  last changed. Nothing is stored for it — the two dates say it. */
export function htmlBehind(doc: Doc): boolean {
  const md = doc.md?.file.mtime;
  const html = doc.html?.file.mtime;
  return md !== undefined && html !== undefined && md - html > HTML_BEHIND_SLACK_MS;
}

/**
 * Every address a document is public at: its pages, and the domain root when
 * one of them is the home page. Its two versions share one address.
 */
export function addressesOf(pages: Readonly<Record<string, PublicEntry>>, origin: string, doc: Doc): string[] {
  const fids = [doc.md?.fid, doc.html?.fid].filter((f): f is string => f !== undefined);
  const out: string[] = [];
  for (const slug of Object.keys(pages).sort()) {
    const entry = pages[slug];
    if (!fids.includes(entry.file)) continue;
    if (entry.root) out.push(`${origin}/`);
    out.push(`${origin}/${slug}`);
  }
  return out;
}

export function docRow(doc: Doc): DocRow {
  return {
    path: doc.stem,
    ...(doc.md ? { md: versionInfo(doc.md) } : {}),
    ...(doc.html ? { html: versionInfo(doc.html) } : {}),
    ...(htmlBehind(doc) ? { htmlBehind: true as const } : {}),
    ...(doc.md && doc.view ? { view: versionInfo(doc.view) } : {}),
    ...factsOfDoc(doc),
  };
}

// One collator for every comparison: `localeCompare` given options builds
// a collator for each pair, which made sorting a few hundred names cost
// more than the rest of a request (thirty times what this does).
const NAMES = new Intl.Collator(undefined, { sensitivity: "base" });

/** Names in the order a person reads them: case and accents only break ties. */
export const byName = (a: string, b: string): number => NAMES.compare(a, b);


/**
 * What a folder holds: its folders and the documents directly in it. Built
 * from the file list alone, so it costs no blob read — and so a folder with
 * nothing in it does not exist here, because it does not exist there.
 */
export async function listFolder(index: Index, dir: string): Promise<Listing> {
  const { files, folders } = await index.children(dir);
  // A folder is known by its first file — and a board's file makes no
  // folder by itself, so one known by it is asked again without.
  const known: Entry[] = [];
  for (const folder of folders) {
    let first: Entry | null = folder;
    const boards = new Set<string>();
    while (first && isBoardsFile(first.file.path)) {
      boards.add(first.fid);
      first = await index.first(childFolder(folder.file.path, dir), boards);
    }
    if (first) known.push(first);
  }
  return listed(index, dir, false, [...known, ...files]);
}

/**
 * Everything beneath a folder, a page at a time: the folders and the
 * documents of `limit` files from the `offset`th on (`Index.page`). `files`
 * is how many it read, which is where the next page begins.
 */
export async function listPage(index: Index, dir: string, offset: number, limit: number): Promise<{ listing: Listing; files: number }> {
  const entries = await index.page(dir, offset, limit);
  return { listing: await listed(index, dir, true, entries), files: entries.length };
}

/** A listing of `entries`, files beneath `dir`: deep, every folder and
 *  document they are; else only what sits directly in it. */
async function listed(index: Index, dir: string, deep: boolean, entries: readonly Entry[]): Promise<Listing> {
  const prefix = dir ? `${dir.toLowerCase()}/` : "";
  const folders = new Map<string, string>();
  // Each document's files as the one pass over the folder meets them, by
  // its stem lower-cased: asking the index for each one's versions cost
  // six lookups a row, most of what a listing cost.
  const docs = new Map<string, { stem: string; mds: Map<string, Entry>; html: Entry | null } | null>();
  const others = new Map<string, string>();
  // Each note's view, by its stem lower-cased: a part, never a row.
  const views = new Map<string, Entry>();

  for (const entry of entries) {
    const { file } = entry;
    const path = file.path;
    // A board's file is the apps' alone: not a row, and no folder by itself.
    if (isBoardsFile(path)) continue;
    // Each folder between here and the file: all of them when deep, the
    // first otherwise. A folder is kept with every one above it, so the
    // walk up from the file's own stops at the first one kept.
    const first = path.indexOf("/", prefix.length);
    if (first >= 0) {
      const missing: string[] = [];
      for (let end = deep ? path.lastIndexOf("/") : first; end >= first; end = path.lastIndexOf("/", end - 1)) {
        const folder = path.slice(0, end);
        if (folders.has(folder.toLowerCase())) break;
        missing.push(folder);
      }
      for (let i = missing.length - 1; i >= 0; i -= 1) folders.set(missing[i].toLowerCase(), missing[i]);
      if (!deep) continue;
    }
    if (isDocumentPart(path)) {
      if (partSuffixOf(path) === VIEW_SUFFIX) views.set(path.slice(0, -VIEW_SUFFIX.length).toLowerCase(), entry);
      continue;
    }

    const { stem, version } = nameOf(file.path);
    const key = stem.toLowerCase();
    let doc = docs.get(key);
    if (doc === null) continue;
    // Anything else is the row a lookup of its whole name makes.
    if (version === null) {
      if (doc === undefined) {
        docs.set(key, null);
        others.set(key, stem);
      }
      continue;
    }
    if (doc === undefined) docs.set(key, (doc = { stem, mds: new Map(), html: null }));
    if (version === "html") doc.html = entry;
    else doc.mds.set(file.path.slice(stem.length + 1).toLowerCase(), entry);
  }

  const documents: DocRow[] = [];
  for (const [key, found] of docs) {
    if (found === null) {
      documents.push(docRow(await index.doc(others.get(key)!)));
      continue;
    }
    const mds = MD_EXTENSIONS.flatMap((ext) => found.mds.get(ext) ?? []);
    if (mds.length > 1) {
      // Two markdown files with one stem are two documents that have to be
      // named in full; the html beside them belongs to neither by name.
      for (const md of mds) documents.push(docRow({ stem: md.file.path, md, mds: [md], html: null, meta: null, view: null }));
      if (found.html) documents.push(docRow({ stem: found.html.file.path, md: null, mds: [], html: found.html, meta: null, view: null }));
      continue;
    }
    const known = mds[0] ?? found.html;
    documents.push(
      docRow({ stem: known ? nameOf(known.file.path).stem : found.stem, md: mds[0] ?? null, mds, html: found.html, meta: null, view: views.get(key) ?? null }),
    );
  }
  return {
    dir,
    folders: [...folders.values()].sort(byName),
    documents: documents.sort((a, b) => byName(a.path, b.path)),
  };
}

/** The folder a document sits in — re-exported so callers need one import. */
export { basename, dirOf };
