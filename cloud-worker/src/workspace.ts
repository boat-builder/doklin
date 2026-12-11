// The worker's view of a synced tree — the shared workspace's, or one
// space's, whichever the `Env` is scoped to (spaces.ts): its file list,
// read from D1 a row at a time as a request asks (files.ts), the files it
// lists by path and by id, their blobs and a note's meta sidecar. Every
// public page is rendered from what comes through here, which is why
// nothing public is ever stored: a page can never be staler than the sync,
// and never fresher. Nothing here writes.

import { readWorkspace } from "./bucket";
import type { Env } from "./env";
import { readHead, FileList, type Head } from "./files";
import { listsMoved, Moving } from "./filesMove";
import { blobKey } from "./layout";
import { StoredIndex, mountedIndex, type Index } from "./documents";
import type { ManifestFile, Mount, PublicEntry } from "./manifest";
import type { At } from "./mount";
import { ensureSchema } from "./schema";
import { spaceOf } from "./spaces";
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

/** The database a request reads its sections from, brought up to this
 *  worker's schema: it is where every file list is, so one that cannot
 *  answer is the whole domain down (`DbDown`), and one whose lists are still
 *  moving in is the domain finishing its update (`Moving`, filesMove.ts). */
export async function dbOf(env: Env): Promise<D1Database> {
  const db = env.DB;
  if (!db || (await ensureSchema(env)) === null) throw new DbDown();
  if (!(await listsMoved(env, db))) throw new Moving();
  return db;
}

/** What a request that needs the file list meets when D1 cannot answer:
 *  the worker's handler answers it with a 503 and a sentence (index.ts). */
export class DbDown extends Error {
  constructor() {
    super("this domain's database is not answering — try again in a moment");
  }
}

// The binding is written once, at bind, and read on most requests: each
// isolate reads it once.
let record: { value: WorkspaceRecord | null } | null = null;

/** Forget the binding this isolate read: a wipe has just removed it. */
export function forgetRecord(): void {
  record = null;
}

/** The section `env` is scoped to, as this request reads it, or null when
 *  it has no list: a domain that holds no workspace, a space never made. */
export async function fileListOf(env: Env): Promise<FileList | null> {
  const db = await dbOf(env);
  const head = await readHead(db, spaceOf(env));
  return head ? new FileList(db, head) : null;
}

/**
 * The synced tree `env` is scoped to, or null when there is none — a domain
 * that holds no workspace, a space with no list. `site` is what a space's
 * pages are titled with: the workspace's name, never the space's own.
 */
export async function openWorkspace(env: Env, site?: string): Promise<Workspace | null> {
  const section = await fileListOf(env);
  if (!section) return null;
  if (spaceOf(env) === "" && record === null) record = { value: await readWorkspace(env) };
  return new Workspace(env, section, spaceOf(env) === "" ? (record?.value ?? null) : null, site);
}

export class Workspace {
  /** The number of the section's last change, as this request read it. */
  readonly seq: number;
  /** The space this is; "" the shared workspace. */
  readonly space: string;
  /** Its files by path and by folder, as the section stores them. */
  readonly index: StoredIndex;
  private pagesRead?: Promise<Record<string, PublicEntry>>;
  private mountsRead?: Promise<Record<string, Mount>>;

  constructor(
    private readonly env: Env,
    readonly section: FileList,
    readonly record: WorkspaceRecord | null,
    private readonly site?: string,
  ) {
    this.seq = section.seq;
    this.space = section.space;
    this.index = new StoredIndex(section);
  }

  get head(): Head {
    return this.section.head;
  }

  /** Its files under the names `at` says paths by (mount.ts). */
  tree(at: At): Index {
    return mountedIndex(this.index, at);
  }

  /** The workspace's name: the one it was opened under, else the list's, else the binding's. */
  get name(): string {
    return this.site?.trim() || this.section.head.name?.trim() || this.record?.name.trim() || "Notes";
  }

  /** Its pages, by slug: read once. */
  pages(): Promise<Record<string, PublicEntry>> {
    return (this.pagesRead ??= this.section.pages());
  }

  /** Where the shares in it sit, by share: read once. */
  mounts(): Promise<Record<string, Mount>> {
    return (this.mountsRead ??= this.section.mounts());
  }

  /** The workspace's tags: Library's list. */
  get tags(): TagDef[] | undefined {
    return this.section.head.tags;
  }

  /** The file at a workspace-relative path, whatever its case. */
  fileAt(path: string): Promise<Located | null> {
    return this.index.at(path);
  }

  file(fid: string): Promise<Located | null> {
    return this.index.file(fid);
  }

  /** The note at a URL-ish path with its markdown extension dropped, trying each extension the app opens. */
  async noteAt(stem: string): Promise<Located | null> {
    return (await this.index.atAll(MD_EXTENSIONS.map((ext) => `${stem}.${ext}`))).find((e) => e !== null) ?? null;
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
    const loc = await this.fileAt(`${stem}${META_SUFFIX}`);
    if (!loc) return null;
    const text = await this.text(loc);
    return text === null ? null : parseEntityMeta(text);
  }
}
