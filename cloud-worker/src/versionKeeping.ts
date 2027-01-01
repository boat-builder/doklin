// Which of what a note said are its versions, and how they thin out: the
// statements a change that writes over a note puts in its own batch
// (files.ts). What a version is, and what is done with them, is
// noteVersions.ts.
//
// Saves come seconds apart while somebody types, and most are not a version.
// What was there is kept when (`keepStatements`)
//
//   · somebody else writes over it;
//   · it had stood for STOOD_MS: whoever wrote it had stopped;
//   · the last one kept is EVERY_MS old: one long sitting has several;
//   · the new text is much shorter: a note emptied by mistake;
//   · either side of the change is a text the note had before: a version
//     restored, and what it replaced.
//
// The last needs nobody to say a change is a restore, whoever makes it and
// with what.
//
// They thin out as they age (`SLOT`): in an hour every one is there, in two
// days the last each person wrote in every ten minutes, in a month in every
// hour, in a year every day, and then every week. One somebody named stays.
// It is done to a note when a version of it is kept, so a note nobody
// touches costs nothing. A section whose people chose how long to keep
// versions (`versions/index.json`, versions.ts) loses older ones in the daily
// sweep, and so does a file no list has any more.

import type { RowChange } from "./files";
import { isMarkdownPath } from "./workspace";
import { metaFileOf, viewFileOf } from "../../src/metaFile";

const MINUTE_MS = 60 * 1000;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;

/** How long a text stands before what is written over it next is a new
 *  version, and how far apart the versions of one sitting are: the cadence
 *  of a device's own store (`SESSION_IDLE`, `CAPTURE_MIN_INTERVAL`,
 *  engine/src/versions). */
export const STOOD_MS = 2 * MINUTE_MS;
export const EVERY_MS = 10 * MINUTE_MS;
/** What makes a text much shorter: a quarter of it gone, and this many bytes. */
const MUCH_SHORTER_BYTES = 200;

const keyOf = (path: string): string => path.toLowerCase();

/** A version's columns. */
export const KEPT = "space_id, fid, rev, hash, size, at, by_id, meta, view, name, kept_at";

/** A copy a live row names, by the key of its path: `<fid>/<hash>`. */
export const copyAt = (key: string): string =>
  `(SELECT p.fid || '/' || p.hash FROM files AS p INDEXED BY files_path WHERE p.space_id = ?1 AND p.gone = 0 AND p.path_key = ${key})`;

/** The last version kept of `f`, joined as `k`. */
export const LAST = `LEFT JOIN note_versions AS k ON k.space_id = f.space_id AND k.fid = f.fid
    AND k.rev = (SELECT MAX(rev) FROM note_versions WHERE space_id = f.space_id AND fid = f.fid)`;

/** Whether a version of `f` said `hash`. */
const said = (hash: string): string =>
  `EXISTS (SELECT 1 FROM note_versions AS v INDEXED BY note_versions_hash WHERE v.space_id = f.space_id AND v.fid = f.fid AND v.hash = ${hash})`;

/** Keep what the notes of `?2` say before the change writes over it, each
 *  `[fid, by, hash, size, sidecar key, view key]`: who writes, what, and
 *  where the note's own files are. `?3` is now. A CROSS JOIN is SQLite's
 *  word that the notes named are looked up, and the section never walked. */
const KEEP_SQL = `INSERT OR IGNORE INTO note_versions (${KEPT})
  SELECT f.space_id, f.fid, f.rev, f.hash, f.size, MIN(IFNULL(f.mtime, ?3), ?3), f.by_id, ${copyAt("n.meta_key")}, ${copyAt("n.view_key")}, NULL, ?3
    FROM (SELECT json_extract(value, '$[0]') AS fid, json_extract(value, '$[1]') AS by_id, json_extract(value, '$[2]') AS hash,
                 json_extract(value, '$[3]') AS size, json_extract(value, '$[4]') AS meta_key, json_extract(value, '$[5]') AS view_key
            FROM json_each(?2)) AS n
   CROSS JOIN files AS f ON f.space_id = ?1 AND f.fid = n.fid
    ${LAST}
   WHERE (k.hash IS NULL OR k.hash <> f.hash)
     AND (f.by_id <> n.by_id
       OR IFNULL(f.mtime, 0) <= ?3 - ${STOOD_MS}
       OR COALESCE(k.kept_at, f.made_at, 0) <= ?3 - ${EVERY_MS}
       OR (f.size - n.size >= ${MUCH_SHORTER_BYTES} AND n.size * 4 <= f.size * 3)
       OR ${said("f.hash")}
       OR ${said("n.hash")})`;

/** Which versions stand for the same while, by how old they are: of those
 *  in one slot the last is kept. */
const SLOT = `CASE
    WHEN v.at > ?3 - ${HOUR_MS} THEN v.rev
    WHEN v.at > ?3 - ${2 * DAY_MS} THEN 'm' || (v.at / ${EVERY_MS}) || v.by_id
    WHEN v.at > ?3 - ${30 * DAY_MS} THEN 'h' || (v.at / ${HOUR_MS}) || v.by_id
    WHEN v.at > ?3 - ${365 * DAY_MS} THEN 'd' || (v.at / ${DAY_MS}) || v.by_id
    ELSE 'w' || (v.at / ${7 * DAY_MS}) END`;

/** Thin out the versions of the notes `?2` one was just kept of (`?3`). */
const THIN_SQL = `DELETE FROM note_versions WHERE space_id = ?1 AND (fid, rev) IN (
    SELECT fid, rev FROM (
      SELECT v.fid, v.rev, v.name, ROW_NUMBER() OVER (PARTITION BY v.fid, ${SLOT} ORDER BY v.rev DESC) AS nth
        FROM json_each(?2) AS n
        JOIN note_versions AS k ON k.space_id = ?1 AND k.fid = n.value AND k.kept_at = ?3
         AND k.rev = (SELECT MAX(rev) FROM note_versions WHERE space_id = ?1 AND fid = n.value)
        JOIN note_versions AS v ON v.space_id = k.space_id AND v.fid = k.fid)
     WHERE nth > 1 AND name IS NULL)`;

/**
 * The statements that keep what a change writes over, for its batch: after
 * each row was held to what its writer read, and before any is written.
 */
export function keepStatements(db: D1Database, space: string, rows: readonly RowChange[], now: number): D1PreparedStatement[] {
  const over = rows.flatMap((r) =>
    r.was && "file" in r.now && r.now.file.hash !== r.was.hash && isMarkdownPath(r.was.path)
      ? [[r.fid, r.now.file.by, r.now.file.hash, r.now.file.size, keyOf(metaFileOf(r.was.path)), keyOf(viewFileOf(r.was.path))]]
      : [],
  );
  if (over.length === 0) return [];
  return [
    db.prepare(KEEP_SQL).bind(space, JSON.stringify(over), now),
    db.prepare(THIN_SQL).bind(space, JSON.stringify(over.map(([fid]) => fid)), now),
  ];
}
