// The public surface — no auth, GET/HEAD only.
// Pages are resolved against a section's pages and rendered from synced
// blobs (pages.ts), through a cache keyed by that section's number. An
// address is one section's, by its row (`pages`, files.ts): the shared
// workspace's, or a space's:
//
//   GET /                        the root page when the map names one, else the landing page
//   GET /<slug>                  a published document (html rendition when it has one; ?v=md the markdown)
//   GET /<slug>/raw              the html rendition verbatim, sandboxed (what the framed page loads)
//   GET /<slug>/f/<id>/<n>/<name> a Drive file the page shows, version n (pageFiles.ts; `/f/…` for the root page)
//   GET /<slug>/p/<id>/<n>       its larger thumbnail
//
// The files pages ask for never reach the worker: Cloudflare serves them
// from the web directory deployed beside it (scripts/bundle-worker.mjs),
// free and uncounted —
//
//   /__web/<tag>/flowchart.js    the standalone flowchart module (immutable, content-tagged)
//   /__web/<tag>/tables.js       the standalone tables module (likewise)
//   /__web/<tag>/views.js        the standalone views module (likewise)
//   /__web/fonts/<file>          the font files the app bundles (theme.ts)
//   /og.png                      the site's static Open Graph image
//   robots.txt, favicon.ico, apple-touch-icon.png
//
// — so one of those paths that does reach it names nothing, and is a 404
// without a look at the workspace.
//
// Every page carries <meta name="robots" content="noindex">, and goes out
// under the page policy below.

import { WEB_TAG } from "./assets";
import type { Env } from "./env";
import { pageAt } from "./files";
import { RESERVED_SLUGS, SLUG_RE } from "./layout";
import { STAMP, fileRequestOf, servePageFile, stampHolds } from "./pageFiles";
import { driveSpacesOf, noteBody, notePage, rawRendition, type Linked } from "./pages";
import { PublicMap, type Page } from "./publicMap";
import { flowchartModulePath, tablesModulePath, viewsModulePath } from "./render";
import { landingPage, notFoundPage } from "./static";
import { spaceStore } from "./spaces";
import { dbOf, openWorkspace, type Workspace } from "./workspace";

/* ---------- The cache ----------

   A render is a handful of R2 reads.
   Rendered responses are kept in the Workers cache under a synthetic key
   that carries the section's number, so a change there gives every URL a
   new key: a page is never served stale past one read of the number, and
   old entries age out on their own. Steady state per public request: a
   read or two of D1, one cache hit. The visitor's browser is told no-cache all the same — the
   cache's day-long TTL is the worker's business, not the reader's. */

const CACHE_TTL_S = 86400;

type CacheLike = {
  match(key: string | Request): Promise<Response | undefined>;
  put(key: string, response: Response): Promise<void>;
};

/** The Workers cache when the runtime has one (a node harness has not). */
function cacheStore(): CacheLike | null {
  const c = (globalThis as { caches?: { default?: CacheLike } }).caches;
  return c?.default ?? null;
}

// The web tag rides in the key too: a cached page names its modules by it,
// and a deploy that changes one serves no page asking for one that is
// gone. A space's page links into Library as well as into its own
// section (pages.ts, `Linked`), so its key names both numbers.
const cacheKey = (ws: Workspace, shared: Workspace, url: URL): string =>
  `https://cache.doklin/${WEB_TAG}/${ws.seq}${ws.space ? `@${ws.space}+${shared.seq}` : ""}${url.pathname}${url.search}`;

const cacheable = (res: Response): boolean =>
  (res.status === 200 || res.status === 404) && !res.headers.has("set-cookie");

function withCacheControl(res: Response, value: string): Response {
  const headers = new Headers(res.headers);
  headers.set("cache-control", value);
  return new Response(res.body, { status: res.status, headers });
}

/* ---------- What a page may do ----------

   A note's markdown may carry HTML of its own, and its page draws that as
   written — on the address the workspace's API answers on. So every page the
   worker draws goes out under a policy that lets it show and never act. The
   scripts it runs are the page's three modules (flowcharts, tables, views), each
   named by its whole address (a policy has no other way to say "this path,
   on this domain"): a script, a handler or a `javascript:` link written
   into a note does nothing. A form
   posts nowhere, a <base> re-points nothing, nothing is fetched or embedded
   as a plugin. Styles stay open — the page's sheet is inline, and stored
   column widths are style attributes — and so do the
   pictures, media and frames a note shows from the web.

   The policy is set here, on the way out, and not where a page is drawn: it
   names the domain the request came to, and the cache keeps a page under a
   key that names none. An html document is not the worker's drawing: it
   brings its sandbox (pages.ts) and keeps it. */

const POLICY = "content-security-policy";

const pagePolicy = (origin: string): string =>
  [
    "default-src 'none'",
    `script-src ${origin}${flowchartModulePath(WEB_TAG)} ${origin}${tablesModulePath(WEB_TAG)} ${origin}${viewsModulePath(WEB_TAG)}`,
    "style-src 'unsafe-inline'",
    "img-src * data:",
    "media-src *",
    "font-src 'self'",
    "frame-src *",
    "form-action 'none'",
    "base-uri 'none'",
  ].join("; ");

/** A response on its way out: under the page policy unless it brought its own, and its headers alone for HEAD. */
function deliver(res: Response, request: Request, url: URL): Response {
  const headers = new Headers(res.headers);
  headers.delete(STAMP);
  if (!headers.has(POLICY)) headers.set(POLICY, pagePolicy(url.origin));
  return new Response(request.method === "HEAD" ? null : res.body, { status: res.status, headers });
}

/* ---------- Routing ---------- */

/** The web directory's files outside /__web/ (cloud-worker/web/). */
const WEB_FILES: ReadonlySet<string> = new Set(["/robots.txt", "/favicon.ico", "/apple-touch-icon.png", "/og.png"]);

export async function handlePublic(
  request: Request,
  env: Env,
  ctx: ExecutionContext | undefined,
  url: URL,
): Promise<Response> {
  const path = url.pathname;
  if (path.startsWith("/__web/") || WEB_FILES.has(path)) return deliver(notFoundPage(), request, url);

  const shared = await openWorkspace(env);
  if (!shared) return deliver(path === "/" ? landingPage(null) : notFoundPage(), request, url);
  const ws = await serving(env, shared, url);
  if (!ws) return deliver(notFoundPage(), request, url);

  // D1 is read only by what needs it: a page without Drive files, or the
  // landing page, is served from the cache as before.
  const db = (): Promise<D1Database> => dbOf(env);
  const cache = cacheStore();
  const segs = decodeSegments(url.pathname);
  // A Drive file a page shows: checked against the page each time, and
  // never kept under the page's key.
  const fileAt = segs === null ? -1 : FILE_ROUTES.has(segs[0] ?? "") ? 0 : FILE_ROUTES.has(segs[1] ?? "") ? 1 : -1;
  if (segs !== null && fileAt >= 0) return deliver(await pageFile(env, request, ctx, db, ws, shared, segs, fileAt, url, cache), request, url);

  const key = cacheKey(ws, shared, url);
  if (cache) {
    const hit = await cache.match(key);
    // A page that shows Drive files is served from the cache only while
    // they read as they did (pageFiles.ts, `STAMP`).
    const stamp = hit?.headers.get(STAMP) ?? null;
    if (hit && (stamp === null || (await stampHolds(await db(), driveSpacesOf(ws), stamp)))) {
      return deliver(withCacheControl(hit, "no-cache"), request, url);
    }
  }
  const res = await route(ws, shared, db, url);
  if (cache && cacheable(res)) {
    const put = cache.put(key, withCacheControl(res.clone(), `public, max-age=${CACHE_TTL_S}`));
    if (ctx) ctx.waitUntil(put);
    else await put;
  }
  return deliver(res, request, url);
}

/**
 * The workspace a path is served from. The shared one answers `/`, its own
 * addresses, and everything that could not be an address; an address it does
 * not hold is served from the space that holds it. Null when nobody holds it
 * — a 404 that is never cached, because no section it could be keyed by
 * changes when some space later takes the address. A deleted share keeps
 * its addresses, for the day it is restored, and answers at none of them.
 */
async function serving(env: Env, shared: Workspace, url: URL): Promise<Workspace | null> {
  let slug: string;
  try {
    slug = decodeURIComponent(url.pathname.split("/")[1] ?? "");
  } catch {
    return shared;
  }
  if (!SLUG_RE.test(slug) || RESERVED_SLUGS.has(slug)) return shared;
  const db = await dbOf(env);
  const at = await pageAt(db, slug);
  if (!at) return null;
  if (at.space === "") return shared;
  const live = await db.prepare("SELECT 1 FROM spaces WHERE id = ?1 AND deleted_at IS NULL").bind(at.space).first();
  return live ? openWorkspace(spaceStore(env, at.space), shared.name) : null;
}

/** The path's segments, percent-decoded; null when one is malformed or would create a segment of its own. */
function decodeSegments(pathname: string): string[] | null {
  const raw = pathname.split("/").slice(1);
  if (raw.length > 0 && raw[raw.length - 1] === "") raw.pop(); // a trailing slash
  const out: string[] = [];
  for (const seg of raw) {
    let decoded: string;
    try {
      decoded = decodeURIComponent(seg);
    } catch {
      return null;
    }
    if (decoded === "" || decoded === "." || decoded === ".." || /[/\\\0]/.test(decoded)) return null;
    out.push(decoded);
  }
  return out;
}

async function route(ws: Workspace, shared: Workspace, db: () => Promise<D1Database>, url: URL): Promise<Response> {
  const pub = await PublicMap.of(ws);
  const linked: Linked = {
    ws,
    pub,
    library: ws.space === "" ? null : { ws: shared, pub: await PublicMap.of(shared) },
    workspace: shared.record?.id ?? null,
    host: url.host.toLowerCase(),
    db,
  };
  const segs = decodeSegments(url.pathname);
  if (!segs) return notFoundPage();
  const view = url.searchParams.get("v") === "md" ? "md" : "auto";

  if (segs.length === 0) return pub.root ? pageResponse(linked, pub.root, [], url, view, true) : landingPage(ws.name);
  // The root page's own rendition: `/raw` is reserved, so it can't be a slug.
  if (segs.length === 1 && segs[0] === "raw") {
    const loc = pub.root ? await ws.file(pub.root.entry.file) : null;
    return loc ? rawRendition(ws, loc) : notFoundPage();
  }
  const page = pub.page(segs[0]);
  if (!page) return notFoundPage();
  return pageResponse(linked, page, segs.slice(1), url, view, false);
}

/** The two routes under a page that serve its Drive files: never a slug (SLUG_RE). */
const FILE_ROUTES: ReadonlySet<string> = new Set(["f", "p"]);

/** A Drive file the page at `segs` shows (`segs[at]` is `f` or `p`; `at` 0
 *  for the root page). Its 404 is the page's. */
async function pageFile(
  env: Env,
  request: Request,
  ctx: ExecutionContext | undefined,
  db: () => Promise<D1Database>,
  ws: Workspace,
  shared: Workspace,
  segs: string[],
  at: number,
  url: URL,
  cache: CacheLike | null,
): Promise<Response> {
  const asked = fileRequestOf(segs.slice(at), url);
  if (!asked) return notFoundPage();
  const pub = await PublicMap.of(ws);
  const page = at === 0 ? pub.root : pub.page(segs[0]);
  const loc = page ? await ws.file(page.entry.file) : null;
  const md = loc ? await noteBody(ws, loc) : null;
  if (md === null) return notFoundPage();
  const note = { md, host: url.host.toLowerCase(), workspace: shared.record?.id ?? null };
  return servePageFile(env, request, ctx, await db(), driveSpacesOf(ws), asked, note, cache);
}

/** A page at `/<slug>` (or at `/`, when it is the root page), plus whatever comes after. */
async function pageResponse(
  linked: Linked,
  page: Page,
  rest: string[],
  url: URL,
  view: "auto" | "md",
  atRoot: boolean,
): Promise<Response> {
  const { ws } = linked;
  const loc = await ws.file(page.entry.file);
  if (!loc) return notFoundPage();
  if (rest.length === 0) {
    return notePage(linked, loc, {
      url,
      pagePath: atRoot ? "/" : `/${page.slug}`,
      title: page.entry.title,
      desc: page.entry.desc,
      view,
    });
  }
  if (rest.length === 1 && rest[0] === "raw") return rawRendition(ws, loc);
  return notFoundPage();
}
