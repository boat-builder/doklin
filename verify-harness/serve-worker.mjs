// Serves the cloud worker over plain node http so a real browser can walk
// the public pages of the seed workspace (cloud-worker/test/seed.mjs) —
// what drive-public.mjs drives. The worker and its web directory are built
// in-process the way the release's are (--no-app leaves the browser version
// out, for a driver that never opens /app), and the web directory answers in front of
// the worker as Cloudflare's asset layer does (cloud-worker/test/assets.mjs);
// the bucket, the database and the cache are the in-memory fakes the worker
// tests use; state resets on restart.
//
// The relay is stood in for here: what the worker would hand push.doklin.cc
// for a phone whose app is closed is kept instead, each answered `sent`, and
// listed at /__relay for a driver to read. Nothing a harness does reaches
// the real one. Nor GitHub's releases or Cloudflare's API, which the worker
// asks when it updates itself (cloud-worker/src/update.ts): here no release
// is out, and Cloudflare knows of no token. Nor Fireflies: here one key opens
// one account of it, FIREFLIES_KEY, and every meeting it is asked for is the
// same one, an hour old. Nor anybody's bot: the one an agent's webhook can
// call here is at BOT_URL and takes its own key. /__bot has both and what it
// was sent, `POST /__bot {"answers": false}` has nothing answer there until it
// is told otherwise, and `{"key": …}` has it take that key alone. Nor Granola: here a stand-in for it
// (cloud-worker/test/fake-granola.mjs) lets anybody sign in. Its page to sign
// in on is served here, at /__granola/page, two links to say yes or no by,
// and an app that asks for the real one's address is given this one's. Its
// one API key is GRANOLA_KEY. A driver POSTs the titles of meetings it has
// now written up to /__granola/meetings, or to /__granola/calls to have the
// webhooks made there called about them too, which answers what each call
// was answered, once what it set off is done; and to /__granola/sign-out to
// have everybody signed out there.
//
// `POST /__later {"minutes": 6}` moves the worker's clock on and has its
// timer run (cloud-worker/src/everyFive.ts), which nothing else here does.
//
//   node verify-harness/serve-worker.mjs [--no-app] [--seed views]   # http://localhost:8787
//
// --seed views serves another workspace: notes drawn in custom views
// (VIEW_SEED_FILES, cloud-worker/test/seed.mjs), what drive-public-views.mjs
// drives.
//
// The domain's key is "owner-secret", and it is spent at start: traded, as an
// app would at setup, for the superadmin's device sign-in, which the seed is
// written with and which is printed — `superadmin token: <hex>` — for a
// driver that needs to act as them.
import { createHash } from "node:crypto";
import { createServer } from "node:http";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { withAssets } from "../cloud-worker/test/assets.mjs";
import { FakeCache, FakeR2 } from "../cloud-worker/test/fake-r2.mjs";
import { FakeD1 } from "../cloud-worker/test/fake-d1.mjs";
import { FakeGranola, granolaMeeting } from "../cloud-worker/test/fake-granola.mjs";
import { VIEW_SEED_FILES, VIEW_SEED_PUBLIC, seedThroughApi } from "../cloud-worker/test/seed.mjs";
import { WEB_DIR, buildWeb, bundleWorker } from "../scripts/bundle-worker.mjs";

const PORT = Number(process.env.PORT || 8787);
const KEY = "owner-secret";
const withApp = !process.argv.includes("--no-app");
const seedAt = process.argv.indexOf("--seed");
const seedName = seedAt === -1 ? null : process.argv[seedAt + 1];
if (seedName !== null && seedName !== "views") throw new Error(`--seed takes views, not ${seedName}`);

console.log("bundling the worker…");
const distDir = new URL("../cloud-worker/dist/serve-worker/", import.meta.url);
mkdirSync(distDir, { recursive: true });
const webDir = new URL(`${WEB_DIR}/`, distDir).pathname;
const code = await bundleWorker(await buildWeb(webDir, { app: withApp }));
const out = new URL("serve-worker.js", distDir);
writeFileSync(out, code);
const worker = withAssets((await import(`${pathToFileURL(out.pathname).href}?t=${Date.now()}`)).default, webDir);

// Where the worker posts a phone's notifications, as its own source says.
const RELAY = /^export const RELAY = "([^"]+)";$/m.exec(readFileSync(new URL("../cloud-worker/src/push.ts", import.meta.url), "utf8"))?.[1];
if (!RELAY) throw new Error("cloud-worker/src/push.ts does not say where the relay is");

// Where the worker asks Fireflies, the same way.
const FIREFLIES = /^const API = "([^"]+)";$/m.exec(readFileSync(new URL("../cloud-worker/src/fireflies.ts", import.meta.url), "utf8"))?.[1];
if (!FIREFLIES) throw new Error("cloud-worker/src/fireflies.ts does not say where Fireflies is");
const FIREFLIES_KEY = "harness-fireflies-key";
/** What Fireflies answers a question asked with `key`. */
function fireflies(key, query) {
  if (key !== FIREFLIES_KEY) return { data: null, errors: [{ code: "auth_failed", message: "Invalid API key" }] };
  if (query.includes("transcripts(")) return { data: { user: { name: "Sherin", email: "sherin@example.com" }, transcripts: [] } };
  return {
    data: {
      transcript: {
        title: "Weekly sync",
        date: Date.now() - 3_600_000,
        duration: 42,
        privacy: "link",
        transcript_url: "https://app.fireflies.ai/view/weekly",
        speakers: [{ name: "Maya" }],
        meeting_attendees: [{ displayName: "Omar" }],
        sentences: [
          { speaker_name: "Maya", text: "Shall we start?", start_time: 1 },
          { speaker_name: "Omar", text: "The launch is on the 4th.", start_time: 65 },
        ],
        summary: { overview: "- The launch is on the 4th.", short_summary: "", action_items: "**Omar**\nWrite the release notes" },
        meeting_info: { summary_status: "processed" },
      },
    },
  };
}
// The bot, at an address of a service the worker knows by any name.
const BOT_URL = "https://bot.example.com/routines/doklin";
const bot = { answers: true, key: "harness-bot-key", calls: [] };
const GRANOLA_KEY = "harness-granola-key";
const granola = new FakeGranola();
granola.keys = new Map([[GRANOLA_KEY, { name: "Sherin", email: granola.email }]]);
/** A meeting it has now written up. */
function granolaHas(title) {
  const meeting = granolaMeeting(createHash("sha256").update(title).digest("hex").slice(0, 14), title, {
    said: [[{ name: "Omar", attribution: "them" }, "The budget is approved.", 65]],
  });
  granola.meetings.push(meeting);
  return meeting;
}
/** Every notification the worker handed the relay, oldest first: `{to, env, kind, id, sealed, key}`. */
const handed = [];
const realFetch = globalThis.fetch;
globalThis.fetch = async (input, init) => {
  const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
  if (url.startsWith("https://github.com/boat-builder/doklin/releases/") || url.startsWith("https://api.cloudflare.com/")) {
    return new Response("Not Found", { status: 404 });
  }
  if (url === FIREFLIES) {
    return Response.json(fireflies(new Headers(init.headers).get("authorization")?.replace(/^Bearer /, ""), JSON.parse(init.body).query));
  }
  if (url === BOT_URL) {
    if (!bot.answers) throw new TypeError("nothing answers there");
    if (new Headers(init.headers).get("authorization") !== `Bearer ${bot.key}`) return new Response(null, { status: 401 });
    bot.calls.push(JSON.parse(init.body));
    return new Response(null, { status: 200 });
  }
  const theirs = await granola.fetch(url, init);
  if (theirs) return theirs;
  if (url !== RELAY) return realFetch(input, init);
  const { pushes } = JSON.parse(init.body);
  handed.push(...pushes);
  return Response.json({ results: pushes.map(() => "sent") });
};

const env = { OWNER_TOKEN: KEY, DATA: new FakeR2(), DB: new FakeD1() };
// The runtime's cache, so the harness exercises the same path a deploy does.
globalThis.caches = { default: new FakeCache() };
const traded = await worker.fetch(
  new Request(`http://localhost:${PORT}/api/auth/recover`, {
    method: "POST",
    headers: { authorization: `Bearer ${KEY}`, "content-type": "application/json", "x-doklin-device": "d-seed" },
    body: JSON.stringify({ email: "sherin@example.com", name: "Sherin", deviceId: "d-seed", deviceName: "Sherin's MacBook Pro" }),
  }),
  env,
);
if (traded.status !== 201) throw new Error(`trading the key failed: ${traded.status} ${await traded.text()}`);
const { token } = await traded.json();
const seq = await seedThroughApi(worker, env, { token, ...(seedName === "views" ? { files: VIEW_SEED_FILES, publicMap: VIEW_SEED_PUBLIC } : {}) });
console.log(`seeded the workspace (its file list at ${seq})`);
console.log(`superadmin token: ${token}`);

const ctx = {
  waitUntil(p) {
    p.catch(() => {});
  },
};

const clock = Date.now;
let ahead = 0;
Date.now = () => clock() + ahead;
/** Noon, which is not when the day's sweep runs. */
const TIMER_AT = Date.UTC(2026, 0, 1, 12);

const server = createServer(async (req, res) => {
  const json = (what) => {
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify(what));
  };
  if (req.url === "/__relay") return json(handed);
  const chunks = [];
  for await (const c of req) chunks.push(c);
  const body = Buffer.concat(chunks);
  if (req.url === "/__bot") {
    if (req.method === "POST") Object.assign(bot, JSON.parse(body.toString()));
    return json({ url: BOT_URL, ...bot });
  }
  if (req.url === "/__later") {
    ahead += JSON.parse(body.toString()).minutes * 60_000;
    await worker.scheduled({ scheduledTime: TIMER_AT }, env, ctx);
    return json({ now: Date.now() });
  }
  if (req.url === "/__granola/meetings") {
    for (const title of JSON.parse(body)) granolaHas(title);
    res.writeHead(200).end();
    return;
  }
  if (req.url === "/__granola/calls") {
    const calls = JSON.parse(body).flatMap((title) => granola.calls(granolaHas(title)));
    const setOff = [];
    const waits = { waitUntil: (work) => void setOff.push(work) };
    const answers = await Promise.all(calls.map(({ url, init }) => worker.fetch(new Request(`http://localhost:${PORT}${new URL(url).pathname}`, init), env, waits)));
    await Promise.allSettled(setOff);
    return json(answers.map((one) => one.status));
  }
  if (req.url === "/__granola/sign-out") {
    granola.signOut();
    res.writeHead(200).end();
    return;
  }
  if (req.url.startsWith("/__granola/page?")) {
    const page = new URL(req.url, `http://localhost:${PORT}`).searchParams.get("of");
    const link = (words, no) => `<p><a href="${granola.allow(page, { no }).replace(/&/g, "&amp;")}">${words}</a></p>`;
    res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    res.end(`<!doctype html><meta name="viewport" content="width=device-width"><title>Granola</title><h1>Let Doklin read your meetings?</h1>${link("Allow", false)}${link("Don’t allow", true)}`);
    return;
  }
  const headers = new Headers();
  for (const [k, v] of Object.entries(req.headers)) {
    if (typeof v === "string") headers.set(k, v);
    else if (Array.isArray(v)) for (const one of v) headers.append(k, one);
  }
  // A driver's front (drive-web.mjs's https) says the origin the browser
  // asked on, which a deployed worker hears as its domain: an address the
  // worker makes (a Drive file's view link) is then on that origin.
  const origin = headers.get("x-harness-origin") ?? `http://localhost:${PORT}`;
  headers.delete("x-harness-origin");
  const request = new Request(`${origin}${req.url}`, {
    method: req.method,
    headers,
    ...(body.length > 0 ? { body, duplex: "half" } : {}),
  });
  let response;
  try {
    response = await worker.fetch(request, env, ctx);
  } catch (e) {
    res.writeHead(500);
    res.end(String(e?.stack || e));
    return;
  }
  if (req.url === "/api/integrations/granola/sign-in" && response.ok) {
    const { url } = await response.json();
    response = Response.json({ url: `${origin}/__granola/page?of=${encodeURIComponent(url)}` });
  }
  const outHeaders = {};
  response.headers.forEach((v, k) => {
    outHeaders[k] = v;
  });
  res.writeHead(response.status, outHeaders);
  res.end(Buffer.from(await response.arrayBuffer()));
});
// The client is the one to let an idle connection go, as it is in front of a
// deployed worker, where Cloudflare holds one far longer than a client does.
// Node closes one after six seconds by default; the engine's client keeps one
// for ninety (reqwest's pool) and sends its next request down it, and a
// request written in the instant the server closes it fails before it is
// read ("error sending request"). A POST is not sent twice, so the app says
// the domain couldn't be reached, in a journey whose step fell on that gap.
server.keepAliveTimeout = 0;
server.listen(PORT, process.env.HARNESS_HOST, () => console.log(`cloud worker on http://localhost:${PORT}`));
