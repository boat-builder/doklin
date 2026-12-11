// The one-time move of each section's file list out of its manifest in the
// bucket and into D1 (files.ts): the update's last step. Once everyone is on
// the new worker, the client that updated it asks
// `POST /api/worker/update/finish` until nothing is left (update.ts); and
// while anything is, `POST /api/worker/update` answers `finish`, so whoever
// presses Update next finishes it. Never off /api/meta: the update's check
// asks the new version that while the old one still serves, and writes
// manifests.
//
// A call moves one section, the spaces first and Library last, so Library's
// row in `sections` is what says every list has moved:
//
//   1. the manifest is kept beside itself (`manifest.v7.json`) and
//      `manifest.json` becomes a marker no older worker or app reads as a
//      list — version 8, which they refuse in a sentence — swapped on its
//      etag;
//   2. its files and gone ones, its pages, mounts, name and tags go into D1
//      in one batch, which checks what it stored against what it was sent —
//      the counts, and every row read back — and fails whole when they
//      differ.
//
// A call cut off anywhere is taken up by the next: a section has moved once
// its row is there, and until then its list is read from wherever step 1
// left it.
//
// Until Library's row is there, a request that needs a file list is answered
// 503 with a sentence (`Moving`, workspace.ts `dbOf`), which every client
// tries again on.
//
// A manifest is read as today's whatever earlier version it was left at.
// What today's rules no longer sync (`syncs`, layout.ts) stays behind, and
// so does a page of a file that does, a folder's page, or one the domain's
// address list gives another section (`addresses`); anything else a manifest
// breaks the rules with stops the move, in a sentence, before anything of
// that section is stored.
//
// The cleanup release removes this file, the kept manifests, `addresses` and
// `spaces.etag`.

import type { Env } from "./env";
import { failedOn, keyOf } from "./files";
import { MANIFEST_KEY, spacePrefix, syncs } from "./layout";
import { validateManifest, type Manifest, type ManifestOf } from "./manifest";
import { MANIFEST_VERSION } from "./version";
import type { SpaceKind } from "./wire";

/** Where a section's manifest was, and where it is kept. */
const manifestKey = (space: string): string => (space === "" ? MANIFEST_KEY : `${spacePrefix(space)}${MANIFEST_KEY}`);
const keptKey = (space: string): string => manifestKey(space).replace(/\.json$/, `.v${MANIFEST_VERSION}.json`);
/** What `manifest.json` holds once its list has moved. */
export const MARKER = JSON.stringify({ version: MANIFEST_VERSION + 1 });
/** Rows one statement of the batch sends, as one JSON text. */
const CHUNK = 1000;

/** What a request that needs a file list meets while the lists are still
 *  moving: the worker's handler answers it with a 503 and this sentence. */
export class Moving extends Error {
  constructor() {
    super(
      "This domain is finishing its worker update, and sync carries on once it has. If this lasts, the workspace's superadmin finishes it from Update the worker.",
    );
  }
}

// Once Library's row is there it stays: this isolate asks no more.
let moved = false;

/** Whether every section's list is in D1: Library's row is there, or the
 *  domain has no manifest of Library's to move — one bound by this worker,
 *  or none. */
export async function listsMoved(env: Env, db: D1Database): Promise<boolean> {
  if (moved) return true;
  if (await db.prepare("SELECT 1 AS there FROM sections WHERE space_id = ''").first()) {
    moved = true;
    return true;
  }
  return (await (env.SPACE?.whole ?? env.DATA).head(MANIFEST_KEY)) === null;
}

/** The sections whose lists have not moved yet, spaces first and Library
 *  last; none once Library's has. */
async function left(env: Env, db: D1Database): Promise<{ id: string; kind: SpaceKind | "library"; name: string | null }[]> {
  if (await listsMoved(env, db)) return [];
  const { results } = await db
    .prepare(
      `SELECT id, kind, name FROM (SELECT id, kind, name FROM spaces UNION ALL SELECT '' AS id, 'library' AS kind, NULL AS name) AS x
        WHERE NOT EXISTS (SELECT 1 FROM sections WHERE space_id = x.id)
        ORDER BY id = '', id`,
    )
    .all<{ id: string; kind: SpaceKind | "library"; name: string | null }>();
  return results;
}

/** How many sections' lists are still to move. */
export async function listsLeft(env: Env, db: D1Database): Promise<number> {
  return (await left(env, db)).length;
}

/** A section's rows as D1 stores them, made from its manifest. */
export type MovedList = {
  name: string | null;
  tags: string | null;
  /** [fid, path, path key, rev, hash, size, mtime, by, gone, gone at, to] */
  files: unknown[][];
  /** [slug, fid, title, desc, root, by, at] */
  pages: unknown[][];
  /** [id, dir, rev, by, was] */
  mounts: unknown[][];
  live: number;
  gone: number;
};

/**
 * The rows of the manifest `text`, a section of kind `of` whose pages are
 * the slugs `addresses` gives it — or, when the manifest breaks a rule
 * other than what syncs, why, in a sentence.
 */
export function movedList(text: string | null, of: ManifestOf, addresses: ReadonlySet<string>, fallbackName: string | null): MovedList | string {
  if (text === null) return { name: fallbackName, tags: null, files: [], pages: [], mounts: [], live: 0, gone: 0 };
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return "its manifest is not JSON";
  }
  const isObject = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === "object" && !Array.isArray(v);
  if (!isObject(parsed)) return "its manifest is not an object";
  for (const part of ["files", "tombstones", "public", "mounts"] as const) {
    if (parsed[part] !== undefined && !isObject(parsed[part])) return `its ${part} is not an object`;
  }
  const m = parsed as Manifest;
  // A list nobody has written since an earlier release is still at that
  // release's version: a section in the Trash, say. Its file's pages carry
  // over, and a folder's page (none since version 7) has no file.
  const older = Number.isInteger(m.version) && m.version < MANIFEST_VERSION;
  // What no longer syncs stays behind, with its pages; a page goes with a
  // section only where the domain's addresses say it is that section's.
  const files = Object.fromEntries(Object.entries(m.files ?? {}).filter(([, f]) => !(f && typeof f.path === "string" && !syncs(f.path))));
  const tombstones = Object.fromEntries(
    Object.entries(m.tombstones ?? {}).filter(([id, t]) => !Object.hasOwn(files, id) && !(t && typeof t.path === "string" && !syncs(t.path))),
  );
  const pages = Object.fromEntries(
    Object.entries(m.public ?? {})
      .filter(([slug, p]) => addresses.has(slug) && p && typeof p.file === "string" && Object.hasOwn(files, p.file))
      .map(([slug, p]) => [slug, { file: p.file, title: p.title, desc: p.desc, root: p.root, by: p.by, at: p.at }]),
  );
  const list: Manifest = { ...m, ...(older ? { version: MANIFEST_VERSION } : {}), files, tombstones, public: pages };
  const problem = validateManifest(list, of);
  if (problem) return problem.error;

  const rows: unknown[][] = [];
  for (const [fid, f] of Object.entries(files)) {
    rows.push([fid, f.path, keyOf(f.path), f.rev, f.hash, f.size, f.mtime ?? null, f.by, 0, null, null]);
  }
  for (const [fid, t] of Object.entries(tombstones)) {
    rows.push([fid, t.path, keyOf(t.path), t.rev, "", 0, null, t.by, 1, t.ts, t.to ?? null]);
  }
  return {
    name: m.name ?? fallbackName,
    tags: m.tags === undefined ? null : JSON.stringify(m.tags),
    files: rows,
    pages: Object.entries(pages).map(([slug, p]) => [slug, p.file, p.title ?? null, p.desc ?? null, p.root ? 1 : 0, p.by, p.at]),
    mounts: Object.entries(m.mounts ?? {}).map(([id, x]) => [id, x.dir, x.rev, x.by, x.was ?? null]),
    live: Object.keys(files).length,
    gone: Object.keys(tombstones).length,
  };
}

/** The statements that store `list` as the section `space`'s, and check
 *  what they stored against it: one batch, all of it or none. */
function moveStatements(db: D1Database, space: string, list: MovedList): D1PreparedStatement[] {
  const chunks: string[] = [];
  for (let i = 0; i < list.files.length; i += CHUNK) chunks.push(JSON.stringify(list.files.slice(i, i + CHUNK)));
  const statements = [
    // The section's row first: a second mover's batch fails on its key.
    db
      .prepare(
        `INSERT INTO sections (space_id, seq, files, gone, name, tags, pages_seq, mounts_seq, tags_seq)
         VALUES (?1, 1, ?2, ?3, ?4, ?5, 1, 1, CASE WHEN ?5 IS NULL THEN 0 ELSE 1 END)`,
      )
      .bind(space, list.live, list.gone, list.name, list.tags),
    ...chunks.map((rows) =>
      db
        .prepare(
          `INSERT INTO files (space_id, fid, path, path_key, rev, hash, size, mtime, by_id, seq, gone, gone_at, to_space)
           SELECT ?1, json_extract(value, '$[0]'), json_extract(value, '$[1]'), json_extract(value, '$[2]'), json_extract(value, '$[3]'),
                  json_extract(value, '$[4]'), json_extract(value, '$[5]'), json_extract(value, '$[6]'), json_extract(value, '$[7]'), 1,
                  json_extract(value, '$[8]'), json_extract(value, '$[9]'), json_extract(value, '$[10]')
             FROM json_each(?2)`,
        )
        .bind(space, rows),
    ),
  ];
  if (list.pages.length > 0) {
    statements.push(
      db
        .prepare(
          `INSERT INTO pages (slug, space_id, fid, title, desc, root, by_id, at)
           SELECT json_extract(value, '$[0]'), ?1, json_extract(value, '$[1]'), json_extract(value, '$[2]'), json_extract(value, '$[3]'),
                  json_extract(value, '$[4]'), json_extract(value, '$[5]'), json_extract(value, '$[6]')
             FROM json_each(?2)`,
        )
        .bind(space, JSON.stringify(list.pages)),
    );
  }
  if (list.mounts.length > 0) {
    statements.push(
      db
        .prepare(
          `INSERT INTO mounts (space_id, id, dir, rev, by_id, was)
           SELECT ?1, json_extract(value, '$[0]'), json_extract(value, '$[1]'), json_extract(value, '$[2]'), json_extract(value, '$[3]'),
                  json_extract(value, '$[4]')
             FROM json_each(?2)`,
        )
        .bind(space, JSON.stringify(list.mounts)),
    );
  }
  // What was stored is what was sent: the counts…
  statements.push(
    db
      .prepare(
        `INSERT INTO guard_fail (stale)
         SELECT 1 WHERE (SELECT COUNT(*) FROM files WHERE space_id = ?1 AND gone = 0) <> ?2
                     OR (SELECT COUNT(*) FROM files WHERE space_id = ?1 AND gone = 1) <> ?3
                     OR (SELECT COUNT(*) FROM pages WHERE space_id = ?1) <> ?4
                     OR (SELECT COUNT(*) FROM mounts WHERE space_id = ?1) <> ?5`,
      )
      .bind(space, list.live, list.gone, list.pages.length, list.mounts.length),
    // …and every row, read back.
    ...chunks.map((rows) =>
      db
        .prepare(
          `INSERT INTO guard_fail (stale)
           SELECT 1 FROM json_each(?2) AS j
             LEFT JOIN files AS f ON f.space_id = ?1 AND f.fid = json_extract(j.value, '$[0]')
            WHERE f.fid IS NULL OR f.path IS NOT json_extract(j.value, '$[1]') OR f.path_key IS NOT json_extract(j.value, '$[2]')
               OR f.rev IS NOT json_extract(j.value, '$[3]') OR f.hash IS NOT json_extract(j.value, '$[4]')
               OR f.size IS NOT json_extract(j.value, '$[5]') OR f.mtime IS NOT json_extract(j.value, '$[6]')
               OR f.by_id IS NOT json_extract(j.value, '$[7]') OR f.gone IS NOT json_extract(j.value, '$[8]')
               OR f.gone_at IS NOT json_extract(j.value, '$[9]') OR f.to_space IS NOT json_extract(j.value, '$[10]')
            LIMIT 1`,
        )
        .bind(space, rows),
    ),
  );
  return statements;
}

/** A section's manifest as the move reads it: from `manifest.json` while it
 *  is one, else from where step 1 kept it — and `manifest.json` swapped for
 *  the marker on the way. Null when the section never had one. */
async function takeManifest(bucket: R2Bucket, space: string): Promise<{ text: string | null } | "raced"> {
  const at = await bucket.get(manifestKey(space));
  if (at === null) {
    const kept = await bucket.get(keptKey(space));
    return { text: kept === null ? null : await kept.text() };
  }
  const text = await at.text();
  if (text === MARKER) {
    const kept = await bucket.get(keptKey(space));
    return { text: kept === null ? null : await kept.text() };
  }
  await bucket.put(keptKey(space), text, { httpMetadata: { contentType: "application/json" } });
  const swapped = await bucket.put(manifestKey(space), MARKER, { httpMetadata: { contentType: "application/json" }, onlyIf: { etagMatches: at.etag } });
  return swapped === null ? "raced" : { text };
}

/** What a call of the update's finish step answers: how many sections are
 *  left to move, or why the one it took didn't. */
export type MoveAnswer = { left: number } | { error: string };

/** Move the next section's list into D1. */
export async function moveNext(env: Env, db: D1Database): Promise<MoveAnswer> {
  const sections = await left(env, db);
  const next = sections[0];
  if (!next) return { left: 0 };
  const said = next.id === "" ? "Library" : (next.name ?? next.id);
  const bucket = env.SPACE?.whole ?? env.DATA;
  const taken = await takeManifest(bucket, next.id);
  // Only an older worker still serving writes a manifest: try again.
  if (taken === "raced") return { left: sections.length };
  const { results } = await db.prepare("SELECT slug FROM addresses WHERE space_id = ?1").bind(next.id).all<{ slug: string }>();
  const list = movedList(taken.text, next.kind, new Set(results.map((r) => r.slug)), next.name);
  if (typeof list === "string") {
    return { error: `${said}'s file list can't move into the domain's database: ${list}. Nothing of it was stored, and sync waits.` };
  }
  try {
    await db.batch(moveStatements(db, next.id, list));
  } catch (e) {
    // Another call moved it first.
    if (/UNIQUE constraint failed:\s*sections\./.test(e instanceof Error ? e.message : String(e))) return { left: sections.length - 1 };
    const failed = failedOn(e);
    if (failed === null) throw e;
    const why = failed === "taken" ? "two of its files share a path, or a page's address is another section's" : "what was stored didn't read back as it was sent";
    return { error: `${said}'s file list can't move into the domain's database: ${why}. Nothing of it was stored, and sync waits.` };
  }
  if (next.id === "") moved = true;
  return { left: sections.length - 1 };
}
