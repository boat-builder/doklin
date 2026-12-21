#!/usr/bin/env node
// Bundle the cloud worker (cloud-worker/src, TypeScript) into ONE deployable
// JavaScript file, readable — people are asked to trust-deploy it — and build
// the web directory Cloudflare serves beside it as static assets: the files
// public pages ask for and the browser version of the app, answered without
// running the worker, so they cost none of the day's requests. It is
// doklin-cloud-web/, beside the worker file:
//
//   __web/<tag>/flowchart.js the standalone flowchart module (cloud-worker/web/flowchart-entry.ts)
//   __web/<tag>/tables.js    the standalone tables module (cloud-worker/web/tables-entry.ts)
//   __web/<tag>/views.js     the standalone views module (cloud-worker/web/views-entry.ts)
//   __web/fonts/<file>       the fonts src/styles/fonts.css names, from src/assets/fonts/
//   favicon.ico, apple-touch-icon.png   the app's own, from public/
//   og.png, robots.txt, _headers        from cloud-worker/web/
//   app.html                 the browser version's page, served at /app (app.html, src/web/)
//   app/assets/<name>-<hash> its scripts, styles and fonts: a new build is a new name
//   app/gate.js              what the page runs first (src/web/gate.js), as written
//   app/frame.html           the page an html document is shown in, served at /app/frame
//   app/island.html          the page a custom view's island is drawn in (public/island.html),
//                            served at /app/island
//
// The tag is a short content hash of the three modules, spliced into the
// worker (cloud-worker/src/assets.ts) so its pages ask for each module at
// the path this build wrote it to.
//
// The release workflow attaches both to every GitHub release —
// `doklin-cloud-worker.js` and `doklin-cloud-web.tar.gz`, which unpacks to the
// directory —
// giving the app's setup prompt and the update script stable URLs:
//
//   https://github.com/boat-builder/doklin/releases/latest/download/doklin-cloud-worker.js
//   https://github.com/boat-builder/doklin/releases/latest/download/doklin-cloud-web.tar.gz
//
// so an agent (or a person) deploys a domain with two downloads — no clone,
// no build step.
//
// A domain updates itself (cloud-worker/src/update.ts) from two more, written
// beside the worker file:
//
//   doklin-cloud-deploy.json  the release: its tag, WORKER_VERSION,
//                             compatibility date, cron and rate limits
//                             (wrangler.toml.example's), the web directory's
//                             _headers, and every file Cloudflare serves, each
//                             with its hash, size, Content-Type and where its
//                             base64 sits in
//   doklin-cloud-web.b64      every file's base64, one after another
//
// The hash and the Content-Type are wrangler's, so a domain whose worker
// wrangler deployed sends Cloudflare only the files that changed. Workers
// Free gives the worker 10 ms a request, so it only passes those bytes
// along: one file is one range of the .b64, piped to Cloudflare as it is.
//
//   node scripts/bundle-worker.mjs [outfile]   (default: cloud-worker/dist/doklin-cloud-worker.js;
//                                               doklin-cloud-web/ goes beside it)
//   node scripts/bundle-worker.mjs --no-app    a quick local build without the browser version
//                                              (/app answers 404)
//
// Prints the sizes, and fails the build past Cloudflare's free-plan cap of
// 3 MB compressed for the worker rather than letting the deploy be the first
// to notice.

import { build } from "vite";
import { fileURLToPath, pathToFileURL } from "node:url";
import path from "node:path";
import fs from "node:fs";
import zlib from "node:zlib";
import { createHash } from "node:crypto";
import { createBLAKE3 } from "hash-wasm";

const repoRoot = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const workerDir = path.join(repoRoot, "cloud-worker");

const GZIP_CEILING = 3 * 1024 * 1024;

/** The web directory's name, beside the worker file — wrangler.toml's
 *  `[assets] directory`, and what the release's archive unpacks to. */
export const WEB_DIR = "doklin-cloud-web";
/** The update's two files, beside it (cloud-worker/src/update.ts names them too: change both). */
export const DEPLOY_FILE = "doklin-cloud-deploy.json";
export const WEB_B64_FILE = "doklin-cloud-web.b64";

/** One lib-mode vite build, returned as the code of its single chunk. */
async function bundle(entry, fileName, plugins = []) {
  const out = await build({
    configFile: false,
    logLevel: "warn",
    plugins,
    define: { "process.env.NODE_ENV": JSON.stringify("production") },
    build: {
      write: false,
      minify: false,
      target: "es2022",
      lib: { entry, formats: ["es"], fileName },
      rollupOptions: { output: { inlineDynamicImports: true } },
    },
  });
  const result = Array.isArray(out) ? out[0] : out;
  if (!("output" in result)) throw new Error(`unexpected watcher from the ${fileName} build`);
  const chunk = result.output.find((o) => o.type === "chunk");
  if (!chunk) throw new Error(`the ${fileName} build produced no chunk`);
  const strays = result.output.filter((o) => o !== chunk);
  if (strays.length > 0) {
    throw new Error(
      `the ${fileName} build emitted extra files: ${strays.map((s) => s.fileName).join(", ")}`,
    );
  }
  return chunk.code;
}

// The standalone flowchart module (cloud-worker/web/flowchart-entry.ts): the
// app's flowchart renderer and the layout engine it uses, as one ES file.
async function buildFlowchartModule() {
  return bundle(path.join(workerDir, "web", "flowchart-entry.ts"), "flowchart");
}

// The standalone tables module (cloud-worker/web/tables-entry.ts): what keeps
// a table's header row in view on a public page, as one ES file.
async function buildTablesModule() {
  return bundle(path.join(workerDir, "web", "tables-entry.ts"), "tables");
}

// The standalone views module (cloud-worker/web/views-entry.ts): what lets a
// reader pick a tab or open a section of a note drawn in its custom view.
async function buildViewsModule() {
  return bundle(path.join(workerDir, "web", "views-entry.ts"), "views");
}

/**
 * The browser version of the app: the page at the repository's top
 * (app.html) and everything its script imports, built the way the Mac app's
 * frontend is — the same vite.config.ts, so the same plugins — and returned
 * instead of written. Every address in it starts with /app/, the one part of
 * a domain no public page can be under (`RESERVED_SLUGS`,
 * cloud-worker/src/layout.ts).
 */
async function buildApp() {
  const out = await build({
    configFile: path.join(repoRoot, "vite.config.ts"),
    root: repoRoot,
    base: "/app/",
    logLevel: "warn",
    // The Mac app's public files are its window's; the page names the two
    // icons it shows by the addresses the web directory already has.
    publicDir: false,
    build: { write: false, rollupOptions: { input: path.join(repoRoot, "app.html") } },
  });
  const result = Array.isArray(out) ? out[0] : out;
  if (!("output" in result)) throw new Error("unexpected watcher from the app build");
  const page = result.output.find((o) => o.fileName === "app.html");
  if (!page || page.type !== "asset") throw new Error("the app build produced no app.html");
  return {
    page: page.source,
    files: result.output.filter((o) => o !== page).map((o) => [o.fileName, o.type === "chunk" ? o.code : o.source]),
  };
}

/**
 * The font files src/styles/fonts.css names, as [family, file] — read with
 * the pattern cloud-worker/src/theme.ts rewrites, so every face a page
 * declares is a file this build copies. Two files of one name would land on
 * one path, so they are refused.
 */
function fontFiles() {
  const css = fs.readFileSync(path.join(repoRoot, "src", "styles", "fonts.css"), "utf8");
  const files = [...css.matchAll(/url\("\.\.\/assets\/fonts\/([a-z-]+)\/([^"]+)"\)/g)].map((m) => [m[1], m[2]]);
  if (files.length === 0) throw new Error("fonts.css names no font files");
  const names = new Set();
  for (const [, file] of files) {
    if (names.has(file)) throw new Error(`fonts.css names two fonts called ${file}`);
    names.add(file);
  }
  return files;
}

/**
 * Write the web directory to `dir` (emptied first) and return its tag: the
 * content hash of the page's modules, the flowchart module's bytes, then
 * the tables module's, then the views module's. `app: false` leaves the
 * browser version out.
 */
export async function buildWeb(dir, { app = true } = {}) {
  fs.rmSync(dir, { recursive: true, force: true });
  const put = (rel, bytes) => {
    const dest = path.join(dir, rel);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.writeFileSync(dest, bytes);
  };
  const copy = (rel, from) => put(rel, fs.readFileSync(from));

  const flowchart = await buildFlowchartModule();
  const tables = await buildTablesModule();
  const views = await buildViewsModule();
  const tag = createHash("sha256").update(flowchart).update(tables).update(views).digest("hex").slice(0, 12);
  put(`__web/${tag}/flowchart.js`, flowchart);
  put(`__web/${tag}/tables.js`, tables);
  put(`__web/${tag}/views.js`, views);
  for (const [family, file] of fontFiles()) {
    copy(`__web/fonts/${file}`, path.join(repoRoot, "src", "assets", "fonts", family, file));
  }
  copy("favicon.ico", path.join(repoRoot, "public", "favicon.ico"));
  copy("apple-touch-icon.png", path.join(repoRoot, "public", "apple-touch-icon.png"));
  for (const file of ["og.png", "robots.txt", "_headers"]) copy(file, path.join(workerDir, "web", file));
  if (app) {
    const built = await buildApp();
    // Cloudflare serves `app.html` at /app, `app/frame.html` at /app/frame
    // and `app/island.html` at /app/island.
    put("app.html", built.page);
    for (const [name, bytes] of built.files) put(`app/${name}`, bytes);
    copy("app/gate.js", path.join(repoRoot, "src", "web", "gate.js"));
    copy("app/frame.html", path.join(repoRoot, "src", "web", "frame.html"));
    copy("app/island.html", path.join(repoRoot, "public", "island.html"));
  }
  return tag;
}

// A rollup plugin that splices the web directory's tag into
// cloud-worker/src/assets.ts — how the checked-in "dev" becomes this build's.
function tagInjector(tag) {
  return {
    name: "doklin-inject-web-tag",
    transform(_code, id) {
      if (!id.replace(/\\/g, "/").endsWith("cloud-worker/src/assets.ts")) return undefined;
      return { code: `export const WEB_TAG = ${JSON.stringify(tag)};\n`, map: null };
    },
  };
}

/** The whole worker as one ES module string, its pages asking for the web directory tagged `tag`. */
export async function bundleWorker(tag) {
  return bundle(path.join(workerDir, "src", "index.ts"), "doklin-cloud-worker", [tagInjector(tag)]);
}

/** Content-Types by extension: the ones wrangler gives (the `mime`
 *  package), text with its charset as wrangler adds it. A file of any other
 *  kind fails the build rather than being served as nothing in particular. */
const CONTENT_TYPES = {
  html: "text/html; charset=utf-8",
  js: "text/javascript; charset=utf-8",
  mjs: "text/javascript; charset=utf-8",
  css: "text/css; charset=utf-8",
  txt: "text/plain; charset=utf-8",
  json: "application/json",
  map: "application/json",
  svg: "image/svg+xml",
  png: "image/png",
  jpg: "image/jpeg",
  webp: "image/webp",
  ico: "image/vnd.microsoft.icon",
  woff: "font/woff",
  woff2: "font/woff2",
  ttf: "font/ttf",
  otf: "font/otf",
  wasm: "application/wasm",
  // The PDF reader's own data (src/DriveViewerPdfjs.ts): its character
  // maps and the standard fonts it draws a PDF's unembedded text with.
  bcmap: "application/octet-stream",
  pfb: "application/octet-stream",
};

/** What Cloudflare is not sent as a file of the directory: wrangler's rule.
 *  `_headers` goes with the version instead. */
const NOT_FILES = new Set(["_headers", "_redirects", ".assetsignore"]);

/** The release's two update files (above), from the web directory and the
 *  worker as built. The rest of what a release says is parsed from its one
 *  source: wrangler.toml.example (cron, rate limits) and version.ts. */
export async function describeRelease(webDir, code) {
  const pkg = JSON.parse(fs.readFileSync(path.join(repoRoot, "package.json"), "utf8"));
  const version = fs.readFileSync(path.join(workerDir, "src", "version.ts"), "utf8");
  const toml = fs.readFileSync(path.join(workerDir, "wrangler.toml.example"), "utf8");
  const worker = Number(code.match(/^const WORKER_VERSION = (\d+);$/m)?.[1]);
  const compatibilityDate = version.match(/^export const COMPATIBILITY_DATE = "(\d{4}-\d{2}-\d{2})";$/m)?.[1];
  const crons = toml.match(/^crons = \[(.*)\]$/m)?.[1].split(",").map((c) => JSON.parse(c.trim()));
  const limits = [...toml.matchAll(/^\[\[ratelimits\]\]\nname = "([A-Z_]+)"\nnamespace_id = "(\d+)"\nsimple = \{ limit = (\d+), period = (\d+) \}$/gm)].map(
    (m) => ({ type: "ratelimit", name: m[1], namespace_id: m[2], simple: { limit: Number(m[3]), period: Number(m[4]) } }),
  );
  // The Drive's thumbnails: `[images]` and `[media]`, each one binding.
  const media = [...toml.matchAll(/^\[(images|media)\]\nbinding = "([A-Z_]+)"$/gm)].map((m) => ({ type: m[1], name: m[2] }));
  const bindings = [...media, ...limits];
  if (
    !worker ||
    !compatibilityDate ||
    !crons?.length ||
    limits.length !== (toml.match(/^\[\[ratelimits\]\]$/gm) ?? []).length ||
    limits.length === 0 ||
    media.length !== 2
  ) {
    throw new Error("the release's worker version, compatibility date, cron, rate limits or thumbnail bindings didn't parse");
  }

  const hasher = await createBLAKE3();
  const files = [];
  const parts = [];
  let at = 0;
  for (const [rel] of listFiles(webDir).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) {
    const name = rel.split(path.sep).join("/");
    if (NOT_FILES.has(name)) continue;
    const ext = path.extname(name).slice(1);
    const type = CONTENT_TYPES[ext.toLowerCase()];
    if (!type) throw new Error(`no Content-Type for ${name}: add its extension to CONTENT_TYPES`);
    const bytes = fs.readFileSync(path.join(webDir, rel));
    const b64 = bytes.toString("base64");
    const hash = hasher.init().update(b64).update(ext).digest("hex").slice(0, 32);
    files.push({ path: `/${name}`, hash, size: bytes.length, type, at, length: b64.length });
    parts.push(b64);
    at += b64.length;
  }
  const deploy = {
    tag: `v${pkg.version}`,
    worker,
    compatibilityDate,
    crons,
    bindings,
    headers: fs.readFileSync(path.join(webDir, "_headers"), "utf8"),
    files,
  };
  return { deploy, b64: parts.join("") };
}

/** Every file under `dir`, as [relative path, size]. */
function listFiles(dir, prefix = "") {
  return fs.readdirSync(path.join(dir, prefix), { withFileTypes: true }).flatMap((e) => {
    const rel = path.join(prefix, e.name);
    return e.isDirectory() ? listFiles(dir, rel) : [[rel, fs.statSync(path.join(dir, rel)).size]];
  });
}

// The command line: build, write, measure. Guarded so the harness can import
// buildWeb and bundleWorker without running a build at import time.
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const args = process.argv.slice(2);
  const withApp = !args.includes("--no-app");
  const outArg = args.find((a) => !a.startsWith("--"));
  const dest = path.resolve(outArg ?? path.join(workerDir, "dist", "doklin-cloud-worker.js"));
  const webDir = path.join(path.dirname(dest), WEB_DIR);

  const tag = await buildWeb(webDir, { app: withApp });
  const code = await bundleWorker(tag);
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  fs.writeFileSync(dest, code);
  const { deploy, b64 } = await describeRelease(webDir, code);
  fs.writeFileSync(path.join(path.dirname(dest), DEPLOY_FILE), JSON.stringify(deploy));
  fs.writeFileSync(path.join(path.dirname(dest), WEB_B64_FILE), b64);

  const version = code.match(/^const WORKER_VERSION = (\d+);$/m)?.[1];
  if (!version) throw new Error("WORKER_VERSION did not survive bundling in a parseable shape");
  const gz = zlib.gzipSync(Buffer.from(code)).length;
  const kb = (n) => (n / 1024).toFixed(0);
  const files = listFiles(webDir);
  const webBytes = files.reduce((n, [, size]) => n + size, 0);
  console.log(`wrote ${dest} (${kb(code.length)} KB, ${kb(gz)} KB gzipped, WORKER_VERSION ${version})`);
  console.log(`wrote ${webDir} (${files.length} files, ${kb(webBytes)} KB, tag ${tag})`);
  console.log(`wrote ${DEPLOY_FILE} (${deploy.files.length} files, ${deploy.tag}) and ${WEB_B64_FILE} (${kb(b64.length)} KB)`);
  if (gz > GZIP_CEILING) {
    console.error(
      `::error::the worker is ${kb(gz)} KB gzipped — over the ${kb(GZIP_CEILING)} KB free-plan ceiling`,
    );
    process.exit(1);
  }
}
