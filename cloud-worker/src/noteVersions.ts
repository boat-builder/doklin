// What a note said before, and who wrote it.
//
// A row per version kept (`note_versions`, schema.ts), written in the batch
// of the change that wrote something else over it, so a version is kept
// whoever replaced it — a Mac, a browser, an agent — and is signed with
// whoever wrote it. Which are kept, and how they thin out, is
// versionKeeping.ts. A row names copies the bucket had already: the note's,
// its sidecar's and its view's as they were then. The sweep leaves those
// while a row names them (sweep.ts).
//
// A version goes by the revision the file had while it said that: the number
// `if-rev` takes, and every read says. It never changes what it means. The
// numbers are not consecutive: a rename is a revision too, and so is every
// save between two versions.
//
// Nothing says of a change that it puts a version back: one that says what
// an earlier one said, with something else between them, is `from` that one
// in a list, whoever restored it and with what.
//
// A file keeps its id and goes on counting its revisions when it moves to
// another section, and its versions stay in the one they were kept in: a
// note's history is read across the sections the reader can open. So whoever
// a note is shared with reads it from when it was shared, and whoever
// shared it reads all of it — as on a Mac (docs/versioning.md).

import { Refusal, newFileId, type Tx } from "./commit";
import type { Doc, Entry } from "./documents";
import { ROW_COLUMNS, keyOf, rowOf, type Row } from "./files";
import { blobKey, contentTypeOf } from "./layout";
import type { Where } from "./spaces";
import { KEPT, LAST, copyAt } from "./versionKeeping";
import type { NoteHistory, NoteVersion } from "./wire";
import { isMarkdownPath } from "./workspace";
import { metaFileOf, viewFileOf, withRecordsOf } from "../../src/metaFile";

/** The longest name a version can have. */
export const VERSION_NAME_LEN = 120;

/* ---------- Reading ---------- */

type RawVersion = {
  space_id: string;
  rev: number;
  hash: string;
  size: number;
  at: number;
  by_id: string;
  meta: string | null;
  view: string | null;
  name: string | null;
};

const versionOf = (r: RawVersion): NoteVersion => ({
  space: r.space_id,
  rev: Number(r.rev),
  hash: r.hash,
  size: Number(r.size),
  at: Number(r.at),
  by: r.by_id,
  ...(r.meta === null ? {} : { meta: r.meta }),
  ...(r.view === null ? {} : { view: r.view }),
  ...(r.name === null ? {} : { name: r.name }),
});

/**
 * A note's history, newest first: what it says now, then its versions — those
 * kept in `sections`, every one its reader can open, and no others. What it
 * says now is a version like the others, under its revision as it is; one
 * kept with the same text, as when somebody named it, is that one. Null for
 * a file that is no note here.
 */
export async function noteHistory(db: D1Database, sections: readonly string[], space: string, fid: string): Promise<NoteHistory | null> {
  const [live, kept] = await db.batch([
    db.prepare(`SELECT ${ROW_COLUMNS} FROM files WHERE space_id = ?1 AND fid = ?2 AND gone = 0`).bind(space, fid),
    // By when each was replaced, which is the domain's own clock in every
    // section: `at` may be a device's.
    db
      .prepare(
        `SELECT space_id, rev, hash, size, at, by_id, meta, view, name FROM note_versions
          WHERE space_id IN (SELECT value FROM json_each(?1)) AND fid = ?2 ORDER BY kept_at, rev`,
      )
      .bind(JSON.stringify([...new Set([space, ...sections])]), fid),
  ]);
  const raw = live.results[0] as Parameters<typeof rowOf>[0] | undefined;
  if (!raw || !isMarkdownPath(raw.path)) return null;
  const file = rowOf(raw);
  const versions = (kept.results as RawVersion[]).map(versionOf);
  const last = versions.at(-1);
  const same = last?.hash === file.hash ? versions.pop() : undefined;
  versions.push({
    space,
    rev: file.rev,
    hash: file.hash,
    size: file.size,
    at: file.mtime ?? file.made ?? 0,
    by: file.by,
    now: true,
    ...(same?.name === undefined ? {} : { name: same.name }),
  });
  // One that says what an earlier one said, with something else between
  // them, is that one restored.
  const earlier = new Map<string, NoteVersion>();
  for (const [i, v] of versions.entries()) {
    const was = earlier.get(v.hash);
    if (was && versions[i - 1].hash !== v.hash) v.from = { rev: was.rev, at: was.at, by: was.by };
    earlier.set(v.hash, v);
  }
  return { space, file: fid, versions: versions.reverse() };
}

/** The version of a note at the revision `rev`, where a note moved between
 *  sections by an older Doklin has two of one number, the newest. */
export const versionAt = (history: NoteHistory, rev: number, space?: string): NoteVersion | undefined =>
  history.versions.find((v) => v.rev === rev && (space === undefined || v.space === space));

/* ---------- Naming ---------- */

/**
 * Call a version `name`, or nothing with null: whether there was one to
 * name. What the note says now is kept as a version when it is given a name,
 * so the name stays with what it said then.
 */
export async function nameVersion(db: D1Database, space: string, file: Row | null, fid: string, rev: number, name: string | null, now: number): Promise<boolean> {
  const current = file !== null && !file.gone && file.rev === rev && isMarkdownPath(file.path);
  const statements: D1PreparedStatement[] = [];
  if (current && name !== null) {
    statements.push(
      db
        .prepare(
          `INSERT OR IGNORE INTO note_versions (${KEPT})
           SELECT f.space_id, f.fid, f.rev, f.hash, f.size, MIN(IFNULL(f.mtime, ?4), ?4), f.by_id, ${copyAt("?5")}, ${copyAt("?6")}, NULL, ?4
             FROM files AS f ${LAST}
            WHERE f.space_id = ?1 AND f.fid = ?2 AND f.rev = ?3 AND f.gone = 0 AND (k.hash IS NULL OR k.hash <> f.hash)`,
        )
        .bind(space, fid, rev, now, keyOf(metaFileOf(file.path)), keyOf(viewFileOf(file.path))),
    );
  }
  statements.push(
    db
      .prepare(
        `UPDATE note_versions SET name = ?4 WHERE space_id = ?1 AND fid = ?2 AND rev = COALESCE(
           (SELECT rev FROM note_versions WHERE space_id = ?1 AND fid = ?2 AND rev = ?3),
           (SELECT k.rev FROM files AS f ${LAST} WHERE f.space_id = ?1 AND f.fid = ?2 AND f.rev = ?3 AND f.gone = 0 AND k.hash = f.hash))`,
      )
      .bind(space, fid, rev, name),
  );
  const named = (await db.batch(statements)).at(-1)!.meta.changes > 0;
  return named || (current && name === null);
}

/* ---------- Putting one back ---------- */

/** What is said of a version that was thinned out since its list was read. */
export const NO_VERSION = new Refusal(404, "that version is no longer kept — read the list of versions again", { code: "no_version" });

/** A version's text and what the note kept beside it then, as they were. */
export type Then = { bytes: Uint8Array; meta: string | null; view: Uint8Array | null };

/** Read a version out of the section it was kept in. */
export async function readVersion(where: Where, fid: string, version: NoteVersion): Promise<Then | Refusal> {
  const copy = async (key: string | undefined): Promise<Uint8Array | null> => {
    if (key === undefined) return null;
    const [id, hash] = key.split("/");
    const obj = await where.env.DATA.get(blobKey(id, hash));
    return obj ? new Uint8Array(await obj.arrayBuffer()) : null;
  };
  const [bytes, meta, view] = await Promise.all([copy(`${fid}/${version.hash}`), copy(version.meta), copy(version.view)]);
  if (!bytes) return NO_VERSION;
  return { bytes, meta: meta && new TextDecoder().decode(meta), view };
}

/** A note's files as a change leaves them: its text, and its sidecar and its
 *  view where the change wrote them. */
export type PutBack = { md: Entry; meta: Entry | null; view: Entry | null };

/**
 * Put a version's text back in its note, as a change like any other: what the
 * note says now is a version from then on. Its sidecar's records of then come
 * back beside the ones it has now, so the old text finds the comments and the
 * links it had, and its view as it was then, where it had one. As a device
 * does it (`restore_file`, engine/src/versions/mod.rs): change both.
 */
export async function putBack(tx: Tx, doc: Doc & { md: Entry }, then: Then): Promise<PutBack> {
  const path = doc.md.file.path;
  const write = async (was: Entry | null, target: string, bytes: Uint8Array): Promise<Entry> => {
    const fid = was?.fid ?? newFileId();
    const at = was?.file.path ?? target;
    return { fid, file: await tx.write(fid, at, bytes, contentTypeOf(at)) };
  };
  let meta: Entry | null = null;
  if (then.meta !== null) {
    const now = doc.meta ? await tx.readText(doc.meta.fid) : null;
    const both = now === null ? then.meta : withRecordsOf(now, then.meta);
    meta = await write(doc.meta, metaFileOf(path), new TextEncoder().encode(both));
  }
  const view = then.view ? await write(doc.view, viewFileOf(path), then.view) : null;
  return { md: await write(doc.md, path, then.bytes), meta, view };
}
