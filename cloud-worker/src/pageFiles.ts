// Drive files on a published page (docs/drive.md, *Published pages*).
//
// A visitor gets a Drive file only when the published note itself puts it
// there: an embed (`![name](Copy link)`) or a link in the note's text now,
// naming a file of this workspace that is live in the page's own section or
// in Library, the two places a page takes its links from. Nothing else is
// reachable: an id the note does not name is the page's 404, real or not.
//
//   GET /<slug>/f/<file id>/<n>/<name>[?download]   version n's bytes, with ranges
//   GET /<slug>/p/<file id>/<n>                     version n's larger thumbnail
//
// `n` is the version the page shows: the newest, as the app shows it, or
// the one a pinned link names. Any other is a 404, so an address names
// bytes that never change: a visitor's browser keeps them, and the edge
// cache keeps them under the version's own id once the page and the file
// have been checked, so a repeat costs one request and no bucket read. No
// cookie is read; every answer is `noindex`, and keeps the Drive's sandbox.
//
// A page that shows Drive files is cached with what it showed of them
// (`STAMP`): a cached copy is served only while those files are as they
// were, so a new version, a rename or a delete reaches the page at once.

import type { DriveKind, DriveView } from "./wire";
import { asStored, serveBytes } from "./driveBytes";
import { FILE_READ, VERSION_READ, versionOf, type FileRow, type VersionRow } from "./driveFiles";
import { servePreview, thumbOf } from "./driveThumbs";
import { typeOf } from "./driveTypes";
import { escapeHtml } from "./http";
import { linksIn } from "./noteLinks";
import { notFoundPage } from "./static";
import { driveDestinationOf } from "../../src/pageLink";
import { ratioOf } from "../../src/driveEmbedRatio";
import { DRIVE_ICON_PATHS, noteKindIcon } from "../../src/driveIconPaths";
import { DOWNLOAD, OPEN, kindWords, pinnedMark } from "../../src/driveWords";
import { bytes as sayBytes } from "../../src/usageWords";

/** A picture larger than this is shown by its larger thumbnail, and opens
 *  whole on a click: a page stays quick on a phone. */
export const PAGE_PICTURE_BYTES = 2_000_000;
/** Drive files one page shows; more are their words. Each costs a read of
 *  D1 in one batch, under Workers Free's 50 queries a request. */
export const PAGE_FILES_MAX = 40;
/** A version kept in the edge cache whole, at most: the cache takes 512 MB
 *  an object; past this a file is read from the bucket each time. */
const EDGE_KEPT_BYTES = 100_000_000;

/** What a page names: a file, and the version a pinned link names. */
export type PageTarget = { file: string; version: number | null };

/** A Drive file as a page shows it. `n` the version shown. */
export type PageFile = {
  space: string;
  id: string;
  name: string;
  ext: string;
  kind: DriveKind;
  view: DriveView;
  n: number;
  pinned: boolean;
  /** The version's own id: what its bytes are cached by. */
  version: string;
  size: number;
  /** A larger thumbnail was made, and its size when known. */
  preview: boolean;
  w?: number;
  h?: number;
};

const keyOf = (t: PageTarget): string => `${t.file}|${t.version ?? ""}`;

/** The Drive files of this workspace a note's text names, each once. */
export function driveTargetsIn(md: string, host: string, workspace: string | null): PageTarget[] {
  if (workspace === null) return [];
  const seen = new Map<string, PageTarget>();
  for (const link of linksIn(md)) {
    const t = targetOf(link.href, host, workspace);
    if (t && !seen.has(keyOf(t))) seen.set(keyOf(t), t);
  }
  return [...seen.values()].slice(0, PAGE_FILES_MAX);
}

/** The target of a Drive link of this workspace on this domain; null for any other address. */
export function targetOf(href: string, host: string, workspace: string | null): PageTarget | null {
  const d = driveDestinationOf(href);
  if (!d || workspace === null || d.workspace !== workspace || d.domain !== host) return null;
  return { file: d.file, version: d.version };
}

/**
 * The files a page shows, read in one batch: each target in the page's own
 * section first, then in Library (`spaces`), live, at the version it names.
 * A target with no file there is absent from the answer.
 */
export async function readPageFiles(db: D1Database, spaces: readonly string[], targets: readonly PageTarget[]): Promise<Map<string, PageFile>> {
  const out = new Map<string, PageFile>();
  if (targets.length === 0) return out;
  const asks = targets.flatMap((t) => spaces.map((space) => ({ t, space })));
  const rows = await db.batch<FileRow>(
    asks.map(({ t, space }) => db.prepare(`${FILE_READ} WHERE f.space_id = ?1 AND f.id = ?3 AND f.deleted_at IS NULL`).bind(space, "", t.file)),
  );
  const found: { t: PageTarget; row: FileRow }[] = [];
  for (const t of targets) {
    const at = asks.findIndex((a, i) => a.t === t && (rows[i].results[0] ?? null) !== null);
    if (at >= 0) found.push({ t, row: rows[at].results[0] });
  }
  // A pinned version's own row; the newest one's is the file's.
  const pinned = found.filter(({ t, row }) => t.version !== null && t.version !== row.n);
  const versions =
    pinned.length === 0
      ? []
      : (
          await db.batch<VersionRow>(
            pinned.map(({ t, row }) => db.prepare(`${VERSION_READ} WHERE v.space_id = ?1 AND v.file = ?2 AND v.n = ?3`).bind(row.space_id, row.id, t.version)),
          )
        ).map((r) => r.results[0] ?? null);
  for (const { t, row } of found) {
    const at = pinned.findIndex((p) => p.t === t);
    const v = at >= 0 ? versions[at] : null;
    if (at >= 0 && !v) continue;
    const type = typeOf(row.ext);
    const thumb = v ? thumbOf(row.ext, v.size, v) : thumbOf(row.ext, row.size, row);
    out.set(keyOf(t), {
      space: row.space_id,
      id: row.id,
      name: row.name,
      ext: row.ext,
      kind: type.kind,
      view: type.view,
      n: v ? v.n : row.n,
      pinned: t.version !== null,
      version: v ? v.id : row.version_id,
      size: v ? v.size : row.size,
      preview: thumb.state === "made",
      ...(thumb.state === "made" && thumb.w && thumb.h ? { w: thumb.w, h: thumb.h } : {}),
    });
  }
  return out;
}

/* ---------- A cached page ----------

   A page is cached under its section's number (public.ts), which a Drive
   change does not move. So a page that shows Drive files carries, in
   `STAMP`, what it asked for and what it showed: a cached copy is served
   only while the same files read the same, one batch of D1 a visit. */

/** The header a page's cached copy carries its stamp in; never sent to a visitor. */
export const STAMP = "x-doklin-drive";

const shownOf = (files: Map<string, PageFile>): string =>
  [...files.values()].map((f) => `${f.id}:${f.version}:${encodeURIComponent(f.name)}`).sort().join(",");

/** The stamp of a page that asked for `targets` and showed `files`; null when it names none. */
export function stampOf(targets: readonly PageTarget[], files: Map<string, PageFile>): string | null {
  if (targets.length === 0) return null;
  return `${targets.map(keyOf).join(",")} ${shownOf(files)}`;
}

/** Whether a cached page's stamp still holds. */
export async function stampHolds(db: D1Database, spaces: readonly string[], stamp: string): Promise<boolean> {
  const [asked, shown = ""] = stamp.split(" ");
  const targets = asked.split(",").map((k): PageTarget => {
    const [file, v] = k.split("|");
    return { file, version: v ? Number(v) : null };
  });
  return shownOf(await readPageFiles(db, spaces, targets)) === shown;
}

/* ---------- What a page's renderer asks ---------- */

/** What a Drive link on a page becomes: drawn as a chip in a sentence or as
 *  an embed alone in its paragraph, or its words when the page cannot show
 *  it. Null: no Drive link of this workspace. */
export type PageDriveLink = { chip(words: string): string; embed(words: string, title: string): string } | "words";

export function pageDrive(files: Map<string, PageFile>, host: string, workspace: string | null, pagePath: string): (href: string) => PageDriveLink | null {
  return (href) => {
    const t = targetOf(href, host, workspace);
    if (!t) return null;
    const f = files.get(keyOf(t));
    if (!f) return "words";
    return { chip: (words) => chipHtml(f, words || f.name, pagePath), embed: (words, title) => embedHtml(f, words, title, pagePath) };
  };
}

/* ---------- Drawing ---------- */

/** Where a page serves a file: under the page, so it lives and goes with it. */
function addresses(f: PageFile, pagePath: string): { bytes: string; download: string; preview: string } {
  const base = pagePath === "/" ? "" : pagePath;
  const bytes = `${base}/f/${f.id}/${f.n}/${encodeURIComponent(f.name)}`;
  return { bytes, download: `${bytes}?download`, preview: `${base}/p/${f.id}/${f.n}` };
}

function icon(kind: DriveKind): string {
  return `<svg class="dk-drive-ic" viewBox="0 0 16 16" width="16" height="16" aria-hidden="true"><path d="${DRIVE_ICON_PATHS[noteKindIcon(kind)]}"/></svg>`;
}

const versionTag = (f: PageFile): string => (f.pinned ? ` <span class="dk-drive-v">${escapeHtml(pinnedMark(f.n))}</span>` : "");

/** A file in a sentence: a link that opens it, marked with its kind. */
export function chipHtml(f: PageFile, words: string, pagePath: string): string {
  const at = addresses(f, pagePath);
  const href = f.view === "none" ? at.download : at.bytes;
  return `<a class="dk-drive-chip k-${f.kind}" href="${escapeHtml(href)}">${icon(f.kind)}${escapeHtml(words)}${versionTag(f)}</a>`;
}

/** A file alone in its paragraph: shown by what it is, else its card. */
export function embedHtml(f: PageFile, words: string, title: string, pagePath: string): string {
  const at = addresses(f, pagePath);
  const alt = escapeHtml(words || f.name);
  // Its own size, never wider than the column, at the part of it the note
  // was resized to: `zoom` scales a picture's own width as the app does.
  const ratio = ratioOf(title);
  const sized = (f.w && f.h ? ` width="${f.w}" height="${f.h}"` : "") + (ratio < 0.995 ? ` style="zoom:${ratio.toFixed(2)}"` : "");
  const fig = (cls: string, inner: string): string => `<figure class="dk-drive ${cls}">${inner}${f.pinned ? `<span class="dk-drive-v is-on">${escapeHtml(pinnedMark(f.n))}</span>` : ""}</figure>\n`;
  switch (f.view) {
    case "image":
    case "svg": {
      // A big picture is its larger thumbnail, and the whole one a click away.
      const src = f.view === "image" && f.preview && f.size > PAGE_PICTURE_BYTES ? at.preview : at.bytes;
      return fig("dk-drive-picture", `<a href="${escapeHtml(at.bytes)}"><img src="${escapeHtml(src)}" alt="${alt}"${sized} loading="lazy"></a>`);
    }
    case "preview":
      if (!f.preview) break;
      return fig("dk-drive-picture", `<a href="${escapeHtml(at.download)}"><img src="${escapeHtml(at.preview)}" alt="${alt}"${sized} loading="lazy"></a>`);
    case "video": {
      const poster = f.preview ? ` poster="${escapeHtml(at.preview)}"` : "";
      return fig("dk-drive-video", `<video controls playsinline preload="none"${poster}${sized} src="${escapeHtml(at.bytes)}" aria-label="${alt}"></video>`);
    }
    case "audio":
      return fig(
        "dk-drive-audio k-audio",
        `<span class="dk-drive-row">${icon("audio")}<span class="dk-drive-name">${escapeHtml(f.name)}</span></span><audio controls preload="none" src="${escapeHtml(at.bytes)}" aria-label="${alt}"></audio>`,
      );
    default:
      break;
  }
  return cardHtml(f, at, fig);
}

/** The file card: its kind's tile, its name, what it is and its size, Open
 *  (a PDF, in the browser's own viewer; an HTML file, as its page, under the
 *  Drive's sandbox) and Download. No person is named: a visitor is not in
 *  the workspace. */
function cardHtml(f: PageFile, at: ReturnType<typeof addresses>, fig: (cls: string, inner: string) => string): string {
  const ext = escapeHtml(f.ext.toUpperCase().slice(0, 5));
  const opens = f.view === "pdf" || f.view === "html";
  const open = opens ? `<a class="dk-drive-btn" href="${escapeHtml(at.bytes)}" target="_blank" rel="noopener">${OPEN}</a>` : "";
  return fig(
    `dk-drive-card k-${f.kind}`,
    `<span class="dk-drive-tile">${icon(f.kind)}<span class="dk-drive-ext">${ext}</span></span>` +
      `<span class="dk-drive-words"><span class="dk-drive-name">${escapeHtml(f.name)}</span><span class="dk-drive-line">${escapeHtml(`${kindWords(f.kind, f.ext)} · ${sayBytes(f.size)}`)}</span></span>` +
      `<span class="dk-drive-acts">${open}<a class="dk-drive-btn" href="${escapeHtml(at.download)}" download>${DOWNLOAD}</a></span>`,
  );
}

/* ---------- Serving ---------- */

/** What a request under a page asks for: `f/<id>/<n>/<name>` or `p/<id>/<n>`. */
export type PageFileRequest = { what: "bytes" | "preview"; file: string; n: number; download: boolean };

export function fileRequestOf(rest: readonly string[], url: URL): PageFileRequest | null {
  const what = rest[0] === "f" && rest.length === 4 ? "bytes" : rest[0] === "p" && rest.length === 3 ? "preview" : null;
  if (!what || !/^d-[a-f0-9]{12}$/.test(rest[1]) || !/^[1-9]\d{0,8}$/.test(rest[2])) return null;
  return { what, file: rest[1], n: Number(rest[2]), download: what === "bytes" && url.searchParams.has("download") };
}

type CacheLike = { match(key: string | Request): Promise<Response | undefined>; put(key: string, response: Response): Promise<void> };

const PUBLIC_FILE_HEADERS = {
  "cache-control": asStored("public, max-age=31536000, immutable"),
  "x-robots-tag": "noindex",
  vary: "",
};

function publicly(res: Response): Response {
  const headers = new Headers(res.headers);
  for (const [k, v] of Object.entries(PUBLIC_FILE_HEADERS)) {
    if (v === "") headers.delete(k);
    else headers.set(k, v);
  }
  return new Response(res.body, { status: res.status, headers });
}

/**
 * A file a page shows, as `fileRequestOf` names it: served only when the
 * page's note names it now, it is live in `spaces` (the page's section,
 * then Library), and `n` is the version the page shows of it.
 */
export async function servePageFile(
  env: import("./env").Env,
  request: Request,
  ctx: ExecutionContext | undefined,
  db: D1Database,
  spaces: readonly string[],
  asked: PageFileRequest,
  note: { md: string; host: string; workspace: string | null },
  cache: CacheLike | null,
): Promise<Response> {
  // The note names it as the newest, or pinned at this version.
  const named = driveTargetsIn(note.md, note.host, note.workspace).filter((t) => t.file === asked.file && (t.version === null || t.version === asked.n));
  if (named.length === 0) return notFoundPage();
  const shown = await readPageFiles(db, spaces, named);
  const file = [...shown.values()].find((f) => f.n === asked.n);
  if (!file) return notFoundPage();
  const version = await versionOf(db, { space: file.space, name: "" }, file.id, file.n);
  if (!version) return notFoundPage();
  if (asked.what === "preview") return publicly(await servePreview(env, file, version, true));

  // A version's bytes never change: kept at the edge by its own id.
  const key = `https://cache.doklin/drive/${version.id}${asked.download ? "?download" : ""}`;
  if (cache && request.method === "GET") {
    const hit = await cache.match(new Request(key, { headers: request.headers.has("range") ? { range: request.headers.get("range")! } : {} }));
    if (hit) return hit;
  }
  const res = publicly(await serveBytes(env, request, file, version, true, {}, asked.download));
  if (cache && request.method === "GET" && res.status === 200 && version.size <= EDGE_KEPT_BYTES) {
    const [mine, kept] = res.body ? res.body.tee() : [null, null];
    const put = cache.put(key, new Response(kept, { status: 200, headers: res.headers }));
    if (ctx) ctx.waitUntil(put);
    else await put;
    return new Response(mine, { status: 200, headers: res.headers });
  }
  return res;
}
