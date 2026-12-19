// The Drive's file types: the one table. A file's type is its name's
// extension, never the uploader's word, and everything a client shows of it
// rides its row (`kind`, `view`): no client holds a copy of this.

import type { DriveKind, DriveView } from "./wire";

/** How a type's thumbnail is made: through the Images binding, or one frame
 *  through Media Transformations; `self`, the apps draw the file. Null: it
 *  has none (driveThumbs.ts). */
type Thumbnail = "images" | "media" | "self" | null;

type Type = {
  kind: DriveKind;
  view: DriveView;
  thumbnail: Thumbnail;
  /** What its bytes are served as. */
  mime: string;
};

const BYTES = "application/octet-stream";

const of = (kind: DriveKind, view: DriveView, thumbnail: Thumbnail, types: Record<string, string>): [string, Type][] =>
  Object.entries(types).map(([ext, mime]) => [ext, { kind, view, thumbnail, mime }]);

const TYPES: ReadonlyMap<string, Type> = new Map([
  ...of("image", "image", "images", {
    png: "image/png",
    jpg: "image/jpeg",
    jpeg: "image/jpeg",
    // An animated one moves in the viewer, and gets a still of its first frame.
    gif: "image/gif",
    webp: "image/webp",
  }),
  // What no browser draws: shown by its larger thumbnail, with Download.
  ...of("image", "preview", "images", { heic: "image/heic", heif: "image/heif", tif: "image/tiff", tiff: "image/tiff" }),
  ...of("image", "image", null, { avif: "image/avif", bmp: "image/bmp", ico: "image/x-icon" }),
  // Drawn as an <img>, never framed: a script in one would run as its reader.
  ...of("vector", "svg", "self", { svg: "image/svg+xml" }),
  ...of("pdf", "pdf", null, { pdf: "application/pdf" }),
  ...of("video", "video", "media", { mp4: "video/mp4", mov: "video/quicktime", webm: "video/webm" }),
  ...of("video", "none", null, { m4v: "video/x-m4v", avi: "video/x-msvideo", mkv: "video/x-matroska" }),
  // Played in place: the viewer's player, and a note's one-line player.
  ...of("audio", "audio", null, {
    mp3: "audio/mpeg",
    wav: "audio/wav",
    m4a: "audio/mp4",
    aac: "audio/aac",
    flac: "audio/flac",
    ogg: "audio/ogg",
  }),
  ...of("design", "none", null, {
    fig: BYTES,
    sketch: BYTES,
    psd: "image/vnd.adobe.photoshop",
    ai: "application/postscript",
    eps: "application/postscript",
    xd: BYTES,
    indd: BYTES,
  }),
  ...of("text", "none", null, {
    doc: "application/msword",
    docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    pages: "application/vnd.apple.pages",
    rtf: "application/rtf",
    txt: "text/plain; charset=utf-8",
    md: "text/markdown; charset=utf-8",
  }),
  // Its page, in a frame under the sandbox it is served under too
  // (driveBytes.ts): its scripts run under an origin that is nobody's.
  ...of("text", "html", null, { html: "text/html; charset=utf-8", htm: "text/html; charset=utf-8" }),
  ...of("sheet", "none", null, {
    xls: "application/vnd.ms-excel",
    xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    numbers: "application/vnd.apple.numbers",
    csv: "text/csv; charset=utf-8",
  }),
  ...of("slides", "none", null, {
    ppt: "application/vnd.ms-powerpoint",
    pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
    key: "application/vnd.apple.keynote",
  }),
  ...of("archive", "none", null, {
    zip: "application/zip",
    tar: "application/x-tar",
    gz: "application/gzip",
    "7z": "application/x-7z-compressed",
    rar: "application/vnd.rar",
    dmg: "application/x-apple-diskimage",
  }),
  ...of("font", "none", null, { ttf: "font/ttf", otf: "font/otf", woff: "font/woff", woff2: "font/woff2" }),
]);

/** Anything the table does not name: stored, shown by an icon, downloaded. */
const OTHER: Type = { kind: "file", view: "none", thumbnail: null, mime: BYTES };

/** A file's type: what follows its name's last dot, ASCII-lowercased, ""
 *  when there is none. A name is never only its extension: it has no
 *  leading dot (`validItemName`). */
export function extOf(name: string): string {
  const dot = name.lastIndexOf(".");
  return dot < 0 ? "" : name.slice(dot + 1).replace(/[A-Z]/g, (c) => c.toLowerCase());
}

/** What the table says of an extension. */
export const typeOf = (ext: string): Type => TYPES.get(ext) ?? OTHER;

/** Every kind a file can be, in the order the CLI's help says them. */
export const DRIVE_KINDS: readonly DriveKind[] = ["image", "vector", "pdf", "video", "audio", "design", "text", "sheet", "slides", "archive", "font", "file"];

/** The extensions of a kind, for a search that asks for it (`ext IN …`):
 *  `file`, which is whatever the table does not name, is every one of the
 *  table's that is not, with `not`. */
export function extsOf(kind: DriveKind): { exts: string[]; not: boolean } {
  if (kind === "file") return { exts: [...TYPES.keys()], not: true };
  return { exts: [...TYPES].filter(([, t]) => t.kind === kind).map(([ext]) => ext), not: false };
}
