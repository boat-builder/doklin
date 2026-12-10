// The worker's view of a synced tree — the shared workspace's, or one
// space's, whichever the `Env` is scoped to (spaces.ts): the manifest — a
// `head` for its etag each time it is opened, the body only when the etag
// moved past the version the isolate holds (`Snapshot`: parsed once, indexed
// once) — the files it lists by path and by id, their blobs and a note's
// meta sidecar. Every public page is rendered from what comes
// through here, which is why nothing public is ever stored: a page can never
// be staler than the sync, and never fresher. Nothing here writes.

import { readWorkspace } from "./bucket";
import type { Env } from "./env";
import { CHECKED, MANIFEST_KEY, blobKey, isDocument, syncs, validPath } from "./layout";
import { ChangedIndex, FileIndex, mountedIndex, type Index } from "./documents";
import type { Manifest, ManifestFile, Mount, PublicEntry } from "./manifest";
import type { At } from "./mount";
import { spaceOf } from "./spaces";
import { MANIFEST_VERSION } from "./version";
import type { WorkspaceRecord } from "./wire";
import { META_SUFFIX, parseEntityMeta, type EntityMeta } from "../../src/metaFile";
import type { TagDef } from "../../src/tags";

/** What the app opens as a note — the same rule as App.tsx's MD_EXT_RE. */
export const MD_EXT_RE = /\.(md|markdown|mdown|mkd)$/i;
const MD_EXTENSIONS = ["md", "markdown", "mdown", "mkd"] as const;
export const isMarkdownPath = (p: string): boolean => MD_EXT_RE.test(p);
/** A note's stem: its path without the markdown extension. */
export const stemOf = (p: string): string => p.replace(MD_EXT_RE, "");
/** The html rendition beside a note: `<stem>.html` (App.tsx's htmlSiblingOf). */
export const htmlSiblingOf = (p: string): string => `${stemOf(p)}.html`;
export const isHtmlPath = (p: string): boolean => /\.html$/i.test(p);
export const basename = (p: string): string => p.slice(p.lastIndexOf("/") + 1);
export const dirOf = (p: string): string => {
  const i = p.lastIndexOf("/");
  return i > 0 ? p.slice(0, i) : "";
};

/** A page is a document, not a dump: past this a blob is not rendered. */
const MAX_RENDER_BYTES = 4 * 1024 * 1024;

export type Located = { fid: string; file: ManifestFile };

const isObject = (v: unknown): v is Record<string, unknown> =>
  v !== null && typeof v === "object" && !Array.isArray(v);
const num = (v: unknown, fallback = 0): number =>
  typeof v === "number" && Number.isFinite(v) ? v : fallback;
const optText = (v: unknown): string | undefined => (typeof v === "string" ? v : undefined);

/**
 * The manifest as the reader trusts it. Every PUT was shape-checked, but a
 * page must never 500 on someone else's bytes: anything unreadable simply
 * reads as absent. So does a file outside `syncs` (layout.ts), and a page
 * that shows no document of this manifest, should a stored manifest still
 * list one. A folder's `boards.json` syncs
 * and is read here — a move or a copy of its folder carries it (changes.ts)
 * — yet nothing public, and nothing an agent reads, is ever anything but a
 * document: each of those reads documents alone (documents.ts).
 */
function readManifest(v: unknown): Manifest {
  const manifest: Manifest = { version: MANIFEST_VERSION, seq: 0, files: {}, tombstones: {}, public: {} };
  if (!isObject(v)) return manifest;
  manifest.name = optText(v.name);
  manifest.seq = num(v.seq);
  if (isObject(v.files)) {
    for (const [fid, f] of Object.entries(v.files)) {
      if (!isObject(f) || !validPath(f.path) || !syncs(f.path) || typeof f.hash !== "string") continue;
      manifest.files[fid] = {
        path: f.path,
        rev: num(f.rev),
        hash: f.hash,
        size: num(f.size),
        ...(typeof f.mtime === "number" ? { mtime: f.mtime } : {}),
        by: typeof f.by === "string" ? f.by : "",
      };
    }
  }
  if (isObject(v.public)) {
    const map: Record<string, PublicEntry> = {};
    for (const [slug, e] of Object.entries(v.public)) {
      if (!isObject(e)) continue;
      // A page is its document's, and is read only while the document is.
      const file = typeof e.file === "string" && Object.hasOwn(manifest.files, e.file) ? e.file : null;
      if (!file || !isDocument(manifest.files[file].path)) continue;
      map[slug] = {
        file,
        title: optText(e.title),
        desc: optText(e.desc),
        root: e.root === true,
        by: typeof e.by === "string" ? e.by : "",
        at: num(e.at),
      };
    }
    manifest.public = map;
  }
  // Of what was removed, only what left for another section: where a file
  // went is looked for there (`find`, agentDocs.ts), and what moved between
  // two sections is known by it afterwards (linkRewrite.ts).
  if (isObject(v.tombstones)) {
    for (const [fid, t] of Object.entries(v.tombstones)) {
      if (!isObject(t) || !validPath(t.path) || typeof t.to !== "string") continue;
      manifest.tombstones![fid] = { path: t.path, rev: num(t.rev), ts: num(t.ts), by: typeof t.by === "string" ? t.by : "", to: t.to };
    }
  }
  // Checked whole on the way in (manifest.ts): a list that reads at all is
  // the workspace's.
  if (Array.isArray(v.tags) && v.tags.every(isTag)) manifest.tags = v.tags;
  if (isObject(v.mounts)) {
    const mounts: Record<string, Mount> = {};
    for (const [id, m] of Object.entries(v.mounts)) {
      if (!isObject(m) || typeof m.dir !== "string" || (m.dir !== "" && !validPath(m.dir))) continue;
      mounts[id] = {
        dir: m.dir,
        rev: num(m.rev, 1),
        by: typeof m.by === "string" ? m.by : "",
        ...(validPath(m.was) ? { was: m.was } : {}),
      };
    }
    manifest.mounts = mounts;
  }
  return manifest;
}

const isTag = (t: unknown): t is TagDef =>
  isObject(t) &&
  typeof t.name === "string" &&
  Array.isArray(t.values) &&
  t.values.every((x) => typeof x === "string") &&
  (t.desc === undefined || typeof t.desc === "string");

/**
 * One version of a section's manifest, read once. Everything a request asks
 * of it — a read, the change a write makes, the links and the search index
 * after it — and every request after while the isolate holds it, shares this
 * one parse and this one index: a request goes over the file list once, to
 * index it, and not at all when the isolate has already. It is never
 * changed: a change is made on top of it (commit.ts), and the manifest that
 * stores is the next one (`remember`).
 */
export class Snapshot {
  private read?: Manifest;
  private indexed?: FileIndex | ChangedIndex;
  private buried?: { count: number; oldest: number };

  constructor(
    readonly etag: string,
    /** The manifest as its bytes parse: a `Manifest` once it is `checked`. */
    readonly stored: unknown,
    /** Whether it keeps this worker's rules: marked by it (`CHECKED`), or checked whole since. */
    readonly checked: boolean,
    index?: FileIndex | ChangedIndex,
    tombstones?: { count: number; oldest: number },
  ) {
    this.indexed = index;
    this.buried = tombstones;
  }

  /** The manifest as a reader trusts it: itself, once it is checked; else
   *  what of it reads (`readManifest`). */
  get manifest(): Manifest {
    return (this.read ??= this.checked ? (this.stored as Manifest) : readManifest(this.stored));
  }

  /** Its files by path and by folder (documents.ts), in the form it stores them. */
  get index(): FileIndex | ChangedIndex {
    return (this.indexed ??= new FileIndex(this.manifest.files));
  }

  /** How many tombstones it holds, and the oldest one's time: what a change
   *  needs to age them out (commit.ts). Infinity when there are none. */
  get tombstones(): { count: number; oldest: number } {
    if (!this.buried) {
      let count = 0;
      let oldest = Infinity;
      const all = this.manifest.tombstones ?? {};
      for (const fid of Object.keys(all)) {
        count += 1;
        oldest = Math.min(oldest, all[fid].ts ?? 0);
      }
      this.buried = { count, oldest };
    }
    return this.buried;
  }
}

type Held = { snapshot: Snapshot; record?: WorkspaceRecord | null };

// The isolate's copies, by space ("" the shared workspace): each read again
// only when its manifest's etag moved, and not even then when this isolate
// stored that manifest itself (`remember`). Bounded, oldest out first; the
// shared workspace's is asked for on every public request and never goes.
const memos = new Map<string, Held>();
const MAX_MEMOS = 16;

function hold(space: string, held: Held): void {
  memos.delete(space);
  memos.set(space, held);
  if (memos.size > MAX_MEMOS) {
    for (const key of memos.keys()) {
      if (key === "") continue;
      memos.delete(key);
      break;
    }
  }
}

/**
 * The manifest `env` is scoped to as it is now, read once per version of it:
 * one `head` for its etag when this isolate holds a copy, the body only when
 * the etag moved past it. Null when there is none.
 */
export async function snapshotOf(env: Env): Promise<Snapshot | null> {
  return (await held(env))?.snapshot ?? null;
}

async function held(env: Env): Promise<Held | null> {
  const space = spaceOf(env);
  const memo = memos.get(space);
  if (memo) {
    const head = await env.DATA.head(MANIFEST_KEY);
    if (!head) return null;
    if (head.etag === memo.snapshot.etag) return memo;
  }
  const obj = await env.DATA.get(MANIFEST_KEY);
  if (!obj) return null;
  let parsed: unknown = null;
  try {
    parsed = await obj.json();
  } catch {
    parsed = null;
  }
  const fresh: Held = { snapshot: new Snapshot(obj.etag, parsed, obj.customMetadata?.checked === CHECKED) };
  hold(space, fresh);
  return fresh;
}

/** A manifest found to keep this worker's rules after all (commit.ts): the
 *  snapshot it is, from now on. */
export function checkedNow(env: Env, snapshot: Snapshot): Snapshot {
  const now = new Snapshot(snapshot.etag, snapshot.stored, true);
  const memo = memos.get(spaceOf(env));
  if (memo?.snapshot === snapshot) hold(spaceOf(env), { ...memo, snapshot: now });
  return now;
}

/**
 * The manifest this isolate has just stored, as the version it now holds:
 * whatever reads it next — the rest of the request that wrote it, or the
 * next request — has it parsed and indexed already. `index` is the index of
 * what was written (documents.ts, `settled`).
 */
export function remember(
  env: Env,
  etag: string,
  manifest: Manifest,
  index?: FileIndex | ChangedIndex,
  tombstones?: { count: number; oldest: number },
): Snapshot {
  const space = spaceOf(env);
  const snapshot = new Snapshot(etag, manifest, true, index, tombstones);
  hold(space, { snapshot, record: memos.get(space)?.record });
  return snapshot;
}

/**
 * The synced tree `env` is scoped to, or null when there is none — a domain
 * that holds no workspace, a space with no manifest. `site` is what a
 * space's pages are titled with: the workspace's name, never the space's own.
 */
export async function openWorkspace(env: Env, site?: string): Promise<Workspace | null> {
  const space = spaceOf(env);
  const memo = await held(env);
  if (!memo) return null;
  if (memo.record === undefined) memo.record = space ? null : await readWorkspace(env);
  return new Workspace(env, memo.snapshot, memo.record, site);
}

export class Workspace {
  readonly etag: string;
  readonly manifest: Manifest;
  /** The space this is; "" the shared workspace. */
  readonly space: string;

  constructor(
    private readonly env: Env,
    readonly snapshot: Snapshot,
    readonly record: WorkspaceRecord | null,
    private readonly site?: string,
  ) {
    this.etag = snapshot.etag;
    this.manifest = snapshot.manifest;
    this.space = spaceOf(env);
  }

  /** Its files by path and by folder, as the section stores them: indexed
   *  the first time anything asks, once for each version of the manifest. */
  get index(): Index {
    return this.snapshot.index;
  }

  /** Its files under the names `at` says paths by (mount.ts). */
  tree(at: At): Index {
    return mountedIndex(this.index, at);
  }

  /** The workspace's name: the one it was opened under, else the manifest's, else the binding's. */
  get name(): string {
    return this.site?.trim() || this.manifest.name?.trim() || this.record?.name.trim() || "Notes";
  }

  /** The file at a workspace-relative path, whatever its case. */
  fileAt(path: string): Located | null {
    return this.index.at(path);
  }

  file(fid: string): Located | null {
    return this.index.file(fid);
  }

  /** The note at a URL-ish path with its markdown extension dropped, trying each extension the app opens. */
  noteAt(stem: string): Located | null {
    for (const ext of MD_EXTENSIONS) {
      const hit = this.fileAt(`${stem}.${ext}`);
      if (hit) return hit;
    }
    return null;
  }

  /** A blob's text, or null when it is missing or too large to render. */
  async text(loc: Located, maxBytes = MAX_RENDER_BYTES): Promise<string | null> {
    if (loc.file.size > maxBytes) return null;
    const obj = await this.env.DATA.get(blobKey(loc.fid, loc.file.hash));
    if (!obj) return null;
    return obj.text();
  }

  /** A blob, streamed, with the content type it was uploaded with. */
  async bytes(loc: Located): Promise<R2ObjectBody | null> {
    return this.env.DATA.get(blobKey(loc.fid, loc.file.hash));
  }

  /** A note's meta sidecar (`<stem>.meta.jsonl`), or null when it has none. */
  async meta(stem: string): Promise<EntityMeta | null> {
    const loc = this.fileAt(`${stem}${META_SUFFIX}`);
    if (!loc) return null;
    const text = await this.text(loc);
    return text === null ? null : parseEntityMeta(text);
  }
}
