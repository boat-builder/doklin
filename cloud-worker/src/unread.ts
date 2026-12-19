// How many of a person's notifications are unread, and which: the one count
// the poll (presence.ts), the list (notifications.ts) and a phone's badge
// (push.ts) all say, by the one rule.
//
// The rule: a notification shows only while its reader can open what it is
// about. Taken off a share, or the share deleted, its rows are out of the
// list and the count, and back when it is. The one exception is a private
// library left with nobody (`unowned`), which the superadmin is told of and
// cannot open: it shows while the library still has nobody. A mention on a
// Drive file shows while its reader can open the section the file is in now
// and the file is not deleted (`DRIVE_MENTION`).

import { OPEN_CTE, UNOWNED_SQL } from "./spaces";
import type { Unread } from "./wire";

/** The most the count says: the poll asks it every few seconds, so it reads
 *  no more rows than this, however many somebody has left unread. */
export const UNREAD_MOST = 100;

/** A mention on a Drive file (docs/drive-plan.md, *Comments*), or a person
 *  tag of one (*Tags, descriptions and search*): its `file_id` is the file's
 *  `d-` id, which is the workspace's whichever section holds it now. It
 *  shows while its reader can open the section the file is in now, and the
 *  file is not deleted. */
export const DRIVE_MENTION = `(notifications.kind IN ('mention', 'tagged') AND substr(notifications.file_id, 1, 2) = 'd-')`;

/** The rule, for a statement that begins with `OPEN` and binds the reader's
 *  member id as ?1. */
export const OPEN = `WITH RECURSIVE ${OPEN_CTE}`;
export const SHOWN = `(CASE WHEN kind = 'unowned' THEN ${UNOWNED_SQL}
  WHEN ${DRIVE_MENTION} THEN EXISTS (SELECT 1 FROM drive_files f WHERE f.id = notifications.file_id AND f.deleted_at IS NULL
                                       AND (f.space_id = '' OR f.space_id IN (SELECT id FROM open)))
  ELSE space_id = '' OR space_id IN (SELECT id FROM open) END)`;

/** A person's unread ones, for a statement that begins with `OPEN`. */
const UNREAD = `member_id = ?1 AND read_at IS NULL AND ${SHOWN}`;

const UNREAD_SQL = `${OPEN}
SELECT COUNT(*) AS unread, COALESCE(MAX(at), 0) AS latest FROM (
  SELECT at FROM notifications
   WHERE ${UNREAD}
   ORDER BY at DESC LIMIT ${UNREAD_MOST})`;

/** The ones `UNREAD_SQL` counts, newest first as the list has them. */
const LEFT_SQL = `${OPEN}
SELECT id, at FROM notifications
 WHERE ${UNREAD}
 ORDER BY at DESC, id DESC LIMIT ${UNREAD_MOST}`;

/** How many of a person's are unread (`UNREAD_MOST` at most) and when the
 *  newest of those was written, as one read for a batch (the poll's). */
export const unreadStatement = (db: D1Database, memberId: string): D1PreparedStatement => db.prepare(UNREAD_SQL).bind(memberId);

/** What `unreadStatement` answered. */
export function unreadFrom(result: D1Result | undefined): Unread {
  const row = result?.results?.[0] as { unread?: unknown; latest?: unknown } | undefined;
  return { unread: Number(row?.unread ?? 0), latest: Number(row?.latest ?? 0) };
}

/** Which of a person's are unread, newest first, `UNREAD_MOST` at most: the
 *  rows `unreadStatement` counts, as one read for a batch. For a phone,
 *  which takes down the banners of the rest (`pushRead`, push.ts). */
export const leftStatement = (db: D1Database, memberId: string): D1PreparedStatement => db.prepare(LEFT_SQL).bind(memberId);

/** What `leftStatement` answered. */
export function leftFrom(result: D1Result | undefined): { id: string; at: number }[] {
  return ((result?.results ?? []) as { id?: unknown; at?: unknown }[]).map((row) => ({ id: String(row.id), at: Number(row.at) }));
}
