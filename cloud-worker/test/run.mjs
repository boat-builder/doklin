// Tests for the cloud worker — plain node, nothing deployed:
//
//   node cloud-worker/test/run.mjs
//
// The worker only touches R2 through the binding interface, so a small
// in-memory fake (etags, conditional puts, listings) is enough to exercise
// every route: the create-only put the binding rests on, the CAS races the
// sync protocol depends on, the validation that keeps a broken device from
// publishing garbage, and the wipe that frees a domain. The TypeScript
// sources are compiled in-process through vite, the way
// verify-harness/*.test.mjs compile the app's pure modules — or, with
//
//   node cloud-worker/test/run.mjs --bundle cloud-worker/dist/doklin-cloud-worker.js
//
// the same suite runs against a bundle scripts/bundle-worker.mjs wrote, with
// the web directory it wrote beside it served in front of the worker the way
// Cloudflare serves it (test/assets.mjs): the fonts, icons, og.png and the
// flowchart module then answer instead of 404ing.

import assert from "node:assert/strict";
import { createDecipheriv, createHash, hkdfSync, randomBytes } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import { gzipSync } from "node:zlib";
import { fileURLToPath, pathToFileURL } from "node:url";
import path from "node:path";
import { Lexer } from "marked";
import { build } from "vite";
import { withAssets } from "./assets.mjs";
import { FakeCache, FakeR2 } from "./fake-r2.mjs";
import { FakeD1, brokenD1, reads } from "./fake-d1.mjs";
import { COLOUR_CASES, PIXEL_PNG, SEED_FILES, SEED_PUBLIC, WIDE_TABLE, changeFor, fidOf, readList, same, seedThroughApi } from "./seed.mjs";

/* ---------- The worker under test: compiled from src/, or a bundle ---------- */

const workerDir = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const args = process.argv.slice(2);
const bundlePath = args.includes("--bundle") ? args[args.indexOf("--bundle") + 1] : undefined;
if (args.includes("--bundle") && !bundlePath) {
  console.error("--bundle needs a path");
  process.exit(2);
}
let worker;
/** The same worker as a module of its own: a second isolate, with the schema
 *  runner's per-isolate memory blank. `tag` only has to be new each time. */
let anotherIsolate;
/** The web directory beside the bundle (scripts/bundle-worker.mjs), or null for a source compile. */
const webDir = bundlePath ? path.join(path.dirname(path.resolve(bundlePath)), "doklin-cloud-web") : null;
/** The tag the worker's pages carry: the web directory's build of the page's modules, or "dev". */
const webTag = webDir ? (readdirSync(path.join(webDir, "__web")).find((d) => d !== "fonts") ?? "dev") : "dev";
if (bundlePath) {
  const href = pathToFileURL(path.resolve(bundlePath)).href;
  worker = withAssets((await import(href)).default, webDir);
  anotherIsolate = async (tag) => withAssets((await import(`${href}?isolate=${tag}`)).default, webDir);
  console.log(`testing the bundle at ${bundlePath}, its web directory in front`);
} else {
  const source = await compileWorker();
  ({ default: worker } = await import(source));
  anotherIsolate = async (tag) => (await import(`${source}${encodeURIComponent(`\n// isolate ${tag}`)}`)).default;
}

/** The worker compiled from src/, as a module to import; `plugins` change
 *  the sources on the way in. */
async function compileWorker(plugins = []) {
  const out = await build({
    configFile: false,
    logLevel: "warn",
    plugins,
    build: {
      write: false,
      target: "es2022",
      lib: { entry: path.join(workerDir, "src", "index.ts"), formats: ["es"], fileName: "worker" },
    },
  });
  const chunk = (Array.isArray(out) ? out[0] : out).output.find((o) => o.type === "chunk");
  return `data:text/javascript,${encodeURIComponent(chunk.code)}`;
}

/* ---------- Harness ---------- */

/** The domain's key: the env secret, which only ever trades for a sign-in. */
const KEY = "owner-secret-token";
/** Sherin's Mac — the superadmin's own device sign-in, which the "key" test
 *  below trades the key for. Every "an owner can do this" below stands on it. */
let OWNER;
const DEVICE = "d-macbook";
const OTHER_DEVICE = "d-imac";
const fake = new FakeR2();
const db = new FakeD1();
const env = { OWNER_TOKEN: KEY, DATA: fake, DB: db };

/** What a fully migrated database reports, and the tables it then holds. */
const D1_SCHEMA = 21;
const D1_TABLES = [
  "agent_codes",
  "agent_tokens",
  "agents",
  "cut_offs",
  "drive_comments",
  "drive_files",
  "drive_folders",
  "drive_guard",
  "drive_leftovers",
  "drive_links",
  "drive_mounts",
  "drive_parts",
  "drive_sections",
  "drive_seen",
  "drive_thumbs",
  "drive_uploads",
  "drive_versions",
  "files",
  "guard_fail",
  "invites",
  "leases",
  "links",
  "members",
  "meta",
  "mounts",
  "moves",
  "notifications",
  "pages",
  "presence",
  "push_devices",
  "removed_tokens",
  "search_at",
  "search_text",
  "sections",
  "settings",
  "space_members",
  "spaces",
  "spent_keys",
  "superadmin",
  "tags",
  "tokens",
  "usage",
  "worker_update",
  "worker_update_files",
];

/** The numbers of the two plans (cloud-worker/src/limits.ts), as the plan
 *  fixes them. `fleetToday`, `cutOffsToday` and `cutOffsWeek` are whatever
 *  was reported (`reported`). */
/** What the Drive takes until the superadmin sets it (limits.ts). */
const DRIVE_DEFAULTS = { maxFileBytes: 10_000_000_000, capBytes: 100_000_000_000, partBytes: 50_000_000 };
const FREE_LIMITS = {
  plan: "free",
  cap: 100_000,
  bulkPerSecond: 4,
  deviceBulk: 10_000,
  deviceCeiling: 15_000,
  fleetBulkWaits: 60_000,
  fleetSlow: 85_000,
  cliDaily: 5_000,
  manyNew: 200,
  drive: DRIVE_DEFAULTS,
};
const PAID_LIMITS = {
  plan: "paid",
  cap: null,
  bulkPerSecond: 20,
  deviceBulk: null,
  deviceCeiling: 200_000,
  fleetBulkWaits: null,
  fleetSlow: null,
  cliDaily: 50_000,
  manyNew: 200,
  drive: DRIVE_DEFAULTS,
};
/** `limits` without what was reported, and what was. */
const reported = ({ fleetToday, cutOffsToday, cutOffsWeek, ...plan }) => ({ plan, counts: { fleetToday, cutOffsToday, cutOffsWeek } });
const NOTHING_SAID = { fleetToday: null, cutOffsToday: null, cutOffsWeek: null };

/** The test database, failing every statement that matches `pattern` — what
 *  the best-effort parts of a request do when D1 errors past the sign-in. */
const failingPast = (pattern) => ({
  prepare(sql) {
    if (pattern.test(sql)) throw new Error("D1_ERROR: simulated");
    return db.prepare(sql);
  },
  batch: (statements) => db.batch(statements),
  exec: (sql) => db.exec(sql),
});

/** Trade a key for a device sign-in as the superadmin, `email`'s person. */
const recover = (key, body = {}, bindings = env, device = DEVICE) =>
  call("/api/auth/recover", { method: "POST", token: key, device, body, bindings });

const sha256 = (s) => createHash("sha256").update(s).digest("hex");
const blobHash = (content) => sha256(content).slice(0, 16);

// Alice's token, and the member id behind it. Not planted: the identity test
// below invites her and redeems the code, which is the only way one exists —
// so every "a member can do this" assertion in this file is standing on a
// credential the real routes minted.
let MEMBER;
let ALICE;
const DAY = 24 * 60 * 60 * 1000;
/** A code the way the app will mint one: 20 Crockford characters, shown with
 *  the prefix and the groups, hashed in its canonical form. */
const code = (body) => `dkln-${body.slice(0, 5)}-${body.slice(5, 10)}-${body.slice(10, 15)}-${body.slice(15)}`;
const ALICE_CODE = code("K7QM29XVR48TBHN3WGYD");
const BOB_CODE = code("2ZC4XJ8HP0RTVW5YNQ3M");

async function call(path, { method = "GET", token, device = DEVICE, body, headers = {}, bindings = env } = {}) {
  const init = { method, headers: { "x-doklin-client": "0.0.0-test", ...headers } };
  if (token) init.headers.authorization = `Bearer ${token}`;
  if (device) init.headers["x-doklin-device"] = device;
  if (body !== undefined) {
    if (typeof body === "string" || body instanceof ArrayBuffer || ArrayBuffer.isView(body)) {
      init.body = body;
    } else {
      init.body = JSON.stringify(body);
      init.headers["content-type"] ??= "application/json";
    }
  }
  const res = await worker.fetch(new Request(`https://notes.example.com${path}`, init), bindings);
  // Read the bytes, not the text: the version store round-trips gzip, and a
  // body decoded as UTF-8 could not be compared with what went in.
  const bytes = new Uint8Array(await res.arrayBuffer());
  const text = new TextDecoder().decode(bytes);
  let json = null;
  try {
    json = JSON.parse(text);
  } catch {
    // html or empty responses are fine
  }
  return { status: res.status, headers: res.headers, text, bytes, json };
}

let passed = 0;
const failures = [];
async function test(name, fn) {
  try {
    await fn();
    passed += 1;
    console.log(`ok   ${name}`);
  } catch (err) {
    failures.push({ name, err });
    console.error(`FAIL ${name}\n     ${err.message}`);
  }
}

/** A section's list in a manifest's shape: what `putList` makes it, and
 *  what `listNow` and `storedList` answer. `seq` is the number a test
 *  expects it at; nothing sends it. */
const manifest = (seq, files, extra = {}) => ({
  seq,
  files,
  tombstones: {},
  public: {},
  ...extra,
});
const fileEntry = (p, rev, seed) => ({
  path: p,
  rev,
  hash: blobHash(seed),
  size: 42,
  mtime: 1700000000000,
  // A member id — who changed it, not which Mac did.
  by: "m-1a2b3c4d",
});
/** Where a section's routes are: "" Library, else a space's id. */
const sectionAt = (space) => (space ? `/api/spaces/${space}` : "/api");
/** A section's whole list as `token`'s device reads it (seed.mjs, `readList`). */
const listNow = (token = OWNER, space = "", device = undefined) =>
  readList(async (p) => {
    const res = await call(p, { token, device });
    if (res.status !== 200) throw new Error(`${p}: ${res.status} ${res.text}`);
    return res.json;
  }, sectionAt(space));
/** Make a section's list `want` — a manifest's shape — the way a device
 *  does: read it, then send the change over what was read. `seen` and
 *  `over` stand in for an older reading: a device that lost a race. */
const putList = async (want, { token = OWNER, device = undefined, space = "", over } = {}) => {
  const have = over ?? (await listNow(token, space, device));
  return call(`${sectionAt(space)}/files`, { method: "POST", token, device, body: changeFor(have, want) ?? { seen: have.seq, files: [] } });
};
/** The number a section's list is at, as the database holds it. */
const seqNow = (space = "") => db.value("SELECT seq FROM sections WHERE space_id = ?", space);
/** Whether a section has a list: made with its space, gone with it. */
const sectionExists = (space) => db.value("SELECT 1 FROM sections WHERE space_id = ?", space) === 1;
/** A section's whole list as the database holds it — never the worker's own
 *  answer — in a manifest's shape. */
const storedList = (space = "") => {
  const head = db.rows("SELECT * FROM sections WHERE space_id = ?", space)[0];
  const list = { seq: head?.seq ?? 0, name: head?.name ?? null, files: {}, tombstones: {}, public: {}, mounts: {}, tags: head?.tags ? JSON.parse(head.tags) : undefined };
  for (const r of db.rows("SELECT * FROM files WHERE space_id = ? ORDER BY fid", space)) {
    if (r.gone) list.tombstones[r.fid] = { path: r.path, rev: r.rev, ts: r.gone_at, by: r.by_id, ...(r.to_space === null ? {} : { to: r.to_space }) };
    else list.files[r.fid] = { path: r.path, rev: r.rev, hash: r.hash, size: r.size, ...(r.mtime === null ? {} : { mtime: r.mtime }), by: r.by_id };
  }
  for (const p of db.rows("SELECT * FROM pages WHERE space_id = ? ORDER BY slug", space)) {
    list.public[p.slug] = { file: p.fid, ...(p.title === null ? {} : { title: p.title }), ...(p.desc === null ? {} : { desc: p.desc }), ...(p.root ? { root: true } : {}), by: p.by_id, at: p.at };
  }
  for (const m of db.rows("SELECT * FROM mounts WHERE space_id = ? ORDER BY id", space)) {
    list.mounts[m.id] = { dir: m.dir, rev: m.rev, by: m.by_id, ...(m.was === null ? {} : { was: m.was }) };
  }
  return list;
};

/** A share's id, as a device mints one. */
let shares = 0;
const shareId = () => `s-${(0x5a000000 + (shares += 1)).toString(16)}`;
/** The caller's own My files, made on first asking. */
const myFiles = async (token) => (await call("/api/spaces/private", { method: "PUT", token })).json.space;
/** Share a folder (or a document) — in the caller's My files unless `parent` says where. */
const share = async (token, { name, kind = "folder", members = [], parent, id = shareId() }) =>
  call("/api/spaces", { method: "POST", token, body: { id, kind, name, members, parent: parent ?? (await myFiles(token)).id } });

/* ---------- Tests ---------- */

let ws; // the binding, once made
let workerVersion;

// First, because the schema runner remembers a successful migration for the
// life of the isolate: the cold-start postures can only be seen before one.
await test("d1: no binding and a broken binding both still answer the probe", async () => {
  const none = await call("/api/meta", { token: KEY, bindings: { OWNER_TOKEN: KEY, DATA: fake } });
  assert.equal(none.status, 200, "a deployment whose binding did not take");
  assert.equal(none.json.d1, null);

  const bad = await call("/api/meta", { token: KEY, bindings: { OWNER_TOKEN: KEY, DATA: fake, DB: brokenD1() } });
  assert.equal(bad.status, 200, "a database deleted under a deployed worker is not an outage");
  assert.equal(bad.json.d1, null);
});

await test("d1: a fresh database migrates itself, once per isolate", async () => {
  assert.deepEqual(db.tables(), [], "nothing has touched it yet");
  db.queries.length = 0;

  const first = await call("/api/meta", { token: KEY });
  assert.equal(first.status, 200);
  assert.equal(first.json.d1, D1_SCHEMA, "the probe reports the schema version");
  assert.ok(db.queries.length > 0, "…and the probe is what ran the migration");
  assert.deepEqual(
    db.tables(),
    D1_TABLES,
    "people and the superadmin, who is here, what they hold, what they are told and which of their phones are, the credentials taken away, the keys spent, agents and theirs, the search mirror, the plan and what was spent today, the moves noted and the cut-offs reported, and the runner's own anchor",
  );
  assert.equal(db.value("SELECT schema_version FROM meta WHERE key = 'schema'"), D1_SCHEMA);
  assert.equal(db.rows("SELECT * FROM meta").length, 1, "one row, and re-running never adds another");

  db.queries.length = 0;
  const again = await call("/api/meta", { token: KEY });
  assert.equal(again.json.d1, D1_SCHEMA);
  // The migration never runs twice in an isolate.
  assert.deepEqual(db.queries, [], "a migrated isolate's probe asks the database nothing");
});

await test("d1: a database at schema 9 takes steps 10 to 17 — settings, usage, links, tags, notifications, push_devices, moves and cut_offs made, presence made again with until, spaces given where each sits and when it was deleted, everything else kept", async () => {
  const at9 = new FakeD1();
  const probe = (isolate) =>
    isolate.fetch(new Request("https://nine.example.com/api/meta", { headers: { authorization: `Bearer ${KEY}` } }), {
      OWNER_TOKEN: KEY,
      DATA: new FakeR2(),
      DB: at9,
    });
  // A database as schema 9 left it: every table step 9 makes, presence as it was then.
  assert.equal((await (await probe(await anotherIsolate("nine-a"))).json()).d1, D1_SCHEMA);
  at9.run("DROP TABLE settings");
  at9.run("DROP TABLE usage");
  at9.run("DROP TABLE links");
  at9.run("DROP TABLE tags");
  at9.run("DROP TABLE notifications");
  at9.run("DROP TABLE push_devices");
  at9.run("DROP TABLE presence");
  at9.run(
    "CREATE TABLE presence (device_id TEXT PRIMARY KEY, member_id TEXT, device_name TEXT NOT NULL, space_id TEXT NOT NULL DEFAULT '', path TEXT, ts INTEGER NOT NULL)",
  );
  at9.run("CREATE TABLE search_state (space_id TEXT PRIMARY KEY, etag TEXT NOT NULL, held TEXT NOT NULL)");
  at9.run("CREATE TABLE addresses (slug TEXT PRIMARY KEY, space_id TEXT NOT NULL)");
  at9.run("ALTER TABLE spaces ADD COLUMN etag TEXT NOT NULL DEFAULT ''");
  at9.run("ALTER TABLE search_text DROP COLUMN signature");
  at9.run("DROP INDEX spaces_by_parent");
  at9.run("ALTER TABLE spaces DROP COLUMN parent");
  at9.run("ALTER TABLE spaces DROP COLUMN deleted_at");
  at9.run("INSERT INTO spaces (id, kind, name, created_by, created_at, etag) VALUES ('s-00000009', 'folder', 'Kept', 'm-00000009', 1, 'e')");
  at9.run("UPDATE meta SET schema_version = 9 WHERE key = 'schema'");
  at9.run("INSERT INTO members (id, email, name, role, created_at) VALUES ('m-00000009', 'nine@example.com', 'Nine', 'owner', 1)");
  at9.run("INSERT INTO presence (device_id, member_id, device_name, ts) VALUES ('d-nine', 'm-00000009', 'Nine', ?)", Date.now());

  const after = await (await probe(await anotherIsolate("nine-b"))).json();
  assert.equal(after.d1, D1_SCHEMA, "the probe ran the steps");
  assert.deepEqual(at9.tables(), D1_TABLES);
  assert.ok(at9.rows("PRAGMA table_info(presence)").some((c) => c.name === "until" && c.notnull === 1), "presence says when a row lapses");
  assert.equal(at9.value("SELECT COUNT(*) FROM presence"), 0, "what the last beats wrote is the one thing dropped");
  assert.equal(at9.value("SELECT name FROM members WHERE id = 'm-00000009'"), "Nine", "everything else is as it was");
  assert.equal(at9.value("SELECT schema_version FROM meta WHERE key = 'schema'"), D1_SCHEMA);
  // A table that holds something gains its columns: its rows are kept, with nothing said in the new ones.
  assert.deepEqual(at9.rows("SELECT name, parent, deleted_at FROM spaces"), [{ name: "Kept", parent: null, deleted_at: null }]);
  // …and loses those of what the file lists were kept by before they moved into D1.
  assert.ok(!at9.rows("PRAGMA table_info(spaces)").some((c) => c.name === "etag"), "a space's manifest etag is gone");

  // A database whose columns were added by hand, its number left behind: the step looks first, and adds nothing twice.
  at9.run("UPDATE meta SET schema_version = 12 WHERE key = 'schema'");
  assert.equal((await (await probe(await anotherIsolate("nine-c"))).json()).d1, D1_SCHEMA);
  assert.equal(at9.rows("PRAGMA table_info(spaces)").filter((c) => c.name === "parent" || c.name === "deleted_at").length, 2);
});

await test("d1: a database at schema 15 moves what each mirror row was read from onto the row — nothing is read again, and the map of every row goes", async () => {
  const at15 = new FakeD1();
  const probe = (isolate) =>
    isolate.fetch(new Request("https://fifteen.example.com/api/meta", { headers: { authorization: `Bearer ${KEY}` } }), {
      OWNER_TOKEN: KEY,
      DATA: new FakeR2(),
      DB: at15,
    });
  assert.equal((await (await probe(await anotherIsolate("fifteen-a"))).json()).d1, D1_SCHEMA);
  // The mirror as schema 15 kept it: its rows, and one map per section of what each was read from.
  at15.run("CREATE TABLE search_state (space_id TEXT PRIMARY KEY, etag TEXT NOT NULL, held TEXT NOT NULL)");
  at15.run("CREATE TABLE addresses (slug TEXT PRIMARY KEY, space_id TEXT NOT NULL)");
  at15.run("ALTER TABLE spaces ADD COLUMN etag TEXT NOT NULL DEFAULT ''");
  at15.run("ALTER TABLE search_text DROP COLUMN signature");
  at15.run("UPDATE meta SET schema_version = 15 WHERE key = 'schema'");
  for (const [space, fid] of [["", "f-a"], ["", "f-b"], ["p-1", "f-c"], ["s-2", "f-d"]]) {
    at15.run("INSERT INTO search_text (space_id, fid, folded) VALUES (?, ?, ?)", space, fid, `text of ${fid}`);
  }
  at15.run("INSERT INTO search_state VALUES ('', 'e-shared', ?)", JSON.stringify({ "f-a": "r2.aa.", "f-b": "r2.bb.cc", "f-gone": "r2.zz." }));
  at15.run("INSERT INTO search_state VALUES ('p-1', 'e-mine', ?)", JSON.stringify({ "f-c": "r2.cc." }));
  at15.run("INSERT INTO search_state VALUES ('s-2', '', 'not a map')");

  assert.equal((await (await probe(await anotherIsolate("fifteen-b"))).json()).d1, D1_SCHEMA, "the probe ran the step");
  assert.deepEqual(
    at15.rows("SELECT space_id, fid, signature, folded FROM search_text ORDER BY space_id, fid"),
    [
      { space_id: "", fid: "f-a", signature: "r2.aa.", folded: "text of f-a" },
      { space_id: "", fid: "f-b", signature: "r2.bb.cc", folded: "text of f-b" },
      { space_id: "p-1", fid: "f-c", signature: "r2.cc.", folded: "text of f-c" },
      { space_id: "s-2", fid: "f-d", signature: null, folded: "text of f-d" },
    ],
    "each row says what it was read from; one a map couldn't say is read again",
  );
  assert.ok(!at15.tables().includes("search_state"), "the map of every row is gone, and so is where each mirror was: `search_at` says that now");

});

await test("key: the domain's key is no sign-in — it trades, once, for the superadmin's own device", async () => {
  const meta = await call("/api/meta", { token: KEY });
  assert.equal(meta.status, 200, "the probe answers it, so the app can tell a fresh domain from a bound one");
  assert.deepEqual(Object.keys(meta.json).sort(), ["d1", "version", "workspace"], "the key is nobody: no `you`, no people");
  for (const [path, method] of [
    ["/api/files", "GET"],
    ["/api/poll", "GET"],
    ["/api/workspace", "POST"],
    ["/api/auth/members", "GET"],
    ["/api/auth/invites", "POST"],
    ["/api/auth/devices/code", "POST"],
    ["/api/auth/session", "DELETE"],
    ["/api/admin/wipe", "POST"],
    ["/api/spaces", "GET"],
    ["/api/agent/me", "GET"],
  ]) {
    const res = await call(path, { method, token: KEY, body: method === "GET" ? undefined : {} });
    assert.equal(res.status, 403, `${method} ${path}`);
    assert.ok(/no sign-in/.test(res.json.error), `${method} ${path} says why`);
  }
  assert.equal((await call("/api/auth/recover", { token: KEY })).status, 405);

  // A trade names who is at the keyboard.
  assert.equal((await recover(KEY)).status, 400);
  assert.equal((await recover(KEY, { email: "not an address" })).status, 400);
  assert.equal(db.value("SELECT COUNT(*) FROM spent_keys"), 0, "a refused trade spends nothing");

  const traded = await recover(KEY, {
    email: " Sherin@Example.com ",
    name: "Sherin",
    deviceId: DEVICE,
    deviceName: "Sherin's MacBook Pro",
  });
  assert.equal(traded.status, 201);
  assert.equal(traded.json.token.length, 64, "a device's own token, like anybody's");
  assert.ok(/^t-[a-f0-9]{8}$/.test(traded.json.tokenId));
  assert.equal(traded.json.member.email, "sherin@example.com");
  assert.equal(traded.json.member.name, "Sherin");
  assert.equal(traded.json.member.role, "superadmin");
  assert.ok(traded.json.member.lastSeenAt > 0, "somebody has signed in as her");
  OWNER = traded.json.token;
  assert.equal(db.value("SELECT member_id FROM superadmin"), traded.json.member.id, "one row says who the superadmin is");
  assert.equal(db.value("SELECT role FROM members WHERE id = ?", traded.json.member.id), "owner", "…and her row is an owner's");
  assert.equal(db.value("SELECT hash FROM tokens"), sha256(OWNER), "only the hash is kept");

  // Once.
  assert.equal(db.value("SELECT hash FROM spent_keys"), sha256(KEY));
  const twice = await recover(KEY, { email: "sherin@example.com" });
  assert.equal(twice.status, 401);
  assert.equal(twice.json.code, "key_spent");
  assert.equal(db.value("SELECT COUNT(*) FROM tokens"), 1, "and it minted nothing");
  assert.equal((await call("/api/meta", { token: KEY })).status, 200, "a spent key still only probes");

  const you = (await call("/api/meta", { token: OWNER })).json;
  assert.equal(you.you.role, "superadmin");
  assert.equal(you.you.tokenId, traded.json.tokenId, "a row of the devices list, like any device");
  assert.deepEqual(you.superadmin, { id: traded.json.member.id, name: "Sherin" }, "and everyone is told who that is");
});

/* ---------- People ---------- */

await test("identity: the owner invites an email, a Mac redeems the code, and that is the only way a token exists", async () => {
  const invited = await call("/api/auth/invites", {
    method: "POST",
    token: OWNER,
    body: { email: " Alice@Example.COM ", name: "Alice", codeHash: sha256("K7QM29XVR48TBHN3WGYD"), expiresAt: Date.now() + DAY },
  });
  assert.equal(invited.status, 201);
  assert.equal(invited.json.invite.email, "alice@example.com", "stored normalized");
  assert.equal(invited.json.invite.name, "Alice");
  assert.ok(/^i-[a-f0-9]{8}$/.test(invited.json.invite.id));
  assert.equal(
    db.value("SELECT COUNT(*) FROM invites WHERE hash = ?", sha256("K7QM29XVR48TBHN3WGYD")),
    1,
    "the row is keyed by the hash of the code — the plaintext never reaches the worker at this end",
  );

  const listed = await call("/api/auth/invites", { token: OWNER });
  assert.equal(listed.json.invites.length, 1);
  assert.equal(listed.json.invites[0].email, "alice@example.com");

  // No bearer — this is the request that produces one.
  const joined = await call("/api/auth/join", {
    method: "POST",
    device: OTHER_DEVICE,
    body: { code: ALICE_CODE, deviceId: OTHER_DEVICE, deviceName: "Alice's Air" },
  });
  assert.equal(joined.status, 201);
  assert.equal(joined.json.token.length, 64, "256 bits, the same as the owner's own credential");
  assert.ok(/^t-[a-f0-9]{8}$/.test(joined.json.tokenId));
  assert.ok(/^m-[a-f0-9]{8}$/.test(joined.json.member.id));
  assert.equal(joined.json.member.email, "alice@example.com");
  assert.equal(joined.json.member.role, "member");
  MEMBER = joined.json.token;
  ALICE = joined.json.member;

  assert.equal(db.value("SELECT COUNT(*) FROM tokens WHERE member_id = ?", ALICE.id), 1);
  assert.equal(db.value("SELECT hash FROM tokens WHERE member_id = ?", ALICE.id), sha256(MEMBER), "only the hash is kept");
  assert.equal(db.value("SELECT COUNT(*) FROM invites"), 0, "redeeming spends the invite");
  assert.deepEqual((await call("/api/auth/invites", { token: OWNER })).json.invites, []);

  // One-time, and it says the same thing as a code that never existed.
  const twice = await call("/api/auth/join", { method: "POST", body: { code: ALICE_CODE, deviceId: OTHER_DEVICE } });
  assert.equal(twice.status, 401);
  const never = await call("/api/auth/join", { method: "POST", body: { code: code("0000000000000000000Z"), deviceId: DEVICE } });
  assert.equal(never.status, 401);
  assert.deepEqual(never.json, twice.json, "a caller learns whether a code works, never whether it existed");

  assert.equal((await call("/api/meta", { token: MEMBER })).status, 200, "the minted token authenticates");
});

await test("identity: a code survives case, spacing and the prefix — and nothing else gets in", async () => {
  const hash = sha256("2ZC4XJ8HP0RTVW5YNQ3M");
  const invite = async () =>
    call("/api/auth/invites", {
      method: "POST",
      token: OWNER,
      body: { email: "bob@example.com", name: "Bob", codeHash: hash, expiresAt: Date.now() + DAY },
    });
  await invite();

  // Crockford: I and L read back as 1, O as 0, and case never matters. The
  // prefix and the grouping are presentation.
  const typed = " dkln 2zc4x j8hp0 rtvw5 ynq3m ";
  const redeemed = await call("/api/auth/join", {
    method: "POST",
    body: { code: typed, deviceId: "d-bobmac", deviceName: "Bob's mini" },
  });
  assert.equal(redeemed.status, 201, "…so a code that went through an autocorrect still redeems");
  const BOB = redeemed.json.token;
  assert.equal((await call("/api/meta", { token: BOB })).status, 200);

  for (const junk of ["", "hello", "dkln-K7QM2", ALICE_CODE.replace(/.$/, "") + "U", 42, null]) {
    const res = await call("/api/auth/join", { method: "POST", body: { code: junk, deviceId: DEVICE } });
    assert.equal(res.status, 400, `not a code: ${JSON.stringify(junk)}`);
  }

  // Revoking a device takes effect on its next request — there is no session.
  const devices = await call("/api/auth/devices", { token: OWNER });
  assert.equal(devices.status, 200);
  assert.ok(!devices.text.includes(sha256(BOB)), "the owner is told what exists, never handed it");
  const bobToken = devices.json.devices.find((t) => t.email === "bob@example.com");
  assert.equal(bobToken.deviceName, "Bob's mini");
  assert.equal(bobToken.deviceId, "d-bobmac");
  assert.equal((await call(`/api/auth/devices/${bobToken.id}`, { method: "DELETE", token: OWNER })).status, 204);
  assert.equal((await call("/api/meta", { token: BOB })).status, 401, "revoked on the very next request");
  assert.equal((await call(`/api/auth/devices/${bobToken.id}`, { method: "DELETE", token: OWNER })).status, 404);
});

await test("identity: one email is one person — case, spacing and a re-invite reach the same row", async () => {
  const before = (await call("/api/auth/members", { token: OWNER })).json.members;
  const bob = before.find((m) => m.email === "bob@example.com");
  assert.ok(bob, "Bob is a person, not a token");
  assert.equal(bob.name, "Bob");

  // A second invite to the same address in a different shape: same row, and a
  // new code that retires the old one rather than adding to it.
  const again = await call("/api/auth/invites", {
    method: "POST",
    token: OWNER,
    body: { email: "  BOB@Example.com ", codeHash: sha256("AAAAAAAAAAAAAAAAAAAA"), expiresAt: Date.now() + DAY },
  });
  assert.equal(again.status, 201);
  assert.equal(again.json.invite.memberId, bob.id, "the same person");
  assert.equal(again.json.invite.name, "Bob", "…and an invite with no name does not rename them");
  assert.equal(db.value("SELECT COUNT(*) FROM invites WHERE member_id = ?", bob.id), 1, "one pending invite per person");

  const renamed = await call("/api/auth/invites", {
    method: "POST",
    token: OWNER,
    body: { email: "bob@example.com", name: "Robert", codeHash: sha256("BBBBBBBBBBBBBBBBBBBB"), expiresAt: Date.now() + DAY },
  });
  assert.equal(renamed.json.invite.name, "Robert", "…but one that carries a name does");
  const after = (await call("/api/auth/members", { token: OWNER })).json.members;
  assert.equal(after.filter((m) => m.email === "bob@example.com").length, 1, "still one row");
  assert.equal(after.length, before.length, "and no new people");

  // The retired code is dead; only the newest one works.
  const stale = await call("/api/auth/join", { method: "POST", body: { code: code("AAAAAAAAAAAAAAAAAAAA"), deviceId: DEVICE } });
  assert.equal(stale.status, 401, "a replaced invite stops working the moment the new one is made");
});

await test("identity: an expired invite is refused and swept, without a reaper", async () => {
  const bob = (await call("/api/auth/members", { token: OWNER })).json.members.find(
    (m) => m.email === "bob@example.com",
  );
  // The clock moves; nothing else does. The row was written by the real
  // route — only its date is rewritten here.
  db.run("UPDATE invites SET expires_at = ? WHERE member_id = ?", Date.now() - 1000, bob.id);
  assert.deepEqual((await call("/api/auth/invites", { token: OWNER })).json.invites, [], "an expired invite is not pending");
  assert.equal(db.value("SELECT COUNT(*) FROM invites WHERE member_id = ?", bob.id), 1, "…though the row is still there");

  const late = await call("/api/auth/join", { method: "POST", body: { code: code("BBBBBBBBBBBBBBBBBBBB"), deviceId: DEVICE } });
  assert.equal(late.status, 401);
  assert.equal(
    db.value("SELECT COUNT(*) FROM invites WHERE member_id = ?", bob.id),
    0,
    "the only row time can delete is one somebody tried to use",
  );

  // The owner can also just withdraw one.
  const fresh = await call("/api/auth/invites", {
    method: "POST",
    token: OWNER,
    body: { email: "carol@example.com", codeHash: sha256("CCCCCCCCCCCCCCCCCCCC"), expiresAt: Date.now() + DAY },
  });
  assert.equal(fresh.json.invite.name, "carol", "no name given, so the address supplies one");
  assert.equal((await call(`/api/auth/invites/${fresh.json.invite.id}`, { method: "DELETE", token: OWNER })).status, 204);
  assert.equal(
    (await call("/api/auth/join", { method: "POST", body: { code: code("CCCCCCCCCCCCCCCCCCCC"), deviceId: DEVICE } })).status,
    401,
  );

  // A date that is past, or a month and a half out, is not an invite at all.
  for (const expiresAt of [Date.now() - 1, Date.now() + 45 * DAY, "soon", undefined]) {
    const res = await call("/api/auth/invites", {
      method: "POST",
      token: OWNER,
      body: { email: "dave@example.com", codeHash: sha256("DDDDDDDDDDDDDDDDDDDD"), expiresAt },
    });
    assert.equal(res.status, 400, `expiresAt ${String(expiresAt)}`);
  }
  for (const codeHash of ["", "nothex", sha256("x").slice(0, 32), 7]) {
    const res = await call("/api/auth/invites", {
      method: "POST",
      token: OWNER,
      body: { email: "dave@example.com", codeHash, expiresAt: Date.now() + DAY },
    });
    assert.equal(res.status, 400, `codeHash ${String(codeHash)}`);
  }
  for (const email of ["", "dave", "dave@example", "a b@example.com", 7]) {
    const res = await call("/api/auth/invites", {
      method: "POST",
      token: OWNER,
      body: { email, codeHash: sha256("DDDDDDDDDDDDDDDDDDDD"), expiresAt: Date.now() + DAY },
    });
    assert.equal(res.status, 400, `email ${String(email)}`);
  }
});

await test("identity: removing a person takes every credential they hold, and keeps who they were — invited again, they are the same person", async () => {
  await call("/api/auth/invites", {
    method: "POST",
    token: OWNER,
    body: { email: "erin@example.com", name: "Erin", codeHash: sha256("EEEEEEEEEEEEEEEEEEEE"), expiresAt: Date.now() + DAY },
  });
  const one = await call("/api/auth/join", { method: "POST", body: { code: code("EEEEEEEEEEEEEEEEEEEE"), deviceId: "d-erin1" } });
  assert.equal(one.status, 201);
  const erin = one.json.member;
  // A second device for the same person, invited again.
  await call("/api/auth/invites", {
    method: "POST",
    token: OWNER,
    body: { email: "erin@example.com", codeHash: sha256("FFFFFFFFFFFFFFFFFFFF"), expiresAt: Date.now() + DAY },
  });
  const two = await call("/api/auth/join", { method: "POST", body: { code: code("FFFFFFFFFFFFFFFFFFFF"), deviceId: "d-erin2" } });
  assert.equal(two.json.member.id, erin.id, "one person, two Macs");

  const listed = (await call("/api/auth/members", { token: OWNER })).json.members.find((m) => m.id === erin.id);
  assert.equal(listed.devices, 2, "the People list counts devices");
  assert.ok(listed.lastSeenAt > 0, "from the moment somebody first signed in as her; the beat moves it from there");
  assert.equal(listed.disabled, undefined, "a removed person is not in this list, so nothing says which are");

  assert.equal((await call(`/api/auth/members/${erin.id}`, { method: "DELETE", token: OWNER })).status, 204);
  for (const mac of [one, two]) {
    const refused = await call("/api/meta", { token: mac.json.token });
    assert.equal(refused.status, 401);
    assert.equal(refused.json.removed, true, "each of her Macs is told its access was taken away");
  }
  assert.equal(db.value("SELECT COUNT(*) FROM tokens WHERE member_id = ?", erin.id), 0, "both tokens went with her");
  assert.equal(db.value("SELECT COUNT(*) FROM invites WHERE member_id = ?", erin.id), 0);
  assert.equal((await call(`/api/auth/members/${erin.id}`, { method: "DELETE", token: OWNER })).status, 404);

  // Her row stays: out of the People list, and still the name on what she wrote.
  const here = async () => (await call("/api/auth/members", { token: OWNER })).json.members;
  assert.equal(db.value("SELECT disabled FROM members WHERE id = ?", erin.id), 1);
  assert.ok(!(await here()).some((m) => m.id === erin.id), "not in the People list");
  assert.ok(
    (await call("/api/meta", { token: OWNER })).json.people.some((p) => p.id === erin.id && p.name === "Erin" && p.gone === true),
    "what she wrote keeps her name, and the directory says she is gone",
  );
  assert.equal(
    (await call(`/api/auth/members/${erin.id}`, { method: "PATCH", token: OWNER, body: { role: "owner" } })).status,
    404,
    "and there is nobody there to make an owner",
  );

  // Inviting the address again is the same person, here again as a member.
  const again = await call("/api/auth/invites", {
    method: "POST",
    token: OWNER,
    body: { email: " Erin@Example.com ", codeHash: sha256("EEEEEEEEEEEEEEEEEEE2"), expiresAt: Date.now() + DAY },
  });
  assert.equal(again.status, 201);
  assert.equal(again.json.invite.memberId, erin.id, "the row she had");
  const back = await call("/api/auth/join", { method: "POST", body: { code: code("EEEEEEEEEEEEEEEEEEE2"), deviceId: "d-erin3" } });
  assert.equal(back.status, 201);
  assert.equal(back.json.member.id, erin.id);
  assert.equal(back.json.member.role, "member");
  assert.equal((await here()).find((m) => m.id === erin.id).devices, 1, "back in the People list, on the one Mac that joined");
  assert.deepEqual((await call("/api/meta", { token: OWNER })).json.people.find((p) => p.id === erin.id), { id: erin.id, name: "Erin" }, "and gone no longer");
  assert.equal((await call("/api/meta", { token: one.json.token })).json.removed, true, "a Mac she was removed from stays removed");
  assert.equal((await call(`/api/auth/members/${erin.id}`, { method: "DELETE", token: OWNER })).status, 204);

  for (const bad of ["nope", "m-xyz", "m-0123456789", "..%2F..%2Fetc", "t-0123abcd%20"]) {
    assert.equal((await call(`/api/auth/members/${bad}`, { method: "DELETE", token: OWNER })).status, 400, bad);
  }
});

await test("identity: POST /api/auth/join is the whole carve-out, and of the other auth routes only the People list and their own devices are a member's", async () => {
  // Reaching a 400 without a bearer is the proof it is above the gate: the
  // body was read, so the request was never turned away for being anonymous.
  assert.equal((await call("/api/auth/join", { method: "POST", body: { code: "junk" } })).status, 400);

  for (const [path, method] of [
    ["/api/auth/join", "GET"],
    ["/api/auth/join", "DELETE"],
    ["/api/auth/joinx", "POST"],
    ["/api/auth/join/extra", "POST"],
    ["/api/auth/invites", "POST"],
    ["/api/auth/invites", "GET"],
    ["/api/auth/members", "GET"],
    ["/api/auth/devices", "GET"],
    ["/api/auth/devices/code", "POST"],
    ["/api/auth/session", "DELETE"],
    ["/api/meta", "GET"],
    ["/api/files", "GET"],
  ]) {
    const res = await call(path, { method, body: method === "GET" ? undefined : {} });
    assert.equal(res.status, 401, `${method} ${path} without a bearer`);
  }

  // A member is not a little owner: they hold a workspace credential, not an
  // administrative one.
  for (const [path, method] of [
    ["/api/auth/invites", "POST"],
    ["/api/auth/invites", "GET"],
    ["/api/auth/invites/i-00000000", "DELETE"],
    [`/api/auth/members/${ALICE.id}`, "PATCH"],
    [`/api/auth/members/${ALICE.id}`, "DELETE"],
  ]) {
    const res = await call(path, { method, token: MEMBER, body: method === "GET" ? undefined : {} });
    assert.equal(res.status, 403, `${method} ${path} as a member`);
  }
  // Who is here is everybody's to see: a workspace you belong to is one whose
  // people you can name.
  const seen = await call("/api/auth/members", { token: MEMBER });
  assert.equal(seen.status, 200, "the People list answers a member");
  assert.ok(seen.json.members.some((m) => m.id === ALICE.id && m.role === "member"));
  assert.equal((await call("/api/auth/members", { method: "POST", token: OWNER, body: {} })).status, 405, "nobody says who somebody is");

  assert.equal((await call("/api/auth/join", { method: "POST", token: OWNER, body: { code: ALICE_CODE } })).status, 401);
  assert.equal((await call("/api/auth/nonsense", { token: OWNER })).status, 404);
  assert.equal((await call("/api/auth/devices", { method: "POST", token: OWNER, body: {} })).status, 405);
  assert.equal((await call("/api/auth/join", { method: "PUT", token: OWNER, body: {} })).status, 405);
});

await test("identity: without a database nobody signs in — the superadmin included — and it says 503, never 401", async () => {
  const noDb = { OWNER_TOKEN: KEY, DATA: fake };
  const broken = { OWNER_TOKEN: KEY, DATA: fake, DB: brokenD1() };

  for (const [bindings, said] of [[noDb, /no database/], [broken, /isn't answering/]]) {
    for (const token of [OWNER, MEMBER]) {
      const res = await call("/api/meta", { token, bindings });
      assert.equal(res.status, 503, "a 401 is what has a Mac stop syncing for good");
      assert.ok(said.test(res.json.error), res.json.error);
      assert.equal(res.json.removed, undefined);
      assert.equal((await call("/api/files", { token, bindings })).status, 503, "…and no device is spared");
    }
    assert.equal((await call("/api/meta", { token: KEY, bindings })).status, 200, "the probe still answers");
    const join = await call("/api/auth/join", { method: "POST", bindings, body: { code: ALICE_CODE, deviceId: DEVICE } });
    assert.equal(join.status, 503, "and a redeem says so rather than 'wrong code'");
    assert.equal((await recover("a-fresh-key", { email: "sherin@example.com" }, { ...bindings, OWNER_TOKEN: "a-fresh-key" })).status, 503);
  }
});

await test("auth: /api/meta rejects a missing or wrong token; owner and member get in", async () => {
  assert.equal((await call("/api/meta")).status, 401);
  assert.equal((await call("/api/meta", { token: "nope" })).status, 401);
  const ok = await call("/api/meta", { token: OWNER });
  assert.equal(ok.status, 200);
  assert.ok(Number.isInteger(ok.json.version) && ok.json.version >= 1);
  workerVersion = ok.json.version;
  assert.equal(ok.json.workspace, null, "a fresh domain holds nothing");
  assert.equal((await call("/api/meta", { token: MEMBER })).status, 200);
});

await test("unbound: poll, manifest and workspace are 404 until a workspace is bound", async () => {
  for (const p of ["/api/poll", "/api/files", "/api/workspace"]) {
    const res = await call(p, { token: OWNER });
    assert.equal(res.status, 404, p);
    assert.equal(res.json.error, "not bound", p);
  }
  const beat = await call("/api/poll", { method: "POST", token: OWNER, body: { name: "Mac", path: "Home.md" } });
  assert.equal(beat.status, 404, "a poll that beats is still a poll");
  assert.deepEqual(db.rows("SELECT * FROM presence"), [], "and nobody is recorded as being in a workspace that is not there");
  assert.deepEqual(db.rows("SELECT * FROM leases"), [], "…or as holding a document in it");
  const put = await call("/api/files", { method: "POST", token: OWNER, body: { seen: 0, files: [] } });
  assert.equal(put.status, 404, "a change before binding has nothing to change");
  // The public side of a free domain: the landing page, and nothing else.
  const landing = await call("/", { device: null });
  assert.equal(landing.status, 200);
  assert.ok(landing.text.includes("<h1>Notes</h1>") && landing.text.includes("<title>Doklin</title>"));
  assert.ok(landing.text.includes("releases/latest/download/Doklin-macos-arm64.dmg"), "the download button");
  assert.equal((await call("/anything", { device: null })).status, 404);
});

await test("bind: the superadmin's, once — the second bind is 409 with what the domain holds", async () => {
  const member = await call("/api/workspace", { method: "POST", token: MEMBER, body: { name: "x" } });
  assert.equal(member.status, 403);
  assert.ok(/superadmin/.test(member.json.error), "and says whose it is");
  const garbage = await call("/api/workspace", {
    method: "POST",
    token: OWNER,
    body: "not json",
    headers: { "content-type": "application/json" },
  });
  assert.equal(garbage.status, 400);

  const made = await call("/api/workspace", {
    method: "POST",
    token: OWNER,
    body: { name: "  Notes  ", deviceName: "Sherin's MacBook Pro" },
  });
  assert.equal(made.status, 201);
  assert.match(made.json.id, /^w-[0-9a-f]{12}$/);
  assert.equal(made.json.name, "Notes", "the name is trimmed");
  assert.equal(made.json.manifestEtag, undefined, "the list is rows of the database, made with the binding");
  assert.equal(seqNow(), 1, "…at its first number, empty");
  assert.ok(Date.parse(made.json.createdAt) > 0);
  assert.deepEqual(made.json.createdBy, { deviceId: DEVICE, deviceName: "Sherin's MacBook Pro" });
  ws = made.json;

  const meta = await call("/api/meta", { token: OWNER });
  assert.equal(meta.json.workspace.id, ws.id, "meta reports the binding");
  assert.equal(meta.json.workspace.name, "Notes");
  assert.equal(meta.json.version, workerVersion);

  const again = await call("/api/workspace", {
    method: "POST",
    token: OWNER,
    device: OTHER_DEVICE,
    body: { name: "Other" },
  });
  assert.equal(again.status, 409);
  assert.equal(again.json.workspace.id, ws.id, "the loser is told what the domain holds");
  assert.equal(again.json.workspace.createdBy.deviceName, "Sherin's MacBook Pro");
  assert.equal((await call("/api/meta", { token: OWNER })).json.workspace.name, "Notes", "nothing overwritten");
});

await test("identity: the superadmin is one person, and theirs on every device they sign in on", async () => {
  const listed = (await call("/api/auth/members", { token: OWNER })).json.members;
  const sherin = listed.find((m) => m.role === "superadmin");
  assert.equal(sherin.email, "sherin@example.com", "the trade wrote the row");
  assert.equal(listed.filter((m) => m.role === "superadmin").length, 1);
  assert.equal(sherin.devices, 1);

  // Inviting an existing member never promotes, and inviting an owner never
  // demotes: the role on the row wins over the role an invite implies.
  await call("/api/auth/invites", {
    method: "POST",
    token: OWNER,
    body: { email: "sherin@example.com", codeHash: sha256("11111111111111111111"), expiresAt: Date.now() + DAY },
  });
  assert.equal(
    (await call("/api/auth/members", { token: OWNER })).json.members.find((m) => m.id === sherin.id).role,
    "superadmin",
    "an invite to the superadmin's own address changes nothing",
  );
  assert.equal((await call("/api/auth/members", { token: OWNER })).json.members.find((m) => m.id === ALICE.id).role, "member");

  // A second Mac of hers, signed in the ordinary way, IS the superadmin: the
  // role is the person's, so no device of theirs is special.
  const redeemed = await call("/api/auth/join", {
    method: "POST",
    body: { code: code("11111111111111111111"), deviceId: "d-sherin2", deviceName: "Sherin's iMac" },
  });
  assert.equal(redeemed.status, 201);
  assert.equal(redeemed.json.member.role, "superadmin");
  const you = (await call("/api/meta", { token: redeemed.json.token })).json.you;
  assert.equal(you.role, "superadmin", "the token carries the role its person has");
  assert.equal(you.memberId, sherin.id);
  assert.ok(you.can.includes("workspace.manage") && you.can.includes("people.recover"));
  assert.equal((await call("/api/auth/invites", { token: redeemed.json.token })).status, 200, "an owner's routes answer it");
  assert.equal(
    (await call("/api/admin/wipe", { method: "POST", token: redeemed.json.token, body: {} })).status,
    400,
    "…the wipe included: it got as far as asking for the confirmation",
  );
  const mine = (await call("/api/auth/devices", { token: OWNER })).json.devices.find((t) => t.deviceId === "d-sherin2");
  assert.equal((await call(`/api/auth/devices/${mine.id}`, { method: "DELETE", token: OWNER })).status, 204, "hers to sign out");
  assert.equal((await call("/api/meta", { token: redeemed.json.token })).json.removed, true, "signed out like any other Mac");
});

await test("key: whoever trades a fresh one becomes the superadmin — the role's only way to move — and the one before stays an owner", async () => {
  // A domain of its own, in an isolate of its own, so the move is all there is.
  const isolate = await anotherIsolate("superadmin-moves");
  const here = { DATA: new FakeR2(), DB: new FakeD1() };
  const ask = async (path, token, { method = "GET", body, key } = {}) => {
    const res = await isolate.fetch(
      new Request(`https://moves.example.com${path}`, {
        method,
        headers: { authorization: `Bearer ${token}`, "content-type": "application/json", "x-doklin-device": "d-moves" },
        body: body === undefined ? undefined : JSON.stringify(body),
      }),
      { ...here, OWNER_TOKEN: key ?? "unset" },
    );
    return { status: res.status, json: await res.json().catch(() => null) };
  };
  const trade = (key, body) => ask("/api/auth/recover", key, { method: "POST", body, key });

  const ada = (await trade("key-one", { email: "ada@example.com", name: "Ada" })).json;
  assert.equal(ada.member.role, "superadmin");
  const people = async () => (await ask("/api/auth/members", ada.token)).json.members;

  // Ada lost every device: a fresh key, set on the account, and she is back
  // as herself on a new device, the old one untouched.
  const back = await trade("key-two", { email: "ada@example.com" });
  assert.equal(back.status, 201);
  assert.equal(back.json.member.id, ada.member.id);
  assert.equal((await ask("/api/meta", ada.token)).json.you.role, "superadmin");

  // Bo sets the next key: whoever controls the account is the superadmin.
  const bo = await trade("key-three", { email: "bo@example.com", name: "Bo" });
  assert.equal(bo.status, 201);
  assert.equal(bo.json.member.role, "superadmin");
  const now = await people();
  assert.equal(now.find((m) => m.id === ada.member.id).role, "owner", "the one before stays an owner");
  assert.equal(now.filter((m) => m.role === "superadmin").length, 1, "and there is one");
  assert.equal((await ask("/api/meta", ada.token)).json.you.role, "owner", "on her very next request");
  assert.equal((await ask("/api/meta", ada.token)).json.superadmin.name, "Bo");

  // Nothing in the app moves it: the role is not a role an owner gives.
  const handOver = await ask(`/api/auth/members/${ada.member.id}`, bo.json.token, { method: "PATCH", body: { role: "superadmin" } });
  assert.equal(handOver.status, 400);
  const demote = await ask(`/api/auth/members/${bo.json.member.id}`, ada.token, { method: "PATCH", body: { role: "member" } });
  assert.equal(demote.status, 409);
  assert.ok(/recovers the workspace/.test(demote.json.error), "and it says how the role does move");
  assert.equal((await ask(`/api/auth/members/${bo.json.member.id}`, ada.token, { method: "DELETE" })).status, 409);
  assert.equal(
    (await ask(`/api/auth/devices/${bo.json.tokenId}`, ada.token, { method: "DELETE" })).status,
    409,
    "nor does an owner sign out a device of the superadmin's",
  );
  assert.equal((await ask("/api/meta", bo.json.token)).status, 200, "…which is still signed in");
  const erase = await ask("/api/admin/wipe", ada.token, { method: "POST", body: { confirm: "wipe" } });
  assert.equal(erase.status, 403, "erasing the domain is the superadmin's alone");
  assert.ok(/superadmin/.test(erase.json.error));
});

await test("roles: a role is the person's — an owner makes another, and it lands on their very next request", async () => {
  const AN_OWNER = ["work", "people.see", "people.invite", "people.remove", "people.roles", "agents.own", "agents.manage", "devices.own", "pages.manage", "usage.see"];
  const EVERYTHING = ["work", "people.see", "people.invite", "people.recover", "people.remove", "people.roles", "agents.own", "agents.manage", "devices.own", "pages.manage", "libraries.recover", "usage.see", "workspace.manage"];
  const role = (id, to, token = OWNER) =>
    call(`/api/auth/members/${id}`, { method: "PATCH", token, body: { role: to } });
  const superadmin = (await call("/api/auth/members", { token: OWNER })).json.members.find((m) => m.role === "superadmin");

  // What each role may do is one table, and the probe answers the caller's
  // row of it — the same answer every gated route below is decided by.
  assert.deepEqual((await call("/api/meta", { token: MEMBER })).json.you.can, ["work", "people.see", "agents.own", "devices.own"]);
  assert.deepEqual((await call("/api/meta", { token: OWNER })).json.you.can, EVERYTHING);

  assert.equal((await role(ALICE.id, "owner", MEMBER)).status, 403, "a member cannot make an owner — themselves least of all");

  const made = await role(ALICE.id, "owner");
  assert.equal(made.status, 200);
  assert.equal(made.json.member.role, "owner");
  // The same token, untouched: the role is read off the row on every request.
  const you = (await call("/api/meta", { token: MEMBER })).json.you;
  assert.equal(you.role, "owner");
  assert.deepEqual(you.can, AN_OWNER, "an owner is everything but the superadmin's");
  for (const path of ["/api/auth/invites", "/api/auth/devices", "/api/auth/agents"]) {
    assert.equal((await call(path, { token: MEMBER })).status, 200, `${path} answers the new owner`);
  }
  assert.equal(
    (await call("/api/auth/members", { token: OWNER })).json.members.filter((m) => m.role !== "member").length,
    2,
    "there can be several owners",
  );

  // What an owner still cannot do. Their own row is another owner's to
  // change: a slip would otherwise leave them nobody to undo it.
  assert.equal((await role(ALICE.id, "member", MEMBER)).status, 409, "not their own role");
  assert.equal((await call(`/api/auth/members/${ALICE.id}`, { method: "DELETE", token: MEMBER })).status, 409, "nor their own removal");
  // And the superadmin's row is nobody's to change: the role moves only by
  // trading a key, which only the Cloudflare account can set.
  assert.equal((await role(superadmin.id, "member", MEMBER)).status, 409, "the superadmin stays");
  assert.equal((await role(superadmin.id, "member")).status, 409, "…even by their own hand");
  assert.equal((await call(`/api/auth/members/${superadmin.id}`, { method: "DELETE", token: MEMBER })).status, 409);
  assert.equal((await call(`/api/auth/members/${superadmin.id}`, { method: "DELETE", token: OWNER })).status, 409);
  const still = (await call("/api/auth/members", { token: OWNER })).json.members.find((m) => m.id === superadmin.id);
  assert.equal(still.role, "superadmin");
  // An owner does not sign out the superadmin's devices either: only they do.
  const hers = (await call("/api/meta", { token: OWNER })).json.you.tokenId;
  const signOut = await call(`/api/auth/devices/${hers}`, { method: "DELETE", token: MEMBER });
  assert.equal(signOut.status, 409);
  assert.ok(/only they/.test(signOut.json.error));
  assert.equal((await call("/api/meta", { token: OWNER })).status, 200, "still signed in");

  assert.equal((await role(ALICE.id, "admin")).status, 400, "two roles to give, and no third");
  assert.equal((await role(ALICE.id, "superadmin")).status, 400, "…the superadmin's least of all");
  assert.equal((await role("m-00000000", "owner")).status, 404);
  assert.equal((await role("nope", "owner")).status, 400);
  assert.equal((await call(`/api/auth/members/${ALICE.id}`, { method: "PUT", token: OWNER, body: {} })).status, 405);

  // A code is a way in as the person it is for, so one for an owner's address
  // is that owner's to make, or the superadmin's — never another owner's, who
  // could keep it and come back as them. Alice may make one for herself.
  const codeFor = (email, body, token) =>
    call("/api/auth/invites", { method: "POST", token, body: { email, codeHash: sha256(body), expiresAt: Date.now() + DAY } });
  const forSuperadmin = await codeFor(superadmin.email, "CCCCCCCCCCCCCCCCCCCC", MEMBER);
  assert.equal(forSuperadmin.status, 409, "an owner cannot make a code for the superadmin's row");
  assert.equal(db.value("SELECT COUNT(*) FROM invites WHERE member_id = ?", superadmin.id), 0, "…and none was stored");
  assert.equal((await codeFor("alice@example.com", "AAAAAAAAAAAAAAAAAAAA", MEMBER)).status, 201, "her own is hers");
  assert.equal((await codeFor(superadmin.email, "CCCCCCCCCCCCCCCCCCCC", OWNER)).status, 201, "the superadmin's is the superadmin's");
  assert.equal((await codeFor("someone-new@example.com", "NNNNNNNNNNNNNNNNNNNN", MEMBER)).status, 201, "a new person is any owner's to invite");

  // Nor can anyone sign out the Mac they are on: it would delete the copy in
  // their hands. The probe says which row is theirs, so the app never offers.
  const mine = (await call("/api/meta", { token: MEMBER })).json.you.tokenId;
  assert.ok(/^t-[a-f0-9]{8}$/.test(mine));
  assert.equal((await call(`/api/auth/devices/${mine}`, { method: "DELETE", token: MEMBER })).status, 409);
  assert.equal((await call("/api/meta", { token: MEMBER })).status, 200, "still signed in");

  // And back: a member again, on the next request, with the same token —
  // and every code nobody had used goes with the role, whoever it was for:
  // an owner can make codes for other people's rows, and keep them.
  assert.equal(db.value("SELECT COUNT(*) FROM invites"), 3);
  assert.equal((await role(ALICE.id, "member")).json.member.role, "member");
  assert.equal(db.value("SELECT COUNT(*) FROM invites"), 0, "no code an owner made outlives their being one");
  const kept = await call("/api/auth/join", { method: "POST", body: { code: code("NNNNNNNNNNNNNNNNNNNN"), deviceId: "d-kept" } });
  assert.equal(kept.status, 401, "the one she kept is dead");
  await call(`/api/auth/members/${(await call("/api/auth/members", { token: OWNER })).json.members.find((m) => m.email === "someone-new@example.com").id}`, { method: "DELETE", token: OWNER });
  assert.equal((await call("/api/meta", { token: MEMBER })).json.you.role, "member");
  assert.equal((await call("/api/auth/invites", { token: MEMBER })).status, 403);
  assert.equal((await call("/api/files", { token: MEMBER })).status, 200, "the work was never the role's to take");

  // The same when an owner is removed outright. Dan is made an owner, makes a
  // code for Alice's row and keeps it; removed, he is out — on his own token
  // and on the code that would have let him back in as her.
  await codeFor("dan@example.com", "DDDDDDDDDDDDDDDDDDDD", OWNER);
  const dan = (await call("/api/auth/join", { method: "POST", body: { code: code("DDDDDDDDDDDDDDDDDDDD"), deviceId: "d-dan" } })).json;
  assert.equal((await role(dan.member.id, "owner")).status, 200);

  // The address is never verified, so a code is whoever redeems it. Once
  // somebody has signed in as a person, a new code for them is theirs to make
  // or the superadmin's — another owner's would be a way into what is theirs.
  const invitesBefore = db.value("SELECT COUNT(*) FROM invites");
  const forAlice = await codeFor("alice@example.com", "BBBBBBBBBBBBBBBBBBBB", dan.token);
  assert.equal(forAlice.status, 409, "not another owner's to make");
  assert.ok(/signed in here before/.test(forAlice.json.error));
  assert.equal(db.value("SELECT COUNT(*) FROM invites"), invitesBefore, "…and none was stored");
  // The same for somebody who was removed: Erin signed in once, so she is still a person.
  assert.equal((await codeFor("erin@example.com", "EEEEEEEEEEEEEEEEEEE3", dan.token)).status, 409, "removed is not forgotten");
  assert.equal(db.value("SELECT disabled FROM members WHERE email = 'erin@example.com'"), 1, "a refused code brings nobody back");
  // Somebody nobody has signed in as is still only an invitation: any owner
  // makes their first code, and any owner replaces it when it is lost.
  assert.equal((await codeFor("pat@example.com", "PPPPPPPPPPPPPPPPPPPP", dan.token)).status, 201);
  assert.equal((await codeFor("pat@example.com", "PPPPPPPPPPPPPPPPPPP2", OWNER)).status, 201, "the superadmin replaces it");
  assert.equal((await codeFor("pat@example.com", "PPPPPPPPPPPPPPPPPPP3", dan.token)).status, 201, "and so does another owner");
  assert.equal(db.value("SELECT COUNT(*) FROM invites"), invitesBefore + 1, "one code a person, whoever made it");

  assert.equal((await call(`/api/auth/members/${dan.member.id}`, { method: "DELETE", token: OWNER })).status, 204);
  assert.equal((await call("/api/meta", { token: dan.token })).json.removed, true);
  assert.equal(db.value("SELECT COUNT(*) FROM invites"), 0, "the codes go with the owner who could have kept them");
  const back = await call("/api/auth/join", { method: "POST", body: { code: code("PPPPPPPPPPPPPPPPPPP3"), deviceId: "d-dan" } });
  assert.equal(back.status, 401, "…so the one he kept does not let him back in as somebody else");
  const pat = (await call("/api/auth/members", { token: OWNER })).json.members.find((m) => m.email === "pat@example.com");
  assert.equal(pat.lastSeenAt, null, "nobody ever signed in as them");
  assert.equal((await call(`/api/auth/members/${pat.id}`, { method: "DELETE", token: OWNER })).status, 204);
  assert.equal(db.value("SELECT COUNT(*) FROM tokens WHERE member_id = ?", ALICE.id), 1, "and Alice's row has the one Mac it had");
});

await test("devices: anyone adds a device of their own with a one-time code, sees and signs out their own — and a device leaves by ending its own sign-in", async () => {
  const HOUR = 60 * 60 * 1000;
  const deviceCode = (body, token, expiresAt = Date.now() + HOUR) =>
    call("/api/auth/devices/code", { method: "POST", token, body: { codeHash: sha256(body), expiresAt } });
  const join = (body, deviceId, deviceName) =>
    call("/api/auth/join", { method: "POST", device: deviceId, body: { code: code(body), deviceId, deviceName } });
  const namesOf = (res) => res.json.devices.map((d) => d.deviceName).sort();

  // A member, not an owner — and no address in the request: the code is for
  // nobody but the person asking.
  const made = await deviceCode("PHNE0000000000000001", MEMBER);
  assert.equal(made.status, 201);
  assert.ok(/^i-[a-f0-9]{8}$/.test(made.json.code.id));
  assert.ok(made.json.code.expiresAt > Date.now());
  assert.equal(db.value("SELECT member_id FROM invites WHERE hash = ?", sha256("PHNE0000000000000001")), ALICE.id);

  // The join that redeems an invite redeems it: the phone is Alice, on a
  // token of its own.
  const phone = await join("PHNE0000000000000001", "d-alicephone", "Alice's iPhone");
  assert.equal(phone.status, 201);
  assert.equal(phone.json.member.id, ALICE.id, "signed in as her");
  assert.notEqual(phone.json.token, MEMBER, "…with a credential of its own");
  assert.equal((await call("/api/meta", { token: phone.json.token, device: "d-alicephone" })).json.you.memberId, ALICE.id);
  assert.equal((await join("PHNE0000000000000001", "d-thief", "Somebody else")).status, 401, "a code works once");

  // Any number of them, one code at a time: a new code stops the one before.
  assert.equal((await deviceCode("PHNE0000000000000002", MEMBER)).status, 201);
  assert.equal((await deviceCode("PHNE0000000000000003", MEMBER)).status, 201);
  assert.equal((await join("PHNE0000000000000002", "d-alicepad", "Alice's iPad")).status, 401, "the code it replaced is dead");
  const pad = await join("PHNE0000000000000003", "d-alicepad", "Alice's iPad");
  assert.equal(pad.status, 201);

  // The superadmin adds one the same way, and it is the superadmin too.
  const superadmin = (await call("/api/auth/members", { token: OWNER })).json.members.find((m) => m.role === "superadmin");
  assert.equal((await deviceCode("CRTR0000000000000001", OWNER)).status, 201);
  const mini = await join("CRTR0000000000000001", "d-sherinmini", "Sherin's mini");
  assert.equal(mini.json.member.id, superadmin.id);
  const miniIs = (await call("/api/meta", { token: mini.json.token, device: "d-sherinmini" })).json.you;
  assert.equal(miniIs.role, "superadmin");
  assert.equal(miniIs.tokenId, mini.json.tokenId);

  // Her devices are hers to see, and nobody else's are: an owner sees everyone's.
  const hers = await call("/api/auth/devices", { token: MEMBER });
  assert.equal(hers.status, 200);
  assert.deepEqual(namesOf(hers), ["Alice's Air", "Alice's iPad", "Alice's iPhone"]);
  assert.ok(hers.json.devices.every((d) => d.memberId === ALICE.id));
  assert.ok(!hers.text.includes(sha256(phone.json.token)), "told what exists, never handed it");
  assert.deepEqual(namesOf(await call("/api/auth/devices", { token: phone.json.token, device: "d-alicephone" })), namesOf(hers), "from any of them");
  const all = await call("/api/auth/devices", { token: OWNER });
  assert.deepEqual(namesOf(all), ["Alice's Air", "Alice's iPad", "Alice's iPhone", "Sherin's MacBook Pro", "Sherin's mini"]);
  assert.deepEqual(namesOf(await call("/api/auth/devices", { token: mini.json.token, device: "d-sherinmini" })), namesOf(all), "any of her devices sees what she sees");

  // Somebody else's device is, to a member, what an unknown id is.
  const others = await call(`/api/auth/devices/${mini.json.tokenId}`, { method: "DELETE", token: MEMBER });
  assert.equal(others.status, 404);
  assert.equal((await call("/api/meta", { token: mini.json.token, device: "d-sherinmini" })).status, 200, "…and it is still signed in");
  assert.equal((await call("/api/auth/devices/nope", { method: "DELETE", token: MEMBER })).status, 400);

  // One of her own, signed out from another: told so, as when an owner does
  // it, because that is what has the device delete its copy.
  assert.equal((await call(`/api/auth/devices/${pad.json.tokenId}`, { method: "DELETE", token: MEMBER })).status, 204);
  const padNow = await call("/api/meta", { token: pad.json.token, device: "d-alicepad" });
  assert.equal(padNow.status, 401);
  assert.equal(padNow.json.removed, true);
  assert.equal((await call(`/api/auth/devices/${pad.json.tokenId}`, { method: "DELETE", token: MEMBER })).status, 404, "gone is gone");

  // A device that leaves ends its own sign-in. It is forgotten, and told to
  // delete nothing: that is for a device somebody else showed the door.
  await call("/api/poll", { method: "POST", token: phone.json.token, device: "d-alicephone", body: { name: "Alice's iPhone" } });
  assert.equal(db.value("SELECT COUNT(*) FROM presence WHERE device_id = 'd-alicephone'"), 1);
  assert.equal((await call("/api/auth/session", { method: "DELETE", token: phone.json.token, device: "d-alicephone" })).status, 204);
  const phoneNow = await call("/api/meta", { token: phone.json.token, device: "d-alicephone" });
  assert.equal(phoneNow.status, 401);
  assert.equal(phoneNow.json.removed, undefined, "a bare refusal");
  assert.equal(db.value("SELECT COUNT(*) FROM removed_tokens WHERE hash = ?", sha256(phone.json.token)), 0);
  assert.equal(db.value("SELECT COUNT(*) FROM presence WHERE device_id = 'd-alicephone'"), 0, "and it is not here now");
  assert.deepEqual(namesOf(await call("/api/auth/devices", { token: MEMBER })), ["Alice's Air"]);

  // A pending code is a way in as its person, so an owner sees it among the
  // pending invites and can withdraw it.
  const pending = await deviceCode("PHNE0000000000000004", MEMBER);
  const listed = (await call("/api/auth/invites", { token: OWNER })).json.invites;
  assert.ok(listed.some((i) => i.id === pending.json.code.id && i.memberId === ALICE.id));
  assert.equal((await call(`/api/auth/invites/${pending.json.code.id}`, { method: "DELETE", token: OWNER })).status, 204);
  assert.equal((await join("PHNE0000000000000004", "d-alicepad", "Alice's iPad")).status, 401);

  // What a code request has to be.
  assert.equal((await deviceCode("PHNE0000000000000005", MEMBER, Date.now() + 25 * HOUR)).status, 400, "an hour, not a month");
  assert.equal((await deviceCode("PHNE0000000000000005", MEMBER, Date.now() - 1)).status, 400);
  const noHash = await call("/api/auth/devices/code", { method: "POST", token: MEMBER, body: { codeHash: "nope", expiresAt: Date.now() + HOUR } });
  assert.equal(noHash.status, 400);
  assert.equal((await call("/api/auth/devices/code", { token: MEMBER })).status, 405);
  assert.equal((await call("/api/auth/session", { token: MEMBER })).status, 405);
  assert.equal(db.value("SELECT COUNT(*) FROM invites"), 0, "nothing is left pending");

  // Back to what the tests below stand on: Alice and Sherin, one Mac each.
  assert.equal((await call(`/api/auth/devices/${mini.json.tokenId}`, { method: "DELETE", token: OWNER })).status, 204);
  assert.equal(db.value("SELECT COUNT(*) FROM tokens WHERE member_id = ?", ALICE.id), 1);
  assert.equal(db.value("SELECT COUNT(*) FROM tokens WHERE member_id = ?", superadmin.id), 1);
});

await test("removal: a credential an owner took away is told so — and no other refusal ever says it", async () => {
  await call("/api/auth/invites", {
    method: "POST",
    token: OWNER,
    body: { email: "zed@example.com", codeHash: sha256("ZZZZZZZZZZZZZZZZZZZZ"), expiresAt: Date.now() + DAY },
  });
  const zed = (await call("/api/auth/join", { method: "POST", body: { code: code("ZZZZZZZZZZZZZZZZZZZZ"), deviceId: "d-zed" } })).json;
  assert.equal((await call("/api/poll", { token: zed.token, device: "d-zed" })).status, 200);

  // Signing one Mac out leaves the person, and tells that Mac why it is
  // refused — on every route, not just the one it happened to ask first.
  assert.equal((await call(`/api/auth/devices/${zed.tokenId}`, { method: "DELETE", token: OWNER })).status, 204);
  assert.equal(db.value("SELECT COUNT(*) FROM removed_tokens WHERE hash = ?", sha256(zed.token)), 1, "kept by its hash, as the token was");
  for (const [path, method] of [
    ["/api/meta", "GET"],
    ["/api/poll", "GET"],
    ["/api/poll", "POST"],
    ["/api/files", "GET"],
    ["/api/auth/members", "GET"],
  ]) {
    const refused = await call(path, { method, token: zed.token, device: "d-zed", body: method === "GET" ? undefined : {} });
    assert.equal(refused.status, 401, `${method} ${path}`);
    assert.equal(refused.json.removed, true, `${method} ${path} says the access was removed`);
  }
  assert.ok((await call("/api/auth/members", { token: OWNER })).json.members.some((m) => m.id === zed.member.id), "the person stays");

  // Everything else that is refused is refused without it. A Mac deletes its
  // copy of the workspace on that word, so it is only ever said of a token
  // the database remembers being taken away.
  for (const token of [undefined, "nope", "0".repeat(64), `${zed.token}0`]) {
    const refused = await call("/api/meta", { token });
    assert.equal(refused.status, 401);
    assert.deepEqual(refused.json, { error: "unauthorized" }, `a bearer nobody holds: ${token}`);
  }
  // …least of all by a database that cannot answer: an outage must never
  // read as "your access was removed".
  for (const bindings of [{ OWNER_TOKEN: KEY, DATA: fake }, { OWNER_TOKEN: KEY, DATA: fake, DB: brokenD1() }]) {
    const refused = await call("/api/meta", { token: zed.token, bindings });
    assert.equal(refused.status, 503);
    assert.equal(refused.json.removed, undefined);
    assert.equal((await call("/api/meta", { token: MEMBER, bindings })).json.removed, undefined, "nor a live member's");
  }

  // Invited again, the same person signs in with a new credential; the old
  // one stays taken away.
  await call("/api/auth/invites", {
    method: "POST",
    token: OWNER,
    body: { email: "zed@example.com", codeHash: sha256("YYYYYYYYYYYYYYYYYYYY"), expiresAt: Date.now() + DAY },
  });
  const again = (await call("/api/auth/join", { method: "POST", body: { code: code("YYYYYYYYYYYYYYYYYYYY"), deviceId: "d-zed" } })).json;
  assert.equal(again.member.id, zed.member.id);
  assert.equal((await call("/api/meta", { token: again.token })).status, 200);
  assert.equal((await call("/api/meta", { token: zed.token })).json.removed, true);
  assert.equal((await call(`/api/auth/members/${zed.member.id}`, { method: "DELETE", token: OWNER })).status, 204);
  assert.equal((await call("/api/meta", { token: again.token })).json.removed, true, "removing the person takes the new one too");
});

await test("meta: the probe says who the bearer is, and what everyone here is called", async () => {
  const owner = (await call("/api/meta", { token: OWNER })).json;
  assert.equal(owner.you.role, "superadmin");
  assert.equal(owner.you.email, "sherin@example.com");
  assert.ok(/^m-[a-f0-9]{8}$/.test(owner.you.memberId), "what a manifest this Mac writes signs with");

  // A member's identity came off their token in the very read that let them
  // in, so saying it back costs nothing.
  const mine = (await call("/api/meta", { token: MEMBER })).json;
  assert.equal(mine.you.role, "member");
  assert.equal(mine.you.memberId, ALICE.id);
  assert.deepEqual(mine.superadmin, { id: owner.you.memberId, name: "Sherin" }, "whom to ask, told to everyone");
  assert.equal(mine.you.email, "alice@example.com");

  // The directory rides on the probe — a manifest names ids, so every Mac has
  // to be able to put a name to one without a request of its own — and it is
  // names, and who is gone, and nothing else. The People list, with
  // addresses, roles and devices, is a route of its own.
  assert.ok(mine.people.length >= 2);
  assert.deepEqual(
    [...new Set(mine.people.filter((p) => p.id.startsWith("m-")).map((p) => Object.keys(p).sort().join(",")))].sort(),
    ["gone,id,name", "id,name"],
    "no address, no role, no device count",
  );
  assert.ok(mine.people.every((p) => p.gone === undefined || p.gone === true));
  assert.ok(mine.people.some((p) => p.id === ALICE.id && p.name === "Alice"));
  assert.ok(mine.people.some((p) => p.id === owner.you.memberId), "the owner is in it too");
  assert.deepEqual(owner.people, mine.people, "the same list, whoever asks");
});

await test("identity: a member is not a limited account — they write, they just do not administer", async () => {
  // Reaching the guard is the proof: a 409 means the bearer was authorized
  // and the change was turned away by the row it was made over, not by the
  // role. (The race test below has Alice land a real change.)
  const stale = await call("/api/files", {
    method: "POST",
    token: MEMBER,
    body: { seen: 1, files: [{ id: "f-never1", base: { rev: 3, gone: false }, ...fileEntry("x.md", 4, "x") }] },
  });
  assert.deepEqual([stale.status, stale.json.code], [409, "stale"], "a member may change the list");
  assert.equal((await call("/api/files", { token: MEMBER })).status, 200, "…and read it");
  assert.equal((await call("/api/workspace", { token: MEMBER })).status, 200);

  assert.equal((await call("/api/workspace", { method: "POST", token: MEMBER, body: { name: "x" } })).status, 403);
  assert.equal(
    (await call("/api/admin/wipe", { method: "POST", token: MEMBER, body: { confirm: "wipe" } })).status,
    403,
    "administering the domain is the superadmin's",
  );
});

await test("workspace: GET describes the binding with what the list holds", async () => {
  const res = await call("/api/workspace", { token: MEMBER });
  assert.equal(res.status, 200);
  assert.equal(res.json.id, ws.id);
  assert.equal(res.json.name, "Notes");
  assert.equal(res.json.createdBy.deviceId, DEVICE);
  assert.deepEqual([res.json.files, res.json.bytes], [0, 0]);
  assert.equal((await call("/api/workspace", { method: "PUT", token: OWNER })).status, 405);
});

await test("files: the list from nothing, the rows changed since a number, a change over the rows it read; a stale one, a bad one and a huge one store nothing", async () => {
  const first = await call("/api/files", { token: OWNER });
  assert.equal(first.status, 200);
  assert.deepEqual(first.json, { files: [], whole: true, seq: 1, name: "Notes", pages: {}, mounts: {}, tags: null }, "every part, whole, from nothing");
  assert.deepEqual((await call("/api/files?since=1", { token: OWNER })).json, { files: [], seq: 1, name: "Notes" }, "nothing since: no row, and no part");
  assert.equal((await call("/api/files?since=9", { token: OWNER })).json.whole, true, "a number past the list's is another list's: read whole");

  const put1 = await call("/api/files", { method: "POST", token: OWNER, body: { seen: 1, files: [{ id: "f-doc1", base: null, ...fileEntry("Projects/plan.md", 1, "v1") }] } });
  assert.deepEqual([put1.status, put1.json], [200, { seq: 2 }], put1.text);
  const since1 = (await call("/api/files?since=1", { token: OWNER })).json;
  assert.deepEqual(since1, { files: [{ id: "f-doc1", seq: 2, ...fileEntry("Projects/plan.md", 1, "v1") }], seq: 2, name: "Notes" });
  assert.deepEqual((await call("/api/files?since=2", { token: OWNER })).json.files, []);

  // A row is made over the row the device read: one that moved on since is another device's race.
  for (const base of [null, { rev: 2, gone: false }, { rev: 1, gone: true }]) {
    const stale = await call("/api/files", { method: "POST", token: OWNER, body: { seen: 2, files: [{ id: "f-doc1", base, ...fileEntry("Projects/plan.md", 3, "v2") }] } });
    assert.deepEqual([stale.status, stale.json.code], [409, "stale"], JSON.stringify(base));
  }
  const notJson = await call("/api/files", { method: "POST", token: OWNER, headers: { "content-type": "application/json" }, body: "{nope" });
  assert.equal(notJson.status, 400);
  assert.equal((await call("/api/files", { method: "POST", token: OWNER, body: { files: [] } })).status, 400, "a change says the number it was read at");
  const twice = await call("/api/files", { method: "POST", token: OWNER, body: { seen: 2, files: [{ id: "f-two", base: null, ...fileEntry("a.md", 1, "a") }, { id: "f-two", base: null, ...fileEntry("b.md", 1, "b") }] } });
  assert.deepEqual([twice.status, twice.json.error], [400, "f-two is named twice"]);
  const huge = await call("/api/files", { method: "POST", token: OWNER, body: "x".repeat(4 * 1024 * 1024 + 1) });
  assert.equal(huge.status, 413);
  assert.deepEqual((await call("/api/files", { method: "POST", token: OWNER, body: { seen: 2, files: [] } })).json, { seq: 2 }, "a change of nothing spends no number");
  assert.equal((await call("/api/files?since=x", { token: OWNER })).status, 400);
  assert.equal((await call("/api/files?after=nope", { token: OWNER })).status, 400);
  assert.equal(seqNow(), 2, "none of the refusals touched the list");
  assert.equal((await call("/api/files", { method: "PUT", token: OWNER, body: {} })).status, 405);
});

await test("files: a row the device holds gone, or never had, is one not live here — each side lets gone rows go by its own clock; the counts follow the rows as stored", async () => {
  const send = (files) => call("/api/files", { method: "POST", token: OWNER, body: { seen: seqNow(), files } });
  const goneRow = (p, rev) => ({ path: p, rev, gone: Date.now(), by: "m-1a2b3c4d" });
  const counted = () => db.rows("SELECT files, gone FROM sections WHERE space_id = ''")[0];
  const stored = () => ({
    files: db.value("SELECT COUNT(*) FROM files WHERE space_id = '' AND gone = 0"),
    gone: db.value("SELECT COUNT(*) FROM files WHERE space_id = '' AND gone = 1"),
  });
  assert.equal((await send([{ id: "f-clock1", base: null, ...fileEntry("clock/one.md", 1, "c1") }])).status, 200);
  assert.equal((await send([{ id: "f-clock1", base: { rev: 1, gone: false }, ...goneRow("clock/one.md", 2) }])).status, 200);
  // The device let the gone row go first: the file is one it never saw.
  const back = await send([{ id: "f-clock1", base: null, ...fileEntry("clock/one.md", 3, "c1b") }]);
  assert.equal(back.status, 200, back.text);
  // The list let one go first: the device still holds it gone.
  const kept = await send([{ id: "f-clock2", base: { rev: 4, gone: true }, ...fileEntry("clock/two.md", 5, "c2") }]);
  assert.equal(kept.status, 200, kept.text);
  assert.deepEqual(counted(), stored(), "the counts are the rows'");
  // Over a live row, neither is a reading of it.
  for (const base of [null, { rev: 3, gone: true }]) {
    const stale = await send([{ id: "f-clock1", base, ...fileEntry("clock/one.md", 6, "c1c") }]);
    assert.deepEqual([stale.status, stale.json.code], [409, "stale"], JSON.stringify(base));
  }
  for (const [id, rev] of [["f-clock1", 3], ["f-clock2", 5]]) {
    assert.equal((await send([{ id, base: { rev, gone: false }, ...goneRow(`clock/${id === "f-clock1" ? "one" : "two"}.md`, rev + 1) }])).status, 200);
  }
  assert.deepEqual(counted(), stored(), "…and stay so");
});

await test("files: validation refuses traversal, one path twice whatever its case, bad revisions, hashes, sizes, ids and authors, and bad gone rows", async () => {
  const at = seqNow();
  const bad = [
    [manifest(3, { "f-evil": fileEntry("../evil.md", 1, "x") }), /path/],
    [manifest(3, { "f-a": fileEntry("Same.md", 1, "a"), "f-b": fileEntry("same.md", 1, "b") }), /duplicate/],
    [manifest(3, { "f-a": { ...fileEntry("ok.md", 1, "a"), rev: 0 } }), /rev/],
    [manifest(3, { "f-a": { ...fileEntry("ok.md", 1, "a"), hash: "ZZZ" } }), /hash/],
    [manifest(3, { "f-a": { ...fileEntry("ok.md", 1, "a"), size: -1 } }), /size/],
    [manifest(3, { "Bad Id": fileEntry("ok.md", 1, "a") }), /names its id/],
    // `by` is a person's or an agent's id, never a device's name.
    [manifest(3, { "f-a": { ...fileEntry("ok.md", 1, "a"), by: "Sherin's MacBook Pro" } }), /invalid by/],
    [manifest(3, {}, { tombstones: { "f-old": { path: "a.md", rev: 2, ts: 1700000000000, by: "Sherin's MacBook Pro" } } }), /tombstone by/],
    [manifest(3, {}, { tombstones: { "f-old": { path: "a.md", rev: 2, ts: 1700000000000 } } }), /tombstone by/],
    [manifest(3, {}, { tombstones: { "f-old": { path: "a.md", ts: 1700000000000, by: "m-1a2b3c4d" } } }), /tombstone rev/],
    [manifest(3, { "f-a": { ...fileEntry("ok.md", 1, "a"), by: undefined } }), /invalid by/],
    [manifest(3, {}, { tombstones: { "f-old": { path: "a/../b.md", rev: 2, ts: 1700000000000, by: "m-1a2b3c4d" } } }), /tombstone/],
    [manifest(3, {}, { tombstones: { "f-old": { path: "a.md", rev: 2, ts: 1700000000000, by: "m-1a2b3c4d", to: "the finance folder" } } }), /tombstone to/],
  ];
  for (const [body, message] of bad) {
    const res = await putList(body);
    assert.equal(res.status, 400, JSON.stringify(body).slice(0, 80));
    assert.match(res.json.error, message, res.json.error);
  }
  for (const [body, message] of [
    [{ seen: at, files: "f-a" }, /a change is/],
    [{ seen: at, files: [7] }, /object/],
    [{ seen: at, files: [{ id: "f-a", ...fileEntry("ok.md", 1, "a") }] }, /base is the row it was made over/],
    [{ seen: at, files: [], pages: [] }, /public/],
    [{ seen: at, files: [], mounts: "Work" }, /mounts/],
    [{ seen: at, files: [], tags: {} }, /tags/],
  ]) {
    const res = await call("/api/files", { method: "POST", token: OWNER, body });
    assert.equal(res.status, 400, JSON.stringify(body));
    assert.match(res.json.error, message, res.json.error);
  }
  assert.equal(seqNow(), at, "nothing invalid landed");
});

await test("files: only documents sync, and a folder's boards.json — a file or a gone row of anything else is refused with a sentence, and only a document has a page", async () => {
  const at = seqNow();
  const doc = { "f-doc1": fileEntry("Projects/plan.md", 1, "v1") };
  const tomb = (p) => ({ "f-old01": { path: p, rev: 2, ts: 1700000000000, by: "m-1a2b3c4d" } });
  const page = (file) => ({ pic: { file, by: "m-1a2b3c4d", at: 1757000000000 } });
  for (const p of ["Projects/chart.png", "deck.PDF", "tools/run.py", "notes.txt", "Projects/plan.md.bak", "Projects/.md", "data.jsonl", "README", "board.json", "Work/my boards.json", "boards.json.bak", "Work/boards.jsonl"]) {
    for (const body of [
      manifest(3, { ...doc, "f-pic01": fileEntry(p, 1, "pic") }),
      manifest(3, doc, { tombstones: tomb(p) }),
    ]) {
      const res = await putList(body);
      assert.equal(res.status, 400, `${p}: ${res.text}`);
      assert.equal(res.json.error, `Doklin syncs markdown and html documents only — "${p}" is neither`);
    }
  }
  // …in a space as in the shared workspace.
  const space = (await share(OWNER, { name: "Only documents" })).json.space;
  const inSpace = await putList(manifest(1, { "f-pic01": fileEntry("chart.png", 1, "pic") }), { space: space.id });
  assert.equal(inSpace.status, 400);
  assert.match(inSpace.json.error, /Doklin syncs markdown and html documents only/);
  assert.equal((await call(`/api/spaces/${space.id}`, { method: "DELETE", token: OWNER })).status, 200);
  assert.equal(seqNow(), at, "nothing outside the rule landed");

  // Every kind of name that does sync, whatever its case.
  const synced = manifest(3, {
    "f-md0001": fileEntry("a.md", 1, "a"),
    "f-md0002": fileEntry("b.MARKDOWN", 1, "b"),
    "f-md0003": fileEntry("c.mdown", 1, "c"),
    "f-md0004": fileEntry("d.Mkd", 1, "d"),
    "f-ht0001": fileEntry("e.HTML", 1, "e"),
    "f-me0001": fileEntry("a.meta.jsonl", 1, "f"),
    "f-me0002": fileEntry("Old/B.META.JSONL", 1, "g"),
    "f-bo0001": fileEntry("Work/boards.json", 1, "h"),
    "f-bo0002": fileEntry("BOARDS.JSON", 1, "i"),
  }, { tombstones: { ...tomb("gone.md"), "f-bo0003": { path: "Old/Boards.Json", rev: 2, ts: 1700000000000, by: "m-1a2b3c4d" } }, public: { ...page("f-md0002"), html: { file: "f-ht0001", by: "m-1a2b3c4d", at: 1757000000000 } } });
  // A board's file and a sidecar sync, and are no page: a page shows a document.
  for (const [fid, path] of [["f-bo0001", "Work/boards.json"], ["f-me0002", "Old/B.META.JSONL"]]) {
    const notADocument = await putList({ ...synced, public: page(fid) });
    assert.equal(notADocument.status, 400);
    assert.equal(notADocument.json.error, `a page shows a document, and "${path}" is not one`);
  }
  const ok = await putList(synced);
  assert.equal(ok.status, 200, ok.text);
  assert.equal((await putList(manifest(4, {}))).status, 200);
});

await test("files: Library names its folders what it likes and holds no share; a gone row may say where its file went; a section says where its shares sit, and a shared document's holds that document alone", async () => {
  const at = seqNow();
  // No name is kept from Library's top: a folder called what a section is called is an ordinary folder.
  const near = await putList(
    manifest(3, { "f-near01": fileEntry("My files/diary.md", 1, "n"), "f-near02": fileEntry("Shared with me/x.md", 1, "m"), "f-near03": fileEntry("Library/notes.md", 1, "l"), "f-near04": fileEntry("Private/x.md", 1, "k") }),
  );
  assert.equal(near.status, 200, JSON.stringify(near.json));
  // A file that moved to a section is a gone row that says so: a space's id, or "" for the shared workspace.
  const moved = await putList(
    manifest(4, {}, { tombstones: { "f-near01": { path: "My files/diary.md", rev: 2, ts: 1700000000000, by: "m-1a2b3c4d", to: "p-0a1b2c3d" }, "f-near02": { path: "Shared with me/x.md", rev: 2, ts: 1700000000000, by: "m-1a2b3c4d", to: "" } } }),
  );
  assert.equal(moved.status, 200, JSON.stringify(moved.json));
  const bad = await putList(manifest(5, {}, { tombstones: { "f-near01": { path: "a.md", rev: 3, ts: 1700000000000, by: "m-1a2b3c4d", to: "nowhere" } } }));
  assert.equal(bad.status, 400);
  assert.match(bad.json.error, /tombstone to/);

  // Nothing in Library is shared separately: its list says where no share sits.
  const mount = { dir: "Work", rev: 1, by: "m-1a2b3c4d" };
  const inLibrary = await putList(manifest(5, {}, { mounts: { "s-0a1b2c3d": mount } }));
  assert.equal(inLibrary.status, 400);
  assert.match(inLibrary.json.error, /Nothing in Library is shared separately/);

  // A My files and a shared folder do: the folder a share's item is in, "" the top, and where it was before.
  const mine = await myFiles(OWNER);
  const put = (id, body) => putList(body, { space: id });
  const placed = await put(mine.id, manifest(1, {}, { mounts: { "s-0a1b2c3d": { ...mount, was: "Work/Plans" }, "s-0a1b2c3e": { dir: "", rev: 3, by: "m-1a2b3c4d" } } }));
  assert.equal(placed.status, 200, placed.text);
  assert.deepEqual(storedList(mine.id).mounts, { "s-0a1b2c3d": { ...mount, was: "Work/Plans" }, "s-0a1b2c3e": { dir: "", rev: 3, by: "m-1a2b3c4d" } });
  for (const [entry, why] of [
    [{ ...mount, dir: "../up" }, /mount dir/],
    [{ ...mount, dir: 4 }, /mount dir/],
    [{ ...mount, rev: 0 }, /mount rev/],
    [{ ...mount, by: "Sherin's Mac" }, /mount by/],
    [{ ...mount, was: "" }, /mount was/],
    ["Work", /invalid mount/],
  ]) {
    const res = await put(mine.id, manifest(2, {}, { mounts: { "s-0a1b2c3d": entry } }));
    assert.equal(res.status, 400, JSON.stringify(entry));
    assert.match(res.json.error, why);
  }
  const notAShare = await put(mine.id, manifest(2, {}, { mounts: { "p-0a1b2c3d": mount } }));
  assert.equal(notAShare.status, 400, "only a share sits anywhere");
  assert.match(notAShare.json.error, /mount id/);
  assert.equal((await put(mine.id, manifest(2, {}, { mounts: {} }))).status, 200);

  // A shared document's section is that document: its files at the top, one name, and nothing else.
  const doc = (await share(OWNER, { name: "Plan", kind: "document" })).json.space;
  const one = { "f-pl0001": fileEntry("Plan.md", 1, "p"), "f-pl0002": fileEntry("Plan.html", 1, "h"), "f-pl0003": fileEntry("plan.meta.jsonl", 1, "c") };
  assert.equal((await put(doc.id, manifest(1, one))).status, 200);
  for (const [body, what] of [
    [manifest(2, { ...one, "f-ot0001": fileEntry("Other.md", 1, "o") }), "a second document"],
    [manifest(2, { "f-pl0001": fileEntry("Work/Plan.md", 2, "p") }), "a folder"],
    [manifest(2, { "f-bo0001": fileEntry("Boards.md", 1, "p"), "f-bo0002": fileEntry("boards.json", 1, "b") }), "a board, which is a folder's, even beside a document of its name"],
    [manifest(2, one, { mounts: { "s-0a1b2c3d": mount } }), "a share inside it"],
  ]) {
    const res = await put(doc.id, body);
    assert.equal(res.status, 400, what);
    assert.equal(res.json.error, "a shared document's section holds that document and nothing else", what);
  }
  // Renamed, it is still one document — and the database follows its file's name.
  const renamed = await put(doc.id, manifest(2, { "f-pl0001": fileEntry("Budget.md", 2, "p"), "f-pl0003": fileEntry("Budget.meta.jsonl", 2, "c") }));
  assert.equal(renamed.status, 200, renamed.text);
  const listed = (await call("/api/spaces", { token: OWNER })).json.spaces.find((x) => x.id === doc.id);
  assert.equal(listed.name, "Budget", "a shared document is called what its file is called");
  assert.equal(listed.seq, renamed.json.seq);
  assert.equal((await call(`/api/spaces/${doc.id}`, { method: "DELETE", token: OWNER })).json.kept, true, "it holds a document: kept, to be restored");
  await putList(manifest(6, {}));
  assert.notEqual(seqNow(), at);
});

await test("files: the public map — slug grammar, reserved words, a page of a document the list holds, one root; no page outlives its file", async () => {
  const files = { "f-doc1": fileEntry("Projects/plan.md", 1, "v1"), "f-home": fileEntry("Home.md", 1, "home"), "f-meta": fileEntry("Projects/plan.meta.jsonl", 1, "c") };
  const good = manifest(4, files, {
    public: {
      k7m2p9qx: { file: "f-doc1", title: "The plan", desc: "What we're building", by: "a-1a2b3c4d", at: 1757000000000 },
      home: { file: "f-home", root: true, by: "m-1a2b3c4d", at: 1757000000000 },
    },
  });
  const ok = await putList(good);
  assert.equal(ok.status, 200, ok.text);
  const stored = await listNow(OWNER);
  assert.deepEqual(Object.keys(stored.public).sort(), ["home", "k7m2p9qx"]);
  assert.deepEqual(stored.public, good.public, "each page as it was sent");

  const at = seqNow();
  const withPublic = (pub) => manifest(5, files, { public: pub });
  const entry = { file: "f-doc1", by: "m-1a2b3c4d", at: 1757000000000 };
  const { at: _at, ...undated } = entry;
  const bad = [
    [withPublic({ AB: entry }), /slug/],
    [withPublic({ ab: entry }), /slug/],
    [withPublic({ "has_underscore": entry }), /slug/],
    [withPublic({ api: entry }), /slug/],
    [withPublic({ join: entry }), /slug/],
    [withPublic({ page: { ...entry, file: "Not An Id" } }), /file/],
    [withPublic({ page: { path: "Projects", by: "m-1a2b3c4d", at: 1757000000000 } }), /file/],
    // Deleted: its page went with it, and a page of a file that is gone is no page.
    [withPublic({ ghost: { ...entry, file: "f-gone" } }), /^the page at ghost shows a file that is not here$/],
    [withPublic({ page: { ...entry, file: "f-meta" } }), /^a page shows a document, and "Projects\/plan.meta.jsonl" is not one$/],
    [withPublic({ page: { ...entry, title: "t".repeat(301) } }), /title/],
    [withPublic({ page: { ...entry, desc: "d".repeat(601) } }), /desc/],
    [withPublic({ page: { ...entry, root: "yes" } }), /root/],
    [withPublic({ page: { ...entry, at: -1 } }), /at/],
    [withPublic({ page: undated }), /at/],
    [withPublic({ page: { ...entry, by: "Sherin's MacBook Pro" } }), /by/],
    [withPublic({ one: { ...entry, root: true }, two: { file: "f-home", root: true, by: "m-1a2b3c4d", at: 1757000000000 } }), /root/],
  ];
  for (const [body, message] of bad) {
    const res = await putList(body);
    assert.equal(res.status, 400, JSON.stringify(body.public).slice(0, 80));
    assert.match(res.json.error, message, res.json.error);
  }
  assert.equal(seqNow(), at);

  // A file removed takes its pages with it, in the change that removes it.
  const without = await putList(manifest(5, { "f-home": files["f-home"], "f-meta": files["f-meta"] }, { public: { home: good.public.home } }));
  assert.equal(without.status, 200, without.text);
  const gone = await putList({ ...manifest(6, { "f-meta": files["f-meta"] }), public: undefined });
  assert.equal(gone.status, 200, gone.text);
  assert.deepEqual(storedList().public, {}, "no page outlives its file");
});

await test("race: two devices change the list at once — the one whose rows moved on is refused, reads again and lands; one that touched other rows is no race at all", async () => {
  const read = await listNow(OWNER);
  const fromA = { ...read, files: { ...read.files, "f-a1": fileEntry("a.md", 1, "a1") } };
  assert.equal((await putList(fromA, { over: read })).status, 200);

  // Another device, over the same reading, writing another file: nothing it read moved.
  const fromB = { ...read, files: { ...read.files, "f-b1": fileEntry("b.md", 1, "b1") } };
  const putB = await putList(fromB, { token: MEMBER, over: read });
  assert.equal(putB.status, 200, "another device's write to another file is no lost race");

  // A third, over that reading still, writing a's file: that row moved on.
  const fromC = { ...read, files: { ...read.files, "f-a1": fileEntry("a.md", 1, "c1") } };
  const putC = await putList(fromC, { token: MEMBER, over: read });
  assert.deepEqual([putC.status, putC.json.code], [409, "stale"]);
  const fresh = await listNow(MEMBER);
  const merged = { ...fresh, files: { ...fresh.files, "f-a1": { ...fresh.files["f-a1"], rev: 2, hash: blobHash("c1") } } };
  const retry = await putList(merged, { token: MEMBER, over: fresh });
  assert.equal(retry.status, 200, "members sync too");
  const final = storedList();
  assert.ok(final.files["f-a1"] && final.files["f-b1"], "both writers' files survive");
  assert.equal(final.files["f-a1"].rev, 2);
  // A part read at an older number is a race too: the pages changed since.
  const pagesNow = { ...fresh, files: final.files, public: { alpha: { file: "f-a1", by: ALICE.id, at: 1757000000000 } } };
  assert.equal((await putList(pagesNow, { token: MEMBER, over: { ...final, seq: fresh.seq } })).status, 200, "pages nobody changed since are no race");
  const late = await putList({ ...pagesNow, public: {} }, { token: MEMBER, over: { ...final, seq: fresh.seq, public: pagesNow.public } });
  assert.deepEqual([late.status, late.json.code], [409, "stale"], "the pages changed after the number it read them at");
});

await test("files: a list too long for one answer is read a page at a time, in the order it changed; a device that missed a delete aged out of the list is told to start over", async () => {
  const before = storedList();
  // 1,001 files more in one change: more than a page holds.
  const many = { ...before, files: { ...before.files } };
  for (let i = 0; i < 1001; i += 1) many.files[`f-pg${String(i).padStart(5, "0")}`] = fileEntry(`Pages/n${i}.md`, 1, `p${i}`);
  const since = seqNow();
  const put = await putList(many);
  assert.equal(put.status, 200, put.text);
  const first = await call(`/api/files?since=${since}`, { token: OWNER });
  assert.equal(first.json.files.length, 1000, "a page is a thousand rows");
  assert.equal(first.json.seq, undefined, "only the last page says the number");
  assert.match(first.json.next, /^\d+:f-pg\d+$/);
  const second = await call(`/api/files?since=${since}&after=${encodeURIComponent(first.json.next)}`, { token: OWNER });
  assert.deepEqual([second.json.files.length, second.json.next, second.json.seq], [1, undefined, put.json.seq]);
  const whole = await listNow(OWNER);
  assert.equal(Object.keys(whole.files).length, Object.keys(many.files).length, "every row, read from nothing");

  // Gone thirty days, a row ages out at the next change; a device whose number is older is told to start over.
  const back = await putList({ ...many, files: before.files });
  assert.equal(back.status, 200);
  const goneAt = back.json.seq;
  db.run("UPDATE files SET gone_at = gone_at - ? WHERE space_id = '' AND gone = 1", 31 * DAY);
  // Sent without the gone rows it read: what aged out is not said again.
  assert.equal((await putList({ files: { ...before.files, "f-late1": fileEntry("late.md", 1, "late") } })).status, 200);
  assert.equal(db.value("SELECT COUNT(*) FROM files WHERE space_id = '' AND gone = 1"), 0, "the gone rows aged out");
  assert.equal(db.value("SELECT horizon FROM sections WHERE space_id = ''"), goneAt, "…and the horizon is the last number they had");
  const behind = (await call(`/api/files?since=${goneAt - 1}`, { token: OWNER })).json;
  assert.equal(behind.whole, true, "a device that may have missed a delete reads the list whole");
  assert.deepEqual(behind.pages, storedList().public, "…every part with it");
  const caughtUp = (await call(`/api/files?since=${goneAt}`, { token: OWNER })).json;
  assert.deepEqual([caughtUp.whole, caughtUp.files.map((f) => f.id)], [undefined, ["f-late1"]], "one that had them all reads what changed");
  assert.equal((await putList({ files: before.files })).status, 200);
});

await test("workspace: the totals follow the list", async () => {
  const res = await call("/api/workspace", { token: OWNER });
  const live = Object.values((await listNow(OWNER)).files);
  assert.ok(live.length > 0, "a list with files in it");
  assert.equal(res.json.files, live.length);
  assert.equal(res.json.bytes, live.reduce((sum, f) => sum + f.size, 0));
});

await test("blobs: content-addressed round-trip; a re-put is a no-op; nobody lists or deletes them (the sweep collects); bad hash, missing, too large", async () => {
  const content = "# hello\n\nsynced bytes";
  const hash = blobHash(content);
  const put = await call(`/api/blobs/f-doc1/${hash}`, {
    method: "PUT",
    token: OWNER,
    headers: { "content-type": "text/markdown" },
    body: content,
  });
  assert.equal(put.status, 200);
  assert.deepEqual(put.json, { stored: true, existed: false, hash, size: content.length });

  const again = await call(`/api/blobs/f-doc1/${hash}`, { method: "PUT", token: MEMBER, body: "different bytes, same address" });
  assert.equal(again.status, 200);
  assert.equal(again.json.existed, true, "the address already holds these bytes");
  const got = await call(`/api/blobs/f-doc1/${hash}`, { token: MEMBER });
  assert.equal(got.status, 200);
  assert.equal(got.text, content, "the first upload stands");
  assert.equal(got.headers.get("content-type"), "text/markdown");
  assert.equal(got.headers.get("cache-control"), "private, max-age=31536000, immutable", "an address never holds other bytes, so a browser may keep them");

  assert.equal((await call("/api/blobs/f-doc1", { token: OWNER })).status, 404, "no inventory to list");

  // A re-upload of the same bytes is a push about to name the copy again:
  // it is stored again, so the sweep's day starts over. Other bytes at the
  // address change nothing.
  const stored = fake.store.get(`blobs/f-doc1/${hash}`);
  stored.uploaded = new Date(Date.now() - 3 * 24 * 60 * 60 * 1000);
  await call(`/api/blobs/f-doc1/${hash}`, { method: "PUT", token: MEMBER, body: "different bytes, same address" });
  assert.ok(Date.now() - fake.store.get(`blobs/f-doc1/${hash}`).uploaded.getTime() > 2 * 24 * 60 * 60 * 1000, "other bytes leave its age alone");
  const back = await call(`/api/blobs/f-doc1/${hash}`, { method: "PUT", token: MEMBER, headers: { "content-type": "text/markdown" }, body: content });
  assert.equal(back.json.existed, true);
  assert.ok(Date.now() - fake.store.get(`blobs/f-doc1/${hash}`).uploaded.getTime() < 60_000, "the same bytes start its day over");
  assert.equal((await call(`/api/blobs/f-doc1/${hash}`, { token: MEMBER })).text, content);

  assert.equal((await call("/api/blobs/f-doc1/NOTHEX", { token: OWNER })).status, 400);
  assert.equal((await call("/api/blobs/Bad%20Id/" + hash, { token: OWNER })).status, 400);
  assert.equal((await call("/api/blobs", { token: OWNER })).status, 404);
  assert.equal((await call(`/api/blobs/f-doc1/${"0".repeat(16)}`, { token: OWNER })).status, 404);

  assert.equal((await call(`/api/blobs/f-doc1/${hash}`, { method: "DELETE", token: OWNER })).status, 405, "not even the superadmin deletes one");
  assert.equal((await call(`/api/blobs/f-doc1/${hash}`, { token: MEMBER })).text, content, "it is still there");

  const tooBig = new Uint8Array(25 * 1024 * 1024 + 1);
  const rejected = await call(`/api/blobs/f-doc1/${"a".repeat(16)}`, { method: "PUT", token: OWNER, body: tooBig });
  assert.equal(rejected.status, 413);
});

/* ---------- The version store ---------- */

const snapId = (ts, device = DEVICE) => `${String(ts).padStart(13, "0")}-${device}`;
const versionsIndex = (snapshots, horizonDays = null) => ({ version: 1, horizonDays, snapshots });
const versionEntry = (id, extra = {}) => ({
  id,
  ts: Number(id.slice(0, 13)),
  device: id.slice(14),
  reason: "interval",
  files: 3,
  bytes: 4096,
  digest: sha256(id),
  ...extra,
});
const T0 = 1756900000000;

await test('versions: no index until one is made; "*" creates it, the etag CAS\'s it, a stale base is 412', async () => {
  assert.equal((await call("/api/versions/index")).status, 401);
  assert.equal((await call("/api/versions/index", { token: OWNER })).status, 404);
  assert.equal((await call("/api/versions/index", { method: "POST", token: OWNER })).status, 405);
  assert.equal((await call("/api/versions/nonsense", { token: OWNER })).status, 404);

  const noBase = await call("/api/versions/index", { method: "PUT", token: OWNER, body: versionsIndex([]) });
  assert.equal(noBase.status, 428, "a PUT with no base etag never lands");

  const first = versionsIndex([versionEntry(snapId(T0))]);
  const created = await call("/api/versions/index", {
    method: "PUT",
    token: OWNER,
    headers: { "x-base-etag": "*" },
    body: first,
  });
  assert.equal(created.status, 200);
  assert.equal(created.json.snapshots, 1);

  // "*" is create-only, so the second device with the same idea loses — and
  // is told where the index actually is, the way a manifest race is settled.
  const raced = await call("/api/versions/index", {
    method: "PUT",
    token: MEMBER,
    headers: { "x-base-etag": "*" },
    body: first,
  });
  assert.equal(raced.status, 412);
  assert.equal(raced.json.etag, created.json.etag, "the loser is told where the index is");

  const got = await call("/api/versions/index", { token: MEMBER });
  assert.equal(got.status, 200);
  assert.equal(got.headers.get("x-versions-etag"), created.json.etag);
  assert.equal(got.headers.get("cache-control"), "no-store");
  assert.deepEqual(got.json, first, "a member reads the index");

  const second = versionsIndex([...first.snapshots, versionEntry(snapId(T0 + 600000, OTHER_DEVICE))], 90);
  const moved = await call("/api/versions/index", {
    method: "PUT",
    token: MEMBER,
    headers: { "x-base-etag": created.json.etag },
    body: second,
  });
  assert.equal(moved.status, 200, "a member mirrors too");
  assert.notEqual(moved.json.etag, created.json.etag);
  const stale = await call("/api/versions/index", {
    method: "PUT",
    token: OWNER,
    headers: { "x-base-etag": created.json.etag },
    body: second,
  });
  assert.equal(stale.status, 412);
  assert.equal(stale.json.etag, moved.json.etag, "and where to start the retry from");
});

await test("versions: the index's shape check — ids, devices, reasons, digests, the horizon and the size cap", async () => {
  const base = (await call("/api/versions/index", { token: OWNER })).headers.get("x-versions-etag");
  const put = (body) =>
    call("/api/versions/index", { method: "PUT", token: OWNER, headers: { "x-base-etag": base }, body });
  const good = versionEntry(snapId(T0));

  assert.equal((await put([])).status, 400, "an index is an object");
  assert.equal((await put({ version: 2, horizonDays: null, snapshots: [] })).status, 400);
  assert.equal((await put({ version: 1, horizonDays: -1, snapshots: [] })).status, 400);
  assert.equal((await put({ version: 1, horizonDays: null, snapshots: {} })).status, 400);
  assert.equal((await put(versionsIndex([versionEntry("not-an-id")]))).status, 400);
  assert.equal((await put(versionsIndex([{ ...good, device: "Bad Device" }]))).status, 400);
  assert.equal((await put(versionsIndex([{ ...good, reason: "vibes" }]))).status, 400);
  assert.equal((await put(versionsIndex([{ ...good, digest: good.digest.slice(0, 16) }]))).status, 400, "the whole sha256");
  assert.equal((await put(versionsIndex([{ ...good, files: -1 }]))).status, 400);
  assert.equal((await put(versionsIndex([{ ...good, label: 7 }]))).status, 400);
  assert.equal((await put(versionsIndex([{ ...good, restoredFrom: "yesterday" }]))).status, 400);
  assert.equal((await put(versionsIndex([good, good]))).status, 400, "one id names one snapshot");

  const oversized = await call("/api/versions/index", {
    method: "PUT",
    token: OWNER,
    headers: { "x-base-etag": base },
    body: JSON.stringify({ version: 1, horizonDays: null, snapshots: [], pad: "x".repeat(1024 * 1024) }),
  });
  assert.equal(oversized.status, 413);

  const ok = await put(versionsIndex([{ ...good, pinned: true, label: "before the rewrite", restoredFrom: null }], 365));
  assert.equal(ok.status, 200, "a named, pinned, restored row is fine");
});

await test("versions: snapshots and blobs are immutable and create-only; the inventory pages; the caps hold", async () => {
  const id = snapId(T0);
  assert.equal((await call(`/api/versions/snapshots/${id}`, { token: OWNER })).status, 404);
  assert.equal((await call("/api/versions/snapshots/not-an-id", { token: OWNER })).status, 400);

  const snapshot = gzipSync(Buffer.from(JSON.stringify({ version: 1, ts: T0, files: { "Home.md": { h: "a", s: 1, m: 2 } } })));
  const put = await call(`/api/versions/snapshots/${id}`, { method: "PUT", token: OWNER, body: snapshot });
  assert.equal(put.status, 200);
  assert.deepEqual(put.json, { stored: true, existed: false, id, size: snapshot.length });
  const again = await call(`/api/versions/snapshots/${id}`, { method: "PUT", token: MEMBER, body: Buffer.from("other bytes") });
  assert.equal(again.json.existed, true, "an id already written stands");
  const gotSnapshot = await call(`/api/versions/snapshots/${id}`, { token: MEMBER });
  assert.deepEqual([...gotSnapshot.bytes], [...snapshot], "the bytes come back as the device wrote them");
  assert.equal(gotSnapshot.headers.get("content-type"), "application/gzip");

  const content = "one\ntwo\nthree\n";
  const hash = sha256(content);
  const body = gzipSync(Buffer.from(content));
  const stored = await call(`/api/versions/blobs/${hash}`, { method: "PUT", token: MEMBER, body });
  assert.deepEqual(stored.json, { stored: true, existed: false, hash, size: body.length });
  assert.equal((await call(`/api/versions/blobs/${hash}`, { method: "PUT", token: OWNER, body: Buffer.from("no") })).json.existed, true);
  assert.deepEqual([...(await call(`/api/versions/blobs/${hash}`, { token: OWNER })).bytes], [...body]);
  // A 16-hex prefix addresses a synced blob; a version blob is the whole hash.
  assert.equal((await call(`/api/versions/blobs/${hash.slice(0, 16)}`, { token: OWNER })).status, 400);
  assert.equal((await call(`/api/versions/blobs/${sha256("nothing")}`, { token: OWNER })).status, 404);
  assert.equal((await call("/api/versions/blobs", { method: "POST", token: OWNER })).status, 405);

  // The inventory is paged: this one prefix holds every version of every
  // file, so a listing answers a page and a cursor, never the whole bucket.
  for (let i = 0; i < 1001; i += 1) await fake.put(`versions/blobs/${sha256(`pad-${i}`)}`, "x");
  const page = await call("/api/versions/blobs", { token: OWNER });
  assert.equal(page.json.blobs.length, 1000);
  assert.ok(page.json.cursor, "there is more to come");
  assert.ok(page.json.blobs.every((b) => /^[a-f0-9]{64}$/.test(b.hash) && b.size > 0 && b.uploaded));
  const rest = await call(`/api/versions/blobs?cursor=${encodeURIComponent(page.json.cursor)}`, { token: OWNER });
  assert.equal(rest.json.blobs.length, 2, "the last pad and the real blob");
  assert.equal(rest.json.cursor, undefined, "the last page carries no cursor");

  assert.equal((await call(`/api/versions/blobs/${hash}`, { method: "DELETE", token: OWNER })).status, 200);
  assert.equal((await call(`/api/versions/blobs/${hash}`, { token: OWNER })).status, 404);
  assert.equal((await call(`/api/versions/snapshots/${id}`, { method: "DELETE", token: OWNER })).status, 200);
  assert.equal((await call(`/api/versions/snapshots/${id}`, { token: OWNER })).status, 404);

  const fatSnapshot = new Uint8Array(4 * 1024 * 1024 + 1);
  assert.equal((await call(`/api/versions/snapshots/${snapId(T0 + 1)}`, { method: "PUT", token: OWNER, body: fatSnapshot })).status, 413);
  const fatBlob = new Uint8Array(25 * 1024 * 1024 + 1);
  assert.equal((await call(`/api/versions/blobs/${sha256("huge")}`, { method: "PUT", token: OWNER, body: fatBlob })).status, 413);
});

/** The presence rows, as the database holds them — what a route wrote, read
 *  without going through one. */
const presenceRows = () => db.rows("SELECT * FROM presence ORDER BY device_id");
/** The leases, as the database holds them. */
const leaseRows = () => db.rows("SELECT * FROM leases ORDER BY path");
const holder = (answer, path) => answer.json.leases.find((l) => l.path === path)?.deviceId ?? null;
const writes = () => db.queries.filter((sql) => !reads(sql));

await test("poll: a GET only reads; a POST is the same poll carrying this device's beat", async () => {
  const ownerId = (await call("/api/meta", { token: OWNER })).json.you.memberId;
  db.queries.length = 0;
  const idle = await call("/api/poll", { token: OWNER });
  assert.equal(idle.status, 200);
  assert.equal(idle.json.seq, seqNow());
  assert.deepEqual(idle.json.presence, {}, "nobody has beaten yet");
  assert.deepEqual(writes(), [], "an idle poll writes nothing — the client decides when a write happens");

  const beat = await call("/api/poll", {
    method: "POST",
    token: OWNER,
    body: { name: "Sherin's MacBook Pro", path: "Projects/plan.md" },
  });
  assert.equal(beat.status, 200);
  assert.equal(beat.json.seq, seqNow(), "the number is the poll's job either way");
  const mine = beat.json.presence[DEVICE];
  assert.equal(mine.name, "Sherin's MacBook Pro", "the Mac's own name");
  assert.equal(mine.memberId, ownerId, "the person whose device it is");
  assert.equal(mine.path, "Projects/plan.md");
  assert.ok(Date.now() - mine.ts < 5000);

  // Alice is here and editing nothing: present, no path, her own person.
  const alice = await call("/api/poll", { method: "POST", token: MEMBER, device: OTHER_DEVICE, body: { path: null } });
  assert.equal(alice.status, 200);
  assert.equal(alice.json.presence[OTHER_DEVICE].memberId, ALICE.id, "who else is here names a person");
  assert.equal(alice.json.presence[OTHER_DEVICE].name, "Alice", "the person's name when the beat carries none");
  assert.equal(alice.json.presence[OTHER_DEVICE].path, undefined);
  assert.ok(alice.json.presence[DEVICE], "the owner's row survives somebody else's beat");
  assert.equal(presenceRows().length, 2, "a row per device, upserted");

  // A second beat from the same Mac moves its row; it never adds one.
  await call("/api/poll", { method: "POST", token: OWNER, body: { name: "Sherin's MacBook Pro", path: "Home.md" } });
  assert.equal(presenceRows().length, 2);
  assert.equal(presenceRows().find((r) => r.device_id === DEVICE).path, "Home.md");

  // A beat it cannot use is still a poll. No device header: it answers and
  // records nothing. A path that is not one: here, idle. Only a body that is
  // not JSON at all is refused — that is a broken client, not a beat.
  const anonymous = await call("/api/poll", { method: "POST", token: OWNER, device: null, body: { name: "?" } });
  assert.equal(anonymous.status, 200);
  assert.ok(anonymous.json.seq);
  assert.equal(presenceRows().length, 2, "nobody to attribute it to, so nothing written");
  const traversal = await call("/api/poll", { method: "POST", token: MEMBER, device: OTHER_DEVICE, body: { path: "../x" } });
  assert.equal(traversal.status, 200);
  assert.equal(traversal.json.presence[OTHER_DEVICE].path, undefined);
  assert.equal((await call("/api/poll", { method: "POST", token: OWNER, body: "not json" })).status, 400);

  // The poll answers two verbs.
  assert.equal((await call("/api/poll", { method: "PUT", token: OWNER, body: {} })).status, 405);
});

await test("poll: a lapsed row falls out of the window, the next beat sweeps it, and a leave is immediate", async () => {
  db.run(
    "INSERT INTO presence (device_id, member_id, device_name, path, ts, until) VALUES ('d-ghost', 'm-0000dead', 'Ghost', 'Old.md', ?, ?)",
    Date.now() - 10 * 60 * 1000,
    Date.now() - 1000,
  );
  const read = await call("/api/poll", { token: MEMBER });
  assert.ok(!read.json.presence["d-ghost"], "past its until, so not here");
  assert.ok(presenceRows().some((r) => r.device_id === "d-ghost"), "a GET reads, and sweeps nothing");
  await call("/api/poll", { method: "POST", token: OWNER, body: { name: "Sherin's MacBook Pro" } });
  assert.ok(!presenceRows().some((r) => r.device_id === "d-ghost"), "the next beat takes it, without a reaper");

  const leave = await call("/api/poll", { method: "POST", token: MEMBER, device: OTHER_DEVICE, body: { leave: true } });
  assert.equal(leave.status, 200);
  assert.equal(leave.json.seq, seqNow());
  assert.ok(!leave.json.presence[OTHER_DEVICE], "gone in the answer to the leave itself");
  assert.ok(leave.json.presence[DEVICE]);
  assert.ok(!presenceRows().some((r) => r.device_id === OTHER_DEVICE));
});

await test("poll: last seen is the beat's to write, at most once an hour per person", async () => {
  const seen = async (id) =>
    (await call("/api/auth/members", { token: OWNER })).json.members.find((m) => m.id === id).lastSeenAt;
  const ownerId = (await call("/api/meta", { token: OWNER })).json.you.memberId;
  await call("/api/poll", { method: "POST", token: MEMBER, device: OTHER_DEVICE, body: {} });
  const first = await seen(ALICE.id);
  assert.ok(first && Date.now() - first < 5000, "a beat says the person was here");
  assert.ok((await seen(ownerId)) > 0, "the owner too, through the row the beat attributed to them");

  // Within the hour: the beat writes its own row and leaves hers alone.
  const halfHourAgo = Date.now() - 30 * 60 * 1000;
  db.run("UPDATE members SET last_seen_at = ? WHERE id = ?", halfHourAgo, ALICE.id);
  await call("/api/poll", { method: "POST", token: MEMBER, device: OTHER_DEVICE, body: {} });
  assert.equal(await seen(ALICE.id), halfHourAgo, "not on every beat");
  // Past it: moved.
  db.run("UPDATE members SET last_seen_at = ? WHERE id = ?", Date.now() - 2 * 60 * 60 * 1000, ALICE.id);
  await call("/api/poll", { method: "POST", token: MEMBER, device: OTHER_DEVICE, body: {} });
  assert.ok(Date.now() - (await seen(ALICE.id)) < 5000, "an hour stale, and the beat writes it");
  // And never from authenticating: a member's GET poll is a request, not a beat.
  db.run("UPDATE members SET last_seen_at = ? WHERE id = ?", Date.now() - 2 * 60 * 60 * 1000, ALICE.id);
  const stale = await seen(ALICE.id);
  await call("/api/poll", { token: MEMBER, device: OTHER_DEVICE });
  await call("/api/files", { token: MEMBER, device: OTHER_DEVICE });
  assert.equal(await seen(ALICE.id), stale);
});

await test("poll: revoking a Mac or removing a person takes them out of presence and their leases at once", async () => {
  const invite = async (email, body) =>
    call("/api/auth/invites", {
      method: "POST",
      token: OWNER,
      body: { email, codeHash: sha256(body), expiresAt: Date.now() + DAY },
    });
  const join = async (body, deviceId) =>
    (await call("/api/auth/join", { method: "POST", body: { code: code(body), deviceId, deviceName: "Air" } })).json;

  await invite("gail@example.com", "GGGGGGGGGGGGGGGGGGGG");
  const gail = await join("GGGGGGGGGGGGGGGGGGGG", "d-gail");
  await call("/api/poll", { method: "POST", token: gail.token, device: "d-gail", body: { name: "Air", path: "Gail.md" } });
  assert.ok(presenceRows().some((r) => r.device_id === "d-gail"));
  assert.ok(leaseRows().some((r) => r.device_id === "d-gail"));
  assert.equal((await call(`/api/auth/devices/${gail.tokenId}`, { method: "DELETE", token: OWNER })).status, 204);
  assert.ok(!presenceRows().some((r) => r.device_id === "d-gail"), "not 'here now' for the TTL's minute and a half");
  assert.ok(!leaseRows().some((r) => r.device_id === "d-gail"), "…and not holding a document anyone else wants");

  await invite("hal@example.com", "HHHHHHHHHHHHHHHHHHHH");
  const hal = await join("HHHHHHHHHHHHHHHHHHHH", "d-hal");
  await call("/api/poll", { method: "POST", token: hal.token, device: "d-hal", body: { name: "Air", path: "Hal.md" } });
  assert.ok(presenceRows().some((r) => r.member_id === hal.member.id));
  assert.ok(leaseRows().some((r) => r.member_id === hal.member.id));
  assert.equal((await call(`/api/auth/members/${hal.member.id}`, { method: "DELETE", token: OWNER })).status, 204);
  assert.ok(!presenceRows().some((r) => r.member_id === hal.member.id), "the person goes, and so does their row");
  assert.ok(!leaseRows().some((r) => r.member_id === hal.member.id), "…and their lease");
  assert.ok(presenceRows().some((r) => r.device_id === DEVICE), "nobody else's");
});

await test("leases: a beat that names a document claims it, and of two Macs racing for one exactly one holds it", async () => {
  db.run("DELETE FROM leases");
  const ownerId = (await call("/api/meta", { token: OWNER })).json.you.memberId;
  const idle = await call("/api/poll", { token: OWNER });
  assert.deepEqual(idle.json.leases, [], "the poll says who holds what — here, nobody");

  const mine = await call("/api/poll", { method: "POST", token: OWNER, body: { name: "Studio", path: "Projects/Plan.md" } });
  assert.equal(mine.status, 200);
  assert.equal(mine.json.leases.length, 1);
  const lease = mine.json.leases[0];
  assert.equal(lease.path, "projects/plan.md", "keyed lowercased: one file on a case-insensitive disk is one lock");
  assert.equal(lease.deviceId, DEVICE);
  assert.equal(lease.memberId, ownerId, "the holder is a person, resolved the way presence resolves them");
  assert.equal(lease.name, "Studio");
  assert.ok(lease.until > Date.now() && lease.until <= Date.now() + 90_000, "it lives as long as the beat that carries it");

  // Alice opens the same document under the other spelling: refused, and the
  // answer to her own beat says who has it.
  const hers = await call("/api/poll", { method: "POST", token: MEMBER, device: OTHER_DEVICE, body: { path: "projects/plan.md" } });
  assert.equal(hers.status, 200, "a refused claim is still a poll");
  assert.equal(holder(hers, "projects/plan.md"), DEVICE);
  assert.equal(leaseRows().length, 1);
  assert.equal(leaseRows()[0].device_id, DEVICE, "nothing moved");
  assert.equal(hers.json.presence[OTHER_DEVICE].path, "projects/plan.md", "she is here with it open all the same");

  // Two Macs arriving at a free document together: one row, one holder, and
  // both answers name the same one.
  const [a, b] = await Promise.all([
    call("/api/poll", { method: "POST", token: OWNER, device: "d-laptop", body: { name: "Laptop", path: "Race.md" } }),
    call("/api/poll", { method: "POST", token: MEMBER, device: OTHER_DEVICE, body: { path: "Race.md" } }),
  ]);
  const won = leaseRows().filter((r) => r.path === "race.md");
  assert.equal(won.length, 1, "exactly one wins");
  assert.ok(["d-laptop", OTHER_DEVICE].includes(won[0].device_id));
  assert.equal(holder(b, "race.md"), won[0].device_id);
  assert.ok([null, won[0].device_id].includes(holder(a, "race.md")), "the first answer can predate the second claim, never contradict it");

  // An idle poll reads them and writes nothing.
  db.queries.length = 0;
  const read = await call("/api/poll", { token: MEMBER, device: OTHER_DEVICE });
  assert.equal(holder(read, "projects/plan.md"), DEVICE);
  assert.deepEqual(writes(), []);
});

await test("leases: the holder's beat renews, a non-holder's changes nothing, and moving on lets go", async () => {
  db.run("DELETE FROM leases");
  await call("/api/poll", { method: "POST", token: OWNER, body: { name: "Studio", path: "Notes.md" } });
  db.run("UPDATE leases SET until = ? WHERE path = 'notes.md'", Date.now() + 10_000);
  await call("/api/poll", { method: "POST", token: MEMBER, device: OTHER_DEVICE, body: { path: "Notes.md" } });
  const before = leaseRows()[0].until;
  assert.ok(before < Date.now() + 11_000, "a renewal by the non-holder does nothing");
  await call("/api/poll", { method: "POST", token: OWNER, body: { name: "Studio", path: "Notes.md" } });
  assert.ok(leaseRows()[0].until > before + 60_000, "the holder's next beat moves it out by the TTL");

  // A beat that names another document lets go of this one and claims that.
  const moved = await call("/api/poll", { method: "POST", token: OWNER, body: { name: "Studio", path: "Other.md" } });
  assert.deepEqual(leaseRows().map((r) => r.path), ["other.md"], "one Mac, one document");
  assert.equal(holder(moved, "notes.md"), null);
  // So the Mac that was waiting gets it on its own next beat.
  const now = await call("/api/poll", { method: "POST", token: MEMBER, device: OTHER_DEVICE, body: { path: "Notes.md" } });
  assert.equal(holder(now, "notes.md"), OTHER_DEVICE);

  // A beat with nothing open lets go of everything; so does a leave.
  await call("/api/poll", { method: "POST", token: OWNER, body: { name: "Studio" } });
  assert.deepEqual(leaseRows().map((r) => r.device_id), [OTHER_DEVICE]);
  await call("/api/poll", { method: "POST", token: MEMBER, device: OTHER_DEVICE, body: { leave: true } });
  assert.deepEqual(leaseRows(), []);
});

await test("leases: a lapsed one is takeable and swept, and take claims a live one", async () => {
  db.run("DELETE FROM leases");
  db.run(
    "INSERT INTO leases (path, device_id, member_id, device_name, until) VALUES ('old.md', 'd-ghost', 'm-0000dead', 'Ghost', ?)",
    Date.now() - 1000,
  );
  const read = await call("/api/poll", { token: OWNER });
  assert.equal(holder(read, "old.md"), null, "past its until, nobody holds it");
  const taken = await call("/api/poll", { method: "POST", token: MEMBER, device: OTHER_DEVICE, body: { path: "Old.md" } });
  assert.equal(holder(taken, "old.md"), OTHER_DEVICE, "a lapsed lease is free to claim, with no take");

  db.run(
    "INSERT INTO leases (path, device_id, member_id, device_name, until) VALUES ('gone.md', 'd-ghost', 'm-0000dead', 'Ghost', ?)",
    Date.now() - 1000,
  );
  await call("/api/poll", { method: "POST", token: OWNER, body: { name: "Studio" } });
  assert.ok(!leaseRows().some((r) => r.path === "gone.md"), "and the next beat sweeps one nobody wants, without a reaper");

  // Live and somebody else's: a plain claim is refused, take is not.
  const refused = await call("/api/poll", { method: "POST", token: OWNER, body: { name: "Studio", path: "Old.md" } });
  assert.equal(holder(refused, "old.md"), OTHER_DEVICE);
  const took = await call("/api/poll", { method: "POST", token: OWNER, body: { name: "Studio", path: "Old.md", take: true } });
  assert.equal(holder(took, "old.md"), DEVICE, "taking over is the same claim without the WHERE");
  assert.equal(leaseRows().find((r) => r.path === "old.md").device_name, "Studio");
  // And the Mac it was taken from cannot take it back by claiming again.
  const back = await call("/api/poll", { method: "POST", token: MEMBER, device: OTHER_DEVICE, body: { path: "Old.md" } });
  assert.equal(holder(back, "old.md"), DEVICE);
  await call("/api/poll", { method: "POST", token: OWNER, body: { name: "Studio" } });
});

await test("presence: a beat says how long it holds — 90 s at the least and when it says nothing, 15 min at the most — and its row and its lease lapse then", async () => {
  db.run("DELETE FROM presence");
  db.run("DELETE FROM leases");
  const beat = (ttl, path = "Ttl.md") =>
    call("/api/poll", { method: "POST", token: OWNER, body: { name: "Mac", path, ...(ttl === undefined ? {} : { ttl }) } });
  const held = async (ttl) => {
    const t0 = Date.now();
    await beat(ttl);
    const row = presenceRows().find((r) => r.device_id === DEVICE);
    return { span: row.until - row.ts, row, lease: leaseRows().find((r) => r.path === "ttl.md"), t0 };
  };

  const idle = await held(600_000);
  assert.equal(idle.span, 600_000, "an idle device's beat holds for as long as it says");
  assert.ok(idle.row.ts >= idle.t0 && idle.row.ts <= Date.now());
  assert.equal(idle.lease.until, idle.row.until, "its lease is held to the same moment");
  assert.equal((await held(1000)).span, 90_000, "never shorter than a minute and a half");
  assert.equal((await held(10 * 60 * 60 * 1000)).span, 15 * 60 * 1000, "never longer than a quarter of an hour");
  assert.equal((await held(undefined)).span, 90_000, "a beat that says nothing holds for the shortest");
  assert.equal((await held("long")).span, 90_000, "…and so does one that says nonsense");
  assert.equal((await held(123_456.7)).span, 123_457);

  // Reads and sweeps go by until: a row whose last beat is long ago but
  // whose ttl still holds is here; one whose until has passed is not.
  db.run(
    "INSERT INTO presence (device_id, member_id, device_name, path, ts, until) VALUES ('d-still', ?, 'Still', NULL, ?, ?), ('d-lapsed', ?, 'Lapsed', NULL, ?, ?)",
    ALICE.id, Date.now() - 10 * 60 * 1000, Date.now() + 5 * 60 * 1000,
    ALICE.id, Date.now() - 60 * 1000, Date.now() - 1,
  );
  const read = await call("/api/poll", { token: MEMBER, device: OTHER_DEVICE });
  assert.ok(read.json.presence["d-still"], "ten minutes since its beat, inside its ttl");
  assert.ok(!read.json.presence["d-lapsed"], "a minute since its beat, past its ttl");
  await beat(undefined);
  assert.deepEqual(presenceRows().map((r) => r.device_id).filter((d) => d.startsWith("d-") && d !== DEVICE), ["d-still"], "the next beat sweeps what lapsed, and only that");

  // A leave is immediate, whatever was said.
  await call("/api/poll", { method: "POST", token: OWNER, body: { leave: true } });
  assert.ok(!presenceRows().some((r) => r.device_id === DEVICE));
  assert.ok(!leaseRows().some((r) => r.device_id === DEVICE));
  db.run("DELETE FROM presence");
});

/* ---------- Spaces ---------- */

// Jo and Kim, two more members, and the folders the tests below make — each
// builds on what the one before it left.
let JO;
let KIM;
let FINANCE;
let PLANS;
const spaceCall = (id) => (path, opts = {}) => call(`/api/spaces/${id}${path}`, opts);
const mySpaces = async (token, device = DEVICE) => (await call("/api/spaces", { token, device })).json.spaces;
const polledSpaces = async (token, device = DEVICE) => (await call("/api/poll", { token, device })).json.spaces;
/** Invite an address and trade the code in on a Mac: `{token, tokenId, member}`. */
async function joinAs(email, name, body, deviceId) {
  const invited = await call("/api/auth/invites", {
    method: "POST",
    token: OWNER,
    body: { email, name, codeHash: sha256(body), expiresAt: Date.now() + DAY },
  });
  assert.equal(invited.status, 201, invited.text);
  const joined = await call("/api/auth/join", { method: "POST", body: { code: code(body), deviceId, deviceName: `${name}'s Air` } });
  assert.equal(joined.status, 201, joined.text);
  return joined.json;
}

await test("spaces: anyone shares a folder from their My files — it answers the people it is shared with and its owner, and to everyone else, the superadmin included, it does not exist", async () => {
  JO = await joinAs("jo@example.com", "Jo", "JJJJJJJJJJJJJJJJJJJJ", "d-jo");
  KIM = await joinAs("kim@example.com", "Kim", "KKKKKKKKKKKKKKKKKKKK", "d-kim");
  const alices = await myFiles(MEMBER);
  await myFiles(JO.token);
  const before = db.value("SELECT COUNT(*) FROM spaces");

  const id = shareId();
  const made = await share(MEMBER, { id, name: "  Finance ", members: [JO.member.id] });
  assert.equal(made.status, 201, made.text);
  FINANCE = made.json.space;
  assert.equal(FINANCE.id, id, "the id is the one her device minted");
  assert.equal(FINANCE.kind, "folder");
  assert.equal(FINANCE.name, "Finance");
  assert.equal(FINANCE.by, ALICE.id);
  assert.equal(FINANCE.parent, alices.id, "it sits in her My files — and she is told so, because she can open that");
  assert.equal(FINANCE.owner, ALICE.id, "whose My files it is in: what tells two shares of one name apart");
  assert.deepEqual(FINANCE.members, [JO.member.id], "it is shared with whoever she named — not with her: hers it is already");
  assert.deepEqual(FINANCE.above, [ALICE.id], "she opens it because she opens the folder it sits in");

  // The same id from her again is the same share: a device that never heard the answer asks again.
  const again = await share(MEMBER, { id, name: "Finance", members: [KIM.member.id] });
  assert.equal(again.status, 201);
  assert.deepEqual(again.json.space.members, [JO.member.id, KIM.member.id].sort(), "with those people added");
  assert.equal(db.value("SELECT COUNT(*) FROM spaces WHERE id = ?", id), 1);
  assert.equal((await call(`/api/spaces/${id}/members/${KIM.member.id}`, { method: "DELETE", token: MEMBER })).status, 204);
  // Anybody else's is taken, and so is hers for another thing.
  const taken = await share(JO.token, { id, name: "Finance" });
  assert.equal(taken.status, 409);
  assert.equal(taken.json.code, "id_taken");
  assert.equal((await share(MEMBER, { id, name: "Finance", kind: "document" })).status, 409);

  // A name is a folder's or a file's name on every device it reaches.
  for (const name of ["", "   ", "a/b", "a:b", ".hidden", "..", "x".repeat(201), 7]) {
    assert.equal((await share(MEMBER, { name })).status, 400, JSON.stringify(name));
  }
  const long = await share(MEMBER, { name: "A sentence of a title that is longer than eighty characters, as a document's name may well be" });
  assert.equal(long.status, 201);
  assert.equal((await call(`/api/spaces/${long.json.space.id}`, { method: "DELETE", token: MEMBER })).json.kept, false);
  for (const bad of ["nope", "p-0a1b2c3d", "s-123", "s-0123ABCD", 7]) {
    assert.equal((await share(MEMBER, { name: "X", id: bad })).status, 400, `id ${bad}`);
  }
  assert.equal((await share(MEMBER, { name: "X", kind: "restricted" })).status, 400);
  // Only people here can be shared with.
  const stranger = await share(MEMBER, { name: "X", members: ["m-00000000"] });
  assert.equal(stranger.status, 400);
  assert.deepEqual(stranger.json.unknown, ["m-00000000"]);
  const erin = db.value("SELECT id FROM members WHERE email = 'erin@example.com'");
  assert.deepEqual((await share(MEMBER, { name: "X", members: [erin] })).json.unknown, [erin], "a removed person is not here");
  for (const members of ["jo", ["jo"], [7], { id: JO.member.id }]) {
    assert.equal((await share(MEMBER, { name: "X", members })).status, 400);
  }
  // A share sits in a section its maker can open, that holds folders — never Library.
  const library = await share(MEMBER, { name: "X", parent: "" });
  assert.equal(library.status, 400);
  assert.match(library.json.error, /Nothing in Library is shared separately/);
  assert.equal((await share(MEMBER, { name: "X", parent: (await myFiles(OWNER)).id })).status, 404, "somebody else's My files is no place she knows");
  assert.equal((await share(MEMBER, { name: "X", parent: "s-00000000" })).status, 404);
  assert.equal((await share(MEMBER, { name: "X", parent: "nope" })).status, 400);
  assert.equal(db.value("SELECT COUNT(*) FROM spaces"), before + 1, "a refused request made nothing");

  // The same item shared from two of her devices at once is one share: the second asks under an id of its
  // own, for what sits where the first one's item was and is, and is answered the first — with its people as well.
  const twice = await call("/api/spaces", { method: "POST", token: MEMBER, body: { id: shareId(), kind: "folder", name: "Twice", parent: alices.id, dir: "Work", was: "Work/Twice", members: [JO.member.id] } });
  const again2 = await call("/api/spaces", { method: "POST", token: MEMBER, body: { id: shareId(), kind: "folder", name: "Twice", parent: alices.id, dir: "Work", was: "Work/Twice", members: [KIM.member.id] } });
  assert.deepEqual([again2.status, again2.json.space.id, again2.json.space.members], [201, twice.json.space.id, [JO.member.id, KIM.member.id].sort()]);
  const another = await call("/api/spaces", { method: "POST", token: MEMBER, body: { id: shareId(), kind: "folder", name: "Twice", parent: alices.id, dir: "Home", was: "Home/Twice" } });
  assert.notEqual(another.json.space.id, twice.json.space.id, "a folder of the same name somewhere else is another thing");
  for (const made of [twice, another]) assert.equal((await call(`/api/spaces/${made.json.space.id}`, { method: "DELETE", token: MEMBER })).json.kept, false);

  // Names need not be unique: Jo's own Finance is another share.
  const twin = (await share(JO.token, { name: "Finance" })).json.space;
  assert.notEqual(twin.id, FINANCE.id);
  assert.equal(twin.owner, JO.member.id);
  assert.deepEqual([twin.members, twin.above], [[], [JO.member.id]], "shared with nobody yet, it is a section of its own all the same");

  // Each person is told about what they can open, and nothing else.
  const told = async (token, device) => (await mySpaces(token, device)).filter((x) => x.kind !== "private").map((x) => x.id).sort();
  assert.ok((await told(MEMBER)).includes(FINANCE.id));
  assert.deepEqual(await told(JO.token, "d-jo"), [FINANCE.id, twin.id].sort());
  assert.deepEqual(await told(KIM.token, "d-kim"), []);
  assert.deepEqual(await told(OWNER), (await told(OWNER)).filter((x) => x !== FINANCE.id), "an owner is told nothing: no name, no lock, no count");
  // Somebody it is shared with is not told where it sits: not the section, so not its name or its path.
  const jos = (await mySpaces(JO.token, "d-jo")).find((x) => x.id === FINANCE.id);
  assert.equal(jos.parent, null);
  assert.deepEqual([jos.owner, jos.members, jos.above], [ALICE.id, [JO.member.id], [ALICE.id]], "who can open it, they are told");

  // To anyone who cannot open it, every route is the 404 an id nobody minted gets.
  const unknown = await call("/api/spaces/s-00000000/files", { token: OWNER });
  assert.equal(unknown.status, 404);
  const routes = [
    ["GET", "/files"],
    ["POST", "/files"],
    ["GET", "/blobs/f-abc123"],
    ["GET", "/blobs/f-abc123/0123456789abcdef"],
    ["GET", "/versions/index"],
    ["PATCH", ""],
    ["DELETE", ""],
    ["POST", "/restore"],
    ["PUT", `/members/${KIM.member.id}`],
    ["DELETE", `/members/${JO.member.id}`],
  ];
  for (const [who, token, device] of [["the superadmin", OWNER, DEVICE], ["a member outside it", KIM.token, "d-kim"]]) {
    for (const [method, path] of routes) {
      const body = method === "PUT" || method === "PATCH" || method === "POST" ? { body: {} } : {};
      const res = await call(`/api/spaces/${FINANCE.id}${path}`, { method, token, device, ...body });
      assert.equal(res.status, 404, `${who}: ${method} ${path}`);
      assert.deepEqual(res.json, unknown.json, "the same answer, to the letter");
    }
  }
  assert.equal((await call(`/api/spaces/${FINANCE.id}/files`, { token: MEMBER })).status, 200, "its owner gets in");
  assert.equal((await call(`/api/spaces/${FINANCE.id}/files`, { token: JO.token, device: "d-jo" })).status, 200, "and the people it is shared with");
  for (const bad of ["nope", "s-123", "m-0123abcd", "s-0123ABCD"]) {
    assert.equal((await call(`/api/spaces/${bad}/files`, { token: OWNER })).status, 400, bad);
  }
  assert.equal((await call(`/api/spaces/${FINANCE.id}/files`)).status, 401, "and nobody without a bearer");
  assert.equal((await call(`/api/spaces/${FINANCE.id}/nothing`, { token: MEMBER })).status, 404);
  assert.equal((await call("/api/spaces", { method: "DELETE", token: MEMBER })).status, 405);

  // One that holds nothing has nothing to restore: deleting it erases it.
  const gone = await call(`/api/spaces/${twin.id}`, { method: "DELETE", token: JO.token, device: "d-jo" });
  assert.deepEqual(gone.json, { deleted: true, kept: false, purged: 0, remaining: false });
  assert.equal(db.value("SELECT COUNT(*) FROM spaces WHERE id = ?", twin.id), 0);
});

await test("spaces: a space syncs like the workspace does — its own list, blobs and versions — and the poll says where each one is", async () => {
  const finance = spaceCall(FINANCE.id);
  const jo = { token: JO.token, device: "d-jo" };
  const sharedBefore = seqNow();
  const got = await finance("/files", { token: MEMBER });
  assert.equal(got.status, 200);
  assert.deepEqual(got.json, { files: [], whole: true, seq: 1, name: "Finance", pages: {}, mounts: {} }, "no tags: they are Library's");
  assert.equal(FINANCE.seq, 1, "the number the space was made with");
  assert.deepEqual((await finance("/files?since=1", { token: MEMBER })).json, { files: [], seq: 1, name: "Finance" });

  const body = "# Budget\n";
  const hash = blobHash(body);
  assert.equal((await finance(`/blobs/f-budget01/${hash}`, { method: "PUT", ...jo, body })).status, 200);
  assert.ok(fake.store.has(`spaces/${FINANCE.id}/blobs/f-budget01/${hash}`), "under the space's own prefix");
  assert.ok(!fake.store.has(`blobs/f-budget01/${hash}`), "and nowhere the shared workspace reaches");
  assert.equal((await call(`/api/blobs/f-budget01/${hash}`, { token: MEMBER })).status, 404, "asking the shared workspace for it by id finds nothing");
  assert.equal((await finance(`/blobs/f-budget01/${hash}`, { token: MEMBER })).text, body);

  const next = manifest(1, { "f-budget01": fileEntry("Budget.md", 1, body) });
  const put = await putList(next, { ...jo, space: FINANCE.id });
  assert.equal(put.status, 200, put.text);
  const seq1 = put.json.seq;
  assert.equal(seq1, 2);
  const nothing = { seq: 1, files: {}, tombstones: {}, public: {}, mounts: {} };
  const stale = await putList(manifest(2, { "f-budget01": fileEntry("Budget.md", 2, "b2") }), { token: MEMBER, space: FINANCE.id, over: nothing });
  assert.deepEqual([stale.status, stale.json.code], [409, "stale"]);
  assert.equal(seqNow(), sharedBefore, "the shared list did not move");
  assert.ok(!JSON.stringify(await listNow(OWNER)).includes("Budget"), "…and names nothing in the folder");

  // One poll says which spaces the caller can open and the number each list is at.
  db.queries.length = 0;
  const polled = await call("/api/poll", { token: JO.token, device: "d-jo" });
  assert.deepEqual(writes(), [], "still a poll that only reads");
  assert.deepEqual(
    polled.json.spaces.filter((x) => x.kind !== "private").map((x) => [x.id, x.kind, x.name, x.seq]),
    [[FINANCE.id, "folder", "Finance", seq1]],
  );
  assert.deepEqual(polled.json.spaces.find((x) => x.id === FINANCE.id).members, FINANCE.members);
  assert.deepEqual((await polledSpaces(KIM.token, "d-kim")).filter((x) => x.kind !== "private"), [], "somebody outside it is told nothing");
  assert.ok(!(await polledSpaces(OWNER)).some((x) => x.id === FINANCE.id));

  // The version store is the space's own too.
  const sharedIndex = fake.store.get("versions/index.json")?.etag;
  const index = await finance("/versions/index", { method: "PUT", token: MEMBER, headers: { "x-base-etag": "*" }, body: versionsIndex([]) });
  assert.equal(index.status, 200, index.text);
  assert.ok(fake.store.has(`spaces/${FINANCE.id}/versions/index.json`));
  assert.equal(fake.store.get("versions/index.json")?.etag, sharedIndex, "the workspace's own index is as it was");
  assert.equal((await finance("/versions/index", { token: MEMBER })).status, 200);

  // The home page is the shared workspace's to choose.
  const home = await putList({ ...next, public: { front: { file: "f-budget01", root: true, by: "m-1a2b3c4d", at: 1757000000000 } } }, { token: MEMBER, space: FINANCE.id });
  assert.equal(home.status, 400);
  assert.ok(/home page/.test(home.json.error));
});

await test("spaces: everyone has a My files of their own — made the first time they ask, never anybody else's, and not a thing to rename, share, move or delete", async () => {
  const jo = { token: JO.token, device: "d-jo" };
  const first = await call("/api/spaces/private", { method: "PUT", ...jo });
  assert.equal(first.status, 200, first.text);
  const mine = first.json.space;
  assert.equal(mine.id, `p-${JO.member.id.slice(2)}`, "the person's own id, so asking twice cannot make two");
  assert.equal(mine.kind, "private");
  assert.equal(mine.name, "My files");
  assert.deepEqual([mine.parent, mine.owner, mine.members, mine.above], [null, JO.member.id, [JO.member.id], []]);
  assert.deepEqual((await call("/api/spaces/private", { method: "PUT", ...jo })).json.space, mine, "asking again changes nothing");
  assert.equal(db.value("SELECT COUNT(*) FROM spaces WHERE id = ?", mine.id), 1);
  assert.ok((await polledSpaces(JO.token, "d-jo")).some((s) => s.id === mine.id), "and their poll lists it");
  assert.equal((await call("/api/spaces/private", jo)).status, 405);

  const priv = spaceCall(mine.id);
  assert.equal((await priv("/files", jo)).status, 200);
  assert.ok(sectionExists(mine.id));
  for (const [who, token] of [["another member", MEMBER], ["an owner", OWNER]]) {
    assert.equal((await priv("/files", { token })).status, 404, `${who} cannot open it`);
  }
  assert.equal((await priv(`/members/${ALICE.id}`, { method: "PUT", ...jo })).status, 409, "one person, never another");
  assert.equal((await priv(`/members/${JO.member.id}`, { method: "DELETE", ...jo })).status, 409);
  assert.equal((await priv("", { method: "PATCH", ...jo, body: { name: "Mine" } })).status, 409);
  assert.equal((await priv("", { method: "PATCH", ...jo, body: { parent: FINANCE.id } })).status, 409);
  const stays = await priv("", { method: "DELETE", ...jo });
  assert.equal(stays.status, 409);
  assert.match(stays.json.error, /Share a folder or a document in it instead/);

  // The superadmin has one like anybody: they are a person from their first device on.
  const me = (await call("/api/meta", { token: OWNER })).json.you.memberId;
  const own = await call("/api/spaces/private", { method: "PUT", token: OWNER });
  assert.equal(own.json.space.id, `p-${me.slice(2)}`);
  // A space is its rows: with no database there is nothing to answer for one.
  for (const bindings of [{ OWNER_TOKEN: KEY, DATA: fake }, { OWNER_TOKEN: KEY, DATA: fake, DB: brokenD1() }]) {
    assert.equal((await call("/api/spaces", { token: OWNER, bindings })).status, 503);
    assert.equal((await call(`/api/spaces/${own.json.space.id}/files`, { token: OWNER, bindings })).status, 503);
  }
});

await test("spaces: everyone on a share adds and takes off people and renames it, and may leave; its owner is never taken off, and it stays a section with nobody on it; a person removed from the workspace leaves what was shared with them and keeps their My files", async () => {
  const finance = spaceCall(FINANCE.id);
  const jo = { token: JO.token, device: "d-jo" };
  const kim = { token: KIM.token, device: "d-kim" };

  const added = await finance(`/members/${KIM.member.id}`, { method: "PUT", ...jo });
  assert.equal(added.status, 200, "Jo did not share the folder, and shares it on all the same");
  assert.deepEqual(added.json.space.members, [JO.member.id, KIM.member.id].sort());
  const twice = await finance(`/members/${KIM.member.id}`, { method: "PUT", ...jo });
  assert.deepEqual(twice.json.space.members, added.json.space.members, "adding twice is adding once");
  assert.equal((await finance("/files", kim)).status, 200, "and Kim is in, on her next request");
  assert.equal((await finance("/members/m-00000000", { method: "PUT", ...jo })).status, 404, "only people in the workspace");
  assert.equal((await finance("/members/nope", { method: "PUT", ...jo })).status, 400);
  assert.equal((await finance(`/members/${KIM.member.id}`, { method: "POST", ...jo })).status, 405);

  const renamed = await finance("", { method: "PATCH", ...kim, body: { name: "Finance 2026" } });
  assert.equal(renamed.json.space.name, "Finance 2026");
  assert.equal((await finance("", { method: "PATCH", ...kim, body: { name: "a/b" } })).status, 400);
  assert.equal((await polledSpaces(MEMBER)).find((s) => s.id === FINANCE.id).name, "Finance 2026", "everyone who can open it hears the new name on their next poll");

  // Where it sits, and whether it is at all, are its folder's people's to say: Alice's alone.
  for (const [what, ask] of [["move it", { method: "PATCH", body: { parent: (await myFiles(KIM.token)).id } }], ["delete it", { method: "DELETE" }]]) {
    const refused = await finance("", { ...kim, ...ask });
    assert.equal(refused.status, 403, `somebody it is shared with does not ${what}`);
    assert.match(refused.json.error, /You can leave it instead/);
  }
  // Alice cannot be taken off: she opens it through the folder it sits in.
  const owner = await finance(`/members/${ALICE.id}`, { method: "DELETE", ...kim });
  assert.equal(owner.status, 409);
  assert.match(owner.json.error, /nothing in a folder is kept from that folder's people/);
  assert.equal((await finance("/files", { token: MEMBER })).status, 200);
  assert.equal((await finance(`/members/${ALICE.id}`, { method: "PUT", ...kim })).status, 200, "shared with her by name as well, she is on it twice over");
  assert.equal((await finance(`/members/${ALICE.id}`, { method: "DELETE", ...kim })).status, 204, "and that is taken back");

  // Kim takes Jo off; then leaves herself, the last one on it.
  assert.equal((await finance(`/members/${JO.member.id}`, { method: "DELETE", ...kim })).status, 204);
  assert.equal((await finance("/files", jo)).status, 404, "to Jo it no longer exists");
  assert.deepEqual((await polledSpaces(JO.token, "d-jo")).filter((s) => s.id === FINANCE.id), [], "which is how his Mac learns to delete its copy");
  assert.equal((await finance(`/members/${JO.member.id}`, { method: "DELETE", ...kim })).status, 404, "it is not shared with him to take back");
  assert.equal((await finance(`/members/${KIM.member.id}`, { method: "DELETE", ...kim })).status, 204, "the last one leaves like any other");
  const alone = (await mySpaces(MEMBER)).find((s) => s.id === FINANCE.id);
  assert.deepEqual([alone.members, alone.above, alone.parent !== null], [[], [ALICE.id], true], "shared with nobody, it is Alice's still — and shared again at once");
  assert.equal((await finance(`/members/${KIM.member.id}`, { method: "PUT", token: MEMBER })).status, 200);
  assert.equal((await finance(`/members/${JO.member.id}`, { method: "PUT", token: MEMBER })).status, 200);

  // Removed from the workspace, Kim leaves what was shared with her and keeps her My files — and what she shared from it stays its people's.
  const kims = await myFiles(KIM.token);
  const hers = (await share(KIM.token, { name: "Kim's notes", members: [JO.member.id] })).json.space;
  assert.equal((await call(`/api/auth/members/${KIM.member.id}`, { method: "DELETE", token: OWNER })).status, 204);
  assert.deepEqual(db.rows("SELECT space_id FROM space_members WHERE member_id = ?", KIM.member.id), [{ space_id: kims.id }]);
  assert.ok(!(await mySpaces(MEMBER)).find((s) => s.id === FINANCE.id).members.includes(KIM.member.id));
  assert.equal((await call(`/api/spaces/${hers.id}/files`, jo)).status, 200, "what she shared is still open to the people on it");
  // Invited again she is the same person: her My files and what she shared are there, what was shared with her is not.
  KIM = await joinAs("kim@example.com", "Kim", "KKKKKKKKKKKKKKKKKKK2", "d-kim");
  assert.deepEqual((await mySpaces(KIM.token, "d-kim")).map((s) => s.id).sort(), [kims.id, hers.id].sort());
  assert.deepEqual((await call(`/api/spaces/${hers.id}`, { method: "DELETE", token: KIM.token, device: "d-kim" })).json, { deleted: true, kept: false, purged: 0, remaining: false });
});

await test("spaces: sections are a tree — whoever can open a folder can open what is shared from inside it, a share moves under another folder by a change of its parent, and never inside itself", async () => {
  const jo = { token: JO.token, device: "d-jo" };
  const kim = { token: KIM.token, device: "d-kim" };
  const alices = await myFiles(MEMBER);
  // Alice shares a folder inside Finance with Kim alone, and a document of it with nobody.
  const inner = (await share(MEMBER, { name: "Q3", parent: FINANCE.id, members: [KIM.member.id] })).json.space;
  const doc = (await share(MEMBER, { name: "Forecast", kind: "document", parent: inner.id })).json.space;
  assert.deepEqual([inner.parent, inner.owner, inner.members], [FINANCE.id, ALICE.id, [KIM.member.id]]);
  assert.deepEqual(inner.above, [ALICE.id, JO.member.id].sort(), "Finance's people, and its owner: nothing in a folder is kept from them");
  assert.deepEqual([doc.parent, doc.members, doc.above], [inner.id, [], [ALICE.id, JO.member.id, KIM.member.id].sort()]);
  assert.equal((await share(MEMBER, { name: "Inside a document", parent: doc.id })).status, 400, "nothing sits inside a shared document");

  // Jo is on Finance: he opens both, and is told where each sits. Kim is on Q3 alone: she opens Q3 and
  // what is in it, and is told nothing of Finance — not that Q3 sits in it.
  const seen = async (who) => new Map((await mySpaces(who.token, who.device)).map((x) => [x.id, x.parent]));
  assert.deepEqual([...(await seen(jo))].filter(([x]) => [FINANCE.id, inner.id, doc.id].includes(x)).sort(), [[FINANCE.id, null], [inner.id, FINANCE.id], [doc.id, inner.id]].sort());
  assert.deepEqual([...(await seen(kim))].filter(([x]) => [FINANCE.id, inner.id, doc.id].includes(x)).sort(), [[inner.id, null], [doc.id, inner.id]].sort());
  assert.equal((await call(`/api/spaces/${doc.id}/files`, kim)).status, 200);
  assert.equal((await call(`/api/spaces/${FINANCE.id}/files`, kim)).status, 404);
  // Jo shares from inside Finance too, and then anyone who can open Finance places what he made.
  const jos = (await share(JO.token, { name: "Jo's corner", parent: FINANCE.id })).json.space;
  assert.deepEqual([jos.by, jos.owner, jos.above], [JO.member.id, ALICE.id, [ALICE.id, JO.member.id].sort()]);
  assert.equal((await call(`/api/spaces/${jos.id}`, { method: "DELETE", token: MEMBER })).json.kept, false, "Alice can open Finance, so she deletes it");

  // Taken off Finance, Jo loses everything beneath it that is not shared with him by name.
  assert.equal((await call(`/api/spaces/${FINANCE.id}/members/${JO.member.id}`, { method: "DELETE", token: MEMBER })).status, 204);
  assert.equal((await call(`/api/spaces/${doc.id}/files`, jo)).status, 404);
  assert.equal((await call(`/api/spaces/${inner.id}/members/${JO.member.id}`, { method: "PUT", token: MEMBER })).status, 200);
  assert.equal((await call(`/api/spaces/${doc.id}/files`, jo)).status, 200, "on Q3, he opens the document in it again");
  assert.equal((await seen(jo)).get(inner.id), null, "and Q3 is no longer in a folder he can open");

  // A share moves by a change of its parent: Alice takes Q3 out of Finance, to the top of her My files.
  const place = (id, parent, who = { token: MEMBER }) => call(`/api/spaces/${id}`, { method: "PATCH", ...who, body: { parent } });
  for (const [to, status, why] of [[inner.id, 400, "itself"], [doc.id, 400, "a document"], ["", 400, "Library"], ["s-00000000", 404, "nowhere"], [7, 400, "not an id"]]) {
    assert.equal((await place(inner.id, to)).status, status, why);
  }
  assert.equal((await place(FINANCE.id, inner.id)).status, 400, "a folder does not go inside what is inside it");
  assert.equal((await place(inner.id, alices.id, kim)).status, 403, "Kim cannot open the folder it sits in, so it is not hers to move");
  const mountsOf = async (id) => (await call(`/api/spaces/${id}/files`, { token: MEMBER })).json.mounts ?? {};
  assert.deepEqual((await mountsOf(FINANCE.id))[inner.id], { dir: "", rev: 1, by: ALICE.id }, "Finance's manifest says where Q3 sits in it");
  assert.equal((await mountsOf(inner.id))[FINANCE.id], undefined, "a move that was refused wrote nothing");
  const moved = await call(`/api/spaces/${inner.id}`, { method: "PATCH", token: MEMBER, body: { parent: alices.id, dir: "Work/2026" } });
  assert.equal(moved.status, 200, moved.text);
  assert.deepEqual([moved.json.space.parent, moved.json.space.above], [alices.id, [ALICE.id]]);
  assert.deepEqual((await mountsOf(alices.id))[inner.id], { dir: "Work/2026", rev: 1, by: ALICE.id }, "the section it went to says where it sits now");
  assert.equal((await mountsOf(FINANCE.id))[inner.id], undefined, "and the one it left says nothing of it");
  assert.deepEqual((await place(inner.id, alices.id)).json.space.parent, alices.id, "where it is already is no change");
  assert.equal((await place(inner.id, FINANCE.id)).status, 200, "and back");
  assert.equal(db.value("SELECT parent FROM spaces WHERE id = ?", doc.id), inner.id, "what sits in it went with it, untouched");
  PLANS = inner;
});

await test("spaces: presence and leases are by space — what somebody has open in a share is told to the people who can open it, and to nobody else", async () => {
  const jo = { token: JO.token, device: "d-jo" };
  const held = (answer, space) =>
    answer.json.leases.filter((l) => l.path === "q3.md" && (l.space ?? "") === space).map((l) => l.deviceId);

  const beat = await call("/api/poll", { method: "POST", ...jo, body: { name: "Jo's Air", space: PLANS.id, path: "Q3.md" } });
  assert.equal(beat.status, 200);
  assert.equal(beat.json.presence["d-jo"].path, "Q3.md");
  assert.equal(beat.json.presence["d-jo"].space, PLANS.id);
  assert.deepEqual(held(beat, PLANS.id), ["d-jo"], "a beat claims the document in its space");

  // Alice opens it through the folder it sits in: she is told what Jo has open, and that it is held.
  const alice = await call("/api/poll", { token: MEMBER });
  assert.equal(alice.json.presence["d-jo"].path, "Q3.md");
  assert.equal(alice.json.presence["d-jo"].space, PLANS.id);
  assert.deepEqual(held(alice, PLANS.id), ["d-jo"]);
  // The superadmin cannot: Jo is here, and that is all.
  const owner = await call("/api/poll", { token: OWNER });
  assert.equal(owner.json.presence["d-jo"].name, "Jo's Air");
  assert.equal(owner.json.presence["d-jo"].path, undefined, "not the path");
  assert.equal(owner.json.presence["d-jo"].space, undefined, "not even which space");
  assert.deepEqual(owner.json.leases.filter((l) => l.space), [], "and no lease in a space they cannot open");

  // The same path in the shared workspace is another document.
  const shared = await call("/api/poll", { method: "POST", token: OWNER, body: { name: "Sherin's MacBook Pro", path: "Q3.md" } });
  assert.deepEqual(held(shared, ""), [DEVICE], "the owner holds the shared one");
  const both = await call("/api/poll", { token: MEMBER });
  assert.deepEqual([held(both, ""), held(both, PLANS.id)], [[DEVICE], ["d-jo"]], "two leases, one a space apart");

  // A beat that names a space the caller cannot open is a beat with no document.
  const sneaky = await call("/api/poll", {
    method: "POST",
    token: OWNER,
    body: { name: "Sherin's MacBook Pro", space: PLANS.id, path: "Q3.md", take: true },
  });
  assert.equal(sneaky.status, 200);
  assert.equal(sneaky.json.presence[DEVICE].path, undefined);
  assert.equal(db.value("SELECT device_id FROM leases WHERE space_id = ? AND path = 'q3.md'", PLANS.id), "d-jo", "Jo still holds it, take or no take");
  assert.equal(db.value("SELECT COUNT(*) FROM leases WHERE device_id = ?", DEVICE), 0, "and the Mac that asked holds nothing");

  // Taken off it, what Jo had open there stops being his.
  assert.equal((await call(`/api/spaces/${PLANS.id}/members/${JO.member.id}`, { method: "DELETE", token: MEMBER })).status, 204);
  assert.equal(db.value("SELECT COUNT(*) FROM leases WHERE space_id = ?", PLANS.id), 0);
  assert.deepEqual(db.rows("SELECT space_id, path FROM presence WHERE device_id = 'd-jo'"), [{ space_id: "", path: null }]);
  for (const who of [jo, { token: OWNER }]) await call("/api/poll", { method: "POST", ...who, body: { leave: true } });
});

await test("spaces: a deleted share is kept — nobody opens it or what sat in it, its pages stop answering, and whoever can open the folder it sat in restores it whole for thirty days; then the sweep erases it", async () => {
  const kim = { token: KIM.token, device: "d-kim" };
  const plans = spaceCall(PLANS.id);
  const doc = db.value("SELECT id FROM spaces WHERE parent = ?", PLANS.id);
  const body = "# Plan\n";
  const hash = blobHash(body);
  await plans(`/blobs/f-plan0001/${hash}`, { method: "PUT", token: MEMBER, body });
  // Sharing a document from inside it wrote where that sits: its list says so, and has moved on.
  const held0 = await listNow(MEMBER, PLANS.id);
  assert.deepEqual(held0.mounts, { [doc]: { dir: "", rev: 1, by: ALICE.id } });
  const put = await putList(
    manifest(1, { "f-plan0001": fileEntry("Plan.md", 1, body) }, { mounts: held0.mounts, public: { "q3-plan": { file: "f-plan0001", by: ALICE.id, at: 1757000000000 } } }),
    { token: MEMBER, space: PLANS.id },
  );
  assert.equal(put.status, 200, put.text);
  assert.equal((await call("/q3-plan", { device: null })).status, 200, "its page answers");
  const others = () => [...fake.store.keys()].filter((k) => !k.startsWith(`spaces/${PLANS.id}/`)).sort();
  const before = others();
  const stored = () => [...fake.store.keys()].filter((k) => k.startsWith(`spaces/${PLANS.id}/`)).sort();
  const held = stored();
  const sharedBefore = seqNow();

  assert.equal((await plans("", { method: "DELETE", token: OWNER })).status, 404, "not an owner's to delete: to them there is no such thing");
  assert.equal((await plans("", { method: "DELETE", ...kim })).status, 403, "nor somebody's it is shared with");
  const gone = await plans("", { method: "DELETE", token: MEMBER });
  assert.deepEqual(gone.json, { deleted: true, kept: true });
  assert.deepEqual(stored(), held, "everything it stored is still stored");
  assert.equal(db.value("SELECT COUNT(*) FROM space_members WHERE space_id = ?", PLANS.id), 1, "and so are its people");
  // Nobody opens it, or what sat in it; to the people it was shared with it is simply gone.
  for (const who of [{ token: MEMBER }, kim]) {
    for (const id of [PLANS.id, doc]) assert.equal((await call(`/api/spaces/${id}/files`, who)).status, 404);
  }
  assert.deepEqual((await polledSpaces(KIM.token, "d-kim")).filter((x) => [PLANS.id, doc].includes(x.id)), []);
  assert.equal((await call("/q3-plan", { device: null })).status, 404, "its page stops answering");
  assert.ok(!(await call("/api/pages", { token: OWNER })).json.pages.some((p) => p.slug === "q3-plan"), "and is on no list of pages");
  assert.equal((await share(MEMBER, { name: "Into the deleted", parent: PLANS.id })).status, 404);
  // Whoever can open the folder it sat in is told it can be restored: it, not what sat in it.
  const told = (await polledSpaces(MEMBER)).filter((x) => x.deletedAt !== undefined);
  assert.deepEqual(told.map((x) => [x.id, x.name, x.parent]), [[PLANS.id, "Q3", FINANCE.id]]);
  assert.ok(Math.abs(told[0].deletedAt - Date.now()) < 5000);

  // Restored, it is as it was: its files, its people, what sat in it, its page.
  assert.equal((await plans("/restore", { method: "POST", ...kim })).status, 404, "not hers to restore");
  assert.equal((await call(`/api/spaces/${doc}/restore`, { method: "POST", token: MEMBER })).status, 409, "what sat in it comes back with it, not before it");
  assert.equal((await plans("/restore", { method: "GET", token: MEMBER })).status, 405);
  const back = await plans("/restore", { method: "POST", token: MEMBER });
  assert.equal(back.status, 200, back.text);
  assert.deepEqual([back.json.space.members, back.json.space.parent, back.json.space.deletedAt], [[KIM.member.id], FINANCE.id, undefined]);
  assert.equal((await plans("/restore", { method: "POST", token: MEMBER })).status, 404, "it is not deleted to restore");
  for (const id of [PLANS.id, doc]) assert.equal((await call(`/api/spaces/${id}/files`, kim)).status, 200);
  assert.equal((await call("/q3-plan", { device: null })).status, 200);
  assert.deepEqual(others(), before, "nothing else in the bucket was touched");
  assert.equal(seqNow(), sharedBefore);

  // A share deleted while the folder it sits in is deleted stays so when the folder comes back.
  assert.equal((await call(`/api/spaces/${doc}`, { method: "DELETE", token: MEMBER })).json.kept, false, "the document's section holds nothing: erased at once");
  const early = (await share(MEMBER, { name: "Early", parent: PLANS.id })).json.space;
  const earlyManifest = await putList(manifest(1, { "f-early001": fileEntry("e.md", 1, "e") }), { token: MEMBER, space: early.id });
  assert.equal(earlyManifest.status, 200);
  assert.equal((await call(`/api/spaces/${early.id}`, { method: "DELETE", token: MEMBER })).json.kept, true);
  db.run("UPDATE spaces SET deleted_at = deleted_at - 1000 WHERE id = ?", early.id);
  assert.equal((await plans("", { method: "DELETE", token: MEMBER })).json.kept, true);
  assert.equal((await plans("/restore", { method: "POST", token: MEMBER })).status, 200);
  assert.equal((await call(`/api/spaces/${early.id}/files`, { token: MEMBER })).status, 404, "deleted on its own, it is restored on its own");
  assert.equal((await call(`/api/spaces/${early.id}/restore`, { method: "POST", token: MEMBER })).status, 200);

  // Thirty days on the sweep erases it: what it stored, what sat in it, then its rows.
  assert.equal((await plans("", { method: "DELETE", token: MEMBER })).json.kept, true);
  const sweep = async () => {
    const log = console.log;
    console.log = () => {};
    try {
      await worker.scheduled({ cron: "17 3 * * *", scheduledTime: Date.now() }, env, { waitUntil() {} });
    } finally {
      console.log = log;
    }
  };
  db.run("UPDATE spaces SET deleted_at = deleted_at - ? WHERE deleted_at IS NOT NULL", 29 * DAY);
  await sweep();
  assert.equal(db.value("SELECT COUNT(*) FROM spaces WHERE id IN (?, ?)", PLANS.id, early.id), 2, "a day short, it is all still there");
  db.run("UPDATE spaces SET deleted_at = deleted_at - ? WHERE deleted_at IS NOT NULL", 2 * DAY);
  await sweep();
  assert.equal(db.value("SELECT COUNT(*) FROM spaces WHERE id IN (?, ?)", PLANS.id, early.id), 0);
  assert.equal(db.value("SELECT COUNT(*) FROM space_members WHERE space_id = ?", PLANS.id), 0);
  assert.equal(db.value("SELECT COUNT(*) FROM pages WHERE space_id = ?", PLANS.id), 0);
  assert.deepEqual([...fake.store.keys()].filter((k) => k.startsWith(`spaces/${PLANS.id}/`) || k.startsWith(`spaces/${early.id}/`)), []);
  assert.deepEqual((await polledSpaces(MEMBER)).filter((x) => x.deletedAt !== undefined), []);
  assert.ok(sectionExists(FINANCE.id), "the folder it sat in is as it was");
  assert.equal((await call(`/api/spaces/${FINANCE.id}`, { method: "DELETE", token: MEMBER })).json.kept, true);
});

/* ---------- What somebody is told ---------- */

const notified = async (token, device = DEVICE, query = "") => (await call(`/api/notifications${query}`, { token, device })).json;
const unreadOf = async (token, device = DEVICE) => (await call("/api/poll", { token, device })).json.notifications;
const markRead = (token, body, device = DEVICE) => call("/api/notifications/read", { method: "POST", token, device, body });
const mention = (token, items, device = DEVICE) => call("/api/notifications/mentions", { method: "POST", token, device, body: { items } });
/** A notification without what differs each run. */
const plain = ({ id: _id, at: _at, ...rest }) => rest;
/** The daily run, quietly. */
const dailyRun = async () => {
  const log = console.log;
  console.log = () => {};
  try {
    await worker.scheduled({ cron: "17 3 * * *", scheduledTime: Date.now() }, env, { waitUntil() {} });
  } finally {
    console.log = log;
  }
};

await test("notifications: sharing tells each person it is now shared with, in their list and in the poll's count — never the sharer, never anybody twice, never somebody who could open it already; read is the person's own", async () => {
  db.run("DELETE FROM notifications"); // what the shares above told people
  const jo = [JO.token, "d-jo"];
  const kim = [KIM.token, "d-kim"];
  assert.deepEqual(await notified(...jo), { notifications: [], unread: 0 });
  assert.deepEqual(await unreadOf(...jo), { unread: 0, latest: 0 });

  const before = Date.now();
  const id = shareId();
  const made = await share(MEMBER, { id, name: "Told", members: [JO.member.id] });
  assert.equal(made.status, 201, made.text);
  const first = await notified(...jo);
  assert.equal(first.notifications.length, 1);
  const [row] = first.notifications;
  assert.match(row.id, /^n-[a-f0-9]{16}$/);
  assert.deepEqual(plain(row), { kind: "shared", actor: ALICE.id, space: id, read: false }, "ids and nothing else: who, and what. No name of anything, and no file for a share");
  assert.ok(row.at >= before && row.at <= Date.now());
  assert.equal(first.unread, 1);
  assert.deepEqual(await unreadOf(...jo), { unread: 1, latest: row.at }, "the poll carries the count, and when the newest unread one was written");
  assert.deepEqual(await notified(MEMBER), { notifications: [], unread: 0 }, "the one who shared it is told nothing");
  assert.deepEqual(await notified(...kim), { notifications: [], unread: 0 }, "nor is anybody it is not shared with");

  // The same share asked for again, and a person put on it twice: nobody is told twice.
  assert.equal((await share(MEMBER, { id, name: "Told", members: [JO.member.id, KIM.member.id] })).status, 201);
  assert.equal((await call(`/api/spaces/${id}/members/${KIM.member.id}`, { method: "PUT", token: MEMBER })).status, 200);
  assert.equal((await call(`/api/spaces/${id}/members/${JO.member.id}`, { method: "PUT", token: KIM.token, device: "d-kim" })).status, 200);
  assert.equal((await notified(...jo)).notifications.length, 1);
  assert.deepEqual((await notified(...kim)).notifications.map(plain), [{ kind: "shared", actor: ALICE.id, space: id, read: false }]);

  // Something shared inside it: whoever opens the folder it sits in could open it already.
  const inner = (await share(MEMBER, { name: "Inner", parent: id, members: [JO.member.id] })).json.space;
  assert.deepEqual(inner.members, [JO.member.id]);
  assert.equal((await call(`/api/spaces/${inner.id}/members/${KIM.member.id}`, { method: "PUT", token: MEMBER })).status, 200);
  assert.equal((await notified(...jo)).notifications.length, 1, "Jo opens it through Told: there is nothing new to tell him");
  assert.equal((await notified(...kim)).notifications.length, 1, "nor Kim");
  // Whoever put them on it is the one named.
  const sherin = (await call("/api/meta", { token: OWNER })).json.you.memberId;
  assert.equal((await call(`/api/spaces/${inner.id}/members/${sherin}`, { method: "PUT", token: JO.token, device: "d-jo" })).status, 200);
  assert.deepEqual((await notified(OWNER)).notifications.map(plain), [{ kind: "shared", actor: JO.member.id, space: inner.id, read: false }]);

  // Read is the person's: marked from one device, read on every one. Only their own.
  assert.deepEqual((await markRead(KIM.token, { ids: [row.id] }, "d-kim")).json, { unread: 1 }, "somebody else's id marks nothing: Kim still has her one");
  assert.equal((await notified(...jo)).unread, 1);
  const read = await markRead(JO.token, { ids: [row.id] }, "d-jo");
  assert.deepEqual([read.status, read.json], [200, { unread: 0 }]);
  assert.deepEqual((await notified(JO.token, "d-jo-phone")).notifications.map((n) => n.read), [true], "on his other device too");
  assert.deepEqual(await unreadOf(...jo), { unread: 0, latest: 0 });
  assert.deepEqual((await markRead(KIM.token, { all: true }, "d-kim")).json, { unread: 0 });
  assert.deepEqual((await notified(...kim)).notifications.map((n) => n.read), [true]);
  assert.deepEqual((await notified(OWNER)).unread, 1, "everybody else's are as they were");

  for (const body of [{}, { ids: [] }, { ids: "all" }, { ids: ["nope"] }, { ids: [row.id, 7] }, { all: "yes" }, { ids: Array(101).fill(row.id) }]) {
    assert.equal((await markRead(JO.token, body, "d-jo")).status, 400, JSON.stringify(body).slice(0, 60));
  }
  assert.equal((await call("/api/notifications/read", { token: JO.token, device: "d-jo" })).status, 405);
  assert.equal((await call("/api/notifications", { method: "POST", token: JO.token, device: "d-jo", body: {} })).status, 405);
  assert.equal((await call("/api/notifications/nope", { token: JO.token, device: "d-jo" })).status, 404);
  assert.equal((await call("/api/notifications?before=yesterday", { token: JO.token, device: "d-jo" })).status, 400);
  assert.equal((await call("/api/notifications")).status, 401, "and nobody without a bearer");

  // A share erased takes what was said of it along.
  assert.equal(db.value("SELECT COUNT(*) FROM notifications WHERE space_id IN (?, ?)", id, inner.id), 3);
  for (const gone of [inner.id, id]) assert.equal((await call(`/api/spaces/${gone}`, { method: "DELETE", token: MEMBER })).json.kept, false);
  assert.equal(db.value("SELECT COUNT(*) FROM notifications"), 0);
});

await test("notifications: a device says whom a document it synced newly mentions — each of them who is here is told, never the writer; said again while the row is unread, the row moves and no second one is made", async () => {
  db.run("DELETE FROM notifications");
  const jo = [JO.token, "d-jo"];
  const kim = [KIM.token, "d-kim"];
  const sherin = (await call("/api/meta", { token: OWNER })).json.you.memberId;
  const erin = db.value("SELECT id FROM members WHERE email = 'erin@example.com'");
  assert.equal(db.value("SELECT disabled FROM members WHERE id = ?", erin), 1, "Erin was removed");

  const said = await mention(MEMBER, [{ space: "", file: "f-doc00001", people: [JO.member.id, KIM.member.id, ALICE.id, erin, "m-00000000"] }]);
  assert.deepEqual([said.status, said.json], [202, {}]);
  const [mine] = (await notified(...jo)).notifications;
  assert.deepEqual(plain(mine), { kind: "mention", actor: ALICE.id, space: "", file: "f-doc00001", read: false }, "the section and the file, by id");
  assert.equal((await notified(...kim)).notifications.length, 1);
  assert.deepEqual(
    db.rows("SELECT member_id FROM notifications ORDER BY member_id").map((r) => r.member_id),
    [JO.member.id, KIM.member.id].sort(),
    "not the writer, not somebody removed, not an id nobody has",
  );

  // Said again while it is unread: the row moves, and there is still one.
  db.run("UPDATE notifications SET at = at - 60000");
  const was = (await notified(...jo)).notifications[0].at;
  assert.equal((await mention(MEMBER, [{ space: "", file: "f-doc00001", people: [JO.member.id] }])).status, 202);
  const moved = await notified(...jo);
  assert.deepEqual([moved.notifications.length, moved.notifications[0].id, moved.unread], [1, mine.id, 1]);
  assert.ok(moved.notifications[0].at >= was + 60000, "it is the newest again");
  assert.deepEqual(await unreadOf(...jo), { unread: 1, latest: moved.notifications[0].at }, "which is what a device shows a banner by");
  assert.equal((await notified(...kim)).notifications[0].at, was, "Kim's was not said again");

  // Another document, and another writer: rows of their own. One request names several.
  await mention(MEMBER, [
    { space: "", file: "f-doc00002", people: [JO.member.id] },
    { space: "", file: "f-doc00001", people: [JO.member.id] },
  ]);
  await mention(OWNER, [{ space: "", file: "f-doc00001", people: [JO.member.id, JO.member.id] }]);
  assert.deepEqual(
    (await notified(...jo)).notifications.map((n) => `${n.actor} ${n.file}`).sort(),
    [`${ALICE.id} f-doc00001`, `${ALICE.id} f-doc00002`, `${sherin} f-doc00001`].sort(),
  );
  // Once it is read, the next mention is news again. The rows before it are
  // made older first: requests this near can read the same millisecond, and
  // rows of one millisecond are in no order a person would call newest.
  assert.deepEqual((await markRead(JO.token, { all: true }, "d-jo")).json, { unread: 0 });
  db.run("UPDATE notifications SET at = at - 60000");
  await mention(MEMBER, [{ space: "", file: "f-doc00001", people: [JO.member.id] }]);
  const after = await notified(...jo);
  assert.deepEqual([after.notifications.length, after.unread], [4, 1]);
  assert.deepEqual(plain(after.notifications[0]), { kind: "mention", actor: ALICE.id, space: "", file: "f-doc00001", read: false }, "newest first");

  const item = { space: "", file: "f-doc00001", people: [JO.member.id] };
  for (const items of [
    undefined,
    [],
    "x",
    [7],
    [{ ...item, space: "nope" }],
    [{ ...item, space: 7 }],
    [{ ...item, file: "../x" }],
    [{ ...item, people: "jo" }],
    [{ ...item, people: [7] }],
    Array(21).fill(item),
  ]) {
    assert.equal((await mention(MEMBER, items)).status, 400, JSON.stringify(items ?? null).slice(0, 60));
  }
  assert.equal((await call("/api/notifications/mentions", { token: MEMBER })).status, 405);
  assert.equal((await notified(...jo)).notifications.length, 4, "a refused request told nobody");

  // The ids come out of sidecars, which any editor can write: what is no
  // member's id is nobody, and is passed over; of many, the first fifty are told.
  const rows = () => db.value("SELECT COUNT(*) FROM notifications");
  const held = rows();
  for (const people of [[], ["jo", "m-zzzzzzzz", ""], [...Array(50).fill("m-0000000f"), KIM.member.id]]) {
    assert.equal((await mention(MEMBER, [{ ...item, file: "f-doc00009", people }])).status, 202, JSON.stringify(people).slice(0, 40));
  }
  assert.equal(rows(), held, "and nobody was told");
  assert.equal((await mention(MEMBER, [{ ...item, file: "f-doc00009", people: ["nobody", KIM.member.id] }])).status, 202);
  assert.equal(rows(), held + 1, "the one of them who is somebody was");
  db.run("DELETE FROM notifications WHERE file_id = 'f-doc00009'");

  // A page is fifty, newest first. `next` is where the page after starts, and rows of one millisecond are told apart.
  db.run("DELETE FROM notifications WHERE member_id = ?", KIM.member.id);
  const base = Date.now() - DAY;
  for (let i = 0; i < 120; i += 1) {
    db.run(
      "INSERT INTO notifications (member_id, kind, actor, space_id, file_id, at) VALUES (?, 'mention', ?, '', ?, ?)",
      KIM.member.id,
      ALICE.id,
      `f-page${String(i).padStart(4, "0")}`,
      base + Math.floor(i / 7),
    );
  }
  const pages = [await notified(...kim)];
  while (pages.at(-1).next) pages.push(await notified(...kim, `?before=${pages.at(-1).next}`));
  assert.deepEqual(pages.map((p) => p.notifications.length), [50, 50, 20]);
  assert.match(pages[0].next, /^\d+\.n-[a-f0-9]{16}$/);
  const all = pages.flatMap((p) => p.notifications);
  assert.equal(new Set(all.map((n) => n.id)).size, 120, "none twice, and none lost");
  assert.deepEqual(all.map((n) => n.at), all.map((n) => n.at).sort((a, b) => b - a));
  // The count says a hundred at most: the poll asks it every few seconds, and reads no more rows than that.
  assert.deepEqual(pages.map((p) => p.unread), [100, 100, 100]);
  assert.deepEqual(await unreadOf(...kim), { unread: 100, latest: all[0].at });
  assert.deepEqual((await markRead(KIM.token, { ids: all.slice(0, 30).map((n) => n.id) }, "d-kim")).json, { unread: 90 });
  assert.deepEqual(await unreadOf(...kim), { unread: 90, latest: all[30].at }, "the newest of what is still unread");

  // A person removed: what they were told goes with them. What they said to others stays, under their name.
  const back = await joinAs("erin@example.com", "Erin", "EEEEEEEEEEEEEEEEEEE4", "d-erin4");
  assert.equal(back.member.id, erin);
  await mention(back.token, [{ space: "", file: "f-doc00003", people: [JO.member.id] }], "d-erin4");
  await mention(MEMBER, [{ space: "", file: "f-doc00003", people: [erin] }]);
  assert.equal(db.value("SELECT COUNT(*) FROM notifications WHERE member_id = ?", erin), 1, "here, she is told");
  assert.equal((await call(`/api/auth/members/${erin}`, { method: "DELETE", token: OWNER })).status, 204);
  assert.equal(db.value("SELECT COUNT(*) FROM notifications WHERE member_id = ?", erin), 0);
  assert.ok((await notified(...jo)).notifications.some((n) => n.actor === erin && n.file === "f-doc00003"));
  assert.deepEqual((await call("/api/meta", { token: OWNER })).json.people.find((p) => p.id === erin), { id: erin, name: "Erin", gone: true });

  // Ninety days on, the daily run takes a row, read or not.
  db.run("UPDATE notifications SET at = ? WHERE member_id = ? AND file_id = 'f-doc00002'", Date.now() - 91 * DAY, JO.member.id);
  db.run("UPDATE notifications SET at = ? WHERE member_id = ? AND file_id = 'f-doc00003'", Date.now() - 89 * DAY, JO.member.id);
  await dailyRun();
  const kept = (await notified(...jo)).notifications.map((n) => n.file);
  assert.ok(!kept.includes("f-doc00002") && kept.includes("f-doc00003"));
  assert.equal(kept.length, 4);
});

await test("notifications: one shows only while its reader can open what it is about — taken off a share, or the share deleted, it is out of the list and the count; shared again or restored, it is back; nobody is told of what they cannot open", async () => {
  db.run("DELETE FROM notifications");
  const jo = [JO.token, "d-jo"];
  const kim = [KIM.token, "d-kim"];
  const sherin = (await call("/api/meta", { token: OWNER })).json.you.memberId;
  const rule = (await share(MEMBER, { name: "Rule", members: [JO.member.id, KIM.member.id] })).json.space;
  const about = async (who) => (await notified(...who)).notifications.filter((n) => n.space === rule.id).map((n) => n.kind).sort();
  const put = await putList(manifest(1, { "f-rule0001": fileEntry("r.md", 1, "r") }), { token: MEMBER, space: rule.id });
  assert.equal(put.status, 200, put.text);

  // A mention in it reaches the people who can open it, and nobody else.
  assert.equal((await mention(MEMBER, [{ space: rule.id, file: "f-rule0001", people: [JO.member.id, KIM.member.id, sherin] }])).status, 202);
  assert.deepEqual(await about(jo), ["mention", "shared"]);
  assert.deepEqual(await about(kim), ["mention", "shared"]);
  assert.equal(db.value("SELECT COUNT(*) FROM notifications WHERE member_id = ?", sherin), 0, "Sherin cannot open it: until it is shared with them, they are told nothing");
  // Somebody who cannot open it says nothing of it: the same answer, and no row.
  assert.equal((await mention(OWNER, [{ space: rule.id, file: "f-rule0001", people: [JO.member.id] }])).status, 202);
  assert.equal((await mention(OWNER, [{ space: "s-00000000", file: "f-rule0001", people: [JO.member.id] }])).status, 202);
  assert.equal(db.value("SELECT COUNT(*) FROM notifications WHERE actor = ?", sherin), 0);

  // Taken off it: gone from her list and her count. The others' are untouched.
  assert.deepEqual(await unreadOf(...kim), { unread: 2, latest: (await notified(...kim)).notifications[0].at });
  assert.equal((await call(`/api/spaces/${rule.id}/members/${KIM.member.id}`, { method: "DELETE", token: MEMBER })).status, 204);
  assert.deepEqual(await notified(...kim), { notifications: [], unread: 0 });
  assert.deepEqual(await unreadOf(...kim), { unread: 0, latest: 0 });
  assert.deepEqual(await about(jo), ["mention", "shared"]);
  // Shared with her again, she is told again — once — and what she was mentioned in is hers to read again.
  assert.equal((await call(`/api/spaces/${rule.id}/members/${KIM.member.id}`, { method: "PUT", token: JO.token, device: "d-jo" })).status, 200);
  assert.deepEqual((await notified(...kim)).notifications.map((n) => [n.kind, n.actor]).sort(), [["mention", ALICE.id], ["shared", JO.member.id]]);
  assert.equal((await unreadOf(...kim)).unread, 2);

  // The share deleted: nobody can open it, so nobody is shown anything of it. Restored, it is all back.
  assert.equal((await call(`/api/spaces/${rule.id}`, { method: "DELETE", token: MEMBER })).json.kept, true);
  for (const who of [jo, kim]) {
    assert.deepEqual(await notified(...who), { notifications: [], unread: 0 });
    assert.deepEqual(await unreadOf(...who), { unread: 0, latest: 0 });
  }
  assert.deepEqual((await markRead(JO.token, { all: true }, "d-jo")).json, { unread: 0 }, "and marking all read marks what is shown");
  assert.equal((await call(`/api/spaces/${rule.id}/restore`, { method: "POST", token: MEMBER })).status, 200);
  assert.deepEqual(await about(jo), ["mention", "shared"]);
  assert.equal((await notified(...jo)).unread, 2, "unread still: he never saw them");
  assert.equal((await unreadOf(...kim)).unread, 2);

  // Thirty days after it is deleted the daily run erases it, and what was said of it.
  assert.equal((await call(`/api/spaces/${rule.id}`, { method: "DELETE", token: MEMBER })).json.kept, true);
  assert.equal(db.value("SELECT COUNT(*) FROM notifications WHERE space_id = ?", rule.id), 4);
  db.run("UPDATE spaces SET deleted_at = deleted_at - ? WHERE id = ?", 31 * DAY, rule.id);
  await dailyRun();
  assert.equal(db.value("SELECT COUNT(*) FROM spaces WHERE id = ?", rule.id), 0);
  assert.equal(db.value("SELECT COUNT(*) FROM notifications"), 0);
});

await test("poll: a database that fails past the sign-in and the list's number costs presence, leases, spaces and what is unread, never the number", async () => {
  const at = seqNow();
  for (const pattern of [/presence|leases|spaces|space_members/, /notifications/]) {
    const bindings = { OWNER_TOKEN: KEY, DATA: fake, DB: failingPast(pattern) };
    const read = await call("/api/poll", { token: OWNER, bindings });
    assert.equal(read.status, 200, "presence is never on the sync path");
    assert.equal(read.json.seq, at);
    assert.deepEqual(read.json.presence, {});
    assert.equal(read.json.leases, null, "not 'nobody holds anything' — the database could not say");
    assert.equal(read.json.spaces, null, "nor which spaces they are in");
    assert.equal(read.json.notifications, null, "nor how many of their notifications are unread: not none");
    const beat = await call("/api/poll", { method: "POST", token: OWNER, bindings, body: { name: "Mac", path: "Home.md" } });
    assert.equal(beat.status, 200, "…not even when it carries a beat nobody can write");
    assert.equal(beat.json.seq, at);
    assert.deepEqual(beat.json.presence, {});
    assert.equal(beat.json.leases, null, "no lease is no lock, and never a refused poll");
    assert.equal(beat.json.notifications, null);
  }
});

/* ---------- Private libraries ---------- */

let FOUNDERS;
/** Make a private library, as a device does: it mints the id. */
const library = (token, { name, members = [], id = shareId(), ...more }, device = DEVICE) =>
  call("/api/spaces", { method: "POST", token, device, body: { id, kind: "team", name, members, ...more } });
/** Put one document in a space, over whatever its list holds. */
async function fill(id, who, name, file = "f-note0001") {
  const got = await listNow(who.token, id, who.device);
  const put = await putList({ ...got, files: { ...got.files, [file]: fileEntry("Note.md", 1, name) } }, { ...who, space: id, over: got });
  assert.equal(put.status, 200, put.text);
}

await test("libraries: anyone makes a private library — a section of its own with its maker and the people they named in it, and to everyone else, the superadmin included, it does not exist", async () => {
  db.run("DELETE FROM notifications");
  const jo = { token: JO.token, device: "d-jo" };
  const kim = { token: KIM.token, device: "d-kim" };
  const id = shareId();
  const made = await library(MEMBER, { id, name: "  Founders ", members: [JO.member.id] });
  assert.equal(made.status, 201, made.text);
  FOUNDERS = made.json.space;
  assert.deepEqual(
    [FOUNDERS.id, FOUNDERS.kind, FOUNDERS.name, FOUNDERS.by, FOUNDERS.parent, FOUNDERS.owner],
    [id, "team", "Founders", ALICE.id, null, ""],
    "it sits in no section, and is nobody's in particular",
  );
  assert.deepEqual(FOUNDERS.members, [ALICE.id, JO.member.id].sort(), "its maker is one of its people");
  assert.deepEqual(FOUNDERS.above, []);
  assert.ok(sectionExists(id));
  // Whoever she named is told, by the notification a share tells them with; she is not.
  assert.deepEqual((await notified(...Object.values(jo))).notifications.map(plain), [{ kind: "shared", actor: ALICE.id, space: id, read: false }]);
  assert.deepEqual(await notified(MEMBER), { notifications: [], unread: 0 });

  // The same id from her again is the same library, with those people added.
  const again = await library(MEMBER, { id, name: "Founders", members: [KIM.member.id] });
  assert.equal(again.status, 201, again.text);
  assert.deepEqual(again.json.space.members, [ALICE.id, JO.member.id, KIM.member.id].sort());
  assert.equal(db.value("SELECT COUNT(*) FROM spaces WHERE id = ?", id), 1);
  assert.equal((await call(`/api/spaces/${id}/members/${KIM.member.id}`, { method: "DELETE", token: MEMBER })).status, 204);
  // Anybody else's is taken, and so is hers for another thing.
  assert.equal((await library(JO.token, { id, name: "Mine now" })).json.code, "id_taken");
  assert.equal((await share(MEMBER, { id, name: "Founders" })).status, 409);
  assert.equal((await library(MEMBER, { id: FINANCE.id, name: "Finance" })).json.code, "id_taken", "a share's id is no library's");

  // Its name is a folder's at the top of the workspace: none of the names Doklin has there, in any case.
  for (const name of ["", "   ", "a/b", "a:b", ".hidden", "x".repeat(201), 7]) {
    assert.equal((await library(MEMBER, { name })).status, 400, JSON.stringify(name));
  }
  for (const name of ["Library", "my files", "SHARED WITH ME", "Private", "restricted"]) {
    const refused = await library(MEMBER, { name });
    assert.equal(refused.status, 400, name);
    assert.equal(refused.json.error, `“${name}” is a name Doklin uses itself. Give the library another name.`);
  }
  // …nor one of the folders no device's scan enters: its files would reach nobody.
  const unsynced = await library(MEMBER, { name: "node_modules" });
  assert.equal(unsynced.status, 400);
  assert.equal(unsynced.json.error, "Doklin does not sync a folder called “node_modules”. Give the library another name.");
  // Two of one name would be two folders of one name for whoever is in both — said only of their own.
  for (const who of [{ token: MEMBER }, jo]) {
    const twice = await library(who.token, { name: "founders" }, who.device);
    assert.equal(twice.status, 409);
    assert.equal(twice.json.error, "You already have a private library called “founders”. Give this one another name.");
  }
  const kims = await library(KIM.token, { name: "Founders" }, "d-kim");
  assert.equal(kims.status, 201, "Kim cannot open Alice's, so nothing tells her there is one");
  assert.deepEqual(kims.json.space.members, [KIM.member.id], "a library of one");
  assert.deepEqual((await call(`/api/spaces/${kims.json.space.id}`, { method: "DELETE", ...kim })).json, { deleted: true, kept: false, purged: 0, remaining: false }, "holding nothing, it is erased at once");
  assert.equal(db.value("SELECT COUNT(*) FROM spaces WHERE id = ?", kims.json.space.id), 0);
  // It sits in no section, and only people here are in it.
  for (const more of [{ parent: (await myFiles(MEMBER)).id }, { dir: "Work" }, { was: "Work/Founders" }]) {
    assert.equal((await library(MEMBER, { name: "Placed", ...more })).status, 400, JSON.stringify(more));
  }
  const stranger = await library(MEMBER, { name: "X", members: ["m-00000000"] });
  assert.equal(stranger.status, 400);
  assert.deepEqual(stranger.json.unknown, ["m-00000000"]);
  assert.equal(db.value("SELECT COUNT(*) FROM spaces WHERE kind = 'team'"), 1, "none of those made anything");

  // Its people sync it, and are told of it by the poll. Nobody else is told anything: not an owner, not the superadmin.
  await fill(id, jo, "Founders");
  for (const who of [{ token: MEMBER }, jo]) {
    assert.equal((await call(`/api/spaces/${id}/files`, who)).status, 200);
    const listed = (await polledSpaces(who.token, who.device)).find((x) => x.id === id);
    assert.deepEqual([listed.kind, listed.parent, listed.members], ["team", null, FOUNDERS.members]);
  }
  for (const who of [{ token: OWNER }, kim]) {
    for (const [path, method, body] of [
      ["/files", "GET"],
      ["", "PATCH", { name: "Ours" }],
      ["", "DELETE"],
      ["/restore", "POST"],
      [`/members/${KIM.member.id}`, "PUT"],
      [`/members/${JO.member.id}`, "DELETE"],
    ]) {
      const res = await call(`/api/spaces/${id}${path}`, { method, ...who, body });
      assert.deepEqual([res.status, res.json], [404, { error: "not found" }], `${method} ${path}`);
    }
    assert.ok(!(await polledSpaces(who.token, who.device)).some((x) => x.id === id));
    assert.ok(!(await mySpaces(who.token, who.device)).some((x) => x.id === id));
    assert.equal((await share(who.token, { name: "Into it", parent: id })).status, 404, "nor is it somewhere to share from");
  }

  // Something in it is shared further, as in My files: it sits in the library, and the library's people open it for that.
  const pack = await share(JO.token, { name: "Board pack", members: [KIM.member.id], parent: id });
  assert.equal(pack.status, 201, pack.text);
  assert.deepEqual(
    [pack.json.space.parent, pack.json.space.owner, pack.json.space.members, pack.json.space.above],
    [id, "", [KIM.member.id], [ALICE.id, JO.member.id].sort()],
  );
  const kimsView = (await mySpaces(KIM.token, "d-kim")).find((x) => x.id === pack.json.space.id);
  assert.deepEqual([kimsView.parent, kimsView.owner], [null, ""], "Kim is told nothing of where it sits");
  assert.equal((await call(`/api/spaces/${id}/files`, kim)).status, 404);

  // Any of its people renames it. It is never placed in a folder.
  const renamed = await call(`/api/spaces/${id}`, { method: "PATCH", ...jo, body: { name: "Founding team" } });
  assert.equal(renamed.json.space.name, "Founding team");
  assert.equal((await call(`/api/spaces/${id}`, { method: "PATCH", ...jo, body: { name: "LIBRARY" } })).status, 400);
  assert.equal((await call(`/api/spaces/${id}`, { method: "PATCH", token: MEMBER, body: { name: "Founders" } })).json.space.name, "Founders");
  const placed = await call(`/api/spaces/${id}`, { method: "PATCH", token: MEMBER, body: { parent: (await myFiles(MEMBER)).id } });
  assert.deepEqual([placed.status, placed.json.error], [409, "A private library sits at the top of the workspace, beside Library: it is not moved into a folder."]);
  assert.equal(db.value("SELECT parent FROM spaces WHERE id = ?", id), null);

  // Any of them adds and removes people, and leaves — but the last of them: a library is never nobody's.
  assert.equal((await call(`/api/spaces/${id}/members/${KIM.member.id}`, { method: "PUT", ...jo })).status, 200);
  assert.equal((await call(`/api/spaces/${id}/files`, kim)).status, 200);
  assert.equal((await call(`/api/spaces/${id}/members/${KIM.member.id}`, { method: "DELETE", ...kim })).status, 204, "Kim leaves");
  assert.equal((await call(`/api/spaces/${id}/files`, kim)).status, 404);
  assert.equal((await call(`/api/spaces/${id}/members/${JO.member.id}`, { method: "DELETE", token: MEMBER })).status, 204);
  const last = await call(`/api/spaces/${id}/members/${ALICE.id}`, { method: "DELETE", token: MEMBER });
  assert.deepEqual(
    [last.status, last.json.error],
    [409, "A private library always has somebody in it, so its last person cannot leave. Add somebody else first, or delete the library."],
  );
  assert.deepEqual(db.rows("SELECT member_id FROM space_members WHERE space_id = ?", id), [{ member_id: ALICE.id }]);
  assert.equal((await call(`/api/spaces/${id}/files`, { token: MEMBER })).status, 200, "and she has lost nothing of it");
  assert.equal((await call(`/api/spaces/${id}/members/${JO.member.id}`, { method: "PUT", token: MEMBER })).status, 200);
});

await test("libraries: deleted by any of its people, a private library is kept thirty days with every share in it — listed to its people alone, and restored whole by any of them", async () => {
  const jo = { token: JO.token, device: "d-jo" };
  const kim = { token: KIM.token, device: "d-kim" };
  const id = FOUNDERS.id;
  const pack = db.value("SELECT id FROM spaces WHERE parent = ?", id);
  const held = [...fake.store.keys()].filter((k) => k.startsWith(`spaces/${id}/`)).sort();
  assert.equal((await call(`/api/spaces/${pack}/files`, kim)).status, 200);

  const gone = await call(`/api/spaces/${id}`, { method: "DELETE", ...jo });
  assert.deepEqual(gone.json, { deleted: true, kept: true });
  assert.deepEqual([...fake.store.keys()].filter((k) => k.startsWith(`spaces/${id}/`)).sort(), held, "everything it stored is still stored");
  for (const who of [{ token: MEMBER }, jo]) assert.equal((await call(`/api/spaces/${id}/files`, who)).status, 404);
  assert.equal((await call(`/api/spaces/${pack}/files`, kim)).status, 404, "what was shared from it went with it");
  // Its people are told it can be restored: it, not what sat in it. Nobody else hears of it.
  for (const who of [{ token: MEMBER }, jo]) {
    const told = (await polledSpaces(who.token, who.device)).filter((x) => x.deletedAt !== undefined && x.kind === "team");
    assert.deepEqual(told.map((x) => [x.id, x.name, x.parent, x.members]), [[id, "Founders", null, FOUNDERS.members]]);
  }
  for (const who of [{ token: OWNER }, kim]) {
    assert.ok(!(await polledSpaces(who.token, who.device)).some((x) => x.id === id || x.id === pack));
    assert.equal((await call(`/api/spaces/${id}/restore`, { method: "POST", ...who })).status, 404, "not theirs to restore");
  }
  assert.deepEqual((await call("/api/spaces/unowned", { token: OWNER })).json, { libraries: [] }, "it has its people: it is not the superadmin's to take over");
  assert.equal((await call(`/api/spaces/${id}/adopt`, { method: "POST", token: OWNER })).status, 404);
  const early = await call(`/api/spaces/${pack}/restore`, { method: "POST", token: MEMBER });
  assert.deepEqual([early.status, early.json.error], [409, "What this was in is deleted too. Restore that, and this comes back with it."]);

  const back = await call(`/api/spaces/${id}/restore`, { method: "POST", token: MEMBER });
  assert.equal(back.status, 200, back.text);
  assert.deepEqual([back.json.space.kind, back.json.space.members, back.json.space.deletedAt], ["team", FOUNDERS.members, undefined]);
  assert.equal((await call(`/api/spaces/${id}/files`, jo)).status, 200);
  assert.equal((await call(`/api/spaces/${pack}/files`, kim)).status, 200, "and what sat in it is back with it");
});

await test("libraries: left with nobody — its last person removed from the workspace, a private library is marked deleted with every share in it, the superadmin is told, and takes it over or the sweep erases it", async () => {
  db.run("DELETE FROM notifications");
  const kim = { token: KIM.token, device: "d-kim" };
  const sherin = (await call("/api/meta", { token: OWNER })).json.you.memberId;
  const LEE = await joinAs("lee@example.com", "Lee", "EEEEEEEEEEEEEEEEEEE1", "d-lee");
  const lee = { token: LEE.token, device: "d-lee" };
  const mk = async (name) => {
    const made = await library(LEE.token, { name }, "d-lee");
    assert.equal(made.status, 201, made.text);
    await fill(made.json.space.id, lee, name);
    return made.json.space;
  };
  const [board, scratch, old] = [await mk("Board"), await mk("Scratch"), await mk("Old")];
  const minutes = (await share(LEE.token, { name: "Minutes", members: [KIM.member.id], parent: board.id })).json.space;
  await fill(minutes.id, lee, "Minutes");
  // One he deleted himself, and one he shares with somebody.
  assert.equal((await call(`/api/spaces/${old.id}`, { method: "DELETE", ...lee })).json.kept, true);
  assert.equal((await call(`/api/spaces/${FOUNDERS.id}/members/${LEE.member.id}`, { method: "PUT", token: MEMBER })).status, 200);
  assert.equal((await call("/api/poll", { method: "POST", ...kim, body: { name: "Kim's Air", space: minutes.id, path: "Note.md", take: true } })).status, 200);
  assert.equal(db.value("SELECT COUNT(*) FROM leases WHERE space_id = ?", minutes.id), 1);
  db.run("DELETE FROM notifications");

  const before = Date.now();
  assert.equal((await call(`/api/auth/members/${LEE.member.id}`, { method: "DELETE", token: OWNER })).status, 204);
  // A library other people are in loses him and nothing else.
  assert.deepEqual(db.rows("SELECT deleted_at FROM spaces WHERE id = ?", FOUNDERS.id), [{ deleted_at: null }]);
  assert.ok(!(await mySpaces(MEMBER)).find((x) => x.id === FOUNDERS.id).members.includes(LEE.member.id));
  // The ones he was the last person in are deleted, as if he had deleted them — and nobody is in them.
  for (const s of [board, scratch, minutes]) {
    const at = db.value("SELECT deleted_at FROM spaces WHERE id = ?", s.id);
    assert.ok(at >= before && at <= Date.now(), s.name);
  }
  assert.equal(db.value("SELECT COUNT(*) FROM space_members WHERE space_id IN (?, ?, ?)", board.id, scratch.id, old.id), 0);
  assert.equal((await call(`/api/spaces/${minutes.id}/files`, kim)).status, 404, "what was shared from one goes with it");
  assert.equal(db.value("SELECT COUNT(*) FROM leases WHERE space_id = ?", minutes.id), 0, "and nobody holds a document in it");
  assert.ok(sectionExists(board.id), "everything it stored is still stored");

  // The superadmin is told of each, by name: they cannot open it, so nothing else would name it. Nobody else is told.
  const told = await notified(OWNER);
  assert.deepEqual(
    told.notifications.map(plain).sort((a, b) => a.name.localeCompare(b.name)),
    [
      { kind: "unowned", actor: LEE.member.id, space: board.id, name: "Board", read: false },
      { kind: "unowned", actor: LEE.member.id, space: scratch.id, name: "Scratch", read: false },
    ],
    "not the one its own person had deleted",
  );
  assert.equal((await unreadOf(OWNER)).unread, 2);
  assert.equal(db.value("SELECT COUNT(*) FROM notifications WHERE member_id <> ?", sherin), 0);
  const listed = await call("/api/spaces/unowned", { token: OWNER });
  assert.deepEqual(
    listed.json.libraries.map((l) => [l.id, l.name, l.by]).sort(),
    [board, scratch, old].map((s) => [s.id, s.name, LEE.member.id]).sort(),
    "every library that has nobody: the superadmin controls where it is stored",
  );
  assert.ok(listed.json.libraries.every((l) => l.deletedAt > 0 && l.createdAt > 0));
  // To everybody else it still does not exist — an owner included.
  for (const who of [{ token: MEMBER }, kim]) {
    assert.equal((await call("/api/spaces/unowned", who)).status, 403);
    assert.equal((await call(`/api/spaces/${board.id}/adopt`, { method: "POST", ...who })).status, 403);
    assert.ok(!(await polledSpaces(who.token, who.device)).some((x) => x.id === board.id));
  }
  assert.equal((await call("/api/spaces/unowned", { method: "POST", token: OWNER })).status, 405);
  assert.ok(!(await polledSpaces(OWNER)).some((x) => x.id === board.id), "nor is it among the superadmin's sections until they take it over");
  assert.equal((await call(`/api/spaces/${board.id}/restore`, { method: "POST", token: OWNER })).status, 404);

  // Taken over: the superadmin is its one person, and it is back with what sat in it.
  for (const bad of [FOUNDERS.id, minutes.id, "s-00000000"]) {
    assert.equal((await call(`/api/spaces/${bad}/adopt`, { method: "POST", token: OWNER })).status, 404, bad);
  }
  assert.equal((await call(`/api/spaces/${board.id}/adopt`, { token: OWNER })).status, 405);
  const mine = await call(`/api/spaces/${board.id}/adopt`, { method: "POST", token: OWNER });
  assert.equal(mine.status, 200, mine.text);
  assert.deepEqual([mine.json.space.kind, mine.json.space.name, mine.json.space.members, mine.json.space.deletedAt], ["team", "Board", [sherin], undefined]);
  assert.equal((await call(`/api/spaces/${board.id}/files`, { token: OWNER })).status, 200);
  assert.equal((await call(`/api/spaces/${minutes.id}/files`, kim)).status, 200, "what was shared from it is shared again");
  assert.deepEqual((await call(`/api/spaces/${board.id}/adopt`, { method: "POST", token: OWNER })).json.space.members, [sherin], "asked twice, the same answer");
  assert.deepEqual((await notified(OWNER)).notifications.map((n) => n.name), ["Scratch"], "and what was said of it is said no more");
  assert.deepEqual((await call("/api/spaces/unowned", { token: OWNER })).json.libraries.map((l) => l.name).sort(), ["Old", "Scratch"]);

  // Not taken over, it is erased thirty days after, like anything deleted — and what was said of it.
  db.run("UPDATE spaces SET deleted_at = deleted_at - ? WHERE id IN (?, ?)", 31 * DAY, scratch.id, old.id);
  await dailyRun();
  assert.equal(db.value("SELECT COUNT(*) FROM spaces WHERE id IN (?, ?)", scratch.id, old.id), 0);
  assert.deepEqual([...fake.store.keys()].filter((k) => k.startsWith(`spaces/${scratch.id}/`) || k.startsWith(`spaces/${old.id}/`)), []);
  assert.deepEqual(await notified(OWNER), { notifications: [], unread: 0 });
  assert.deepEqual((await call("/api/spaces/unowned", { token: OWNER })).json, { libraries: [] });

  // What these tests made goes the same way.
  for (const s of [board, FOUNDERS]) assert.equal((await call(`/api/spaces/${s.id}`, { method: "DELETE", token: s === board ? OWNER : MEMBER })).json.kept, true);
  db.run("UPDATE spaces SET deleted_at = deleted_at - ? WHERE id IN (?, ?)", 31 * DAY, board.id, FOUNDERS.id);
  await dailyRun();
  assert.equal(db.value("SELECT COUNT(*) FROM spaces WHERE kind = 'team'"), 0);
  db.run("DELETE FROM notifications");
});

/* ---------- The public surface ---------- */

const pub = (path, init = {}) => call(path, { device: null, ...init });
const rawGet = async (path, init = {}, bindings = env) => {
  const res = await worker.fetch(new Request(`https://notes.example.com${path}`, init), bindings);
  return { status: res.status, headers: res.headers, bytes: Buffer.from(await res.arrayBuffer()) };
};
const between = (text, a, b) => text.indexOf(a) >= 0 && text.indexOf(b) > text.indexOf(a);

/** The web directory beside a bundle, through the asset layer in front of it. */
async function webDirectory(fonts) {
  const robots = await pub("/robots.txt");
  assert.equal(robots.status, 200);
  assert.match(robots.text, /User-agent: \*/);
  const ico = await rawGet("/favicon.ico");
  assert.equal(ico.status, 200);
  assert.equal(ico.headers.get("content-type"), "image/x-icon");
  assert.match(ico.headers.get("cache-control"), /max-age=604800, immutable/);
  assert.ok(ico.bytes.equals(readFileSync(path.join(workerDir, "..", "public", "favicon.ico"))), "the app's own favicon");
  const apple = await rawGet("/apple-touch-icon.png");
  assert.equal(apple.headers.get("content-type"), "image/png");
  assert.ok(apple.bytes.equals(readFileSync(path.join(workerDir, "..", "public", "apple-touch-icon.png"))), "the app's own icon");
  const og = await rawGet("/og.png");
  assert.equal(og.status, 200);
  assert.equal(og.headers.get("content-type"), "image/png");
  assert.equal(og.bytes.subarray(0, 8).toString("hex"), "89504e470d0a1a0a", "a PNG");
  assert.ok(og.bytes.length > 10000, "the real image, not a placeholder");
  assert.equal((await pub("/_headers")).status, 404, "the rules file is read, never served");

  // The page's modules, at the tag the worker's pages carry (the tests
  // below check a page asks for each there) — and only there.
  const tags = readdirSync(path.join(webDir, "__web")).filter((d) => d !== "fonts");
  assert.equal(tags.length, 1, "one build of the modules in the web directory");
  const [tag] = tags;
  assert.match(tag, /^[0-9a-f]{12}$/, "a content tag");
  const module = await pub(`/__web/${tag}/flowchart.js`);
  assert.equal(module.status, 200);
  assert.match(module.headers.get("content-type"), /javascript/);
  assert.equal(module.headers.get("cache-control"), "public, max-age=31536000, immutable", "one Cache-Control rule matches");
  assert.equal(module.headers.get("x-robots-tag"), "noindex");
  assert.ok(module.text.includes("layoutFlowchart") && module.text.includes("sceneSvg"), "with the app's flowchart renderer");
  assert.ok(module.text.includes("pre[data-dk-flowchart] > code"), "and it draws a page's flowcharts itself: no page carries a script for it");
  assert.ok(!/from\s*["']d3/.test(module.text) && !module.text.includes("d3-selection"), "the layout engine alone, without the drawing library it ships beside");
  assert.equal(module.headers.get("x-content-type-options"), "nosniff");
  assert.equal(robots.headers.get("x-content-type-options"), "nosniff", "every file the web directory serves");
  const tables = await pub(`/__web/${tag}/tables.js`);
  assert.equal(tables.status, 200);
  assert.match(tables.headers.get("content-type"), /javascript/);
  assert.equal(tables.headers.get("cache-control"), "public, max-age=31536000, immutable", "one Cache-Control rule matches");
  assert.equal(tables.headers.get("x-robots-tag"), "noindex");
  assert.equal(tables.headers.get("x-content-type-options"), "nosniff");
  assert.ok(tables.text.includes(".dk-table-block") && tables.text.includes("dk-table-over"), "it finds the blocks the worker draws tables in, and lays the header's copy over each");
  assert.ok(!tables.text.includes("layoutFlowchart") && tables.bytes.length < 8000, "by itself: a page with a table fetches nothing of the flowcharts");
  assert.equal(createHash("sha256").update(module.bytes).update(tables.bytes).digest("hex").slice(0, 12), tag, "the tag is the hash of the two modules");
  assert.equal((await pub("/__web/abc123/flowchart.js")).status, 404, "another tag names nothing");
  assert.equal((await pub("/__web/abc123/tables.js")).status, 404);

  // The fonts the app bundles, byte for byte.
  for (const [family, file] of fonts) {
    const vendored = readFileSync(path.join(workerDir, "..", "src", "assets", "fonts", family, file));
    const font = await rawGet(`/__web/fonts/${file}`);
    assert.equal(font.status, 200, file);
    assert.equal(font.headers.get("content-type"), "font/woff2");
    assert.equal(font.headers.get("cache-control"), "public, max-age=604800, immutable");
    assert.equal(font.headers.get("x-content-type-options"), "nosniff");
    assert.ok(font.bytes.equals(vendored), `${file}: the app's own file`);
  }
  assert.equal((await rawGet("/__web/fonts/inter-latin-opsz-normal.woff2", { method: "HEAD" })).bytes.length, 0);
  for (const p of ["/__web/fonts/nope.woff2", "/__web/fonts/", "/__web/fonts/inter/inter-latin-opsz-normal.woff2"]) {
    assert.equal((await pub(p)).status, 404, p);
  }
}

await test(`the browser version: ${bundlePath ? "its page, scripts and frame page from the web directory, each under its own policy" : "nothing at /app from a source compile, and no page of the workspace's either"}`, async () => {
  if (!webDir) {
    // No web directory: /app is nobody's. It is a reserved address, so the
    // worker does not take it for a page's either.
    assert.equal((await pub("/app")).status, 404);
    assert.equal((await pub("/app/frame")).status, 404);
    return;
  }
  const page = await pub("/app");
  assert.equal(page.status, 200);
  assert.match(page.headers.get("content-type"), /text\/html/);
  assert.equal(page.headers.get("cache-control"), "no-cache", "one Cache-Control rule matches, and it is not kept");
  const policy = page.headers.get("content-security-policy");
  assert.ok(!policy.includes(","), "one policy: two rules matching would be two, both enforced");
  assert.match(policy, /(^|; )script-src 'self'(;|$)/, "script from this domain's files only");
  assert.match(policy, /(^|; )frame-ancestors 'none'(;|$)/, "framed by nobody");
  assert.equal(page.headers.get("x-content-type-options"), "nosniff");
  assert.equal(page.headers.get("x-robots-tag"), "noindex");
  assert.ok(!/<script(?![^>]* src=)[^>]*>/.test(page.text), "the page carries no script of its own: its policy would refuse one");
  for (const spelled of ["/app.html", "/app/"]) {
    const sent = await rawGet(spelled);
    assert.equal(sent.status, 307, spelled);
    assert.equal(sent.headers.get("location"), "/app");
  }

  // Everything the page names is under /app/, and there.
  const named = [...page.text.matchAll(/(?:src|href)="(\/app\/[^"]+)"/g)].map((m) => m[1]);
  assert.ok(named.includes("/app/gate.js"), "the gate, by its own name");
  const entry = named.find((n) => /^\/app\/assets\/.+\.js$/.test(n));
  assert.ok(entry, "and the app's script, by its content's");
  for (const file of named) assert.equal((await rawGet(file)).status, 200, file);
  const script = await rawGet(entry);
  assert.match(script.headers.get("content-type"), /javascript/);
  assert.equal(script.headers.get("cache-control"), "public, max-age=31536000, immutable");
  assert.equal(script.headers.get("content-security-policy"), null, "a policy is a page's");
  const gate = await pub("/app/gate.js");
  assert.ok(gate.text === readFileSync(path.join(workerDir, "..", "src", "web", "gate.js"), "utf8"), "the gate as it was written: an old browser has to read it");
  assert.doesNotThrow(() => new Function(gate.text), "and it is a script by itself");

  // The page an html document is shown in: sandboxed, and nothing of the page's policy.
  const frame = await pub("/app/frame");
  assert.equal(frame.status, 200);
  assert.equal(frame.headers.get("content-security-policy"), "sandbox allow-scripts allow-popups; frame-ancestors 'self'");
  assert.equal(frame.headers.get("cache-control"), "no-cache");
  assert.ok(frame.text.includes("frame-html") && frame.text.includes("frame-ready"), "it asks for the markup and becomes it");
});

await test(`public: the landing page; robots, icons, the OG image, fonts and the page's modules (${bundlePath ? "from the web directory" : "404s: a source compile has no web directory"}); anything else a 404 page`, async () => {
  // A map whose root page's blob never arrived: the domain root IS that
  // page, and it is not there yet.
  const unsent = { "f-doc1": fileEntry("Projects/plan.md", 1, "v1"), "f-home": fileEntry("Home.md", 1, "home") };
  const pages = { k7m2p9qx: { file: "f-doc1", by: "m-1a2b3c4d", at: 1757000000000 }, home: { file: "f-home", root: true, by: "m-1a2b3c4d", at: 1757000000000 } };
  assert.equal((await putList(manifest(0, unsent, { public: pages }))).status, 200);
  const root = await pub("/");
  assert.equal(root.status, 404);
  assert.match(root.headers.get("content-type"), /text\/html/);
  assert.ok(root.text.includes("Nothing here") && root.text.includes('<meta name="robots" content="noindex">'));
  const head = await rawGet("/", { method: "HEAD" });
  assert.equal(head.status, 404);
  assert.equal(head.bytes.length, 0, "HEAD carries no body");

  const fonts = [
    ["inter", "inter-latin-opsz-normal.woff2"],
    ["literata", "literata-latin-opsz-italic.woff2"],
    ["roboto-mono", "roboto-mono-latin-ext-wght-normal.woff2"],
  ];
  const assetPaths = ["/robots.txt", "/favicon.ico", "/apple-touch-icon.png", "/og.png", "/__web/abc123/flowchart.js", "/__web/abc123/tables.js", ...fonts.map(([, f]) => `/__web/fonts/${f}`)];
  // What reaches the worker at those paths names nothing: the web directory
  // answers them on a domain, and the worker 404s without reading the bucket.
  const noBucket = { ...env, DATA: new Proxy({}, { get: () => () => { throw new Error("the bucket was read"); } }) };
  for (const p of [...assetPaths, "/__web/x/app.js"]) {
    const served = bundlePath && !p.startsWith("/__web/abc123/") && p !== "/__web/x/app.js";
    assert.equal((await rawGet(p, {}, noBucket)).status, served ? 200 : 404, p);
  }

  if (bundlePath) await webDirectory(fonts);

  // The same map: a note whose blob was never uploaded.
  for (const p of ["/k7m2p9qx", "/k7m2p9qx/plan", "/k7m2p9qx/raw", "/nope", "/__web/x/app.js", "/raw"]) {
    const res = await pub(p);
    assert.equal(res.status, 404, p);
    assert.ok(res.text.includes("Nothing here"), p);
    assert.ok(res.text.includes('content="noindex"'), p);
  }
  assert.equal((await pub("/", { method: "POST", body: "x" })).status, 405);
  assert.equal((await pub("/k7m2p9qx", { method: "PUT", body: "x" })).status, 405);

  const unknownApi = await call("/api/nope", { token: OWNER });
  assert.equal(unknownApi.status, 404);
  assert.equal(unknownApi.json.error, "not found");
  assert.equal((await call("/api/meta", { method: "POST", token: OWNER, body: {} })).status, 405);
  assert.equal((await call("/api/nope")).status, 401, "auth comes before routing");
});

let seedSeq;
await test("public: the seed workspace loads through the API — blobs upload, the list lands on the binding", async () => {
  seedSeq = await seedThroughApi(worker, env, { token: OWNER });
  assert.equal(seqNow(), seedSeq);
  const stored = (await listNow(OWNER));
  assert.equal(Object.keys(stored.files).length, Object.keys(SEED_FILES).length);
  assert.equal(stored.public.home.root, true);
  assert.equal(stored.files[fidOf("Sizes.md")].path, "Sizes.md");
});

await test("public: a published note renders from its blob — title, noindex, description, the document; the pill only with a rendition; what isn't published is a 404", async () => {
  const page = await pub("/sizes");
  assert.equal(page.status, 200);
  assert.match(page.headers.get("content-type"), /text\/html/);
  assert.equal(page.headers.get("x-robots-tag"), "noindex");
  assert.equal(page.headers.get("cache-control"), "no-cache");
  assert.ok(page.text.includes("<title>Sizes</title>"), "the lead heading names the page");
  assert.ok(page.text.includes('<meta name="robots" content="noindex">'));
  // The words alone, cut at 200 characters: nothing of a table's rules, nor of the row that sets its columns.
  assert.match(page.text, /<meta name="description" content="Sizes Name Role Location Ada Engineer London Person 2 Role 2 City 2 [^":|]{120,}…">/, page.text.match(/<meta name="description"[^>]*>/)?.[0]);
  assert.ok(page.text.includes('<meta property="og:image" content="https://notes.example.com/og.png">'));
  assert.ok(page.text.includes('<meta property="og:url" content="https://notes.example.com/sizes">'));
  assert.ok(page.text.includes("<h1>Sizes</h1>") && page.text.includes("<th>Name</th>"), "the document");
  assert.ok(!page.text.includes('<nav class="view-pill"'), "no rendition, no pill");
  assert.ok(page.text.includes('published via <a href="/">notes.example.com</a>'));
  assert.equal((await pub("/sizes/raw")).status, 404, "no rendition to serve");
  assert.equal((await pub("/sizes/anything")).status, 404);
  const scratch = await pub("/scratch");
  assert.equal(scratch.status, 404, "synced but never published");
  assert.ok(scratch.text.includes("Nothing here"));
  const head = await rawGet("/sizes", { method: "HEAD" });
  assert.equal(head.status, 200);
  assert.equal(head.bytes.length, 0);
  assert.match(head.headers.get("content-type"), /text\/html/);
});

await test("public: a note with an html rendition leads with it, framed and sandboxed; ?v=md is the markdown; the pill switches between them", async () => {
  const framed = await pub("/plan");
  assert.equal(framed.status, 200);
  assert.ok(framed.text.includes('<iframe class="raw-frame" src="/plan/raw" sandbox="allow-scripts allow-popups"'), "the rendition is framed");
  assert.ok(framed.text.includes("<title>The plan</title>"), "the title comes from the markdown's lead heading");
  assert.ok(framed.text.includes('<a class="view-seg is-active" href="https://notes.example.com/plan">HTML</a>'));
  assert.ok(framed.text.includes('<a class="view-seg " href="https://notes.example.com/plan?v=md">MD</a>'));
  assert.ok(!framed.text.includes('<main class="doc">'));

  const md = await pub("/plan?v=md");
  assert.equal(md.status, 200);
  assert.ok(md.text.includes('<main class="doc">') && md.text.includes("Ship it by June."));
  assert.equal(md.text.match(/<h1[ >]/g)?.length, 1, "a note that opens with its own heading keeps it, and gets no second one");
  assert.ok(md.text.includes('<a class="view-seg is-active" href="https://notes.example.com/plan?v=md">MD</a>'));
  assert.ok(!md.text.includes("<iframe"));

  const raw = await pub("/plan/raw");
  assert.equal(raw.status, 200);
  assert.equal(raw.text, SEED_FILES["Projects/plan.html"], "byte for byte");
  assert.match(raw.headers.get("content-type"), /text\/html/);
  assert.equal(raw.headers.get("content-security-policy"), "sandbox allow-scripts allow-popups", "an opaque origin, framed or not");
  assert.equal(raw.headers.get("x-robots-tag"), "noindex");
});

await test("public: a page is one document at its own address — a note without a heading is named after its file; a folder is no page, and anything under an address but its rendition, or a path that walks out, is a 404", async () => {
  const unheaded = await pub("/ship");
  assert.equal(unheaded.status, 200);
  assert.ok(unheaded.text.includes("<title>Ship the boat</title>"), "a note without a heading is named after its file");
  assert.ok(unheaded.text.includes('<main class="doc">\n<h1>Ship the boat</h1>\n'), "and its name is drawn above it, as the app draws it");
  assert.ok(unheaded.text.includes("The hull is done."));

  for (const p of [
    "/projects",
    "/projects/plan",
    "/plan/nope",
    "/plan/status",
    "/plan.html",
    "/plan%2Fraw",
    "/plan//raw",
    "/plan/raw/raw",
  ]) {
    assert.equal((await pub(p)).status, 404, p);
  }
});

await test("public: a note's frontmatter block is left off its page; a note that merely opens with a rule keeps it", async () => {
  const ship = await pub("/ship");
  assert.equal(ship.status, 200);
  for (const words of ["status:", "In progress", "owner:", "tags:"]) assert.ok(!ship.text.includes(words), `${words} stays in the file`);
  assert.ok(!ship.text.includes("<hr"), "the block never reaches marked");
  assert.ok(between(ship.text, '<main class="doc">\n<h1>Ship the boat</h1>\n<p>The hull is done.</p>', "</main>"), "the document is its name and the body alone");
  assert.ok(ship.text.includes('<meta name="description" content="The hull is done.">'), "and so is the description");
  const launch = await pub("/launch");
  assert.ok(between(launch.text, "<hr>", "<p>We launched.</p>"), "a rule with no closing fence is the note's own");
});

await test("public: every page wears the app's own theme — its tokens light and dark, its bundled fonts — with nothing the browser can't ask for", async () => {
  const tokens = readFileSync(path.join(workerDir, "..", "src", "styles", "tokens.css"), "utf8");
  const block = (selector) => tokens.slice(tokens.indexOf(`${selector} {`)).split("}")[0];
  const value = (selector, name) => block(selector).match(new RegExp(`${name}: ([^;]+);`))[1];
  const light = { sheet: value('[data-theme="light"]', "--sheet"), link: value('[data-theme="light"]', "--link") };
  const dark = { sheet: value('[data-theme="dark"]', "--sheet"), link: value('[data-theme="dark"]', "--link") };
  const paper = value('[data-theme="paper"]', "--sheet");
  assert.notEqual(light.link, dark.link, "the file's two palettes differ, so the checks below mean something");
  for (const p of ["/home", "/plan", "/nope", "/"]) {
    const res = await pub(p);
    const css = res.text.slice(res.text.indexOf("<style>"), res.text.indexOf("</style>"));
    const media = css.indexOf("@media (prefers-color-scheme: dark)");
    assert.ok(media > 0, `${p}: the dark palette answers the reader's preference`);
    assert.ok(css.slice(0, media).includes(`--link: ${light.link}`) && css.slice(0, media).includes(`--sheet: ${light.sheet}`), `${p}: light is :root`);
    assert.ok(css.slice(media).includes(`--link: ${dark.link}`) && css.slice(media).includes(`--sheet: ${dark.sheet}`), `${p}: dark under the media query`);
    assert.ok(
      !css.includes("data-theme") && !css.includes(paper),
      `${p}: no palette a browser can't ask for`,
    );
    assert.ok(
      ["inter-latin-opsz-normal", "literata-latin-opsz-normal", "roboto-mono-latin-wght-normal"].every((f) => css.includes(`url("/__web/fonts/${f}.woff2")`)) &&
        !css.includes("../assets"),
      `${p}: the faces point at the worker`,
    );
    assert.ok(!css.includes("Design tokens") && !css.includes("SIL Open Font License"), `${p}: the app's comments stay in its files`);
  }
  const note = await pub("/home");
  for (const f of ["inter-latin-opsz-normal", "literata-latin-opsz-normal"]) {
    assert.ok(note.text.includes(`<link rel="preload" href="/__web/fonts/${f}.woff2" as="font" type="font/woff2" crossorigin>`), `a note asks for ${f} early`);
  }
  assert.ok(!(await pub("/plan")).text.includes('rel="preload"'), "a framed rendition sets no type of its own, so fetches none");
});

await test("public: a table's colours are what its markdown's comments say, as the app's editor reads them, and no comment is left in a cell", async () => {
  const page = await pub("/colours");
  assert.equal(page.status, 200);
  const tables = [...page.text.matchAll(/<table[^>]*>([\s\S]*?)<\/table>/g)].map((table) =>
    [...table[1].matchAll(/<tr>([\s\S]*?)<\/tr>/g)].map((row) => [...row[1].matchAll(/<t[hd]([^>]*)>([\s\S]*?)<\/t[hd]>/g)].map((cell) => ({ says: cell[1], holds: cell[2] }))),
  );
  assert.equal(tables.length, COLOUR_CASES.length, "every table of the fixture is drawn");
  // What a cell is drawn in is said on the cell: its colour, else that its
  // row is one of the darker ones of a striped table.
  const drawn = (cell) => /\bdata-colour="([a-z]+)"/.exec(cell.says)?.[1] ?? (/\bdata-striped\b/.test(cell.says) ? "stripe" : "-");
  // A cell's words, as a browser shows them.
  const words = (cell) => cell.holds.replace(/<[^>]+>/g, "").replace(/\s+/g, " ").trim();
  COLOUR_CASES.forEach((one, i) => {
    assert.deepEqual(tables[i].map((row) => row.map(drawn).join(" ")), one.drawn, `${one.name}: what each cell is drawn in`);
    if (one.text) assert.deepEqual(tables[i].map((row) => row.map(words)), one.text, `${one.name}: what each cell reads`);
    if (one.text) assert.ok(tables[i].every((row) => row.every((cell) => !cell.holds.includes("<!--"))), `${one.name}: the comments are out of the cells`);
  });
  const css = page.text.slice(page.text.indexOf("<style>"), page.text.indexOf("</style>"));
  for (const colour of ["grey", "red", "orange", "yellow", "green", "teal", "purple", "pink"]) {
    assert.ok(css.includes(`--table-${colour}:`) && css.includes(`.doc [data-colour="${colour}"] { --dk-tint: var(--table-${colour}); }`), `${colour} is the app's own`);
  }
  assert.ok(css.includes("--table-stripe:") && css.includes(".doc :is(th, td)[data-striped] { background-image: linear-gradient(var(--table-stripe), var(--table-stripe)); }"));
  assert.ok(!(await pub("/sizes")).text.match(/<t[hd][^>]*data-(colour|striped)/), "a table that says nothing of colour has none");
});

await test("public: column widths come from the meta sidecar under the app's own table identity; a column is set as the note sets it; comment markers are stripped; each module is named only on the pages that need it", async () => {
  const sizes = await pub("/sizes");
  assert.ok(
    sizes.text.includes('<div class="dk-table-block"><div class="dk-table-scroll"><table class="dk-cols"><colgroup><col style="width:260px"><col><col style="width:140px"></colgroup>'),
    "the record found its table — the same id the desktop derived (pinned in verify-harness/tablewidths.test.mjs)",
  );
  assert.equal(sizes.text.match(/<div class="dk-table-block">/g)?.length, 2, "every table in a block of its own");
  assert.ok(sizes.text.includes('<div class="dk-table-block"><div class="dk-table-scroll"><table>\n<thead>\n<tr>\n<th align="left">Quarter</th>'), "one with no stored widths is in its block and its scroller as it is");
  // A column set to the middle or the right: said on each of its cells,
  // and the page's rules go by that.
  assert.ok(sizes.text.includes('<th align="center">Role</th>') && sizes.text.includes('<td align="center">Engineer</td>'));
  assert.ok(sizes.text.includes('<th align="right">Location</th>') && sizes.text.includes('<td align="right">London</td>'));
  assert.ok(sizes.text.includes('.doc :is(th, td)[align="center"] { text-align: center; }') && sizes.text.includes('.doc :is(th, td)[align="right"] { text-align: right; }'));
  assert.ok(!sizes.text.includes("flowchart.js"), "no flowchart, no flowchart module");
  const tablesAsked = sizes.text.match(/<script type="module" src="(\/__web\/[a-z0-9]+\/tables\.js)"><\/script>\n<\/body>/)?.[1];
  assert.ok(tablesAsked, "a page with a table names the tagged tables module, which keeps a header row in view");
  if (bundlePath) assert.equal((await rawGet(tablesAsked)).status, 200, "at the path the web directory serves it");
  else assert.equal(tablesAsked, "/__web/dev/tables.js", "a source compile tags its module dev");

  const comments = await pub("/comments");
  assert.ok(comments.text.includes("A sentence with a highlighted phrase and more after it."), "the highlight unwrapped, the marker gone");
  assert.ok(!comments.text.includes("{==") && !comments.text.includes("<<}") && !comments.text.includes("plain1"));
  assert.ok(!comments.text.includes("Say it plainer"), "bodies never leave the sidecar");

  const diagram = await pub("/diagram");
  assert.ok(
    diagram.text.includes('<pre data-dk-flowchart><code class="language-mermaid">flowchart LR'),
    "a flowchart's source stays a code block for readers without scripts, marked for the module",
  );
  assert.ok(
    diagram.text.includes('<pre><code class="language-mermaid">sequenceDiagram'),
    "another kind of Mermaid diagram is a plain code block: nothing draws it",
  );
  const asked = diagram.text.match(/<script type="module" src="(\/__web\/[a-z0-9]+\/flowchart\.js)"><\/script>\n<\/body>/)?.[1];
  assert.ok(asked, "the page names the tagged module, which draws its flowcharts");
  assert.ok(!diagram.text.includes("tables.js"), "no table, no tables module");
  if (bundlePath) assert.equal((await rawGet(asked)).status, 200, "at the path the web directory serves it");
  else assert.equal(asked, "/__web/dev/flowchart.js", "a source compile tags its module dev");

  // Drawings are drawn by the worker itself, through the app's sanitizer:
  // no script needed, each with its own ids, nothing executable kept, and
  // one that doesn't parse stays its source.
  const figures = diagram.text.match(/<figure class="dk-drawing"><svg [^>]*>/g) ?? [];
  assert.equal(figures.length, 2, "two drawings drawn");
  assert.ok(diagram.text.includes('id="dg1-arrow"') && diagram.text.includes('url(#dg1-arrow)'), "the first drawing's marker, namespaced");
  assert.ok(diagram.text.includes('id="dg2-arrow"') && diagram.text.includes('url(#dg2-arrow)'), "the second keeps its own");
  const drawn = diagram.text.slice(diagram.text.indexOf('<figure class="dk-drawing">'), diagram.text.lastIndexOf("</figure>"));
  assert.ok(!drawn.includes("<script") && !drawn.includes("onclick") && !drawn.includes("alert("), "nothing executable survives");
  assert.ok(diagram.text.includes('<code class="language-svg">&lt;svg viewBox=&quot;0 0 760 80&quot;&gt;&lt;g&gt;&lt;/svg&gt;'), "a drawing that doesn't parse stays its source");

  // Callouts: a top-level quote opening with a marker is drawn as the app
  // draws it, the marker gone; one with a title after the marker, and one
  // inside a list, stay quotes, as GitHub shows them.
  const ideas = await pub("/ideas");
  assert.ok(
    ideas.text.includes('<div class="callout callout-warning" role="note"><p class="callout-title"><svg class="callout-icon"') &&
      ideas.text.includes('Warning</p><div class="callout-body"><p>Both need <em>fuel</em>.</p>'),
    "a callout: its title, then its body without the marker",
  );
  assert.ok(ideas.text.includes('<div class="callout callout-note" role="note">') && ideas.text.includes("<p>A marker in lowercase.</p>"), "a marker in any case");
  assert.equal((ideas.text.match(/class="callout /g) ?? []).length, 2, "two callouts, no more");
  assert.ok(ideas.text.includes("<blockquote>\n<p>[!NOTE] A title after the marker</p>"), "a title after the marker leaves a quote");
  assert.ok(/<li>[\s\S]*<blockquote>\n<p>\[!TIP\]/.test(ideas.text), "a quote in a list stays a quote");
  const description = ideas.text.match(/<meta name="description" content="([^"]*)"/)?.[1] ?? "";
  assert.ok(description.includes("Both need fuel") && !description.includes("[!WARNING]"), "a callout's words in the page's description, its marker not");
  assert.ok(ideas.text.includes(".doc .callout {"), "the page carries the callout look");
});

await test("public: every page the worker draws goes out under the page policy, which runs the page's two modules and nothing written into a note; an html document keeps its sandbox; every answer is nosniff", async () => {
  const policy = (origin) =>
    [
      "default-src 'none'",
      `script-src ${origin}/__web/${webTag}/flowchart.js ${origin}/__web/${webTag}/tables.js`,
      "style-src 'unsafe-inline'",
      "img-src * data:",
      "media-src *",
      "font-src 'self'",
      "frame-src *",
      "form-action 'none'",
      "base-uri 'none'",
    ].join("; ");
  const HERE = "https://notes.example.com";

  // A note, a framed rendition, the root, a 404, and an asset path that
  // reached the worker: one policy.
  for (const p of ["/", "/home", "/sizes", "/plan", "/plan?v=md", "/diagram", "/nope", "/plan/nope", "/__web/x/app.js"]) {
    const res = await pub(p);
    assert.equal(res.headers.get("content-security-policy"), policy(HERE), p);
    assert.equal(res.headers.get("x-content-type-options"), "nosniff", p);
  }
  const head = await rawGet("/home", { method: "HEAD" });
  assert.equal(head.headers.get("content-security-policy"), policy(HERE), "HEAD says what GET says");

  // No page carries a script of its own: the only ones a page ever names
  // are the modules, each only where there is something for it to do.
  for (const p of ["/", "/home", "/plan", "/plan?v=md", "/nope"]) {
    assert.ok(!(await pub(p)).text.includes("<script"), `${p}: no script`);
  }
  assert.deepEqual((await pub("/sizes")).text.match(/<script\b[^>]*>/g), [`<script type="module" src="/__web/${webTag}/tables.js">`], "a table: the tables module alone");

  // HTML written into a note is drawn as written — the policy, not the
  // renderer, is what keeps it from acting (drive-public.mjs watches a
  // browser refuse each of these).
  const diagram = await pub("/diagram");
  assert.deepEqual(
    diagram.text.match(/<script\b[^>]*>/g),
    ["<script>", `<script type="module" src="/__web/${webTag}/flowchart.js">`],
    "the note's own script tag, then the module's — and the policy names the second alone",
  );
  for (const written of ['onerror="document.documentElement.dataset.ran', 'href="javascript:void(', '<form id="written-form"', '<base href="https://example.com/">']) {
    assert.ok(diagram.text.includes(written), written);
  }

  // An html document is the author's page, not the worker's: its sandbox,
  // and never the page policy on top of it.
  for (const p of ["/plan/raw"]) {
    const res = await pub(p);
    assert.equal(res.headers.get("content-security-policy"), "sandbox allow-scripts allow-popups", p);
    assert.equal(res.headers.get("x-content-type-options"), "nosniff", p);
  }

  // The policy names the domain a request came to, so it is set on the way
  // out: a page kept by the cache is kept without one, and answers on
  // another domain under that domain's name.
  const cache = new FakeCache();
  globalThis.caches = { default: cache };
  try {
    const ask = (origin, p) => worker.fetch(new Request(`${origin}${p}`), env);
    const first = await ask(HERE, "/diagram");
    assert.equal(first.headers.get("content-security-policy"), policy(HERE));
    assert.equal(cache.store.get(cache.puts[0]).headers.get("content-security-policy"), null, "kept without a policy");
    const elsewhere = await ask("https://docs.example.net", "/diagram");
    assert.equal(cache.hits, 1, "the same kept page");
    assert.equal(elsewhere.headers.get("content-security-policy"), policy("https://docs.example.net"));
    assert.equal((await ask(HERE, "/diagram")).headers.get("content-security-policy"), policy(HERE));
    await ask(HERE, "/plan/raw");
    const keptRaw = await ask(HERE, "/plan/raw");
    assert.equal(cache.hits, 3);
    assert.equal(keptRaw.headers.get("content-security-policy"), "sandbox allow-scripts allow-popups", "a kept document keeps its sandbox");
  } finally {
    delete globalThis.caches;
  }

  // The API's answers too: JSON, a stored file's bytes, a refusal.
  const list = await call("/api/files", { token: OWNER });
  assert.equal(list.headers.get("x-content-type-options"), "nosniff");
  const { id: fid, ...entry } = list.json.files.find((f) => f.gone === undefined);
  const blob = await call(`/api/blobs/${fid}/${entry.hash}`, { token: OWNER });
  assert.equal(blob.status, 200);
  assert.equal(blob.headers.get("x-content-type-options"), "nosniff", "a stored file is never sniffed into a script");
  assert.equal(blob.headers.get("content-security-policy"), null, "the page policy is a page's");
  assert.equal((await call("/api/files")).headers.get("x-content-type-options"), "nosniff", "a 401");
  assert.equal((await pub("/home", { method: "POST", body: "x" })).headers.get("x-content-type-options"), "nosniff", "a 405");
});

await test("public: links between notes rewrite to their pages or fall back to text; a picture in the workspace is its alt text; other links and pictures stay", async () => {
  const home = await pub("/home");
  assert.equal(home.status, 200);
  assert.ok(home.text.includes('<a href="/plan">the plan</a>'), "a note with a page");
  assert.ok(home.text.includes('<a href="/status">status</a>'), "a note in a folder, at its own address");
  assert.ok(home.text.includes("or a scratch note;") && !home.text.includes("Scratch.md"), "an unpublished target is plain text");
  assert.ok(home.text.includes('<a href="https://github.com/boat-builder/doklin">source</a>'), "an external link stays");
  assert.ok(home.text.includes('<a href="#home">this page</a>'), "an anchor stays");
  assert.ok(home.text.includes("a picture") && !home.text.includes("pic.png"), "a picture in the workspace is its alt text: pictures stay on the device");
  assert.ok(home.text.includes("a missing picture") && !home.text.includes("none.png"), "so is one that was never there");
  assert.ok(home.text.includes('<img src="https://example.com/sky.png" alt="a picture on the web">'), "a picture on the web is shown");

  const status = await pub("/status");
  assert.ok(status.text.includes('<a href="/plan">the plan</a>'), "a sibling, by its page");
  assert.ok(status.text.includes('<a href="/home">home</a>'), "a link written with ../");
  const plan = await pub("/plan?v=md");
  assert.ok(plan.text.includes('<a href="/status">status</a>'));
  assert.ok(plan.text.includes('<a href="/ideas">ideas</a>'));
});

await test("public: the root page serves at /; renders cache under the list's number and re-key when it moves; the landing page when the map names no root", async () => {
  const root = await pub("/");
  assert.equal(root.status, 200);
  assert.ok(root.text.includes("<title>Home</title>") && root.text.includes("<h1>Home</h1>"));
  assert.ok(root.text.includes('<meta property="og:url" content="https://notes.example.com/">'));
  assert.equal((await pub("/raw")).status, 404, "Home has no rendition");
  assert.ok((await pub("/home")).text.includes('<meta property="og:url" content="https://notes.example.com/home">'), "and answers under its slug too");

  // The cache: a fake `caches.default`, the way the runtime provides one.
  const cache = new FakeCache();
  globalThis.caches = { default: cache };
  try {
    const first = await pub("/sizes");
    assert.equal(first.headers.get("cache-control"), "no-cache", "the browser is never told to keep a page");
    assert.deepEqual(cache.puts, [`https://cache.doklin/${webTag}/${seedSeq}/sizes`], "keyed by the web tag, the list's number and the path");
    assert.equal(cache.store.get(cache.puts[0]).headers.get("cache-control"), "public, max-age=86400", "the cache keeps it for a day");
    const again = await pub("/sizes");
    assert.equal(cache.hits, 1, "the second read is a cache hit");
    assert.equal(again.text, first.text);
    assert.equal(again.headers.get("cache-control"), "no-cache");
    await pub("/sizes?v=md");
    assert.equal(cache.puts.length, 2, "the query is part of the key");
    assert.equal((await pub("/nope")).status, 404);
    assert.equal(cache.puts.length, 2, "an address nobody holds is not kept: a space could claim it without this list moving");
    assert.equal((await pub("/sizes/nope")).status, 404);
    assert.equal(cache.puts.length, 3, "a 404 under an address this list holds is cached too");
    assert.equal((await pub("/robots.txt")).status, bundlePath ? 200 : 404);
    assert.equal(cache.puts.length, 3, "an asset path never goes through the cache");

    // The list moves: every URL gets a new key, and nothing stale can be served.
    const current = (await listNow(OWNER));
    const moved = await putList({
      ...current,
      seq: current.seq + 1,
      public: { ...current.public, sizes: { ...current.public.sizes, title: "Measurements" } },
    });
    assert.equal(moved.status, 200);
    const renamed = await pub("/sizes");
    assert.ok(renamed.text.includes("<title>Measurements</title>"), "the new title, not the cached page");
    assert.equal(cache.puts[cache.puts.length - 1], `https://cache.doklin/${webTag}/${moved.json.seq}/sizes`);
    assert.equal(cache.hits, 1, "nothing under the old key was served");
  } finally {
    delete globalThis.caches;
  }

  // No root page: the landing page.
  const current = (await listNow(OWNER));
  const withoutRoot = { ...current.public, home: { ...current.public.home, root: false } };
  assert.equal((await putList({ ...current, seq: current.seq + 1, public: withoutRoot })).status, 200);
  const landing = await pub("/");
  assert.ok(landing.text.includes("<h1>Notes</h1>") && landing.text.includes("Download Doklin"));
  assert.equal((await pub("/home")).status, 200, "the page is still there under its slug");

  // The home page's document is deleted: no page outlives its file, so its
  // page goes in the same write, and the domain root is the landing page.
  const now = (await listNow(OWNER));
  const { [fidOf("Home.md")]: home, ...files } = now.files;
  const { home: _page, ...pages } = now.public;
  const deleted = { ...now, seq: now.seq + 1, files, tombstones: { [fidOf("Home.md")]: { path: home.path, rev: home.rev + 1, ts: Date.now(), by: "m-1a2b3c4d" } } };
  const kept = await putList({ ...deleted, public: { ...pages, home: { ...now.public.home, root: true } } });
  assert.equal(kept.status, 400, "a page of a file that is gone is refused");
  assert.equal(kept.json.error, "the page at home shows a file that is not here");
  assert.equal((await putList({ ...deleted, public: pages })).status, 200);
  assert.ok((await pub("/")).text.includes("Download Doklin"), "the landing page");
  assert.equal((await pub("/home")).status, 404, "nothing is published there now");
});

/* ---------- Agents ---------- */

// An agent has no copy of the folder, so everything below is the worker
// itself reading and changing the workspace. "A Mac" in these tests is what a
// Mac is to the worker: blobs PUT under /api/blobs, then its change sent over
// the rows it read — the owner's token doing what the engine does.

const HOUR = 60 * 60 * 1000;
const ORIGIN = "https://notes.example.com";
/** A login code the way the app shows one: `dkla-` and four groups of five. */
const agentCode = (body) => `dkla-${body.slice(0, 5)}-${body.slice(5, 10)}-${body.slice(10, 15)}-${body.slice(15)}`;
let codeCount = 0;
/** Twenty Crockford characters no other code in this file has. */
const nextCodeBody = () => `AGENTC0DE${String((codeCount += 1)).padStart(11, "0")}`;
const loginWith = (typed, host) =>
  call("/api/agent/login", { method: "POST", device: null, body: { code: typed, ...(host ? { host } : {}) } });
const newCode = (agentId, body, expiresAt = Date.now() + HOUR) =>
  call(`/api/auth/agents/${agentId}/code`, { method: "POST", token: OWNER, body: { codeHash: sha256(body), expiresAt } });

/** Add an agent and log one machine in — the only way a `dka_` token exists. */
async function addAgent(name, scopes) {
  const body = nextCodeBody();
  const made = await call("/api/auth/agents", {
    method: "POST",
    token: OWNER,
    body: { name, scopes, codeHash: sha256(body), expiresAt: Date.now() + HOUR },
  });
  assert.equal(made.status, 201, made.text);
  const login = await loginWith(agentCode(body), "test-runner");
  assert.equal(login.status, 201, login.text);
  return { id: made.json.agent.id, name, token: login.json.token, scopes: login.json.scopes };
}
/** One request the way an agent's machine makes it: its token, and no device. */
const as = (agent) => (path, opts = {}) => call(path, { token: agent.token, device: null, ...opts });

/** What a client sends with a request it sends again because Cloudflare cut
 *  the one before off (`sentAgain`, changes.ts). */
const AGAIN = { "x-doklin-again": "1" };

/* What the database holds, read directly — never the worker's own answer. */
const storedManifest = () => storedList("");
/** `[fid, entry]` of the file at a path, or undefined. */
const entryAt = (m, p) => Object.entries(m.files).find(([, f]) => f.path === p);
const pathsOf = (m) => Object.values(m.files).map((f) => f.path).sort();
/** A file's text as the bucket holds it now, or undefined when the manifest has no such file. */
const textAt = (p) => {
  const hit = entryAt(storedManifest(), p);
  return hit ? fake.store.get(`blobs/${hit[0]}/${hit[1].hash}`)?.bytes.toString("utf8") : undefined;
};
const blobKeys = () => [...fake.store.keys()].filter((k) => k.startsWith("blobs/"));
/** Every blob the list names. */
const liveBlobKeys = (m) => new Set(Object.entries(m.files).map(([fid, f]) => `blobs/${fid}/${f.hash}`));

let macFiles = 0;
/**
 * A Mac's write: its blobs go up first, then its change goes over what is
 * there. `change` edits the current list (a manifest's shape), with
 * `put(path, content, extra)` to add a file or give one new content.
 * Answers the list's number after.
 */
async function macWrite(change) {
  const m = await listNow(OWNER);
  const uploads = [];
  const put = (p, content, extra = {}) => {
    const bytes = Buffer.from(content);
    const hit = entryAt(m, p);
    const fid = hit?.[0] ?? `f-mac${String((macFiles += 1)).padStart(6, "0")}`;
    const hash = blobHash(bytes);
    m.files[fid] = { path: p, rev: (hit?.[1].rev ?? 0) + 1, hash, size: bytes.length, mtime: Date.now(), by: ALICE.id, ...extra };
    uploads.push({ fid, hash, bytes });
    return fid;
  };
  await change(m, put);
  for (const u of uploads) {
    const stored = await call(`/api/blobs/${u.fid}/${u.hash}`, { method: "PUT", token: OWNER, body: u.bytes });
    assert.equal(stored.status, 200, stored.text);
  }
  const res = await putList(m);
  assert.equal(res.status, 200, res.text);
  return res.json.seq;
}
/** Thirty days on for a section's gone rows: the next change ages them out. */
const monthOn = (space = "") => db.run("UPDATE files SET gone_at = gone_at - 31 * 86400000 WHERE space_id = ? AND gone = 1", space);
/** Start from a workspace holding exactly these files — `{path: content}` —
 *  and no tags: what an earlier one deleted is a month gone. */
const freshWorkspace = (files, extra = {}) => {
  monthOn();
  return macWrite((m, put) => {
    m.files = {};
    m.tombstones = {};
    m.public = {};
    delete m.tags;
    for (const [p, content] of Object.entries(files)) put(p, content, extra[p] ?? {});
  });
};
/** A move's `links` where no note links to what moved: none written, none left. */
const NO_LINKS = { rewritten: 0, left: 0 };
/** The sidecar as the app writes one: a header, then a record a line. */
const sidecar = (...records) => [`{"doklin":"meta","v":1}`, ...records.map((r) => JSON.stringify(r))].join("\n") + "\n";
const recordsOf = (text) =>
  (text ?? "")
    .split("\n")
    .filter((line) => line.trim() !== "")
    .map((line) => JSON.parse(line))
    .filter((r) => r.doklin === undefined);

await test("agents: the owner adds one with its first code; the code is redeemed once, by its hash, for a dka_ token; unknown, used and expired are one answer", async () => {
  const body = nextCodeBody();
  const before = Date.now();
  const made = await call("/api/auth/agents", {
    method: "POST",
    token: OWNER,
    body: { name: "  Grok bot  ", scopes: ["edit"], codeHash: sha256(body), expiresAt: Date.now() + HOUR },
  });
  assert.equal(made.status, 201);
  const agent = made.json.agent;
  assert.ok(/^a-[a-f0-9]{8}$/.test(agent.id));
  assert.equal(agent.name, "Grok bot", "the name is trimmed");
  assert.deepEqual(agent.scopes, ["read", "edit"], "read is always held, and the order is canonical");
  assert.equal(agent.lastUsedAt, null);
  assert.deepEqual(agent.machines, []);
  assert.ok(/^c-[a-f0-9]{8}$/.test(agent.code.id) && agent.code.expiresAt > before);
  assert.equal(
    db.value("SELECT COUNT(*) FROM agent_codes WHERE hash = ? AND agent_id = ?", sha256(body), agent.id),
    1,
    "the row is keyed by the hash of the code — the plaintext never reaches the worker at this end",
  );
  assert.ok(!made.text.includes(sha256(body)), "and the hash is not said back");

  // What a request to add one must carry.
  const add = (over) =>
    call("/api/auth/agents", {
      method: "POST",
      token: OWNER,
      body: { name: "X", scopes: [], codeHash: sha256("x"), expiresAt: Date.now() + HOUR, ...over },
    });
  assert.equal((await add({ name: "   " })).status, 400, "a name");
  assert.equal((await add({ scopes: "edit" })).status, 400, "scopes as a list");
  assert.equal((await add({ scopes: ["edit", "admin"] })).status, 400, "…of permissions that exist");
  assert.equal((await add({ codeHash: "K7QM29XVR48TBHN3WGYD" })).status, 400, "a hash, not a code");
  assert.equal((await add({ expiresAt: Date.now() - 1 })).status, 400, "a code that has not run out already");
  assert.equal((await add({ expiresAt: Date.now() + 25 * HOUR })).status, 400, "…and runs out within a day");
  assert.equal((await add({ expiresAt: "soon" })).status, 400);
  assert.equal((await call("/api/auth/agents", { method: "POST", token: OWNER, body: "not json" })).status, 400);
  assert.equal((await call("/api/auth/agents", { method: "PUT", token: OWNER, body: {} })).status, 405);
  const readOnly = await add({ name: "Reader", scopes: [] });
  assert.deepEqual(readOnly.json.agent.scopes, ["read"], "an agent with nothing ticked can still read");

  const pending = (await call("/api/auth/agents", { token: OWNER })).json.agents.find((a) => a.id === agent.id);
  assert.deepEqual(pending.machines, [], "nobody has logged in");
  assert.equal(pending.code.id, agent.code.id, "the code is listed as pending — by its id, never itself");

  // No bearer — this is the request that produces one.
  const here = (await call("/api/workspace", { token: OWNER })).json;
  const login = await loginWith(agentCode(body), "ci-runner-7");
  assert.equal(login.status, 201);
  assert.ok(/^dka_[a-f0-9]{64}$/.test(login.json.token), "256 bits behind a prefix that says what it is");
  assert.deepEqual(login.json.agent, { id: agent.id, name: "Grok bot", kind: "personal" });
  assert.deepEqual(login.json.scopes, ["read", "edit"]);
  assert.deepEqual(login.json.workspace, { id: here.id, name: here.name });
  assert.equal(login.json.version, workerVersion);
  assert.deepEqual(reported(login.json.limits).plan, FREE_LIMITS, "the limits the CLI keeps from its first answer on");
  const token = login.json.token;
  assert.equal(db.value("SELECT hash FROM agent_tokens WHERE agent_id = ?", agent.id), sha256(token), "only the hash is kept");
  assert.equal(db.value("SELECT COUNT(*) FROM agent_codes WHERE agent_id = ?", agent.id), 0, "redeeming spends the code");

  // One-time, and it says the same thing as a code that never existed.
  const twice = await loginWith(agentCode(body));
  assert.equal(twice.status, 401);
  const never = await loginWith(agentCode("0000000000000000000Z"));
  assert.equal(never.status, 401);
  assert.deepEqual(never.json, twice.json, "a caller learns whether a code works, never whether it existed");
  for (const bad of ["dkla-123", "", 42, null, ALICE_CODE]) {
    assert.equal((await loginWith(bad)).status, 400, `${JSON.stringify(bad)} is not a login code — an invite's prefix included`);
  }
  assert.equal((await call("/api/agent/login", { method: "POST", device: null, body: "not json" })).status, 400);
  assert.equal(
    (await call("/api/auth/join", { method: "POST", body: { code: agentCode(nextCodeBody()), deviceId: DEVICE } })).status,
    400,
    "and a login code is not an invite",
  );

  // Agents are the database's, as everybody's sign-in is: without one the
  // routes say so, and an agent's token is refused as unavailable, never as
  // bad — the same as a person's.
  for (const bindings of [{ OWNER_TOKEN: KEY, DATA: fake }, { OWNER_TOKEN: KEY, DATA: fake, DB: brokenD1() }]) {
    assert.equal((await call("/api/agent/login", { method: "POST", device: null, body: { code: agentCode(nextCodeBody()) }, bindings })).status, 503);
    assert.equal((await call("/api/auth/agents", { token: OWNER, bindings })).status, 503);
    assert.equal((await call("/api/auth/agents", { method: "POST", token: OWNER, bindings, body: { name: "X", scopes: [], codeHash: sha256("x"), expiresAt: Date.now() + HOUR } })).status, 503);
    assert.equal((await call(`/api/auth/agents/${agent.id}`, { method: "DELETE", token: OWNER, bindings })).status, 503);
    assert.equal((await call("/api/agent/me", { token, device: null, bindings })).status, 503);
    assert.equal((await call("/api/files", { token: OWNER, bindings })).status, 503, "nor does anybody sync");
  }
  assert.equal((await call("/api/agent/me", { token, device: null })).status, 200, "and with it back, nothing was lost");

  // Expired: the same 401, and the row goes with the attempt.
  const lateBody = nextCodeBody();
  const reissued = await newCode(agent.id, lateBody);
  assert.equal(reissued.status, 201);
  assert.ok(/^c-[a-f0-9]{8}$/.test(reissued.json.code.id));
  db.run("UPDATE agent_codes SET expires_at = ? WHERE agent_id = ?", Date.now() - 1, agent.id);
  const lapsed = (await call("/api/auth/agents", { token: OWNER })).json.agents.find((a) => a.id === agent.id);
  assert.equal(lapsed.code, null, "a code that ran out is not pending");
  const late = await loginWith(agentCode(lateBody));
  assert.equal(late.status, 401);
  assert.deepEqual(late.json, never.json, "expired says what unknown says");
  assert.equal(db.value("SELECT COUNT(*) FROM agent_codes WHERE agent_id = ?", agent.id), 0, "found expired, it is swept");

  // A new code replaces a pending one — the old line stops working.
  const first = nextCodeBody();
  const second = nextCodeBody();
  assert.equal((await newCode(agent.id, first)).status, 201);
  assert.equal((await newCode(agent.id, second)).status, 201);
  assert.equal(db.value("SELECT COUNT(*) FROM agent_codes WHERE agent_id = ?", agent.id), 1, "one pending code an agent");
  assert.equal((await loginWith(agentCode(first))).status, 401, "the replaced code is dead");
  assert.equal((await newCode(agent.id, nextCodeBody(), Date.now() - 1)).status, 400);
  assert.equal((await newCode(agent.id, nextCodeBody(), Date.now() + 25 * HOUR)).status, 400);
  assert.equal((await newCode("a-00000000", nextCodeBody())).status, 404, "no such agent");
  assert.equal((await newCode("m-00000000", nextCodeBody())).status, 400, "not an agent's id");
  // However it was typed: case, spacing and the dashes are presentation.
  const typed = ` ${agentCode(second).toLowerCase().replace(/-/g, "  ")} `;
  const other = await loginWith(typed);
  assert.equal(other.status, 201, "a second machine, with its own token");
  assert.notEqual(other.json.token, token);

  const listed = await call("/api/auth/agents", { token: OWNER });
  const two = listed.json.agents.find((a) => a.id === agent.id);
  assert.deepEqual(two.machines.map((m) => m.host).sort(), ["A machine", "ci-runner-7"], "each machine by what it calls itself");
  assert.ok(two.machines.every((m) => /^t-[a-f0-9]{8}$/.test(m.id) && m.createdAt >= before));
  assert.equal(two.code, null);
  assert.ok(!listed.text.includes("dka_") && !listed.text.includes(sha256(token)), "the list never carries a credential or its hash");

  // The token authenticates, and says what it is for.
  const me = await call("/api/agent/me", { token, device: null });
  assert.equal(me.status, 200);
  const maker = (await call("/api/auth/members", { token: OWNER })).json.members.find((m) => m.role === "superadmin");
  const { limits: meLimits, ...meRest } = me.json;
  assert.equal(meLimits.cliDaily, FREE_LIMITS.cliDaily, "the CLI's allowance, from the domain's plan");
  assert.deepEqual(meRest, {
    agent: { id: agent.id, name: "Grok bot", kind: "personal" },
    // Whose it is — Sherin made it — and where it can work: every section
    // its person has, Library first.
    person: { id: maker.id, name: maker.name },
    scopes: ["read", "edit"],
    sections: ["Library", "My files"],
    workspace: { id: here.id, name: here.name },
    version: workerVersion,
  });

  // "Last used" is a date in a list: the first request writes it, and then
  // nothing does for an hour — a request reads its token, the section's row
  // and the path it asks for, and writes nothing.
  const used = db.value("SELECT last_used_at FROM agents WHERE id = ?", agent.id);
  assert.ok(used >= before, "the first request said the agent was here");
  db.queries.length = 0;
  assert.equal((await call("/api/agent/doc?path=Library/Nowhere/at-all", { token, device: null })).status, 404);
  assert.ok(
    db.queries.length === 3 && db.queries.every((q) => /^\s*SELECT/i.test(q)),
    `a request in Library, within the hour, is three reads: ${db.queries.join(" | ")}`,
  );
  db.run("UPDATE agents SET last_used_at = ? WHERE id = ?", Date.now() - 2 * HOUR, agent.id);
  await call("/api/agent/me", { token, device: null });
  assert.ok(db.value("SELECT last_used_at FROM agents WHERE id = ?", agent.id) > Date.now() - HOUR, "an hour on, the next request moves it");
  const seen = (await call("/api/auth/agents", { token: OWNER })).json.agents.find((a) => a.id === agent.id);
  assert.ok(seen.lastUsedAt > Date.now() - HOUR, "which is what the People view shows");
});

await test("agents: a rename and new permissions apply on the next request; a machine is revoked on its own; a logout revokes itself; removing the agent takes everything", async () => {
  const bot = await addAgent("Two machines", ["comment", "edit"]);
  const secondBody = nextCodeBody();
  await newCode(bot.id, secondBody);
  const second = (await loginWith(agentCode(secondBody), "laptop")).json.token;
  const machines = (await call("/api/auth/agents", { token: OWNER })).json.agents.find((a) => a.id === bot.id).machines;
  const laptop = machines.find((m) => m.host === "laptop");
  const runner = machines.find((m) => m.host === "test-runner");
  const me = (token) => call("/api/agent/me", { token, device: null });
  const change = (id, body) => call(`/api/auth/agents/${id}`, { method: "POST", token: OWNER, body });

  // Permissions are read off the row every time: there is no session to outlive them.
  const changed = await change(bot.id, { name: "  Reviewer ", scopes: ["comment"] });
  assert.equal(changed.status, 200);
  assert.deepEqual(changed.json, { updated: true });
  const now = (await me(bot.token)).json;
  assert.deepEqual(now.agent, { id: bot.id, name: "Reviewer", kind: "personal" }, "the same agent under its new name");
  assert.deepEqual(now.scopes, ["read", "comment"]);
  const refused = await call("/api/agent/doc?path=Library/Somewhere/new&dry=1", { method: "PUT", token: bot.token, device: null, body: "# New\n" });
  assert.equal(refused.status, 403, "edit was unticked, so the very next write is refused");
  assert.equal((await change(bot.id, { name: "Reviewer two" })).status, 200, "a name alone");
  assert.deepEqual((await me(bot.token)).json.scopes, ["read", "comment"], "…leaves the permissions as they were");
  assert.equal((await change(bot.id, { scopes: ["publish", "edit"] })).status, 200, "permissions alone");
  const again = (await me(second)).json;
  assert.equal(again.agent.name, "Reviewer two");
  assert.deepEqual(again.scopes, ["read", "edit", "publish"], "every machine of the agent, at once");
  assert.equal((await change(bot.id, { scopes: ["admin"] })).status, 400);
  assert.equal((await change(bot.id, { name: "  " })).status, 400);
  assert.equal((await change(bot.id, "not json")).status, 400);
  assert.equal((await change("a-00000000", { name: "Nobody" })).status, 404);
  assert.equal((await change("not-an-id", { name: "Nobody" })).status, 400);
  assert.equal((await call(`/api/auth/agents/${bot.id}`, { token: OWNER })).status, 405);
  assert.equal((await call(`/api/auth/agents/${bot.id}/code`, { token: OWNER })).status, 405);
  assert.equal((await call(`/api/auth/agents/${bot.id}/nope`, { token: OWNER })).status, 404);

  // One machine, by the id the list gave it.
  const other = await addAgent("Somebody else", []);
  const revoke = (agentId, tokenId) => call(`/api/auth/agents/${agentId}/tokens/${tokenId}`, { method: "DELETE", token: OWNER });
  assert.equal((await revoke(other.id, laptop.id)).status, 404, "a machine is revoked under its own agent");
  assert.equal((await revoke(bot.id, "t-nothex")).status, 400);
  assert.equal((await call(`/api/auth/agents/${bot.id}/tokens/${laptop.id}`, { token: OWNER })).status, 405);
  assert.equal((await me(second)).status, 200, "nothing has been revoked yet");
  assert.equal((await revoke(bot.id, laptop.id)).status, 204);
  assert.equal((await me(second)).status, 401, "the very next request from that machine");
  assert.equal((await me(bot.token)).status, 200, "the other machine carries on");
  assert.equal((await revoke(bot.id, laptop.id)).status, 404, "it is gone");

  // `doklin logout`: the token that made the request revokes itself.
  assert.equal((await call("/api/agent/login", { token: bot.token, device: null })).status, 405);
  const out = await call("/api/agent/login", { method: "DELETE", token: bot.token, device: null });
  assert.equal(out.status, 204);
  assert.equal((await me(bot.token)).status, 401);
  assert.equal(db.value("SELECT COUNT(*) FROM agent_tokens WHERE agent_id = ?", bot.id), 0);
  assert.equal(db.value("SELECT COUNT(*) FROM agent_tokens WHERE id = ?", runner.id), 0);
  const empty = (await call("/api/auth/agents", { token: OWNER })).json.agents.find((a) => a.id === bot.id);
  assert.deepEqual(empty.machines, [], "the agent is still there, logged in nowhere");

  // Removing the agent: its machines, and a code somebody still holds.
  const thirdBody = nextCodeBody();
  await newCode(bot.id, thirdBody);
  const third = (await loginWith(agentCode(thirdBody))).json.token;
  const unusedBody = nextCodeBody();
  await newCode(bot.id, unusedBody);
  assert.equal((await me(third)).status, 200);
  const removed = await call(`/api/auth/agents/${bot.id}`, { method: "DELETE", token: OWNER });
  assert.equal(removed.status, 204);
  assert.equal((await me(third)).status, 401, "it stops working the moment it is removed");
  assert.equal((await loginWith(agentCode(unusedBody))).status, 401, "and the line somebody was still holding is worth nothing");
  for (const table of ["agents WHERE id", "agent_tokens WHERE agent_id", "agent_codes WHERE agent_id"]) {
    assert.equal(db.value(`SELECT COUNT(*) FROM ${table} = ?`, bot.id), 0, `nothing left in ${table.split(" ")[0]}`);
  }
  assert.ok(!(await call("/api/auth/agents", { token: OWNER })).json.agents.some((a) => a.id === bot.id));
  assert.equal((await call(`/api/auth/agents/${bot.id}`, { method: "DELETE", token: OWNER })).status, 404);
  assert.equal((await me(other.token)).status, 200, "another agent is not touched");

  // An agent is its person's. Alice has none, and the owner's do not exist
  // to her: not in her list, and a 404 by id — what an id nobody minted gets.
  const mine = (token) => call("/api/auth/agents", { token });
  assert.deepEqual((await mine(MEMBER)).json.agents, [], "a member's list is her own agents");
  const theirs = [
    ["POST", `/api/auth/agents/${other.id}`, { scopes: ["publish"] }],
    ["POST", `/api/auth/agents/${other.id}/code`, { codeHash: sha256("x"), expiresAt: Date.now() + HOUR }],
    ["DELETE", `/api/auth/agents/${other.id}`],
    ["DELETE", `/api/auth/agents/${other.id}/tokens/t-00000000`],
  ];
  for (const [method, path, sent] of theirs) {
    const member = await call(path, { method, token: MEMBER, body: sent });
    assert.equal(member.status, 404, `${method} ${path}: the owner's agent is not Alice's to touch`);
    assert.deepEqual(member.json, { error: "no such agent" });
  }
  // And never an agent's own to do, nor anybody's without a credential.
  const body = { name: "Mine", scopes: ["edit"], codeHash: sha256("x"), expiresAt: Date.now() + HOUR };
  for (const [method, path, sent] of [["GET", "/api/auth/agents"], ["POST", "/api/auth/agents", body], ...theirs]) {
    assert.equal((await call(path, { method, token: other.token, device: null, body: sent })).status, 403, "never an agent's own");
    assert.equal((await call(path, { method, body: sent })).status, 401, "auth comes first");
  }

  // Anyone connects agents for themselves.
  const aliceBody = nextCodeBody();
  const made = await call("/api/auth/agents", {
    method: "POST",
    token: MEMBER,
    body: { name: "Alice's bot", scopes: ["edit"], codeHash: sha256(aliceBody), expiresAt: Date.now() + HOUR },
  });
  assert.equal(made.status, 201, made.text);
  assert.equal(made.json.agent.memberId, ALICE.id);
  assert.equal(made.json.agent.mine, true);
  assert.equal(db.value("SELECT member_id FROM agents WHERE id = ?", made.json.agent.id), ALICE.id);
  const alices = (await loginWith(agentCode(aliceBody), "alices-laptop")).json.token;
  assert.deepEqual((await me(alices)).json.person, { id: ALICE.id, name: ALICE.name }, "it is hers");
  assert.deepEqual((await mine(MEMBER)).json.agents.map((a) => [a.id, a.mine]), [[made.json.agent.id, true]]);
  const asAlice = (path, opts) => call(`/api/auth/agents/${made.json.agent.id}${path}`, { token: MEMBER, ...opts });
  assert.equal((await asAlice("", { method: "POST", body: { scopes: ["comment"] } })).status, 200, "hers to change");
  const againBody = nextCodeBody();
  const again2 = await asAlice("/code", { method: "POST", body: { codeHash: sha256(againBody), expiresAt: Date.now() + HOUR } });
  assert.equal(again2.status, 201, "and hers to log in on another machine");

  // An owner sees everybody's, and whose each is — and may remove any. That
  // is all: a new permission is its person's to give, and a login code is a
  // way in as that person, so neither is an owner's to make.
  const seen = (await mine(OWNER)).json.agents.find((a) => a.id === made.json.agent.id);
  assert.equal(seen.memberId, ALICE.id);
  assert.equal(seen.mine, false);
  assert.equal(seen.code, null, "whether hers has a code waiting is hers to know");
  assert.equal(seen.machines.length, 1);
  assert.equal((await mine(OWNER)).json.agents.find((a) => a.id === other.id).mine, true);
  const asOwner = (path, opts) => call(`/api/auth/agents/${made.json.agent.id}${path}`, { token: OWNER, ...opts });
  const meddle = await asOwner("", { method: "POST", body: { scopes: ["publish"] } });
  assert.equal(meddle.status, 403);
  assert.ok(/somebody else's/.test(meddle.json.error), meddle.json.error);
  assert.equal((await asOwner("/code", { method: "POST", body: { codeHash: sha256("y"), expiresAt: Date.now() + HOUR } })).status, 403);
  assert.deepEqual((await me(alices)).json.scopes, ["read", "comment"], "nothing of hers changed");
  assert.equal((await loginWith(agentCode(againBody))).status, 201, "and her own code still works");
  assert.equal((await asOwner(`/tokens/${seen.machines[0].id}`, { method: "DELETE" })).status, 204, "an owner logs one of its machines out");
  assert.equal((await me(alices)).status, 401);
  assert.equal((await asOwner("", { method: "DELETE" })).status, 204, "or removes it");
  assert.deepEqual((await mine(MEMBER)).json.agents, []);
  assert.deepEqual((await me(other.token)).json.scopes, ["read"], "none of that changed anything");
});

await test("agents: the gate — an agent's token is answered on /api/agent and nowhere else, and a person's credential nowhere on it", async () => {
  await freshWorkspace({ "Gate/note.md": "# Note\n\nWhat the workspace held.\n" });
  // Everything ticked: no permission reaches the sync API.
  const bot = await addAgent("Trusted bot", ["comment", "edit", "publish"]);
  const etag = seqNow();
  const objects = fake.store.size;
  const people = db.value("SELECT COUNT(*) FROM members") + db.value("SELECT COUNT(*) FROM agents");
  const hash = "a".repeat(16);
  const sync = [
    ["GET", "/api/meta"],
    ["GET", "/api/workspace"],
    ["POST", "/api/workspace", { name: "Mine now" }],
    ["GET", "/api/poll"],
    ["POST", "/api/poll", { name: "Bot" }],
    ["GET", "/api/files"],
    ["POST", "/api/files", { seen: etag, files: [] }],
    ["GET", "/api/blobs/f-doc1"],
    ["GET", `/api/blobs/f-doc1/${hash}`],
    ["PUT", `/api/blobs/f-doc1/${hash}`, "bytes"],
    ["DELETE", `/api/blobs/f-doc1/${hash}`],
    ["GET", "/api/versions/index"],
    ["PUT", "/api/versions/index", {}, { "x-base-etag": "*" }],
    ["GET", "/api/spaces"],
    ["POST", "/api/spaces", { name: "An agent's" }],
    ["PUT", "/api/spaces/private"],
    ["GET", `/api/spaces/${FINANCE.id}/files`],
    ["GET", "/api/notifications"],
    ["POST", "/api/notifications/read", { all: true }],
    ["POST", "/api/notifications/mentions", { items: [] }],
    ["GET", "/api/versions/snapshots/1700000000000-d-macbook"],
    ["GET", "/api/versions/blobs"],
    ["GET", "/api/auth/members"],
    ["GET", "/api/auth/invites"],
    ["POST", "/api/auth/invites", { email: "bot@example.com", codeHash: sha256("x"), expiresAt: Date.now() + DAY }],
    ["GET", "/api/auth/devices"],
    ["GET", "/api/auth/agents"],
    ["POST", "/api/auth/agents", { name: "Another", scopes: ["edit"], codeHash: sha256("y"), expiresAt: Date.now() + HOUR }],
    ["POST", "/api/admin/wipe", { confirm: "wipe" }],
    ["GET", "/api/nope"],
  ];
  for (const [method, path, body, headers] of sync) {
    const res = await as(bot)(path, { method, body, headers });
    assert.equal(res.status, 403, `${method} ${path} refuses an agent`);
    assert.ok(/document API only/.test(res.json.error), "and says where it belongs");
  }
  assert.equal(seqNow(), etag, "the manifest was not touched");
  assert.equal(fake.store.size, objects, "nothing was stored and nothing wiped");
  assert.equal(db.value("SELECT COUNT(*) FROM members") + db.value("SELECT COUNT(*) FROM agents"), people, "nobody was invited or added");

  // And the other way: a person's credential is not a limited account, so it
  // has no business on the routes whose whole point is the limit.
  const documentApi = [
    ["GET", "/api/agent/me"],
    ["DELETE", "/api/agent/login"],
    ["GET", "/api/agent/tree"],
    ["GET", "/api/agent/find?workspace=w-000000000000&file=f-000000000000"],
    ["GET", "/api/agent/doc?path=Library/Gate/note"],
    ["PUT", "/api/agent/doc?path=Library/Gate/note&force=1", "# Replaced\n"],
    ["DELETE", "/api/agent/doc?path=Library/Gate/note"],
    ["POST", "/api/agent/move", { from: "Library/Gate/note", to: "Library/Gate/moved" }],
    ["GET", "/api/agent/comments?path=Library/Gate/note"],
    ["POST", "/api/agent/comments", { path: "Library/Gate/note", on: "the workspace", body: "Hm." }],
    ["DELETE", "/api/agent/comments?path=Library/Gate/note&thread=abc123"],
    ["GET", "/api/agent/search?q=workspace"],
    ["GET", "/api/agent/pages"],
    ["PUT", "/api/agent/pages", { path: "Library/Gate/note" }],
    ["DELETE", "/api/agent/pages?slug=nothing-here"],
  ];
  for (const [method, path, body] of documentApi) {
    for (const [who, token] of [["the owner", OWNER], ["a member", MEMBER]]) {
      const res = await call(path, { method, token, body });
      assert.equal(res.status, 403, `${method} ${path} refuses ${who}`);
      assert.ok(/for agents/.test(res.json.error));
    }
    assert.equal((await call(path, { method, body })).status, 401, `${method} ${path} needs a bearer`);
  }
  assert.equal(seqNow(), etag, "none of that changed the workspace either");

  // The login is the whole carve-out: method and path, exactly.
  assert.equal((await call("/api/agent/login", { device: null })).status, 401);
  assert.equal((await call("/api/agent/loginx", { method: "POST", device: null, body: { code: "x" } })).status, 401);
  assert.equal((await call("/api/agent/login/x", { method: "POST", device: null, body: { code: "x" } })).status, 401);
  assert.equal(
    (await call("/api/agent/login", { method: "POST", token: OWNER, body: { code: "nope" } })).status,
    400,
    "it is answered above the gate — a bearer on it changes nothing",
  );

  // What is not a token is nobody.
  assert.equal((await call("/api/agent/me", { token: `dka_${"0".repeat(64)}`, device: null })).status, 401);
  assert.equal((await call("/api/agent/me", { token: bot.token.slice(4), device: null })).status, 401, "the prefix is part of it");
  assert.equal((await call("/api/meta", { token: bot.token.slice(4) })).status, 401);

  // Under /api/agent: one segment, a known route, a known verb.
  assert.equal((await as(bot)("/api/agent")).status, 404);
  assert.equal((await as(bot)("/api/agent/nope")).status, 404);
  assert.equal((await as(bot)("/api/agent/tree/deeper")).status, 404);
  assert.equal((await as(bot)("/api/agent/tree", { method: "PATCH" })).status, 405);
  assert.equal((await as(bot)("/api/agent/me", { method: "POST", body: {} })).status, 405);
  assert.equal((await as(bot)("/api/agent/search", { method: "POST", body: {} })).status, 405);
});

await test("agents: each permission — every route and verb is refused without its own, with what it needs, and answered with it", async () => {
  await freshWorkspace({ "Perm/note.md": "# Note\n\nSome plain words here.\n" });
  // [permission, verb, path, body, what it answers when allowed]. Every
  // change is a dry run or names nothing, so "allowed" leaves no mark.
  const routes = [
    ["read", "GET", "/api/agent/tree", undefined, 200],
    ["read", "GET", "/api/agent/find?workspace=w-000000000000&file=f-000000000000", undefined, 404],
    ["read", "GET", "/api/agent/doc?path=Library/Perm/note", undefined, 200],
    ["read", "GET", "/api/agent/comments?path=Library/Perm/note", undefined, 200],
    ["read", "GET", "/api/agent/search?q=plain", undefined, 200],
    ["read", "GET", "/api/agent/pages", undefined, 200],
    ["edit", "PUT", "/api/agent/doc?path=Library/Perm/new&dry=1", "# New\n", 200],
    ["edit", "DELETE", "/api/agent/doc?path=Library/Perm/note&dry=1", undefined, 200],
    ["edit", "POST", "/api/agent/move", { from: "Library/Perm/note", to: "Library/Perm/moved", dryRun: true }, 200],
    ["comment", "POST", "/api/agent/comments", { path: "Library/Perm/note", on: "plain words", body: "Hm.", dryRun: true }, 200],
    ["comment", "DELETE", "/api/agent/comments?path=Library/Perm/note&thread=nope00&dry=1", undefined, 404],
    ["publish", "PUT", "/api/agent/pages", { path: "Library/Perm/note", dryRun: true }, 200],
    ["publish", "DELETE", "/api/agent/pages?slug=nothing-here&dry=1", undefined, 404],
  ];
  const agents = [
    await addAgent("Reader", []),
    await addAgent("Commenter", ["comment"]),
    await addAgent("Editor", ["edit"]),
    await addAgent("Publisher", ["publish"]),
    await addAgent("Everything", ["comment", "edit", "publish"]),
  ];
  assert.deepEqual(agents.map((a) => a.scopes.length), [1, 2, 2, 2, 4]);
  const etag = seqNow();
  for (const agent of agents) {
    for (const [scope, method, path, body, allowed] of routes) {
      const res = await as(agent)(path, { method, body });
      if (agent.scopes.includes(scope)) {
        assert.equal(res.status, allowed, `${agent.name} may ${method} ${path}: ${res.text.slice(0, 200)}`);
      } else {
        assert.equal(res.status, 403, `${agent.name} may not ${method} ${path}`);
        assert.equal(res.json.need, scope, "the refusal names the permission");
        assert.deepEqual(res.json.scopes, agent.scopes, "…and the ones it holds");
        assert.ok(/may not .* — its person can allow it/.test(res.json.error), "in a sentence that says what to do next");
      }
    }
  }
  assert.equal(seqNow(), etag, "a refusal and a dry run both leave the workspace as it was");

  // The reviewer: it can say things about a text it cannot change.
  const reviewer = agents[1];
  const said = await as(reviewer)("/api/agent/comments", { method: "POST", body: { path: "Library/Perm/note", on: "plain words", body: "Too plain." } });
  assert.equal(said.status, 201);
  assert.equal((await as(reviewer)("/api/agent/doc?path=Library/Perm/note&force=1", { method: "PUT", body: "# Mine\n" })).status, 403);
  assert.ok(textAt("Perm/note.md").includes("{==plain words==}"), "the comment landed; the rewrite did not");
});

/* ---------- The document API: documents ---------- */

/** `GET /api/agent/doc` for a path and an optional version flag. */
const docUrl = (p, v = "", more = "") => `/api/agent/doc?path=${encodeURIComponent(p)}${v ? `&v=${v}` : ""}${more}`;
/** What a read says about what it read, out of its headers. */
const readHead = (res) => ({
  kind: res.headers.get("x-doklin-kind"),
  path: decodeURIComponent(res.headers.get("x-doklin-path") ?? ""),
  file: decodeURIComponent(res.headers.get("x-doklin-file") ?? ""),
  version: res.headers.get("x-doklin-version"),
  rev: Number(res.headers.get("x-doklin-rev")),
});

await test("documents: a write is a blob and one compare-and-swap — a fresh id at rev 1, rev + 1 after, signed with the agent's id; the same bytes and a dry run write nothing", async () => {
  await freshWorkspace({ "Notes/kept.md": "# Kept\n" });
  const bot = await addAgent("Writer", ["edit"]);
  const api = as(bot);
  const start = storedManifest();
  const before = Date.now();
  const text = "Hello, written by a bot — with ünïcode.\n";

  const made = await api(docUrl("Library/Notes/hello"), { method: "PUT", body: text });
  assert.equal(made.status, 201);
  assert.deepEqual(made.json, {
    kind: "document",
    path: "Library/Notes/hello",
    version: "md",
    file: "hello.md",
    rev: 1,
    size: Buffer.byteLength(text),
    created: true,
  });
  const one = storedManifest();
  assert.equal(one.seq, start.seq + 1, "one manifest write");
  const [fid, file] = entryAt(one, "Notes/hello.md");
  assert.ok(/^f-[a-f0-9]{12}$/.test(fid), "an id the way the engine mints one");
  assert.equal(file.rev, 1);
  assert.equal(file.hash, blobHash(text), "addressed by its content, as a Mac's upload is");
  assert.equal(file.size, Buffer.byteLength(text));
  assert.ok(file.mtime >= before && file.mtime <= Date.now());
  assert.equal(file.by, bot.id, "signed with the agent's id, the way a Mac signs with a member's");
  const blob = fake.store.get(`blobs/${fid}/${file.hash}`);
  assert.equal(blob.bytes.toString("utf8"), text);
  assert.equal(blob.httpMetadata.contentType, "text/markdown; charset=utf-8");
  const [keptFid, kept] = entryAt(start, "Notes/kept.md");
  assert.deepEqual(one.files[keptFid], kept, "nothing else moved");
  assert.equal((await call(`/api/blobs/${fid}/${file.hash}`, { token: MEMBER })).text, text, "a Mac downloads it like any other device's write");

  const back = await api(docUrl("Library/Notes/hello"));
  assert.equal(back.status, 200);
  assert.equal(back.text, text);
  assert.deepEqual(readHead(back), { kind: "document", path: "Library/Notes/hello", file: "Library/Notes/hello.md", version: "md", rev: 1 });
  assert.equal(back.headers.get("content-type"), "text/markdown; charset=utf-8");
  assert.equal(back.headers.get("cache-control"), "no-store");

  // Replacing it: the revision that was read, or nothing.
  const next = `${text}\nA second paragraph.\n`;
  const blind = await api(docUrl("Library/Notes/hello"), { method: "PUT", body: next });
  assert.equal(blind.status, 409, "no silent overwrite");
  assert.equal(blind.json.code, "needs_rev");
  assert.equal(blind.json.rev, 1, "the refusal says which revision is there");
  const replaced = await api(docUrl("Library/Notes/hello"), { method: "PUT", body: next, headers: { "if-rev": "1" } });
  assert.equal(replaced.status, 200);
  assert.deepEqual(replaced.json, { kind: "document", path: "Library/Notes/hello", version: "md", file: "hello.md", rev: 2, size: Buffer.byteLength(next), created: false });
  const two = storedManifest();
  assert.equal(two.seq, start.seq + 2);
  assert.equal(two.files[fid].rev, 2, "the same file, one revision on");
  assert.equal(two.files[fid].hash, blobHash(next));
  assert.ok(fake.store.has(`blobs/${fid}/${file.hash}`), "the old revision is still in the bucket — collecting it is a Mac's job");
  const stale = await api(docUrl("Library/Notes/hello"), { method: "PUT", body: "# Late\n", headers: { "if-rev": "1" } });
  assert.equal(stale.status, 409, "a write over a stale revision is refused");
  assert.equal(stale.json.rev, 2);
  assert.ok(/Read it again/.test(stale.json.error));
  assert.equal(textAt("Notes/hello.md"), next, "and nothing was lost");
  assert.equal((await api(docUrl("Library/Notes/hello", "", "&force=1"), { method: "PUT", body: "x", headers: { "if-rev": "2" } })).status, 400, "a revision or a force, not both");
  assert.equal((await api(docUrl("Library/Notes/hello"), { method: "PUT", body: "x", headers: { "if-rev": "two" } })).status, 400);
  const mustBeNew = await api(docUrl("Library/Notes/hello"), { method: "PUT", body: "x", headers: { "if-rev": "*" } });
  assert.equal(mustBeNew.status, 409, "* means it must not exist yet");
  assert.equal(mustBeNew.json.rev, 2);
  const vanished = await api(docUrl("Library/Notes/never-was"), { method: "PUT", body: "x", headers: { "if-rev": "3" } });
  assert.equal(vanished.status, 409, "a revision of something that is not there");
  assert.equal(vanished.json.rev, null);

  // The same bytes are not a new revision, and not a write.
  const etag = seqNow();
  const blobs = blobKeys().length;
  const same = await api(docUrl("Library/Notes/hello", "", "&force=1"), { method: "PUT", body: next });
  assert.equal(same.status, 200);
  assert.equal(same.json.unchanged, true);
  assert.equal(same.json.written, false);
  assert.equal(same.json.rev, 2);
  assert.equal(seqNow(), etag, "no new etag, so no Mac wakes up for nothing");

  // A dry run is checked like the real thing, and then thrown away.
  const dry = await api(docUrl("Library/Notes/hello", "", "&dry=1"), { method: "PUT", body: "# Other\n", headers: { "if-rev": "2" } });
  assert.equal(dry.status, 200);
  assert.equal(dry.json.rev, 3, "what it would have become");
  assert.equal(dry.json.written, false);
  const dryNew = await api(docUrl("Library/Notes/unborn", "", "&dry=1"), { method: "PUT", body: "# Unborn\n" });
  assert.equal(dryNew.status, 200, "not a 201: nothing was created");
  assert.deepEqual([dryNew.json.created, dryNew.json.written], [true, false]);
  assert.equal((await api(docUrl("Library/Notes/hello", "", "&dry=1"), { method: "PUT", body: "x", headers: { "if-rev": "1" } })).status, 409, "a dry run still says no");
  assert.equal(seqNow(), etag);
  assert.equal(blobKeys().length, blobs, "not even a blob");
  assert.equal(entryAt(storedManifest(), "Notes/unborn.md"), undefined);

  // Removing leaves the tombstone a Mac honours, one revision on.
  const gone = await api(docUrl("Library/Notes/hello"), { method: "DELETE" });
  assert.equal(gone.status, 200);
  assert.deepEqual(gone.json, { kind: "document", path: "Library/Notes/hello", versions: ["md"] });
  const three = storedManifest();
  assert.equal(three.seq, start.seq + 3);
  assert.equal(three.files[fid], undefined);
  const tomb = three.tombstones[fid];
  assert.deepEqual({ path: tomb.path, rev: tomb.rev, by: tomb.by }, { path: "Notes/hello.md", rev: 3, by: bot.id });
  assert.ok(tomb.ts >= before && tomb.ts <= Date.now());
  assert.equal((await api(docUrl("Library/Notes/hello"))).status, 404);
  // The same name again is a new file, not the old one back.
  const reborn = await api(docUrl("Library/Notes/hello"), { method: "PUT", body: "# Again\n", headers: { "if-rev": "*" } });
  assert.equal(reborn.status, 201);
  assert.equal(reborn.json.rev, 1);
  const four = storedManifest();
  assert.notEqual(entryAt(four, "Notes/hello.md")[0], fid);
  assert.ok(four.tombstones[fid], "and the old one stays deleted");

  // A Mac writes on top of what the worker wrote, by the same check as ever —
  // and an old tombstone ages out with whoever writes next, as it does there.
  await macWrite((m, put) => {
    put("Notes/from-a-mac.md", "# From a Mac\n");
    m.tombstones["f-old000001"] = { path: "Old/a.md", rev: 4, ts: Date.now() - 31 * DAY, by: ALICE.id };
    m.tombstones["f-new000001"] = { path: "Old/b.md", rev: 2, ts: Date.now() - 29 * DAY, by: ALICE.id };
  });
  assert.equal((await api(docUrl("Library/Notes/another"), { method: "PUT", body: "# Another\n" })).status, 201);
  const aged = storedManifest();
  assert.equal(aged.tombstones["f-old000001"], undefined, "past thirty days");
  assert.ok(aged.tombstones["f-new000001"] && aged.tombstones[fid], "younger ones stay");
  assert.ok(entryAt(aged, "Notes/from-a-mac.md"), "and the Mac's file is there beside the agent's");

  // Nothing but documents: a picture, a PDF, a script — refused by every
  // verb, in one sentence that says what to name instead, and nothing written.
  const untouched = seqNow();
  for (const p of ["Library/Notes/pixel.png", "Library/Notes/report.pdf", "Library/Notes/tool.py"]) {
    for (const [method, body] of [["PUT", PIXEL_PNG], ["GET"], ["DELETE"]]) {
      const res = await api(docUrl(p), { method, ...(body ? { body } : {}) });
      assert.equal(res.status, 400, `${method} ${p}`);
      assert.match(res.json.error, /^Doklin syncs markdown and html documents only — ".+" is neither\. Name a document/, res.json.error);
    }
  }
  assert.equal((await api(docUrl("Library/Notes/pixel.png", "", "&info=1"))).status, 400);
  assert.equal(seqNow(), untouched, "nothing was written");
  // A name with a dot of its own is a document when a version says so, and
  // found by that name once it is there.
  // A dot in a document's own name is no extension: every verb takes the
  // name as it is, with nothing after it.
  for (const name of ["Push test 17.06", "v1.2", "Notes for Dr. Lee", "2026.12.07"]) {
    const p = `Library/Dots/${name}`;
    assert.deepEqual([(await api(docUrl(p))).status, (await api(docUrl(p, "", "&info=1"))).status], [404, 404], `${name}: not there yet`);
    const made = await api(docUrl(p), { method: "PUT", body: `# ${name}\n` });
    assert.deepEqual([made.status, made.json.path, made.json.file], [201, p, `${name}.md`], name);
    assert.equal((await api(docUrl(p))).text, `# ${name}\n`, name);
    assert.equal((await api(docUrl(p, "", "&info=1"))).json.path, p, name);
    assert.equal((await api(docUrl(p), { method: "DELETE" })).status, 200, name);
  }
  // A name that ends as another kind of file does is a document when a
  // version says so, and found by that name once it is there.
  const dotted = await api(docUrl("Library/Notes/node.js", "md"), { method: "PUT", body: "# node.js\n" });
  assert.deepEqual([dotted.status, dotted.json.path, dotted.json.file], [201, "Library/Notes/node.js", "node.js.md"]);
  assert.equal((await api(docUrl("Library/Notes/node.js"))).text, "# node.js\n");

  assert.equal((await api(docUrl("Library/Notes/huge.bin"), { method: "PUT", body: new Uint8Array(25 * 1024 * 1024 + 1) })).status, 413);

  // No workspace, or one this worker cannot read: nothing is invented. (The
  // people are in the same database: only the binding and the list are not.)
  const unbound = { OWNER_TOKEN: KEY, DATA: new FakeR2(), DB: db };
  const everything = as(await addAgent("Everything", ["comment", "edit", "publish"]));
  db.run("UPDATE sections SET space_id = 'set-aside' WHERE space_id = ''");
  for (const [method, path, body] of [
    ["GET", "/api/agent/tree"],
    ["GET", docUrl("Library/Notes/hello")],
    ["PUT", docUrl("Library/Notes/hello"), "# Hello\n"],
    ["DELETE", docUrl("Library/Notes/hello")],
    ["POST", "/api/agent/move", { from: "Library/a", to: "Library/b" }],
    ["GET", "/api/agent/comments?path=Library/Notes/hello"],
    ["POST", "/api/agent/comments", { path: "Library/Notes/hello", on: "Hello", body: "Hm." }],
    ["DELETE", "/api/agent/comments?path=Library/Notes/hello&thread=abc123"],
    ["GET", "/api/agent/pages"],
    ["PUT", "/api/agent/pages", { path: "Library/Notes/hello" }],
    ["DELETE", "/api/agent/pages?path=Library/Notes/hello"],
    ["GET", "/api/agent/search?q=hello"],
  ]) {
    const res = await everything(path, { method, body, bindings: unbound });
    assert.equal(res.status, 404, `${method} ${path} on a domain with no workspace`);
    assert.ok(/holds no workspace yet/.test(res.json.error));
  }
  db.run("UPDATE sections SET space_id = '' WHERE space_id = 'set-aside'");
  assert.equal(unbound.DATA.store.size, 0);
});

await test("documents: a markdown write's answer notes what its text does in Doklin that its Markdown doesn't say — a second title, a table's comments, a callout or a drawing that won't draw — only where the write brought it in, and stores the text as sent", async () => {
  await freshWorkspace({ "Notes/kept.md": "Kept.\n" });
  const api = as(await addAgent("Noter", ["edit"]));
  const write = (p, text, rev) => api(docUrl(p), { method: "PUT", body: text, headers: rev ? { "if-rev": String(rev) } : {} });

  // A heading that says the name again, in any case and after the tags.
  const same = "---\nstatus: Doing\n---\n# Launch  PLAN\n\nWe ship in June.\n";
  const made = await write("Library/Notes/Launch plan", same);
  assert.equal(made.status, 201, made.text);
  assert.deepEqual(made.json.notes, [
    'It opens with "# Launch  PLAN", its name again: the app already shows the name above the text as its title, so readers see it twice. Remove that line.',
  ]);
  assert.equal(textAt("Notes/Launch plan.md"), same, "a note only tells: the text is stored as it was sent");
  const kept = await write("Library/Notes/Launch plan", `${same}\nAnd in July.\n`, 1);
  assert.equal(kept.json.notes, undefined, "a heading the note already opened with is not this write's");
  assert.equal((await write("Library/Notes/Launch plan", "We ship in June.\n", 2)).json.notes, undefined, "nor is taking it out");

  // A heading that says more than the name: rename to it, or take it out.
  const longer = await write("Library/Notes/plan", "# Launch plan for Q3\n\nWe ship in June.\n");
  assert.deepEqual(longer.json.notes, [
    'It opens with "# Launch plan for Q3", a second title under its name, "plan", which the app shows above the text as its title. If the heading is the better title, rename the document to it (doklin mv "Library/Notes/plan" "Library/Notes/Launch plan for Q3") and remove the line; if not, remove the line.',
  ]);
  const unnameable = await write("Library/Notes/odd", "# Q3: the plan\n\nText.\n");
  assert.ok(unnameable.json.notes[0].includes("rename the document to it with doklin mv and remove the line"), "no command for a name a document can't have");
  assert.equal((await write("Library/Notes/sections", "Intro.\n\n# Part one\n\nText.\n")).json.notes, undefined, "only a heading the text opens with is a title");
  assert.equal((await api(docUrl("Library/Notes/plan", "html"), { method: "PUT", body: "<h1>Launch plan for Q3</h1>\n" })).json.notes, undefined, "an html page is its own");

  // A note's first table: what a table can say, once.
  const table = "Intro.\n\n| Task | Owner |\n| --- | --- |\n| Billing | Priya |\n";
  const first = await write("Library/Notes/tasks", table);
  assert.deepEqual(first.json.notes, [
    "A table here can take colours, stripes and a frozen header row or first column, written as comments in its cells that other readers of Markdown don't show, such as <!-- row: red -->: doklin help tables.",
  ]);
  assert.equal((await write("Library/Notes/tasks", `${table}| Help | Sam |\n`, 1)).json.notes, undefined, "not for a table the note had");
  assert.equal((await write("Library/Notes/coloured", "| Task <!-- table: striped --> | Owner |\n| --- | --- |\n| Billing <!-- row: red --> | Priya |\n")).json.notes, undefined, "nor for one that already says something");
  assert.deepEqual(
    (await write("Library/Notes/tried", "| Task | Owner |\n| --- | --- |\n| Billing <!-- row: navy --> | Priya |\n")).json.notes,
    ['"<!-- row: navy -->" draws nothing: "navy" is not one of the colours, which are grey, red, orange, yellow, green, teal, purple and pink.'],
    "nor for one that means to: what it got wrong is said instead",
  );

  // Comments that mean to say something of a table and don't.
  const wrong = [
    "| Task <!-- freeze: rows --> | Owner |",
    "| --- | --- |",
    "| Billing <!-- row: blue --> | Priya <!-- column: green --> |",
    "| Help <!-- colour: red --> | Sam |",
    "",
    "Said outside it <!-- cell: red -->.",
    "",
    "`<!-- row: blue -->` in code is code.",
    "",
  ].join("\n");
  const undrawn = await write("Library/Notes/tasks", wrong, 2);
  assert.deepEqual(undrawn.json.notes, [
    '"<!-- freeze: rows -->" draws nothing: freeze takes header or column.',
    '"<!-- row: blue -->" draws nothing: "blue" is not one of the colours, which are grey, red, orange, yellow, green, teal, purple and pink.',
    '"<!-- column: green -->" draws nothing: a column\'s colour is said in its header cell.',
    "2 more table comments draw nothing either: doklin help tables.",
  ]);
  assert.equal(textAt("Notes/tasks.md"), wrong);
  assert.equal((await write("Library/Notes/tasks", `${wrong}More words.\n`, 3)).json.notes, undefined, "what was there before is not this write's");

  // Table comments a rewrite left out; a colour changed is no loss.
  const colours = "| Task <!-- freeze: header --> | Owner |\n| --- | --- |\n| Billing <!-- row: red --> | Priya <!-- cell: green --> |\n| Help <!-- row: red --> | Sam |\n";
  await write("Library/Notes/board", colours);
  assert.equal((await write("Library/Notes/board", colours.replace("row: red", "row: teal"), 1)).json.notes, undefined);
  const lost = await write("Library/Notes/board", "| Task | Owner |\n| --- | --- |\n| Billing | Priya |\n| Help <!-- row: red --> | Sam |\n", 2);
  assert.deepEqual(lost.json.notes, [
    "This write leaves out table comments the note had: <!-- freeze: header -->, <!-- row: teal --> and <!-- cell: green -->. What they coloured, striped or kept in view is gone with them; if that was not meant, put them back in their cells.",
  ]);

  // Callouts that stay quotes, and a drawing that stays its source.
  const quotes = "> [!NOTE] Heads up\n> text\n\n> [!INFO]\n> text\n\n- item\n\n  > [!TIP]\n  > nested\n\n> [!WARNING]\n> fine\n";
  assert.deepEqual((await write("Library/Notes/quotes", quotes)).json.notes, [
    '"> [!NOTE] Heads up" stays a plain quote: a callout\'s marker is alone on its line, and its text goes on the "> " lines under it.',
    '"> [!INFO]" stays a plain quote: a callout is [!NOTE], [!TIP], [!IMPORTANT], [!WARNING] or [!CAUTION].',
    '"> [!TIP]" in a list or another quote stays a plain quote: a callout is never inside anything.',
  ]);
  const drawing = "```svg\n<svg><rect x=\"1\"/></svg>\n```\n";
  assert.deepEqual((await write("Library/Notes/drawing", drawing)).json.notes, [
    'A ```svg drawing shows as its source, not as a picture, until it is fixed: the <svg> needs a viewBox, such as viewBox="0 0 760 400". doklin help drawings says what one holds.',
  ]);
  assert.equal((await write("Library/Notes/drawing", `${drawing}\nA caption.\n`, 1)).json.notes, undefined, "one the write did not touch is not its");
  assert.equal((await write("Library/Notes/fine", "```svg\n<svg viewBox=\"0 0 10 10\"><rect x=\"1\"/></svg>\n```\n")).json.notes, undefined);

  // A dry run says the same, and writes nothing.
  const etag = seqNow();
  const dry = await api(docUrl("Library/Notes/Dry run", "", "&dry=1"), { method: "PUT", body: "# Dry run\n\nText.\n" });
  assert.equal(dry.json.written, false);
  assert.ok(dry.json.notes[0].startsWith('It opens with "# Dry run", its name again'));
  assert.equal(seqNow(), etag);
});

await test("documents: one name, two versions — reading resolves, a flag or an extension picks, and only a write to an html-only document refuses to guess", async () => {
  const then = Date.now() - 60_000;
  await freshWorkspace(
    {
      "VT/md-only.md": "# Markdown only\n",
      "VT/both.md": "# Both, in markdown\n",
      "VT/both.html": "<h1>Both, as a page</h1>\n",
      "VT/html-only.html": "<h1>A page and nothing else</h1>\n",
      "VT/alt.markdown": "# The long extension\n",
      "VT/twin.md": "# Twin one\n",
      "VT/twin.mkd": "# Twin two\n",
    },
    { "VT/both.md": { mtime: then }, "VT/both.html": { mtime: then } },
  );
  const bot = await addAgent("Versions", ["edit"]);
  const api = as(bot);
  const put = (p, v, body, headers = {}, more = "") => api(docUrl(p, v, more), { method: "PUT", body, headers });

  // Reading: [document, flag] → the version read, or why not.
  for (const [doc, flag, want] of [
    ["VT/md-only", "", "md"],
    ["VT/md-only", "md", "md"],
    ["VT/md-only", "html", "no_html"],
    ["VT/both", "", "md"],
    ["VT/both", "md", "md"],
    ["VT/both", "html", "html"],
    ["VT/html-only", "", "html"],
    ["VT/html-only", "md", "no_md"],
    ["VT/html-only", "html", "html"],
    ["VT/nothing", "", null],
    ["VT/nothing", "md", null],
    ["VT/nothing", "html", null],
  ]) {
    const res = await api(docUrl(`Library/${doc}`, flag));
    const label = `${doc}${flag ? ` --${flag}` : ""}`;
    if (want === "md" || want === "html") {
      assert.equal(res.status, 200, label);
      const head = readHead(res);
      assert.equal(head.version, want, `${label} reads the ${want} version, and says so`);
      assert.equal(head.path, `Library/${doc}`, "the document's name, whatever was read");
      assert.equal(head.file, `Library/${doc}.${want}`);
      assert.equal(res.headers.get("content-type"), want === "md" ? "text/markdown; charset=utf-8" : "text/html; charset=utf-8");
      assert.equal(res.text, textAt(`${doc}.${want}`));
    } else {
      assert.equal(res.status, 404, label);
      assert.equal(res.json.code, want ?? undefined, `${label} → ${want ?? "nothing there"}`);
    }
  }
  assert.ok(/writing one with --html creates it/.test((await api(docUrl("Library/VT/md-only", "html"))).json.error));
  assert.ok(/writing one with --md adds a markdown version/.test((await api(docUrl("Library/VT/html-only", "md"))).json.error));

  // An extension picks a version too — and still names the same document.
  assert.equal(readHead(await api(docUrl("Library/VT/both.html"))).version, "html");
  assert.equal(readHead(await api(docUrl("Library/VT/both.md"))).version, "md");
  assert.equal(readHead(await api(docUrl("Library/VT/both.html"))).path, "Library/VT/both");
  assert.equal((await api(docUrl("Library/VT/md-only.html"))).json.code, "no_html");
  assert.equal((await api(docUrl("Library/VT/html-only.md"))).json.code, "no_md");
  assert.equal((await api(docUrl("Library/VT/both.md", "html"))).status, 400, "a flag that contradicts the extension");
  assert.equal((await api(docUrl("Library/VT/both.md", "md"))).status, 200, "one that agrees is fine");
  assert.equal((await api(docUrl("Library/VT/both", "pdf"))).status, 400);

  // Markdown is any of its extensions; two with one stem have to be named in full.
  const alt = await api(docUrl("Library/VT/alt"));
  assert.deepEqual(readHead(alt), { kind: "document", path: "Library/VT/alt", file: "Library/VT/alt.markdown", version: "md", rev: 1 });
  const twin = await api(docUrl("Library/VT/twin"));
  assert.equal(twin.status, 409);
  assert.deepEqual(twin.json.candidates, ["Library/VT/twin.md", "Library/VT/twin.mkd"]);
  assert.equal((await api(docUrl("Library/VT/twin.mkd"))).text, "# Twin two\n");
  assert.equal((await api(docUrl("Library/VT/twin.md"))).text, "# Twin one\n");
  const listed = (await api("/api/agent/tree?dir=Library/VT")).json.documents;
  assert.deepEqual(
    listed.map((d) => [d.path, d.md?.file ?? null, d.html?.file ?? null]),
    [
      ["Library/VT/alt", "alt.markdown", null],
      ["Library/VT/both", "both.md", "both.html"],
      ["Library/VT/html-only", null, "html-only.html"],
      ["Library/VT/md-only", "md-only.md", null],
      ["Library/VT/twin.md", "twin.md", null],
      ["Library/VT/twin.mkd", "twin.mkd", null],
    ],
    "a listing shows each document once, with the versions it has",
  );
  assert.ok(listed.every((d) => d.htmlBehind === undefined), "nothing is behind yet");

  // Writing with no flag. Markdown only: the markdown.
  const mdOnly = await put("Library/VT/md-only", "", "# Markdown only, edited\n", { "if-rev": "1" });
  assert.deepEqual([mdOnly.status, mdOnly.json.version, mdOnly.json.file, mdOnly.json.rev], [200, "md", "md-only.md", 2]);

  // Both: the markdown — and the html now describes an older text.
  const both = await put("Library/VT/both", "", "# Both, edited in markdown\n", { "if-rev": "1" });
  assert.deepEqual([both.status, both.json.version, both.json.rev], [200, "md", 2]);
  assert.equal(both.json.htmlBehind, true, "the answer to a markdown write says the html is behind");
  assert.equal(textAt("VT/both.html"), "<h1>Both, as a page</h1>\n", "the html was not touched");
  assert.equal((await api("/api/agent/tree?dir=Library/VT")).json.documents.find((d) => d.path === "Library/VT/both").htmlBehind, true, "so does a listing");
  assert.equal((await api(docUrl("Library/VT/both"))).headers.get("x-doklin-html-behind"), "1", "and a read of either version");
  assert.equal((await api(docUrl("Library/VT/both", "html"))).headers.get("x-doklin-html-behind"), "1");
  assert.equal((await api(docUrl("Library/VT/both", "", "&info=1"))).json.htmlBehind, true);
  const html = await put("Library/VT/both", "html", "<h1>Both, edited</h1>\n", { "if-rev": "1" });
  assert.deepEqual([html.status, html.json.version, html.json.file, html.json.rev], [200, "html", "both.html", 2]);
  assert.equal(html.json.htmlBehind, undefined, "writing the html again brings it level");
  assert.equal((await api(docUrl("Library/VT/both"))).headers.get("x-doklin-html-behind"), null);
  assert.equal((await api("/api/agent/tree?dir=Library/VT")).json.documents.find((d) => d.path === "Library/VT/both").htmlBehind, undefined);

  // Html only: the one place a default would do harm.
  const etag = seqNow();
  for (const [headers, more] of [[{}, ""], [{ "if-rev": "1" }, ""], [{}, "&force=1"]]) {
    const guess = await put("Library/VT/html-only", "", "# Markdown, by accident\n", headers, more);
    assert.equal(guess.status, 400, "markdown text never replaces an html page by default");
    assert.equal(guess.json.code, "html_only");
    assert.ok(/say --html to replace it, or --md to add a markdown version/.test(guess.json.error));
  }
  assert.equal(seqNow(), etag);
  assert.equal((await put("Library/VT/html-only", "html", "<h1>Replaced</h1>\n")).json.code, "needs_rev");
  const page = await put("Library/VT/html-only", "html", "<h1>Replaced</h1>\n", { "if-rev": "1" });
  assert.deepEqual([page.status, page.json.version, page.json.rev, page.json.created], [200, "html", 2, false]);
  const added = await put("Library/VT/html-only", "md", "# The markdown it never had\n");
  assert.deepEqual([added.status, added.json.version, added.json.file, added.json.rev, added.json.created], [201, "md", "html-only.md", 1, true]);
  assert.equal(readHead(await api(docUrl("Library/VT/html-only"))).version, "md", "it has both now, and reads as any document with both");
  assert.equal((await put("Library/VT/html-only", "", "# Markdown, on purpose\n", { "if-rev": "1" })).status, 200, "and a plain write is the markdown again");

  // Nothing yet: markdown, unless html is said.
  const fresh = await put("Library/VT/fresh", "", "# Fresh\n");
  assert.deepEqual([fresh.status, fresh.json.version, fresh.json.file, fresh.json.created], [201, "md", "fresh.md", true]);
  const pageOnly = await put("Library/VT/page", "html", "<p>A page of its own</p>\n");
  assert.deepEqual([pageOnly.status, pageOnly.json.version, pageOnly.json.file, pageOnly.json.created], [201, "html", "page.html", true]);
  assert.equal(entryAt(storedManifest(), "VT/page.md"), undefined, "an html-only document, with no markdown invented beside it");
  const typed = await put("Library/VT/typed.html", "", "<p>Typed in full</p>\n");
  assert.deepEqual([typed.status, typed.json.path, typed.json.version], [201, "Library/VT/typed", "html"]);
  const long = await put("Library/VT/long.markdown", "", "# Long\n");
  assert.deepEqual([long.status, long.json.path, long.json.file], [201, "Library/VT/long", "long.markdown"], "a markdown extension typed in full is kept");
  assert.equal((await put("Library/VT/binary", "", new Uint8Array([0xff, 0xfe, 0xfd]))).status, 400, "a version is text");

  // What is known about a document, without reading it.
  const info = (await api(docUrl("Library/VT/both.html", "", "&info=1"))).json;
  assert.deepEqual([info.kind, info.path, info.comments], ["document", "Library/VT/both", 0]);
  assert.deepEqual([info.md.file, info.md.rev, info.md.by, info.md.byName], ["both.md", 2, bot.id, "Versions"]);
  assert.deepEqual([info.html.file, info.html.rev, info.html.size], ["both.html", 2, 22]);
  assert.equal((await api(docUrl("Library/VT/nothing", "", "&info=1"))).status, 404);
});

await test("documents: what a Mac would never see is refused — and so is anything that is not a document; the sidecar never appears; one name is one file whatever its case", async () => {
  await freshWorkspace({
    "Case/Report.md": "# Report\n\nThe {==numbers==}{>>#abc123<<} are in.\n",
    "Case/Report.meta.jsonl": sidecar({ t: "mthread", id: "abc123", comments: [{ author: "Alice", at: 1757000000000, body: "Which numbers?" }] }),
    "Case/Sub/inner.md": "# Inner\n",
  });
  const bot = await addAgent("Careful", ["edit"]);
  const api = as(bot);
  const etag = seqNow();

  const refused = [
    "Library/.secret/plan",
    "Library/Notes/.draft",
    "Library/node_modules/pkg/readme",
    "Library/Out/target/notes",
    "Library/dist/page",
    "Library/x/build/y",
    "Library/__pycache__/a",
    "Library/Notes/a.doklin-sync-tmp",
    "Library/Case/Report.meta.jsonl",
    "Library/Case/REPORT.META.JSONL",
    "Library/Anything/new.meta.jsonl",
    "../outside",
    "Library/../outside",
    "Library/a/../b",
    "Library/a//b",
    "/Library/leading",
    "Library/a/./b",
    "Library/back\\slash",
    "",
    ["Library", ...Array.from({ length: 12 }, (_, i) => `d${i}`)].join("/"),
  ];
  for (const p of refused) {
    assert.equal((await api(docUrl(p))).status, 400, `reading ${JSON.stringify(p)}`);
    assert.equal((await api(docUrl(p, "", "&force=1"), { method: "PUT", body: "x" })).status, 400, `writing ${JSON.stringify(p)}`);
    assert.equal((await api(docUrl(p), { method: "DELETE" })).status, 400, `removing ${JSON.stringify(p)}`);
    // (A move reads a leading slash as the workspace's root, as publishing reads "/".)
    if (p !== "/Library/leading") {
      assert.equal((await api("/api/agent/move", { method: "POST", body: { from: "Library/Case/Sub/inner", to: p } })).status, 400, `moving onto ${JSON.stringify(p)}`);
    }
  }
  // Plain files are not Doklin's: read, written or removed, a name that is
  // not a document's says so.
  for (const p of ["Library/Case/Data.csv", "library/CASE/Pixel.PNG", "Library/Case/Sub/tool.py", "Library/deck.pdf"]) {
    for (const [method, body] of [["GET"], ["PUT", "a,b\n"], ["DELETE"]]) {
      const res = await api(docUrl(p, "", method === "PUT" ? "&force=1" : ""), { method, ...(body ? { body } : {}) });
      assert.equal(res.status, 400, `${method} ${p}`);
      assert.match(res.json.error, /Doklin syncs markdown and html documents only/);
    }
  }
  assert.equal(seqNow(), etag, "none of it reached the manifest");
  // What is shared with a person is never Library's, in any case: a path
  // under `Shared with me` is something shared with them, or nowhere. And the
  // folders an older Doklin had are refused with what they are called now.
  for (const p of ["shared with me/Nobodys/q3", "Shared with me/q3"]) {
    const kept = await api(docUrl(p, "", "&force=1"), { method: "PUT", body: "# x\n" });
    assert.equal(kept.status, 404, `writing ${p}: ${kept.text}`);
    assert.match(kept.json.error, /is shared with this agent's person/);
  }
  for (const [p, said] of [["Private/q3", /Private is called "My files" now/], ["restricted/Finance/q3", /There is no Restricted any more/], ["RESTRICTED", /There is no Restricted any more/]]) {
    const kept = await api(docUrl(p, "", "&force=1"), { method: "PUT", body: "# x\n" });
    assert.equal(kept.status, 400, `writing ${p}: ${kept.text}`);
    assert.match(kept.json.error, said);
  }
  assert.equal(seqNow(), etag, "nor did those");
  // Inside Library a folder is called what its people like — a section's name included.
  for (const p of ["Library/My files/q3", "library/Shared with me/Finance/q3", "Library/Library/q3"]) {
    const kept = await api(docUrl(p, "", "&force=1"), { method: "PUT", body: "# x\n" });
    assert.equal(kept.status, 201, `writing ${p}: ${kept.text}`);
    assert.equal((await api(docUrl(p), { method: "DELETE" })).status, 200);
  }
  assert.ok(/does not sync names that begin with a dot/.test((await api(docUrl("Library/.secret/plan"))).json.error));
  assert.ok(/a folder Doklin does not sync/.test((await api(docUrl("Library/node_modules/pkg/readme"))).json.error));
  assert.ok(/comments commands/.test((await api(docUrl("Library/Case/Report.meta.jsonl"))).json.error), "the sidecar's refusal says where comments are");

  // A listing is folders and documents — never a sidecar.
  const root = (await api("/api/agent/tree")).json;
  // (The top is the sections the agent's person has: Library, and their Private.)
  assert.deepEqual(root, {
    dir: "",
    folders: ["Library", "My files"],
    documents: [],
    sections: [
      { path: "Library", kind: "library" },
      { path: "My files", kind: "private" },
    ],
  });
  const deep = (await api("/api/agent/tree?deep=1")).json;
  assert.deepEqual(Object.keys(deep), ["dir", "folders", "documents", "sections"]);
  assert.deepEqual(deep.folders, ["Library", "Library/Case", "Library/Case/Sub", "My files"]);
  assert.deepEqual(deep.documents.map((d) => d.path), ["Library/Case/Report", "Library/Case/Sub/inner"]);
  assert.ok(!JSON.stringify(deep).includes("meta.jsonl"));
  const folder = (await api("/api/agent/tree?dir=/Library/Case/")).json;
  assert.deepEqual([folder.dir, folder.folders, folder.documents.map((d) => d.path)], ["Library/Case", ["Library/Case/Sub"], ["Library/Case/Report"]]);
  assert.deepEqual((await api("/api/agent/tree?dir=library/case")).json.documents.map((d) => d.path), ["Library/Case/Report"], "a folder is found whatever case it is typed in");
  assert.equal((await api("/api/agent/tree?dir=Library/Nope")).status, 404);
  assert.equal((await api("/api/agent/tree?dir=Library/.git")).status, 400);
  assert.equal((await api(docUrl("Library/Case/Report", "", "&info=1"))).json.comments, 1, "its comments are counted, not shown");

  // The workspace lives on a case-insensitive disk: a name typed in another
  // case is the same document, never a second file beside it.
  const typed = await api(docUrl("library/case/REPORT"));
  assert.equal(typed.status, 200);
  assert.equal(readHead(typed).path, "Library/Case/Report", "answered under the name the files carry");
  const over = await api(docUrl("LIBRARY/case/report.MD", "", "&force=1"), { method: "PUT", body: "# Report, rewritten\n\nThe {==numbers==}{>>#abc123<<} are in.\n" });
  assert.deepEqual([over.status, over.json.path, over.json.rev, over.json.created], [200, "Library/Case/Report", 2, false]);
  const page = await api(docUrl("library/case/report", "html"), { method: "PUT", body: "<h1>Report</h1>\n" });
  assert.equal(page.status, 201);
  assert.deepEqual(pathsOf(storedManifest()), ["Case/Report.html", "Case/Report.md", "Case/Report.meta.jsonl", "Case/Sub/inner.md"], "an html version is spelled as its markdown is");

  // A real collision is a 409.
  const onto = await api("/api/agent/move", { method: "POST", body: { from: "Library/Case/Sub/inner", to: "Library/Case/REPORT" } });
  assert.equal(onto.status, 409, "a document moved onto a name that differs only in case");
  assert.ok(/"Library\/Case\/Report.md" is already there/.test(onto.json.error), "named as it is spelled");
  const inside = await api(docUrl("Library/Case/Report.md/inside"), { method: "PUT", body: "# Inside a file\n" });
  assert.equal(inside.status, 409, "a file is in the way of the folder");
  assert.ok(/is a file, so nothing can be put inside it/.test(inside.json.error));
  assert.deepEqual(pathsOf(storedManifest()), ["Case/Report.html", "Case/Report.md", "Case/Report.meta.jsonl", "Case/Sub/inner.md"]);
  // …but changing only the case of a name is a rename like any other.
  const recased = await api("/api/agent/move", { method: "POST", body: { from: "Library/Case/Report", to: "Library/Case/REPORT" } });
  assert.deepEqual([recased.status, recased.json.to, recased.json.files], [200, "Library/Case/REPORT", 3]);
  assert.deepEqual(pathsOf(storedManifest()), ["Case/REPORT.html", "Case/REPORT.md", "Case/REPORT.meta.jsonl", "Case/Sub/inner.md"]);

  // A new name typed under a folder in another case goes into the folder as
  // it is spelled — where a Mac's disk would put it anyway, so that no Mac
  // has to rename it to agree. The name itself stays as typed, and so does
  // any folder that is new.
  const made = [];
  for (const [typed, v, body, landed] of [
    ["library/case/SUB/Fresh", "", "# Fresh\n", "Case/Sub/Fresh.md"],
    ["LIBRARY/CASE/sub/Page", "html", "<p>Page</p>\n", "Case/Sub/Page.html"],
    ["Library/case/Brand New/sub/Note", "", "# Note\n", "Case/Brand New/sub/Note.md"],
    ["Library/Elsewhere/As Typed", "", "# As typed\n", "Elsewhere/As Typed.md"],
  ]) {
    const res = await api(docUrl(typed, v), { method: "PUT", body });
    assert.equal(res.status, 201, typed);
    assert.ok(entryAt(storedManifest(), landed), `${typed} landed at ${landed}`);
    assert.equal(res.json.path, `Library/${landed.replace(/\.(md|html)$/, "")}`, "and the answer says where");
    made.push(landed);
  }
  assert.deepEqual(
    (await api("/api/agent/tree?deep=1")).json.folders,
    ["Library", "Library/Case", "Library/Case/Brand New", "Library/Case/Brand New/sub", "Library/Case/Sub", "Library/Elsewhere", "My files"],
    "one folder, one spelling",
  );
  const intoTyped = await api("/api/agent/move", { method: "POST", body: { from: "Library/Elsewhere/As Typed", to: "library/CASE/sub/" } });
  assert.deepEqual(intoTyped.json, { kind: "document", from: "Library/Elsewhere/As Typed", to: "Library/Case/Sub/As Typed", files: 1, links: NO_LINKS });
  const folderTyped = await api("/api/agent/move", { method: "POST", body: { from: "library/case/brand new/", to: "LIBRARY/CASE/SUB/" } });
  assert.deepEqual(folderTyped.json, { kind: "folder", from: "Library/Case/Brand New", to: "Library/Case/Sub/Brand New", files: 1, links: NO_LINKS });
  // A folder's own name can still change case: nothing else is in it to say otherwise.
  const recasedFolder = await api("/api/agent/move", { method: "POST", body: { from: "Library/Case/Sub/Brand New", to: "Library/Case/Sub/BRAND NEW" } });
  assert.deepEqual(recasedFolder.json, { kind: "folder", from: "Library/Case/Sub/Brand New", to: "Library/Case/Sub/BRAND NEW", files: 1, links: NO_LINKS });
  assert.deepEqual(
    pathsOf(storedManifest()).filter((p) => p.startsWith("Case/Sub/")),
    ["Case/Sub/As Typed.md", "Case/Sub/BRAND NEW/sub/Note.md", "Case/Sub/Fresh.md", "Case/Sub/Page.html", "Case/Sub/inner.md"],
  );
  assert.ok(pathsOf(storedManifest()).every((p) => p.startsWith("Case/")), "everything under the one spelling of the folder");
});

await test("documents: a document moves and is removed whole — both versions and its comments in one manifest write; one version can go, never the last", async () => {
  const mthread = (id, body) => ({ t: "mthread", id, comments: [{ author: "Alice", at: 1757000000000, body }] });
  const hthread = (id, body) => ({ t: "hthread", id, anchor: { path: "0", tag: "h1", text: "The plan" }, comments: [{ author: "Alice", at: 1757000001000, body }] });
  await freshWorkspace({
    "Pairs/plan.md": "# The plan\n\nThe boat {==ships in June==}{>>#abc123<<} if the paint dries.\n",
    "Pairs/plan.html": "<h1>The plan</h1>\n<p>The boat ships in June.</p>\n",
    "Pairs/plan.meta.jsonl": sidecar(hthread("def456", "Nice page."), mthread("abc123", "Is June still right?")),
    "Pairs/draft.md": "# Draft\n\nA {==first==}{>>#aaa111<<} draft.\n",
    "Pairs/draft.html": "<h1>The plan</h1>\n",
    "Pairs/draft.meta.jsonl": sidecar(hthread("bbb222", "On the page."), mthread("aaa111", "On the text.")),
    "Pairs/chart.md": "# Chart\n",
    "Pairs/Deep/note.md": "# Deep\n",
    "Other/taken.md": "# Taken\n",
  });
  const bot = await addAgent("Mover", ["edit"]);
  const api = as(bot);
  const move = (from, to, extra = {}) => api("/api/agent/move", { method: "POST", body: { from, to, ...extra } });
  const start = storedManifest();
  const parts = ["Pairs/plan.md", "Pairs/plan.html", "Pairs/plan.meta.jsonl"].map((p) => entryAt(start, p));

  // Whatever extension was typed, the document moves.
  const moved = await move("Library/Pairs/plan.html", "Library/Archive/plan-2026");
  assert.equal(moved.status, 200);
  assert.deepEqual(moved.json, { kind: "document", from: "Library/Pairs/plan", to: "Library/Archive/plan-2026", files: 3, links: NO_LINKS });
  const one = storedManifest();
  assert.equal(one.seq, start.seq + 1, "three files, one manifest write");
  for (const [[fid, was], suffix] of parts.map((part, i) => [part, [".md", ".html", ".meta.jsonl"][i]])) {
    const now = one.files[fid];
    assert.equal(now.path, `Archive/plan-2026${suffix}`, "the same file, by its id, at its new path");
    assert.equal(now.rev, was.rev + 1, "a move is a revision");
    assert.deepEqual([now.hash, now.size, now.mtime], [was.hash, was.size, was.mtime], "…of the same bytes — a Mac renames in place, and the content's date stands");
    assert.equal(now.by, bot.id);
  }
  assert.deepEqual(one.tombstones, start.tombstones, "nothing was deleted to do it");
  assert.equal((await api(docUrl("Library/Pairs/plan"))).status, 404);
  assert.equal((await api(docUrl("Library/Archive/plan-2026", "", "&info=1"))).json.comments, 2, "its comments came with it");

  // A destination that is a folder, or says it is one, means "into it".
  const into = await move("Library/Archive/plan-2026.md", "Library/Pairs");
  assert.deepEqual(into.json, { kind: "document", from: "Library/Archive/plan-2026", to: "Library/Pairs/plan-2026", files: 3, links: NO_LINKS });
  const intoNew = await move("Library/Pairs/plan-2026", "Library/New place/");
  assert.deepEqual(intoNew.json, { kind: "document", from: "Library/Pairs/plan-2026", to: "Library/New place/plan-2026", files: 3, links: NO_LINKS });
  // And one typed with an extension names the document, not a file.
  const named = await move("Library/New place/plan-2026", "Library/Pairs/plan.md");
  assert.deepEqual(named.json, { kind: "document", from: "Library/New place/plan-2026", to: "Library/Pairs/plan", files: 3, links: NO_LINKS });
  assert.deepEqual(
    pathsOf(storedManifest()).filter((p) => p.includes("plan")),
    ["Pairs/plan.html", "Pairs/plan.md", "Pairs/plan.meta.jsonl"],
  );

  const etag = seqNow();
  assert.equal((await move("Library/Pairs/plan", "Library/Other/taken")).status, 409, "the name is taken");
  assert.equal((await move("Library/Pairs/draft", "Library/Pairs/plan")).status, 409);
  assert.equal((await move("Library/Pairs/nope", "Library/Pairs/somewhere")).status, 404);
  assert.equal((await move("Library/Pairs/plan", "Library/.hidden/plan")).status, 400);
  assert.equal((await move("Library/Pairs/plan", "")).status, 400);
  assert.equal((await api("/api/agent/move", { method: "POST", body: "not json" })).status, 400);
  const plain = await move("Library/Pairs/chart.png", "Library/Pairs/Deep/");
  assert.equal(plain.status, 400, "a name that is not a document's");
  assert.match(plain.json.error, /Doklin syncs markdown and html documents only/);
  const dry = await move("Library/Pairs/plan", "Library/Elsewhere/plan", { dryRun: true });
  assert.deepEqual(dry.json, { kind: "document", from: "Library/Pairs/plan", to: "Library/Elsewhere/plan", files: 3, links: NO_LINKS, moved: false });
  assert.equal(seqNow(), etag, "a refusal and a dry run move nothing");

  // A document into a folder, and a whole folder.
  const file = await move("Library/Pairs/chart", "Library/Pairs/Deep/");
  assert.deepEqual(file.json, { kind: "document", from: "Library/Pairs/chart", to: "Library/Pairs/Deep/chart", files: 1, links: NO_LINKS });
  const beforeFolder = storedManifest();
  const folder = await move("Library/Pairs/", "Library/Fleet");
  assert.deepEqual(folder.json, { kind: "folder", from: "Library/Pairs", to: "Library/Fleet", files: 8, links: NO_LINKS });
  const afterFolder = storedManifest();
  assert.equal(afterFolder.seq, beforeFolder.seq + 1, "a folder moves in one write too");
  assert.deepEqual(pathsOf(afterFolder), [
    "Fleet/Deep/chart.md",
    "Fleet/Deep/note.md",
    "Fleet/draft.html",
    "Fleet/draft.md",
    "Fleet/draft.meta.jsonl",
    "Fleet/plan.html",
    "Fleet/plan.md",
    "Fleet/plan.meta.jsonl",
    "Other/taken.md",
  ]);
  assert.equal((await move("Library/Fleet", "Library/Fleet/Inner/")).status, 400, "a folder cannot be moved inside itself");
  assert.deepEqual((await move("Library/Fleet/Deep", "Library/Other")).json, { kind: "folder", from: "Library/Fleet/Deep", to: "Library/Other/Deep", files: 2, links: NO_LINKS }, "a folder named without its slash, into another");

  // Removing one version: the threads anchored in it go with it.
  const noHtml = await api(docUrl("Library/Fleet/draft", "html"), { method: "DELETE" });
  assert.equal(noHtml.status, 200);
  assert.deepEqual(noHtml.json, { kind: "document", path: "Library/Fleet/draft", versions: ["html"], threadsRemoved: 1 });
  const afterHtml = storedManifest();
  assert.equal(entryAt(afterHtml, "Fleet/draft.html"), undefined);
  assert.ok(Object.values(afterHtml.tombstones).some((t) => t.path === "Fleet/draft.html"));
  assert.deepEqual(recordsOf(textAt("Fleet/draft.meta.jsonl")).map((r) => [r.t, r.id]), [["mthread", "aaa111"]], "the markdown's thread stays");
  assert.ok(textAt("Fleet/draft.md").includes("{>>#aaa111<<}"));
  assert.equal((await api(docUrl("Library/Fleet/draft", "html", "&dry=1"), { method: "DELETE" })).status, 404, "it has no html version now");
  // Asked anew, it is not there; sent again a moment later — Cloudflare
  // stopped the first, and its answer never reached the agent — it is
  // answered as it was, and nothing is removed.
  const seq = storedManifest().seq;
  assert.equal((await api(docUrl("Library/Fleet/draft", "html"), { method: "DELETE" })).status, 404, "asked anew: there is no html version");
  const again = await api(docUrl("Library/Fleet/draft", "html"), { method: "DELETE", headers: AGAIN });
  assert.deepEqual([again.status, again.json.versions, again.json.removed], [200, ["html"], undefined]);
  assert.equal(storedManifest().seq, seq, "nothing written");
  const last = await api(docUrl("Library/Fleet/draft", "md"), { method: "DELETE" });
  assert.equal(last.status, 409, "the last version is not removed that way");
  assert.equal(last.json.code, "last_version");
  assert.ok(entryAt(storedManifest(), "Fleet/draft.md"));
  assert.equal((await api(docUrl("Library/Fleet/draft.md", "html"), { method: "DELETE" })).status, 400);

  // Removing the markdown of a pair: its threads, and the sidecar when that empties it.
  assert.equal((await api(docUrl("Library/Fleet/draft", "html"), { method: "PUT", body: "<h1>Draft</h1>\n" })).status, 201);
  const noMd = await api(docUrl("Library/Fleet/draft", "md"), { method: "DELETE" });
  assert.deepEqual(noMd.json, { kind: "document", path: "Library/Fleet/draft", versions: ["md"], threadsRemoved: 1 });
  assert.deepEqual(
    pathsOf(storedManifest()).filter((p) => p.startsWith("Fleet/draft")),
    ["Fleet/draft.html"],
    "an html-only document now, with no empty sidecar left beside it",
  );
  assert.equal(readHead(await api(docUrl("Library/Fleet/draft"))).version, "html");

  // Removing the document: every file it is, in one write, each with its tombstone.
  const dryRm = await api(docUrl("Library/Fleet/plan", "", "&dry=1"), { method: "DELETE" });
  assert.deepEqual(dryRm.json, { kind: "document", path: "Library/Fleet/plan", versions: ["md", "html"], removed: false });
  const beforeRm = storedManifest();
  assert.ok(entryAt(beforeRm, "Fleet/plan.md"), "the dry run removed nothing");
  const rm = await api(docUrl("Library/Fleet/plan.md"), { method: "DELETE" });
  assert.equal(rm.status, 200);
  assert.deepEqual(rm.json, { kind: "document", path: "Library/Fleet/plan", versions: ["md", "html"] }, "plan.md with no flag means the document, as it does for a move");
  const afterRm = storedManifest();
  assert.equal(afterRm.seq, beforeRm.seq + 1);
  for (const [fid] of parts) {
    assert.equal(afterRm.files[fid], undefined);
    const tomb = afterRm.tombstones[fid];
    assert.deepEqual([tomb.path, tomb.rev, tomb.by], [beforeRm.files[fid].path, beforeRm.files[fid].rev + 1, bot.id]);
  }
  assert.equal((await api(docUrl("Library/Fleet/plan", "", "&dry=1"), { method: "DELETE" })).status, 404, "nothing is there to remove");
  assert.equal((await api(docUrl("Library/Fleet/plan"), { method: "DELETE" })).status, 404, "asked anew, nothing is there");
  // The same removal sent again — its answer never reached the agent — is
  // answered as it was, and writes nothing.
  const rmAgain = await api(docUrl("Library/Fleet/plan"), { method: "DELETE", headers: AGAIN });
  assert.deepEqual([rmAgain.status, rmAgain.json], [200, { kind: "document", path: "Library/Fleet/plan", versions: ["md", "html"] }]);
  assert.equal(storedManifest().seq, afterRm.seq);
  // By anyone else it is nothing there.
  const other = await addAgent("Other remover", ["read", "edit"]);
  assert.equal((await as(other)(docUrl("Library/Fleet/plan"), { method: "DELETE", headers: AGAIN })).status, 404, "by anyone else, nothing is there");
  assert.equal((await api("/api/agent/comments?path=Library/Fleet/plan")).status, 404, "and its comments are gone with it");
});

await test("commit: a change lands over what it read — another device's write to other rows is no race; one to the rows it read is read again and the change made again; a real conflict is still refused; no blob is left behind", async () => {
  await freshWorkspace({ "Race/doc.md": "# Doc\n\nAs it was.\n", "Race/theirs.md": "# Theirs\n" });
  const bot = await addAgent("Racer", ["edit"]);
  const api = as(bot);

  /**
   * Let another device's change land between the worker's read and its
   * batch, `times` times: `theirs(n)` is what that device changed, straight
   * into the database. `attempts` counts the batches the worker sent.
   */
  const racing = async (times, theirs, run) => {
    let raced = 0;
    let attempts = 0;
    db.batch = async (statements) => {
      if (statements.some((st) => /^\s*UPDATE sections SET seq = seq \+ 1/.test(st.sql))) {
        attempts += 1;
        if (raced < times) {
          raced += 1;
          theirs(raced);
        }
      }
      return FakeD1.prototype.batch.call(db, statements);
    };
    try {
      return { res: await run(), raced, attempts };
    } finally {
      delete db.batch;
    }
  };
  /** Another device's change to Library: the number moves, and `rows` is what it wrote. */
  const theirChange = (rows) => {
    db.run("UPDATE sections SET seq = seq + 1 WHERE space_id = ''");
    rows(seqNow());
  };
  /** A file another device adds — its blob is already up, as a Mac's is before its change. */
  const theirFile = async (p, content) => {
    const fid = `f-mac${String((macFiles += 1)).padStart(6, "0")}`;
    await fake.put(`blobs/${fid}/${blobHash(content)}`, content);
    return () =>
      theirChange((seq) => {
        db.run(
          "INSERT INTO files (space_id, fid, path, path_key, rev, hash, size, mtime, by_id, seq, gone) VALUES ('', ?, ?, ?, 1, ?, ?, ?, ?, ?, 0)",
          fid, p, p.toLowerCase(), blobHash(content), content.length, Date.now(), ALICE.id, seq,
        );
        db.run("UPDATE sections SET files = files + 1 WHERE space_id = ''");
      });
  };
  /** A page another device publishes: the pages move. */
  const theirPage = (fid) => (n) =>
    theirChange((seq) => {
      db.run("INSERT INTO pages (slug, space_id, fid, by_id, at, root) VALUES (?, '', ?, ?, ?, 0)", `busy-${n}-${fid}`, fid, ALICE.id, Date.now());
      db.run("UPDATE sections SET pages_seq = ? WHERE space_id = ''", seq);
    });
  /** After a request: every blob in the bucket is one the list names, or was there before. */
  const noOrphans = (before, message) => {
    const live = liveBlobKeys(storedManifest());
    assert.deepEqual(blobKeys().filter((k) => !before.has(k) && !live.has(k)), [], message);
  };

  // An unrelated write gets there first: it read nothing of that, so both land, once.
  const addTheirs = await theirFile("Race/other.md", "# Other\n");
  let start = seqNow();
  let before = new Set(blobKeys());
  const mine = "# Mine\n";
  const won = await racing(1, addTheirs, () => api(docUrl("Library/Race/mine"), { method: "PUT", body: mine }));
  assert.deepEqual([won.raced, won.attempts, won.res.status], [1, 1, 201], "the other write landed meanwhile, and this one was made once");
  let after = storedManifest();
  assert.equal(seqNow(), start + 2, "their write, then this one on top of it");
  assert.ok(entryAt(after, "Race/other.md"), "nothing of the other device's is lost");
  assert.equal(textAt("Race/mine.md"), mine);
  assert.equal(entryAt(after, "Race/mine.md")[1].rev, 1);
  assert.equal(blobKeys().filter((k) => !before.has(k)).length, 1, "one blob for one new file");
  noOrphans(before, "nothing left over");

  // A removal is made over the pages it read: four pages published meanwhile, four times read again.
  const [theirsFid] = entryAt(storedManifest(), "Race/theirs.md");
  const [docFid] = entryAt(storedManifest(), "Race/doc.md");
  start = seqNow();
  const four = await racing(4, theirPage(docFid), () => api(docUrl("Library/Race/theirs"), { method: "DELETE" }));
  assert.deepEqual([four.raced, four.attempts, four.res.status], [4, 5, 200], four.res.text);
  assert.equal(seqNow(), start + 5, "each of their changes is under this one");
  assert.equal(entryAt(storedManifest(), "Race/theirs.md"), undefined);
  assert.equal(Object.keys(storedManifest().public).filter((slug) => slug.startsWith("busy-")).length, 4, "and every page of theirs stands");

  // …and a section that never holds still is a 503, with nothing changed and nothing left behind.
  const unlucky = await theirFile("Race/unlucky.md", "# Unlucky\n");
  unlucky();
  const [unluckyFid] = entryAt(storedManifest(), "Race/unlucky.md");
  start = seqNow();
  before = new Set(blobKeys());
  const never = await racing(99, theirPage(unluckyFid), () => api(docUrl("Library/Race/unlucky"), { method: "DELETE" }));
  assert.equal(never.res.status, 503);
  assert.equal(never.raced, 5, "once, and again after each of four lost races");
  assert.ok(/try again in a moment/.test(never.res.json.error));
  assert.ok(entryAt(storedManifest(), "Race/unlucky.md"), "it is still there");
  assert.equal(seqNow(), start + 5, "only their changes landed");
  assert.deepEqual(blobKeys().filter((k) => !before.has(k)), []);

  // The race is for the very document: the precondition is checked again,
  // against what the retry read, and the write is refused.
  const doc = storedManifest().files[docFid];
  const theirText = "# Doc\n\nEdited on a Mac meanwhile.\n";
  await fake.put(`blobs/${docFid}/${blobHash(theirText)}`, theirText);
  before = new Set(blobKeys());
  const myText = "# Doc\n\nEdited by the agent, on what it read.\n";
  const conflict = await racing(
    1,
    () => theirChange((seq) => db.run("UPDATE files SET rev = rev + 1, hash = ?, size = ?, seq = ? WHERE space_id = '' AND fid = ?", blobHash(theirText), theirText.length, seq, docFid)),
    () => api(docUrl("Library/Race/doc"), { method: "PUT", body: myText, headers: { "if-rev": String(doc.rev) } }),
  );
  assert.deepEqual([conflict.raced, conflict.attempts], [1, 1]);
  assert.equal(conflict.res.status, 409, "the document changed after it was read");
  assert.equal(conflict.res.json.rev, doc.rev + 1);
  assert.equal(textAt("Race/doc.md"), theirText, "the other device's edit stands");
  assert.ok(!fake.store.has(`blobs/${docFid}/${blobHash(myText)}`), "and the refused text is not left in the bucket");
  noOrphans(before, "a refusal after a lost race sweeps what the first attempt stored");

  // Two writers creating one name: the second finds it exists.
  const sameName = await theirFile("Race/same.md", "# Theirs first\n");
  before = new Set(blobKeys());
  const second = await racing(1, sameName, () => api(docUrl("Library/Race/same"), { method: "PUT", body: "# Mine second\n", headers: { "if-rev": "*" } }));
  assert.equal(second.res.status, 409);
  assert.ok(/already exists/.test(second.res.json.error));
  assert.equal(textAt("Race/same.md"), "# Theirs first\n");
  assert.equal(pathsOf(storedManifest()).filter((p) => p.toLowerCase() === "race/same.md").length, 1, "one file, not two");
  noOrphans(before, "nothing of the loser's is left");

  // A move and a delete ride the same loop.
  const third = await theirFile("Race/third.md", "# Third\n");
  const movedRace = await racing(1, third, () => api("/api/agent/move", { method: "POST", body: { from: "Library/Race/mine", to: "Library/Race/moved" } }));
  assert.equal(movedRace.res.status, 200, movedRace.res.text);
  const fourth = await theirFile("Race/fourth.md", "# Fourth\n");
  const removedRace = await racing(1, fourth, () => api(docUrl("Library/Race/moved"), { method: "DELETE" }));
  assert.equal(removedRace.res.status, 200);
  assert.deepEqual(pathsOf(storedManifest()), ["Race/doc.md", "Race/fourth.md", "Race/other.md", "Race/same.md", "Race/third.md", "Race/unlucky.md"]);
});

await test("commit: what a change adds up to is checked the way a Mac's PUT is — a workspace at its file limit refuses one more, and stores nothing", async () => {
  // Five thousand files: the manifest's own ceiling (layout.ts, MAX_MANIFEST_FILES).
  await macWrite((m) => {
    m.files = {};
    m.tombstones = {};
    m.public = {};
    for (let i = 0; i < 5000; i += 1) {
      const n = String(i).padStart(4, "0");
      m.files[`f-full${n}`] = { path: `Full/file-${n}.md`, rev: 1, hash: blobHash(`file ${n}`), size: 9, mtime: 1757000000000, by: ALICE.id };
    }
  });
  const bot = await addAgent("One too many", ["edit"]);
  const api = as(bot);
  const etag = seqNow();
  const blobs = blobKeys().length;
  const over = await api(docUrl("Library/Full/one-more"), { method: "PUT", body: "# One more\n" });
  assert.equal(over.status, 409);
  assert.ok(/too many files/.test(over.json.error), "in the manifest check's own words");
  assert.equal(seqNow(), etag);
  assert.equal(blobKeys().length, blobs, "refused before anything was uploaded");
  // A move adds nothing, and a removal makes room. (These files were never
  // uploaded, so the index of links has nothing to read: the move is asked
  // for without waiting for it.)
  assert.equal((await api("/api/agent/move", { method: "POST", body: { from: "Library/Full/file-0000", to: "Library/Full/renamed" } })).status, 200);
  assert.equal((await api(docUrl("Library/Full/file-0001"), { method: "DELETE" })).status, 200);
  assert.equal((await api(docUrl("Library/Full/one-more"), { method: "PUT", body: "# One more\n" })).status, 201);
  assert.equal(Object.keys(storedManifest().files).length, 5000);
  assert.equal((await api("/api/agent/tree?dir=Library/Full")).json.documents.length, 5000, "and a listing of all of it still answers");
});

/* ---------- The document API: publishing ---------- */

await test("pages: publishing is an entry in the public map — it answers at once, keeps its first publisher, follows its document through a move and a new version, and goes with it when it is removed; a folder is no page", async () => {
  await freshWorkspace({
    "Pub/note.md": "# A note\n\nPublic words.\n",
    "Pub/page.html": "<h1>Only a page</h1>\n",
    "Pub/pair.md": "# Pair\n",
    "Pub/pair.html": "<h1>Pair</h1>\n",
    "Pub/Sub/inner.md": "# Inner\n",
    "Pub/Sub/standalone.html": "<h1>Standalone</h1>\n",
    "Pub/Sub/Deep/deeper.md": "# Deeper\n",
    "Elsewhere/other.md": "# Other\n",
  });
  const bot = await addAgent("Publisher", ["edit", "publish"]);
  const api = as(bot);
  const publish = (body) => api("/api/agent/pages", { method: "PUT", body });
  const unpublish = (query) => api(`/api/agent/pages?${query}`, { method: "DELETE" });
  const pagesNow = async () => (await api("/api/agent/pages")).json.pages;
  const fidAt = (p) => entryAt(storedManifest(), p)[0];
  const before = Date.now();

  // A document, by whatever name it was typed under.
  const first = await publish({ path: "Library/Pub/note.md" });
  assert.equal(first.status, 201);
  const random = first.json.slug;
  assert.ok(/^[abcdefghjkmnpqrstuvwxyz23456789]{8}$/.test(random), "a random address with no look-alike characters");
  assert.deepEqual(first.json, { slug: random, url: `${ORIGIN}/${random}`, path: "Library/Pub/note", created: true });
  const entry = storedManifest().public[random];
  assert.deepEqual({ ...entry, at: 0 }, { file: fidAt("Pub/note.md"), by: bot.id, at: 0 }, "the entry a Mac writes: the file's id");
  assert.ok(entry.at >= before && entry.at <= Date.now());
  const page = await pub(`/${random}`);
  assert.equal(page.status, 200, "nothing is uploaded or rendered ahead: the address answers the moment the entry lands");
  assert.ok(page.text.includes("Public words."));

  // Publishing it again renames or retitles the page; it does not make a second one.
  const named = await publish({ path: "Library/Pub/note", slug: "  My-Note ", title: "A note, public", desc: "What it says." });
  assert.equal(named.status, 200);
  assert.deepEqual([named.json.slug, named.json.url, named.json.created], ["my-note", `${ORIGIN}/my-note`, false]);
  let map = storedManifest().public;
  assert.deepEqual(Object.keys(map), ["my-note"], "one page a document");
  assert.deepEqual(map["my-note"], { ...entry, title: "A note, public", desc: "What it says." }, "who published it first, and when, stay");
  assert.equal((await pub(`/${random}`)).status, 404);
  assert.ok((await pub("/my-note")).text.includes("<title>A note, public</title>"));
  const etag = seqNow();
  const same = await publish({ path: "Library/Pub/note" });
  assert.deepEqual([same.status, same.json.slug, same.json.created, same.json.written], [200, "my-note", false, false], "already exactly this: nothing is written");
  assert.equal(seqNow(), etag);
  const second = await addAgent("Second publisher", ["publish"]);
  assert.equal((await as(second)("/api/agent/pages", { method: "PUT", body: { path: "Library/Pub/note", title: "Retitled" } })).status, 200);
  map = storedManifest().public;
  assert.deepEqual([map["my-note"].title, map["my-note"].desc, map["my-note"].by, map["my-note"].at], ["Retitled", "What it says.", bot.id, entry.at], "republishing does not take a page over");

  // An address is free, or its own.
  const taken = await publish({ path: "Library/Pub/pair", slug: "my-note" });
  assert.equal(taken.status, 409);
  assert.equal(taken.json.code, "slug_taken");
  assert.equal(taken.json.error, '"my-note" is already the address of Library/Pub/note');
  for (const slug of ["ab", "has space", "-leading", "api", "join", "a".repeat(65)]) {
    assert.equal((await publish({ path: "Library/Pub/pair", slug })).status, 400, `"${slug}" is not an address`);
  }
  assert.equal((await publish({})).status, 400, "say what to publish");
  assert.equal((await publish({ path: "Library/Pub/nothing" })).status, 404);
  assert.equal((await publish({ path: "Library/.hidden/x" })).status, 400);
  assert.equal((await api("/api/agent/pages", { method: "PUT", body: "not json" })).status, 400);
  for (const path of ["Library/Pub/data.csv", "Library/Pub/pic.png", "Library/Pub/deck.pdf"]) {
    const plain = await publish({ path, slug: "the-pic" });
    assert.equal(plain.status, 400, `${path} is no page: only documents sync`);
    assert.match(plain.json.error, /Doklin syncs markdown and html documents only/);
  }
  assert.deepEqual(Object.keys(storedManifest().public).sort(), ["my-note"], "none of the refusals left an entry");

  // What is public: as addresses, with who and when.
  const listed = await pagesNow();
  assert.deepEqual(listed.map((p) => p.slug), ["my-note"]);
  assert.deepEqual(listed[0], {
    slug: "my-note",
    url: `${ORIGIN}/my-note`,
    path: "Library/Pub/note",
    title: "Retitled",
    desc: "What it says.",
    by: bot.id,
    byName: "Publisher",
    at: entry.at,
  });
  const row = (await api("/api/agent/tree?dir=Library/Pub")).json.documents.find((d) => d.path === "Library/Pub/note");
  assert.equal(row.public, undefined, "a listing says no address: a document's info does");
  assert.deepEqual((await api(docUrl("Library/Pub/note", "", "&info=1"))).json.public, [`${ORIGIN}/my-note`]);

  // The domain's home page is chosen in the app; an agent sees it, and republishing leaves it be.
  await macWrite((m) => {
    m.public["my-note"].root = true;
  });
  assert.equal((await pagesNow())[0].home, true);
  assert.deepEqual((await api(docUrl("Library/Pub/note", "", "&info=1"))).json.public, [`${ORIGIN}/`, `${ORIGIN}/my-note`]);
  assert.equal((await publish({ path: "Library/Pub/note", desc: "Still the home page." })).status, 200);
  assert.equal(storedManifest().public["my-note"].root, true);
  await macWrite((m) => {
    delete m.public["my-note"].root;
  });

  // The page follows its document when it moves.
  const noteFid = fidAt("Pub/note.md");
  assert.equal((await api("/api/agent/move", { method: "POST", body: { from: "Library/Pub/note", to: "Library/Pub/renamed" } })).status, 200);
  assert.equal(storedManifest().public["my-note"].file, noteFid, "the same file: a page is its file's, wherever it is");
  assert.equal((await pub("/my-note")).status, 200);
  assert.equal((await pagesNow())[0].path, "Library/Pub/renamed");

  // A document's page is its markdown's when it has one, its html's when it has not.
  const pair = await publish({ path: "Library/Pub/pair.html", slug: "the-pair" });
  assert.equal(pair.json.path, "Library/Pub/pair");
  assert.equal(storedManifest().public["the-pair"].file, fidAt("Pub/pair.md"), "typed as the html, published as the document");
  const htmlFid = fidAt("Pub/page.html");
  const only = await publish({ path: "Library/Pub/page", slug: "the-page" });
  assert.deepEqual([only.status, only.json.path], [201, "Library/Pub/page"]);
  assert.equal(storedManifest().public["the-page"].file, htmlFid);
  const htmlPage = await pub("/the-page");
  assert.equal(htmlPage.status, 200);
  assert.ok(!htmlPage.text.includes('<nav class="view-pill"'), "html only: nothing to switch to");
  // It gains a markdown version: the page becomes the markdown's, which is what gives it the switch.
  assert.equal((await api(docUrl("Library/Pub/page", "md"), { method: "PUT", body: "# Page, in markdown\n" })).status, 201);
  assert.equal(storedManifest().public["the-page"].file, fidAt("Pub/page.md"));
  assert.ok((await pub("/the-page")).text.includes('<nav class="view-pill"'), "both versions, and the pill between them");
  // And loses it again: back to the html.
  const lost = await api(docUrl("Library/Pub/page", "md"), { method: "DELETE" });
  assert.equal(lost.status, 200);
  assert.equal(lost.json.unpublished, undefined, "a document that keeps a version keeps its page");
  assert.equal(storedManifest().public["the-page"].file, htmlFid);
  assert.equal((await pub("/the-page")).status, 200);

  // A page a Mac left on the html of a document that has both: when the html goes, the markdown is what it shows.
  await macWrite((m, put) => {
    put("Pub/left.md", "# Left behind\n");
    const leftHtml = put("Pub/left.html", "<h1>Left behind</h1>\n");
    m.public["left-page"] = { file: leftHtml, by: ALICE.id, at: 1757000000000 };
  });
  assert.equal((await api(docUrl("Library/Pub/left", "html"), { method: "DELETE" })).status, 200);
  assert.equal(storedManifest().public["left-page"].file, fidAt("Pub/left.md"));
  assert.ok((await pub("/left-page")).text.includes("<h1>Left behind</h1>"), "the page did not die with the version");
  assert.equal((await unpublish("slug=left-page")).status, 200);
  assert.equal((await api(docUrl("Library/Pub/left"), { method: "DELETE" })).status, 200);

  // A folder is no page: only a document is published, one at a time.
  const folderEtag = seqNow();
  for (const path of ["Library/Pub/Sub/", "Library/pub/sub", "Library/Pub/Sub/Deep", "Library/"]) {
    const refused = await publish({ path, slug: "sub-folder" });
    assert.equal(refused.status, 400, path);
    assert.match(refused.json.error, /is a folder, and only a document has a page — publish or stop the documents in it one at a time$/, path);
  }
  for (const path of ["", "/", "."]) {
    assert.equal((await publish({ path })).status, 400, `${JSON.stringify(path)} is no section: the workspace itself is not one page`);
  }
  assert.equal(seqNow(), folderEtag, "nothing was written");

  // A page inside a folder follows it when the folder moves.
  assert.equal((await publish({ path: "Library/Pub/Sub/inner", slug: "the-inner" })).status, 201);
  const innerFid = fidAt("Pub/Sub/inner.md");
  const movedFolder = await api("/api/agent/move", { method: "POST", body: { from: "Library/Pub/Sub/", to: "Library/Pub/Moved" } });
  assert.equal(movedFolder.status, 200);
  assert.equal(storedManifest().public["the-inner"].file, innerFid);
  assert.ok((await pub("/the-inner")).text.includes("<h1>Inner</h1>"), "the same address, the document's new place");

  // A removed document's page goes with it, in the same write, and the answer says so.
  const removed = await api(docUrl("Library/Pub/renamed"), { method: "DELETE" });
  assert.deepEqual(removed.json.unpublished, [`${ORIGIN}/my-note`], "the removal says which address stopped");
  assert.equal(storedManifest().public["my-note"], undefined, "no page outlives its file");
  assert.equal((await pub("/my-note")).status, 404);
  assert.equal((await pagesNow()).find((p) => p.slug === "my-note"), undefined);
  const other = await api(docUrl("Library/Elsewhere/other"), { method: "DELETE" });
  assert.equal(other.json.unpublished, undefined, "a removal that stops nothing says nothing of pages");
  // A document made again at that path is a new one: it is public once it is published again.
  assert.equal((await api(docUrl("Library/Pub/renamed"), { method: "PUT", body: "# Back again\n" })).status, 201);
  assert.equal(storedManifest().public["my-note"], undefined);
  assert.equal((await publish({ path: "Library/Pub/renamed", slug: "my-note" })).status, 201, "the address is free again");
  assert.ok((await pub("/my-note")).text.includes("<h1>Back again</h1>"));

  // Stopping: by the document, or by the address.
  const stopEtag = seqNow();
  const dryStop = await unpublish("path=Library/Pub/renamed&dry=1");
  assert.deepEqual(dryStop.json, { stopped: [{ slug: "my-note", url: `${ORIGIN}/my-note` }], written: false });
  assert.equal(seqNow(), stopEtag);
  const stopped = await unpublish("path=Library/Pub/renamed.md");
  assert.equal(stopped.status, 200);
  assert.deepEqual(stopped.json, { stopped: [{ slug: "my-note", url: `${ORIGIN}/my-note` }] });
  assert.equal(storedManifest().public["my-note"], undefined);
  assert.equal((await pub("/my-note")).status, 404);
  assert.ok(entryAt(storedManifest(), "Pub/renamed.md"), "the document itself is untouched");
  const again = await unpublish("path=Library/Pub/renamed");
  assert.equal(again.status, 404);
  assert.ok(/is not published/.test(again.json.error));
  assert.equal((await unpublish("slug=THE-PAGE")).status, 200, "by its address");
  assert.equal((await unpublish("slug=the-page")).status, 404);
  assert.equal((await unpublish("")).status, 400);
  assert.equal((await unpublish("path=Library/.hidden/x")).status, 400);
  assert.deepEqual((await unpublish("path=the-inner")).json.stopped.map((s) => s.slug), ["the-inner"], "an address given where a path goes");
  const neither = await unpublish("path=no-such-page");
  assert.equal(neither.status, 400, "a word that is no address is a path, and a path needs its section");
  assert.match(neither.json.error, /^no-such-page is in no section\. Say which: Library\/no-such-page/);
  const folderStop = await unpublish("path=Library/Pub/Moved/");
  assert.equal(folderStop.status, 400, "a folder has no page to stop");
  assert.match(folderStop.json.error, /is a folder, and only a document has a page/);
  assert.equal((await unpublish("path=Library/Pub/pic.png")).status, 400, "a name that is no document's is said so");
  assert.deepEqual(Object.keys(storedManifest().public).sort(), ["the-pair"]);
});

/* ---------- The document API: comments ---------- */

const commentsUrl = (p, more = "") => `/api/agent/comments?path=${encodeURIComponent(p)}${more}`;

// The app's own sidecar module, compiled the way the worker was: what the
// worker writes has to be what the app would have written, or every Mac that
// opens the document rewrites it.
const appMeta = await (async () => {
  const out = await build({
    configFile: false,
    logLevel: "warn",
    build: {
      write: false,
      target: "es2022",
      lib: { entry: path.join(workerDir, "..", "src", "metaFile.ts"), formats: ["es"], fileName: "metaFile" },
    },
  });
  const chunk = (Array.isArray(out) ? out[0] : out).output.find((o) => o.type === "chunk");
  return import(`data:text/javascript,${encodeURIComponent(chunk.code)}`);
})();
/** Whether the app, opening this document and saving it untouched, writes
 *  back the same bytes: the markdown expands into the editor and extracts
 *  back to itself, with every thread's record as it was, and the sidecar
 *  serializes to itself. */
const settled = (stem, mdExt = ".md") => {
  const metaText = textAt(`${stem}.meta.jsonl`) ?? "";
  const meta = appMeta.parseEntityMeta(metaText);
  if (metaText !== "" && appMeta.serializeEntityMeta(meta) !== metaText) return false;
  const md = mdExt ? textAt(`${stem}${mdExt}`) : null;
  if (md === null) return true;
  const expanded = appMeta.expandMarkdown(md, meta.mthreads);
  const extracted = appMeta.extractMarkdown(expanded.md);
  const orphans = new Set(expanded.orphanIds);
  const saved = { ...meta, mthreads: [...extracted.mthreads, ...meta.mthreads.filter((t) => orphans.has(t.id))] };
  return extracted.md === md && appMeta.serializeEntityMeta(saved) === appMeta.serializeEntityMeta(meta);
};

await test("comments: a markdown thread is a marker in the text and a record in the sidecar, written together; the words must be plain, and occur once in ordinary text", async () => {
  const DRAFT = [
    "---",
    "title: ships in June",
    "---",
    "# The boat ships in June",
    "",
    "The boat ships in June if the paint dries. The crew is ready.",
    "",
    "Use `launch-window` and `ships in June` in code. See [the plan](https://example.com/the-paint-dries).",
    "",
    "- The crew is ready.",
    "",
    "```",
    "if the paint dries",
    "```",
    "",
  ].join("\n");
  await freshWorkspace({
    "Talk/draft.md": DRAFT,
    "Talk/typed.md": "Hello {==typed words==}{>>a note somebody typed<<} there.\n",
  });
  const bot = await addAgent("Reviewer", ["comment", "edit"]);
  const api = as(bot);
  const say = (body) => api("/api/agent/comments", { method: "POST", body });
  const threads = async (p) => (await api(commentsUrl(p))).json.threads;
  const start = storedManifest();
  const [mdFid] = entryAt(start, "Talk/draft.md");
  const before = Date.now();

  assert.deepEqual((await api(commentsUrl("Library/Talk/draft"))).json, { path: "Library/Talk/draft", threads: [] });

  // Where a comment cannot sit. Every refusal lists the places, so the
  // caller can quote more of the sentence.
  const twice = await say({ path: "Library/Talk/draft", on: "ships in June", body: "When?" });
  assert.equal(twice.status, 409);
  assert.equal(twice.json.code, "anchor");
  assert.ok(/occurs 2 times/.test(twice.json.error), "the heading and the paragraph — not the frontmatter, not the code");
  assert.deepEqual(twice.json.occurrences, [
    { line: 2, text: "title: ships in June", inside: "the frontmatter at the top" },
    { line: 4, text: "# The boat ships in June" },
    { line: 6, text: "The boat ships in June if the paint dries. The crew is ready." },
    { line: 8, text: "Use `launch-window` and `ships in June` in code. See [the plan](https://example.com/the-paint-dries).", inside: "code" },
  ]);
  const both = await say({ path: "Library/Talk/draft", on: "The crew is ready", body: "Are they?" });
  assert.deepEqual([both.status, both.json.code, both.json.occurrences.map((o) => o.line)], [409, "anchor", [6, 10]]);
  const none = await say({ path: "Library/Talk/draft", on: "no such words", body: "?" });
  assert.deepEqual([none.status, none.json.code, none.json.occurrences], [404, "anchor", []]);
  assert.ok(/does not occur in the markdown of Library\/Talk\/draft/.test(none.json.error));
  const inCode = await say({ path: "Library/Talk/draft", on: "launch-window", body: "?" });
  assert.deepEqual([inCode.status, inCode.json.code], [409, "anchor"]);
  assert.ok(/only occurs inside code/.test(inCode.json.error));
  assert.deepEqual(inCode.json.occurrences.map((o) => [o.line, o.inside]), [[8, "code"]]);
  const inAddress = await say({ path: "Library/Talk/draft", on: "the-paint-dries", body: "?" });
  assert.ok(/only occurs inside a link's address/.test(inAddress.json.error));
  const listMark = await say({ path: "Library/Talk/draft", on: "- The crew is ready.", body: "?" });
  assert.equal(listMark.status, 409);
  assert.ok(/a heading or list mark — quote the words after it/.test(listMark.json.error));
  for (const on of ["**bold** words", "a `code` span", "[the plan]", "two\nlines", "the_plan _now_"]) {
    assert.equal((await say({ path: "Library/Talk/draft", on, body: "?" })).status, 400, `${JSON.stringify(on)} is not plain words on one line`);
  }
  assert.equal((await say({ path: "Library/Talk/draft", on: "   ", body: "?" })).status, 400, "which words");
  assert.equal((await say({ path: "Library/Talk/draft", on: "The boat", body: "  \n " })).status, 400, "and something to say");
  assert.equal((await say({ path: "Library/Talk/draft", on: "The boat", body: "?", v: "pdf" })).status, 400);
  assert.equal((await say({ path: "Library/Talk/draft", on: "if the paint dries", body: "?", v: "html" })).status, 404, "it has no html version");
  assert.equal((await say({ path: "Library/Talk/nothing", on: "words", body: "?" })).status, 404);
  assert.equal((await say({ path: "Library/Talk/chart.png", on: "words", body: "?" })).status, 400, "no document, no comments");
  assert.equal((await api(commentsUrl("Library/Talk/chart.png"))).status, 400);
  assert.equal((await api(commentsUrl("Library/Talk/nothing"))).status, 404);
  assert.equal((await api("/api/agent/comments", { method: "POST", body: "not json" })).status, 400);
  assert.equal(storedManifest().seq, start.seq, "none of the refusals wrote anything");
  assert.equal(textAt("Talk/draft.md"), DRAFT);

  // A dry run says where the thread would go, and writes neither half.
  const dry = await say({ path: "Library/Talk/draft", on: "if the paint dries", body: "Is that still true?", dryRun: true });
  assert.equal(dry.status, 200);
  assert.deepEqual([dry.json.version, dry.json.on, dry.json.line, dry.json.written], ["md", "if the paint dries", 6, false]);
  assert.equal(storedManifest().seq, start.seq);
  assert.equal(textAt("Talk/draft.md"), DRAFT);

  // The words occur once in ordinary text — the copy inside the code block does not count.
  const made = await say({ path: "Library/Talk/draft.md", on: "  if the paint dries ", body: "Is that\n\nstill true?" });
  assert.equal(made.status, 201);
  const id = made.json.thread;
  assert.ok(/^[a-z0-9]{6}$/.test(id));
  assert.deepEqual(made.json, { path: "Library/Talk/draft", thread: id, version: "md", on: "if the paint dries", line: 6 });
  const one = storedManifest();
  assert.equal(one.seq, start.seq + 1, "the marker and the record land in one manifest write");
  const marked = DRAFT.replace("if the paint dries.", `{==if the paint dries==}{>>#${id}<<}.`);
  assert.equal(textAt("Talk/draft.md"), marked, "a bare marker around the words, and nothing else changed");
  assert.deepEqual([one.files[mdFid].rev, one.files[mdFid].by], [2, bot.id]);
  const [metaFid, metaFile] = entryAt(one, "Talk/draft.meta.jsonl");
  assert.deepEqual([metaFile.rev, metaFile.by], [1, bot.id], "the sidecar is a file like any other to a Mac");
  assert.ok(/^f-[a-f0-9]{12}$/.test(metaFid));
  const records = recordsOf(textAt("Talk/draft.meta.jsonl"));
  assert.equal(records.length, 1);
  assert.deepEqual({ ...records[0], comments: [{ ...records[0].comments[0], at: 0 }] }, {
    t: "mthread",
    id,
    comments: [{ author: "Reviewer", at: 0, body: "Is that still true?" }],
  });
  const at = records[0].comments[0].at;
  assert.ok(at >= before - 1000 && at <= Date.now());
  assert.equal(at % 1000, 0, "stamped to the second — all the markdown form of a thread keeps, so a Mac that opens it finds nothing to rewrite");
  assert.ok(textAt("Talk/draft.meta.jsonl").startsWith('{"doklin":"meta","v":1}\n'), "in the app's own format");
  assert.ok(settled("Talk/draft"), "and exactly as the app would have written both files");
  assert.ok(!JSON.stringify((await api("/api/agent/tree?deep=1")).json).includes("meta.jsonl"), "and still never listed");

  assert.deepEqual(await threads("Library/Talk/draft"), [
    { id, version: "md", on: "if the paint dries", line: 6, comments: [{ author: "Reviewer", at, body: "Is that still true?" }] },
  ]);

  // Words inside an existing comment cannot carry another.
  const nested = await say({ path: "Library/Talk/draft", on: "paint dries", body: "?" });
  assert.equal(nested.status, 409);
  assert.ok(/only occurs inside an existing comment/.test(nested.json.error));

  // Answering: the sidecar alone changes.
  const other = await addAgent("Second reviewer", ["comment"]);
  const reply = await as(other)("/api/agent/comments", { method: "POST", body: { path: "Library/Talk/draft", thread: `#${id}`, body: "Yes." } });
  assert.equal(reply.status, 200);
  assert.deepEqual(reply.json, { path: "Library/Talk/draft", thread: id, version: "md", comments: 2 });
  const two = storedManifest();
  assert.equal(two.files[mdFid].rev, 2, "the text was not rewritten for a reply");
  assert.equal(two.files[metaFid].rev, 2);
  const afterReply = recordsOf(textAt("Talk/draft.meta.jsonl"))[0].comments;
  assert.deepEqual(afterReply.map((c) => [c.author, c.body]), [
    ["Reviewer", "Is that still true?"],
    ["Second reviewer", "Yes."],
  ]);
  assert.equal(afterReply[0].at, at, "what was already there is carried through as it was");
  assert.ok(settled("Talk/draft"));
  assert.equal((await say({ path: "Library/Talk/draft", thread: "nope00", body: "?" })).status, 404);
  const dryReply = await say({ path: "Library/Talk/draft", thread: id, body: "Not written.", dryRun: true });
  assert.deepEqual([dryReply.status, dryReply.json.comments, dryReply.json.written], [200, 3, false]);
  assert.equal((await threads("Library/Talk/draft"))[0].comments.length, 2);

  // A second thread; reading shows both markers, and --clean neither.
  const secondThread = await say({ path: "Library/Talk/draft", on: "in code", body: "Which code?" });
  assert.deepEqual([secondThread.status, secondThread.json.line], [201, 8]);
  const id2 = secondThread.json.thread;
  assert.notEqual(id2, id);
  const read = await api(docUrl("Library/Talk/draft"));
  assert.ok(read.text.includes(`{==if the paint dries==}{>>#${id}<<}`) && read.text.includes(`{==in code==}{>>#${id2}<<}`), "a read keeps the markers, so a write back keeps the comments");
  const clean = await api(docUrl("Library/Talk/draft", "", "&clean=1"));
  assert.equal(clean.text, DRAFT, "--clean is the text as it was before anyone commented");
  assert.equal(clean.headers.get("x-doklin-rev"), read.headers.get("x-doklin-rev"));
  assert.deepEqual((await threads("Library/Talk/draft")).map((t) => [t.id, t.line]), [[id, 6], [id2, 8]]);
  assert.equal((await api(docUrl("Library/Talk/draft", "", "&info=1"))).json.comments, 2);

  // Rewriting the document. Markers kept: nothing to say.
  const rev = () => String(entryAt(storedManifest(), "Talk/draft.md")[1].rev);
  const kept = await api(docUrl("Library/Talk/draft"), { method: "PUT", body: read.text.replace("The crew is ready.", "The crew is rested."), headers: { "if-rev": rev() } });
  assert.equal(kept.status, 200);
  const current = (await api(docUrl("Library/Talk/draft"))).text;
  // A marker may move, with its words.
  const marker2 = `{==in code==}{>>#${id2}<<}`;
  const moved = current.replace(`and \`ships in June\` ${marker2}. See`, `${marker2}: and \`ships in June\`. See`);
  assert.notEqual(moved, current);
  assert.equal((await api(docUrl("Library/Talk/draft"), { method: "PUT", body: moved, headers: { "if-rev": rev() } })).status, 200);
  assert.deepEqual((await threads("Library/Talk/draft")).map((t) => [t.id, t.orphaned ?? false, t.on]), [[id, false, "if the paint dries"], [id2, false, "in code"]]);
  assert.equal((await api(docUrl("Library/Talk/draft"), { method: "PUT", body: current, headers: { "if-rev": rev() } })).status, 200);

  // Anything else a write does to a marker is refused, and writes nothing.
  const refusedWrite = async (body, more = "") => {
    const before = storedManifest().seq;
    const res = await api(docUrl("Library/Talk/draft", "", more), { method: "PUT", body, headers: more === "&force=1" ? {} : { "if-rev": rev() } });
    assert.deepEqual([res.status, res.json.code], [400, "comments"], res.json.error);
    assert.equal(storedManifest().seq, before);
    return res.json;
  };
  // A marker dropped — no flag gets past that, --force included: a thread is removed with the comments route.
  const dropped = await refusedWrite(current.replace(marker2, "in code"));
  assert.deepEqual(dropped.threads, [id2]);
  assert.ok(dropped.error.includes(`remove the marker of comment #${id2} (on "in code")`) && dropped.error.includes(`doklin comment rm Library/Talk/draft ${id2}`), dropped.error);
  await refusedWrite(current.replace(marker2, "in code"), "&dry=1");
  await refusedWrite(current.replace(marker2, "in code"), "&force=1");
  // Its words changed.
  const reworded = await refusedWrite(current.replace(marker2, `{==in the code==}{>>#${id2}<<}`));
  assert.deepEqual([reworded.threads, reworded.added], [[id2], [id2]]);
  assert.ok(reworded.error.includes(`change the words of comment #${id2}`), reworded.error);
  // The clean text written back over the markdown: every marker.
  assert.deepEqual((await refusedWrite(DRAFT)).threads.sort(), [id, id2].sort());
  // A marker of its own making — a thread is started with the comments route.
  const invented = await refusedWrite(`${current}\n{==my own==}{>>#zzz999<<}\n`);
  assert.deepEqual([invented.added, invented.threads], [["zzz999"], undefined]);
  assert.ok(invented.error.includes("start a thread with `doklin comment`"), invented.error);
  assert.equal((await api(docUrl("Library/Talk/fresh"), { method: "PUT", body: "A {==new==}{>>#abc999<<} document.\n" })).status, 400, "in a new document too");
  assert.deepEqual((await threads("Library/Talk/draft")).map((t) => t.orphaned ?? false), [false, false], "every thread is where it was");

  // Removing a thread unwraps its marker: the words stay.
  const dryRm = await api(commentsUrl("Library/Talk/draft", `&thread=${id2}&dry=1`), { method: "DELETE" });
  assert.deepEqual(dryRm.json, { path: "Library/Talk/draft", thread: id2, version: "md", removed: false });
  assert.equal((await threads("Library/Talk/draft")).length, 2);
  const rm = await api(commentsUrl("Library/Talk/draft", `&thread=%23${id2}`), { method: "DELETE" });
  assert.equal(rm.status, 200);
  assert.deepEqual(rm.json, { path: "Library/Talk/draft", thread: id2, version: "md", removed: true });
  assert.ok(!textAt("Talk/draft.md").includes(id2) && textAt("Talk/draft.md").includes("`ships in June` in code. See"));
  assert.deepEqual(recordsOf(textAt("Talk/draft.meta.jsonl")).map((r) => r.id), [id]);
  assert.ok(settled("Talk/draft"));
  assert.equal((await api(commentsUrl("Library/Talk/draft", `&thread=${id2}`), { method: "DELETE" })).status, 404);
  assert.equal((await api(commentsUrl("Library/Talk/draft"), { method: "DELETE" })).status, 400, "which thread");
  // The last one takes the sidecar with it.
  const beforeLast = storedManifest();
  assert.equal((await api(commentsUrl("Library/Talk/draft", `&thread=${id}`), { method: "DELETE" })).status, 200);
  const afterLast = storedManifest();
  assert.equal(afterLast.seq, beforeLast.seq + 1);
  assert.equal(afterLast.files[metaFid], undefined, "no empty sidecar is left on anybody's disk");
  assert.equal(afterLast.tombstones[metaFid].path, "Talk/draft.meta.jsonl");
  assert.equal(textAt("Talk/draft.md"), DRAFT.replace("The crew is ready.", "The crew is rested."), "and the text is the text again");
  assert.deepEqual(await threads("Library/Talk/draft"), []);

  // A comment somebody typed by hand, with no id: a thread like any other,
  // given its id and its record the first time it is changed, as the app's
  // own save would give them.
  const typed = await threads("Library/Talk/typed");
  assert.equal(typed.length, 1);
  assert.match(typed[0].id, /^[a-z0-9]{8}$/);
  assert.deepEqual(typed[0], { id: typed[0].id, version: "md", on: "typed words", line: 1, comments: [{ author: "", at: 0, body: "a note somebody typed" }] });
  assert.equal((await say({ path: "Library/Talk/typed", thread: typed[0].id, body: "Answered." })).json.comments, 2);
  assert.equal(textAt("Talk/typed.md"), `Hello {==typed words==}{>>#${typed[0].id}<<} there.\n`, "the note moved out of the prose");
  assert.deepEqual(recordsOf(textAt("Talk/typed.meta.jsonl"))[0].comments.map((c) => c.body), ["a note somebody typed", "Answered."]);
  assert.ok(settled("Talk/typed"), "exactly as the app's own save would have left it");
});

await test("comments: an html thread sits on the element whose text begins with the words — the innermost one — and lives wholly in the sidecar", async () => {
  const PAGE = [
    "<!doctype html>",
    "<html><head><title>Launch plan</title><style>p { color: red }</style></head>",
    "<body>",
    "<h1>Launch plan</h1>",
    "<ul>",
    "  <li><p>Paint the hull before June</p></li>",
    "  <li>Check the sails &amp; the rigging",
    "</ul>",
    "<p>Paint the hull twice.</p>",
    "<script>var hidden = 'Launch plan in a script';</script>",
    "</body></html>",
    "",
  ].join("\n");
  await freshWorkspace({
    "Talk/page.html": PAGE,
    "Talk/both.md": "# Both\n\nSome plain words in markdown.\n",
    "Talk/both.html": "<h1>Both</h1>\n<p>Some plain words on the page.</p>\n",
    "Talk/md-only.md": "# Markdown only\n",
  });
  const bot = await addAgent("Page reviewer", ["comment", "edit"]);
  const api = as(bot);
  const say = (body) => api("/api/agent/comments", { method: "POST", body });
  const threads = async (p) => (await api(commentsUrl(p))).json.threads;
  const start = storedManifest();
  const [htmlFid, htmlFile] = entryAt(start, "Talk/page.html");

  // An html-only document: the html is what a comment is on.
  const made = await say({ path: "Library/Talk/page", on: "Paint the  hull before", body: "By when?" });
  assert.equal(made.status, 201);
  const id = made.json.thread;
  assert.deepEqual(made.json, { path: "Library/Talk/page", thread: id, version: "html", on: "Paint the hull before June", tag: "p" }, "the paragraph, not the list item or the list around it");
  const one = storedManifest();
  assert.equal(one.seq, start.seq + 1);
  assert.deepEqual(one.files[htmlFid], htmlFile, "the page itself is not touched");
  const records = recordsOf(textAt("Talk/page.meta.jsonl"));
  assert.deepEqual(records.map((r) => [r.t, r.id, r.anchor, r.comments.map((c) => [c.author, c.body])]), [
    ["hthread", id, { path: "", tag: "p", text: "Paint the hull before June" }, [["Page reviewer", "By when?"]]],
  ]);
  assert.ok(settled("Talk/page", null), "a sidecar the app reads as its own");
  assert.deepEqual(await threads("Library/Talk/page.html"), [
    { id, version: "html", on: "Paint the hull before June", tag: "p", comments: [{ author: "Page reviewer", at: records[0].comments[0].at, body: "By when?" }] },
  ]);

  // More than one element, or none: refused with the candidates.
  const two = await say({ path: "Library/Talk/page", on: "Paint the hull", body: "?" });
  assert.deepEqual([two.status, two.json.code], [409, "anchor"]);
  assert.deepEqual(two.json.candidates, [
    { tag: "p", text: "Paint the hull before June" },
    { tag: "p", text: "Paint the hull twice." },
  ]);
  const none = await say({ path: "Library/Talk/page", on: "Nothing like this", body: "?" });
  assert.deepEqual([none.status, none.json.code, none.json.candidates], [404, "anchor", []]);
  assert.equal((await say({ path: "Library/Talk/page", on: "var hidden", body: "?" })).status, 404, "what nobody sees is not an element to comment on");
  assert.equal((await say({ path: "Library/Talk/page", on: "p { color", body: "?" })).status, 404);
  assert.equal((await say({ path: "Library/Talk/page", on: "Paint the hull before", body: "?", v: "md" })).status, 404, "it has no markdown version");
  assert.equal((await say({ path: "Library/Talk/md-only", on: "Markdown", body: "?", v: "html" })).status, 404, "and this one no html");
  assert.equal(storedManifest().seq, one.seq);

  // A heading — its title and the script that repeats it are not it; and an
  // item nobody closed, with an entity in it.
  const heading = await say({ path: "Library/Talk/page", on: "Launch plan", body: "Good title." });
  assert.deepEqual([heading.status, heading.json.tag, heading.json.on], [201, "h1", "Launch plan"]);
  const item = await say({ path: "Library/Talk/page", on: "Check the sails & the", body: "Both?" });
  assert.deepEqual([item.status, item.json.tag, item.json.on], [201, "li", "Check the sails & the rigging"]);
  const dry = await say({ path: "Library/Talk/page", on: "Paint the hull twice", body: "Twice?", dryRun: true });
  assert.deepEqual([dry.status, dry.json.tag, dry.json.written], [200, "p", false]);
  assert.equal((await threads("Library/Talk/page")).length, 3);

  const reply = await say({ path: "Library/Talk/page", thread: id, body: "By June." });
  assert.deepEqual(reply.json, { path: "Library/Talk/page", thread: id, version: "html", comments: 2 });

  // The page is regenerated. Taking away the element a thread is on is refused, whatever the flags…
  const without = PAGE.replace("  <li><p>Paint the hull before June</p></li>\n", "");
  const seq = storedManifest().seq;
  for (const more of ["", "&force=1"]) {
    const lost = await api(docUrl("Library/Talk/page", "html", more), { method: "PUT", body: without, headers: more ? {} : { "if-rev": "1" } });
    assert.deepEqual([lost.status, lost.json.code, lost.json.threads], [400, "comments", [id]]);
    assert.ok(lost.json.error.includes(`the <p> comment #${id} is on ("Paint the hull before June")`) && lost.json.error.includes(`doklin comment rm Library/Talk/page ${id}`), lost.json.error);
  }
  assert.equal(storedManifest().seq, seq);
  // …and moving it is not: the thread finds its element wherever in the page it now is.
  const moved = PAGE.replace("<h1>Launch plan</h1>", "<h1>Launch plan</h1>\n<section><p>Paint the hull before June, weather allowing.</p></section>").replace("  <li><p>Paint the hull before June</p></li>\n", "");
  assert.equal((await api(docUrl("Library/Talk/page", "html"), { method: "PUT", body: moved, headers: { "if-rev": "1" } })).status, 200);
  assert.deepEqual((await threads("Library/Talk/page")).map((t) => t.orphaned ?? false), [false, false, false]);

  // Removing: the sidecar only, and the sidecar itself with the last one.
  const rm = await api(commentsUrl("Library/Talk/page", `&thread=${id}`), { method: "DELETE" });
  assert.deepEqual(rm.json, { path: "Library/Talk/page", thread: id, version: "html", removed: true });
  assert.equal((await api(commentsUrl("Library/Talk/page", `&thread=${heading.json.thread}`), { method: "DELETE" })).status, 200);
  assert.equal((await api(commentsUrl("Library/Talk/page", `&thread=${item.json.thread}`), { method: "DELETE" })).status, 200);
  assert.equal(entryAt(storedManifest(), "Talk/page.meta.jsonl"), undefined);
  assert.deepEqual(await threads("Library/Talk/page"), []);

  // A document with both versions: the markdown unless html is said, and one list of threads.
  const onMd = await say({ path: "Library/Talk/both", on: "Some plain words", body: "In the text." });
  assert.deepEqual([onMd.status, onMd.json.version, onMd.json.line], [201, "md", 3]);
  const onHtml = await say({ path: "Library/Talk/both", on: "Some plain words", body: "On the page.", v: "html" });
  assert.deepEqual([onHtml.status, onHtml.json.version, onHtml.json.tag], [201, "html", "p"]);
  // The name it is typed under picks a version too, as it does for a read.
  const viaHtmlName = await say({ path: "Library/Talk/both.html", on: "Both", body: "The heading of the page." });
  assert.deepEqual([viaHtmlName.status, viaHtmlName.json.version, viaHtmlName.json.tag, viaHtmlName.json.path], [201, "html", "h1", "Library/Talk/both"]);
  const viaMdName = await say({ path: "Library/Talk/both.md", on: "Both", body: "The heading of the text." });
  assert.deepEqual([viaMdName.status, viaMdName.json.version, viaMdName.json.line], [201, "md", 1]);
  assert.equal((await say({ path: "Library/Talk/both.md", on: "Both", body: "?", v: "html" })).status, 400, "a flag that contradicts the name");
  assert.equal((await say({ path: "Library/Talk/both.html", thread: onMd.json.thread, body: "A reply goes by its thread, whatever the name." })).json.version, "md");
  const all = await threads("Library/Talk/both.html");
  assert.deepEqual(all.filter((t) => t.version === "md").map((t) => [t.on, t.line, t.comments.map((c) => c.body)]), [
    ["Both", 1, ["The heading of the text."]],
    ["Some plain words", 3, ["In the text.", "A reply goes by its thread, whatever the name."]],
  ], "the markdown's threads, in the order the text has them");
  assert.deepEqual(
    all.filter((t) => t.version === "html").map((t) => [t.tag, t.on, t.comments[0].body]).sort(),
    [["h1", "Both", "The heading of the page."], ["p", "Some plain words on the page.", "On the page."]],
    "then the page's — every thread on the document, whichever name it was asked by",
  );
  assert.deepEqual(recordsOf(textAt("Talk/both.meta.jsonl")).map((r) => r.t).sort(), ["hthread", "hthread", "mthread", "mthread"]);
  assert.ok(settled("Talk/both"));
  assert.equal((await api(docUrl("Library/Talk/both", "", "&info=1"))).json.comments, 4);
  // The html version removed: its threads go with it, and the markdown's stay.
  assert.equal((await api(docUrl("Library/Talk/both", "html"), { method: "DELETE" })).json.threadsRemoved, 2);
  assert.deepEqual((await threads("Library/Talk/both")).map((t) => t.version), ["md", "md"]);
});

await test("comments: an html thread by an element's id, and one on words — a write may reword or move what a thread is on, and may not take it away", async () => {
  const PAGE = [
    "<!doctype html>",
    "<html><body>",
    '<section id="launch"><h2>Launch</h2>',
    "<p>The boat ships in June if the paint dries.</p>",
    '<figure id="revenue-chart"><svg width="40" height="20"></svg></figure>',
    '<figure id="twice"></figure><figure id="twice"></figure>',
    "</section>",
    "</body></html>",
    "",
  ].join("\n");
  // A thread on words is the app's to start: here as a Mac left it.
  const WORDS = { path: "", tag: "p", text: "The boat ships in June if the paint dries.", ids: ["launch"], quote: "ships in June", prefix: "The boat ", suffix: " if the paint dries." };
  await freshWorkspace({
    "Talk/page.html": PAGE,
    "Talk/page.meta.jsonl": sidecar({ t: "hthread", id: "words1", anchor: WORDS, comments: [{ author: "Ada", at: 1757000000000, body: "Still June?" }] }),
  });
  const bot = await addAgent("Page reviewer", ["comment", "edit"]);
  const api = as(bot);
  const say = (body) => api("/api/agent/comments", { method: "POST", body });
  const threads = async () => (await api(commentsUrl("Library/Talk/page"))).json.threads;
  const anchorOf = (id) => recordsOf(textAt("Talk/page.meta.jsonl")).find((r) => r.id === id).anchor;
  const put = (body) => api(docUrl("Library/Talk/page", "html", "&force=1"), { method: "PUT", body });

  // An element with no words is named by its id, and the thread keeps the ids around it.
  const chart = await say({ path: "Library/Talk/page", on: "#revenue-chart", body: "Which year?" });
  assert.deepEqual([chart.status, chart.json.tag, chart.json.on], [201, "figure", ""]);
  assert.deepEqual(anchorOf(chart.json.thread), { path: "", tag: "figure", text: "", ids: ["revenue-chart", "launch"] });
  const none = await say({ path: "Library/Talk/page", on: "#no-such", body: "?" });
  assert.deepEqual([none.status, none.json.code], [404, "anchor"]);
  assert.ok(none.json.error.includes('has the id "no-such"'), none.json.error);
  const two = await say({ path: "Library/Talk/page", on: "#twice", body: "?" });
  assert.deepEqual([two.status, two.json.code, two.json.candidates.length], [409, "anchor", 2]);
  // One started by its opening words keeps them too.
  const heading = await say({ path: "Library/Talk/page", on: "Launch", body: "Good." });
  assert.deepEqual(anchorOf(heading.json.thread), { path: "", tag: "h2", text: "Launch", ids: ["launch"] });
  assert.deepEqual(anchorOf("words1"), WORDS, "a thread on words comes through the worker's writes whole");
  assert.deepEqual((await threads()).map((t) => [t.id, t.on, t.tag, t.orphaned ?? false]).sort(), [
    [chart.json.thread, "", "figure", false],
    [heading.json.thread, "Launch", "h2", false],
    ["words1", "ships in June", "p", false],
  ].sort());

  // The page written again. The paragraph around the words changes, the words
  // are reworded a little, everything moves into another section: all fine.
  const moved = PAGE.replace('<section id="launch">', '<section id="plan">')
    .replace("<p>The boat ships in June if the paint dries.</p>", "<p>Weather allowing, the boat ships in Juni.</p>")
    .replace('<figure id="revenue-chart"><svg width="40" height="20"></svg></figure>', '<div><figure id="revenue-chart"><svg width="80" height="20"></svg></figure></div>');
  assert.equal((await put(moved)).status, 200);
  assert.deepEqual((await threads()).map((t) => t.orphaned ?? false), [false, false, false]);

  // Taking the words away is refused, and the refusal says which words.
  const seq = storedManifest().seq;
  const noWords = await put(moved.replace("<p>Weather allowing, the boat ships in Juni.</p>", "<p>Weather allowing, we wait.</p>"));
  assert.deepEqual([noWords.status, noWords.json.code, noWords.json.threads], [400, "comments", ["words1"]]);
  assert.ok(noWords.json.error.includes('the words comment #words1 is on ("ships in June") — keep those words'), noWords.json.error);
  // And so is taking away an element named by its id, which says the id.
  const noChart = await put(moved.replace('<div><figure id="revenue-chart"><svg width="80" height="20"></svg></figure></div>', ""));
  assert.deepEqual([noChart.status, noChart.json.threads], [400, [chart.json.thread]]);
  assert.ok(noChart.json.error.includes(`the <figure id="revenue-chart"> comment #${chart.json.thread} is on — keep that element and its id`), noChart.json.error);
  // Both at once: each is named.
  const neither = await put(moved.replace("<p>Weather allowing, the boat ships in Juni.</p>", "").replace("<h2>Launch</h2>", "<h2>Leaving</h2>"));
  assert.deepEqual([neither.status, neither.json.threads.slice().sort()], [400, [heading.json.thread, "words1"].sort()]);
  assert.ok(neither.json.error.includes("keep them"), neither.json.error);
  assert.equal(storedManifest().seq, seq, "a refused write writes nothing");

  // A page that builds itself: what its file never had is not this write's to keep.
  await freshWorkspace({
    "Talk/built.html": '<!doctype html><html><body><div id="app"></div><script>render()</script></body></html>\n',
    "Talk/built.meta.jsonl": sidecar({ t: "hthread", id: "built1", anchor: { path: "", tag: "p", text: "Built by the page.", ids: ["app"], quote: "the page", prefix: "Built by ", suffix: "." }, comments: [{ author: "Ada", at: 1757000000000, body: "Says who?" }] }),
  });
  const bot2 = await addAgent("Page writer", ["comment", "edit"]);
  const built = await as(bot2)(docUrl("Library/Talk/built", "html", "&force=1"), { method: "PUT", body: '<!doctype html><html><body><div id="app"></div><script>render(2)</script></body></html>\n' });
  assert.equal(built.status, 200);
  assert.deepEqual((await as(bot2)(commentsUrl("Library/Talk/built"))).json.threads.map((t) => [t.id, t.on, t.orphaned ?? false]), [["built1", "the page", false]], "and nobody can say it is gone");
});

/* ---------- The document API: search ---------- */

const searchUrl = (q, more = "") => `/api/agent/search?q=${encodeURIComponent(q)}${more}`;
/** The number a section's search mirror is whole at; null while it walks, or before anyone searched. */
const mirrorAt = (space = "") => {
  const at = db.rows("SELECT seq, walk FROM search_at WHERE space_id = ?", space)[0];
  return at && at.walk === null ? at.seq : null;
};
/** Run something, counting the blobs the worker reads from the bucket meanwhile. */
const countingBlobReads = async (run) => {
  const realGet = fake.get.bind(fake);
  let reads = 0;
  fake.get = (key, opts) => {
    if (key.startsWith("blobs/")) reads += 1;
    return realGet(key, opts);
  };
  try {
    return { res: await run(), reads };
  } finally {
    delete fake.get;
  }
};

await test("search: nothing is mirrored until somebody searches; the first search reads the workspace in rounds one request can afford, answering 202 until it is whole", async () => {
  const files = {};
  for (let i = 1; i <= 50; i += 1) {
    const n = String(i).padStart(2, "0");
    files[`Lib/doc-${n}.md`] = `# Document ${n}\n\nEvery one has the word Shared.\nOnly this one says needle-${n}.\n`;
  }
  files["Lib/many.md"] = ["# Many", "", ...Array.from({ length: 7 }, (_, i) => `Ripple number ${i + 1}.`), ""].join("\n");
  files["Other/away.md"] = "# Away\n\nAlso shared, elsewhere.\n";
  await freshWorkspace(files);
  // A domain nobody has searched yet — what a new database, or a wipe, leaves.
  db.run("DELETE FROM search_text");
  db.run("DELETE FROM search_at");
  const bot = await addAgent("Searcher", ["edit"]);
  const api = as(bot);
  const found = async (q, more = "") => (await api(searchUrl(q, more))).json;

  // A write before anyone has searched starts no mirror: until somebody asks, it costs nothing.
  assert.equal((await api(docUrl("Library/Lib/extra"), { method: "PUT", body: "# Extra\n\nA zebra crossing.\n" })).status, 201);
  assert.equal(db.value("SELECT COUNT(*) FROM search_at"), 0);
  assert.equal(db.value("SELECT COUNT(*) FROM search_text"), 0);
  const total = Object.keys(files).length + 1;
  // How many blobs one catch-up reads (search.ts, CATCH_UP_READS) — under the
  // fifty subrequests a Worker request may make, with room for the rest.
  const ROUND = 36;

  const first = await countingBlobReads(() => api(searchUrl("needle-07")));
  assert.equal(first.res.status, 202, "not an answer yet");
  assert.deepEqual(first.res.json, { indexing: true, pending: total - ROUND });
  assert.equal(first.reads, ROUND, "one round: what a request may read and still be one request");
  assert.equal(db.value("SELECT COUNT(*) FROM search_text"), ROUND);
  assert.equal(mirrorAt(), null, "not whole yet, and it says so");
  const second = await countingBlobReads(() => api(searchUrl("needle-07")));
  assert.deepEqual(
    [second.res.status, second.res.json, second.reads],
    [202, { indexing: true, pending: 0 }, total - ROUND],
    "whole now — but this request spent its reads catching up, so the lines are cut on the next",
  );
  const third = await countingBlobReads(() => api(searchUrl("needle-07")));
  assert.equal(third.res.status, 200);
  assert.deepEqual(third.res.json, {
    query: "needle-07",
    dir: "",
    results: [{ path: "Library/Lib/doc-07", version: "md", matches: [{ line: 4, text: "Only this one says needle-07." }] }],
    total: 1,
  });
  assert.equal(third.reads, 1, "the mirror said which document; one blob was read, to cut the line");
  assert.equal(db.value("SELECT COUNT(*) FROM search_text"), total, "one row a document");
  assert.equal(mirrorAt(), seqNow());
  const [fid07] = entryAt(storedManifest(), "Lib/doc-07.md");
  assert.equal(db.value("SELECT folded FROM search_text WHERE fid = ?", fid07), files["Lib/doc-07.md"].toLowerCase(), "keyed by file id, lower-cased");
  assert.equal((await found("zebra")).results[0].path, "Library/Lib/extra", "what was written before the first search was read with everything else");

  // The question the app's own search asks: which documents contain this, whatever the case — with the lines as written.
  const upper = await found("NEEDLE-07");
  assert.deepEqual([upper.query, upper.results], ["NEEDLE-07", third.res.json.results]);
  const shared = await countingBlobReads(() => api(searchUrl("shared")));
  assert.deepEqual([shared.res.json.total, shared.res.json.results.length, shared.res.json.truncated], [51, 20, true], "twenty documents unless asked");
  assert.equal(shared.reads, 20, "and only the ones shown are read");
  assert.deepEqual(shared.res.json.results.slice(0, 3).map((r) => r.path), ["Library/Lib/doc-01", "Library/Lib/doc-02", "Library/Lib/doc-03"], "in the order a listing has them");
  assert.deepEqual(shared.res.json.results[0].matches, [{ line: 3, text: "Every one has the word Shared." }]);
  assert.equal((await found("shared", "&limit=5")).results.length, 5);
  assert.equal((await found("shared", "&limit=100")).results.length, 30, "thirty at most");
  assert.equal((await found("shared", "&limit=0")).results.length, 20);
  assert.equal((await found("shared", "&limit=lots")).results.length, 20);
  const nine = await found("needle-0");
  assert.deepEqual([nine.total, nine.results.length, nine.truncated], [9, 9, undefined]);
  const ripple = await found("ripple");
  assert.deepEqual(ripple.results, [
    {
      path: "Library/Lib/many",
      version: "md",
      matches: [3, 4, 5, 6, 7].map((line) => ({ line, text: `Ripple number ${line - 2}.` })),
      moreLines: 2,
    },
  ]);

  // Under one folder.
  assert.deepEqual((await found("shared", "&dir=Library/Other")).results.map((r) => r.path), ["Library/Other/away"]);
  assert.equal((await found("shared", "&dir=Library/lib")).total, 50, "a folder in whatever case");
  const away = await found("shared", "&dir=/Library/Other/");
  assert.deepEqual([away.dir, away.total], ["Library/Other", 1]);
  assert.deepEqual(await found("shared", "&dir=Library/Nowhere"), { query: "shared", dir: "Library/Nowhere", results: [], total: 0 });
  assert.equal((await api(searchUrl("shared", "&dir=Library/.git"))).status, 400);
  assert.equal((await api("/api/agent/search")).status, 400, "say what to search for");
  assert.equal((await api(searchUrl("   "))).status, 400);
  assert.equal((await api(searchUrl("two\nlines"))).status, 400);
  assert.deepEqual(await found("nothing says this"), { query: "nothing says this", dir: "", results: [], total: 0 });
});

await test("search: an agent's change is mirrored in the request that made it; a Mac's by the next search; comments are searched, a move rewrites nothing, and what cannot be mirrored is said", async () => {
  await freshWorkspace({
    "Lib/alpha.md": "# Alpha\n\nThe first letter.\n",
    "Lib/beta.md": "# Beta\n\nOnly this one says needle.\n",
    "Lib/pair.md": "# Pair\n\nMarkdown side.\n",
    "Lib/pair.html": "<p>The quokka is only on the page.</p>\n",
    "Lib/page.html":
      "<html><head><title>Hidden title</title><style>p { color: teal }</style></head><body><h1>Sightings</h1><p>An <b>aardvark</b> sighting</p></body></html>\n",
    "Other/gamma.md": "# Gamma\n",
  });
  const bot = await addAgent("Keeper", ["comment", "edit"]);
  const api = as(bot);
  const found = async (q, more = "") => (await api(searchUrl(q, more))).json;

  // A handful of stale documents are read and answered in one request.
  const small = await countingBlobReads(() => api(searchUrl("needle")));
  assert.equal(small.res.status, 200, "no 202 for a small workspace");
  assert.deepEqual(small.res.json.results, [{ path: "Library/Lib/beta", version: "md", matches: [{ line: 3, text: "Only this one says needle." }] }]);
  assert.equal(small.reads, 5 + 1, "five documents mirrored — the html beside a markdown is not one — and one line cut");
  assert.equal(db.value("SELECT COUNT(*) FROM search_text"), 5, "rows of documents that are gone were dropped in the same round");
  assert.equal(mirrorAt(), seqNow());

  // An agent finds what it just wrote: the write itself caught the mirror up.
  assert.equal((await api(docUrl("Library/Lib/new"), { method: "PUT", body: "# New\n\nA walrus on the ice.\n" })).status, 201);
  assert.equal(mirrorAt(), seqNow(), "whole at the manifest the write left");
  const walrus = await countingBlobReads(() => api(searchUrl("walrus")));
  assert.deepEqual(walrus.res.json.results, [{ path: "Library/Lib/new", version: "md", matches: [{ line: 3, text: "A walrus on the ice." }] }]);
  assert.equal(walrus.reads, 1, "nothing left to catch up");
  assert.equal((await api(docUrl("Library/Lib/new"), { method: "PUT", body: "# New\n\nA narwhal instead.\n", headers: { "if-rev": "1" } })).status, 200);
  assert.equal((await found("walrus")).total, 0, "the old text is not found any more");
  assert.equal((await found("narwhal")).total, 1);

  // A Mac's save spends nothing on a mirror nobody may ask; the next search reads what it changed.
  const whole = mirrorAt();
  await macWrite((m, put) => {
    put("Other/mac.md", "# From a Mac\n\nAn okapi in the garden.\n");
    put("Lib/alpha.md", "# Alpha\n\nNow about a lemur.\n");
  });
  assert.equal(mirrorAt(), whole, "the manifest moved; the mirror was not touched");
  assert.notEqual(whole, seqNow());
  const okapi = await countingBlobReads(() => api(searchUrl("okapi")));
  assert.equal(okapi.res.status, 200);
  assert.deepEqual(okapi.res.json.results.map((r) => r.path), ["Library/Other/mac"], "an edit made on a Mac is found after its sync");
  assert.equal(okapi.reads, 2 + 1, "the two documents that changed, and the line");
  assert.equal(mirrorAt(), seqNow());
  assert.deepEqual([(await found("first letter")).total, (await found("lemur")).results[0].path], [0, "Library/Lib/alpha"]);
  // More at once than a search answers inline: caught up, and asked again.
  await macWrite((m, put) => {
    for (let i = 1; i <= 9; i += 1) put(`Bulk/b${i}.md`, `# B${i}\n\nA heron by the water.\n`);
  });
  assert.deepEqual((await api(searchUrl("heron"))).json, { indexing: true, pending: 0 });
  assert.equal((await found("heron")).total, 9);

  // What was said about a document is searched with it — and a marker never splits a line.
  const said = await api("/api/agent/comments", { method: "POST", body: { path: "Library/Lib/beta", on: "needle", body: "A platypus would say otherwise." } });
  assert.equal(said.status, 201);
  assert.ok(textAt("Lib/beta.md").includes("{==needle==}"));
  assert.deepEqual((await found("platypus")).results, [{ path: "Library/Lib/beta", version: "md", matches: [], inComments: true }]);
  assert.deepEqual((await found("says needle.")).results, [{ path: "Library/Lib/beta", version: "md", matches: [{ line: 3, text: "Only this one says needle." }] }]);
  assert.equal((await found("{==")).total, 0, "markers are not text");

  // A move changes no text: no document is read and no row rewritten.
  const [betaFid] = entryAt(storedManifest(), "Lib/beta.md");
  db.queries.length = 0;
  const moved = await countingBlobReads(() => api("/api/agent/move", { method: "POST", body: { from: "Library/Lib/beta", to: "Library/Archive/beta" } }));
  assert.equal(moved.res.status, 200);
  assert.equal(moved.reads, 0);
  assert.ok(!db.queries.some((sql) => /INTO search_text|DELETE FROM search_text/.test(sql)), "the mirror is keyed by file id, so a move costs it nothing");
  assert.equal(mirrorAt(), seqNow(), "only the etag it is whole at moved on");
  assert.deepEqual((await found("platypus")).results.map((r) => r.path), ["Library/Archive/beta"], "found where it now is");
  assert.deepEqual([(await found("platypus", "&dir=Library/Lib")).total, (await found("platypus", "&dir=Library/Archive")).total], [0, 1]);
  // A removal takes the row.
  assert.equal((await api(docUrl("Library/Archive/beta"), { method: "DELETE" })).status, 200);
  assert.equal((await found("platypus")).total, 0);
  assert.equal(db.value("SELECT COUNT(*) FROM search_text WHERE fid = ?", betaFid), 0);

  // An html-only document is searched by what it says — not its markup, its style or its title.
  assert.deepEqual((await found("aardvark sighting")).results, [{ path: "Library/Lib/page", version: "html", matches: [{ text: "An aardvark sighting" }] }]);
  assert.equal((await found("color: teal")).total, 0);
  assert.equal((await found("hidden title")).total, 0);
  assert.equal((await found("<b>")).total, 0);
  assert.equal((await api("/api/agent/comments", { method: "POST", body: { path: "Library/Lib/page", on: "Sightings", body: "A capybara, surely." } })).status, 201);
  assert.deepEqual((await found("capybara")).results, [{ path: "Library/Lib/page", version: "html", matches: [], inComments: true }]);
  // The html beside a markdown is that document's other version, not a text of its own…
  assert.equal((await found("quokka")).total, 0);
  // …until it is all the document has.
  assert.equal((await api(docUrl("Library/Lib/pair", "md"), { method: "DELETE" })).status, 200);
  assert.deepEqual((await found("quokka")).results, [{ path: "Library/Lib/pair", version: "html", matches: [{ text: "The quokka is only on the page." }] }]);
  assert.equal((await found("markdown side")).total, 0);

  // Too large to hold: listed as not searched, rather than silently never found.
  const huge = `# Huge\n\n${"leviathan ".repeat(110_000)}\n`;
  let hugeFid;
  await macWrite((m, put) => {
    hugeFid = put("Lib/huge.md", huge);
  });
  const big = await countingBlobReads(() => api(searchUrl("leviathan")));
  assert.deepEqual([big.res.status, big.res.json.total, big.res.json.results, big.res.json.notSearched], [200, 0, [], ["Library/Lib/huge"]]);
  assert.equal(big.reads, 0, "and not read to find that out");
  assert.equal(db.value("SELECT folded IS NULL FROM search_text WHERE fid = ?", hugeFid), 1);
  assert.deepEqual((await found("narwhal")).notSearched, ["Library/Lib/huge"], "whatever was asked");
  assert.equal((await found("okapi", "&dir=Library/Other")).notSearched, undefined, "but only where the search looked");

  // A manifest ahead of one of its blobs — a sync still in flight: asked again, never answered short.
  const late = "# Late\n\nA dugong, eventually.\n";
  await macWrite((m) => {
    m.files["f-late00000001"] = { path: "Lib/late.md", rev: 1, hash: blobHash(late), size: late.length, mtime: Date.now(), by: ALICE.id };
  });
  assert.deepEqual((await api(searchUrl("dugong"))).json, { indexing: true, pending: 1 });
  const early = await api(docUrl("Library/Lib/late"));
  assert.equal(early.status, 503, "and a read of it says to try again, rather than answering empty");
  assert.ok(/has not finished syncing/.test(early.json.error));
  assert.equal((await call(`/api/blobs/f-late00000001/${blobHash(late)}`, { method: "PUT", token: OWNER, body: late })).status, 200);
  assert.deepEqual((await found("dugong")).results.map((r) => r.path), ["Library/Lib/late"]);

  // The mirror is derived, and the database's: when it cannot answer, search
  // says so — and a change is never failed for the mirror's sake.
  const flaky = {
    prepare(sql) {
      if (/search_/.test(sql)) throw new Error("D1_ERROR: no such table: search_at");
      return db.prepare(sql);
    },
    batch: (statements) => db.batch(statements),
    exec: (sql) => db.exec(sql),
  };
  const bindings = { OWNER_TOKEN: KEY, DATA: fake, DB: flaky };
  const down = await api(searchUrl("narwhal"), { bindings });
  assert.equal(down.status, 503);
  assert.ok(/database/.test(down.json.error));
  const during = await api(docUrl("Library/Lib/during"), { method: "PUT", body: "# During\n\nA manatee, written while search was down.\n", bindings });
  assert.equal(during.status, 201, "the write landed");
  assert.equal(textAt("Lib/during.md"), "# During\n\nA manatee, written while search was down.\n");
  assert.deepEqual((await found("manatee")).results.map((r) => r.path), ["Library/Lib/during"], "and the next search that can, catches up");
});

await test("search: a document is found by its name as well as its text — its own name, not its folders' or its extension — named ones first, and a name alone costs no read", async () => {
  await freshWorkspace({
    "Lib/otter.md": "# River\n\nNotes from the bank.\n",
    "Lib/sea-otter-facts.md": "# Facts\n\nThe otter holds hands.\n",
    "Lib/aaa.md": "# First\n\nAn otter swam by.\n",
    "Lib/Otter Poster.html": "<p>Come and see.</p>\n",
    "Lib/twin.md": "# Left\n\nMarkdown side.\n",
    "Lib/twin.html": "<p>Page side.</p>\n",
    "Otter/zoo.md": "# Animals\n\nNothing here.\n",
  });
  const bot = await addAgent("Namer", ["edit"]);
  const api = as(bot);
  const found = async (q, more = "") => (await api(searchUrl(q, more))).json;
  assert.equal((await api(searchUrl("warm the mirror"))).status, 200);

  const otter = await countingBlobReads(() => api(searchUrl("otter")));
  assert.deepEqual(otter.res.json.results, [
    { path: "Library/Lib/Otter Poster", version: "html", matches: [], inName: true },
    { path: "Library/Lib/otter", version: "md", matches: [], inName: true },
    { path: "Library/Lib/sea-otter-facts", version: "md", matches: [{ line: 3, text: "The otter holds hands." }], inName: true },
    { path: "Library/Lib/aaa", version: "md", matches: [{ line: 3, text: "An otter swam by." }] },
  ]);
  assert.equal(otter.res.json.total, 4, "a folder's name is not its documents'");
  assert.equal(otter.reads, 2, "only the documents whose lines are shown are read");
  assert.deepEqual((await found("OTTER")).results, otter.res.json.results, "whatever the case");
  const first = await found("otter", "&limit=1");
  assert.deepEqual([first.results.map((r) => r.path), first.total, first.truncated], [["Library/Lib/Otter Poster"], 4, true], "a name before a line, whatever the path order");
  assert.equal((await found("otter", "&dir=Library/Otter")).total, 0);
  assert.deepEqual((await found("zoo", "&dir=Library/Otter")).results, [{ path: "Library/Otter/zoo", version: "md", matches: [], inName: true }]);
  assert.deepEqual([(await found(".md")).total, (await found(".html")).total], [0, 0], "the extension is not part of the name");
  assert.deepEqual((await found("twin")).results, [{ path: "Library/Lib/twin", version: "md", matches: [], inName: true }], "the html beside a markdown is the same document");

  // A rename is found at once, under the new name: the name is the manifest's, never the mirror's.
  assert.equal((await api("/api/agent/move", { method: "POST", body: { from: "Library/Lib/otter", to: "Library/Lib/beaver" } })).status, 200);
  const beaver = await countingBlobReads(() => api(searchUrl("beaver")));
  assert.deepEqual([beaver.res.json.results, beaver.reads], [[{ path: "Library/Lib/beaver", version: "md", matches: [], inName: true }], 0]);
  assert.ok(!(await found("otter")).results.some((r) => r.path === "Library/Lib/beaver"));

  // Too large to mirror, but its name is still its name.
  await macWrite((m, put) => {
    put("Lib/leviathan-log.md", `# Log\n\n${"whale ".repeat(200_000)}\n`);
  });
  const big = await countingBlobReads(() => api(searchUrl("leviathan")));
  assert.deepEqual([big.res.json.results, big.res.json.notSearched], [[{ path: "Library/Lib/leviathan-log", version: "md", matches: [], inName: true }], undefined]);
  assert.equal(big.reads, 0);
  assert.deepEqual((await found("whale")).notSearched, ["Library/Lib/leviathan-log"], "what it says still is not searched");
});

/* ---------- Who an `a-` id is ---------- */

/* ---------- The document API: tags ---------- */

const TAGS = [
  { name: "status", values: ["Todo", "Doing", "Done"], desc: "Where a task stands." },
  { name: "priority", values: ["p1", "p2"] },
];
/** A Mac's write of the tag list. */
const macTags = (tags) =>
  macWrite((m) => {
    m.tags = tags;
  });
const treeUrl = (dir, more = "") => `/api/agent/tree?dir=${encodeURIComponent(dir)}${more}`;
const where = (...filters) => filters.map((f) => `&where=${encodeURIComponent(f)}`).join("");
const pathsIn = (listing) => listing.documents.map((d) => d.path);
/** A Mac's removal of a file: gone from the files, with its tombstone. */
const macRemove = (m, p) => {
  const [fid, f] = entryAt(m, p);
  delete m.files[fid];
  m.tombstones[fid] = { path: f.path, rev: f.rev + 1, ts: Date.now(), by: ALICE.id };
  return fid;
};

await test("tags: the index holds each note's pairs, filled and cleared with the search mirror; a listing carries each note's listed tags, and where narrows a listing or a search", async () => {
  await freshWorkspace({
    "Work/a.md": "---\nstatus: Doing\npriority: p1\nowner: Sam\n---\n# A\n\nAlpha text.\n",
    "Work/b.md": "---\nStatus: doing\n---\nBeta text.\n",
    "Work/c.md": "---\nstatus: Blocked\n---\nGamma.\n",
    "Work/d.md": "---\nstatus:\n  - Todo\nstatus: Done\n---\nDelta.\n",
    "Work/e.md": "No block here, and it says alpha.\n",
    "Work/page.html": "<p>An html page.</p>\n",
  });
  await macTags(TAGS);
  const bot = await addAgent("Tagger", ["read"]);
  const api = as(bot);

  assert.deepEqual((await api("/api/agent/tags")).json, { tags: TAGS }, "the manifest's list, with what each tag's values mean");

  // Narrowed: the index catches up first, as a search's does.
  const doing = await api(treeUrl("Library/Work", where("status:Doing")));
  assert.equal(doing.status, 200, doing.text);
  assert.deepEqual(doing.json.where, [{ name: "status", value: "Doing" }], "said back, as the list spells it");
  assert.deepEqual(doing.json.folders, []);
  assert.deepEqual(pathsIn(doing.json), ["Library/Work/a", "Library/Work/b"], "whatever the case of the name or the value");
  assert.deepEqual(doing.json.documents[0].tags, [
    { name: "status", value: "Doing", known: true },
    { name: "priority", value: "p1", known: true },
  ]);
  assert.deepEqual(doing.json.documents[1].tags, [{ name: "status", value: "Doing", known: true }], "the list's spelling");
  const [aFid] = entryAt(storedManifest(), "Work/a.md");
  assert.deepEqual(
    db.rows("SELECT name, value, folded FROM tags WHERE fid = ? ORDER BY name", aFid),
    [
      { name: "owner", value: "Sam", folded: "sam" },
      { name: "priority", value: "p1", folded: "p1" },
      { name: "status", value: "Doing", folded: "doing" },
    ],
    "every pair of the note, not only the listed tags'",
  );

  // Every listing carries them, from the index as it is.
  const all = (await api(treeUrl("Library/Work"))).json;
  assert.equal(all.tagsBehind, undefined, "the index is whole");
  assert.deepEqual(
    all.documents.map((d) => [d.path, d.tags ?? []]),
    [
      ["Library/Work/a", doing.json.documents[0].tags],
      ["Library/Work/b", [{ name: "status", value: "Doing", known: true }]],
      ["Library/Work/c", [{ name: "status", value: "Blocked", known: false }]],
      ["Library/Work/d", []],
      ["Library/Work/e", []],
      ["Library/Work/page", []],
    ],
    "a value the list doesn't have is still the note's; a tag's first line that isn't one value gives none",
  );
  assert.deepEqual(pathsIn((await api(treeUrl("Library/Work", where("status")))).json), ["Library/Work/a", "Library/Work/b", "Library/Work/c"], "a name alone: any value");
  assert.deepEqual(pathsIn((await api(treeUrl("Library/Work", where("STATUS:blocked")))).json), ["Library/Work/c"], "a value not in the list can be asked for");
  assert.deepEqual(pathsIn((await api(treeUrl("Library/Work", where("priority:p1", "status:doing")))).json), ["Library/Work/a"], "every filter at once");
  assert.deepEqual(pathsIn((await api(treeUrl("Library", "&deep=1" + where("status:Doing")))).json), ["Library/Work/a", "Library/Work/b"]);
  assert.deepEqual(pathsIn((await api(treeUrl("", "&deep=1" + where("status:Doing")))).json), ["Library/Work/a", "Library/Work/b"], "the workspace itself");
  const unknown = await api(treeUrl("Library/Work", where("owner:Sam")));
  assert.deepEqual([unknown.status, unknown.json.code], [400, "no_tag"], "a pair that isn't a listed tag is not one to narrow by");
  assert.match(unknown.json.error, /there is no tag called "owner" — the tags are status or priority/);
  assert.equal((await api(treeUrl("Library/Work", where("status:")))).status, 400);
  assert.equal((await api(treeUrl("Library/Work", where(...Array.from({ length: 9 }, () => "status"))))).status, 400, "eight at most");

  // Search: the same filters, beside the text or alone.
  const alpha = (await api(searchUrl("alpha", where("status:Doing")))).json;
  assert.deepEqual([alpha.where, alpha.results.map((r) => r.path)], [[{ name: "status", value: "Doing" }], ["Library/Work/a"]], "the text and the tag");
  const only = await countingBlobReads(() => api(`/api/agent/search?q=${where("status:doing")}`));
  assert.deepEqual(only.res.json.results, [
    { path: "Library/Work/a", version: "md", matches: [] },
    { path: "Library/Work/b", version: "md", matches: [] },
  ]);
  assert.equal(only.reads, 0, "a tag alone reads no note: the list is the manifest's");
  assert.deepEqual((await api(`/api/agent/search?q=${where("status:Done")}`)).json.results, []);
  assert.equal((await api(`/api/agent/search?q=`)).status, 400, "text, or a tag");

  // `info` reads the note's tags from its text.
  assert.deepEqual((await api(docUrl("Library/Work/c", "", "&info=1"))).json.tags, [{ name: "status", value: "Blocked", known: false }]);
  assert.equal((await api(docUrl("Library/Work/e", "", "&info=1"))).json.tags, undefined);

  // A Mac's change: a listing says the index is behind, and a narrowed one waits for it.
  await macWrite((m, put) => {
    put("Work/a.md", "---\nstatus: Done\n---\n# A\n\nAlpha text.\n");
  });
  const stale = (await api(treeUrl("Library/Work"))).json;
  assert.deepEqual([stale.tagsBehind, stale.documents[0].tags[0].value], [true, "Doing"], "what the index holds, said to be behind");
  assert.deepEqual(pathsIn((await api(treeUrl("Library/Work", where("status:Done")))).json), ["Library/Work/a"]);
  assert.deepEqual(db.rows("SELECT name FROM tags WHERE fid = ?", aFid), [{ name: "status" }], "what it held before went");

  // A note gone holds nothing; the tags of a note too large to mirror are not known.
  let bFid;
  await macWrite((m, put) => {
    bFid = macRemove(m, "Work/b.md");
    put("Work/huge.md", `---\nstatus: Doing\n---\n${"word ".repeat(220_000)}\n`);
  });
  const now = (await api(`/api/agent/search?q=${where("status:Doing")}`)).json;
  assert.deepEqual([now.results, now.notSearched], [[], ["Library/Work/huge"]], "said, rather than silently never found");
  assert.equal(db.value("SELECT COUNT(*) FROM tags WHERE fid = ?", bFid), 0);

  // No list: no tags, and nothing to narrow by.
  await macTags([]);
  assert.deepEqual((await api("/api/agent/tags")).json, { tags: [] });
  assert.equal((await api(treeUrl("Library/Work"))).json.documents[0].tags, undefined);
  const none = await api(treeUrl("Library/Work", where("status:Doing")));
  assert.equal(none.status, 400);
  assert.match(none.json.error, /this workspace has no tags yet — people make them in Doklin's Settings, and doklin tags add makes one/);
});

await test("links and tags: a note read again writes only the rows of the two indexes that changed — a row that stays is left as it was, so D1 counts no write for it", async () => {
  const head = (status) => `---\nstatus: ${status}\nowner: Sam\n---\n# A\n\n`;
  await freshWorkspace({
    "Work/a.md": `${head("Doing")}See [B](b.md) and [C](c.md).\n`,
    "Work/b.md": "# B\n",
    "Work/c.md": "# C\n",
    "Work/d.md": "# D\n",
  });
  const api = as(await addAgent("Reader", ["read"]));
  const found = async (q) => (await api(searchUrl(q))).json.results.map((r) => r.path);
  const m = storedManifest();
  const [[aFid], [bFid], [cFid], [dFid]] = ["a", "b", "c", "d"].map((n) => entryAt(m, `Work/${n}.md`));
  const links = () => db.rows("SELECT target FROM links WHERE fid = ? ORDER BY target", aFid).map((r) => r.target);
  const tags = () => db.rows("SELECT name, value FROM tags WHERE fid = ? ORDER BY name", aFid).map((r) => [r.name, r.value]);
  // Every row the two indexes have written, as D1 counts them.
  db.db.exec(`CREATE TEMP TABLE written (what TEXT NOT NULL);
    CREATE TEMP TRIGGER links_in AFTER INSERT ON main.links BEGIN INSERT INTO written VALUES ('+link ' || NEW.target); END;
    CREATE TEMP TRIGGER links_out AFTER DELETE ON main.links BEGIN INSERT INTO written VALUES ('-link ' || OLD.target); END;
    CREATE TEMP TRIGGER tags_in AFTER INSERT ON main.tags BEGIN INSERT INTO written VALUES ('+tag ' || NEW.name || ' ' || NEW.value); END;
    CREATE TEMP TRIGGER tags_out AFTER DELETE ON main.tags BEGIN INSERT INTO written VALUES ('-tag ' || OLD.name || ' ' || OLD.value); END;`);
  const writes = () => db.db.prepare("DELETE FROM written RETURNING what").all().map((r) => r.what).sort();
  try {
    assert.deepEqual(await found("see"), ["Library/Work/a"]);
    assert.deepEqual([links(), tags()], [[bFid, cFid].sort(), [["owner", "Sam"], ["status", "Doing"]]]);
    writes();

    // New words, the same links and pairs.
    await macWrite((_, put) => put("Work/a.md", `${head("Doing")}See [B](b.md) and [C](c.md), once more.\n`));
    assert.deepEqual(await found("once more"), ["Library/Work/a"], "its words were read again");
    assert.deepEqual(writes(), [], "and not one row of its links or pairs written again");
    assert.deepEqual([links(), tags()], [[bFid, cFid].sort(), [["owner", "Sam"], ["status", "Doing"]]]);

    // A link and a value changed: those rows, and only those.
    await macWrite((_, put) => put("Work/a.md", `${head("Done")}See [B](b.md) and [D](d.md).\n`));
    assert.deepEqual(await found("see"), ["Library/Work/a"]);
    assert.deepEqual(writes(), [`+link ${dFid}`, "+tag status Done", `-link ${cFid}`, "-tag status Doing"].sort());
    assert.deepEqual([links(), tags()], [[bFid, dFid].sort(), [["owner", "Sam"], ["status", "Done"]]]);

    // No links and no pairs left: none held.
    await macWrite((_, put) => put("Work/a.md", "# A\n\nSee nothing.\n"));
    assert.deepEqual(await found("nothing"), ["Library/Work/a"]);
    assert.deepEqual([links(), tags()], [[], []]);
  } finally {
    db.db.exec("DROP TABLE temp.written; DROP TRIGGER temp.links_in; DROP TRIGGER temp.links_out; DROP TRIGGER temp.tags_in; DROP TRIGGER temp.tags_out;");
  }
});

await test("tags: an agent's write keeps to the list where it changes a tag's line; tag sets and clears one through the app's own writer; a note called Tags is a note", async () => {
  const c = "---\nstatus: Blocked\nowner: Sam\n---\nGamma.\n";
  await freshWorkspace({ "Work/c.md": c, "Work/e.md": "No block.\r\n", "Work/page.html": "<p>Page.</p>\n" });
  await macTags(TAGS);
  const bot = await addAgent("Setter", ["edit"]);
  const api = as(bot);
  const write = (p, text, rev) => api(docUrl(p), { method: "PUT", body: text, headers: rev ? { "if-rev": String(rev) } : {} });
  const tag = (body) => api("/api/agent/tag", { method: "POST", body });

  const wrong = await write("Library/Work/new", "---\nstatus: Doinf\n---\nNew.\n");
  assert.deepEqual([wrong.status, wrong.json.code, wrong.json.tag, wrong.json.values], [400, "tag_value", "status", ["Todo", "Doing", "Done"]]);
  assert.equal(
    wrong.json.error,
    'status takes Todo, Doing or Done, not "Doinf" — use one of those, or add it first with doklin tags add status Doinf (ask the person you work for if you aren\'t sure)',
  );
  assert.equal(entryAt(storedManifest(), "Work/new.md"), undefined, "nothing written");
  assert.equal((await api(docUrl("Library/Work/new", "", "&dry=1"), { method: "PUT", body: "---\nstatus: Doinf\n---\n" })).status, 400, "a dry run says the same");
  const many = await write("Library/Work/new", "---\nstatus: [Todo, Done]\n---\nNew.\n");
  assert.deepEqual([many.status, many.json.error], [400, 'status takes one value — write its line as "status: Todo", with Todo, Doing or Done']);
  assert.equal((await write("Library/Work/new", "---\nSTATUS: doing\nmood: anything\n---\nNew.\n")).status, 201, "a listed value in any case; a pair that isn't a tag is the note's own");

  // A line the write leaves as it was is never checked: a body edit passes over a value the list doesn't have.
  assert.equal((await write("Library/Work/c", c.replace("Gamma.", "Gamma, edited."), 1)).status, 200);
  const changed = await write("Library/Work/c", c.replace("Blocked", "Blocked again"), 2);
  assert.deepEqual([changed.status, changed.json.code], [400, "tag_value"], "but one it changes is");
  assert.equal((await write("Library/Work/c", c.replace("status: Blocked\n", ""), 2)).status, 200, "and removing one always passes");

  // tag: the app's writer, over what is stored now.
  const set = await tag({ path: "Library/Work/e", set: { STATUS: "done" } });
  assert.equal(set.status, 200, set.text);
  assert.deepEqual(set.json, { path: "Library/Work/e", version: "md", rev: 2, tags: [{ name: "status", value: "Done", known: true }] });
  assert.equal(textAt("Work/e.md"), "---\r\nstatus: Done\r\n---\r\nNo block.\r\n", "a block of the note's own line endings, spelled as the list spells it");
  assert.deepEqual(pathsIn((await api(treeUrl("Library/Work", where("status:Done")))).json), ["Library/Work/e"], "found at once");
  assert.equal((await tag({ path: "Library/Work/e", set: { status: null } })).status, 200);
  assert.equal(textAt("Work/e.md"), "No block.\r\n", "a set and a clear give back the bytes");
  assert.equal((await tag({ path: "Library/Work/e", set: { priority: "p1", status: "Doing" } })).status, 200);
  assert.equal(textAt("Work/e.md"), "---\r\nstatus: Doing\r\npriority: p1\r\n---\r\nNo block.\r\n", "new lines in the list's order, whatever the request's");
  assert.equal((await tag({ path: "Library/Work/e", set: { status: null, priority: null } })).status, 200);
  const two = await tag({ path: "Library/Work/new", set: { priority: "P2", status: "todo" } });
  assert.deepEqual(two.json.tags, [
    { name: "status", value: "Todo", known: true },
    { name: "priority", value: "p2", known: true },
  ]);
  assert.equal(textAt("Work/new.md"), "---\nstatus: Todo\nmood: anything\npriority: p2\n---\nNew.\n", "a line in its place, a new one at the end of the block");
  const again = await tag({ path: "Library/Work/new", set: { status: "Todo" } });
  assert.deepEqual([again.json.unchanged, again.json.rev], [true, 2], "the same value writes nothing");
  const dry = await tag({ path: "Library/Work/new", set: { status: "Done" }, dryRun: true });
  assert.deepEqual([dry.json.written, dry.json.tags[0].value], [false, "Done"]);
  assert.match(textAt("Work/new.md"), /status: Todo/);

  const refused = async (body, status, pattern) => {
    const res = await tag(body);
    assert.equal(res.status, status, res.text);
    assert.match(res.json.error, pattern);
  };
  await refused({ path: "Library/Work/new", set: { stage: "Done" } }, 400, /there is no tag called "stage"/);
  await refused({ path: "Library/Work/new", set: { status: "Shipped" } }, 400, /status takes Todo, Doing or Done, not "Shipped"/);
  await refused({ path: "Library/Work/new", set: {} }, 400, /set is/);
  await refused({ path: "Library/Work/new", set: { status: 3 } }, 400, /set is/);
  await refused({ path: "Library/Work/page", set: { status: "Done" } }, 400, /only an html version/);
  await refused({ path: "Library/Work/nothing", set: { status: "Done" } }, 404, /there is no document/);
  const reader = await addAgent("Reader", ["read"]);
  assert.equal((await as(reader)("/api/agent/tag", { method: "POST", body: { path: "Library/Work/new", set: { status: "Done" } } })).status, 403);

  const spaced = await write("Library/Work/new", "---\nstatus: In review\n---\nNew.\n", 2);
  assert.match(spaced.json.error, /add it first with doklin tags add status "In review"/, "a value a shell would split is quoted");

  // A note called Tags is a note like any other: its lines are its own, and it takes tags.
  assert.equal((await write("Library/Tags", "---\nanything: at all\nother: [Todo, Doing]\n---\n")).status, 201);
  assert.equal((await tag({ path: "Library/Tags", set: { status: "Done" } })).status, 200);
  assert.deepEqual(storedManifest().tags, TAGS, "and the list is the manifest's, whatever it says");
});

await test("tags: the list is Library's — a change holds it to the app's rules, a space's has none, and every write keeps it", async () => {
  await freshWorkspace({ "Work/a.md": "---\nstatus: Doing\n---\nA.\n" });
  await macTags(TAGS);
  /** A device's change of the tags alone, in `space`; `undefined` is none. */
  const put = async (tags, space = "") => {
    const have = await listNow(OWNER, space);
    return call(`${sectionAt(space)}/files`, { method: "POST", token: OWNER, body: { seen: have.seq, files: [], tags: tags ?? null } });
  };
  const refused = async (tags, pattern) => {
    const res = await put(tags);
    assert.equal(res.status, 400, `${JSON.stringify(tags)}: ${res.text}`);
    assert.match(res.json.error, pattern);
  };
  await refused({ status: ["Todo"] }, /tags must be a list/);
  await refused([{ name: "status" }], /invalid values for tag status/);
  await refused([{ name: "status", values: ["Todo", 3] }], /invalid values for tag status/);
  await refused([{ name: "status", values: ["Todo"], desc: 3 }], /invalid desc for tag status/);
  await refused([{ values: ["Todo"] }], /invalid tag/);
  await refused([TAGS[0], { name: "Status", values: ["x"] }], /^invalid tags: Status: There's already a tag called status\.$/);
  await refused([{ name: "a:b", values: ["x"] }], /^invalid tags: a:b: A tag's name holds letters/);
  await refused([{ name: "status", values: [] }], /A tag needs at least one value/);
  await refused([{ name: "status", values: ["Done", "done"] }], /Done is there twice/);
  await refused([{ name: "status", values: ["x"], desc: "x".repeat(1001) }], /can be 1000 characters at most/);
  await refused(Array.from({ length: 51 }, (_, i) => ({ name: `t${i}`, values: ["a"] })), /^invalid tags: A workspace can have 50 tags at most\.$/);
  assert.equal((await put(Array.from({ length: 50 }, (_, i) => ({ name: `t${i}`, values: ["a"] })))).status, 200, "fifty is the most");
  assert.equal((await put(TAGS)).status, 200);
  assert.deepEqual(storedList().tags, TAGS);
  assert.equal((await put(undefined)).status, 200, "no list is none");
  assert.equal(storedList().tags, undefined);
  await macTags(TAGS);

  // A space's list holds none.
  const own = (await call("/api/spaces/private", { method: "PUT", token: OWNER })).json.space;
  const inSpace = await put(TAGS, own.id);
  assert.deepEqual([inSpace.status, inSpace.json.error], [400, "The tags are the workspace's, kept with Library."]);
  assert.equal((await put([], own.id)).status, 200, "an empty list says nothing");

  // The worker's own writes keep it.
  const bot = await addAgent("Keeper", ["edit"]);
  assert.equal((await as(bot)(docUrl("Library/Work/b"), { method: "PUT", body: "# B\n" })).status, 201);
  assert.deepEqual(storedList().tags, TAGS);
});

await test("tags: an agent adds a tag, or values at the end of one, with tags add — what the list has already, in any case, is left as it is; it never renames or removes", async () => {
  await freshWorkspace({ "Work/a.md": "A.\n" });
  await macTags(TAGS);
  const bot = await addAgent("Adder", ["edit"]);
  const add = (body) => as(bot)("/api/agent/tags", { method: "POST", body });

  const more = await add({ name: "STATUS", values: ["Blocked", "todo", " Shipped "] });
  assert.equal(more.status, 200, more.text);
  assert.deepEqual(more.json, { tag: { ...TAGS[0], values: ["Todo", "Doing", "Done", "Blocked", "Shipped"] }, added: ["Blocked", "Shipped"] });
  assert.deepEqual(storedManifest().tags, [more.json.tag, TAGS[1]], "in its place, spelled as the list spells it, what its values mean kept");
  const etag = seqNow();
  assert.deepEqual((await add({ name: "status", values: ["blocked"] })).json.unchanged, true);
  assert.equal(seqNow(), etag, "nothing new, nothing written");

  const made = await add({ name: "area", values: ["Web", "web", "iPhone"] });
  assert.deepEqual(made.json, { tag: { name: "area", values: ["Web", "iPhone"] }, added: ["Web", "iPhone"], created: true });
  assert.deepEqual(storedManifest().tags.map((d) => d.name), ["status", "priority", "area"], "a new tag at the end");
  const dry = await add({ name: "owner", values: ["Sam"], dryRun: true });
  assert.deepEqual([dry.json.created, dry.json.written], [true, false]);
  assert.equal(storedManifest().tags.length, 3);

  // A tagged write takes a value added a moment ago.
  assert.equal((await as(bot)("/api/agent/tag", { method: "POST", body: { path: "Library/Work/a", set: { status: "shipped" } } })).json.tags[0].value, "Shipped");

  const refused = async (body, status, pattern) => {
    const res = await add(body);
    assert.equal(res.status, status, res.text);
    assert.match(res.json.error, pattern);
  };
  await refused({ name: "a:b", values: ["x"] }, 400, /A tag's name holds letters/);
  await refused({ name: "area", values: [] }, 400, /name is the tag, and values what to add/);
  await refused({ name: "area", values: ["x".repeat(61)] }, 400, /A value can be 60 characters at most/);
  await refused({ name: "area", values: "Web" }, 400, /name is the tag/);
  const reader = await addAgent("Looker", ["read"]);
  assert.equal((await as(reader)("/api/agent/tags", { method: "POST", body: { name: "area", values: ["x"] } })).status, 403);
  await macTags(Array.from({ length: 50 }, (_, i) => ({ name: `t${i}`, values: ["a"] })));
  await refused({ name: "one more", values: ["a"] }, 400, /this workspace has 50 tags, the most it can have/);
  assert.equal((await add({ name: "t0", values: ["b"] })).status, 200, "a full list still takes a value");
});

await test("directory: /api/meta names agents beside people, so every Mac can put a name to what an agent changed", async () => {
  await freshWorkspace({ "Dir/note.md": "# Note\n\nSome plain words.\n" });
  const bot = await addAgent("Grok bot", ["comment", "edit", "publish"]);
  const api = as(bot);
  assert.equal((await api(docUrl("Library/Dir/by-bot"), { method: "PUT", body: "# By the bot\n" })).status, 201);
  assert.equal((await api(docUrl("Library/Dir/note"), { method: "PUT", body: "# Note\n\nSome plain words, edited.\n", headers: { "if-rev": "1" } })).status, 200);
  assert.equal((await api("/api/agent/comments", { method: "POST", body: { path: "Library/Dir/note", on: "plain words", body: "Mine." } })).status, 201);
  assert.equal((await api("/api/agent/pages", { method: "PUT", body: { path: "Library/Dir/note", slug: "dir-note" } })).status, 201);
  assert.equal((await api(docUrl("Library/Dir/by-bot"), { method: "DELETE" })).status, 200);

  // Everything it changed is signed with its id — never its name, which can change.
  const m = storedManifest();
  assert.equal(entryAt(m, "Dir/note.md")[1].by, bot.id);
  assert.equal(entryAt(m, "Dir/note.meta.jsonl")[1].by, bot.id);
  assert.equal(m.public["dir-note"].by, bot.id);
  assert.ok(Object.values(m.tombstones).some((t) => t.path === "Dir/by-bot.md" && t.by === bot.id));
  assert.ok(!JSON.stringify(m).includes("Grok bot"));

  // The directory every Mac already asks for resolves it.
  const asMember = (await call("/api/meta", { token: MEMBER })).json;
  assert.ok(asMember.people.some((p) => p.id === bot.id && p.name === "Grok bot"));
  const agentRows = asMember.people.filter((p) => p.id.startsWith("a-"));
  assert.deepEqual([...new Set(agentRows.map((p) => Object.keys(p).sort().join(",")))], ["id,name,person"], "a name and whose it is, and nothing about what it may do");
  const ownerId = (await call("/api/meta", { token: OWNER })).json.you.memberId;
  assert.equal(asMember.people.find((p) => p.id === bot.id).person, ownerId, "whose agent it is, told to everyone");
  assert.ok(agentRows.every((p) => asMember.people.some((q) => q.id === p.person)), "and that person is in the list");
  const firstAgent = asMember.people.findIndex((p) => p.id.startsWith("a-"));
  assert.ok(firstAgent > 0 && asMember.people.slice(0, firstAgent).every((p) => /^m-/.test(p.id)), "people first");
  assert.ok(asMember.people.slice(firstAgent).every((p) => /^a-[a-f0-9]{8}$/.test(p.id)), "then agents");
  assert.deepEqual((await call("/api/meta", { token: OWNER })).json.people, asMember.people, "the same list, whoever asks");
  assert.equal((await api(docUrl("Library/Dir/note", "", "&info=1"))).json.md.byName, "Grok bot", "and the document API says it back by name");

  // A rename shows everywhere at once, because nothing stored the name…
  await call(`/api/auth/agents/${bot.id}`, { method: "POST", token: OWNER, body: { name: "Grok, renamed" } });
  assert.equal((await call("/api/meta", { token: MEMBER })).json.people.find((p) => p.id === bot.id).name, "Grok, renamed");
  assert.equal((await api("/api/agent/pages")).json.pages[0].byName, "Grok, renamed");
  // …except a comment, which is signed the way a person's is: with the name it was said under.
  assert.equal((await api(commentsUrl("Library/Dir/note"))).json.threads[0].comments[0].author, "Grok bot");

  // Removed, it is nobody: what it wrote keeps the id, legible and never wrong.
  await call(`/api/auth/agents/${bot.id}`, { method: "DELETE", token: OWNER });
  assert.ok(!(await call("/api/meta", { token: MEMBER })).json.people.some((p) => p.id === bot.id));
  assert.equal(entryAt(storedManifest(), "Dir/note.md")[1].by, bot.id);
  const reader = await addAgent("Reader", []);
  const info = (await as(reader)(docUrl("Library/Dir/note", "", "&info=1"))).json;
  assert.deepEqual([info.md.by, info.md.byName], [bot.id, undefined]);
});

// Destroys all state — keep this last.
await test("addresses: an address is one section's for the whole domain — the second claim is told it is taken — and a page is served from whichever section holds it", async () => {
  await freshWorkspace({ "Open/note.md": "# An open note\n", "Open/other.md": "# Another\n" });
  await macWrite((m) => {
    m.public = { open: { file: entryAt(m, "Open/note.md")[0], by: ALICE.id, at: 1 } };
  });
  assert.deepEqual(db.rows("SELECT slug, space_id FROM pages ORDER BY slug"), [{ slug: "open", space_id: "" }], "Library's own, the moment its list holds them");

  // Alice publishes a note from a folder only she is in.
  const books = (await share(MEMBER, { name: "Books" })).json.space;
  const sp = spaceCall(books.id);
  const text = "# The budget\n\nNumbers nobody else can open.\n";
  const hash = blobHash(text);
  await sp(`/blobs/f-budget02/${hash}`, { method: "PUT", token: MEMBER, body: text, headers: { "content-type": "text/markdown" } });
  const withPages = (pages) => ({
    files: { "f-budget02": { path: "Budget.md", rev: 1, hash, size: Buffer.byteLength(text), mtime: 1700000000000, by: ALICE.id } },
    tombstones: {},
    public: pages,
  });
  const page = { file: "f-budget02", by: ALICE.id, at: 2 };
  const store = (pages) => putList(withPages(pages), { token: MEMBER, space: books.id });
  const put1 = await store({ budget: page });
  assert.equal(put1.status, 200, put1.text);
  assert.equal(db.value("SELECT space_id FROM pages WHERE slug = 'budget'"), books.id);

  const served = await pub("/budget");
  assert.equal(served.status, 200);
  assert.ok(served.text.includes("<h1>The budget</h1>") && served.text.includes("Numbers nobody else can open."), "rendered from the folder's own blobs");
  assert.equal((await pub("/open")).status, 200, "beside Library's own pages");
  assert.equal((await sp("/files", { token: OWNER })).status, 404, "publishing opens the page, never the folder");

  // Library cannot take an address a space holds — a Mac's change, or an agent's.
  const sharedSeq = seqNow();
  const otherPage = (m) => ({ file: entryAt(m, "Open/other.md")[0], by: "m-1a2b3c4d", at: 1757000000000 });
  const cur = await listNow(OWNER);
  const clash = await putList({ ...cur, public: { ...cur.public, budget: otherPage(cur) } });
  assert.deepEqual([clash.status, clash.json.code, clash.json.taken], [409, "taken", ["budget"]]);
  assert.ok(/already taken/.test(clash.json.error));
  const bot = await addAgent("Claimer", ["edit", "publish"]);
  const byAgent = await as(bot)("/api/agent/pages", { method: "PUT", body: { path: "Library/Open/other", slug: "budget" } });
  assert.equal(byAgent.status, 409, byAgent.text);
  assert.deepEqual(byAgent.json.taken, ["budget"]);
  assert.equal(seqNow(), sharedSeq, "and nothing was stored either time");
  const free = await as(bot)("/api/agent/pages", { method: "PUT", body: { path: "Library/Open/other", slug: "other-page" } });
  assert.equal(free.status, 201, free.text);
  assert.equal(db.value("SELECT space_id FROM pages WHERE slug = 'other-page'"), "", "an agent's claim is Library's");
  assert.equal((await as(bot)("/api/agent/pages?slug=other-page", { method: "DELETE" })).status, 200);
  assert.equal(db.value("SELECT COUNT(*) FROM pages WHERE slug = 'other-page'"), 0, "…and is let go with the page");

  // A space cannot take one Library serves, or one another space holds.
  const refused = await store({ budget: page, open: page });
  assert.deepEqual([refused.status, refused.json.taken], [409, ["open"]]);
  const jo = { token: JO.token, device: "d-jo" };
  const joPrivate = (await call("/api/spaces/private", { method: "PUT", ...jo })).json.space;
  const joText = "# Jo's notes\n";
  const joFiles = { "f-jonotes1": { path: "Notes.md", rev: 1, hash: blobHash(joText), size: Buffer.byteLength(joText), mtime: 1700000000000, by: JO.member.id } };
  await spaceCall(joPrivate.id)(`/blobs/f-jonotes1/${blobHash(joText)}`, { method: "PUT", ...jo, body: joText, headers: { "content-type": "text/markdown" } });
  const joStore = (pages) => putList({ files: joFiles, tombstones: {}, public: pages }, { ...jo, space: joPrivate.id });
  const second = await joStore({ budget: { file: "f-jonotes1", by: JO.member.id, at: 1757000000000 } });
  assert.equal(second.status, 409, "the second claim is told it is taken");
  assert.deepEqual(second.json.taken, ["budget"]);
  assert.equal(db.value("SELECT space_id FROM pages WHERE slug = 'budget'"), books.id, "and the first keeps it");

  // A space's page is cached under that space's own number, and Library's:
  // its links lead into both.
  const cache = new FakeCache();
  globalThis.caches = { default: cache };
  try {
    await pub("/budget");
    assert.deepEqual(cache.puts, [`https://cache.doklin/${webTag}/${put1.json.seq}@${books.id}+${seqNow()}/budget`]);
    await pub("/budget");
    assert.equal(cache.hits, 1);
  } finally {
    delete globalThis.caches;
  }

  // An owner sees every address on the domain — what the internet is told of each page, and nothing
  // of the section it is in — and can take any of them down.
  const joPage = await joStore({ "jo-notes": { file: "f-jonotes1", by: JO.member.id, at: 3 } });
  assert.equal(joPage.status, 200, joPage.text);
  assert.equal((await pub("/jo-notes")).status, 200);
  assert.equal((await call("/api/pages", { token: MEMBER })).status, 403, "a member is not told");
  assert.equal((await call("/api/pages/jo-notes", { method: "DELETE", token: MEMBER })).status, 403);
  const every = (await call("/api/pages", { token: OWNER })).json;
  assert.deepEqual(
    every.pages.map((p) => [p.slug, p.title, p.by, p.shared]),
    [
      ["budget", "Budget", ALICE.name, false],
      ["jo-notes", "Notes", JO.member.name, false],
      ["open", "note", ALICE.name, true],
    ],
  );
  const told = JSON.stringify(every);
  assert.ok(!told.includes(books.id) && !told.includes(joPrivate.id) && !told.includes("Budget.md") && !told.includes("Notes.md"), "not which section, not the file's path");
  assert.equal((await call("/api/pages", { method: "POST", token: OWNER })).status, 405);
  assert.equal((await call("/api/pages/No%20Such", { method: "DELETE", token: OWNER })).status, 400);

  assert.equal((await call("/api/pages/jo-notes", { method: "DELETE", token: OWNER })).status, 204, "a page whose file the owner cannot open");
  assert.equal((await pub("/jo-notes")).status, 404);
  assert.equal(db.value("SELECT COUNT(*) FROM pages WHERE slug = 'jo-notes'"), 0, "and the address is free");
  const since = joPage.json.seq;
  const joNow = await call(`/api/spaces/${joPrivate.id}/files?since=${since}`, { ...jo });
  assert.deepEqual([joNow.json.pages, joNow.json.files], [{}, []], "her own Mac hears of it as any other change to her My files: the pages, and no file");
  assert.ok(joNow.json.seq > since);
  assert.ok(storedList(joPrivate.id).files["f-jonotes1"], "the page stops, the note stays");
  assert.equal((await call("/api/pages/jo-notes", { method: "DELETE", token: OWNER })).status, 404, "nothing is published there now");
  // One of Library's own, the same way.
  const extra = await as(bot)("/api/agent/pages", { method: "PUT", body: { path: "Library/Open/other", slug: "other-page" } });
  assert.equal(extra.status, 201, extra.text);
  assert.equal((await call("/api/pages/other-page", { method: "DELETE", token: OWNER })).status, 204);
  assert.equal((await pub("/other-page")).status, 404);
  assert.equal(db.value("SELECT COUNT(*) FROM pages WHERE slug = 'other-page'"), 0);

  // Unpublished, the address is free again — and Library may have it.
  const put2 = await store({});
  assert.equal(put2.status, 200);
  assert.equal(db.value("SELECT COUNT(*) FROM pages WHERE slug = 'budget'"), 0);
  assert.equal((await pub("/budget")).status, 404);
  const now = await listNow(OWNER);
  const taken = await putList({ ...now, public: { ...now.public, budget: otherPage(now) } });
  assert.equal(taken.status, 200, taken.text);
  assert.deepEqual(db.rows("SELECT slug FROM pages WHERE space_id = '' ORDER BY slug").map((r) => r.slug), ["budget", "open"]);

  // A share that is deleted stops answering at its addresses, and keeps them for the day it is restored.
  const put3 = await store({ ledger: page });
  assert.equal(put3.status, 200);
  assert.equal((await pub("/ledger")).status, 200);
  assert.equal((await sp("", { method: "DELETE", token: MEMBER })).json.kept, true);
  assert.equal(db.value("SELECT COUNT(*) FROM pages WHERE slug = 'ledger'"), 1);
  assert.equal((await pub("/ledger")).status, 404);
});

/* ---------- The document API: sections ---------- */

// Pat and Quinn, their agents, and two folders both called Deals.
let PAT;
let QUINN;
let PAT_BOT;
let QUINN_BOT;
let ALICE_BOT;
let DEALS;
let DEALS_QUINN;
/** Add an agent as a person does for themselves, and log one machine in. */
async function addAgentFor(token, name, scopes) {
  const body = nextCodeBody();
  const made = await call("/api/auth/agents", {
    method: "POST",
    token,
    body: { name, scopes, codeHash: sha256(body), expiresAt: Date.now() + HOUR },
  });
  assert.equal(made.status, 201, made.text);
  const login = await loginWith(agentCode(body), "test-runner");
  assert.equal(login.status, 201, login.text);
  return { id: made.json.agent.id, name, token: login.json.token, scopes: login.json.scopes };
}
/** A space's manifest, and a file's text in it, read from the bucket itself. */
const spaceManifest = (id) => storedList(id);
const spaceText = (id, p) => {
  const hit = entryAt(spaceManifest(id), p);
  return hit ? fake.store.get(`spaces/${id}/blobs/${hit[0]}/${hit[1].hash}`)?.bytes.toString("utf8") : undefined;
};
const privateOf = (person) => `p-${person.member.id.slice(2)}`;
/**
 * Share what is at `path` in a person's My files, the way a Mac does: the
 * share is made where its item is, and the item's files leave the section
 * it sits in for the share's own, keeping their ids. A document is named
 * without its extension.
 */
async function shareFromMine(person, device, { path: at, kind = "folder", members = [] }) {
  const who = { token: person.token, device };
  const mine = privateOf(person);
  const name = at.slice(at.lastIndexOf("/") + 1);
  const dir = at.includes("/") ? at.slice(0, at.lastIndexOf("/")) : "";
  const made = await call("/api/spaces", { method: "POST", ...who, body: { id: shareId(), kind, name, members, parent: mine, dir, was: at } });
  assert.equal(made.status, 201, made.text);
  const space = made.json.space;
  const parent = await listNow(person.token, mine, device);
  assert.deepEqual(parent.mounts[space.id], { dir, rev: 1, by: person.member.id, was: at }, "where it sits is in its section's list from the moment it is shared");
  const prefix = kind === "folder" ? `${at}/` : `${at}.`;
  const files = {};
  const left = { ...parent, files: { ...parent.files }, tombstones: { ...parent.tombstones } };
  for (const [fid, f] of Object.entries(parent.files)) {
    if (!f.path.toLowerCase().startsWith(prefix.toLowerCase())) continue;
    const bytes = fake.store.get(`spaces/${mine}/blobs/${fid}/${f.hash}`).bytes;
    assert.equal((await call(`/api/spaces/${space.id}/blobs/${fid}/${f.hash}`, { method: "PUT", ...who, body: bytes })).status, 200);
    files[fid] = { ...f, path: kind === "folder" ? f.path.slice(prefix.length) : f.path.slice(dir === "" ? 0 : dir.length + 1) };
    delete left.files[fid];
    left.tombstones[fid] = { path: f.path, rev: f.rev + 1, ts: Date.now(), by: person.member.id, to: space.id };
  }
  const filled = await putList({ files, tombstones: {}, public: {} }, { ...who, space: space.id });
  assert.equal(filled.status, 200, filled.text);
  const placed = await putList(left, { ...who, space: mine, over: parent });
  assert.equal(placed.status, 200, placed.text);
  return space;
}
const put = (api, p, text, more = "") => api(docUrl(p, "", more), { method: "PUT", body: text });

await test("sections: an agent sees what its person sees — a path under Library/, My files/ or Shared with me/ is in the section that holds it, by the names on their disk", async () => {
  await freshWorkspace({ "Shared/plan.md": "# Plan\n\nThe harbour plan.\n" });
  PAT = await joinAs("pat@example.com", "Pat", "PPPPPPPPPPPPPPPPPPPP", "d-pat");
  QUINN = await joinAs("quinn@example.com", "Quinn", "QQQQQQQQQQQQQQQQQQQQ", "d-quinn");
  PAT_BOT = await addAgentFor(PAT.token, "Pat's bot", ["comment", "edit", "publish"]);
  QUINN_BOT = await addAgentFor(QUINN.token, "Quinn's bot", ["comment", "edit", "publish"]);
  ALICE_BOT = await addAgentFor(MEMBER, "Alice's helper", ["comment", "edit", "publish"]);
  const [pat, quinn, alice] = [as(PAT_BOT), as(QUINN_BOT), as(ALICE_BOT)];

  // Who it is, and where it can work: nothing is shared with Pat yet.
  const me = (await pat("/api/agent/me")).json;
  assert.deepEqual(me.person, { id: PAT.member.id, name: "Pat" });
  assert.deepEqual(me.sections, ["Library", "My files"]);
  assert.ok(sectionExists(privateOf(PAT)), "asking made Pat's My files: everyone has one");

  // Two folders of one name: Pat's, shared with Quinn, and Quinn's, shared with Pat.
  DEALS = (await share(PAT.token, { name: "Deals", members: [QUINN.member.id] })).json.space;
  DEALS_QUINN = (await share(QUINN.token, { name: "Deals", members: [PAT.member.id] })).json.space;
  assert.deepEqual((await pat("/api/agent/me")).json.sections, ["Library", "My files", "Shared with me"]);

  // A path is literal. Under My files/ it is Pat's own and nowhere else.
  const sharedEtag = seqNow();
  const wrote = await put(pat, "My files/notes/idea", "# Idea\n\nA quiet cove nobody knows.\n");
  assert.equal(wrote.status, 201, wrote.text);
  assert.equal(wrote.json.path, "My files/notes/idea", "said back the way it was typed");
  assert.deepEqual(pathsOf(spaceManifest(privateOf(PAT))), ["notes/idea.md"], "stored relative to its own section");
  assert.equal(entryAt(spaceManifest(privateOf(PAT)), "notes/idea.md")[1].by, PAT_BOT.id, "signed with the agent's own name");
  assert.equal(seqNow(), sharedEtag, "Library heard nothing of it");
  const polled = (await call("/api/poll", { token: PAT.token, device: "d-pat" })).json.spaces.find((sp) => sp.id === privateOf(PAT));
  assert.equal(polled.seq, seqNow(privateOf(PAT)), "and Pat's Macs are told by their next poll");
  const read = await pat(docUrl("my files/NOTES/idea"));
  assert.equal(read.status, 200);
  assert.equal(read.text, "# Idea\n\nA quiet cove nobody knows.\n");
  assert.equal(decodeURIComponent(read.headers.get("x-doklin-path")), "My files/notes/idea", "whatever case it was asked in");
  assert.equal((await pat(docUrl("My files/notes/idea", "", "&info=1"))).json.path, "My files/notes/idea");

  // What Pat shared is where it was, in his My files; what is shared with him is under Shared with me.
  assert.equal((await put(pat, "My files/Deals/q3", "# Q3\n\nThe first deal.\n")).status, 201);
  assert.equal((await put(pat, "Shared with me/Deals/q4", "# Q4\n\nQuinn's deal.\n")).status, 201);
  assert.deepEqual(pathsOf(spaceManifest(DEALS.id)), ["q3.md"], "in the share's own section");
  assert.deepEqual(pathsOf(spaceManifest(DEALS_QUINN.id)), ["q4.md"]);
  assert.deepEqual(pathsOf(spaceManifest(privateOf(PAT))), ["notes/idea.md"], "not in the My files it sits in");
  assert.deepEqual(pathsOf(storedManifest()), ["Shared/plan.md"], "and neither in Library");
  // For Quinn the same two folders, from where she stands.
  assert.equal((await quinn(docUrl("Shared with me/Deals/q3"))).text, "# Q3\n\nThe first deal.\n");
  assert.equal((await quinn(docUrl("My files/Deals/q4"))).text, "# Q4\n\nQuinn's deal.\n");

  // Listing: the workspace itself is the three folders, and nothing else;
  // each is listed like any other folder; --deep is everything this person
  // can see, Library included.
  const ls = async (api, dir = "", deep = false) => (await api(`/api/agent/tree?dir=${encodeURIComponent(dir)}${deep ? "&deep=1" : ""}`));
  assert.deepEqual((await ls(pat)).json, {
    dir: "",
    folders: ["Library", "My files", "Shared with me"],
    documents: [],
    sections: [
      { path: "Library", kind: "library" },
      { path: "My files", kind: "private" },
      { path: "Shared with me", kind: "shared" },
    ],
  });
  assert.deepEqual((await ls(pat, "Library")).json, { dir: "Library", folders: ["Library/Shared"], documents: [] });
  assert.deepEqual((await ls(pat, "Shared with me")).json, { dir: "Shared with me", folders: ["Shared with me/Deals"], documents: [] });
  assert.deepEqual((await ls(pat, "My files")).json.folders, ["My files/Deals", "My files/notes"], "a shared folder is a folder where it sits");
  assert.deepEqual((await ls(pat, "My files/notes")).json.documents.map((d) => d.path), ["My files/notes/idea"]);
  assert.deepEqual((await ls(pat, "my files/deals")).json.documents.map((d) => d.path), ["My files/Deals/q3"]);
  assert.deepEqual((await ls(pat, "shared with me/DEALS")).json.documents.map((d) => d.path), ["Shared with me/Deals/q4"]);
  const everything = (await ls(pat, "", true)).json;
  assert.deepEqual(everything.documents.map((d) => d.path), ["Library/Shared/plan", "My files/Deals/q3", "My files/notes/idea", "Shared with me/Deals/q4"]);
  assert.deepEqual(everything.folders, ["Library", "Library/Shared", "My files", "My files/Deals", "My files/notes", "Shared with me", "Shared with me/Deals"]);
  assert.deepEqual((await ls(pat, "Shared with me", true)).json.documents.map((d) => d.path), ["Shared with me/Deals/q4"]);
  assert.deepEqual((await ls(pat, "My files", true)).json.documents.map((d) => d.path), ["My files/Deals/q3", "My files/notes/idea"], "a folder, deep, is what is shared from inside it too");
  // A section is there with nothing in it; a folder nobody made is not.
  const empty = await ls(alice, "My files");
  assert.equal(empty.status, 200);
  assert.deepEqual(empty.json, { dir: "My files", folders: [], documents: [] });
  assert.equal((await ls(pat, "My files/nothing")).status, 404);
  assert.deepEqual((await ls(alice)).json.folders, ["Library", "My files"], "nothing is shared with Alice, so she is shown no folder of it");
  assert.deepEqual((await ls(alice, "Shared with me")).json, { dir: "Shared with me", folders: [], documents: [] });

  // To an agent whose person cannot open it, a share is nothing — and a My
  // files is only ever its own person's.
  for (const api of [alice, as(await addAgent("The owner's bot", ["edit"]))]) {
    const gone = await api(docUrl("Shared with me/Deals/q3"));
    assert.equal(gone.status, 404);
    assert.match(gone.json.error, /nothing called "Deals" is shared with this agent's person/);
    assert.equal((await api(docUrl("My files/notes/idea"))).status, 404, "its own My files holds no such note");
    assert.equal((await api(docUrl("My files/Deals/q3"))).status, 404, "nor Pat's folder");
    assert.equal((await put(api, "Shared with me/Deals/intruder", "# No\n")).status, 404);
  }
  assert.deepEqual(pathsOf(spaceManifest(DEALS.id)), ["q3.md"]);

  // Taken off a share, put on one: the agent follows on its next call.
  const membership = (method) =>
    call(`/api/spaces/${DEALS.id}/members/${QUINN.member.id}`, { method, token: PAT.token, device: "d-pat" });
  assert.equal((await membership("DELETE")).status, 204);
  assert.deepEqual((await quinn("/api/agent/me")).json.sections, ["Library", "My files"], "nothing is shared with her now");
  assert.equal((await quinn(docUrl("Shared with me/Deals/q3"))).status, 404, "what was Pat's folder is not there for her");
  assert.equal((await quinn(docUrl("My files/Deals/q4"))).status, 200);
  assert.equal((await membership("PUT")).status, 200);
  assert.equal((await quinn(docUrl("Shared with me/Deals/q3"))).status, 200, "and back");

  // Two folders of one name shared with one person: the second is told apart by whose it is, as on a Mac.
  const third = (await share(MEMBER, { name: "Deals", members: [PAT.member.id] })).json.space;
  db.run("UPDATE spaces SET created_at = created_at + 1000 WHERE id = ?", third.id);
  assert.equal((await put(alice, "My files/Deals/q5", "# Q5\n\nAlice's deal.\n")).status, 201);
  assert.deepEqual((await ls(pat, "Shared with me")).json.folders, ["Shared with me/Deals", `Shared with me/Deals (${ALICE.name})`]);
  assert.equal((await pat(docUrl(`Shared with me/Deals (${ALICE.name})/q5`))).text, "# Q5\n\nAlice's deal.\n");
  assert.equal((await pat(docUrl("Shared with me/Deals/q4"))).status, 200, "the first of a name has it plain");
  assert.equal((await call(`/api/spaces/${third.id}`, { method: "DELETE", token: MEMBER })).json.kept, true);
  assert.deepEqual((await ls(pat, "Shared with me")).json.folders, ["Shared with me/Deals"], "deleted, it is gone for the people it was shared with");

  // The names of the folders themselves are not documents, and Shared with
  // me holds what is shared and nothing else.
  for (const section of ["Library", "My files"]) {
    const atRoot = await put(pat, section, "# x\n");
    assert.equal(atRoot.status, 400);
    assert.ok(new RegExp(`inside ${section}/`).test(atRoot.json.error), atRoot.json.error);
  }
  const loose = await put(pat, "Shared with me", "# x\n");
  assert.equal(loose.status, 400);
  assert.match(loose.json.error, /holds what others shared and nothing else/);
  assert.equal((await put(pat, "Shared with me/Brand New/x", "# x\n")).status, 404, "an agent does not share anything: its person does");
  assert.equal((await put(pat, "Library/My files.md", "# A Library note that is only called My files\n")).status, 201, "a name is a folder's where a path starts, not a word");
  assert.ok(pathsOf(storedManifest()).includes("My files.md"));
  assert.equal((await pat(docUrl("Library/My files.md"), { method: "DELETE" })).status, 200);

  // Permissions limit what it may do there, never where: a reader reads all
  // of it and writes none.
  const reader = as(await addAgentFor(PAT.token, "Pat's reader", []));
  assert.equal((await reader(docUrl("My files/notes/idea"))).status, 200);
  assert.equal((await put(reader, "My files/notes/idea", "# Mine\n", "&force=1")).status, 403);
});

await test("sections: every path starts with Library, My files or Shared with me — one that does not is refused on every route, with a sentence that says which to use, and nothing is written", async () => {
  const pat = as(PAT_BOT);
  const etag = seqNow();
  const privateEtag = seqNow(privateOf(PAT));
  const sentence = (p) => `${p} is in no section. Say which: Library/${p} (everyone), "My files/${p}" (only your person) or "Shared with me/<name>/…" (something shared with them).`;
  for (const [method, url, body, typed] of [
    ["GET", docUrl("Shared/plan"), undefined, "Shared/plan"],
    ["GET", docUrl("Shared/plan", "", "&info=1"), undefined, "Shared/plan"],
    ["PUT", docUrl("Projects/plan"), "# Plan\n", "Projects/plan"],
    ["DELETE", docUrl("Shared/plan"), undefined, "Shared/plan"],
    ["GET", commentsUrl("Shared/plan"), undefined, "Shared/plan"],
    ["POST", "/api/agent/comments", { path: "Shared/plan", on: "harbour plan", body: "Which harbour?" }, "Shared/plan"],
    ["DELETE", commentsUrl("Shared/plan", "&thread=abc123"), undefined, "Shared/plan"],
    ["POST", "/api/agent/move", { from: "Shared/plan", to: "Library/Moved/plan" }, "Shared/plan"],
    ["POST", "/api/agent/move", { from: "My files/notes/idea", to: "Projects/idea" }, "Projects/idea"],
    ["PUT", "/api/agent/pages", { path: "Shared/plan" }, "Shared/plan"],
    ["DELETE", "/api/agent/pages?path=Shared/plan", undefined, "Shared/plan"],
    ["GET", "/api/agent/tree?dir=Shared", undefined, "Shared"],
    ["GET", searchUrl("harbour", "&dir=Shared"), undefined, "Shared"],
  ]) {
    const res = await pat(url, { method, body });
    assert.equal(res.status, 400, `${method} ${url}: ${res.text}`);
    assert.equal(res.json.error, sentence(typed), `${method} ${url}`);
  }
  assert.equal((await pat(docUrl("/Shared/plan/"))).json.error, sentence("Shared/plan"), "named without the slashes around it");
  // The workspace itself holds the sections, not documents.
  const nothing = await pat(docUrl(""));
  assert.equal(nothing.status, 400);
  assert.equal(nothing.json.error, 'name a document or a folder, starting with where it is: Library/… (everyone), "My files/…" (only your person) or "Shared with me/<name>/…" (what others shared with them)');
  assert.equal(seqNow(), etag, "Library heard nothing of any of it");
  assert.equal(seqNow(privateOf(PAT)), privateEtag, "nor did My files");
  // With its section, the same path is the document.
  assert.equal((await pat(docUrl("Library/Shared/plan"))).text, "# Plan\n\nThe harbour plan.\n");
});

await test("sections: comments and pages work in every section the person can see — a page is published where its document is, and listed and stopped only by those who can see it", async () => {
  const [pat, alice] = [as(PAT_BOT), as(ALICE_BOT)];
  const mine = privateOf(PAT);

  // A comment: the marker in the text and the thread in the sidecar, both in
  // Pat's Private.
  const said = await pat("/api/agent/comments", { method: "POST", body: { path: "My files/notes/idea", on: "quiet cove", body: "Which one?" } });
  assert.equal(said.status, 201, said.text);
  assert.equal(said.json.path, "My files/notes/idea");
  assert.ok(spaceText(mine, "notes/idea.md").includes("{==quiet cove==}"));
  assert.deepEqual(pathsOf(spaceManifest(mine)), ["notes/idea.md", "notes/idea.meta.jsonl"]);
  const threads = (await pat(commentsUrl("My files/notes/idea"))).json.threads;
  assert.equal(threads.length, 1);
  assert.equal(threads[0].comments[0].author, "Pat's bot");

  // Publishing: an entry in the map of the section the document is in, and
  // an address that is that section's for the whole domain.
  const page = await pat("/api/agent/pages", { method: "PUT", body: { path: "My files/notes/idea", slug: "pats-idea" } });
  assert.equal(page.status, 201, page.text);
  assert.equal(page.json.path, "My files/notes/idea");
  assert.deepEqual(Object.keys(spaceManifest(mine).public), ["pats-idea"]);
  assert.equal(spaceManifest(mine).public["pats-idea"].file, entryAt(spaceManifest(mine), "notes/idea.md")[0]);
  assert.equal(db.value("SELECT space_id FROM pages WHERE slug = 'pats-idea'"), mine);
  assert.ok(!("pats-idea" in (storedManifest().public ?? {})), "the shared map does not name it");
  const served = await pub("/pats-idea");
  assert.equal(served.status, 200);
  assert.ok(served.text.includes("A quiet") && !served.text.includes("{=="), "the page is the note, without its comment markers");
  const taken = await alice("/api/agent/pages", { method: "PUT", body: { path: "Library/Shared/plan", slug: "pats-idea" } });
  assert.equal(taken.status, 409, "the second claim is told it is taken");
  assert.ok(/already taken on this domain/.test(taken.json.error), taken.json.error);
  assert.equal((await alice("/api/agent/pages", { method: "PUT", body: { path: "Library/Shared/plan", slug: "the-plan" } })).status, 201);

  // The list is every section its person can see, and no other.
  const listed = async (api) => (await api("/api/agent/pages")).json.pages.map((x) => [x.slug, x.path]);
  assert.deepEqual(await listed(pat), [["pats-idea", "My files/notes/idea"], ["the-plan", "Library/Shared/plan"]]);
  assert.deepEqual(await listed(alice), [["the-plan", "Library/Shared/plan"]]);
  assert.equal((await pat(docUrl("My files/notes/idea", "", "&info=1"))).json.public[0], `${ORIGIN}/pats-idea`);

  // Stopping: by its document, or by its address — whichever section holds
  // it — and never one in a section the agent's person is not in.
  const stopBy = (api, q) => api(`/api/agent/pages?${q}`, { method: "DELETE" });
  const notHers = await stopBy(alice, "slug=pats-idea");
  assert.equal(notHers.status, 404);
  assert.deepEqual(notHers.json, { error: 'nothing is published at "pats-idea"' }, "what an address nobody has answers");
  const asWord = await stopBy(alice, "path=pats-idea");
  assert.equal(asWord.status, 400, "by the word alone, what a word that is no address answers: a path needs its section");
  assert.match(asWord.json.error, /^pats-idea is in no section\./);
  assert.equal((await pub("/pats-idea")).status, 200, "it still answers");
  const byWord = await stopBy(pat, "path=pats-idea&dry=1");
  assert.equal(byWord.status, 200, "the word alone is an address, found in the section that holds it");
  assert.deepEqual(byWord.json.stopped, [{ slug: "pats-idea", url: `${ORIGIN}/pats-idea` }]);
  const bySlug = await stopBy(pat, "slug=pats-idea");
  assert.equal(bySlug.status, 200, bySlug.text);
  assert.equal((await pub("/pats-idea")).status, 404);
  assert.equal(db.value("SELECT COUNT(*) FROM pages WHERE slug = 'pats-idea'"), 0, "and the address is free again");
  assert.equal((await pat("/api/agent/pages", { method: "PUT", body: { path: "My files/notes/idea", slug: "pats-idea" } })).status, 201);
  assert.equal((await stopBy(pat, `path=${encodeURIComponent("My files/notes/idea")}`)).status, 200, "by its document");
  // A folder has no page, and a whole section is a folder like another.
  const whole = await pat("/api/agent/pages", { method: "PUT", body: { path: "My files/", dryRun: true } });
  assert.equal(whole.status, 400);
  assert.equal(whole.json.error, '"My files" is a folder, and only a document has a page — publish or stop the documents in it one at a time');
});

await test("sections: search keeps a mirror per section — the workspace itself is every section its person can see, a folder only its own, and nobody's text is found by an agent that cannot read it", async () => {
  const [pat, quinn, alice] = [as(PAT_BOT), as(QUINN_BOT), as(ALICE_BOT)];
  db.run("DELETE FROM search_text");
  db.run("DELETE FROM search_at");
  await put(alice, "Library/Shared/harbour", "# Harbour\n\nThe cove is on the chart.\n");
  const search = async (api, q, more = "") => {
    for (let round = 0; round < 6; round += 1) {
      const res = await api(searchUrl(q, more));
      if (res.status !== 202) return res;
    }
    throw new Error("the search never finished indexing");
  };
  const paths = (res) => res.json.results.map((r) => r.path);

  const everywhere = await search(pat, "cove");
  assert.equal(everywhere.status, 200, everywhere.text);
  assert.deepEqual(paths(everywhere), ["Library/Shared/harbour", "My files/notes/idea"], "Library and Pat's My files");
  assert.deepEqual(everywhere.json.results[1].matches.map((m) => m.text), ["A quiet cove nobody knows."], "the line, without its comment marker");
  // One mirror a section: the rows of each are its own.
  const rowsIn = (space) => db.value("SELECT COUNT(*) FROM search_text WHERE space_id = ?", space);
  assert.equal(rowsIn(""), pathsOf(storedManifest()).filter((x) => x.endsWith(".md")).length);
  assert.equal(rowsIn(privateOf(PAT)), 1, "the note");
  assert.equal(rowsIn(DEALS.id), 1);
  assert.equal(mirrorAt(privateOf(PAT)), seqNow(privateOf(PAT)));
  assert.equal(rowsIn(privateOf(QUINN)), 0, "nobody has searched Quinn's");

  // Alice's agent scans the shared mirror and her own My files' — Pat's
  // words are not in what it reads.
  db.queries.length = 0;
  const hers = await search(alice, "cove");
  assert.deepEqual(paths(hers), ["Library/Shared/harbour"]);
  const scan = db.queries.find((sql) => /FROM search_text/.test(sql) && /instr/.test(sql));
  assert.ok(/space_id IN \(\?,\?\)/.test(scan), `two sections, by id: ${scan}`);
  assert.deepEqual(paths(await search(alice, "first deal")), []);

  // A folder narrows it to the section it is in, and to what is shared beneath it.
  const inDir = (dir) => `&dir=${encodeURIComponent(dir)}`;
  assert.deepEqual(paths(await search(pat, "cove", inDir("My files"))), ["My files/notes/idea"]);
  assert.deepEqual(paths(await search(pat, "cove", "&dir=Library/Shared")), ["Library/Shared/harbour"]);
  assert.deepEqual(paths(await search(pat, "cove", "&dir=library")), ["Library/Shared/harbour"], "Library is a section like the others");
  assert.deepEqual(paths(await search(pat, "deal", inDir("My files"))), ["My files/Deals/q3"], "what Pat shared from his My files is in it");
  assert.deepEqual(paths(await search(pat, "deal", inDir("my files/notes"))), [], "and in no other folder of it");
  assert.deepEqual(paths(await search(pat, "deal", inDir("Shared with me"))), ["Shared with me/Deals/q4"]);
  assert.deepEqual(paths(await search(pat, "deal", inDir("shared with me/deals"))), ["Shared with me/Deals/q4"]);
  assert.deepEqual(paths(await search(pat, "deal")), ["My files/Deals/q3", "Shared with me/Deals/q4"]);
  assert.deepEqual(paths(await search(quinn, "deal")), ["My files/Deals/q4", "Shared with me/Deals/q3"], "the same two, from where Quinn stands");
  assert.equal((await pat(searchUrl("deal", inDir("Shared with me/Nobodys")))).status, 404);

  // What an agent writes is mirrored in the request that wrote it — in the
  // mirror of the section it wrote to.
  assert.equal((await put(pat, "My files/notes/tide", "# Tide\n\nHigh water at noon.\n")).status, 201);
  assert.equal(mirrorAt(privateOf(PAT)), seqNow(privateOf(PAT)));
  db.queries.length = 0;
  assert.deepEqual(paths(await pat(searchUrl("high water"))), ["My files/notes/tide"]);
  assert.ok(!db.queries.some((sql) => /INTO search_text/.test(sql)), "the search had nothing to catch up");
});

await test("sections: a move between sections writes where it goes first and leaves a tombstone that says where it went — comments and its public address go with it", async () => {
  const [pat, quinn] = [as(PAT_BOT), as(QUINN_BOT)];
  const mine = privateOf(PAT);
  const move = (api, body) => api("/api/agent/move", { method: "POST", body });

  // Inside one section a move is the move it always was.
  const within = await move(pat, { from: "My files/notes/tide", to: "My files/tides/noon" });
  assert.equal(within.status, 200, within.text);
  assert.deepEqual(within.json, { kind: "document", from: "My files/notes/tide", to: "My files/tides/noon", files: 1, links: NO_LINKS });
  assert.ok(pathsOf(spaceManifest(mine)).includes("tides/noon.md"));

  // My files → Library. Published first, so the address has something to keep.
  assert.equal((await pat("/api/agent/pages", { method: "PUT", body: { path: "My files/notes/idea", slug: "the-cove" } })).status, 201);
  const [oldFid] = entryAt(spaceManifest(mine), "notes/idea.md");
  const dry = await move(pat, { from: "My files/notes/idea", to: "Library/Shared/", dryRun: true });
  assert.equal(dry.status, 200, dry.text);
  assert.deepEqual(dry.json, { kind: "document", from: "My files/notes/idea", to: "Library/Shared/idea", files: 2, links: NO_LINKS, moved: false });
  assert.ok(pathsOf(spaceManifest(mine)).includes("notes/idea.md") && !pathsOf(storedManifest()).includes("Shared/idea.md"), "a dry run moved nothing");

  const out = await move(pat, { from: "My files/notes/idea", to: "Library/Shared/" });
  assert.equal(out.status, 200, out.text);
  assert.deepEqual(out.json, { kind: "document", from: "My files/notes/idea", to: "Library/Shared/idea", files: 2, links: NO_LINKS });
  const shared = storedManifest();
  assert.ok(pathsOf(shared).includes("Shared/idea.md") && pathsOf(shared).includes("Shared/idea.meta.jsonl"), "the note and its comments");
  const [newFid, landed] = entryAt(shared, "Shared/idea.md");
  assert.equal(newFid, oldFid, "the id it had, so every link to it still finds it");
  assert.equal(landed.rev, 1);
  assert.equal(landed.by, PAT_BOT.id);
  assert.ok(textAt("Shared/idea.md").includes("{==quiet cove==}"), "the same bytes");
  assert.equal((await pat(commentsUrl("Library/Shared/idea"))).json.threads.length, 1, "its thread came with it");
  const left = spaceManifest(mine);
  assert.ok(!pathsOf(left).includes("notes/idea.md") && !pathsOf(left).includes("notes/idea.meta.jsonl"));
  assert.equal(left.tombstones[oldFid].to, "", "the tombstone says it went to Library, the shared section — a Mac in both moves its copy");
  assert.equal(left.tombstones[oldFid].path, "notes/idea.md");
  // The page: out of My files' map, into Library's, at the same address.
  assert.deepEqual(Object.keys(left.public), []);
  assert.equal(shared.public["the-cove"].file, newFid, "the same address, on the note's id");
  assert.equal(db.value("SELECT space_id FROM pages WHERE slug = 'the-cove'"), "");
  const page = await pub("/the-cove");
  assert.equal(page.status, 200, "and it answers from where the note is now");
  assert.ok(page.text.includes("A quiet"));

  // Library → a shared folder: `to` is that share's id, and the people it
  // is shared with find the note there.
  const [planFid] = entryAt(storedManifest(), "Shared/plan.md");
  const into = await move(pat, { from: "Library/Shared/plan", to: "My files/Deals" });
  assert.equal(into.status, 200, into.text);
  assert.equal(into.json.to, "My files/Deals/plan", "a section's own folder means into it, slash or not");
  assert.equal(storedManifest().tombstones[planFid].to, DEALS.id);
  assert.deepEqual(pathsOf(spaceManifest(DEALS.id)), ["plan.md", "q3.md"]);
  assert.equal((await quinn(docUrl("Shared with me/Deals/plan"))).text, "# Plan\n\nThe harbour plan.\n");
  // The page Alice's agent gave it went along, into a section she cannot see.
  assert.equal(db.value("SELECT space_id FROM pages WHERE slug = 'the-plan'"), DEALS.id);
  assert.equal((await pub("/the-plan")).status, 200);

  // One shared folder to another, renamed on the way.
  const across = await move(pat, { from: "My files/Deals/q3", to: "Shared with me/Deals/archive/third" });
  assert.equal(across.status, 200, across.text);
  assert.deepEqual(pathsOf(spaceManifest(DEALS_QUINN.id)), ["archive/third.md", "q4.md"]);
  assert.equal(Object.values(spaceManifest(DEALS.id).tombstones).find((t) => t.path === "q3.md").to, DEALS_QUINN.id);

  // A folder moves whole, each file under the same name.
  await put(pat, "My files/trip/a", "# A\n");
  await put(pat, "My files/trip/b", "# B\n");
  const folder = await move(pat, { from: "My files/trip", to: "Library/Shared/Trips/2026" });
  assert.equal(folder.status, 200, folder.text);
  assert.deepEqual(folder.json, { kind: "folder", from: "My files/trip", to: "Library/Shared/Trips/2026", files: 2, links: NO_LINKS });
  assert.ok(["Shared/Trips/2026/a.md", "Shared/Trips/2026/b.md"].every((x) => pathsOf(storedManifest()).includes(x)));

  // Library is a section like the others: its own folder means into it, at
  // the top of what the shared manifest stores, and out of it a path says where.
  const toLibrary = await move(pat, { from: "My files/tides/noon", to: "Library/" });
  assert.equal(toLibrary.status, 200, toLibrary.text);
  assert.deepEqual(toLibrary.json, { kind: "document", from: "My files/tides/noon", to: "Library/noon", files: 1, links: NO_LINKS });
  const [noonFid] = entryAt(storedManifest(), "noon.md");
  assert.ok(noonFid, "stored as the shared manifest has its paths");
  const fromLibrary = await move(pat, { from: "library/NOON", to: "My files/tides/" });
  assert.deepEqual(fromLibrary.json, { kind: "document", from: "Library/noon", to: "My files/tides/noon", files: 1, links: NO_LINKS });
  assert.equal(storedManifest().tombstones[noonFid].to, mine, "the tombstone says where it went");
  const back = spaceManifest(mine);
  assert.equal(back.files[noonFid]?.path, "tides/noon.md", "back where it was, under the id it always had");
  assert.equal(back.tombstones[noonFid], undefined, "and the tombstone its first move left there is gone");

  // What does not move.
  const refused = async (body, status, pattern) => {
    const res = await move(pat, body);
    assert.equal(res.status, status, `${JSON.stringify(body)}: ${res.text}`);
    assert.ok(pattern.test(res.json.error), res.json.error);
  };
  await refused({ from: "My files", to: "Library/Shared/everything" }, 400, /a section of this workspace, not a folder to move/);
  await refused({ from: "Library/", to: "My files/Library" }, 400, /^Library is a section of this workspace, not a folder to move/);
  await refused({ from: "Shared/idea", to: "My files/idea" }, 400, /^Shared\/idea is in no section\. Say which: Library\/Shared\/idea \(everyone\)/);
  await refused({ from: "My files/tides/noon", to: "Elsewhere/noon" }, 400, /^Elsewhere\/noon is in no section/);
  await refused({ from: "Library/Shared/idea", to: "Shared with me/" }, 400, /holds what others shared and nothing else/);
  await refused({ from: "Library/Shared/idea", to: "Shared with me/Nobodys/idea" }, 404, /nothing called "Nobodys" is shared/);
  await refused({ from: "My files/nothing", to: "Library/Shared/x" }, 404, /there is nothing at/);
  await refused({ from: "Library/Shared/idea", to: "My files/Deals/plan" }, 409, /"My files\/Deals\/plan.md" is already there/);
  for (let i = 0; i < 17; i += 1) await put(pat, `My files/many/n${String(i).padStart(2, "0")}`, `# ${i}\n`);
  await refused({ from: "My files/many", to: "Library/Shared/many" }, 400, /17 files, and 16 move between sections at a time/);
  assert.ok(!pathsOf(storedManifest()).some((x) => x.startsWith("Shared/many/")), "and nothing of it was written");
  // A reader's agent moves nothing anywhere.
  const reader = as(await addAgentFor(PAT.token, "Pat's second reader", []));
  assert.equal((await move(reader, { from: "Library/Shared/idea", to: "My files/idea" })).status, 403);
});

/** The database, with Cloudflare stopping the request at the `nth` change
 *  to section `space` from now on: the change is never stored, and the
 *  request is never answered — as one cut off past its CPU limit. */
function cutAt(space, nth = 1) {
  let seen = 0;
  const DB = {
    prepare: (sql) => db.prepare(sql),
    exec: (sql) => db.exec(sql),
    batch: async (statements) => {
      const moves = statements.some((st) => /^\s*UPDATE sections SET seq = seq \+ 1/.test(st.sql) && st.params[0] === space);
      if (moves && ++seen === nth) throw new Error("exceededCpu");
      return db.batch(statements);
    },
  };
  return { ...env, DB };
}

await test("cut-offs: a change Cloudflare stopped once it had landed, sent again by whoever made it, is answered as it was — a move from where it went, with its links, a move between sections from the write it stopped at, a write of what is stored, a comment said once", async () => {
  const pat = as(PAT_BOT);
  const mine = privateOf(PAT);
  const move = (body, opts = {}) => pat("/api/agent/move", { method: "POST", body, headers: AGAIN, ...opts });
  const sent = async (res) => {
    try {
      return await res;
    } catch {
      return { status: "cut off" };
    }
  };

  // Within a section: one write, and its links after it.
  await put(pat, "My files/again/one", "# One\n");
  await put(pat, "My files/again/linker", "# Linker\n\nSee [one](one.md).\n");
  const first = await move({ from: "My files/again/one", to: "My files/again/two" }, { headers: {} });
  assert.equal(first.status, 200, first.text);
  assert.equal(first.json.links.rewritten, 1);
  const seq = spaceManifest(mine).seq;
  const again = await move({ from: "My files/again/one", to: "My files/again/two" });
  assert.equal(again.status, 200, again.text);
  assert.deepEqual(again.json, { ...first.json, links: NO_LINKS }, "the move's own answer, and nothing left of its links");
  assert.equal(spaceManifest(mine).seq, seq, "nothing written");
  assert.equal((await move({ from: "My files/again/one", to: "My files/again/two" }, { headers: {} })).status, 404, "asked anew, nothing is there to move");
  assert.equal((await move({ from: "My files/again/one", to: "My files/again/three" })).status, 404, "a move somewhere else is not the same move");
  assert.equal((await move({ from: "My files/again/one", to: "My files/again/two", dryRun: true })).status, 404, "nor is a dry run");
  const another = as(await addAgentFor(PAT.token, "Pat's other bot", ["edit"]));
  assert.equal((await another("/api/agent/move", { method: "POST", body: { from: "My files/again/one", to: "My files/again/two" }, headers: AGAIN })).status, 404, "nor anybody else's");

  // Between sections, stopped after it landed where it goes and before it
  // left where it was: sent again, it goes on from there.
  await put(pat, "My files/again/far", "# Far\n");
  const [farFid] = entryAt(spaceManifest(mine), "again/far.md");
  const cut = await sent(move({ from: "My files/again/far", to: "Library/Again/far" }, { bindings: cutAt(mine) }));
  assert.notEqual(cut.status, 200);
  assert.ok(entryAt(storedManifest(), "Again/far.md") && entryAt(spaceManifest(mine), "again/far.md"), "in both places");
  const went = await move({ from: "My files/again/far", to: "Library/Again/far" });
  assert.equal(went.status, 200, went.text);
  assert.deepEqual(went.json, { kind: "document", from: "My files/again/far", to: "Library/Again/far", files: 1, links: NO_LINKS });
  assert.equal(entryAt(storedManifest(), "Again/far.md")[0], farFid, "landed once, by its own id");
  assert.equal(Object.values(storedManifest().files).filter((f) => f.path.startsWith("Again/far")).length, 1);
  assert.equal(entryAt(spaceManifest(mine), "again/far.md"), undefined, "and gone from where it was");

  // Stopped after it left where it was and before its page was carried:
  // the page is put where it went when the move is sent again.
  await put(pat, "My files/again/paged", "# Paged\n");
  assert.equal((await pat("/api/agent/pages", { method: "PUT", body: { path: "My files/again/paged", slug: "cut-short" } })).status, 201);
  const [pagedFid] = entryAt(spaceManifest(mine), "again/paged.md");
  const cutLater = await sent(move({ from: "My files/again/paged", to: "Library/Again/paged" }, { bindings: cutAt("", 2) }));
  assert.notEqual(cutLater.status, 200);
  assert.equal(storedManifest().public["cut-short"], undefined, "the page is in neither section");
  assert.equal(spaceManifest(mine).public?.["cut-short"], undefined);
  const paged = await move({ from: "My files/again/paged", to: "Library/Again/paged" });
  assert.equal(paged.status, 200, paged.text);
  assert.equal(paged.json.to, "Library/Again/paged");
  assert.equal(storedManifest().public["cut-short"]?.file, pagedFid, "the page is where its note is");
  assert.equal((await pub("/cut-short")).status, 200);

  // A write sent again over the revision it was made over: what it sends is
  // what is stored, so it writes over nothing.
  const read = await pat(docUrl("Library/Again/far"));
  const rev = read.headers.get("x-doklin-rev");
  const wrote = await pat(docUrl("Library/Again/far"), { method: "PUT", body: "# Far\n\nFurther.\n", headers: { "if-rev": rev } });
  assert.equal(wrote.status, 200, wrote.text);
  const rewrote = await pat(docUrl("Library/Again/far"), { method: "PUT", body: "# Far\n\nFurther.\n", headers: { "if-rev": rev } });
  assert.equal(rewrote.status, 200, rewrote.text);
  assert.deepEqual([rewrote.json.rev, rewrote.json.unchanged], [wrote.json.rev, true]);
  const stale = await pat(docUrl("Library/Again/far"), { method: "PUT", body: "# Far\n\nElsewhere.\n", headers: { "if-rev": rev } });
  assert.equal(stale.status, 409, "anything else over that revision is refused, as ever");
  const created = await pat(docUrl("Library/Again/fresh"), { method: "PUT", body: "# Fresh\n", headers: { "if-rev": "*" } });
  assert.equal(created.status, 201);
  const createdAgain = await pat(docUrl("Library/Again/fresh"), { method: "PUT", body: "# Fresh\n", headers: { "if-rev": "*" } });
  assert.deepEqual([createdAgain.status, createdAgain.json.unchanged], [200, true], "nor is one that had to be new");

  // A comment, and a reply, sent again: said once.
  const comment = (body, headers = AGAIN) => pat("/api/agent/comments", { method: "POST", body, headers });
  const started = await comment({ path: "Library/Again/far", on: "Further", body: "Further than what?" }, {});
  assert.equal(started.status, 201, started.text);
  const startedAgain = await comment({ path: "Library/Again/far", on: "Further", body: "Further than what?" });
  assert.equal(startedAgain.status, 200, startedAgain.text);
  assert.deepEqual([startedAgain.json.thread, startedAgain.json.on, startedAgain.json.line], [started.json.thread, "Further", started.json.line]);
  const replied = await comment({ path: "Library/Again/far", thread: started.json.thread, body: "Than the shore." }, {});
  const repliedAgain = await comment({ path: "Library/Again/far", thread: started.json.thread, body: "Than the shore." });
  assert.deepEqual([replied.json.comments, repliedAgain.json.comments], [2, 2]);
  const threads = (await pat(commentsUrl("Library/Again/far"))).json.threads;
  assert.deepEqual(threads.map((t) => t.comments.map((c) => c.body)), [["Further than what?", "Than the shore."]]);
  const otherWords = await comment({ path: "Library/Again/far", thread: started.json.thread, body: "And back." });
  assert.equal(otherWords.json.comments, 3, "other words are another comment");
  const anew = await comment({ path: "Library/Again/far", thread: started.json.thread, body: "And back." }, {});
  assert.equal(anew.json.comments, 4, "the same words said anew are said again");
});

await test("sections: something shared is where it sits — a shared document is reached where its owner keeps it, and under Shared with me by the people it is shared with; an agent renames it and moves it inside its section, and does not delete it or move it anywhere else; many sections are read a page at a time", async () => {
  const [pat, quinn] = [as(PAT_BOT), as(QUINN_BOT)];
  const mine = privateOf(PAT);
  const move = (api, body) => api("/api/agent/move", { method: "POST", body });
  const ls = async (api, dir = "", more = "") => (await api(`/api/agent/tree?dir=${encodeURIComponent(dir)}${more}`)).json;
  const search = async (api, q, more = "") => {
    for (let round = 0; round < 8; round += 1) {
      const res = await api(searchUrl(q, more));
      if (res.status !== 202) return res;
    }
    throw new Error("the search never finished indexing");
  };
  const forecast = "# Forecast\n\nRain on the regatta.\n";
  assert.equal((await put(pat, "My files/plans/Forecast", forecast)).status, 201);
  assert.equal((await put(pat, "My files/plans/budget", "# Budget\n")).status, 201);
  const [fid] = entryAt(spaceManifest(mine), "plans/Forecast.md");

  // Pat shares the one document with Quinn, from his Mac: it leaves My files' manifest for a section of its own.
  const doc = await shareFromMine(PAT, "d-pat", { path: "plans/Forecast", kind: "document", members: [QUINN.member.id] });
  assert.deepEqual(pathsOf(spaceManifest(doc.id)), ["Forecast.md"]);
  assert.deepEqual(pathsOf(spaceManifest(mine)).filter((x) => x.startsWith("plans/")), ["plans/budget.md"]);

  // For Pat it is where it was: the path reaches it in the section it is now in.
  const read = await pat(docUrl("My files/plans/Forecast"));
  assert.equal(read.text, forecast);
  assert.equal(decodeURIComponent(read.headers.get("x-doklin-path")), "My files/plans/Forecast");
  assert.equal((await pat(docUrl("my files/PLANS/forecast.md", "", "&info=1"))).json.linkTo.space, doc.id);
  // For Quinn it is under Shared with me, by its own name — and nowhere in a folder of Pat's.
  assert.equal((await quinn(docUrl("Shared with me/Forecast"))).text, forecast);
  assert.equal((await quinn(docUrl("Shared with me/Forecast.md", "", "&info=1"))).json.path, "Shared with me/Forecast");
  assert.equal((await quinn(docUrl("My files/plans/Forecast"))).status, 404);
  // A link from before it was shared still finds it: the section it left says where it went.
  const ws = JSON.parse(fake.store.get("workspace.json").bytes.toString("utf8")).id;
  assert.deepEqual((await pat(`/api/agent/find?workspace=${ws}&space=${mine}&file=${fid}`)).json, { path: "My files/plans/Forecast" });
  assert.deepEqual((await quinn(`/api/agent/find?workspace=${ws}&space=${mine}&file=${fid}`)).json, { path: "Shared with me/Forecast" });

  // A listing says it is there, and shared, without opening its section; --deep opens it.
  assert.deepEqual(
    (await ls(pat, "My files/plans")).documents.map((d) => [d.path, d.shared === true, d.md !== undefined]),
    [["My files/plans/budget", false, true], ["My files/plans/Forecast", true, false]],
  );
  assert.deepEqual(
    (await ls(pat, "My files/plans", "&deep=1")).documents.map((d) => [d.path, d.md?.file]),
    [["My files/plans/budget", "budget.md"], ["My files/plans/Forecast", "Forecast.md"]],
  );
  const hers = await ls(quinn, "Shared with me");
  assert.deepEqual([hers.folders, hers.documents], [["Shared with me/Deals"], [{ path: "Shared with me/Forecast", shared: true }]]);

  // Whoever is on it changes it, and what is made beside it later is part of it: an html version, its comments.
  assert.equal((await put(quinn, "Shared with me/Forecast.html", "<p>Rain on the regatta.</p>")).status, 201);
  const said = await quinn("/api/agent/comments", { method: "POST", body: { path: "Shared with me/Forecast", on: "regatta", body: "Which day?" } });
  assert.equal(said.status, 201, said.text);
  assert.deepEqual(pathsOf(spaceManifest(doc.id)), ["Forecast.html", "Forecast.md", "Forecast.meta.jsonl"]);
  assert.equal((await pat(commentsUrl("My files/plans/Forecast"))).json.threads.length, 1, "Pat reads Quinn's thread where he keeps the note");
  // A search finds it for each by the path they know it by.
  assert.deepEqual((await search(pat, "regatta")).json.results.map((r) => r.path), ["My files/plans/Forecast"]);
  assert.deepEqual((await search(quinn, "regatta")).json.results.map((r) => r.path), ["Shared with me/Forecast"]);
  assert.deepEqual((await search(pat, "regatta", `&dir=${encodeURIComponent("My files/plans")}`)).json.results.map((r) => r.path), ["My files/plans/Forecast"]);

  // Renamed by the person it is shared with: the same share, called what its file is called.
  const renamed = await move(quinn, { from: "Shared with me/Forecast", to: "Shared with me/Outlook" });
  assert.equal(renamed.status, 200, renamed.text);
  assert.deepEqual(renamed.json, { kind: "document", from: "Shared with me/Forecast", to: "Shared with me/Outlook", shared: true });
  assert.deepEqual(pathsOf(spaceManifest(doc.id)), ["Outlook.html", "Outlook.md", "Outlook.meta.jsonl"]);
  assert.equal(db.value("SELECT name FROM spaces WHERE id = ?", doc.id), "Outlook");
  assert.equal((await pat(docUrl("My files/plans/Outlook"))).status, 200, "for Pat too, where it sits");
  assert.equal((await move(quinn, { from: "Shared with me/Outlook", to: "Shared with me/Outlook", dryRun: true })).json.moved, false);

  // Moved by its owner inside My files: where it sits is My files' own to say, and nothing of the share changes.
  const shareEtag = seqNow(doc.id);
  const moved = await move(pat, { from: "My files/plans/Outlook", to: "My files/archive/" });
  assert.equal(moved.status, 200, moved.text);
  assert.deepEqual(moved.json, { kind: "document", from: "My files/plans/Outlook", to: "My files/archive/Outlook", shared: true });
  assert.deepEqual(spaceManifest(mine).mounts[doc.id], { dir: "archive", rev: 2, by: PAT_BOT.id, was: "plans/Forecast" });
  assert.equal(seqNow(doc.id), shareEtag);
  assert.equal((await pat(docUrl("My files/archive/Outlook"))).status, 200);
  assert.equal((await pat(docUrl("My files/plans/Outlook"))).status, 404);
  assert.equal((await quinn(docUrl("Shared with me/Outlook"))).status, 200, "the people it is shared with see no move");
  assert.ok((await ls(pat, "My files")).folders.includes("My files/archive"), "a folder that holds only what is shared is a folder");
  // A folder that holds it moves with it.
  assert.equal((await put(pat, "My files/archive/old", "# Old\n")).status, 201);
  const folder = await move(pat, { from: "My files/archive", to: "My files/attic" });
  assert.equal(folder.status, 200, folder.text);
  assert.deepEqual([spaceManifest(mine).mounts[doc.id].dir, spaceManifest(mine).mounts[doc.id].rev], ["attic", 3]);
  assert.equal((await pat(docUrl("My files/attic/Outlook"))).status, 200);

  // What an agent does not do: delete something shared, or move it — or a folder that holds it — to where other people open it.
  const refused = async (res, said) => {
    assert.equal(res.status, 409, res.text);
    assert.equal(res.json.code, "shared");
    assert.match(res.json.error, said);
  };
  await refused(await pat(docUrl("My files/attic/Outlook"), { method: "DELETE" }), /does not delete something shared/);
  await refused(await quinn(docUrl("Shared with me/Outlook"), { method: "DELETE" }), /Its person deletes it, or leaves it, in Doklin/);
  await refused(await move(pat, { from: "My files/attic/Outlook", to: "Library/Shared/" }), /changes who can open it/);
  await refused(await move(pat, { from: "My files/attic/Outlook", to: "My files/Deals/" }), /changes who can open it/);
  await refused(await move(quinn, { from: "Shared with me/Outlook", to: "My files/Outlook" }), /changes who can open it/);
  await refused(await move(pat, { from: "My files/attic", to: "Library/Shared/attic" }), /holds something shared/);
  await refused(await move(pat, { from: "My files/Deals", to: "Library/Shared/Deals" }), /changes who can open it/);
  assert.deepEqual(pathsOf(spaceManifest(doc.id)), ["Outlook.html", "Outlook.md", "Outlook.meta.jsonl"], "none of it was done");
  // One of its two versions is not the document.
  assert.equal((await quinn(docUrl("Shared with me/Outlook", "html"), { method: "DELETE" })).status, 200);

  // A shared folder is renamed and moved the same way: its name is the share's own.
  const called = await move(pat, { from: "My files/Deals", to: "My files/attic/Deals 2026" });
  assert.equal(called.status, 200, called.text);
  assert.deepEqual(called.json, { kind: "folder", from: "My files/Deals", to: "My files/attic/Deals 2026", shared: true });
  assert.equal(db.value("SELECT name FROM spaces WHERE id = ?", DEALS.id), "Deals 2026");
  assert.equal(spaceManifest(mine).mounts[DEALS.id].dir, "attic");
  assert.equal((await pat(docUrl("My files/attic/Deals 2026/plan"))).status, 200);
  assert.equal((await quinn(docUrl("Shared with me/Deals 2026/plan"))).status, 200);
  // Somebody it is shared with renames it, and does not move it: there is nowhere of theirs it sits.
  await refused(await move(quinn, { from: "Shared with me/Deals 2026", to: "My files/Deals 2026" }), /changes who can open it/);
  assert.equal((await move(quinn, { from: "Shared with me/Deals 2026", to: "Shared with me/Deals" })).status, 200);
  assert.equal((await move(pat, { from: "My files/attic/Deals", to: "My files/" })).status, 200, "and back to the top of My files, for the tests below");
  assert.equal((await pat(docUrl("My files/Deals/plan"))).status, 200);

  // Two documents of one name shared with one person: the second is told apart by whose it is.
  const alice = as(ALICE_BOT);
  assert.equal((await put(alice, "My files/Outlook", "# Alice's outlook\n")).status, 201);
  const twin = await shareFromMine({ token: MEMBER, member: { id: ALICE.id } }, DEVICE, { path: "Outlook", kind: "document", members: [QUINN.member.id] });
  db.run("UPDATE spaces SET created_at = created_at + 1000 WHERE id = ?", twin.id);
  assert.deepEqual((await ls(quinn, "Shared with me")).documents.map((d) => d.path), ["Shared with me/Outlook", `Shared with me/Outlook (${ALICE.name})`]);
  assert.equal((await quinn(docUrl(`Shared with me/Outlook (${ALICE.name})`))).text, "# Alice's outlook\n");
  assert.equal((await put(quinn, `Shared with me/Outlook (${ALICE.name})`, "# Alice's outlook, by Quinn\n", "&force=1")).status, 200);
  assert.deepEqual(pathsOf(spaceManifest(twin.id)), ["Outlook.md"], "written under the name it is stored by");
  assert.equal((await call(`/api/spaces/${twin.id}`, { method: "DELETE", token: MEMBER })).json.kept, true);

  // More sections than one request opens: a deep listing and a search say `next`, and are asked again from there.
  const many = [];
  for (let i = 0; i < 12; i += 1) many.push(await shareFromMine(PAT, "d-pat", { path: `many/n${String(i).padStart(2, "0")}`, kind: "document" }));
  const first = await ls(pat, "My files/many", "&deep=1");
  // The cursor counts sections in 2³² (agentDocs.ts, SECTION_SPAN): the tenth, from its first file.
  assert.equal(first.next, 9 * 2 ** 32, "nine sections a request: My files, and eight of what is shared from it");
  const rest = await ls(pat, "My files/many", `&deep=1&after=${first.next}`);
  assert.equal(rest.next, undefined);
  assert.deepEqual(
    [...first.documents, ...rest.documents].map((d) => d.path).sort(),
    Array.from({ length: 17 }, (_, i) => `My files/many/n${String(i).padStart(2, "0")}`),
    "between them, every note of the folder — shared or not",
  );
  assert.equal((await ls(pat, "My files/many")).documents.filter((d) => d.shared).length, 12, "not deep, it opens none of them");
  const found = [];
  for (let after = 0; after !== undefined; ) {
    const page = (await search(pat, "#", `&dir=${encodeURIComponent("My files/many")}&limit=30${after ? `&after=${after}` : ""}`)).json;
    found.push(...page.results.map((r) => r.path));
    after = page.next;
  }
  assert.equal(new Set(found).size, 17, "a search pages through them the same way");
  for (const one of many) assert.equal((await call(`/api/spaces/${one.id}`, { method: "DELETE", token: PAT.token, device: "d-pat" })).json.kept, true);

  // A shared document that never got its document — the Mac sharing it never finished — is erased a day on.
  const stub = (await share(PAT.token, { name: "Never filled", kind: "document" })).json.space;
  const sweep = async () => {
    const log = console.log;
    console.log = () => {};
    try {
      await worker.scheduled({ cron: "17 3 * * *", scheduledTime: Date.now() }, env, { waitUntil() {} });
    } finally {
      console.log = log;
    }
  };
  await sweep();
  assert.equal(db.value("SELECT COUNT(*) FROM spaces WHERE id = ?", stub.id), 1, "made today, it may yet be filled");
  db.run("UPDATE spaces SET created_at = created_at - ? WHERE id IN (?, ?)", 2 * DAY, stub.id, doc.id);
  await sweep();
  assert.equal(db.value("SELECT COUNT(*) FROM spaces WHERE id = ?", stub.id), 0);
  assert.ok(!sectionExists(stub.id));
  assert.equal(db.value("SELECT COUNT(*) FROM spaces WHERE id = ?", doc.id), 1, "one that holds its document is left alone, however old");
});

await test("find: a link's ids lead an agent to the path its person names — and every page it cannot open is one answer", async () => {
  const [pat, quinn, alice] = [as(PAT_BOT), as(QUINN_BOT), as(ALICE_BOT)];
  const ws = JSON.parse(fake.store.get("workspace.json").bytes.toString("utf8")).id;
  const find = (api, file, space = "", workspace = ws) =>
    api(`/api/agent/find?workspace=${workspace}&space=${space}&file=${file}`);
  assert.equal((await put(pat, "Library/Linked/shared", "# Shared\n")).status, 201);
  assert.equal((await put(pat, "My files/Deals/linked", "# Deal\n")).status, 201);
  assert.equal((await put(pat, "My files/linked", "# Mine\n")).status, 201);
  const [shared] = entryAt(storedManifest(), "Linked/shared.md");
  const [deal] = entryAt(spaceManifest(DEALS.id), "linked.md");
  const [mine] = entryAt(spaceManifest(privateOf(PAT)), "linked.md");

  // What a link names is in a document's info, and leads back to it.
  const linkTo = async (api, path) => (await api(docUrl(path, "", "&info=1"))).json.linkTo;
  assert.deepEqual(await linkTo(alice, "Library/Linked/shared"), { workspace: ws, space: "", file: shared });
  assert.deepEqual(await linkTo(quinn, "Shared with me/Deals/linked"), { workspace: ws, space: DEALS.id, file: deal });
  assert.deepEqual(await linkTo(pat, "My files/linked"), { workspace: ws, space: privateOf(PAT), file: mine });
  for (const [api, path] of [[alice, "Library/Linked/shared"], [quinn, "Shared with me/Deals/linked"], [pat, "My files/Deals/linked"], [pat, "My files/linked"]]) {
    const { space, file } = await linkTo(api, path);
    assert.deepEqual((await find(api, file, space)).json, { path }, `${path} round-trips`);
  }
  // The file people open: the markdown when there is one, else the html.
  assert.equal((await put(pat, "Library/Linked/shared.html", "<p>Shared</p>")).status, 201);
  assert.equal((await linkTo(pat, "Library/Linked/shared.html")).file, shared, "named by its html, it is still the markdown's");
  assert.equal((await put(pat, "Library/Linked/page.html", "<p>Page</p>")).status, 201);
  assert.equal((await linkTo(pat, "Library/Linked/page")).file, entryAt(storedManifest(), "Linked/page.html")[0]);

  // A document as the tree names it, in the section the link says.
  assert.deepEqual((await find(alice, shared)).json, { path: "Library/Linked/shared" });
  assert.deepEqual((await find(quinn, deal, DEALS.id)).json, { path: "Shared with me/Deals/linked" }, "as the person asking names it");
  assert.deepEqual((await find(pat, deal, DEALS.id)).json, { path: "My files/Deals/linked" });
  assert.deepEqual((await find(pat, mine, privateOf(PAT))).json, { path: "My files/linked" });
  // A rename keeps the link.
  const moved = await pat("/api/agent/move", { method: "POST", body: { from: "Library/Linked/shared", to: "Library/Linked/renamed" } });
  assert.equal(moved.status, 200, moved.text);
  assert.equal((await find(alice, shared)).json.path, "Library/Linked/renamed");

  // An id is looked for in every section its person can open, the one the
  // link names first: a link that names the wrong one still finds its file.
  assert.deepEqual((await find(pat, deal)).json, { path: "My files/Deals/linked" });

  // Somebody else's section, a page gone, a page never made and another
  // workspace: one answer, which names none of them.
  const refused = [
    await find(alice, deal, DEALS.id),
    await find(alice, deal),
    await find(quinn, mine, privateOf(PAT)),
    await find(pat, "f-000000000000"),
    await find(pat, shared, "", "w-000000000000"),
  ];
  assert.deepEqual(refused.map((r) => r.status), [404, 404, 404, 404, 404]);
  assert.equal(new Set(refused.map((r) => r.json.error)).size, 1, "all said alike");
  assert.ok(!refused[0].json.error.includes("Deals"));

  // A move to another section keeps the id, so the link from before it
  // finds the file where it went — for whoever can open it there.
  const across = await pat("/api/agent/move", { method: "POST", body: { from: "Library/Linked/renamed", to: "My files/Deals/" } });
  assert.equal(across.status, 200, across.text);
  assert.deepEqual((await find(quinn, shared)).json, { path: "Shared with me/Deals/renamed" });
  assert.equal((await find(alice, shared)).status, 404, "Deals is not shared with Alice");
  assert.equal((await pat(docUrl("My files/Deals/renamed"), { method: "DELETE" })).status, 200);
  assert.equal((await find(quinn, shared)).status, 404, "deleted, it is found nowhere");

  // What is not an id is a usage mistake, not a missing page.
  assert.equal((await find(pat, "../plan")).status, 400);
  assert.equal((await find(pat, shared, "Deals")).status, 400);
  assert.equal((await pat(`/api/agent/find?file=${shared}`)).status, 400, "a link always names its workspace");
});

/* ---------- The document API: links between documents ---------- */

/** A note's link records, from its sidecar in a section's bucket. */
const linkRecordsOf = (text) =>
  recordsOf(text)
    .filter((r) => r.t === "link")
    .map(({ id, file }) => ({ id, file }))
    .sort((a, b) => (a.id < b.id ? -1 : 1));
const linksUrl = (p, more = "") => `/api/agent/links?path=${encodeURIComponent(p)}${more}`;

await test("links: an agent's write gives each link to a document its record — its own by its path, in any section its person can open — and a read shows each where its document is now, as its person can open it", async () => {
  const [pat, alice] = [as(PAT_BOT), as(ALICE_BOT)];
  for (const [p, text] of [
    ["Library/Links/goal", "# Goal\n"],
    ["My files/Deals/deal", "# Deal\n"],
    ["My files/mine", "# Mine\n"],
  ]) {
    const made = await put(pat, p, text);
    assert.equal(made.status, 201, `${p}: ${made.text}`);
  }
  const [target] = entryAt(storedManifest(), "Links/goal.md");
  const [deal] = entryAt(spaceManifest(DEALS.id), "deal.md");
  const [mine] = entryAt(spaceManifest(privateOf(PAT)), "mine.md");

  const hub =
    "# Hub\n\nSee [goal](goal.md), [the deal](<../../My files/Deals/deal.md>), [mine](<../../My files/mine.md>),\n" +
    "[nowhere](gone.md), [the web](https://example.com/) and [this](#hub).\n";
  const wrote = await put(pat, "Library/Links/hub", hub);
  assert.equal(wrote.status, 201, wrote.text);
  assert.equal(textAt("Links/hub.md"), hub, "the text is stored as it was sent");
  assert.deepEqual(
    linkRecordsOf(textAt("Links/hub.meta.jsonl")),
    [
      { id: "../../My files/Deals/deal.md", file: deal },
      { id: "../../My files/mine.md", file: mine },
      { id: "goal.md", file: target },
    ],
    "a record for each link to a document Pat can open, whatever its section; none for one that opens nothing, the web or a heading",
  );

  // Renamed and moved. The move writes the link into Library where its
  // document went (linkRewrite.ts); the one into Deals, from a note outside
  // it, is left as it was written. A read says where each is now, for
  // whoever can open it.
  for (const [from, to, links] of [
    ["Library/Links/goal", "Library/Other/renamed", { rewritten: 1, left: 0 }],
    ["My files/Deals/deal", "My files/Deals/deal-2", NO_LINKS],
  ]) {
    const moved = await pat("/api/agent/move", { method: "POST", body: { from, to } });
    assert.equal(moved.status, 200, moved.text);
    assert.deepEqual(moved.json.links, links, `${from}: ${moved.text}`);
  }
  const stored = hub.replace("[goal](goal.md)", "[renamed](../Other/renamed.md)");
  assert.equal(textAt("Links/hub.md"), stored, "the named link has its document's name and its path now");
  assert.deepEqual(
    linkRecordsOf(textAt("Links/hub.meta.jsonl")),
    [
      { id: "../../My files/Deals/deal.md", file: deal },
      { id: "../../My files/mine.md", file: mine },
      { id: "../Other/renamed.md", file: target },
    ],
    "and its record is under the path it is written with",
  );
  const asPat = await pat(docUrl("Library/Links/hub"));
  assert.equal(asPat.status, 200);
  assert.equal(
    asPat.text,
    "# Hub\n\nSee [renamed](../Other/renamed.md), [the deal](<../../My files/Deals/deal-2.md>), [mine](<../../My files/mine.md>),\n" +
      "[nowhere](gone.md), [the web](https://example.com/) and [this](#hub).\n",
    "a named link says its document's name now; words of the author's own stay",
  );
  assert.equal(asPat.headers.get("content-length"), null, "the length is of what was shown, not the blob");
  const asAlice = await alice(docUrl("Library/Links/hub"));
  assert.equal(
    asAlice.text,
    "# Hub\n\nSee [renamed](../Other/renamed.md), [the deal](<../../My files/Deals/deal.md>), [mine](<../../My files/mine.md>),\n" +
      "[nowhere](gone.md), [the web](https://example.com/) and [this](#hub).\n",
    "what Alice cannot open is as stored: neither its new name nor where it went",
  );
  assert.ok(!asAlice.text.includes("deal-2"));
  assert.equal((await pat(docUrl("Library/Links/hub", "", "&clean=1"))).text, asPat.text, "--clean shows them the same");
  assert.equal(textAt("Links/hub.md"), stored, "a read writes nothing");

  // Written back as read, with a line of its own: a link into Library comes
  // out where its document is now; one into Deals is stored as it was, so
  // nobody outside Deals reads where it went. Each keeps its record.
  const back = asPat.text + "\nA new line.\n";
  const rev = Number(asPat.headers.get("x-doklin-rev"));
  const again = await pat(docUrl("Library/Links/hub"), { method: "PUT", body: back, headers: { "if-rev": String(rev) } });
  assert.equal(again.status, 200, again.text);
  assert.equal(
    textAt("Links/hub.md"),
    "# Hub\n\nSee [renamed](../Other/renamed.md), [the deal](<../../My files/Deals/deal.md>), [mine](<../../My files/mine.md>),\n" +
      "[nowhere](gone.md), [the web](https://example.com/) and [this](#hub).\n\nA new line.\n",
  );
  assert.deepEqual(linkRecordsOf(textAt("Links/hub.meta.jsonl")), [
    { id: "../../My files/Deals/deal.md", file: deal },
    { id: "../../My files/mine.md", file: mine },
    { id: "../Other/renamed.md", file: target },
  ]);
  assert.equal((await pat(docUrl("Library/Links/hub"))).text, back, "and Pat reads what Pat wrote");

  // Words the agent changed are its own, wherever the link leads.
  const reworded = back.replace("[the deal](<../../My files/Deals/deal-2.md>)", "[our deal](<../../My files/Deals/deal-2.md>)");
  const rev2 = Number((await pat(docUrl("Library/Links/hub"))).headers.get("x-doklin-rev"));
  assert.equal((await pat(docUrl("Library/Links/hub"), { method: "PUT", body: reworded, headers: { "if-rev": String(rev2) } })).status, 200);
  assert.ok(textAt("Links/hub.md").includes("[our deal](<../../My files/Deals/deal.md>)"), "its words, written back where it was");

  // A dry run says what would happen and writes nothing.
  const before = seqNow();
  const dry = await pat(docUrl("Library/Links/hub", "", "&dry=1&force=1"), { method: "PUT", body: "# Hub\n\nNo links now.\n" });
  assert.equal(dry.status, 200, dry.text);
  assert.equal(seqNow(), before);
});

await test("links: a link written before records gets one by its path only into the note's own section or Library — and a write never refuses a comment that holds a link a read showed moved", async () => {
  const pat = as(PAT_BOT);
  const [hub] = entryAt(storedManifest(), "Links/hub.md");
  const [target] = entryAt(storedManifest(), "Other/renamed.md");
  const [mine] = entryAt(spaceManifest(privateOf(PAT)), "mine.md");
  await macWrite((m, putFile) => {
    putFile("Links/old.md", "# Old\n\nBack to [hub](hub.md), and [mine](<../../My files/mine.md>).\n");
    putFile("Links/marked.md", "# Marked\n\n{==See [renamed](../Other/goal.md)==}{>>#c1abcd<<} first.\n");
    putFile(
      "Links/marked.meta.jsonl",
      sidecar(
        { t: "link", id: "../Other/goal.md", file: target },
        { t: "mthread", id: "c1abcd", comments: [{ author: "Alice", at: 1757000000000, body: "Which one?" }] },
      ),
    );
  });

  const old = await pat(docUrl("Library/Links/old"));
  assert.equal((await pat(docUrl("Library/Links/old", "", "&force=1"), { method: "PUT", body: old.text + "\nEdited.\n" })).status, 200);
  assert.deepEqual(
    linkRecordsOf(textAt("Links/old.meta.jsonl")),
    [{ id: "hub.md", file: hub }],
    "into Library, by its path; into a Private from Library, by its path no longer: on another device it is another person's",
  );
  assert.ok(textAt("Links/old.md").includes("[mine](<../../My files/mine.md>)"));
  assert.ok(!linkRecordsOf(textAt("Links/old.meta.jsonl")).some((r) => r.file === mine));

  // The thread's words hold a link the read shows where it goes now; written
  // back as read, the comment is where it was, around the link as it is now.
  const marked = await pat(docUrl("Library/Links/marked"));
  assert.ok(marked.text.includes("{==See [renamed](../Other/renamed.md)==}{>>#c1abcd<<}"), marked.text);
  const kept = await pat(docUrl("Library/Links/marked", "", "&force=1"), { method: "PUT", body: marked.text.replace("first.", "first, please.") });
  assert.equal(kept.status, 200, kept.text);
  assert.equal(textAt("Links/marked.md"), "# Marked\n\n{==See [renamed](../Other/renamed.md)==}{>>#c1abcd<<} first, please.\n");
  const meta = recordsOf(textAt("Links/marked.meta.jsonl"));
  assert.deepEqual(linkRecordsOf(textAt("Links/marked.meta.jsonl")), [{ id: "../Other/renamed.md", file: target }]);
  assert.ok(meta.some((r) => r.t === "mthread" && r.id === "c1abcd"), "the thread stays in the sidecar");
  // A marker still may not be changed by hand.
  const changed = await pat(docUrl("Library/Links/marked", "", "&force=1"), { method: "PUT", body: "# Marked\n\n{==See it==}{>>#c1abcd<<} first.\n" });
  assert.equal(changed.status, 400);
  assert.equal(changed.json.code, "comments");
});

await test("links: what a document links to and what links to it — as its agent's person can open them; one they can't is said to be closed, and one they can't read is not counted", async () => {
  const [pat, alice] = [as(PAT_BOT), as(ALICE_BOT)];
  assert.equal((await put(pat, "My files/notes/ref", "# Ref\n\nAbout [renamed](../../Library/Other/renamed.md).\n")).status, 201);

  const fromPat = await pat(linksUrl("Library/Links/hub", "&from=1"));
  assert.equal(fromPat.status, 200, fromPat.text);
  assert.deepEqual(fromPat.json, {
    path: "Library/Links/hub",
    from: [
      { words: "renamed", path: "Library/Other/renamed" },
      { words: "our deal", path: "My files/Deals/deal-2" },
      { words: "mine", path: "My files/mine" },
      { words: "nowhere", closed: true },
    ],
  });
  const fromAlice = (await alice(linksUrl("Library/Links/hub", "&from=1"))).json.from;
  assert.deepEqual(fromAlice, [
    { words: "renamed", path: "Library/Other/renamed" },
    { words: "our deal", closed: true },
    { words: "mine", closed: true },
    { words: "nowhere", closed: true },
  ], "a section she is not in, somebody's Private and a file never made: one answer");

  const toPat = await pat(linksUrl("Library/Other/renamed", "&to=1"));
  assert.equal(toPat.status, 200, toPat.text);
  assert.deepEqual(toPat.json, {
    path: "Library/Other/renamed",
    to: [{ path: "Library/Links/hub" }, { path: "Library/Links/marked" }, { path: "My files/notes/ref" }],
  });
  assert.deepEqual((await alice(linksUrl("Library/Other/renamed", "&to=1"))).json.to, [{ path: "Library/Links/hub" }, { path: "Library/Links/marked" }], "Pat's Private is neither listed nor counted");
  assert.deepEqual((await pat(linksUrl("Library/Links/hub", "&to=1"))).json.to, [{ path: "Library/Links/old" }], "a link without a record, by its path into Library");
  assert.deepEqual((await pat(linksUrl("My files/mine", "&to=1"))).json.to, [{ path: "Library/Links/hub" }]);

  // With neither flag, both.
  const both = (await pat(linksUrl("My files/Deals/deal-2"))).json;
  assert.deepEqual(both, { path: "My files/Deals/deal-2", to: [{ path: "Library/Links/hub" }], from: [] });

  // A document its person cannot open is one that does not exist.
  assert.equal((await alice(linksUrl("My files/Deals/deal-2"))).status, 404);
  assert.equal((await pat(linksUrl("Library/Links/nothing"))).status, 404);
  assert.equal((await pat(linksUrl("Links/hub"))).status, 400, "a path names its section");

  // The index follows what the documents say.
  assert.equal((await pat(docUrl("My files/notes/ref"), { method: "DELETE" })).status, 200);
  assert.deepEqual((await pat(linksUrl("Library/Other/renamed", "&to=1"))).json.to, [{ path: "Library/Links/hub" }, { path: "Library/Links/marked" }]);
  assert.ok(db.value("SELECT COUNT(*) FROM links WHERE target = ?", entryAt(storedManifest(), "Other/renamed.md")[0]) >= 2);
});

await test("links: a name with a # or a ? is linked percent-encoded — a move writes it so, it is linked from and to, and a write that spells it as it is hears that the link opens nothing", async () => {
  const pat = as(PAT_BOT);
  assert.equal((await put(pat, "Library/Briefs/brief", "Numbers.\n")).status, 201);
  const hub = "[brief](brief.md#numbers) and [the brief](brief.md)\n";
  assert.equal((await put(pat, "Library/Briefs/hub", hub)).status, 201);
  const [brief] = entryAt(storedManifest(), "Briefs/brief.md");

  const moved = await pat("/api/agent/move", { method: "POST", body: { from: "Library/Briefs/brief", to: "Library/Briefs/Growth Intelligence Brief #5?" } });
  assert.equal(moved.status, 200, moved.text);
  assert.deepEqual(moved.json.links, { rewritten: 1, left: 0 });
  assert.equal(
    textAt("Briefs/hub.md"),
    "[Growth Intelligence Brief #5?](<Growth Intelligence Brief %235%3F.md#numbers>) and [the brief](<Growth Intelligence Brief %235%3F.md>)\n",
    "the # and the ? of its name are %23 and %3F; the heading after them stays",
  );
  assert.deepEqual(linkRecordsOf(textAt("Briefs/hub.meta.jsonl")), [{ id: "Growth Intelligence Brief #5?.md", file: brief }], "filed under the name");
  assert.deepEqual((await pat(linksUrl("Library/Briefs/hub", "&from=1"))).json.from, [
    { words: "Growth Intelligence Brief #5?", path: "Library/Briefs/Growth Intelligence Brief #5?" },
    { words: "the brief", path: "Library/Briefs/Growth Intelligence Brief #5?" },
  ]);
  assert.deepEqual((await pat(linksUrl("Library/Briefs/Growth Intelligence Brief #5?", "&to=1"))).json.to, [{ path: "Library/Briefs/hub" }]);

  // An agent's own link: written as the apps write it, it gets its record;
  // spelled as the name is, it leads to "Growth Intelligence Brief " and the
  // write says so, with the link that opens it.
  const right = await put(pat, "Library/Briefs/right", "See [the brief](<Growth Intelligence Brief %235%3F.md>).\n");
  assert.equal(right.status, 201, right.text);
  assert.equal(right.json.notes, undefined);
  assert.deepEqual(linkRecordsOf(textAt("Briefs/right.meta.jsonl")), [{ id: "Growth Intelligence Brief #5?.md", file: brief }]);
  const spelled = "See [the brief](<Growth Intelligence Brief #5?.md>), [its numbers](<Growth Intelligence Brief %235%3F.md#numbers>) and [this](#see).\n";
  const wrong = await put(pat, "Library/Briefs/wrong", spelled);
  assert.equal(wrong.status, 201, wrong.text);
  assert.deepEqual(wrong.json.notes, [
    '[the brief](<Growth Intelligence Brief #5?.md>) opens no document: in a link\'s address # begins a heading and ? a query, so it leads to "Growth Intelligence Brief ". Write # as %23, ? as %3F and % as %25: [the brief](<Growth Intelligence Brief %235%3F.md>).',
  ]);
  assert.equal(textAt("Briefs/wrong.md"), spelled, "a note only tells: the text is stored as it was sent");
  assert.deepEqual(linkRecordsOf(textAt("Briefs/wrong.meta.jsonl")), [{ id: "Growth Intelligence Brief #5?.md", file: brief }], "the one written right has its record");
  const rev = Number((await pat(docUrl("Library/Briefs/wrong"))).headers.get("x-doklin-rev"));
  const later = await pat(docUrl("Library/Briefs/wrong"), { method: "PUT", body: `${spelled}\nMore.\n`, headers: { "if-rev": String(rev) } });
  assert.equal(later.json.notes, undefined, "a link the note already had is not this write's");
});

await test("links: a comment links a document as a note does — an agent's comment gets each link its record by its path, a read of the comments says what each opens now, as its person can open it, and a write of the text keeps the records comments go by", async () => {
  const [pat, alice] = [as(PAT_BOT), as(ALICE_BOT)];
  for (const [p, text] of [
    ["Library/Said/aim", "# Aim\n"],
    ["Library/Said/note", "# Note\n\nWe sail from the harbour, towards [aim](aim.md).\n"],
    ["Library/Said/ref", "# Ref\n"],
    ["My files/Deals/terms", "# Terms\n"],
    ["My files/own", "# Own\n"],
  ]) {
    const made = await put(pat, p, text);
    assert.equal(made.status, 201, `${p}: ${made.text}`);
  }
  const [aim] = entryAt(storedManifest(), "Said/aim.md");
  const [ref] = entryAt(storedManifest(), "Said/ref.md");
  const [terms] = entryAt(spaceManifest(DEALS.id), "terms.md");
  const [own] = entryAt(spaceManifest(privateOf(PAT)), "own.md");
  const say = (api, body) => api("/api/agent/comments", { method: "POST", body: { path: "Library/Said/note", ...body } });
  const read = async (api) => (await api("/api/agent/comments?path=Library%2FSaid%2Fnote")).json.threads;

  // A dry run says what each link would open, and writes nothing.
  const words = "See [ref](ref.md), [the terms](<../../My files/Deals/terms.md>), [own](<../../My files/own.md>), [the web](https://example.com/) and [nowhere](gone.md).";
  const opens = [
    { words: "ref", path: "Library/Said/ref" },
    { words: "the terms", path: "My files/Deals/terms" },
    { words: "own", path: "My files/own" },
    { words: "nowhere", closed: true },
  ];
  const before = seqNow();
  const dry = await say(pat, { on: "the harbour", body: words, dryRun: true });
  assert.deepEqual([dry.status, dry.json.written, dry.json.links], [200, false, opens], dry.text);
  assert.equal(seqNow(), before);

  const said = await say(pat, { on: "the harbour", body: words });
  assert.equal(said.status, 201, said.text);
  assert.deepEqual(said.json.links, opens, "each link to a document, as doklin names it; one that opens nothing is closed; the web is no link of these");
  const stored = () => recordsOf(textAt("Said/note.meta.jsonl"));
  assert.equal(stored().find((r) => r.t === "mthread").comments[0].body, words, "the comment is stored as it was written");
  assert.deepEqual(
    linkRecordsOf(textAt("Said/note.meta.jsonl")),
    [
      { id: "../../My files/Deals/terms.md", file: terms },
      { id: "../../My files/own.md", file: own },
      { id: "aim.md", file: aim },
      { id: "ref.md", file: ref },
    ],
    "a record for each, by its path as Pat names it, in any section; the note's own stays",
  );

  // Renamed and moved: the comment's words stay, and a read says where each
  // link leads now, for whoever can open it.
  for (const [from, to] of [
    ["Library/Said/ref", "Library/Elsewhere/reference"],
    ["My files/Deals/terms", "My files/Deals/terms-2"],
  ]) {
    assert.equal((await pat("/api/agent/move", { method: "POST", body: { from, to } })).status, 200);
  }
  const [thread] = await read(pat);
  assert.deepEqual(thread.comments.map((c) => [c.body, c.links]), [
    [
      words,
      [
        { words: "reference", path: "Library/Elsewhere/reference" },
        { words: "the terms", path: "My files/Deals/terms-2" },
        { words: "own", path: "My files/own" },
        { words: "nowhere", closed: true },
      ],
    ],
  ]);
  assert.deepEqual(
    (await read(alice))[0].comments[0].links,
    [
      { words: "reference", path: "Library/Elsewhere/reference" },
      { words: "the terms", closed: true },
      { words: "own", closed: true },
      { words: "nowhere", closed: true },
    ],
    "a section Alice is not in, somebody's My files and a file never made: one answer",
  );

  // A reply that links by the words a comment already has goes by its record;
  // one with no link says nothing of links, and the records stay.
  const again = await say(alice, { thread: thread.id, body: "Is [ref](ref.md) the one? And [mine](<../../My files/own.md>)?" });
  assert.equal(again.status, 200, again.text);
  assert.deepEqual(again.json.links, [{ words: "reference", path: "Library/Elsewhere/reference" }, { words: "mine", closed: true }], "by the record there is: never another file that now has that path, nor Alice's own My files");
  const plain = await say(pat, { thread: thread.id, body: "Yes." });
  assert.deepEqual([plain.status, plain.json.links], [200, undefined]);
  assert.equal(linkRecordsOf(textAt("Said/note.meta.jsonl")).length, 4);
  assert.deepEqual((await read(pat))[0].comments.map((c) => (c.links ?? []).length), [4, 2, 0]);

  // A write of the text keeps the records its comments go by, and drops the
  // one its own link no longer uses.
  const shown = await pat(docUrl("Library/Said/note"));
  const rewritten = await pat(docUrl("Library/Said/note"), {
    method: "PUT",
    body: shown.text.replace(", towards [aim](aim.md)", ""),
    headers: { "if-rev": shown.headers.get("x-doklin-rev") },
  });
  assert.equal(rewritten.status, 200, rewritten.text);
  assert.deepEqual(linkRecordsOf(textAt("Said/note.meta.jsonl")), [
    { id: "../../My files/Deals/terms.md", file: terms },
    { id: "../../My files/own.md", file: own },
    { id: "ref.md", file: ref },
  ]);
  assert.equal((await read(pat))[0].comments[0].links.length, 4, "and they still open what they did");

  // What links to a document is what a note's text and its comments link,
  // a comment's link by its record as the text's are (`targetsOf`, search.ts).
  assert.deepEqual((await pat(linksUrl("Library/Elsewhere/reference", "&to=1"))).json.to.map((l) => l.path), ["Library/Said/note"]);
  assert.deepEqual(
    (await pat(linksUrl("Library/Said/note", "&from=1"))).json.from,
    [
      { words: "reference", path: "Library/Elsewhere/reference" },
      { words: "the terms", path: "My files/Deals/terms-2" },
      { words: "own", path: "My files/own" },
      { words: "nowhere", closed: true },
      { words: "mine", path: "My files/own" },
    ],
    "each once, the text's then the comments', as the person can open them",
  );

  // On an html page a comment's link starts from the page's folder too.
  assert.equal((await pat(docUrl("Library/Said/page", "html"), { method: "PUT", body: "<h1>Sightings</h1><p>None yet.</p>" })).status, 201);
  const onPage = await pat("/api/agent/comments", { method: "POST", body: { path: "Library/Said/page", on: "Sightings", body: "As [aim](aim.md) says." } });
  assert.equal(onPage.status, 201, onPage.text);
  assert.deepEqual(onPage.json.links, [{ words: "aim", path: "Library/Said/aim" }]);
  assert.deepEqual(linkRecordsOf(textAt("Said/page.meta.jsonl")), [{ id: "aim.md", file: aim }]);
});

await test("links: a public page follows a link with a record to its document's page, a named one by its name now; a Copy link of this workspace too; anything else is its words", async () => {
  const pat = as(PAT_BOT);
  const ws = JSON.parse(fake.store.get("workspace.json").bytes.toString("utf8")).id;
  const [target] = entryAt(storedManifest(), "Other/renamed.md");
  const [deal] = entryAt(spaceManifest(DEALS.id), "deal-2.md");
  const copied = `https://doklin.cc/open#d=notes.example.com&w=${ws}&f=${target}`;
  const elsewhere = `https://doklin.cc/open#d=notes.example.com&w=w-000000000000&f=${target}`;
  await macWrite((m, putFile) => {
    putFile(
      "Links/page.md",
      `# Page\n\n[goal](../Other/goal.md#top), [the deal](<../../My files/Deals/deal.md>), [hub](hub.md), [copied](${copied}) and [another](${elsewhere}).\n`,
    );
    putFile(
      "Links/page.meta.jsonl",
      sidecar({ t: "link", id: "../../My files/Deals/deal.md", file: deal }, { t: "link", id: "../Other/goal.md", file: target }),
    );
  });
  for (const [p, slug] of [["Library/Links/page", "linkpage"], ["Library/Other/renamed", "renamedpage"]]) {
    const made = await pat("/api/agent/pages", { method: "PUT", body: { path: p, slug } });
    assert.equal(made.status, 201, made.text);
  }
  const page = await pub("/linkpage");
  assert.equal(page.status, 200);
  assert.ok(page.text.includes('<a href="/renamedpage#top">renamed</a>'), "by its id to its page, its fragment kept, by its name now");
  assert.ok(page.text.includes("the deal") && !page.text.includes("Deals"), "a section the page is not in: its words");
  assert.ok(page.text.includes(", hub, ") && !page.text.includes("hub.md"), "unpublished: its words");
  assert.ok(page.text.includes('<a href="/renamedpage">copied</a>'), "a Copy link of this workspace goes to the page, not to doklin.cc");
  assert.ok(page.text.includes(`<a href="${elsewhere}">another</a>`), "one of another workspace is left as written");

  // A page in a restricted folder leads into Library too: its page is
  // drawn from both trees, and cached under both manifests.
  assert.equal((await put(pat, "My files/Deals/brief", "# Brief\n\nRead [renamed](../../Library/Other/renamed.md) first.\n")).status, 201);
  assert.equal((await pat("/api/agent/pages", { method: "PUT", body: { path: "My files/Deals/brief", slug: "dealbrief" } })).status, 201);
  assert.ok((await pub("/dealbrief")).text.includes('<a href="/renamedpage">renamed</a>'));
  assert.equal((await pat("/api/agent/move", { method: "POST", body: { from: "Library/Other/renamed", to: "Library/Other/final" } })).status, 200);
  assert.ok((await pub("/dealbrief")).text.includes('<a href="/renamedpage">final</a>'), "a rename in Library is on the page at once");
});

/* ---------- The document API: the links around a move ---------- */

/** Run something, counting every call the worker makes to the bucket meanwhile. */
const countingBucketCalls = async (run) => {
  const names = ["get", "put", "head", "delete", "list"];
  let calls = 0;
  for (const name of names) {
    fake[name] = (...a) => {
      calls += 1;
      return FakeR2.prototype[name].apply(fake, a);
    };
  }
  try {
    return { res: await run(), calls };
  } finally {
    for (const name of names) delete fake[name];
  }
};
/** A move as `doklin mv` asks for it: one that waits for the index of links. */
const agentMove = (api, from, to, extra = {}) => api("/api/agent/move", { method: "POST", body: { from, to, wait: true, ...extra } });
/** Go on writing the links around a move an agent made, as its CLI does:
 *  `POST links` from where the last answer stopped, until none are left.
 *  Answers how many notes were written in all, the move's own among them. */
const linksToTheEnd = async (api, moved) => {
  let links = moved.links;
  let rewritten = links.rewritten;
  for (let asked = 0; links.left !== 0; asked += 1) {
    assert.ok(asked < 60, "the links never came to an end");
    const body = { from: moved.from, to: moved.to, kind: moved.kind, ...(links.next === undefined ? {} : { after: links.next }) };
    const round = await api("/api/agent/links", { method: "POST", body });
    if (round.status === 202) continue;
    assert.equal(round.status, 200, round.text);
    links = round.json;
    rewritten += links.rewritten;
  }
  return rewritten;
};

await test("links: a move writes the links around it — in the notes of the section the thing is in now and of its mover's own My files, by the rule a device goes by; nobody else's My files, and no link between a share and Library", async () => {
  const [pat, alice] = [as(PAT_BOT), as(ALICE_BOT)];
  const hers = `p-${ALICE.id.slice(2)}`;
  for (const write of [
    () => put(pat, "Library/Moves/mark", "# Mark\n"),
    () => pat(docUrl("Library/Moves/mark", "html"), { method: "PUT", body: "<h1>Mark</h1>\n" }),
    () => put(pat, "Library/Moves/Deep/near", "# Near\n"),
  ]) {
    const made = await write();
    assert.equal(made.status, 201, made.text);
  }
  const beside = "See [mark](mark.md) and [its page](mark.html), or [the web](https://example.com/).\n";
  const far = "Up to [the mark](../mark.md#when) and across to [near](near.md).\n";
  for (const [api, p, text] of [
    [pat, "Library/Moves/beside", beside],
    [pat, "Library/Moves/Deep/far", far],
    [pat, "My files/moves/own", "[mark](../../Library/Moves/mark.md)\n"],
    [alice, "My files/hers", "[mark](../Library/Moves/mark.md)\n"],
    [pat, "My files/Deals/aside", "[mark](<../../Library/Moves/mark.md>)\n"],
  ]) {
    const made = await put(api, p, text);
    assert.equal(made.status, 201, `${p}: ${made.text}`);
  }
  // A note a Mac wrote before links had records: its link is one by its path alone.
  await macWrite((m, putFile) => {
    putFile("Moves/plain.md", "[mark](mark.md) and [near](Deep/near.md)\n");
  });
  const [mark] = entryAt(storedManifest(), "Moves/mark.md");
  const [near] = entryAt(storedManifest(), "Moves/Deep/near.md");

  // What a dry run would write: counted from the index of links, nothing read or written.
  const etag = seqNow();
  const dry = await agentMove(pat, "Library/Moves/mark", "Library/Moved/aim", { dryRun: true });
  assert.equal(dry.status, 200, dry.text);
  assert.deepEqual(dry.json, { kind: "document", from: "Library/Moves/mark", to: "Library/Moved/aim", files: 2, links: { rewritten: 0, left: 4 }, moved: false });
  assert.equal(seqNow(), etag, "a dry run moves nothing");
  assert.equal(textAt("Moves/beside.md"), beside, "and writes no note");

  // Renamed, and moved to another folder.
  const { res: moved, calls } = await countingBucketCalls(() => agentMove(pat, "Library/Moves/mark", "Library/Moved/aim"));
  assert.equal(moved.status, 200, moved.text);
  assert.deepEqual([moved.json.kind, moved.json.from, moved.json.to, moved.json.files], ["document", "Library/Moves/mark", "Library/Moved/aim", 2]);
  assert.ok(calls <= 50, `the move and its links, within what one request may ask of the bucket: ${calls}`);
  assert.ok(moved.json.links.rewritten > 0, "its own request writes the first of them");
  assert.equal(await linksToTheEnd(pat, moved.json), 4, "four notes, in as many requests as they take");
  assert.equal(
    textAt("Moves/beside.md"),
    "See [aim](../Moved/aim.md) and [its page](../Moved/aim.html), or [the web](https://example.com/).\n",
    "a named link has its document's name now, words of the author's own stay, and a link to the note's page follows the note",
  );
  assert.deepEqual(linkRecordsOf(textAt("Moves/beside.meta.jsonl")), [{ id: "../Moved/aim.md", file: mark }], "its record is under the path it is written with");
  assert.equal(textAt("Moves/Deep/far.md"), "Up to [the mark](../../Moved/aim.md#when) and across to [near](near.md).\n", "what comes after the # stays");
  assert.deepEqual(linkRecordsOf(textAt("Moves/Deep/far.meta.jsonl")), [
    { id: "../../Moved/aim.md", file: mark },
    { id: "near.md", file: near },
  ]);
  assert.equal(textAt("Moves/plain.md"), "[aim](../Moved/aim.md) and [near](Deep/near.md)\n", "a link with no record, by the path it had");
  assert.deepEqual(
    linkRecordsOf(textAt("Moves/plain.meta.jsonl")),
    [
      { id: "../Moved/aim.md", file: mark },
      { id: "Deep/near.md", file: near },
    ],
    "and the note has its records from now on",
  );
  assert.equal(spaceText(privateOf(PAT), "moves/own.md"), "[aim](../../Library/Moved/aim.md)\n", "the mover's own My files, as their Mac would write it");
  assert.equal(spaceText(hers, "hers.md"), "[mark](../Library/Moves/mark.md)\n", "somebody else's My files is not the mover's to write in");
  assert.equal((await alice(docUrl("My files/hers"))).text, "[aim](../Library/Moved/aim.md)\n", "her link still opens it, and a read shows her where");
  assert.equal(spaceText(DEALS.id, "aside.md"), "[mark](<../../Library/Moves/mark.md>)\n", "a share sits where each person put it: its link into Library is left as written");
  assert.deepEqual(
    (await pat(linksUrl("Library/Moved/aim", "&to=1"))).json.to.map((l) => l.path),
    ["Library/Moves/beside", "Library/Moves/Deep/far", "Library/Moves/plain", "My files/Deals/aside", "My files/moves/own"],
    "the index of links has what was written",
  );

  // Written already, a round asked for again writes nothing.
  const again = await pat("/api/agent/links", { method: "POST", body: { from: "Library/Moves/mark", to: "Library/Moved/aim", kind: "document" } });
  assert.deepEqual([again.status, again.json], [200, NO_LINKS]);

  // A note that moves: the links in it are written from where it is now.
  const noteMoved = await agentMove(pat, "Library/Moves/beside", "Library/Moves/Deep/");
  assert.deepEqual(noteMoved.json.links, { rewritten: 1, left: 0 }, noteMoved.text);
  assert.equal(textAt("Moves/Deep/beside.md"), "See [aim](../../Moved/aim.md) and [its page](../../Moved/aim.html), or [the web](https://example.com/).\n");

  // A folder: the links out of it, and the links into it; the ones inside it are as they were.
  const folder = await agentMove(pat, "Library/Moves/Deep", "Library/Deeper");
  assert.equal(folder.status, 200, folder.text);
  assert.deepEqual(folder.json.links, { rewritten: 3, left: 0 }, folder.text);
  assert.equal(textAt("Deeper/far.md"), "Up to [the mark](../Moved/aim.md#when) and across to [near](near.md).\n");
  assert.equal(textAt("Deeper/beside.md"), "See [aim](../Moved/aim.md) and [its page](../Moved/aim.html), or [the web](https://example.com/).\n");
  assert.equal(textAt("Moves/plain.md"), "[aim](../Moved/aim.md) and [near](../Deeper/near.md)\n");

  // To the mover's My files: their own notes there are written; a note in
  // Library keeps the link as it was written, which nobody else could follow.
  const toMine = await agentMove(pat, "Library/Moved/aim", "My files/moves/");
  assert.equal(toMine.status, 200, toMine.text);
  assert.deepEqual(toMine.json.links, { rewritten: 1, left: 0 }, toMine.text);
  assert.equal(spaceText(privateOf(PAT), "moves/own.md"), "[aim](aim.md)\n");
  assert.equal(textAt("Deeper/far.md"), "Up to [the mark](../Moved/aim.md#when) and across to [near](near.md).\n");
  // And back: Library's notes say where it is again, and so does the mover's own.
  // A move between sections has made more calls of its own, so its request
  // writes fewer notes and says where the next one starts.
  const { res: back, calls: backCalls } = await countingBucketCalls(() => agentMove(pat, "My files/moves/aim", "Library/Moves/"));
  assert.equal(back.status, 200, back.text);
  assert.ok(backCalls <= 50, `within one request's calls: ${backCalls}`);
  assert.ok(back.json.links.left > 0 && typeof back.json.links.next === "string", back.text);
  assert.equal(await linksToTheEnd(pat, back.json), 4);
  assert.equal(spaceText(privateOf(PAT), "moves/own.md"), "[aim](../../Library/Moves/aim.md)\n");
  assert.equal(textAt("Deeper/far.md"), "Up to [the mark](../Moves/aim.md#when) and across to [near](near.md).\n");
  assert.equal(textAt("Moves/plain.md"), "[aim](aim.md) and [near](../Deeper/near.md)\n");
});

await test("links: a private library is beside Library — a move in it writes its notes' links into Library from where they are now, and a move in Library leaves them as written, opening what moved by their records", async () => {
  const pat = as(PAT_BOT);
  const made = await library(PAT.token, { name: "Link room" }, "d-pat");
  assert.equal(made.status, 201, made.text);
  const room = made.json.space;
  for (const [p, text] of [
    ["Library/Beside/goal", "# Goal\n"],
    ["Link room/memo", "# Memo\n"],
    ["Link room/brief", "# Brief\n\nTowards [goal](../Library/Beside/goal.md) and [the memo](memo.md).\n"],
  ]) {
    const wrote = await put(pat, p, text);
    assert.equal(wrote.status, 201, `${p}: ${wrote.text}`);
  }
  const [goal] = entryAt(storedManifest(), "Beside/goal.md");
  const [memo] = entryAt(spaceManifest(room.id), "memo.md");
  const roomText = (p) => spaceText(room.id, p);
  assert.deepEqual(linkRecordsOf(roomText("brief.meta.jsonl")), [
    { id: "../Library/Beside/goal.md", file: goal },
    { id: "memo.md", file: memo },
  ]);

  // The note moves deeper in the library: its links are written from there,
  // the one into Library too, as its people's devices would write it.
  const deeper = await agentMove(pat, "Link room/brief", "Link room/Drafts/brief");
  assert.equal(deeper.status, 200, deeper.text);
  assert.deepEqual(deeper.json.links, { rewritten: 1, left: 0 }, deeper.text);
  const written = "# Brief\n\nTowards [goal](../../Library/Beside/goal.md) and [the memo](../memo.md).\n";
  assert.equal(roomText("Drafts/brief.md"), written);
  assert.deepEqual(linkRecordsOf(roomText("Drafts/brief.meta.jsonl")), [
    { id: "../../Library/Beside/goal.md", file: goal },
    { id: "../memo.md", file: memo },
  ]);

  // What it links in Library is renamed: the library's note is left as it
  // was written, and a read shows its link where the document is now.
  const renamed = await agentMove(pat, "Library/Beside/goal", "Library/Beside/aim");
  assert.equal(renamed.status, 200, renamed.text);
  assert.equal(await linksToTheEnd(pat, renamed.json), 0);
  assert.equal(roomText("Drafts/brief.md"), written);
  assert.ok((await pat(docUrl("Link room/Drafts/brief"))).text.includes("Towards [aim](../../Library/Beside/aim.md)"));

  // What this made is erased, as the sweep would thirty days after it was deleted.
  assert.equal((await call(`/api/spaces/${room.id}`, { method: "DELETE", token: PAT.token, device: "d-pat" })).json.kept, true);
  db.run("UPDATE spaces SET deleted_at = deleted_at - ? WHERE id = ?", 31 * DAY, room.id);
  await dailyRun();
  assert.equal(db.value("SELECT COUNT(*) FROM spaces WHERE id = ?", room.id), 0);
});

await test("links: a move keeps the record a comment's link goes by — the text's link is written where its document is now, the comment's words stay as written, and its link opens the document still, through a rename and a move of the note itself", async () => {
  const pat = as(PAT_BOT);
  for (const [p, text] of [
    ["Library/Kept/aim", "# Aim\n"],
    ["Library/Kept/ref", "# Ref\n"],
    ["Library/Kept/note", "# Note\n\nWe sail from the harbour, towards [aim](aim.md).\n"],
  ]) {
    const made = await put(pat, p, text);
    assert.equal(made.status, 201, `${p}: ${made.text}`);
  }
  const [aim] = entryAt(storedManifest(), "Kept/aim.md");
  const [ref] = entryAt(storedManifest(), "Kept/ref.md");
  const words = "Is [aim](aim.md) still right? See [ref](ref.md).";
  const said = await pat("/api/agent/comments", { method: "POST", body: { path: "Library/Kept/note", on: "the harbour", body: words } });
  assert.equal(said.status, 201, said.text);
  assert.deepEqual(linkRecordsOf(textAt("Kept/note.meta.jsonl")), [
    { id: "aim.md", file: aim },
    { id: "ref.md", file: ref },
  ]);
  const read = async (path) => (await pat(`/api/agent/comments?path=${encodeURIComponent(path)}`)).json.threads[0].comments.map((c) => [c.body, c.links]);

  // What the text and the comment both link is renamed.
  const renamed = await agentMove(pat, "Library/Kept/aim", "Library/Kept/goal");
  assert.equal(renamed.status, 200, renamed.text);
  assert.equal(await linksToTheEnd(pat, renamed.json), 1);
  assert.ok(textAt("Kept/note.md").endsWith("towards [goal](goal.md).\n"), textAt("Kept/note.md"));
  assert.deepEqual(
    linkRecordsOf(textAt("Kept/note.meta.jsonl")),
    [
      { id: "aim.md", file: aim },
      { id: "goal.md", file: aim },
      { id: "ref.md", file: ref },
    ],
    "the text's record is under its new address, and the comment's stays under the one it says",
  );
  assert.deepEqual(await read("Library/Kept/note"), [
    [
      words,
      [
        { words: "goal", path: "Library/Kept/goal" },
        { words: "ref", path: "Library/Kept/ref" },
      ],
    ],
  ]);

  // The note itself moves: its text is written from its new place, and its
  // comment's links are found by the records they had.
  const noteMoved = await agentMove(pat, "Library/Kept/note", "Library/Kept/Deep/note");
  assert.deepEqual(noteMoved.json.links, { rewritten: 1, left: 0 }, noteMoved.text);
  assert.ok(textAt("Kept/Deep/note.md").endsWith("towards [goal](../goal.md).\n"), textAt("Kept/Deep/note.md"));
  assert.deepEqual(linkRecordsOf(textAt("Kept/Deep/note.meta.jsonl")), [
    { id: "../goal.md", file: aim },
    { id: "aim.md", file: aim },
    { id: "ref.md", file: ref },
  ]);
  assert.deepEqual((await read("Library/Kept/Deep/note"))[0][1], [
    { words: "goal", path: "Library/Kept/goal" },
    { words: "ref", path: "Library/Kept/ref" },
  ]);
});

await test("links: a move's request writes as many notes as it has calls for and says where the next starts — `POST links` goes on from there; a note somebody has open is left alone and counted once; a move that says it waits is not made while the index of links is behind, and one that does not is made at once, never answered 202", async () => {
  const pat = as(PAT_BOT);
  const relink = (body) => pat("/api/agent/links", { method: "POST", body });
  const names = Array.from({ length: 14 }, (_, i) => `n${String(i + 1).padStart(2, "0")}`);
  assert.equal((await put(pat, "Library/Rounds/hub", "# Hub\n")).status, 201);
  for (const name of names) {
    const made = await put(pat, `Library/Rounds/Notes/${name}`, `# ${name}\n\nBack to [hub](../hub.md).\n`);
    assert.equal(made.status, 201, made.text);
  }
  const written = () => names.filter((name) => textAt(`Rounds/Notes/${name}.md`).includes("[centre](../centre.md)")).length;

  // Somebody has one of them open on a Mac.
  db.run(
    "INSERT INTO leases (space_id, path, device_id, member_id, device_name, until) VALUES ('', 'rounds/notes/n03.md', 'd-ghost', ?, 'Ghost', ?)",
    ALICE.id,
    Date.now() + 60_000,
  );
  const dry = await agentMove(pat, "Library/Rounds/hub", "Library/Rounds/centre", { dryRun: true });
  assert.deepEqual(dry.json.links, { rewritten: 0, left: 13, skipped: 1 }, dry.text);

  const first = await countingBucketCalls(() => agentMove(pat, "Library/Rounds/hub", "Library/Rounds/centre"));
  assert.equal(first.res.status, 200, first.res.text);
  assert.ok(first.calls <= 50, `the move's request: ${first.calls} calls`);
  let links = first.res.json.links;
  assert.equal(links.skipped, 1, "the note that is open is said once");
  assert.ok(links.rewritten > 0 && links.left > 0 && links.rewritten + links.left === 13, first.res.text);
  assert.equal(written(), links.rewritten);
  const rounds = [links.rewritten];
  while (links.left > 0) {
    const round = await countingBucketCalls(() => relink({ from: "Library/Rounds/hub", to: "Library/Rounds/centre", kind: "document", after: links.next }));
    assert.equal(round.res.status, 200, round.res.text);
    assert.ok(round.calls <= 50, `a round's request: ${round.calls} calls`);
    assert.equal(round.res.json.skipped, undefined, "said by the first round only");
    assert.ok(round.res.json.rewritten > 0, "every round gets somewhere");
    links = round.res.json;
    rounds.push(links.rewritten);
    assert.ok(rounds.length < 10);
  }
  assert.ok(rounds.length > 1, `more than one request: ${rounds}`);
  assert.equal(rounds.reduce((a, b) => a + b, 0), 13);
  assert.equal(written(), 13, "every note but the one that is open");
  assert.equal(textAt("Rounds/Notes/n03.md"), "# n03\n\nBack to [hub](../hub.md).\n", "the open one is as it was");
  assert.equal((await pat(docUrl("Library/Rounds/Notes/n03"))).text, "# n03\n\nBack to [centre](../centre.md).\n", "its link opens the document still, and a read shows where");

  // Closed, it is written by whoever asks next.
  db.run("DELETE FROM leases WHERE device_id = 'd-ghost'");
  const late = await relink({ from: "Library/Rounds/hub", to: "Library/Rounds/centre", kind: "document" });
  assert.equal(late.status, 200, late.text);
  let last = late.json;
  let lateWritten = last.rewritten;
  for (let i = 0; last.left > 0 && i < 10; i += 1) {
    last = (await relink({ from: "Library/Rounds/hub", to: "Library/Rounds/centre", kind: "document", after: last.next })).json;
    lateWritten += last.rewritten;
  }
  assert.deepEqual([lateWritten, last.left], [1, 0]);
  assert.equal(textAt("Rounds/Notes/n03.md"), "# n03\n\nBack to [centre](../centre.md).\n");

  // The index of links behind: a Mac wrote notes nobody has searched since,
  // each with a link that has no record. Read after the move, such a link
  // would lead nowhere and nobody could say it was stale — so the move waits
  // for the index: 202, nothing moved, asked again.
  await macWrite((m, putFile) => {
    for (const name of names) putFile(`Rounds/Mac/${name}.md`, `# ${name}\n\nSee [centre](../centre.md).\n`);
  });
  const etag = seqNow();
  const waiting = await agentMove(pat, "Library/Rounds/centre", "Library/Rounds/middle");
  assert.deepEqual([waiting.status, waiting.json.indexing], [202, true], waiting.text);
  assert.equal(seqNow(), etag, "nothing has moved yet");
  // One that would be refused is refused at once, not after the wait.
  await macWrite((m, putFile) => {
    putFile("Rounds/Late/also.md", "# Also\n\nSee [centre](../centre.md).\n");
  });
  assert.equal((await agentMove(pat, "Library/Rounds/nothing", "Library/Rounds/middle")).status, 404);
  assert.equal((await agentMove(pat, "Library/Rounds/centre", "Library/Rounds/Notes/n01")).status, 409);
  let behind = await agentMove(pat, "Library/Rounds/centre", "Library/Rounds/middle");
  for (let asked = 0; behind.status === 202; asked += 1) {
    assert.ok(asked < 10, "the index never caught up");
    behind = await agentMove(pat, "Library/Rounds/centre", "Library/Rounds/middle");
  }
  assert.equal(behind.status, 200, behind.text);
  assert.equal(await linksToTheEnd(pat, behind.json), 29, "the agent's notes and the Mac's, with a record or without");
  assert.equal(textAt("Rounds/Mac/n14.md"), "# n14\n\nSee [middle](../middle.md).\n");
  assert.equal(textAt("Rounds/Late/also.md"), "# Also\n\nSee [middle](../middle.md).\n");
  assert.equal(textAt("Rounds/Notes/n01.md"), "# n01\n\nBack to [middle](../middle.md).\n");

  // Asked for without `wait`, the move is made without the index: for one
  // that is getting nowhere — and for an asker that knows nothing of the
  // wait, a `doklin` from before links were written or a script, which
  // reads any 2xx as "moved" and so is never answered 202. The links it
  // knows of are written, as many as the request has calls for; a link with
  // no record in a note it had not read is one nobody can tell of any more,
  // and stays as it was written.
  await macWrite((m, putFile) => {
    for (let i = 1; i <= 24; i += 1) putFile(`Rounds/Unread/u${i}.md`, `# u${i}\n\nSee [middle](../middle.md).\n`);
  });
  const forced = await pat("/api/agent/move", { method: "POST", body: { from: "Library/Rounds/middle", to: "Library/Rounds/core" } });
  assert.equal(forced.status, 200, forced.text);
  assert.deepEqual(forced.json.links, { rewritten: 0, left: null }, "made, and nobody can say yet what links to it");
  assert.equal(await linksToTheEnd(pat, forced.json), 29, "every link the index knew of");
  assert.equal(textAt("Rounds/Notes/n01.md"), "# n01\n\nBack to [core](../core.md).\n");
  assert.equal(textAt("Rounds/Unread/u1.md"), "# u1\n\nSee [middle](../middle.md).\n", "by its path alone, to a path that is no more");

  // What is asked for is said as `move` answered it.
  const nothing = await relink({ from: "Library/Rounds/core", to: "Library/Rounds/nowhere", kind: "document" });
  assert.equal(nothing.status, 404, nothing.text);
  assert.match(nothing.json.error, /there is nothing at "Library\/Rounds\/nowhere"/);
  assert.equal((await relink({ from: "Library/Rounds/centre", to: "Library/Rounds/middle" })).status, 400, "the kind is said");
  assert.equal((await relink({ from: "Library/Rounds/centre", kind: "document" })).status, 400);
  assert.equal((await relink({ from: "Rounds/centre", to: "Rounds/middle", kind: "document" })).status, 400, "a path names its section");
  const reader = await addAgentFor(PAT.token, "Pat's reader", ["read"]);
  const refused = await as(reader)("/api/agent/links", { method: "POST", body: { from: "Library/Rounds/centre", to: "Library/Rounds/middle", kind: "document" } });
  assert.equal(refused.status, 403, "writing links is an edit");
});

await test("sections: an agent goes with its person — removed from the workspace, every machine of every agent of theirs is refused, and inviting them again brings none back", async () => {
  const before = db.value("SELECT COUNT(*) FROM agents WHERE member_id = ?", QUINN.member.id);
  assert.ok(before >= 1);
  const alicesBefore = db.value("SELECT COUNT(*) FROM agents WHERE member_id = ?", ALICE.id);
  assert.equal((await as(QUINN_BOT)("/api/agent/me")).status, 200);
  assert.equal((await call(`/api/auth/members/${QUINN.member.id}`, { method: "DELETE", token: OWNER })).status, 204);
  assert.equal((await as(QUINN_BOT)("/api/agent/me")).status, 401, "its very next request");
  assert.equal(db.value("SELECT COUNT(*) FROM agents WHERE member_id = ?", QUINN.member.id), 0);
  assert.equal(db.value("SELECT COUNT(*) FROM agent_tokens WHERE agent_id = ?", QUINN_BOT.id), 0);
  assert.equal(db.value("SELECT COUNT(*) FROM agents WHERE member_id = ?", ALICE.id), alicesBefore, "nobody else's");
  assert.equal((await as(PAT_BOT)("/api/agent/me")).status, 200);
  assert.ok(!(await call("/api/auth/agents", { token: OWNER })).json.agents.some((a) => a.id === QUINN_BOT.id));

  // Invited again she is the same person, with her My files — and no agents:
  // one is connected again by its person.
  const back = await joinAs("quinn@example.com", "Quinn", "QQQQQQQQQQQQQQQQQQQ2", "d-quinn");
  assert.equal(back.member.id, QUINN.member.id);
  assert.deepEqual((await call("/api/auth/agents", { token: back.token, device: "d-quinn" })).json.agents, []);
  // What Quinn shared with Pat is his still, and what she shared is hers again; what Pat shared with her is not, until he shares it again.
  assert.deepEqual((await as(PAT_BOT)("/api/agent/me")).json.sections, ["Library", "My files", "Shared with me"]);
  const hers = (await call("/api/spaces", { token: back.token, device: "d-quinn" })).json.spaces.map((x) => x.id).sort();
  assert.deepEqual(hers, [privateOf(QUINN), DEALS_QUINN.id].sort());
});

await test("sections: a private library is a section at its own name — an agent whose person is in it reads, writes, lists, searches and moves under `<name>/…`, the workspace's listing says who can open each section, and to anybody else's agent no such folder is there", async () => {
  const [pat, alice] = [as(PAT_BOT), as(ALICE_BOT)];
  const kims = as(await addAgentFor(KIM.token, "Kim's bot", ["comment", "edit", "publish"]));
  const made = await library(PAT.token, { name: "Deal room", members: [ALICE.id] }, "d-pat");
  assert.equal(made.status, 201, made.text);
  const room = made.json.space;
  const search = async (api, q) => {
    for (let round = 0; round < 6; round += 1) {
      const res = await api(searchUrl(q));
      if (res.status !== 202) return res.json.results.map((r) => r.path);
    }
    throw new Error("the search never finished indexing");
  };
  const tree = async (api, dir = "", deep = false) => (await api(`/api/agent/tree?dir=${encodeURIComponent(dir)}${deep ? "&deep=1" : ""}`)).json;

  // It is one of the folders a path starts with, after Library as the app lists it — for its people's agents.
  assert.deepEqual((await pat("/api/agent/me")).json.sections, ["Library", "Deal room", "My files", "Shared with me"]);
  assert.ok((await alice("/api/agent/me")).json.sections.includes("Deal room"));
  assert.ok(!(await kims("/api/agent/me")).json.sections.includes("Deal room"));

  // A path under it is in it, and nowhere else.
  const sharedEtag = seqNow();
  const wrote = await put(pat, "Deal room/terms", "# Terms\n\nThe narwhal clause.\n");
  assert.equal(wrote.status, 201, wrote.text);
  assert.equal(wrote.json.path, "Deal room/terms");
  assert.deepEqual(pathsOf(spaceManifest(room.id)), ["terms.md"], "stored relative to the library's own section");
  assert.equal(seqNow(), sharedEtag, "Library heard nothing of it");
  const read = await alice(docUrl("deal ROOM/Terms"));
  assert.equal(read.text, "# Terms\n\nThe narwhal clause.\n");
  assert.equal(decodeURIComponent(read.headers.get("x-doklin-path")), "Deal room/terms", "whatever case it was asked in");

  // The workspace's own listing names each section and who can open it; a private library's people by name.
  const top = await tree(pat);
  assert.deepEqual(top.folders, ["Deal room", "Library", "My files", "Shared with me"]);
  assert.deepEqual(top.sections, [
    { path: "Library", kind: "library" },
    { path: "Deal room", kind: "team", people: [ALICE.name, "Pat"].sort() },
    { path: "My files", kind: "private" },
    { path: "Shared with me", kind: "shared" },
  ]);
  assert.deepEqual((await tree(pat, "Deal room")).documents.map((d) => d.path), ["Deal room/terms"]);
  assert.ok((await tree(pat, "", true)).documents.some((d) => d.path === "Deal room/terms"), "--deep is every section, this one too");
  assert.deepEqual(await search(pat, "narwhal"), ["Deal room/terms"]);
  assert.deepEqual(await search(alice, "narwhal"), ["Deal room/terms"]);

  // To an agent whose person is not in it, it is a folder in no section: refused as any such path is, and named nowhere.
  const outside = await kims(docUrl("Deal room/terms"));
  assert.equal(outside.status, 400);
  assert.equal(
    outside.json.error,
    'Deal room/terms is in no section. Say which: Library/Deal room/terms (everyone), "My files/Deal room/terms" (only your person) or "Shared with me/<name>/…" (something shared with them).',
  );
  assert.equal((await put(kims, "Deal room/mine", "# Mine\n")).status, 400);
  assert.deepEqual(pathsOf(spaceManifest(room.id)), ["terms.md"], "and nothing was written");
  assert.ok(!JSON.stringify(await tree(kims, "", true)).includes("Deal room"));
  assert.deepEqual(await search(kims, "narwhal"), []);
  // For its own people's agents a path in no section says the library is one of the choices.
  const lost = await pat(docUrl("Deals/terms"));
  assert.equal(
    lost.json.error,
    'Deals/terms is in no section. Say which: Library/Deals/terms (everyone), "My files/Deals/terms" (only your person), "Deal room/Deals/terms" (a private library: only its people) or "Shared with me/<name>/…" (something shared with them).',
  );

  // What is in it moves like anything else — inside it, and to and from another section. The library itself is no folder to move.
  assert.equal((await pat("/api/agent/move", { method: "POST", body: { from: "Deal room/terms", to: "Deal room/Signed/terms" } })).status, 200);
  assert.equal((await put(pat, "My files/Scratch/memo", "# Memo\n")).status, 201);
  const across = await pat("/api/agent/move", { method: "POST", body: { from: "My files/Scratch/memo", to: "Deal room/memo" } });
  assert.equal(across.status, 200, across.text);
  assert.deepEqual(pathsOf(spaceManifest(room.id)), ["Signed/terms.md", "memo.md"]);
  const whole = await pat("/api/agent/move", { method: "POST", body: { from: "Deal room", to: "Board room" } });
  assert.deepEqual(
    [whole.status, whole.json.error],
    [400, '"Deal room" is a private library, not a folder to move — move what is in it. Its people rename it in Doklin.'],
  );
  assert.equal(db.value("SELECT name FROM spaces WHERE id = ?", room.id), "Deal room");

  // Something in it shared further sits where it is for the library's people, and under Shared with me for whoever it is shared with.
  const data = (await share(PAT.token, { name: "Data room", members: [KIM.member.id], parent: room.id })).json.space;
  assert.equal((await put(alice, "Deal room/Data room/q1", "# Q1\n")).status, 201);
  assert.deepEqual(pathsOf(spaceManifest(data.id)), ["q1.md"], "in the share's own section");
  assert.equal((await kims(docUrl("Shared with me/Data room/q1"))).text, "# Q1\n");
  assert.equal((await kims(docUrl("Deal room/Data room/q1"))).status, 400, "the library it sits in is still no folder of Kim's");

  // Two of one name for one person: the second made goes by a number.
  const second = (await library(KIM.token, { name: "Deal room", members: [PAT.member.id] }, "d-kim")).json.space;
  assert.deepEqual((await pat("/api/agent/me")).json.sections, ["Library", "Deal room", "Deal room 2", "My files", "Shared with me"]);
  assert.deepEqual((await tree(pat)).sections.filter((s) => s.kind === "team").map((s) => [s.path, s.people]), [
    ["Deal room", [ALICE.name, "Pat"].sort()],
    ["Deal room 2", ["Kim", "Pat"]],
  ]);
  assert.equal((await put(pat, "Deal room 2/note", "# Note\n")).status, 201);
  assert.deepEqual(pathsOf(spaceManifest(second.id)), ["note.md"]);
  assert.deepEqual((await kims("/api/agent/me")).json.sections.filter((s) => s.startsWith("Deal room")), ["Deal room"], "for Kim, who is in one, it has the name alone");

  // Taken off it, an agent follows its person by its next request.
  assert.equal((await call(`/api/spaces/${room.id}/members/${ALICE.id}`, { method: "DELETE", token: PAT.token, device: "d-pat" })).status, 204);
  assert.equal((await alice(docUrl("Deal room/Signed/terms"))).status, 400);
  assert.ok(!(await alice("/api/agent/me")).json.sections.includes("Deal room"));

  // What this made is erased, as the sweep would thirty days after it was deleted.
  assert.equal((await call(`/api/spaces/${room.id}`, { method: "DELETE", token: PAT.token, device: "d-pat" })).json.kept, true);
  assert.equal((await call(`/api/spaces/${second.id}`, { method: "DELETE", token: KIM.token, device: "d-kim" })).json.kept, true);
  assert.equal((await pat(docUrl("Deal room/Signed/terms"))).status, 400, "deleted, it is no section");
  db.run("UPDATE spaces SET deleted_at = deleted_at - ? WHERE deleted_at IS NOT NULL AND id IN (?, ?, ?)", 31 * DAY, room.id, second.id, data.id);
  await dailyRun();
  assert.equal(db.value("SELECT COUNT(*) FROM spaces WHERE kind = 'team'"), 0);
  assert.deepEqual((await pat("/api/agent/me")).json.sections, ["Library", "My files", "Shared with me"]);
  db.run("DELETE FROM notifications");
});

/* ---------- Workspace agents ---------- */

// The agent the tests below make, and the libraries they put it on.
let OPS_BOT;
let FINANCE_ROOM;
let OPS_ROOM;

/** Make a workspace agent as an owner does, and log one machine in. */
async function addWorkspaceAgent(token, name, scopes) {
  const body = nextCodeBody();
  const made = await call("/api/auth/agents", {
    method: "POST",
    token,
    body: { name, scopes, codeHash: sha256(body), expiresAt: Date.now() + HOUR, workspace: true },
  });
  assert.equal(made.status, 201, made.text);
  const login = await loginWith(agentCode(body), "slack-bot");
  assert.equal(login.status, 201, login.text);
  return { id: made.json.agent.id, name, token: login.json.token, scopes: login.json.scopes, login: login.json };
}

await test("workspace agents: an owner makes one that is nobody's — it sees Library and nothing of anybody's own; to a member it is not there to make, list or change, and the directory names it as nobody's", async () => {
  const body = nextCodeBody();
  const asked = { name: "Ops bot", scopes: ["comment", "edit"], codeHash: sha256(body), expiresAt: Date.now() + HOUR, workspace: true };
  const refused = await call("/api/auth/agents", { method: "POST", token: MEMBER, body: asked });
  assert.deepEqual([refused.status, refused.json.error], [403, "only an owner of this workspace makes a workspace agent"]);
  assert.equal(db.value("SELECT COUNT(*) FROM agents WHERE member_id IS NULL"), 0);

  const ops = await addWorkspaceAgent(OWNER, "Ops bot", ["comment", "edit"]);
  assert.equal(db.value("SELECT member_id FROM agents WHERE id = ?", ops.id), null, "it belongs to nobody");
  assert.deepEqual(ops.login.agent, { id: ops.id, name: "Ops bot", kind: "workspace" });
  const bot = as(ops);
  const me = (await bot("/api/agent/me")).json;
  assert.deepEqual([me.agent, me.person, me.sections], [{ id: ops.id, name: "Ops bot", kind: "workspace" }, null, ["Library"]]);
  assert.equal(db.value("SELECT COUNT(*) FROM spaces WHERE kind = 'private' AND created_by = ?", ops.id), 0, "no My files is made for it");

  // Listed to owners apart from everybody's own agents; to a member, not at all, and not there to change.
  const owners = (await call("/api/auth/agents", { token: OWNER })).json;
  assert.ok(!owners.agents.some((a) => a.id === ops.id));
  const listed = owners.workspaceAgents.find((a) => a.id === ops.id);
  assert.deepEqual([listed.memberId, listed.mine, listed.machines.map((m) => m.host)], [null, false, ["slack-bot"]]);
  const members = (await call("/api/auth/agents", { token: MEMBER })).json;
  assert.equal(members.workspaceAgents, undefined);
  assert.ok(!members.agents.some((a) => a.id === ops.id));
  for (const [method, path, sent] of [
    ["POST", `/api/auth/agents/${ops.id}`, { name: "Mine now" }],
    ["POST", `/api/auth/agents/${ops.id}/code`, { codeHash: sha256(nextCodeBody()), expiresAt: Date.now() + HOUR }],
    ["DELETE", `/api/auth/agents/${ops.id}`, undefined],
  ]) {
    assert.equal((await call(path, { method, token: MEMBER, body: sent })).status, 404, `${method} ${path}`);
  }
  assert.equal(db.value("SELECT name FROM agents WHERE id = ?", ops.id), "Ops bot");

  // Any owner renames it, changes what it may do and gives it a new code, which owners see waiting.
  const renamed = await call(`/api/auth/agents/${ops.id}`, { method: "POST", token: OWNER, body: { name: "Ops & Finance bot", scopes: ["comment", "edit"] } });
  assert.equal(renamed.status, 200, renamed.text);
  const fresh = await newCode(ops.id, nextCodeBody());
  assert.equal(fresh.status, 201, fresh.text);
  assert.equal((await call("/api/auth/agents", { token: OWNER })).json.workspaceAgents.find((a) => a.id === ops.id).code.id, fresh.json.code.id);
  assert.deepEqual((await call("/api/meta", { token: MEMBER })).json.people.find((p) => p.id === ops.id), {
    id: ops.id,
    name: "Ops & Finance bot",
    workspaceAgent: true,
  });
  // A permission it lacks says who can allow it.
  const publish = await bot("/api/agent/pages", { method: "PUT", body: { path: "Library/x" } });
  assert.deepEqual([publish.status, publish.json.error], [403, "this agent may not publish or stop publishing — an owner can allow it in Doklin, under Agents"]);

  // Library is everyone's, so it is its too.
  assert.equal((await put(bot, "Library/Ops/runbook", "# Runbook\n\nThe kestrel step.\n")).status, 201);
  // Nobody's My files, and nothing shared with it: each refused with its own sentence, and nothing written.
  const before = db.value("SELECT COUNT(*) FROM spaces");
  const mine = await put(bot, "My files/notes", "# Notes\n");
  assert.deepEqual(
    [mine.status, mine.json.error],
    [400, "A workspace agent has no My files: it works in Library and the private libraries it was added to — `doklin ls` lists them."],
  );
  const shared = await bot(docUrl("Shared with me/Deals/x"));
  assert.deepEqual(
    [shared.status, shared.json.error],
    [400, "Nothing is shared with a workspace agent: it works in Library and the private libraries it was added to — `doklin ls` lists them."],
  );
  assert.equal(db.value("SELECT COUNT(*) FROM spaces"), before);
  const lost = await bot(docUrl("Finance/q1"));
  assert.deepEqual([lost.status, lost.json.error], [400, "Finance/q1 is in no section. Say which: Library/Finance/q1 (everyone)."]);
  assert.deepEqual(
    (await bot("/api/agent/tree?dir=")).json.sections,
    [{ path: "Library", kind: "library" }],
    "the workspace's listing is Library alone",
  );
  OPS_BOT = ops;
});

await test("workspace agents: a private library's people put one on it — it opens the library and what sits in it as they do, writes and comments under its own name, and is told nothing; it is never put on something shared, and a personal agent is never put on anything", async () => {
  db.run("DELETE FROM notifications");
  const bot = as(OPS_BOT);
  const pat = as(PAT_BOT);
  const search = async (api, q) => {
    for (let round = 0; round < 6; round += 1) {
      const res = await api(searchUrl(q));
      if (res.status !== 202) return res.json.results.map((r) => r.path);
    }
    throw new Error("the search never finished indexing");
  };
  const finance = (await library(PAT.token, { name: "Finance", members: [ALICE.id] }, "d-pat")).json.space;
  assert.equal((await put(pat, "Finance/q1", "# Q1\n\nThe osprey ledger.\n")).status, 201);
  assert.equal((await put(pat, "My files/secret", "# Secret\n\nThe pangolin memo.\n")).status, 201);
  assert.equal((await bot(docUrl("Finance/q1"))).status, 400, "before it is put on the library, no such folder");

  const told = db.value("SELECT COUNT(*) FROM notifications");
  const added = await call(`/api/spaces/${finance.id}/members/${OPS_BOT.id}`, { method: "PUT", token: PAT.token, device: "d-pat" });
  assert.equal(added.status, 200, added.text);
  assert.deepEqual([added.json.space.members, added.json.space.agents], [[ALICE.id, PAT.member.id].sort(), [OPS_BOT.id]], "its people, and the agent apart");
  assert.equal(db.value("SELECT COUNT(*) FROM notifications"), told, "an agent is told nothing, and nobody is told of it");
  assert.deepEqual((await bot("/api/agent/me")).json.sections, ["Library", "Finance"]);
  assert.deepEqual((await bot("/api/agent/tree?dir=")).json.sections, [
    { path: "Library", kind: "library" },
    { path: "Finance", kind: "team", people: [ALICE.name, "Pat"].sort() },
  ]);
  assert.equal((await bot(docUrl("Finance/q1"))).text, "# Q1\n\nThe osprey ledger.\n");

  // It writes and comments under its own id and name.
  assert.equal((await put(bot, "Finance/q2", "# Q2\n\nThe heron ledger.\n")).status, 201);
  assert.equal(Object.values(spaceManifest(finance.id).files).find((f) => f.path === "q2.md").by, OPS_BOT.id);
  const said = await bot("/api/agent/comments", { method: "POST", body: { path: "Finance/q1", on: "osprey ledger", body: "Reconciled." } });
  assert.equal(said.status, 201, said.text);
  const threads = (await pat("/api/agent/comments?path=Finance/q1")).json.threads;
  assert.equal(threads.at(-1).comments.at(-1).author, "Ops & Finance bot");

  // What sits in the library opens for it; what is anybody's own does not, nor is it found.
  const pack = (await share(PAT.token, { name: "Board pack", members: [KIM.member.id], parent: finance.id })).json.space;
  assert.deepEqual([pack.above, pack.agents], [[ALICE.id, PAT.member.id].sort(), []], "who opens it from above is people alone");
  assert.equal((await put(pat, "Finance/Board pack/deck", "# Deck\n\nThe plover slide.\n")).status, 201);
  assert.equal((await bot(docUrl("Finance/Board pack/deck"))).text, "# Deck\n\nThe plover slide.\n");
  assert.deepEqual(await search(bot, "osprey"), ["Finance/q1"]);
  assert.deepEqual(await search(bot, "plover"), ["Finance/Board pack/deck"]);
  assert.deepEqual(await search(bot, "pangolin"), [], "Pat's My files is Pat's");

  // Never put on something shared, nor made part of a share as it is made.
  const onShare = await call(`/api/spaces/${pack.id}/members/${OPS_BOT.id}`, { method: "PUT", token: PAT.token, device: "d-pat" });
  assert.deepEqual([onShare.status, onShare.json.error], [409, "A workspace agent is added to a private library, never to something shared."]);
  const shareWith = await share(PAT.token, { name: "Side", members: [OPS_BOT.id] });
  assert.deepEqual([shareWith.status, shareWith.json.error], [400, "A workspace agent is added to a private library, never to something shared."]);
  // A personal agent is no workspace agent: it is never put on a library.
  const personal = await call(`/api/spaces/${finance.id}/members/${PAT_BOT.id}`, { method: "PUT", token: PAT.token, device: "d-pat" });
  assert.deepEqual([personal.status, personal.json.error], [404, "only a workspace agent can be added to a library"]);
  const withPersonal = await library(PAT.token, { name: "Odd", members: [PAT_BOT.id] }, "d-pat");
  assert.deepEqual([withPersonal.status, withPersonal.json.unknown], [400, [PAT_BOT.id]]);

  // A library made with it on from the start.
  const ops = await library(MEMBER, { name: "Ops", members: [OPS_BOT.id] });
  assert.equal(ops.status, 201, ops.text);
  assert.deepEqual([ops.json.space.members, ops.json.space.agents], [[ALICE.id], [OPS_BOT.id]]);
  assert.deepEqual((await bot("/api/agent/me")).json.sections, ["Library", "Finance", "Ops"]);

  // Taken off one by any of its people, it stops seeing it by its next request.
  assert.equal((await call(`/api/spaces/${finance.id}/members/${OPS_BOT.id}`, { method: "DELETE", token: MEMBER })).status, 204);
  assert.equal((await bot(docUrl("Finance/q1"))).status, 400);
  assert.deepEqual((await bot("/api/agent/me")).json.sections, ["Library", "Ops"]);
  const again = await call(`/api/spaces/${finance.id}/members/${OPS_BOT.id}`, { method: "DELETE", token: MEMBER });
  assert.deepEqual([again.status, again.json.error], [404, "that agent is not on this library"]);
  FINANCE_ROOM = finance;
  OPS_ROOM = ops.json.space;
});

await test("workspace agents: an agent is nobody — a library's last person does not leave it for the agent, and removed from the workspace leaves it with nobody, deleted and the superadmin told; deleting the agent takes it off every library", async () => {
  db.run("DELETE FROM notifications");
  const bot = as(OPS_BOT);
  // Alice is the one person on Ops, with the agent: she is its last person.
  const leave = await call(`/api/spaces/${OPS_ROOM.id}/members/${ALICE.id}`, { method: "DELETE", token: MEMBER });
  assert.deepEqual([leave.status, leave.json.error], [409, "A private library always has somebody in it, so its last person cannot leave. Add somebody else first, or delete the library."]);

  // Lena's library, with the agent on it: removing Lena leaves it with nobody.
  const LENA = await joinAs("lena@example.com", "Lena", "NNNNNNNNNNNNNNNNNNN1", "d-lena");
  const room = (await library(LENA.token, { name: "Payroll", members: [OPS_BOT.id] }, "d-lena")).json.space;
  assert.deepEqual((await bot("/api/agent/me")).json.sections, ["Library", "Ops", "Payroll"]);
  assert.equal((await call(`/api/auth/members/${LENA.member.id}`, { method: "DELETE", token: OWNER })).status, 204);
  assert.notEqual(db.value("SELECT deleted_at FROM spaces WHERE id = ?", room.id), null, "a library with only an agent on it has nobody");
  const sherin = (await call("/api/meta", { token: OWNER })).json.you.memberId;
  assert.deepEqual(db.rows("SELECT member_id, kind FROM notifications WHERE space_id = ?", room.id), [{ member_id: sherin, kind: "unowned" }]);
  assert.deepEqual((await bot("/api/agent/me")).json.sections, ["Library", "Ops"], "deleted, it is no section of the agent's either");
  assert.ok((await call("/api/spaces/unowned", { token: OWNER })).json.libraries.some((u) => u.id === room.id));
  // The superadmin takes it over: it comes back with them on it, and the agent still on it.
  const adopted = await call(`/api/spaces/${room.id}/adopt`, { method: "POST", token: OWNER });
  assert.equal(adopted.status, 200, adopted.text);
  assert.deepEqual([adopted.json.space.members, adopted.json.space.agents], [[sherin], [OPS_BOT.id]]);
  assert.deepEqual((await bot("/api/agent/me")).json.sections, ["Library", "Ops", "Payroll"]);

  // Removing an owner leaves a workspace agent alone: it is nobody's.
  assert.equal(db.value("SELECT COUNT(*) FROM agents WHERE id = ?", OPS_BOT.id), 1);

  // Deleted, the agent is off every library at once, and its machines are refused.
  assert.equal((await call(`/api/auth/agents/${OPS_BOT.id}`, { method: "DELETE", token: OWNER })).status, 204);
  assert.equal(db.value("SELECT COUNT(*) FROM space_members WHERE member_id = ?", OPS_BOT.id), 0);
  assert.equal((await bot("/api/agent/me")).status, 401);
  assert.deepEqual((await mySpaces(MEMBER)).find((x) => x.id === OPS_ROOM.id).agents, []);

  // What this made is erased, as the sweep would thirty days after it was deleted.
  for (const [id, token] of [
    [FINANCE_ROOM.id, PAT.token],
    [OPS_ROOM.id, MEMBER],
    [room.id, OWNER],
  ]) {
    assert.equal((await call(`/api/spaces/${id}`, { method: "DELETE", token })).status, 200, "kept when it holds something, erased now when not");
  }
  db.run("UPDATE spaces SET deleted_at = deleted_at - ? WHERE deleted_at IS NOT NULL AND (id = ?2 OR parent = ?2)", 31 * DAY, FINANCE_ROOM.id);
  await dailyRun();
  assert.equal(db.value("SELECT COUNT(*) FROM spaces WHERE kind = 'team'"), 0);
  db.run("DELETE FROM notifications");
});

/* ---------- What the account may spend ---------- */

const TODAY = Math.floor(Date.now() / DAY);
const tokenIdOf = async (token) => (await call("/api/meta", { token })).json.you.tokenId;

await test("limits: the probe, every poll, and an agent's me and login carry the plan's numbers; the plan is the superadmin's to set, and Free until they do", async () => {
  db.run("DELETE FROM settings");
  const bot = await addAgent("Counter", ["read"]);
  const free = (limits) => {
    const { plan, counts } = reported(limits);
    assert.deepEqual(plan, FREE_LIMITS);
    for (const [name, n] of Object.entries(counts)) assert.equal(typeof n, "number", `${name}: what everyone has reported`);
  };
  free((await call("/api/meta", { token: OWNER })).json.limits);
  free((await call("/api/meta", { token: MEMBER, device: OTHER_DEVICE })).json.limits);
  free((await call("/api/poll", { token: MEMBER, device: OTHER_DEVICE })).json.limits);
  free((await call("/api/poll", { method: "POST", token: MEMBER, device: OTHER_DEVICE, body: {} })).json.limits);
  free((await as(bot)("/api/agent/me")).json.limits);
  const keyMeta = await call("/api/meta", { token: KEY });
  assert.ok(keyMeta.json === null || !("limits" in keyMeta.json), "the key is nobody, and paces nothing");

  // Only the superadmin says which plan the account is on.
  const asMember = await call("/api/settings/plan", { method: "PUT", token: MEMBER, device: OTHER_DEVICE, body: { plan: "paid" } });
  assert.equal(asMember.status, 403);
  assert.equal(asMember.json.error, "only the workspace's superadmin can do that");
  assert.equal((await as(bot)("/api/settings/plan", { method: "PUT", body: { plan: "paid" } })).status, 403, "never an agent's");
  assert.equal((await call("/api/settings/plan", { method: "PUT", token: OWNER, body: { plan: "enterprise" } })).status, 400);
  assert.equal((await call("/api/settings/plan", { method: "PUT", token: OWNER, body: "not json" })).status, 400);
  assert.equal((await call("/api/settings/plan", { token: OWNER })).status, 405);
  assert.equal(db.value("SELECT COUNT(*) FROM settings"), 0, "none of that wrote anything");

  const paid = await call("/api/settings/plan", { method: "PUT", token: OWNER, body: { plan: "paid" } });
  assert.equal(paid.status, 200);
  const { plan: paidPlan, counts: paidCounts } = reported(paid.json.limits);
  assert.deepEqual(paidPlan, PAID_LIMITS, "the answer is the numbers the plan now has");
  assert.equal(typeof paidCounts.fleetToday, "number");
  assert.equal(db.value("SELECT value FROM settings WHERE key = 'plan'"), "paid");
  // Every device and agent hears it on its next request.
  assert.equal((await call("/api/poll", { token: MEMBER, device: OTHER_DEVICE })).json.limits.plan, "paid");
  assert.equal((await call("/api/meta", { token: MEMBER, device: OTHER_DEVICE })).json.limits.deviceCeiling, PAID_LIMITS.deviceCeiling);
  assert.equal((await as(bot)("/api/agent/me")).json.limits.cliDaily, PAID_LIMITS.cliDaily);
  const body = nextCodeBody();
  assert.equal((await newCode(bot.id, body)).status, 201);
  assert.equal((await loginWith(agentCode(body), "second-machine")).json.limits.cliDaily, PAID_LIMITS.cliDaily, "and a login answers with them");
  assert.equal((await call("/api/settings/plan", { method: "PUT", token: OWNER, body: { plan: "paid" } })).status, 200, "saying it again is no change");
  assert.equal((await call("/api/settings/plan", { method: "PUT", token: OWNER, body: { plan: "free" } })).json.limits.plan, "free");

  // A database that cannot say: the Free numbers, and no fleet.
  const failing = { ...env, DB: failingPast(/settings|usage/) };
  const down = (await call("/api/poll", { token: MEMBER, device: OTHER_DEVICE, bindings: failing })).json.limits;
  assert.deepEqual(down, { ...FREE_LIMITS, ...NOTHING_SAID });
  assert.deepEqual((await call("/api/meta", { token: MEMBER, device: OTHER_DEVICE, bindings: failing })).json.limits, { ...FREE_LIMITS, ...NOTHING_SAID });
  assert.equal((await call("/api/settings/plan", { method: "PUT", token: OWNER, body: { plan: "paid" }, bindings: failing })).status, 503);
  assert.equal(db.value("SELECT value FROM settings WHERE key = 'plan'"), "free");
});

await test("usage: x-doklin-used is the caller's own count of today — one row a credential, replaced, never added to — and fleetToday is today's sum; a malformed one is ignored, yesterday's is swept", async () => {
  db.run("DELETE FROM usage");
  const bot = await addAgent("Reporter", ["read"]);
  const [ownerTid, memberTid] = [await tokenIdOf(OWNER), await tokenIdOf(MEMBER)];
  const botTid = db.value("SELECT id FROM agent_tokens WHERE agent_id = ?", bot.id);
  const used = (n) => ({ "x-doklin-used": String(n) });

  const first = await call("/api/poll", { token: OWNER, headers: used(120) });
  assert.equal(first.status, 200);
  assert.deepEqual(db.rows("SELECT who, day, requests FROM usage"), [{ who: ownerTid, day: TODAY, requests: 120 }], "under its token id, on today");
  assert.equal(first.json.limits.fleetToday, 120);
  await call("/api/files", { token: MEMBER, device: OTHER_DEVICE, headers: used(30) });
  const agentMe = await as(bot)("/api/agent/me", { headers: used(7) });
  assert.equal(agentMe.json.limits.fleetToday, 157, "a device's, a person's other device's and an agent machine's, together");
  assert.equal(db.value("SELECT requests FROM usage WHERE who = ?", botTid), 7);

  // A report replaces the last one; sent again within the minute, it costs nothing.
  await call("/api/poll", { token: OWNER, headers: used(125) });
  assert.equal(db.value("SELECT requests FROM usage WHERE who = ?", ownerTid), 120, "a client that reports on every request writes a row a minute at most");
  db.run("UPDATE usage SET at = at - 61000 WHERE who = ?", ownerTid);
  await call("/api/poll", { token: OWNER, headers: used(125) });
  assert.equal(db.value("SELECT requests FROM usage WHERE who = ?", ownerTid), 125);
  assert.equal((await call("/api/poll", { token: OWNER })).json.limits.fleetToday, 162);

  // Not a count: ignored, and the request answered as ever.
  for (const bad of ["lots", "-5", "1.5", "", "1e3", "12345678901"]) {
    db.run("UPDATE usage SET at = at - 61000");
    const res = await call("/api/poll", { token: MEMBER, device: OTHER_DEVICE, headers: { "x-doklin-used": bad } });
    assert.equal(res.status, 200, bad);
  }
  assert.equal(db.value("SELECT requests FROM usage WHERE who = ?", memberTid), 30);

  // Yesterday's count is not today's, and the next report takes it out.
  db.run("INSERT INTO usage (who, day, requests, at) VALUES ('t-yesterday', ?, 5000, ?)", TODAY - 1, Date.now() - DAY);
  assert.equal((await call("/api/poll", { token: OWNER })).json.limits.fleetToday, 162);
  db.run("UPDATE usage SET at = at - 61000");
  await call("/api/poll", { token: MEMBER, device: OTHER_DEVICE, headers: used(31) });
  assert.equal(db.value("SELECT COUNT(*) FROM usage WHERE who = 't-yesterday'"), 0);
  // A bearer nobody holds reports nothing.
  await call("/api/poll", { token: "nobody", headers: used(999) });
  assert.equal(db.value("SELECT COUNT(*) FROM usage"), 3);
});

await test("cut-offs: x-doklin-cut is the caller's own count of its requests Cloudflare cut off, by UTC day — a row a credential and day, replaced, never added to, kept a week — and cutOffsToday and cutOffsWeek are everyone's sums; one that says nothing countable is ignored", async () => {
  db.run("DELETE FROM cut_offs");
  const bot = await addAgent("Cut short", ["read"]);
  const ownerTid = await tokenIdOf(OWNER);
  const botTid = db.value("SELECT id FROM agent_tokens WHERE agent_id = ?", bot.id);
  const cut = (raw) => ({ "x-doklin-cut": raw });
  const counts = (limits) => [limits.cutOffsToday, limits.cutOffsWeek];

  assert.deepEqual(counts((await call("/api/poll", { token: OWNER })).json.limits), [0, 0], "none reported: none");
  const first = await call("/api/poll", { token: OWNER, headers: cut(`${TODAY}:3,${TODAY - 2}:1`) });
  assert.equal(first.status, 200);
  assert.deepEqual(db.rows("SELECT who, day, count FROM cut_offs ORDER BY day"), [
    { who: ownerTid, day: TODAY - 2, count: 1 },
    { who: ownerTid, day: TODAY, count: 3 },
  ]);
  assert.deepEqual(counts(first.json.limits), [3, 4], "today's, and the week's with it");
  const agentMe = await as(bot)("/api/agent/me", { headers: cut(`${TODAY}:2`) });
  assert.deepEqual(counts(agentMe.json.limits), [5, 6], "a device's and an agent machine's, together");
  assert.equal(db.value("SELECT count FROM cut_offs WHERE who = ?", botTid), 2);

  // A report replaces the last one for its day, and is said again as often as it likes.
  await call("/api/poll", { token: OWNER, headers: cut(`${TODAY}:4,${TODAY - 2}:1`) });
  await call("/api/poll", { token: OWNER, headers: cut(`${TODAY}:4,${TODAY - 2}:1`) });
  assert.deepEqual(counts((await call("/api/poll", { token: OWNER })).json.limits), [6, 7]);

  // A day outside the week, or one still to come, is not counted.
  await call("/api/poll", { token: OWNER, headers: cut(`${TODAY - 7}:9,${TODAY + 1}:9`) });
  assert.deepEqual(counts((await call("/api/poll", { token: OWNER })).json.limits), [6, 7]);
  // Not a count: ignored, and the request answered as ever.
  for (const bad of ["lots", `${TODAY}`, `${TODAY}:-1`, `${TODAY}:1.5`, `${TODAY}:1:2`, `x:${TODAY}`, `${TODAY}:1234567`]) {
    const res = await call("/api/poll", { token: OWNER, headers: cut(bad) });
    assert.equal(res.status, 200, bad);
  }
  assert.deepEqual(counts((await call("/api/poll", { token: OWNER })).json.limits), [6, 7]);

  // Past the week a row goes, with the next report.
  db.run("INSERT INTO cut_offs (who, day, count) VALUES ('t-long-ago', ?, 50)", TODAY - 8);
  await as(bot)("/api/agent/me", { headers: cut(`${TODAY}:2`) });
  assert.equal(db.value("SELECT COUNT(*) FROM cut_offs WHERE who = 't-long-ago'"), 0);
  // A bearer nobody holds reports nothing.
  await call("/api/poll", { token: "nobody", headers: cut(`${TODAY}:99`) });
  assert.equal(db.value("SELECT COUNT(*) FROM cut_offs"), 3);
});

/** A rate-limit binding that lets `n` requests a key through: the shape of
 *  `[[ratelimits]]`, `limit({key}) → {success}`. */
class FakeLimit {
  constructor(n) {
    this.n = n;
    this.keys = [];
  }
  async limit({ key }) {
    this.keys.push(key);
    return { success: this.keys.filter((k) => k === key).length <= this.n };
  }
}

await test("loop catchers: past its binding's limit a bearer is told 429 with Retry-After: 60 before anything is done — a person's device and an agent's machine each by its token id; no binding, no check", async () => {
  const bot = await addAgent("Loopy", ["read"]);
  const devices = new FakeLimit(2);
  const agents = new FakeLimit(1);
  const bindings = { ...env, DEVICE_LIMIT: devices, AGENT_LIMIT: agents };
  const [ownerTid, memberTid] = [await tokenIdOf(OWNER), await tokenIdOf(MEMBER)];
  const botTid = db.value("SELECT id FROM agent_tokens WHERE agent_id = ?", bot.id);

  assert.equal((await call("/api/poll", { token: OWNER, bindings })).status, 200);
  assert.equal((await call("/api/meta", { token: OWNER, bindings })).status, 200);
  const usageBefore = db.rows("SELECT * FROM usage ORDER BY who");
  const over = await call("/api/poll", { method: "POST", token: OWNER, bindings, body: { name: "Mac", path: "Loop.md" }, headers: { "x-doklin-used": "9000" } });
  assert.equal(over.status, 429);
  assert.deepEqual(over.json, { error: "This device is sending too many requests — it will slow down by itself." });
  assert.equal(over.headers.get("retry-after"), "60");
  assert.deepEqual(db.rows("SELECT * FROM usage ORDER BY who"), usageBefore, "nothing was done for it — not even its report");
  assert.ok(!leaseRows().some((r) => r.path === "loop.md"), "…nor its beat");
  assert.equal((await call("/api/poll", { token: MEMBER, device: OTHER_DEVICE, bindings })).status, 200, "another person's device has a count of its own");

  assert.equal((await as(bot)("/api/agent/me", { bindings })).status, 200);
  const botOver = await as(bot)("/api/agent/tree", { bindings });
  assert.equal(botOver.status, 429, "an agent's machine, by its own binding");
  assert.equal(botOver.headers.get("retry-after"), "60");
  assert.deepEqual(devices.keys, [ownerTid, ownerTid, ownerTid, memberTid], "people are counted by their device's token");
  assert.deepEqual(agents.keys, [botTid, botTid], "agents by their machine's");

  // Nobody who is not signed in reaches it, and neither does the key.
  assert.equal((await call("/api/poll", { token: "nobody", bindings })).status, 401);
  assert.equal((await call("/api/meta", { token: KEY, bindings })).status, 200);
  assert.equal(devices.keys.length + agents.keys.length, 6);
  // Without the bindings — this whole file — nothing is checked, and a
  // binding that cannot answer stops nobody.
  assert.equal((await call("/api/poll", { token: OWNER })).status, 200);
  const broken = { limit: async () => { throw new Error("rate limiter unavailable"); } };
  assert.equal((await call("/api/poll", { token: OWNER, bindings: { ...env, DEVICE_LIMIT: broken } })).status, 200);
});

/* ---------- The daily sweep (sweep.ts) ---------- */

/* ---------- What a request costs ---------- */

await test("cost: at 4,900 files no request walks the file list — every statement it makes reads the rows it names, by an index, and nothing in the worker goes over every file; a search reads every name in a section once", async () => {
  const N = 4900;
  const files = {};
  for (let i = 0; i < N; i++) files[`Bulk/f${i % 49}/note ${i}.md`] = `# Note ${i}\n\nWords of note ${i}, and [the first](<../f0/note 0.md>).\n`;
  await freshWorkspace(files);
  const bot = await addAgent("Counter", ["edit"]);
  const api = as(bot);
  const at = (i) => `Library/Bulk/f${i % 49}/note ${i}`;
  // The search mirror and the links index, caught up a round a request.
  let rounds = 0;
  while ((await api(`/api/agent/search?q=${encodeURIComponent("note 1")}`)).status === 202) assert.ok((rounds += 1) < 400, "the mirror catches up");

  // Every walk over a collection of half the files or more, and every parse
  // or string of something list-sized, by where it was made.
  const BIG = N / 2;
  const seen = [];
  let on = false;
  const note = (what) => {
    if (!on) return;
    const frames = new Error().stack.split("\n").slice(3, 6).map((l) => l.trim().replace(/^at /, "").replace(/ \(.*$/, ""));
    seen.push(`${what} <- ${frames.join(" < ")}`);
  };
  const restore = [];
  const patch = (owner, name, wrap) => {
    const orig = owner[name];
    restore.push(() => (owner[name] = orig));
    owner[name] = wrap(orig);
  };
  for (const name of ["entries", "keys", "values"]) {
    patch(Object, name, (orig) => function (o) {
      const r = orig(o);
      if (r.length >= BIG) note(`Object.${name}`);
      return r;
    });
  }
  for (const C of [Map, Set]) {
    for (const name of ["entries", "keys", "values", "forEach", Symbol.iterator]) {
      if (!C.prototype[name]) continue;
      patch(C.prototype, name, (orig) => function (...a) {
        if (this.size >= BIG) note(`${C.name}.${String(name)}`);
        return orig.apply(this, a);
      });
    }
  }
  for (const name of ["map", "filter", "forEach", "find", "some", "every", "reduce", Symbol.iterator]) {
    patch(Array.prototype, name, (orig) => function (...a) {
      if (this.length >= BIG) note(`Array.${String(name)}`);
      return orig.apply(this, a);
    });
  }
  patch(JSON, "parse", (orig) => function (t, r) {
    if (typeof t === "string" && t.length > N * 50) note("JSON.parse");
    return orig.call(this, t, r);
  });
  patch(JSON, "stringify", (orig) => function (...a) {
    const out = orig.apply(this, a);
    if (typeof out === "string" && out.length > N * 50) note("JSON.stringify");
    return out;
  });

  /** The statements that walk a whole table, or every file of a section:
   *  a SCAN of one of the big tables, or a SEARCH of files by section alone. */
  const BIG_TABLES = new Set(["files", "f", "links", "tags", "search_text", "pages", "p"]);
  const walked = (ran) =>
    db.plans(ran).flatMap(({ sql, plan }) =>
      plan
        .filter((line) => {
          const scan = /^SCAN (\w+)/.exec(line);
          if (scan) return BIG_TABLES.has(scan[1]) && !/VIRTUAL TABLE/.test(line);
          return /^SEARCH (files|f) USING (COVERING )?(INDEX \w+|PRIMARY KEY) \(space_id=\?\)$/.test(line);
        })
        .map((line) => `${line}: ${sql.replace(/\s+/g, " ").slice(0, 160)}`),
    );

  let flip = 0;
  const seq = () => seqNow();
  // [the request, the whole-list walks it may make in the database, in the worker]
  const kinds = {
    read: [() => api(`/api/agent/doc?path=${encodeURIComponent(at(7))}&v=md`), 0, 0],
    info: [() => api(`/api/agent/doc?path=${encodeURIComponent(at(7))}&info=1`), 0, 0],
    ls: [() => api(`/api/agent/tree?dir=${encodeURIComponent("Library/Bulk/f7")}`), 0, 0],
    links: [() => api(`/api/agent/links?path=${encodeURIComponent(at(7))}&from=1&to=1`), 0, 0],
    // A search is asked of every document's name: one walk of the names in
    // each section it opens — Library, and the person's My files — in the database.
    search: [() => api(`/api/agent/search?q=${encodeURIComponent("note 4321")}`), 2, 0],
    write: [() => api(`/api/agent/doc?path=${encodeURIComponent(at(8))}&force=1`, { method: "PUT", body: `# Note 8\n\nNew words ${(flip += 1)}.\n` }), 0, 0],
    "dry move": [() => api("/api/agent/move", { method: "POST", body: { from: at(9), to: "Library/Bulk/f9/note nine", dryRun: true } }), 0, 0],
    move: [() => api("/api/agent/move", { method: "POST", body: (flip += 1) % 2 ? { from: at(10), to: "Library/Bulk/f10/ten" } : { from: "Library/Bulk/f10/ten", to: at(10) } }), 0, 0],
    "folder move": [() => api("/api/agent/move", { method: "POST", body: (flip += 1) % 2 ? { from: "Library/Bulk/f11", to: "Library/Bulk/eleven" } : { from: "Library/Bulk/eleven", to: "Library/Bulk/f11" } }), 0, 0],
    "device since": [() => call(`/api/files?since=${seq() - 1}`, { token: OWNER }), 0, 0],
    poll: [() => call("/api/poll", { token: OWNER }), 0, 0],
  };
  const kept = worker;
  try {
    for (const [kind, [ask, inDb, inWorker]] of Object.entries(kinds)) {
      worker = await anotherIsolate(`cost-${kind}`);
      for (const when of ["cold", "warm"]) {
        seen.length = 0;
        db.ran = [];
        on = true;
        const res = await ask();
        on = false;
        const ran = db.ran;
        db.ran = null;
        assert.equal(res.status, 200, `${kind}: ${res.text}`);
        const walks = walked(ran);
        assert.ok(walks.length <= inDb, `${kind}, ${when}: at most ${inDb} walks in the database, and it made ${walks.length}:\n${walks.join("\n")}`);
        assert.ok(seen.length <= inWorker, `${kind}, ${when}: at most ${inWorker} in the worker, and it went over everything ${seen.length} times:\n${seen.join("\n")}`);
      }
    }
  } finally {
    on = false;
    db.ran = null;
    worker = kept;
    for (const undo of restore.reverse()) undo();
  }
});

/* ---------- A change checks what it changed ---------- */

// The change check (manifest.ts, `changeProblem`) and the whole one beside it
// (`wholeListProblem`), compiled from the worker's own modules: a change made
// over a list that keeps every rule is refused by the one exactly when it is
// by the other.
const checks = await (async () => {
  const entry = path.join(workerDir, "src", "__checks.ts");
  const out = await build({
    configFile: false,
    logLevel: "warn",
    plugins: [
      {
        name: "checks-entry",
        resolveId: (id) => (id === entry ? id : null),
        load: (id) =>
          id === entry
            ? `export { wholeListProblem } from "./manifest";\nexport { ChangedIndex, StoredIndex } from "./documents";\nexport { FileList, readHead } from "./files";\nexport { linksIn, mayLinkToDocuments } from "./noteLinks";\nexport { linkKey } from "../../src/docLinks";\nexport { pageLinkOf } from "../../src/pageLink";\n`
            : null,
      },
    ],
    build: { write: false, target: "es2022", lib: { entry, formats: ["es"], fileName: "checks" } },
  });
  const chunk = (Array.isArray(out) ? out[0] : out).output.find((o) => o.type === "chunk");
  return import(`data:text/javascript,${encodeURIComponent(chunk.code)}`);
})();

await test("change check: a change to a list that keeps every rule is refused exactly when the whole list it leaves would be — files, tombstones, pages, tags and mounts, in every kind of section", async () => {
  const { wholeListProblem } = checks;
  // A fixed sequence, so a failure is the same failure every run.
  let seed = 0x5eed;
  const rand = () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const pick = (xs) => xs[Math.floor(rand() * xs.length)];
  const hex = (n) => Array.from({ length: n }, () => Math.floor(rand() * 16).toString(16)).join("");
  const BY = "m-0000aaaa";
  const entryOf = (p) => ({ path: p, rev: 1, hash: hex(64), size: 10, mtime: 1700000000000, by: BY });
  const folders = ["", "notes", "notes/deep", "Plans", "plans/q3"];
  const names = ["a.md", "B.md", "c.html", "a.meta.jsonl", "boards.json", "d.markdown", "e.png", "f.txt", ".hidden.md"];
  const pathOf = () => {
    const dir = pick(folders);
    return dir ? `${dir}/${pick(names)}` : pick(names);
  };
  const synced = (p) => /\.(md|markdown|mdown|mkd|html|meta\.jsonl)$/i.test(p) || /(^|\/)boards\.json$/.test(p);
  const isDoc = (p) => /\.(md|markdown|mdown|mkd|html)$/i.test(p);

  // One section of each kind: the folder shared from the library made for
  // this, so nothing it does is in anybody's My files but the owner's own,
  // which is put back with Library when this is done.
  const team = (await library(OWNER, { name: "Change checks" })).json.space.id;
  const sections = {
    library: "",
    private: (await myFiles(OWNER)).id,
    team,
    folder: (await share(OWNER, { name: "Change checks", parent: team })).json.space.id,
  };
  // Every section it changes is put back as it was after: Library and the
  // owner's My files are other tests' too.
  const spaces = Object.values(sections);
  const inThem = `space_id IN (${spaces.map(() => "?").join(", ")})`;
  const kept = Object.fromEntries(["files", "pages", "mounts", "sections"].map((t) => [t, db.rows(`SELECT * FROM ${t} WHERE ${inThem}`, ...spaces)]));
  const insert = (table, row) => db.run(`INSERT INTO ${table} (${Object.keys(row).join(", ")}) VALUES (${Object.keys(row).map(() => "?").join(", ")})`, ...Object.values(row));

  /** A list that keeps every rule, for a section of kind `of`, stored as the section's rows at number 10. */
  const baseOf = (of, space) => {
    const files = {};
    const lower = new Set();
    for (let i = 0; i < 24; i++) {
      const p = pathOf();
      if (!synced(p) || lower.has(p.toLowerCase())) continue;
      lower.add(p.toLowerCase());
      files[`f-${hex(12)}`] = entryOf(p);
    }
    const docs = Object.entries(files).filter(([, f]) => isDoc(f.path));
    const pub = {};
    for (const [fid] of docs.slice(0, 3)) pub[`page-${hex(6)}`] = { file: fid, by: BY, at: 1700000000000 };
    if (of === "library" && docs.length > 0) pub["home-page"] = { file: docs[0][0], by: BY, at: 1700000000000, root: true };
    const tombstones = { [`f-${hex(12)}`]: { path: "gone/old.md", rev: 2, ts: Date.now(), by: BY } };
    const m = { seq: 10, files, tombstones, public: pub, mounts: {} };
    if (of === "library") m.tags = [{ name: "status", values: ["Doing", "Done"] }];
    if (of === "private" || of === "team") m.mounts = { [`s-${hex(8)}`]: { dir: "notes", rev: 1, by: BY } };
    for (const t of ["files", "pages", "mounts"]) db.run(`DELETE FROM ${t} WHERE space_id = ?`, space);
    db.run("UPDATE sections SET seq = 10, horizon = 0, files = ?, gone = 1, tags = ?, pages_seq = 0, mounts_seq = 0, tags_seq = 0 WHERE space_id = ?", Object.keys(files).length, m.tags ? JSON.stringify(m.tags) : null, space);
    for (const [fid, f] of Object.entries(files)) insert("files", { space_id: space, fid, path: f.path, path_key: f.path.toLowerCase(), rev: f.rev, hash: f.hash, size: f.size, mtime: f.mtime, by_id: f.by, seq: 9, gone: 0 });
    for (const [fid, t] of Object.entries(tombstones)) insert("files", { space_id: space, fid, path: t.path, path_key: t.path.toLowerCase(), rev: t.rev, hash: "", size: 0, by_id: t.by, seq: 9, gone: 1, gone_at: t.ts });
    for (const [slug, p] of Object.entries(pub)) insert("pages", { slug, space_id: space, fid: p.file, by_id: p.by, at: p.at, root: p.root ? 1 : 0 });
    for (const [id, mt] of Object.entries(m.mounts)) insert("mounts", { space_id: space, id, dir: mt.dir, rev: mt.rev, by_id: mt.by });
    return m;
  };

  /** One random step of a change, as a device makes one: files and tombstones as they are left, pages, tags or mounts replaced. */
  const step = (m) => {
    const fids = Object.keys(m.files);
    const any = () => pick(fids);
    switch (pick(["write", "write", "add", "add", "move", "move", "remove", "tomb", "page", "unpage", "tags", "mounts", "bad"])) {
      case "write": {
        const fid = any();
        if (fid) m.files[fid] = { ...m.files[fid], rev: m.files[fid].rev + 1, hash: hex(64) };
        return;
      }
      case "add":
        m.files[`f-${hex(12)}`] = entryOf(pathOf());
        return;
      case "move": {
        const fid = any();
        if (fid) m.files[fid] = { ...m.files[fid], path: pathOf(), rev: m.files[fid].rev + 1 };
        return;
      }
      case "remove": {
        const fid = any();
        if (!fid) return;
        delete m.files[fid];
        // Mostly with its pages; sometimes left, which the list then drops with the file.
        if (rand() < 0.7) for (const [slug, e] of Object.entries(m.public)) if (e.file === fid) delete m.public[slug];
        return;
      }
      case "tomb": {
        const fid = `f-${hex(12)}`;
        m.tombstones[fid] = { path: pathOf(), rev: 1, ts: Date.now(), by: BY, ...(rand() < 0.2 ? { to: pick(["s-12345678", "nowhere", ""]) } : {}) };
        return;
      }
      case "page": {
        const fid = any();
        if (fid) m.public[pick([`page-${hex(6)}`, "app", "x"])] = { file: fid, by: BY, at: 1700000000000, ...(rand() < 0.2 ? { root: true } : {}), ...(rand() < 0.1 ? { title: "t".repeat(400) } : {}) };
        return;
      }
      case "unpage": {
        const slug = pick(Object.keys(m.public));
        if (slug) delete m.public[slug];
        return;
      }
      case "tags":
        m.tags = pick([[{ name: "status", values: ["Doing"] }], [{ name: "status", values: [] }, { name: "Status", values: [] }], []]);
        return;
      case "mounts":
        m.mounts = pick([{}, { [`s-${hex(8)}`]: { dir: "plans", rev: 1, by: BY } }, { nonsense: { dir: "x", rev: 1, by: BY } }]);
        return;
      case "bad": {
        // A file no device would write: no hash to speak of, no author, or a path that is no path.
        const fid = any();
        if (fid) m.files[fid] = pick([{ ...m.files[fid], hash: "nope" }, { ...m.files[fid], by: "nobody" }, { ...m.files[fid], path: "../up.md" }, { ...m.files[fid], rev: 0 }]);
        return;
      }
    }
  };

  let refused = 0;
  let stored = 0;
  try {
    for (let round = 0; round < 400; round++) {
      const of = pick(["library", "private", "team", "folder"]);
      const space = sections[of];
      const base = baseOf(of, space);
      const whole = (m) => wholeListProblem({ name: "Notes", ...m, files: m.files, tombstones: m.tombstones }, of);
      assert.equal(whole(base), null, `the base keeps every rule: ${JSON.stringify(whole(base))}`);
      const next = structuredClone(base);
      for (let i = 1 + Math.floor(rand() * 3); i > 0; i--) step(next);
      const res = await putList(next, { space, over: base });
      // What the list is left as: what was removed is gone a revision on, and when the change did
      // not say the pages, the pages of what was removed go with it.
      const left = structuredClone(next);
      for (const [fid, f] of Object.entries(base.files)) if (!left.files[fid] && !left.tombstones[fid]) left.tombstones[fid] = { path: f.path, rev: f.rev + 1, ts: 1, by: f.by };
      if (same(base.public, next.public)) for (const [slug, p] of Object.entries(left.public)) if (!left.files[p.file]) delete left.public[slug];
      const problem = whole(left);
      assert.ok(res.status === 200 || res.status === 400, `${of}, round ${round}: ${res.status} ${res.text}`);
      assert.equal(res.status === 200, problem === null, `${of}, round ${round}: the change was answered ${res.status} ${res.text}, the whole list says ${JSON.stringify(problem)}`);
      if (res.status === 200) stored += 1;
      else refused += 1;
    }
  } finally {
    for (const t of ["files", "pages", "mounts", "sections"]) {
      db.run(`DELETE FROM ${t} WHERE ${inThem}`, ...spaces);
      for (const row of kept[t]) insert(t, row);
    }
  }
  assert.ok(refused > 60 && stored > 60, `both kinds of change were made: ${refused} refused, ${stored} stored`);
});

await test("index: a change made over the stored list answers every question as the list it leaves, read afresh, would", async () => {
  const { ChangedIndex, StoredIndex, FileList, readHead } = checks;
  let seed = 0x1dea;
  const rand = () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const pick = (xs) => xs[Math.floor(rand() * xs.length)];
  // Each folder spelled one way; asked of in any case.
  const folders = ["", "notes", "notes/Deep", "Plans", "Plans/q3", "Plans/q3/x"];
  const names = ["a.md", "B.md", "c.html", "a.meta.jsonl", "d.markdown", "e.md", "F.md", "boards.json"];
  const pathOf = () => {
    const dir = pick(folders);
    return dir ? `${dir}/${pick(names)}` : pick(names);
  };
  // The list as it was (A), and as the change leaves it (B): two sections of the database.
  const [A, B] = ["s-1dea000a", "s-1dea000b"];
  for (const space of [A, B]) db.run("INSERT OR REPLACE INTO sections (space_id, seq) VALUES (?, 1)", space);
  const store = (space, fid, f) => {
    if (f) {
      db.run(
        `INSERT INTO files (space_id, fid, path, path_key, rev, hash, size, by_id, seq, gone) VALUES (?, ?, ?, ?, ?, '0123456789abcdef', 1, 'm-0000aaaa', 1, 0)
         ON CONFLICT (space_id, fid) DO UPDATE SET path = excluded.path, path_key = excluded.path_key, rev = excluded.rev, gone = 0`,
        space, fid, f.path, f.path.toLowerCase(), f.rev,
      );
    } else db.run("UPDATE files SET gone = 1, gone_at = 1 WHERE space_id = ? AND fid = ?", space, fid);
    db.run("UPDATE sections SET files = (SELECT COUNT(*) FROM files WHERE space_id = ?1 AND gone = 0) WHERE space_id = ?1", space);
  };
  const indexOf = async (space) => new StoredIndex(new FileList(db, await readHead(db, space)));
  let next = 0;
  const files = {};
  // One file a path, whatever its case: as every stored list is.
  const taken = (p, but) => Object.entries(files).some(([fid, f]) => fid !== but && f.path.toLowerCase() === p.toLowerCase());
  for (let i = 0; i < 30; i++) {
    const p = pathOf();
    if (taken(p)) continue;
    files[`f-${next++}`] = { path: p, rev: 1 };
    for (const space of [A, B]) store(space, `f-${next - 1}`, files[`f-${next - 1}`]);
  }
  const ids = (es) => es.map((e) => e?.fid ?? null);
  for (let round = 0; round < 300; round++) {
    const change = new ChangedIndex(await indexOf(A));
    const writes = [];
    for (let s = 1 + Math.floor(rand() * 3); s > 0; s--) {
      const fid = pick(Object.keys(files));
      const kind = pick(["add", "add", "move", "move", "write", "remove"]);
      if (kind === "add") {
        const p = pathOf();
        if (taken(p)) continue;
        const id = `f-${next++}`;
        files[id] = { path: p, rev: 1 };
        writes.push([id, files[id]]);
      } else if (kind === "move" && fid) {
        const p = pathOf();
        if (taken(p, fid)) continue;
        files[fid] = { ...files[fid], path: p, rev: files[fid].rev + 1 };
        writes.push([fid, files[fid]]);
      } else if (kind === "write" && fid) {
        files[fid] = { ...files[fid], rev: files[fid].rev + 1 };
        writes.push([fid, files[fid]]);
      } else if (kind === "remove" && fid) {
        delete files[fid];
        writes.push([fid, null]);
      }
    }
    for (const [fid, f] of writes) {
      await change.set(fid, f ? { path: f.path, rev: f.rev, hash: "0123456789abcdef", size: 1, by: "m-0000aaaa" } : null);
      store(B, fid, f);
    }
    const fresh = await indexOf(B);
    const where = `round ${round}`;
    assert.equal(change.size, fresh.size, `${where}: size`);
    assert.deepEqual(ids(await change.files([...Object.keys(files), "f-none"])), ids(await fresh.files([...Object.keys(files), "f-none"])), `${where}: files`);
    const paths = folders.flatMap((dir) => names.map((name) => (dir ? `${dir}/${name}` : name))).flatMap((p) => [p, p.toUpperCase()]);
    assert.deepEqual(ids(await change.atAll(paths)), ids(await fresh.atAll(paths)), `${where}: at`);
    for (const dir of folders) {
      for (const asked of dir ? [dir, dir.toUpperCase()] : [""]) {
        assert.deepEqual(ids(await change.under(asked)), ids(await fresh.under(asked)), `${where}: under ${asked}, by path`);
        assert.deepEqual((await change.first(asked))?.fid ?? null, (await fresh.first(asked))?.fid ?? null, `${where}: first ${asked}`);
        const [c, f] = [await change.children(asked), await fresh.children(asked)];
        assert.deepEqual(ids(c.files).sort(), ids(f.files).sort(), `${where}: what ${asked} holds`);
        const folderOf = (es) => es.map((e) => e.file.path.slice(asked ? asked.length + 1 : 0).split("/")[0].toLowerCase()).sort();
        assert.deepEqual(folderOf(c.folders), folderOf(f.folders), `${where}: the folders in ${asked}`);
        assert.deepEqual(ids(await change.page(asked, 1, 3)), ids(await fresh.page(asked, 1, 3)), `${where}: a page of ${asked}`);
        if (dir) assert.equal(await change.spelling(asked), await fresh.spelling(asked), `${where}: spelling ${asked}`);
      }
    }
    assert.deepEqual(ids(await change.all()).sort(), ids(await fresh.all()).sort(), `${where}: all`);
    for (const [fid, f] of writes) store(A, fid, f);
  }
  for (const space of [A, B]) {
    db.run("DELETE FROM files WHERE space_id = ?", space);
    db.run("DELETE FROM sections WHERE space_id = ?", space);
  }
});

await test("links: each link of a note is read where its text holds it, and reading only the sources that can hold a link finds every one", async () => {
  const { linksIn } = checks;
  let seed = 0x5eed;
  const rand = () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const pick = (xs) => xs[Math.floor(rand() * xs.length)];
  const below = (n) => 1 + Math.floor(rand() * n);
  // Notes as people and agents write them: the same link more than once,
  // and copies of links in code, which are no links.
  const links = ["[the plan](<Q3 plan.md>)", "[notes](notes.md)", "[Brief #5](Brief%20%235.md)", "[up](../Other/Up.md)", "[a source](https://example.com/a)",
    "[its page](https://doklin.cc/open#d=n.example.com&w=w1&f=f-1)", "[**bold** words](Deep/Note.md)", "[📄 Title](<2026-01-01 Note.md>)", "[part](notes.md#part)", "[`code` words](x.md)"];
  const words = ["words", "more words", "a line of prose", "**strong**", "*em*", "`code`", "`a [copy](notes.md) in code`", "&amp;", "<!-- a comment -->", "x_y", "a, b; c."];
  const inline = () => Array.from({ length: below(5) }, () => (rand() < 0.3 ? pick(links) : pick(words))).join(" ");
  const lines = (n, first = "", next = first) => Array.from({ length: n }, (_, i) => (i === 0 ? first : next) + inline()).join("\n");
  const blocks = [
    () => lines(below(3)),
    () => `${"#".repeat(below(3))} ${inline()}`,
    () => Array.from({ length: below(4) }, () => lines(below(2), "- ", "  ")).join("\n"),
    () => Array.from({ length: below(3) }, (_, i) => lines(below(2), `${i + 1}. `, "   ")).join("\n"),
    () => Array.from({ length: below(3) }, () => lines(1, pick(["- [ ] ", "- [x] "]))).join("\n"),
    () => `- ${inline()}\n  - ${inline()}\n  - ${lines(2, "", "    ")}\n- ${inline()}`,
    () => lines(below(3), "> "),
    () => `| a | b |\n|---|---|\n${Array.from({ length: below(3) }, () => `| ${inline()} | ${inline()} |`).join("\n")}`,
    () => `\`\`\`\n${lines(below(2))}\n\`\`\``,
    () => "---",
    () => "<!-- freeze: header -->",
  ];
  // The inline links the renderer's whole reading of the note has.
  const inlineLinks = (md) => {
    const out = [];
    const walk = (tokens) => {
      for (const t of tokens) {
        if (t.type === "link" && t.raw.startsWith("[") && t.raw.endsWith(")")) out.push(t.href);
        if (t.type === "table") for (const cell of [...t.header, ...t.rows.flat()]) walk(cell.tokens);
        for (const key of ["tokens", "items"]) if (Array.isArray(t[key])) walk(t[key]);
      }
    };
    walk(new Lexer({ gfm: true }).lex(md));
    return out;
  };
  let read = 0;
  for (let round = 0; round < 800; round++) {
    const md = Array.from({ length: below(10) }, () => pick(blocks)()).join("\n\n");
    const got = linksIn(md);
    assert.deepEqual(got.map((l) => l.href), inlineLinks(md), `the links of ${JSON.stringify(md)}`);
    got.forEach((link, k) => {
      read += 1;
      assert.ok(link.at, `link ${k} of ${JSON.stringify(md)} is not placed`);
      // It is where its text is when changing its address there changes it,
      // and no other.
      const mark = `moved-${k}.md`;
      const again = linksIn(md.slice(0, link.at.dest[0]) + mark + md.slice(link.at.dest[1]));
      assert.deepEqual(
        again.map((l) => l.href),
        got.map((l, j) => (j === k ? mark : l.href)),
        `link ${k} of ${JSON.stringify(md)} is placed at ${JSON.stringify(link.at)}, which is not where it is`,
      );
    });
  }
  assert.ok(read > 5000, `links read: ${read}`);
});

await test("links: a note said to link only to the web holds no link to a document or a page, whatever its markdown", async () => {
  const { linksIn, mayLinkToDocuments, linkKey, pageLinkOf } = checks;
  let seed = 0x11a;
  const rand = () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const pick = (xs) => xs[Math.floor(rand() * xs.length)];
  const dests = ["https://example.com/a", "http://x.org/b?c=d", "HTTPS://Example.com", "mailto:a@b.c", "<https://x.y/a b>", "https://doklin.cc/open#d=n.example.com&w=w1&f=f-1",
    "HTTPS://DOKLIN.CC/open#d=n.example.com&w=w1&f=f-1", "<https://doklin.cc/open#d=a&f=b>", "note.md", "Brief%20%235.md", "<Brief #5.md>", "../up/x.md", "/abs.md", "#heading",
    "folder/n.html", "x.md#part", "tel:123", "javascript:void(0)", "x:y.md", "", "\nhttps://e.com", " \n note.md", "\\https://e.com/x.md"];
  const pieces = ["text ", "\n", "\n\n", "`", "```\n", "\\", "[", "]", "(", ")", "![img]", "*", "> ", "- ", "| a | b |\n|---|---|\n| c | d |\n", "<", ">", "&#104;"];
  const link = () => `[${pick(["words", "a [b] c", "", "`code`", "x\\]"])}](${pick(dests)}${pick(["", ' "title"'])})`;
  let web = 0;
  for (let round = 0; round < 6000; round++) {
    let md = "";
    for (let i = Math.floor(rand() * 16); i > 0; i--) md += rand() < 0.4 ? link() : pick(pieces);
    if (mayLinkToDocuments(md)) continue;
    web += 1;
    for (const l of linksIn(md)) {
      assert.equal(linkKey(l.href), null, `said to link only to the web, yet links to a document: ${JSON.stringify(md)} → ${l.href}`);
      assert.equal(pageLinkOf(l.href), null, `said to link only to the web, yet links to a page: ${JSON.stringify(md)} → ${l.href}`);
    }
  }
  assert.ok(web > 1000, `notes said to link only to the web: ${web}`);
  assert.equal(mayLinkToDocuments("See [a source](https://example.com/a) and [another](<https://e.org/b c>)."), false);
  assert.equal(mayLinkToDocuments("See [the brief](Brief%20%235.md)."), true);
  assert.equal(mayLinkToDocuments("See [its page](https://doklin.cc/open#d=n.example.com&w=w&f=f)."), true);
});

/** Lay a section's list straight into the database: `files` as `[fid, path,
 *  seed]`, live, and `gone` as fids gone. */
const layList = (space, files, gone = []) => {
  db.run("INSERT INTO sections (space_id, seq, files, gone) VALUES (?, 1, ?, ?)", space, files.length, gone.length);
  for (const [fid, p, seed] of files) {
    db.run(
      "INSERT INTO files (space_id, fid, path, path_key, rev, hash, size, by_id, seq) VALUES (?, ?, ?, ?, 2, ?, 42, 'm-x', 1)",
      space, fid, p, p.toLowerCase(), blobHash(seed),
    );
  }
  for (const fid of gone) {
    db.run("INSERT INTO files (space_id, fid, path, path_key, rev, hash, size, by_id, seq, gone, gone_at) VALUES (?, ?, ?, ?, 3, '', 0, 'm-x', 1, 1, 1)", space, fid, `${fid}.md`, `${fid}.md`);
  }
};
/** Run `fn` with Library's list set aside, so it can lay one of its own; Library's comes back after. */
const libraryAside = async (fn) => {
  for (const t of ["sections", "files"]) db.run(`UPDATE ${t} SET space_id = 'set-aside' WHERE space_id = ''`);
  try {
    return await fn();
  } finally {
    for (const t of ["sections", "files"]) {
      db.run(`DELETE FROM ${t} WHERE space_id = ''`);
      db.run(`UPDATE ${t} SET space_id = '' WHERE space_id = 'set-aside'`);
    }
  }
};

await test("sweep: the cron deletes every copy its file list does not name once it is a day old — replaced, deleted, never named — in every section; a fresh upload, a named copy, the version store and a section the database holds no list of are left alone", async () => {
  const DAY = 24 * 60 * 60 * 1000;
  const bucket = new FakeR2();
  const bindings = { ...env, DATA: bucket };
  const put = async (key, body, age) => {
    await bucket.put(key, body);
    bucket.store.get(key).uploaded = new Date(Date.now() - age);
  };
  const old = DAY + 60_000;
  const copy = (prefix, fid, seed) => `${prefix}blobs/${fid}/${blobHash(seed)}`;
  const P = "spaces/p-0000000a/";
  const S = "spaces/s-0000000b/";
  await libraryAside(async () => {
    // Library, and a person's My files.
    layList("", [["f-plan", "Plan.md", "v2"]], ["f-gone"]);
    layList("p-0000000a", [["f-mine", "Mine.md", "m2"]]);
    try {
      await put(copy("", "f-plan", "v2"), "v2", old);
      await put(copy("", "f-plan", "v1"), "v1", old);
      await put(copy("", "f-gone", "gone"), "gone", old);
      await put(copy("", "f-runaway", "lost"), "lost", old);
      await put(copy("", "f-new", "fresh"), "fresh", DAY - 60_000);
      await put("versions/blobs/" + "a".repeat(64), "kept by its own collector", old);
      await put(copy(P, "f-mine", "m2"), "m2", old);
      await put(copy(P, "f-mine", "m1"), "m1", old);
      // A section whose list is not in the database: never one swept.
      await put(copy(S, "f-half", "half"), "half", old);

      const logged = [];
      const log = console.log;
      console.log = (line) => logged.push(line);
      try {
        await worker.scheduled({ cron: "17 3 * * *", scheduledTime: Date.now() }, bindings, { waitUntil() {} });
      } finally {
        console.log = log;
      }
      const has = (key) => bucket.store.has(key);
      assert.ok(has(copy("", "f-plan", "v2")), "the copy the list names stays");
      assert.ok(!has(copy("", "f-plan", "v1")), "a replaced version goes");
      assert.ok(!has(copy("", "f-gone", "gone")), "a deleted file's copy goes");
      assert.ok(!has(copy("", "f-runaway", "lost")), "an upload no list ever named goes");
      assert.ok(has(copy("", "f-new", "fresh")), "an upload under a day old waits for its change");
      assert.ok(has("versions/blobs/" + "a".repeat(64)), "the version store is not the sweep's");
      assert.ok(has(copy(P, "f-mine", "m2")) && !has(copy(P, "f-mine", "m1")), "a space is swept against its own list");
      assert.ok(has(copy(S, "f-half", "half")), "a section the database holds no list of is left alone");
      assert.deepEqual(logged, ["sweep: 4 copies deleted; 2 of 3 sections swept, 1 with no file list to read left alone"]);

      // A second run finds nothing more.
      console.log = () => {};
      try {
        await worker.scheduled({}, bindings, { waitUntil() {} });
      } finally {
        console.log = log;
      }
      const copies = [...bucket.store.keys()].filter((k) => /^(spaces\/[^/]+\/)?blobs\//.test(k)).sort();
      assert.deepEqual(copies, [copy("", "f-new", "fresh"), copy("", "f-plan", "v2"), copy(P, "f-mine", "m2"), copy(S, "f-half", "half")].sort(), "a second run takes nothing more");
    } finally {
      for (const t of ["sections", "files"]) db.run(`DELETE FROM ${t} WHERE space_id = 'p-0000000a'`);
    }
  });
});

await test("sweep: a run makes at most 28 calls to the bucket for the documents (the Drive has 16 more, and Workers Free allows 50), and starts each day at another section, so a bucket too big for one run is swept over the days that follow", async () => {
  const DAY = 24 * 60 * 60 * 1000;
  const bucket = new FakeR2();
  let calls = 0;
  const counted = new Proxy(bucket, {
    get(target, prop) {
      const v = target[prop];
      if (typeof v !== "function") return v;
      return (...a) => {
        calls += 1;
        return v.apply(target, a);
      };
    },
  });
  const bindings = { ...env, DATA: counted };
  // Sixty spaces whose lists are empty, each holding one old upload: two
  // calls each (list, delete) — more than one run's worth.
  const ids = Array.from({ length: 60 }, (_, i) => `s-${String(i).padStart(8, "0")}`);
  for (const id of ids) {
    layList(id, []);
    await bucket.put(`spaces/${id}/blobs/f-orphan/${"b".repeat(16)}`, "x");
    bucket.store.get(`spaces/${id}/blobs/f-orphan/${"b".repeat(16)}`).uploaded = new Date(Date.now() - 2 * DAY);
  }
  const left = () => [...bucket.store.keys()].filter((k) => k.includes("/blobs/")).length;
  const realNow = Date.now;
  const log = console.log;
  console.log = () => {};
  const perRun = [];
  try {
    for (let day = 0; day < 10 && left() > 0; day++) {
      Date.now = () => realNow() + day * DAY;
      calls = 0;
      await worker.scheduled({}, bindings, { waitUntil() {} });
      perRun.push(calls);
    }
  } finally {
    Date.now = realNow;
    console.log = log;
    db.run("DELETE FROM sections WHERE space_id LIKE 's-000000%'");
  }
  assert.ok(perRun.every((n) => n <= 28), `every run within 28 calls: ${perRun}`);
  assert.ok(perRun.length > 1, "one run could not reach them all");
  assert.equal(left(), 0, `all swept within ${perRun.length} days`);
});

/* ---------- The browser version ---------- */

/** What a browser adds, and no page can, to a request the app's own script
 *  makes with `fetch`. */
const OWN_SCRIPT = { "sec-fetch-site": "same-origin", "sec-fetch-mode": "cors", "sec-fetch-dest": "empty" };
const BROWSER_DEVICE = "d-browser";
/** A request as a signed-in browser makes one: no bearer, the cookie. */
const browser = (path, { cookie, headers = {}, ...rest } = {}) =>
  call(path, {
    device: BROWSER_DEVICE,
    ...rest,
    headers: { ...OWN_SCRIPT, ...(cookie ? { cookie: `__Host-doklin=${cookie}` } : {}), ...headers },
  });
/** A code for another device of `token`'s own person, as their app mints one. */
const codeFor = async (body, token) => {
  const made = await call("/api/auth/devices/code", {
    method: "POST",
    token,
    body: { codeHash: sha256(body), expiresAt: Date.now() + 60 * 60 * 1000 },
  });
  assert.equal(made.status, 201);
  return code(body);
};
/** The token a `Set-Cookie` hands over. */
const cookieOf = (res) => /^__Host-doklin=([^;]*);/.exec(res.headers.get("set-cookie") ?? "")?.[1] ?? null;
const COOKIE_GONE = "__Host-doklin=; Path=/; Secure; HttpOnly; SameSite=Strict; Max-Age=0";
const sharedManifest = () => listNow(OWNER);
const fileAt = (m, path) => Object.entries(m.files).find(([, f]) => f.path === path) ?? [null, null];
const blobText = async (fid, hash, prefix = "") => (await call(`/api${prefix}/blobs/${fid}/${hash}`, { token: OWNER })).text;
const SIDECAR = (id, body) =>
  `{"doklin":"meta","v":1}\n{"t":"mthread","id":"${id}","comments":[{"author":"Sherin","at":1782900000000,"body":"${body}"}]}\n`;

/** The owner's browser, signed in by the first test below. */
let WEB;
let WEB_TOKEN_ID;

await test("web: a browser signs in with a code and is handed a cookie, never the token — only the app's own script is answered, and the token is a browser's wherever it turns up", async () => {
  const typed = await codeFor("WEB00000000000000001", OWNER);
  const body = { code: typed, deviceId: BROWSER_DEVICE, deviceName: "Chrome on Windows" };

  // Another site, a form on a public page, a tool with no browser behind it.
  for (const headers of [
    {},
    { ...OWN_SCRIPT, "sec-fetch-site": "cross-site" },
    { ...OWN_SCRIPT, "sec-fetch-site": "same-site" },
    { ...OWN_SCRIPT, "sec-fetch-mode": "navigate", "sec-fetch-dest": "document" },
    { ...OWN_SCRIPT, "sec-fetch-mode": "no-cors" },
  ]) {
    const res = await call("/api/web/session", { method: "POST", body, headers });
    assert.equal(res.status, 403, JSON.stringify(headers));
    assert.equal(res.headers.get("set-cookie"), null);
  }
  assert.equal((await browser("/api/web/session", { method: "POST", body: { code: "nope" } })).status, 400);
  const unknown = await browser("/api/web/session", { method: "POST", body: { code: code("WEB0000000000000000Z") } });
  assert.equal(unknown.status, 401, "unknown and expired are one answer");
  assert.equal(unknown.headers.get("set-cookie"), null);

  const before = db.value("SELECT COUNT(*) FROM tokens");
  const signed = await browser("/api/web/session", { method: "POST", body });
  assert.equal(signed.status, 201, "…and none of the refusals above spent the code");
  assert.deepEqual(Object.keys(signed.json).sort(), ["member", "tokenId"], "no token in the body: script never holds it");
  assert.equal(signed.json.member.email, "sherin@example.com", "signed in as the person the code was for");
  const set = signed.headers.get("set-cookie");
  assert.ok(
    /^__Host-doklin=dkw_[a-f0-9]{64}; Path=\/; Secure; HttpOnly; SameSite=Strict; Max-Age=34560000$/.test(set),
    `the cookie: ${set}`,
  );
  WEB = cookieOf(signed);
  WEB_TOKEN_ID = signed.json.tokenId;
  assert.equal(db.value("SELECT COUNT(*) FROM tokens"), before + 1, "a browser is a device: one more row");
  assert.equal(db.value("SELECT device_name FROM tokens WHERE id = ?", WEB_TOKEN_ID), "Chrome on Windows");
  assert.equal(db.value("SELECT hash FROM tokens WHERE id = ?", WEB_TOKEN_ID), sha256(WEB), "stored by its hash, prefix and all");
  assert.equal((await browser("/api/web/session", { method: "POST", body })).status, 401, "a code is spent once");
  const devices = await call("/api/auth/devices", { token: OWNER });
  assert.ok(devices.json.devices.some((d) => d.id === WEB_TOKEN_ID && d.deviceName === "Chrome on Windows"), "listed with their other devices");

  // The cookie is the sign-in.
  const meta = await browser("/api/meta", { cookie: WEB });
  assert.equal(meta.status, 200);
  assert.equal(meta.json.you.tokenId, WEB_TOKEN_ID);
  assert.equal(meta.json.you.role, "superadmin", "the person's own role");
  assert.equal(cookieOf(meta), WEB, "the probe hands the cookie back, its 400 days starting over");
  assert.equal((await browser("/api/poll", { cookie: WEB })).headers.get("set-cookie"), null, "and nothing else does");

  // …but only on a request the app's own script made: an <img> on a public
  // page, a link somebody clicked and a ping carry the cookie too.
  for (const headers of [
    { "sec-fetch-dest": "image", "sec-fetch-mode": "no-cors" },
    { "sec-fetch-dest": "document", "sec-fetch-mode": "navigate" },
    { "sec-fetch-dest": "iframe", "sec-fetch-mode": "navigate" },
    { "sec-fetch-mode": "no-cors" },
    { "sec-fetch-site": "same-site" },
    { "sec-fetch-site": "cross-site" },
    { "sec-fetch-site": "none", "sec-fetch-mode": "navigate", "sec-fetch-dest": "document" },
  ]) {
    const res = await browser("/api/meta", { cookie: WEB, headers });
    assert.equal(res.status, 401, JSON.stringify(headers));
    assert.equal(res.headers.get("set-cookie"), null, "it is not told to drop a cookie that is good");
  }

  // The two ways in are kept apart, both ways.
  for (const [path, method] of [["/api/meta", "GET"], ["/api/files", "GET"], ["/api/files", "POST"], ["/api/web/doc", "PUT"], ["/api/auth/devices/code", "POST"]]) {
    const res = await call(path, { method, token: WEB, body: method === "GET" ? undefined : {} });
    assert.equal(res.status, 401, `a browser's token sent as a bearer: ${method} ${path}`);
  }
  const borrowed = await browser("/api/meta", { cookie: OWNER });
  assert.equal(borrowed.status, 401, "a Mac's token sent as the cookie");
  assert.equal(borrowed.headers.get("set-cookie"), COOKIE_GONE, "a cookie that is nobody's is taken back");
  assert.equal(borrowed.headers.get("clear-site-data"), null, "…and that is all: nothing was signed out");
  const both = await browser("/api/web/search?q=x", { cookie: WEB, token: OWNER });
  assert.equal(both.status, 403, "with an Authorization header the cookie is not looked at: this is the Mac asking");
  assert.ok(/browser version's/.test(both.json.error));
});

await test("web: a browser's sign-in is answered on /api/web and the reads a browser is built from, and on nothing else; nobody else's credential is answered on /api/web", async () => {
  const m = await sharedManifest();
  const [fid, file] = Object.entries(m.files)[0];
  const mine = await browser("/api/spaces/private", { method: "PUT", cookie: WEB });
  assert.equal(mine.status, 200, "its person's own My files, made on first asking");
  const space = mine.json.space.id;

  for (const [path, method, body] of [
    ["/api/meta", "GET"],
    ["/api/poll", "GET"],
    ["/api/poll", "POST", { name: "Chrome on Windows", path: file.path }],
    ["/api/files", "GET"],
    [`/api/blobs/${fid}/${file.hash}`, "GET"],
    [`/api/spaces/${space}/files`, "GET"],
    ["/api/notifications", "GET"],
    ["/api/notifications/read", "POST", { all: true }],
    ["/api/pages", "GET"],
  ]) {
    const res = await browser(path, { method, cookie: WEB, body });
    assert.equal(res.status, 200, `${method} ${path}`);
  }
  const here = await call("/api/poll", { token: OWNER });
  assert.equal(here.json.presence[BROWSER_DEVICE]?.name, "Chrome on Windows", "the beat says where the browser is, as a Mac's does");

  const copy = await browser(`/api/blobs/${fid}/${file.hash}`, { cookie: WEB });
  assert.equal(copy.headers.get("cache-control"), "private, max-age=31536000, immutable", "a stored copy never changes: the browser keeps it");
  assert.equal(copy.headers.get("vary"), "Cookie, Authorization", "…for the sign-in it was read with");
  assert.equal((await browser(`/api/blobs/${fid}/0000000000000000`, { cookie: WEB })).headers.get("cache-control"), "no-store", "a copy that is not there is not kept");

  for (const [path, method, body] of [
    ["/api/files", "POST", { seen: 0, files: [] }],
    [`/api/blobs/${fid}/${file.hash}`, "PUT", "x"],
    [`/api/spaces/${space}/files`, "POST", { seen: 0, files: [] }],
    ["/api/versions/index", "GET"],
    ["/api/versions/index", "PUT", {}],
    [`/api/versions/blobs/${"0".repeat(64)}`, "DELETE"],
    ["/api/workspace", "GET"],
    ["/api/workspace", "POST", { name: "Mine now" }],
    ["/api/settings/plan", "PUT", { plan: "paid" }],
    ["/api/auth/recover", "POST", { email: "mallory@example.com" }],
    ["/api/auth/join", "GET"],
    ["/api/spaces", "GET"],
    [`/api/spaces/${space}/versions/index`, "GET"],
    // Whom a note newly mentions, a browser's save says: this is a device's.
    ["/api/notifications/mentions", "POST", { items: [] }],
    ["/api/pages/notes", "PUT", {}],
    ["/api/admin/wipe", "POST", { confirm: "wipe" }],
    ["/api/agent/me", "GET"],
  ]) {
    const res = await browser(path, { method, cookie: WEB, body });
    assert.equal(res.status, 403, `${method} ${path}`);
    assert.ok(/not done from a browser|for agents/.test(res.json.error), `${method} ${path} says why: ${res.json.error}`);
  }
  assert.equal((await sharedManifest()).seq, m.seq, "and none of them was done");

  // /api/web is the browser's alone.
  for (const [path, method] of [["/api/web/doc?path=notes.md", "PUT"], ["/api/web/search?q=x", "GET"], ["/api/web/session", "DELETE"]]) {
    const person = await call(path, { method, token: OWNER, body: method === "GET" ? undefined : {} });
    assert.equal(person.status, 403, `a Mac's bearer: ${method} ${path}`);
    assert.ok(/browser version's/.test(person.json.error));
  }
  assert.equal((await browser("/api/web/nothing", { cookie: WEB })).status, 404);
  assert.equal((await browser("/api/web/doc/extra", { cookie: WEB })).status, 404);
  assert.equal((await browser("/api/web/doc?path=notes.md", { cookie: WEB })).status, 405, "a document is read from the stored copies, not from here");
  assert.equal((await browser("/api/web/session", { cookie: WEB })).status, 405);
  assert.equal((await browser("/api/web/search?q=x")).status, 401, "no cookie, nobody");
});

await test("web: people, devices and agents are a browser's too, by its person's role — a code it makes is a way in like any other, and outlasts the browser that made it", async () => {
  const me = (await browser("/api/meta", { cookie: WEB })).json.you.memberId;

  // A device of one's own: the line a browser made, joined as a Mac.
  const made = await browser("/api/auth/devices/code", {
    method: "POST",
    cookie: WEB,
    body: { codeHash: sha256("WEB000000000000000D1"), expiresAt: Date.now() + HOUR },
  });
  assert.equal(made.status, 201, made.text);
  const mac = await call("/api/auth/join", {
    method: "POST",
    body: { code: code("WEB000000000000000D1"), deviceId: "d-from-web", deviceName: "A Mac added from a browser" },
  });
  assert.equal(mac.status, 201);
  assert.ok(/^[a-f0-9]{64}$/.test(mac.json.token), "a Mac's sign-in: a bearer, with nothing in front");
  assert.equal(mac.json.member.id, me, "as the person whose browser made the code");
  assert.equal((await call("/api/files", { token: mac.json.token })).status, 200, "…and it syncs");

  const listed = await browser("/api/auth/devices", { cookie: WEB });
  assert.equal(listed.status, 200);
  assert.ok(listed.json.devices.some((d) => d.id === mac.json.tokenId && d.deviceName === "A Mac added from a browser"));
  assert.ok(listed.json.devices.some((d) => d.id === WEB_TOKEN_ID), "the browser itself is one of them");
  const own = await browser(`/api/auth/devices/${WEB_TOKEN_ID}`, { method: "DELETE", cookie: WEB });
  assert.equal(own.status, 409, "never the sign-in that is asking");
  assert.ok(/sign out of it instead/.test(own.json.error), own.json.error);
  assert.equal((await browser(`/api/auth/devices/${mac.json.tokenId}`, { method: "DELETE", cookie: WEB })).status, 204);
  const gone = await call("/api/poll", { token: mac.json.token });
  assert.deepEqual([gone.status, gone.json.removed], [401, true], "signed out from a browser, as from a Mac");

  // An agent of one's own, logged in with the code a browser made.
  const body = nextCodeBody();
  const added = await browser("/api/auth/agents", {
    method: "POST",
    cookie: WEB,
    body: { name: "Made in a browser", scopes: ["read", "comment"], codeHash: sha256(body), expiresAt: Date.now() + HOUR },
  });
  assert.equal(added.status, 201, added.text);
  const agent = added.json.agent.id;
  const login = await loginWith(agentCode(body), "a-linux-box");
  assert.equal(login.status, 201, login.text);
  assert.equal((await call("/api/agent/me", { token: login.json.token, device: null })).status, 200);
  const agents = await browser("/api/auth/agents", { cookie: WEB });
  const mine = agents.json.agents.find((a) => a.id === agent);
  assert.deepEqual([mine.mine, mine.machines.length], [true, 1]);
  assert.equal((await browser(`/api/auth/agents/${agent}`, { method: "POST", cookie: WEB, body: { name: "Renamed in a browser" } })).status, 200);
  const again = nextCodeBody();
  const recode = await browser(`/api/auth/agents/${agent}/code`, {
    method: "POST",
    cookie: WEB,
    body: { codeHash: sha256(again), expiresAt: Date.now() + HOUR },
  });
  assert.equal(recode.status, 201, recode.text);
  assert.equal((await browser(`/api/auth/agents/${agent}/tokens/${mine.machines[0].id}`, { method: "DELETE", cookie: WEB })).status, 204);
  assert.equal((await call("/api/agent/me", { token: login.json.token, device: null })).status, 401, "that machine is logged out");
  assert.equal((await browser(`/api/auth/agents/${agent}`, { method: "DELETE", cookie: WEB })).status, 204);
  assert.equal((await loginWith(agentCode(again), "late")).status, 401, "its code went with it");

  // People: an owner's, from a browser as from a Mac.
  assert.equal((await browser("/api/auth/members", { cookie: WEB })).status, 200);
  const invite = await browser("/api/auth/invites", {
    method: "POST",
    cookie: WEB,
    body: { email: "browser-only@example.com", name: "Bo", codeHash: sha256("WEB000000000000000P1"), expiresAt: Date.now() + DAY },
  });
  assert.equal(invite.status, 201, invite.text);
  assert.ok((await browser("/api/auth/invites", { cookie: WEB })).json.invites.some((i) => i.id === invite.json.invite.id));
  assert.equal((await browser(`/api/auth/invites/${invite.json.invite.id}`, { method: "DELETE", cookie: WEB })).status, 204);
  assert.equal(
    (await browser("/api/web/session", { method: "POST", body: { code: code("WEB000000000000000P1") } })).status,
    401,
    "a withdrawn code signs nobody in",
  );
  const second = await browser("/api/auth/invites", {
    method: "POST",
    cookie: WEB,
    body: { email: "browser-only@example.com", codeHash: sha256("WEB000000000000000P2"), expiresAt: Date.now() + DAY },
  });
  assert.equal(second.status, 201);

  // Somebody with no Mac at all: every device they will ever have starts here.
  const only = await browser("/api/web/session", {
    method: "POST",
    body: { code: code("WEB000000000000000P2"), deviceId: "d-only", deviceName: "Firefox on Linux" },
    device: "d-only",
  });
  assert.equal(only.status, 201);
  const theirs = cookieOf(only);
  const them = only.json.member.id;
  const asThem = (path, opts = {}) => browser(path, { cookie: theirs, device: "d-only", ...opts });
  assert.deepEqual((await asThem("/api/meta")).json.you.role, "member");
  const theirDevices = await asThem("/api/auth/devices");
  assert.deepEqual(theirDevices.json.devices.map((d) => d.id), [only.json.tokenId], "a member is told of their own devices only");
  const theirCode = await asThem("/api/auth/devices/code", {
    method: "POST",
    body: { codeHash: sha256("WEB000000000000000P3"), expiresAt: Date.now() + HOUR },
  });
  assert.equal(theirCode.status, 201, "another device of their own, with nobody's help");
  const phone = await call("/api/auth/join", { method: "POST", body: { code: code("WEB000000000000000P3"), deviceId: "d-phone", deviceName: "iPhone" } });
  assert.deepEqual([phone.status, phone.json.member.id], [201, them]);
  const theirAgent = await asThem("/api/auth/agents", {
    method: "POST",
    body: { name: "Bo's agent", scopes: ["read"], codeHash: sha256(nextCodeBody()), expiresAt: Date.now() + HOUR },
  });
  assert.equal(theirAgent.status, 201, "and an agent of their own");
  assert.equal((await asThem("/api/auth/agents")).json.agents.length, 1, "a member is listed their own agents only");
  // What an owner may do, a member may not, in a browser as anywhere.
  for (const [path, method, sent] of [
    ["/api/auth/invites", "GET"],
    ["/api/auth/invites", "POST", { email: "x@example.com", codeHash: sha256("x"), expiresAt: Date.now() + DAY }],
    [`/api/auth/members/${me}`, "PATCH", { role: "member" }],
    [`/api/auth/members/${me}`, "DELETE"],
  ]) {
    const res = await asThem(path, { method, body: sent });
    assert.equal(res.status, 403, `${method} ${path}`);
    assert.ok(/only an owner/.test(res.json.error), res.json.error);
  }
  assert.equal((await asThem(`/api/auth/devices/${WEB_TOKEN_ID}`, { method: "DELETE" })).status, 404, "somebody else's device is no device");

  // The owner's browser makes them an owner, and takes them off again.
  const promoted = await browser(`/api/auth/members/${them}`, { method: "PATCH", cookie: WEB, body: { role: "owner" } });
  assert.deepEqual([promoted.status, promoted.json.member.role], [200, "owner"]);
  assert.equal((await asThem("/api/auth/invites")).status, 200, "the role bites on their very next request");
  assert.equal((await browser(`/api/auth/members/${them}`, { method: "DELETE", cookie: WEB })).status, 204);
  const out = await asThem("/api/poll");
  assert.deepEqual([out.status, out.json.removed], [401, true]);
  assert.equal(out.headers.get("clear-site-data"), '"cache", "storage"');
  assert.equal((await call("/api/poll", { token: phone.json.token })).json.removed, true, "every device they had, the one a browser's code let in among them");
  assert.equal(db.value("SELECT COUNT(*) FROM agents WHERE member_id = ?", them), 0, "and their agents");
});

await test("web: sharing is a browser's too — a folder of My files is shared where it is, its files carried to the share in parts; a document on its own; people put on and taken off; renamed, deleted and restored", async () => {
  const mine = (await browser("/api/spaces/private", { method: "PUT", cookie: WEB })).json.space.id;
  const save = (path, body, space = mine) => browser(`/api/web/doc?space=${space}&path=${encodeURIComponent(path)}`, { method: "PUT", cookie: WEB, body });
  const move = (body) => browser("/api/web/move", { method: "POST", cookie: WEB, body });
  const mount = (id, body, space = mine) => browser(`/api/web/mount?space=${space}&id=${id}`, { method: "PUT", cookie: WEB, body });
  const manifestOf = (space) => readList(async (p) => (await browser(p, { cookie: WEB })).json, `/api/spaces/${space}`);
  const me = (await browser("/api/meta", { cookie: WEB })).json.you.memberId;
  const other = (await call("/api/meta", { token: MEMBER })).json.you.memberId;

  // A folder of My files. Twenty notes with their comments and two more
  // beneath: 42 files, where one request carries 16.
  for (let i = 0; i < 20; i += 1) {
    const name = `Work/board/n${String(i).padStart(2, "0")}.md`;
    assert.equal((await save(name, { md: { text: `# ${i}\n`, ifRev: null }, meta: { text: SIDECAR("m1", name), ifRev: null } })).status, 200);
  }
  for (const name of ["Work/board/Sub/Deep.md", "Work/board/Sub/Deeper/Last.md", "Work/other.md"]) {
    assert.equal((await save(name, { md: { text: `# ${name}\n`, ifRev: null } })).status, 200);
  }
  const page = await browser("/api/web/pages", { method: "PUT", cookie: WEB, body: { space: mine, path: "Work/board/n19.md", kind: "document", slug: "board-minutes" } });
  assert.equal(page.status, 201, page.text);
  const before = await manifestOf(mine);
  const fids = Object.keys(before.files).filter((fid) => before.files[fid].path.startsWith("Work/board/"));
  assert.equal(fids.length, 42);

  // Shared from a browser, by the route a Mac calls: it sits in My files, shared with whoever was named.
  const id = shareId();
  const made = await browser("/api/spaces", { method: "POST", cookie: WEB, body: { id, kind: "folder", name: "board", parent: mine, dir: "Work", was: "Work/board", members: [other] } });
  assert.equal(made.status, 201, made.text);
  const board = made.json.space;
  assert.deepEqual([board.kind, board.name, board.parent, board.owner, board.members, board.above], ["folder", "board", mine, me, [other], [me]]);
  const at = `/api/spaces/${board.id}`;
  assert.ok((await browser("/api/poll", { cookie: WEB })).json.spaces.some((x) => x.id === board.id), "the poll lists it from then on");
  assert.equal((await call(`${at}/files`, { token: MEMBER })).status, 200, "the person it is shared with opens it");
  assert.equal((await call(`${at}/files`, { token: KIM.token, device: "d-kim" })).status, 404, "and to everybody else it does not exist");

  // Where it sits is My files' manifest's to say, from the moment it is shared: the folder its item is
  // in, and where the item was. A browser says it again when the item moves inside My files.
  assert.deepEqual((await manifestOf(mine)).mounts, { [board.id]: { dir: "Work", rev: 1, by: me, was: "Work/board" } });
  const at0 = seqNow(mine);
  const same = await mount(board.id, { dir: "Work" });
  assert.deepEqual([same.status, same.json.seq], [200, at0], "said again, nothing is written");
  const elsewhere = await mount(board.id, { dir: "Elsewhere" });
  assert.deepEqual([(await manifestOf(mine)).mounts[board.id].dir, (await manifestOf(mine)).mounts[board.id].rev, elsewhere.json.seq], ["Elsewhere", 2, at0 + 1]);
  assert.equal((await mount(board.id, { dir: "Work" })).status, 200);
  for (const [bad, why] of [[{ dir: "../up" }, "not a folder"], [{ dir: 7 }, "not a path"], [{ was: "" }, "nowhere it was"]]) {
    const refused = await browser("/api/spaces", { method: "POST", cookie: WEB, body: { id: shareId(), kind: "folder", name: "x", parent: mine, ...bad } });
    assert.equal(refused.status, 400, why);
  }
  for (const [share, body, status, why] of [
    [board.id, { dir: "../up" }, 400, "not a folder of the section"],
    [board.id, {}, 400, "no folder said"],
    ["s-00000000", { dir: "" }, 404, "no such share"],
    [mine, { dir: "" }, 400, "My files is no share"],
  ]) {
    assert.equal((await mount(share, body)).status, status, why);
  }
  assert.equal((await mount(board.id, { dir: "" }, board.id)).status, 404, "it sits in My files, not in itself");
  assert.equal((await browser(`/api/web/mount?id=${board.id}`, { method: "PUT", cookie: WEB, body: { dir: "" } })).status, 404, "nor in Library");

  // Its files are carried to it — from the section it sits in to its own top.
  const ask = { from: { space: mine, path: "Work/board" }, to: { space: board.id, path: "" }, kind: "folder" };
  const parts = [];
  for (let left = 42; left > 0; ) {
    const part = await move(ask);
    assert.equal(part.status, 200, part.text);
    assert.deepEqual([part.json.kind, part.json.from, part.json.to], ["folder", "Work/board", ""]);
    parts.push(part.json.files);
    left -= part.json.files;
    assert.equal(part.json.remaining ?? 0, left, "each answer says how many files are still where they were");
    // Whole documents: no note is ever in one section and its comments in the other. And stopped
    // here, what is not yet carried is where only its owner reads it.
    const here = Object.values((await manifestOf(mine)).files).map((f) => f.path).filter((x) => x.startsWith("Work/board/"));
    for (const x of here.filter((x) => x.endsWith(".meta.jsonl"))) assert.ok(here.includes(x.replace(/\.meta\.jsonl$/, ".md")), x);
    assert.equal(here.length, left);
  }
  assert.deepEqual(parts, [16, 16, 10], "sixteen files a request, by path");
  let own = await manifestOf(mine);
  assert.deepEqual(Object.values(own.files).map((f) => f.path), ["Work/other.md"], "what was not in the folder stays My files' own");
  for (const fid of fids) assert.equal(own.tombstones[fid].to, board.id, "each with the tombstone that says where it went");
  let there = await manifestOf(board.id);
  assert.deepEqual(
    Object.values(there.files).map((f) => f.path).filter((x) => !x.endsWith(".meta.jsonl")).sort(),
    [...Array.from({ length: 20 }, (_, i) => `n${String(i).padStart(2, "0")}.md`), "Sub/Deep.md", "Sub/Deeper/Last.md"].sort(),
    "what was in the folder is what is in the share, at its top",
  );
  assert.equal(Object.values(there.files).filter((f) => f.path.endsWith(".meta.jsonl")).length, 20);
  for (const fid of fids) assert.ok(there.files[fid], "every file under the id it had");
  // Its page keeps its address, in the section it now belongs to.
  assert.ok(!own.public?.["board-minutes"]);
  assert.equal(there.public["board-minutes"].file, entryAt(there, "n19.md")[0]);
  assert.equal((await move(ask)).status, 404, "and nothing is left to ask for");

  // A folder that holds something shared moves, in its section, with it: the share sits where its folder now is.
  const renamedFolder = await move({ from: { space: mine, path: "Work" }, to: { space: mine, path: "Office" }, kind: "folder" });
  assert.equal(renamedFolder.status, 200, renamedFolder.text);
  own = await manifestOf(mine);
  assert.deepEqual([own.mounts[board.id].dir, own.mounts[board.id].rev, own.mounts[board.id].was], ["Office", 4, "Work/board"]);

  // A document on its own: its section holds it and nothing else.
  assert.equal((await save("Solo.md", { md: { text: "# Solo\n", ifRev: null }, meta: { text: SIDECAR("m1", "Solo.md"), ifRev: null } })).status, 200);
  const solo = (await browser("/api/spaces", { method: "POST", cookie: WEB, body: { id: shareId(), kind: "document", name: "Solo", parent: mine, was: "Solo", members: [other] } })).json.space;
  assert.deepEqual((await manifestOf(mine)).mounts[solo.id], { dir: "", rev: 1, by: me, was: "Solo" });
  const carried = await move({ from: { space: mine, path: "Solo.md" }, to: { space: solo.id, path: "Solo.md" }, kind: "document" });
  assert.equal(carried.status, 200, carried.text);
  assert.deepEqual(Object.values((await manifestOf(solo.id)).files).map((f) => f.path).sort(), ["Solo.md", "Solo.meta.jsonl"]);
  const second = await save("Second.md", { md: { text: "# Second\n", ifRev: null } }, solo.id);
  assert.equal(second.status, 409, "nothing else goes in a shared document's section");
  assert.match(second.json.error, /holds that document and nothing else/);
  // The person it is shared with edits it, and renames it: the share is called what its file is.
  const theirs = await listNow(MEMBER, solo.id);
  const edited = structuredClone(theirs);
  for (const f of Object.values(edited.files)) f.path = f.path.replace(/^Solo/, "Duet");
  const put = (want) => putList(want, { token: MEMBER, space: solo.id, over: theirs });
  // …and cannot take it out of its section: only the people of the folder it sits in move or delete it.
  const emptied = await put({ ...edited, files: {} });
  assert.equal(emptied.status, 409);
  assert.match(emptied.json.error, /You can leave it instead/);
  assert.equal((await put(edited)).status, 200);
  assert.equal((await browser("/api/poll", { cookie: WEB })).json.spaces.find((x) => x.id === solo.id).name, "Duet");
  assert.equal((await browser(`/api/spaces/${solo.id}`, { method: "PATCH", cookie: WEB, body: { name: "Trio" } })).status, 409, "a shared document is renamed by renaming its file");

  // Who it is shared with: anyone on it adds and takes off, from a browser as from a Mac.
  assert.equal((await browser(`${at}/members/m-00000000`, { method: "PUT", cookie: WEB })).status, 404, "only people here");
  assert.equal((await browser(`${at}/members/${other}`, { method: "DELETE", cookie: WEB })).status, 204);
  assert.equal((await call(`${at}/files`, { token: MEMBER })).status, 404);
  assert.equal((await browser(`${at}/members/${me}`, { method: "DELETE", cookie: WEB })).status, 409, "its owner is not taken off");
  const added = await browser(`${at}/members/${other}`, { method: "PUT", cookie: WEB });
  assert.deepEqual([added.status, added.json.space.members], [200, [other]]);
  // Renamed, a shared folder: its name is the share's own.
  const renamed = await browser(at, { method: "PATCH", cookie: WEB, body: { name: "Board papers" } });
  assert.deepEqual([renamed.status, renamed.json.space.name], [200, "Board papers"]);
  assert.equal((await browser(`/api/spaces/${mine}`, { method: "DELETE", cookie: WEB })).status, 409, "My files is not deleted, from a browser either");

  // A folder moved back out, to a name: nothing is lost.
  const back = { from: { space: board.id, path: "Sub" }, to: { space: mine, path: "papers" }, kind: "folder" };
  const out = await move(back);
  assert.deepEqual([out.status, out.json.files, out.json.remaining], [200, 2, undefined], "a folder one request carries says nothing of parts");
  own = await manifestOf(mine);
  assert.ok(fileAt(own, "papers/Deep.md")[0] && fileAt(own, "papers/Deeper/Last.md")[0]);

  // Deleted for everyone on it, from a browser: kept, and restored from one.
  const gone = await browser(at, { method: "DELETE", cookie: WEB });
  assert.deepEqual([gone.status, gone.json], [200, { deleted: true, kept: true }]);
  assert.equal((await browser(`${at}/files`, { cookie: WEB })).status, 404);
  assert.equal((await pub("/board-minutes")).status, 404);
  const listed = (await browser("/api/poll", { cookie: WEB })).json.spaces.find((x) => x.id === board.id);
  assert.ok(listed.deletedAt > 0, "the poll says it can be restored");
  const restored = await browser(`${at}/restore`, { method: "POST", cookie: WEB });
  assert.deepEqual([restored.status, restored.json.space.members], [200, [other]]);
  assert.equal((await pub("/board-minutes")).status, 200);
  // One that holds nothing is erased: the document, once it is moved back out.
  const outAgain = await move({ from: { space: solo.id, path: "Duet.md" }, to: { space: mine, path: "Duet.md" }, kind: "document" });
  assert.equal(outAgain.status, 200, outAgain.text);
  const erased = await browser(`/api/spaces/${solo.id}`, { method: "DELETE", cookie: WEB });
  assert.deepEqual([erased.json.kept, erased.json.remaining], [false, false]);
  assert.deepEqual([...fake.store.keys()].filter((k) => k.startsWith(`spaces/${solo.id}/`)), []);
  assert.equal((await browser(at, { method: "DELETE", cookie: WEB })).json.kept, true);
  assert.equal((await browser("/api/web/pages?slug=board-minutes", { method: "DELETE", cookie: WEB })).status, 404, "a deleted share's page is nobody's to stop: it answers nowhere");
});

await test("web: a note and its comments are saved in one manifest write, each over the revision that was read — and when either has moved on, neither is written", async () => {
  const start = await sharedManifest();
  const save = (path, body, extra = "") => browser(`/api/web/doc?path=${encodeURIComponent(path)}${extra}`, { method: "PUT", cookie: WEB, body });
  const TEXT = "# Browser\n\nThe {==opening==}{>>#m1web<<} is here.\n";

  const held = seqNow();
  const made = await save("browser/First.md", { md: { text: TEXT, ifRev: null }, meta: { text: SIDECAR("m1web", "stronger"), ifRev: null } });
  assert.equal(made.status, 200);
  let m = await sharedManifest();
  assert.equal(m.seq, start.seq + 1, "one write for both files");
  assert.equal(made.json.seq, seqNow(), "…and the answer is the number the list is at");
  assert.equal(made.json.seq, held + 1, "…one past the number it was made over: a browser that held that one need not read it again");
  const [mdFid, md] = fileAt(m, "browser/First.md");
  const [metaFid, meta] = fileAt(m, "browser/First.meta.jsonl");
  assert.deepEqual([md.path, md.rev, meta.path, meta.rev], ["browser/First.md", 1, "browser/First.meta.jsonl", 1]);
  assert.deepEqual(made.json.md, { fid: mdFid, ...md }, "each file as the manifest now has it");
  assert.deepEqual(made.json.meta, { fid: metaFid, ...meta });
  assert.equal(md.by, (await browser("/api/meta", { cookie: WEB })).json.you.memberId, "signed with the person, as their Mac's write would be");
  assert.equal(await blobText(mdFid, md.hash), TEXT, "the text as the editor made it, markers and all");
  assert.equal(await blobText(metaFid, meta.hash), SIDECAR("m1web", "stronger"));

  // Each part on its own, over what was read.
  const again = await save("browser/First.md", { md: { text: `${TEXT}\nMore.\n`, ifRev: 1 } });
  assert.equal(again.status, 200);
  assert.equal(again.json.md.rev, 2);
  assert.equal(again.json.meta, undefined, "the comments were not sent, so they were not touched");
  const reply = await save("browser/first", { meta: { text: SIDECAR("m1web", "stronger still"), ifRev: 1 } });
  assert.equal(reply.status, 200, "named by its stem, in any case");
  assert.equal(reply.json.meta.rev, 2);
  assert.equal(reply.json.meta.fid, metaFid, "the same file, a revision on");

  // Moved on: the text, then the comments while the text is fine.
  const settled = seqNow();
  const stale = await save("browser/First.md", { md: { text: "mine", ifRev: 1 }, meta: { text: SIDECAR("m1web", "x"), ifRev: 2 } });
  assert.equal(stale.status, 409);
  assert.deepEqual([stale.json.part, stale.json.rev], ["md", 2], "which part, and where it is now");
  const half = await save("browser/First.md", { md: { text: "mine", ifRev: 2 }, meta: { text: SIDECAR("m1web", "x"), ifRev: 1 } });
  assert.equal(half.status, 409);
  assert.deepEqual([half.json.part, half.json.rev], ["meta", 2]);
  const taken = await save("browser/First.md", { md: { text: "mine", ifRev: null } });
  assert.deepEqual([taken.status, taken.json.part, taken.json.rev], [409, "md", 2], "a note that must not exist yet, and does");
  const gone = await save("browser/Never.md", { md: { text: "mine", ifRev: 3 } });
  assert.deepEqual([gone.status, gone.json.part, gone.json.rev], [409, "md", null], "a note that was read, and is gone");
  assert.equal(seqNow(), settled, "nothing was written by any of them");
  assert.equal((await sharedManifest()).files[mdFid].rev, 2, "…not even the half that was fine");

  // The same bytes are not a revision, and wake no Mac.
  const same = await save("browser/First.md", { md: { text: `${TEXT}\nMore.\n`, ifRev: 2 } });
  assert.deepEqual([same.status, same.json.md.rev, same.json.seq], [200, 2, settled]);

  // A thread is a person's to remove by editing: nothing polices the markers.
  const plain = await save("browser/First.md", { md: { text: "# Browser\n\nNo comments now.\n", ifRev: 2 }, meta: { text: '{"doklin":"meta","v":1}\n', ifRev: 2 } });
  assert.equal(plain.status, 200);
  assert.deepEqual([plain.json.md.rev, plain.json.meta.rev], [3, 3]);

  // A new note has nothing in it yet.
  const empty = await save("browser/Empty.md", { md: { text: "", ifRev: null } });
  assert.deepEqual([empty.status, empty.json.md.rev, empty.json.md.size], [200, 1, 0]);
  assert.equal(await blobText(empty.json.md.fid, empty.json.md.hash), "");

  // What is asked wrongly, or of nothing.
  assert.equal((await save("browser/First.md", {})).status, 400);
  assert.equal((await save("browser/First.md", { md: { text: "x" } })).status, 400, "ifRev is said, null included");
  assert.equal((await save("browser/First.md", { md: { text: 1, ifRev: 3 } })).status, 400);
  assert.equal((await save("browser/First.md", { meta: "text" })).status, 400);
  assert.equal((await save("browser/First.md", { md: { text: "x", ifRev: 0 } })).status, 400);
  assert.equal((await save("browser/Never.md", { meta: { text: SIDECAR("m1", "x"), ifRev: null } })).status, 404, "comments on no document");
  assert.equal((await save("browser/Page.html", { md: { text: "x", ifRev: null } })).status, 400, "an html page is not written here");
  assert.equal((await save("browser/First.meta.jsonl", { md: { text: "x", ifRev: null } })).status, 400, "the sidecar is saved as the document's comments");
  assert.equal((await save("browser/chart.png", { md: { text: "x", ifRev: null } })).status, 400, "only documents sync");
  assert.equal(seqNow(), empty.json.seq);

  // A section is named by its id, and its paths are its own.
  const space = (await browser("/api/spaces/private", { method: "PUT", cookie: WEB })).json.space.id;
  const priv = await save("Diary.md", { md: { text: "# Diary\n", ifRev: null } }, `&space=${space}`);
  assert.equal(priv.status, 200);
  const inSpace = await listNow(OWNER, space);
  assert.equal(inSpace.files[priv.json.md.fid].path, "Diary.md", "as the space stores it: no My files/ in front");
  assert.equal(fileAt(await sharedManifest(), "Diary.md")[0], null, "…and not in the shared workspace");
  assert.equal((await browser("/api/poll", { cookie: WEB })).json.spaces.find((x) => x.id === space).seq, priv.json.seq, "the poll is told the space's number");
  assert.equal((await save("x.md", { md: { text: "x", ifRev: null } }, "&space=s-00000000")).status, 404, "a folder they are not in is no folder");
  assert.equal((await save("x.md", { md: { text: "x", ifRev: null } }, "&space=nope")).status, 400);
});

/* ---------- Mentions: whom a write newly mentions ---------- */

/** A document's person records, from its sidecar's text. */
const peopleRecordsOf = (text) =>
  recordsOf(text ?? "")
    .filter((r) => r.t === "person")
    .map(({ id, member }) => ({ id, member }))
    .sort((a, b) => (a.id < b.id ? -1 : 1));
/** A sidecar that says whom each name means, with one comment. */
const PEOPLE = (people, body = "") =>
  `{"doklin":"meta","v":1}\n` +
  (body ? `{"t":"mthread","id":"m1ppl","comments":[{"author":"Sherin","at":1782900000000,"body":${JSON.stringify(body)}}]}\n` : "") +
  people.map(([id, member]) => `{"t":"person","id":"${id}","member":"${member}"}\n`).join("");
/** Every mention told, as (whom, who by, where, which file), in the order of whom. */
const mentionRows = () =>
  db
    .rows("SELECT member_id, actor, space_id, file_id FROM notifications WHERE kind = 'mention' ORDER BY member_id, file_id")
    .map((r) => [r.member_id, r.actor, r.space_id, r.file_id]);
let MAYA;
let BO;

await test("mentions: a browser's save says whom it newly mentions — each of them is told of the note once it has landed, never the one who wrote it; a save that is refused tells nobody", async () => {
  MAYA = await joinAs("maya@example.com", "Maya Chen", "MAYAMAYAMAYAMAYAMAYA", "d-maya");
  BO = await joinAs("bo@example.com", "Bo Li", "BQBQBQBQBQBQBQBQBQBQ", "d-bo");
  db.run("DELETE FROM notifications");
  const save = (path, body) => browser(`/api/web/doc?path=${encodeURIComponent(path)}`, { method: "PUT", cookie: WEB, body });
  const sherin = (await browser("/api/meta", { cookie: WEB })).json.you.memberId;
  const [maya, bo] = [MAYA.member.id, BO.member.id];

  const made = await save("mentions/Plan.md", {
    md: { text: "For @Maya Chen\n", ifRev: null },
    meta: { text: PEOPLE([["maya chen", maya]]), ifRev: null },
    mentions: [maya, sherin, "nobody"],
  });
  assert.equal(made.status, 200, made.text);
  const note = made.json.md.fid;
  assert.deepEqual(mentionRows(), [[maya, sherin, "", note]], "the note's file, in its section; not the writer, not an id nobody has");
  assert.deepEqual(Object.keys(made.json).sort(), ["md", "meta", "seq"], "the answer is the save's own");

  // A comment alone: its mention is the note's, not the sidecar's.
  const reply = await save("mentions/Plan.md", { meta: { text: PEOPLE([["bo li", bo], ["maya chen", maya]], "@Bo Li ?"), ifRev: 1 }, mentions: [bo] });
  assert.equal(reply.status, 200, reply.text);
  assert.deepEqual(mentionRows(), [[bo, sherin, "", note], [maya, sherin, "", note]].sort());

  // A save with nobody new says nothing, and one that is refused tells nobody.
  assert.equal((await save("mentions/Plan.md", { md: { text: "For @Maya Chen, still\n", ifRev: 1 } })).status, 200);
  const stale = await save("mentions/Plan.md", { md: { text: "x", ifRev: 1 }, mentions: [ALICE.id] });
  assert.equal(stale.status, 409);
  for (const mentions of ["maya", [7], {}]) {
    assert.equal((await save("mentions/Plan.md", { md: { text: "y", ifRev: 2 }, mentions })).status, 400, JSON.stringify(mentions));
  }
  assert.equal(mentionRows().length, 2);
  assert.equal(textAt("mentions/Plan.md"), "For @Maya Chen, still\n", "and what was malformed wrote nothing");

  // Maya's list says who and where; a browser of hers names the note by the file.
  const told = (await notified(MAYA.token, "d-maya")).notifications;
  assert.deepEqual(told.map(plain), [{ kind: "mention", actor: sherin, space: "", file: note, read: false }]);
});

await test("mentions: an agent's write gives a name exactly one person has its record, tells whom it newly mentions — its own person too — and answers which names are mentions and which are not", async () => {
  db.run("DELETE FROM notifications");
  await joinAs("sam1@example.com", "Sam Lee", "SAMSAMSAMSAMSAMSAMSA", "d-sam1");
  await joinAs("sam2@example.com", "Sam Lee", "SAM2SAM2SAM2SAM2SAM2", "d-sam2");
  const pat = as(PAT_BOT);
  const [maya, bo, patId] = [MAYA.member.id, BO.member.id, PAT.member.id];
  const gone = db.value("SELECT name FROM members WHERE disabled = 1 ORDER BY id LIMIT 1");
  assert.ok(gone, "somebody was removed");

  const text = `# Plan\n\nAsk @maya chen and @Pat, not @Sam Lee, @${gone} or @Pat's bot.\n\n\`@Bo Li\` is code, and bo@Maya Chen is no mention.\n`;
  const wrote = await put(pat, "Library/Ping/plan", text);
  assert.equal(wrote.status, 201, wrote.text);
  assert.equal(textAt("Ping/plan.md"), text, "the text is stored as it was sent");
  assert.deepEqual(wrote.json.mentions, ["Maya Chen", "Pat"], "by the names the directory has");
  assert.deepEqual(wrote.json.newMentions, ["Maya Chen", "Pat"]);
  assert.deepEqual(wrote.json.notMentions, [
    { name: "Sam Lee", why: "2 people here are called Sam Lee, so the name alone mentions nobody." },
    { name: gone, why: `${gone} is no longer in this workspace.` },
    { name: "Pat's bot", why: "Pat's bot is an agent, and only a person is mentioned." },
  ]);
  assert.equal(wrote.json.told, undefined, "whom it tells is not in the answer by id");
  assert.deepEqual(peopleRecordsOf(textAt("Ping/plan.meta.jsonl")), [
    { id: "maya chen", member: maya },
    { id: "pat", member: patId },
  ]);
  const [note] = entryAt(storedManifest(), "Ping/plan.md");
  assert.deepEqual(
    mentionRows(),
    [[maya, PAT_BOT.id, "", note], [patId, PAT_BOT.id, "", note]].sort(),
    "by the agent, of the note — and its own person is told like anybody",
  );

  // Moved and typed around: nobody new, and nobody told again.
  db.run("UPDATE notifications SET at = 1");
  const rev = () => Number(storedManifest().files[note].rev);
  const write = (body, more = "") => pat(docUrl("Library/Ping/plan", "", more), { method: "PUT", body, headers: { "if-rev": String(rev()) } });
  const moved = await write("# Plan\n\n@Pat first now. Then, much later, @Maya Chen.\n");
  assert.equal(moved.status, 200, moved.text);
  assert.deepEqual([moved.json.mentions, moved.json.newMentions, moved.json.notMentions], [["Pat", "Maya Chen"], undefined, undefined]);
  assert.equal(db.value("SELECT MAX(at) FROM notifications"), 1, "a mention moved tells nobody");

  // One more of Maya: she is told again, which while it is unread moves her row.
  const more = await write("# Plan\n\n@Pat first now. Then @Maya Chen. @Maya Chen?\n");
  assert.deepEqual(more.json.newMentions, ["Maya Chen"]);
  assert.equal(mentionRows().length, 2);
  assert.ok(db.value("SELECT at FROM notifications WHERE member_id = ?", maya) > 1);
  assert.equal(db.value("SELECT at FROM notifications WHERE member_id = ?", patId), 1);

  // A dry run answers the same and tells nobody.
  db.run("DELETE FROM notifications");
  const dry = await write("# Plan\n\n@Bo Li, @Pat and @Maya Chen.\n", "&dry=1");
  assert.deepEqual([dry.status, dry.json.written, dry.json.newMentions], [200, false, ["Bo Li"]]);
  assert.equal(mentionRows().length, 0);

  // No mention left: the records go, and the sidecar with them.
  assert.equal((await write("# Plan\n\nWe sail from the harbour.\n")).json.mentions, undefined);
  assert.equal(textAt("Ping/plan.meta.jsonl"), undefined);

  // A comment takes a mention as the text does: told of its document.
  const say = (body) => pat("/api/agent/comments", { method: "POST", body: { path: "Library/Ping/plan", ...body } });
  const said = await say({ on: "the harbour", body: "@Bo Li which one? cc @Sam Lee" });
  assert.equal(said.status, 201, said.text);
  assert.deepEqual([said.json.mentions, said.json.newMentions], [["Bo Li"], ["Bo Li"]]);
  assert.equal(said.json.notMentions[0].name, "Sam Lee");
  assert.deepEqual(peopleRecordsOf(textAt("Ping/plan.meta.jsonl")), [{ id: "bo li", member: bo }]);
  assert.deepEqual(mentionRows(), [[bo, PAT_BOT.id, "", note]]);
  const answered = await say({ thread: said.json.thread, body: "and @Maya Chen" });
  assert.equal(answered.status, 200, answered.text);
  assert.deepEqual(peopleRecordsOf(textAt("Ping/plan.meta.jsonl")), [
    { id: "bo li", member: bo },
    { id: "maya chen", member: maya },
  ]);
  assert.equal(mentionRows().length, 2);
  // A write of the text keeps the records its comments use.
  assert.equal((await write("# Plan\n\nWe sail from {==the harbour==}{>>#" + said.json.thread + "<<}, soon.\n")).status, 200);
  assert.equal(peopleRecordsOf(textAt("Ping/plan.meta.jsonl")).length, 2);

  // An html page's own text mentions nobody; a comment on it does, under the page's file.
  db.run("DELETE FROM notifications");
  const page = await pat(docUrl("Library/Ping/page", "html"), { method: "PUT", body: "<h1>Sightings</h1><p>@Maya Chen saw none.</p>" });
  assert.equal(page.status, 201, page.text);
  assert.equal(page.json.mentions, undefined);
  assert.equal(mentionRows().length, 0);
  const onPage = await pat("/api/agent/comments", { method: "POST", body: { path: "Library/Ping/page", on: "Sightings", body: "@Maya Chen ?" } });
  assert.equal(onPage.status, 201, onPage.text);
  const [html] = entryAt(storedManifest(), "Ping/page.html");
  assert.deepEqual(mentionRows(), [[maya, PAT_BOT.id, "", html]]);
});

/* ---------- Being told while the app is closed ---------- */

/** The relay, for the length of `fn`: every request the worker made of it,
 *  each answered by `answer` — the results for its pushes (all `sent` when
 *  it says nothing), a status in place of an answer, or an error for a
 *  relay that could not be reached. Nothing else the worker does asks the
 *  network anything. */
async function withRelay(answer, fn) {
  const real = globalThis.fetch;
  const asked = [];
  globalThis.fetch = async (url, init) => {
    const { pushes } = JSON.parse(init.body);
    asked.push({ url: String(url), method: init.method, headers: init.headers, text: init.body, pushes });
    const said = await answer(pushes, asked.length);
    if (said instanceof Error) throw said;
    if (typeof said === "number") return new Response("{}", { status: said });
    return Response.json({ results: said ?? pushes.map(() => "sent") });
  };
  try {
    return await fn(asked);
  } finally {
    globalThis.fetch = real;
  }
}
/** A device's key for this workspace, as it makes one: 32 bytes, in base64. */
const pushKey = () => randomBytes(32).toString("base64");
/** What a phone does with what it is sent: open it with its key (verify-harness/push-fixture.json). */
const unseal = (key, sealed) => {
  const bytes = Buffer.from(sealed, "base64");
  const opened = createDecipheriv("aes-256-gcm", Buffer.from(key, "base64"), bytes.subarray(0, 12));
  opened.setAuthTag(bytes.subarray(bytes.length - 16));
  return JSON.parse(Buffer.concat([opened.update(bytes.subarray(12, bytes.length - 16)), opened.final()]).toString("utf8"));
};
const signUp = (token, device, body) => call("/api/push", { method: "PUT", token, device, body });
const signedUp = () => db.rows("SELECT token_id, member_id, address, env, key, key_id FROM push_devices ORDER BY at, token_id");
/** Another device of `token`'s person, signed in with a code of theirs. */
async function phoneOf(token, body, deviceId, deviceName) {
  const joined = await call("/api/auth/join", { method: "POST", device: deviceId, body: { code: await codeFor(body, token), deviceId, deviceName } });
  assert.equal(joined.status, 201, joined.text);
  return joined.json;
}
/** A phone: its sign-in, where Apple reaches it, and the key it made. */
let MAYA_PHONE;
let BO_PHONE;

await test("push: a person's device signs up to be told while its app is closed — one row for its sign-in, replaced when it says so again, and an address is one sign-in's; never a browser, never an agent", async () => {
  assert.deepEqual(signedUp(), []);
  const phone = await phoneOf(MAYA.token, "MAYAPHNE000000000001", "d-mayaphone", "Maya's iPhone");
  MAYA_PHONE = { ...phone, device: "d-mayaphone", address: "a1".repeat(32), key: pushKey(), keyId: "00000000000000a1" };
  const body = { address: MAYA_PHONE.address, env: "production", key: MAYA_PHONE.key, keyId: MAYA_PHONE.keyId };

  for (const bad of [
    {},
    { ...body, address: "A1".repeat(32) },
    { ...body, address: "a1".repeat(31) },
    { ...body, address: 7 },
    { ...body, env: "staging" },
    { ...body, key: "short" },
    { ...body, key: randomBytes(31).toString("base64") },
    { ...body, key: randomBytes(33).toString("base64") },
    { ...body, keyId: "a1" },
    { ...body, keyId: "0000000000000A1" },
  ]) {
    const res = await signUp(phone.token, "d-mayaphone", bad);
    assert.equal(res.status, 400, JSON.stringify(bad).slice(0, 80));
    assert.equal(typeof res.json.error, "string");
  }
  assert.deepEqual(signedUp(), [], "a refused sign-up wrote nothing");

  const up = await signUp(phone.token, "d-mayaphone", body);
  assert.equal(up.status, 204, up.text);
  const row = { token_id: phone.tokenId, member_id: MAYA.member.id, address: MAYA_PHONE.address, env: "production", key: MAYA_PHONE.key, key_id: MAYA_PHONE.keyId };
  assert.deepEqual(signedUp(), [row], "by its sign-in, for its person");

  // Said again — Apple gave it another address, it made another key: the row is replaced.
  MAYA_PHONE = { ...MAYA_PHONE, address: "a2".repeat(32), key: pushKey(), keyId: "00000000000000a2" };
  assert.equal((await signUp(phone.token, "d-mayaphone", { address: MAYA_PHONE.address, env: "sandbox", key: MAYA_PHONE.key, keyId: MAYA_PHONE.keyId })).status, 204);
  assert.deepEqual(signedUp(), [{ ...row, address: MAYA_PHONE.address, env: "sandbox", key: MAYA_PHONE.key, key_id: MAYA_PHONE.keyId }]);

  // The app deleted and put back: a new sign-in, at the address the old one had. The old one is not told as well.
  const again = await phoneOf(MAYA.token, "MAYAPHNE000000000002", "d-mayaphone2", "Maya's iPhone");
  const key = pushKey();
  assert.equal((await signUp(again.token, "d-mayaphone2", { address: MAYA_PHONE.address, env: "production", key, keyId: "00000000000000a3" })).status, 204);
  assert.deepEqual(signedUp(), [{ ...row, token_id: again.tokenId, address: MAYA_PHONE.address, key, key_id: "00000000000000a3" }]);
  MAYA_PHONE = { ...MAYA_PHONE, ...again, device: "d-mayaphone2", key, keyId: "00000000000000a3" };

  // Signing off, which is done as often as it is said.
  const off = () => call("/api/push", { method: "DELETE", token: MAYA_PHONE.token, device: MAYA_PHONE.device });
  assert.equal((await off()).status, 204);
  assert.deepEqual(signedUp(), []);
  assert.equal((await off()).status, 204);

  // A person's device only.
  assert.equal((await browser("/api/push", { method: "PUT", cookie: WEB, body })).status, 403, "a browser has no app to close");
  assert.equal((await as(PAT_BOT)("/api/push", { method: "PUT", body })).status, 403, "and an agent is told nothing");
  assert.equal((await call("/api/push", { method: "PUT", body })).status, 401);
  for (const method of ["GET", "POST"]) assert.equal((await call("/api/push", { method, token: MAYA_PHONE.token, device: MAYA_PHONE.device })).status, 405);
  assert.equal((await call("/api/push/devices", { token: MAYA_PHONE.token, device: MAYA_PHONE.device })).status, 404);
  assert.deepEqual(signedUp(), []);

  // The phones the tests below tell: Maya's, and Bo's, which runs a build from Xcode.
  assert.equal((await signUp(MAYA_PHONE.token, MAYA_PHONE.device, { address: MAYA_PHONE.address, env: "production", key: MAYA_PHONE.key, keyId: MAYA_PHONE.keyId })).status, 204);
  const bo = await phoneOf(BO.token, "BQPHNEBQPHNEBQPHNE01", "d-bophone", "Bo's iPhone");
  BO_PHONE = { ...bo, device: "d-bophone", address: "b0".repeat(40), key: pushKey(), keyId: "00000000000000b0" };
  assert.equal((await signUp(bo.token, "d-bophone", { address: BO_PHONE.address, env: "sandbox", key: BO_PHONE.key, keyId: BO_PHONE.keyId })).status, 204);
  assert.equal(signedUp().length, 2);
});

await test("push: what the worker seals is what a phone opens — the fixture every side is held to", async () => {
  const fixture = JSON.parse(readFileSync(path.join(workerDir, "..", "verify-harness", "push-fixture.json"), "utf8"));
  assert.deepEqual(unseal(fixture.key, fixture.sealed), fixture.payload, "the fixture opens as a phone opens one");
  assert.deepEqual(unseal(fixture.key, fixture.read.sealed), fixture.read.payload, "and so does its word of a read");
  assert.deepEqual(
    Buffer.from(hkdfSync("sha256", Buffer.from(fixture.secret, "base64"), Buffer.alloc(0), `doklin-push-1:${fixture.keyId}`, 32)).toString("base64"),
    fixture.key,
    "and its key is the one a device makes from its secret",
  );
});

await test("push: a mention is worded as the apps word it, sealed for each phone of whom it tells, and handed to the relay — which is told an address, a kind and an id, and nothing it can read", async () => {
  db.run("DELETE FROM notifications");
  const [maya, bo] = [MAYA.member.id, BO.member.id];
  const workspace = (await call("/api/workspace", { token: OWNER })).json;
  const [note] = entryAt(storedManifest(), "mentions/Plan.md");
  const rowOf = (member, file = note) => db.rows("SELECT id, at FROM notifications WHERE member_id = ? AND file_id = ?", member, file)[0];

  await withRelay(() => undefined, async (asked) => {
    // Alice's Mac says whom the note it just synced mentions. Maya has a phone, a Mac and no more; Bo a phone.
    assert.equal((await mention(MEMBER, [{ space: "", file: note, people: [maya, bo, JO.member.id] }])).status, 202);
    assert.equal(asked.length, 1, "one request, whoever it tells");
    const [request] = asked;
    assert.deepEqual([request.url, request.method, request.headers], ["https://push.doklin.cc/v1/push", "POST", { "content-type": "application/json" }]);
    assert.equal(request.headers.authorization, undefined, "no credential of this domain's goes with it");
    assert.equal(request.pushes.length, 2, "a phone each: Jo has none, and Maya's Mac did not sign up");
    const mine = request.pushes.find((p) => p.to === MAYA_PHONE.address);
    const his = request.pushes.find((p) => p.to === BO_PHONE.address);
    const { sealed, ...plain } = mine;
    assert.deepEqual(plain, { to: MAYA_PHONE.address, env: "production", kind: "mention", id: rowOf(maya).id, key: MAYA_PHONE.keyId });
    assert.deepEqual([his.env, his.id, his.key], ["sandbox", rowOf(bo).id, BO_PHONE.keyId]);
    // Nothing the relay is handed says who, what or where.
    for (const word of ["Alice", "Maya", "Plan", workspace.name, workspace.id, note, maya, ALICE.id, "notes.example.com"]) {
      assert.ok(!request.text.includes(word), `the relay is not told ${word}`);
    }

    // Maya's phone opens hers, and only hers.
    assert.deepEqual(unseal(MAYA_PHONE.key, sealed), {
      v: 1,
      id: rowOf(maya).id,
      ws: workspace.id,
      title: workspace.name,
      kind: "mention",
      space: "",
      file: note,
      text: "Alice mentioned you in “Plan”",
      at: rowOf(maya).at,
      unread: 1,
    });
    assert.throws(() => unseal(MAYA_PHONE.key, his.sealed), "a key opens what was sealed for its device, and nothing else");
    assert.equal(unseal(BO_PHONE.key, his.sealed).text, "Alice mentioned you in “Plan”");
    assert.notEqual(Buffer.from(sealed, "base64").subarray(0, 12).toString("hex"), Buffer.from(his.sealed, "base64").subarray(0, 12).toString("hex"), "each under a nonce of its own");

    // Said again while it is unread: the row moves, and the phone is told of the same notification again.
    db.run("UPDATE notifications SET at = at - 60000");
    await mention(MEMBER, [{ space: "", file: note, people: [maya] }]);
    assert.deepEqual(asked[1].pushes.map((p) => [p.to, p.id]), [[MAYA_PHONE.address, rowOf(maya).id]], "by the id it had, so it takes the place of itself");
    assert.equal(unseal(MAYA_PHONE.key, asked[1].pushes[0].sealed).at, rowOf(maya).at);

    // The count is the one the app's badge shows: every unread one of hers, this one counted.
    await mention(OWNER, [{ space: "", file: note, people: [maya] }]);
    const third = unseal(MAYA_PHONE.key, asked[2].pushes[0].sealed);
    assert.deepEqual([third.text, third.unread], ["Sherin mentioned you in “Plan”", 2]);
    assert.equal(third.unread, (await unreadOf(MAYA.token, "d-maya")).unread);

    // A document this section's manifest does not hold is said by its section.
    await mention(MEMBER, [{ space: "", file: "f-nowhere01", people: [maya] }]);
    const lost = unseal(MAYA_PHONE.key, asked[3].pushes[0].sealed);
    assert.deepEqual([lost.text, lost.file], ["Alice mentioned you in a document in Library", "f-nowhere01"]);

    // A browser's save and an agent's write tell the phones as a Mac's sync does.
    const saved = await browser(`/api/web/doc?path=${encodeURIComponent("mentions/Told.md")}`, {
      method: "PUT",
      cookie: WEB,
      body: { md: { text: "For @Bo Li\n", ifRev: null }, meta: { text: PEOPLE([["bo li", bo]]), ifRev: null }, mentions: [bo] },
    });
    assert.equal(saved.status, 200, saved.text);
    assert.equal(unseal(BO_PHONE.key, asked[4].pushes[0].sealed).text, "Sherin mentioned you in “Told”");
    const wrote = await put(as(PAT_BOT), "Library/Ping/told", "# Told\n\nAsk @Maya Chen.\n");
    assert.equal(wrote.status, 201, wrote.text);
    const byAgent = unseal(MAYA_PHONE.key, asked[5].pushes[0].sealed);
    assert.equal(byAgent.text, `${db.value("SELECT name FROM agents WHERE id = ?", PAT_BOT.id)} mentioned you in “told”`, "an agent by its own name");
    assert.equal(asked.length, 6);
  });
});

await test("push: something shared, and a mention inside it, reach the phones by the share's name and the document's", async () => {
  db.run("DELETE FROM notifications");
  const [maya, bo] = [MAYA.member.id, BO.member.id];
  await withRelay(() => undefined, async (asked) => {
    const made = await share(MEMBER, { name: "Harbour plans", members: [maya] });
    assert.equal(made.status, 201, made.text);
    const space = made.json.space;
    assert.equal(asked.length, 1);
    const told = unseal(MAYA_PHONE.key, asked[0].pushes[0].sealed);
    const row = db.rows("SELECT id, at FROM notifications WHERE member_id = ? AND space_id = ?", maya, space.id)[0];
    assert.deepEqual([asked[0].pushes[0].kind, asked[0].pushes[0].id], ["shared", row.id]);
    assert.deepEqual(
      { ...told, ws: undefined, title: undefined },
      { v: 1, id: row.id, ws: undefined, title: undefined, kind: "shared", space: space.id, text: "Alice shared “Harbour plans” with you", at: row.at, unread: 1 },
      "the share, and no file",
    );

    // One more person on it is told; asked for again, nobody is told twice.
    assert.equal((await call(`/api/spaces/${space.id}/members/${bo}`, { method: "PUT", token: MEMBER })).status, 200);
    assert.deepEqual(asked[1].pushes.map((p) => p.to), [BO_PHONE.address]);
    assert.equal(unseal(BO_PHONE.key, asked[1].pushes[0].sealed).text, "Alice shared “Harbour plans” with you");
    assert.equal((await call(`/api/spaces/${space.id}/members/${bo}`, { method: "PUT", token: MEMBER })).status, 200);
    assert.equal((await share(MEMBER, { id: space.id, name: "Harbour plans", members: [maya, bo] })).status, 201);
    assert.equal(asked.length, 2, "nothing new was written, so nothing was sent");

    // A mention in it: the document as that section's manifest names it, and by its section until it does.
    const inIt = spaceCall(space.id);
    const content = "For @Bo Li\n";
    const long = "🛳".repeat(400);
    for (const fid of ["f-quay0001", "f-quay0003"]) {
      assert.equal((await inIt(`/blobs/${fid}/${blobHash(content)}`, { method: "PUT", token: MEMBER, body: content })).status, 200);
    }
    const put = await putList(
      manifest(1, {
        "f-quay0001": { ...fileEntry("Quay/Moorings.md", 1, content), by: ALICE.id },
        "f-quay0003": { ...fileEntry(`Quay/${long}.md`, 1, content), by: ALICE.id },
      }),
      { token: MEMBER, space: space.id },
    );
    assert.equal(put.status, 200, put.text);
    await mention(MEMBER, [
      { space: space.id, file: "f-quay0001", people: [bo] },
      { space: space.id, file: "f-quay0002", people: [maya] },
    ]);
    const texts = Object.fromEntries(asked[2].pushes.map((p) => [p.to, unseal(p.to === BO_PHONE.address ? BO_PHONE.key : MAYA_PHONE.key, p.sealed)]));
    assert.deepEqual(
      [texts[BO_PHONE.address].text, texts[BO_PHONE.address].space, texts[BO_PHONE.address].file],
      ["Alice mentioned you in “Moorings”", space.id, "f-quay0001"],
    );
    assert.equal(texts[MAYA_PHONE.address].text, "Alice mentioned you in a document in Harbour plans");

    // A name longer than a banner: the sentence is cut to what Apple takes, and still sent.
    await mention(MEMBER, [{ space: space.id, file: "f-quay0003", people: [maya] }]);
    const cut = unseal(MAYA_PHONE.key, asked[3].pushes[0].sealed).text;
    assert.deepEqual([[...cut].length, cut.startsWith("Alice mentioned you in “🛳"), cut.endsWith("🛳…")], [300, true, true]);

    // Somebody not on it is told nothing, and so is their phone.
    assert.equal((await call(`/api/spaces/${space.id}/members/${bo}`, { method: "DELETE", token: MEMBER })).status, 204);
    await mention(MEMBER, [{ space: space.id, file: "f-quay0001", people: [bo] }]);
    assert.equal(asked.length, 4);
    assert.equal((await call(`/api/spaces/${space.id}`, { method: "DELETE", token: MEMBER })).status, 200);
  });
});

await test("push: somebody added to a private library is told so by its name, at its making and after — and a library left with nobody is in the superadmin's list, and is no banner", async () => {
  db.run("DELETE FROM notifications");
  const [maya, bo] = [MAYA.member.id, BO.member.id];
  await withRelay(() => undefined, async (asked) => {
    const made = await library(MEMBER, { name: "Quarterdeck", members: [maya] });
    assert.equal(made.status, 201, made.text);
    const space = made.json.space;
    assert.equal(asked.length, 1);
    const told = unseal(MAYA_PHONE.key, asked[0].pushes[0].sealed);
    assert.deepEqual(
      [asked[0].pushes[0].kind, told.kind, told.space, told.text, told.unread],
      ["shared", "shared", space.id, "Alice added you to “Quarterdeck”", 1],
      "of the two kinds the relay has a line for",
    );
    // One more person in it is told; made again under its id, nobody is told twice.
    assert.equal((await call(`/api/spaces/${space.id}/members/${bo}`, { method: "PUT", token: MEMBER })).status, 200);
    assert.deepEqual(asked[1].pushes.map((p) => p.to), [BO_PHONE.address]);
    assert.equal(unseal(BO_PHONE.key, asked[1].pushes[0].sealed).text, "Alice added you to “Quarterdeck”");
    assert.equal((await library(MEMBER, { id: space.id, name: "Quarterdeck", members: [maya, bo] })).status, 201);
    assert.equal(asked.length, 2, "nothing new was written, so nothing was sent");
    assert.equal((await call(`/api/spaces/${space.id}`, { method: "DELETE", token: MEMBER })).status, 200);

    // Left with nobody: the superadmin's phone signed up, and hears nothing. It is in their list.
    const phone = await phoneOf(OWNER, "SHRNPHNE000000000001", "d-sherinphone", "Sherin's iPhone");
    const up = { address: "c3".repeat(32), env: "production", key: pushKey(), keyId: "00000000000000c3" };
    assert.equal((await signUp(phone.token, "d-sherinphone", up)).status, 204);
    const NIA = await joinAs("nia@example.com", "Nia", "NNNNNNNNNNNNNNNNNNN1", "d-nia");
    assert.equal((await library(NIA.token, { name: "Crow's nest" }, "d-nia")).status, 201);
    assert.equal((await call(`/api/auth/members/${NIA.member.id}`, { method: "DELETE", token: OWNER })).status, 204);
    assert.deepEqual(
      (await notified(OWNER)).notifications.map((n) => [n.kind, n.name]),
      [["unowned", "Crow's nest"]],
    );
    assert.equal(asked.length, 2, "nothing was done for them, and the library is kept thirty days");
    assert.equal((await call("/api/push", { method: "DELETE", token: phone.token, device: "d-sherinphone" })).status, 204);
  });
  db.run("DELETE FROM notifications");
});

await test("push: a request tells of the rows it wrote and of no others — two requests of one person's in the same millisecond send nothing twice", async () => {
  db.run("DELETE FROM notifications");
  const [maya, bo] = [MAYA.member.id, BO.member.id];
  // A clock that stands still: what two requests read on a fast machine.
  const clock = Date.now;
  const stopped = clock();
  Date.now = () => stopped;
  try {
    await withRelay(() => undefined, async (asked) => {
      const made = await library(MEMBER, { name: "Stopwatch", members: [maya] });
      assert.equal(made.status, 201, made.text);
      const space = made.json.space;
      assert.deepEqual(asked.map((a) => a.pushes.map((p) => p.to)), [[MAYA_PHONE.address]]);

      // Bo is added, and then it is made again under its id, which writes nothing.
      assert.equal((await call(`/api/spaces/${space.id}/members/${bo}`, { method: "PUT", token: MEMBER })).status, 200);
      assert.deepEqual(asked[1].pushes.map((p) => p.to), [BO_PHONE.address]);
      assert.equal((await library(MEMBER, { id: space.id, name: "Stopwatch", members: [maya, bo] })).status, 201);
      assert.equal((await call(`/api/spaces/${space.id}/members/${bo}`, { method: "PUT", token: MEMBER })).status, 200);
      assert.equal(asked.length, 2, "Bo's row was written once, and sent once");

      // A mention of Maya then is the mention alone, not her being added again.
      await mention(MEMBER, [{ space: space.id, file: "f-stop0001", people: [maya] }]);
      assert.deepEqual(asked[2].pushes.map((p) => [p.to, p.kind]), [[MAYA_PHONE.address, "mention"]]);
      // Said again while it is unread, its row moves and is told again: that row, and only it.
      await mention(MEMBER, [{ space: space.id, file: "f-stop0001", people: [maya] }]);
      assert.deepEqual(asked[3].pushes.map((p) => [p.id, p.kind]), [[asked[2].pushes[0].id, "mention"]]);
      assert.equal(asked.length, 4);
      assert.equal(db.value("SELECT COUNT(DISTINCT at) FROM notifications"), 1, "every row here reads the one millisecond");
      assert.equal((await call(`/api/spaces/${space.id}`, { method: "DELETE", token: MEMBER })).status, 200);
    });
  } finally {
    Date.now = clock;
  }
  db.run("DELETE FROM notifications");
});

await test("push: read on one device, a person's other phones are told what is left unread — sealed, as what shows nothing; never the device that read, never for what was read already", async () => {
  db.run("DELETE FROM notifications");
  const maya = MAYA.member.id;
  const workspace = (await call("/api/workspace", { token: OWNER })).json;
  const [note] = entryAt(storedManifest(), "mentions/Plan.md");
  // Maya has a Mac, which did not sign up, a phone, and now an iPad that runs a build from Xcode.
  const pad = await phoneOf(MAYA.token, "MAYAPHNE000000000004", "d-mayapad2", "Maya's iPad");
  const PAD = { ...pad, device: "d-mayapad2", address: "ad".repeat(32), key: pushKey(), keyId: "00000000000000ad" };
  assert.equal((await signUp(pad.token, PAD.device, { address: PAD.address, env: "sandbox", key: PAD.key, keyId: PAD.keyId })).status, 204);
  const unreadIds = () => db.rows("SELECT id FROM notifications WHERE member_id = ? AND read_at IS NULL ORDER BY at DESC, id DESC", maya).map((r) => r.id);
  // What a device opens, less when it was worked out: that is the clock's, as a notification's `at` is.
  const began = Date.now();
  const opened = (key, sealed) => {
    const { at, ...rest } = unseal(key, sealed);
    assert.ok(Number.isInteger(at) && at >= began && at <= Date.now(), "it says when it was worked out");
    return rest;
  };

  await withRelay(() => undefined, async (asked) => {
    // Three of hers, a second apart.
    for (const [i, file] of [note, "f-nowhere01", "f-nowhere02"].entries()) {
      await mention(MEMBER, [{ space: "", file, people: [maya] }]);
      db.run("UPDATE notifications SET at = at - ? WHERE member_id = ? AND file_id = ?", (3 - i) * 1000, maya, file);
    }
    const [newest, middle, oldest] = unreadIds();
    asked.length = 0;

    // Read on the Mac: the phone and the iPad are told, each under its own key.
    const read = await markRead(MAYA.token, { ids: [middle] }, "d-maya");
    assert.deepEqual([read.status, read.json], [200, { unread: 2 }]);
    assert.equal(asked.length, 1, "one request");
    const [request] = asked;
    assert.deepEqual([request.url, request.method, request.headers], ["https://push.doklin.cc/v1/push", "POST", { "content-type": "application/json" }]);
    const byTo = Object.fromEntries(request.pushes.map((p) => [p.to, p]));
    assert.deepEqual(Object.keys(byTo).sort(), [MAYA_PHONE.address, PAD.address].sort());
    const { sealed, ...plain } = byTo[MAYA_PHONE.address];
    assert.deepEqual(plain, { to: MAYA_PHONE.address, env: "production", kind: "read", id: `read-${MAYA_PHONE.keyId}`, key: MAYA_PHONE.keyId });
    assert.deepEqual([byTo[PAD.address].env, byTo[PAD.address].id, byTo[PAD.address].key], ["sandbox", `read-${PAD.keyId}`, PAD.keyId]);
    // What is left, never what was read: the newest of these is the whole of it.
    const left = { v: 1, kind: "read", ws: workspace.id, unread: 2, left: [newest, oldest] };
    assert.deepEqual(opened(MAYA_PHONE.key, sealed), left);
    assert.deepEqual(opened(PAD.key, byTo[PAD.address].sealed), left);
    assert.equal(unseal(MAYA_PHONE.key, sealed).at, unseal(PAD.key, byTo[PAD.address].sealed).at);
    assert.throws(() => unseal(MAYA_PHONE.key, byTo[PAD.address].sealed));
    for (const word of [newest, middle, oldest, workspace.id, workspace.name, maya, "Maya"]) {
      assert.ok(!request.text.includes(word), `the relay is not told ${word}`);
    }

    // Read already: nothing is new, and nothing is sent.
    assert.deepEqual((await markRead(MAYA.token, { ids: [middle] }, "d-maya")).json, { unread: 2 });
    assert.equal(asked.length, 1);

    // Read on the phone: it knows, and only the iPad is told.
    assert.deepEqual((await markRead(MAYA_PHONE.token, { ids: [newest] }, MAYA_PHONE.device)).json, { unread: 1 });
    assert.deepEqual(asked[1].pushes.map((p) => p.to), [PAD.address]);
    assert.deepEqual(opened(PAD.key, asked[1].pushes[0].sealed), { ...left, unread: 1, left: [oldest] });

    // In a browser, every one of them: both are told there is nothing left.
    const web = await browser("/api/web/session", {
      method: "POST",
      device: "d-mayaweb",
      body: { code: await codeFor("MAYAWEB0000000000001", MAYA.token), deviceId: "d-mayaweb", deviceName: "Safari on a Mac" },
    });
    assert.equal(web.status, 201, web.text);
    assert.equal((await browser("/api/notifications/read", { method: "POST", device: "d-mayaweb", cookie: cookieOf(web), body: { all: true } })).json.unread, 0);
    assert.equal((await call(`/api/auth/devices/${web.json.tokenId}`, { method: "DELETE", token: MAYA.token, device: "d-maya" })).status, 204);
    assert.deepEqual(asked[2].pushes.map((p) => p.to).sort(), [MAYA_PHONE.address, PAD.address].sort());
    assert.deepEqual(opened(MAYA_PHONE.key, asked[2].pushes.find((p) => p.to === MAYA_PHONE.address).sealed), { ...left, unread: 0, left: [] });
    assert.equal((await markRead(MAYA.token, { all: true }, "d-maya")).json.unread, 0);
    assert.equal(asked.length, 3, "all of nothing is nothing new");

    // More unread than the count says: the newest hundred, and where they stop — older banners are not this one's to take down.
    const insert = "INSERT INTO notifications (member_id, kind, actor, space_id, file_id, at) VALUES (?, 'mention', ?, '', ?, ?)";
    for (let i = 0; i < 105; i += 1) db.run(insert, maya, ALICE.id, `f-many${String(i).padStart(4, "0")}`, 1_782_900_000_000 + i * 1000);
    const all = unreadIds();
    assert.equal(all.length, 105);
    assert.deepEqual((await markRead(MAYA.token, { ids: [all[0]] }, "d-maya")).json, { unread: 100 });
    const sealedMany = asked[3].pushes.find((p) => p.to === MAYA_PHONE.address).sealed;
    const many = opened(MAYA_PHONE.key, sealedMany);
    // The fields a phone reads, by the names the fixture every side is held to has.
    const fixture = JSON.parse(readFileSync(path.join(workerDir, "..", "verify-harness", "push-fixture.json"), "utf8"));
    assert.deepEqual(Object.keys(unseal(MAYA_PHONE.key, sealedMany)).sort(), Object.keys(fixture.read.payload).sort());
    assert.deepEqual(many, { v: 1, kind: "read", ws: workspace.id, unread: 100, left: all.slice(1, 101), since: 1_782_900_000_000 + 4 * 1000 });
    assert.ok(new TextEncoder().encode(JSON.stringify({ aps: { "content-available": 1 }, sealed: asked[3].pushes[0].sealed, key: PAD.keyId })).length <= 4096, "which Apple's size takes");

    // The superadmin's switch is for this too, and a person with no phone asks the relay nothing.
    assert.equal((await call("/api/settings/push", { method: "PUT", token: OWNER, body: { on: false } })).status, 200);
    assert.equal((await markRead(MAYA.token, { ids: [all[1]] }, "d-maya")).status, 200);
    assert.equal(asked.length, 4, "off, nothing leaves the domain");
    assert.equal((await call("/api/settings/push", { method: "PUT", token: OWNER, body: { on: true } })).status, 200);
    await mention(MEMBER, [{ space: "", file: note, people: [JO.member.id] }]);
    assert.equal((await markRead(JO.token, { all: true }, "d-jo")).json.unread, 0);
    assert.equal(asked.length, 4);
  });

  // An address the relay says is gone is forgotten here as well, and a relay's bad day costs the read nothing.
  await withRelay((pushes) => pushes.map((p) => (p.to === PAD.address ? "gone" : "sent")), async (asked) => {
    assert.equal((await markRead(MAYA.token, { all: true }, "d-maya")).json.unread, 0);
    assert.equal(asked.length, 1);
    assert.ok(!signedUp().some((r) => r.token_id === pad.tokenId), "the iPad is gone from the list");
  });
  db.run("INSERT INTO notifications (member_id, kind, actor, space_id, file_id, at) VALUES (?, 'mention', ?, '', ?, ?)", maya, ALICE.id, note, Date.now());
  await withRelay(() => new Error("no route"), async (asked) => {
    assert.deepEqual((await markRead(MAYA.token, { all: true }, "d-maya")).json, { unread: 0 });
    assert.equal(asked.length, 2, "tried once more, then let go");
  });
  assert.equal((await call(`/api/auth/devices/${pad.tokenId}`, { method: "DELETE", token: MAYA.token, device: "d-maya" })).status, 204);
  assert.deepEqual(signedUp().map((r) => r.token_id).sort(), [MAYA_PHONE.tokenId, BO_PHONE.tokenId].sort());
});

await test("push: nothing is sent where nobody signed up, to a device that signed out, or once the superadmin says so — and a relay's bad day costs the request nothing", async () => {
  db.run("DELETE FROM notifications");
  const [maya, bo] = [MAYA.member.id, BO.member.id];
  const [note] = entryAt(storedManifest(), "mentions/Plan.md");
  const again = async (people) => {
    db.run("DELETE FROM notifications");
    return mention(MEMBER, [{ space: "", file: note, people }]);
  };

  await withRelay(() => undefined, async (asked) => {
    // Jo and Kim have no phone signed up: the relay is not asked at all.
    await again([JO.member.id, KIM.member.id]);
    assert.equal(asked.length, 0);
    assert.equal(db.value("SELECT COUNT(*) FROM notifications"), 2, "they are told in their lists, as ever");

    // The superadmin's switch: theirs alone, on until they say otherwise, and said by the probe.
    assert.equal((await call("/api/meta", { token: MEMBER })).json.push, true);
    assert.equal((await call("/api/settings/push", { method: "PUT", token: MEMBER, body: { on: false } })).status, 403);
    for (const body of [{}, { on: "no" }, { on: 0 }]) {
      assert.equal((await call("/api/settings/push", { method: "PUT", token: OWNER, body })).status, 400, JSON.stringify(body));
    }
    assert.equal((await call("/api/settings/push", { token: OWNER })).status, 405);
    const off = await call("/api/settings/push", { method: "PUT", token: OWNER, body: { on: false } });
    assert.deepEqual([off.status, off.json], [200, { push: false }]);
    assert.equal((await call("/api/meta", { token: MEMBER })).json.push, false, "everyone's app can say so");
    await again([maya, bo]);
    assert.equal(asked.length, 0, "off, nothing leaves the domain");
    assert.equal(db.value("SELECT COUNT(*) FROM notifications"), 2);
    assert.equal(signedUp().length, 2, "and who signed up stays signed up");
    assert.deepEqual((await call("/api/settings/push", { method: "PUT", token: OWNER, body: { on: true } })).json, { push: true });
    await again([maya, bo]);
    assert.equal(asked.pop().pushes.length, 2);
  });

  // The relay's answers. An address Apple no longer knows is forgotten; what was not sent now is tried once more.
  await withRelay(
    (pushes, n) => (n === 1 ? pushes.map((p) => (p.to === BO_PHONE.address ? "gone" : "later")) : pushes.map(() => "later")),
    async (asked) => {
      assert.equal((await again([maya, bo])).status, 202);
      assert.deepEqual(asked.map((r) => r.pushes.map((p) => p.to).sort()), [[MAYA_PHONE.address, BO_PHONE.address].sort(), [MAYA_PHONE.address]], "only what was `later`, once more");
      assert.deepEqual(signedUp().map((r) => r.member_id), [maya], "Bo's phone is gone from the list");
    },
  );
  for (const bad of [new Error("no route"), 500, ["sent", "sent", "sent"]]) {
    await withRelay(() => bad, async (asked) => {
      assert.equal((await again([maya])).status, 202, "the request that told her is answered all the same");
      assert.equal(asked.length, 2, "tried once more, then let go");
      assert.equal(db.value("SELECT COUNT(*) FROM notifications WHERE member_id = ?", maya), 1, "and she is told in her list");
      assert.equal(signedUp().length, 1, "an answer that is none forgets nobody");
    });
  }
  // A key that is no key is passed over: nothing is sent in the clear instead.
  db.run("UPDATE push_devices SET key = 'bm90IGEga2V5'");
  await withRelay(() => undefined, async (asked) => {
    await again([maya]);
    assert.equal(asked.length, 0);
  });
  db.run("UPDATE push_devices SET key = ?", MAYA_PHONE.key);

  // Forty a request: a person with many devices is told in as many requests as that takes.
  const many = 45;
  for (let i = 0; i < many; i += 1) {
    const id = `t-${String(i).padStart(8, "0")}`;
    db.run("INSERT INTO tokens (hash, id, member_id, device_id, device_name, created_at) VALUES (?, ?, ?, ?, 'A phone', 1)", sha256(`many-${i}`), id, bo, `d-many${i}`);
    db.run("INSERT INTO push_devices (token_id, member_id, address, env, key, key_id, at) VALUES (?, ?, ?, 'production', ?, '00000000000000ff', 1)", id, bo, `${"c".repeat(60)}${String(i).padStart(4, "0")}`, MAYA_PHONE.key);
  }
  await withRelay(() => undefined, async (asked) => {
    await again([bo]);
    assert.deepEqual(asked.map((r) => r.pushes.length), [40, 5]);
    assert.equal(new Set(asked.flatMap((r) => r.pushes.map((p) => p.to))).size, many);
    // A sign-in that is gone is not sent to, whatever the list still says.
    db.run("DELETE FROM tokens WHERE id >= 't-00000010' AND id LIKE 't-000000__'");
    asked.length = 0;
    await again([bo]);
    assert.deepEqual(asked.map((r) => r.pushes.length), [10]);
  });
  db.run("DELETE FROM push_devices WHERE member_id = ?", bo);
  db.run("DELETE FROM tokens WHERE id LIKE 't-000000__'");

  // A device that is signed out, or ends its own sign-in, or whose person is removed: its row goes with it.
  const second = await phoneOf(MAYA.token, "MAYAPHNE000000000003", "d-mayapad", "Maya's iPad");
  assert.equal((await signUp(second.token, "d-mayapad", { address: "a9".repeat(32), env: "production", key: pushKey(), keyId: "00000000000000a9" })).status, 204);
  const bos = await phoneOf(BO.token, "BQPHNEBQPHNEBQPHNE02", "d-bophone2", "Bo's iPhone");
  assert.equal((await signUp(bos.token, "d-bophone2", { address: BO_PHONE.address, env: "sandbox", key: BO_PHONE.key, keyId: BO_PHONE.keyId })).status, 204);
  assert.equal(signedUp().length, 3);
  assert.equal((await call(`/api/auth/devices/${second.tokenId}`, { method: "DELETE", token: MAYA.token, device: "d-maya" })).status, 204);
  assert.deepEqual(signedUp().map((r) => r.token_id).sort(), [MAYA_PHONE.tokenId, bos.tokenId].sort(), "signed out by its person");
  assert.equal((await call("/api/auth/session", { method: "DELETE", token: bos.token, device: "d-bophone2" })).status, 204);
  assert.deepEqual(signedUp().map((r) => r.token_id), [MAYA_PHONE.tokenId], "a sign-in ended by its own device");
  const temp = await joinAs("tess@example.com", "Tess", "TESSTESSTESSTESSTESS", "d-tess");
  assert.equal((await signUp(temp.token, "d-tess", { address: "7e".repeat(32), env: "production", key: pushKey(), keyId: "000000000000007e" })).status, 204);
  assert.equal((await call(`/api/auth/members/${temp.member.id}`, { method: "DELETE", token: OWNER })).status, 204);
  assert.deepEqual(signedUp().map((r) => r.token_id), [MAYA_PHONE.tokenId], "a person removed");
});

await test("web: a document or a folder is moved to exactly where the browser said, removed whole or by one version, and a folder with everything under it", async () => {
  const save = (path, body, extra = "") => browser(`/api/web/doc?path=${encodeURIComponent(path)}${extra}`, { method: "PUT", cookie: WEB, body });
  const move = (body) => browser("/api/web/move", { method: "POST", cookie: WEB, body });
  const remove = (route, path, extra = "", headers = {}) =>
    browser(`/api/web/${route}?path=${encodeURIComponent(path)}${extra}`, { method: "DELETE", cookie: WEB, headers });
  const space = (await browser("/api/spaces/private", { method: "PUT", cookie: WEB })).json.space.id;
  for (const name of ["browser/Plan.md", "browser/Other.md", "browser/Sub/Deep.md"]) {
    assert.equal((await save(name, { md: { text: `# ${name}\n`, ifRev: null }, meta: { text: SIDECAR("m1", name), ifRev: null } })).status, 200);
  }
  let m = await sharedManifest();
  const [planFid, plan] = fileAt(m, "browser/Plan.md");
  const [planMetaFid] = fileAt(m, "browser/Plan.meta.jsonl");

  // A rename: the note and its comments, in one write, the bytes as they were.
  const renamed = await move({ from: { path: "browser/Plan.md" }, to: { path: "browser/Roadmap.md" }, kind: "document" });
  assert.equal(renamed.status, 200);
  assert.deepEqual([renamed.json.kind, renamed.json.from, renamed.json.to, renamed.json.files], ["document", "browser/Plan", "browser/Roadmap", 2]);
  assert.equal((await sharedManifest()).seq, m.seq + 1, "one write");
  m = await sharedManifest();
  assert.deepEqual([m.files[planFid].path, m.files[planFid].rev, m.files[planFid].hash], ["browser/Roadmap.md", plan.rev + 1, plan.hash]);
  assert.equal(m.files[planMetaFid].path, "browser/Roadmap.meta.jsonl");

  // Exactly there: a destination that is a folder's name is the note's new
  // name, beside the folder — where an agent's `mv` reads "into it".
  const beside = await move({ from: { path: "browser/Roadmap.md" }, to: { path: "browser/Sub" }, kind: "document" });
  assert.deepEqual([beside.status, beside.json.to], [200, "browser/Sub"]);
  m = await sharedManifest();
  assert.equal(m.files[planFid].path, "browser/Sub.md");
  assert.ok(fileAt(m, "browser/Sub/Deep.md")[0], "the folder is as it was");
  assert.equal((await move({ from: { path: "browser/Sub.md" }, to: { path: "browser/Roadmap.md" }, kind: "document" })).status, 200);
  assert.equal((await move({ from: { path: "browser/Roadmap.md" }, to: { path: "browser/Other.md" }, kind: "document" })).status, 409, "a name that is taken");
  assert.equal((await move({ from: { path: "browser/Nope.md" }, to: { path: "browser/X.md" }, kind: "document" })).status, 404);
  assert.equal((await move({ from: { path: "browser/Sub" }, to: { path: "browser/Sub2" }, kind: "document" })).status, 404, "a folder is not a document");
  assert.equal((await move({ from: { path: "browser/Roadmap" }, to: { path: "browser/R2" }, kind: "folder" })).status, 404, "nor a document a folder");
  assert.equal((await move({ from: { path: "browser/Roadmap.md" }, to: { path: "browser/Roadmap.md" } })).status, 400, "the kind is said");
  assert.equal((await move({ from: { path: "browser/Roadmap.md" }, kind: "document" })).status, 400);
  assert.equal((await move({ from: { path: "browser/Roadmap.md" }, to: { path: ".hidden/x.md" }, kind: "document" })).status, 400);

  // A folder, with everything under it.
  const folder = await move({ from: { path: "browser/Sub" }, to: { path: "browser/Deeper" }, kind: "folder" });
  assert.deepEqual([folder.status, folder.json.kind, folder.json.to, folder.json.files], [200, "folder", "browser/Deeper", 2]);
  assert.ok(fileAt(await sharedManifest(), "browser/Deeper/Deep.md")[0]);

  // To another section: written there first, then taken out of here with a
  // tombstone that says where it went.
  const across = await move({ from: { path: "browser/Roadmap.md" }, to: { space, path: "Roadmap.md" }, kind: "document" });
  assert.equal(across.status, 200);
  assert.equal(across.json.files, 2);
  m = await sharedManifest();
  assert.equal(m.files[planFid], undefined);
  assert.equal(m.tombstones[planFid].to, space, "a Mac in both sections moves its copy; one that is not deletes its own");
  const there = await listNow(OWNER, space);
  assert.equal(fileAt(there, "Roadmap.md")[0], planFid, "under the id it had, so links to it still find it");
  assert.ok(fileAt(there, "Roadmap.meta.jsonl")[0], "and its comments with it");
  assert.equal((await move({ from: { space: "s-00000000", path: "x.md" }, to: { path: "x.md" }, kind: "document" })).status, 404);

  // Removing: one version only when it is one of two; the document whole; a folder.
  const only = await remove("doc", "browser/Other.md", "&v=md");
  assert.deepEqual([only.status, only.json.code], [409, "last_version"]);
  assert.equal((await remove("doc", "browser/Other.md", "&v=pdf")).status, 400);
  assert.equal((await remove("doc", "browser/Nope.md")).status, 404);
  const [otherFid] = fileAt(m, "browser/Other.md");
  const [otherMetaFid] = fileAt(m, "browser/Other.meta.jsonl");
  const whole = await remove("doc", "browser/Other.md");
  assert.equal(whole.status, 200);
  m = await sharedManifest();
  assert.ok(!m.files[otherFid] && !m.files[otherMetaFid], "the note and its comments");
  assert.ok(m.tombstones[otherFid] && m.tombstones[otherMetaFid], "each with the tombstone a Mac honours");
  assert.equal(m.tombstones[otherFid].to, undefined, "deleted, not moved");

  assert.equal((await remove("folder", "")).status, 400, "never the section itself");
  assert.equal((await remove("folder", "browser/Nope")).status, 404);
  const before = Object.keys(m.files).filter((fid) => m.files[fid].path.startsWith("browser/")).length;
  assert.ok(before >= 3, "First and its comments, and what is under Deeper");
  const cleared = await remove("folder", "BROWSER");
  assert.deepEqual([cleared.status, cleared.json.path, cleared.json.files], [200, "browser", before], "named in any case, answered as it is spelled");
  m = await sharedManifest();
  assert.equal(Object.values(m.files).filter((f) => f.path.startsWith("browser/")).length, 0);
  assert.equal((await remove("folder", "browser")).status, 404, "asked anew, there is no such folder");
  const settledAt = seqNow();
  const clearedAgain = await remove("folder", "browser", "", AGAIN);
  assert.deepEqual(
    [clearedAgain.status, clearedAgain.json.files, clearedAgain.json.seq, seqNow()],
    [200, before, settledAt, settledAt],
    "asked again — its answer never reached the browser — it is answered as it was, and nothing is written",
  );
  assert.equal((await remove("doc", "Roadmap.md", `&space=${space}`)).status, 200);
  assert.equal((await remove("doc", "Diary.md", `&space=${space}`)).status, 200);
});

await test("web: a document or a folder is copied to exactly where the browser said, every file of it a new one, in its section or in another", async () => {
  const save = (path, body, extra = "") => browser(`/api/web/doc?path=${encodeURIComponent(path)}${extra}`, { method: "PUT", cookie: WEB, body });
  const copy = (body) => browser("/api/web/copy", { method: "POST", cookie: WEB, body });
  const remove = (route, path, extra = "") => browser(`/api/web/${route}?path=${encodeURIComponent(path)}${extra}`, { method: "DELETE", cookie: WEB });
  const space = (await browser("/api/spaces/private", { method: "PUT", cookie: WEB })).json.space.id;
  for (const name of ["copies/Plan.md", "copies/Sub/Deep.md"]) {
    assert.equal((await save(name, { md: { text: `# ${name}\n`, ifRev: null }, meta: { text: SIDECAR("m1", name), ifRev: null } })).status, 200);
  }
  let m = await sharedManifest();
  const [planFid, plan] = fileAt(m, "copies/Plan.md");
  const held = seqNow();

  // Beside what it was copied from: the note and its comments, in one write.
  const made = await copy({ from: { path: "copies/Plan.md" }, to: { path: "copies/Plan copy.md" }, kind: "document" });
  assert.equal(made.status, 200);
  assert.deepEqual([made.json.kind, made.json.from, made.json.to, made.json.files], ["document", "copies/Plan", "copies/Plan copy", 2]);
  assert.deepEqual([made.json.seq, seqNow()], [held + 1, held + 1]);
  assert.equal((await sharedManifest()).seq, m.seq + 1, "one write");
  m = await sharedManifest();
  const [copyFid, copied] = fileAt(m, "copies/Plan copy.md");
  assert.ok(copyFid && copyFid !== planFid, "a file of its own");
  assert.deepEqual([copied.rev, copied.hash], [1, plan.hash], "…holding the same bytes, at its first revision");
  assert.equal(await blobText(copyFid, copied.hash), "# copies/Plan.md\n");
  assert.ok(fileAt(m, "copies/Plan copy.meta.jsonl")[0], "its comments came with it");
  assert.deepEqual(m.files[planFid], plan, "and what it was copied from is as it was");
  assert.equal(m.tombstones?.[planFid], undefined);

  assert.equal((await copy({ from: { path: "copies/Plan.md" }, to: { path: "copies/Plan copy.md" }, kind: "document" })).status, 409, "a name that is taken");
  assert.equal((await copy({ from: { path: "copies/Nope.md" }, to: { path: "copies/X.md" }, kind: "document" })).status, 404);
  assert.equal((await copy({ from: { path: "copies/Sub" }, to: { path: "copies/Sub2" }, kind: "document" })).status, 404, "a folder is not a document");
  assert.equal((await copy({ from: { path: "copies/Plan.md" }, to: { path: "copies/Y.md" } })).status, 400, "the kind is said");
  assert.equal((await copy({ from: { path: "copies/Plan.md" }, to: { path: ".hidden/x.md" }, kind: "document" })).status, 400);
  assert.equal((await call("/api/web/copy", { method: "POST", token: OWNER, body: {} })).status, 403, "a browser's route, like the rest");

  // A folder, with everything under it.
  const folder = await copy({ from: { path: "copies/Sub" }, to: { path: "copies/Sub copy" }, kind: "folder" });
  assert.deepEqual([folder.status, folder.json.kind, folder.json.to, folder.json.files], [200, "folder", "copies/Sub copy", 2]);
  m = await sharedManifest();
  assert.ok(fileAt(m, "copies/Sub copy/Deep.md")[0] && fileAt(m, "copies/Sub/Deep.md")[0]);

  // To another section: there, and still here.
  const across = await copy({ from: { path: "copies/Plan.md" }, to: { space, path: "Plan.md" }, kind: "document" });
  assert.deepEqual([across.status, across.json.files], [200, 2]);
  const there = await listNow(OWNER, space);
  assert.ok(fileAt(there, "Plan.md")[0] && fileAt(there, "Plan.meta.jsonl")[0]);
  assert.equal(across.json.seq, seqNow(space), "the number is the section's it went to");
  assert.ok((await sharedManifest()).files[planFid], "nothing left where it was copied from");
  assert.equal((await copy({ from: { space: "s-00000000", path: "x.md" }, to: { path: "x.md" }, kind: "document" })).status, 404);

  // More files than one request carries.
  for (let i = 0; i < 17; i++) assert.equal((await save(`copies/Many/n${i}.md`, { md: { text: `${i}\n`, ifRev: null } })).status, 200);
  const many = await copy({ from: { path: "copies/Many" }, to: { path: "copies/Many copy" }, kind: "folder" });
  assert.equal(many.status, 400);
  assert.ok(/17 files, and 16 are copied at a time/.test(many.json.error), many.json.error);
  assert.equal(fileAt(await sharedManifest(), "copies/Many copy/n0.md")[0], null, "and none of it was");

  assert.equal((await remove("folder", "copies")).status, 200);
  assert.equal((await remove("doc", "Plan.md", `&space=${space}`)).status, 200);
});

await test("web: search covers every section the person is in, and names what it found by section and file id; what the browser just saved is found at once", async () => {
  const space = (await browser("/api/spaces/private", { method: "PUT", cookie: WEB })).json.space.id;
  const put = (path, text, extra = "") =>
    browser(`/api/web/doc?path=${encodeURIComponent(path)}${extra}`, { method: "PUT", cookie: WEB, body: { md: { text, ifRev: null } } });
  const search = async (q, as = { cookie: WEB }) => {
    let res;
    for (let round = 0; round < 40; round += 1) {
      res = await browser(`/api/web/search?q=${encodeURIComponent(q)}`, as);
      if (res.status !== 202) return res;
      assert.equal(res.json.indexing, true, "the mirror is catching up: ask again");
    }
    throw new Error(`the mirror never caught up: ${res.text}`);
  };
  assert.equal((await search("warm")).status, 200, "a first search of the person's own Private builds its mirror");
  const shared = await put("browsing/Quokka.md", "# Field notes\n\nA zyzzyva sat on the fence.\n");
  const priv = await put("Secret.md", "# Secret\n\nThe zyzzyva again, in private.\n", `&space=${space}`);
  assert.deepEqual([shared.status, priv.status], [200, 200]);

  const found = await search("ZYZZYVA");
  assert.equal(found.status, 200);
  assert.deepEqual(
    found.json.results.map((r) => [r.space, r.fid, r.path, r.matches[0].line]),
    [
      ["", shared.json.md.fid, "browsing/Quokka.md", 3],
      [space, priv.json.md.fid, "Secret.md", 3],
    ],
    "the section's id and the file's, and the path as that section stores it",
  );
  assert.equal(found.json.total, 2);
  const named = await search("quokka");
  assert.deepEqual([named.json.results[0].fid, named.json.results[0].inName], [shared.json.md.fid, true], "by its name too");
  assert.equal((await browser("/api/web/search", { cookie: WEB })).status, 400);
  assert.equal((await browser("/api/web/search?q=a%0Ab", { cookie: WEB })).status, 400);

  // Somebody else's Private is not theirs to search.
  const alice = await codeFor("WEB00000000000000002", MEMBER);
  const hers = cookieOf(await browser("/api/web/session", { method: "POST", body: { code: alice, deviceId: "d-alice-web", deviceName: "Firefox" } }));
  const asAlice = await search("zyzzyva", { cookie: hers, device: "d-alice-web" });
  assert.deepEqual(asAlice.json.results.map((r) => [r.space, r.path]), [["", "browsing/Quokka.md"]], "the shared note, and nothing of his");
  assert.equal((await browser(`/api/spaces/${space}/files`, { cookie: hers })).status, 404, "nor to read");
  assert.equal((await browser("/api/pages", { cookie: hers })).status, 403, "and every address on the domain is an owner's to list, in a browser as on a Mac");
  assert.equal((await browser("/api/auth/session", { method: "DELETE", cookie: hers })).status, 204);

  assert.equal((await browser("/api/web/folder?path=browsing", { method: "DELETE", cookie: WEB })).status, 200);
  assert.equal((await browser(`/api/web/doc?path=Secret.md&space=${space}`, { method: "DELETE", cookie: WEB })).status, 200);
});

await test("web: who links to a document — the notes of every section the person is in, each by its section and its file id; a note in somebody else's My files is not listed", async () => {
  const space = (await browser("/api/spaces/private", { method: "PUT", cookie: WEB })).json.space.id;
  const put = (path, body, extra = "") =>
    browser(`/api/web/doc?path=${encodeURIComponent(path)}${extra}`, { method: "PUT", cookie: WEB, body });
  const note = (text) => ({ md: { text, ifRev: null } });
  const linkers = async (path, extra = "", as = { cookie: WEB }) => {
    for (let round = 0; round < 40; round += 1) {
      const res = await browser(`/api/web/links?path=${encodeURIComponent(path)}${extra}`, as);
      if (res.status !== 202) return res;
      assert.equal(res.json.indexing, true, "the index is catching up: ask again");
    }
    throw new Error("the index never caught up");
  };

  const plan = await put("backlinks/Plan.md", note("# Plan\n"));
  assert.equal(plan.status, 200);
  assert.deepEqual((await linkers("backlinks/Plan.md")).json, { to: [] }, "nothing links to it yet");
  assert.equal((await linkers("backlinks/Plan.md", `&space=${space}`)).status, 404, "named in the section it is in");

  // By its path, beside it; by its record, under a path it does not have;
  // from My files into Library; and to its html, which is the same document.
  const beside = await put("backlinks/Roadmap.md", note("See [the plan](Plan.md#when), not `[this](Plan.md)`.\n"));
  const filed = await put("backlinks/Filed.md", {
    ...note("See [the plan](Old/Plan.md).\n"),
    meta: { text: `{"doklin":"meta","v":1}\n{"t":"link","id":"Old/Plan.md","file":"${plan.json.md.fid}"}\n`, ifRev: null },
  });
  const mine = await put("Mine.md", note("[plan](../Library/backlinks/Plan.md)\n"), `&space=${space}`);
  assert.equal((await put("backlinks/Other.md", note("Nothing here links anywhere.\n"))).status, 200);
  assert.deepEqual([beside.status, filed.status, mine.status], [200, 200, 200]);
  const found = await linkers("backlinks/Plan.md");
  assert.equal(found.status, 200, found.text);
  assert.deepEqual(
    found.json,
    {
      to: [
        { space: "", fid: filed.json.md.fid },
        { space: "", fid: beside.json.md.fid },
        { space, fid: mine.json.md.fid },
      ],
    },
    "each note's section and file, in the order of their paths",
  );
  // The document's name without an extension is the same document.
  assert.deepEqual((await linkers("backlinks/Plan")).json, found.json);

  // A private library he is in is a section of his: a note in it that
  // links here is listed for him, by its record or — the library being at
  // the top of the workspace, as My files is — by its path into Library.
  const founders = "s-b1c4117e";
  const made = await browser("/api/spaces", { method: "POST", cookie: WEB, body: { id: founders, kind: "team", name: "Backlink founders" } });
  assert.equal(made.status, 201, made.text);
  const deal = await put("Deals/Deal.md", note("[plan](../../Library/backlinks/Plan.md)\n"), `&space=${founders}`);
  const terms = await put("Terms.md", {
    ...note("See [the plan](Elsewhere/Plan.md).\n"),
    meta: { text: `{"doklin":"meta","v":1}\n{"t":"link","id":"Elsewhere/Plan.md","file":"${plan.json.md.fid}"}\n`, ifRev: null },
  }, `&space=${founders}`);
  assert.deepEqual([deal.status, terms.status], [200, 200], deal.text + terms.text);
  const inLibrary = (await linkers("backlinks/Plan.md")).json.to.filter((l) => l.space === founders);
  assert.deepEqual(
    inLibrary.map((l) => l.fid).sort(),
    [deal.json.md.fid, terms.json.md.fid].sort(),
    "the notes of his private library that link here, by path and by record",
  );

  // Somebody else is not told of a note in his My files, nor of one in a
  // private library she is not in: to her there is no such library.
  const alice = await codeFor("WEB00000000000000006", MEMBER);
  const hers = cookieOf(await browser("/api/web/session", { method: "POST", body: { code: alice, deviceId: "d-alice-links", deviceName: "Firefox" } }));
  const asAlice = await linkers("backlinks/Plan.md", "", { cookie: hers, device: "d-alice-links" });
  assert.deepEqual(asAlice.json.to.map((l) => l.fid), [filed.json.md.fid, beside.json.md.fid]);
  assert.equal((await linkers("Mine.md", `&space=${space}`, { cookie: hers, device: "d-alice-links" })).status, 404, "nor is his My files hers to ask about");
  assert.equal((await linkers("Terms.md", `&space=${founders}`, { cookie: hers, device: "d-alice-links" })).status, 404, "nor his private library");
  assert.equal((await browser("/api/auth/session", { method: "DELETE", cookie: hers })).status, 204);

  assert.equal((await linkers("backlinks/Nothing.md")).status, 404);
  assert.equal((await browser("/api/web/links?path=backlinks/Plan.md")).status, 401, "no cookie, nobody");
  assert.equal((await browser("/api/web/folder?path=backlinks", { method: "DELETE", cookie: WEB })).status, 200);
  assert.equal((await browser(`/api/web/doc?path=Mine.md&space=${space}`, { method: "DELETE", cookie: WEB })).status, 200);
  assert.equal((await browser(`/api/spaces/${founders}`, { method: "DELETE", cookie: WEB })).status, 200);
});

await test("web: a move writes the links around it and says how many are left — `POST links` goes on; a note this browser has open is written and one another device has open is not; while the index of links reads up the move is not made; a folder carried to another section in parts has its links written once all of it is there", async () => {
  const space = (await browser("/api/spaces/private", { method: "PUT", cookie: WEB })).json.space.id;
  const put = (path, text, extra = "", meta = null) =>
    browser(`/api/web/doc?path=${encodeURIComponent(path)}${extra}`, {
      method: "PUT",
      cookie: WEB,
      body: { md: { text, ifRev: null }, ...(meta === null ? {} : { meta: { text: meta, ifRev: null } }) },
    });
  /** A move as the browser asks for it: one that waits for the index of links. */
  const move = (body) => browser("/api/web/move", { method: "POST", cookie: WEB, body: { wait: true, ...body } });
  const relink = (body) => browser("/api/web/links", { method: "POST", cookie: WEB, body });
  /** As the browser does it (`carry`, src/web/saving.ts): the move asked for
   *  again while the index reads up or a folder is still on its way, then its
   *  links to the end. Answers the last move's answer and what was written. */
  const carried = async (ask) => {
    let moved = await move(ask);
    let parts = 1;
    for (; moved.status === 202 || (moved.status === 200 && moved.json.remaining); parts += 1) {
      assert.ok(parts < 40, "the move never came to an end");
      moved = await move(ask);
    }
    assert.equal(moved.status, 200, moved.text);
    let links = moved.json.links;
    let rewritten = links.rewritten;
    let skipped = links.skipped ?? 0;
    for (let asked = 0; links.left !== 0; asked += 1) {
      assert.ok(asked < 60, "the links never came to an end");
      const round = await relink({ ...ask, ...(links.next === undefined ? {} : { after: links.next }) });
      if (round.status === 202) continue;
      assert.equal(round.status, 200, round.text);
      links = round.json;
      rewritten += links.rewritten;
      skipped += links.skipped ?? 0;
    }
    return { moved, parts, rewritten, skipped };
  };
  const text = async (path, at = "") => {
    const m = at === "" ? await sharedManifest() : spaceManifest(at);
    const [fid, file] = fileAt(m, path);
    return fid ? fake.store.get(`${at === "" ? "" : `spaces/${at}/`}blobs/${fid}/${file.hash}`).bytes.toString("utf8") : undefined;
  };

  for (const [path, body, extra] of [
    ["relink/Plan.md", "# Plan\n", ""],
    ["relink/Beside.md", "See [Plan](Plan.md).\n", ""],
    ["relink/Open.md", "Open here: [the plan](Plan.md).\n", ""],
    ["relink/Held.md", "Held there: [the plan](Plan.md).\n", ""],
    ["Mine.md", "[see](../Library/relink/Plan.md)\n", `&space=${space}`],
  ]) {
    const made = await put(path, body, extra);
    assert.equal(made.status, 200, `${path}: ${made.text}`);
  }
  const lease = (path, device) =>
    db.run("INSERT OR REPLACE INTO leases (space_id, path, device_id, member_id, device_name, until) VALUES ('', ?, ?, ?, 'A device', ?)", path, device, ALICE.id, Date.now() + 60_000);
  lease("relink/open.md", BROWSER_DEVICE);
  lease("relink/held.md", "d-ghost");

  const renamed = await carried({ from: { space: "", path: "relink/Plan.md" }, to: { space: "", path: "relink/Goal.md" }, kind: "document" });
  assert.deepEqual([renamed.moved.json.kind, renamed.moved.json.from, renamed.moved.json.to], ["document", "relink/Plan", "relink/Goal"]);
  assert.ok(renamed.moved.json.seq > 0, "the move is answered as any change: the number the list is at after it");
  assert.deepEqual([renamed.rewritten, renamed.skipped], [3, 1]);
  assert.equal(await text("relink/Beside.md"), "See [Goal](Goal.md).\n", "a link by the document's name has its name now");
  assert.equal(await text("relink/Open.md"), "Open here: [the plan](Goal.md).\n", "what this browser has open is its own to have written");
  assert.equal(await text("relink/Held.md"), "Held there: [the plan](Plan.md).\n", "what another device has open is left alone");
  assert.equal(await text("Mine.md", space), "[see](../Library/relink/Goal.md)\n", "the person's own My files");
  assert.notEqual((await sharedManifest()).seq, 0);
  assert.notEqual(seqNow(), renamed.moved.json.seq, "the notes were written after the move, in a write of their own");

  // The index of links behind: the move waits for it, and nothing moves meanwhile.
  await macWrite((m, putFile) => {
    for (let i = 1; i <= 12; i += 1) putFile(`relink/Mac/m${i}.md`, `# m${i}\n\nSee [Goal](../Goal.md).\n`);
  });
  const before = (await sharedManifest()).seq;
  const ask = { from: { space: "", path: "relink/Goal.md" }, to: { space: "", path: "relink/Aim.md" }, kind: "document" };
  const waiting = await move(ask);
  assert.deepEqual([waiting.status, waiting.json.indexing], [202, true], waiting.text);
  assert.equal((await sharedManifest()).seq, before, "not moved yet");
  assert.equal((await move({ ...ask, to: { space: "", path: "relink/Beside.md" } })).status, 409, "a name that is taken is refused at once");
  const again = await carried(ask);
  assert.deepEqual([again.rewritten, again.skipped], [15, 1], "the three and the Mac's twelve");
  assert.equal(await text("relink/Mac/m12.md"), "# m12\n\nSee [Aim](../Aim.md).\n");
  // Asked for without `wait`, it is made at once.
  await macWrite((m, putFile) => {
    for (let i = 1; i <= 12; i += 1) putFile(`relink/Unread/u${i}.md`, `# u${i}\n`);
  });
  const atOnce = await move({ from: { space: "", path: "relink/Aim.md" }, to: { space: "", path: "relink/Goal.md" }, kind: "document", wait: false });
  assert.equal(atOnce.status, 200, atOnce.text);
  assert.ok("links" in atOnce.json);
  db.run("DELETE FROM leases WHERE path LIKE 'relink/%'");

  // A folder is not moved onto another: after a move, what is under where it went is what moved.
  assert.equal((await put("relink/Other/Else.md", "# Else\n")).status, 200);
  const onto = await move({ from: { space: "", path: "relink/Mac" }, to: { space: "", path: "relink/Other" }, kind: "folder" });
  assert.equal(onto.status, 409, onto.text);
  assert.match(onto.json.error, /there is already a folder at "relink\/Other"/);

  // A folder of more files than a request carries, from My files to
  // Library: in parts, and its links once all of it is there — the ones out
  // of it, and the ones into it from the person's own My files.
  for (let i = 1; i <= 10; i += 1) {
    const n = String(i).padStart(2, "0");
    const made = await put(`Trip/day${n}.md`, `# Day ${n}\n\nBack to [see](../Mine.md), on to [day01](day01.md).\n`, `&space=${space}`, SIDECAR(`t${n}`, "Packed?"));
    assert.equal(made.status, 200, made.text);
  }
  assert.equal((await put("Index.md", "[first](Trip/day01.md)\n", `&space=${space}`)).status, 200);
  const trip = await carried({ from: { space, path: "Trip" }, to: { space: "", path: "relink/Trip" }, kind: "folder" });
  assert.ok(trip.parts > 1, "twenty files are more than one request carries");
  assert.equal(await text("Index.md", space), "[first](../Library/relink/Trip/day01.md)\n", "into it, from where it was");
  assert.equal(await text("relink/Trip/day02.md"), "# Day 02\n\nBack to [see](../Mine.md), on to [day01](day01.md).\n", "a link into My files is nobody else's to follow, and stays as written; one inside the folder is as it was");
  assert.ok(trip.rewritten >= 1, `${trip.rewritten}`);

  const nothing = await relink({ from: { space: "", path: "relink/Nope.md" }, to: { space: "", path: "relink/Nowhere.md" }, kind: "document" });
  assert.equal(nothing.status, 404, nothing.text);
  assert.equal((await relink({ from: { space: "", path: "relink/Goal.md" }, kind: "document" })).status, 400);
  assert.equal((await browser("/api/web/links", { method: "POST", body: ask })).status, 401, "no cookie, nobody");
  assert.equal((await browser("/api/web/folder?path=relink", { method: "DELETE", cookie: WEB })).status, 200);
  for (const path of ["Mine.md", "Index.md"]) assert.equal((await browser(`/api/web/doc?path=${path}&space=${space}`, { method: "DELETE", cookie: WEB })).status, 200);
});

await test("web: a search narrows by tags — tag=name:value or a name alone, with text or none, and then every such note is listed", async () => {
  const put = (path, text) =>
    browser(`/api/web/doc?path=${encodeURIComponent(path)}`, { method: "PUT", cookie: WEB, body: { md: { text, ifRev: null } } });
  const search = async (query) => {
    for (let round = 0; round < 40; round += 1) {
      const res = await browser(`/api/web/search?${query}`, { cookie: WEB });
      if (res.status !== 202) return res;
    }
    throw new Error("the mirror never caught up");
  };
  const doing = await put("tagged/Doing one.md", "---\nstatus: Doing\n---\nA kakapo.\n");
  const done = await put("tagged/Done one.md", "---\nStatus: done\n---\nAnother kakapo.\n");
  await put("tagged/Plain.md", "A kakapo with no tags.\n");
  const paths = (res) => res.json.results.map((r) => r.path);

  assert.deepEqual(paths(await search("tag=status%3ADoing")), ["tagged/Doing one.md"], "no text: every note with the tag");
  assert.deepEqual((await search("tag=status%3ADoing")).json.results[0], { space: "", fid: doing.json.md.fid, path: "tagged/Doing one.md", matches: [] });
  assert.deepEqual(paths(await search("tag=status")), ["tagged/Doing one.md", "tagged/Done one.md"], "a name alone: any value");
  assert.deepEqual(paths(await search("q=kakapo&tag=status%3ADONE")), ["tagged/Done one.md"], "with the text, whatever the case");
  assert.equal((await search("q=&tag=status%3A")).status, 400);
  assert.equal(done.status, 200);

  assert.equal((await browser("/api/web/folder?path=tagged", { method: "DELETE", cookie: WEB })).status, 200);
  assert.deepEqual((await search("tag=status")).json.results, []);
});

await test("web: the tag list from a browser — a tag set in its place or made, held to the app's rules, or removed; two changes at once and the later one wins; a note saved from a browser keeps the list", async () => {
  const before = (await sharedManifest()).tags;
  await macTags(TAGS);
  const set = (at, tag) => browser("/api/web/tags", { method: "PUT", cookie: WEB, body: { at, tag } });
  const remove = (name) => browser(`/api/web/tags?name=${encodeURIComponent(name)}`, { method: "DELETE", cookie: WEB });
  const stored = () => storedManifest().tags;

  const edited = await set("Status", { name: " Stage ", values: ["Todo", " Done"], desc: "  " });
  assert.equal(edited.status, 200, edited.text);
  assert.deepEqual(edited.json, { tags: [{ name: "Stage", values: ["Todo", "Done"] }, TAGS[1]], seq: seqNow() }, "trimmed, in its place, and nothing said of its values is none");
  assert.deepEqual(stored(), edited.json.tags);
  const made = await set("area", { name: "area", values: ["Web"], desc: "Which app." });
  assert.deepEqual(made.json.tags.at(-1), { name: "area", values: ["Web"], desc: "Which app." });

  // A browser that had not seen the other change: the later one wins, over the list as it is now.
  await macTags([...stored().slice(0, 2), { name: "area", values: ["Web", "iPhone"] }]);
  assert.deepEqual((await set("AREA", { name: "Area", values: ["Mac"] })).json.tags.at(-1), { name: "Area", values: ["Mac"] });

  const refused = async (res, status, pattern) => {
    assert.equal(res.status, status, res.text);
    assert.match(res.json.error, pattern);
  };
  await refused(await set("area", { name: "priority", values: ["x"] }), 400, /^There's already a tag called priority\.$/);
  await refused(await set("new", { name: "new", values: [] }), 400, /^A tag needs at least one value\.$/);
  await refused(await set("new", { name: "new", values: ["a", "A"] }), 400, /^a is there twice\.$/);
  await refused(await set("new", { name: "new" }), 400, /at is the tag's name before/);
  await refused(await set(3, { name: "new", values: ["a"] }), 400, /at is the tag's name before/);
  await refused(await remove("nothing"), 404, /^There's no tag called nothing\.$/);
  await refused(await remove(""), 400, /name is the tag to remove/);

  const gone = await remove("STAGE");
  assert.deepEqual(gone.json.tags.map((d) => d.name), ["priority", "Area"]);

  // A note saved here keeps the list.
  const saved = await browser(`/api/web/doc?path=${encodeURIComponent("tag-list/kept.md")}`, { method: "PUT", cookie: WEB, body: { md: { text: "# Kept\n", ifRev: null } } });
  assert.equal(saved.status, 200, saved.text);
  assert.deepEqual(stored().map((d) => d.name), ["priority", "Area"]);
  assert.equal((await browser("/api/web/folder?path=tag-list", { method: "DELETE", cookie: WEB })).status, 200);
  await macTags(before ?? []);
});

await test("web: publishing from a browser is the same entry in the public map — an address answers at once, the home page is chosen from Library, and `app` is no page's address", async () => {
  const space = (await browser("/api/spaces/private", { method: "PUT", cookie: WEB })).json.space.id;
  const put = (path, text, extra = "") =>
    browser(`/api/web/doc?path=${encodeURIComponent(path)}${extra}`, { method: "PUT", cookie: WEB, body: { md: { text, ifRev: null } } });
  const publish = (body) => browser("/api/web/pages", { method: "PUT", cookie: WEB, body });
  const stop = (slug) => browser(`/api/web/pages?slug=${slug}`, { method: "DELETE", cookie: WEB });
  const home = (slug) => browser("/api/web/home", { method: "PUT", cookie: WEB, body: { slug } });
  const visit = (path) => call(path, { device: null });
  const wasHome = Object.entries((await sharedManifest()).public ?? {}).find(([, e]) => e.root)?.[0] ?? null;
  assert.equal((await put("published/Handbook.md", "# Handbook\n\nFrom a browser.\n")).status, 200);
  assert.equal((await put("published/Notes/Aside.md", "# Aside\n")).status, 200);
  assert.equal((await put("Mine.md", "# Mine\n", `&space=${space}`)).status, 200);

  const page = await publish({ path: "published/Handbook.md", title: "The handbook" });
  assert.equal(page.status, 201);
  assert.ok(/^[a-z0-9]{8}$/.test(page.json.slug), "an address nobody chose");
  assert.equal(page.json.url, `https://notes.example.com/${page.json.slug}`);
  const shown = await visit(`/${page.json.slug}`);
  assert.equal(shown.status, 200, "it answers at once");
  assert.ok(shown.text.includes("From a browser."));
  const entry = (await sharedManifest()).public[page.json.slug];
  assert.deepEqual([entry.file, entry.title], [entryAt(await sharedManifest(), "published/Handbook.md")[0], "The handbook"]);
  assert.equal(entry.by, (await browser("/api/meta", { cookie: WEB })).json.you.memberId);

  // The page it has, at an address of its own choosing.
  const again = await publish({ path: "published/Handbook", slug: "Handbook" });
  assert.deepEqual([again.status, again.json.slug, again.json.created], [200, "handbook", false]);
  assert.equal((await visit(`/${page.json.slug}`)).status, 404, "the old address is given up");
  assert.equal((await visit("/handbook")).status, 200);
  const rekeyed = (await sharedManifest()).public.handbook;
  assert.deepEqual([rekeyed.title, rekeyed.at, rekeyed.by], [entry.title, entry.at, entry.by], "its title, its first date and who published it stay");

  // A folder is no page: each document in it is published on its own.
  const folder = await publish({ path: "published/Notes", slug: "aside-notes" });
  assert.deepEqual([folder.status, folder.json.error], [400, '"published/Notes" is a folder, and only a document has a page — publish or stop the documents in it one at a time']);
  assert.equal((await publish({ path: "published/Notes/", slug: "aside-notes" })).status, 400, "nor is a path that ends in a slash");
  assert.equal((await publish({ path: "published/Notes/Aside", slug: "aside-notes" })).status, 201);
  assert.equal((await visit("/aside-notes")).status, 200);

  for (const [body, status, why] of [
    [{ path: "published/Handbook.md", slug: "app" }, 400, "the browser version's own address"],
    [{ path: "published/Handbook.md", slug: "api" }, 400, "a word Doklin keeps"],
    [{ path: "published/Handbook.md", slug: "No" }, 400, "too short"],
    [{ path: "published/Notes/Aside.md", slug: "handbook" }, 409, "another page's address"],
    [{ path: "published/Nope.md" }, 404, "no such document"],
    [{ path: "published/Nope" }, 404, "no such document, nor folder"],
    [{ path: "" }, 400, "nothing named"],
  ]) {
    assert.equal((await publish(body)).status, status, why);
  }
  const held = await sharedManifest();
  const refused = await putList({ ...held, public: { app: { file: entryAt(held, "published/Handbook.md")[0], by: "m-1a2b3c4d", at: 1 } } }, { over: held });
  assert.equal(refused.status, 400, "nor may a Mac's change name it");
  // Nothing is published there, and nothing can be: beside a web directory
  // the address is the browser version's own page, and a path under it that
  // names none of its files is nobody's.
  const there = await visit("/app");
  if (webDir) assert.ok(there.status === 200 && there.text.includes('src="/app/gate.js"'), "the browser version's page, not a page of the workspace's");
  else assert.equal(there.status, 404);
  assert.equal((await visit("/app/handbook")).status, 404, "nor is a page under it");

  // The home page: one of the shared workspace's pages, or none.
  assert.equal((await home("handbook")).status, 200);
  assert.ok((await visit("/")).text.includes("From a browser."));
  assert.equal((await home("aside-notes")).status, 200);
  const map = (await sharedManifest()).public;
  assert.deepEqual(Object.keys(map).filter((s) => map[s].root), ["aside-notes"], "one home page: choosing another moves it");
  assert.equal((await home("nothing-here")).status, 404);
  assert.equal((await home("x")).status, 400);
  assert.equal((await home(undefined)).status, 400, "null says none; nothing said is not an answer");
  const mine = await publish({ space, path: "Mine.md", kind: "document", slug: "mine-alone" });
  assert.equal(mine.status, 201, "a page is published in the section its document is in");
  assert.equal((await visit("/mine-alone")).status, 200);
  const notShared = await home("mine-alone");
  assert.deepEqual([notShared.status, notShared.json.error], [409, "The home page is chosen from Library."]);
  assert.equal((await home(null)).status, 200);
  assert.equal(Object.values((await sharedManifest()).public).some((e) => e.root), false);

  // An owner's browser takes a page down as their Mac does, whoever published it.
  assert.equal((await publish({ path: "published/Handbook.md", slug: "handbook" })).status, 200);
  const listed = await browser("/api/pages", { cookie: WEB });
  assert.ok(listed.json.pages.some((p) => p.slug === "handbook" && p.shared), "every page on the domain, to an owner");
  assert.equal((await browser("/api/pages/aside-notes", { method: "DELETE", cookie: WEB })).status, 204);
  assert.equal((await visit("/aside-notes")).status, 404);
  assert.equal((await browser("/api/pages/aside-notes", { method: "DELETE", cookie: WEB })).status, 404);

  // Stopping: in whichever section of theirs holds the address.
  assert.equal((await stop("mine-alone")).status, 200);
  assert.equal((await visit("/mine-alone")).status, 404);
  assert.equal(db.value("SELECT COUNT(*) FROM pages WHERE slug = 'mine-alone'"), 0, "the address is let go");
  assert.equal((await stop("handbook")).status, 200);
  assert.equal((await stop("aside-notes")).status, 404, "taken down already");
  assert.equal((await stop("handbook")).status, 404);
  assert.equal((await stop("x")).status, 400);
  if (wasHome) assert.equal((await home(wasHome)).status, 200);

  // Deleted, a document takes its pages with it — on its own or in a folder —
  // and the answer says which addresses stopped.
  assert.equal((await publish({ path: "published/Notes/Aside", slug: "aside-again" })).status, 201);
  assert.equal((await publish({ space, path: "Mine.md", slug: "mine-again" })).status, 201);
  const folderGone = await browser("/api/web/folder?path=published", { method: "DELETE", cookie: WEB });
  assert.equal(folderGone.status, 200);
  assert.deepEqual(folderGone.json.unpublished, ["https://notes.example.com/aside-again"]);
  assert.equal((await visit("/aside-again")).status, 404);
  assert.ok(!("aside-again" in (await sharedManifest()).public), "out of the map in the same write");
  assert.equal(db.value("SELECT COUNT(*) FROM pages WHERE slug = 'aside-again'"), 0, "and its address let go");
  const docGone = await browser(`/api/web/doc?path=Mine.md&space=${space}`, { method: "DELETE", cookie: WEB });
  assert.equal(docGone.status, 200);
  assert.deepEqual(docGone.json.unpublished, ["https://notes.example.com/mine-again"]);
  assert.equal((await visit("/mine-again")).status, 404);
});

/* ---------- Boards ---------- */

// A folder's `boards.json` (src/boards.ts) says how the apps show the folder
// as a board. It syncs as a document does, goes wherever its folder goes,
// and is nothing an agent ever sees.

/** A board's file as the app writes one; `extra` is a key a newer app wrote. */
const boardText = (tag, extra = "") =>
  `{\n  "doklin": "boards",\n  "v": 1,\n  "tag": "${tag}",\n  "cards": {\n    "Fix.md": { "rank": "a0" }\n  }${extra}\n}\n`;
/** Ask again while the answer is a 202: the index is catching up. */
const caughtUp = async (ask) => {
  for (let round = 0; round < 60; round += 1) {
    const res = await ask();
    if (res.status !== 202) return res;
    assert.equal(res.json.indexing, true, "the index is catching up: ask again");
  }
  throw new Error("the index never caught up");
};
/** An agent of the owner's that may do everything. */
let BOARD_BOT;

await test("boards: a folder's boards.json syncs as a document does — a Mac's manifest, its bytes, a browser's reads, an agent's writes beside it — and no agent sees it: not tree, read, info, find, search, the tags index, comments, links, mv, or publishing", async () => {
  const KEPT = `,\n  "kumquat": "kumquat"`;
  await freshWorkspace({
    "Board/Fix.md": "---\nstatus: Doing\n---\n# Fix\n",
    "Board/Write.md": "---\nstatus: Todo\n---\nWrite it.\n",
    "Board/Plain.md": "Nothing tagged here.\n",
    "Board/Sub/Deep.md": "---\nstatus: Done\n---\nDeep.\n",
    "Board/boards.json": boardText("status", KEPT),
    "Empty/BOARDS.JSON": boardText("status"),
  });
  await macTags(TAGS);
  const m = storedManifest();
  const [boardFid, board] = entryAt(m, "Board/boards.json");
  assert.ok(entryAt(m, "Empty/BOARDS.JSON"), "named exactly that, in any case, a Mac's manifest names it");

  // Everything a device reads carries it: the manifest, its bytes, a browser's reads of both.
  assert.deepEqual((await listNow(OWNER)).files[boardFid], board);
  assert.deepEqual((await readList(async (p) => (await browser(p, { cookie: WEB })).json)).files[boardFid], board);
  assert.equal((await browser(`/api/blobs/${boardFid}/${board.hash}`, { cookie: WEB })).text, boardText("status", KEPT));

  BOARD_BOT = await addAgent("Board bot", ["read", "edit", "comment", "publish"]);
  const api = as(BOARD_BOT);

  // To an agent the folder is notes with tags.
  const listed = await api(treeUrl("Library/Board"));
  assert.equal(listed.status, 200, listed.text);
  assert.deepEqual(
    [listed.json.folders, pathsIn(listed.json)],
    [["Library/Board/Sub"], ["Library/Board/Fix", "Library/Board/Plain", "Library/Board/Write"]],
    "its notes and its folders, and nothing else",
  );
  const deep = (await api(treeUrl("Library", "&deep=1"))).json;
  assert.ok(!deep.folders.includes("Library/Empty"), "a folder that holds only its board holds nothing an agent can see");
  assert.ok(pathsIn(deep).every((p) => !/boards/i.test(p)), JSON.stringify(pathsIn(deep)));
  assert.equal((await api(treeUrl("Library/Empty"))).status, 404, "there is no such folder, as with any empty one");
  assert.ok(pathsIn((await api(treeUrl("", "&deep=1"))).json).every((p) => !/boards/i.test(p)), "nor in the workspace itself");
  assert.deepEqual(pathsIn((await caughtUp(() => api(treeUrl("Library/Board", where("status:Doing")))) ).json), ["Library/Board/Fix"]);

  // It has no document's name, so no route that reads or writes one takes it.
  for (const p of ["Library/Board/boards.json", "Library/Empty/BOARDS.JSON"]) {
    for (const res of [
      await api(docUrl(p)),
      await api(docUrl(p, "", "&info=1")),
      await api(commentsUrl(p)),
      await api(`/api/agent/links?path=${encodeURIComponent(p)}`),
      await api("/api/agent/comments", { method: "POST", body: { path: p, on: "boards", body: "?" } }),
      await api("/api/agent/tag", { method: "POST", body: { path: p, set: { status: "Done" } } }),
      await api("/api/agent/move", { method: "POST", body: { from: p, to: "Library/elsewhere.json" } }),
      await api("/api/agent/pages", { method: "PUT", body: { path: p } }),
      await put(api, p, "{}"),
      await api(docUrl(p), { method: "DELETE" }),
    ]) {
      assert.equal(res.status, 400, `${p}: ${res.text}`);
      assert.match(res.json.error, /Doklin syncs markdown and html documents only/);
    }
  }
  assert.equal((await api(docUrl("Library/Board/boards"))).status, 404, "and it is no document called boards");
  assert.deepEqual(storedManifest().files[boardFid], board, "none of it touched the file");

  // A link's ids never lead to it.
  const workspace = (await call("/api/meta", { token: OWNER })).json.workspace.id;
  const findUrl = (fid) => `/api/agent/find?workspace=${workspace}&space=&file=${fid}`;
  assert.equal((await api(findUrl(boardFid))).status, 404);
  assert.deepEqual((await api(findUrl(entryAt(m, "Board/Fix.md")[0]))).json, { path: "Library/Board/Fix" });

  // Search, and the indexes its catch-up keeps, never read it.
  const kept = await caughtUp(() => api(searchUrl("kumquat")));
  assert.deepEqual([kept.status, kept.json.results, kept.json.total], [200, [], 0], "its text is no document's");
  assert.deepEqual((await caughtUp(() => api(searchUrl("boards")))).json.results, [], "nor its name");
  assert.equal(db.value("SELECT COUNT(*) FROM search_text WHERE fid = ?", boardFid), 0);
  assert.equal(db.value("SELECT COUNT(*) FROM tags WHERE fid = ?", boardFid), 0, "the tags index holds nothing of it");
  assert.equal(db.value("SELECT COUNT(*) FROM links WHERE target = ?", boardFid), 0);

  // Nor is it a page: only a document has one.
  const page = await api("/api/agent/pages", { method: "PUT", body: { path: "Library/Board/boards.json", slug: "the-board" } });
  assert.equal(page.status, 400, page.text);
  assert.match(page.json.error, /^Doklin syncs markdown and html documents only — "boards\.json" is neither\./);
  assert.equal((await pub("/the-board")).status, 404);

  // An agent's write beside it keeps it as it was.
  assert.equal((await put(api, "Library/Board/Fix", "---\nstatus: Done\n---\n# Fix\n", "&force=1")).status, 200);
  assert.deepEqual(storedManifest().files[boardFid], board);
});

await test("boards: a folder moved, copied or deleted takes its boards.json along — an agent's mv within a section and to another, a browser's move, copy and folder delete, and a move between sections in parts of 16", async () => {
  const api = as(BOARD_BOT);
  const mv = (body) => api("/api/agent/move", { method: "POST", body });
  const web = (route, body) => browser(`/api/web/${route}`, { method: "POST", cookie: WEB, body });
  const removeFolder = (path, space = "") => browser(`/api/web/folder?space=${space}&path=${encodeURIComponent(path)}`, { method: "DELETE", cookie: WEB });
  const mine = (await browser("/api/spaces/private", { method: "PUT", cookie: WEB })).json.space.id;
  const [boardFid, board] = entryAt(storedManifest(), "Board/boards.json");
  const text = textAt("Board/boards.json");

  // An agent's mv inside Library: every file under the folder.
  const within = await mv({ from: "Library/Board", to: "Library/Kanban" });
  assert.equal(within.status, 200, within.text);
  assert.equal(within.json.files, 5, "its four notes and its board");
  let m = storedManifest();
  assert.deepEqual([m.files[boardFid].path, m.files[boardFid].rev, m.files[boardFid].hash], ["Kanban/boards.json", board.rev + 1, board.hash]);

  // …and to another section: written there under the id it had, then out of here with a tombstone that says where.
  const across = await mv({ from: "Library/Kanban", to: "My files/Kanban" });
  assert.equal(across.status, 200, across.text);
  assert.equal(across.json.files, 5);
  m = storedManifest();
  assert.equal(m.files[boardFid], undefined);
  assert.equal(m.tombstones[boardFid].to, mine);
  assert.equal(spaceManifest(mine).files[boardFid].path, "Kanban/boards.json");
  assert.equal(spaceText(mine, "Kanban/boards.json"), text, "the same bytes");
  assert.deepEqual(pathsIn((await api(treeUrl("My files/Kanban"))).json), ["My files/Kanban/Fix", "My files/Kanban/Plain", "My files/Kanban/Write"], "still nothing an agent sees");

  // A browser's move inside a section.
  const renamed = await web("move", { from: { space: mine, path: "Kanban" }, to: { space: mine, path: "Board" }, kind: "folder" });
  assert.deepEqual([renamed.status, renamed.json.files], [200, 5], renamed.text);
  assert.equal(spaceManifest(mine).files[boardFid].path, "Board/boards.json");

  // A copy: a file of its own, in the section and in another.
  const copied = await web("copy", { from: { space: mine, path: "Board" }, to: { space: mine, path: "Board copy" }, kind: "folder" });
  assert.deepEqual([copied.status, copied.json.files], [200, 5], copied.text);
  const [copyFid, copy] = entryAt(spaceManifest(mine), "Board copy/boards.json");
  assert.ok(copyFid && copyFid !== boardFid, "a new file");
  assert.equal(copy.rev, 1);
  assert.equal(spaceText(mine, "Board copy/boards.json"), text);
  assert.equal(fake.store.get(`spaces/${mine}/blobs/${copyFid}/${copy.hash}`).httpMetadata.contentType, "application/json", "stored as what it is");
  const copiedAcross = await web("copy", { from: { space: mine, path: "Board copy" }, to: { path: "Copied" }, kind: "folder" });
  assert.deepEqual([copiedAcross.status, copiedAcross.json.files], [200, 5], copiedAcross.text);
  assert.equal(textAt("Copied/boards.json"), text);

  // A folder deleted: the board with the rest, each with the tombstone a Mac honours.
  const removed = await removeFolder("Board copy", mine);
  assert.deepEqual([removed.status, removed.json.files], [200, 5]);
  assert.equal(spaceManifest(mine).files[copyFid], undefined);
  assert.equal(spaceManifest(mine).tombstones[copyFid].to, undefined, "deleted, not moved");
  const [copiedFid] = entryAt(storedManifest(), "Copied/boards.json");
  assert.deepEqual([(await removeFolder("Copied")).json.files], [5]);
  assert.ok(storedManifest().tombstones[copiedFid]);

  // Between sections in parts: the board goes in a part of its own like any file.
  for (let i = 0; i < 20; i += 1) {
    const name = `Board/n${String(i).padStart(2, "0")}.md`;
    const saved = await browser(`/api/web/doc?space=${mine}&path=${encodeURIComponent(name)}`, { method: "PUT", cookie: WEB, body: { md: { text: `# ${i}\n`, ifRev: null } } });
    assert.equal(saved.status, 200);
  }
  const ask = { from: { space: mine, path: "Board" }, to: { path: "Board" }, kind: "folder" };
  const parts = [];
  for (let round = 0; round < 5; round += 1) {
    const part = await web("move", ask);
    assert.equal(part.status, 200, part.text);
    parts.push(part.json.files);
    if (!part.json.remaining) break;
  }
  assert.deepEqual(parts, [16, 9], "sixteen files a request, by path");
  m = storedManifest();
  assert.equal(m.files[boardFid].path, "Board/boards.json", "back in Library, under the id it had");
  assert.equal(spaceManifest(mine).tombstones[boardFid].to, "");
  assert.deepEqual(pathsOf(spaceManifest(mine)).filter((p) => p.startsWith("Board/")), []);
  assert.equal((await removeFolder("Board")).json.files, 25);
  assert.ok(storedManifest().tombstones[boardFid]);
});

await test("boards: a browser shows a folder as a board through one route — its boards.json written over the revision read, 409 with the revision when it moved on; a text that is no board, a section's own top and a folder that isn't there refused — and as a folder again, with a tombstone", async () => {
  const board = (path, body, space = "", as = { cookie: WEB }) =>
    browser(`/api/web/board?space=${space}&path=${encodeURIComponent(path)}`, { method: "PUT", ...as, body });
  const unboard = (path, space = "") => browser(`/api/web/board?space=${space}&path=${encodeURIComponent(path)}`, { method: "DELETE", cookie: WEB });
  await freshWorkspace({
    "Team/Fix.md": "# Fix\n",
    "Team/Sub/Deep.md": "# Deep\n",
    "Cased/Note.md": "# Note\n",
    "Cased/BOARDS.JSON": boardText("status"),
  });
  await macTags(TAGS);
  const me = (await browser("/api/meta", { cookie: WEB })).json.you.memberId;

  // Made: in the folder as it is spelled, by the person, as JSON.
  const held = seqNow();
  const made = await board("team", { text: boardText("status"), ifRev: null });
  assert.equal(made.status, 200, made.text);
  const [fid, entry] = entryAt(storedManifest(), "Team/boards.json");
  assert.deepEqual(made.json, { file: { fid, ...entry }, seq: held + 1 }, "the file as the list now has it, and the number one past the one it was made over");
  assert.equal(seqNow(), held + 1);
  assert.deepEqual([entry.rev, entry.by], [1, me]);
  assert.equal(textAt("Team/boards.json"), boardText("status"));
  assert.equal(fake.store.get(`blobs/${fid}/${entry.hash}`).httpMetadata.contentType, "application/json");

  // Changed over the revision read; refused, and nothing written, when it moved on.
  const next = boardText("priority");
  const changed = await board("Team", { text: next, ifRev: 1 });
  assert.deepEqual([changed.status, changed.json.file.fid, changed.json.file.rev], [200, fid, 2]);
  const now = seqNow();
  const stale = await board("Team", { text: boardText("status"), ifRev: 1 });
  assert.deepEqual([stale.status, stale.json.rev], [409, 2], "where it is now, for the browser to merge over");
  assert.match(stale.json.error, /changed somewhere else/);
  const taken = await board("Team", { text: boardText("status"), ifRev: null });
  assert.deepEqual([taken.status, taken.json.rev], [409, 2], "one that must not exist yet, and does");
  const gone = await board("Team/Sub", { text: boardText("status"), ifRev: 4 });
  assert.deepEqual([gone.status, gone.json.rev], [409, null], "one that was read, and is gone");
  assert.equal(seqNow(), now, "nothing was written by any of them");
  const same = await board("Team", { text: next, ifRev: 2 });
  assert.deepEqual([same.status, same.json.file.rev, same.json.seq, seqNow()], [200, 2, now, now], "the same bytes are no revision");

  // One there under another case keeps its name.
  const cased = await board("cased", { text: boardText("priority"), ifRev: 1 });
  assert.deepEqual([cased.status, cased.json.file.path, cased.json.file.rev], [200, "Cased/BOARDS.JSON", 2]);

  // What is no board, and where none can be.
  const before = seqNow();
  for (const [path, body, why] of [
    ["Team", { text: "not json", ifRev: 2 }, /that is not a board/],
    ["Team", { text: '{"tag": "status"}', ifRev: 2 }, /that is not a board/],
    ["Team", { text: '{"doklin": "boards", "v": 2, "tag": "status"}', ifRev: 2 }, /newer Doklin/],
    ["", { text: boardText("status"), ifRev: null }, /a section's own folder is never a board/],
    ["Nope", { text: boardText("status"), ifRev: null }, /there is no folder "Nope"/],
    ["Team/Fix.md", { text: boardText("status"), ifRev: null }, /there is no folder/],
    [".hidden", { text: boardText("status"), ifRev: null }, /hidden/],
    ["Team", { text: boardText("status") }, /\{text, ifRev\}/],
    ["Team", { text: boardText("status"), ifRev: 0 }, /\{text, ifRev\}/],
  ]) {
    const res = await board(path, body);
    assert.equal(res.status, 400, `${path}: ${res.text}`);
    assert.match(res.json.error, why);
  }
  assert.equal(seqNow(), before);

  // A section's top: never Library's or a My files', nor a shared document's — a shared folder's is a folder where it sits.
  const mine = (await browser("/api/spaces/private", { method: "PUT", cookie: WEB })).json.space.id;
  assert.equal((await board("", { text: boardText("status"), ifRev: null }, mine)).status, 400);
  const sprint = (await browser("/api/spaces", { method: "POST", cookie: WEB, body: { id: shareId(), kind: "folder", name: "Sprint", parent: mine } })).json.space;
  assert.equal((await browser(`/api/web/doc?space=${sprint.id}&path=Card.md`, { method: "PUT", cookie: WEB, body: { md: { text: "# Card\n", ifRev: null } } })).status, 200);
  const top = await board("", { text: boardText("status"), ifRev: null }, sprint.id);
  assert.deepEqual([top.status, top.json.file?.path], [200, "boards.json"], top.text);
  const memo = (await browser("/api/spaces", { method: "POST", cookie: WEB, body: { id: shareId(), kind: "document", name: "Memo", parent: mine } })).json.space;
  assert.equal((await board("", { text: boardText("status"), ifRev: null }, memo.id)).status, 400, "a shared document holds no folder");

  // Whoever writes in the section; to anyone else it is not there. A browser's route, and nobody else's.
  const alice = await codeFor("WEB00000000000000005", MEMBER);
  const hers = { cookie: cookieOf(await browser("/api/web/session", { method: "POST", body: { code: alice, deviceId: "d-alice-board", deviceName: "Safari" } })), device: "d-alice-board" };
  assert.equal((await board("", { text: boardText("status"), ifRev: 1 }, sprint.id, hers)).status, 404);
  const theirs = await board("Team", { text: boardText("status"), ifRev: 2 }, "", hers);
  assert.deepEqual([theirs.status, theirs.json.file.rev, theirs.json.file.by], [200, 3, (await call("/api/meta", { token: MEMBER })).json.you.memberId]);
  assert.equal((await browser("/api/auth/session", { method: "DELETE", ...hers })).status, 204);
  for (const token of [OWNER, BOARD_BOT.token]) {
    assert.equal((await call("/api/web/board?path=Team", { method: "PUT", token, device: null, body: { text: boardText("status"), ifRev: 3 } })).status, 403);
  }

  // Show as Folder: the file goes as a deleted document does.
  const was = storedManifest().files[fid];
  const over = seqNow();
  const shown = await unboard("TEAM");
  assert.equal(shown.status, 200, shown.text);
  const m = storedManifest();
  assert.equal(m.files[fid], undefined);
  assert.deepEqual(shown.json, { tombstone: { fid, ...m.tombstones[fid] }, seq: over + 1 }, "what the browser drops from the list it holds");
  assert.deepEqual([m.tombstones[fid].path, m.tombstones[fid].rev, m.tombstones[fid].by, m.tombstones[fid].to], ["Team/boards.json", was.rev + 1, me, undefined]);
  assert.ok(entryAt(m, "Team/Fix.md") && entryAt(m, "Team/Sub/Deep.md"), "the folder is as it was");
  assert.equal((await unboard("Team")).status, 404);
  assert.equal((await unboard("")).status, 400);
  const again = await board("Team", { text: boardText("status"), ifRev: null });
  assert.equal(again.status, 200);
  assert.notEqual(again.json.file.fid, fid, "a board again is a new file");
  assert.deepEqual((await unboard("", sprint.id)).status, 200);
  assert.equal((await browser(`/api/spaces/${memo.id}`, { method: "DELETE", cookie: WEB })).json.kept, false);
  assert.equal((await browser(`/api/spaces/${sprint.id}`, { method: "DELETE", cookie: WEB })).json.kept, true);
});

await test("boards: a browser reads the tags of a whole folder in one request — every note directly in it, from the tags index caught up first (202 while it reads), never a note beneath it, an html page or the board itself", async () => {
  const tags = (dir, space = "") => browser(`/api/web/tags?space=${space}&dir=${encodeURIComponent(dir)}`, { cookie: WEB });
  const files = {
    "Cards/a.md": "---\nstatus: Doing\npriority: p1\nowner: Sam\n---\n# A\n",
    "Cards/b.md": "---\nStatus: doing\n---\nB.\n",
    "Cards/c.md": "No block.\n",
    "Cards/d.md": "---\nstatus: Blocked\n---\nD.\n",
    "Cards/page.html": "<p>A page.</p>\n",
    "Cards/boards.json": boardText("status"),
    "Cards/Sub/e.md": "---\nstatus: Done\n---\nE.\n",
  };
  for (let i = 0; i < 30; i += 1) files[`Cards/n${String(i).padStart(2, "0")}.md`] = `---\nstatus: Todo\n---\nCard ${i}.\n`;
  await freshWorkspace(files);
  await macTags(TAGS);
  const m = storedManifest();
  const fid = (p) => entryAt(m, p)[0];
  const cards = Object.keys(files).filter((p) => /^Cards\/[^/]+\.md$/.test(p));

  const first = await tags("Cards");
  assert.deepEqual([first.status, first.json.indexing], [202, true], "what changed is read first, and the browser asks again");
  const answered = await caughtUp(() => tags("Cards"));
  assert.equal(answered.status, 200, answered.text);
  const { notes } = answered.json;
  assert.deepEqual(Object.keys(notes).sort(), cards.map(fid).sort(), "every note directly in the folder — not the html page, the board or a note beneath it");
  assert.deepEqual(notes[fid("Cards/a.md")], [{ name: "status", value: "Doing" }, { name: "priority", value: "p1" }], "the listed tags, in the list's order");
  assert.deepEqual(notes[fid("Cards/b.md")], [{ name: "status", value: "doing" }], "named as the list spells it, valued as the note does");
  assert.deepEqual(notes[fid("Cards/c.md")], []);
  assert.deepEqual(notes[fid("Cards/d.md")], [{ name: "status", value: "Blocked" }], "a value the list lacks is still the note's");
  assert.deepEqual(notes[fid("Cards/n29.md")], [{ name: "status", value: "Todo" }]);

  // Whole: one request for the folder, reading no note (the list is the manifest's).
  const whole = await countingBlobReads(() => tags("Cards"));
  assert.deepEqual([whole.res.status, whole.reads], [200, 0]);
  assert.deepEqual(whole.res.json, answered.json);

  // A Mac's change is read in the request that asks, when it is a few.
  await macWrite((mm, put) => {
    put("Cards/a.md", "---\nstatus: Done\n---\n# A\n");
  });
  const after = await tags("Cards");
  assert.equal(after.status, 200, after.text);
  assert.deepEqual(after.json.notes[fid("Cards/a.md")], [{ name: "status", value: "Done" }]);

  // A folder's own notes, named in any case; a folder with none; what is no folder.
  assert.deepEqual((await tags("cards/sub")).json.notes, { [fid("Cards/Sub/e.md")]: [{ name: "status", value: "Done" }] });
  assert.deepEqual((await tags("Nowhere")).json, { notes: {} });
  assert.equal((await tags(".hidden")).status, 400);
  assert.equal((await tags("Cards", "nope")).status, 400);
  assert.equal((await tags("Cards", "s-00000000")).status, 404);
  assert.equal((await call("/api/web/tags?dir=Cards", { token: BOARD_BOT.token, device: null })).status, 403, "a browser's route");

  // In a section of the person's own.
  const mine = (await browser("/api/spaces/private", { method: "PUT", cookie: WEB })).json.space.id;
  const saved = await browser(`/api/web/doc?space=${mine}&path=${encodeURIComponent("Desk/One.md")}`, { method: "PUT", cookie: WEB, body: { md: { text: "---\npriority: p2\n---\nOne.\n", ifRev: null } } });
  assert.equal(saved.status, 200);
  assert.deepEqual((await caughtUp(() => tags("Desk", mine))).json.notes, { [saved.json.md.fid]: [{ name: "priority", value: "p2" }] });
  assert.equal((await browser(`/api/web/folder?space=${mine}&path=Desk`, { method: "DELETE", cookie: WEB })).status, 200);

  // No list: every note is there, with nothing.
  await macTags([]);
  const unlisted = (await tags("Cards")).json.notes;
  assert.deepEqual(Object.keys(unlisted).sort(), cards.map(fid).sort());
  assert.ok(Object.values(unlisted).every((pairs) => pairs.length === 0));
});

/* ---------- The Drive ---------- */

// The store for files that are not documents (docs/drive-plan.md): Library's
// Drive, as a person's device, a browser and an agent reach it. "An app" in
// these tests is what one is to the worker: an upload started, its parts
// PUT each as a request, and committed with the SHA-256 it computed.

// `drive_guard` holds no row: it is what fails a batch (`guard_fail`).
const DRIVE_TABLES = D1_TABLES.filter((t) => t.startsWith("drive_") && t !== "drive_guard");
const DRIVE_PART = 50_000_000;
const hashOf = (bytes) => createHash("sha256").update(bytes).digest("hex");
const bytesOf = (text) => new TextEncoder().encode(text);
const sameBytes = (a, b) => Buffer.from(a).equals(Buffer.from(b));
/** The Drive as a person's device asks it, and as an agent's machine does. */
const driveAs = (token) => (p, opts = {}) => call(`/api/drive${p}`, { token, ...opts });
const agentDriveAs = (agent) => (p, opts = {}) => call(`/api/agent/drive${p}`, { token: agent.token, device: null, ...opts });
const sentAgainHeader = { "x-doklin-again": "1" };
/** Send an upload's parts, all of them or the ones named. */
async function sendParts(ask, upload, bytes, only) {
  for (let n = 1; n <= upload.parts; n += 1) {
    if (only && !only.includes(n)) continue;
    const part = bytes.subarray((n - 1) * upload.partBytes, n * upload.partBytes);
    const sent = await ask(`/uploads/${upload.id}/parts/${n}`, { method: "PUT", body: part, headers: { "content-length": String(part.length) } });
    assert.equal(sent.status, 200, sent.text);
  }
}
const driveCommit = (ask, id, bytes, answers = {}, headers = {}) =>
  ask(`/uploads/${id}/commit`, { method: "POST", body: { sha256: hashOf(bytes), ...answers }, headers });
/** Upload a file as an app does. The start's answer when it is not an
 *  upload (a refusal, or `unchanged`); else the commit's, with the upload's id. */
async function drivePut(ask, start, bytes, answers = {}) {
  const started = await ask("/uploads", { method: "POST", body: { size: bytes.length, ...start } });
  if (started.status !== 201) return started;
  await sendParts(ask, started.json.upload, bytes);
  const done = await driveCommit(ask, started.json.upload.id, bytes, answers);
  return Object.assign(done, { upload: started.json.upload.id });
}
/** Everything the Drive holds: its rows, its objects and the uploads R2 has open. */
const driveState = () =>
  JSON.stringify([
    DRIVE_TABLES.map((t) => db.rows(`SELECT * FROM ${t} ORDER BY 1, 2`)),
    [...fake.store.keys()].filter((k) => k.startsWith("drive")).sort(),
    [...fake.uploads.keys()].sort(),
  ]);
const storedOf = (file, n) => db.value("SELECT stored FROM drive_versions WHERE file = ? AND n = ?", file, n);
const usedNow = () => db.value("SELECT COALESCE(SUM(bytes), 0) FROM drive_sections");
/** A time as the worker says one to an agent, in UTC. */
const utcClock = (at) => new Date(at).toISOString().slice(11, 16);

let SHERIN; // the superadmin, as the directory names them
let BRAND; // Library/Brand
let LOGO; // Library/Brand/logo.svg
const owner = (p, opts) => driveAs(OWNER)(p, opts);
const alice = (p, opts) => driveAs(MEMBER)(p, opts);

await test("drive: folders are made, listed, renamed and moved inside Library; a name is one folder's or one file's whatever its case; a folder never goes into itself or deeper than a path does", async () => {
  SHERIN = (await call("/api/meta", { token: OWNER })).json.you;
  assert.deepEqual((await owner("/folders")).json, { folders: [] }, "an empty Drive");
  assert.deepEqual((await owner("/list?folder=")).json, { folder: { id: "", name: "Library", trail: [] }, folders: [], files: [], shares: [] });

  const made = await owner("/folders", { method: "POST", body: { parent: "", name: " Brand " } });
  assert.equal(made.status, 201, made.text);
  BRAND = made.json.folder;
  assert.match(BRAND.id, /^g-[a-f0-9]{12}$/);
  assert.deepEqual(BRAND, { id: BRAND.id, parent: "", name: "Brand", by: SHERIN.memberId, at: BRAND.at });

  // The name is taken, whatever its case: asked anew it is a 409, asked again it is the folder made.
  const taken = await owner("/folders", { method: "POST", body: { parent: "", name: "brand" } });
  assert.equal(taken.status, 409);
  assert.deepEqual(taken.json, { error: "A folder named Brand is already in Library.", code: "exists" });
  const again = await owner("/folders", { method: "POST", body: { parent: "", name: "Brand" }, headers: sentAgainHeader });
  assert.equal(again.status, 201, "sent again by its maker a moment later");
  assert.equal(again.json.folder.id, BRAND.id);
  assert.equal((await alice("/folders", { method: "POST", body: { parent: "", name: "Brand" }, headers: sentAgainHeader })).status, 409, "never somebody else's");

  // Any person may; a name is one a file can carry.
  const year = await alice("/folders", { method: "POST", body: { parent: BRAND.id, name: "2026" } });
  assert.equal(year.status, 201, year.text);
  assert.equal(year.json.folder.by, ALICE.id);
  for (const name of ["a/b", "a:b", ".hidden", "", "x".repeat(201), 7]) {
    const bad = await owner("/folders", { method: "POST", body: { parent: "", name } });
    assert.equal(bad.status, 400, `${name}`);
    assert.equal(bad.json.error, "A name in the Drive is one a file can carry: no slashes or colons, not starting with a dot, and at most 200 characters.");
  }
  assert.equal((await owner("/folders", { method: "POST", body: { parent: "g-000000000000", name: "Lost" } })).status, 404, "in a folder that is not there");
  assert.equal((await owner("/folders", { method: "POST", body: { parent: "nonsense", name: "Lost" } })).status, 404, "an id that never was");
  assert.equal((await owner("/folders", { method: "POST", body: "not json" })).status, 400);

  const tree = (await owner("/folders")).json.folders;
  assert.deepEqual(tree.map((f) => [f.name, f.parent]), [["Brand", ""], ["2026", BRAND.id]], "the whole tree is one answer");
  const inBrand = (await owner(`/list?folder=${BRAND.id}`)).json;
  assert.deepEqual(inBrand.folder, { id: BRAND.id, name: "Brand", trail: [] });
  assert.deepEqual(inBrand.folders.map((f) => f.name), ["2026"]);
  assert.deepEqual((await owner(`/list?folder=${year.json.folder.id}`)).json.folder.trail, [{ id: BRAND.id, name: "Brand" }]);
  assert.equal((await owner("/list?folder=g-000000000000")).status, 404);

  // Rename, and move: the one row.
  const renamed = await owner(`/folders/${year.json.folder.id}`, { method: "PATCH", body: { name: "Archive" } });
  assert.equal(renamed.status, 200, renamed.text);
  assert.equal(renamed.json.folder.name, "Archive");
  const other = (await owner("/folders", { method: "POST", body: { parent: "", name: "Press" } })).json.folder;
  const moved = await owner(`/folders/${year.json.folder.id}`, { method: "PATCH", body: { parent: other.id } });
  assert.equal(moved.json.folder.parent, other.id);
  assert.deepEqual(db.rows("SELECT placed_by, name FROM drive_folders WHERE id = ?", year.json.folder.id), [{ placed_by: SHERIN.memberId, name: "Archive" }]);
  assert.equal((await owner(`/folders/${year.json.folder.id}`, { method: "PATCH", body: { parent: other.id } })).status, 200, "asked again, the row already says so");
  // Onto a name that is taken: nothing is renamed to make room.
  const clash = await owner(`/folders/${other.id}`, { method: "PATCH", body: { name: "BRAND" } });
  assert.deepEqual([clash.status, clash.json], [409, { error: "A folder named Brand is already in Library.", code: "exists" }]);
  // Into itself, or into something inside it.
  for (const parent of [other.id, year.json.folder.id]) {
    const into = await owner(`/folders/${other.id}`, { method: "PATCH", body: { parent } });
    assert.deepEqual([into.status, into.json.error], [400, "A folder cannot be moved into itself."]);
  }
  assert.equal((await owner("/folders/g-000000000000", { method: "PATCH", body: { name: "x" } })).status, 404);
  assert.equal((await owner(`/folders/${other.id}`, { method: "PATCH", body: { parent: "g-000000000000" } })).status, 404);
  assert.equal((await owner(`/folders/${other.id}`, { method: "PUT" })).status, 405);

  // A path has at most 12 names, the file's among them: a folder goes 11 deep.
  let parent = "";
  const chain = [];
  for (let depth = 1; depth <= 11; depth += 1) {
    const next = await owner("/folders", { method: "POST", body: { parent, name: `deep ${depth}` } });
    assert.equal(next.status, 201, `depth ${depth}: ${next.text}`);
    chain.push((parent = next.json.folder.id));
  }
  const tooDeep = await owner("/folders", { method: "POST", body: { parent, name: "deep 12" } });
  assert.deepEqual([tooDeep.status, tooDeep.json.error], [400, "That is too deep: a path in the Drive has at most 12 names, the file's among them."]);
  // …and a move counts what is beneath the folder it moves.
  assert.equal((await owner(`/folders/${other.id}`, { method: "PATCH", body: { parent: chain[9] } })).status, 400, "Press holds Archive: two deep under ten");
  assert.equal((await owner(`/folders/${year.json.folder.id}`, { method: "PATCH", body: { parent: chain[9] } })).status, 200, "Archive alone fits");
  assert.equal((await owner(`/folders/${year.json.folder.id}`, { method: "PATCH", body: { parent: other.id } })).status, 200);
});

await test("drive: an upload is a new file — started, its bytes piped to R2 under drive/<file>/<version>, committed with the uploader's SHA-256; its row says its type by its name, and the listing, the info and the history show it", async () => {
  const svg = bytesOf('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>');
  const started = await owner("/uploads", { method: "POST", body: { folder: BRAND.id, name: "Logo.SVG", size: svg.length } });
  assert.equal(started.status, 201, started.text);
  const upload = started.json.upload;
  assert.match(upload.id, /^v-[a-f0-9]{16}$/);
  assert.match(upload.file, /^d-[a-f0-9]{12}$/);
  assert.deepEqual(upload, { id: upload.id, file: upload.file, size: svg.length, partBytes: DRIVE_PART, parts: 1, received: [], state: "open" });
  assert.equal((await owner(`/list?folder=${BRAND.id}`)).json.files.length, 0, "no file until the commit");

  await sendParts(owner, upload, svg);
  const done = await driveCommit(owner, upload.id, svg);
  assert.equal(done.status, 201, done.text);
  LOGO = done.json.file;
  assert.deepEqual(done.json, {
    file: {
      id: upload.file,
      space: "",
      folder: BRAND.id,
      name: "Logo.SVG",
      size: svg.length,
      type: "svg",
      kind: "vector",
      view: "svg",
      version: 1,
      sha256: hashOf(svg),
      by: SHERIN.memberId,
      at: LOGO.at,
      createdBy: SHERIN.memberId,
      createdAt: LOGO.at,
      description: "",
      thumb: { state: "none" },
      seen: 1,
    },
    version: { id: upload.id, version: 1, size: svg.length, sha256: hashOf(svg), by: SHERIN.memberId, at: LOGO.at, thumb: { state: "none" } },
    created: true,
    usedIn: [],
  });
  // The bytes are where the upload was aimed, and nowhere a section's documents are.
  assert.deepEqual([...fake.store.keys()].filter((k) => k.startsWith("drive")), [`drive/${LOGO.id}/${upload.id}`]);
  assert.ok(sameBytes(fake.store.get(`drive/${LOGO.id}/${upload.id}`).bytes, svg));
  assert.equal(storedOf(LOGO.id, 1), `${LOGO.id}/${upload.id}`);
  assert.deepEqual(db.rows("SELECT * FROM drive_sections"), [{ space_id: "", bytes: svg.length, files: 1 }]);
  assert.equal(db.value("SELECT COUNT(*) FROM drive_parts"), 0, "the parts' etags are done with");
  assert.equal(db.value("SELECT state FROM drive_uploads WHERE id = ?", upload.id), "done");
  assert.equal(db.value("SELECT COUNT(*) FROM files WHERE fid LIKE 'd-%'"), 0, "nothing of the Drive enters a file list");

  const listed = (await owner(`/list?folder=${BRAND.id}`)).json;
  assert.deepEqual(listed.files, [LOGO]);
  assert.equal((await alice(`/list?folder=${BRAND.id}`)).json.files[0].seen, null, "somebody who has not opened it");
  const info = (await owner(`/files/${LOGO.id}`)).json;
  assert.deepEqual(info, { file: LOGO, trail: [{ id: BRAND.id, name: "Brand" }], usedIn: [], links: [] });
  assert.deepEqual((await owner(`/files/${LOGO.id}/versions`)).json, { versions: [done.json.version] });
  assert.equal((await owner("/files/d-000000000000")).status, 404);
  assert.equal((await owner("/files/f-plan0001")).status, 404, "a document's id is not the Drive's");
  assert.equal((await owner("/files/d-000000000000/versions")).status, 404);

  // An empty file, one too large, and a Drive that is full, each in a sentence.
  const empty = await owner("/uploads", { method: "POST", body: { folder: BRAND.id, name: "nothing.png", size: 0 } });
  assert.deepEqual([empty.status, empty.json.error], [400, "nothing.png is empty, so there is nothing to upload."]);
  const large = await owner("/uploads", { method: "POST", body: { folder: BRAND.id, name: "intro.mov", size: 12_400_000_000 } });
  assert.equal(large.status, 413);
  assert.deepEqual(large.json, {
    error: `intro.mov is 12.4 GB. The largest file this workspace's Drive takes is 10 GB; its superadmin, ${SHERIN.name}, can change that.`,
    code: "too_large",
    size: 12_400_000_000,
    maxFileBytes: 10_000_000_000,
  });
  db.run("UPDATE drive_sections SET bytes = 99200000000 WHERE space_id = ''");
  const full = await owner("/uploads", { method: "POST", body: { folder: BRAND.id, name: "intro.mov", size: 900_000_000 } });
  assert.equal(full.status, 413);
  assert.deepEqual(full.json, {
    error: `This workspace's Drive is full: it holds 99.2 GB of 100 GB. Its superadmin, ${SHERIN.name}, can raise the limit, and files in Recently deleted still count.`,
    code: "full",
    used: 99_200_000_000,
    capBytes: 100_000_000_000,
  });
  // …and again at the commit, in its batch: the upload stays for when there is room.
  const small = bytesOf("fits when it starts");
  const fits = (await owner("/uploads", { method: "POST", body: { folder: BRAND.id, name: "late.txt", size: small.length } })).json.upload;
  await sendParts(owner, fits, small);
  db.run("UPDATE drive_sections SET bytes = 100000000000 WHERE space_id = ''");
  const late = await driveCommit(owner, fits.id, small);
  assert.deepEqual([late.status, late.json.code], [413, "full"]);
  db.run("UPDATE drive_sections SET bytes = ? WHERE space_id = ''", svg.length);
  assert.equal((await driveCommit(owner, fits.id, small)).status, 201, "with room again the same commit lands, no byte sent twice");
  assert.equal(fake.multipartCalls.filter(([what, key]) => what === "part" && key.endsWith(fits.id)).length, 1);

  for (const body of [{ size: 5 }, { folder: BRAND.id, name: "a/b.png", size: 5 }, { folder: BRAND.id, name: "x.png" }, { folder: BRAND.id, name: "x.png", size: 1.5 }, { folder: BRAND.id, name: "x.png", size: 5, sha256: "nope" }, { folder: BRAND.id, name: "x.png", size: 5, ifRev: 0 }]) {
    assert.equal((await owner("/uploads", { method: "POST", body })).status, 400, JSON.stringify(body));
  }
  assert.equal((await owner("/uploads", { method: "POST", body: { folder: "g-000000000000", name: "x.png", size: 5 } })).status, 404);
  assert.equal((await owner("/uploads", { method: "POST", body: { file: "d-000000000000", size: 5 } })).status, 404);
});

await test("drive: files and folders of one folder share its names — an upload under a folder's name and a folder under a file's are 409, and “Keep both” takes the first number that is free", async () => {
  const bytes = bytesOf("a file called as a folder is");
  const onFolder = await owner("/uploads", { method: "POST", body: { folder: "", name: "BRAND", size: bytes.length } });
  assert.deepEqual([onFolder.status, onFolder.json], [409, { error: "A folder named Brand is already here.", code: "exists" }]);
  const onFile = await owner("/folders", { method: "POST", body: { parent: BRAND.id, name: "logo.svg" } });
  assert.deepEqual([onFile.status, onFile.json], [409, { error: "A file named Logo.SVG is already in Brand.", code: "exists" }]);
  const renamed = await owner(`/folders/${BRAND.id}`, { method: "PATCH", body: { name: "Brand" } });
  assert.equal(renamed.status, 200);

  // Keep both: beside the one named, under `<stem> 2<.ext>`, then 3…
  const kept = await drivePut(owner, { folder: "", name: "Brand", keepBoth: true }, bytes, { keepBoth: true });
  assert.equal(kept.status, 201, kept.text);
  assert.deepEqual([kept.json.file.name, kept.json.keptBoth, kept.json.created], ["Brand 2", true, true]);
  const second = await drivePut(owner, { folder: BRAND.id, name: "logo.svg", keepBoth: true }, bytes, { keepBoth: true });
  assert.equal(second.json.file.name, "Logo 2.SVG");
  const third = await drivePut(owner, { file: LOGO.id, keepBoth: true }, bytes, { keepBoth: true });
  assert.deepEqual([third.json.file.name, third.json.file.folder, third.json.keptBoth], ["Logo 3.SVG", BRAND.id, true]);
  assert.notEqual(third.json.file.id, LOGO.id);
  // Its bytes stay under the file it was aimed at: a version row says where they are.
  assert.equal(storedOf(third.json.file.id, 1), `${LOGO.id}/${third.upload}`);
  assert.equal((await owner(`/files/${LOGO.id}`)).json.file.version, 1, "the file it sits beside is as it was");
});

await test("drive: replacing a file, for a person — asked only when the upload would bury a version they have not seen; each row of the rules at the start and again at the commit, with its code, its sentence and the version that is current", async () => {
  const v1 = bytesOf("deck, as Sherin first exported it");
  const v2 = bytesOf("deck, with Alice's slides");
  const v3 = bytesOf("deck, as Sherin exported it again");
  const names = (await call("/api/auth/members", { token: OWNER })).json.members;
  const aliceName = names.find((m) => m.id === ALICE.id).name;

  // Row 1: no live file has the name.
  const made = await drivePut(owner, { folder: BRAND.id, name: "deck.pdf" }, v1);
  assert.equal(made.status, 201, made.text);
  const deck = made.json.file;
  const current = (file) => ({ version: file.version, by: file.by, byName: file.by === ALICE.id ? aliceName : SHERIN.name, at: file.at, size: file.size });

  // Row 2: a live file has it. A person is asked, with the file; Replace is the same upload aimed at it.
  const exists = await alice("/uploads", { method: "POST", body: { folder: BRAND.id, name: "DECK.pdf", size: v2.length } });
  assert.equal(exists.status, 409);
  assert.deepEqual(exists.json, { error: "A file named deck.pdf is already here.", code: "exists", file: { ...deck, seen: null }, current: current(deck) });

  // Row 9: no ifRev, and she neither uploaded the current version nor opened it.
  const unseen = await alice("/uploads", { method: "POST", body: { file: deck.id, size: v2.length } });
  assert.equal(unseen.status, 409);
  assert.deepEqual(unseen.json, { error: `${SHERIN.name} uploaded a newer deck.pdf.`, code: "unseen", file: { ...deck, seen: null }, current: current(deck) });
  // Row 5: `force` is an agent's word, and nothing from a person.
  assert.equal((await alice("/uploads", { method: "POST", body: { file: deck.id, size: v2.length, force: true } })).json.code, "unseen");
  // Row 7: ifRev names another version than the current one.
  const stale = await alice("/uploads", { method: "POST", body: { file: deck.id, size: v2.length, ifRev: 7 } });
  assert.deepEqual([stale.status, stale.json.code, stale.json.current.version], [409, "unseen", 1]);
  // Row 4: the bytes are the current version's. Nothing is uploaded.
  const sameBytesStart = await alice("/uploads", { method: "POST", body: { file: deck.id, size: v1.length, sha256: hashOf(v1) } });
  assert.deepEqual([sameBytesStart.status, sameBytesStart.json], [200, { unchanged: true, file: { ...deck, seen: null } }]);
  assert.equal(db.value("SELECT COUNT(*) FROM drive_uploads WHERE by_id = ?", ALICE.id), 0, "none of these made an upload");

  // Sherin starts an upload while the current version is her own (row 8), and sends its bytes.
  const third = (await owner("/uploads", { method: "POST", body: { file: deck.id, size: v3.length } })).json.upload;
  await sendParts(owner, third, v3);

  // Row 6: ifRev is the current version's number ("Make yours the newest").
  const second = await drivePut(alice, { file: deck.id, ifRev: 1 }, v2, { ifRev: 1 });
  assert.equal(second.status, 200, second.text);
  assert.deepEqual([second.json.file.version, second.json.file.by, second.json.file.seen, second.json.created], [2, ALICE.id, 2, false]);
  assert.deepEqual([second.json.file.createdBy, second.json.file.createdAt], [SHERIN.memberId, deck.createdAt], "version 1's maker stays the file's");
  assert.equal(second.json.version.version, 2);

  // Row 9 at the commit: Alice's version landed since Sherin's upload started, and the commit asks —
  // with nothing dropped. The same commit with the answer settles it, no byte sent twice.
  const asked = await driveCommit(owner, third.id, v3);
  assert.equal(asked.status, 409, "Sherin has not opened version 2");
  assert.deepEqual([asked.json.code, asked.json.error, asked.json.current], ["unseen", `${aliceName} uploaded a newer deck.pdf.`, current(second.json.file)]);
  assert.deepEqual((await owner(`/uploads/${third.id}`)).json.upload.received, [1], "the upload stays, its part with it");
  // Row 8: once she has opened it, the same commit passes with no answer in it.
  assert.equal((await owner("/seen", { method: "POST", body: { file: deck.id, version: 2 } })).status, 204);
  const settled = await driveCommit(owner, third.id, v3);
  assert.equal(settled.status, 200, settled.text);
  assert.equal(settled.json.file.version, 3);
  assert.equal(fake.multipartCalls.filter(([what, key]) => what === "part" && key.endsWith(third.id)).length, 1, "its bytes went up once");
  // Row 8 again: the caller uploaded the current version.
  const fourth = await drivePut(owner, { file: deck.id }, v1);
  assert.deepEqual([fourth.status, fourth.json.file.version], [200, 4]);
  // Row 4 at the commit, when the start did not say the hash: nothing is written, and the bytes go.
  const before = driveState();
  const nothing = await drivePut(alice, { file: deck.id, ifRev: 4 }, v1, { ifRev: 4 });
  assert.deepEqual([nothing.status, nothing.json], [200, { file: { ...fourth.json.file, seen: 2 }, created: false, unchanged: true, usedIn: [] }]);
  assert.equal(fake.uploads.size, 0, "R2's upload was aborted");
  assert.equal(db.value("SELECT state FROM drive_uploads WHERE id = ?", nothing.upload), "done");
  db.run("DELETE FROM drive_uploads WHERE id = ?", nothing.upload);
  assert.equal(driveState(), before, "no version, no byte, no row but the upload's own");
  assert.deepEqual((await owner(`/files/${deck.id}/versions`)).json.versions.map((v) => [v.version, v.by]), [[4, SHERIN.memberId], [3, SHERIN.memberId], [2, ALICE.id], [1, SHERIN.memberId]], "every version is kept");

  // Row 2 at the commit: two people upload the same new name; the second is asked, and Replace
  // (the commit aimed at the file) then meets the rows above.
  const [hers, his] = [bytesOf("hero, Alice's"), bytesOf("hero, Sherin's")];
  const a = (await alice("/uploads", { method: "POST", body: { folder: BRAND.id, name: "hero.png", size: hers.length } })).json.upload;
  const b = (await owner("/uploads", { method: "POST", body: { folder: BRAND.id, name: "hero.png", size: his.length } })).json.upload;
  await sendParts(alice, a, hers);
  await sendParts(owner, b, his);
  const first = await driveCommit(alice, a.id, hers);
  assert.equal(first.status, 201);
  const lost = await driveCommit(owner, b.id, his);
  assert.deepEqual([lost.status, lost.json.code, lost.json.file.id], [409, "exists", a.file]);
  const replace = await driveCommit(owner, b.id, his, { file: a.file });
  assert.deepEqual([replace.status, replace.json.code], [409, "unseen"], "Alice's version, which Sherin has not opened");
  const mine = await driveCommit(owner, b.id, his, { file: a.file, ifRev: 1 });
  assert.deepEqual([mine.status, mine.json.file.id, mine.json.file.version], [200, a.file, 2]);
  assert.equal(storedOf(a.file, 2), `${b.file}/${b.id}`, "the bytes stay at the key the upload was started at");
  assert.ok(sameBytes((await owner(`/files/${a.file}/bytes`)).bytes, his));
  // …or Keep both, at the commit.
  const c = (await owner("/uploads", { method: "POST", body: { folder: BRAND.id, name: "hero.png", size: his.length, keepBoth: true } })).json.upload;
  await sendParts(owner, c, his);
  const both = await driveCommit(owner, c.id, his, { keepBoth: true });
  assert.deepEqual([both.status, both.json.file.name, both.json.keptBoth], [201, "hero 2.png", true]);

  // Row 3: the file is in Recently deleted. Asked; with `restore` it is back, and this is its newest version.
  const at = (await alice(`/files/${deck.id}`, { method: "DELETE" })).json.file.deletedAt;
  const deleted = await owner("/uploads", { method: "POST", body: { file: deck.id, size: v2.length } });
  assert.equal(deleted.status, 409);
  assert.deepEqual([deleted.json.code, deleted.json.error, deleted.json.file.deletedAt, deleted.json.file.deletedBy], ["deleted", `${aliceName} deleted deck.pdf.`, at, ALICE.id]);
  // A deleted file holds no name: the same name is a new file.
  const fresh = await drivePut(owner, { folder: BRAND.id, name: "deck.pdf" }, v2);
  assert.deepEqual([fresh.status, fresh.json.file.version], [201, 1]);
  assert.notEqual(fresh.json.file.id, deck.id);
  // …so the restored one comes back under a "Keep both" name.
  const restored = await drivePut(owner, { file: deck.id, restore: true }, v2, { restore: true });
  assert.equal(restored.status, 200, restored.text);
  assert.deepEqual([restored.json.restored, restored.json.file.name, restored.json.file.version, restored.json.file.deletedAt], [true, "deck 2.pdf", 5, undefined]);
  assert.deepEqual(db.rows("SELECT deleted_at, deleted_by, deleted_with FROM drive_files WHERE id = ?", deck.id), [{ deleted_at: null, deleted_by: null, deleted_with: null }]);
  // One whose folders went with it never waits for them: each deleted folder above it is the live
  // folder of that name in that place, or one made again, and the deleted ones stay where they are.
  const gone = (await owner("/folders", { method: "POST", body: { parent: "", name: "Gone" } })).json.folder;
  const inner = (await owner("/folders", { method: "POST", body: { parent: gone.id, name: "Inner" } })).json.folder;
  const inGone = (await drivePut(owner, { folder: inner.id, name: "old.txt" }, v1)).json.file;
  const stays = (await drivePut(owner, { folder: gone.id, name: "stays.txt" }, v1)).json.file;
  assert.deepEqual((await alice(`/folders/${gone.id}`, { method: "DELETE" })).json, { deleted: { folders: 2, files: 2 } });
  assert.equal((await owner("/uploads", { method: "POST", body: { folder: gone.id, name: "new.txt", size: 3 } })).status, 404, "nothing new goes into a deleted folder");
  const asks = await owner("/uploads", { method: "POST", body: { file: inGone.id, size: v2.length } });
  assert.deepEqual([asks.status, asks.json.code], [409, "deleted"]);
  // A folder named Gone is there again by the time the upload lands: it is the one taken.
  const again = (await owner("/folders", { method: "POST", body: { parent: "", name: "gone" } })).json.folder;
  const back = await drivePut(owner, { file: inGone.id, restore: true }, v2, { restore: true });
  assert.equal(back.status, 200, back.text);
  assert.deepEqual([back.json.restored, back.json.file.id, back.json.file.name, back.json.file.version], [true, inGone.id, "old.txt", 2]);
  const where = (await owner(`/files/${inGone.id}`)).json.trail;
  assert.deepEqual(where.map((c) => c.name), ["gone", "Inner"]);
  assert.equal(where[0].id, again.id, "the live folder of that name is taken");
  assert.notEqual(where[1].id, inner.id, "the deleted Inner stays deleted: a new one is made");
  assert.deepEqual(db.rows("SELECT by_id, deleted_at FROM drive_folders WHERE id = ?", where[1].id), [{ by_id: SHERIN.memberId, deleted_at: null }]);
  assert.deepEqual(db.rows("SELECT deleted_with FROM drive_files WHERE id = ?", inGone.id), [{ deleted_with: null }]);
  assert.deepEqual(db.rows("SELECT id, deleted_with FROM drive_folders WHERE id IN (?, ?) ORDER BY deleted_with", gone.id, inner.id), [{ id: gone.id, deleted_with: "" }, { id: inner.id, deleted_with: gone.id }]);
  assert.deepEqual(db.rows("SELECT deleted_with FROM drive_files WHERE id = ?", stays.id), [{ deleted_with: gone.id }], "the rest stays in Recently deleted");
  for (const id of [again.id, gone.id]) await owner(`/folders/${id}`, { method: "DELETE" });
});

let DRIVE_BOT; // Sherin's agent: read and edit
let READER_BOT; // one that may only read

await test("drive: replacing a file, for an agent — no *seen*: it replaces with ifRev or force, and is told why not in a sentence with the path, the version, who and when in UTC", async () => {
  DRIVE_BOT = await addAgent("Drive bot", ["read", "edit"]);
  READER_BOT = await addAgent("Reader bot", ["read"]);
  const bot = agentDriveAs(DRIVE_BOT);
  const path = "Library/Brand/guide.pdf";
  const [v1, v2, v3] = [bytesOf("guide one"), bytesOf("guide two"), bytesOf("guide three")];

  // Row 1: a new file — and with ifRev, a file that should have been there (A1).
  const a1 = await bot("/uploads", { method: "POST", body: { path, size: v1.length, ifRev: 3 } });
  assert.deepEqual([a1.status, a1.json], [404, { error: `${path} is not there: it was moved, renamed or deleted since you got it. Find it with doklin drive ls, or put without --if-rev to make a new file.` }]);
  const dry = await bot("/uploads", { method: "POST", body: { path, size: v1.length, dryRun: true } });
  assert.deepEqual([dry.status, dry.json], [200, { dryRun: true, created: true, path, version: 1 }]);
  assert.equal(db.value("SELECT COUNT(*) FROM drive_uploads WHERE by_id = ?", DRIVE_BOT.id), 0, "a dry run starts nothing");
  const made = await drivePut(bot, { path }, v1);
  assert.equal(made.status, 201, made.text);
  const guide = made.json.file;
  assert.deepEqual([guide.path, guide.by, guide.byName, guide.createdByName, guide.version, "seen" in guide], [path, DRIVE_BOT.id, "Drive bot", "Drive bot", 1, false]);
  assert.equal((await owner(`/files/${guide.id}`)).json.file.seen, null, "an agent's upload never moves its person's seen");

  // Row 9: it exists, and the agent said neither which version it replaces nor to force (A2).
  const a2 = await bot("/uploads", { method: "POST", body: { path: "library/brand/GUIDE.pdf", size: v2.length } });
  assert.equal(a2.status, 409);
  assert.equal(a2.json.error, `${path} already exists (version 1, Drive bot, today ${utcClock(guide.at)}). Put it again with --if-rev 1 to replace that version, or --force.`);
  assert.deepEqual([a2.json.code, a2.json.current, a2.json.file.id], ["needs_rev", { version: 1, by: DRIVE_BOT.id, byName: "Drive bot", at: guide.at, size: v1.length }, guide.id]);
  // Row 6: ifRev is the current version's.
  const second = await drivePut(owner, { file: guide.id, ifRev: 1 }, v2, { ifRev: 1 });
  assert.equal(second.json.file.version, 2);
  // Row 7: ifRev names a version that is no longer the current one (A3).
  const a3 = await bot("/uploads", { method: "POST", body: { path, size: v3.length, ifRev: 1 } });
  assert.equal(a3.status, 409);
  assert.equal(a3.json.error, `${path} moved on: ${SHERIN.name} uploaded version 2 at ${utcClock(second.json.file.at)}. Get theirs beside yours (doklin drive get ${path} -o <another name>), make your change on it, then put it with --if-rev 2.`);
  assert.deepEqual([a3.json.code, a3.json.current.version, a3.json.current.byName], ["moved_on", 2, SHERIN.name]);
  // A time on another day says its date.
  const then = Date.UTC(2026, 0, 5, 10, 2);
  db.run("UPDATE drive_files SET at = ? WHERE id = ?", then, guide.id);
  assert.match((await bot("/uploads", { method: "POST", body: { path, size: v3.length, ifRev: 1 } })).json.error, / uploaded version 2 on 2026-01-05 at 10:02\. /);
  assert.match((await bot("/uploads", { method: "POST", body: { path, size: v3.length } })).json.error, / already exists \(version 2, [^,]+, 2026-01-05 10:02\)\. /);
  // Row 4: what it sends is what is there.
  const same4 = await bot("/uploads", { method: "POST", body: { path, size: v2.length, sha256: hashOf(v2) } });
  assert.equal(same4.status, 200);
  assert.deepEqual([same4.json.unchanged, same4.json.message, same4.json.file.path], [true, `${path} is already this version (version 2). Nothing was uploaded.`, path]);
  // The commit runs the rules again: started over version 2 with ifRev, and version 3 lands first.
  const racing = (await bot("/uploads", { method: "POST", body: { path, size: v3.length, ifRev: 2 } })).json.upload;
  await sendParts(bot, racing, v3);
  assert.equal((await drivePut(owner, { file: guide.id }, v1)).json.file.version, 3);
  const lost = await driveCommit(bot, racing.id, v3, { ifRev: 2 });
  assert.deepEqual([lost.status, lost.json.code], [409, "moved_on"]);
  assert.deepEqual([(await driveCommit(bot, racing.id, v3)).json.code, (await bot(`/uploads/${racing.id}`)).json.upload.received], ["needs_rev", [1]], "nothing dropped");
  // Row 6, then row 5: the same commit with the answer in it; and force.
  const won = await driveCommit(bot, racing.id, v3, { ifRev: 3 });
  assert.deepEqual([won.status, won.json.file.version, won.json.file.path, won.json.created], [200, 4, path, false]);
  const forced = await drivePut(bot, { path, force: true }, v1, { force: true });
  assert.deepEqual([forced.status, forced.json.file.version], [200, 5]);
  const unchanged = await drivePut(bot, { path, force: true }, v1, { force: true });
  assert.deepEqual([unchanged.status, unchanged.json.unchanged, unchanged.json.message], [200, true, `${path} is already this version (version 5). Nothing was uploaded.`]);
  // A person never forces, and an agent is never asked a person's questions.
  assert.equal((await bot("/uploads", { method: "POST", body: { path, size: v2.length, keepBoth: true } })).json.code, "needs_rev");
  // Where the folder is not there, it says so: nothing is made on the way.
  const nowhere = await bot("/uploads", { method: "POST", body: { path: "Library/Brand/Nope/x.pdf", size: 3 } });
  assert.deepEqual([nowhere.status, nowhere.json.error], [404, "There is no folder Library/Brand/Nope. Make it with doklin drive mkdir."]);
  assert.equal((await bot("/uploads", { method: "POST", body: { path: "Library", size: 3 } })).status, 400);
});

await test("drive: an upload resumes — parts of exactly a part's length in any order, GET says which landed, a commit names the ones missing; only its maker reaches it, and dropping it aborts R2's upload", async () => {
  // Two parts: a whole one and seven bytes. R2 takes no smaller part but the last.
  const bytes = new Uint8Array(DRIVE_PART + 7);
  for (let i = 0; i < bytes.length; i += 4099) bytes[i] = i % 251;
  bytes.set(bytesOf("the end"), DRIVE_PART);
  const upload = (await owner("/uploads", { method: "POST", body: { folder: BRAND.id, name: "intro.mov", size: bytes.length } })).json.upload;
  assert.deepEqual([upload.parts, upload.partBytes, upload.received], [2, DRIVE_PART, []]);
  const part = (n, body, length = body.length) =>
    owner(`/uploads/${upload.id}/parts/${n}`, { method: "PUT", body, headers: { "content-length": String(length) } });

  // Anything but the part's own length is refused before a byte reaches R2.
  const short = await part(1, bytes.subarray(0, 1000));
  assert.deepEqual([short.status, short.json.error], [400, `Part 1 of this upload is exactly ${DRIVE_PART} bytes long, sent with its Content-Length.`]);
  assert.equal((await part(2, bytes.subarray(0, 8))).status, 400, "the last one is what is left");
  for (const n of [0, 3, "x", 1.5]) assert.equal((await part(n, bytes.subarray(DRIVE_PART))).status, 400, `part ${n}`);
  assert.equal((await owner(`/uploads/${upload.id}/parts/2`, { method: "PUT" })).status, 400, "no body");
  assert.equal(fake.multipartCalls.filter(([what, key]) => what === "part" && key.endsWith(upload.id)).length, 0);

  // The second part first; then the connection is lost.
  const sent = await part(2, bytes.subarray(DRIVE_PART));
  assert.deepEqual([sent.status, sent.json], [200, { n: 2, received: [2] }]);
  const resumed = await owner(`/uploads/${upload.id}`);
  assert.deepEqual(resumed.json, { upload: { ...upload, received: [2] } });
  const early = await driveCommit(owner, upload.id, bytes);
  assert.deepEqual([early.status, early.json], [409, { error: "This upload is missing 1 of its 2 parts. Send them, then commit again.", code: "parts", missing: [1] }]);
  // Only its maker: anybody else, and an id that never was, are told it is gone.
  for (const res of [await alice(`/uploads/${upload.id}`), await alice(`/uploads/${upload.id}/parts/1`, { method: "PUT", body: bytes.subarray(0, DRIVE_PART) }), await driveCommit(alice, upload.id, bytes), await owner("/uploads/v-0000000000000000"), await owner("/uploads/nonsense")]) {
    assert.deepEqual([res.status, res.json], [404, { error: "That upload is gone. Start it again.", code: "upload_gone" }]);
  }
  assert.equal((await alice(`/uploads/${upload.id}`, { method: "DELETE" })).status, 204, "dropping is the same answer whether or not it was there");
  assert.equal((await owner(`/uploads/${upload.id}`)).status, 200, "…and somebody else's is untouched");

  // The rest, and the same part again, which replaces it.
  assert.deepEqual((await part(1, bytes.subarray(0, DRIVE_PART))).json, { n: 1, received: [1, 2] });
  assert.deepEqual((await part(2, bytes.subarray(DRIVE_PART))).json, { n: 2, received: [1, 2] }, "sent again: the same answer");
  const done = await driveCommit(owner, upload.id, bytes);
  assert.equal(done.status, 201, done.text);
  assert.deepEqual([done.json.file.size, done.json.file.kind, done.json.file.view], [bytes.length, "video", "video"]);
  assert.equal(fake.store.get(`drive/${done.json.file.id}/${upload.id}`).bytes.length, bytes.length);
  // A range across where the parts met.
  const seam = await owner(`/files/${done.json.file.id}/bytes`, { headers: { range: `bytes=${DRIVE_PART - 3}-${DRIVE_PART + 6}` } });
  assert.equal(seam.status, 206);
  assert.equal(seam.headers.get("content-range"), `bytes ${DRIVE_PART - 3}-${DRIVE_PART + 6}/${bytes.length}`);
  assert.ok(sameBytes(seam.bytes, bytes.subarray(DRIVE_PART - 3)));
  // Once it is a version, dropping the upload drops nothing.
  assert.equal((await owner(`/uploads/${upload.id}`, { method: "DELETE" })).status, 204);
  assert.ok(fake.store.has(`drive/${done.json.file.id}/${upload.id}`));
  assert.equal((await owner(`/uploads/${upload.id}/parts/1`, { method: "PUT", body: bytes.subarray(0, 5), headers: { "content-length": "5" } })).status, 200, "a part sent again after the commit changes nothing");

  // Cancel: R2's upload aborted, the rows gone; and again, 204.
  const small = bytesOf("never mind");
  const dropped = (await owner("/uploads", { method: "POST", body: { folder: BRAND.id, name: "never.txt", size: small.length } })).json.upload;
  await sendParts(owner, dropped, small);
  assert.equal(fake.uploads.size, 1);
  assert.equal((await owner(`/uploads/${dropped.id}`, { method: "DELETE" })).status, 204);
  assert.equal(fake.uploads.size, 0, "aborted");
  assert.equal(db.value("SELECT COUNT(*) FROM drive_uploads WHERE id = ?", dropped.id) + db.value("SELECT COUNT(*) FROM drive_parts WHERE upload = ?", dropped.id), 0);
  assert.equal((await owner(`/uploads/${dropped.id}`)).status, 404);
  assert.equal((await driveCommit(owner, dropped.id, small)).json.code, "upload_gone");
  assert.equal((await owner(`/uploads/${dropped.id}`, { method: "DELETE", headers: sentAgainHeader })).status, 204);
  assert.equal((await owner(`/list?folder=${BRAND.id}`)).json.files.some((f) => f.name === "never.txt"), false);
});

await test("drive: a commit sent again makes one version, marked or not — a done upload answers what it answered; one cut off after R2 made the object (`stored`) skips R2 and writes its batch", async () => {
  const bytes = bytesOf("sent once, asked twice");
  const upload = (await owner("/uploads", { method: "POST", body: { folder: BRAND.id, name: "again.txt", size: bytes.length } })).json.upload;
  await sendParts(owner, upload, bytes);
  const first = await driveCommit(owner, upload.id, bytes);
  assert.equal(first.status, 201);
  const state = driveState();
  for (const headers of [{}, sentAgainHeader]) {
    const again = await driveCommit(owner, upload.id, bytes, {}, headers);
    assert.deepEqual([again.status, again.json], [201, first.json], "the answer it stored");
  }
  assert.equal(driveState(), state, "nothing written twice");
  assert.equal((await owner(`/files/${first.json.file.id}/versions`)).json.versions.length, 1);
  assert.equal((await owner("/uploads/" + upload.id + "/commit", { method: "POST", body: {} })).status, 400, "a commit says the SHA-256");

  // Cut off between R2's complete and the batch: the object is there, the upload `stored`, no version yet.
  const cut = bytesOf("cut off after the bucket had it");
  const second = (await owner("/uploads", { method: "POST", body: { folder: BRAND.id, name: "cut.txt", size: cut.length } })).json.upload;
  await sendParts(owner, second, cut);
  const completes = () => fake.multipartCalls.filter(([what, key]) => what === "complete" && key.endsWith(second.id)).length;
  await assert.rejects(call(`/api/drive/uploads/${second.id}/commit`, { method: "POST", token: OWNER, body: { sha256: hashOf(cut) }, bindings: { ...env, DB: failingPast(/INSERT INTO drive_versions/) } }));
  assert.deepEqual([db.value("SELECT state FROM drive_uploads WHERE id = ?", second.id), completes()], ["stored", 1]);
  assert.equal(db.value("SELECT COUNT(*) FROM drive_files WHERE name = 'cut.txt'"), 0);
  assert.equal((await owner(`/uploads/${second.id}`)).json.upload.state, "stored");
  const landed = await driveCommit(owner, second.id, cut, {}, sentAgainHeader);
  assert.equal(landed.status, 201, landed.text);
  assert.equal(completes(), 1, "R2 was not asked again");
  assert.deepEqual((await driveCommit(owner, second.id, cut)).json, landed.json);
  assert.ok(sameBytes((await owner(`/files/${landed.json.file.id}/bytes`)).bytes, cut));

  // Cut off between R2's complete and the row saying so: the upload is gone from R2, its object there.
  const third = (await owner("/uploads", { method: "POST", body: { folder: BRAND.id, name: "cut 2.txt", size: cut.length } })).json.upload;
  await sendParts(owner, third, cut);
  await assert.rejects(call(`/api/drive/uploads/${third.id}/commit`, { method: "POST", token: OWNER, body: { sha256: hashOf(cut) }, bindings: { ...env, DB: failingPast(/SET state = 'stored'/) } }));
  assert.equal(db.value("SELECT state FROM drive_uploads WHERE id = ?", third.id), "open");
  const found = await driveCommit(owner, third.id, cut, {}, sentAgainHeader);
  assert.deepEqual([found.status, found.json.file.name, found.json.file.version], [201, "cut 2.txt", 1]);

  // A stored upload that is dropped takes its object with it.
  const fourth = (await owner("/uploads", { method: "POST", body: { folder: BRAND.id, name: "cut 3.txt", size: cut.length } })).json.upload;
  await sendParts(owner, fourth, cut);
  await assert.rejects(call(`/api/drive/uploads/${fourth.id}/commit`, { method: "POST", token: OWNER, body: { sha256: hashOf(cut) }, bindings: { ...env, DB: failingPast(/INSERT INTO drive_versions/) } }));
  assert.ok(fake.store.has(`drive/${fourth.file}/${fourth.id}`));
  assert.equal((await owner(`/uploads/${fourth.id}`, { method: "DELETE" })).status, 204);
  assert.equal(fake.store.has(`drive/${fourth.file}/${fourth.id}`), false);
  assert.equal(db.value("SELECT COUNT(*) FROM drive_leftovers"), 0, "nothing left to try again");
});

await test("drive: bytes are served with ranges, by the worker's own type for the extension, and so that nothing in them runs here — 206 for one range, 416 for anything else it cannot serve", async () => {
  const one = bytesOf("0123456789abcdefghij");
  const two = bytesOf("the second version of it");
  const put = async (name, bytes) => (await drivePut(owner, { folder: "", name }, bytes)).json.file;
  const svg = await put("mark.svg", one);
  assert.equal((await drivePut(owner, { file: svg.id }, two)).json.file.version, 2);
  const bytesAt = (file, opts = {}, v = "") => owner(`/files/${file.id}/bytes${v}`, opts);

  const whole = await bytesAt(svg);
  assert.equal(whole.status, 200);
  assert.ok(sameBytes(whole.bytes, two), "the current version");
  const version2 = db.value("SELECT version_id FROM drive_files WHERE id = ?", svg.id);
  const expected = {
    "content-type": "image/svg+xml",
    "content-length": String(two.length),
    "content-disposition": `inline; filename="mark.svg"; filename*=UTF-8''mark.svg`,
    "content-security-policy": "sandbox; default-src 'none'",
    "accept-ranges": "bytes",
    etag: `"${version2}"`,
    "cache-control": "private, no-cache",
    vary: "Cookie, Authorization",
    "x-doklin-version": "2",
    "x-doklin-sha256": hashOf(two),
    "x-content-type-options": "nosniff",
  };
  for (const [name, value] of Object.entries(expected)) assert.equal(whole.headers.get(name), value, name);
  // A named version never changes, so its answer may be kept.
  const old = await bytesAt(svg, {}, "?v=1");
  assert.ok(sameBytes(old.bytes, one));
  assert.deepEqual([old.headers.get("cache-control"), old.headers.get("x-doklin-version"), old.headers.get("x-doklin-sha256")], ["private, max-age=31536000, immutable", "1", hashOf(one)]);
  for (const v of ["?v=3", "?v=0", "?v=x"]) assert.equal((await bytesAt(svg, {}, v)).status, 404, v);

  // One range: from-to, from-, the last n, and an end past the end.
  for (const [range, from, to] of [["bytes=0-3", 0, 3], ["bytes=5-", 5, 19], ["bytes=-4", 16, 19], ["bytes=18-999", 18, 19], ["bytes=-999", 0, 19], ["bytes=7-7", 7, 7]]) {
    const res = await bytesAt(svg, { headers: { range } }, "?v=1");
    assert.equal(res.status, 206, range);
    assert.ok(sameBytes(res.bytes, one.subarray(from, to + 1)), range);
    assert.deepEqual([res.headers.get("content-range"), res.headers.get("content-length")], [`bytes ${from}-${to}/20`, String(to - from + 1)], range);
    assert.equal(res.headers.get("content-security-policy"), "sandbox; default-src 'none'");
  }
  for (const range of ["bytes=20-", "bytes=30-40", "bytes=5-2", "bytes=0-3,6-8", "bytes=-0", "bytes=-", "items=0-3", "nonsense"]) {
    const res = await bytesAt(svg, { headers: { range } }, "?v=1");
    assert.deepEqual([res.status, res.headers.get("content-range"), res.json.error], [416, "bytes */20", "That range is not in the file."], range);
  }

  // The type is the table's by the name's extension: what it views is shown inline, the rest downloaded.
  for (const [name, type, how, policy] of [
    ["photo.JPG", "image/jpeg", "inline", "sandbox; default-src 'none'"],
    ["paper.pdf", "application/pdf", "inline", "default-src 'none'"],
    ["clip.mp4", "video/mp4", "inline", "sandbox; default-src 'none'"],
    ["scan.heic", "image/heic", "inline", "sandbox; default-src 'none'"],
    ["page.html", "text/plain; charset=utf-8", "attachment", "sandbox; default-src 'none'"],
    ["notes.md", "text/markdown; charset=utf-8", "attachment", "sandbox; default-src 'none'"],
    ["song.mp3", "audio/mpeg", "attachment", "sandbox; default-src 'none'"],
    ["mock.fig", "application/octet-stream", "attachment", "sandbox; default-src 'none'"],
    ["data.xyz", "application/octet-stream", "attachment", "sandbox; default-src 'none'"],
    ["README", "application/octet-stream", "attachment", "sandbox; default-src 'none'"],
  ]) {
    const res = await bytesAt(await put(name, bytesOf(`<script>alert("${name}")</script>`)));
    assert.deepEqual([res.status, res.headers.get("content-type"), res.headers.get("content-security-policy")], [200, type, policy], name);
    assert.ok(res.headers.get("content-disposition").startsWith(`${how}; filename="${name}"`), name);
  }
  // Each row says the icon and the viewer, so no client holds the table.
  const shown = Object.fromEntries((await owner("/list?folder=")).json.files.map((f) => [f.name, [f.type, f.kind, f.view]]));
  assert.deepEqual(
    [shown["photo.JPG"], shown["paper.pdf"], shown["clip.mp4"], shown["scan.heic"], shown["page.html"], shown["song.mp3"], shown["mock.fig"], shown["data.xyz"], shown.README],
    [["jpg", "image", "image"], ["pdf", "pdf", "pdf"], ["mp4", "video", "video"], ["heic", "image", "preview"], ["html", "text", "none"], ["mp3", "audio", "none"], ["fig", "design", "none"], ["xyz", "file", "none"], ["", "file", "none"]],
  );
  // A name that is not ASCII is said both ways.
  const named = await bytesAt(await put("Entwürfe “final”.png", one));
  assert.equal(named.headers.get("content-disposition"), `inline; filename="Entw_rfe _final_.png"; filename*=UTF-8''Entw%C3%BCrfe%20%E2%80%9Cfinal%E2%80%9D.png`);
  assert.equal((await owner(`/files/${svg.id}/bytes`, { method: "POST" })).status, 405);
  assert.equal((await owner("/files/d-000000000000/bytes")).status, 404);
});

await test("drive: a file is renamed and moved inside Library by its one row — its id, its versions and its bytes' key as they were, its type following its name; a name that is taken is 409 and nothing is renamed to make room", async () => {
  const bytes = bytesOf("a picture, renamed");
  const file = (await drivePut(owner, { folder: "", name: "draft.png" }, bytes)).json.file;
  const key = storedOf(file.id, 1);
  const press = db.value("SELECT id FROM drive_folders WHERE name = 'Press'");

  const renamed = await alice(`/files/${file.id}`, { method: "PATCH", body: { name: "final.SVG" } });
  assert.equal(renamed.status, 200, renamed.text);
  assert.deepEqual([renamed.json.file.id, renamed.json.file.name, renamed.json.file.type, renamed.json.file.kind, renamed.json.file.version, renamed.json.file.by], [file.id, "final.SVG", "svg", "vector", 1, SHERIN.memberId]);
  assert.equal((await alice(`/files/${file.id}`, { method: "PATCH", body: { name: "final.SVG" } })).status, 200, "asked again: the row already says so");
  const moved = await owner(`/files/${file.id}`, { method: "PATCH", body: { folder: press } });
  assert.deepEqual([moved.status, moved.json.file.folder, moved.json.file.name], [200, press, "final.SVG"]);
  const both = await owner(`/files/${file.id}`, { method: "PATCH", body: { folder: BRAND.id, name: "final.png" } });
  assert.deepEqual([both.json.file.folder, both.json.file.name, both.json.file.type], [BRAND.id, "final.png", "png"]);
  assert.deepEqual(db.rows("SELECT placed_by FROM drive_files WHERE id = ?", file.id), [{ placed_by: SHERIN.memberId }]);
  assert.equal(storedOf(file.id, 1), key, "no byte moved");
  assert.ok(sameBytes((await owner(`/files/${file.id}/bytes`)).bytes, bytes));
  assert.deepEqual((await owner(`/files/${file.id}`)).json.trail, [{ id: BRAND.id, name: "Brand" }]);

  // Onto a file's name, and onto a folder's, whatever the case.
  const onFile = await owner(`/files/${file.id}`, { method: "PATCH", body: { name: "LOGO.svg" } });
  assert.deepEqual([onFile.status, onFile.json], [409, { error: "A file named Logo.SVG is already in Brand.", code: "exists" }]);
  const onFolder = await owner(`/files/${file.id}`, { method: "PATCH", body: { folder: "", name: "press" } });
  assert.deepEqual([onFolder.status, onFolder.json], [409, { error: "A folder named Press is already in Library.", code: "exists" }]);
  assert.equal((await owner(`/files/${file.id}`)).json.file.name, "final.png", "as it was");
  for (const [body, status] of [[{ name: "a/b" }, 400], [{ name: ".png" }, 400], [{ folder: "g-000000000000" }, 404], [{ folder: 7 }, 400]]) {
    assert.equal((await owner(`/files/${file.id}`, { method: "PATCH", body })).status, status, JSON.stringify(body));
  }
  assert.equal((await owner("/files/d-000000000000", { method: "PATCH", body: { name: "x" } })).status, 404);

  // A file renamed and moved meanwhile takes a new version where it is now.
  const next = await drivePut(owner, { file: file.id }, bytesOf("its second version"));
  assert.deepEqual([next.status, next.json.file.version, next.json.file.name, next.json.file.folder], [200, 2, "final.png", BRAND.id]);
});

await test("drive: Make current adds an older version as the newest, naming its bytes again — it needs the current number the history showed, and asked again it is the one version", async () => {
  const [v1, v2] = [bytesOf("the first cut"), bytesOf("the second cut")];
  const file = (await drivePut(owner, { folder: "", name: "cut.mov" }, v1)).json.file;
  await drivePut(owner, { file: file.id }, v2);
  const used = usedNow();
  const current = (body, opts = {}) => alice(`/files/${file.id}/current`, { method: "POST", body, ...opts });

  const stale = await current({ version: 1, ifRev: 1 });
  assert.equal(stale.status, 409);
  assert.deepEqual([stale.json.code, stale.json.error, stale.json.current.version], ["moved_on", `cut.mov moved on: ${SHERIN.name} uploaded version 2. Look at its versions again.`, 2]);
  const made = await current({ version: 1, ifRev: 2 });
  assert.equal(made.status, 200, made.text);
  assert.deepEqual([made.json.file.version, made.json.file.by, made.json.file.sha256, made.json.file.size, made.json.file.seen], [3, ALICE.id, hashOf(v1), v1.length, 3]);
  const versions = (await owner(`/files/${file.id}/versions`)).json.versions;
  assert.deepEqual(versions.map((v) => [v.version, v.madeFrom, v.sha256]), [[3, 1, hashOf(v1)], [2, undefined, hashOf(v2)], [1, undefined, hashOf(v1)]]);
  assert.equal(storedOf(file.id, 3), storedOf(file.id, 1), "the same object, named again");
  assert.equal(usedNow(), used, "…which counts once");
  assert.ok(sameBytes((await owner(`/files/${file.id}/bytes`)).bytes, v1));
  assert.ok(sameBytes((await owner(`/files/${file.id}/bytes?v=2`)).bytes, v2));

  // Sent again, it is answered with the version it made; asked anew, the history has moved on.
  const again = await current({ version: 1, ifRev: 2 }, { headers: sentAgainHeader });
  assert.deepEqual([again.status, again.json.file.version], [200, 3]);
  assert.equal((await current({ version: 1, ifRev: 2 })).status, 409);
  assert.equal((await owner(`/files/${file.id}/current`, { method: "POST", body: { version: 1, ifRev: 2 }, headers: sentAgainHeader })).status, 409, "never somebody else's");
  assert.equal((await owner(`/files/${file.id}/versions`)).json.versions.length, 3);
  assert.equal((await current({ version: 9, ifRev: 3 })).status, 404);
  assert.equal((await current({ version: 1 })).status, 400);
  assert.deepEqual((await current({ version: 3, ifRev: 3 })).json.file.version, 3, "the current one is current already");

  // The history comes a page at a time, newest first.
  db.run("INSERT INTO drive_versions (space_id, file, n, id, size, sha256, stored, bytes, by_id, at) SELECT '', ?1, value + 100, 'v-' || printf('%016x', value), 1, 'x', 'x', 0, 'm-x', 1 FROM json_each(?2)", file.id, JSON.stringify(Array.from({ length: 150 }, (_, i) => i)));
  const page = (await owner(`/files/${file.id}/versions`)).json;
  assert.deepEqual([page.versions.length, page.versions[0].version, page.next], [100, 249, 150]);
  const rest = (await owner(`/files/${file.id}/versions?after=${page.next}`)).json;
  assert.deepEqual([rest.versions.length, rest.versions.at(-1).version, rest.next], [53, 1, undefined]);
  db.run("DELETE FROM drive_versions WHERE file = ? AND n >= 100", file.id);
});

await test("drive: *seen* is a POST of its own — the newest version a person opened, on any device, never moved back; and a browser is answered on every Drive route, where no GET changes anything", async () => {
  const [v1, v2] = [bytesOf("seen, one"), bytesOf("seen, two")];
  const file = (await drivePut(owner, { folder: "", name: "seen.pdf" }, v1)).json.file;
  await drivePut(owner, { file: file.id }, v2);
  const seenBy = async (ask) => (await ask(`/files/${file.id}`)).json.file.seen;
  assert.equal(await seenBy(alice), null);
  const seen = (version, ask = alice) => ask("/seen", { method: "POST", body: { file: file.id, version } });
  assert.equal((await seen(2)).status, 204);
  assert.equal((await seen(1)).status, 204);
  assert.equal(await seenBy(alice), 2, "never back");
  assert.equal((await seen(3)).status, 404, "a version there is not");
  assert.equal((await alice("/seen", { method: "POST", body: { file: "d-000000000000", version: 1 } })).status, 404);
  assert.equal((await alice("/seen", { method: "GET" })).status, 405);
  assert.equal(await seenBy(owner), 2, "her own, as its uploader");

  // A browser: the same routes, by its cookie.
  const web = (p, opts = {}) => browser(`/api/drive${p}`, { cookie: WEB, ...opts });
  const webFolder = await web("/folders", { method: "POST", body: { parent: "", name: "From a browser" } });
  assert.equal(webFolder.status, 201, webFolder.text);
  const text = bytesOf("uploaded from a browser");
  const viaWeb = await drivePut(web, { folder: webFolder.json.folder.id, name: "web.txt" }, text);
  assert.equal(viaWeb.status, 201, viaWeb.text);
  assert.equal((await web(`/files/${viaWeb.json.file.id}`, { method: "PATCH", body: { name: "web 2.txt" } })).status, 200);
  const open = (await web("/uploads", { method: "POST", body: { folder: "", name: "open.txt", size: 4 } })).json.upload;

  const before = driveState();
  const gets = [
    "/folders",
    "/list?folder=",
    `/list?folder=${webFolder.json.folder.id}`,
    `/files/${viaWeb.json.file.id}`,
    `/files/${viaWeb.json.file.id}/versions`,
    `/files/${viaWeb.json.file.id}/bytes`,
    `/files/${viaWeb.json.file.id}/bytes?v=1`,
    `/files/${file.id}`,
    `/files/${file.id}/bytes`,
    `/uploads/${open.id}`,
  ];
  for (const p of gets) assert.equal((await web(p)).status, 200, p);
  for (const p of ["/files/d-000000000000", "/uploads/v-0000000000000000", "/seen", "/nothing"]) assert.notEqual((await web(p)).status, 200, p);
  assert.equal(driveState(), before, "a browser's GET changes nothing: not seen, not an upload's time");
  assert.equal((await web(`/uploads/${open.id}`, { method: "DELETE" })).status, 204);
  // The cookie counts only on a request the app's own script made: never an <img> or a link.
  const img = await browser(`/api/drive/files/${file.id}/bytes`, { cookie: WEB, headers: { "sec-fetch-dest": "image", "sec-fetch-mode": "no-cors" } });
  assert.equal(img.status, 401);
});

await test("drive: an agent works by path — ls of a folder or of everything beneath it, info, get with the file's headers, mkdir of every folder missing, mv by name or into a folder, Make current; a dry run changes nothing", async () => {
  const bot = agentDriveAs(DRIVE_BOT);
  const q = (path) => encodeURIComponent(path);
  assert.deepEqual((await bot("/ls?dir=")).json.sections[0], { path: "Library", kind: "library" });

  // mkdir: every folder of the path that is missing.
  const dryMkdir = await bot("/folder", { method: "POST", body: { path: "Library/Agents/Reports/2026", dryRun: true } });
  assert.deepEqual([dryMkdir.status, dryMkdir.json], [200, { dryRun: true, path: "Library/Agents/Reports/2026" }]);
  assert.equal(db.value("SELECT COUNT(*) FROM drive_folders WHERE name = 'Agents'"), 0);
  const made = await bot("/folder", { method: "POST", body: { path: "Library/Agents/Reports/2026" } });
  assert.equal(made.status, 201, made.text);
  assert.deepEqual([made.json.folder.path, made.json.folder.name, made.json.folder.by, made.json.folder.byName], ["Library/Agents/Reports/2026", "2026", DRIVE_BOT.id, "Drive bot"]);
  assert.equal(db.value("SELECT COUNT(*) FROM drive_folders WHERE by_id = ?", DRIVE_BOT.id), 3);
  const exists = await bot("/folder", { method: "POST", body: { path: "library/agents/reports" } });
  assert.deepEqual([exists.status, exists.json], [409, { error: "A folder named Reports is already in Agents.", code: "exists" }]);
  assert.equal((await bot("/folder", { method: "POST", body: { path: "Library/Agents/Reports/2026" }, headers: sentAgainHeader })).status, 201, "sent again: the one it made");
  const onFile = await bot("/folder", { method: "POST", body: { path: "Library/Brand/guide.pdf/inside" } });
  assert.deepEqual([onFile.status, onFile.json.error], [409, "A file named guide.pdf is already in Brand."]);

  const [a, b] = [bytesOf("report a"), bytesOf("report b")];
  const put = async (path, bytes, answers = {}) => drivePut(bot, { path, ...answers }, bytes, answers);
  const q1 = (await put("Library/Agents/Reports/2026/q1.csv", a)).json.file;
  await put("Library/Agents/Reports/summary.pdf", a);
  await put("Library/Agents/notes.txt", a);

  // ls: what is directly in a folder, by name; or everything beneath it, by path.
  const ls = (await bot(`/ls?dir=${q("Library/Agents")}`)).json;
  assert.deepEqual([ls.dir, ls.folders.map((f) => f.path), ls.files.map((f) => [f.path, f.type, f.kind, f.byName])], ["Library/Agents", ["Library/Agents/Reports"], [["Library/Agents/notes.txt", "txt", "text", "Drive bot"]]]);
  const deep = (await bot(`/ls?dir=${q("library/agents/")}&deep=1`)).json;
  assert.deepEqual(deep.folders.map((f) => f.path), ["Library/Agents/Reports", "Library/Agents/Reports/2026"]);
  assert.deepEqual(deep.files.map((f) => f.path), ["Library/Agents/notes.txt", "Library/Agents/Reports/2026/q1.csv", "Library/Agents/Reports/summary.pdf"]);
  assert.equal(deep.next, undefined);
  assert.ok((await bot("/ls?dir=Library")).json.folders.some((f) => f.path === "Library/Brand"));
  const none = await bot(`/ls?dir=${q("Library/Agents/Nope")}`);
  assert.deepEqual([none.status, none.json.error], [404, "Library/Agents/Nope is not there. See what is with doklin drive ls."]);

  // info and get.
  const info = (await bot(`/info?path=${q("Library/Agents/Reports/2026/q1.csv")}`)).json;
  assert.deepEqual([info.file.id, info.file.path, info.file.version, info.versions.map((v) => [v.version, v.byName]), info.usedIn, info.links], [q1.id, "Library/Agents/Reports/2026/q1.csv", 1, [[1, "Drive bot"]], [], []]);
  assert.equal((await bot(`/info?path=${q("Library/Agents/Reports")}`)).status, 400, "a folder is not a file");
  const got = await bot(`/get?path=${q("Library/Agents/Reports/2026/Q1.CSV")}`);
  assert.ok(sameBytes(got.bytes, a));
  assert.deepEqual(
    ["x-doklin-path", "x-doklin-file", "x-doklin-version", "x-doklin-sha256", "x-doklin-size", "x-doklin-name", "content-type"].map((h) => got.headers.get(h)),
    [q("Library/Agents/Reports/2026/q1.csv"), q1.id, "1", hashOf(a), String(a.length), "q1.csv", "text/csv; charset=utf-8"],
  );
  assert.equal((await bot(`/get?path=${q("Library/Agents/Reports/2026/q1.csv")}`, { headers: { range: "bytes=0-5" } })).status, 206);
  const noVersion = await bot(`/get?path=${q("Library/Agents/Reports/2026/q1.csv")}&v=4`);
  assert.deepEqual([noVersion.status, noVersion.json.error], [404, "Library/Agents/Reports/2026/q1.csv has no version 4. Its newest is version 1."]);

  // mv: to a name, or into a folder (a trailing slash, or a section's own folder).
  const dry = await bot("/move", { method: "POST", body: { from: "Library/Agents/notes.txt", to: "Library/Agents/Reports/", dryRun: true } });
  assert.deepEqual([dry.status, dry.json], [200, { kind: "file", from: "Library/Agents/notes.txt", to: "Library/Agents/Reports/notes.txt", dryRun: true }]);
  assert.equal((await bot(`/info?path=${q("Library/Agents/notes.txt")}`)).status, 200, "a dry run moved nothing");
  const into = await bot("/move", { method: "POST", body: { from: "Library/Agents/notes.txt", to: "Library/Agents/Reports/" } });
  assert.deepEqual([into.status, into.json], [200, { kind: "file", from: "Library/Agents/notes.txt", to: "Library/Agents/Reports/notes.txt" }]);
  // Asked anew it is not there; sent again, it is what this caller placed a moment ago.
  assert.equal((await bot("/move", { method: "POST", body: { from: "Library/Agents/notes.txt", to: "Library/Agents/Reports/" } })).status, 404);
  const again = await bot("/move", { method: "POST", body: { from: "Library/Agents/notes.txt", to: "Library/Agents/Reports/" }, headers: sentAgainHeader });
  assert.deepEqual([again.status, again.json], [200, { kind: "file", from: "Library/Agents/notes.txt", to: "Library/Agents/Reports/notes.txt" }]);
  const renamed = await bot("/move", { method: "POST", body: { from: "Library/Agents/Reports/notes.txt", to: "Library/Agents/Reports/Notes.md" } });
  assert.deepEqual([renamed.json.to, (await bot(`/info?path=${q("Library/Agents/Reports/notes.md")}`)).json.file.type], ["Library/Agents/Reports/Notes.md", "md"]);
  const taken = await bot("/move", { method: "POST", body: { from: "Library/Agents/Reports/Notes.md", to: "Library/Agents/Reports/summary.pdf" } });
  assert.deepEqual([taken.status, taken.json], [409, { error: "A file named summary.pdf is already in Reports.", code: "exists" }]);
  assert.equal((await bot("/move", { method: "POST", body: { from: "Library/Agents/Reports/Notes.md", to: "Library/Agents/Reports/summary.pdf", dryRun: true } })).status, 409, "a dry run says the same");
  // A folder, with everything in it; never onto another.
  const onto = await bot("/move", { method: "POST", body: { from: "Library/Agents/Reports/2026", to: "Library/Brand" } });
  assert.deepEqual([onto.status, onto.json], [409, { error: "Library/Brand is a folder already. To move into it, end the path with a slash.", code: "exists" }]);
  const folder = await bot("/move", { method: "POST", body: { from: "Library/Agents/Reports/2026", to: "Library/Agents/FY26" } });
  assert.deepEqual([folder.status, folder.json], [200, { kind: "folder", from: "Library/Agents/Reports/2026", to: "Library/Agents/FY26" }]);
  assert.equal((await bot(`/info?path=${q("Library/Agents/FY26/q1.csv")}`)).json.file.id, q1.id, "what was in it came with it");
  const top = await bot("/move", { method: "POST", body: { from: "Library/Agents/FY26", to: "Library" } });
  assert.deepEqual([top.status, top.json.to], [200, "Library/FY26"]);
  assert.equal((await bot("/move", { method: "POST", body: { from: "Library/FY26", to: "Library/FY26/" } })).status, 400, "into itself");
  assert.equal((await bot("/move", { method: "POST", body: { from: "Library/FY26", to: "Library/Nope/FY26" } })).status, 404);
  assert.equal((await bot("/move", { method: "POST", body: { from: "Library", to: "Library/FY26/" } })).status, 400, "a section is not moved");

  // Make current, by path.
  await put("Library/FY26/q1.csv", b, { ifRev: 1 });
  const current = await bot("/current", { method: "POST", body: { path: "Library/FY26/q1.csv", version: 1, ifRev: 2 } });
  assert.deepEqual([current.status, current.json.file.version, current.json.file.path, current.json.file.sha256], [200, 3, "Library/FY26/q1.csv", hashOf(a)]);
  assert.equal((await bot("/current", { method: "POST", body: { path: "Library/FY26/q1.csv", version: 1, ifRev: 2 } })).json.code, "moved_on");
  assert.equal((await bot("/current", { method: "POST", body: { path: "Library/FY26/q1.csv", version: 7, ifRev: 3 } })).status, 404);

  // A deep listing comes a page at a time.
  db.run(
    "INSERT INTO drive_files (space_id, id, folder, name, name_key, ext, n, version_id, size, sha256, by_id, at, created_by, created_at, placed_by, placed_at) SELECT '', 'd-' || printf('%012x', value), ?1, 'row ' || printf('%03d', value) || '.txt', 'row ' || printf('%03d', value) || '.txt', 'txt', 1, 'v-x', 1, 'x', 'm-x', 1, 'm-x', 1, 'm-x', 1 FROM json_each(?2)",
    db.value("SELECT id FROM drive_folders WHERE name = 'FY26'"),
    JSON.stringify(Array.from({ length: 130 }, (_, i) => i)),
  );
  for (const deepOrNot of ["", "&deep=1"]) {
    const page = (await bot(`/ls?dir=${q("Library/FY26")}${deepOrNot}`)).json;
    assert.equal(page.files.length, 100, deepOrNot);
    const rest = (await bot(`/ls?dir=${q("Library/FY26")}${deepOrNot}&after=${q(String(page.next))}`)).json;
    assert.deepEqual([rest.files.length, rest.next, rest.folders], [31, undefined, undefined], deepOrNot);
    assert.equal(new Set([...page.files, ...rest.files].map((f) => f.path)).size, 131);
  }
  db.run("DELETE FROM drive_files WHERE id LIKE 'd-0000000000%'");
});

await test("drive: who is answered where — an agent's bearer is 403 on a device's routes and a person's on an agent's, an agent needs `read` to read and `edit` to change, a path starts with a section, and with D1 down the Drive is unavailable", async () => {
  const bot = agentDriveAs(DRIVE_BOT);
  const reader = agentDriveAs(READER_BOT);
  // An agent's token works on /api/agent only; the Drive's device routes are no exception.
  for (const [method, p] of [["GET", "/folders"], ["GET", "/list?folder="], ["POST", "/uploads"], ["GET", `/files/${LOGO.id}/bytes`]]) {
    const res = await call(`/api/drive${p}`, { method, token: DRIVE_BOT.token, device: null });
    assert.deepEqual([res.status, res.json.error], [403, "an agent's token works on the document API only — /api/agent"], p);
  }
  assert.equal((await call("/api/agent/drive/ls?dir=Library", { token: OWNER })).status, 403, "a person's token on an agent's route");
  assert.equal((await call("/api/drive/folders", { token: KEY })).status, 403, "the key is nobody's sign-in");
  assert.equal((await call("/api/drive/folders")).status, 401);
  assert.equal((await call(`/api/drive/files/${LOGO.id}/bytes`)).status, 401, "bytes are never public");

  // Scopes: the documents' own.
  assert.equal((await reader("/ls?dir=Library")).status, 200);
  assert.equal((await reader(`/get?path=${encodeURIComponent("Library/Brand/Logo.SVG")}`)).status, 200);
  for (const [method, p, body] of [
    ["POST", "/uploads", { path: "Library/x.txt", size: 3 }],
    ["GET", "/uploads/v-0000000000000000"],
    ["DELETE", "/uploads/v-0000000000000000"],
    ["PUT", "/uploads/v-0000000000000000/parts/1", "abc"],
    ["POST", "/uploads/v-0000000000000000/commit", { sha256: hashOf("abc") }],
    ["POST", "/folder", { path: "Library/Mine" }],
    ["POST", "/move", { from: "Library/Brand", to: "Library/Mine" }],
    ["POST", "/current", { path: "Library/Brand/Logo.SVG", version: 1, ifRev: 1 }],
  ]) {
    const res = await reader(p, { method, body });
    assert.deepEqual([res.status, res.json.need, res.json.scopes], [403, "edit", ["read"]], `${method} ${p}`);
    assert.equal(res.json.error, "this agent may not change documents — its person can allow it in Doklin, under Agents");
  }
  assert.equal(db.value("SELECT COUNT(*) FROM drive_folders WHERE name = 'Mine'"), 0);

  // A path is literal and starts with its section; one in no section is told its choices.
  const nowhere = await bot(`/info?path=${encodeURIComponent("Brand/Logo.SVG")}`);
  assert.equal(nowhere.status, 400);
  assert.match(nowhere.json.error, /^Brand is in no section\. Say which: /);
  assert.equal((await bot("/info?path=")).status, 400);
  // A share's Drive is not built yet, and nothing is at a path nothing was put at.
  for (const path of ["My files/x.png", "Shared with me/Plans/x.png"]) {
    assert.equal((await bot(`/info?path=${encodeURIComponent(path)}`)).status, 404, path);
  }
  assert.equal((await bot(`/info?path=${encodeURIComponent("Library/Brand/../x")}`)).status, 400);
  // No route, and a method a route does not take.
  for (const [p, status] of [["/nothing", 404], ["/ls/x", 404], ["/uploads/v-0000000000000000/parts", 404], ["", 404]]) {
    assert.equal((await bot(p)).status, status, p);
  }
  assert.equal((await bot("/ls?dir=Library", { method: "POST", body: {} })).status, 405);
  assert.equal((await bot("/folder")).status, 405);
  for (const [p, status] of [["/nothing", 404], ["", 404], ["/folders/x/y/z", 404], [`/files/${LOGO.id}/preview`, 404], ["/deleted/x", 404]]) {
    assert.equal((await owner(p)).status, status, p);
  }
  assert.equal((await owner("/list", { method: "POST", body: {} })).status, 405);

  // D1 down: no credential can be read, so nobody is answered, the Drive included.
  for (const bindings of [{ OWNER_TOKEN: KEY, DATA: fake }, { OWNER_TOKEN: KEY, DATA: fake, DB: brokenD1() }]) {
    assert.equal((await call("/api/drive/folders", { token: OWNER, bindings })).status, 503);
    assert.equal((await call("/api/agent/drive/ls?dir=Library", { token: DRIVE_BOT.token, device: null, bindings })).status, 503);
  }
});

/* ---------- The Drive: every section's, deleting and restoring ---------- */

let DANA; // two people who are neither the superadmin nor in anything yet
let ELI;
let STUDIO; // a private library of Dana's and Eli's: the superadmin is not in it
let BOARD; // one of Sherin's and Dana's
let DANA_BOT; // Dana's agent
let ELI_BOT; // Eli's agent, made where Drive shares are
/** A space's Drive, as a person's device asks it. */
const driveIn = (token, space) => (p, opts = {}) => call(`/api/spaces/${space}/drive${p}`, { token, ...opts });
const mkdir = async (ask, parent, name) => (await ask("/folders", { method: "POST", body: { parent, name } })).json.folder;
const putFile = async (ask, folder, name, text) => {
  const put = await drivePut(ask, { folder, name }, bytesOf(text));
  assert.equal(put.status, 201, put.text);
  return put.json.file;
};
const sectionCounts = (space) => db.rows("SELECT bytes, files FROM drive_sections WHERE space_id = ?", space)[0] ?? null;
const driveKeys = () => [...fake.store.keys()].filter((k) => k.startsWith("drive")).sort();
/** Make what was deleted in a section older, its versions with it. */
const ageDeleted = (space, by) => {
  for (const t of ["drive_files", "drive_folders"]) db.run(`UPDATE ${t} SET deleted_at = deleted_at - ? WHERE space_id = ? AND deleted_at IS NOT NULL`, by, space);
  db.run("UPDATE drive_versions SET at = at - ? WHERE space_id = ? AND file IN (SELECT id FROM drive_files WHERE space_id = ? AND deleted_at IS NOT NULL)", by, space, space);
};

await test("drive: a private library and a My files each have a Drive behind the documents' gate — the same routes under /api/spaces/<id>/drive, 404 to whoever cannot open the section, the superadmin included; the first upload makes a My files; a document's share has none", async () => {
  DANA = await joinAs("dana@example.com", "Dana", "DANADANADANADANADANA", "d-dana");
  ELI = await joinAs("eli@example.com", "Eli", "EEEEEEEEEEEEEEEEEEE2", "d-eli");
  STUDIO = (await library(DANA.token, { name: "Studio", members: [ELI.member.id] }, "d-dana")).json.space;
  BOARD = (await library(OWNER, { name: "Board", members: [DANA.member.id] })).json.space;
  const dana = driveIn(DANA.token, STUDIO.id);
  const eli = driveIn(ELI.token, STUDIO.id);
  const dev = { device: "d-dana" };

  const work = await mkdir(dana, "", "Work");
  assert.deepEqual(sectionCounts(STUDIO.id), { bytes: 0, files: 0 }, "a section's row is made with its first folder");
  const brief = await putFile(eli, work.id, "brief.txt", "the brief");
  assert.equal(brief.space, STUDIO.id);
  assert.deepEqual((await dana(`/list?folder=${work.id}`)).json.files.map((f) => [f.id, f.name, f.by]), [[brief.id, "brief.txt", ELI.member.id]]);
  assert.ok(sameBytes((await dana(`/files/${brief.id}/bytes`)).bytes, bytesOf("the brief")));
  assert.deepEqual(sectionCounts(STUDIO.id), { bytes: 9, files: 1 });
  assert.ok(fake.store.has(`drive/${storedOf(brief.id, 1)}`), "its bytes are under drive/, as every section's are");

  // Whoever cannot open the section is told it is not there: the superadmin as anybody.
  for (const token of [OWNER, MEMBER]) {
    for (const [method, p] of [["GET", "/folders"], ["GET", `/list?folder=${work.id}`], ["GET", `/files/${brief.id}`], ["GET", `/files/${brief.id}/bytes`], ["DELETE", `/files/${brief.id}`], ["GET", "/deleted"]]) {
      const res = await driveIn(token, STUDIO.id)(p, { method });
      assert.deepEqual([res.status, res.json], [404, { error: "not found" }], `${method} ${p}`);
    }
  }
  // A section's file is that section's: Library's routes do not find it, nor another section's.
  assert.equal((await owner(`/files/${brief.id}`)).status, 404);
  assert.equal((await driveIn(DANA.token, BOARD.id)(`/files/${brief.id}`, dev)).status, 404);
  assert.equal((await dana(`/files/${LOGO.id}`)).status, 404);

  // A My files: nobody has Dana's until her first upload makes it.
  const hers = `p-${DANA.member.id.slice(2)}`;
  assert.equal(db.value("SELECT COUNT(*) FROM spaces WHERE id = ?", hers), 0);
  assert.equal((await driveIn(DANA.token, hers)("/folders", dev)).status, 404);
  assert.equal((await driveIn(ELI.token, hers)("/uploads", { method: "POST", body: { folder: "", name: "x.txt", size: 1 } })).status, 404, "never somebody else's");
  const mine = driveIn(DANA.token, hers);
  const note = await putFile(mine, "", "scan.pdf", "a scan of hers");
  assert.equal(note.space, hers);
  assert.deepEqual(db.rows("SELECT kind FROM spaces WHERE id = ?", hers), [{ kind: "private" }]);
  assert.deepEqual((await mine("/list?folder=")).json.files.map((f) => f.name), ["scan.pdf"]);
  for (const token of [OWNER, ELI.token]) assert.equal((await driveIn(token, hers)("/list?folder=")).status, 404);

  // Something shared from the documents is a section with no Drive.
  const shared = (await share(DANA.token, { name: "Handover", members: [ELI.member.id] })).json.space;
  for (const who of [DANA.token, ELI.token]) assert.equal((await driveIn(who, shared.id)("/folders")).status, 404);
  assert.equal((await driveIn(DANA.token, shared.id)("/uploads", { method: "POST", body: { folder: "", name: "x.txt", size: 1 } })).status, 404);
  assert.equal(db.value("SELECT COUNT(*) FROM drive_sections WHERE space_id = ?", shared.id), 0);
  assert.equal((await driveIn(DANA.token, "s-00000000")("/folders")).status, 404);

  // A browser is answered on a space's Drive as it is on Library's.
  const typedCode = await codeFor("WEBDANA0000000000001", DANA.token);
  const session = await browser("/api/web/session", { method: "POST", body: { code: typedCode, deviceId: "d-dana-web", deviceName: "Safari" } });
  const cookie = cookieOf(session);
  const seen = await browser(`/api/spaces/${STUDIO.id}/drive/list?folder=${work.id}`, { cookie, device: "d-dana-web" });
  assert.deepEqual([seen.status, seen.json.files.length], [200, 1]);

  // An agent reaches what its person reaches, by the sections' names.
  DANA_BOT = await addAgentFor(DANA.token, "Dana's helper", ["read", "edit"]);
  const bot = agentDriveAs(DANA_BOT);
  assert.deepEqual((await bot("/ls?dir=")).json.sections, [
    { path: "Library", kind: "library" },
    { path: "Board", kind: "team" },
    { path: "Studio", kind: "team" },
    { path: "My files", kind: "private" },
  ]);
  assert.deepEqual((await bot("/ls?dir=Studio/Work")).json.files.map((f) => [f.path, f.byName]), [["Studio/Work/brief.txt", "Eli"]]);
  assert.ok(sameBytes((await bot(`/get?path=${encodeURIComponent("My files/scan.pdf")}`)).bytes, bytesOf("a scan of hers")));
  const put = await drivePut(bot, { path: "Board/minutes.txt" }, bytesOf("minutes"));
  assert.deepEqual([put.status, put.json.file.path, put.json.file.by], [201, "Board/minutes.txt", DANA_BOT.id]);
  assert.deepEqual((await driveIn(OWNER, BOARD.id)("/list?folder=")).json.files.map((f) => f.name), ["minutes.txt"]);
  // Sherin's agent is in Board and not in Studio: a path there starts with no section of its.
  const sherins = agentDriveAs(DRIVE_BOT);
  assert.equal((await sherins("/ls?dir=Board")).status, 200);
  const nowhere = await sherins("/ls?dir=Studio/Work");
  assert.equal(nowhere.status, 400);
  assert.match(nowhere.json.error, /^Studio is in no section\. Say which: /);
  assert.ok(!(await sherins("/ls?dir=")).json.sections.some((s) => s.path === "Studio"));
  // A workspace agent is nobody's: Library, and the private libraries it was put on.
  const crew = await addWorkspaceAgent(OWNER, "Drive crew", ["read", "edit"]);
  const ops = agentDriveAs(crew);
  assert.deepEqual((await ops("/ls?dir=")).json.sections, [{ path: "Library", kind: "library" }]);
  assert.equal((await ops("/ls?dir=Board")).status, 400);
  assert.equal((await call(`/api/spaces/${BOARD.id}/members/${crew.id}`, { method: "PUT", token: OWNER })).status < 300, true);
  assert.deepEqual((await ops("/ls?dir=")).json.sections, [{ path: "Library", kind: "library" }, { path: "Board", kind: "team" }]);
  assert.deepEqual((await ops("/ls?dir=Board")).json.files.map((f) => f.path), ["Board/minutes.txt"]);
  assert.equal((await ops("/ls?dir=Studio")).status, 400);
  assert.equal((await ops(`/ls?dir=${encodeURIComponent("My files")}`)).status, 400, "it has no My files");
});

let WORK; // Studio/Work
await test("drive: a delete marks and removes nothing — a file, or a folder with everything live beneath it in one batch; Recently deleted lists what was deleted itself, newest first, and a deleted folder still lists what it took", async () => {
  const dana = driveIn(DANA.token, STUDIO.id);
  const eli = driveIn(ELI.token, STUDIO.id);
  WORK = (await dana("/folders")).json.folders.find((f) => f.name === "Work");
  const sub = await mkdir(dana, WORK.id, "Sub");
  const deep = await mkdir(dana, sub.id, "Deep");
  const a = await putFile(dana, WORK.id, "a.txt", "a");
  const b = await putFile(dana, sub.id, "b.txt", "bb");
  const c = await putFile(dana, deep.id, "c.txt", "ccc");
  const top = await putFile(dana, "", "top.txt", "top!");
  const counts = sectionCounts(STUDIO.id);
  const keys = driveKeys();

  // A file.
  const gone = await eli(`/files/${top.id}`, { method: "DELETE" });
  assert.equal(gone.status, 200, gone.text);
  assert.deepEqual([gone.json.file.id, gone.json.file.deletedBy, typeof gone.json.file.deletedAt], [top.id, ELI.member.id, "number"]);
  assert.deepEqual(db.rows("SELECT deleted_with FROM drive_files WHERE id = ?", top.id), [{ deleted_with: "" }]);
  assert.deepEqual((await dana("/list?folder=")).json.files, []);
  assert.equal((await dana(`/files/${top.id}`)).json.file.deletedAt, gone.json.file.deletedAt, "it is still a file, with its history");
  // Sent again it is the delete it was, for its caller and for a moment; otherwise it is not there.
  assert.equal((await eli(`/files/${top.id}`, { method: "DELETE" })).status, 404);
  assert.equal((await dana(`/files/${top.id}`, { method: "DELETE", headers: sentAgainHeader })).status, 404, "another's delete is not hers sent again");
  const again = await eli(`/files/${top.id}`, { method: "DELETE", headers: sentAgainHeader });
  assert.deepEqual([again.status, again.json.file.deletedAt], [200, gone.json.file.deletedAt]);
  // Its name is free.
  const top2 = await putFile(dana, "", "top.txt", "another top");
  assert.notEqual(top2.id, top.id);

  // A folder, with everything in it.
  const took = await dana(`/folders/${sub.id}`, { method: "DELETE" });
  assert.deepEqual([took.status, took.json], [200, { deleted: { folders: 2, files: 2 } }]);
  assert.deepEqual((await dana(`/folders/${sub.id}`, { method: "DELETE", headers: sentAgainHeader })).json, { deleted: { folders: 2, files: 2 } });
  assert.equal((await dana(`/folders/${sub.id}`, { method: "DELETE" })).status, 404);
  assert.equal((await eli(`/folders/${sub.id}`, { method: "DELETE", headers: sentAgainHeader })).status, 404);
  assert.equal((await dana(`/folders/${deep.id}`, { method: "DELETE" })).status, 404, "what a delete took is deleted");
  assert.deepEqual(
    db.rows("SELECT id, deleted_with, deleted_by FROM drive_folders WHERE id IN (?, ?) ORDER BY deleted_with", sub.id, deep.id),
    [{ id: sub.id, deleted_with: "", deleted_by: DANA.member.id }, { id: deep.id, deleted_with: sub.id, deleted_by: DANA.member.id }],
  );
  assert.deepEqual(db.rows("SELECT deleted_with FROM drive_files WHERE id IN (?, ?)", b.id, c.id), [{ deleted_with: sub.id }, { deleted_with: sub.id }]);
  assert.deepEqual((await dana("/folders")).json.folders.map((f) => f.name), ["Work"], "the tree is of live folders");
  assert.deepEqual((await dana(`/list?folder=${WORK.id}`)).json.files.map((f) => f.name), ["a.txt", "brief.txt"]);
  assert.equal((await dana(`/files/${a.id}`)).json.file.deletedAt, undefined);

  // Nothing was removed, and what is deleted still counts.
  assert.deepEqual(sectionCounts(STUDIO.id), { bytes: counts.bytes + 11, files: counts.files + 1 });
  assert.deepEqual(driveKeys().filter((k) => keys.includes(k)), keys);

  // Recently deleted: what was deleted itself, never what a folder's delete took.
  const listed = await eli("/deleted");
  assert.equal(listed.status, 200);
  assert.deepEqual(listed.json.folders.map((f) => [f.id, f.name, f.parent, f.deletedBy]), [[sub.id, "Sub", WORK.id, DANA.member.id]]);
  assert.deepEqual(listed.json.files.map((f) => [f.id, f.name, f.deletedBy]), [[top.id, "top.txt", ELI.member.id]]);
  // …each with where it was, by the folder it sat in.
  assert.deepEqual(listed.json.trails, { [WORK.id]: [{ id: WORK.id, name: WORK.name }], "": [] });
  assert.equal(listed.json.next, undefined);
  // …a page at a time, newest first, from where the last one ended.
  const second = await eli(`/deleted?after=${listed.json.folders[0].deletedAt}.${sub.id}`);
  assert.deepEqual([second.json.folders.length, second.json.files.map((f) => f.id)], [0, [top.id]]);
  const bad = await eli("/deleted?after=yesterday");
  assert.deepEqual([bad.status, bad.json.error], [400, "after is the next of the page before."]);
  // A deleted folder lists what it took, as far down as it went.
  const inSub = await dana(`/list?folder=${sub.id}`);
  assert.equal(inSub.status, 200, inSub.text);
  assert.deepEqual([inSub.json.folders.map((f) => f.id), inSub.json.files.map((f) => f.id)], [[deep.id], [b.id]]);
  assert.deepEqual((await dana(`/list?folder=${deep.id}`)).json.files.map((f) => f.id), [c.id]);
  // Nothing goes into one.
  assert.equal((await dana("/folders", { method: "POST", body: { parent: sub.id, name: "New" } })).status, 404);
  assert.equal((await dana(`/files/${a.id}`, { method: "PATCH", body: { folder: sub.id } })).status, 404);
});

await test("drive: a restore never needs its folder restored first — each deleted folder above is the live one of that name there or one made again; the thing leaves what it was deleted with (`rest` says what stays), and a taken name gets a “Keep both” name", async () => {
  const dana = driveIn(DANA.token, STUDIO.id);
  const eli = driveIn(ELI.token, STUDIO.id);
  const idOf = (table, name, more = "") => db.value(`SELECT id FROM ${table} WHERE space_id = ? AND name = ? ${more}`, STUDIO.id, name);
  const [sub, deep] = [idOf("drive_folders", "Sub"), idOf("drive_folders", "Deep")];
  const [a, b, c, top] = ["a.txt", "b.txt", "c.txt"].map((n) => idOf("drive_files", n)).concat(idOf("drive_files", "top.txt", "AND deleted_at IS NOT NULL"));
  const trailOf = async (file) => (await dana(`/files/${file}`)).json.trail;

  // A file deleted itself comes back where it was; its name is taken now.
  const backTop = await dana(`/files/${top}/restore`, { method: "POST" });
  assert.equal(backTop.status, 200, backTop.text);
  assert.deepEqual([backTop.json.file.name, backTop.json.file.folder, backTop.json.file.deletedAt, backTop.json.rest], ["top 2.txt", "", undefined, undefined]);
  assert.deepEqual(db.rows("SELECT deleted_at, deleted_by, deleted_with FROM drive_files WHERE id = ?", top), [{ deleted_at: null, deleted_by: null, deleted_with: null }]);
  // One that is not deleted is answered as it is: a restore asked twice is one restore.
  const twice = await dana(`/files/${top}/restore`, { method: "POST" });
  assert.deepEqual([twice.status, twice.json.file.name], [200, "top 2.txt"]);

  // c.txt was in Work/Sub/Deep, and Sub's delete took it. A live Sub is in Work by now.
  const sub2 = await mkdir(eli, WORK.id, "sub");
  const b2 = await putFile(eli, sub2.id, "b.txt", "another b");
  const backC = await eli(`/files/${c}/restore`, { method: "POST" });
  assert.equal(backC.status, 200, backC.text);
  assert.deepEqual(backC.json.rest, { folder: sub, files: 1 }, "b.txt stays in the deleted Sub");
  const whereC = await trailOf(c);
  assert.deepEqual(whereC.map((x) => x.name), ["Work", "sub", "Deep"]);
  assert.deepEqual([whereC[0].id, whereC[1].id], [WORK.id, sub2.id], "the live folders of those names are taken");
  assert.notEqual(whereC[2].id, deep);
  assert.deepEqual(db.rows("SELECT by_id, deleted_at FROM drive_folders WHERE id = ?", whereC[2].id), [{ by_id: ELI.member.id, deleted_at: null }], "Deep is made again, by the restorer");
  assert.deepEqual(db.rows("SELECT deleted_with FROM drive_folders WHERE id IN (?, ?) ORDER BY deleted_with", sub, deep), [{ deleted_with: "" }, { deleted_with: sub }], "the deleted folders stay in Recently deleted");
  // b.txt comes back into the live sub, whose b.txt is another file.
  const backB = await dana(`/files/${b}/restore`, { method: "POST" });
  assert.deepEqual([backB.json.file.name, backB.json.file.folder, backB.json.rest], ["b 2.txt", sub2.id, { folder: sub, files: 0 }]);
  assert.equal((await dana(`/files/${b2.id}`)).json.file.name, "b.txt");

  // The deleted Sub itself: back with what is left of what it took, under a name that is free.
  const backSub = await dana(`/folders/${sub}/restore`, { method: "POST" });
  assert.equal(backSub.status, 200, backSub.text);
  assert.deepEqual([backSub.json.folder.id, backSub.json.folder.name, backSub.json.folder.parent, backSub.json.restored, backSub.json.rest], [sub, "Sub 2", WORK.id, { folders: 2, files: 0 }, undefined]);
  assert.deepEqual(db.rows("SELECT parent, deleted_at, deleted_with FROM drive_folders WHERE id = ?", deep), [{ parent: sub, deleted_at: null, deleted_with: null }]);
  assert.deepEqual((await dana(`/folders/${sub}/restore`, { method: "POST" })).json.restored, { folders: 0, files: 0 }, "restored already");
  assert.deepEqual((await dana("/deleted")).json, { folders: [], files: [], trails: {} });

  // A folder another folder's delete took comes back with its own part of it; the rest stays.
  const all = await dana(`/folders/${WORK.id}`, { method: "DELETE" });
  assert.deepEqual(all.json, { deleted: { folders: 5, files: 5 } }, "Work, sub, Deep, Sub 2, Deep — a.txt, brief.txt, b.txt, b 2.txt, c.txt");
  const backDeep = await eli(`/folders/${whereC[2].id}/restore`, { method: "POST" });
  assert.equal(backDeep.status, 200, backDeep.text);
  assert.deepEqual([backDeep.json.restored, backDeep.json.rest], [{ folders: 1, files: 1 }, { folder: WORK.id, files: 4 }]);
  const whereNow = await trailOf(c);
  assert.deepEqual(whereNow.map((x) => x.name), ["Work", "sub", "Deep"]);
  assert.ok(whereNow[0].id !== WORK.id && whereNow[1].id !== sub2.id && whereNow[2].id === whereC[2].id, "Work and sub are made again above it");
  // Then Work: its name is the new Work's, so it comes back beside it with the rest.
  const backWork = await dana(`/folders/${WORK.id}/restore`, { method: "POST" });
  assert.deepEqual([backWork.json.folder.name, backWork.json.restored, backWork.json.rest], ["Work 2", { folders: 4, files: 4 }, undefined]);
  assert.deepEqual((await dana(`/list?folder=${WORK.id}`)).json.files.map((f) => f.name), ["a.txt", "brief.txt"]);
  assert.equal(db.value("SELECT COUNT(*) FROM drive_folders WHERE space_id = ? AND deleted_at IS NOT NULL", STUDIO.id), 0);
  assert.equal(db.value("SELECT COUNT(*) FROM drive_files WHERE space_id = ? AND deleted_at IS NOT NULL", STUDIO.id), 0);

  assert.equal((await dana("/folders/g-000000000000/restore", { method: "POST" })).status, 404);
  assert.equal((await dana("/files/d-000000000000/restore", { method: "POST" })).status, 404);
  assert.equal((await dana(`/files/${a}/restore`)).status, 405);
  assert.equal((await driveIn(OWNER, STUDIO.id)(`/files/${a}/restore`, { method: "POST" })).status, 404);
});

await test("drive: an agent deletes and restores by path — rm with a dry run and a folder's count, ls --deleted with where each thing was and who deleted it, restore by the path it had or by id, told the name it came back under", async () => {
  const bot = agentDriveAs(DANA_BOT);
  const dana = driveIn(DANA.token, STUDIO.id);
  const q = encodeURIComponent;
  await bot("/folder", { method: "POST", body: { path: "Studio/Notes/2026" } });
  for (const [path, text] of [["Studio/Notes/one.txt", "1"], ["Studio/Notes/2026/two.txt", "22"], ["Studio/Notes/2026/three.txt", "333"]]) {
    assert.equal((await drivePut(bot, { path }, bytesOf(text))).status, 201);
  }
  const before = driveState();

  // A dry run says what would go, and nothing does.
  const dryFolder = await bot(`/item?path=${q("Studio/notes")}&dry=1`, { method: "DELETE" });
  assert.deepEqual([dryFolder.status, dryFolder.json], [200, { kind: "folder", path: "Studio/Notes", files: 3, dryRun: true }]);
  assert.deepEqual((await bot(`/item?path=${q("Studio/Notes/one.txt")}&dry=1`, { method: "DELETE" })).json, { kind: "file", path: "Studio/Notes/one.txt", dryRun: true });
  assert.equal(driveState(), before);

  const one = await bot(`/item?path=${q("Studio/Notes/ONE.txt")}`, { method: "DELETE" });
  assert.deepEqual([one.status, one.json], [200, { kind: "file", path: "Studio/Notes/one.txt" }]);
  const missing = await bot(`/item?path=${q("Studio/Notes/one.txt")}`, { method: "DELETE" });
  assert.deepEqual([missing.status, missing.json.error], [404, "Studio/Notes/one.txt is not there. See what is with doklin drive ls."]);
  assert.equal((await bot(`/item?path=${q("Studio/Notes/one.txt")}`, { method: "DELETE", headers: sentAgainHeader })).status, 200, "sent again: the delete it made");
  const year = await bot(`/item?path=${q("Studio/Notes/2026")}`, { method: "DELETE" });
  assert.deepEqual(year.json, { kind: "folder", path: "Studio/Notes/2026", files: 2 });
  assert.deepEqual((await bot(`/item?path=${q("Studio/Notes/2026")}`, { method: "DELETE", headers: sentAgainHeader })).json, { kind: "folder", path: "Studio/Notes/2026", files: 2 });
  const whole = await bot("/item?path=Studio", { method: "DELETE" });
  assert.equal(whole.status, 400, "a section is not removed");

  // Recently deleted, a section's: with the path each thing had.
  const listed = await bot("/ls?dir=Studio&deleted=1");
  assert.equal(listed.status, 200, listed.text);
  assert.deepEqual(listed.json.folders.map((f) => [f.path, f.deletedBy, f.deletedByName]), [["Studio/Notes/2026", DANA_BOT.id, "Dana's helper"]]);
  assert.deepEqual(listed.json.files.map((f) => [f.path, f.deletedByName, typeof f.deletedAt]), [["Studio/Notes/one.txt", "Dana's helper", "number"]]);
  const inFolder = await bot(`/ls?dir=${q("Studio/Notes")}&deleted=1`);
  assert.deepEqual([inFolder.status, inFolder.json.error], [400, "Recently deleted is a section's: doklin drive ls --deleted Studio"]);
  assert.deepEqual((await bot("/ls?dir=Studio/Notes")).json.files, []);

  // Restore by the path it had: a file a folder's delete took, its folder made again.
  const dryBack = await bot("/restore", { method: "POST", body: { path: "Studio/Notes/2026/two.txt", dryRun: true } });
  assert.equal(dryBack.status, 200, dryBack.text);
  assert.deepEqual([dryBack.json.kind, dryBack.json.path, dryBack.json.rest.files, dryBack.json.dryRun], ["file", "Studio/Notes/2026/two.txt", 1, true]);
  assert.equal(db.value("SELECT COUNT(*) FROM drive_folders WHERE space_id = ? AND name = '2026'", STUDIO.id), 1, "a dry run makes no folder");
  const two = await bot("/restore", { method: "POST", body: { path: "Studio/Notes/2026/two.txt" } });
  assert.deepEqual([two.status, two.json.kind, two.json.path, two.json.rest.files], [200, "file", "Studio/Notes/2026/two.txt", 1]);
  assert.equal(db.value("SELECT COUNT(*) FROM drive_folders WHERE space_id = ? AND name = '2026'", STUDIO.id), 2);
  assert.deepEqual((await bot("/restore", { method: "POST", body: { path: "Studio/Notes/2026/two.txt" } })).json, { kind: "file", path: "Studio/Notes/2026/two.txt" }, "there already: answered as it is");
  // The folder, by path: its name is the new 2026's.
  const folder = await bot("/restore", { method: "POST", body: { path: "Studio/Notes/2026" } });
  assert.deepEqual([folder.status, folder.json], [200, { kind: "folder", path: "Studio/Notes/2026 2", renamedFrom: "2026" }]);
  assert.deepEqual((await bot(`/ls?dir=${q("Studio/Notes/2026 2")}`)).json.files.map((f) => f.path), ["Studio/Notes/2026 2/three.txt"]);
  // By id, as ls --deleted gave it.
  const oneId = listed.json.files[0].id;
  const byId = await bot("/restore", { method: "POST", body: { id: oneId } });
  assert.deepEqual([byId.status, byId.json], [200, { kind: "file", path: "Studio/Notes/one.txt" }]);
  const nothing = await bot("/restore", { method: "POST", body: { path: "Studio/Notes/never.txt" } });
  assert.deepEqual([nothing.status, nothing.json.error], [404, "Studio/Notes/never.txt is not in Recently deleted. See what is with doklin drive ls --deleted Studio."]);
  const noId = await bot("/restore", { method: "POST", body: { id: "d-000000000000" } });
  assert.deepEqual([noId.status, noId.json.error], [404, "Nothing in the Drive has the id d-000000000000. doklin drive ls --deleted <section> lists what can be restored."]);
  // An id of a section the agent cannot open is nothing's.
  const libraryFile = (await owner(`/files/${LOGO.id}`, { method: "DELETE" })).json.file.id;
  assert.equal((await agentDriveAs(DRIVE_BOT)("/restore", { method: "POST", body: { id: oneId } })).status, 404, "Sherin's agent is not in Studio");
  assert.deepEqual((await agentDriveAs(DRIVE_BOT)("/restore", { method: "POST", body: { id: libraryFile } })).json.kind, "file");
  assert.equal((await dana(`/files/${oneId}`)).json.file.deletedAt, undefined);

  // Reading is `read`, changing is `edit`.
  const reader = agentDriveAs(READER_BOT);
  assert.equal((await reader("/ls?dir=Library&deleted=1")).status, 200);
  for (const [method, p, body] of [["DELETE", `/item?path=${q("Library/Brand")}`], ["POST", "/restore", { path: "Library/Brand/x" }], ["DELETE", `/link?path=${q("Library/Brand/x")}&id=k-00000000`]]) {
    const res = await reader(p, { method, body });
    assert.deepEqual([res.status, res.json.need], [403, "edit"], `${method} ${p}`);
  }
  assert.equal((await bot("/item?path=Studio")).status, 405);
  assert.equal((await bot("/restore")).status, 405);
});

await test("drive: a move to another section is one batch of rows and no byte — the file's id, versions, *seen* and links go with it and both sections' counts change; a folder takes what is live beneath it; a taken name is 409 before anything changes, and a section the caller cannot open is not there", async () => {
  const dana = driveIn(DANA.token, STUDIO.id);
  const eli = driveIn(ELI.token, STUDIO.id);
  const board = driveIn(DANA.token, BOARD.id);
  const hers = `p-${DANA.member.id.slice(2)}`;
  const mine = driveIn(DANA.token, hers);
  const to = (space, folder = "") => ({ method: "POST", body: { to: { space, folder } } });

  const plan = await putFile(dana, "", "plan.txt", "the plan");
  assert.equal((await drivePut(dana, { file: plan.id }, bytesOf("the plan, again"))).status, 200);
  assert.equal((await eli("/seen", { method: "POST", body: { file: plan.id, version: 1 } })).status, 204);
  const link = (await dana(`/files/${plan.id}/links`, { method: "POST", body: { kind: "download" } })).json.link;
  const [studio, boardWas, objects] = [sectionCounts(STUDIO.id), sectionCounts(BOARD.id), driveKeys()];

  // What cannot be: no destination, one that is not there, one the caller is not in.
  const said = await dana(`/files/${plan.id}/move`, { method: "POST", body: {} });
  assert.deepEqual([said.status, said.json.error], [400, 'Say where it goes: {to: {space, folder}}, space "" for Library and folder "" for the top.']);
  assert.equal((await eli(`/files/${plan.id}/move`, to(BOARD.id))).status, 404, "Eli is not in Board");
  assert.equal((await dana(`/files/${plan.id}/move`, to("s-00000000"))).status, 404);
  assert.equal((await dana(`/files/${plan.id}/move`, to(BOARD.id, "g-000000000000"))).status, 404);
  assert.equal((await dana(`/files/${plan.id}/move`)).status, 405);
  // A name that is taken where it goes: asked first, nothing moved.
  const other = await putFile(board, "", "plan.txt", "Board's own plan");
  const before = driveState();
  const taken = await dana(`/files/${plan.id}/move`, to(BOARD.id));
  assert.deepEqual([taken.status, taken.json], [409, { error: "A file named plan.txt is already in Board.", code: "exists" }]);
  assert.equal(driveState(), before);
  assert.equal((await board(`/files/${other.id}`, { method: "PATCH", body: { name: "old plan.txt" } })).status, 200);
  const otherSize = bytesOf("Board's own plan").length;

  const moved = await dana(`/files/${plan.id}/move`, to(BOARD.id));
  assert.equal(moved.status, 200, moved.text);
  assert.deepEqual([moved.json.file.id, moved.json.file.space, moved.json.file.folder, moved.json.file.version], [plan.id, BOARD.id, "", 2]);
  assert.deepEqual(driveKeys(), [...objects, `drive/${storedOf(other.id, 1)}`].sort(), "no byte moved");
  assert.deepEqual(sectionCounts(STUDIO.id), { bytes: studio.bytes - 23, files: studio.files - 1 });
  assert.deepEqual(sectionCounts(BOARD.id), { bytes: boardWas.bytes + otherSize + 23, files: boardWas.files + 2 });
  for (const table of ["drive_versions", "drive_seen", "drive_links"]) {
    assert.deepEqual(db.rows(`SELECT DISTINCT space_id FROM ${table} WHERE file = ?`, plan.id), [{ space_id: BOARD.id }], table);
  }
  assert.equal((await dana(`/files/${plan.id}`)).status, 404, "it is not in Studio");
  assert.ok(sameBytes((await board(`/files/${plan.id}/bytes?v=1`)).bytes, bytesOf("the plan")));
  assert.equal((await call(new URL(link.url).pathname, { device: null })).status, 200, "its link goes on: Dana can open Board");
  // Asked again, it is where the rows say it went.
  const again = await dana(`/files/${plan.id}/move`, to(BOARD.id));
  assert.deepEqual([again.status, again.json.file.space], [200, BOARD.id]);
  // To Library, into a folder; and back to a My files.
  const toLibrary = await board(`/files/${plan.id}/move`, to("", BRAND.id));
  assert.deepEqual([toLibrary.status, toLibrary.json.file.space, toLibrary.json.file.folder], [200, "", BRAND.id]);
  assert.equal((await alice(`/files/${plan.id}`)).json.file.name, "plan.txt", "everyone has it now");
  const home = await driveAs(DANA.token)(`/files/${plan.id}/move`, to(hers));
  assert.deepEqual([home.status, home.json.file.space], [200, hers]);
  assert.equal((await alice(`/files/${plan.id}`)).status, 404);

  // A folder, with everything live beneath it. What was deleted from it stays where it was deleted.
  const kit = await mkdir(dana, "", "Kit");
  const parts = await mkdir(dana, kit.id, "Parts");
  const k1 = await putFile(dana, kit.id, "k1.txt", "k1");
  const k2 = await putFile(dana, parts.id, "k2.txt", "k2!");
  const k3 = await putFile(dana, parts.id, "k3.txt", "gone");
  assert.equal((await dana(`/files/${k3.id}`, { method: "DELETE" })).status, 200);
  const [s2, m2] = [sectionCounts(STUDIO.id), sectionCounts(hers)];
  assert.equal((await mkdir(mine, "", "kit")).name, "kit");
  const clash = await dana(`/folders/${kit.id}/move`, to(hers));
  assert.deepEqual([clash.status, clash.json], [409, { error: "A folder named kit is already in My files.", code: "exists" }]);
  const inHers = (await mine("/folders")).json.folders.find((f) => f.name === "kit");
  const went = await dana(`/folders/${kit.id}/move`, to(hers, inHers.id));
  assert.equal(went.status, 200, went.text);
  assert.deepEqual([went.json.folder.id, went.json.folder.parent, went.json.folder.name], [kit.id, inHers.id, "Kit"]);
  assert.deepEqual((await mine("/folders")).json.folders.map((f) => [f.name, f.parent]).sort(), [["Kit", inHers.id], ["Parts", kit.id], ["kit", ""]].sort());
  assert.deepEqual((await mine(`/list?folder=${parts.id}`)).json.files.map((f) => [f.id, f.space]), [[k2.id, hers]]);
  assert.deepEqual((await mine(`/list?folder=${kit.id}`)).json.files.map((f) => f.id), [k1.id]);
  assert.deepEqual(sectionCounts(STUDIO.id), { bytes: s2.bytes - 5, files: s2.files - 2 });
  assert.deepEqual(sectionCounts(hers), { bytes: m2.bytes + 5, files: m2.files + 2 });
  assert.equal((await dana("/folders")).json.folders.some((f) => f.id === kit.id || f.id === parts.id), false);
  assert.deepEqual((await dana(`/folders/${kit.id}/move`, to(hers, inHers.id))).json.folder.id, kit.id, "asked again: where it is");
  // The deleted file is still Studio's, and its restore lands at Studio's top: its folders left.
  assert.deepEqual((await dana("/deleted")).json.files.map((f) => f.id), [k3.id]);
  const back = await dana(`/files/${k3.id}/restore`, { method: "POST" });
  assert.deepEqual([back.status, back.json.file.folder, back.json.file.space], [200, "", STUDIO.id]);
  assert.equal((await dana("/folders/g-000000000000/move", to(hers))).status, 404);

  // An agent moves by path, and is told who sees it where it went.
  const bot = agentDriveAs(DANA_BOT);
  const mv = (from, dest, more = {}) => bot("/move", { method: "POST", body: { from, to: dest, ...more } });
  const dry = await mv("My files/plan.txt", "Board/", { dryRun: true });
  assert.deepEqual([dry.status, dry.json], [200, { kind: "file", from: "My files/plan.txt", to: "Board/plan.txt", nowSeenBy: ["Dana", SHERIN.name].sort((a, b) => a.localeCompare(b)), dryRun: true }]);
  assert.equal(db.value("SELECT space_id FROM drive_files WHERE id = ?", plan.id), hers);
  const toBoard = await mv("My files/plan.txt", "Board/the plan.txt");
  assert.deepEqual([toBoard.status, toBoard.json.to, toBoard.json.nowSeenBy.length], [200, "Board/the plan.txt", 2]);
  assert.deepEqual((await mv("My files/plan.txt", "Board/the plan.txt", {})).status, 404);
  const sent = await bot("/move", { method: "POST", body: { from: "My files/plan.txt", to: "Board/the plan.txt" }, headers: sentAgainHeader });
  assert.deepEqual([sent.status, sent.json.to], [200, "Board/the plan.txt"], "sent again: the move it made");
  assert.deepEqual((await mv("Board/the plan.txt", "Library/Brand/")).json, { kind: "file", from: "Board/the plan.txt", to: "Library/Brand/the plan.txt", nowSeenBy: "everyone" });
  assert.deepEqual((await mv("Library/Brand/the plan.txt", "My files/kit/")).json.nowSeenBy, ["Dana"]);
  const folder = await mv("My files/kit/Kit", "Studio/");
  assert.deepEqual([folder.status, folder.json], [200, { kind: "folder", from: "My files/kit/Kit", to: "Studio/Kit", nowSeenBy: ["Dana", "Eli"] }]);
  assert.deepEqual((await bot("/ls?dir=Studio/Kit&deep=1")).json.files.map((f) => f.path).sort(), ["Studio/Kit/Parts/k2.txt", "Studio/Kit/k1.txt"]);
  const full = await mv("My files/kit/the plan.txt", "Studio/Kit/k1.txt");
  assert.deepEqual([full.status, full.json.code], [409, "exists"]);
});

await test("drive: a link for another tool — an address that hands one version to whoever has it, with no sign-in, for 24 hours unless said and 72 at most; revoked by anyone in the section; gone with its time, its file's delete or its maker's access; listed by who made it and never by its address", async () => {
  const guide = await putFile(owner, BRAND.id, "press kit.pdf", "kit, first");
  assert.equal((await drivePut(owner, { file: guide.id }, bytesOf("kit, second"))).status, 200);
  const links = (body, ask = owner, headers = {}) => ask(`/files/${guide.id}/links`, { method: "POST", body, headers });
  const open = (link, { method = "GET", headers = {}, query = "" } = {}) => call(new URL(link.url).pathname + query, { method, device: null, headers });

  const made = await links({ kind: "download" });
  assert.equal(made.status, 201, made.text);
  const link = made.json.link;
  assert.deepEqual(Object.keys(link).sort(), ["at", "by", "file", "id", "kind", "until", "url", "version"]);
  assert.deepEqual([link.kind, link.file, link.version, link.by, link.until - link.at], ["download", guide.id, 2, SHERIN.memberId, 24 * HOUR]);
  assert.match(link.id, /^k-[a-f0-9]{8}$/);
  assert.match(link.url, /^https:\/\/notes\.example\.com\/api\/drive\/open\/[A-Za-z0-9_-]{43}\/press%20kit\.pdf$/);
  const secret = link.url.split("/").at(-2);
  assert.deepEqual(db.rows("SELECT hash, kind, n FROM drive_links WHERE id = ?", link.id), [{ hash: sha256(secret), kind: "download", n: 2 }], "D1 holds its hash, never the secret");
  assert.ok(!JSON.stringify(db.rows("SELECT * FROM drive_links")).includes(secret));

  // No bearer: whoever has the address has the bytes.
  const got = await open(link);
  assert.equal(got.status, 200);
  assert.ok(sameBytes(got.bytes, bytesOf("kit, second")));
  assert.deepEqual([got.headers.get("cache-control"), got.headers.get("accept-ranges"), got.headers.get("x-content-type-options")], ["private, no-store", "bytes", "nosniff"]);
  assert.match(got.headers.get("content-disposition"), /^inline; /);
  assert.match((await open(link, { query: "?dl=1" })).headers.get("content-disposition"), /^attachment; /);
  const head = await open(link, { method: "HEAD" });
  assert.deepEqual([head.status, head.bytes.length, head.headers.get("content-length")], [200, 0, "11"]);
  const range = await open(link, { headers: { range: "bytes=5-10" } });
  assert.deepEqual([range.status, new TextDecoder().decode(range.bytes), range.headers.get("content-range")], [206, "second", "bytes 5-10/11"]);
  assert.equal((await open(link, { method: "POST" })).status, 405);
  for (const p of [`/api/drive/open/${"A".repeat(43)}/press%20kit.pdf`, "/api/drive/open/short/x.txt", `/api/drive/open/${secret}`]) {
    assert.ok([401, 404].includes((await call(p, { device: null })).status), p);
  }
  assert.equal((await call(`/api/drive/open/${"A".repeat(43)}/x.txt`, { device: null })).status, 404);

  // A version, and how long: one version always, whatever is uploaded after.
  const first = (await links({ kind: "download", version: 1, hours: 72 })).json.link;
  assert.deepEqual([first.version, first.until - first.at], [1, 72 * HOUR]);
  assert.equal((await drivePut(owner, { file: guide.id }, bytesOf("kit, third"))).status, 200);
  assert.ok(sameBytes((await open(first)).bytes, bytesOf("kit, first")));
  assert.ok(sameBytes((await open(link)).bytes, bytesOf("kit, second")));
  for (const body of [{ kind: "download", hours: 73 }, { kind: "download", hours: 0 }, { kind: "download", hours: 1.5 }, { kind: "download", hours: "24" }]) {
    const res = await links(body);
    assert.deepEqual([res.status, res.json.error], [400, "A download link lasts 1 to 72 hours."], JSON.stringify(body));
  }
  for (const kind of ["share", undefined, "public"]) {
    const res = await links({ kind });
    assert.deepEqual([res.status, res.json.error], [400, 'A link is of kind "download" or "view".']);
  }
  assert.equal((await links({ kind: "download", version: 9 })).status, 404);
  assert.equal((await owner("/files/d-000000000000/links", { method: "POST", body: { kind: "download" } })).status, 404);
  assert.equal((await owner(`/files/${guide.id}/links`)).status, 405);

  // A `view` link is an app's own player's: shorter, and listed nowhere.
  const view = (await links({ kind: "view", hours: 72 }, alice)).json.link;
  assert.deepEqual([view.kind, view.version, view.until - view.at, view.by], ["view", 3, 6 * HOUR, ALICE.id]);
  assert.equal((await open(view)).status, 200);
  // Everyone who can open the section sees the download links, their makers, and no address.
  const listed = (await alice(`/files/${guide.id}`)).json.links;
  assert.deepEqual(listed, [link, first].map(({ url: _url, ...rest }) => rest));
  const info = (await agentDriveAs(READER_BOT)(`/info?path=${encodeURIComponent("Library/Brand/press kit.pdf")}`)).json;
  assert.deepEqual(info.links.map((l) => l.id), [link.id, first.id]);

  // Revoked, by anyone in the section: one answer however often it is asked.
  assert.equal((await alice(`/links/${link.id}`, { method: "DELETE" })).status, 204);
  assert.equal((await owner(`/links/${link.id}`, { method: "DELETE" })).status, 204);
  assert.equal((await open(link)).status, 404);
  assert.deepEqual((await owner(`/files/${guide.id}`)).json.links.map((l) => l.id), [first.id]);
  assert.equal((await owner("/links/k-00000000", { method: "DELETE" })).status, 404);
  assert.equal((await owner("/links/nope", { method: "DELETE" })).status, 404);
  assert.equal((await driveIn(DANA.token, STUDIO.id)(`/links/${first.id}`, { method: "DELETE" })).status, 404, "another section's link");
  assert.equal((await owner(`/links/${first.id}`)).status, 405);
  // Sent again: the link it made a moment ago, whose address nobody was told, is revoked with the new one made.
  const lost = (await links({ kind: "download", version: 2 })).json.link;
  const kept = (await links({ kind: "download", version: 2 }, owner, sentAgainHeader)).json.link;
  assert.deepEqual([(await open(lost)).status, (await open(kept)).status], [404, 200]);
  assert.deepEqual((await owner(`/files/${guide.id}`)).json.links.map((l) => l.id), [first.id, kept.id]);

  // Its file in Recently deleted: not served, and back with the file.
  assert.equal((await owner(`/files/${guide.id}`, { method: "DELETE" })).status, 200);
  assert.equal((await open(first)).status, 404);
  assert.equal((await links({ kind: "download" })).status, 404, "none is made for a deleted file");
  assert.equal((await owner(`/files/${guide.id}/restore`, { method: "POST" })).status, 200);
  assert.equal((await open(first)).status, 200);
  // Past its time: not served, not listed, nothing left to revoke.
  db.run("UPDATE drive_links SET until = ? WHERE id = ?", Date.now() - 1, first.id);
  assert.equal((await open(first)).status, 404);
  assert.deepEqual((await owner(`/files/${guide.id}`)).json.links.map((l) => l.id), [kept.id]);
  assert.equal((await owner(`/links/${first.id}`, { method: "DELETE" })).status, 404);

  // Its maker's access: Eli's link to a Studio file stops with his place in Studio.
  const dana = driveIn(DANA.token, STUDIO.id);
  const brief = await putFile(dana, "", "for the printer.txt", "print this");
  const elis = (await driveIn(ELI.token, STUDIO.id)(`/files/${brief.id}/links`, { method: "POST", body: { kind: "download" } })).json.link;
  const danas = (await dana(`/files/${brief.id}/links`, { method: "POST", body: { kind: "download" } })).json.link;
  assert.equal((await open(elis)).status, 200);
  assert.equal((await call(`/api/spaces/${STUDIO.id}/members/${ELI.member.id}`, { method: "DELETE", token: DANA.token, device: "d-dana" })).status, 204);
  assert.deepEqual([(await open(elis)).status, (await open(danas)).status], [404, 200]);
  assert.equal((await call(`/api/spaces/${STUDIO.id}/members/${ELI.member.id}`, { method: "PUT", token: DANA.token, device: "d-dana" })).status < 300, true);
  assert.equal((await open(elis)).status, 200, "back in, it is his link again");
  // Somebody removed from the workspace: their links are revoked and what they had seen is forgotten.
  const finn = await joinAs("finn@example.com", "Finn", "FFFFFFFFFFFFFFFFFFF2", "d-finn");
  const finns = (await driveAs(finn.token)(`/files/${guide.id}/links`, { method: "POST", body: { kind: "download" }, device: "d-finn" })).json.link;
  assert.equal((await driveAs(finn.token)("/seen", { method: "POST", body: { file: guide.id, version: 3 }, device: "d-finn" })).status, 204);
  assert.equal(db.value("SELECT COUNT(*) FROM drive_seen WHERE member_id = ?", finn.member.id), 1);
  assert.equal((await call(`/api/auth/members/${finn.member.id}`, { method: "DELETE", token: OWNER })).status, 204);
  assert.equal((await open(finns)).status, 404);
  assert.notEqual(db.value("SELECT revoked_at FROM drive_links WHERE id = ?", finns.id), null);
  assert.equal(db.value("SELECT COUNT(*) FROM drive_seen WHERE member_id = ?", finn.member.id), 0);

  // An agent makes download links by path, and removes one by its id.
  const bot = agentDriveAs(DRIVE_BOT);
  const path = "Library/Brand/press kit.pdf";
  const mine = await bot("/link", { method: "POST", body: { path, hours: 2, version: 1 } });
  assert.equal(mine.status, 201, mine.text);
  assert.deepEqual([mine.json.link.path, mine.json.link.kind, mine.json.link.version, mine.json.link.by, mine.json.link.byName, mine.json.link.until - mine.json.link.at], [path, "download", 1, DRIVE_BOT.id, "Drive bot", 2 * HOUR]);
  assert.ok(sameBytes((await open(mine.json.link)).bytes, bytesOf("kit, first")));
  assert.equal((await agentDriveAs(READER_BOT)("/link", { method: "POST", body: { path } })).status, 201, "a link hands out what `read` reads");
  const noVersion = await bot("/link", { method: "POST", body: { path, version: 9 } });
  assert.deepEqual([noVersion.status, noVersion.json.error], [404, `${path} has no version 9. Its newest is version 3.`]);
  assert.equal((await bot("/link", { method: "POST", body: { path, hours: 100 } })).status, 400);
  const q = `/link?path=${encodeURIComponent(path)}&id=`;
  assert.deepEqual((await bot(`${q}${mine.json.link.id}&dry=1`, { method: "DELETE" })).json, { removed: mine.json.link.id, path, dryRun: true });
  assert.equal((await open(mine.json.link)).status, 200, "a dry run revokes nothing");
  assert.deepEqual((await bot(`${q}${mine.json.link.id}`, { method: "DELETE" })).json, { removed: mine.json.link.id, path });
  assert.equal((await open(mine.json.link)).status, 404);
  const none = await bot(`${q}k-00000000`, { method: "DELETE" });
  assert.deepEqual([none.status, none.json.error], [404, `${path} has no download link k-00000000 that still works. doklin drive info lists the ones it has.`]);
  assert.equal((await bot(`/link?path=${encodeURIComponent("Library/Brand/hero.png")}&id=${kept.id}`, { method: "DELETE" })).status, 404, "another file's link");
});

await test("drive: what the Drive takes is the superadmin's to set — `limits.drive` wherever limits are answered, PUT /api/settings/drive within its bounds, and an upload refused by the numbers as they are now", async () => {
  const drive = async (token = OWNER) => (await call("/api/meta", { token })).json.limits.drive;
  assert.deepEqual(await drive(), DRIVE_DEFAULTS);
  const put = (body, token = OWNER) => call("/api/settings/drive", { method: "PUT", token, body });

  // The superadmin's alone.
  const member = await put({ capBytes: 2_000_000_000 }, MEMBER);
  assert.deepEqual([member.status, member.json.error], [403, "only the workspace's superadmin can do that"]);
  assert.equal((await call("/api/settings/drive", { method: "PUT", token: DRIVE_BOT.token, device: null, body: { capBytes: 2_000_000_000 } })).status, 403);
  assert.equal((await call("/api/settings/drive", { token: OWNER })).status, 405);
  // Within bounds, each said in a sentence.
  const between = "The largest file the Drive takes is set between 50 MB and 500 GB, in bytes.";
  const atLeast = "The Drive holds at least 1 GB: set its limit to that or more, in bytes.";
  for (const [body, error] of [
    [{}, "Say maxFileBytes, capBytes or both, in bytes."],
    [{ maxFileBytes: 49_999_999 }, between],
    [{ maxFileBytes: 500_000_000_001 }, between],
    [{ maxFileBytes: "60000000" }, between],
    [{ maxFileBytes: 60_000_000.5 }, between],
    [{ capBytes: 999_999_999 }, atLeast],
    [{ capBytes: null }, atLeast],
    [{ maxFileBytes: 60_000_000, capBytes: 5 }, atLeast],
  ]) {
    const res = await put(body);
    assert.deepEqual([res.status, res.json], [400, { error }], JSON.stringify(body));
  }
  assert.deepEqual(await drive(), DRIVE_DEFAULTS, "a refused pair sets neither");

  const set = await put({ maxFileBytes: 60_000_000 });
  assert.equal(set.status, 200, set.text);
  const now = { ...DRIVE_DEFAULTS, maxFileBytes: 60_000_000 };
  assert.deepEqual(set.json.limits.drive, now);
  assert.equal(set.json.limits.plan, (await call("/api/meta", { token: OWNER })).json.limits.plan, "the plan is as it was");
  // Everywhere limits are answered.
  assert.deepEqual(await drive(MEMBER), now);
  assert.deepEqual((await call("/api/poll", { token: MEMBER })).json.limits.drive, now);
  assert.deepEqual((await as(DRIVE_BOT)("/api/agent/me")).json.limits.drive, now);
  // An upload meets the number as it is now, for a person and for an agent.
  const large = await owner("/uploads", { method: "POST", body: { folder: BRAND.id, name: "reel.mov", size: 60_000_001 } });
  assert.deepEqual([large.status, large.json], [413, {
    error: `reel.mov is 60 MB. The largest file this workspace's Drive takes is 60 MB; its superadmin, ${SHERIN.name}, can change that.`,
    code: "too_large",
    size: 60_000_001,
    maxFileBytes: 60_000_000,
  }]);
  const agents = await agentDriveAs(DRIVE_BOT)("/uploads", { method: "POST", body: { path: "Library/Brand/reel.mov", size: 70_000_000 } });
  assert.deepEqual([agents.status, agents.json.code, agents.json.maxFileBytes], [413, "too_large", 60_000_000]);
  const fits = await owner("/uploads", { method: "POST", body: { folder: BRAND.id, name: "reel.mov", size: 60_000_000 } });
  assert.deepEqual([fits.status, fits.json.upload.parts], [201, 2]);
  await owner(`/uploads/${fits.json.upload.id}`, { method: "DELETE" });

  // The cap, both at once; one below what is stored is taken, and uploads wait.
  const both = await put({ maxFileBytes: 50_000_000, capBytes: 1_000_000_000 });
  assert.deepEqual(both.json.limits.drive, { maxFileBytes: 50_000_000, capBytes: 1_000_000_000, partBytes: 50_000_000 });
  const used = usedNow();
  const librarys = sectionCounts("").bytes;
  db.run("UPDATE drive_sections SET bytes = bytes + ? WHERE space_id = ''", 1_200_000_000 - used);
  const full = await driveIn(DANA.token, STUDIO.id)("/uploads", { method: "POST", body: { folder: "", name: "one more.txt", size: 10 } });
  assert.deepEqual([full.status, full.json], [413, {
    error: `This workspace's Drive is full: it holds 1.2 GB of 1 GB. Its superadmin, ${SHERIN.name}, can raise the limit, and files in Recently deleted still count.`,
    code: "full",
    used: 1_200_000_000,
    capBytes: 1_000_000_000,
  }], "every section's Drive counts against the one cap");
  assert.equal((await put({ capBytes: 2_000_000_000 })).status, 200);
  assert.equal((await driveIn(DANA.token, STUDIO.id)("/uploads", { method: "POST", body: { folder: "", name: "one more.txt", size: 10, sha256: hashOf("x") } })).status, 201);
  db.run("UPDATE drive_sections SET bytes = ? WHERE space_id = ''", librarys);
  db.run("DELETE FROM drive_uploads WHERE name = 'one more.txt'");
  for (const id of fake.uploads.keys()) fake.uploads.delete(id);

  // A value in `settings` nobody could have set is the default.
  db.run("UPDATE settings SET value = 'lots' WHERE key = 'drive.cap'");
  assert.equal((await drive()).capBytes, DRIVE_DEFAULTS.capBytes);
  assert.equal((await put({ maxFileBytes: DRIVE_DEFAULTS.maxFileBytes, capBytes: DRIVE_DEFAULTS.capBytes })).status, 200);
  assert.deepEqual(await drive(), DRIVE_DEFAULTS);
});

await test("drive: the storage view is the superadmin's — what the Drive holds against its cap, by state, by section and by who uploaded; everybody's My files are one line, and a private library the superadmin is not in is one number with no name, no count and no people", async () => {
  for (const token of [MEMBER, DANA.token]) {
    const res = await call("/api/drive/storage", { token });
    assert.deepEqual([res.status, res.json.error], [403, "only the workspace's superadmin can do that"]);
  }
  assert.equal((await call("/api/drive/storage", { token: DRIVE_BOT.token, device: null })).status, 403);
  assert.equal((await call("/api/drive/storage", { method: "POST", token: OWNER, body: {} })).status, 405);

  // Something of each state in Board, which Sherin is in: a current version, an older one, a deleted file.
  const board = driveIn(OWNER, BOARD.id);
  const paper = await putFile(board, "", "paper.txt", "older");
  assert.equal((await drivePut(board, { file: paper.id }, bytesOf("current!"))).status, 200);
  const binned = await putFile(board, "", "binned.txt", "deleted..");
  assert.equal((await board(`/files/${binned.id}`, { method: "DELETE" })).status, 200);

  const res = await call("/api/drive/storage", { token: OWNER });
  assert.equal(res.status, 200, res.text);
  const view = res.json;
  assert.deepEqual(Object.keys(view).sort(), ["capBytes", "hidden", "myFiles", "people", "sections", "states", "used"]);
  const sum = (where, ...args) => db.value(`SELECT COALESCE(SUM(bytes), 0) FROM drive_sections WHERE ${where}`, ...args);
  const count = (where, ...args) => db.value(`SELECT COALESCE(SUM(files), 0) FROM drive_sections WHERE ${where}`, ...args);
  assert.equal(view.used, usedNow());
  assert.equal(view.capBytes, DRIVE_DEFAULTS.capBytes);
  // The sections named: Library, and the private libraries the superadmin is in.
  const mine = db.rows("SELECT s.id, s.name FROM spaces s JOIN space_members m ON m.space_id = s.id WHERE s.kind = 'team' AND m.member_id = ? AND s.id IN (SELECT space_id FROM drive_sections)", SHERIN.memberId);
  assert.ok(mine.some((s) => s.id === BOARD.id) && !mine.some((s) => s.id === STUDIO.id));
  assert.deepEqual(view.sections[0], { space: "", kind: "library", name: "Library", bytes: sum("space_id = ''"), files: count("space_id = ''") });
  assert.deepEqual(
    view.sections.slice(1).map((s) => [s.space, s.kind, s.name, s.bytes, s.files]).sort(),
    mine.map((s) => [s.id, "team", s.name, sum("space_id = ?", s.id), count("space_id = ?", s.id)]).sort(),
  );
  // Everybody's My files: one line, whose they are unsaid.
  const privates = "space_id IN (SELECT id FROM spaces WHERE kind = 'private')";
  assert.deepEqual(view.myFiles, { bytes: sum(privates), files: count(privates) });
  assert.ok(view.myFiles.bytes > 0);
  // What she is not in: one number.
  const shown = view.sections.reduce((n, s) => n + s.bytes, 0) + view.myFiles.bytes;
  assert.deepEqual(view.hidden, { bytes: view.used - shown });
  assert.ok(view.hidden.bytes >= sectionCounts(STUDIO.id).bytes && sectionCounts(STUDIO.id).bytes > 0);
  assert.ok(!res.text.includes(STUDIO.id) && !res.text.includes("Studio"), "neither its id nor its name");
  // The split by state and by uploader covers everything but that.
  assert.equal(view.states.current + view.states.older + view.states.deleted, shown);
  assert.ok(view.states.older >= 5 && view.states.deleted >= 9 && view.states.current >= 8);
  assert.equal(view.people.reduce((n, p) => n + p.bytes, 0), shown);
  assert.ok(view.people.every((p, i) => i === 0 || view.people[i - 1].bytes >= p.bytes), "largest first");
  const elisOwn = db.value("SELECT COALESCE(SUM(bytes), 0) FROM drive_versions WHERE by_id = ? AND space_id <> ?", ELI.member.id, STUDIO.id);
  assert.equal(view.people.find((p) => p.id === ELI.member.id)?.bytes ?? 0, elisOwn, "what Eli put in Studio is not told");
  // Make current names an older version's bytes again: they are current, and counted once.
  const older = view.states.older;
  assert.equal((await board(`/files/${paper.id}/current`, { method: "POST", body: { version: 1, ifRev: 2 } })).status, 200);
  const after = (await call("/api/drive/storage", { token: OWNER })).json;
  assert.deepEqual([after.used, after.states.older - older, after.states.current - view.states.current], [view.used, 8 - 5, 5 - 8]);
});

await test("drive: the daily sweep removes what was deleted thirty days ago — a file once every version of it is that old, a folder with what its delete took; bucket first, rows after, the section's bytes down; uploads nobody touched are dropped, links past their time forgotten, and a key the bucket refuses is kept and tried again", async () => {
  const dana = driveIn(DANA.token, STUDIO.id);
  const eli = driveIn(ELI.token, STUDIO.id);
  const rowsOf = (file) => ["drive_files", "drive_versions", "drive_seen", "drive_links"].map((t) => db.value(`SELECT COUNT(*) FROM ${t} WHERE ${t === "drive_files" ? "id" : "file"} = ?`, file));
  const keyOf = (file, n) => `drive/${storedOf(file, n)}`;

  // old.txt: two uploads, and Make current naming the first one's bytes again; opened, and linked.
  const old = await putFile(dana, "", "old.txt", "old one");
  assert.equal((await drivePut(dana, { file: old.id }, bytesOf("old two!"))).status, 200);
  assert.equal((await dana(`/files/${old.id}/current`, { method: "POST", body: { version: 1, ifRev: 2 } })).status, 200);
  assert.equal((await eli("/seen", { method: "POST", body: { file: old.id, version: 3 } })).status, 204);
  assert.equal((await dana(`/files/${old.id}/links`, { method: "POST", body: { kind: "download" } })).status, 201);
  const oldKeys = [keyOf(old.id, 1), keyOf(old.id, 2)];
  assert.equal(keyOf(old.id, 3), oldKeys[0]);
  // young.txt: its newest version is not thirty days old.
  const young = await putFile(dana, "", "young.txt", "young 1");
  assert.equal((await drivePut(dana, { file: young.id }, bytesOf("young two"))).status, 200);
  const youngKeys = [keyOf(young.id, 1), keyOf(young.id, 2)];
  // A folder with a folder in it, a file in each.
  const bin = await mkdir(dana, "", "Bin");
  const inner = await mkdir(dana, bin.id, "Inner");
  const b1 = await putFile(dana, bin.id, "b1.txt", "b1");
  const b2 = await putFile(dana, inner.id, "b2.txt", "b2!");
  const binKeys = [keyOf(b1.id, 1), keyOf(b2.id, 1)];
  const fresh = await putFile(dana, "", "fresh.txt", "deleted today");
  const kept = await putFile(dana, "", "kept.txt", "never deleted");
  for (const id of [old.id, young.id, fresh.id]) assert.equal((await dana(`/files/${id}`, { method: "DELETE" })).status, 200);
  assert.equal((await dana(`/folders/${bin.id}`, { method: "DELETE" })).status, 200);

  // Nothing is thirty days old: a run takes nothing of these.
  await dailyRun();
  const counts = sectionCounts(STUDIO.id);
  for (const key of [...oldKeys, ...youngKeys, ...binKeys]) assert.ok(fake.store.has(key), key);
  assert.deepEqual(rowsOf(old.id), [1, 3, 2, 1]);

  // Thirty-one days on — but young.txt's second version is twenty-nine days old.
  ageDeleted(STUDIO.id, 31 * DAY);
  db.run("UPDATE drive_files SET deleted_at = deleted_at + ? WHERE id = ?", 31 * DAY, fresh.id);
  db.run("UPDATE drive_versions SET at = ? WHERE file = ? AND n = 2", Date.now() - 29 * DAY, young.id);
  await dailyRun();
  assert.deepEqual(rowsOf(old.id), [0, 0, 0, 0], "its rows, its versions, who had seen it and its links");
  for (const key of [...oldKeys, ...binKeys]) assert.ok(!fake.store.has(key), `${key} is out of the bucket`);
  assert.equal(db.value("SELECT COUNT(*) FROM drive_folders WHERE id IN (?, ?)", bin.id, inner.id), 0, "the folder and the one its delete took");
  assert.equal(db.value("SELECT COUNT(*) FROM drive_files WHERE id IN (?, ?)", b1.id, b2.id), 0);
  assert.deepEqual(sectionCounts(STUDIO.id), { bytes: counts.bytes - (7 + 8 + 2 + 3), files: counts.files - 3 });
  // What stays: a version younger than that keeps its whole file, and a delete of today.
  assert.deepEqual(rowsOf(young.id).slice(0, 2), [1, 2]);
  for (const key of youngKeys) assert.ok(fake.store.has(key));
  assert.deepEqual((await dana("/deleted")).json.files.map((f) => f.id).sort(), [fresh.id, young.id].sort());
  assert.equal((await dana(`/files/${kept.id}`)).status, 200);
  assert.equal((await dana(`/files/${old.id}`)).status, 404);
  assert.equal(db.value("SELECT COUNT(*) FROM drive_leftovers"), 0);
  // Two days on its newest version is that old too.
  db.run("UPDATE drive_versions SET at = at - ? WHERE file = ?", 2 * DAY, young.id);
  await dailyRun();
  assert.deepEqual([rowsOf(young.id).slice(0, 2), youngKeys.some((k) => fake.store.has(k))], [[0, 0], false]);

  // A bucket lock the worker cannot see: the rows go, the key is noted, and every run tries it again.
  const locked = await putFile(dana, "", "locked.txt", "under a lock");
  const lockedKey = keyOf(locked.id, 1);
  assert.equal((await dana(`/files/${locked.id}`, { method: "DELETE" })).status, 200);
  ageDeleted(STUDIO.id, 31 * DAY);
  db.run("UPDATE drive_files SET deleted_at = deleted_at + ? WHERE id = ?", 31 * DAY, fresh.id);
  fake.locked = (key) => key === lockedKey;
  try {
    for (const refusesAll of [true, false]) {
      fake.lockRefusesAll = refusesAll;
      await dailyRun();
      assert.equal(db.value("SELECT COUNT(*) FROM drive_files WHERE id = ?", locked.id), 0);
      assert.deepEqual(db.rows("SELECT key FROM drive_leftovers").map((r) => r.key).filter((k) => k.startsWith("drive/")), [lockedKey]);
      assert.ok(fake.store.has(lockedKey));
    }
  } finally {
    fake.locked = null;
    fake.lockRefusesAll = false;
  }
  await dailyRun();
  assert.deepEqual([db.value("SELECT COUNT(*) FROM drive_leftovers"), fake.store.has(lockedKey)], [0, false], "once the lock lets go");

  // Uploads: one nobody touched for two days is dropped with R2's own; a finished one's row goes a day on.
  const start = async (name) => (await dana("/uploads", { method: "POST", body: { folder: "", name, size: 3 } })).json.upload;
  const [stale, recent] = [await start("stale.txt"), await start("recent.txt")];
  await sendParts(dana, stale, bytesOf("abc"));
  db.run("UPDATE drive_uploads SET touched_at = touched_at - ? WHERE id = ?", 2 * DAY + 1000, stale.id);
  db.run("UPDATE drive_uploads SET touched_at = touched_at - ? WHERE id = ?", DAY, recent.id);
  const done = db.rows("SELECT id FROM drive_uploads WHERE state = 'done' AND space_id = ? ORDER BY id", STUDIO.id).map((r) => r.id);
  assert.ok(done.length >= 2);
  db.run("UPDATE drive_uploads SET touched_at = touched_at - ? WHERE id = ?", DAY + 1000, done[0]);
  const openBefore = fake.uploads.size;
  await dailyRun();
  assert.deepEqual(db.rows("SELECT id FROM drive_uploads WHERE id IN (?, ?) ORDER BY id", stale.id, recent.id), [{ id: recent.id }]);
  assert.equal(db.value("SELECT COUNT(*) FROM drive_parts WHERE upload = ?", stale.id), 0);
  assert.equal(fake.uploads.size, openBefore - 1, "R2's upload is aborted");
  assert.equal((await dana(`/uploads/${stale.id}`)).json.code, "upload_gone");
  assert.equal((await dana(`/uploads/${recent.id}`)).status, 200);
  assert.deepEqual(db.rows("SELECT id FROM drive_uploads WHERE id IN (?, ?)", done[0], done[1]), [{ id: done[1] }]);
  assert.equal((await dana(`/uploads/${recent.id}`, { method: "DELETE" })).status, 204);

  // Links: a row goes when its time is up, revoked or not; never before.
  const make = async () => (await dana(`/files/${kept.id}/links`, { method: "POST", body: { kind: "download" } })).json.link;
  const [over, revoked, live] = [await make(), await make(), await make()];
  db.run("UPDATE drive_links SET until = ? WHERE id = ?", Date.now() - 1000, over.id);
  assert.equal((await dana(`/links/${revoked.id}`, { method: "DELETE" })).status, 204);
  await dailyRun();
  assert.deepEqual(db.rows("SELECT id FROM drive_links WHERE id IN (?, ?, ?) ORDER BY at, id", over.id, revoked.id, live.id).map((r) => r.id).sort(), [revoked.id, live.id].sort());
});

await test("drive: a run of the sweep asks the bucket at most 16 times for the Drive (with the documents' 28, under Workers Free's 50) — each duty leaves the next a call or two, and a purge too big for one run goes on with the next", async () => {
  const at = Date.now() - 40 * DAY;
  const sections = Array.from({ length: 14 }, (_, i) => `s-7700${String(i).padStart(4, "0")}`);
  const objects = [];
  sections.forEach((space, i) => {
    const [file, version] = [`d-7700${String(i).padStart(8, "0")}`, `v-7700${String(i).padStart(12, "0")}`];
    db.run("INSERT INTO drive_sections (space_id, bytes, files) VALUES (?, 3, 1)", space);
    db.run(
      `INSERT INTO drive_files (space_id, id, folder, name, name_key, ext, n, version_id, size, sha256, by_id, at, created_by, created_at, placed_by, placed_at, deleted_at, deleted_by, deleted_with)
       VALUES (?, ?, '', 'x.txt', 'x.txt', 'txt', 1, ?, 3, ?, 'm-x', ?, 'm-x', ?, 'm-x', ?, ?, 'm-x', '')`,
      space, file, version, hashOf("xyz"), at, at, at, at,
    );
    db.run("INSERT INTO drive_versions (space_id, file, n, id, size, sha256, stored, bytes, by_id, at) VALUES (?, ?, 1, ?, 3, ?, ?, 3, 'm-x', ?)", space, file, version, hashOf("xyz"), `${file}/${version}`, at);
    objects.push(`drive/${file}/${version}`);
  });
  for (const key of objects) await fake.put(key, "xyz");
  // …and nine uploads nobody came back to.
  const opened = fake.uploads.size;
  for (let i = 0; i < 9; i += 1) assert.equal((await owner("/uploads", { method: "POST", body: { folder: BRAND.id, name: `left ${i}.txt`, size: 3 } })).status, 201);
  db.run("UPDATE drive_uploads SET touched_at = touched_at - ? WHERE name LIKE 'left %'", 5 * DAY);

  const real = fake.delete;
  let removals = 0;
  fake.delete = (keys) => {
    if ([keys].flat().some((key) => key.startsWith("drive"))) removals += 1;
    return real.call(fake, keys);
  };
  const runs = [];
  try {
    for (let run = 0; run < 6 && (db.value("SELECT COUNT(*) FROM drive_files WHERE id LIKE 'd-7700%'") > 0 || fake.uploads.size > opened); run += 1) {
      removals = 0;
      fake.calls.length = 0;
      await dailyRun();
      runs.push({ calls: removals + fake.calls.filter((c) => c === "abort").length, files: db.value("SELECT COUNT(*) FROM drive_files WHERE id LIKE 'd-7700%'"), uploads: fake.uploads.size - opened });
    }
  } finally {
    fake.delete = real;
  }
  assert.ok(runs.every((r) => r.calls <= 16), JSON.stringify(runs));
  assert.deepEqual(runs[0], { calls: 14, files: 4, uploads: 5 }, "the purge stops with six calls left, the uploads with two");
  assert.deepEqual(runs.at(-1), { calls: runs.at(-1).calls, files: 0, uploads: 0 });
  assert.equal(runs.length, 2, JSON.stringify(runs));
  assert.equal(objects.some((key) => fake.store.has(key)), false);
  assert.equal(db.value("SELECT COUNT(*) FROM drive_uploads WHERE name LIKE 'left %'"), 0);
  assert.deepEqual(db.rows("SELECT DISTINCT bytes, files FROM drive_sections WHERE space_id LIKE 's-7700%'"), [{ bytes: 0, files: 0 }]);
  db.run("DELETE FROM drive_sections WHERE space_id LIKE 's-7700%'");
});

await test("sweep: a run at its worst makes at most 50 queries to D1, documents' and Drive's together, in an isolate that has not checked the schema yet — each duty stops with what it may use spent, and the next runs finish it", async () => {
  const ago = (ms) => Date.now() - ms;
  const marks = (ids) => ids.map(() => "?").join(", ");
  // Nothing else is over when it starts.
  const pending = () =>
    db.value("SELECT COUNT(*) FROM spaces WHERE deleted_at < ?", ago(30 * DAY)) +
    db.value("SELECT COUNT(*) FROM spaces s JOIN sections c ON c.space_id = s.id WHERE s.kind = 'document' AND s.deleted_at IS NULL AND s.created_at < ? AND c.files = 0", ago(DAY)) +
    db.value("SELECT COUNT(*) FROM drive_leftovers");
  for (let i = 0; i < 20 && pending() > 0; i += 1) await dailyRun();
  assert.equal(pending(), 0);

  // The documents' sweep, past what its caps let one run do: shares deleted
  // thirty-one days ago, each where its section says it sits…
  const over = [];
  for (let i = 0; i < 12; i += 1) {
    const made = await share(MEMBER, { name: `Over ${i}` });
    assert.equal(made.status, 201, made.text);
    over.push(made.json.space.id);
  }
  db.run(`UPDATE spaces SET deleted_at = ? WHERE id IN (${marks(over)})`, ago(31 * DAY), ...over);
  // …shared documents that never got their document…
  const unfilled = [];
  for (let i = 0; i < 12; i += 1) {
    const made = await share(MEMBER, { name: `Never ${i}`, kind: "document" });
    assert.equal(made.status, 201, made.text);
    unfilled.push(made.json.space.id);
  }
  db.run(`UPDATE spaces SET created_at = created_at - ? WHERE id IN (${marks(unfilled)})`, 2 * DAY, ...unfilled);
  const erased = [...over, ...unfilled];
  const mounted = () => db.value(`SELECT COUNT(*) FROM mounts WHERE id IN (${marks(erased)})`, ...erased);
  assert.equal(mounted(), 24, "each where its section says it sits: erasing one is a change to that section too");
  // …and sections whose every copy is old and named: each a list to read.
  const listed = Array.from({ length: 40 }, (_, i) => `s-7800${String(i).padStart(4, "0")}`);
  const copyOf = (id) => `spaces/${id}/blobs/f-kept/${blobHash(id)}`;
  for (const id of listed) {
    layList(id, [["f-kept", "Kept.md", id]]);
    await fake.put(copyOf(id), id);
    fake.store.get(copyOf(id)).uploaded = new Date(ago(2 * DAY));
  }

  // The Drive's, past its sixteen calls: a purge over fourteen sections,
  // uploads nobody came back to, and leftovers, one under a lock.
  const at = ago(40 * DAY);
  const purged = Array.from({ length: 14 }, (_, i) => `s-7900${String(i).padStart(4, "0")}`);
  const objects = [];
  for (const [i, space] of purged.entries()) {
    const [file, version] = [`d-7900${String(i).padStart(8, "0")}`, `v-7900${String(i).padStart(12, "0")}`];
    db.run("INSERT INTO drive_sections (space_id, bytes, files) VALUES (?, 3, 1)", space);
    db.run(
      `INSERT INTO drive_files (space_id, id, folder, name, name_key, ext, n, version_id, size, sha256, by_id, at, created_by, created_at, placed_by, placed_at, deleted_at, deleted_by, deleted_with)
       VALUES (?, ?, '', 'x.txt', 'x.txt', 'txt', 1, ?, 3, ?, 'm-x', ?, 'm-x', ?, 'm-x', ?, ?, 'm-x', '')`,
      space, file, version, hashOf("xyz"), at, at, at, at,
    );
    db.run("INSERT INTO drive_versions (space_id, file, n, id, size, sha256, stored, bytes, by_id, at) VALUES (?, ?, 1, ?, 3, ?, ?, 3, 'm-x', ?)", space, file, version, hashOf("xyz"), `${file}/${version}`, at);
    objects.push(`drive/${file}/${version}`);
    await fake.put(objects.at(-1), "xyz");
  }
  const opened = fake.uploads.size;
  for (let i = 0; i < 9; i += 1) assert.equal((await owner("/uploads", { method: "POST", body: { folder: BRAND.id, name: `worst ${i}.txt`, size: 3 } })).status, 201);
  db.run("UPDATE drive_uploads SET touched_at = touched_at - ? WHERE name LIKE 'worst %'", 5 * DAY);
  const leftovers = ["drive/d-7900leftover/a", "drive/d-7900leftover/b"];
  for (const key of leftovers) {
    await fake.put(key, "x");
    db.run("INSERT INTO drive_leftovers (key, at) VALUES (?, ?)", key, at);
  }
  fake.locked = (key) => key === leftovers[0];
  fake.lockRefusesAll = true;

  /** One run: the queries it made, as D1 counts them — the Drive's from its
   *  purge to the sections' first list, the documents' the rest — and what
   *  it logged. */
  const counted = async (w) => {
    const logged = [];
    const log = console.log;
    console.log = (line) => logged.push(line);
    const billed = db.billed;
    db.trips = [];
    try {
      await w.scheduled({ cron: "17 3 * * *", scheduledTime: Date.now() }, env, { waitUntil() {} });
    } finally {
      console.log = log;
    }
    const trips = db.trips;
    db.trips = null;
    assert.equal(db.billed - billed, trips.length);
    const from = trips.findIndex((t) => t.some((sql) => sql.includes("WITH own(space_id, id)")));
    const lists = trips.findIndex((t, i) => i > from && t.some((sql) => sql.startsWith("SELECT 1 FROM sections")));
    const drive = from < 0 ? 0 : (lists < 0 ? trips.length : lists) - from;
    return { all: trips.length, documents: trips.length - drive, drive, logged };
  };
  const left = () => ({
    shares: db.value(`SELECT COUNT(*) FROM spaces WHERE id IN (${marks(over)})`, ...over),
    unfilled: db.value(`SELECT COUNT(*) FROM spaces WHERE id IN (${marks(unfilled)})`, ...unfilled),
    files: db.value("SELECT COUNT(*) FROM drive_files WHERE id LIKE 'd-7900%'"),
    uploads: fake.uploads.size - opened,
    leftovers: db.value("SELECT COUNT(*) FROM drive_leftovers WHERE key LIKE 'drive/d-7900leftover/%'"),
  });
  const runs = [];
  try {
    runs.push({ ...(await counted(await anotherIsolate("sweep-at-its-worst"))), left: left() });
    fake.locked = null;
    fake.lockRefusesAll = false;
    for (let run = 0; run < 12 && Object.values(left()).some((n) => n > 0); run += 1) runs.push({ ...(await counted(worker)), left: left() });
  } finally {
    fake.locked = null;
    fake.lockRefusesAll = false;
  }
  const said = JSON.stringify(runs.map(({ logged: _l, ...r }) => r));
  assert.ok(runs.every((r) => r.all <= 50), said);
  // The first, in an isolate new to the schema: each duty took what it may, and stopped.
  const [first] = runs;
  assert.equal(first.drive, 15, `the Drive's at most fifteen: ${said}`);
  assert.deepEqual(first.left, { shares: 10, unfilled: 11, files: 4, uploads: 5, leftovers: 2 }, "erasing makes at most twenty: two shares and a document; the Drive's purge ten rounds, then its uploads and its leftovers");
  assert.equal(first.logged.length, 1);
  assert.ok(first.logged[0].includes("; 3 deleted shares erased; Drive: 10 deleted files purged, 4 uploads dropped"), first.logged[0]);
  assert.ok(!first.logged[0].includes("left alone"), "every section it reached, it read the list of");
  // The runs after it finish what it left.
  assert.deepEqual(runs.at(-1).left, { shares: 0, unfilled: 0, files: 0, uploads: 0, leftovers: 0 }, said);
  assert.equal(mounted(), 0, "where each sat is dropped");
  assert.equal(objects.some((key) => fake.store.has(key)), false);

  for (const id of listed) {
    db.run("DELETE FROM files WHERE space_id = ?", id);
    db.run("DELETE FROM sections WHERE space_id = ?", id);
    fake.store.delete(copyOf(id));
  }
  db.run("DELETE FROM drive_sections WHERE space_id LIKE 's-7900%'");
});

await test("drive: erasing a section erases its Drive by its rows — the uploads under way, the objects its versions name, then every row of it; and one whose Drive holds no file holds nothing", async () => {
  const dev = { token: DANA.token, device: "d-dana" };
  const scratch = (await library(DANA.token, { name: "Scratch" }, "d-dana")).json.space;
  const d = driveIn(DANA.token, scratch.id);
  const folder = await mkdir(d, "", "Drafts");
  const one = await putFile(d, folder.id, "one.txt", "one");
  assert.equal((await drivePut(d, { file: one.id }, bytesOf("one, again"))).status, 200);
  const two = await putFile(d, "", "two.txt", "two");
  assert.equal((await d(`/files/${two.id}`, { method: "DELETE" })).status, 200);
  assert.equal((await d(`/files/${one.id}/links`, { method: "POST", body: { kind: "download" } })).status, 201);
  const upload = (await d("/uploads", { method: "POST", body: { folder: "", name: "half.txt", size: 4 } })).json.upload;
  await sendParts(d, upload, bytesOf("half"));
  const keys = [`drive/${storedOf(one.id, 1)}`, `drive/${storedOf(one.id, 2)}`, `drive/${storedOf(two.id, 1)}`];
  const others = driveKeys().filter((k) => !keys.includes(k));
  const bySpace = DRIVE_TABLES.filter((t) => db.rows(`PRAGMA table_info(${t})`).some((c) => c.name === "space_id"));
  const held = () => bySpace.filter((t) => db.value(`SELECT COUNT(*) FROM ${t} WHERE space_id = ?`, scratch.id) > 0);
  assert.deepEqual(held().sort(), ["drive_files", "drive_folders", "drive_links", "drive_sections", "drive_seen", "drive_uploads", "drive_versions"]);
  const opened = fake.uploads.size;

  // It holds files: deleted, it is kept for thirty days, and nobody opens its Drive.
  const gone = await call(`/api/spaces/${scratch.id}`, { method: "DELETE", ...dev });
  assert.deepEqual([gone.status, gone.json.kept], [200, true]);
  assert.equal((await d("/folders")).status, 404);
  assert.ok(keys.every((k) => fake.store.has(k)));
  db.run("UPDATE spaces SET deleted_at = deleted_at - ? WHERE id = ?", 31 * DAY, scratch.id);
  await dailyRun();
  assert.equal(db.value("SELECT COUNT(*) FROM spaces WHERE id = ?", scratch.id), 0);
  assert.deepEqual(held(), [], "no row of its Drive is left");
  assert.equal(db.value("SELECT COUNT(*) FROM drive_parts WHERE upload = ?", upload.id), 0);
  assert.equal(keys.some((k) => fake.store.has(k)), false, "nor a byte");
  assert.equal(fake.uploads.size, opened - 1, "nor R2's half of an upload");
  assert.deepEqual(driveKeys(), others, "and nothing of another section's");

  // Folders alone are nothing to keep: erased at once, its rows with it.
  const empty = (await library(DANA.token, { name: "Empty" }, "d-dana")).json.space;
  await mkdir(driveIn(DANA.token, empty.id), "", "Nothing here");
  assert.equal(db.value("SELECT COUNT(*) FROM drive_folders WHERE space_id = ?", empty.id), 1);
  assert.deepEqual((await call(`/api/spaces/${empty.id}`, { method: "DELETE", ...dev })).json, { deleted: true, kept: false, purged: 0, remaining: false });
  assert.equal(db.value("SELECT COUNT(*) FROM drive_folders WHERE space_id = ?", empty.id) + db.value("SELECT COUNT(*) FROM drive_sections WHERE space_id = ?", empty.id), 0);
});

let KIT; // Dana's Partner kit, shared from her My files with Eli
let KIT_LOGO; // a file of hers shared on its own with Eli

await test("drive: a folder or a file of a Drive is shared as a space of kind drive — its rows move in and no byte, it sits where it was and holds its name there, its people are told, and nothing that lists places for documents names it", async () => {
  const hers = `p-${DANA.member.id.slice(2)}`;
  const mine = driveIn(DANA.token, hers);
  const kit = await mkdir(mine, "", "Partner kit");
  const logos = await mkdir(mine, kit.id, "Logos");
  const brief = await putFile(mine, kit.id, "brief.txt", "the partner brief");
  const mark = await putFile(mine, logos.id, "mark.svg", "<svg/>");
  const old = await putFile(mine, kit.id, "old.txt", "an old note");
  await mine(`/files/${old.id}`, { method: "DELETE" });
  const before = sectionCounts(hers);
  const keys = driveKeys();

  // Made: its rows move in, its bytes stay under their keys.
  const id = shareId();
  const ask = (token, body) => call("/api/spaces", { method: "POST", token, body: { id, kind: "drive", parent: hers, item: { folder: kit.id }, members: [ELI.member.id], ...body } });
  const made = await ask(DANA.token);
  assert.equal(made.status, 201, made.text);
  KIT = made.json.space;
  assert.deepEqual([KIT.kind, KIT.name, KIT.parent, KIT.members, KIT.owner], ["drive", "Partner kit", hers, [ELI.member.id], DANA.member.id]);
  assert.deepEqual(driveKeys(), keys, "no byte moved");
  assert.deepEqual(db.rows("SELECT space_id, folder FROM drive_files WHERE id IN (?, ?) ORDER BY name", brief.id, mark.id), [
    { space_id: KIT.id, folder: "" },
    { space_id: KIT.id, folder: logos.id },
  ]);
  assert.deepEqual(db.rows("SELECT space_id, parent FROM drive_folders WHERE id = ?", logos.id), [{ space_id: KIT.id, parent: "" }]);
  assert.equal(db.value("SELECT COUNT(*) FROM drive_folders WHERE id = ?", kit.id), 0, "the shared folder is the share now");
  assert.deepEqual(db.rows("SELECT space_id, folder FROM drive_files WHERE id = ?", old.id), [{ space_id: hers, folder: kit.id }], "what was deleted stays behind");
  assert.deepEqual(db.rows("SELECT parent, folder, item, name_key FROM drive_mounts WHERE space_id = ?", KIT.id), [{ parent: hers, folder: "", item: kit.id, name_key: "partner kit" }]);
  const moved = bytesOf("the partner brief").length + bytesOf("<svg/>").length;
  assert.deepEqual(sectionCounts(KIT.id), { bytes: moved, files: 2 });
  assert.deepEqual(sectionCounts(hers), { bytes: before.bytes - moved, files: before.files - 2 });

  // Asked again — the same id, or the same item from another device — it is the same share.
  assert.deepEqual([(await ask(DANA.token)).status, db.value("SELECT COUNT(*) FROM spaces WHERE kind = 'drive'")], [201, 1]);
  const twin = await ask(DANA.token, { id: shareId() });
  assert.deepEqual([twin.status, twin.json.space.id], [201, KIT.id]);
  assert.equal((await ask(ELI.token)).status, 404, "a place he cannot open is not there for him");
  assert.deepEqual((await ask(DANA.token, { item: { folder: "g-000000000000" } })).json, { error: "that id is taken — mint another", code: "id_taken" });
  // Never in Library, a document's share or a shared file; never of what is not there.
  assert.equal((await ask(DANA.token, { id: shareId(), parent: "" })).status, 400);
  assert.equal((await ask(DANA.token, { id: shareId(), item: { folder: "g-000000000000" } })).status, 404);
  assert.equal((await ask(DANA.token, { id: shareId(), item: {} })).status, 400);

  // Where it sits, its owner sees it; the person it is shared with sees it in Shared with me.
  const top = (await mine("/list?folder=")).json;
  assert.deepEqual(top.shares, [{ id: KIT.id, kind: "folder", name: "Partner kit", by: DANA.member.id, owner: DANA.member.id, people: [ELI.member.id] }]);
  const places = (await call("/api/drive/places", { token: ELI.token })).json;
  assert.deepEqual(places.sections.map((s) => [s.kind, s.name]), [["library", "Library"], ["private", "My files"], ["team", "Studio"]]);
  assert.deepEqual(places.shared.map((s) => [s.id, s.kind, s.name, s.by]), [[KIT.id, "folder", "Partner kit", DANA.member.id]]);
  assert.deepEqual((await call("/api/drive/places", { token: DANA.token })).json.shared, [], "its owner opens it through her My files");
  const eli = driveIn(ELI.token, KIT.id);
  const inKit = (await eli("/list?folder=")).json;
  assert.deepEqual([inKit.folder.name, inKit.folders.map((f) => f.name), inKit.files.map((f) => f.name)], ["Partner kit", ["Logos"], ["brief.txt"]]);
  assert.equal((await putFile(eli, logos.id, "alt.svg", "<svg alt/>")).space, KIT.id);
  for (const outsider of [OWNER, MEMBER]) assert.equal((await driveIn(outsider, KIT.id)("/list?folder=")).status, 404);

  // Told once, by name, opening in the Drive.
  const told = (await call("/api/notifications", { token: ELI.token })).json.notifications.find((n) => n.space === KIT.id);
  assert.deepEqual([told.kind, told.name, told.drive, told.actor], ["shared", "Partner kit", "folder", DANA.member.id]);
  assert.equal(db.value("SELECT COUNT(*) FROM notifications WHERE space_id = ?", KIT.id), 1);

  // Nothing that lists places for documents names it: the poll, the spaces, sync, an agent's tree.
  for (const who of [DANA, ELI]) {
    assert.ok(!(await call("/api/poll", { token: who.token })).json.spaces.some((s) => s.id === KIT.id));
    assert.ok(!(await call("/api/spaces", { token: who.token })).json.spaces.some((s) => s.id === KIT.id));
  }
  assert.equal((await call(`/api/spaces/${KIT.id}/files`, { token: ELI.token })).status, 404, "it has no file list");
  assert.equal((await share(DANA.token, { name: "Inside", parent: KIT.id })).status, 400, "nothing of the documents sits in it");

  // Its name is held where it sits.
  const clash = await mine("/folders", { method: "POST", body: { parent: "", name: "partner KIT" } });
  assert.deepEqual([clash.status, clash.json], [409, { error: "A shared item named Partner kit is already in My files.", code: "exists" }]);
  assert.equal((await mine("/uploads", { method: "POST", body: { folder: "", name: "Partner Kit", size: 3 } })).status, 409);

  // Anyone who can open it renames it; only those of its section move and delete it.
  const renamed = await call(`/api/spaces/${KIT.id}`, { method: "PATCH", token: ELI.token, body: { name: "Press kit" } });
  assert.deepEqual([renamed.status, renamed.json.space?.name], [200, "Press kit"], renamed.text);
  assert.equal(db.value("SELECT name_key FROM drive_mounts WHERE space_id = ?", KIT.id), "press kit");
  await call(`/api/spaces/${KIT.id}`, { method: "PATCH", token: DANA.token, body: { name: "Partner kit" } });
  for (const body of [{ folder: "" }]) {
    assert.equal((await call(`/api/spaces/${KIT.id}`, { method: "PATCH", token: ELI.token, body })).status, 403);
  }
  assert.equal((await call(`/api/spaces/${KIT.id}`, { method: "DELETE", token: ELI.token })).status, 403);

  // A folder that holds a share is not deleted or moved to another section.
  const out = await mkdir(mine, "", "Out");
  const placed = await call(`/api/spaces/${KIT.id}`, { method: "PATCH", token: DANA.token, body: { folder: out.id } });
  assert.equal(placed.status, 200, placed.text);
  assert.deepEqual((await mine(`/list?folder=${out.id}`)).json.shares.map((s) => s.id), [KIT.id]);
  const held = { error: "Out holds something shared. Stop sharing it or move it out first.", code: "shared" };
  const del = await mine(`/folders/${out.id}`, { method: "DELETE" });
  assert.deepEqual([del.status, del.json], [409, held]);
  const away = await mine(`/folders/${out.id}/move`, { method: "POST", body: { to: { space: STUDIO.id, folder: "" } } });
  assert.deepEqual([away.status, away.json], [409, held]);
  // Moved inside its section, its folder carries it.
  const outer = await mkdir(mine, "", "Outer");
  assert.equal((await mine(`/folders/${out.id}`, { method: "PATCH", body: { parent: outer.id } })).status, 200);
  assert.deepEqual((await mine(`/list?folder=${out.id}`)).json.shares.map((s) => s.id), [KIT.id]);
  assert.equal((await call(`/api/spaces/${KIT.id}`, { method: "PATCH", token: DANA.token, body: { folder: "" } })).status, 200);
  assert.equal((await mine(`/folders/${outer.id}`, { method: "DELETE" })).status, 200);

  // A file shared on its own: its one file, renamed with the share, deleted only as the share.
  const logo = await putFile(mine, "", "logo.svg", "<svg logo/>");
  const one = await call("/api/spaces", { method: "POST", token: DANA.token, body: { id: shareId(), kind: "drive", parent: hers, item: { file: logo.id }, members: [ELI.member.id] } });
  assert.equal(one.status, 201, one.text);
  KIT_LOGO = one.json.space;
  const listed = (await mine("/list?folder=")).json.shares.find((s) => s.id === KIT_LOGO.id);
  assert.deepEqual([listed.kind, listed.name, listed.file.id, listed.file.space], ["file", "logo.svg", logo.id, KIT_LOGO.id]);
  const onIt = driveIn(ELI.token, KIT_LOGO.id);
  const oneFile = { error: "A shared file holds that one file and nothing else." };
  assert.deepEqual((await onIt("/uploads", { method: "POST", body: { folder: "", name: "other.txt", size: 3 } })).json, oneFile);
  assert.deepEqual((await onIt("/folders", { method: "POST", body: { parent: "", name: "Sub" } })).json, oneFile);
  const v2 = await drivePut(onIt, { file: logo.id, ifRev: 1 }, bytesOf("<svg logo v2/>"), { ifRev: 1 });
  assert.deepEqual([v2.status, v2.json.file.version], [200, 2]);
  const named = await onIt(`/files/${logo.id}`, { method: "PATCH", body: { name: "mark.svg" } });
  assert.equal(named.status, 200, named.text);
  assert.equal(db.value("SELECT name FROM spaces WHERE id = ?", KIT_LOGO.id), "mark.svg");
  assert.deepEqual((await onIt(`/files/${logo.id}`, { method: "PATCH", body: { name: "Partner kit" } })).json, { error: "A shared item named Partner kit is already in My files.", code: "exists" });
  assert.equal((await onIt(`/files/${logo.id}`, { method: "DELETE" })).json.code, "shared");
  assert.equal((await onIt(`/files/${logo.id}/move`, { method: "POST", body: { to: { space: "", folder: "" } } })).json.code, "shared");
  const elisPlaces = (await call("/api/drive/places", { token: ELI.token })).json.shared;
  assert.deepEqual(elisPlaces.map((s) => [s.kind, s.name, s.file?.version]), [["folder", "Partner kit", undefined], ["file", "mark.svg", 2]]);

  // Its bytes count in the section it sits in.
  const view = (await call("/api/drive/storage", { token: OWNER })).json;
  const myFilesBytes = db.value(
    `SELECT SUM(bytes) FROM drive_sections WHERE space_id LIKE 'p-%' OR space_id IN (SELECT id FROM spaces WHERE kind = 'drive')`,
  );
  assert.equal(view.myFiles.bytes, myFilesBytes);
});

await test("drive: an agent reaches a Drive share where it sits or in Shared with me — a shared file by its own path — changes what is in it, and never the share itself", async () => {
  const hers = `p-${DANA.member.id.slice(2)}`;
  const dana = agentDriveAs(DANA_BOT);
  const listed = (await dana("/ls?dir=My files")).json;
  assert.deepEqual(listed.shares.map((s) => [s.path, s.kind]), [["My files/mark.svg", "file"], ["My files/Partner kit", "folder"]]);
  assert.deepEqual((await dana(`/ls?dir=${encodeURIComponent("My files/Partner kit")}`)).json.files.map((f) => f.path), ["My files/Partner kit/brief.txt"]);
  assert.deepEqual((await dana(`/ls?dir=${encodeURIComponent("My files")}&deep=1`)).json.shares.map((s) => s.path), ["My files/mark.svg", "My files/Partner kit"]);
  const deep = await dana(`/ls?dir=${encodeURIComponent("My files/Partner kit")}&deep=1`);
  assert.deepEqual(deep.json.files.map((f) => f.path).sort(), ["My files/Partner kit/Logos/alt.svg", "My files/Partner kit/Logos/mark.svg", "My files/Partner kit/brief.txt"]);

  ELI_BOT = await addAgentFor(ELI.token, "Eli's helper", ["read", "edit"]);
  const eli = agentDriveAs(ELI_BOT);
  assert.ok((await eli("/ls?dir=")).json.sections.some((s) => s.path === "Shared with me" && s.kind === "shared"));
  const shared = (await eli(`/ls?dir=${encodeURIComponent("Shared with me")}`)).json;
  assert.deepEqual(shared.shares.map((s) => [s.path, s.kind]), [["Shared with me/Partner kit", "folder"], ["Shared with me/mark.svg", "file"]]);
  const got = await eli(`/get?path=${encodeURIComponent("Shared with me/Partner kit/brief.txt")}`);
  assert.ok(sameBytes(got.bytes, bytesOf("the partner brief")));
  const info = await eli(`/info?path=${encodeURIComponent("Shared with me/mark.svg")}`);
  assert.deepEqual([info.status, info.json.file.path, info.json.versions.length], [200, "Shared with me/mark.svg", 2]);
  const put = await drivePut(eli, { path: "Shared with me/Partner kit/notes.txt" }, bytesOf("notes"));
  assert.deepEqual([put.status, put.json.file.path, put.json.file.space], [201, "Shared with me/Partner kit/notes.txt", KIT.id]);
  const v3 = await drivePut(eli, { path: "Shared with me/mark.svg", ifRev: 2 }, bytesOf("<svg v3/>"), { ifRev: 2 });
  assert.deepEqual([v3.status, v3.json.file.version], [200, 3]);
  const mkdir = await eli("/folder", { method: "POST", body: { path: "Shared with me/mark.svg/Sub" } });
  assert.equal(mkdir.status, 400);

  // A move into a share is a move to another section: who sees it there is said.
  const into = await dana("/move", { method: "POST", body: { from: "My files/scan.pdf", to: "My files/Partner kit/", dryRun: true } });
  assert.deepEqual([into.status, into.json.nowSeenBy], [200, ["Dana", "Eli"]]);

  // Never the share itself.
  for (const [what, res] of [
    ["rm", await dana(`/item?path=${encodeURIComponent("My files/Partner kit")}`, { method: "DELETE" })],
    ["rm, a shared file", await eli(`/item?path=${encodeURIComponent("Shared with me/mark.svg")}`, { method: "DELETE" })],
    ["mv", await eli("/move", { method: "POST", body: { from: "Shared with me/Partner kit", to: "Shared with me/Kit" } })],
    ["mv, a shared file", await dana("/move", { method: "POST", body: { from: "My files/mark.svg", to: "My files/logo.svg" } })],
  ]) {
    assert.deepEqual([res.status, res.json.code], [409, "shared"], what);
  }
  const folderHolds = await dana(`/item?path=${encodeURIComponent("My files")}&dry=1`, { method: "DELETE" });
  assert.equal(folderHolds.status, 400, "a section is not removed");
  // A restore by a folder's id finds it in a share.
  const logos = db.value("SELECT id FROM drive_folders WHERE space_id = ? AND name = 'Logos'", KIT.id);
  assert.equal((await eli(`/item?path=${encodeURIComponent("Shared with me/Partner kit/Logos")}`, { method: "DELETE" })).status, 200);
  const back = await eli("/restore", { method: "POST", body: { id: logos } });
  assert.deepEqual([back.status, back.json.path], [200, "Shared with me/Partner kit/Logos"]);
  assert.equal(db.value("SELECT COUNT(*) FROM drive_mounts WHERE parent = ?", hers), 2);
});

await test("drive: a Drive share is deleted, kept and restored as a document's share is — under a “Keep both” name when its own is taken by then — and one that holds no file is erased at once", async () => {
  const hers = `p-${DANA.member.id.slice(2)}`;
  const mine = driveIn(DANA.token, hers);
  const gone = await call(`/api/spaces/${KIT.id}`, { method: "DELETE", token: DANA.token });
  assert.deepEqual([gone.status, gone.json.kept], [200, true]);
  assert.equal((await driveIn(ELI.token, KIT.id)("/list?folder=")).status, 404);
  assert.ok(!(await mine("/list?folder=")).json.shares.some((s) => s.id === KIT.id));
  assert.ok(!(await call("/api/drive/places", { token: ELI.token })).json.shared.some((s) => s.id === KIT.id));
  // Its name is free while it is deleted; back, it takes a “Keep both” name.
  const taken = await mkdir(mine, "", "Partner kit");
  const back = await call(`/api/spaces/${KIT.id}/restore`, { method: "POST", token: DANA.token });
  assert.deepEqual([back.status, back.json.space.name], [200, "Partner kit 2"]);
  assert.equal(db.value("SELECT name_key FROM drive_mounts WHERE space_id = ?", KIT.id), "partner kit 2");
  assert.deepEqual((await driveIn(ELI.token, KIT.id)("/list?folder=")).json.files.map((f) => f.name), ["brief.txt", "notes.txt"]);
  await mine(`/folders/${taken.id}`, { method: "DELETE" });

  // One that holds no file has nothing to restore: erased now, its place with it.
  const empty = await mkdir(mine, "", "Empty");
  await mkdir(mine, empty.id, "Inside");
  const made = await call("/api/spaces", { method: "POST", token: DANA.token, body: { id: shareId(), kind: "drive", parent: hers, item: { folder: empty.id }, members: [] } });
  assert.equal(made.status, 201, made.text);
  const id = made.json.space.id;
  const erased = await call(`/api/spaces/${id}`, { method: "DELETE", token: DANA.token });
  assert.deepEqual([erased.status, erased.json.kept, erased.json.remaining], [200, false, false]);
  for (const table of ["spaces WHERE id", "drive_mounts WHERE space_id", "drive_folders WHERE space_id", "drive_sections WHERE space_id"]) {
    assert.equal(db.value(`SELECT COUNT(*) FROM ${table} = ?`, id), 0, table);
  }
});

await test("drive: an agent pages through a file's versions with info, twenty at a time, and a dry run of current or of a link changes nothing", async () => {
  const bot = agentDriveAs(DRIVE_BOT);
  const path = "Library/Brand/pages.txt";
  for (let v = 1; v <= 23; v += 1) {
    const put = await drivePut(bot, { path, force: true }, bytesOf(`version ${v}`), { force: true });
    assert.ok(put.status < 300, put.text);
  }
  const first = (await bot(`/info?path=${encodeURIComponent(path)}`)).json;
  assert.deepEqual([first.versions.length, first.versions[0].version, first.next], [20, 23, 4]);
  const second = (await bot(`/info?path=${encodeURIComponent(path)}&after=${first.next}`)).json;
  assert.deepEqual([second.versions.map((v) => v.version), second.next, second.file.version], [[3, 2, 1], undefined, 23]);

  const state = driveState();
  const dryCurrent = await bot("/current", { method: "POST", body: { path, version: 1, ifRev: 23, dryRun: true } });
  assert.deepEqual([dryCurrent.status, dryCurrent.json.dryRun, dryCurrent.json.file.version], [200, true, 24]);
  const stale = await bot("/current", { method: "POST", body: { path, version: 1, ifRev: 22, dryRun: true } });
  assert.equal(stale.status, 409);
  assert.match(stale.json.error, /^Library\/Brand\/pages\.txt moved on: .+ uploaded version 23 at \d\d:\d\d\. Look at it \(doklin drive versions\), then revert with --if-rev 23\.$/);
  const dryLink = await bot("/link", { method: "POST", body: { path, version: 2, hours: 5, dryRun: true } });
  assert.deepEqual([dryLink.status, Object.keys(dryLink.json.link).sort(), dryLink.json.link.version, dryLink.json.link.path], [200, ["path", "until", "version"], 2, path]);
  assert.equal(driveState(), state, "nothing changed");
});

await test("drive: a request costs what it touches — every query of every route reads by an index: no walk of a drive_ table, only the folder tree by its section alone, and only the storage view over a section's versions", async () => {
  const bot = agentDriveAs(DRIVE_BOT);
  const text = bytesOf("planned");
  const folder = (await owner("/folders", { method: "POST", body: { parent: BRAND.id, name: "Plans" } })).json.folder;
  const board = driveIn(OWNER, BOARD.id);
  for (const gone of (await owner("/deleted")).json.files) await owner(`/files/${gone.id}/restore`, { method: "POST" });
  const bin = await mkdir(owner, "", "Bin");
  const binInner = await mkdir(owner, bin.id, "Inner");
  const binned = await putFile(owner, bin.id, "binned.txt", "binned");
  const binned2 = await putFile(owner, binInner.id, "binned 2.txt", "binned, too");
  // Dana's Partner kit, in a folder of her My files; Eli sees it in Shared with me.
  const hers = `p-${DANA.member.id.slice(2)}`;
  const dana = driveIn(DANA.token, hers);
  const danaBot = agentDriveAs(DANA_BOT);
  const eliBot = agentDriveAs(ELI_BOT);
  const holder = await mkdir(dana, "", "Holder");
  const kitName = (await call(`/api/spaces/${KIT.id}`, { method: "PATCH", token: DANA.token, body: { folder: holder.id } })).json.space.name;
  const kitLogos = db.value("SELECT id FROM drive_folders WHERE space_id = ? AND name = 'Logos'", KIT.id);
  const driveShare = (item) => call("/api/spaces", { method: "POST", token: DANA.token, body: { id: shareId(), kind: "drive", parent: hers, item, members: [ELI.member.id] } });
  let n = 0;
  const routes = {
    "folders": () => owner("/folders"),
    "new folder": () => owner("/folders", { method: "POST", body: { parent: folder.id, name: `f${(n += 1)}` } }),
    "rename folder": () => owner(`/folders/${folder.id}`, { method: "PATCH", body: { name: `Plans ${(n += 1)}` } }),
    "move folder": () => owner(`/folders/${folder.id}`, { method: "PATCH", body: { parent: (n += 1) % 2 ? "" : BRAND.id } }),
    "list": () => owner(`/list?folder=${BRAND.id}`),
    "list, next page": () => owner(`/list?folder=${BRAND.id}&after=a`),
    "info": () => owner(`/files/${LOGO.id}`),
    "versions": () => owner(`/files/${LOGO.id}/versions`),
    "bytes": () => owner(`/files/${LOGO.id}/bytes?v=1`),
    "rename file": () => owner(`/files/${LOGO.id}`, { method: "PATCH", body: { name: `Logo ${(n += 1)}.SVG` } }),
    "move file": () => owner(`/files/${LOGO.id}`, { method: "PATCH", body: { folder: (n += 1) % 2 ? folder.id : BRAND.id } }),
    "seen": () => alice("/seen", { method: "POST", body: { file: LOGO.id, version: 1 } }),
    "upload, a new file": () => drivePut(owner, { folder: folder.id, name: `new ${(n += 1)}.txt` }, text),
    "upload, a new version": () => drivePut(owner, { file: LOGO.id }, bytesOf(`planned ${(n += 1)}`)),
    "upload, unseen": () => drivePut(alice, { file: LOGO.id }, text),
    "upload, keep both": () => drivePut(alice, { file: LOGO.id, keepBoth: true }, text, { keepBoth: true }),
    "upload, unchanged": async () => drivePut(alice, { file: LOGO.id, ifRev: (await owner(`/files/${LOGO.id}`)).json.file.version }, bytesOf(`planned ${n}`), { ifRev: (await owner(`/files/${LOGO.id}`)).json.file.version }),
    "upload, read and dropped": async () => {
      const upload = (await owner("/uploads", { method: "POST", body: { folder: folder.id, name: "dropped.txt", size: text.length } })).json.upload;
      await owner(`/uploads/${upload.id}`);
      return owner(`/uploads/${upload.id}`, { method: "DELETE" });
    },
    "make current": async () => owner(`/files/${LOGO.id}/current`, { method: "POST", body: { version: 1, ifRev: (await owner(`/files/${LOGO.id}`)).json.file.version } }),
    "agent ls": () => bot("/ls?dir=Library/Brand"),
    "agent ls, deep": () => bot("/ls?dir=Library/Brand&deep=1"),
    "agent info": () => bot(`/info?path=${encodeURIComponent("Library/Brand/guide.pdf")}`),
    "agent get": () => bot(`/get?path=${encodeURIComponent("Library/Brand/guide.pdf")}`),
    "agent mkdir": () => bot("/folder", { method: "POST", body: { path: `Library/Brand/Bot ${(n += 1)}/Inner` } }),
    "agent put": () => drivePut(bot, { path: "Library/Brand/guide.pdf", force: true }, bytesOf(`guide ${(n += 1)}`), { force: true }),
    "agent put, refused": () => bot("/uploads", { method: "POST", body: { path: "Library/Brand/guide.pdf", size: 3 } }),
    "agent mv": () => bot("/move", { method: "POST", body: (n += 1) % 2 ? { from: "Library/Brand/guide.pdf", to: "Library/Brand/guide 2.pdf" } : { from: "Library/Brand/guide 2.pdf", to: "Library/Brand/guide.pdf" } }),
    "agent mv, a folder": () => bot("/move", { method: "POST", body: (n += 1) % 2 ? { from: "Library/Press", to: "Library/Brand/" } : { from: "Library/Brand/Press", to: "Library/" } }),
    "agent current": async () => bot("/current", { method: "POST", body: { path: "Library/Brand/hero.png", version: 1, ifRev: (await owner("/files/" + db.value("SELECT id FROM drive_files WHERE name = 'hero.png'"))).json.file.version } }),
    // Every section's, deleting and restoring, links and moves.
    "a space's list": () => board(`/list?folder=`),
    "delete and restore a file": async () => {
      await owner(`/files/${binned.id}`, { method: "DELETE" });
      await owner("/deleted");
      return owner(`/files/${binned.id}/restore`, { method: "POST" });
    },
    "delete, sent again": async () => {
      await owner(`/files/${binned.id}`, { method: "DELETE" });
      const again = await owner(`/files/${binned.id}`, { method: "DELETE", headers: sentAgainHeader });
      await owner(`/files/${binned.id}/restore`, { method: "POST" });
      return again;
    },
    "delete and restore a folder": async () => {
      await owner(`/folders/${bin.id}`, { method: "DELETE" });
      await owner(`/folders/${bin.id}`, { method: "DELETE", headers: sentAgainHeader });
      await owner(`/list?folder=${bin.id}`);
      await owner(`/list?folder=${binInner.id}`);
      await owner("/deleted?after=9999999999999.g-ffffffffffff");
      return owner(`/folders/${bin.id}/restore`, { method: "POST" });
    },
    "restore out of a deleted folder": async () => {
      await owner(`/folders/${bin.id}`, { method: "DELETE" });
      const file = await owner(`/files/${binned2.id}/restore`, { method: "POST" });
      assert.ok(file.json.rest, file.text);
      const inner = await owner(`/folders/${binInner.id}/restore`, { method: "POST" });
      assert.equal(inner.status, 200, inner.text);
      const back = await owner(`/folders/${bin.id}/restore`, { method: "POST" });
      // Back as they were, for the next round.
      const made = db.rows("SELECT id FROM drive_folders WHERE space_id = '' AND name IN ('Bin', 'Inner') AND id NOT IN (?, ?)", bin.id, binInner.id).map((r) => r.id);
      await owner(`/files/${binned2.id}`, { method: "PATCH", body: { folder: binInner.id } });
      db.run("DELETE FROM drive_folders WHERE space_id = '' AND name LIKE 'Bin%' AND id <> ?", bin.id);
      db.run("DELETE FROM drive_folders WHERE space_id = '' AND name LIKE 'Inner%' AND id <> ?", binInner.id);
      db.run("UPDATE drive_folders SET name = 'Bin', name_key = 'bin', parent = '' WHERE id = ?", bin.id);
      db.run("UPDATE drive_folders SET name = 'Inner', name_key = 'inner', parent = ? WHERE id = ?", bin.id, binInner.id);
      assert.ok(made.length >= 1);
      return back;
    },
    "upload, restoring": async () => {
      await owner(`/folders/${bin.id}`, { method: "DELETE" });
      const up = await drivePut(owner, { file: binned2.id, restore: true }, bytesOf(`restored ${(n += 1)}`), { restore: true });
      await owner(`/folders/${bin.id}/restore`, { method: "POST" });
      await owner(`/files/${binned2.id}`, { method: "PATCH", body: { folder: binInner.id } });
      db.run("DELETE FROM drive_folders WHERE space_id = '' AND (name LIKE 'Bin%' OR name LIKE 'Inner%') AND id NOT IN (?, ?)", bin.id, binInner.id);
      db.run("UPDATE drive_folders SET name = 'Bin', name_key = 'bin', parent = '' WHERE id = ?", bin.id);
      return up;
    },
    "move a file to another section": () =>
      (n += 1) % 2
        ? owner(`/files/${binned.id}/move`, { method: "POST", body: { to: { space: BOARD.id, folder: "" } } })
        : board(`/files/${binned.id}/move`, { method: "POST", body: { to: { space: "", folder: bin.id } } }),
    "move a folder to another section": () =>
      (n += 1) % 2
        ? owner(`/folders/${bin.id}/move`, { method: "POST", body: { to: { space: BOARD.id, folder: "" } } })
        : board(`/folders/${bin.id}/move`, { method: "POST", body: { to: { space: "", folder: "" } } }),
    "a link, made, opened and revoked": async () => {
      const made = await owner(`/files/${binned.id}/links`, { method: "POST", body: { kind: "download" }, headers: sentAgainHeader });
      const opened = await call(new URL(made.json.link.url).pathname, { device: null });
      assert.equal(opened.status, 200);
      return owner(`/links/${made.json.link.id}`, { method: "DELETE" });
    },
    "agent rm and restore": async () => {
      await bot(`/item?path=${encodeURIComponent("Library/Bin/binned.txt")}&dry=1`, { method: "DELETE" });
      await bot(`/item?path=${encodeURIComponent("Library/Bin/binned.txt")}`, { method: "DELETE" });
      await bot(`/item?path=${encodeURIComponent("Library/Bin/binned.txt")}`, { method: "DELETE", headers: sentAgainHeader });
      await bot("/ls?dir=Library&deleted=1");
      await bot("/restore", { method: "POST", body: { path: "Library/Bin/binned.txt", dryRun: true } });
      return bot("/restore", { method: "POST", body: { path: "Library/Bin/binned.txt" } });
    },
    "agent rm and restore, a folder": async () => {
      await bot(`/item?path=${encodeURIComponent("Library/Bin")}&dry=1`, { method: "DELETE" });
      await bot(`/item?path=${encodeURIComponent("Library/Bin")}`, { method: "DELETE" });
      await bot("/restore", { method: "POST", body: { path: "Library/Bin/Inner/binned 2.txt", dryRun: true } });
      await bot("/restore", { method: "POST", body: { path: "Library/Bin", dryRun: true } });
      return bot("/restore", { method: "POST", body: { id: bin.id } });
    },
    "agent link": async () => {
      const made = await bot("/link", { method: "POST", body: { path: "Library/Bin/binned.txt" } });
      await bot(`/info?path=${encodeURIComponent("Library/Bin/binned.txt")}`);
      return bot(`/link?path=${encodeURIComponent("Library/Bin/binned.txt")}&id=${made.json.link.id}`, { method: "DELETE" });
    },
    "agent mv, to another section": () =>
      bot("/move", { method: "POST", body: (n += 1) % 2 ? { from: "Library/Bin/Inner", to: "Board/" } : { from: "Board/Inner", to: "Library/Bin/" } }),
    "agent mv, a file to another section": () =>
      bot("/move", { method: "POST", body: (n += 1) % 2 ? { from: "Library/Bin/binned.txt", to: "Board/" } : { from: "Board/binned.txt", to: "Library/Bin/" } }),
    // Drive shares: where they sit, in Shared with me, made, renamed, placed, deleted and restored.
    "a folder holding a share, listed": () => dana(`/list?folder=${holder.id}`),
    "places": () => call("/api/drive/places", { token: ELI.token }),
    "notifications, of Drive shares": () => call("/api/notifications", { token: ELI.token }),
    "a folder shared, and erased": async () => {
      const folder = await mkdir(dana, holder.id, `Shared ${(n += 1)}`);
      const made = await driveShare({ folder: folder.id });
      assert.equal(made.status, 201, made.text);
      return call(`/api/spaces/${made.json.space.id}`, { method: "DELETE", token: DANA.token });
    },
    "a file shared, deleted and restored": async () => {
      const file = await putFile(dana, holder.id, `shared ${(n += 1)}.txt`, "shared");
      const made = await driveShare({ file: file.id });
      assert.equal(made.status, 201, made.text);
      await call(`/api/spaces/${made.json.space.id}`, { method: "DELETE", token: DANA.token });
      return call(`/api/spaces/${made.json.space.id}/restore`, { method: "POST", token: DANA.token });
    },
    "a share renamed and placed": async () => {
      await call(`/api/spaces/${KIT.id}`, { method: "PATCH", token: ELI.token, body: { name: `Kit ${(n += 1)}` } });
      await call(`/api/spaces/${KIT.id}`, { method: "PATCH", token: DANA.token, body: { name: kitName } });
      await call(`/api/spaces/${KIT.id}`, { method: "PATCH", token: DANA.token, body: { folder: "" } });
      return call(`/api/spaces/${KIT.id}`, { method: "PATCH", token: DANA.token, body: { folder: holder.id } });
    },
    "a share deleted and restored": async () => {
      await call(`/api/spaces/${KIT.id}`, { method: "DELETE", token: DANA.token });
      return call(`/api/spaces/${KIT.id}/restore`, { method: "POST", token: DANA.token });
    },
    "delete a folder holding a share, refused": () => dana(`/folders/${holder.id}`, { method: "DELETE" }),
    "agent ls, Shared with me": () => eliBot(`/ls?dir=${encodeURIComponent("Shared with me")}`),
    "agent ls, a section holding shares": () => danaBot(`/ls?dir=${encodeURIComponent("My files")}&deep=1`),
    "agent ls, through a share": () => danaBot(`/ls?dir=${encodeURIComponent(`My files/Holder/${kitName}`)}&deep=1`),
    "agent get, in Shared with me": () => eliBot(`/get?path=${encodeURIComponent(`Shared with me/${kitName}/brief.txt`)}`),
    "agent put, in a share": () => drivePut(eliBot, { path: `Shared with me/${kitName}/brief.txt`, force: true }, bytesOf(`brief ${(n += 1)}`), { force: true }),
    "agent rm of a share, refused": () => danaBot(`/item?path=${encodeURIComponent(`My files/Holder/${kitName}`)}`, { method: "DELETE" }),
    "agent restore, by a folder's id in a share": async () => {
      await eliBot(`/item?path=${encodeURIComponent(`Shared with me/${kitName}/Logos`)}`, { method: "DELETE" });
      return eliBot("/restore", { method: "POST", body: { id: kitLogos } });
    },
    "storage": () => call("/api/drive/storage", { token: OWNER }),
    "the sweep": async () => {
      const doomed = (await drivePut(owner, { folder: bin.id, name: `doomed ${(n += 1)}.txt` }, text)).json.file;
      const dir = (await owner("/folders", { method: "POST", body: { parent: "", name: `Doomed ${n}` } })).json.folder;
      await drivePut(owner, { folder: dir.id, name: "in it.txt" }, text);
      await owner(`/files/${doomed.id}`, { method: "DELETE" });
      await owner(`/folders/${dir.id}`, { method: "DELETE" });
      await owner("/uploads", { method: "POST", body: { folder: "", name: `abandoned ${n}.txt`, size: 3 } });
      db.run("UPDATE drive_uploads SET touched_at = touched_at - ? WHERE name LIKE 'abandoned %'", 3 * DAY);
      ageDeleted("", 31 * DAY);
      await dailyRun();
      assert.equal(db.value("SELECT COUNT(*) FROM drive_files WHERE id = ?", doomed.id), 0);
      assert.equal(db.value("SELECT COUNT(*) FROM drive_folders WHERE id = ?", dir.id), 0);
      return { status: 200, text: "" };
    },
  };
  /** A statement that walks a Drive table: a SCAN of one (under its own
   *  name or the one a join gives it), or a SEARCH by the section
   *  alone — of anything but its folders read on their own, whose tree is
   *  one answer by design. `drive_sections` is a row a section, and
   *  `drive_mounts` a row a Drive share. */
  const tableOf = (sql, name) => (name.startsWith("drive_") ? name : (new RegExp(`\\b(drive_\\w+)\\s+(?:AS\\s+)?${name}\\b`).exec(sql)?.[1] ?? null));
  const walked = (ran) =>
    db.plans(ran.filter(({ sql }) => /drive_/.test(sql))).flatMap(({ sql, plan }) =>
      plan
        .filter((line) => {
          const [, how, name] = /^(SCAN|SEARCH) (\w+)/.exec(line) ?? [];
          const table = name && tableOf(sql, name);
          if (!table) return false;
          if (table === "drive_sections") return false;
          // A Drive share's place is one row, by its space alone.
          if (table === "drive_mounts" && / USING PRIMARY KEY \(space_id=\?\)$/.test(line)) return false;
          // The keys to try again are read oldest first, a run's worth, off their index.
          if (table === "drive_leftovers" && / USING COVERING INDEX drive_leftovers_at$/.test(line)) return false;
          return how === "SCAN" || (table !== "drive_folders" && /\(space_id=\?\)$/.test(line));
        })
        .map((line) => `${line}: ${sql.replace(/\s+/g, " ").slice(0, 200)}`),
    );
  const statements = new Set();
  try {
    for (const [name, ask] of Object.entries(routes)) {
      for (const round of [1, 2]) {
        db.ran = [];
        const res = await ask();
        const ran = db.ran;
        db.ran = null;
        assert.ok(res.status < 500, `${name}: ${res.status} ${res.text}`);
        assert.ok(name.endsWith("refused") || name.endsWith("unseen") ? res.status === 409 : res.status < 300, `${name}, round ${round}: ${res.status} ${res.text}`);
        // The storage view is the one route that reads over a section's versions, and D1 sums them.
        // An erase reads and deletes a section's rows by the section: that is what it is, a budget's worth a call.
        const walks = walked(ran).filter(
          (walk) => !(name === "storage" && walk.startsWith("SEARCH v USING PRIMARY KEY (space_id=?)")) && !(name.endsWith("erased") && walk.startsWith("SEARCH ")),
        );
        assert.deepEqual(walks, [], `${name} walks a table:\n${walks.join("\n")}`);
        for (const { sql } of ran) if (/drive_/.test(sql)) statements.add(sql);
      }
    }
  } finally {
    db.ran = null;
  }
  assert.ok(statements.size >= 40, `every kind of statement the Drive makes was planned: ${statements.size}`);
});

/* ---------- A browser signs out ---------- */

await test("web: a browser that signs out, or is signed out, is told to drop its cookie and what it kept; one whose cookie is nobody's, only the cookie", async () => {
  const typed = await codeFor("WEB00000000000000003", OWNER);
  const second = await browser("/api/web/session", { method: "POST", body: { code: typed, deviceId: "d-browser-2", deviceName: "Edge" } });
  const other = cookieOf(second);

  // An owner signs the first one out from a Mac, as they would any device.
  assert.equal((await call(`/api/auth/devices/${WEB_TOKEN_ID}`, { method: "DELETE", token: OWNER })).status, 204);
  const removed = await browser("/api/poll", { cookie: WEB });
  assert.equal(removed.status, 401);
  assert.equal(removed.json.removed, true, "what a Mac hears, and deletes its copy for");
  assert.equal(removed.headers.get("set-cookie"), COOKIE_GONE);
  assert.equal(removed.headers.get("clear-site-data"), '"cache", "storage"', "a browser's copy is what it cached and what it remembered");
  assert.equal((await call("/api/poll", { token: WEB })).headers.get("set-cookie"), null, "said to a browser only");

  // The second signs itself out.
  const out = await browser("/api/auth/session", { method: "DELETE", cookie: other, device: "d-browser-2" });
  assert.equal(out.status, 204);
  assert.equal(out.headers.get("set-cookie"), COOKIE_GONE);
  assert.equal(out.headers.get("clear-site-data"), '"cache", "storage"');
  assert.equal(db.value("SELECT COUNT(*) FROM tokens WHERE id = ?", second.json.tokenId), 0);
  const after = await browser("/api/poll", { cookie: other });
  assert.deepEqual([after.status, after.json.removed], [401, undefined], "it left: nobody took its access away");
  assert.equal(after.headers.get("set-cookie"), COOKIE_GONE);
  assert.equal(after.headers.get("clear-site-data"), null);
  const spare = await call("/api/auth/join", {
    method: "POST",
    body: { code: await codeFor("WEB00000000000000004", OWNER), deviceId: "d-spare", deviceName: "A spare Mac" },
  });
  assert.ok(/^[a-f0-9]{64}$/.test(spare.json.token), "the same code, joined as a Mac: a bearer, with nothing in front");
  const mac = await call("/api/auth/session", { method: "DELETE", token: spare.json.token });
  assert.deepEqual([mac.status, mac.headers.get("set-cookie"), mac.headers.get("clear-site-data")], [204, null, null], "a Mac ending its sign-in is told nothing of the kind");
});

/* ---------- The worker updating itself (update.ts) ---------- */

/** workerd's FixedLengthStream, which node lacks: a stream that passes its
 *  bytes through and knows how many there will be. */
globalThis.FixedLengthStream ??= class extends TransformStream {
  constructor(length) {
    super();
    this.length = length;
  }
};

/** This worker's version, from its one source. */
const THIS_WORKER = Number(readFileSync(path.join(workerDir, "src", "version.ts"), "utf8").match(/^export const WORKER_VERSION = (\d+);$/m)[1]);
const CF_ACCOUNT = "0123456789abcdef0123456789abcdef";
const CF_SCRIPT = "doklin-notes-example-com";
const CF_TOKEN = "cf_Token-0123456789abcdefghijKLMNOP";
const CRON = "17 3 * * *";
const RATE_LIMIT = { type: "ratelimit", name: "DEVICE_LIMIT", namespace_id: "1001", simple: { limit: 600, period: 60 } };

/** A release as scripts/bundle-worker.mjs publishes it: its description,
 *  its web files' base64 one after another, and its worker. */
function releaseOf(tag, worker, texts, { crons = [CRON] } = {}) {
  let b64 = "";
  const files = Object.entries(texts).map(([p, text]) => {
    const encoded = Buffer.from(text).toString("base64");
    const at = b64.length;
    b64 += encoded;
    const type = p.endsWith(".html") ? "text/html; charset=utf-8" : p.endsWith(".js") ? "text/javascript; charset=utf-8" : "font/woff2";
    return { path: p, hash: sha256(`${p}\n${text}`).slice(0, 32), size: Buffer.byteLength(text), type, at, length: encoded.length };
  });
  const deploy = { tag, worker, compatibilityDate: "2025-05-05", crons, bindings: [RATE_LIMIT], headers: "/__web/*\n  Cache-Control: immutable\n", files };
  return { tag, deploy, b64, code: `export default { fetch() { return new Response("${tag}"); } };` };
}

/** Cloudflare and GitHub, for the length of `fn`: what a worker updating
 *  itself asks of either, answered from `world`, and every request kept. */
async function withCloudflare(world, fn) {
  const real = globalThis.fetch;
  const asked = [];
  const reply = (result, status = 200) => Response.json({ success: status < 300, result, errors: status < 300 ? [] : [{ message: `said ${status}` }] }, { status });
  globalThis.fetch = async (input, init = {}) => {
    const url = new URL(String(input));
    const headers = new Headers(init.headers);
    const method = init.method ?? "GET";
    const seen = { method, url: url.href, path: url.pathname, auth: headers.get("authorization"), headers };
    asked.push(seen);
    if (world.offline) throw new TypeError("fetch failed");
    if (url.host === "github.com") {
      const latest = url.pathname === "/boat-builder/doklin/releases/latest/download/doklin-cloud-deploy.json";
      if (latest) return Response.json(world.release.deploy);
      const m = url.pathname.match(/^\/boat-builder\/doklin\/releases\/download\/([^/]+)\/([^/]+)$/);
      if (!m || m[1] !== world.release.tag) return new Response("Not Found", { status: 404 });
      if (m[2] === "doklin-cloud-worker.js") return new Response(world.release.code);
      if (m[2] === "doklin-cloud-web.b64") {
        const [, from, to] = headers.get("range").match(/^bytes=(\d+)-(\d+)$/).map(Number);
        const part = world.release.b64.slice(from, to + 1);
        return new Response(part, { status: 206, headers: { "content-length": String(part.length) } });
      }
      return new Response("Not Found", { status: 404 });
    }
    assert.equal(url.host, "api.cloudflare.com", `nothing else is asked: ${url.href}`);
    const api = url.pathname.replace(/^\/client\/v4/, "");
    // The Analytics API: what the account used (usage.ts). A token without
    // Account Analytics Read is refused in GraphQL's way — 200, no data.
    if (api === "/graphql") {
      seen.graphql = JSON.parse(init.body);
      if (seen.auth !== `Bearer ${CF_TOKEN}`) return Response.json({ data: null, errors: [{ message: "Authentication error" }] }, { status: 401 });
      if (!world.analytics) {
        return Response.json({ data: null, errors: [{ message: "not authorized for that account", path: ["viewer", "accounts"], extensions: { code: "authz" } }] });
      }
      return Response.json({ data: { viewer: { accounts: [world.analytics] } }, errors: null });
    }
    // A token made for one worker (Editor on Workers, scoped to it): no list
    // of accounts, no domains, no other worker.
    if (world.oneWorker && (api === "/accounts" || api === `/accounts/${CF_ACCOUNT}/workers/domains`)) return reply(null, 403);
    if (api === "/accounts") return reply(world.accounts.map((id) => ({ id, name: "Reversed Gravity" })));
    const scriptAt = `/accounts/${CF_ACCOUNT}/workers/scripts/${CF_SCRIPT}`;
    if (api === `/accounts/${CF_ACCOUNT}/workers/domains`) return reply([]);
    if (api === `/accounts/${CF_ACCOUNT}/workers/assets/upload`) {
      assert.equal(url.searchParams.get("base64"), "true");
      if (seen.auth !== `Bearer ${world.uploadJwt}`) return reply(null, 401);
      const form = await new Response(init.body, { headers: { "content-type": headers.get("content-type") } }).formData();
      for (const [hash, file] of form) {
        seen.sent = { hash, type: file.type, text: Buffer.from(await file.text(), "base64").toString() };
        world.held.add(hash);
      }
      const done = world.release.deploy.files.every((f) => world.held.has(f.hash));
      return done ? reply({ jwt: "done-jwt" }, 201) : reply({}, 202);
    }
    if (world.oneWorker && !api.startsWith(`/accounts/${CF_ACCOUNT}/workers/scripts/${world.oneWorker}/`)) return reply(null, 403);
    if (!api.startsWith(scriptAt)) return reply(null, world.accounts.length ? 404 : 403);
    if (seen.auth !== `Bearer ${CF_TOKEN}`) return reply(null, 403);
    const tail = api.slice(scriptAt.length);
    if (tail === "/settings") return reply({ bindings: world.bindings ?? [] });
    if (tail === "/secrets" && method === "PUT") {
      if (world.readOnly) return reply(null, 403);
      world.secrets.push(JSON.parse(init.body));
      return reply({});
    }
    if (tail === "/assets-upload-session") {
      const { manifest } = JSON.parse(init.body);
      seen.manifest = manifest;
      const wanted = [...new Set(Object.values(manifest).map((f) => f.hash))].filter((h) => !world.held.has(h));
      world.uploadJwt = `upload-jwt-${asked.length}`;
      return reply({ jwt: wanted.length ? world.uploadJwt : "done-jwt", buckets: wanted.length ? [wanted] : [] });
    }
    if (tail === "/deployments" && method === "GET") return reply({ deployments: [{ versions: world.deployed }] });
    if (tail === "/deployments" && method === "POST") {
      const { strategy, versions } = JSON.parse(init.body);
      assert.equal(strategy, "percentage");
      world.deployed = versions;
      return reply({ id: `deployment-${asked.length}` });
    }
    if (tail === "/versions" && method === "POST") {
      const form = init.body;
      const id = randomUUIDv4();
      world.versions.push({ id, metadata: JSON.parse(await form.get("metadata").text()), code: await form.get("doklin-cloud-worker.js").text() });
      return reply({ id });
    }
    if (tail === "/schedules" && method === "GET") return reply({ schedules: world.crons.map((cron) => ({ cron })) });
    if (tail === "/schedules" && method === "PUT") {
      world.crons = JSON.parse(init.body).map((s) => s.cron);
      return reply({ schedules: world.crons.map((cron) => ({ cron })) });
    }
    return reply(null, 404);
  };
  try {
    return await fn(asked);
  } finally {
    globalThis.fetch = real;
  }
}
const randomUUIDv4 = () => crypto.randomUUID();
const RUNNING = "00000000-0000-4000-8000-000000000060";
const cloudWorld = (release, more = {}) => ({
  release,
  accounts: [CF_ACCOUNT],
  held: new Set(),
  secrets: [],
  versions: [],
  deployed: [{ version_id: RUNNING, percentage: 100 }],
  crons: [CRON],
  ...more,
});
/** The routes as the superadmin's Mac asks them, the worker holding `token`. */
const asOwner = (token) => (p, opts = {}) => call(p, { token: OWNER, ...opts, bindings: { ...env, CLOUDFLARE_TOKEN: token } });
const NEXT = releaseOf("v9.9.9", THIS_WORKER + 1, {
  "/app.html": "<!doctype html><title>Doklin</title>",
  "/__web/abc/app.js": "console.log('the app')",
  "/__web/abc/same.js": "the same bytes",
  "/__web/abc/again.js": "the same bytes",
  "/fonts/inter.woff2": "font bytes",
});

await test("worker update: only the superadmin's — never a member's, an agent's or the domain's key — and a browser of theirs may", async () => {
  await withCloudflare(cloudWorld(NEXT), async () => {
    const routes = [
      ["GET", "/api/worker"],
      ["PUT", "/api/worker/cloudflare", { paste: CF_TOKEN }],
      ["POST", "/api/worker/update"],
      ["POST", "/api/worker/update/file", { hash: "0".repeat(32) }],
      ["POST", "/api/worker/update/stage"],
      ["POST", "/api/worker/update/switch", { ok: true }],
    ];
    const bot = await addAgent("Updater", ["edit"]);
    for (const [method, p, body] of routes) {
      const member = await call(p, { method, token: MEMBER, device: OTHER_DEVICE, body });
      assert.equal(member.status, 403, `${method} ${p}`);
      assert.equal(member.json.error, "only the workspace's superadmin can do that");
      assert.equal((await as(bot)(p, { method, body })).status, 403, `${method} ${p} is never an agent's`);
      assert.equal((await call(p, { method, token: KEY, body })).status, 403, `${method} ${p} is no sign-in's of the key`);
    }
    assert.equal(db.value("SELECT COUNT(*) FROM settings WHERE key LIKE 'cloudflare.%'"), 0, "none of that connected anything");
    const web = await browser("/api/web/session", {
      method: "POST",
      device: "d-updateweb",
      body: { code: await codeFor("WEBPDATE000000000001", OWNER), deviceId: "d-updateweb", deviceName: "Safari" },
    });
    const status = await browser("/api/worker", { cookie: cookieOf(web), device: "d-updateweb" });
    assert.equal(status.status, 200, status.text);
    assert.equal(status.json.version, THIS_WORKER);
  });
});

await test("worker update: connecting Cloudflare finds this worker with the pasted token and keeps the token as the worker's own secret, nowhere else", async () => {
  const world = cloudWorld(NEXT);
  await withCloudflare(world, async (asked) => {
    const before = await call("/api/worker", { token: OWNER });
    assert.equal(before.status, 200);
    assert.deepEqual(before.json, {
      version: THIS_WORKER,
      connected: false,
      script: CF_SCRIPT,
      latest: { worker: THIS_WORKER + 1, tag: "v9.9.9" },
      update: null,
    });
    const githubAsks = asked.filter((a) => a.url.includes("github.com")).length;
    await call("/api/worker", { token: OWNER });
    assert.equal(asked.filter((a) => a.url.includes("github.com")).length, githubAsks, "the latest release is looked up at most hourly");

    for (const paste of ["", "not a token", `${CF_TOKEN} ${CF_TOKEN}x`, 42]) {
      const bad = await call("/api/worker/cloudflare", { method: "PUT", token: OWNER, body: { paste } });
      assert.equal(bad.status, 400, JSON.stringify(paste));
      assert.equal(bad.json.error, "That isn't a Cloudflare API token: copy the whole token Cloudflare showed.");
    }
    // A token Cloudflare won't name an account for.
    world.accounts = [];
    const unnamed = await call("/api/worker/cloudflare", { method: "PUT", token: OWNER, body: { paste: CF_TOKEN } });
    assert.equal(unnamed.status, 422);
    assert.match(unnamed.json.error, /^Cloudflare won't say which account this token is for\. Paste the test command/);
    // One that may read the worker and not change it.
    world.readOnly = true;
    const command = `curl "https://api.cloudflare.com/client/v4/accounts/${CF_ACCOUNT}/tokens/verify" \\\n-H "Authorization: Bearer ${CF_TOKEN}"`;
    const readOnly = await call("/api/worker/cloudflare", { method: "PUT", token: OWNER, body: { paste: command } });
    assert.equal(readOnly.status, 422);
    assert.equal(readOnly.json.error, `This token can see the worker ${CF_SCRIPT} but not change it. Make one with Editor on Workers, not a read-only role.`);
    assert.deepEqual(world.secrets, []);
    assert.equal(db.value("SELECT COUNT(*) FROM settings WHERE key LIKE 'cloudflare.%'"), 0);

    // Cloudflare's test command names the account, so nobody asks which.
    world.readOnly = false;
    const listed = asked.filter((a) => a.path === "/client/v4/accounts").length;
    const connected = await call("/api/worker/cloudflare", { method: "PUT", token: OWNER, body: { paste: command } });
    assert.equal(connected.status, 200, connected.text);
    assert.equal(connected.json.connected, true);
    assert.equal(asked.filter((a) => a.path === "/client/v4/accounts").length, listed);
    assert.deepEqual(world.secrets, [{ name: "CLOUDFLARE_TOKEN", text: CF_TOKEN, type: "secret_text" }]);
    assert.deepEqual(db.rows("SELECT key, value FROM settings WHERE key LIKE 'cloudflare.%' ORDER BY key"), [
      { key: "cloudflare.account", value: CF_ACCOUNT },
      { key: "cloudflare.script", value: CF_SCRIPT },
    ]);
    assert.ok(!JSON.stringify(db.rows("SELECT * FROM settings")).includes(CF_TOKEN), "the token is in no row");
    assert.ok(!connected.text.includes(CF_TOKEN), "and in no answer");

    // The token alone, from a token Cloudflare names its account to.
    world.accounts = [CF_ACCOUNT];
    const alone = await call("/api/worker/cloudflare", { method: "PUT", token: OWNER, body: { paste: `  ${CF_TOKEN}\n` } });
    assert.equal(alone.status, 200, alone.text);
    assert.equal(world.secrets.length, 2);
  });
});

await test("worker update: a token made for this one worker connects with Cloudflare's test command, found by Doklin's naming; one made for another worker is told which it must be", async () => {
  const world = cloudWorld(NEXT, { oneWorker: "doklin-somewhere-else" });
  await withCloudflare(world, async (asked) => {
    const named = await call("/api/worker", { token: OWNER });
    assert.equal(named.json.script, CF_SCRIPT, "the answer names the worker the token is made for");

    const alone = await call("/api/worker/cloudflare", { method: "PUT", token: OWNER, body: { paste: CF_TOKEN } });
    assert.equal(alone.status, 422);
    assert.match(alone.json.error, /^Cloudflare won't say which account this token is for\. Paste the test command/);

    const command = `curl "https://api.cloudflare.com/client/v4/accounts/${CF_ACCOUNT}/tokens/verify" \\\n-H "Authorization: Bearer ${CF_TOKEN}"`;
    const elsewhere = await call("/api/worker/cloudflare", { method: "PUT", token: OWNER, body: { paste: command } });
    assert.equal(elsewhere.status, 422);
    assert.equal(
      elsewhere.json.error,
      `This token can't reach ${CF_SCRIPT}, the worker serving notes.example.com. Make it on the Cloudflare account that worker is on, for that worker, with Editor on Workers.`,
    );
    assert.deepEqual(world.secrets, []);

    world.oneWorker = CF_SCRIPT;
    const domains = asked.filter((a) => a.path.endsWith("/workers/domains")).length;
    const connected = await call("/api/worker/cloudflare", { method: "PUT", token: OWNER, body: { paste: command } });
    assert.equal(connected.status, 200, connected.text);
    assert.equal(connected.json.script, CF_SCRIPT);
    assert.equal(asked.filter((a) => a.path.endsWith("/workers/domains")).length, domains + 1, "the domain was asked of Cloudflare, which wouldn't say");
    assert.deepEqual(world.secrets, [{ name: "CLOUDFLARE_TOKEN", text: CF_TOKEN, type: "secret_text" }]);
  });
});

await test("worker update: the latest release goes up beside the running worker in short steps, files Cloudflare already holds skipped, and nobody is sent to it until the switch", async () => {
  const world = cloudWorld(NEXT);
  world.held.add(NEXT.deploy.files[0].hash);
  await withCloudflare(world, async (asked) => {
    const waiting = await call("/api/worker/update", { method: "POST", token: OWNER });
    assert.equal(waiting.status, 503, "a secret Cloudflare hasn't put in place yet");
    assert.equal(waiting.json.error, "Cloudflare is still putting the token in place — try again in a minute.");
    const owner = asOwner(CF_TOKEN);

    const started = await owner("/api/worker/update", { method: "POST" });
    assert.equal(started.status, 200, started.text);
    const wanted = [...new Set(NEXT.deploy.files.slice(1).map((f) => f.hash))].sort();
    assert.deepEqual(started.json, { phase: "files", worker: THIS_WORKER + 1, tag: "v9.9.9", files: wanted });
    const session = asked.find((a) => a.path.endsWith("/assets-upload-session"));
    assert.deepEqual(
      session.manifest,
      Object.fromEntries(NEXT.deploy.files.map((f) => [f.path, { hash: f.hash, size: f.size }])),
      "Cloudflare is told of every file, so it keeps the ones it holds",
    );
    assert.equal(world.deployed.length, 1, "nothing is staged yet");

    assert.equal((await owner("/api/worker/update/stage", { method: "POST" })).status, 409, "not before the files are there");
    assert.equal((await owner("/api/worker/update/file", { method: "POST", body: { hash: "f".repeat(32) } })).status, 404);
    assert.equal((await owner("/api/worker/update/file", { method: "POST", body: { hash: "nope" } })).status, 400);
    let left = wanted.length;
    for (const hash of wanted) {
      const sent = await owner("/api/worker/update/file", { method: "POST", body: { hash } });
      assert.equal(sent.status, 200, sent.text);
      assert.deepEqual(sent.json, { left: (left -= 1) });
      const file = NEXT.deploy.files.find((f) => f.hash === hash);
      const upload = asked.findLast((a) => a.path.endsWith("/workers/assets/upload"));
      assert.deepEqual(upload.sent, { hash, type: file.type, text: Buffer.from(NEXT.b64.slice(file.at, file.at + file.length), "base64").toString() });
      assert.equal(asked.findLast((a) => a.url.endsWith("/doklin-cloud-web.b64")).headers.get("range"), `bytes=${file.at}-${file.at + file.length - 1}`);
    }
    const again = await owner("/api/worker/update/file", { method: "POST", body: { hash: wanted[0] } });
    assert.deepEqual(again.json, { left: 0 }, "a file sent twice is sent once");

    const status = await owner("/api/worker");
    assert.deepEqual(
      { ...status.json.update, at: typeof status.json.update.at },
      { phase: "files", worker: THIS_WORKER + 1, tag: "v9.9.9", files: wanted.length, sent: wanted.length, by: (await call("/api/meta", { token: OWNER })).json.you.memberId, at: "number", error: null },
    );

    const staged = await owner("/api/worker/update/stage", { method: "POST" });
    assert.equal(staged.status, 200, staged.text);
    const [version] = world.versions;
    assert.deepEqual(staged.json, { phase: "staged", worker: THIS_WORKER + 1, tag: "v9.9.9", header: `${CF_SCRIPT}="${version.id}"` });
    assert.equal(version.code, NEXT.code);
    assert.deepEqual(version.metadata, {
      main_module: "doklin-cloud-worker.js",
      compatibility_date: "2025-05-05",
      bindings: [RATE_LIMIT],
      keep_bindings: ["r2_bucket", "d1", "secret_text", "secret_key", "plain_text", "json"],
      assets: { jwt: "done-jwt", config: { _headers: NEXT.deploy.headers } },
      annotations: { "workers/message": "Doklin v9.9.9", "workers/tag": "v9.9.9" },
    });
    assert.deepEqual(world.deployed, [
      { version_id: RUNNING, percentage: 100 },
      { version_id: version.id, percentage: 0 },
    ]);
    assert.ok(!asked.some((a) => a.method === "PUT" && a.path.endsWith("/schedules")), "the sweep's schedule is the release's already");
    assert.deepEqual((await owner("/api/worker/update", { method: "POST" })).json, staged.json, "starting again carries on");
    assert.deepEqual((await owner("/api/worker/update/stage", { method: "POST" })).json, staged.json, "and staging again stages nothing more");
    assert.equal(world.versions.length, 1);

    // The client asked the new version and it would not do.
    const failed = await owner("/api/worker/update/switch", { method: "POST", body: { ok: false, why: "The new worker answered 500." } });
    assert.equal(failed.status, 200, failed.text);
    assert.deepEqual(world.deployed, [{ version_id: RUNNING, percentage: 100 }], "everyone stays where they were");
    assert.equal(failed.json.update.phase, "failed");
    assert.equal(failed.json.update.error, "The new worker answered 500.");
    assert.equal((await owner("/api/worker/update/switch", { method: "POST", body: { ok: true } })).status, 409, "nothing waits to be switched to");

    // Again: every file is there now, so it goes straight to the stage.
    const restarted = await owner("/api/worker/update", { method: "POST" });
    assert.deepEqual(restarted.json, { phase: "files", worker: THIS_WORKER + 1, tag: "v9.9.9", files: [] });
    const restaged = await owner("/api/worker/update/stage", { method: "POST" });
    const second = world.versions[1];
    assert.equal(restaged.json.header, `${CF_SCRIPT}="${second.id}"`);
    assert.equal(second.metadata.assets.jwt, "done-jwt");
    const switched = await owner("/api/worker/update/switch", { method: "POST", body: { ok: true } });
    assert.equal(switched.status, 200, switched.text);
    assert.deepEqual(world.deployed, [{ version_id: second.id, percentage: 100 }]);
    assert.equal(switched.json.update.phase, "switched");
    const twice = await owner("/api/worker/update/switch", { method: "POST", body: { ok: true } });
    assert.equal(twice.status, 200, "a switch whose answer was lost, asked again, is done");
    assert.deepEqual(world.deployed, [{ version_id: second.id, percentage: 100 }]);
  });
});

await test("worker update: nothing newer is nothing to do, a release that moves the sweep moves it, an update left past an hour starts over, and Cloudflare out of reach changes nothing", async () => {
  const owner = asOwner(CF_TOKEN);
  await withCloudflare(cloudWorld(releaseOf("v1.0.0", THIS_WORKER, { "/app.html": "same" })), async () => {
    assert.deepEqual((await owner("/api/worker/update", { method: "POST" })).json, { phase: "current", worker: THIS_WORKER });
  });

  const moved = releaseOf("v9.9.10", THIS_WORKER + 2, { "/app.html": "later" }, { crons: ["5 4 * * *"] });
  const world = cloudWorld(moved);
  await withCloudflare(world, async () => {
    const started = await owner("/api/worker/update", { method: "POST" });
    assert.equal(started.json.files.length, 1);
    // An hour on, Cloudflare has forgotten what it was sent.
    db.run("UPDATE worker_update SET at = at - ?", 2 * HOUR);
    assert.equal((await owner("/api/worker")).json.update.phase, "stopped");
    assert.equal((await owner("/api/worker/update/file", { method: "POST", body: { hash: started.json.files[0] } })).status, 409);
    const over = await owner("/api/worker/update", { method: "POST" });
    assert.deepEqual(over.json.files, started.json.files, "it starts over");
    assert.equal((await owner("/api/worker/update/file", { method: "POST", body: { hash: over.json.files[0] } })).json.left, 0);
    assert.equal((await owner("/api/worker/update/stage", { method: "POST" })).status, 200);
    assert.deepEqual(world.crons, ["5 4 * * *"], "the release's schedule for the sweep");

    world.offline = true;
    const unreachable = await owner("/api/worker/update/switch", { method: "POST", body: { ok: true } });
    assert.equal(unreachable.status, 502);
    assert.equal(unreachable.json.error, "Cloudflare wouldn't switch the worker's version (Cloudflare couldn't be reached). Nothing changed — try the update again.");
    world.offline = false;
    assert.equal((await owner("/api/worker")).json.update.phase, "staged", "still waiting to be switched to");
  });
});

if (bundlePath) {
  await test("worker update: the release's description, as the bundle script wrote it, names every file of the web directory by wrangler's hash and where its base64 sits — and this worker reads it", async () => {
    const { createBLAKE3 } = await import("hash-wasm");
    const dist = path.dirname(path.resolve(bundlePath));
    const deploy = JSON.parse(readFileSync(path.join(dist, "doklin-cloud-deploy.json"), "utf8"));
    const b64 = readFileSync(path.join(dist, "doklin-cloud-web.b64"), "latin1");
    const hasher = await createBLAKE3();
    const walk = (dir, prefix = "") =>
      readdirSync(path.join(dir, prefix), { withFileTypes: true }).flatMap((e) =>
        e.isDirectory() ? walk(dir, path.join(prefix, e.name)) : [path.join(prefix, e.name).split(path.sep).join("/")],
      );
    const names = walk(webDir).filter((n) => n !== "_headers").sort();
    assert.deepEqual(deploy.files.map((f) => f.path.slice(1)), names, "every file but _headers, which goes with the version");
    assert.equal(deploy.headers, readFileSync(path.join(webDir, "_headers"), "utf8"));
    assert.equal(deploy.worker, THIS_WORKER);
    let at = 0;
    for (const f of deploy.files) {
      const bytes = readFileSync(path.join(webDir, f.path.slice(1)));
      assert.equal(f.at, at, f.path);
      assert.equal(b64.slice(f.at, f.at + f.length), bytes.toString("base64"), f.path);
      assert.equal(f.size, bytes.length);
      assert.equal(f.hash, hasher.init().update(bytes.toString("base64")).update(path.extname(f.path).slice(1)).digest("hex").slice(0, 32));
      at += f.length;
    }
    assert.equal(b64.length, at);

    const real = { tag: deploy.tag, deploy: { ...deploy, worker: THIS_WORKER + 1 }, b64, code: "export default {}" };
    // No update under way: the one above is left waiting to be switched to.
    db.run("DELETE FROM worker_update");
    db.run("DELETE FROM worker_update_files");
    await withCloudflare(cloudWorld(real), async () => {
      const started = await asOwner(CF_TOKEN)("/api/worker/update", { method: "POST" });
      assert.equal(started.status, 200, started.text);
      assert.equal(started.json.files.length, new Set(deploy.files.map((f) => f.hash)).size);
    });
  });
}

/* ---------- What the Cloudflare account used (usage.ts) ---------- */

const ymd = (ms) => new Date(ms).toISOString().slice(0, 10);
const USAGE_DB = "e9575ca0-0000-4000-8000-0000000000d1";
const OTHER_DB = "c0a4346c-0000-4000-8000-0000000000d2";
/** The worker's bindings as Cloudflare's settings list them. */
const USAGE_BINDINGS = [
  { name: "CLOUDFLARE_TOKEN", type: "secret_text" },
  { name: "DATA", type: "r2_bucket", bucket_name: CF_SCRIPT },
  { name: "DB", type: "d1", id: USAGE_DB, database_id: USAGE_DB },
];
/** What Cloudflare's analytics answer, in its shapes: rows in no order, a
 *  day before the window, another database and another bucket on the
 *  account, CPU in microseconds. */
function usageAnalytics(now = Date.now()) {
  const [today, yesterday, longAgo] = [ymd(now), ymd(now - DAY), ymd(now - 40 * DAY)];
  return {
    domainRequests: [
      { dimensions: { date: yesterday }, quantiles: { cpuTimeP50: 2146, cpuTimeP99: 36995 }, sum: { requests: 2730 } },
      { dimensions: { date: longAgo }, quantiles: { cpuTimeP50: 1000, cpuTimeP99: 2000 }, sum: { requests: 99 } },
      { dimensions: { date: today }, quantiles: { cpuTimeP50: 3386, cpuTimeP99: 18624 }, sum: { requests: 1890 } },
    ],
    cutOffs: [{ dimensions: { date: yesterday }, sum: { requests: 60 } }],
    accountRequests: [
      { dimensions: { date: today }, sum: { requests: 3480 } },
      { dimensions: { date: yesterday }, sum: { requests: 5580 } },
    ],
    rows: [
      { dimensions: { databaseId: USAGE_DB, date: yesterday }, sum: { rowsRead: 360290, rowsWritten: 61950 } },
      { dimensions: { databaseId: OTHER_DB, date: yesterday }, sum: { rowsRead: 10, rowsWritten: 50 } },
      { dimensions: { databaseId: USAGE_DB, date: today }, sum: { rowsRead: 26360, rowsWritten: 1270 } },
    ],
    databases: [
      { dimensions: { databaseId: OTHER_DB }, max: { databaseSizeBytes: 12288 } },
      { dimensions: { databaseId: USAGE_DB }, max: { databaseSizeBytes: 7467008 } },
    ],
    buckets: [
      { dimensions: { bucketName: "reports" }, max: { metadataSize: 0, objectCount: 3, payloadSize: 1000 } },
      { dimensions: { bucketName: CF_SCRIPT }, max: { metadataSize: 106053, objectCount: 2708, payloadSize: 86111941 } },
    ],
    operations: [
      { dimensions: { actionType: "ListObjects", bucketName: CF_SCRIPT }, sum: { requests: 314 } },
      { dimensions: { actionType: "PutObject", bucketName: CF_SCRIPT }, sum: { requests: 10950 } },
      { dimensions: { actionType: "GetObject", bucketName: CF_SCRIPT }, sum: { requests: 28960 } },
      { dimensions: { actionType: "HeadObject", bucketName: CF_SCRIPT }, sum: { requests: 28770 } },
      { dimensions: { actionType: "DeleteObjects", bucketName: CF_SCRIPT }, sum: { requests: 41 } },
      { dimensions: { actionType: "GetObject", bucketName: "reports" }, sum: { requests: 5 } },
    ],
  };
}
let USAGE_OWNER;
let USAGE_MEMBER;

await test("usage: the superadmin's and the owners' — never a member's, an agent's or the key's — and a browser of theirs may", async () => {
  USAGE_OWNER = await joinAs("usage-owner@example.com", "Uma", "SAGEWNER000000000001", "d-uma");
  USAGE_MEMBER = await joinAs("usage-member@example.com", "Ugo", "SAGEMEMBER0000000001", "d-ugo");
  assert.equal(
    (await call(`/api/auth/members/${USAGE_OWNER.member.id}`, { method: "PATCH", token: OWNER, body: { role: "owner" } })).status,
    200,
  );
  await withCloudflare(cloudWorld(NEXT, { analytics: usageAnalytics(), bindings: USAGE_BINDINGS }), async () => {
    const bindings = { ...env, CLOUDFLARE_TOKEN: CF_TOKEN };
    const member = await call("/api/usage", { token: USAGE_MEMBER.token, device: "d-ugo", bindings });
    assert.equal(member.status, 403);
    assert.equal(member.json.error, "only an owner can do that");
    const bot = await addAgent("Counter", ["edit"]);
    assert.equal((await as(bot)("/api/usage")).status, 403, "never an agent's");
    assert.equal((await call("/api/usage", { token: KEY, bindings })).status, 403, "no sign-in's of the key");
    const owner = await call("/api/usage", { token: USAGE_OWNER.token, device: "d-uma", bindings });
    assert.equal(owner.status, 200, owner.text);
    assert.equal((await call("/api/usage", { token: OWNER, bindings })).status, 200);
    assert.equal((await call("/api/usage", { method: "POST", token: OWNER, bindings })).status, 405);
    assert.ok((await call("/api/meta", { token: USAGE_OWNER.token, device: "d-uma" })).json.you.can.includes("usage.see"));

    const web = await browser("/api/web/session", {
      method: "POST",
      device: "d-umaweb",
      body: { code: await codeFor("SAGEWEB0000000000001", USAGE_OWNER.token), deviceId: "d-umaweb", deviceName: "Safari" },
    });
    const seen = await browser("/api/usage", { cookie: cookieOf(web), device: "d-umaweb", bindings });
    assert.equal(seen.status, 200, seen.text);
  });
});

await test("usage: one question to Cloudflare's analytics, each number this domain's and the account's, by UTC day, against the plan's allowances — and nothing written", async () => {
  const world = cloudWorld(NEXT, { analytics: usageAnalytics(), bindings: USAGE_BINDINGS });
  await withCloudflare(world, async (asked) => {
    const owner = asOwner(CF_TOKEN);
    const before = db.value("SELECT COUNT(*) FROM settings");
    const now = Date.now();
    const got = await owner("/api/usage");
    assert.equal(got.status, 200, got.text);
    const u = got.json;

    const toCloudflare = asked.filter((a) => a.url.startsWith("https://api.cloudflare.com/"));
    assert.deepEqual(
      toCloudflare.map((a) => `${a.method} ${a.path}`).sort(),
      ["GET /client/v4/accounts/0123456789abcdef0123456789abcdef/workers/scripts/doklin-notes-example-com/settings", "POST /client/v4/graphql"],
      "its settings, for which database and bucket are its own, and one query",
    );
    const { variables } = toCloudflare.find((a) => a.path.endsWith("/graphql")).graphql;
    assert.deepEqual(
      { account: variables.account, script: variables.script, since: variables.since, month: variables.month },
      { account: CF_ACCOUNT, script: CF_SCRIPT, since: ymd(now - 30 * DAY), month: `${ymd(now).slice(0, 7)}-01` },
    );
    assert.ok(toCloudflare.every((a) => a.auth === `Bearer ${CF_TOKEN}`), "with the worker's own token");

    assert.equal(u.plan, "free");
    assert.ok(Math.abs(u.at - now) < 5000);
    assert.equal(u.days.length, 31, "today and the 30 days before it");
    assert.deepEqual([u.days[0].day, u.days.at(-1).day], [ymd(now - 30 * DAY), ymd(now)], "oldest first");
    assert.deepEqual(u.days.at(-1), {
      day: ymd(now),
      requests: { domain: 1890, account: 3480 },
      cutOff: 0,
      cpuMedian: 3.4,
      cpuSlowest: 18.6,
      rowsRead: { domain: 26360, account: 26360 },
      rowsWritten: { domain: 1270, account: 1270 },
    });
    assert.deepEqual(u.days.at(-2), {
      day: ymd(now - DAY),
      requests: { domain: 2730, account: 5580 },
      cutOff: 60,
      cpuMedian: 2.1,
      cpuSlowest: 37,
      rowsRead: { domain: 360290, account: 360300 },
      rowsWritten: { domain: 61950, account: 62000 },
    });
    assert.deepEqual(
      u.days[0],
      { day: ymd(now - 30 * DAY), requests: { domain: 0, account: 0 }, cutOff: 0, cpuMedian: null, cpuSlowest: null, rowsRead: { domain: 0, account: 0 }, rowsWritten: { domain: 0, account: 0 } },
      "a day Cloudflare has no row for counted nothing; one before the window isn't in it",
    );
    assert.deepEqual(u.database, { domain: 7467008, account: 7479296 });
    assert.deepEqual(u.bucket, { domain: 86217994, account: 86218994 });
    assert.equal(u.objects, 2708);
    assert.equal(u.month, `${ymd(now).slice(0, 7)}-01`);
    assert.deepEqual(u.classA, { domain: 11264, account: 11264 }, "writes and lists");
    assert.deepEqual(u.classB, { domain: 57730, account: 57735 }, "reads; deletes are free");
    assert.deepEqual(u.allowances, {
      requests: { amount: 100_000, per: "day" },
      rowsRead: { amount: 5_000_000, per: "day" },
      rowsWritten: { amount: 100_000, per: "day" },
      database: 500e6,
      databases: 5e9,
      bucket: 10e9,
      classA: 1_000_000,
      classB: 10_000_000,
      cpuMs: 10,
    });
    assert.equal(FREE_LIMITS.cap, u.allowances.requests.amount, "the same number every device paces itself by");
    assert.equal(db.value("SELECT COUNT(*) FROM settings"), before, "nothing written");

    // The plan the superadmin says the account is on is what it's set against.
    assert.equal((await call("/api/settings/plan", { method: "PUT", token: OWNER, body: { plan: "paid" } })).status, 200);
    const paid = (await owner("/api/usage")).json;
    assert.equal(paid.plan, "paid");
    assert.deepEqual(paid.allowances.requests, { amount: 10_000_000, per: "month" });
    assert.deepEqual(paid.allowances.rowsWritten, { amount: 50_000_000, per: "month" });
    assert.equal(paid.allowances.cpuMs, null);
    assert.equal((await call("/api/settings/plan", { method: "PUT", token: OWNER, body: { plan: "free" } })).status, 200);
  });
});

await test("usage: a token missing, not in place yet, without Account Analytics Read, or no longer accepted, and Cloudflare out of reach, each say so — what to do to the superadmin, whose it is to an owner", async () => {
  const owner = asOwner(CF_TOKEN);
  const anOwner = (opts = {}) => call("/api/usage", { token: USAGE_OWNER.token, device: "d-uma", bindings: { ...env, CLOUDFLARE_TOKEN: CF_TOKEN }, ...opts });

  // Not connected: no account, no worker found yet.
  const kept = db.rows("SELECT key, value FROM settings WHERE key LIKE 'cloudflare.%'");
  assert.equal(kept.length, 2, "connected by the tests before");
  db.run("DELETE FROM settings WHERE key LIKE 'cloudflare.%'");
  await withCloudflare(cloudWorld(NEXT, { analytics: usageAnalytics(), bindings: USAGE_BINDINGS }), async (asked) => {
    const none = await owner("/api/usage");
    assert.equal(none.status, 409);
    assert.match(none.json.error, /^Connect Cloudflare first, under Update the worker/);
    const theirs = await anOwner();
    assert.equal(theirs.status, 409);
    assert.match(theirs.json.error, /The superadmin connects it once, under Update the worker/);
    assert.equal(asked.length, 0, "Cloudflare isn't asked");
  });
  for (const { key, value } of kept) db.run("INSERT INTO settings (key, value) VALUES (?, ?)", key, value);

  await withCloudflare(cloudWorld(NEXT, { bindings: USAGE_BINDINGS }), async () => {
    const waiting = await asOwner(undefined)("/api/usage");
    assert.equal(waiting.status, 503, "the secret not in place yet");
    assert.match(waiting.json.error, /try again in a minute/);

    const refused = await owner("/api/usage");
    assert.equal(refused.status, 409, refused.text);
    assert.match(refused.json.error, /add Account Analytics with Read/);
    assert.match(refused.json.error, /nothing needs pasting again/);
    const theirs = await anOwner();
    assert.equal(theirs.status, 409);
    assert.match(theirs.json.error, /the superadmin adds Account Analytics with Read/);

    const gone = await asOwner("cf_Gone-0123456789abcdefghijKLMNOP")("/api/usage");
    assert.equal(gone.status, 409, gone.text);
    assert.match(gone.json.error, /no longer accepts the worker’s token/);
  });

  await withCloudflare(cloudWorld(NEXT, { offline: true }), async () => {
    const away = await owner("/api/usage");
    assert.equal(away.status, 502);
    assert.match(away.json.error, /try again in a moment/);
  });
});

await test("wipe: the superadmin's, confirmed, empties the bucket and frees the domain for a new binding", async () => {
  const member = await call("/api/admin/wipe", { method: "POST", token: MEMBER, body: { confirm: "wipe" } });
  assert.equal(member.status, 403);
  assert.equal((await call("/api/admin/wipe", { method: "POST", token: OWNER, body: {} })).status, 400);
  assert.equal((await call("/api/admin/wipe", { token: OWNER })).status, 405);
  assert.ok(fake.store.size > 0, "there is data to wipe");
  assert.ok([...fake.store.keys()].some((k) => k.startsWith("versions/")), "the version store is in the bucket");
  // An agent, a login code nobody has used, and a search mirror: all of it is the domain's.
  const doomed = await addAgent("Doomed", ["edit"]);
  const unusedBody = nextCodeBody();
  assert.equal((await newCode(doomed.id, unusedBody)).status, 201);
  let searched;
  for (let round = 0; round < 50 && (searched = await as(doomed)(searchUrl("anything"))).status === 202; round += 1);
  assert.equal(searched.status, 200);
  for (const table of ["agents", "agent_tokens", "agent_codes", "search_text", "search_at"]) {
    assert.ok(db.value(`SELECT COUNT(*) FROM ${table}`) > 0, `${table} holds something to wipe`);
  }
  assert.equal((await as(doomed)("/api/admin/wipe", { method: "POST", body: { confirm: "wipe" } })).status, 403, "never an agent's to do");
  assert.ok(db.value("SELECT COUNT(*) FROM removed_tokens") > 0, "credentials were taken away along the way");
  // Every space is the domain's too: a folder nobody is left in, people's Privates, their lists and pages.
  for (const table of ["spaces", "space_members", "sections", "files", "pages"]) {
    assert.ok(db.value(`SELECT COUNT(*) FROM ${table}`) > 0, `${table} holds something to wipe`);
  }
  assert.ok([...fake.store.keys()].some((k) => k.startsWith("spaces/")), "and what they stored is in the bucket");
  // So is what people were told.
  assert.equal((await call("/api/notifications/mentions", { method: "POST", token: OWNER, body: { items: [{ space: "", file: "f-doomed01", people: [ALICE.id] }] } })).status, 202);
  assert.ok(db.value("SELECT COUNT(*) FROM notifications") > 0);
  // And which phones are told while their app is closed.
  assert.equal((await signUp(OWNER, DEVICE, { address: "d0".repeat(32), env: "production", key: pushKey(), keyId: "00000000000000d0" })).status, 204);
  assert.ok(db.value("SELECT COUNT(*) FROM push_devices") > 0);
  // The plan and today's spend are the Cloudflare account's, not the workspace's.
  assert.equal((await call("/api/settings/plan", { method: "PUT", token: OWNER, body: { plan: "paid" } })).status, 200);
  await call("/api/poll", { token: OWNER, headers: { "x-doklin-used": "4321" } });
  const spent = db.value("SELECT SUM(requests) FROM usage");
  assert.ok(spent >= 4321);

  // The Drive is the domain's too: its objects, its uploads under way, its rows. One object is
  // under a bucket lock the worker cannot see, in a bucket that refuses a whole call for it.
  const driveObjects = driveKeys().filter((k) => k.startsWith("drive/"));
  assert.ok(driveObjects.length > 5, "the Drive holds something to wipe");
  assert.equal((await owner("/uploads", { method: "POST", body: { folder: "", name: "never finished.txt", size: 3 } })).status, 201);
  assert.ok(fake.uploads.size > 0);
  for (const table of ["drive_sections", "drive_folders", "drive_files", "drive_versions", "drive_uploads"]) {
    assert.ok(db.value(`SELECT COUNT(*) FROM ${table}`) > 0, `${table} holds something to wipe`);
  }
  const held = driveObjects[Math.floor(driveObjects.length / 2)];
  fake.locked = (key) => key === held;
  fake.lockRefusesAll = true;

  let res;
  const rounds = [];
  for (let round = 0; round < 10; round += 1) {
    fake.calls.length = 0;
    res = await call("/api/admin/wipe", { method: "POST", token: OWNER, body: { confirm: "wipe" } });
    assert.equal(res.status, 200, res.text);
    rounds.push(fake.calls.length);
    if (!res.json.remaining) break;
  }
  assert.equal(res.json.remaining, false);
  assert.ok(res.json.purged > 0);
  assert.ok(rounds.every((n) => n <= 40), `each round within 40 calls to the bucket: ${rounds}`);
  // What the lock holds is passed over and counted, and everything else of the Drive is gone.
  assert.equal(res.json.driveKept, 1);
  assert.deepEqual([...fake.store.keys()], [held]);
  assert.equal(fake.uploads.size, 0, "every upload under way is aborted");
  assert.equal(db.value("SELECT COUNT(*) FROM settings WHERE key = 'drive.wipe'"), 0, "where the wipe was is not kept");
  for (const table of DRIVE_TABLES) assert.equal(db.value(`SELECT COUNT(*) FROM ${table}`), 0, table);
  fake.locked = null;
  fake.lockRefusesAll = false;
  fake.store.delete(held);
  assert.equal(fake.store.size, 0, "the bucket is completely empty — the version store included");

  // Every person the domain knew goes with it, the superadmin and the device
  // that asked included.
  assert.equal(db.value("SELECT COUNT(*) FROM members"), 0, "nobody is left");
  assert.equal(db.value("SELECT COUNT(*) FROM tokens"), 0);
  assert.equal(db.value("SELECT COUNT(*) FROM invites"), 0);
  assert.equal(db.value("SELECT COUNT(*) FROM presence"), 0, "and nobody is here");
  assert.equal(db.value("SELECT COUNT(*) FROM leases"), 0, "…or holding anything");
  // A wiped domain refuses everybody's token and has taken nobody's away:
  // Alice's Mac stops syncing and keeps its copy, so it is a bare 401.
  assert.equal(db.value("SELECT COUNT(*) FROM removed_tokens"), 0);
  assert.equal(db.value("SELECT COUNT(*) FROM superadmin"), 0);
  for (const token of [MEMBER, OWNER]) {
    const stranded = await call("/api/meta", { token });
    assert.equal(stranded.status, 401);
    assert.deepEqual(stranded.json, { error: "unauthorized" });
  }
  // The keys traded here stay spent: the one the domain was set up with
  // cannot set it up again. A fresh one, put on the account, is the way in.
  assert.equal(db.value("SELECT COUNT(*) FROM spent_keys WHERE hash = ?", sha256(KEY)), 1);
  // So do the plan the account is on and what it has spent today: the next
  // workspace on this domain is on the same account, on the same day.
  assert.equal(db.value("SELECT value FROM settings WHERE key = 'plan'"), "paid");
  assert.equal(db.value("SELECT SUM(requests) FROM usage"), spent);
  assert.equal((await recover(KEY, { email: "sherin@example.com" })).json.code, "key_spent");
  env.OWNER_TOKEN = "a-fresh-key";
  const fresh = await recover("a-fresh-key", { email: "sherin@example.com", name: "Sherin" });
  assert.equal(fresh.status, 201);
  OWNER = fresh.json.token;
  // Agents go the same way, and the mirror of a workspace that is gone with them.
  for (const table of ["agents", "agent_tokens", "agent_codes", "search_text", "search_at"]) {
    assert.equal(db.value(`SELECT COUNT(*) FROM ${table}`), 0, `${table} is empty`);
  }
  // And no space outlives the workspace it was in.
  for (const table of ["spaces", "space_members", "sections", "files", "pages", "mounts", "notifications", "push_devices"]) {
    assert.equal(db.value(`SELECT COUNT(*) FROM ${table}`), 0, `${table} is empty`);
  }
  assert.equal((await call("/api/spaces", { token: OWNER })).status, 200);
  assert.deepEqual((await call("/api/spaces", { token: OWNER })).json.spaces, []);
  assert.equal((await as(doomed)("/api/agent/me")).status, 401, "an agent's token died with its row");
  assert.equal((await loginWith(agentCode(unusedBody))).status, 401, "and so did the code somebody was still holding");
  assert.deepEqual((await call("/api/auth/agents", { token: OWNER })).json.agents, [], "a rebound domain inherits no ghost agents");
  assert.deepEqual(
    (await call("/api/auth/members", { token: OWNER })).json.members.map((m) => [m.email, m.role, m.devices]),
    [["sherin@example.com", "superadmin", 1]],
    "nobody but who just came in",
  );
  const meta = await call("/api/meta", { token: OWNER });
  assert.equal(meta.status, 200);
  assert.equal(meta.json.workspace, null, "the domain is free");
  assert.equal((await call("/api/files", { token: OWNER })).status, 404);

  // The database is emptied, not dropped: the schema is re-run so the next
  // binding finds a migrated database rather than a half-built one.
  assert.deepEqual(db.tables(), D1_TABLES);
  assert.equal(db.value("SELECT schema_version FROM meta WHERE key = 'schema'"), D1_SCHEMA);
  assert.equal(meta.json.d1, D1_SCHEMA, "…and the probe still says so");

  const rebound = await call("/api/workspace", {
    method: "POST",
    token: OWNER,
    device: null,
    body: { name: "Sherin's <Notes>" },
  });
  assert.equal(rebound.status, 201, "a wiped domain binds again");
  assert.notEqual(rebound.json.id, ws.id, "as a new workspace");
  assert.equal(rebound.json.createdBy.deviceId, null, "no device header, no attribution");
  assert.equal(rebound.json.createdBy.deviceName, "Sherin", "a nameless device is named for its person");
  const landing = await call("/", { device: null });
  assert.ok(landing.text.includes("<h1>Sherin&#39;s &lt;Notes&gt;</h1>"), "the name is escaped on the landing page");
  assert.ok(landing.text.includes("<title>Sherin&#39;s &lt;Notes&gt; · Doklin</title>"));
});

/* ---------- Clients older than the release marked mandatory, and tabs of another release ---------- */

/** The release this worker and its browser version are built from: package.json's. */
const RELEASE = JSON.parse(readFileSync(path.join(workerDir, "..", "package.json"), "utf8")).version;

/** version.ts's minimums, as the worker under test was built with them. */
const shippedMinimum = (name) =>
  readFileSync(path.join(workerDir, "src", "version.ts"), "utf8").match(new RegExp(`^export const ${name} = "([^"]+)";$`, "m"))[1];

/** A plugin giving the compiled worker these minimums instead. */
const minimums = (app, ios) => ({
  name: "doklin:minimums",
  transform(code, id) {
    if (!id.endsWith(`${path.sep}src${path.sep}version.ts`)) return null;
    return code
      .replace(/^export const MINIMUM_APP = "[^"]+";$/m, `export const MINIMUM_APP = "${app}";`)
      .replace(/^export const MINIMUM_IOS = "[^"]+";$/m, `export const MINIMUM_IOS = "${ios}";`);
  },
});

/** One request to `w` as `client` says it is (null: no header). */
async function asClient(w, client, pathname = "/api/meta", init = {}) {
  const headers = client === null ? {} : { "x-doklin-client": client };
  const res = await w.fetch(new Request(`https://notes.example.com${pathname}`, { ...init, headers }), env);
  const text = await res.text();
  let body = null;
  try {
    body = JSON.parse(text);
  } catch {
    // a page
  }
  return { status: res.status, body };
}

await test(
  bundlePath
    ? "clients: the bundle turns away nobody at its own minimums, and a tab of any release but its own"
    : "clients: a Mac, a doklin or an iPhone older than its minimum is refused on every route with a 410 and a sentence, and so is a browser tab of any release but the worker's; one at the minimum or newer, a build run from Xcode, a tab of this release, no header and a header nobody can read are answered",
  async () => {
    // A tab is held to the release, whatever the minimums.
    const tabs = async (w) => {
      assert.notEqual((await asClient(w, `web/${RELEASE}`)).status, 410, "a tab of this release");
      const stale = await asClient(w, "web/0.0.1", "/api/web/doc?space=&path=Home.md", { method: "PUT" });
      assert.equal(stale.status, 410, "a tab of another release");
      assert.equal(stale.body.error, `This page is from Doklin 0.0.1, and notes.example.com runs ${RELEASE} now. Reload the page to keep going.`);
      assert.equal((await asClient(w, "web/99.0.0")).status, 410, "a tab of a later release, the worker since put back");
      for (const client of ["web/", "web/dev", "web/0.1"]) assert.notEqual((await asClient(w, client)).status, 410, client);
    };
    if (bundlePath) {
      assert.notEqual((await asClient(worker, shippedMinimum("MINIMUM_APP"))).status, 410);
      assert.notEqual((await asClient(worker, `cli/${shippedMinimum("MINIMUM_APP")}`)).status, 410);
      assert.notEqual((await asClient(worker, `ios/${shippedMinimum("MINIMUM_IOS")}`)).status, 410);
      await tabs(worker);
      return;
    }
    await tabs(worker);
    const w = (await import(await compileWorker([minimums("0.1.150", "0.1.0+57")]))).default;
    const refused = async (client, pathname, init) => {
      const r = await asClient(w, client, pathname, init);
      assert.equal(r.status, 410, `${client} on ${pathname ?? "/api/meta"}`);
      return r.body.error;
    };
    const answered = async (client, pathname, init) =>
      assert.notEqual((await asClient(w, client, pathname, init)).status, 410, `${client} on ${pathname ?? "/api/meta"}`);

    assert.equal(
      await refused("0.1.149"),
      "This is Doklin 0.1.149, and notes.example.com needs 0.1.150 or newer. Update Doklin to keep working.",
    );
    assert.equal(
      await refused("cli/0.1.9"),
      "This is doklin 0.1.9, and notes.example.com needs 0.1.150 or newer. Update it: curl -fsSL https://github.com/boat-builder/doklin/releases/latest/download/install-doklin.sh | sh — or, on a Mac with the Doklin app, update the app.",
    );
    assert.equal(
      await refused("ios/0.1.0+56"),
      "This is Doklin 0.1.0 (56), and notes.example.com needs 0.1.0 (57) or newer. Update Doklin to keep working.",
    );
    assert.equal(
      await refused("ios/0.1.0"),
      "This is Doklin 0.1.0, and notes.example.com needs 0.1.0 (57) or newer. Update Doklin to keep working.",
      "an iPhone that names no build is older than any",
    );
    // Before the routes that take no bearer, and before the key.
    await refused("0.1.149", "/api/auth/join", { method: "POST" });
    await refused("cli/0.1.149", "/api/agent/login", { method: "POST" });
    await refused("0.0.9", "/api/nothing-here");

    for (const client of ["0.1.150", "0.2.0", "cli/0.1.150", "cli/1.0.0", "ios/0.1.0+57", "ios/0.1.1", "ios/0.1.0+dev"]) {
      await answered(client);
    }
    for (const client of [null, "0.0.0-test", "ios/drive", "cli/", "something else"]) await answered(client);
    assert.equal((await asClient(w, "0.0.1", "/")).status, 200, "a public page is nobody's client");

    // Once every iPhone release has a version of its own, the minimum names no build.
    const later = (await import(await compileWorker([minimums("0.0.0", "1.2.0")]))).default;
    assert.equal((await asClient(later, "ios/1.1.9+900")).status, 410);
    assert.notEqual((await asClient(later, "ios/1.2.0+1")).status, 410);
    assert.notEqual((await asClient(later, "0.0.1")).status, 410, "0.0.0 turns nobody away");
  },
);

/* ---------- Summary ---------- */

console.log(`\n${passed} passed, ${failures.length} failed`);
if (failures.length > 0) {
  process.exitCode = 1;
}
