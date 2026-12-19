// The storage view: what the Drive holds, for the superadmin: the Cloud
// window's Drive storage page, beside its Cloudflare usage. Read when the page
// is opened, never by a timer.
//
// What a private library holds is its people's alone, and the superadmin is
// not always one of them. So the sections named are Library and the private
// libraries the superadmin is in; everybody's My files are one line; and
// every private library they are not in is one number (`hidden`), with no
// name, no file count and no people. A Drive share counts in the section at
// the top of its chain. The split by state and by who uploaded
// covers everything but `hidden`.
//
// This is the one Drive route that reads over a section's versions, and it
// does so through D1's own sums (`GROUP BY`): no version's row is brought
// into the Worker.

import { LIBRARY_FOLDER } from "./layout";
import type { DriveStorage } from "./wire";

/** Each section with a Drive and the section at the top of its chain, as
 *  `placed(space_id, root)`: a Drive share's bytes count in the section it
 *  sits in, and so in that one's line. */
const PLACED = `up(space_id, id, parent, n) AS (
    SELECT d.space_id, s.id, s.parent, 0 FROM drive_sections d JOIN spaces s ON s.id = d.space_id
    UNION ALL
    SELECT u.space_id, a.id, a.parent, u.n + 1 FROM up u JOIN spaces a ON a.id = u.parent WHERE u.n < 32),
  placed(space_id, root) AS (
    SELECT d.space_id, COALESCE((SELECT u.id FROM up u WHERE u.space_id = d.space_id AND u.parent IS NULL), d.space_id) FROM drive_sections d)`;

/** Which line a section with a Drive (`d`, the section at the top of its
 *  chain `s` when it is a space) is on, for the superadmin bound as ?1. */
const CLASS = `CASE WHEN d.space_id = '' THEN 'library'
                    WHEN s.kind = 'private' THEN 'private'
                    WHEN s.kind = 'team' AND EXISTS (SELECT 1 FROM space_members x WHERE x.member_id = ?1 AND x.space_id = s.id) THEN 'team'
                    ELSE 'hidden' END`;

/** The sections the split by state and by uploader covers, as `shown(space_id)`. */
const SHOWN = `WITH RECURSIVE ${PLACED},
  shown(space_id) AS (
    SELECT d.space_id FROM drive_sections d JOIN placed p ON p.space_id = d.space_id LEFT JOIN spaces s ON s.id = p.root WHERE ${CLASS} <> 'hidden')`;

type Line = { class: "library" | "private" | "team" | "hidden"; space: string; name: string; bytes: number; files: number };

/** The storage view as `me`, the superadmin, sees it, against the cap as it is now. */
export async function readStorage(db: D1Database, me: string, capBytes: number): Promise<DriveStorage> {
  const [lines, states, people] = await db.batch<Line | { state: string; bytes: number } | { id: string; bytes: number }>([
    db
      .prepare(
        `WITH RECURSIVE ${PLACED},
         classed AS (
           SELECT p.root AS space_id, d.bytes, d.files, s.name, ${CLASS} AS class
             FROM drive_sections d JOIN placed p ON p.space_id = d.space_id LEFT JOIN spaces s ON s.id = p.root)
         SELECT class, CASE WHEN class IN ('library', 'team') THEN space_id ELSE '' END AS space,
                MAX(CASE WHEN class = 'team' THEN name ELSE '' END) AS name, SUM(bytes) AS bytes, SUM(files) AS files
           FROM classed GROUP BY 1, 2`,
      )
      .bind(me),
    // A stored object is `current` when its file's newest version names it
    // (Make current names an older one again), `deleted` with its file.
    db
      .prepare(
        `${SHOWN}
         SELECT CASE WHEN f.deleted_at IS NOT NULL THEN 'deleted'
                     WHEN EXISTS (SELECT 1 FROM drive_versions c
                                   WHERE c.space_id = f.space_id AND c.file = f.id AND c.n = f.n AND c.stored = v.stored) THEN 'current'
                     ELSE 'older' END AS state,
                SUM(v.bytes) AS bytes
           FROM shown CROSS JOIN drive_versions v ON v.space_id = shown.space_id
                      CROSS JOIN drive_files f ON f.space_id = v.space_id AND f.id = v.file
          WHERE v.bytes > 0
          GROUP BY 1`,
      )
      .bind(me),
    db
      .prepare(
        `${SHOWN}
         SELECT v.by_id AS id, SUM(v.bytes) AS bytes
           FROM shown CROSS JOIN drive_versions v ON v.space_id = shown.space_id
          WHERE v.bytes > 0
          GROUP BY v.by_id
          ORDER BY bytes DESC, id`,
      )
      .bind(me),
  ]);
  const all = lines.results as Line[];
  const sum = (kind: Line["class"]): { bytes: number; files: number } =>
    all.filter((l) => l.class === kind).reduce((s, l) => ({ bytes: s.bytes + l.bytes, files: s.files + l.files }), { bytes: 0, files: 0 });
  const state = (name: string): number => (states.results as { state: string; bytes: number }[]).find((s) => s.state === name)?.bytes ?? 0;
  const library = all.find((l) => l.class === "library");
  return {
    used: all.reduce((n, l) => n + l.bytes, 0),
    capBytes,
    states: { current: state("current"), older: state("older"), deleted: state("deleted") },
    sections: [
      { space: "", kind: "library", name: LIBRARY_FOLDER, bytes: library?.bytes ?? 0, files: library?.files ?? 0 },
      ...all
        .filter((l) => l.class === "team")
        .sort((a, b) => a.name.localeCompare(b.name) || (a.space < b.space ? -1 : 1))
        .map((l) => ({ space: l.space, kind: "team" as const, name: l.name, bytes: l.bytes, files: l.files })),
    ],
    myFiles: sum("private"),
    hidden: { bytes: sum("hidden").bytes },
    people: people.results as { id: string; bytes: number }[],
  };
}
