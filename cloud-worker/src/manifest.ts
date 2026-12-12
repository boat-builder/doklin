// A section's file list as the worker sees it: the row types the wire and
// D1 share, and the checks every change goes through (`rowProblem`,
// `changeProblem`). `validateManifest` is the whole check of an R2 manifest,
// asked by the one move of those into D1 (filesMove.ts) and gone with it.
// Semantics (revision ordering, merges, which device's entry wins) are the
// engine's business; corruption, traversal and what may sync at all
// (`syncs`, layout.ts) are the worker's. The check is what stops a broken
// device from publishing garbage: it never has to trust the client, and it
// never has to be clever.
//
// Nothing of the runtime is imported here, so the browser version (src/web/)
// reads a list with these types.

import {
  AGENT_ID_RE,
  BLOB_HASH_RE,
  ID_RE,
  MAX_DESC_LEN,
  MAX_FILE_BYTES,
  MAX_MANIFEST_FILES,
  MAX_NAME_LEN,
  MAX_PUBLIC_ENTRIES,
  MAX_TITLE_LEN,
  MAX_TOMBSTONES,
  MEMBER_ID_RE,
  RESERVED_SLUGS,
  SHARE_ID_RE,
  SLUG_RE,
  SPACE_ID_RE,
  UNSYNCED_SENTENCE,
  isDocument,
  syncs,
  validPath,
} from "./layout";
import { MANIFEST_VERSION } from "./version";
import { isBoardsFile } from "../../src/boards";
import { listProblem, type TagDef } from "../../src/tags";

export type ManifestFile = {
  path: string;
  rev: number;
  hash: string;
  size: number;
  mtime?: number;
  /** Who last changed it: a member id, or an agent's. */
  by: string;
};

/** A removed file. `to` is set when it was not deleted but moved to another
 *  section: the id of the space it went to, `""` for the shared workspace.
 *  A Mac in that section moves its copy there; any other deletes it outright
 *  instead of putting it in the Trash. */
export type Tombstone = { path: string; rev: number; ts: number; by: string; to?: string };

/**
 * The public map, keyed by slug. Each entry is the page of one document, by
 * the id of the file it shows — its markdown, else its html — so a rename
 * carries the page. A page lives as long as its file: whoever removes a file
 * removes its pages in the same write, and a PUT naming a file the manifest
 * does not hold is refused. `root` on at most one entry makes it the page at
 * `/`.
 */
export type PublicEntry = {
  file: string;
  title?: string;
  desc?: string;
  root?: boolean;
  by: string;
  at: number;
};

/**
 * Where a share sits in the section it is in, keyed by the share's id. Who
 * can open the share is never read from here (spaces.ts): this only says
 * where. A share with no entry sits at the section's top.
 */
export type Mount = {
  /** The folder of this section its item is in; "" the section's top. The
   *  item's name is the share's own. */
  dir: string;
  rev: number;
  by: string;
  /** Where the item was in this section before it was shared — a folder's
   *  path, a document's without its extension: its history carries on from
   *  there. */
  was?: string;
};

export type Manifest = {
  version: typeof MANIFEST_VERSION;
  name?: string;
  seq: number;
  files: Record<string, ManifestFile>;
  tombstones?: Record<string, Tombstone>;
  public?: Record<string, PublicEntry>;
  /** The workspace's tags, in order: which of a note's frontmatter lines
   *  are tags, and the values each takes (src/tags.ts). Library's manifest
   *  alone holds any. */
  tags?: TagDef[];
  mounts?: Record<string, Mount>;
};

/** Which section a manifest is: Library's holds no share, and a shared
 *  document's holds that one document and nothing else. */
export type ManifestOf = "library" | "private" | "team" | "folder" | "document";

/** What a check refuses with: 400 for garbage, 426 for a manifest of a schema this worker doesn't read. */
export type ManifestProblem = { status: 400 | 426; error: string };

export function emptyManifest(name: string): Manifest {
  return { version: MANIFEST_VERSION, name, seq: 0, files: {}, tombstones: {}, public: {} };
}

const isObject = (v: unknown): v is Record<string, unknown> =>
  v !== null && typeof v === "object" && !Array.isArray(v);
const isCount = (v: unknown): v is number => Number.isInteger(v) && (v as number) >= 0;
const isTime = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v) && v >= 0;
const optionalText = (v: unknown, max: number): boolean =>
  v === undefined || (typeof v === "string" && v.length <= max);
/** A `by`: the id of a person or an agent. */
const isAuthor = (v: unknown): boolean => typeof v === "string" && (MEMBER_ID_RE.test(v) || AGENT_ID_RE.test(v));

/** What a shared document's manifest is told when it would hold anything else. */
export const ONE_DOCUMENT_SENTENCE = "a shared document's section holds that document and nothing else";

/** A document's files share a name: `plan.md`, `plan.html`, `plan.meta.jsonl`. */
function documentStem(path: string): string {
  const lower = path.toLowerCase();
  if (lower.endsWith(".meta.jsonl")) return lower.slice(0, -".meta.jsonl".length);
  const dot = lower.lastIndexOf(".");
  return dot > 0 ? lower.slice(0, dot) : lower;
}

/** What a manifest naming a file outside `syncs` is told. */
const unsynced = (path: string): string => `${UNSYNCED_SENTENCE} — "${path}" is neither`;

/** What is wrong with one file of a manifest, or null: every rule but the
 *  ones about the list as a whole. */
function fileProblem(id: string, f: unknown): string | null {
  if (!ID_RE.test(id)) return `invalid file id: ${id}`;
  if (!isObject(f)) return `invalid file entry: ${id}`;
  if (!validPath(f.path)) return `invalid path for ${id}`;
  if (!syncs(f.path)) return unsynced(f.path);
  if (!isCount(f.rev) || f.rev < 1) return `invalid rev for ${id}`;
  if (typeof f.hash !== "string" || !BLOB_HASH_RE.test(f.hash)) return `invalid hash for ${id}`;
  if (!isCount(f.size) || f.size > MAX_FILE_BYTES) return `invalid size for ${id}`;
  if (f.mtime !== undefined && !isTime(f.mtime)) return `invalid mtime for ${id}`;
  if (!isAuthor(f.by)) return `invalid by for ${id}`;
  return null;
}

/** A board is a folder's, and nothing in a shared document's section is a folder. */
const oneDocument = (paths: readonly string[]): boolean =>
  !paths.some((p) => p.includes("/") || isBoardsFile(p)) && new Set(paths.map(documentStem)).size <= 1;

function validateFiles(files: unknown, of: ManifestOf): string | null {
  if (!isObject(files)) return "files must be an object";
  const ids = Object.keys(files);
  if (ids.length > MAX_MANIFEST_FILES) return "too many files";
  const seenPaths = new Set<string>();
  for (const id of ids) {
    const f = files[id];
    const problem = fileProblem(id, f);
    if (problem) return problem;
    // Case-insensitive: the workspace lives on a case-insensitive disk.
    const pathKey = (f as ManifestFile).path.toLowerCase();
    if (seenPaths.has(pathKey)) return `duplicate path: ${(f as ManifestFile).path}`;
    seenPaths.add(pathKey);
  }
  if (of === "document" && !oneDocument([...seenPaths])) return ONE_DOCUMENT_SENTENCE;
  return null;
}

function tombstoneProblem(id: string, t: unknown): string | null {
  if (!ID_RE.test(id)) return `invalid tombstone id: ${id}`;
  if (!isObject(t) || !validPath(t.path)) return `invalid tombstone for ${id}`;
  if (!syncs(t.path)) return unsynced(t.path);
  if (!isCount(t.rev)) return `invalid tombstone rev for ${id}`;
  if (!isTime(t.ts)) return `invalid tombstone ts for ${id}`;
  if (!isAuthor(t.by)) return `invalid tombstone by for ${id}`;
  if (t.to !== undefined && t.to !== "" && !(typeof t.to === "string" && SPACE_ID_RE.test(t.to))) {
    return `invalid tombstone to for ${id}`;
  }
  return null;
}

function validateTombstones(tombstones: unknown): string | null {
  if (tombstones === undefined) return null;
  if (!isObject(tombstones)) return "tombstones must be an object";
  const ids = Object.keys(tombstones);
  if (ids.length > MAX_TOMBSTONES) return "too many tombstones";
  for (const id of ids) {
    const problem = tombstoneProblem(id, tombstones[id]);
    if (problem) return problem;
  }
  return null;
}

/**
 * The public map: slug grammar, reserved words, at most one root, and each
 * page a page of a document the manifest holds — never of a sidecar or a
 * board's file, and never of a file that is gone. The page at `/` is the
 * shared workspace's to name: a space's map has none.
 */
function validatePublic(map: unknown, files: Record<string, unknown>, of: ManifestOf): string | null {
  if (map === undefined) return null;
  if (!isObject(map)) return "public must be an object";
  // Read by the browser version too, which is built for an older library.
  return pagesProblem(map, (fid) => (Object.prototype.hasOwnProperty.call(files, fid) ? files[fid] : undefined), of, () => true);
}

/** The public map's rules, each page held to them where `look` says: every
 *  page, or the ones a change touched. The count and the roots are always
 *  the whole map's. */
function pagesProblem(
  map: Readonly<Record<string, unknown>>,
  files: (fid: string) => unknown,
  of: ManifestOf,
  look: (slug: string, e: unknown) => boolean,
): string | null {
  const slugs = Object.keys(map);
  if (slugs.length > MAX_PUBLIC_ENTRIES) return "too many public entries";
  let roots = 0;
  for (const slug of slugs) {
    const e = map[slug];
    if (look(slug, e)) {
      const problem = pageProblem(slug, e, files);
      if (problem) return problem;
    }
    if (isObject(e) && e.root === true) roots += 1;
  }
  if (roots > 0 && of !== "library") return "The home page is chosen from Library.";
  if (roots > 1) return "more than one root page";
  return null;
}

function pageProblem(slug: string, e: unknown, files: (fid: string) => unknown): string | null {
  if (!SLUG_RE.test(slug) || RESERVED_SLUGS.has(slug)) return `invalid slug: ${slug}`;
  if (!isObject(e)) return `invalid public entry: ${slug}`;
  if (typeof e.file !== "string" || !ID_RE.test(e.file)) return `invalid file for ${slug}`;
  const file = files(e.file);
  if (!isObject(file)) return `the page at ${slug} shows a file that is not here`;
  if (typeof file.path !== "string" || !isDocument(file.path)) return `a page shows a document, and "${String(file.path)}" is not one`;
  if (!optionalText(e.title, MAX_TITLE_LEN)) return `invalid title for ${slug}`;
  if (!optionalText(e.desc, MAX_DESC_LEN)) return `invalid desc for ${slug}`;
  if (!isAuthor(e.by)) return `invalid by for ${slug}`;
  if (!isTime(e.at)) return `invalid at for ${slug}`;
  if (e.root !== undefined && typeof e.root !== "boolean") return `invalid root for ${slug}`;
  return null;
}

/**
 * The tag list, held to the rules the app keeps it by (src/tags.ts) —
 * every tag's name and values, the limits, no name twice. It is the
 * workspace's, so only Library's manifest has one.
 */
function validateTags(tags: unknown, of: ManifestOf): string | null {
  if (tags === undefined) return null;
  if (!Array.isArray(tags)) return "tags must be a list";
  if (of !== "library" && tags.length > 0) return "The tags are the workspace's, kept with Library.";
  for (const t of tags) {
    if (!isObject(t) || typeof t.name !== "string") return "invalid tag";
    if (!Array.isArray(t.values) || !t.values.every((v) => typeof v === "string")) return `invalid values for tag ${t.name}`;
    if (t.desc !== undefined && typeof t.desc !== "string") return `invalid desc for tag ${t.name}`;
  }
  const problem = listProblem(tags as TagDef[]);
  return problem ? `invalid tags: ${problem}` : null;
}

/** Where the shares in a section sit. Library holds none, and neither does a
 *  shared document: nothing sits in a document. */
function validateMounts(mounts: unknown, of: ManifestOf): string | null {
  if (mounts === undefined) return null;
  if (!isObject(mounts)) return "mounts must be an object";
  const ids = Object.keys(mounts);
  if (ids.length === 0) return null;
  if (of === "library") return "Nothing in Library is shared separately: it is everyone's.";
  if (of === "document") return ONE_DOCUMENT_SENTENCE;
  if (ids.length > MAX_MANIFEST_FILES) return "too many mounts";
  for (const id of ids) {
    if (!SHARE_ID_RE.test(id)) return `invalid mount id: ${id}`;
    const m = mounts[id];
    if (!isObject(m)) return `invalid mount: ${id}`;
    if (typeof m.dir !== "string" || (m.dir !== "" && !validPath(m.dir))) return `invalid mount dir for ${id}`;
    if (!isCount(m.rev) || m.rev < 1) return `invalid mount rev for ${id}`;
    if (!isAuthor(m.by)) return `invalid mount by for ${id}`;
    if (m.was !== undefined && !validPath(m.was)) return `invalid mount was for ${id}`;
  }
  return null;
}

/** Shape-check a manifest without trusting the client. `of` is which
 *  section's it is. */
export function validateManifest(data: unknown, of: ManifestOf): ManifestProblem | null {
  const bad = (error: string): ManifestProblem => ({ status: 400, error });
  if (!isObject(data)) return bad("manifest must be an object");
  if (!Number.isInteger(data.version)) return bad("manifest version must be an integer");
  // A skew is 426 in both directions — "upgrade required" is what it is, and
  // the sentence says which side. A 400 here would
  // read as corruption, which a version older than this worker's is not.
  if (data.version !== MANIFEST_VERSION) {
    return {
      status: 426,
      error:
        (data.version as number) > MANIFEST_VERSION
          ? `manifest version ${data.version} is newer than this worker understands (${MANIFEST_VERSION}) — update the worker`
          : `manifest version ${data.version} is older than this worker accepts (${MANIFEST_VERSION}) — update the app`,
    };
  }
  if (!isCount(data.seq)) return bad("seq must be a non-negative integer");
  if (!optionalText(data.name, MAX_NAME_LEN)) return bad("invalid name");
  const problem =
    validateFiles(data.files, of) ??
    validateTombstones(data.tombstones) ??
    validatePublic(data.public, data.files as Record<string, unknown>, of) ??
    validateTags(data.tags, of) ??
    validateMounts(data.mounts, of);
  return problem ? bad(problem) : null;
}

/**
 * What a change to a section's list answers for (commit.ts, and a device's,
 * api.ts): the files it writes and the ones it removes, each as it leaves
 * it, and what is around them once it is made — who holds each path it
 * writes, how many rows of each kind there are, and whichever of the
 * pages, the tags and the mounts it replaces.
 */
export type ChangeCheck = {
  /** The files it leaves live, by id. */
  files: ReadonlyMap<string, ManifestFile>;
  /** The files it removes, or moves to another section, by id. */
  tombstones: ReadonlyMap<string, Tombstone>;
  /** The id of the file at `path` once it is made, whatever its case. */
  owner: (path: string) => string | null;
  /** How many files, and how many gone rows, the section holds once it is made. */
  size: number;
  gone: number;
  /** The pages it leaves, whole, and the ones there were; `files` says
   *  which file an id is once it is made. */
  pages?: {
    now: Readonly<Record<string, unknown>>;
    was: Readonly<Record<string, unknown>>;
    files: (fid: string) => ManifestFile | null;
  };
  tags?: { now: unknown };
  mounts?: { now: unknown };
  /** A shared document's section: every path it holds once it is made. */
  paths?: readonly string[];
};

/** What is wrong with one row a change sends — a file, or a gone one — or
 *  null: asked before anything is made of it. */
export const rowProblem = (id: string, now: { file: unknown } | { gone: unknown }): string | null =>
  "file" in now ? fileProblem(id, now.file) : tombstoneProblem(id, now.gone);

/**
 * `validateManifest`, asked of a change to a list that already keeps every
 * rule: the same rules, asked only of what the change touched — its files
 * and the ones it removed, each page it writes, the tags or the mounts when
 * it replaces them — and of the counts. So a change costs what it touches,
 * never the whole list.
 */
export function changeProblem(c: ChangeCheck, of: ManifestOf): ManifestProblem | null {
  const bad = (error: string): ManifestProblem => ({ status: 400, error });
  if (c.size > MAX_MANIFEST_FILES) return bad("too many files");
  for (const [id, f] of c.files) {
    const problem = fileProblem(id, f);
    if (problem) return bad(problem);
    if (c.owner(f.path) !== id) return bad(`duplicate path: ${f.path}`);
  }
  if (c.gone > MAX_TOMBSTONES) return bad("too many tombstones");
  for (const [id, t] of c.tombstones) {
    const problem = tombstoneProblem(id, t);
    if (problem) return bad(problem);
  }
  if (c.pages) {
    const { now, was, files } = c.pages;
    const problem = pagesProblem(now, files, of, (slug, e) => e !== was[slug] || (isObject(e) && c.files.has(String(e.file))));
    if (problem) return bad(problem);
  }
  const problem =
    (c.tags ? validateTags(c.tags.now, of) : null) ??
    (c.mounts ? validateMounts(c.mounts.now, of) : null) ??
    (of === "document" && c.paths && !oneDocument(c.paths.map((p) => p.toLowerCase())) ? ONE_DOCUMENT_SENTENCE : null);
  return problem ? bad(problem) : null;
}
