// Links for other tools: an address that hands one version of a Drive file
// to whoever has it, signed in or not, until a time. "Share" means sharing
// with people; this is a download link.
//
// Recorded, not signed with a key: a link that can be revoked has to be
// looked up anyway, and no domain holds a signing secret. The secret is 32
// random bytes, told once in the answer that makes the link; D1 holds its
// hash, who made it, when, and until when.
//
// A link is served while it is unexpired and unrevoked, its file is not
// deleted, and its maker can still open the section the file is in:
// otherwise 404, the same for every reason. A `view` link is the same thing
// for an app's own player: shorter, listed nowhere, never handed to anyone.
// What it answers is the browser's to keep while the link lasts, so a file
// opened again is not downloaded again: a version never changes.

import { AGAIN_MS } from "./changes";
import { Refusal } from "./commit";
import { randomHex, sha256Hex } from "./crypto";
import { asStored, serveBytes } from "./driveBytes";
import { NOBODY, driveFailed, fileById, notFound, versionOf, type DriveCaller, type DriveSection } from "./driveFiles";
import type { Env } from "./env";
import { json } from "./http";
import { DRIVE_LINK_HOURS, DRIVE_LINK_MOST_HOURS, DRIVE_VIEW_LINK_MS } from "./limits";
import { canOpen } from "./spaces";
import type { DriveLink } from "./wire";
import { dbOf } from "./workspace";

/** A link's id, as the worker mints one. */
export const DRIVE_LINK_ID_RE = /^k-[a-f0-9]{8}$/;
/** A link's secret: 32 bytes, base64url. */
const SECRET_RE = /^[A-Za-z0-9_-]{43}$/;

const HOUR_MS = 60 * 60 * 1000;

type LinkRow = {
  id: string;
  space_id: string;
  file: string;
  n: number;
  kind: "download" | "view";
  by_id: string;
  at: number;
  until: number;
  revoked_at: number | null;
};

const LINK_COLS = "id, space_id, file, n, kind, by_id, at, until, revoked_at";

const toLink = (r: Omit<LinkRow, "space_id" | "revoked_at">, url?: string): DriveLink => ({
  id: r.id,
  kind: r.kind,
  file: r.file,
  version: r.n,
  by: r.by_id,
  at: r.at,
  until: r.until,
  ...(url === undefined ? {} : { url }),
});

function newSecret(): string {
  const bytes = new Uint8Array(32);
  crypto.getRandomValues(bytes);
  return btoa(String.fromCharCode(...bytes))
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
}

/** What a request says of the link it wants. */
export type LinkAsk = { kind: unknown; version?: unknown; hours?: unknown };

/**
 * Make a link to one version of a file, the current one unless said. The
 * answer is the only time its address is told. `again`: the request is one
 * sent again, so the download link its caller made for that version a moment
 * ago, whose address nobody was told, is revoked in the same batch. A `view`
 * link is left to run out: it is on no list, and another device of its
 * maker's may be showing the version by it.
 */
export async function makeLink(
  db: D1Database,
  section: DriveSection,
  caller: DriveCaller,
  origin: string,
  fileId: string,
  ask: LinkAsk,
  again: boolean,
  now = Date.now(),
  dry = false,
): Promise<DriveLink | Refusal> {
  if (ask.kind !== "download" && ask.kind !== "view") return new Refusal(400, 'A link is of kind "download" or "view".');
  const kind: LinkRow["kind"] = ask.kind;
  let until = now + DRIVE_VIEW_LINK_MS;
  if (kind === "download") {
    const hours = ask.hours ?? DRIVE_LINK_HOURS;
    if (typeof hours !== "number" || !Number.isInteger(hours) || hours < 1 || hours > DRIVE_LINK_MOST_HOURS) {
      return new Refusal(400, `A download link lasts 1 to ${DRIVE_LINK_MOST_HOURS} hours.`);
    }
    until = now + hours * HOUR_MS;
  }
  const file = await fileById(db, section, caller, fileId);
  if (!file || file.deleted_at !== null) return notFound();
  let n = file.n;
  if (ask.version !== undefined) {
    if (typeof ask.version !== "number" || !Number.isSafeInteger(ask.version) || ask.version < 1) return notFound();
    n = ask.version;
  }
  if (n !== file.n && !(await versionOf(db, section, fileId, n))) return notFound();
  const secret = newSecret();
  const row = { id: `k-${randomHex(4)}`, file: fileId, n, kind, by_id: caller.id, at: now, until };
  // A dry run: the link it would make, with no address, and no row.
  if (dry) return toLink(row);
  try {
    await db.batch([
      db
        .prepare(
          `INSERT INTO guard_fail (stale)
           SELECT 1 WHERE NOT EXISTS (SELECT 1 FROM drive_files WHERE space_id = ?1 AND id = ?2 AND deleted_at IS NULL)`,
        )
        .bind(section.space, fileId),
      ...(again && kind === "download"
        ? [
            db
              .prepare(
                `UPDATE drive_links SET revoked_at = ?6
                  WHERE space_id = ?1 AND file = ?2 AND n = ?3 AND kind = ?4 AND by_id = ?5 AND at >= ?7 AND revoked_at IS NULL`,
              )
              .bind(section.space, fileId, n, kind, caller.id, now, now - AGAIN_MS),
          ]
        : []),
      db
        .prepare("INSERT INTO drive_links (hash, id, space_id, file, n, kind, by_id, at, until) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)")
        .bind(await sha256Hex(secret), row.id, section.space, fileId, n, kind, caller.id, now, until),
    ]);
  } catch (e) {
    if (driveFailed(e) !== "stale") throw e;
    return notFound();
  }
  return toLink(row, `${origin}/api/drive/open/${secret}/${encodeURIComponent(file.name)}`);
}

/** A file's download links that still work: listed for everyone who can
 *  open its section, each with its maker and never its address. */
export async function listLinks(db: D1Database, section: DriveSection, fileId: string, now = Date.now()): Promise<DriveLink[]> {
  const { results } = await db
    .prepare(
      `SELECT ${LINK_COLS} FROM drive_links
        WHERE space_id = ?1 AND file = ?2 AND kind = 'download' AND revoked_at IS NULL AND until > ?3
        ORDER BY at, id`,
    )
    .bind(section.space, fileId, now)
    .all<LinkRow>();
  return results.map((r) => toLink(r));
}

/**
 * Revoke a link of a section, by anyone who can open it: the same answer
 * however often it is asked, while the link's time is not up. False for a
 * link that is not there, of another section or `file`, or past its time.
 * `dry`: whether there is one, with nothing revoked.
 */
export async function revokeLink(
  db: D1Database,
  section: DriveSection,
  id: string,
  file: string | null = null,
  dry = false,
  now = Date.now(),
): Promise<boolean> {
  const row = await db.prepare(`SELECT ${LINK_COLS} FROM drive_links WHERE id = ?1`).bind(id).first<LinkRow>();
  if (!row || row.space_id !== section.space || row.until <= now || (file !== null && row.file !== file)) return false;
  if (!dry && row.revoked_at === null) await db.prepare("UPDATE drive_links SET revoked_at = ?2 WHERE id = ?1 AND revoked_at IS NULL").bind(id, now).run();
  return true;
}

/**
 * `GET` or `HEAD /api/drive/open/<secret>/<name>`, with no bearer: the
 * link's version, with ranges. `?dl=1` asks a browser to save it. Whatever
 * keeps a link from being served is one 404. A browser keeps what a `view`
 * link shows until the link's time is up, and nothing else: what is saved
 * has a place of its own, and a download link can be revoked.
 */
export async function openLink(request: Request, env: Env, url: URL, secret: string, now = Date.now()): Promise<Response> {
  const none = (): Response => json({ error: "not found" }, 404);
  if (!SECRET_RE.test(secret)) return none();
  const db = await dbOf(env);
  const link = await db
    .prepare(`SELECT ${LINK_COLS} FROM drive_links WHERE hash = ?1`)
    .bind(await sha256Hex(secret))
    .first<LinkRow>();
  if (!link || link.revoked_at !== null || link.until <= now) return none();
  const section: DriveSection = { space: link.space_id, name: "" };
  const file = await fileById(db, section, NOBODY, link.file);
  if (!file || file.deleted_at !== null) return none();
  const version = await versionOf(db, section, link.file, link.n);
  if (!version || !(await canOpen(db, link.by_id, link.space_id))) return none();
  const saved = url.searchParams.get("dl") === "1";
  const keep = link.kind === "view" && !saved ? `private, max-age=${Math.floor((link.until - now) / 1000)}, immutable` : "private, no-store";
  return serveBytes(env, request, file, version, false, { "cache-control": asStored(keep) }, saved);
}
