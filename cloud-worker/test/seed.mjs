// A small synced workspace with something of everything a public page can
// show, and a way to load it through the worker's own API (bind, blobs, the
// file list) — so the renderer tests in run.mjs and the browser harness in
// verify-harness/serve-worker.mjs walk the same site.
//
//   Home.md                          the root page; links to public, unpublished and external
//                                    targets, and pictures, which are their alt text
//   Projects/plan.md + plan.html     a note with an html rendition (the MD/HTML pill)
//   Projects/status.md               a note inside the published folder that links out of it
//   Projects/Roadmap/…               notes a folder deeper — one opens with a frontmatter
//                                    block, one with a plain rule
//   Ideas.md                         a note outside the folder, linked with ../; callouts,
//                                    and quotes that only look like them
//   Sizes.md + Sizes.meta.jsonl      a long table with stored column widths and columns
//                                    set to the middle and the right, then a long table
//                                    of sixteen columns: too wide for the page's column
//   Colours.md                       every table of verify-harness/table-colour-fixture.json,
//                                    which says what each of their cells is drawn in
//   Comments.md + Comments.meta.jsonl  comment markers in the text, bodies in the sidecar
//   Diagram.md                       a ```mermaid flowchart, a ```mermaid diagram of
//                                    another kind, and ```svg drawings (two
//                                    sharing a marker id, one that doesn't parse),
//                                    then HTML written into the markdown that would
//                                    act if its page let it: a script, a handler, a
//                                    javascript: link, a form and a <base>
//   Scratch.md                       synced, never published
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";

export const sha256 = (input) => createHash("sha256").update(input).digest("hex");
/** A content address: the first 16 hex characters of the sha256, the way the engine addresses blobs. */
export const blobHash = (bytes) => sha256(bytes).slice(0, 16);
/** A stable file id for a seeded path. */
export const fidOf = (path) => `f-${sha256(path).slice(0, 10)}`;

/** A 1×1 transparent PNG — what a workspace no longer syncs. */
export const PIXEL_PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==",
  "base64",
);

// The ids below are what src/tableWidths.ts's tableSignature + metaFile.ts's
// deriveId produce for this exact table (pinned in
// verify-harness/tablewidths.test.mjs too). The worker re-derives them from
// marked's tokens, so a drift on either side drops the widths — and fails
// the test.
/** Tables with colours, and what every reader of one draws each cell in:
 *  the app's editor and the iPhone's reader are held to the same file. */
export const COLOUR_CASES = JSON.parse(readFileSync(new URL("../../verify-harness/table-colour-fixture.json", import.meta.url), "utf8")).cases;

/** Rows in each of the two tables: more than a window shows at once. */
const TABLE_ROWS = 40;
export const WIDE_TABLE = `# Sizes

| Name | Role | Location |
| --- | :-: | --: |
| Ada | Engineer | London |
${Array.from({ length: TABLE_ROWS - 1 }, (_, i) => `| Person ${i + 2} | Role ${i + 2} | City ${i + 2} |`).join("\n")}

Sales by quarter.

| Quarter | ${Array.from({ length: 14 }, (_, c) => `Shop ${c + 1}`).join(" | ")} | What happened |
| :-- | ${Array.from({ length: 14 }, () => "--:").join(" | ")} | :-- |
${Array.from(
  { length: TABLE_ROWS },
  (_, i) =>
    `| Q${(i % 4) + 1} ${2016 + Math.floor(i / 4)} | ${Array.from({ length: 14 }, (_, c) => 1200 + i * 37 + c * 113).join(" | ")} | A quarter like the others, with a note long enough to take the room a note takes |`,
).join("\n")}
`;

/** path → content (a string, or bytes). */
export const SEED_FILES = {
  "Home.md": `# Home

Welcome. Read [the plan](./Projects/plan.md), the [status](./Projects/status.md) or a [scratch note](./Scratch.md); the [source](https://github.com/boat-builder/doklin) is public and [this page](#home) links to itself.

![a picture](./Projects/assets/pic.png) ![a missing picture](./Nope/none.png) ![a picture on the web](https://example.com/sky.png)
`,
  "Projects/plan.md": `# The plan

Ship it by June. See the [status](./status.md) and the [ideas](../Ideas.md).
`,
  "Projects/plan.html": `<!doctype html><html><head><meta charset="utf-8"><title>The plan</title></head><body><h1>The plan</h1><p id="rendered">Rendered by hand.</p><script>document.body.dataset.ran = "yes";</script></body></html>`,
  "Projects/status.md": `# Status

Where things stand. See [the plan](./plan.md) and [home](../Home.md).
`,
  "Projects/Roadmap/Ship the boat.md": `---
status: In progress
owner: Ada
tags: [hull]
---
The hull is done.
`,
  "Projects/Roadmap/Paint it.md": `After the hull.
`,
  "Projects/Roadmap/Launch.md": `---

We launched.
`,
  "Ideas.md": `# Ideas

A teleporter, or a jetpack.

> [!WARNING]
> Both need *fuel*.

> [!note]
> A marker in lowercase.

> [!NOTE] A title after the marker

- In a list:

  > [!TIP]
  > a quote in a list stays a quote
`,
  "Sizes.md": WIDE_TABLE,
  "Sizes.meta.jsonl": '{"doklin":"meta","v":1}\n{"t":"tcols","id":"yh4epk11","cols":[260,0,140]}\n',
  "Colours.md": `# Colours\n\n${COLOUR_CASES.map((one) => one.markdown).join("\n\nAnother.\n\n")}\n`,
  "Comments.md": `# Comments

A sentence with {==a highlighted phrase==}{>>#plain1<<} and more after it.
`,
  "Comments.meta.jsonl":
    '{"doklin":"meta","v":1}\n{"t":"mthread","id":"plain1","comments":[{"author":"Ada","at":1757000000000,"body":"Say it plainer."}]}\n',
  "Diagram.md": `# Flow

\`\`\`mermaid
flowchart LR
  A[Write] --> B[Publish]
\`\`\`

Words after the diagram.

\`\`\`mermaid
sequenceDiagram
  Ada->>Ben: A kind Doklin does not draw
\`\`\`

\`\`\`svg
<svg viewBox="0 0 760 80" role="img" aria-label="One drawing">
<defs><marker id="arrow" viewBox="0 0 10 10" refX="9" refY="5"><path d="M0 0L10 5L0 10z" fill="var(--dg-rule)"/></marker></defs>
<script>alert(1)</script>
<line x1="24" y1="40" x2="200" y2="40" stroke="var(--dg-rule)" marker-end="url(#arrow)" onclick="alert(2)"/>
</svg>
\`\`\`

\`\`\`svg
<svg viewBox="0 0 760 80" role="img" aria-label="Another drawing">
<defs><marker id="arrow" viewBox="0 0 10 10" refX="9" refY="5"><path d="M0 0L10 5L0 10z" fill="var(--dg-accent)"/></marker></defs>
<line x1="24" y1="40" x2="200" y2="40" stroke="var(--dg-accent)" marker-end="url(#arrow)"/>
</svg>
\`\`\`

\`\`\`svg
<svg viewBox="0 0 760 80"><g></svg>
\`\`\`

<div id="written-in">
<script>document.documentElement.dataset.ran = "a script";</script>
<img src="/written-in.png" alt="" onerror="document.documentElement.dataset.ran = 'a handler'">
<a id="written-link" href="javascript:void(document.documentElement.dataset.ran = 'a link')">a link</a>
<form id="written-form" action="/written-in" method="post"><button>Send</button></form>
<base href="https://example.com/">
</div>
`,
  "Scratch.md": `# Scratch

Not public.
`,
};

/** Who wrote and published the seed: a member id, as every `by` is. */
export const SEED_BY = "m-5eed0001";

/** The public map over those files. */
export const SEED_PUBLIC = {
  home: { file: fidOf("Home.md"), root: true, by: SEED_BY, at: 1757000000000 },
  plan: { file: fidOf("Projects/plan.md"), by: SEED_BY, at: 1757000001000 },
  status: { file: fidOf("Projects/status.md"), title: "Status", desc: "Where things stand", by: SEED_BY, at: 1757000002000 },
  ship: { file: fidOf("Projects/Roadmap/Ship the boat.md"), by: SEED_BY, at: 1757000003000 },
  launch: { file: fidOf("Projects/Roadmap/Launch.md"), by: SEED_BY, at: 1757000003000 },
  ideas: { file: fidOf("Ideas.md"), by: SEED_BY, at: 1757000003000 },
  sizes: { file: fidOf("Sizes.md"), by: SEED_BY, at: 1757000003000 },
  colours: { file: fidOf("Colours.md"), by: SEED_BY, at: 1757000003000 },
  comments: { file: fidOf("Comments.md"), by: SEED_BY, at: 1757000003000 },
  diagram: { file: fidOf("Diagram.md"), by: SEED_BY, at: 1757000003000 },
};

/* ---------- Notes in custom views ----------

   A workspace of its own for public pages of notes drawn in a view
   (docs/views.md): the worker's tests publish it, and
   `verify-harness/serve-worker.mjs --seed views` serves it for
   drive-public-views.mjs. A note whose view makes tabs, sections that open
   and close, and values of a table and a list; one whose view Doklin
   cannot read; one with none. */

export const VIEW_NOTE = `Ship the new onboarding to every workspace by March.

<!-- part: stats -->
- 42%
- 60%
  - the target
- nine weeks to launch, counted from the first of December

<!-- part: plan -->
## Plan

### Build

Rebuild the first-run screens.

### Test

Run it with 200 new workspaces.

## Sign-ups by week

<!-- part: weekly -->
| Week | Sign-ups |
| --- | --- |
| One | 120 |
| Two | 1,240 |
| Three | n/a |

<!-- part: faq -->
## Questions

### Who decides the launch date?

The product lead.

### What if the test shows no gain?

We keep today's flow.
`;

export const VIEW_FILE = `<view>
<!-- The plan's steps as tabs, the questions closed until opened, the numbers as bars. -->
<style>
.note .stats li { font-weight: 600; }
.note .plan h3 { color: rgb(200, 0, 0); }
.note .weekly td { background: linear-gradient(to right, rgba(0, 128, 0, 0.2) calc(var(--n, 0) / var(--max, 1) * 100%), transparent 0); }
@keyframes rise { from { opacity: 0; } to { opacity: 1; } }
.note .faq { animation: rise 0.2s; }
</style>
<tabs for="section.plan"/>
<toggle for="section.faq section" start="closed"/>
<values for=".weekly"/>
<values for=".stats"/>
</view>
`;

export const VIEW_SEED_FILES = {
  "Directory.md": readFileSync(new URL("../../verify-harness/rich.md", import.meta.url), "utf8"),
  "Directory.view": readFileSync(new URL("../../verify-harness/rich.view", import.meta.url), "utf8"),
  "Launch plan.md": VIEW_NOTE,
  "Launch plan.view": VIEW_FILE,
  "Unread view.md": "Words of a note whose view Doklin cannot read.\n",
  "Unread view.view": '<view v="2"></view>\n',
  "Plain.md": "# Plain\n\nNo view here.\n",
};

export const VIEW_SEED_PUBLIC = {
  directory: { file: fidOf("Directory.md"), by: SEED_BY, at: 1757000004000 },
  plan: { file: fidOf("Launch plan.md"), by: SEED_BY, at: 1757000004000 },
  unread: { file: fidOf("Unread view.md"), by: SEED_BY, at: 1757000004000 },
  plain: { file: fidOf("Plain.md"), by: SEED_BY, at: 1757000004000 },
};

const contentTypeOf = (path) =>
  path.endsWith(".html") ? "text/html" : path.endsWith(".jsonl") ? "application/jsonl" : path.endsWith(".view") ? "text/plain" : "text/markdown";

/** The list's files, by id, plus the blobs to upload for them. */
export function seedManifestFiles(files = SEED_FILES) {
  const entries = {};
  const blobs = [];
  let i = 0;
  for (const [path, content] of Object.entries(files)) {
    const bytes = typeof content === "string" ? Buffer.from(content, "utf8") : content;
    const fid = fidOf(path);
    const hash = blobHash(bytes);
    entries[fid] = { path, rev: 1, hash, size: bytes.length, mtime: 1757000000000 + i * 60000, by: SEED_BY };
    blobs.push({ fid, hash, bytes, contentType: contentTypeOf(path) });
    i += 1;
  }
  return { entries, blobs };
}

/* ---------- A section's file list, as a test or a harness syncs it ---------- */

/** Keys in order, so two objects that say the same thing print the same. */
const canonical = (v) =>
  v === null || typeof v !== "object"
    ? JSON.stringify(v)
    : Array.isArray(v)
      ? `[${v.map(canonical).join(",")}]`
      : `{${Object.keys(v)
          .filter((k) => v[k] !== undefined)
          .sort()
          .map((k) => `${JSON.stringify(k)}:${canonical(v[k])}`)
          .join(",")}}`;
export const same = (a, b) => canonical(a) === canonical(b);

/**
 * A section's whole list as the worker has it — `GET <at>/files` from
 * nothing, every page — in a manifest's shape: `files` and `tombstones` by
 * id (a row's own number left off), `public`, `mounts`, `tags`, and the
 * number it is all current at as `seq`. A file's making is the domain's and
 * no change sends it: it is kept aside, in `made` by id (`{at, by}`).
 * `get(path)` answers the parsed body of a 200 and throws on anything else.
 * `at` is "/api", or "/api/spaces/<id>" for a space.
 */
export async function readList(get, at = "/api") {
  const list = { seq: 0, name: null, files: {}, tombstones: {}, public: {}, mounts: {}, tags: undefined, made: {} };
  let after = null;
  for (;;) {
    const page = await get(`${at}/files?since=0${after ? `&after=${encodeURIComponent(after)}` : ""}`);
    for (const { id, seq: _seq, gone, to, hash, size, mtime, made, madeBy, ...row } of page.files) {
      if (made !== undefined) list.made[id] = { at: made, by: madeBy };
      if (gone === undefined) list.files[id] = { ...row, hash, size, ...(mtime === undefined ? {} : { mtime }) };
      else list.tombstones[id] = { path: row.path, rev: row.rev, ts: gone, by: row.by, ...(to === undefined ? {} : { to }) };
    }
    if (page.next) {
      after = page.next;
      continue;
    }
    list.seq = page.seq;
    list.name = page.name ?? null;
    list.public = page.pages ?? {};
    list.mounts = page.mounts ?? {};
    if (page.tags !== undefined) list.tags = page.tags ?? undefined;
    return list;
  }
}

/**
 * The change that makes the list `have` (as `readList` answers it) into
 * `want`, a manifest's shape: every file of `want` that is not as it is
 * now, every tombstone that is not, each over the row it is made to; a
 * file `want` names neither way goes, a revision on, signed by whoever
 * last changed it. Its pages, mounts and tags are sent when `want` says
 * them and they differ. `null` when nothing would change.
 */
export function changeFor(have, want, now = Date.now()) {
  const files = [];
  const baseOf = (id) =>
    have.files[id] ? { rev: have.files[id].rev, gone: false } : have.tombstones[id] ? { rev: have.tombstones[id].rev, gone: true } : null;
  for (const [id, f] of Object.entries(want.files ?? {})) {
    if (!same(have.files[id], f)) files.push({ id, base: baseOf(id), ...f });
  }
  for (const [id, t] of Object.entries(want.tombstones ?? {})) {
    if (want.files?.[id] || same(have.tombstones[id], t)) continue;
    const { ts, ...rest } = t;
    files.push({ id, base: baseOf(id), ...rest, gone: ts });
  }
  for (const [id, f] of Object.entries(have.files)) {
    if (want.files?.[id] || want.tombstones?.[id]) continue;
    files.push({ id, base: baseOf(id), path: f.path, rev: f.rev + 1, by: f.by, gone: now });
  }
  const body = { seen: have.seq, files };
  if (want.public !== undefined && !same(have.public, want.public)) body.pages = want.public;
  if (want.mounts !== undefined && !same(have.mounts, want.mounts)) body.mounts = want.mounts;
  if (want.tags !== undefined && !same(have.tags ?? null, want.tags)) body.tags = want.tags;
  return files.length === 0 && Object.keys(body).length === 2 ? null : body;
}

/**
 * Load the seed through the worker's API, as the engine would: bind the
 * domain if it is free, upload every blob, then send the change that makes
 * the list the seed, over whatever it holds. `token` is a superadmin's
 * device sign-in — a bind is theirs. Answers the list's number after.
 */
export async function seedThroughApi(worker, env, { token, files = SEED_FILES, publicMap = SEED_PUBLIC, name = "Notes" } = {}) {
  const base = "https://notes.example.com";
  const call = (path, init = {}) =>
    worker.fetch(
      new Request(`${base}${path}`, {
        ...init,
        headers: { authorization: `Bearer ${token}`, "x-doklin-device": "d-seed", "x-doklin-client": "0.0.0-seed", ...(init.headers ?? {}) },
      }),
      env,
    );
  const meta = await (await call("/api/meta")).json();
  if (!meta.workspace) {
    const bound = await call("/api/workspace", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name, deviceName: "Sherin's MacBook Pro" }),
    });
    if (bound.status !== 201) throw new Error(`bind failed: ${bound.status} ${await bound.text()}`);
  }
  const { entries, blobs } = seedManifestFiles(files);
  for (const b of blobs) {
    const res = await call(`/api/blobs/${b.fid}/${b.hash}`, { method: "PUT", headers: { "content-type": b.contentType }, body: b.bytes });
    if (res.status !== 200) throw new Error(`blob ${b.fid} failed: ${res.status}`);
  }
  const get = async (path) => {
    const res = await call(path);
    if (res.status !== 200) throw new Error(`${path}: ${res.status} ${await res.text()}`);
    return res.json();
  };
  const have = await readList(get);
  const change = changeFor(have, { files: entries, tombstones: {}, public: publicMap });
  if (!change) return have.seq;
  const put = await call("/api/files", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(change) });
  if (put.status !== 200) throw new Error(`the seed's change failed: ${put.status} ${await put.text()}`);
  return (await put.json()).seq;
}
