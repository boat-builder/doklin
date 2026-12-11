// A document, as the document API speaks of one.
//
// On disk, and in the manifest, a document is up to three files that share a
// stem: `plan.md`, its optional `plan.html` rendition, and `plan.meta.jsonl`
// holding its comment threads (src/metaFile.ts). The app has always treated
// them as one thing. Here that becomes the only view an agent gets: one name,
// up to two *versions* — markdown and html — and never the sidecar. Doklin
// syncs one file more (`syncs`, layout.ts): a folder's `boards.json`
// (src/boards.ts), which only the apps read. To an agent a board folder is
// notes with tags: no listing names the file, and it has no document's name,
// so `locate` refuses it to every route that reads or writes one.
//
// Everything in this file is a pure reading of the manifest: which files make
// up the document a path names, which version a request means, what a folder
// holds. Nothing here reads a blob or writes anything.

import { Refusal } from "./commit";
import { UNSYNCED_SENTENCE, validPath } from "./layout";
import type { Manifest, ManifestFile } from "./manifest";
import { shownPath, storedPath, type At } from "./mount";
import { MD_EXT_RE, basename, dirOf, isHtmlPath } from "./workspace";
import { isBoardsFile } from "../../src/boards";
import { META_SUFFIX } from "../../src/metaFile";

export type Version = "md" | "html";
export const VERSION_WORD: Record<Version, string> = { md: "markdown", html: "html" };

export type Entry = { fid: string; file: ManifestFile };

/** The extensions the app opens as a note, in the order it prefers them. */
const MD_EXTENSIONS = ["md", "markdown", "mdown", "mkd"] as const;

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

/** Why a path cannot be used, or null. Stricter than the manifest's own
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
};

export const docExists = (doc: Doc): boolean => doc.md !== null || doc.html !== null;
/** The file a document is known by: its markdown, or its html when it has none. */
export const primaryOf = (doc: Doc): Entry | null => doc.md ?? doc.html;

/* ---------- Finding files by path ---------- */

/** A folder, as the files in it make one: a folder with nothing in it does
 *  not exist in a manifest. */
type Folder = {
  /** Its path as the first file under it spells it. */
  spelled: string;
  /** How many files are beneath it, at any depth. */
  count: number;
  /** The files directly in it, by id. */
  files: string[];
  /** The folders directly in it, lower-cased. */
  folders: string[];
};

/**
 * The files of a manifest, findable the way a case-insensitive disk finds
 * them: by path whatever its case, and by the folders they are in. A request
 * asks it again and again — which document a path names, what a folder
 * holds, how a folder is spelled — and none of those questions walks the
 * whole list. It is built once for a version of a manifest (`FileIndex`,
 * kept with it: workspace.ts), a change sees it with what the change did on
 * top (`ChangedIndex`, commit.ts), and a caller that names paths under the
 * folder a section is at sees it under those names (`MountedIndex`).
 */
export abstract class Index {
  /** The file `fid`, or null when there is none. */
  abstract file(fid: string): Entry | null;
  /** The file at `path`, whatever the case it is typed in. */
  abstract at(path: string): Entry | null;
  /** How many files are beneath `dir`, at any depth. "" is no folder. */
  abstract count(dir: string): number;
  /** Every file under a folder, in the order the manifest lists them. */
  abstract under(dir: string): Entry[];
  /** How the files in the folder `dir` spell it, or null when it holds none. */
  abstract spelling(dir: string): string | null;
  /** How many files there are. */
  abstract get size(): number;
  /** Every file. The one question that is about all of them. */
  abstract all(): Entry[];
  /** Where `fid` is in the manifest's order. */
  abstract order(fid: string): number;

  /** Whether anything lives under `dir` — which makes `dir` a folder. */
  isFolder(dir: string): boolean {
    return this.count(dir) > 0;
  }

  /** The document with this stem — which may turn out to have no files. */
  doc(stem: string): Doc {
    const mds = MD_EXTENSIONS.map((ext) => this.at(`${stem}.${ext}`)).filter((e): e is Entry => e !== null);
    const html = this.at(`${stem}.html`);
    const meta = this.at(`${stem}${META_SUFFIX}`);
    const known = mds[0] ?? html;
    return {
      stem: known ? nameOf(known.file.path).stem : stem,
      md: mds[0] ?? null,
      mds,
      html,
      meta,
    };
  }

  /**
   * `path` with its folders spelled the way the workspace already spells
   * them: a new file typed under `projects/` goes into `Projects/` when that
   * is the folder there is. On a Mac's case-insensitive disk it would land
   * there whatever the manifest said, and the engine — which matches paths
   * exactly — would have to rename it to agree. The name itself, and any
   * folder that does not exist yet, stay as typed.
   */
  spelled(path: string): string {
    const segs = path.split("/");
    for (let i = segs.length - 1; i >= 1; i -= 1) {
      const spelled = this.spelling(segs.slice(0, i).join("/"));
      if (spelled !== null) return `${spelled}/${segs.slice(i).join("/")}`;
    }
    return path;
  }

  /**
   * Why nothing can be created at `path`: a file is in the way of one of its
   * folders, or a folder already has its name. Null when the place is free.
   * (A file already AT the path is the caller's question, not this one.)
   */
  placeProblem(path: string): string | null {
    const segs = path.split("/");
    for (let i = 1; i < segs.length; i += 1) {
      const dir = segs.slice(0, i).join("/");
      const inTheWay = this.at(dir);
      if (inTheWay) return `"${inTheWay.file.path}" is a file, so nothing can be put inside it`;
    }
    if (this.isFolder(path)) return `"${path}" is already a folder`;
    return null;
  }
}

/** The index of a set of files, built in one walk over them. */
export class FileIndex extends Index {
  private readonly byLower = new Map<string, string>();
  private readonly folders = new Map<string, Folder>();
  /** Where each file is in the manifest's order, which `under` answers in. */
  private readonly ordinal = new Map<string, number>();

  constructor(private readonly files: Readonly<Record<string, ManifestFile>>) {
    super();
    let n = 0;
    for (const fid of Object.keys(files)) {
      const path = files[fid].path;
      const lower = path.toLowerCase();
      if (!this.byLower.has(lower)) this.byLower.set(lower, fid);
      this.ordinal.set(fid, n);
      n += 1;
      this.place(fid, path, lower);
    }
  }

  /** Put a file in the folder it is directly in and count it in each one
   *  around that, making the ones that do not exist yet. */
  private place(fid: string, path: string, lower: string): void {
    // A lower-cased name is not always as long as the name.
    const aligned = lower.length === path.length;
    let made: string | null = null;
    let direct = true;
    for (let slash = path.lastIndexOf("/"); slash > 0; slash = path.lastIndexOf("/", slash - 1)) {
      const key = aligned ? lower.slice(0, slash) : path.slice(0, slash).toLowerCase();
      let folder = this.folders.get(key);
      const fresh = folder === undefined;
      if (folder === undefined) this.folders.set(key, (folder = { spelled: path.slice(0, slash), count: 0, files: [], folders: [] }));
      folder.count += 1;
      if (direct) folder.files.push(fid);
      if (made !== null) folder.folders.push(made);
      made = fresh ? key : null;
      direct = false;
    }
  }

  file(fid: string): Entry | null {
    return Object.hasOwn(this.files, fid) ? { fid, file: this.files[fid] } : null;
  }

  at(path: string): Entry | null {
    const fid = this.byLower.get(path.toLowerCase());
    return fid ? { fid, file: this.files[fid] } : null;
  }

  count(dir: string): number {
    return this.folders.get(dir.toLowerCase())?.count ?? 0;
  }

  under(dir: string): Entry[] {
    const top = this.folders.get(dir.toLowerCase());
    if (!top) return [];
    const fids: string[] = [];
    const visit = (folder: Folder): void => {
      for (const fid of folder.files) fids.push(fid);
      for (const key of folder.folders) visit(this.folders.get(key)!);
    };
    visit(top);
    return fids.sort((a, b) => this.order(a) - this.order(b)).map((fid) => ({ fid, file: this.files[fid] }));
  }

  spelling(dir: string): string | null {
    return this.folders.get(dir.toLowerCase())?.spelled ?? null;
  }

  get size(): number {
    return this.ordinal.size;
  }

  all(): Entry[] {
    return Object.keys(this.files).map((fid) => ({ fid, file: this.files[fid] }));
  }

  /** Where `fid` is in the manifest's order. */
  order(fid: string): number {
    return this.ordinal.get(fid) ?? Number.MAX_SAFE_INTEGER;
  }
}

/**
 * An index with a change on top of it, as the change goes: the files it
 * wrote and moved where they are now, the ones it removed gone. What it
 * asks costs what the change touched — the files it changed, and the
 * folders it asks about — never the whole list. Once the change is stored
 * it is the index of the manifest it stored, folded into the changes stored
 * before it (`settled`), and the next change goes on top of that.
 */
export class ChangedIndex extends Index {
  /** By id: the file as the change left it, null where it removed it. */
  private readonly changed = new Map<string, ManifestFile | null>();
  /** The changed files by path, lower-cased. */
  private readonly byLower = new Map<string, string>();
  private files: number;

  /** How many changed files are beneath this change, for when to build afresh. */
  readonly depth: number;

  constructor(private readonly base: Index) {
    super();
    this.depth = base instanceof ChangedIndex ? base.depth + base.changed.size : 0;
    this.files = base.size;
  }

  /** The same index as one change over the index beneath every change: the
   *  changes beneath this one and then its own, made again in that order. A
   *  question asked of it goes one layer down, however many changes were
   *  stored before it — not one layer for each. */
  flattened(): ChangedIndex {
    if (!(this.base instanceof ChangedIndex)) return this;
    const below = this.base.flattened();
    const out = new ChangedIndex(below.base);
    for (const [fid, file] of below.changed) out.set(fid, file);
    for (const [fid, file] of this.changed) out.set(fid, file);
    return out;
  }

  /** What the change did to `fid`: its file now, or null for removed. */
  set(fid: string, file: ManifestFile | null): void {
    const before = this.file(fid);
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
    this.files += (file ? 1 : 0) - (before ? 1 : 0);
  }

  /** Every file the change touched, by id: as it left it, or null. */
  get changes(): ReadonlyMap<string, ManifestFile | null> {
    return this.changed;
  }

  file(fid: string): Entry | null {
    if (!this.changed.has(fid)) return this.base.file(fid);
    const file = this.changed.get(fid);
    return file ? { fid, file } : null;
  }

  at(path: string): Entry | null {
    const was = this.base.at(path);
    if (was && !this.changed.has(was.fid)) return was;
    const fid = this.byLower.get(path.toLowerCase());
    return fid ? { fid, file: this.changed.get(fid)! } : null;
  }

  /** The changed files beneath `prefix` now, and how many of them were beneath it before. */
  private around(prefix: string): { now: Entry[]; was: number } {
    const now: Entry[] = [];
    let was = 0;
    for (const [fid, file] of this.changed) {
      if (file && file.path.toLowerCase().startsWith(prefix)) now.push({ fid, file });
      if (this.base.file(fid)?.file.path.toLowerCase().startsWith(prefix)) was += 1;
    }
    return { now, was };
  }

  count(dir: string): number {
    if (dir === "") return 0;
    const { now, was } = this.around(`${dir.toLowerCase()}/`);
    return this.base.count(dir) - was + now.length;
  }

  under(dir: string): Entry[] {
    if (dir === "") return [];
    const kept = this.base.under(dir).filter((e) => !this.changed.has(e.fid));
    const { now } = this.around(`${dir.toLowerCase()}/`);
    return [...kept, ...now].sort((a, b) => this.order(a.fid) - this.order(b.fid));
  }

  spelling(dir: string): string | null {
    const { now, was } = this.around(`${dir.toLowerCase()}/`);
    if (this.base.count(dir) > was) return this.base.spelling(dir);
    return now.length > 0 ? now[0].file.path.slice(0, dir.length) : null;
  }

  get size(): number {
    return this.files;
  }

  all(): Entry[] {
    const kept = this.base.all().filter((e) => !this.changed.has(e.fid));
    const now = [...this.changed].flatMap(([fid, file]) => (file ? [{ fid, file }] : []));
    return [...kept, ...now];
  }

  /** Where `fid` is in the manifest's order: where it was, or after all
   *  that was there when the change made it. */
  order(fid: string): number {
    const was = this.base.order(fid);
    return was !== Number.MAX_SAFE_INTEGER ? was : this.base.size + [...this.changed.keys()].indexOf(fid);
  }
}

/** How many changed files may lie on top of a built index before the next
 *  one is built afresh: a question about a folder goes over each of them. */
const MAX_CHANGED = 256;

/** The index of the manifest a change stored: the change and every one
 *  stored before it as one layer over the index last built — a layer for
 *  each would make every question as slow as the changes are many in this
 *  isolate — or, once they are many, built afresh. */
export const settled = (index: ChangedIndex, files: Readonly<Record<string, ManifestFile>>): FileIndex | ChangedIndex =>
  index.depth + index.changes.size > MAX_CHANGED ? new FileIndex(files) : index.flattened();

/** `index` without the files `fids`: where they are not, as a move sees the
 *  place it moves them to. */
export function without(index: Index, fids: Iterable<string>): Index {
  const out = new ChangedIndex(index);
  for (const fid of fids) out.set(fid, null);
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

  file(fid: string): Entry | null {
    return this.show(this.inner.file(fid));
  }

  at(path: string): Entry | null {
    const stored = storedPath(this.place, path, false);
    return stored === null ? null : this.show(this.inner.at(stored));
  }

  count(dir: string): number {
    const stored = storedPath(this.place, dir, true);
    return stored === null ? 0 : stored === "" ? this.inner.size : this.inner.count(stored);
  }

  under(dir: string): Entry[] {
    const stored = storedPath(this.place, dir, true);
    if (stored === null) return [];
    return (stored === "" ? this.inner.all() : this.inner.under(stored)).map((e) => this.show(e)!);
  }

  spelling(dir: string): string | null {
    const stored = storedPath(this.place, dir, true);
    if (stored === null) return null;
    if (stored === "") return this.inner.size > 0 ? this.place.mount : null;
    const spelled = this.inner.spelling(stored);
    return spelled === null ? null : shownPath(this.place, spelled);
  }

  get size(): number {
    return this.inner.size;
  }

  all(): Entry[] {
    return this.inner.all().map((e) => this.show(e)!);
  }

  order(fid: string): number {
    return this.inner.order(fid);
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
export function locate(index: Index, path: string, flag: Version | null): Named | Refusal {
  const problem = pathProblem(path);
  if (problem) return new Refusal(400, problem);
  const named = nameOf(path);
  const asked = askedVersion(path, flag);
  if (asked instanceof Refusal) return asked;
  const doc = index.doc(named.stem);

  if (named.version === null && !asked && hasExtension(path) && !docExists(doc) && !index.isFolder(path)) {
    return new Refusal(
      400,
      `${UNSYNCED_SENTENCE} — "${basename(path)}" is neither. Name a document: plan, plan.md or plan.html. For a document really called "${basename(path)}", say which version: --md or --html.`,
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
  /** Who changed it: a member or agent id, as the manifest carries it. */
  by: string | null;
};

export type DocRow = {
  path: string;
  md?: VersionInfo;
  html?: VersionInfo;
  /** The html version is older than the markdown it was made from. */
  htmlBehind?: true;
};

export type Listing = { dir: string; folders: string[]; documents: DocRow[] };

const versionInfo = (e: Entry): VersionInfo => ({
  file: basename(e.file.path),
  rev: e.file.rev,
  size: e.file.size,
  changed: e.file.mtime ?? null,
  by: e.file.by ?? null,
});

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
export function addressesOf(m: Manifest, origin: string, doc: Doc): string[] {
  const fids = [doc.md?.fid, doc.html?.fid].filter((f): f is string => f !== undefined);
  const out: string[] = [];
  for (const slug of Object.keys(m.public ?? {}).sort()) {
    const entry = m.public![slug];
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
  };
}

// One collator for every comparison: `localeCompare` given options builds
// a collator for each pair, which made sorting a few hundred names cost
// more than the rest of a request (thirty times what this does).
const NAMES = new Intl.Collator(undefined, { sensitivity: "base" });

/** Names in the order a person reads them: case and accents only break ties. */
export const byName = (a: string, b: string): number => NAMES.compare(a, b);


/**
 * What a folder holds: its folders and its documents. Not deep, only what
 * sits directly in it; deep, everything beneath it. Built from the manifest
 * alone, so it costs no blob read — and so a folder with nothing in it does
 * not exist here, because it does not exist there.
 */
export function listTree(index: Index, dir: string, deep: boolean): Listing {
  const prefix = dir ? `${dir.toLowerCase()}/` : "";
  const folders = new Map<string, string>();
  // Each document's files as the one pass over the folder meets them, by
  // its stem lower-cased: asking the index for each one's versions cost
  // six lookups a row, most of what a listing cost.
  const docs = new Map<string, { stem: string; mds: Map<string, Entry>; html: Entry | null } | null>();
  const others = new Map<string, string>();

  for (const entry of dir ? index.under(dir) : index.all()) {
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
    if (path.slice(-META_SUFFIX.length).toLowerCase() === META_SUFFIX) continue;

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
      documents.push(docRow(index.doc(others.get(key)!)));
      continue;
    }
    const mds = MD_EXTENSIONS.flatMap((ext) => found.mds.get(ext) ?? []);
    if (mds.length > 1) {
      // Two markdown files with one stem are two documents that have to be
      // named in full; the html beside them belongs to neither by name.
      for (const md of mds) documents.push(docRow({ stem: md.file.path, md, mds: [md], html: null, meta: null }));
      if (found.html) documents.push(docRow({ stem: found.html.file.path, md: null, mds: [], html: found.html, meta: null }));
      continue;
    }
    const known = mds[0] ?? found.html;
    documents.push(docRow({ stem: known ? nameOf(known.file.path).stem : found.stem, md: mds[0] ?? null, mds, html: found.html, meta: null }));
  }
  return {
    dir,
    folders: [...folders.values()].sort(byName),
    documents: documents.sort((a, b) => byName(a.path, b.path)),
  };
}

/** The folder a document sits in — re-exported so callers need one import. */
export { basename, dirOf };
