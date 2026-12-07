// How many of a person's notifications are unread: the one count the poll
// (presence.ts), the list (notifications.ts) and a phone's badge (push.ts)
// all say, by the one rule.
//
// The rule: a notification shows only while its reader can open what it is
// about. Taken off a share, or the share deleted, its rows are out of the
// list and the count, and back when it is. The one exception is a private
// library left with nobody (`unowned`), which the superadmin is told of and
// cannot open: it shows while the library still has nobody.

import { OPEN_CTE, UNOWNED_SQL } from "./spaces";
import type { Unread } from "./wire";

/** The most the count says: the poll asks it every few seconds, so it reads
 *  no more rows than this, however many somebody has left unread. */
export const UNREAD_MOST = 100;

/** The rule, for a statement that begins with `OPEN` and binds the reader's
 *  member id as ?1. */
export const OPEN = `WITH RECURSIVE ${OPEN_CTE}`;
export const SHOWN = `(CASE kind WHEN 'unowned' THEN ${UNOWNED_SQL} ELSE space_id = '' OR space_id IN (SELECT id FROM open) END)`;

const UNREAD_SQL = `${OPEN}
SELECT COUNT(*) AS unread, COALESCE(MAX(at), 0) AS latest FROM (
  SELECT at FROM notifications
   WHERE member_id = ?1 AND read_at IS NULL AND ${SHOWN}
   ORDER BY at DESC LIMIT ${UNREAD_MOST})`;

/** How many of a person's are unread (`UNREAD_MOST` at most) and when the
 *  newest of those was written, as one read for a batch (the poll's). */
export const unreadStatement = (db: D1Database, memberId: string): D1PreparedStatement => db.prepare(UNREAD_SQL).bind(memberId);

/** What `unreadStatement` answered. */
export function unreadFrom(result: D1Result | undefined): Unread {
  const row = result?.results?.[0] as { unread?: unknown; latest?: unknown } | undefined;
  return { unread: Number(row?.unread ?? 0), latest: Number(row?.latest ?? 0) };
}
