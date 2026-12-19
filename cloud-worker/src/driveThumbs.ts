// The Drive's thumbnails: made by the worker alone, once per stored object,
// after the commit that stored it has answered. An image through the Images
// binding, a video's first frame through Media Transformations and then
// Images; two WebP outputs: a small one kept in D1 (`drive_thumbs.small`) and
// sent with every listing, a larger one in the bucket (`drive-thumbs/…`),
// served by `preview`. An SVG has none: the apps draw the file (`self`).
//
// A thumbnail never fails what it follows. Cloudflare's monthly allowance
// used up is `later`, taken again once the UTC month has turned; a file
// Cloudflare cannot read is `failed`, never tried again; anything else (the
// service out of reach, the maker cut off) leaves it `pending`, taken again
// an hour later, and `failed` if that try does no better.
//
// A row is a version's (`(space_id, version)`), but what is made is its
// stored object's: a version *Make current* made names an older version's
// object and copies its row, and making one writes every row that names the
// object, in whatever section it is now.

import { bucketOf } from "./driveBytes";
import { typeOf } from "./driveTypes";
import type { Env } from "./env";
import { json } from "./http";
import { driveKey, driveThumbKey } from "./layout";
import {
  DRIVE_IMAGE_THUMB_BYTES,
  DRIVE_SVG_SELF_BYTES,
  DRIVE_SWEEP_THUMBS,
  DRIVE_THUMBS_BESIDE,
  DRIVE_THUMB_LARGE_PX,
  DRIVE_THUMB_PENDING_MS,
  DRIVE_THUMB_SMALL_BYTES,
  DRIVE_THUMB_SMALL_PX,
  DRIVE_VIDEO_THUMB_BYTES,
} from "./limits";
import type { DriveThumb, DriveThumbState } from "./wire";

/** How a version's thumbnail comes to be. */
type Maker = "images" | "media";

/** The calls one thumbnail makes: the object read, Cloudflare asked three
 *  times (its size or its frame, then the two outputs), the larger one put. */
export const THUMB_CALLS = 5;

/** What a read of a version carries of its thumbnail's row (null: none). */
export type ThumbCols = { thumb_state: string | null; thumb_small: string | null; thumb_w: number | null; thumb_h: number | null };

/** The columns of `ThumbCols`, from a row of `drive_thumbs` joined as `t`. */
export const THUMB_COLS = "t.state AS thumb_state, t.small AS thumb_small, t.w AS thumb_w, t.h AS thumb_h";

/** What a version of a type and size gets: made by a binding, drawn by the
 *  apps, or none (its type has none, or it is past the size). */
export function thumbFor(ext: string, size: number): Maker | "self" | null {
  const how = typeOf(ext).thumbnail;
  if (how === "self") return size <= DRIVE_SVG_SELF_BYTES ? "self" : null;
  if (how === "images") return size <= DRIVE_IMAGE_THUMB_BYTES ? "images" : null;
  if (how === "media") return size <= DRIVE_VIDEO_THUMB_BYTES ? "media" : null;
  return null;
}

/** Whether this worker can make one now: the bindings it takes are there.
 *  Media's frame becomes WebP through Images, so a video takes both. */
function canMake(env: Env, maker: Maker): boolean {
  return env.IMAGES !== undefined && (maker === "images" || env.MEDIA !== undefined);
}

/** A version's thumbnail, as its row says, by its file's type and its size. */
export function thumbOf(ext: string, size: number, cols: ThumbCols): DriveThumb {
  const how = thumbFor(ext, size);
  if (how === null) return { state: "none" };
  if (how === "self") return { state: "self" };
  if (cols.thumb_state === null) return { state: "none" };
  const state = cols.thumb_state as DriveThumbState;
  if (state !== "made") return { state };
  return {
    state,
    ...(cols.thumb_small === null ? {} : { small: cols.thumb_small }),
    ...(cols.thumb_w === null || cols.thumb_h === null ? {} : { w: cols.thumb_w, h: cols.thumb_h }),
  };
}

/** A commit's row: a thumbnail to make, when its version gets one this
 *  worker can make; none otherwise, and the version's thumbnail is `none`. */
export function pendingWrite(env: Env, db: D1Database, at: { space: string; file: string; version: string; ext: string; size: number }, now: number): D1PreparedStatement | null {
  const how = thumbFor(at.ext, at.size);
  if (how === null || how === "self" || !canMake(env, how)) return null;
  return db
    .prepare("INSERT OR IGNORE INTO drive_thumbs (space_id, version, file, state, tried_at) VALUES (?1, ?2, ?3, 'pending', ?4)")
    .bind(at.space, at.version, at.file, now);
}

/** *Make current*'s row: the new version names its source's object, so it
 *  has that one's thumbnail, made or still to be. */
export const copyWrite = (db: D1Database, space: string, from: string, to: string): D1PreparedStatement =>
  db
    .prepare(
      `INSERT OR IGNORE INTO drive_thumbs (space_id, version, file, state, small, w, h, tried_at)
       SELECT space_id, ?3, file, state, small, w, h, tried_at FROM drive_thumbs WHERE space_id = ?1 AND version = ?2`,
    )
    .bind(space, from, to);

/* ---------- Making ---------- */

/** One object to make a thumbnail of: `stored` as a version row names it,
 *  and the type its file has. */
export type ThumbJob = { stored: string; ext: string; size: number };

type Made = { state: "made"; small: string | null; w: number | null; h: number | null } | { state: "failed" | "later" | "pending" | "none" };

/** Cloudflare's word for an allowance used up (Images' 9422). */
const USED_UP = new Set([9422]);
/** Cloudflare's words for what it cannot read or will not take: too large,
 *  not an image or a video it knows, a format it has no decoder for, a
 *  picture past 100 megapixels, a request it calls invalid. */
const UNREADABLE = new Set([9401, 9402, 9412, 9413, 9432, 9520, 9523]);

/** The code a binding's error carries, or one its message names. */
function codeOf(e: unknown): number | null {
  const code = (e as { code?: unknown } | null)?.code;
  if (typeof code === "number") return code;
  const said = /\b(9\d{3})\b/.exec(String((e as { message?: unknown } | null)?.message ?? e));
  return said ? Number(said[1]) : null;
}

/** What a refusal leaves a thumbnail as. `last`: this was its second try. */
function refused(e: unknown, last: boolean): Made {
  const code = codeOf(e);
  if (code !== null && USED_UP.has(code)) return { state: "later" };
  if ((code !== null && UNREADABLE.has(code)) || last) return { state: "failed" };
  return { state: "pending" };
}

const bytesOf = async (stream: ReadableStream<Uint8Array>): Promise<Uint8Array> => new Uint8Array(await new Response(stream).arrayBuffer());

function base64(bytes: Uint8Array): string {
  let text = "";
  for (let i = 0; i < bytes.length; i += 0x2000) text += String.fromCharCode(...bytes.subarray(i, i + 0x2000));
  return btoa(text);
}

/** Let go of what a binding answered: its results are stubs the runtime
 *  wants disposed once read. */
const dispose = (result: object): void => {
  const key = (Symbol as unknown as { dispose?: symbol }).dispose;
  const done = key === undefined ? undefined : (result as Record<symbol, unknown>)[key];
  if (typeof done === "function") (done as () => void).call(result);
};

/** A frame's bytes, or the error Cloudflare answered. */
async function frameOf(env: Env, body: ReadableStream<Uint8Array>): Promise<Uint8Array> {
  const result = env
    .MEDIA!.input(body)
    .transform({ width: DRIVE_THUMB_LARGE_PX, height: DRIVE_THUMB_LARGE_PX, fit: "scale-down" })
    .output({ mode: "frame", time: "0s", format: "jpg" });
  try {
    const frame = await result.response();
    if (!frame.ok || !frame.body) {
      const said = await frame.text().catch(() => "");
      throw Object.assign(new Error(`Media Transformations answered ${frame.status}: ${said}`), { code: codeOf(said) ?? undefined });
    }
    return new Uint8Array(await frame.arrayBuffer());
  } finally {
    dispose(result);
  }
}

/** One WebP fitting `box`, from a picture's bytes. */
async function webpOf(env: Env, source: ReadableStream<Uint8Array>, box: number, quality: number): Promise<Uint8Array> {
  const result = await env
    .IMAGES!.input(source)
    .transform({ width: box, height: box, fit: "scale-down" })
    .output({ format: "image/webp", quality, anim: false });
  try {
    return await bytesOf(result.image());
  } finally {
    dispose(result);
  }
}

/** Make one object's two thumbnails, and put the larger one in the bucket.
 *  Null when the object is gone: its versions went with it. */
async function makeOne(env: Env, job: ThumbJob, last: boolean): Promise<Made | null> {
  const how = thumbFor(job.ext, job.size);
  // Renamed to a type that has none since, or a binding that is not there
  // any more: nothing will be made, and it is `none`.
  if (how === null || how === "self" || !canMake(env, how)) return { state: "none" };
  const object = await bucketOf(env).get(driveKey(job.stored));
  if (!object) return null;
  const images = env.IMAGES!;
  try {
    let source: ReadableStream<Uint8Array>;
    let w: number | null = null;
    let h: number | null = null;
    if (how === "media") {
      source = new Response(await frameOf(env, object.body)).body!;
    } else {
      // Its own size first: free, and what the apps lay a picture out by.
      const [sized, made] = object.body.tee();
      const info = await images.info(sized);
      await sized.cancel().catch(() => undefined);
      if ("width" in info) [w, h] = [info.width, info.height];
      source = made;
    }
    const larger = await webpOf(env, source, DRIVE_THUMB_LARGE_PX, 82);
    const small = await webpOf(env, new Response(larger).body!, DRIVE_THUMB_SMALL_PX, 60);
    await bucketOf(env).put(driveThumbKey(job.stored), larger, { httpMetadata: { contentType: "image/webp" } });
    return { state: "made", small: small.length <= DRIVE_THUMB_SMALL_BYTES ? base64(small) : null, w, h };
  } catch (e) {
    return refused(e, last);
  }
}

/** What making some objects' thumbnails wrote: every row that names each. */
function madeWrites(db: D1Database, made: readonly [ThumbJob, Made | null][], now: number): D1PreparedStatement[] {
  const byStored = "(space_id, version) IN (SELECT space_id, id FROM drive_versions WHERE stored = ?1)";
  return made.flatMap(([job, m]) => {
    if (m === null) return [];
    if (m.state === "none") return [db.prepare(`DELETE FROM drive_thumbs WHERE ${byStored}`).bind(job.stored)];
    return [
      db
        .prepare(`UPDATE drive_thumbs SET state = ?2, small = ?3, w = ?4, h = ?5, tried_at = ?6 WHERE ${byStored}`)
        .bind(job.stored, m.state, m.state === "made" ? m.small : null, m.state === "made" ? m.w : null, m.state === "made" ? m.h : null, now),
    ];
  });
}

/** The thumbnails waiting to be taken again: `pending` ones an hour old,
 *  then `later` ones whose month has turned. Read with `waitingOf`. */
export function waitingRead(db: D1Database, now: number, most: number): D1PreparedStatement {
  const month = new Date(now);
  const monthStart = Date.UTC(month.getUTCFullYear(), month.getUTCMonth(), 1);
  return db
    .prepare(
      `WITH due(space_id, version) AS (
         SELECT space_id, version FROM drive_thumbs INDEXED BY drive_thumbs_state WHERE state = 'pending' AND tried_at < ?1
         UNION ALL
         SELECT space_id, version FROM drive_thumbs INDEXED BY drive_thumbs_state WHERE state = 'later' AND tried_at < ?2
         LIMIT ?3)
       SELECT v.stored, f.ext, v.size
         FROM due d CROSS JOIN drive_versions v ON v.id = d.version
              CROSS JOIN drive_files f ON f.space_id = v.space_id AND f.id = v.file`,
    )
    .bind(now - DRIVE_THUMB_PENDING_MS, monthStart, most * 4);
}

/** `waitingRead`'s rows, one job an object, at most `most`. */
export function waitingOf(rows: readonly unknown[], most: number): ThumbJob[] {
  const seen = new Set<string>();
  return (rows as ThumbJob[]).filter((j) => !seen.has(j.stored) && seen.add(j.stored)).slice(0, most);
}

/**
 * After a commit has answered: its version's thumbnails, then up to
 * `DRIVE_THUMBS_BESIDE` waiting ones, written in one batch. Runs after the
 * response where the runtime allows it, and never fails the commit.
 */
export async function thumbAfter(c: { env: Env; ctx: ExecutionContext | undefined }, db: D1Database, job: ThumbJob, now = Date.now()): Promise<void> {
  const work = (async () => {
    const made: [ThumbJob, Made | null][] = [[job, await makeOne(c.env, job, false)]];
    // Cloudflare out of its allowance takes none of the others either.
    if (made[0][1]?.state !== "later") {
      const { results } = await waitingRead(db, now, DRIVE_THUMBS_BESIDE + 1).all();
      for (const other of waitingOf(results, DRIVE_THUMBS_BESIDE + 1).filter((o) => o.stored !== job.stored).slice(0, DRIVE_THUMBS_BESIDE)) {
        made.push([other, await makeOne(c.env, other, true)]);
      }
    }
    const writes = madeWrites(db, made, now);
    if (writes.length > 0) await db.batch(writes);
  })().catch(() => undefined);
  if (c.ctx) c.ctx.waitUntil(work);
  else await work;
}

/** How many waiting thumbnails a run of the daily sweep reads, with
 *  `calls` left of its calls to the bucket. */
export const sweepThumbsMost = (calls: number): number => Math.min(DRIVE_SWEEP_THUMBS, Math.floor(calls / THUMB_CALLS));

/**
 * The daily sweep's duty: the waiting thumbnails the run read, each taking
 * `THUMB_CALLS` of its calls. Answers how many were taken, and what they
 * wrote, for the batch of the duty after it.
 */
export async function sweepThumbs(env: Env, db: D1Database, jobs: readonly ThumbJob[], now: number, calls: { take(): boolean; readonly remaining: number }): Promise<{ taken: number; writes: D1PreparedStatement[] }> {
  const made: [ThumbJob, Made | null][] = [];
  for (const job of jobs) {
    if (calls.remaining < THUMB_CALLS) break;
    for (let i = 0; i < THUMB_CALLS; i += 1) calls.take();
    made.push([job, await makeOne(env, job, true)]);
  }
  return { taken: made.length, writes: madeWrites(db, made, now) };
}

/* ---------- Serving ---------- */

/**
 * A version's larger thumbnail, `preview`'s answer: WebP, from the origin
 * people sign in on and running nothing. 404 when it has none made. A
 * version named by its number is kept by whoever asked; the current one is
 * asked for again.
 */
export async function servePreview(
  env: Env,
  file: { ext: string },
  version: { id: string; size: number; stored: string } & ThumbCols,
  pinned: boolean,
): Promise<Response> {
  if (thumbOf(file.ext, version.size, version).state !== "made") return json({ error: "not found" }, 404);
  const object = await bucketOf(env).get(driveThumbKey(version.stored));
  if (!object) return json({ error: "not found" }, 404);
  return new Response(object.body, {
    headers: {
      "content-type": "image/webp",
      "content-length": String(object.size),
      "content-security-policy": "sandbox; default-src 'none'",
      "x-content-type-options": "nosniff",
      etag: `"${version.id}"`,
      "cache-control": pinned ? "private, max-age=31536000, immutable" : "private, no-cache",
      vary: "Cookie, Authorization",
    },
  });
}
