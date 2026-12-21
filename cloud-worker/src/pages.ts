// What a public URL resolves to, read from the synced tree and handed to the
// renderer: a note (its blob, frontmatter left off, comments stripped, widths
// and link records from its sidecar, links resolved against the public
// map, drawn in its custom view when it has one), or its html rendition
// framed or raw. Nothing else is served: a page
// shows one document (manifest.ts). public.ts decides which of these a
// request means; render.ts turns the result into HTML.

import { WEB_TAG } from "./assets";
import { fileOf } from "./files";
import { notFoundPage } from "./static";
import { STAMP, driveTargetsIn, pageDrive, readPageFiles, stampOf, type PageFile } from "./pageFiles";
import type { PublicMap } from "./publicMap";
import { deriveDescription, framedPageHtml, leadTitle, markdownHtml, notePageHtml, type LinkOutcome, type PageMeta } from "./render";
import { pageView } from "./viewPage";
import { basename, dirOf, htmlSiblingOf, isHtmlPath, isMarkdownPath, stemOf, type Located, type Workspace } from "./workspace";
import { stripComments } from "../../src/criticMarkup";
import { documentName, isNamedLink, linkKey, normalizePath } from "../../src/docLinks";
import { splitFrontmatter } from "../../src/frontmatter";
import { viewFileOf, type LinkRecord } from "../../src/metaFile";
import { pageLinkOf } from "../../src/pageLink";

const HTML_HEADERS = {
  "content-type": "text/html; charset=utf-8",
  "cache-control": "no-cache",
  "x-robots-tag": "noindex",
};

const html = (body: string, status = 200): Response => new Response(body, { status, headers: HTML_HEADERS });

/** What a page's links can lead to: the pages of its own section and of
 *  Library. A page is drawn from those two trees, and kept in the cache
 *  under their two lists' numbers (public.ts), so a document in any other section
 *  is a link's words, as an unpublished one is. */
export type Linked = {
  ws: Workspace;
  pub: PublicMap;
  /** Library's tree and map, for a page in another section; null for a page in Library. */
  library: { ws: Workspace; pub: PublicMap } | null;
  /** This workspace's id and the domain it answers on: a *Copy link* to one
   *  of its pages is followed like a link with a record. */
  workspace: string | null;
  host: string;
  /** Where the Drive files a page shows are read (pageFiles.ts). */
  db: () => Promise<D1Database>;
};

/** The Drive sections a page shows files from: its own, then Library, the
 *  two places it takes its links from. */
export const driveSpacesOf = (ws: Workspace): string[] => (ws.space === "" ? [""] : [ws.space, ""]);

export type NoteOptions = {
  url: URL;
  /** The canonical path of this page ("/" or "/<slug>"). */
  pagePath: string;
  /** The page's own title and description, when its publisher gave them. */
  title?: string;
  desc?: string;
  /** "md" forces the markdown rendering of a note that has an html rendition. */
  view: "auto" | "md";
};

/**
 * A published note. Leads with the html rendition when the workspace holds
 * one beside it (`<stem>.html`), the markdown otherwise or on ?v=md; an html
 * file published on its own is framed the same way, with no pill. A note
 * with a custom view (`<stem>.view`) Doklin can read is drawn in it, as the
 * apps draw it (viewPage.ts); with none, or one it cannot read, as a plain
 * page. A visitor has no switch between the two.
 */
export async function notePage(linked: Linked, loc: Located, o: NoteOptions): Promise<Response> {
  const { ws } = linked;
  const path = loc.file.path;
  const pageUrl = `${o.url.origin}${o.pagePath}`;
  const rawUrl = o.pagePath.endsWith("/") ? `${o.pagePath}raw` : `${o.pagePath}/raw`;
  const stemName = stemOf(basename(path)).replace(/\.html$/i, "");

  if (isHtmlPath(path)) {
    const meta: PageMeta = {
      title: o.title?.trim() || stemName,
      description: o.desc?.trim() || `${stemName} on ${o.url.hostname}`,
      hostname: o.url.hostname,
      pageUrl,
      ogType: "article",
    };
    return html(framedPageHtml({ meta, hasMd: false, rawUrl }));
  }
  if (!isMarkdownPath(path)) return notFoundPage();

  // The frontmatter is the business of agents and other tools, not of a
  // reader: a page leaves it off. Comments never leave the sidecar: only
  // their markers are in the file, and those go too.
  const text = await ws.text(loc);
  if (text === null) return notFoundPage();
  const body = bodyOf(text);
  const [sibling, viewFile] = await Promise.all([ws.fileAt(htmlSiblingOf(path)), ws.fileAt(viewFileOf(path))]);
  const hasHtml = sibling !== null;

  const lead = leadTitle(body);
  const title = o.title?.trim() || lead || stemName;
  const description = o.desc?.trim() || deriveDescription(body) || `${title} on ${o.url.hostname}`;
  const meta: PageMeta = { title, description, hostname: o.url.hostname, pageUrl, ogType: "article" };

  if (hasHtml && o.view !== "md") {
    return html(framedPageHtml({ meta, hasMd: true, rawUrl }));
  }

  const [sidecar, viewText] = await Promise.all([ws.meta(stemOf(path)), viewFile ? ws.text(viewFile) : null]);
  const view = viewText === null ? null : pageView(viewText, text, stemName);
  const { links, prepare } = linkResolver(linked, dirOf(path), sidecar?.links ?? []);
  const targets = driveTargetsIn(body, linked.host, linked.workspace);
  const files = targets.length === 0 ? new Map<string, PageFile>() : await readPageFiles(await linked.db(), driveSpacesOf(ws), targets);
  const drive = pageDrive(files, linked.host, linked.workspace, o.pagePath);
  const bodyHtml = await markdownHtml(body, { tcols: sidecar?.tcols ?? [], links, prepare, drive, view });
  // The name above a note in the app is its file's, so a note seldom opens
  // with a heading of its own: the page draws its title there instead. One
  // that does keeps its own, so the page never says it twice. In a view the
  // title is always there, first in the note, and is the page's own title
  // or the document's name, as in the apps.
  const heading = view ? o.title?.trim() || stemName : lead ? null : title;
  const res = html(notePageHtml({ meta, hasHtml, heading, bodyHtml, view, webTag: WEB_TAG }));
  const stamp = stampOf(targets, files);
  if (stamp !== null) res.headers.set(STAMP, stamp);
  return res;
}

/** The text a published note's page draws: its body, frontmatter and
 *  comment markers left off. Null for no note. */
export async function noteBody(ws: Workspace, loc: Located): Promise<string | null> {
  if (!isMarkdownPath(loc.file.path)) return null;
  const text = await ws.text(loc);
  return text === null ? null : bodyOf(text);
}

const bodyOf = (text: string): string => stripComments(splitFrontmatter(text).body);

/** Resolve a link written inside a note (`./plan.md`, `../x/y.md`) to a workspace path, or null when it isn't one. */
function relativeTarget(href: string, fromDir: string): { path: string; fragment: string } | null {
  let raw = href.trim();
  // Another scheme, a same-page anchor, a protocol-relative or a root-relative
  // URL: not a path in the workspace, left exactly as written.
  if (/^[a-z][a-z0-9+.-]*:/i.test(raw) || raw.startsWith("#") || raw.startsWith("/")) return null;
  const hash = raw.indexOf("#");
  const fragment = hash >= 0 ? raw.slice(hash) : "";
  if (hash >= 0) raw = raw.slice(0, hash);
  raw = raw.split("?")[0];
  if (!raw) return null;
  try {
    raw = decodeURIComponent(raw);
  } catch {
    // a malformed escape — take the path as written
  }
  const path = normalizePath(fromDir ? `${fromDir}/${raw}` : raw);
  if (path === "" || path === ".." || path.startsWith("../")) return null; // walks out of the workspace
  return { path, fragment };
}

/** Whether a file is a document: only a document has a page. */
const isDocumentFile = (loc: Located | null): loc is Located => loc !== null && (isMarkdownPath(loc.file.path) || isHtmlPath(loc.file.path));

/** What a section's links are looked up in, all at once (`prepare`). */
class Lookups {
  readonly byId = new Map<string, Located | null>();
  readonly byPath = new Map<string, Located | null>();

  constructor(private readonly ws: Workspace) {}

  async load(fids: readonly string[], paths: readonly string[]): Promise<void> {
    const ids = [...new Set(fids)];
    const found = await this.ws.section.rows(ids);
    for (const fid of ids) {
      const row = found.get(fid);
      this.byId.set(fid, row && !row.gone ? { fid, file: fileOf(row) } : null);
    }
    const asked = [...new Set(paths)];
    const at = await this.ws.index.atAll(asked);
    asked.forEach((p, i) => this.byPath.set(p.toLowerCase(), at[i]));
  }

  document(fid: string): Located | null {
    const loc = this.byId.get(fid) ?? null;
    return isDocumentFile(loc) ? loc : null;
  }

  at(path: string): Located | null {
    return this.byPath.get(path.toLowerCase()) ?? null;
  }
}

/** The paths a note linked without its extension could be, the way a wiki links. */
const noteNames = (path: string): string[] => ["md", "markdown", "mdown", "mkd"].map((ext) => `${path}.${ext}`);

/**
 * A link in a public page is rewritten to its document's page when it has
 * one, and dropped to its words otherwise. Anything that isn't a link to a
 * document is left alone.
 *
 * A link with a record (`link`, src/metaFile.ts) goes by its file id, never
 * by its path, and a named one shows its document's name now. So does a
 * *Copy link* to a page of this workspace, by the ids it carries: an
 * outsider is taken to the page, not to doklin.cc. A link without a record
 * goes by its path, inside this page's own section. Every document the
 * note's links name is looked up before any is drawn (`prepare`).
 */
function linkResolver(linked: Linked, fromDir: string, records: LinkRecord[]) {
  const { ws, pub, library } = linked;
  const own = new Lookups(ws);
  const shared = library ? new Lookups(library.ws) : null;
  const prepare = async (hrefs: readonly string[]): Promise<void> => {
    const fids: string[] = [];
    const paths: string[] = [];
    for (const href of hrefs) {
      const page = pageLinkOf(href);
      if (page) {
        fids.push(page.file);
        continue;
      }
      const key = linkKey(href);
      const record = key === null ? undefined : records.find((r) => r.id === key);
      if (key !== null && record) {
        fids.push(record.file);
        continue;
      }
      const target = relativeTarget(href, fromDir);
      if (target) paths.push(target.path, ...noteNames(target.path));
    }
    await Promise.all([own.load(fids, paths), shared ? shared.load(fids, []) : Promise.resolve()]);
  };
  const byId = (fid: string): { path: string; url: string | null } | null => {
    const mine = own.document(fid);
    if (mine) return { path: mine.file.path, url: pub.urlOf(mine.fid) };
    const theirs = shared?.document(fid) ?? null;
    return theirs && library ? { path: theirs.file.path, url: library.pub.urlOf(theirs.fid) } : null;
  };
  const links = (href: string, words: string): LinkOutcome => {
    const page = pageLinkOf(href);
    if (page) {
      if (page.domain !== linked.host || page.workspace === "" || page.workspace !== linked.workspace) return { kind: "keep" };
      const url = byId(page.file)?.url;
      return url ? { kind: "rewrite", href: url } : { kind: "text" };
    }
    const key = linkKey(href);
    const record = key === null ? undefined : records.find((r) => r.id === key);
    if (key !== null && record) {
      const found = byId(record.file);
      if (!found?.url) return { kind: "text" };
      const hash = href.indexOf("#");
      const named = isNamedLink(words, key) ? { words: documentName(found.path) } : {};
      return { kind: "rewrite", href: `${found.url}${hash >= 0 ? href.slice(hash) : ""}`, ...named };
    }
    const target = relativeTarget(href, fromDir);
    if (!target) return { kind: "keep" };
    // A note linked without its extension, the way a wiki does. Only a
    // document has a page: a link to a sidecar or a board's file is words.
    const exact = own.at(target.path);
    const file = isDocumentFile(exact) ? exact : (noteNames(target.path).map((p) => own.at(p)).find((e) => e !== null) ?? null);
    const url = file ? pub.urlOf(file.fid) : null;
    return url ? { kind: "rewrite", href: `${url}${target.fragment}` } : { kind: "text" };
  };
  return { links, prepare };
}

/* ---------- Renditions ---------- */

/** The html rendition a note keeps beside it (or an html file itself), byte for byte, sandboxed. */
export async function rawRendition(ws: Workspace, loc: Located): Promise<Response> {
  const path = loc.file.path;
  const rendition = isHtmlPath(path) ? loc : await ws.fileAt(htmlSiblingOf(path));
  if (!rendition) return notFoundPage();
  return htmlFile(ws, rendition);
}

/**
 * An html document served as itself: a note's rendition, or a published
 * html document's own. Under a sandbox, so its scripts run under an opaque
 * origin whether it is framed by the note's page or opened directly. Any other file is not served: a note's picture is its alt text
 * (render.ts), because pictures stay on the device that has them.
 */
async function htmlFile(ws: Workspace, loc: Located): Promise<Response> {
  if (!isHtmlPath(loc.file.path)) return notFoundPage();
  const obj = await ws.bytes(loc);
  if (!obj) return notFoundPage();
  return new Response(obj.body, {
    headers: {
      "content-type": "text/html; charset=utf-8",
      "content-length": String(obj.size),
      "cache-control": "no-cache",
      "x-robots-tag": "noindex",
      "content-security-policy": "sandbox allow-scripts allow-popups",
    },
  });
}
