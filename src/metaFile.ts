// The entity meta file — one optional sidecar per document entity.
//
// A document entity is a stem: `notes.md`, its optional `notes.html`
// rendition, and an optional `notes.meta.jsonl` holding everything the
// entity owns that isn't the prose itself: comment-thread BODIES for both
// renditions, and table column widths. The typed-record format leaves room
// for more without another sidecar kind.
//
//   notes.md  +  notes.html  +  notes.meta.jsonl
//
// The file is JSON Lines — a header line, then ONE record per line. Sync
// merges it by its records, never as text (engine/src/sidecar.rs, the
// browser's mergeMeta in src/web/merge.ts): two people adding threads at
// once keep both. Records are sorted by (type, id) and serialized with a
// fixed key order, so two devices writing the same logical state produce
// the same bytes — the engine writes them the same way.
//
// Record types:
//   {"t":"hthread", id, anchor, comments}  — a rendition (html) thread,
//       exactly htmlComments.ts's HtmlThread.
//   {"t":"mthread", id, comments}          — a markdown thread's BODY.
//       The anchor stays in the markdown itself as `{==anchor==}{>>#id<<}`
//       — a bare CriticMarkup reference. Text-embedded anchors survive
//       edits, external editors, and content merges; only the
//       conversations move out of the prose.
//   {"t":"link", id, file}                 — a link to another document of
//       the workspace: `id` is the link's destination as the note writes
//       it (decoded, folded: `linkKey`, src/docLinks.ts), `file` the file
//       id it means. The link itself stays an ordinary markdown link in the
//       prose; the record only lets it find its file again after a rename
//       or a move. One record per destination.
//   {"t":"person", id, member}             — whom a mention means: `id` is
//       the name the document says after an `@`, folded (`foldName`,
//       src/docPeople.ts), `member` that person's member id. The mention
//       itself stays `@Maya Chen` in the prose, or in a comment's body; the
//       record only finds the person again after a rename, or when a second
//       person takes the name. One record per name, for the markdown and
//       every comment alike.
//   {"t":"tcols", id, cols}                — one table's column widths in
//       px (0 = auto). Unlike a thread this record has NO anchor in the
//       prose: its id is derived from the table's own shape (see
//       tableWidths.ts). Widths are a view preference, not content — worth
//       remembering, not worth writing a marker into someone's markdown
//       for — so identity is content-addressed and best-effort: a table
//       whose header row or column count changes outside the app simply
//       falls back to auto widths.
//   anything else                          — preserved verbatim (a newer
//       app version's records must survive a rewrite by this one).
//
// The DISK markdown is the hybrid form (markers only); the EDITOR keeps
// speaking the full inline form. expandMarkdown / extractMarkdown convert at
// the IO boundary, and a file the app wrote expands and extracts back to the
// same bytes.
//
// The iPhone writes the same bytes with a port of this file
// (ios/DoklinKit/Sources/DoklinKit/Comments/MetaFile.swift), both held to
// verify-harness/comments-fixture.json — change both.

import {
  CRITIC_BLOCK_RE,
  parseSpans,
  formatThreadSpans,
  type CommentEntry,
} from "./criticMarkup";
import { storedAnchor, type HtmlThread } from "./htmlComments";

export type MdThread = { id: string; comments: CommentEntry[] };

// One table's persisted column widths: `cols[i]` is column i's width in
// CSS px, 0 meaning "auto" (never resized). Dense — one slot per column —
// so the array's length doubles as a shape check against the live table.
export type TableCols = { id: string; cols: number[] };

// A link's file: `id` is the destination it is written with (`linkKey`),
// `file` the id of the file it means.
export type LinkRecord = { id: string; file: string };

// Whom a mention means: `id` is the name it says, folded (`foldName`,
// src/docPeople.ts), `member` the person's member id.
export type PersonRecord = { id: string; member: string };

// A record this app version doesn't understand, carried through rewrites.
// `sortId` is whatever `id` the line declared ("" when it had none).
export type ForeignRecord = { t: string; sortId: string; raw: string };

export type EntityMeta = {
  mthreads: MdThread[];
  hthreads: HtmlThread[];
  tcols: TableCols[];
  links: LinkRecord[];
  people: PersonRecord[];
  foreign: ForeignRecord[];
};

export const emptyMeta = (): EntityMeta => ({
  mthreads: [],
  hthreads: [],
  tcols: [],
  links: [],
  people: [],
  foreign: [],
});

const HEADER = `{"doklin":"meta","v":1}`;

// A document is a markdown file, an html file, or the pair: same stem, side
// by side ("notes.md" + "notes.html"), where the html is a generated
// *rendition* of the markdown and not a document of its own. The meta file is
// named by the shared stem.
export const MD_EXT_RE = /\.(md|markdown|mdown|mkd)$/i;
export const HTML_EXT_RE = /\.html$/i;
export const META_SUFFIX = ".meta.jsonl";

export const isHtmlPath = (p: string) => HTML_EXT_RE.test(p);
export const htmlSiblingOf = (mdPath: string) => mdPath.replace(MD_EXT_RE, "") + ".html";
export const mdSiblingOf = (htmlPath: string) => htmlPath.replace(HTML_EXT_RE, "") + ".md";

export const stemOf = (docPath: string) =>
  docPath.replace(MD_EXT_RE, "").replace(HTML_EXT_RE, "");

export const metaFileOf = (docPath: string) => stemOf(docPath) + META_SUFFIX;

// A note's custom view (docs/views.md) is a file beside it too, named by the
// same stem: `notes.view`. Mirrored by the engine (`VIEW_SUFFIX`,
// engine/src/view.rs) and the iPhone (`DocLinks.viewFile`): change all three.
export const VIEW_SUFFIX = ".view";
export const viewFileOf = (docPath: string) => stemOf(docPath) + VIEW_SUFFIX;

/** What ends the name of a file a document keeps beside its text — its
 *  sidecar or its view — or null for any other file. Such a file is never a
 *  row, a search hit or a link: it goes wherever its document goes. */
export const partSuffixOf = (path: string): string | null => {
  const name = path.slice(path.lastIndexOf("/") + 1).toLowerCase();
  for (const suffix of [META_SUFFIX, VIEW_SUFFIX]) if (name.length > suffix.length && name.endsWith(suffix)) return suffix;
  return null;
};
export const isDocumentPart = (path: string): boolean => partSuffixOf(path) !== null;

/* ---------- parse / serialize ---------- */

const isEntry = (value: unknown): value is CommentEntry => {
  const e = value as CommentEntry;
  return (
    !!e &&
    typeof e === "object" &&
    typeof e.author === "string" &&
    typeof e.at === "number" &&
    typeof e.body === "string"
  );
};

// A width array: finite, non-negative, integral px. Anything else (NaN from
// a bad merge, a negative from a hand edit) disqualifies the whole record —
// a partially-applied width set would render worse than none.
const isColWidths = (value: unknown): value is number[] =>
  Array.isArray(value) &&
  value.length > 0 &&
  value.every((n) => typeof n === "number" && Number.isFinite(n) && n >= 0);

// Tolerant parse: skip the header, skip malformed lines (a sync conflict marker or hand edit must never take every
// thread down with it), fold duplicate (type, id) pairs — first wins.
export function parseEntityMeta(raw: string): EntityMeta {
  const meta = emptyMeta();
  const seen = new Set<string>();
  for (const line of raw.split("\n")) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    let obj: unknown;
    try {
      obj = JSON.parse(trimmed);
    } catch {
      continue;
    }
    const r = obj as { t?: unknown; id?: unknown; doklin?: unknown } & Record<string, unknown>;
    if (!r || typeof r !== "object") continue;
    if (typeof r.doklin === "string") continue; // header line
    if (typeof r.t !== "string" || r.t === "") continue;
    const id = typeof r.id === "string" ? r.id : "";
    const key = `${r.t} ${id}`;
    if (seen.has(key)) continue;
    if (r.t === "mthread") {
      if (id === "" || !Array.isArray(r.comments) || !r.comments.every(isEntry)) continue;
      seen.add(key);
      meta.mthreads.push({ id, comments: r.comments as CommentEntry[] });
    } else if (r.t === "hthread") {
      const anchor = storedAnchor(r.anchor);
      if (id === "" || !anchor || !Array.isArray(r.comments) || !r.comments.every(isEntry)) continue;
      seen.add(key);
      meta.hthreads.push({ id, anchor, comments: r.comments as CommentEntry[] });
    } else if (r.t === "tcols") {
      if (id === "" || !isColWidths(r.cols)) continue;
      seen.add(key);
      meta.tcols.push({ id, cols: r.cols.map((n) => Math.round(n)) });
    } else if (r.t === "link") {
      if (id === "" || typeof r.file !== "string" || r.file === "") continue;
      seen.add(key);
      meta.links.push({ id, file: r.file });
    } else if (r.t === "person") {
      if (id === "" || typeof r.member !== "string" || r.member === "") continue;
      seen.add(key);
      meta.people.push({ id, member: r.member });
    } else {
      seen.add(key);
      meta.foreign.push({ t: r.t, sortId: id, raw: trimmed });
    }
  }
  return meta;
}

/** What the comment written in the second `at` (milliseconds) says, in the
 *  markdown thread `thread`: null when the sidecar holds no such comment. The
 *  engine finds one the same way (`comment_in`, engine/src/sidecar.rs):
 *  change both. */
export function commentIn(raw: string, thread: string, at: number): string | null {
  const second = Math.floor(at / 1000);
  const found = parseEntityMeta(raw).mthreads.find((t) => t.id === thread);
  return found?.comments.find((entry) => Math.floor(entry.at / 1000) === second)?.body ?? null;
}

// Fixed key order (insertion order survives JSON.stringify) so equal state
// serializes to equal bytes on every device.
const canonicalEntry = (e: CommentEntry): CommentEntry => {
  return { author: e.author, at: e.at, body: e.body };
};

export function serializeEntityMeta(meta: EntityMeta): string {
  type Row = { key: string; line: string };
  const rows: Row[] = [];
  for (const t of meta.hthreads) {
    rows.push({
      key: `hthread ${t.id}`,
      line: JSON.stringify({
        t: "hthread",
        id: t.id,
        anchor: storedAnchor(t.anchor),
        comments: t.comments.map(canonicalEntry),
      }),
    });
  }
  for (const t of meta.mthreads) {
    rows.push({
      key: `mthread ${t.id}`,
      line: JSON.stringify({
        t: "mthread",
        id: t.id,
        comments: t.comments.map(canonicalEntry),
      }),
    });
  }
  for (const t of meta.tcols) {
    rows.push({
      key: `tcols ${t.id}`,
      line: JSON.stringify({ t: "tcols", id: t.id, cols: t.cols }),
    });
  }
  for (const l of meta.links) {
    rows.push({
      key: `link ${l.id}`,
      line: JSON.stringify({ t: "link", id: l.id, file: l.file }),
    });
  }
  for (const p of meta.people) {
    rows.push({
      key: `person ${p.id}`,
      line: JSON.stringify({ t: "person", id: p.id, member: p.member }),
    });
  }
  for (const f of meta.foreign) {
    rows.push({ key: `${f.t} ${f.sortId} ${f.raw}`, line: f.raw });
  }
  rows.sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
  return [HEADER, ...rows.map((r) => r.line)].join("\n") + "\n";
}

/* ---------- add before, drop after ---------- */

// A sidecar (`mine`) with every record of another (`other`) it does not
// hold; of a record both have, its own. `mine` as it is when it lacks none.
// What a restored version is put beside: the old text finds every record it
// uses, and nothing the sidecar holds now is lost. Mirrored by the engine
// (`with_records_of`, engine/src/sidecar.rs): change both.
export function withRecordsOf(mine: string, other: string): string {
  const a = parseEntityMeta(mine);
  const b = parseEntityMeta(other);
  const missing = <T extends { id: string }>(have: T[], theirs: T[]): T[] => {
    const ids = new Set(have.map((x) => x.id));
    return theirs.filter((x) => !ids.has(x.id));
  };
  const foreignKey = (f: ForeignRecord) => `${f.t} ${f.sortId}`;
  const haveForeign = new Set(a.foreign.map(foreignKey));
  const extra: EntityMeta = {
    mthreads: missing(a.mthreads, b.mthreads),
    hthreads: missing(a.hthreads, b.hthreads),
    tcols: missing(a.tcols, b.tcols),
    links: missing(a.links, b.links),
    people: missing(a.people, b.people),
    foreign: b.foreign.filter((f) => !haveForeign.has(foreignKey(f))),
  };
  if (metaIsEmpty(extra)) return mine;
  return serializeEntityMeta({
    mthreads: [...a.mthreads, ...extra.mthreads],
    hthreads: [...a.hthreads, ...extra.hthreads],
    tcols: [...a.tcols, ...extra.tcols],
    links: [...a.links, ...extra.links],
    people: [...a.people, ...extra.people],
    foreign: [...a.foreign, ...extra.foreign],
  });
}

// What the sidecar holds while a save writes the text: every record of the
// sidecar it is becoming (`next`), and every record of the one on disk that
// `next` drops. Whichever text is on disk when a write fails or the app
// stops, the one there before or the new one, every record it uses is
// there. The save writes `next` itself once the text is down, which is when
// a record goes.
export const sidecarWhileWriting = (onDisk: string | null, next: string): string => (onDisk === null ? next : withRecordsOf(next, onDisk));

// Does this meta carry anything worth a file on disk?
export const metaIsEmpty = (meta: EntityMeta): boolean =>
  meta.mthreads.length === 0 &&
  meta.hthreads.length === 0 &&
  meta.tcols.length === 0 &&
  meta.links.length === 0 &&
  meta.people.length === 0 &&
  meta.foreign.length === 0;

/* ---------- entry / thread union (fold-ins) ---------- */

// An entry's identity for folding two copies of a thread: author+time
// (stable across body edits). First side wins the body.
const entryFoldKey = (e: CommentEntry): string => `${e.author}|${e.at}`;

function unionEntries(a: CommentEntry[], b: CommentEntry[]): CommentEntry[] {
  const have = new Set(a.map(entryFoldKey));
  const extra = b.filter((e) => !have.has(entryFoldKey(e)));
  extra.sort((x, y) => x.at - y.at);
  return [...a, ...extra];
}

/* ---------- expand / extract: the disk ⇄ editor boundary ---------- */

// A deterministic id derived from content: two machines looking at the same
// material mint the same id, so their independent rewrites of this file stay
// byte-identical. Salted by an occurrence index so identical material
// appearing twice in one document still gets two ids. FNV-1a, twice with
// different seeds — no async, no crypto dependency.
function fnv1a(s: string, seed: number): number {
  let h = seed >>> 0;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h >>> 0;
}

export function deriveId(material: string, index: number): string {
  const src = `${index} ${material}`;
  const id = (
    fnv1a(src, 0x811c9dc5).toString(36) + fnv1a(src, 0x01234567).toString(36)
  ).replace(/[^a-z0-9]/g, "");
  return (id + "000000").slice(0, 8);
}

// The id for a thread that arrived without one (hand-written CriticMarkup)
// — see extractMarkdown.
export const deriveThreadId = deriveId;

export type ExpandResult = {
  md: string;
  // Meta threads that found no marker in the markdown — kept, surfaced as
  // orphans in the rail, never silently dropped (same posture as html
  // threads whose anchor stopped resolving).
  orphanIds: string[];
};

// Disk → editor: re-inline each thread's body onto the FIRST run of its
// marker (later runs stay bare refs; the parser folds runs by id and the
// first run's entries win — matching the serializer's own multi-run shape).
// A marker whose id has no meta body is left alone: with entries inline it
// IS the body (a hand edit), and both present means both survive — entries
// union, inline side winning bodies.
export function expandMarkdown(md: string, mthreads: MdThread[]): ExpandResult {
  const bodies = new Map(mthreads.map((t) => [t.id, t.comments]));
  const rooted = new Set<string>();
  const re = new RegExp(CRITIC_BLOCK_RE.source, "g");
  const out = md.replace(re, (whole, anchor: string, spans: string) => {
    const parsed = parseSpans(spans);
    if (parsed.kind === "ref") {
      const meta = bodies.get(parsed.id);
      if (!rooted.has(parsed.id) && meta && meta.length > 0) {
        rooted.add(parsed.id);
        return `{==${anchor}==}${formatThreadSpans(parsed.id, meta)}`;
      }
      return whole;
    }
    if (parsed.id !== null) {
      const meta = bodies.get(parsed.id);
      if (rooted.has(parsed.id)) return whole; // a later full run; parser folds it
      rooted.add(parsed.id);
      if (meta && meta.length > 0) {
        return `{==${anchor}==}${formatThreadSpans(
          parsed.id,
          unionEntries(parsed.comments, meta),
        )}`;
      }
    }
    return whole;
  });
  const orphanIds = mthreads.filter((t) => !rooted.has(t.id)).map((t) => t.id);
  return { md: out, orphanIds };
}

// Every thread id a markdown document mentions (root runs and bare refs
// alike) — the live/orphan divider: a meta record whose id is absent here
// has lost its marker.
export function markerIds(md: string): Set<string> {
  const ids = new Set<string>();
  const re = new RegExp(CRITIC_BLOCK_RE.source, "g");
  let m: RegExpExecArray | null;
  while ((m = re.exec(md)) !== null) {
    const parsed = parseSpans(m[2]);
    if (parsed.id !== null) ids.add(parsed.id);
    if (re.lastIndex === m.index) re.lastIndex++;
  }
  return ids;
}

export type ExtractResult = { md: string; mthreads: MdThread[] };

// Editor → disk: move each thread's entries out to a record, leaving the
// bare `{==anchor==}{>>#id<<}` marker. First run of an id wins the record
// (the parser's own rule); every run flattens to a bare ref. Hand-written
// spans with no id get a deterministic content-derived one. A bare ref whose root
// never appears is left untouched and yields no record — its body, if any,
// lives in the meta file already.
export function extractMarkdown(fullMd: string): ExtractResult {
  // Pre-pass: every explicit id the document declares anywhere, so a derived
  // id can never collide with one that appears later on.
  const reserved = new Set<string>();
  {
    const scan = new RegExp(CRITIC_BLOCK_RE.source, "g");
    let m: RegExpExecArray | null;
    while ((m = scan.exec(fullMd)) !== null) {
      const parsed = parseSpans(m[2]);
      if (parsed.id !== null) reserved.add(parsed.id);
      if (scan.lastIndex === m.index) scan.lastIndex++;
    }
  }
  const records: MdThread[] = [];
  const seen = new Set<string>();
  let derivedSeq = 0;
  const re = new RegExp(CRITIC_BLOCK_RE.source, "g");
  const md = fullMd.replace(re, (whole, anchor: string, spans: string) => {
    const parsed = parseSpans(spans);
    if (parsed.kind === "ref") return whole;
    let id = parsed.id;
    if (id === null) {
      do {
        id = deriveThreadId(`${anchor} ${spans}`, derivedSeq++);
      } while (reserved.has(id));
      reserved.add(id);
    }
    if (!seen.has(id)) {
      seen.add(id);
      if (parsed.comments.length > 0) records.push({ id, comments: parsed.comments });
    }
    return `{==${anchor}==}{>>#${id}<<}`;
  });
  return { md, mthreads: records };
}
