// A section's file list, kept in D1: a row per file, and a row per section
// (schema.ts, step 19). A request reads the rows it asks about and writes
// the rows its change touches, in one batch — which D1 runs as one
// transaction — and nothing in it costs what the section holds.
//
//   sections   the section's number (`seq`), the counts the caps are kept
//              by, how far gone rows have aged out (`horizon`), and what is
//              the section's whole: its name, Library's tags, and the
//              numbers its pages, mounts and tags last changed at
//   files      a row per file: live, or `gone` for thirty days so every
//              device sees the delete; each stamped with the number of the
//              change that last wrote it, so "what changed since N" is the
//              rows with a larger one
//   pages      every public address on the domain, one section's each
//   mounts     where each share sits in the section it is in
//
// What a change writes over a note is kept in the same batch, when it is a
// version of it (noteVersions.ts).
//
// A change says, for each row it writes, the row it was made over: its
// revision and whether it was gone, or that there was none. The batch
// checks each before it writes anything, and a row that moved on fails it
// whole (`guard_fail`, schema.ts): the writer reads again and makes its
// change again, as two writes racing for one row must.
// Every rule of a file list is kept here by row: a path is one
// file's by the unique index, a file never sits where a folder is or inside
// another, and the counts stay under the caps.
//
// Nothing here knows who asked or under which names: commit.ts makes a
// change of the document API's, and api.ts takes a device's.

import { BLOB_HASH_RE, MAX_MANIFEST_FILES, MAX_TOMBSTONES, isDocument } from "./layout";
import type { ManifestFile, Mount, PublicEntry, Tombstone } from "./manifest";
import { keepStatements } from "./versionKeeping";
import { webhookStatements, type Teller } from "./webhookFiles";
import type { WireRow } from "./wire";
import type { TagDef } from "../../src/tags";

/** A gone row older than this ages out with whoever writes next — the
 *  tombstone a device honours lives as long (engine/src/cloud/unit.rs,
 *  `apply_remote`, reads a file it synced that no row names as deleted). */
export const GONE_TTL_MS = 30 * 24 * 60 * 60 * 1000;

/** How many rows one page of a list holds: what a request turns into JSON
 *  well inside its CPU (the spike: 5,000 rows took 7 to 16 ms). */
export const PAGE_ROWS = 1000;

/** A section as its row says. */
export type Head = {
  space: string;
  seq: number;
  horizon: number;
  /** Rows not gone, and rows gone. */
  files: number;
  gone: number;
  name: string | null;
  /** Library's tags; undefined when it has never had a list. */
  tags: TagDef[] | undefined;
  pagesSeq: number;
  mountsSeq: number;
  tagsSeq: number;
};

/** A file's row: live, or gone with when and where it went. */
export type Row = {
  fid: string;
  path: string;
  rev: number;
  hash: string;
  size: number;
  mtime: number | null;
  by: string;
  seq: number;
  gone: boolean;
  goneAt: number | null;
  to: string | null;
  /** When the file was made and by whom; null on a row from before the
   *  domain kept it. */
  made: number | null;
  madeBy: string | null;
};

type RawHead = {
  space_id: string;
  seq: number;
  horizon: number;
  files: number;
  gone: number;
  name: string | null;
  tags: string | null;
  pages_seq: number;
  mounts_seq: number;
  tags_seq: number;
};

type RawRow = {
  fid: string;
  path: string;
  rev: number;
  hash: string;
  size: number;
  mtime: number | null;
  by_id: string;
  seq: number;
  gone: number;
  gone_at: number | null;
  to_space: string | null;
  made_at: number | null;
  made_by: string | null;
};

export const ROW_COLUMNS = "fid, path, rev, hash, size, mtime, by_id, seq, gone, gone_at, to_space, made_at, made_by";

const parseTags = (text: string | null): TagDef[] | undefined => {
  if (text === null) return undefined;
  try {
    const v: unknown = JSON.parse(text);
    return Array.isArray(v) ? (v as TagDef[]) : undefined;
  } catch {
    return undefined;
  }
};

const headOf = (r: RawHead): Head => ({
  space: r.space_id,
  seq: Number(r.seq),
  horizon: Number(r.horizon),
  files: Number(r.files),
  gone: Number(r.gone),
  name: r.name,
  tags: parseTags(r.tags),
  pagesSeq: Number(r.pages_seq),
  mountsSeq: Number(r.mounts_seq),
  tagsSeq: Number(r.tags_seq),
});

export const rowOf = (r: RawRow): Row => ({
  fid: r.fid,
  path: r.path,
  rev: Number(r.rev),
  hash: r.hash,
  size: Number(r.size),
  mtime: r.mtime === null ? null : Number(r.mtime),
  by: r.by_id,
  seq: Number(r.seq),
  gone: Number(r.gone) === 1,
  goneAt: r.gone_at === null ? null : Number(r.gone_at),
  to: r.to_space,
  made: r.made_at === null ? null : Number(r.made_at),
  madeBy: r.made_by,
});

/** A live row as the list's entry it is. */
export const fileOf = (r: Row): ManifestFile => ({
  path: r.path,
  rev: r.rev,
  hash: r.hash,
  size: r.size,
  ...(r.mtime === null ? {} : { mtime: r.mtime }),
  by: r.by,
  ...(r.made === null || r.madeBy === null ? {} : { made: r.made, madeBy: r.madeBy }),
});

/** A gone row as the tombstone it was. */
export const tombstoneOf = (r: Row): Tombstone => ({
  path: r.path,
  rev: r.rev,
  ts: r.goneAt ?? 0,
  by: r.by,
  ...(r.to === null ? {} : { to: r.to }),
});

/** What a path is the same as, whatever its case: JavaScript's lower case,
 *  which is what every index of paths has always keyed by — never SQLite's
 *  `lower`, which knows only ASCII. */
export const keyOf = (path: string): string => path.toLowerCase();

/** The bounds of every key beneath the folder `dirKey`: from `dir/` up to
 *  `dir0`, the character after the slash. */
const under = (dirKey: string): [string, string] => [`${dirKey}/`, `${dirKey}0`];
/** Past every path key: the last code point there is (SQLite compares text
 *  by its UTF-8 bytes, and no character's are greater). */
const LAST_KEY = String.fromCodePoint(0x10ffff);

/** The section's row, or null when it has none: a section whose list was
 *  never made. */
export async function readHead(db: D1Database, space: string): Promise<Head | null> {
  return headIn(await headStatement(db, space).all());
}

/** The statement behind `readHead`, for a batch, and what its answer comes to. */
export const headStatement = (db: D1Database, space: string): D1PreparedStatement =>
  db.prepare("SELECT * FROM sections WHERE space_id = ?1").bind(space);
export const headIn = (result: D1Result): Head | null => {
  const r = result.results[0] as RawHead | undefined;
  return r ? headOf(r) : null;
};

/** Every section's row among `spaces`. */
export async function readHeads(db: D1Database, spaces: readonly string[]): Promise<Map<string, Head>> {
  if (spaces.length === 0) return new Map();
  const { results } = await db
    .prepare("SELECT * FROM sections WHERE space_id IN (SELECT value FROM json_each(?1))")
    .bind(JSON.stringify(spaces))
    .all<RawHead>();
  return new Map(results.map((r) => [r.space_id, headOf(r)]));
}

/** The statement that makes a section's row: an empty list, at number 1. */
export const makeSection = (db: D1Database, space: string, name: string): D1PreparedStatement =>
  db.prepare("INSERT OR IGNORE INTO sections (space_id, seq, name) VALUES (?1, 1, ?2)").bind(space, name);

/**
 * One section's file list as one request reads it: every row it asks for is
 * read once and kept, so a question asked twice — which file is at a path,
 * what a folder holds — goes to D1 once. What it read is what the request's
 * change is guarded by (`RowChange.base`), so it is never read again for
 * that. It is never changed: a change is made on top of it (documents.ts,
 * `ChangedIndex`).
 */
export class FileList {
  /** Rows by id, live or gone; null for an id with no row. */
  private readonly byFid = new Map<string, Row | null>();
  /** Live rows by path key; null for a key no live row has. */
  private readonly byKey = new Map<string, string | null>();
  /** Folders whose every live row is held, by key ("" the whole section). */
  private readonly whole = new Set<string>();

  constructor(
    readonly db: D1Database,
    readonly head: Head,
  ) {}

  get space(): string {
    return this.head.space;
  }

  get seq(): number {
    return this.head.seq;
  }

  private keep(raw: readonly RawRow[]): Row[] {
    return raw.map((r) => {
      const row = rowOf(r);
      const had = this.byFid.get(row.fid);
      // The first answer a request had stays its answer.
      if (had) return had;
      this.byFid.set(row.fid, row);
      if (!row.gone) this.byKey.set(keyOf(row.path), row.fid);
      return row;
    });
  }

  /** Whether every live row under the folder of `key` is held already. */
  private covered(key: string): boolean {
    if (this.whole.has("")) return true;
    for (let slash = key.lastIndexOf("/"); slash > 0; slash = key.lastIndexOf("/", slash - 1)) {
      if (this.whole.has(key.slice(0, slash))) return true;
    }
    return false;
  }

  /** The rows of `fids`, live or gone: those that have one. */
  async rows(fids: readonly string[]): Promise<Map<string, Row>> {
    const missing = [...new Set(fids)].filter((fid) => !this.byFid.has(fid));
    if (missing.length > 0) {
      const { results } = await this.db
        .prepare(`SELECT ${ROW_COLUMNS} FROM files WHERE space_id = ?1 AND fid IN (SELECT value FROM json_each(?2))`)
        .bind(this.space, JSON.stringify(missing))
        .all<RawRow>();
      this.keep(results);
      for (const fid of missing) if (!this.byFid.has(fid)) this.byFid.set(fid, null);
    }
    const out = new Map<string, Row>();
    for (const fid of fids) {
      const row = this.byFid.get(fid);
      if (row) out.set(fid, row);
    }
    return out;
  }

  /** The row of `fid`, live or gone, or null. */
  async row(fid: string): Promise<Row | null> {
    return (await this.rows([fid])).get(fid) ?? null;
  }

  /** The live rows at `paths`, whatever their case: null where there is none. */
  async at(paths: readonly string[]): Promise<(Row | null)[]> {
    const keys = paths.map(keyOf);
    const missing = [...new Set(keys)].filter((k) => !this.byKey.has(k) && !this.covered(k));
    if (missing.length > 0) {
      // By the path index, named: with several keys and no statistics,
      // SQLite would rather walk the primary key, which reads every row.
      const { results } = await this.db
        .prepare(
          `SELECT ${ROW_COLUMNS} FROM files INDEXED BY files_path
            WHERE space_id = ?1 AND gone = 0 AND path_key IN (SELECT value FROM json_each(?2))`,
        )
        .bind(this.space, JSON.stringify(missing))
        .all<RawRow>();
      this.keep(results);
      for (const k of missing) if (!this.byKey.has(k)) this.byKey.set(k, null);
    }
    return keys.map((k) => {
      const fid = this.byKey.get(k);
      return fid ? this.byFid.get(fid) ?? null : null;
    });
  }

  /** Every live row beneath the folder `dir`, by path; the whole section's for "". */
  async under(dir: string): Promise<Row[]> {
    const key = keyOf(dir);
    if (!this.whole.has(key) && !(key !== "" && this.covered(`${key}/`))) {
      const res =
        key === ""
          ? await this.db
              .prepare(`SELECT ${ROW_COLUMNS} FROM files INDEXED BY files_path WHERE space_id = ?1 AND gone = 0`)
              .bind(this.space)
              .all<RawRow>()
          : await this.db
              .prepare(
                `SELECT ${ROW_COLUMNS} FROM files INDEXED BY files_path
                  WHERE space_id = ?1 AND gone = 0 AND path_key >= ?2 AND path_key < ?3`,
              )
              .bind(this.space, ...under(key))
              .all<RawRow>();
      this.keep(res.results);
      this.whole.add(key);
    }
    const prefix = key === "" ? "" : `${key}/`;
    const out: Row[] = [];
    for (const row of this.byFid.values()) {
      if (row && !row.gone && keyOf(row.path).startsWith(prefix) && this.byKey.get(keyOf(row.path)) === row.fid) out.push(row);
    }
    return out.sort((a, b) => (keyOf(a.path) < keyOf(b.path) ? -1 : 1));
  }

  /** The first live row beneath the folder `dir` by path, leaving out
   *  `except`: whether the folder is there, and how it is spelled. */
  async first(dir: string, except: ReadonlySet<string> = new Set()): Promise<Row | null> {
    const key = keyOf(dir);
    if (this.whole.has(key) || (key !== "" && this.covered(`${key}/`))) {
      return (await this.under(dir)).find((r) => !except.has(r.fid)) ?? null;
    }
    const raw = await this.db
      .prepare(
        `SELECT ${ROW_COLUMNS} FROM files INDEXED BY files_path
          WHERE space_id = ?1 AND gone = 0 AND path_key >= ?2 AND path_key < ?3
            AND fid NOT IN (SELECT value FROM json_each(?4))
          ORDER BY path_key LIMIT 1`,
      )
      .bind(this.space, ...(key === "" ? ["", LAST_KEY] : under(key)), JSON.stringify([...except]))
      .first<RawRow>();
    return raw ? this.keep([raw])[0] : null;
  }

  /** The live rows directly in the folder `dir` ("" the section's top), and
   *  for each folder directly in it the first live row beneath it by path:
   *  what a folder holds, without reading what its folders hold. */
  async children(dir: string): Promise<{ files: Row[]; folders: Row[] }> {
    const key = keyOf(dir);
    const [from, to] = key === "" ? ["", LAST_KEY] : under(key);
    // `?4` is where the rest of a path begins, in characters as SQLite
    // counts them, the same string's as the range.
    const rest = "substr(path_key, length(?4) + 1)";
    const [files, folders] = await this.db.batch<RawRow>([
      this.db
        .prepare(
          `SELECT ${ROW_COLUMNS} FROM files INDEXED BY files_path
            WHERE space_id = ?1 AND gone = 0 AND path_key >= ?2 AND path_key < ?3 AND instr(${rest}, '/') = 0`,
        )
        .bind(this.space, from, to, from),
      this.db
        .prepare(
          `SELECT ${ROW_COLUMNS}, MIN(path_key) FROM files INDEXED BY files_path
            WHERE space_id = ?1 AND gone = 0 AND path_key >= ?2 AND path_key < ?3 AND instr(${rest}, '/') > 0
            GROUP BY substr(${rest}, 1, instr(${rest}, '/') - 1)`,
        )
        .bind(this.space, from, to, from),
    ]);
    return { files: this.keep(files.results), folders: this.keep(folders.results) };
  }

  /**
   * The live rows beneath `dir` ("" the whole section) by path, from the
   * `offset`th on: `limit` of them, and then any more whose names begin as
   * the last one's does up to its first dot — a document's files, and any
   * other document's that share the start of its name, are never split
   * between two pages.
   */
  async page(dir: string, offset: number, limit: number): Promise<Row[]> {
    const key = keyOf(dir);
    const [from, to] = key === "" ? ["", LAST_KEY] : under(key);
    const { results } = await this.db
      .prepare(
        `SELECT ${ROW_COLUMNS} FROM files INDEXED BY files_path
          WHERE space_id = ?1 AND gone = 0 AND path_key >= ?2 AND path_key < ?3
          ORDER BY path_key LIMIT ?4 OFFSET ?5`,
      )
      .bind(this.space, from, to, limit, offset)
      .all<RawRow>();
    const rows = this.keep(results);
    return rows.length < limit ? rows : [...rows, ...(await this.sharing(keyOf(rows[rows.length - 1].path)))];
  }

  /** A part of a walk over every live row by path: `limit` of them after
   *  the path key `after` ("" from the start), and any more the last one's
   *  name begins as `page` takes them. */
  async walk(after: string, limit: number): Promise<Row[]> {
    const { results } = await this.db
      .prepare(
        `SELECT ${ROW_COLUMNS} FROM files INDEXED BY files_path
          WHERE space_id = ?1 AND gone = 0 AND path_key > ?2
          ORDER BY path_key LIMIT ?3`,
      )
      .bind(this.space, after, limit)
      .all<RawRow>();
    const rows = this.keep(results);
    return rows.length < limit ? rows : [...rows, ...(await this.sharing(keyOf(rows[rows.length - 1].path)))];
  }

  /** The live rows after the key `last` whose names begin as its does, up
   *  to its first dot: what a page that ends at `last` takes with it. */
  private async sharing(last: string): Promise<Row[]> {
    const slash = last.lastIndexOf("/");
    const dot = last.indexOf(".", slash + 2);
    const start = dot < 0 ? last : last.slice(0, dot);
    // `/` follows `.`: everything that begins `start.`.
    const { results } = await this.db
      .prepare(
        `SELECT ${ROW_COLUMNS} FROM files INDEXED BY files_path
          WHERE space_id = ?1 AND gone = 0 AND path_key > ?2 AND path_key >= ?3 AND path_key < ?4
          ORDER BY path_key`,
      )
      .bind(this.space, last, `${start}.`, `${start}/`)
      .all<RawRow>();
    return this.keep(results);
  }

  /** The live rows whose path holds `needle`, lower-cased, anywhere: what a
   *  search by name narrows to before it looks at the names themselves. */
  async holding(needle: string): Promise<Row[]> {
    const { results } = await this.db
      .prepare(`SELECT ${ROW_COLUMNS} FROM files INDEXED BY files_path WHERE space_id = ?1 AND gone = 0 AND instr(path_key, ?2) > 0`)
      .bind(this.space, needle)
      .all<RawRow>();
    return this.keep(results);
  }

  /** Every live row whose path key starts with `start`. */
  async prefixed(start: string): Promise<Row[]> {
    const { results } = await this.db
      .prepare(
        `SELECT ${ROW_COLUMNS} FROM files INDEXED BY files_path
          WHERE space_id = ?1 AND gone = 0 AND path_key >= ?2 AND path_key < ?2 || char(1114111)`,
      )
      .bind(this.space, start)
      .all<RawRow>();
    return this.keep(results);
  }

  /** The gone rows `by` left from `since` on, by removing files rather than
   *  moving them to another section. */
  async laid(by: string, since: number): Promise<Row[]> {
    const { results } = await this.db
      .prepare(
        `SELECT ${ROW_COLUMNS} FROM files INDEXED BY files_gone
          WHERE space_id = ?1 AND gone = 1 AND gone_at >= ?2 AND by_id = ?3 AND to_space IS NULL`,
      )
      .bind(this.space, since, by)
      .all<RawRow>();
    return this.keep(results);
  }

  /** The section's pages, by slug. */
  async pages(): Promise<Record<string, PublicEntry>> {
    return readPages(this.db, this.space);
  }

  /** Where the shares in this section sit, by share. */
  async mounts(): Promise<Record<string, Mount>> {
    return mountsIn(await this.db.prepare(MOUNTS_SQL).bind(this.space).all());
  }

  /** How many of its gone rows are past their time at `now`: the next
   *  change ages them out (`changeStatements`), so they count for none. */
  async agedOut(now: number): Promise<number> {
    const n = await this.db
      .prepare("SELECT COUNT(*) AS n FROM files INDEXED BY files_gone WHERE space_id = ?1 AND gone = 1 AND gone_at < ?2")
      .bind(this.space, now - GONE_TTL_MS)
      .first<{ n: number }>("n");
    return Number(n ?? 0);
  }

  /** The slugs of the pages that show any of `fids`. */
  async pagesOf(fids: readonly string[]): Promise<string[]> {
    if (fids.length === 0) return [];
    const { results } = await this.db
      .prepare("SELECT slug FROM pages WHERE space_id = ?1 AND fid IN (SELECT value FROM json_each(?2))")
      .bind(this.space, JSON.stringify(fids))
      .all<{ slug: string }>();
    return results.map((r) => r.slug);
  }
}

type RawPage = { slug: string; space_id: string; fid: string; title: string | null; desc: string | null; root: number; by_id: string; at: number };

const pageOf = (p: RawPage): PublicEntry => ({
  file: p.fid,
  ...(p.title === null ? {} : { title: p.title }),
  ...(p.desc === null ? {} : { desc: p.desc }),
  ...(Number(p.root) === 1 ? { root: true } : {}),
  by: p.by_id,
  at: Number(p.at),
});

/** How much a section's list holds: its files, and their bytes. */
export async function readTotals(db: D1Database, space: string): Promise<{ files: number; bytes: number }> {
  const row = await db
    .prepare("SELECT COUNT(*) AS files, IFNULL(SUM(size), 0) AS bytes FROM files INDEXED BY files_path WHERE space_id = ?1 AND gone = 0")
    .bind(space)
    .first<{ files: number; bytes: number }>();
  return { files: Number(row?.files ?? 0), bytes: Number(row?.bytes ?? 0) };
}

const PAGES_SQL = "SELECT * FROM pages WHERE space_id = ?1";
const MOUNTS_SQL = "SELECT id, dir, rev, by_id, was FROM mounts WHERE space_id = ?1";

/** A section's pages, by slug. */
export async function readPages(db: D1Database, space: string): Promise<Record<string, PublicEntry>> {
  return pagesIn(await db.prepare(PAGES_SQL).bind(space).all());
}

const pagesIn = (result: D1Result): Record<string, PublicEntry> => {
  const out: Record<string, PublicEntry> = {};
  for (const p of result.results as RawPage[]) out[p.slug] = pageOf(p);
  return out;
};

const mountsIn = (result: D1Result): Record<string, Mount> => {
  const out: Record<string, Mount> = {};
  for (const m of result.results as { id: string; dir: string; rev: number; by_id: string; was: string | null }[]) {
    out[m.id] = { dir: m.dir, rev: Number(m.rev), by: m.by_id, ...(m.was === null ? {} : { was: m.was }) };
  }
  return out;
};

/** The page at `slug`, and the section it is in, or null. */
export async function pageAt(db: D1Database, slug: string): Promise<{ space: string; page: PublicEntry } | null> {
  const p = await db.prepare("SELECT * FROM pages WHERE slug = ?1").bind(slug).first<RawPage>();
  return p ? { space: p.space_id, page: pageOf(p) } : null;
}

/** The page at the domain's root, if one is chosen. */
export async function rootPage(db: D1Database): Promise<{ slug: string; space: string; page: PublicEntry } | null> {
  const p = await db.prepare("SELECT * FROM pages WHERE space_id = '' AND root = 1 LIMIT 1").first<RawPage>();
  return p ? { slug: p.slug, space: p.space_id, page: pageOf(p) } : null;
}

/* ---------- Storing a change ---------- */

/** What a change does to one row, and the row it was made over: its
 *  revision and whether it was gone, or null when the writer saw none.
 *  `was` is the file as that row had it, when it was live; `tells` whose
 *  doing the change is told as to the agents called about it, when it is at
 *  all (webhookFiles.ts). */
export type RowChange = {
  fid: string;
  base: { rev: number; gone: boolean } | null;
  was?: { path: string; hash: string };
  tells?: Teller;
  now: { file: ManifestFile } | { gone: Tombstone };
};

/**
 * A change to a section: its rows, and whichever of its whole parts it
 * replaces — its pages, its mounts, Library's tags (`null` for none). Each
 * whole part is guarded by the number its writer read the section at
 * (`seen`): one that changed since fails the change.
 */
export type ChangeSet = {
  rows: readonly RowChange[];
  pages?: Readonly<Record<string, Readonly<PublicEntry>>>;
  mounts?: Readonly<Record<string, Readonly<Mount>>>;
  tags?: readonly TagDef[] | null;
  /** The section's number when the writer read it. */
  seen: number;
  /** The name a shared document's space now goes by, when it changed. */
  documentName?: string;
  /** The folders it moved or renamed as folders, by where each was. */
  folders?: readonly string[];
};

/** The file a live row holds, for a change made over it (`RowChange.was`). */
export const wasOf = (row: Row | undefined): Pick<RowChange, "was"> => (row && !row.gone ? { was: { path: row.path, hash: row.hash } } : {});

/** Whether a change is made over the section's pages as well as its rows:
 *  it removes a file, whose pages go with it, or writes one it had under a
 *  name no page shows, which a page on it would be left showing. Either way
 *  a page added to that file meanwhile is seen. */
export const overPages = (rows: readonly RowChange[]): boolean =>
  rows.some((r) => r.base !== null && !r.base.gone && ("gone" in r.now || !isDocument(r.now.file.path)));

/** Why a batch did not store: a row it was made over moved on (`stale`),
 *  a path or a page another took (`taken`), a file where a folder is
 *  (`clash`), or past a cap (`full`). */
export type Failed = "stale" | "taken" | "clash" | "full";

/** Which guard a batch failed on, from D1's error, or null for any other
 *  error — which is not a guard's, and goes up as it is. */
export function failedOn(e: unknown): Failed | null {
  const text = e instanceof Error ? e.message : String(e);
  if (/CHECK constraint failed:\s*stale/.test(text)) return "stale";
  if (/CHECK constraint failed:\s*clash/.test(text)) return "clash";
  if (/CHECK constraint failed:\s*full/.test(text)) return "full";
  if (/UNIQUE constraint failed:\s*(files|pages)\./.test(text)) return "taken";
  return null;
}

/** A new row's making, one column of it (`made_at` or `made_by`), where
 *  another row says it: the same file's row in another section, else the
 *  gone row at its path here that had its bytes — the latest gone. Null
 *  when neither does. `r` is the row being inserted, `?1` its section. */
const made = (column: "made_at" | "made_by"): string =>
  `COALESCE(
     (SELECT o.${column} FROM files AS o INDEXED BY files_fid
       WHERE o.fid = r.fid AND o.space_id <> ?1 AND o.made_at IS NOT NULL ORDER BY o.made_at LIMIT 1),
     (SELECT o.${column} FROM files AS o INDEXED BY files_gone_path
       WHERE o.space_id = ?1 AND o.gone = 1 AND o.path_key = r.path_key AND o.hash = r.hash AND o.hash <> ''
         AND o.made_at IS NOT NULL ORDER BY o.gone_at DESC LIMIT 1))`;

/** The folders a path is in, by key, nearest last. */
const foldersOf = (key: string): string[] => {
  const out: string[] = [];
  for (let slash = key.indexOf("/"); slash > 0; slash = key.indexOf("/", slash + 1)) out.push(key.slice(0, slash));
  return out;
};

/**
 * The batch that stores `set` over the section `head` was read at: the
 * caller has checked every rule of each row (manifest.ts) and every page
 * against the rows; these statements keep what only the database can, as
 * one transaction.
 *
 *  1. each whole part it replaces — pages, mounts, tags — has not changed
 *     since the number the writer read, else `stale`;
 *  2. rows gone longer than `GONE_TTL_MS` age out, and the horizon moves
 *     past them — but for the change's own, which it reads as they are;
 *  3. the section's number goes up, and its counts move by what the change
 *     did, its rows stamped with the new number;
 *  4. each row is as the writer read it, else `stale` — and what the notes
 *     among them say is kept before it is written over (noteVersions.ts);
 *  5. rows whose path changes let go of their old one first, so two files
 *     trading places never meet in the unique index;
 *  6. the rows, written;
 *  7. on what that leaves: no file at a folder of a path written, none
 *     beneath one, and the counts under the caps;
 *  8. pages, mounts and tags as the change has them; pages of a file gone,
 *     gone with it;
 *  9. what it did to notes, kept for the agents called about them
 *     (webhookFiles.ts).
 *
 * The statement that moves the number answers it, those that write the rows
 * each one's making (`RETURNING`), and the last one whom there is something
 * to call about at once (`storedAnswer`).
 */
export function changeStatements(db: D1Database, head: Head, set: ChangeSet, now: number): D1PreparedStatement[] {
  const space = head.space;
  let files = 0;
  let gone = 0;
  for (const r of set.rows) {
    const live = "file" in r.now;
    if (r.base && !r.base.gone) files -= 1;
    if (r.base?.gone) gone -= 1;
    if (live) files += 1;
    else gone += 1;
  }
  const stamp = "(SELECT seq FROM sections WHERE space_id = ?1)";
  const statements: D1PreparedStatement[] = [];

  // 1. The whole parts, each as it was read — before the number moves them.
  const parts = [
    set.pages !== undefined ? "pages_seq" : null,
    set.mounts !== undefined ? "mounts_seq" : null,
    set.tags !== undefined ? "tags_seq" : null,
  ].filter((p): p is string => p !== null);
  if (set.pages === undefined && overPages(set.rows)) parts.push("pages_seq");
  if (parts.length > 0) {
    statements.push(
      db
        .prepare(`INSERT INTO guard_fail (stale) SELECT 1 FROM sections WHERE space_id = ?1 AND (${parts.map((p) => `${p} > ?2`).join(" OR ")})`)
        .bind(space, set.seen),
    );
  }

  // 2. Gone rows past their time, but for any the change writes: they
  //    age out, and the horizon moves past them.
  const cutoff = now - GONE_TTL_MS;
  const fids = JSON.stringify(set.rows.map((r) => r.fid));
  const aged = "space_id = ?1 AND gone = 1 AND gone_at < ?2 AND fid NOT IN (SELECT value FROM json_each(?3))";
  statements.push(
    db
      .prepare(
        `UPDATE sections SET
           horizon = MAX(horizon, IFNULL((SELECT MAX(seq) FROM files INDEXED BY files_gone WHERE ${aged}), 0)),
           gone = gone - (SELECT COUNT(*) FROM files INDEXED BY files_gone WHERE ${aged})
         WHERE space_id = ?1`,
      )
      .bind(space, cutoff, fids),
    db.prepare(`DELETE FROM files WHERE ${aged}`).bind(space, cutoff, fids),
  );

  // 3. The number, and the counts.
  const sets = ["seq = seq + 1", "files = files + ?2", "gone = gone + ?3"];
  if (set.pages !== undefined) sets.push("pages_seq = seq + 1");
  if (set.mounts !== undefined) sets.push("mounts_seq = seq + 1");
  if (set.tags !== undefined) sets.push("tags_seq = seq + 1, tags = ?4");
  statements.push(
    db
      .prepare(`UPDATE sections SET ${sets.join(", ")} WHERE space_id = ?1 RETURNING seq`)
      .bind(space, files, gone, ...(set.tags !== undefined ? [set.tags === null ? null : JSON.stringify(set.tags)] : [])),
  );

  // 4. Each row as it was read.
  const guards = set.rows.map((r) => [r.fid, r.base?.rev ?? -1, r.base ? (r.base.gone ? 1 : 0) : -1]);
  if (guards.length > 0) {
    statements.push(
      db
        .prepare(
          `INSERT INTO guard_fail (stale)
           SELECT 1 FROM json_each(?2) AS g
            WHERE CASE WHEN json_extract(g.value, '$[1]') < 0
                    THEN EXISTS (SELECT 1 FROM files WHERE space_id = ?1 AND fid = json_extract(g.value, '$[0]'))
                    ELSE NOT EXISTS (SELECT 1 FROM files WHERE space_id = ?1 AND fid = json_extract(g.value, '$[0]')
                                       AND rev = json_extract(g.value, '$[1]') AND gone = json_extract(g.value, '$[2]'))
                  END
            LIMIT 1`,
        )
        .bind(space, JSON.stringify(guards)),
    );
  }
  statements.push(...keepStatements(db, space, set.rows, now));

  // 5. Paths let go of, where a row's path changes.
  const moved = set.rows.filter((r) => r.base !== null).map((r) => r.fid);
  if (moved.length > 0) {
    statements.push(
      db
        .prepare(
          `UPDATE files SET path_key = char(0) || fid
            WHERE space_id = ?1 AND fid IN (SELECT value FROM json_each(?2))`,
        )
        .bind(space, JSON.stringify(moved)),
    );
  }

  // 6. The rows. A row's first write says when the file was made and by
  //    whom, and no later one changes it: by its id, the making it has in
  //    another section, which a move between them takes it from; else, for
  //    a file put back where it was deleted from with the bytes it had, the
  //    making its gone row kept; else this write's.
  const rows = set.rows.map((r) =>
    "file" in r.now
      ? [r.fid, r.now.file.path, keyOf(r.now.file.path), r.now.file.rev, r.now.file.hash, r.now.file.size, r.now.file.mtime ?? null, r.now.file.by, 0, null, null]
      : [r.fid, r.now.gone.path, keyOf(r.now.gone.path), r.now.gone.rev, null, null, null, r.now.gone.by, 1, r.now.gone.ts, r.now.gone.to ?? null],
  );
  for (let i = 0; i < rows.length; i += 500) {
    statements.push(
      db
        .prepare(
          `INSERT INTO files (space_id, fid, path, path_key, rev, hash, size, mtime, by_id, seq, gone, gone_at, to_space, made_at, made_by)
           SELECT ?1, r.fid, r.path, r.path_key, r.rev, r.hash, r.size, r.mtime, r.by_id, ${stamp}, r.gone, r.gone_at, r.to_space,
                  CASE WHEN r.gone = 1 THEN NULL ELSE COALESCE(${made("made_at")}, r.mtime, ?3) END,
                  CASE WHEN r.gone = 1 THEN NULL ELSE COALESCE(${made("made_by")}, r.by_id) END
             FROM (SELECT json_extract(value, '$[0]') AS fid, json_extract(value, '$[1]') AS path, json_extract(value, '$[2]') AS path_key,
                          json_extract(value, '$[3]') AS rev, COALESCE(json_extract(value, '$[4]'), '') AS hash,
                          COALESCE(json_extract(value, '$[5]'), 0) AS size, json_extract(value, '$[6]') AS mtime,
                          json_extract(value, '$[7]') AS by_id, json_extract(value, '$[8]') AS gone,
                          json_extract(value, '$[9]') AS gone_at, json_extract(value, '$[10]') AS to_space
                     FROM json_each(?2)) AS r
            WHERE true
           ON CONFLICT (space_id, fid) DO UPDATE SET
             path = excluded.path, path_key = excluded.path_key, rev = excluded.rev,
             hash = CASE WHEN excluded.gone = 1 THEN files.hash ELSE excluded.hash END,
             size = CASE WHEN excluded.gone = 1 THEN files.size ELSE excluded.size END,
             mtime = CASE WHEN excluded.gone = 1 THEN files.mtime ELSE excluded.mtime END,
             by_id = excluded.by_id, seq = excluded.seq, gone = excluded.gone, gone_at = excluded.gone_at, to_space = excluded.to_space
           RETURNING fid, made_at, made_by`,
        )
        .bind(space, JSON.stringify(rows.slice(i, i + 500)), now),
    );
  }

  // 7. What that leaves: no file at a folder a written path is in, and none
  //    beneath a written path — on a disk a name is a file or a folder.
  const written = set.rows.flatMap((r) => ("file" in r.now ? [keyOf(r.now.file.path)] : []));
  if (written.length > 0) {
    const folders = [...new Set(written.flatMap(foldersOf))];
    if (folders.length > 0) {
      statements.push(
        db
          .prepare(
            `INSERT INTO guard_fail (clash)
             SELECT 1 FROM json_each(?2) AS d
              WHERE EXISTS (SELECT 1 FROM files INDEXED BY files_path WHERE space_id = ?1 AND gone = 0 AND path_key = d.value)
              LIMIT 1`,
          )
          .bind(space, JSON.stringify(folders)),
      );
    }
    statements.push(
      db
        .prepare(
          `INSERT INTO guard_fail (clash)
           SELECT 1 FROM json_each(?2) AS p
            WHERE EXISTS (SELECT 1 FROM files INDEXED BY files_path WHERE space_id = ?1 AND gone = 0
                            AND path_key >= p.value || '/' AND path_key < p.value || '0')
            LIMIT 1`,
        )
        .bind(space, JSON.stringify(written)),
    );
  }
  if (files > 0 || gone > 0) {
    statements.push(
      db
        .prepare("INSERT INTO guard_fail (full) SELECT 1 FROM sections WHERE space_id = ?1 AND (files > ?2 OR gone > ?3)")
        .bind(space, MAX_MANIFEST_FILES, MAX_TOMBSTONES),
    );
  }

  // 8. Pages, mounts, tags.
  if (set.pages !== undefined) {
    const pages = Object.entries(set.pages).map(([slug, p]) => [slug, p.file, p.title ?? null, p.desc ?? null, p.root ? 1 : 0, p.by, p.at]);
    statements.push(
      db
        .prepare("DELETE FROM pages WHERE space_id = ?1 AND slug NOT IN (SELECT json_extract(value, '$[0]') FROM json_each(?2))")
        .bind(space, JSON.stringify(pages)),
    );
    if (pages.length > 0) {
      // A slug held by another section fails the batch on the key.
      statements.push(
        db
          .prepare(
            `INSERT INTO pages (slug, space_id, fid, title, desc, root, by_id, at)
             SELECT json_extract(value, '$[0]'), ?1, json_extract(value, '$[1]'), json_extract(value, '$[2]'), json_extract(value, '$[3]'),
                    json_extract(value, '$[4]'), json_extract(value, '$[5]'), json_extract(value, '$[6]')
               FROM json_each(?2) WHERE true
             ON CONFLICT (slug) DO UPDATE SET fid = excluded.fid, title = excluded.title, desc = excluded.desc,
               root = excluded.root, by_id = excluded.by_id, at = excluded.at
             WHERE pages.space_id = excluded.space_id`,
          )
          .bind(space, JSON.stringify(pages)),
      );
      // Every page shows a live file of this section once the change is made.
      statements.push(
        db
          .prepare(
            `INSERT INTO guard_fail (stale)
             SELECT 1 FROM json_each(?2) AS p
              WHERE NOT EXISTS (SELECT 1 FROM pages WHERE slug = json_extract(p.value, '$[0]') AND space_id = ?1)
                 OR NOT EXISTS (SELECT 1 FROM files WHERE space_id = ?1 AND fid = json_extract(p.value, '$[1]') AND gone = 0)
              LIMIT 1`,
          )
          .bind(space, JSON.stringify(pages)),
      );
    }
  }
  const went = set.rows.filter((r) => "gone" in r.now && r.base !== null && !r.base.gone).map((r) => r.fid);
  if (went.length > 0) {
    // Pages that go with their file are a change to the pages, so every
    // device reads them again.
    statements.push(
      db
        .prepare(
          `UPDATE sections SET pages_seq = seq
            WHERE space_id = ?1 AND EXISTS (SELECT 1 FROM pages WHERE space_id = ?1 AND fid IN (SELECT value FROM json_each(?2)))`,
        )
        .bind(space, JSON.stringify(went)),
      db.prepare("DELETE FROM pages WHERE space_id = ?1 AND fid IN (SELECT value FROM json_each(?2))").bind(space, JSON.stringify(went)),
    );
  }
  if (set.mounts !== undefined) {
    const mounts = Object.entries(set.mounts).map(([id, m]) => [id, m.dir, m.rev, m.by, m.was ?? null]);
    statements.push(
      db.prepare("DELETE FROM mounts WHERE space_id = ?1").bind(space),
      ...(mounts.length > 0
        ? [
            db
              .prepare(
                `INSERT INTO mounts (space_id, id, dir, rev, by_id, was)
                 SELECT ?1, json_extract(value, '$[0]'), json_extract(value, '$[1]'), json_extract(value, '$[2]'),
                        json_extract(value, '$[3]'), json_extract(value, '$[4]')
                   FROM json_each(?2)`,
              )
              .bind(space, JSON.stringify(mounts)),
          ]
        : []),
    );
  }
  if (set.documentName !== undefined) {
    statements.push(db.prepare("UPDATE spaces SET name = ?2 WHERE id = ?1 AND name <> ?2").bind(space, set.documentName));
  }

  // 9. The agents called about it.
  statements.push(...webhookStatements(db, space, set.rows, set.folders ?? [], now));

  return statements;
}

/** When a file was made and by whom, as its row keeps it. */
export type Making = { made: number; madeBy: string };

/** What a stored batch of `set` answered: the section's number, and the
 *  making of each file it left live — which a writer that holds the list
 *  with its own change cannot know of a file it added: the domain says
 *  it, from a move or a put-back as well as this write (`made`). A row
 *  kept from before the making was recorded has none. And the agents there is
 *  something to call about at once (`callAfter`, webhooks.ts). */
export function storedAnswer(results: readonly D1Result[], set: ChangeSet): { seq: number; making: Map<string, Making>; calls: string[] } {
  const live = new Set(set.rows.flatMap((r) => ("file" in r.now ? [r.fid] : [])));
  let seq = 0;
  const making = new Map<string, Making>();
  const calls = new Set<string>();
  for (const r of results) {
    for (const row of (r.results ?? []) as { seq?: number; fid?: string; made_at?: number | null; made_by?: string | null; agent_id?: string | null }[]) {
      if (row.seq !== undefined) seq = Number(row.seq);
      else if (row.agent_id) calls.add(row.agent_id);
      else if (row.fid !== undefined && live.has(row.fid) && row.made_at != null && row.made_by != null) {
        making.set(row.fid, { made: Number(row.made_at), madeBy: row.made_by });
      }
    }
  }
  return { seq, making, calls: [...calls] };
}

/* ---------- What a device reads ---------- */

export const wireRow = (r: Row): WireRow =>
  r.gone
    ? { id: r.fid, path: r.path, rev: r.rev, seq: r.seq, by: r.by, gone: r.goneAt ?? 0, ...(r.to === null ? {} : { to: r.to }) }
    : {
        id: r.fid,
        path: r.path,
        rev: r.rev,
        seq: r.seq,
        hash: r.hash,
        size: r.size,
        ...(r.mtime === null ? {} : { mtime: r.mtime }),
        by: r.by,
        ...(r.made === null || r.madeBy === null ? {} : { made: r.made, madeBy: r.madeBy }),
      };

/**
 * A page of the rows changed since `since` — every row there is, gone ones
 * included, for 0 — after the row `after` names (its number and id), in the
 * order they changed. `more` names where the next page starts.
 */
export async function changedSince(
  db: D1Database,
  space: string,
  since: number,
  after: { seq: number; fid: string } | null,
): Promise<ChangedPage> {
  return changedIn(await changedStatement(db, space, since, after).all());
}

/** A page of a list's rows, in the order they changed, and where the next
 *  page starts: null on the last. */
export type ChangedPage = { rows: Row[]; more: { seq: number; fid: string } | null };

const changedStatement = (db: D1Database, space: string, since: number, after: { seq: number; fid: string } | null): D1PreparedStatement => {
  // Past every id of the number `since`: an id is ASCII (ID_RE).
  const from = after ?? { seq: since, fid: "~" };
  return db
    .prepare(
      `SELECT ${ROW_COLUMNS} FROM files INDEXED BY files_seq
        WHERE space_id = ?1 AND (seq, fid) > (?2, ?3)
        ORDER BY seq, fid LIMIT ?4`,
    )
    .bind(space, from.seq, from.fid, PAGE_ROWS + 1);
};

const changedIn = (result: D1Result): ChangedPage => {
  const results = result.results as RawRow[];
  const rows = results.slice(0, PAGE_ROWS).map(rowOf);
  const last = rows.at(-1);
  return { rows, more: results.length > PAGE_ROWS && last ? { seq: last.seq, fid: last.fid } : null };
};

/** A list as a device reads it (syncFiles.ts): the section's row, a page of
 *  the rows changed since a number, and the section's pages and mounts —
 *  each null unless its own number is past that one. */
export type ListRead = {
  head: Head | null;
  page: ChangedPage;
  pages: Record<string, PublicEntry> | null;
  mounts: Record<string, Mount> | null;
};

/**
 * A list read in one trip to the database, behind `lead` when there is one —
 * a gate, whose answer is handed back beside the read for its caller to judge
 * before any of the read is answered (api.ts). `since` is the number the rows
 * are read from, 0 for every row; `after`, where a page starts. A trip is what
 * a device far from the database waits on: each is its time there and back.
 */
export async function readList(
  db: D1Database,
  space: string,
  since: number,
  after: { seq: number; fid: string } | null,
  lead?: D1PreparedStatement,
): Promise<{ led: D1Result | null; read: ListRead }> {
  // A part is read only when it changed since: the batch sends its
  // statement every time, and its rows come back when its number is past.
  // A read of every row reads every part with it, whatever its number.
  const past = since === 0 ? -1 : since;
  const changed = (sql: string, column: string): D1PreparedStatement =>
    db.prepare(`${sql} AND (SELECT ${column} FROM sections WHERE space_id = ?1) > ?2`).bind(space, past);
  const asked = [headStatement(db, space), changedStatement(db, space, since, after), changed(PAGES_SQL, "pages_seq"), changed(MOUNTS_SQL, "mounts_seq")];
  const results = await db.batch(lead ? [lead, ...asked] : asked);
  const [head, page, pages, mounts] = results.slice(-asked.length);
  const at = headIn(head);
  return {
    led: lead ? results[0] : null,
    read: {
      head: at,
      page: changedIn(page),
      pages: at && at.pagesSeq > past ? pagesIn(pages) : null,
      mounts: at && at.mountsSeq > past ? mountsIn(mounts) : null,
    },
  };
}

/** Whether `hash` is a content address a row may hold. */
export const isHash = (hash: string): boolean => BLOB_HASH_RE.test(hash);
