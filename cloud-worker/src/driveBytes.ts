// A Drive version's bytes, streamed from the bucket with ranges. They go
// through the worker, never on a signed link, and are served from the origin
// people sign in on: so the type is the worker's own by extension, never the
// uploader's, and every response says a browser may run nothing in it as
// this origin. An HTML file is served as its page, under a sandbox that
// lets its scripts run under an origin that is nobody's (src/drivePage.ts).
//
// They reach whoever asked as they are stored: every `Cache-Control` here
// says `no-transform`, or Cloudflare may write into an HTML file on its way
// out (hide its e-mail addresses, turn its links to https) and re-encode a
// picture, and the bytes no longer have the SHA-256 they are checked by.

import { DRIVE_PAGE_SANDBOX } from "../../src/drivePage";
import type { FileRow, VersionRow } from "./driveFiles";
import { typeOf } from "./driveTypes";
import type { Env } from "./env";
import { json } from "./http";
import { driveKey } from "./layout";
import type { DriveView } from "./wire";

/** The bucket itself: a Drive key names no section, whichever one the
 *  request is answered in. */
export const bucketOf = (env: Env): R2Bucket => env.SPACE?.whole ?? env.DATA;

/** The one range a request asks for, as R2 takes it; "whole" with no
 *  `Range`, and null for anything that cannot be served: several ranges,
 *  another unit, one past the end. */
function rangeOf(header: string | null, size: number): { offset: number; length: number } | "whole" | null {
  if (header === null) return "whole";
  const m = /^bytes=(\d*)-(\d*)$/.exec(header.trim());
  if (!m || (m[1] === "" && m[2] === "")) return null;
  if (m[1] === "") {
    // The last so many bytes.
    const length = Math.min(Number(m[2]), size);
    return length > 0 ? { offset: size - length, length } : null;
  }
  const offset = Number(m[1]);
  const end = m[2] === "" ? size - 1 : Math.min(Number(m[2]), size - 1);
  return offset < size && end >= offset ? { offset, length: end - offset + 1 } : null;
}

/** How long a version's bytes may be kept, by `keep`, a `Cache-Control`; and
 *  that nothing on the way changes them. */
export const asStored = (keep: string): string => `${keep}, no-transform`;

/** What a browser may do with a version's bytes. Nothing in a stored file
 *  runs as this origin: a page runs sandboxed, loading what it likes from
 *  the web; a PDF's own viewer does not draw in a sandbox, so a PDF runs
 *  nothing at all; anything else is sandboxed and loads nothing. */
function policyOf(view: DriveView): string {
  if (view === "html") return `sandbox ${DRIVE_PAGE_SANDBOX}`;
  if (view === "pdf") return "default-src 'none'";
  return "sandbox; default-src 'none'";
}

/** `Content-Disposition` for a name: as it is for whoever reads RFC 5987,
 *  and in ASCII for whoever does not. */
function disposition(how: "inline" | "attachment", name: string): string {
  const plain = name.replace(/[^\x20-\x7e]|["\\]/g, "_");
  const encoded = encodeURIComponent(name).replace(/['()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
  return `${how}; filename="${plain}"; filename*=UTF-8''${encoded}`;
}

/**
 * One version of a file, or the range of it the request asks for. `pinned`:
 * the request named the version, which never changes, so its answer may be
 * kept; the current version's is asked for again. `more` are a caller's own
 * headers (a `cache-control` is `asStored`); `attachment` has a browser save
 * it whatever its type. A `HEAD` is answered the headers of the whole
 * version, and no byte.
 */
export async function serveBytes(
  env: Env,
  request: Request,
  file: Pick<FileRow, "name" | "ext">,
  version: VersionRow,
  pinned: boolean,
  more: Record<string, string> = {},
  attachment = false,
): Promise<Response> {
  const type = typeOf(file.ext);
  const headers: Record<string, string> = {
    "content-type": type.mime,
    "content-disposition": disposition(attachment || type.view === "none" ? "attachment" : "inline", file.name),
    "content-security-policy": policyOf(type.view),
    "accept-ranges": "bytes",
    etag: `"${version.id}"`,
    "cache-control": asStored(pinned ? "private, max-age=31536000, immutable" : "private, no-cache"),
    vary: "Cookie, Authorization",
    "x-doklin-version": String(version.n),
    "x-doklin-sha256": version.sha256,
    ...more,
  };
  if (request.method === "HEAD") {
    const there = await bucketOf(env).head(driveKey(version.stored));
    return there ? new Response(null, { headers: { ...headers, "content-length": String(version.size) } }) : json({ error: "not found" }, 404);
  }
  const range = rangeOf(request.headers.get("range"), version.size);
  if (range === null) {
    return json({ error: "That range is not in the file." }, 416, { "content-range": `bytes */${version.size}`, "accept-ranges": "bytes" });
  }
  const object = await bucketOf(env).get(driveKey(version.stored), range === "whole" ? {} : { range });
  if (!object) return json({ error: "not found" }, 404);
  if (range === "whole") return new Response(object.body, { headers: { ...headers, "content-length": String(version.size) } });
  return new Response(object.body, {
    status: 206,
    headers: {
      ...headers,
      "content-length": String(range.length),
      "content-range": `bytes ${range.offset}-${range.offset + range.length - 1}/${version.size}`,
    },
  });
}
