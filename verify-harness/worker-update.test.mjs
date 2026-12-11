// Unit tests for the browser's walk of the worker updating itself
// (src/web/worker.ts) against a fake worker answering its routes: the steps
// in order, a file Cloudflare cut short sent again, the new version asked by
// its id until it answers as itself and never with the page's release, a
// new version that never does switched to by nobody, an update already
// staged carried on, and nothing newer nothing to do. engine/src/cloud/worker.rs
// walks the same steps, held by its own tests. Run:
//
//   node verify-harness/worker-update.test.mjs
//
// (Compiles the module through vite, as people.test.mjs does.)
import { build } from "vite";
import { fileURLToPath } from "node:url";
import path from "node:path";
import assert from "node:assert/strict";

const repoRoot = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const out = await build({
  configFile: false,
  logLevel: "warn",
  build: { write: false, target: "es2022", lib: { entry: path.join(repoRoot, "src/web/worker.ts"), formats: ["es"], fileName: "m" } },
});
const chunk = (Array.isArray(out) ? out[0] : out).output.find((o) => o.type === "chunk");
const { updateWorker } = await import(`data:text/javascript,${encodeURIComponent(chunk.code)}`);

const NEW = 62;
const HEADER = 'doklin-notes-example-com="00000000-0000-4000-8000-000000000062"';
const QUICK = { checkForMs: 400, checkEveryMs: 20, againAfterMs: 10 };

/** A domain's worker as far as an update asks it, answering `fetch`. */
function fakeWorker({ files = [], current = false, staged = false, cutOnce = false, knownAfter = 0 } = {}) {
  const w = { running: 61, files, sent: new Set(staged ? files : []), staged, switched: null, checks: 0, asked: [] };
  const status = () => ({
    version: w.running,
    connected: true,
    script: "doklin-notes-example-com",
    latest: { worker: NEW, tag: "v0.1.300" },
    update: { phase: w.switched === true ? "switched" : w.switched === false ? "failed" : w.staged ? "staged" : "files", worker: NEW, tag: "v0.1.300", files: files.length, sent: w.sent.size, by: "m-1", at: 1, error: null },
  });
  const json = (v, s = 200) => new Response(JSON.stringify(v), { status: s, headers: { "content-type": "application/json" } });
  globalThis.fetch = async (url, init) => {
    const headers = init.headers ?? {};
    const body = init.body ? JSON.parse(init.body) : null;
    const asked = { method: init.method, path: String(url), overrides: headers["cloudflare-workers-version-overrides"] ?? null, client: headers["x-doklin-client"] ?? null, body };
    w.asked.push(asked);
    const at = `${asked.method} ${asked.path}`;
    if (at === "GET /api/worker") return json(status());
    if (at === "POST /api/worker/update") {
      if (current) return json({ phase: "current", worker: w.running });
      if (w.staged && w.switched === null) return json({ phase: "staged", worker: NEW, tag: "v0.1.300", header: HEADER });
      return json({ phase: "files", worker: NEW, tag: "v0.1.300", files: files.filter((f) => !w.sent.has(f)) });
    }
    if (at === "POST /api/worker/update/file") {
      if (cutOnce) {
        cutOnce = false;
        return new Response("<html>error code: 1102</html>", { status: 503 });
      }
      w.sent.add(body.hash);
      return json({ left: files.length - w.sent.size });
    }
    if (at === "POST /api/worker/update/stage") {
      assert.equal(w.sent.size, files.length, "staged only once every file is there");
      w.staged = true;
      return json({ phase: "staged", worker: NEW, tag: "v0.1.300", header: HEADER });
    }
    if (at === "POST /api/worker/update/switch") {
      w.switched = body.ok;
      if (body.ok) w.running = NEW;
      return json(status());
    }
    if (at === "GET /api/meta" && asked.overrides !== null) {
      assert.equal(asked.overrides, HEADER);
      assert.equal(asked.client, null, "the new worker is asked about itself, not about this page");
      w.checks += 1;
      const known = knownAfter !== null && w.checks > knownAfter;
      return json({ version: known ? NEW : w.running, d1: 18 });
    }
    if (at === "GET /api/meta") return json({ version: w.running, d1: 18 });
    return json({ error: "not found" }, 404);
  };
  return w;
}

const hashes = (n) => Array.from({ length: n }, (_, i) => (i + 1).toString(16).padStart(32, "0"));
let checks = 0;
const ok = async (name, fn) => {
  await fn();
  checks += 1;
  console.log(`ok   ${name}`);
};

await ok("an update sends the files a few at a time, stages, asks the new version by its id until it answers as itself, then switches", async () => {
  const w = fakeWorker({ files: hashes(7), cutOnce: true, knownAfter: 2 });
  const heard = [];
  const after = await updateWorker((p) => heard.push(p), QUICK);
  assert.equal(after.update.phase, "switched");
  assert.equal(w.running, NEW);
  assert.equal(w.sent.size, 7);
  assert.equal(w.checks, 3);
  assert.equal(w.asked.filter((a) => a.path === "/api/worker/update/file").length, 8, "the one Cloudflare cut short was sent again");
  const steps = w.asked.filter((a) => !a.path.endsWith("/file")).map((a) => `${a.method} ${a.path}`);
  assert.deepEqual(steps.slice(0, 7), [
    "GET /api/worker",
    "POST /api/worker/update",
    "POST /api/worker/update/stage",
    "GET /api/meta",
    "GET /api/meta",
    "GET /api/meta",
    "POST /api/worker/update/switch",
  ]);
  assert.ok(heard.every((p) => p.total === 10));
  assert.deepEqual(heard[0], { step: "files", done: 0, total: 10 });
  assert.deepEqual(heard.slice(-4), [
    { step: "stage", done: 7, total: 10 },
    { step: "check", done: 8, total: 10 },
    { step: "switch", done: 9, total: 10 },
    { step: "done", done: 10, total: 10 },
  ]);
  // Its own release refused now, the page offers to reload.
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(w.asked.at(-1).path, "/api/worker");
  assert.equal(w.asked.at(-1).client?.startsWith("web/"), true);
});

await ok("a new version that never answers as itself is switched to by nobody, and the sentence says why", async () => {
  const w = fakeWorker({ files: hashes(2), knownAfter: null });
  await assert.rejects(updateWorker(() => {}, QUICK), (e) => {
    assert.equal(e.message, "The new worker (v62) didn't answer as it should — v61 answered in its place. The domain keeps v61; try the update again later.");
    return true;
  });
  assert.equal(w.switched, false);
  assert.equal(w.running, 61);
  assert.equal(w.asked.find((a) => a.path === "/api/worker/update/switch").body.why.startsWith("The new worker (v62)"), true);
});

await ok("an update already staged is checked and switched; nothing newer is nothing to do", async () => {
  const w = fakeWorker({ files: hashes(1), staged: true });
  assert.equal((await updateWorker(() => {}, QUICK)).update.phase, "switched");
  assert.ok(!w.asked.some((a) => a.path.endsWith("/stage") || a.path.endsWith("/file")));

  const current = fakeWorker({ current: true });
  const heard = [];
  assert.equal((await updateWorker((p) => heard.push(p), QUICK)).version, 61);
  assert.equal(current.asked.length, 2, "the status and the start, nothing else");
  assert.deepEqual(heard, []);
});

console.log(`\n${checks} passed`);
