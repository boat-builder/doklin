// Drives a throwaway copy of today's worker (the R2 manifest) at growing
// file counts: the requests an agent and a device make every day, in rounds,
// one at a time. CPU per request is read from `wrangler tail`
// (measure/report.mjs). Throwaway (measure/README.md).
//
//   WORKER_URL=https://… STATE=/path/state.json node measure/run-r2.mjs setup   (OWNER_KEY set: the worker's key)
//   … node measure/run-r2.mjs size 1000 --db doklin-measure-r2                 grow Library to 1,000 files
//   … node measure/run-r2.mjs rounds 1000 [--rounds 8] [--gap 1500] [--out r2.jsonl]
//
// The state file holds the tokens: it is written 0600 and never printed.
// Filler has no stored content, so the search mirror is marked whole after
// each size (`search_state`, one D1 write through wrangler, or `--sql-url`
// for a dry run): every request measured sees the mirror as it is after an
// agent's own changes, never a catch-up over files that have no content.
import { createHash, randomBytes } from "node:crypto";
import { appendFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { HOT, TARGETS, workspace } from "./gen.mjs";

const arg = (name, fallback) => {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 ? process.argv[i + 1] : fallback;
};
const BASE = process.env.WORKER_URL?.replace(/\/$/, "");
const STATE = process.env.STATE;
if (!BASE || !STATE) throw new Error("set WORKER_URL and STATE");
const [command, sizeArg] = process.argv.slice(2);
const state = existsSync(STATE) ? JSON.parse(readFileSync(STATE, "utf8")) : {};
const save = () => writeFileSync(STATE, JSON.stringify(state), { mode: 0o600 });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const sha256 = (s) => createHash("sha256").update(s).digest("hex");
const DEVICE = "measure-device-1";
const lib = (p) => `Library/${p}`;

async function call(path, { method = "GET", token, body, headers = {}, label } = {}) {
  const h = { ...headers };
  if (token) h.authorization = `Bearer ${token}`;
  if (label) h["x-measure"] = label;
  h["x-doklin-device"] = DEVICE;
  let payload = body;
  if (body !== undefined && typeof body !== "string" && !(body instanceof Uint8Array)) {
    payload = JSON.stringify(body);
    h["content-type"] = "application/json";
  }
  const started = Date.now();
  const res = await fetch(`${BASE}${path}`, { method, headers: h, body: payload, redirect: "manual" });
  const text = await res.text();
  let json = null;
  try {
    json = JSON.parse(text);
  } catch {}
  return { status: res.status, text, json, headers: res.headers, at: started, wallMs: Date.now() - started };
}

/** Sends again what Cloudflare cut off (a bare 503), as the clients do. */
async function sure(what, fn) {
  for (let i = 0; i < 6; i += 1) {
    const r = await fn();
    if (r.status !== 503 || r.json) return r;
    await sleep(1500);
  }
  throw new Error(`${what}: cut off six times`);
}

async function markMirrorWhole(etag) {
  const sql = `INSERT OR REPLACE INTO search_state (space_id, etag) VALUES ('', '${etag.replaceAll("'", "''")}')`;
  const viaUrl = arg("sql-url");
  if (viaUrl) {
    const r = await fetch(viaUrl, { method: "POST", body: sql });
    if (!r.ok) throw new Error(`sql: ${r.status}`);
    return;
  }
  const db = arg("db");
  if (!db) throw new Error("--db <database name> (or --sql-url) is needed to mark the mirror whole");
  execFileSync("npx", ["-y", "wrangler@4", "d1", "execute", db, "--remote", "--command", sql], { stdio: ["ignore", "ignore", "inherit"] });
}

async function currentManifest() {
  const r = await sure("manifest", () => call("/api/manifest", { token: state.device }));
  if (r.status !== 200) throw new Error(`manifest: ${r.status} ${r.text.slice(0, 200)}`);
  return { manifest: r.json, etag: r.headers.get("x-manifest-etag") };
}

async function putManifest(manifest, etag) {
  const r = await sure("put manifest", () =>
    call("/api/manifest", { method: "PUT", token: state.device, body: { ...manifest, seq: (manifest.seq ?? 0) + 1 }, headers: { "x-base-etag": etag } }),
  );
  if (r.status !== 200) throw new Error(`put manifest: ${r.status} ${r.text.slice(0, 300)}`);
  return r.json.etag;
}

const entryOf = (f, by) => ({ path: f.path, rev: 1, hash: f.hash, size: f.size, mtime: 1765400000000, by });

if (command === "setup") {
  const key = process.env.OWNER_KEY;
  if (!key) throw new Error("set OWNER_KEY to the worker's OWNER_TOKEN");
  const traded = await call("/api/auth/recover", { method: "POST", token: key, body: { email: "measure@example.com", name: "Measure", deviceId: DEVICE, deviceName: "Measure" } });
  if (traded.status !== 201) throw new Error(`recover: ${traded.status} ${traded.text.slice(0, 200)}`);
  state.device = traded.json.token;
  state.member = traded.json.member.id;
  save();
  const bound = await call("/api/workspace", { method: "POST", token: state.device, body: { name: "Measure", deviceName: "Measure" } });
  if (bound.status !== 201) throw new Error(`bind: ${bound.status} ${bound.text.slice(0, 200)}`);
  const body = randomBytes(15).toString("base64").replace(/[^A-Za-z0-9]/g, "").toUpperCase().replace(/[ILOU]/g, "X").padEnd(20, "Z").slice(0, 20);
  const made = await call("/api/auth/agents", {
    method: "POST",
    token: state.device,
    body: { name: "Measure bot", scopes: ["read", "comment", "edit", "publish"], codeHash: sha256(body), expiresAt: Date.now() + 3600_000 },
  });
  if (made.status !== 201) throw new Error(`agent: ${made.status} ${made.text.slice(0, 200)}`);
  const code = `dkla-${body.slice(0, 5)}-${body.slice(5, 10)}-${body.slice(10, 15)}-${body.slice(15)}`;
  const login = await call("/api/agent/login", { method: "POST", body: { code, host: "measure" } });
  if (login.status !== 201) throw new Error(`login: ${login.status} ${login.text.slice(0, 200)}`);
  state.agent = login.json.token;
  save();
  // The hot folder, with its content, as a device syncs it.
  const { files } = workspace(52);
  for (const f of files) {
    const r = await sure("blob", () => call(`/api/blobs/${f.fid}/${f.hash}`, { method: "PUT", token: state.device, body: new TextEncoder().encode(f.text), headers: { "content-type": f.path.endsWith(".md") ? "text/markdown" : "application/octet-stream" } }));
    if (r.status >= 300) throw new Error(`blob ${f.path}: ${r.status} ${r.text.slice(0, 200)}`);
  }
  const { manifest, etag } = await currentManifest();
  for (const f of files) manifest.files[f.fid] = entryOf(f, state.member);
  await putManifest(manifest, etag);
  // The mirror catches up on its own here: every file has content.
  for (let i = 0; i < 20; i += 1) {
    const r = await call(`/api/agent/search?q=${encodeURIComponent("paragraph bold")}`, { token: state.agent });
    if (r.status === 200 && !r.json?.indexing) break;
    await sleep(1000);
  }
  const pub = await sure("publish", () => call("/api/agent/pages", { method: "PUT", token: state.agent, body: { path: lib(TARGETS.read) } }));
  if (pub.status >= 300) throw new Error(`publish: ${pub.status} ${pub.text.slice(0, 200)}`);
  state.slug = pub.json.slug;
  state.files = files.length;
  state.moving = lib(TARGETS.move);
  state.fresh = 0;
  save();
  console.log(`set up: ${files.length} files, page /${state.slug}`);
} else if (command === "size") {
  const n = Number(sizeArg);
  const { files } = workspace(n);
  const { manifest, etag } = await currentManifest();
  const have = new Set(Object.keys(manifest.files));
  let added = 0;
  for (const f of files) if (!have.has(f.fid) && !f.text) (manifest.files[f.fid] = entryOf(f, state.member)), (added += 1);
  const next = await putManifest(manifest, etag);
  await markMirrorWhole(next);
  state.files = Object.keys(manifest.files).length;
  save();
  console.log(`Library now ${state.files} files (${added} added), mirror marked whole`);
} else if (command === "rounds") {
  const n = Number(sizeArg);
  const ROUNDS = Number(arg("rounds", 8));
  const GAP = Number(arg("gap", 1500));
  const OUT = arg("out", "r2.jsonl");
  const note = workspace(52).files.find((f) => f.path === `${TARGETS.write}.md`).text;
  let words = 0;
  const agent = (path, o = {}) => call(path, { token: state.agent, ...o });
  const kinds = {
    poll: (label) => call("/api/poll", { token: state.device, label }),
    manifest: (label) => call("/api/manifest", { token: state.device, label }),
    read: (label) => agent(`/api/agent/doc?path=${encodeURIComponent(lib(TARGETS.read))}&v=md`, { label }),
    write: (label) => agent(`/api/agent/doc?path=${encodeURIComponent(lib(TARGETS.write))}&force=1`, { method: "PUT", body: `${note}\nNew words ${(words += 1)}.\n`, headers: { "content-type": "text/markdown" }, label }),
    drymove: (label) => agent("/api/agent/move", { method: "POST", body: { from: state.moving, to: lib(`${HOT}/2026-03-10 Dry target`), dryRun: true }, label }),
    move: async (label) => {
      const to = lib(`${HOT}/2026-03-10 Fresh name ${(state.fresh += 1)}`);
      const r = await agent("/api/agent/move", { method: "POST", body: { from: state.moving, to }, label });
      if (r.status === 200) state.moving = to;
      save();
      return r;
    },
    ls: (label) => agent(`/api/agent/tree?dir=${encodeURIComponent("Library")}`, { label }),
    deep: (label) => agent(`/api/agent/tree?dir=${encodeURIComponent("Library")}&deep=1`, { label }),
    links: (label) => agent(`/api/agent/links?path=${encodeURIComponent(lib(TARGETS.links))}&from=1&to=1`, { label }),
    search: (label) => agent(`/api/agent/search?q=${encodeURIComponent("paragraph bold")}`, { label }),
    page: (label) => call(`/${state.slug}`, { label }),
  };
  // Cloudflare cutting requests off is itself the answer for this size:
  // past three, the rounds stop, so the test never runs a worker that is
  // being cut off for long.
  let cuts = 0;
  rounds: for (let r = 1; r <= ROUNDS; r += 1) {
    for (const [kind, fn] of Object.entries(kinds)) {
      const label = `${kind} ${n} ${r}`;
      const res = await fn(label);
      const cut = res.status === 503 && !res.json;
      appendFileSync(OUT, `${JSON.stringify({ op: kind, size: n, round: r, status: res.status, cut, wallMs: res.wallMs, at: res.at })}\n`);
      if (res.status >= 300 && !cut) console.log(`  ${label}: ${res.status} ${res.text.slice(0, 160)}`);
      if (cut && (cuts += 1) >= 3) {
        console.log(`CUT OFF: three requests cut off at ${n} files (round ${r}); stopping this size`);
        break rounds;
      }
      await sleep(GAP);
    }
  }
  console.log(`answers in ${OUT}`);
} else {
  throw new Error("setup | size <n> | rounds <n>");
}
