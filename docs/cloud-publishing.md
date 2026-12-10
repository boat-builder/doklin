# Cloud publishing

Publishing = an entry in the manifest's `public` map (format and routes:
[cloud-worker/README.md](../cloud-worker/README.md)). Nothing is pushed; the
worker renders synced blobs on request. See also [cloud.md](cloud.md).

## The map

- An entry is `{file, title?, desc?, root?, by, at}`: the fileId of a document's file, its markdown, else its html. A rename or a move carries the page. Only a document has a page: a folder, a section, a picture or a PDF never does (`pageTarget`, `publishing.ts`; `queue_publish`, `unit.rs`).
- **A page lives as long as its file.** Every writer takes a file's pages out in the same write that removes the file, or moves them onto the document's other version when it keeps one (`Tx.remove`, `commit.ts`; `fold_public`, `unit.rs`). The worker refuses a manifest whose page names a file it does not hold, or one that is no document. A document made again at the same path, or restored, is public only once it is published again. With no `root` entry, `/` serves the landing page.
- Every surface says which pages a delete stops: the Mac and the iPhone in the question or the toast (the Mac's Undo publishes them again at the same addresses: `pagesGoing`, `App.tsx` ⇄ `Publishing.swift`, **change both**), the browser in its question, the worker's own removals in `unpublished`, and the CLI's `rm`.
- Offline publishing: the engine queues `public_ops` in its state and `fold_public` folds them into the next won CAS: the pages of files that are gone first, then the ops. An op whose document was deleted before it synced is dropped.
- Slug grammar `^[a-z0-9][a-z0-9-]{2,63}$` and reserved words live in `layout.ts`, `manifest.rs`, `src/cloud.ts` and the iPhone's `Publishing.swift`; the random-slug alphabet (8 of `abcdefghjkmnpqrstuvwxyz23456789`) in `manifest.rs` and `publishing.ts`. **Change all.** `app` is reserved for the browser version: every public address starts with a slug, so nothing is ever published under `/app`. Custom slugs are checked against the manifest locally; two devices racing one slug: the loser gets a suffix.
- Anyone who may write the manifest may publish: members always (from a browser too, `webPages.ts`), agents with `publish` — from any section their person can see, into that section's map. The rules an entry keeps are written once for the worker's own publishing (`publishing.ts`).
- `CloudStatus.public` = manifest + unsynced ops, of every section this Mac holds, by path.
- Each section has its own map. The page at `/` is chosen from the shared workspace's only; a space's map naming a `root` is refused.
- An owner can stop any page on the domain (`/api/pages`), but only a person in its section can open or re-publish its file.

## Addresses

- `/<slug>`, and nothing under it but `/<slug>/raw`. A document has at most the addresses of its own pages; `PublicMap.urlFor` is its first.
- `<stem>.html` beside a note is its rendition: framed by default, `?v=md` the markdown, `/raw` verbatim. html serves under `Content-Security-Policy: sandbox allow-scripts allow-popups`.

## Rendering (`cloud-worker/src/`)

`workspace.ts` (synced tree), `publicMap.ts` (where is it public), `pages.ts` (page from files), `render.ts` (HTML), `theme.ts` (app tokens and font faces, imported at build), `public.ts` (routing, cache), `static.ts` (landing, 404). They reuse the app's pure modules (`src/criticMarkup.ts`, `src/frontmatter.ts`, `src/metaFile.ts`, `src/docLinks.ts`, `src/drawingSvg.ts`) so a page cannot disagree with the app.

The files pages ask for — fonts, icons, `og.png`, `robots.txt`, the page's two modules (the flowchart one and the tables one) — are static assets in the web directory `scripts/bundle-worker.mjs` builds (`doklin-cloud-web/`; `og.png`, `robots.txt` and `_headers` from `cloud-worker/web/`). Cloudflare serves them without running the worker, so they cost none of the day's requests and a public page view is one request. An asset path that reaches the worker is a 404 without a bucket read. `_headers`: no path may match two `Cache-Control` rules (Cloudflare joins them with a comma).

- Comment markers stripped; thread bodies never leave the sidecar. From `<stem>.meta.jsonl` only table widths, under the app's table identity (`tableSignature` in `render.ts` ⇄ `src/tableWidths.ts`, byte-compatible), and link records are used.
- A table is drawn in a block of its own, `div.dk-table-block > div.dk-table-scroll > table`: the inner box scrolls it sideways, and the tables module (`cloud-worker/web/tables-entry.ts`) stands a copy of its header row in the block, outside that box, where the page's own layout sticks it to the top of the window. The row itself cannot stick: what is inside a box that scrolls sticks to that box. `body` is `overflow-x: clip`, never `hidden`, for the same reason. The class names are the module's too. A column's alignment is the `align` the renderer writes on each of its cells, and so is what a cell is drawn in: `data-colour`, or `data-striped`, from the table's colour comments as the app's editor reads them (`src/tableColour.ts`, imported; the comments are taken out of the cells, and out of the header's text a table is known by, the ones that say what a sheet keeps in view with them: a page freezes nothing). A table too wide is squeezed until each column is down to its longest word, then scrolls; a word is never broken to make a table fit. With scripts off a table is read without the copy; only a page with a table names the module.
- The frontmatter block is left off the page (`splitFrontmatter`, `src/frontmatter.ts`): only the body is rendered.
- A note's title is its file name, which the app draws above it, so the page draws its title (the entry's, else the file name) as an H1 above the body. A note that opens with an H1 of its own keeps that one alone, so nothing is said twice.
- ```` ```svg ```` drawings are drawn by the worker through the app's `sanitizeDrawing` (ids namespaced `dg<n>-` per page), so they show with scripts off; one that doesn't parse stays a code block. A ```` ```mermaid ```` flowchart stays a code block (`<pre data-dk-flowchart>`) until the flowchart module (`cloud-worker/web/flowchart-entry.ts`) draws it with the app's renderer (`src/flowchart/`); only a page with a flowchart names the module in a script tag. It is drawn in the reader's browser, never by the worker: one layout costs more processor time than the Free plan gives a request, so the worker imports `src/flowchart/kind.ts` and nothing else of the renderer. Any other kind of Mermaid diagram is a code block.
- Callouts (`> [!NOTE]`): a top-level quote whose first line is a marker alone is found before rendering (`markCallouts`: a renderer can't tell a quote's depth) and drawn as the app draws it, from `src/calloutTypes.ts`; its body is lexed again without the marker line, so a reference link defined outside a callout doesn't resolve inside one. The marker is left out of the description.
- Links (`linkResolver`, `pages.ts`): a link with a record goes by its file id, in the page's own section or Library, to that document's URL (`urlFor` order), a named one with its name now; a *Copy link* to a page of this workspace goes by its ids the same way (`src/pageLink.ts`). A document in any other section, like an unpublished one, is the link's words: a page is drawn from those two trees only, and cached under both. A link without a record goes by its path: relative targets resolve against the note's folder (`..` can't escape the section). Public target → its URL; unpublished → plain text; a relative image → its alt text (pictures stay on their device); other schemes, anchors, absolute paths — images on the web included — untouched.
- A note over 4 MB is refused. The manifest is read tolerantly: unknown fields never break a page, and a file outside `syncs`, or a page of one, reads as absent.
- Every page: `<meta name="robots" content="noindex">` + `x-robots-tag`. No access codes, web editor or web comments. OG image is one static PNG.

## What a page may do

HTML written into a note's markdown is drawn as written, on the origin the workspace's API answers on. What keeps it from acting is the page policy (`pagePolicy`, `public.ts`), not the renderer.

- Every page the worker draws — note, framed rendition, landing, 404 — is served under one `Content-Security-Policy`: `default-src 'none'`; `script-src` the full addresses of the page's two modules (`flowchart.js`, `tables.js`) and nothing else; `style-src 'unsafe-inline'` (the inline sheet, `<col style>`); pictures, media and frames from anywhere; `form-action 'none'`; `base-uri 'none'`. An html document keeps its `sandbox` instead, never both.
- No page carries an inline script, and none may: `script-src` has no hash, nonce or `'self'`. Browser code a page needs goes in one of its modules, built by `scripts/bundle-worker.mjs` from `cloud-worker/web/*-entry.ts`; a new one is a new address in `pagePolicy` and a new cache rule in `_headers`. `'self'` would let a note run any script the domain serves.
- The policy is set on the way out (`deliver`), never where a page is drawn: it names the request's origin, and the cache key names no host.
- Every answer of the worker's (`index.ts`) and every static file (`_headers`) is `X-Content-Type-Options: nosniff`, so a stored file is never loaded as a script or a stylesheet.
- The same origin answers signed-in browsers ([cloud-people-agents.md](cloud-people-agents.md) *A browser*), and their cookie goes with every request a page makes. A page reaching nothing with it rests on two lines of this policy: `default-src 'none'` (a page fetches nothing) and the `script-src` that names two files. Loosen either and a note can act as whoever is reading it.

## Cache

- `caches.default`, key `https://cache.doklin/<webTag>/<manifestEtag><pathname><search>`, a space's page `<etag>@<space>+<Library's etag>` since its links lead into Library too; 200s and 404s kept a day; browser gets `no-cache`. The web tag is in the key because a page names its modules by it: a deploy that changes one serves no cached page asking for one that is gone. A manifest change gives every URL a new key, so a page is never stale past one `head` (steady state: one head, one hit).
