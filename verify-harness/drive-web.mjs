// Drives the browser version's side of the worker in real browsers, against
// the real worker served by serve-worker.mjs over the seed workspace
// (cloud-worker/test/seed.mjs). The worker's own tests (cloud-worker/test/
// run.mjs) hold what each route answers; this holds what only a browser can
// show — what it does with the cookie that is the sign-in:
//
//   - a code typed into a page of the domain signs the browser in, and the
//     script that sent it never sees the token: not in the answer, not in
//     document.cookie;
//   - the cookie is the browser's alone (HttpOnly), TLS-only (Secure, the
//     __Host- prefix), same-site (Strict), and kept for 400 days;
//   - with it, the app's own fetch is answered — the reads, a save — and
//     what a browser has no business doing is refused;
//   - the same cookie on anything but the app's own fetch counts for
//     nothing: an <img>, a frame, a link, the address bar, a page of another
//     origin on the same site;
//   - signing out takes the cookie and what the page kept;
//   - a stored copy is kept by the browser and not asked for twice, and
//     after signing out it is asked of the worker again, and refused;
//   - a Drive file that was opened (a picture, a page, a PDF, a sound) opens again,
//     after a reload and in another tab too, without one request for its
//     bytes or for a link to them, and signing out forgets both.
//
// And the browser version itself, as the web directory serves it at /app
// (app.html, src/web/) — the page a release ships, not a development build:
//
//   - the page's files and the policy each is served under;
//   - a link in the address survives the sign-in screen and opens its page;
//   - the sign-in screen says what is wrong with what was pasted, and loads
//     none of the editor until somebody is signed in;
//   - the tree is the workspace's documents, a note and an html document
//     open and read, comments come from the sidecar, a diagram draws, and
//     nothing a note carries runs as script;
//   - what somebody else changes arrives by itself;
//   - the page refuses to be framed, a phone and an old browser get a
//     sentence and none of the app, and a browser signed out from elsewhere
//     is back at the sign-in screen.
//
// And what it writes (src/web/saving.ts), with a second browser as somebody
// else:
//
//   - a copy by the app's own keys: a heading is its words, and Copy as
//     Markdown its source;
//   - what is typed is saved once the typing settles, no more often than a
//     document's pace allows, and at once when the page loses attention;
//   - an `@` in a comment's box offers a date and people, as the note's;
//   - bold and italic after a comment are saved as the note has them;
//   - a save over a document that moved on is merged, and one that overlaps
//     leaves the other version beside it as a conflict copy;
//   - the browser says which document it is editing: a Mac that takes the
//     document over turns it view-only here, until it is taken back;
//   - a note made from the tree as Untitled and named by its title, then
//     renamed, copied and deleted from the tree, and a folder that is real
//     once a note is in it;
//   - closing with unsaved text asks first, and what was typed is sent as
//     the page goes; what could not be sent is sent the next time the
//     workspace is opened in that browser;
//   - every request says which release the page is, and a worker of another
//     release covers the page with a Reload, which asks nothing, stops the
//     app's shortcuts, and keeps what was typed for the page it brings;
//   - two tabs ask the worker as one;
//   - a browser that kept a draft, its tabs and its tree from before the
//     Library layout has them moved into Library once, and the draft is sent.
//
// And people, devices and agents (the `access` group, src/web/backend.ts),
// where a code is made on the page (src/web/codes.ts):
//
//   - an owner invites somebody from a browser, and only the code's sha256
//     reaches the worker;
//   - somebody with no Mac signs in with that invite, adds a second browser
//     and a Mac with lines their browser made, and signs one of them out;
//   - they add an agent, which logs in with the code on the page, and log
//     its machine out;
//   - a member is offered nothing that is an owner's, and an owner changes
//     a role and removes a person from a browser.
//
// And sharing (the `shares` group), with a second person's browser beside
// the owner's:
//
//   - a folder in My files is shared where it is, and the person picked
//     finds it under Shared with me; sharing with them is stopped and
//     started again from the Share dialog;
//   - a folder of more files than the worker moves at once is shared in as
//     many requests as it takes, and the note open in it stays open;
//   - a document is shared on its own;
//   - a carry that stops part of the way says how much went and where the
//     rest is, and finishes at the next answer; one that carries nothing
//     leaves no share behind;
//   - what is shared with somebody is left by them, and a share is deleted
//     for everyone, kept, and restored;
//   - Shared with me is listed only while it holds something;
//   - a private library made on the domain is a list of its own after
//     Library for the people in it and nobody else: a note is made in it,
//     and somebody added to it is told and has it;
//   - one is made in a browser, from Library's heading or the workspace's
//     menu, and to a third person outside it does not exist: no list of it,
//     nothing found by search, none of its notes among what links to a note
//     of Library, nothing told, nothing answered by hand;
//   - its people are added, taken out and leave from *People…*, and its
//     last person is told why they cannot;
//   - it is renamed, deleted and restored for everyone in it, and one left
//     with nobody is taken over by the superadmin from *Recently deleted*.
//
// And tags (the `tags` group), which the worker's index answers in a browser:
//
//   - `status:Doing` in search lists the notes with that tag, asked of the
//     worker as a tag and no text, and words beside a tag find lines in
//     those notes alone;
//   - a value renamed in *Edit status…* rewrites the list, the open note and
//     every other note that has it, found by that same search.
//
// And *Linked from* (src/LinkedFrom.tsx), which the worker's index of links
// answers in a browser:
//
//   - the notes that link to a document are listed at its end, asked of the
//     worker once: going to another note and back asks nothing;
//   - a note somebody else writes that links to it is on the list by itself;
//   - a note this page saves without its link is off the list once the save
//     is sent, and nothing is asked while the note itself is typed in.
//
// And *Integrations* (the `integrations` group), with serve-worker.mjs
// standing in for Fireflies and for Granola:
//
//   - Fireflies is connected in its three steps, a key it does not know and
//     a call signed with another secret each refused, and disconnected;
//   - the meeting it calls about opens from its page the moment it is there,
//     before the next poll (`Workspace.catchUp`);
//   - its folder and private meetings are the worker's, and still so after a
//     reload;
//   - Granola is signed in to in a tab of its own, whose last page says whose
//     Doklin it is and connects only by its button, and the app's page goes
//     on by itself; *Check now* brings in what Granola has written up since;
//     no there connects nothing; signed out there, the page says so, and
//     signing in again brings in what came meanwhile;
//   - an API key takes over from the sign-in: what was ready before it comes
//     in, Granola calls about the next meeting, whose note has its
//     transcript, and calls no more once it is disconnected.
//
// And the agents Doklin calls (the `webhooks` group), with serve-worker.mjs
// standing in for a bot, and moving the worker's clock on:
//
//   - an agent's webhook is set up from a browser, a refused key said, and
//     the login made there is one the agent works with;
//   - tagged in a comment, the bot is sent the comment, the path and a link
//     and nothing of the note, once the comment is on the domain; one it does
//     not answer is tried by itself, and says so;
//   - its answer in the thread is marked as an agent's, and told of;
//   - a note its person writes in a folder it is called about is sent once
//     nobody has typed in it for five minutes; what an agent writes and
//     what somebody only opened never is.
//
// And a note's versions (the `history` group), as the domain keeps them:
//
//   - the line over the note says who edited it last, an agent too, and
//     opens its versions, each with who made it;
//   - an old version stands where the note is, marked with what putting it
//     back would change, and the note is not touched;
//   - a restore is a save like any other, what was typed and not yet sent
//     kept first, and Undo puts back what it replaced;
//   - a version is named, and keeps its name;
//   - where the domain is out of reach, the list says so and nothing else of
//     the note does.
//
// A real domain is https, and a Secure cookie needs it (WebKit keeps none
// over http, localhost included), so the worker is driven through a TLS
// front this file runs, with a certificate it makes for the run (`openssl`).
// The cache is the exception: a browser keeps nothing it read over a
// certificate it was told to overlook, so that part runs in Chromium over
// plain http.
//
//   (cd verify-harness && npm install && npx playwright install)   # once
//   node verify-harness/drive-web.mjs                 # every engine installed
//   ENGINES=chromium node verify-harness/drive-web.mjs
//   PARTS=writing node verify-harness/drive-web.mjs   # files, cookie, app, writing, rest, access, sharing, tags, boards, links, integrations, webhooks, history, cache
import { chromium, firefox, webkit } from "playwright";
import { spawn, execFileSync } from "node:child_process";
import { createHash, createHmac } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { request as httpRequest, createServer as createHttpServer } from "node:http";
import { createServer as createHttpsServer } from "node:https";
import { createServer as createNetServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { readList } from "../cloud-worker/test/seed.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const ENGINES = { chromium, firefox, webkit };
const wanted = (process.env.ENGINES ?? "chromium,firefox,webkit").split(",").map((s) => s.trim()).filter(Boolean);
const parts = new Set((process.env.PARTS ?? "files,cookie,app,writing,rest,access,sharing,tags,boards,links,integrations,webhooks,history,cache").split(",").map((s) => s.trim()));

const results = [];
const step = (name, ok, detail = "") => {
  results.push({ name, ok });
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? " — " + detail : ""}`);
};

const freePort = () =>
  new Promise((resolve, reject) => {
    const probe = createNetServer();
    probe.once("error", reject);
    probe.listen(0, () => {
      const { port } = probe.address();
      probe.close(() => resolve(port));
    });
  });

/* ---------- The harness worker, and https in front of it ---------- */

let workerPid = null;
let OWNER;
const servers = [];
const scratch = mkdtempSync(join(tmpdir(), "doklin-drive-web-"));
const cleanUp = () => {
  if (workerPid) process.kill(workerPid);
  for (const s of servers) s.close();
  rmSync(scratch, { recursive: true, force: true });
};
process.on("exit", cleanUp);

const WORKER_PORT = await freePort();
console.log(`starting the harness worker on http://localhost:${WORKER_PORT}…`);
await new Promise((resolve, reject) => {
  const child = spawn(process.execPath, [join(ROOT, "verify-harness/serve-worker.mjs")], {
    env: { ...process.env, PORT: String(WORKER_PORT) },
    stdio: ["ignore", "pipe", "pipe"],
  });
  workerPid = child.pid;
  let said = "";
  const hear = (chunk) => {
    said += chunk;
    OWNER ??= /superadmin token: ([0-9a-f]{64})/.exec(said)?.[1];
    if (said.includes("cloud worker on")) resolve();
  };
  child.stdout.on("data", hear);
  child.stderr.on("data", hear);
  child.on("error", reject);
  child.on("exit", (code) => {
    workerPid = null;
    reject(new Error(`the harness worker stopped (exit ${code}) before it was serving:\n${said}`));
  });
  setTimeout(() => reject(new Error(`the harness worker did not start within three minutes:\n${said}`)), 180_000).unref();
});

execFileSync(
  "openssl",
  ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "2", "-subj", "/CN=localhost", "-addext", "subjectAltName=DNS:localhost", "-keyout", "key.pem", "-out", "cert.pem"],
  { cwd: scratch, stdio: "ignore" },
);
const tls = { key: readFileSync(join(scratch, "key.pem")), cert: readFileSync(join(scratch, "cert.pem")) };

/** What reached the worker: each request, and the status it was answered with. */
const answered = [];
/** A request the front answers in the worker's place, when a part of the
 *  drive wants one refused: `(req) => {status, error} | null`. */
let refusing = null;
/** What the front tells the worker a page's release is, in the page's place:
 *  a tab of another release than the worker's, when a part of the drive wants one. */
let staleAs = null;
/** The worker behind a front of this file's own, which writes down what
 *  passes, and tells the worker the origin it was asked on (serve-worker.mjs). */
function front(listen, origin) {
  return listen((req, res) => {
    const refusal = refusing?.(req) ?? null;
    if (refusal) {
      req.resume();
      answered.push({ method: req.method, path: req.url, status: refusal.status, at: Date.now(), refused: true });
      res.writeHead(refusal.status, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: refusal.error }));
      return;
    }
    // What a save carried: which of a document's parts, and whom it said
    // it newly mentions. And what was asked of a page: its address.
    const save = req.method === "PUT" && req.url.startsWith("/api/web/doc");
    const publish = req.method === "PUT" && req.url.startsWith("/api/web/pages");
    // And what a call that makes a code carried, whole; so with one that
    // makes a share.
    // And which notifications a browser marked read.
    const coded =
      req.method === "POST" && (req.url.startsWith("/api/auth/") || req.url === "/api/spaces" || req.url === "/api/notifications/read");
    const sent = [];
    if (save || publish || coded) req.on("data", (chunk) => sent.push(chunk));
    const upstream = httpRequest(
      {
        host: "localhost",
        port: WORKER_PORT,
        method: req.method,
        path: req.url,
        headers: { ...req.headers, ...(staleAs && req.headers["x-doklin-client"] ? { "x-doklin-client": staleAs } : {}), "x-harness-origin": origin },
      },
      (answer) => {
        let parts;
        let slug;
        let mentions;
        try {
          if (save) {
            const saved = JSON.parse(Buffer.concat(sent).toString());
            parts = Object.keys(saved);
            mentions = saved.mentions;
          }
          if (publish) slug = JSON.parse(Buffer.concat(sent).toString()).slug ?? null;
        } catch {
          // not a body of the app's
        }
        const body = coded ? Buffer.concat(sent).toString() : undefined;
        answered.push({ method: req.method, path: req.url, status: answer.statusCode, at: Date.now(), parts, mentions, slug, body, cookie: Boolean(req.headers.cookie), dest: req.headers["sec-fetch-dest"], site: req.headers["sec-fetch-site"], client: req.headers["x-doklin-client"] });
        res.writeHead(answer.statusCode, answer.headers);
        answer.pipe(res);
      },
    );
    upstream.on("error", (e) => {
      res.writeHead(502);
      res.end(String(e));
    });
    req.pipe(upstream);
  });
}
const PORT = await freePort();
const ORIGIN = `https://localhost:${PORT}`;
servers.push(front((handle) => createHttpsServer(tls, handle).listen(PORT), ORIGIN));
/** The same worker over plain http, for the one thing a certificate made
 *  for the run gets in the way of: a browser caches nothing it read over a
 *  certificate it was told to overlook. */
const PLAIN_PORT = await freePort();
const PLAIN = `http://localhost:${PLAIN_PORT}`;
servers.push(front((handle) => createHttpServer(handle).listen(PLAIN_PORT), PLAIN));
/** Another origin of the same site: a page somebody else serves on a host
 *  beside the workspace's. */
const OTHER_PORT = await freePort();
const OTHER = `https://localhost:${OTHER_PORT}`;
servers.push(
  createHttpsServer(tls, (_req, res) => {
    res.writeHead(200, { "content-type": "text/html" });
    res.end("<!doctype html><title>elsewhere</title>");
  }).listen(OTHER_PORT),
);
/** And a page of another site altogether. */
const FAR_PORT = await freePort();
const FAR = `http://127.0.0.1:${FAR_PORT}`;
servers.push(
  createHttpServer((_req, res) => {
    res.writeHead(200, { "content-type": "text/html" });
    res.end("<!doctype html><title>far away</title>");
  }).listen(FAR_PORT),
);

/** The owner's own calls, as their Mac would make them. */
const owner = (path, { json, ...init } = {}) =>
  fetch(`http://localhost:${WORKER_PORT}${path}`, {
    ...init,
    ...(json === undefined ? {} : { body: JSON.stringify(json) }),
    headers: { authorization: `Bearer ${OWNER}`, "x-doklin-device": "d-seed", ...(json === undefined ? {} : { "content-type": "application/json" }) },
  });
/** My files' list as the owner's Mac reads it (seed.mjs, `readList`). */
const ownerList = () => readList(async (path) => (await owner(path)).json());
const CROCKFORD = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
/** A code for another device of the owner's, as their app mints one. */
async function deviceCode() {
  const body = Array.from({ length: 20 }, () => CROCKFORD[Math.floor(Math.random() * 32)]).join("");
  const made = await owner("/api/auth/devices/code", {
    method: "POST",
    json: { codeHash: createHash("sha256").update(body).digest("hex"), expiresAt: Date.now() + 3_600_000 },
  });
  if (made.status !== 201) throw new Error(`could not mint a device code: ${made.status}`);
  return `dkln-${body.slice(0, 5)}-${body.slice(5, 10)}-${body.slice(10, 15)}-${body.slice(15)}`;
}
/** A file of the owner's in Library's Drive: its row. */
async function driveFile(name, bytes) {
  const { upload } = await (await owner("/api/drive/uploads", { method: "POST", json: { folder: "", name, size: bytes.length } })).json();
  await owner(`/api/drive/uploads/${upload.id}/parts/1`, { method: "PUT", body: bytes, headers: { "content-length": String(bytes.length) } });
  const sha256 = createHash("sha256").update(bytes).digest("hex");
  return (await (await owner(`/api/drive/uploads/${upload.id}/commit`, { method: "POST", json: { sha256 } })).json()).file;
}
/** A PDF of one empty page, with `room` bytes in it that nothing draws, so
 *  that it is read in pieces. */
function pdfOf(room) {
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 200] >>",
    `<< /Length ${room} >>\nstream\n${"x".repeat(room)}\nendstream`,
  ];
  let out = "%PDF-1.4\n";
  const at = objects.map((body, i) => {
    const offset = out.length;
    out += `${i + 1} 0 obj\n${body}\nendobj\n`;
    return offset;
  });
  const table = out.length;
  const rows = at.map((offset) => `${String(offset).padStart(10, "0")} 00000 n \n`).join("");
  return Buffer.from(`${out}xref\n0 ${at.length + 1}\n0000000000 65535 f \n${rows}trailer\n<< /Size ${at.length + 1} /Root 1 0 R >>\nstartxref\n${table}\n%%EOF\n`);
}
/** A sound of `seconds` of silence. */
function wavOf(seconds) {
  const bytes = 8000 * seconds;
  const head = Buffer.alloc(44);
  head.write("RIFF", 0);
  head.writeUInt32LE(36 + bytes, 4);
  head.write("WAVEfmt ", 8);
  head.writeUInt32LE(16, 16);
  head.writeUInt16LE(1, 20);
  head.writeUInt16LE(1, 22);
  head.writeUInt32LE(8000, 24);
  head.writeUInt32LE(8000, 28);
  head.writeUInt16LE(1, 32);
  head.writeUInt16LE(8, 34);
  head.write("data", 36);
  head.writeUInt32LE(bytes, 40);
  return Buffer.concat([head, Buffer.alloc(bytes, 128)]);
}
/** A page of the domain to stand on. */
const HOME = `${ORIGIN}/robots.txt`;
/** The workspace's root as the app names it: the seed's workspace is "Notes". */
const ROOT_NAME = "/Notes";
/** Where the shared section's documents are in the tree: its own folder
 *  (`LIBRARY_FOLDER`, cloud-worker/src/layout.ts). What the worker stores
 *  and is sent is relative to the section, without it. */
const LIBRARY = `${ROOT_NAME}/Library`;

/* ---------- One engine ---------- */

/** Whether an engine is there to drive; one that is not is skipped, and said. */
async function installed(name) {
  try {
    await (await ENGINES[name].launch()).close();
    return true;
  } catch (e) {
    console.log(`SKIP  ${name}: not installed here (${String(e.message).split("\n")[0]})`);
    return false;
  }
}

async function drive(name) {
  const say = (what, ok, detail) => step(`${name}: ${what}`, ok, detail);
  const browser = await ENGINES[name].launch();
  const context = await browser.newContext({ ignoreHTTPSErrors: true });
  const page = await context.newPage();
  // A document of the domain that is under no policy of its own, as the
  // app's page will be. (A public page could not make these requests at all:
  // its policy lets it fetch nothing.)
  await page.goto(HOME);
  /** `fetch` from the page, as the app's script will: status, body, headers. */
  const ask = (path, init = {}) =>
    page.evaluate(
      async ([path, init]) => {
        const res = await fetch(path, { ...init, headers: { "content-type": "application/json", "x-doklin-device": "d-drive-web", ...init.headers } });
        const text = await res.text();
        let json = null;
        try {
          json = JSON.parse(text);
        } catch {
          // not json
        }
        return { status: res.status, json, cache: res.headers.get("cache-control") };
      },
      [path, init],
    );
  const session = async () => (await context.cookies(ORIGIN)).find((c) => c.name === "__Host-doklin");

  /* 1 — signing in */
  say("before a code, nobody: the reads are refused", (await ask("/api/meta")).status === 401);
  const signed = await ask("/api/web/session", {
    method: "POST",
    body: JSON.stringify({ code: await deviceCode(), deviceId: "d-drive-web", deviceName: `${name}, driven` }),
  });
  say(
    "a code signs the browser in, and the answer holds no token",
    signed.status === 201 && Boolean(signed.json?.tokenId) && !("token" in signed.json) && !JSON.stringify(signed.json).includes("dkw_"),
    JSON.stringify(signed),
  );
  say("script cannot read the cookie", (await page.evaluate(() => document.cookie)) === "");
  const cookie = await session();
  const days = cookie ? (cookie.expires - Date.now() / 1000) / 86_400 : 0;
  say(
    "the cookie is the browser's alone, TLS-only, same-site, the host's and no other's, kept 400 days",
    Boolean(cookie) && cookie.httpOnly && cookie.secure && cookie.sameSite === "Strict" && cookie.path === "/" && cookie.domain === "localhost" && days > 399 && days <= 400,
    cookie ? `${Math.round(days)} days, sameSite ${cookie.sameSite}` : "no cookie kept",
  );
  if (!cookie) {
    await browser.close();
    return true;
  }

  /* 2 — with it */
  const me = await ask("/api/meta");
  say("the app's own fetch is answered as the person", me.status === 200 && me.json?.you?.tokenId === signed.json.tokenId);
  const list = await ask("/api/files?since=0");
  const { id: fid, hash } = list.json?.files?.find((row) => row.gone === undefined) ?? {};
  const file = fid ? { hash } : undefined;
  say("the file list is read", list.status === 200 && Boolean(fid));
  const saved = await ask(`/api/web/doc?path=${encodeURIComponent(`driven/${name}.md`)}`, {
    method: "PUT",
    body: JSON.stringify({ md: { text: `# Saved from ${name}\n`, ifRev: null } }),
  });
  say("a note is saved", saved.status === 200 && saved.json?.md?.rev === 1, JSON.stringify(saved.json));
  const put = await ask("/api/files", { method: "POST", body: JSON.stringify({ seen: list.json?.seq ?? 0, files: [] }) });
  say("changing the list is not a browser's to do", put.status === 403, String(put.status));
  const history = await ask("/api/versions/index");
  say("nor is the version store", history.status === 403, String(history.status));

  /* 3 — a stored copy comes with leave to keep it */
  const blob = `/api/blobs/${fid}/${file.hash}`;
  const first = await ask(blob);
  say("a stored copy may be kept for good, by this browser alone", first.status === 200 && first.cache === "private, max-age=31536000, immutable", String(first.cache));

  /* 4 — the cookie on anything but the app's own fetch */
  const refusedAs = async (what, path, make) => {
    const before = answered.length;
    await make();
    await page.waitForTimeout(400);
    const hit = answered.slice(before).find((a) => a.path.startsWith(path));
    say(
      `${what}: the cookie goes along and counts for nothing`,
      Boolean(hit) && hit.cookie && hit.status === 401,
      hit ? `${hit.status}, cookie ${hit.cookie ? "sent" : "not sent"}, dest ${hit.dest}` : "the request never reached the worker",
    );
  };
  await refusedAs("an <img>", "/api/poll?img", () =>
    page.evaluate(() => new Promise((done) => {
      const img = new Image();
      img.onload = img.onerror = () => done();
      img.src = "/api/poll?img";
    })),
  );
  await refusedAs("a frame", "/api/poll?frame", () =>
    page.evaluate(() => new Promise((done) => {
      const frame = document.createElement("iframe");
      frame.onload = () => done();
      frame.src = "/api/poll?frame";
      document.body.append(frame);
    })),
  );
  await refusedAs("a link followed", "/api/poll?link", async () => {
    const tab = await context.newPage();
    await tab.goto(HOME);
    await tab.evaluate(() => {
      const a = document.createElement("a");
      a.href = "/api/poll?link";
      a.textContent = "a link in a note";
      document.body.append(a);
    });
    await Promise.all([tab.waitForNavigation(), tab.click("a")]);
    await tab.close();
  });
  await refusedAs("a no-cors fetch", "/api/poll?nocors", () => page.evaluate(() => fetch("/api/poll?nocors", { mode: "no-cors" }).then(() => undefined)));
  say("and none of that cost the browser its sign-in", (await ask("/api/poll")).status === 200 && Boolean(await session()));

  // A page of another origin on the same site: the cookie may go along
  // (SameSite is about sites, not origins), and must count for nothing.
  const beside = await context.newPage();
  await beside.goto(`${OTHER}/`);
  let before = answered.length;
  await beside.evaluate((url) => fetch(url, { method: "POST", mode: "no-cors", credentials: "include", body: "{}" }).catch(() => undefined), `${ORIGIN}/api/poll?beside`);
  await beside.waitForTimeout(400);
  let hit = answered.slice(before).find((a) => a.path.startsWith("/api/poll?beside"));
  say("a page of another origin on the same site is nobody", Boolean(hit) && hit.status === 401, hit ? `${hit.status}, site ${hit.site}, cookie ${hit.cookie ? "sent" : "not sent"}` : "never reached the worker");
  const typedElsewhere = await beside.evaluate(
    (url) =>
      fetch(url, { method: "POST", mode: "no-cors", credentials: "include", headers: { "content-type": "text/plain" }, body: JSON.stringify({ code: "dkln-AAAAA-AAAAA-AAAAA-AAAAA" }) })
        .then(() => "sent")
        .catch(() => "blocked"),
    `${ORIGIN}/api/web/session`,
  );
  await beside.waitForTimeout(300);
  hit = answered.findLast((a) => a.path === "/api/web/session" && a.site !== "same-origin");
  say("…and cannot sign this browser in to an account of its choosing", typedElsewhere === "blocked" || hit?.status === 403, hit ? String(hit.status) : typedElsewhere);
  await beside.close();

  const far = await context.newPage();
  await far.goto(`${FAR}/`);
  before = answered.length;
  await far.evaluate((url) => fetch(url, { mode: "no-cors", credentials: "include" }).catch(() => undefined), `${ORIGIN}/api/poll?far`);
  await far.waitForTimeout(400);
  hit = answered.slice(before).find((a) => a.path.startsWith("/api/poll?far"));
  say("a page of another site: the browser does not even send the cookie", Boolean(hit) && !hit.cookie && hit.status === 401, hit ? `${hit.status}, cookie ${hit.cookie ? "sent" : "not sent"}` : "never reached the worker");
  await far.close();

  /* 5 — signing out */
  await page.evaluate(() => localStorage.setItem("doklin:kept", "a draft"));
  const out = await ask("/api/auth/session", { method: "DELETE" });
  await page.waitForTimeout(300);
  say("signing out is answered", out.status === 204, String(out.status));
  say("the cookie is gone", !(await session()));
  say("what the page kept is gone with it", (await page.evaluate(() => localStorage.getItem("doklin:kept"))) === null);
  say("and the reads are refused again", (await ask("/api/meta")).status === 401 && (await ask(blob)).status === 401);

  await browser.close();
  return true;
}

/* ---------- The page under /app ---------- */

/** The page's files, and what each is served under. */
async function driveFiles() {
  const say = (what, ok, detail) => step(`the page's files: ${what}`, ok, detail);
  const get = (path) => fetch(`${PLAIN}${path}`, { redirect: "manual" });
  const page = await get("/app");
  const html = await page.text();
  const policy = Object.fromEntries(
    (page.headers.get("content-security-policy") ?? "").split(";").map((d) => d.trim().split(/\s+/)).map(([name, ...rest]) => [name, rest.join(" ")]),
  );
  say("/app is the page, asked for again on every visit", page.status === 200 && /text\/html/.test(page.headers.get("content-type") ?? "") && page.headers.get("cache-control") === "no-cache");
  say(
    "script runs from the domain's own files and nowhere else (and WebAssembly that ships with them), and the page talks to the domain alone",
    policy["default-src"] === "'none'" && policy["script-src"] === "'self' 'wasm-unsafe-eval'" && policy["connect-src"] === "'self'" && policy["base-uri"] === "'none'" && policy["form-action"] === "'none'",
    JSON.stringify(policy),
  );
  say("nothing may frame it", policy["frame-ancestors"] === "'none'" && page.headers.get("x-frame-options") === "DENY");
  const entry = /<script type="module"[^>]* src="(\/app\/assets\/[^"]+)"/.exec(html)?.[1];
  const script = entry ? await get(entry) : null;
  say("its scripts are named by their content and kept for good", script?.status === 200 && script.headers.get("cache-control") === "public, max-age=31536000, immutable", entry ?? "no script in the page");
  say("no script is written into the page itself", !/<script(?![^>]* src=)[^>]*>/.test(html));
  const frame = await get("/app/frame");
  say(
    "the page an html document is shown in is sandboxed, and only this domain's pages frame it",
    frame.status === 200 && (frame.headers.get("content-security-policy") ?? "").startsWith("sandbox allow-scripts allow-popups;") && /frame-ancestors 'self'/.test(frame.headers.get("content-security-policy") ?? ""),
    frame.headers.get("content-security-policy") ?? "no policy",
  );
  const spelled = await get("/app.html");
  say("the page has one address", spelled.status === 307 && spelled.headers.get("location") === "/app", `${spelled.status} ${spelled.headers.get("location")}`);
}

/** A second browser of the owner's, signed in: somebody else, for the app to hear of. */
async function elsewhere(browser) {
  const context = await browser.newContext({ ignoreHTTPSErrors: true });
  const page = await context.newPage();
  await page.goto(HOME);
  const ask = (path, init = {}) =>
    page.evaluate(
      async ([path, init]) => {
        const res = await fetch(path, { ...init, headers: { "content-type": "application/json", "x-doklin-device": "d-drive-other" } });
        return { status: res.status, json: await res.json().catch(() => null) };
      },
      [path, init],
    );
  const signed = await ask("/api/web/session", { method: "POST", body: JSON.stringify({ code: await deviceCode(), deviceId: "d-drive-other", deviceName: "Somebody else" }) });
  if (signed.status !== 201) throw new Error(`the second browser could not sign in: ${signed.status}`);
  return { ask, close: () => context.close() };
}

async function driveApp(name) {
  const say = (what, ok, detail) => step(`${name}, the app: ${what}`, ok, detail);
  const browser = await ENGINES[name].launch();
  const context = await browser.newContext({ ignoreHTTPSErrors: true, viewport: { width: 1280, height: 800 } });
  const page = await context.newPage();
  /** What the page's policy refused, and what the page threw. */
  const trouble = [];
  let stage = "starting";
  page.on("console", (m) => {
    if (process.env.DEBUG_DRIVE) console.log(`  [${stage}] console.${m.type()}: ${m.text().slice(0, 200)}`);
    if (/Content Security Policy|Content-Security-Policy|Refused to/i.test(m.text())) trouble.push(`${stage}: ${m.text().slice(0, 200)}`);
  });
  page.on("pageerror", (e) => trouble.push(`${stage}: ${String(e).slice(0, 200)}`));
  if (process.env.DEBUG_DRIVE) {
    page.on("response", (r) => r.status() >= 400 && console.log(`  [${stage}] ${r.status()} ${r.request().method()} ${r.url()}`));
  }
  const assetsAsked = (from) => answered.slice(from).filter((a) => a.path.startsWith("/app/assets/") && a.path.endsWith(".js")).length;
  const row = (path) => page.locator(`[title="${LIBRARY}/${path}"]`).last();
  const editorText = () => page.evaluate(() => document.querySelector(".ProseMirror")?.innerText ?? "");
  const invite = () => page.locator('[data-testid="web-invite"]');
  const error = () => page.locator('[data-testid="web-error"]').innerText({ timeout: 10_000 }).catch(() => "");
  const paste = async (text) => {
    await invite().fill(text);
    await page.click('[data-testid="web-sign-in"]');
  };

  const myFiles = await ownerList();
  const fidOf = (path) => Object.entries(myFiles.files).find(([, f]) => f.path === path)?.[0];
  const { id: wsId } = (await (await owner("/api/meta")).json()).workspace;

  /* 1 — signed out, on a link */
  stage = "signed out, on a link";
  let from = answered.length;
  await page.goto(`${ORIGIN}/app#w=${wsId}&f=${fidOf("Ideas.md")}`);
  await invite().waitFor({ timeout: 30_000 });
  const beforeSignIn = assetsAsked(from);
  say("signed out, the page is the sign-in screen", (await page.locator("h1.web-title").innerText()).startsWith("Sign in to localhost"));

  await paste("hello there");
  say("something that holds no code is said to hold none", /no invite code/.test(await error()), await error());
  await paste("doklin-invite https://notes.elsewhere.example dkln-AAAAA-AAAAA-AAAAA-AAAAA");
  say("an invite for another domain says where to take it", /is for notes\.elsewhere\.example\. Open https:\/\/notes\.elsewhere\.example\/app/.test(await error()), await error());
  await paste("dkln-AAAAA-AAAAA-AAAAA-AAAAA");
  say("a code nobody made is refused in a sentence", /isn't valid/.test(await error()), await error());
  await invite().fill("dkln-");
  say("what is typed next was refused by nobody", (await page.locator('[data-testid="web-error"]').count()) === 0);
  say("and none of that signed anybody in", !(await context.cookies(ORIGIN)).some((c) => c.name === "__Host-doklin"));

  /* 2 — signing in */
  stage = "signing in";
  await paste(`doklin-invite ${ORIGIN} ${await deviceCode()}`);
  await row("Home.md").waitFor({ timeout: 60_000 });
  say("the line somebody was sent signs the browser in, and the app opens on the workspace", true);
  say("the editor is not asked for until somebody is signed in", beforeSignIn > 0 && assetsAsked(from) > beforeSignIn, `${beforeSignIn} script(s) for the sign-in screen, ${assetsAsked(from)} once signed in`);
  say("script cannot read the sign-in", (await page.evaluate(() => document.cookie)) === "");
  const mine = await page.evaluate(() => localStorage.getItem("doklin:web:device"));
  const listed = (await (await owner("/api/auth/devices")).json()).devices.find((d) => d.deviceId === mine);
  say("the browser is one of the person's devices, by a name a person can read", / on (a Mac|Windows|Linux)$/.test(listed?.deviceName ?? "") || ["Chrome", "Firefox", "Safari", "Edge"].includes(listed?.deviceName), listed?.deviceName ?? "not listed");

  /* 3 — the link that was in the address */
  stage = "the link that was in the address";
  const opened = await page
    .waitForFunction(() => /A teleporter/.test(document.querySelector(".ProseMirror")?.innerText ?? ""), null, { timeout: 30_000 })
    .then(() => true, () => false);
  say("the page the link named opens once signed in", opened, (await editorText()).replace(/\s+/g, " ").slice(0, 60));
  say("and the link is gone from the address", page.url() === `${ORIGIN}/app`, page.url());

  /* 4 — the tree */
  stage = "the tree";
  const titles = await page.evaluate(() => [...document.querySelectorAll("[title]")].map((el) => el.getAttribute("title")));
  const has = (path) => titles.includes(`${LIBRARY}/${path}`);
  say("the tree is the workspace's documents and folders", has("Home.md") && has("Scratch.md") && has("Projects") && has("Diagram.md"));
  const headings = (await page.locator(".sidebar-section-label").allInnerTexts()).map((t) => t.trim());
  say(
    "the shared ones are under Library, the tree's first heading, and none is at the workspace's top",
    headings[0] === "Library" && !headings.includes("Workspace") && (await page.locator('[data-testid="section-library"]').count()) === 1 && !titles.includes(`${ROOT_NAME}/Home.md`),
    headings.join(" · "),
  );
  await row("Projects").click();
  await row("Projects/plan.md").waitFor({ timeout: 10_000 });
  const inFolder = await page.evaluate(() => [...document.querySelectorAll("[title]")].map((el) => el.getAttribute("title")));
  say(
    "a note's html rendition and its sidecar are not rows of their own",
    inFolder.includes(`${LIBRARY}/Projects/plan.md`) && !inFolder.includes(`${LIBRARY}/Projects/plan.html`) && !inFolder.some((t) => t?.endsWith(".meta.jsonl")),
  );
  say("the person's own section is there", (await page.getByText("My files", { exact: true }).count()) > 0);

  /* 5 — reading */
  stage = "reading";
  from = answered.length;
  await row("Home.md").click();
  await page.waitForFunction(() => /Welcome\./.test(document.querySelector(".ProseMirror")?.innerText ?? ""), null, { timeout: 30_000 });
  say("a note opens and reads", true);
  await page.waitForTimeout(800);
  const strays = answered.slice(from).filter((a) => !a.path.startsWith("/api/") && !a.path.startsWith("/app"));
  say("a picture the note names by a path is asked of nobody", strays.length === 0, strays.map((a) => a.path).join(", "));
  say("a note with no html version has no MD/HTML switch", (await page.locator(".view-toggle").count()) === 0);

  await row("Projects/plan.md").click();
  await page.waitForFunction(() => /Ship it by June/.test(document.querySelector(".ProseMirror")?.innerText ?? ""), null, { timeout: 30_000 });
  await page.locator('.view-toggle [role="tab"]', { hasText: "HTML" }).click();
  const shown = page.frameLocator("iframe.html-preview");
  const rendered = await shown.locator("#rendered").innerText({ timeout: 20_000 }).catch((e) => `nothing: ${String(e).split("\n")[0]}`);
  say("an html document is shown, in the page that is served for it", rendered === "Rendered by hand." && (await page.getAttribute("iframe.html-preview", "src")) === "/app/frame", rendered);
  say("its own script runs there", (await shown.locator("body").getAttribute("data-ran").catch(() => null)) === "yes");
  // An html version is from before custom views: the page says so, with a
  // prompt that hands an agent its move to a view.
  const leaving = page.locator('[data-testid="html-leaving"]');
  await page.evaluate(() => {
    window.__copied = null;
    if (!navigator.clipboard) Object.defineProperty(navigator, "clipboard", { value: {}, configurable: true });
    navigator.clipboard.writeText = async (text) => {
      window.__copied = text;
    };
  });
  const leavingWords = await leaving.locator(".version-banner-text").innerText().catch(() => "");
  await page.locator('[data-testid="html-leaving-copy"]').click().catch(() => {});
  const movePrompt = (await page.evaluate(() => window.__copied)) ?? "";
  say(
    "over the page: what became of html pages, and a prompt for an agent to move this one to a view",
    leavingWords === "A designed page is now a custom view of its note. Your agent can move this HTML page to one." &&
      movePrompt.includes("the page “plan” (Library/Projects/plan) is an html version from before custom views") &&
      movePrompt.includes('doklin rm "Library/Projects/plan" --html'),
    `${leavingWords} · ${movePrompt.slice(0, 120)}`,
  );
  // The probe is this drive's own: a browser that refuses it may say so as
  // an error on the page, which is the answer wanted and not the app's trouble.
  const untroubled = trouble.length;
  const inside = await shown.locator("body").evaluate(async () => ({
    origin: self.origin,
    api: await fetch("/api/meta", { credentials: "include" }).then((r) => r.status, () => "blocked"),
  }));
  await page.waitForTimeout(300);
  trouble.length = untroubled;
  say("under an origin that is nobody's, with no sign-in to send", inside.origin === "null" && inside.api !== 200, JSON.stringify(inside));

  /* 5b — an HTML file of the Drive: its page, in the viewer */
  stage = "an HTML file of the Drive";
  const pageBytes = Buffer.from(`<!doctype html><meta charset="utf-8"><title>Tracker</title><h1>Launch tracker, ${name}</h1><p id="ran">no</p><script>document.getElementById("ran").textContent = "yes";</script>`);
  const tracker = await driveFile(`tracker ${name}.html`, pageBytes);
  await page.evaluate((hash) => (location.hash = hash), `w=${wsId}&f=${tracker.id}`);
  const drivePage = page.frameLocator('[data-testid="dv-html"]');
  const heading = await drivePage.locator("h1").innerText({ timeout: 30_000 }).catch((e) => `nothing: ${String(e).split("\n")[0]}`);
  const frameSrc = (await page.getAttribute('[data-testid="dv-html"]', "src").catch(() => null)) ?? "";
  say("a Drive link to an HTML file opens the viewer on its page, framed from its view link", heading === `Launch tracker, ${name}` && /^https?:\/\/[^/]+\/api\/drive\/open\/[A-Za-z0-9_-]{43}\/tracker%20/.test(frameSrc), `${heading} · ${frameSrc.replace(/open\/[^/]+/, "open/…")}`);
  say("its own script runs there", (await drivePage.locator("#ran").innerText().catch(() => "")) === "yes");
  const quiet = trouble.length;
  const reached = await drivePage.locator("body").evaluate(async () => ({
    origin: self.origin,
    web: await fetch("/api/web/search?q=Welcome", { credentials: "include" }).then((r) => r.status, () => "blocked"),
    meta: await fetch("/api/meta", { credentials: "include" }).then((r) => r.status, () => "blocked"),
  }));
  await page.waitForTimeout(300);
  trouble.length = quiet;
  say("under an origin that is nobody's, with no sign-in to send", reached.origin === "null" && reached.web !== 200 && reached.meta !== 200, JSON.stringify(reached));
  await page.locator(".dv-back").click();
  await page.locator(".dv").waitFor({ state: "detached", timeout: 10_000 }).catch(() => {});
  if ((await page.locator('[data-testid="switch-documents"]').count()) > 0) await page.click('[data-testid="switch-documents"]');

  await row("Comments.md").click();
  await page.getByText("Say it plainer.").first().waitFor({ timeout: 30_000 });
  say("a note's comments come with it, from its sidecar", true);

  await row("Diagram.md").click();
  await page.locator(".dk-flowchart > svg[role=img]").first().waitFor({ timeout: 60_000 });
  say("a flowchart draws under the page's policy", true);
  say("and nothing a note carries runs as script", (await page.evaluate(() => document.documentElement.dataset.ran ?? null)) === null);

  /* 6 — what somebody else changes */
  stage = "what somebody else changes";
  const other = await elsewhere(browser);
  const fresh = await other.ask(`/api/web/doc?path=${encodeURIComponent(`Fresh from ${name}.md`)}`, { method: "PUT", body: JSON.stringify({ md: { text: "# Fresh\n", ifRev: null } }) });
  await row("Scratch.md").click();
  // By its heading: the engines share one worker, and the one driven before
  // this left the note rewritten.
  await page.waitForFunction(() => /^\s*Scratch/.test(document.querySelector(".ProseMirror h1")?.innerText ?? ""), null, { timeout: 30_000 });
  const scratch = await storedAt("Scratch.md");
  const rewritten = await other.ask("/api/web/doc?path=Scratch.md", { method: "PUT", body: JSON.stringify({ md: { text: `# Scratch\n\nRewritten elsewhere, seen from ${name}.\n`, ifRev: scratch.rev } }) });
  const arrived = await row(`Fresh from ${name}.md`).waitFor({ timeout: 80_000 }).then(() => true, () => false);
  say("a document somebody else makes appears in the tree by itself", fresh.status === 200 && arrived, String(fresh.status));
  const reread = await page
    .waitForFunction((who) => (document.querySelector(".ProseMirror")?.innerText ?? "").includes(`seen from ${who}`), name, { timeout: 80_000 })
    .then(() => true, () => false);
  say("and the open one is read again when somebody else writes it", rewritten.status === 200 && reread, String(rewritten.status));
  await other.close();

  /* 7 — a link while the app is up, and one that opens nothing */
  stage = "a link while the app is up, and one that opens nothing";
  await page.evaluate((hash) => (location.hash = hash), `w=${wsId}&f=${fidOf("Projects/status.md")}`);
  await page.waitForFunction(() => /Where things stand/.test(document.querySelector(".ProseMirror")?.innerText ?? ""), null, { timeout: 30_000 });
  say("a link followed while the app is open opens its page", page.url() === `${ORIGIN}/app`, page.url());
  await page.evaluate((hash) => (location.hash = hash), `w=${wsId}&f=f-000000000000`);
  const gone = await page.getByText(/isn't one you can open in Notes/).first().waitFor({ timeout: 15_000 }).then(() => true, () => false);
  say("a link to a page that is not there says so, the same for deleted and not yours", gone);

  /* 8 — coming back */
  stage = "coming back";
  await page.reload();
  await page.waitForFunction(() => /Where things stand/.test(document.querySelector(".ProseMirror")?.innerText ?? ""), null, { timeout: 60_000 });
  say("a reload is still signed in, on the page that was open", (await invite().count()) === 0);
  say("the page's policy refused nothing, and the page threw nothing", trouble.length === 0, trouble.slice(0, 3).join(" | "));

  /* 9 — framed by somebody else */
  stage = "framed by somebody else";
  const beside = await context.newPage();
  await beside.goto(`${OTHER}/`);
  await beside.evaluate((url) => new Promise((done) => {
    const frame = document.createElement("iframe");
    frame.onload = frame.onerror = () => done();
    frame.src = url;
    document.body.append(frame);
    setTimeout(done, 3000);
  }), `${ORIGIN}/app`);
  await beside.waitForTimeout(1500);
  const framed = beside.frames().find((f) => f !== beside.mainFrame());
  const inFrame = framed ? await framed.locator("#root").count().catch(() => 0) : 0;
  say("another origin cannot frame the page", inFrame === 0, framed ? framed.url() : "no frame");
  await beside.close();

  /* 10 — signed out from somewhere else */
  stage = "signed out from somewhere else";
  const signedOut = await owner(`/api/auth/devices/${listed?.id}`, { method: "DELETE" });
  const back = await invite().waitFor({ timeout: 80_000 }).then(() => true, () => false);
  say("signed out from Devices, the browser is back at the sign-in screen", signedOut.status === 204 && back, String(signedOut.status));
  say("and holds no sign-in", !(await context.cookies(ORIGIN)).some((c) => c.name === "__Host-doklin"));
  await context.close();

  /* 11 — who is not shown the app */
  stage = "who is not shown the app";
  const stopped = async (what, options, prepare, gate) => {
    const ctx = await browser.newContext({ ignoreHTTPSErrors: true, ...options });
    if (prepare) await ctx.addInitScript(prepare);
    const visitor = await ctx.newPage();
    const start = answered.length;
    await visitor.goto(`${ORIGIN}/app`);
    await visitor.waitForTimeout(1500);
    const told = await visitor.locator(gate).isVisible();
    const signIn = await visitor.locator('[data-testid="web-invite"]').count();
    say(`${what} is told why in a sentence, with no sign-in and none of the app`, told && signIn === 0 && assetsAsked(start) <= 1, `${assetsAsked(start)} script(s) asked for`);
    await ctx.close();
  };
  await stopped(
    "a phone",
    { userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 17_4 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.4 Mobile/15E148 Safari/604.1", viewport: { width: 390, height: 844 }, hasTouch: true },
    null,
    "#gate-handheld",
  );
  await stopped("a browser too old for the editor", {}, () => delete URL.canParse, "#gate-old");

  await browser.close();
}

/* ---------- What the app writes ---------- */

const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
/** `probe`'s first truthy answer, asked until `ms` have gone; null after. */
async function until(probe, ms = 20_000, every = 200) {
  for (const end = Date.now() + ms; ; ) {
    const got = await probe();
    if (got) return got;
    if (Date.now() > end) return null;
    await sleep(every);
  }
}
/** A file of the shared workspace as the worker holds it now, with its text. */
async function storedAt(path) {
  const m = await ownerList();
  const found = Object.entries(m.files).find(([, f]) => f.path === path);
  if (!found) return null;
  const [fid, file] = found;
  return { fid, ...file, text: await (await owner(`/api/blobs/${fid}/${file.hash}`)).text() };
}

async function driveWriting(name) {
  const say = (what, ok, detail) => step(`${name}, writing: ${what}`, Boolean(ok), detail);
  const browser = await ENGINES[name].launch();
  const context = await browser.newContext({ ignoreHTTPSErrors: true, viewport: { width: 1280, height: 800 } });
  let page = await context.newPage();
  const trouble = [];
  let stage = "starting";
  const watch = (p) => {
    p.on("console", (m) => {
      if (process.env.DEBUG_DRIVE) console.log(`  [${stage}] console.${m.type()}: ${m.text().slice(0, 200)}`);
      if (/Content Security Policy|Content-Security-Policy|Refused to/i.test(m.text())) trouble.push(`${stage}: ${m.text().slice(0, 200)}`);
    });
    p.on("pageerror", (e) => trouble.push(`${stage}: ${String(e).slice(0, 200)}`));
    if (process.env.DEBUG_DRIVE) {
      p.on("response", (r) => r.status() >= 400 && console.log(`  [${stage}] ${r.status()} ${r.request().method()} ${r.url()}`));
    }
  };
  watch(page);

  // A folder of this engine's own: the engines share one worker.
  const DIR = `Writing in ${name}`;
  const DRAFT = `${DIR}/Draft.md`;
  const other = await elsewhere(browser);
  const put = (path, body) => other.ask(`/api/web/doc?path=${encodeURIComponent(path)}`, { method: "PUT", body: JSON.stringify(body) });
  await put(DRAFT, { md: { text: "# Draft\n\nFirst paragraph.\n\nSecond paragraph.\n\nThird paragraph.\n", ifRev: null } });

  const row = (path, on = page) => on.locator(`[data-tree-path="${LIBRARY}/${path}"]`);
  const para = (text) => page.locator(".ProseMirror p", { hasText: text }).first();
  const editorHas = (text, on = page, ms = 30_000) =>
    on.waitForFunction((t) => (document.querySelector(".ProseMirror")?.innerText ?? "").includes(t), text, { timeout: ms }).then(() => true, () => false);
  const typeAfter = async (paragraph, text) => {
    await para(paragraph).click();
    await page.keyboard.press("End");
    await page.keyboard.type(text);
  };
  const saves = (from) => answered.slice(from).filter((a) => a.method === "PUT" && a.path.startsWith("/api/web/doc") && a.status === 200);
  const polls = (from) => answered.slice(from).filter((a) => a.path === "/api/poll" && a.status === 200);
  const pick = async (path, label) => {
    await row(path).click({ button: "right" });
    // By the whole label: "Copy" is not "Copy link".
    await page.locator(".sidebar-menu-item").filter({ hasText: new RegExp(`^${label}$`) }).click();
  };
  const signIn = async (on) => {
    await on.goto(`${ORIGIN}/app`);
    await on.locator('[data-testid="web-invite"]').fill(`doklin-invite ${ORIGIN} ${await deviceCode()}`);
    await on.click('[data-testid="web-sign-in"]');
    await row("Home.md", on).waitFor({ timeout: 60_000 });
  };

  await signIn(page);
  const mine = await page.evaluate(() => localStorage.getItem("doklin:web:device"));
  await row(DIR).click();
  await row(DRAFT).click();
  await editorHas("First paragraph.");

  /* 0 — a copy, by the keys the app's own window hears (src/clipboard.ts;
     verify-harness/drive-copy.mjs holds what a copy holds) */
  stage = "a copy";
  // A browser hands its clipboard to no script that did not ask, so what a
  // copy writes is read as it is written.
  await page.evaluate(() => {
    const setData = DataTransfer.prototype.setData;
    DataTransfer.prototype.setData = function (type, value) {
      (window.__wrote ??= {})[type] = value;
      return setData.call(this, type, value);
    };
  });
  const copyOfHeading = async (keys) => {
    await page.evaluate(() => (window.__wrote = {}));
    // From a caret elsewhere, a moment later: three clicks straight after
    // three more are not a triple click.
    await para("First paragraph.").click();
    await sleep(700);
    await page.locator(".ProseMirror h1").click({ clickCount: 3 });
    await page.keyboard.press(keys);
    await sleep(250);
    const wrote = await page.evaluate(() => window.__wrote);
    return [wrote["text/plain"] ?? null, "text/html" in wrote];
  };
  const words = await copyOfHeading("ControlOrMeta+c");
  say("a heading copied alone is its words, with no # and nothing formatted beside it", words[0] === "Draft" && !words[1], JSON.stringify(words));
  const source = await copyOfHeading("ControlOrMeta+Shift+c");
  say("Copy as Markdown, by its keys, is the heading's source", source[0] === "# Draft" && !source[1], JSON.stringify(source));

  /* 1 — typing is saved, at a pace */
  stage = "typing is saved, at a pace";
  let from = answered.length;
  await typeAfter("First paragraph.", " Typed here.");
  const typedAt = Date.now();
  await sleep(1500);
  say("what is typed is not sent the moment the typing stops", saves(from).length === 0, `${saves(from).length} save(s) after 1.5 s`);
  const first = await until(() => saves(from)[0], 10_000);
  const afterFirst = await storedAt(DRAFT);
  say(
    "it is saved once the typing has settled, in one request",
    first && first.at - typedAt >= 1900 && saves(from).length === 1 && afterFirst.text.includes("First paragraph. Typed here."),
    first ? `${first.at - typedAt} ms after the last key, ${saves(from).length} save(s)` : "never",
  );
  await typeAfter("Second paragraph.", " And again.");
  const second = await until(() => saves(from)[1], 20_000);
  say(
    "a document is not sent more often than its pace, however the typing goes",
    second && second.at - first.at >= 9500 && (await storedAt(DRAFT)).text.includes("Second paragraph. And again."),
    second ? `${second.at - first.at} ms between two saves` : "the second never went",
  );
  const polled = await until(() => polls(answered.indexOf(second) + 1)[0], 25_000);
  const reasked = answered.slice(answered.indexOf(first)).filter((a) => a.path.startsWith("/api/files"));
  say("after its own saves the page reads no file list: the answer said which number it was made to", polled && reasked.length === 0, `${reasked.length} list read(s)`);

  const here = async () => (await (await owner("/api/poll")).json());
  const seen = await until(async () => {
    const poll = await here();
    return poll.presence[mine]?.path === DRAFT && (poll.leases ?? []).some((l) => l.deviceId === mine && l.path === DRAFT.toLowerCase()) && poll;
  }, 30_000);
  say("everyone is told which document the browser is editing, and it holds it", seen, seen ? seen.presence[mine].name : "not in presence with the document");

  /* 2 — sent at once when the page loses attention */
  stage = "sent at once when the page loses attention";
  from = answered.length;
  await typeAfter("Third paragraph.", " Then away.");
  await page.evaluate(() => window.dispatchEvent(new Event("blur")));
  const blurred = await until(() => saves(from)[0], 3000, 50);
  say("leaving the page for another window sends what was typed at once", blurred && (await storedAt(DRAFT)).text.includes("Then away."), blurred ? "sent" : "not sent within 3 s");

  /* 3 — somebody else changed another paragraph */
  stage = "somebody else changed another paragraph";
  await typeAfter("First paragraph.", " Mine.");
  await sleep(900);
  let cur = await storedAt(DRAFT);
  const elsewhereThird = await put(DRAFT, { md: { text: cur.text.replace("Third paragraph. Then away.", "Third paragraph, theirs."), ifRev: cur.rev } });
  const merged = await until(async () => {
    const now = await storedAt(DRAFT);
    return now.text.includes("Mine.") && now.text.includes("Third paragraph, theirs.") && now;
  }, 30_000);
  say("a save over a document that moved on is merged: both changes are in it", elsewhereThird.status === 200 && merged, merged ? `rev ${merged.rev}` : (await storedAt(DRAFT)).text.replace(/\s+/g, " "));
  say("and the page shows the other change too", await editorHas("Third paragraph, theirs."));
  const copiesAfterMerge = Object.values((await ownerList()).files).filter((f) => f.path.startsWith(`${DIR}/`) && f.path.includes("(conflict"));
  say("nothing was set aside: there was nothing to choose between", copiesAfterMerge.length === 0, copiesAfterMerge.map((f) => f.path).join(", "));

  /* 4 — somebody else changed the same line */
  stage = "somebody else changed the same line";
  await sleep(1200);
  await typeAfter("Second paragraph.", " Ours.");
  await sleep(900);
  cur = await storedAt(DRAFT);
  const elsewhereSecond = await put(DRAFT, { md: { text: cur.text.replace("Second paragraph. And again.", "Second paragraph, rewritten elsewhere."), ifRev: cur.rev } });
  const copy = await until(async () => {
    const m = await ownerList();
    return Object.values(m.files).find((f) => f.path.startsWith(`${DIR}/Draft (conflict — `));
  }, 30_000);
  const copyText = copy ? (await storedAt(copy.path)).text : "";
  const kept = await until(async () => {
    const now = await storedAt(DRAFT);
    return now.text.includes("Ours.") && now;
  }, 20_000);
  say(
    "changes that overlap are not merged: the other version is kept beside the document, named for who and when",
    elsewhereSecond.status === 200 && copy && /^Draft \(conflict — .+, [A-Z][a-z]{2} \d{1,2} \d\d\.\d\d\)\.md$/.test(copy.path.slice(DIR.length + 1)) && copyText.includes("rewritten elsewhere") && !copyText.includes("Ours."),
    copy ? copy.path : "no copy",
  );
  say("and the document is the one being typed", kept && !kept.text.includes("rewritten elsewhere"), kept ? "" : "ours did not land");
  const told = await page.locator(".toast-text", { hasText: "both versions are kept" }).first().waitFor({ timeout: 10_000 }).then(() => true, () => false);
  say("the page says so, and the copy is in the tree", told && copy && (await row(copy.path).count()) === 1);

  /* 5 — held somewhere else, and taken back */
  stage = "held somewhere else, and taken back";
  const taken = await owner("/api/poll", { method: "POST", json: { name: "The Mac", path: DRAFT, take: true } });
  const banner = page.locator('[data-testid="lease-banner"]');
  const viewOnly = await banner.waitFor({ timeout: 40_000 }).then(() => true, () => false);
  say("a document a Mac takes over is view-only here, and says who has it", taken.status === 200 && viewOnly && /The Mac/.test(await banner.innerText().catch(() => "")), await banner.innerText().catch(() => "no banner"));
  await page.locator('[data-testid="lease-take-over"]').click();
  const back = await banner.waitFor({ state: "detached", timeout: 20_000 }).then(() => true, () => false);
  const holder = (await here()).leases?.find((l) => l.path === DRAFT.toLowerCase())?.deviceId;
  say("Take over takes it back, on the very next beat", back && holder === mine, `held by ${holder === mine ? "this browser" : holder}`);

  /* 6 — the tree's changes */
  stage = "the tree's changes";
  const untitled = `${DIR}/Untitled.md`;
  await pick(DIR, "New Document");
  await row(untitled).waitFor({ timeout: 15_000 });
  const made = await until(() => storedAt(untitled), 10_000);
  const inTitle = await until(() => page.evaluate(() => document.activeElement?.closest(".doc-title") != null), 10_000);
  say("a new note is made on the domain as Untitled, with nothing in it, and the caret in its title", made && made.size === 0 && inTitle);
  const name1 = `${DIR}/Made here.md`;
  await page.keyboard.type("Made here");
  await page.keyboard.press("Enter");
  await row(name1).waitFor({ timeout: 15_000 });
  const titled = await until(() => storedAt(name1), 10_000);
  say("typing its title renames it, the same file under the new name", titled && titled.fid === made.fid && !(await storedAt(untitled)));
  await page.keyboard.type("Hello from the tree.");
  say("and what is typed into it is saved", await until(async () => (await storedAt(name1))?.text.includes("Hello from the tree."), 15_000));

  const name2 = `${DIR}/Renamed here.md`;
  await pick(name1, "Rename…");
  await page.locator(".tree-create-input").fill("Renamed here.md");
  await page.keyboard.press("Enter");
  await row(name2).waitFor({ timeout: 15_000 });
  const renamed = await storedAt(name2);
  say("a rename moves the note, the same file under its new name", renamed && renamed.fid === made.fid && !(await storedAt(name1)) && renamed.text.includes("Hello from the tree."));
  await page.locator(".ProseMirror").click();
  await page.keyboard.press("End");
  await page.keyboard.type(" And after the rename.");
  const afterRename = await until(async () => (await storedAt(name2))?.text.includes("And after the rename."), 20_000);
  say("what is typed after the rename is saved where the note now is, with no conflict", afterRename && (await page.locator(".conflict-banner").count()) === 0);

  await pick(name2, "Copy");
  await pick(DIR, "Paste");
  const name3 = `${DIR}/Renamed here copy.md`;
  await row(name3).waitFor({ timeout: 15_000 });
  const copied = await storedAt(name3);
  say("a copy is a note of its own with the same text", copied && copied.fid !== renamed.fid && copied.text.includes("And after the rename."));

  await pick(DIR, "New Folder…");
  await page.locator(".tree-create-input").fill("Empty here");
  await page.keyboard.press("Enter");
  await row(`${DIR}/Empty here`).waitFor({ timeout: 10_000 });
  const filesUnder = async (dir) => Object.values((await ownerList()).files).filter((f) => f.path.startsWith(`${dir}/`)).map((f) => f.path);
  say("a new folder is in the tree, and on the domain there is nothing yet", (await filesUnder(`${DIR}/Empty here`)).length === 0);
  await pick(`${DIR}/Empty here`, "New Document");
  await row(`${DIR}/Empty here/Untitled.md`).waitFor({ timeout: 15_000 });
  say("it is a folder for everyone once a note is in it", await until(async () => (await filesUnder(`${DIR}/Empty here`)).includes(`${DIR}/Empty here/Untitled.md`), 10_000));

  await pick(name3, "Delete");
  // A delete here cannot be taken back, so it is asked first (the rest).
  await page.locator('[data-testid="question-yes"]').click();
  const deleted = await until(async () => !(await storedAt(name3)), 15_000);
  const tombstones = (await ownerList()).tombstones;
  const rowGone = await until(async () => (await row(name3).count()) === 0, 10_000);
  say(
    "a delete takes the note off the domain, leaving what a Mac needs to do the same",
    deleted && tombstones[copied.fid] && rowGone,
    `${deleted ? "gone" : "still stored"}, ${tombstones[copied.fid] ? "a tombstone" : "no tombstone"}, ${rowGone ? "out of the tree" : "still in the tree"}`,
  );

  /* 7 — comments travel with the text */
  stage = "comments travel with the text";
  await row("Comments.md").click();
  await page.getByText("Say it plainer.").first().waitFor({ timeout: 30_000 });
  from = answered.length;
  await page.locator(".ProseMirror p").last().click();
  await page.keyboard.press("End");
  await page.keyboard.type(` Edited in ${name}.`);
  const both = await until(() => saves(from)[0], 15_000);
  const sidecar = await storedAt("Comments.meta.jsonl");
  say("a note with comments is saved with them, in one write", both && both.parts.includes("md") && both.parts.includes("meta") && sidecar.text.includes("Say it plainer."), both ? both.parts.join(" + ") : "not saved");

  // A reply's box offers what the note's `@` does: a date, and the people here.
  const boxRows = () =>
    page.locator(".doc-mention-menu.for-comment").evaluate((el) => [...el.querySelectorAll(".group, .row")].map((c) => (c.classList.contains("group") ? `[${c.textContent}]` : c.querySelector(".name").textContent)), undefined, { timeout: 500 }).catch(() => null);
  const tomorrowWords = await page.evaluate(() => {
    const d = new Date();
    d.setDate(d.getDate() + 1);
    return `${d.toLocaleString("en-US", { month: "long" })} ${d.getDate()}, ${d.getFullYear()}`;
  });
  await page.locator(".comment-card").first().click();
  const replyBox = page.locator(".comment-reply-composer textarea").first();
  await replyBox.click();
  from = answered.length;
  await page.keyboard.type("Ask @");
  const boxOpened = await until(async () => ((await boxRows()) ?? []).includes("Today"), 15_000);
  const boxOffered = (await boxRows()) ?? [];
  await page.keyboard.type("tom");
  const boxTomorrow = await until(async () => JSON.stringify(await boxRows()) === JSON.stringify(["[Date]", "Tomorrow"]), 15_000);
  await page.keyboard.press("Enter");
  const boxSays = await replyBox.inputValue();
  await page.keyboard.type("please.");
  await page.keyboard.press("Enter");
  const replySaved = await until(() => saves(from).some((a) => a.parts.includes("meta")), 15_000);
  const replied = await storedAt("Comments.meta.jsonl");
  say(
    "an @ in a comment's box offers a date and the people here, as the note's does, and a date picked there is saved as words",
    boxOpened &&
      boxOffered[0] === "[Date]" &&
      boxOffered.includes("[People]") &&
      boxTomorrow &&
      boxSays === `Ask ${tomorrowWords} ` &&
      replySaved &&
      replied.text.includes(`Ask ${tomorrowWords} please.`),
    `offered ${JSON.stringify(boxOffered)}; the box “${boxSays}”; ${replySaved ? "saved" : "not saved"}`,
  );

  // And a document: the reply links it as a note would, its record goes in
  // the sidecar beside the reply, and the link opens the document.
  await replyBox.click();
  from = answered.length;
  await page.keyboard.type("See @hom");
  const boxHome = await until(async () => JSON.stringify(await boxRows()) === JSON.stringify(["[Documents]", "Home"]), 15_000);
  await page.keyboard.press("Enter");
  const linkSays = await replyBox.inputValue();
  await page.keyboard.type("first.");
  await page.keyboard.press("Enter");
  const linkSaved = await until(() => saves(from).some((a) => a.parts.includes("meta")), 15_000);
  const linked = await storedAt("Comments.meta.jsonl");
  const home = await storedAt("Home.md");
  const linkRecords = linked.text.split("\n").filter((l) => l.includes('"t":"link"')).map((l) => JSON.parse(l));
  const shownLink = page.locator(".comment-entry-body a.comment-link").last();
  const linkShown = await shownLink.innerText({ timeout: 5_000 }).catch(() => "");
  await shownLink.click();
  const linkOpened = await editorHas("Welcome. Read the plan");
  say(
    "a document picked in a comment's box is a link in the reply: saved as the words a note links with, its record beside it, and a click opens it",
    boxHome &&
      linkSays === "See [Home](Home.md) " &&
      linkSaved &&
      linked.text.includes("See [Home](Home.md) first.") &&
      JSON.stringify(linkRecords) === JSON.stringify([{ t: "link", id: "Home.md", file: home.fid }]) &&
      linkShown === "Home" &&
      linkOpened,
    `the box “${linkSays}”; records ${JSON.stringify(linkRecords)}; shown “${linkShown}”; ${linkOpened ? "opened" : "not opened"}`,
  );
  // The note is saved again with its own text changed: the record a comment
  // alone uses stays in the sidecar.
  await row("Comments.md").click();
  await page.getByText("Say it plainer.").first().waitFor({ timeout: 30_000 });
  from = answered.length;
  await page.locator(".ProseMirror p").last().click();
  await page.keyboard.press("End");
  await page.keyboard.type(" Once more.");
  const again = await until(() => saves(from)[0], 15_000);
  const linkKept = await storedAt("Comments.meta.jsonl");
  await page.locator(".comment-card").first().click();
  const stillShown = await page.locator(".comment-entry-body a.comment-link").last().innerText({ timeout: 5_000 }).catch(() => "");
  say(
    "and the record stays through a save of the note's own text, and a reopening shows the link",
    !!again && linkKept.text.includes(`{"t":"link","id":"Home.md","file":"${home.fid}"}`) && stillShown === "Home",
    `${again ? again.parts.join(" + ") : "not saved"}; ${linkKept.text.includes('"t":"link"') ? "kept" : "no record"}; shown “${stillShown}”`,
  );

  /* 7b — bold and italic after a comment are saved as the note has them:
     the parser reads a copy with each comment's words shielded, and longer,
     but the places it gives are the note's own (src/criticMark.ts) */
  stage = "bold and italic after a comment";
  const TOUR = `${DIR}/Tour.md`;
  const starred = ["**42%** finish onboarding today", "__60%__ is the _target_"];
  await put(TOUR, {
    md: {
      text:
        `# Tour\n\nKeep {==the tour short==}{>>#tour1<<} for everyone.\n\n- ${starred[0]}\n- ${starred[1]}\n\n` +
        "A closing paragraph, long enough that a place moved by the comment's length lands inside it.\n",
      ifRev: null,
    },
    meta: {
      text: '{"doklin":"meta","v":1}\n{"t":"mthread","id":"tour1","comments":[{"author":"Ada","at":1757000000000,"body":"Under a minute, and say why the tour matters to someone new."}]}\n',
      ifRev: null,
    },
  });
  await row(TOUR).click({ timeout: 30_000 });
  await editorHas("finish onboarding today");
  await page.locator(".ProseMirror li", { hasText: "finish onboarding" }).click();
  await page.keyboard.press("End");
  await page.keyboard.type(" Done.");
  const toured = await until(async () => {
    const stored = await storedAt(TOUR);
    return stored?.text.includes("Done.") ? stored : null;
  }, 15_000);
  say(
    "bold and italic after a comment are saved as the note has them",
    toured && starred.every((part) => toured.text.includes(part)) && toured.text.includes("{==the tour short==}{>>#tour1<<}"),
    toured?.text ?? "not saved",
  );

  /* 8 — leaving with unsaved text */
  stage = "leaving with unsaved text";
  await row(DRAFT).click();
  await editorHas("Third paragraph, theirs.");
  let asked = null;
  page.on("dialog", (d) => {
    asked = d.type();
    void d.accept();
  });
  await typeAfter("Third paragraph, theirs.", " Typed, then gone.");
  await page.goto(`${OTHER}/`).catch(() => {});
  const sentGoing = await until(async () => (await storedAt(DRAFT)).text.includes("Typed, then gone."), 8000);
  say("a tab left with text that is not saved yet asks first", asked === "beforeunload", asked ?? "no question");
  say("and what was typed is sent as the page goes", sentGoing);

  /* 9 — what could not be sent */
  stage = "what could not be sent";
  await page.goto(`${ORIGIN}/app`);
  await editorHas("Typed, then gone.");
  page.removeAllListeners("dialog");
  await context.setOffline(true);
  await typeAfter("First paragraph.", " Typed with no network.");
  const draftKept = await until(() => page.evaluate(() => Object.keys(localStorage).some((k) => k.startsWith("doklin:web:draft:"))), 5000);
  await page.close();
  await context.setOffline(false);
  const beforeReopen = await storedAt(DRAFT);
  page = await context.newPage();
  watch(page);
  await page.goto(`${ORIGIN}/app`);
  const shownAgain = await editorHas("Typed with no network.");
  const sentLater = await until(async () => (await storedAt(DRAFT)).text.includes("Typed with no network."), 20_000);
  say("text that could not be sent before the tab closed is kept in the browser", draftKept && !beforeReopen.text.includes("Typed with no network."));
  say("the next time the workspace is opened there it is on the page, and sent", shownAgain && sentLater);
  const cleared = await until(() => page.evaluate(() => !Object.keys(localStorage).some((k) => k.startsWith("doklin:web:draft:"))), 10_000);
  say("and is kept no longer once it is saved", cleared);

  /* 10 — the domain is updated while the page is open */
  stage = "the domain is updated while the page is open";
  const release = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8")).version;
  const named = [...new Set(answered.filter((a) => a.client !== undefined).map((a) => a.client))];
  say("every request the page makes says which release it is", named.length === 1 && named[0] === `web/${release}`, named.join(", "));
  staleAs = "web/0.0.1";
  from = answered.length;
  let leaveAsked = null;
  page.on("dialog", (d) => {
    leaveAsked = d.type();
    void d.accept();
  });
  const updatedCover = page.locator('[data-testid="web-updated"]');
  await typeAfter("First paragraph.", " Typed as the domain was updated.");
  const covered = await updatedCover.waitFor({ timeout: 40_000 }).then(() => true, () => false);
  const coverSays = covered ? (await updatedCover.innerText()).replace(/\s+/g, " ").trim() : "";
  say(
    "a worker of another release refuses the page, which is covered with one button: Reload",
    covered &&
      answered.slice(from).some((a) => a.status === 410) &&
      coverSays.includes(`Doklin on localhost:${PORT} was updated while this page was open. Reload it to keep going: what you typed is kept.`) &&
      (await updatedCover.getByRole("button").count()) === 1 &&
      (await page.locator("#root").evaluate((r) => r.inert === true)),
    coverSays,
  );
  // The app's shortcuts listen on the window, after the page's own guard.
  await page.evaluate(() => {
    window.__heard = 0;
    addEventListener("keydown", () => (window.__heard += 1), true);
  });
  await page.keyboard.press("Meta+n");
  await page.keyboard.press("Control+n");
  say("a shortcut under it reaches nothing of the app's", (await page.evaluate(() => window.__heard)) === 0);
  const keptForReload = await until(() => page.evaluate(() => Object.keys(localStorage).some((k) => k.startsWith("doklin:web:draft:"))), 5000);
  staleAs = null;
  const loaded = page.waitForEvent("load", { timeout: 30_000 });
  await updatedCover.getByRole("button", { name: "Reload" }).click();
  await loaded;
  const backAfterReload = await editorHas("Typed as the domain was updated.");
  const sentAfterReload = await until(async () => (await storedAt(DRAFT)).text.includes("Typed as the domain was updated."), 20_000);
  say(
    "Reload asks nothing, and the page it brings has what was typed, and sends it",
    keptForReload && leaveAsked === null && backAfterReload && sentAfterReload && (await updatedCover.count()) === 0,
    `${leaveAsked ? `asked: ${leaveAsked}` : "nothing asked"}, ${backAfterReload ? "on the page" : "not on the page"}, ${sentAfterReload ? "sent" : "not sent"}`,
  );
  page.removeAllListeners("dialog");

  /* 11 — two tabs ask as one */
  stage = "two tabs ask as one";
  const beside = await context.newPage();
  watch(beside);
  await beside.goto(`${ORIGIN}/app`);
  await row("Home.md", beside).waitFor({ timeout: 60_000 });
  for (const tab of [page, beside]) if ((await row(DRAFT, tab).count()) === 0) await row(DIR, tab).click();
  await sleep(3000);
  from = answered.length;
  const news = `${DIR}/Seen by both.md`;
  await put(news, { md: { text: "# Seen by both\n", ifRev: null } });
  await sleep(50_000);
  const asks = polls(from).length;
  say("two tabs of one browser ask the worker as one would", asks >= 2 && asks <= 4, `${asks} poll(s) in 50 s`);
  say("and both are told what the one that asks was told", (await row(news).count()) === 1 && (await row(news, beside).count()) === 1);
  await beside.close();

  say("the page's policy refused nothing, and the page threw nothing", trouble.length === 0, trouble.slice(0, 3).join(" | "));
  await other.close();
  await browser.close();
}

/* ---------- The rest of what a browser does: search, links, pages, the way out ---------- */

async function driveRest(name) {
  const say = (what, ok, detail) => step(`${name}, the rest: ${what}`, Boolean(ok), detail);
  const browser = await ENGINES[name].launch();
  const context = await browser.newContext({ ignoreHTTPSErrors: true, viewport: { width: 1280, height: 800 } });
  // A keyboard with no ⌘, and what the page copies kept where the drive can
  // read it: a browser hands its clipboard to no script that did not ask.
  await context.addInitScript(() => {
    Object.defineProperty(navigator, "platform", { get: () => "Win32" });
    if (!navigator.clipboard) return;
    navigator.clipboard.write = async (items) => {
      for (const item of items) window.__copied = await (await item.getType("text/plain")).text();
    };
    navigator.clipboard.writeText = async (text) => {
      window.__copied = text;
    };
  });
  const page = await context.newPage();
  const trouble = [];
  let stage = "starting";
  page.on("console", (m) => {
    if (process.env.DEBUG_DRIVE) console.log(`  [${stage}] console.${m.type()}: ${m.text().slice(0, 200)}`);
    if (/Content Security Policy|Content-Security-Policy|Refused to/i.test(m.text())) trouble.push(`${stage}: ${m.text().slice(0, 200)}`);
  });
  page.on("pageerror", (e) => trouble.push(`${stage}: ${String(e).slice(0, 200)}`));
  if (process.env.DEBUG_DRIVE) {
    page.on("response", (r) => r.status() >= 400 && console.log(`  [${stage}] ${r.status()} ${r.request().method()} ${r.url()}`));
  }

  // A folder of this engine's own: the engines share one worker.
  const DIR = `Rest in ${name}`;
  const ALPHA = `${DIR}/Alpha.md`;
  const BETA = `${DIR}/Beta.md`;
  const LINKS = `${DIR}/Links.md`;
  const WORD = `zebra${name}`;
  const other = await elsewhere(browser);
  const put = (path, text) =>
    other.ask(`/api/web/doc?path=${encodeURIComponent(path)}`, { method: "PUT", body: JSON.stringify({ md: { text, ifRev: null } }) });
  await put(ALPHA, `# Alpha\n\nThe quick ${WORD} jumps.\n`);
  await put(BETA, "# Beta\n\nNothing to find here.\n");
  const meta = await (await owner("/api/meta")).json();
  const alpha = await storedAt(ALPHA);
  const linkTo = (fid) => `https://doklin.cc/open#d=${encodeURIComponent(new URL(ORIGIN).host)}&w=${meta.workspace.id}&f=${fid}`;
  await put(LINKS, `# Links\n\n[to alpha](${linkTo(alpha.fid)})\n\n[to nothing](${linkTo("f-0000000000000000")})\n`);

  const row = (path) => page.locator(`[data-tree-path="${LIBRARY}/${path}"]`);
  const editorHas = (text, ms = 30_000) =>
    page.waitForFunction((t) => (document.querySelector(".ProseMirror")?.innerText ?? "").includes(t), text, { timeout: ms }).then(() => true, () => false);
  const menu = () => page.locator(".sidebar-menu-item");
  const pick = async (path, label) => {
    await row(path).click({ button: "right" });
    await menu().filter({ hasText: new RegExp(`^${label}$`) }).click();
  };
  const labels = async (path) => {
    await row(path).click({ button: "right" });
    const all = await menu().allInnerTexts();
    await page.keyboard.press("Escape");
    return all.map((l) => l.trim());
  };
  const toast = (text, ms = 15_000) =>
    page.locator(".toast-text", { hasText: text }).first().waitFor({ timeout: ms }).then(() => true, () => false);
  const copied = () => page.evaluate(() => window.__copied ?? null);
  const publicPage = (path) => fetch(`http://localhost:${WORKER_PORT}${path}`, { redirect: "manual" });
  const asked = (from, method, start) => answered.slice(from).filter((a) => a.method === method && a.path.startsWith(start));

  await page.goto(`${ORIGIN}/app`);
  await page.locator('[data-testid="web-invite"]').fill(`doklin-invite ${ORIGIN} ${await deviceCode()}`);
  await page.click('[data-testid="web-sign-in"]');
  await row("Home.md").waitFor({ timeout: 60_000 });
  const mine = await page.evaluate(() => localStorage.getItem("doklin:web:device"));

  /* 1 — nothing on screen is the Mac's */
  stage = "nothing on screen is the Mac's";
  await page.locator(".scratch-empty").waitFor();
  say("the empty screen offers no way to join a workspace: this one is the only one here", (await page.locator('[data-testid="join-workspace"]').count()) === 0);
  const lead = await page.locator(".title-lead").first().evaluate((el) => parseFloat(getComputedStyle(el).paddingLeft));
  say("the title row leaves no room for a window's buttons", lead < 30, `${lead}px`);
  const hint = await page.locator(".sidebar-search kbd").innerText();
  say("a shortcut is written for the keyboard in front of it", hint === "Ctrl+Shift+F", hint);
  await row(DIR).click();
  const offered = await labels(ALPHA);
  say(
    "the tree offers nothing a browser cannot do",
    offered.includes("Copy link") && offered.includes("Delete") && offered.includes("Version history…") && !offered.some((l) => /Finder|Restrict|Share with|Recently deleted/i.test(l)),
    offered.join(" · "),
  );
  await page.locator(".settings-fab").click();
  const gear = (await page.locator(".settings-popover").innerText()).replace(/\s+/g, " ");
  await page.keyboard.press("Escape");
  say("the settings menu names no Mac and no key a Windows keyboard has not got", /Cloud…/.test(gear) && !/\bMac\b|⌘|⌥|⇧/.test(gear), gear);
  await page.locator(".sidebar-header-button").first().click();
  const workspaceMenu = (await page.locator('[data-testid^="sidebar-menu-"]').evaluateAll((els) => els.map((el) => el.dataset.testid))).join(" ");
  await page.keyboard.press("Escape");
  say(
    "the workspace's menu has people, devices and agents in it, and no joining",
    ["cloud", "people", "devices", "agents"].every((item) => workspaceMenu.includes(`sidebar-menu-${item}`)) && !/join/.test(workspaceMenu),
    workspaceMenu,
  );

  /* 2 — search */
  stage = "search";
  let from = answered.length;
  await page.locator(".sidebar-search").click();
  await page.locator(".ws-search-input").fill(WORD);
  const hit = page.locator(".ws-result-row", { hasText: WORD }).first();
  const found = await hit.waitFor({ timeout: 30_000 }).then(() => true, () => false);
  const searches = asked(from, "GET", "/api/web/search");
  say(
    "a word is found in the document that holds it, by the worker",
    found && searches.some((a) => a.status === 200) && (await page.locator(".ws-result-file-name").first().innerText()) === "Alpha",
    `${searches.map((a) => a.status).join(", ")}`,
  );
  say("matching case is not offered where the search cannot do it", (await page.locator(".ws-search-case").count()) === 0);
  if (found) await hit.click();
  say("a result opens its document", await editorHas(`The quick ${WORD} jumps.`));
  await page.locator(".ws-search-input").fill("Beta");
  const named = await page.locator(".ws-result-file-name mark", { hasText: "Beta" }).first().waitFor({ timeout: 20_000 }).then(() => true, () => false);
  say("and a document is found by its name", named);
  await page.locator('button[title="Back to files"]').click();

  /* 3 — a page's link */
  stage = "a page's link";
  await pick(ALPHA, "Copy link");
  const said = await toast("Link copied. Everyone in Notes can open it.");
  say("Copy link copies the link that opens the page anywhere, and says who can open it", said && (await copied()) === linkTo(alpha.fid), String(await copied()));
  await row(LINKS).click();
  await editorHas("to alpha");
  const pagesBefore = context.pages().length;
  const tabs = () => page.locator(".tab .tab-label").allTextContents();
  // Alpha in a tab of its own (the search opened it) would come forward
  // instead: one tab per file.
  const alphaTab = page.locator(".tab", { has: page.locator(".tab-label", { hasText: /^Alpha$/ }) });
  if (await alphaTab.count()) await alphaTab.locator(".tab-close").click();
  await page.waitForFunction(() => ![...document.querySelectorAll(".tab .tab-label")].some((l) => l.textContent === "Alpha"));
  const tabsBefore = (await tabs()).length;
  await page.locator(".ProseMirror a", { hasText: "to alpha" }).click();
  say(
    "a link to a page of this workspace, clicked in a note, opens that page here",
    (await editorHas(`The quick ${WORD} jumps.`, 15_000)) && context.pages().length === pagesBefore && !new URL(page.url()).hash,
    `${context.pages().length} page(s), at ${page.url()}`,
  );
  say(
    "in the note's own tab",
    (await tabs()).length === tabsBefore && !(await tabs()).includes("Links"),
    (await tabs()).join(", "),
  );
  await page.evaluate(() => history.back());
  say("the browser's Back takes the tab back to the note the link was in", await editorHas("to alpha", 10_000), page.url());
  await page.evaluate(() => history.forward());
  say(
    "and its Forward to the page again, at the app's own address",
    (await editorHas(`The quick ${WORD} jumps.`, 10_000)) && page.url() === `${ORIGIN}/app`,
    page.url(),
  );
  await row(LINKS).click();
  await editorHas("to nothing");
  await page.locator(".ProseMirror a", { hasText: "to nothing" }).click();
  say("and one to a page that is not there says so", await toast("That page isn't one you can open in Notes"));

  /* 4 — publishing */
  stage = "publishing";
  const SLUG = `alpha-${name}`;
  await row(ALPHA).click();
  await editorHas(`The quick ${WORD} jumps.`);
  await page.locator('[data-testid="live-chip"]').click();
  await page.locator('[data-testid="publish-slug"]').fill(SLUG);
  from = answered.length;
  await page.locator('[data-testid="publish-go"]').click();
  const live = await until(async () => (await publicPage(`/${SLUG}`)).status === 200, 15_000);
  const shown = live ? await (await publicPage(`/${SLUG}`)).text() : "";
  say("a note is published at the address asked for, and the page answers at once", live && shown.includes(WORD), `${asked(from, "PUT", "/api/web/pages").map((a) => a.status).join(", ")}`);
  await page.locator('[data-testid="publish-url"]').waitFor({ timeout: 15_000 }).catch(() => {});
  say(
    "the app shows it as live, in the note and in the tree",
    (await page.locator('[data-testid="publish-url"]').innerText().catch(() => "")).includes(SLUG) &&
      (await row(ALPHA).locator('[data-testid="tree-published"]').count()) === 1,
  );
  await page.keyboard.press("Escape");
  await row(BETA).click();
  await editorHas("Nothing to find here.");
  await page.locator('[data-testid="live-chip"]').click();
  // The form starts over for this note a moment after it opens: typed into
  // before that, an address is the last note's and is taken for no change.
  await page.waitForFunction(() => document.querySelector('[data-testid="publish-slug"]')?.value === "");
  await page.locator('[data-testid="publish-slug"]').fill(SLUG);
  from = answered.length;
  await page.locator('[data-testid="publish-go"]').click();
  const taken = await page.locator('[data-testid="publish-pop"] .modal-error', { hasText: "is already the address of" }).waitFor({ timeout: 10_000 }).then(() => true, () => false);
  say(
    "an address another page has is refused in the worker's own words",
    taken && (await storedAt(BETA)) !== null && !Object.values((await ownerList()).public).some((e) => e.path === BETA),
    `${asked(from, "PUT", "/api/web/pages").map((a) => `${a.status} ${a.slug}`).join(", ")} — ${(await page.locator('[data-testid="publish-pop"]').innerText().catch(() => "")).replace(/\s+/g, " ")}`,
  );
  const BETA_SLUG = `beta-${name}`;
  await page.locator('[data-testid="publish-slug"]').fill(BETA_SLUG);
  await page.locator('[data-testid="publish-go"]').click();
  say("…and one that is free is taken", await until(async () => (await publicPage(`/${BETA_SLUG}`)).status === 200, 15_000));
  await page.keyboard.press("Escape");

  // A folder has no page: its menu offers none.
  await row(DIR).click({ button: "right" });
  await page.locator(".sidebar-menu-item").first().waitFor({ timeout: 10_000 }).catch(() => {});
  const folderMenu = await page.locator(".sidebar-menu-item").allTextContents();
  await page.keyboard.press("Escape");
  say("a folder has no page to publish", folderMenu.length > 0 && !folderMenu.some((t) => /publish/i.test(t)), folderMenu.join(" · "));

  await page.locator(".settings-fab").click();
  await page.locator('[data-testid="settings-cloud"]').click();
  const listed = answered.length;
  await page.locator('[data-testid="cloud-page-pages"]').click();
  const pageRow = (slug) => page.locator(`[data-testid="published-row"][data-slug="${slug}"]`);
  await pageRow(SLUG).waitFor({ timeout: 10_000 });
  say("the list of pages has both", (await pageRow(BETA_SLUG).count()) === 1);
  await pageRow(SLUG).locator('[data-testid="published-home"]').click();
  const home = await until(async () => (await (await publicPage("/")).text()).includes(WORD), 15_000);
  say("a page is made the domain's home page", home);
  await pageRow(SLUG).locator('[data-testid="published-home"]').click();
  say("and unmade", await until(async () => !(await (await publicPage("/")).text()).includes(WORD), 15_000));
  from = answered.length;
  await pageRow(SLUG).locator('[data-testid="published-stop"]').click();
  await page.locator('[data-testid="published-stop-yes"]').click();
  const stopped = await until(async () => (await publicPage(`/${SLUG}`)).status === 404, 15_000);
  const gone = await until(async () => (await pageRow(SLUG).count()) === 0, 10_000);
  say(
    "a page is stopped, and its address stops answering",
    stopped && gone,
    `${asked(from, "DELETE", "/api/web/pages").map((a) => a.status).join(", ")}; the address answers ${(await publicPage(`/${SLUG}`)).status}; ${await pageRow(SLUG).count()} row(s)`,
  );
  // The pages of sections this person is not in are listed under the rest;
  // here there are none, and what matters is that the domain was asked.
  const every = asked(listed, "GET", "/api/pages");
  say(
    "an owner's browser asks the domain for every page on it, and is answered",
    every.some((a) => a.status === 200) && (await page.locator('[data-testid="published-elsewhere-note"]').count()) === 0,
    every.map((a) => a.status).join(", "),
  );
  await page.keyboard.press("Escape");

  /* 5 — a delete is asked first, and says which page stops with it */
  stage = "a delete is asked first";
  await pick(BETA, "Delete");
  const question = page.locator('[data-testid="question-prompt"]');
  await question.waitFor({ timeout: 10_000 });
  const words = (await question.innerText()).replace(/\s+/g, " ");
  await page.locator('[data-testid="question-no"]').click();
  await sleep(500);
  say(
    "a delete that cannot be taken back is asked first, says the page that stops with it, and Cancel deletes nothing",
    /Delete “Beta”\?/.test(words) && /this browser can’t bring it back/.test(words) && new RegExp(`The public page at \\S+/${BETA_SLUG} stops working\\.`).test(words) && (await storedAt(BETA)) !== null && (await publicPage(`/${BETA_SLUG}`)).status === 200,
    words,
  );
  await pick(BETA, "Delete");
  await page.locator('[data-testid="question-yes"]').click();
  say("Delete deletes it", (await until(async () => (await storedAt(BETA)) === null, 15_000)) && (await until(async () => (await row(BETA).count()) === 0, 10_000)));
  say(
    "…and its page with it: the address answers 404, and the domain holds no page for it",
    (await until(async () => (await publicPage(`/${BETA_SLUG}`)).status === 404, 15_000)) && !(await ownerList()).public[BETA_SLUG],
  );

  /* 6 — the Cloud window, and the way out */
  stage = "the Cloud window, and the way out";
  await page.locator(".settings-fab").click();
  await page.locator('[data-testid="settings-cloud"]').click();
  const panel = page.locator('[data-testid="cloud-window"]');
  await panel.locator('[data-testid="phase-row"]').waitFor({ timeout: 10_000 });
  const syncText = (await panel.locator('.cloud-page-body[data-page="sync"]').innerText()).replace(/\s+/g, " ");
  // A browser keeps no copy and no versions of its own, and leaves the
  // domain's plan and its deletion to the Mac.
  const absent = ["sync-now", "pause-toggle", "disconnect", "cloud-page-history", "cloud-page-delete"];
  const drawn = [];
  for (const id of absent) if ((await panel.locator(`[data-testid="${id}"]`).count()) > 0) drawn.push(id);
  // The superadmin updates the worker from here too (worker.ts), and adds a device.
  const rail = ["cloud-page-devices", "cloud-page-worker", "cloud-page-usage"];
  const missing = [];
  for (const id of rail) if ((await panel.locator(`[data-testid="${id}"]`).count()) === 0) missing.push(id);
  await panel.locator('[data-testid="cloud-page-usage"]').click();
  await panel.locator('[data-testid="usage-line"]').waitFor({ timeout: 10_000 });
  const usageText = (await panel.locator('[data-testid="usage-line"]').innerText()).replace(/\s+/g, " ");
  const planSwitch = await panel.locator('[data-testid="plan-free"]').count();
  say(
    "the Cloud window speaks of this browser, offers nothing a browser has not got, and offers the superadmin the worker's update",
    // Whoever else is here is named as their device names itself, a Mac among them.
    drawn.length === 0 &&
      missing.length === 0 &&
      planSwitch === 0 &&
      /This browser today: /.test(usageText) &&
      !/this Mac|other Macs/i.test(syncText) &&
      (await panel.locator('[data-testid="sign-out"]').count()) === 1,
    drawn.length > 0 ? `drawn: ${drawn.join(", ")}` : missing.length > 0 ? `missing: ${missing.join(", ")}` : `${syncText.slice(0, 200)} | ${usageText}`,
  );
  await panel.locator('[data-testid="cloud-page-sync"]').click();
  await page.keyboard.press("Escape");

  // Typed, and signed out before its turn to be sent comes.
  await row(ALPHA).click();
  await editorHas(`The quick ${WORD} jumps.`);
  await page.locator(".ProseMirror p", { hasText: WORD }).first().click();
  await page.keyboard.press("End");
  await page.keyboard.type(" Written just before leaving.");
  await page.locator(".settings-fab").click();
  await page.locator('[data-testid="settings-cloud"]').click();
  await page.locator('[data-testid="sign-out"]').click();
  const sure = (await page.locator('[data-testid="sign-out-confirm"]').innerText()).replace(/\s+/g, " ");
  from = answered.length;
  await page.locator('[data-testid="sign-out-yes"]').click();
  const out = await page.locator('[data-testid="web-invite"]').waitFor({ timeout: 30_000 }).then(() => true, () => false);
  const cookies = await context.cookies(ORIGIN);
  say("signing out asks first, and ends at the sign-in screen with the cookie gone", /Sign out of Notes in this browser\?/.test(sure) && out && !cookies.some((c) => c.name === "__Host-doklin"), sure);
  say("what was typed was sent before the sign-in ended", (await storedAt(ALPHA)).text.includes("Written just before leaving."));
  const devices = await (await owner("/api/auth/devices")).json().catch(() => null);
  const still = JSON.stringify(devices ?? {}).includes(mine);
  say("the browser is no longer one of the person's devices", devices !== null && !still, devices === null ? "no list of devices" : "");
  say("nothing was refused by the page's policy, and nothing threw", trouble.length === 0, trouble.join(" | "));

  await other.close();
  await browser.close();
}

/* ---------- People, devices and agents ---------- */

/** Browsers of people's, for a part of the drive: each `open(who)` is one
 *  with its own cookies, whose page copies are kept where the drive can read
 *  them. What a page's policy refused, and what a page threw, go to `trouble`. */
function signedIn(browser, trouble) {
  return async (who) => {
    const context = await browser.newContext({ ignoreHTTPSErrors: true, viewport: { width: 1280, height: 900 } });
    await context.addInitScript(() => {
      if (!navigator.clipboard) Object.defineProperty(navigator, "clipboard", { value: {}, configurable: true });
      navigator.clipboard.write = async (items) => {
        for (const item of items) window.__copied = await (await item.getType("text/plain")).text();
      };
      navigator.clipboard.writeText = async (text) => {
        window.__copied = text;
      };
    });
    const page = await context.newPage();
    page.on("console", (m) => {
      if (process.env.DEBUG_DRIVE) console.log(`  [${who}] console.${m.type()}: ${m.text().slice(0, 200)}`);
      if (/Content Security Policy|Content-Security-Policy|Refused to/i.test(m.text())) trouble.push(`${who}: ${m.text().slice(0, 200)}`);
    });
    page.on("pageerror", (e) => trouble.push(`${who}: ${String(e).slice(0, 200)}`));
    if (process.env.DEBUG_DRIVE) {
      page.on("response", (r) => r.status() >= 400 && console.log(`  [${who}] ${r.status()} ${r.request().method()} ${r.url()}`));
    }
    const at = (id) => page.locator(`[data-testid="${id}"]`);
    const text = async (id) => (await at(id).innerText({ timeout: 15_000 })).replace(/\s+/g, " ").trim();
    return {
      context,
      page,
      at,
      text,
      copied: () => page.evaluate(() => window.__copied ?? null),
      device: () => page.evaluate(() => localStorage.getItem("doklin:web:device")),
      /** Paste a line at the sign-in screen; true once the workspace is up. */
      async signIn(line) {
        await page.goto(`${ORIGIN}/app`);
        await at("web-invite").fill(line);
        await at("web-sign-in").click();
        return page.locator(`[data-tree-path="${LIBRARY}/Home.md"]`).waitFor({ timeout: 60_000 }).then(() => true, () => false);
      },
      /** The workspace menu's People…, Devices… or Agents…, opened afresh:
       *  the view reads its lists when it opens. */
      async show(tab) {
        if ((await page.locator(".cloud-modal").count()) > 0) await page.locator(".cloud-modal .modal-close").click();
        await page.locator(".sidebar-header-button").first().click();
        await at(`sidebar-menu-${tab}`).click();
        await page.locator(`[data-page="${tab}"]`).waitFor({ timeout: 15_000 });
      },
      /** Back at the sign-in screen once the page is loaded again. */
      async signedOut() {
        await page.reload();
        return at("web-invite").waitFor({ timeout: 30_000 }).then(() => true, () => false);
      },
    };
  };
}

async function driveAccess(name) {
  const say = (what, ok, detail) => step(`${name}, access: ${what}`, Boolean(ok), detail);
  const browser = await ENGINES[name].launch();
  const trouble = [];
  const open = signedIn(browser, trouble);
  const sha = (text) => createHash("sha256").update(text).digest("hex");
  /** A code as it is hashed: the twenty characters. */
  const canonical = (code) => code.replace(/^dkl[na]-/, "").replaceAll("-", "");
  const lastTo = (path) => answered.findLast((a) => a.method === "POST" && a.path === path);
  const worker = (path, { token, json, method = json === undefined ? "GET" : "POST" } = {}) =>
    fetch(`http://localhost:${WORKER_PORT}${path}`, {
      method,
      ...(json === undefined ? {} : { body: JSON.stringify(json) }),
      headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...(json === undefined ? {} : { "content-type": "application/json" }) },
    });
  const devicesOf = async (member) => (await (await owner("/api/auth/devices")).json()).devices.filter((d) => d.memberId === member);

  /* 1 — an owner invites somebody, from a browser */
  const boss = await open("the owner");
  await boss.signIn(`doklin-invite ${ORIGIN} ${await deviceCode()}`);
  const EMAIL = `bo-${name}@example.com`;
  await boss.show("people");
  await boss.at("invite-open").click();
  await boss.at("invite-email").fill(EMAIL);
  await boss.at("invite-name").fill(`Bo ${name}`);
  await boss.at("invite-send").click();
  await boss.at("minted-invite").waitFor({ timeout: 15_000 });
  const inviteCode = (await boss.text("invite-line")).split(" ").at(-1);
  await boss.at("copy-invite-line").click();
  const toSend = await boss.copied();
  const inviteCall = lastTo("/api/auth/invites");
  const sentInvite = JSON.parse(inviteCall?.body ?? "{}");
  say(
    "an owner's browser makes an invite: a code of the Mac's shape, and the line to send with where the workspace opens in a browser",
    /^dkln(-[0-9A-HJKMNP-TV-Z]{5}){4}$/.test(inviteCode) &&
      toSend === `doklin-invite ${ORIGIN} ${inviteCode}\nNo Doklin app? Open ${ORIGIN}/app and paste the line above.`,
    toSend,
  );
  say(
    "only the code's sha256 went to the worker, never the code",
    inviteCall?.status === 201 &&
      sentInvite.codeHash === sha(canonical(inviteCode)) &&
      sentInvite.email === EMAIL &&
      !inviteCall.body.includes(canonical(inviteCode)) &&
      !inviteCall.body.includes(inviteCode) &&
      Math.abs(sentInvite.expiresAt - (inviteCall.at + 7 * 86_400_000)) < 60_000,
    inviteCall?.body,
  );
  await boss.at("minted-done").click();

  /* 2 — somebody with no Mac: the invite, pasted whole, signs their browser in */
  const bo = await open("somebody with no Mac");
  say("the whole text an owner sent, pasted at /app, signs a new person in", await bo.signIn(toSend));
  const them = (await (await owner("/api/auth/members")).json()).members.find((m) => m.email === EMAIL);
  const boDevice = await bo.device();
  await bo.show("people");
  await bo.at(`person-${them.id}`).waitFor({ timeout: 15_000 });
  const row = await bo.text(`person-${them.id}`);
  say(
    "a member sees who is here, and nothing that is an owner's to do",
    // The tag is drawn in capitals.
    /you/i.test(row) &&
      row.endsWith("Member") &&
      (await bo.page.locator('[data-testid="people-list"] > li').count()) > 1 &&
      (await bo.at("invite-open").count()) === 0 &&
      (await bo.page.locator('[data-testid^="person-more-"]').count()) === 0,
    row,
  );

  /* 3 — they add a device of their own: a second browser, then a Mac */
  await bo.show("devices");
  const own = (await devicesOf(them.id)).find((d) => d.deviceId === boDevice);
  const ownRow = await bo.text(`device-${own.id}`);
  say(
    "the Devices list marks this browser, and offers no way to sign it out from there",
    // The tag is drawn in capitals.
    /this browser/i.test(ownRow) && (await bo.at(`device-sign-out-${own.id}`).count()) === 0,
    ownRow,
  );
  await bo.at("device-add").click();
  await bo.at("minted-device").waitFor({ timeout: 15_000 });
  const deviceLine = await bo.text("device-line");
  const deviceTerms = await bo.text("device-terms");
  const deviceCall = lastTo("/api/auth/devices/code");
  const sentDevice = JSON.parse(deviceCall?.body ?? "{}");
  const deviceCodeShown = deviceLine.split(" ").at(-1);
  say(
    "Add a device makes a line in the browser, good for an hour, and says where a browser pastes it",
    new RegExp(`^doklin-invite ${ORIGIN.replaceAll(".", "\\.")} dkln(-[0-9A-HJKMNP-TV-Z]{5}){4}$`).test(deviceLine) &&
      deviceTerms.includes(`In a browser, open ${ORIGIN}/app.`) &&
      deviceTerms.includes("It works once, for 1 h, and signs that device in as you.") &&
      deviceCall?.status === 201 &&
      sentDevice.codeHash === sha(canonical(deviceCodeShown)) &&
      !deviceCall.body.includes(canonical(deviceCodeShown)) &&
      Math.abs(sentDevice.expiresAt - (deviceCall.at + 3_600_000)) < 60_000,
    `${deviceLine} | ${deviceTerms}`,
  );
  const second = await open("their second browser");
  say("a second browser signs in with that line, as the same person", await second.signIn(deviceLine));
  const secondDevice = await second.device();
  await bo.at("minted-device-done").click();
  await bo.at("device-add").click();
  await bo.at("minted-device").waitFor({ timeout: 15_000 });
  const macLine = await bo.text("device-line");
  const mac = await worker("/api/auth/join", { json: { code: macLine.split(" ").at(-1), deviceId: `d-mac-${name}`, deviceName: "A Mac of Bo's" } });
  const macToken = (await mac.json().catch(() => ({}))).token ?? "";
  say(
    "and the same kind of line joins a Mac: a sign-in that syncs",
    mac.status === 201 && /^[a-f0-9]{64}$/.test(macToken) && (await worker("/api/files?since=0", { token: macToken })).status === 200,
    String(mac.status),
  );

  /* 4 — and signs one of them out */
  await bo.show("devices");
  const theirs = await devicesOf(them.id);
  const other = theirs.find((d) => d.deviceId === secondDevice);
  say("all three are listed as theirs", theirs.length === 3 && (await bo.page.locator('[data-testid="device-list"] > li').count()) === 3, `${theirs.length} devices`);
  await bo.at(`device-sign-out-${other.id}`).click();
  const sure = await bo.text(`device-asked-${other.id}`);
  await bo.at(`device-asked-${other.id}-yes`).click();
  const rowGone = await until(async () => (await bo.at(`device-${other.id}`).count()) === 0, 15_000);
  say(
    "signing the second browser out says what it does, takes it off the list, and ends its sign-in",
    sure.includes("It is signed out, and deletes what it keeps of Notes, the next time it is used.") &&
      rowGone &&
      (await second.signedOut()) &&
      !(await second.context.cookies(ORIGIN)).some((c) => c.name === "__Host-doklin"),
    sure,
  );

  /* 5 — an agent of their own */
  await bo.show("agents");
  await bo.at("agent-open").click();
  await bo.at("agent-name").fill(`Scout ${name}`);
  await bo.at("agent-save").click();
  await bo.at("agent-login").waitFor({ timeout: 15_000 });
  const prompt = await bo.text("agent-prompt");
  const loginLine = /doklin login (\S+) (dkla(?:-[0-9A-HJKMNP-TV-Z]{5}){4})/.exec(prompt);
  const agentCall = lastTo("/api/auth/agents");
  const sentAgent = JSON.parse(agentCall?.body ?? "{}");
  say(
    "Add an agent makes its login line in the browser, and only the code's sha256 went up",
    loginLine?.[1] === ORIGIN &&
      agentCall?.status === 201 &&
      sentAgent.codeHash === sha(canonical(loginLine[2])) &&
      sentAgent.scopes?.[0] === "read" &&
      !agentCall.body.includes(canonical(loginLine[2])),
    prompt.slice(0, 200),
  );
  const login = await worker("/api/agent/login", { json: { code: loginLine?.[2], host: "a-linux-box" } });
  const agentToken = (await login.json().catch(() => ({}))).token ?? "";
  const whoami = await worker("/api/agent/me", { token: agentToken });
  const agentIs = await whoami.json().catch(() => ({}));
  say("the agent logs in with it, as an agent of that person's", login.status === 201 && whoami.status === 200 && JSON.stringify(agentIs).includes(`Scout ${name}`), JSON.stringify(agentIs).slice(0, 200));
  await bo.show("agents");
  await bo.page.locator('[data-testid="agent-list"] > li').first().click();
  const machine = bo.page.locator('[data-testid^="agent-machine-"]');
  const listedMachine = (await machine.first().innerText({ timeout: 15_000 }).catch(() => "")).replace(/\s+/g, " ");
  const machineId = (await machine.first().getAttribute("data-testid").catch(() => null))?.slice("agent-machine-".length);
  await bo.at(`agent-logout-${machineId}`).click();
  await bo.at(`agent-logout-asked-${machineId}-yes`).click();
  const loggedOut = await until(async () => (await worker("/api/agent/me", { token: agentToken })).status === 401, 15_000);
  say("its machine is listed, and logged out from the browser", listedMachine.includes("a-linux-box") && loggedOut, listedMachine);

  /* 6 — an owner changes their role and removes them, from a browser */
  await boss.show("people");
  await boss.at(`person-${them.id}`).waitFor({ timeout: 15_000 });
  const person = await boss.text(`person-${them.id}`);
  /** A line of their row's ⋯ menu. */
  const pick = async (item) => {
    await boss.at(`person-more-${them.id}`).click();
    await boss.page.locator('.tree-context-menu [role="menuitem"]', { hasText: item }).click();
  };
  await pick("See 2 devices");
  const hisDevices = (await boss.at(`devices-of-${them.id}`).waitFor({ timeout: 15_000 }).then(() => true, () => false)) && (await boss.page.locator(`[data-testid="devices-of-${them.id}"] > li`).count()) === 2;
  say("the owner's browser lists them, and their devices are a click away, under their name", person.includes(`Bo ${name}`) && person.endsWith("Member") && hisDevices, person);
  await boss.show("people");
  await boss.at(`person-${them.id}`).waitFor({ timeout: 15_000 });
  await pick("Make an owner");
  await boss.at(`set-role-${them.id}-yes`).click();
  const promoted = await until(async () => (await boss.text(`person-${them.id}`)).endsWith("Owner"), 15_000);
  await bo.show("people");
  say("made an owner, they are offered the invite door the next time they look", promoted && (await bo.at("invite-open").waitFor({ timeout: 15_000 }).then(() => true, () => false)));
  await pick("Remove from");
  const removal = await boss.text(`remove-person-${them.id}`);
  await boss.at(`remove-person-${them.id}-yes`).click();
  const personGone = await until(async () => (await boss.at(`person-${them.id}`).count()) === 0, 15_000);
  const macAfter = await worker("/api/poll", { token: macToken });
  say(
    "removed, their browser is back at the sign-in screen and the Mac their browser let in is told to delete its copy",
    removal.includes("deletes what it keeps of Notes") &&
      personGone &&
      (await bo.signedOut()) &&
      macAfter.status === 401 &&
      (await macAfter.json().catch(() => ({}))).removed === true,
    removal,
  );
  say("nothing was refused by the page's policy, and nothing threw", trouble.length === 0, trouble.join(" | "));

  await browser.close();
}

/* ---------- Sharing ---------- */

async function driveSharing(name) {
  const say = (what, ok, detail) => step(`${name}, sharing: ${what}`, Boolean(ok), detail);
  const browser = await ENGINES[name].launch();
  const trouble = [];
  const open = signedIn(browser, trouble);
  const sha = (text) => createHash("sha256").update(text).digest("hex");
  const MINE = "My files";
  const SHARED = "Shared with me";
  const row = (who, path) => who.page.locator(`[data-tree-path="${ROOT_NAME}/${path}"]`);
  const there = (who, path, ms = 30_000) => row(who, path).first().waitFor({ timeout: ms }).then(() => true, () => false);
  const gone = (who, path, ms = 30_000) => until(async () => (await row(who, path).count()) === 0, ms);
  const marked = async (who, path) => (await row(who, path).locator('[data-testid="tree-shared"]').count()) === 1;
  const pick = async (who, path, label) => {
    await row(who, path).click({ button: "right" });
    await who.page.locator(".sidebar-menu-item").filter({ hasText: new RegExp(`^${label}$`) }).click();
  };
  const labels = async (who, path) => {
    await row(who, path).click({ button: "right" });
    const all = await who.page.locator(".sidebar-menu-item").allInnerTexts();
    await who.page.keyboard.press("Escape");
    return all.map((l) => l.trim());
  };
  /** The page loaded again: what a poll would bring, without waiting for one. */
  const again = async (who) => {
    await who.page.reload();
    await row(who, "Library/Home.md").waitFor({ timeout: 60_000 });
  };
  const dialogText = async (who, id) => (await who.at(id).innerText({ timeout: 15_000 })).replace(/\s+/g, " ").trim();
  const closeDialog = (who) => who.page.locator('[data-testid="share-dialog"] .modal-close').click();
  const question = async (who) => (await who.at("question-prompt").innerText({ timeout: 15_000 })).replace(/\s+/g, " ").trim();
  const editorHas = (who, text, ms = 30_000) =>
    who.page.waitForFunction((t) => (document.querySelector(".ProseMirror")?.innerText ?? "").includes(t), text, { timeout: ms }).then(() => true, () => false);
  const moves = (from) => answered.slice(from).filter((a) => a.method === "POST" && a.path === "/api/web/move");
  const spacesNow = async () => (await (await owner("/api/spaces")).json()).spaces;
  const listOf = (space) => readList(async (path) => (await owner(path)).json(), `/api/spaces/${space}`);
  const filesOf = async (space) => Object.values((await listOf(space)).files).map((f) => f.path);
  const mountsOf = async (space) => (await listOf(space)).mounts;

  // What this engine shares is its own: the engines share one worker.
  const PLANS = `Plans ${name}`;
  const BOARD = `Board in ${name}`;
  const HALF = `Half in ${name}`;
  const NONE = `None in ${name}`;
  const SECRET = `Secret ${name}`;
  const ASK = `Ask ${name}`;
  const other = await elsewhere(browser);
  const mine = (await (await owner("/api/spaces/private", { method: "PUT" })).json()).space.id;
  const put = (path, text) =>
    other.ask(`/api/web/doc?space=${mine}&path=${encodeURIComponent(path)}`, { method: "PUT", body: JSON.stringify({ md: { text, ifRev: null } }) });
  // Twenty-one files where the worker moves sixteen a request.
  for (const dir of [BOARD, HALF]) {
    for (let i = 0; i < 20; i += 1) await put(`${dir}/n${String(i).padStart(2, "0")}.md`, `# Note ${String(i).padStart(2, "0")}\n\nIn ${dir}.\n`);
    await put(`${dir}/Sub/Deep.md`, "# Deep\n");
  }
  for (const n of ["one", "two"]) await put(`${NONE}/${n}.md`, `# ${n}\n`);
  await put(`${PLANS}/p.md`, "# P\n\nThe plan.\n");
  await put(`${SECRET}.md`, "# Secret\n\nFor two people.\n");
  await put(`${ASK}.md`, "# Ask\n\nA draft.\n");

  // A second person, with a browser of their own.
  const EMAIL = `fo-${name}@example.com`;
  const code = Array.from({ length: 20 }, () => CROCKFORD[Math.floor(Math.random() * 32)]).join("");
  const invited = await owner("/api/auth/invites", { method: "POST", json: { email: EMAIL, name: `Fo ${name}`, codeHash: sha(code), expiresAt: Date.now() + 86_400_000 } });
  if (invited.status !== 201) throw new Error(`could not invite a second person: ${invited.status}`);
  const boss = await open("the owner");
  const fo = await open("a second person");
  // The second person's browser, where being told shows. Its own banners
  // are a stand-in the drive can read and choose, which allows them once
  // asked; whether the tab is in front is the drive's to say, since each
  // engine answers that differently for a page nobody is looking at; and
  // every toast is written down as it shows, whichever poll brought it.
  await fo.context.addInitScript(() => {
    const posted = [];
    class Banner {
      static get permission() {
        return localStorage.getItem("drive:banners") ?? "default";
      }
      static async requestPermission() {
        localStorage.setItem("drive:banners", "granted");
        return "granted";
      }
      constructor(title, options) {
        Object.assign(this, { title, body: options?.body, tag: options?.tag, closed: false });
        posted.push(this);
      }
      close() {
        this.closed = true;
      }
    }
    window.Notification = Banner;
    window.__posted = posted;
    document.hasFocus = () => localStorage.getItem("drive:behind") === null;
    new MutationObserver(() => {
      const seen = JSON.parse(localStorage.getItem("drive:toasts") ?? "[]");
      for (const el of document.querySelectorAll(".toast-text")) if (!seen.includes(el.textContent)) seen.push(el.textContent);
      localStorage.setItem("drive:toasts", JSON.stringify(seen));
    }).observe(document, { childList: true, subtree: true });
  });
  const toastsOf = (who) => who.page.evaluate(() => JSON.parse(localStorage.getItem("drive:toasts") ?? "[]"));
  const postedTo = (who) => who.page.evaluate(() => window.__posted.map((b) => ({ title: b.title, body: b.body, tag: b.tag })));
  /** The bell's count, "" for none — null while the bell is not on screen (the list is in its place). */
  const bellOf = (who) =>
    who.page.evaluate(() =>
      document.querySelector('[data-testid="bell"]') ? (document.querySelector('[data-testid="bell-count"]')?.textContent ?? "").trim() : null,
    );
  const selected = async (who, path) => /\bis-selected\b/.test((await row(who, path).first().getAttribute("class")) ?? "");
  await boss.signIn(`doklin-invite ${ORIGIN} ${await deviceCode()}`);
  await fo.signIn(`doklin-invite ${ORIGIN} dkln-${code.slice(0, 5)}-${code.slice(5, 10)}-${code.slice(10, 15)}-${code.slice(15)}`);
  const them = (await (await owner("/api/auth/members")).json()).members.find((m) => m.email === EMAIL);

  /* 0 — the lists, and nothing of the old ones: Library and My files, and
         no Shared with me while nobody has shared anything with them */
  const lists = async (who) => (await who.page.locator(".sidebar-body > .tree-section .sidebar-section-label").allInnerTexts()).map((h) => h.trim());
  const headings = await lists(boss);
  say(
    "the tree is Library and My files, and Shared with me is not listed while it holds nothing",
    headings.join("|") === "Library|My files" && (await there(boss, `${MINE}/${PLANS}`)),
    headings.join(" | "),
  );

  /* 1 — Share… on a folder in My files: it stays where it is */
  let from = answered.length;
  const offered = await labels(boss, `${MINE}/${PLANS}`);
  await pick(boss, `${MINE}/${PLANS}`, "Share…");
  await boss.at("share-people").waitFor({ timeout: 15_000 });
  const shareHint = await dialogText(boss, "share-hint");
  const nobodyPicked = await boss.at("share-submit").isDisabled();
  await boss.at(`share-pick-${them.id}`).check();
  await boss.at("share-submit").click();
  await boss.at("share-members").waitFor({ timeout: 60_000 });
  const makeCall = answered.slice(from).find((a) => a.method === "POST" && a.path === "/api/spaces");
  const made = makeCall ? JSON.parse(makeCall.body) : {};
  const plans = (await spacesNow()).find((s) => s.name === PLANS);
  say(
    "a browser shares a folder where it is: the share is made with the people picked, the section it sits in says where, and its files are the share's own",
    offered.includes("Share…") &&
      shareHint.includes("It stays where it is.") &&
      nobodyPicked &&
      makeCall?.status === 201 &&
      /^s-[0-9a-f]{8}$/.test(made.id) &&
      made.kind === "folder" &&
      made.parent === mine &&
      made.dir === "" &&
      made.was === PLANS &&
      JSON.stringify(made.members) === JSON.stringify([them.id]) &&
      plans?.parent === mine &&
      (await mountsOf(mine))[plans.id]?.dir === "" &&
      (await filesOf(plans.id)).join() === "p.md" &&
      !(await filesOf(mine)).some((x) => x.startsWith(`${PLANS}/`)) &&
      (await row(boss, `${MINE}/${PLANS}`).count()) === 1 &&
      (await marked(boss, `${MINE}/${PLANS}`)),
    makeCall?.body,
  );
  await again(fo);
  const foSees = await there(fo, `${SHARED}/${PLANS}`);
  await row(fo, `${SHARED}/${PLANS}`).click();
  await row(fo, `${SHARED}/${PLANS}/p.md`).click();
  say("the person it is shared with finds it under Shared with me, in their own browser, and opens a note of it", foSees && (await editorHas(fo, "The plan.")));

  /* 1n — and is told: the bell and the tab's title count it, a toast says
          it, and the list has it. A row opens what was shared and is read. */
  const SAID = `shared “${PLANS}” with you`;
  const counted = await until(async () => (await bellOf(fo)) === "1", 30_000);
  const toasted = await until(async () => (await toastsOf(fo)).some((t) => t.endsWith(SAID)), 30_000);
  const titled = await fo.page.title();
  say(
    "the person something is shared with is told in their browser: the bell counts it, the tab's title carries the count, and a toast says who shared what",
    counted && toasted && /^\(1\) /.test(titled) && (await postedTo(fo)).length === 0,
    `title “${titled}”; toasts ${JSON.stringify(await toastsOf(fo))}`,
  );
  from = answered.length;
  await fo.at("bell").click();
  await fo.at("notification").first().waitFor({ timeout: 30_000 });
  const toldRow = (await fo.at("notification").first().innerText()).replace(/\s+/g, " ").trim();
  const offeredBanners = (await fo.at("notifications-ask").count()) === 1;
  await fo.at("notifications-ask").click();
  const allowed = await until(async () => (await fo.at("notifications-ask").count()) === 0, 15_000);
  await fo.at("notification").first().click();
  const shownInTree = (await there(fo, `${SHARED}/${PLANS}`)) && (await until(() => selected(fo, `${SHARED}/${PLANS}`), 15_000));
  const readNow = await until(async () => (await bellOf(fo)) === "", 15_000);
  const marks = answered.slice(from).filter((a) => a.method === "POST" && a.path === "/api/notifications/read");
  say(
    "the list says it in a sentence and offers the browser's own banners once; its row shows the folder in the tree and is read, on the domain too",
    (await fo.at("notification").count()) === 0 &&
      toldRow.includes(SAID) &&
      toldRow.includes("Shared with me · ") &&
      offeredBanners &&
      allowed &&
      shownInTree &&
      readNow &&
      !/^\(/.test(await fo.page.title()) &&
      marks.length === 1 &&
      marks[0].status === 200 &&
      JSON.parse(marks[0].body).ids?.length === 1,
    `row “${toldRow}”; marked ${marks.map((m) => `${m.status} ${m.body}`).join(", ")}`,
  );

  /* 2 — who it is shared with: stopped, and shared again */
  await boss.at(`share-out-${them.id}`).click();
  await boss.at(`share-out-yes-${them.id}`).click();
  const stopped = await until(async () => (await boss.at(`share-member-${them.id}`).count()) === 0, 15_000);
  await again(fo);
  const hidden = (await row(fo, `${SHARED}/${PLANS}`).count()) === 0;
  // From here the second person's tab is behind another: what is new is the
  // browser's own banner to say.
  const untold = (await bellOf(fo)) === "";
  const toastsBefore = (await toastsOf(fo)).length;
  await fo.page.evaluate(() => localStorage.setItem("drive:behind", "1"));
  await boss.at(`share-add-${them.id}`).click();
  const sharedAgain = await until(async () => (await boss.at(`share-member-${them.id}`).count()) === 1, 15_000);
  await closeDialog(boss);
  await again(fo);
  say(
    "the Share dialog stops sharing with a person, who no longer sees it, and shares it with them again",
    stopped && hidden && sharedAgain && (await there(fo, `${SHARED}/${PLANS}`)),
  );

  /* 2n — told again, with the tab not in front: the browser's own banner,
          once allowed, and no toast. Choosing it shows what was shared. */
  const bannered = await until(async () => (await postedTo(fo)).length === 1, 30_000);
  const banner = (await postedTo(fo))[0];
  const calledAs = (await fo.page.locator(".sidebar-header-name").first().innerText()).trim();
  const againCounted = await until(async () => (await bellOf(fo)) === "1", 15_000);
  from = answered.length;
  await fo.page.evaluate(() => window.__posted[0].onclick());
  const chosenShown = await until(() => selected(fo, `${SHARED}/${PLANS}`), 15_000);
  const chosenRead = await until(async () => (await bellOf(fo)) === "", 15_000);
  say(
    "taken off a share, its notification goes with it; shared again while the tab is behind, the browser's banner says so and no toast does, and choosing it shows the folder and reads it",
    untold &&
      bannered &&
      banner?.title === calledAs &&
      banner?.body.endsWith(SAID) &&
      typeof banner?.tag === "string" &&
      banner.tag !== "" &&
      againCounted &&
      (await toastsOf(fo)).length === toastsBefore &&
      chosenShown &&
      chosenRead &&
      answered.slice(from).some((a) => a.method === "POST" && a.path === "/api/notifications/read" && a.status === 200),
    `banner ${JSON.stringify(banner)} under “${calledAs}”`,
  );
  await fo.page.evaluate(() => localStorage.removeItem("drive:behind"));

  /* 2s — Show banners, in Settings: the browser's own, kept in it. */
  await fo.page.locator(".settings-fab").click();
  const bannersOn = (await fo.at("settings-banners").getAttribute("aria-checked")) === "true";
  await fo.at("settings-banners").click();
  const turnedOff = await until(async () => (await fo.at("settings-banners").getAttribute("aria-checked")) === "false", 15_000);
  const keptOff = await fo.page.evaluate(() => localStorage.getItem("doklin:web:quiet"));
  await fo.at("settings-banners").click();
  await until(async () => (await fo.at("settings-banners").getAttribute("aria-checked")) === "true", 15_000);
  const keptOn = await fo.page.evaluate(() => localStorage.getItem("doklin:web:quiet"));
  await fo.page.locator(".settings-fab").click();
  say("Show banners is on until a browser turns it off, and the browser keeps the choice", bannersOn && turnedOff && keptOff === "1" && keptOn === null);

  /* 2m — a mention: somebody picked from `@` in a note they can open is a
          pill, the save says whom it newly mentions, and they are told — the
          bell, a toast, and a row that opens the note. Typing on tells
          nobody again. */
  // A note nobody has open: one somebody else is in is read-only here.
  await other.ask(`/api/web/doc?space=${plans.id}&path=q.md`, { method: "PUT", body: JSON.stringify({ md: { text: "# Q\n\nA question.\n", ifRev: null } }) });
  await again(boss);
  if (!(await there(boss, `${MINE}/${PLANS}/q.md`, 3_000))) await row(boss, `${MINE}/${PLANS}`).click();
  await row(boss, `${MINE}/${PLANS}/q.md`).click();
  await editorHas(boss, "A question.");
  from = answered.length;
  const toastsSoFar = (await toastsOf(fo)).length;
  await boss.page.locator(".ProseMirror p", { hasText: "A question." }).first().click();
  await boss.page.keyboard.press("End");
  await boss.page.keyboard.type(" Ask @fo");
  const offeredPerson = boss.page.locator(".doc-mention-menu:not(.for-comment) [aria-selected='true']").first();
  const listed = await until(async () => (await boss.page.locator(".doc-mention-menu:not(.for-comment)").filter({ hasText: them.name }).count()) > 0, 15_000);
  const firstRow = listed ? ((await offeredPerson.innerText().catch(() => "")) ?? "").replace(/\s+/g, " ").trim() : "";
  await boss.page.keyboard.press("Enter");
  const pill = await until(async () => (await boss.page.locator(".ProseMirror .person-pill").allInnerTexts()).join("|") === `@${them.name}`, 15_000);
  // They can open the folder it is in, so nothing warns.
  const warned = (await boss.page.locator(".toast-text").allInnerTexts()).some((t) => t.includes("can't open this"));
  const saidSave = await until(() => answered.slice(from).some((a) => a.method === "PUT" && a.path.startsWith("/api/web/doc") && a.status === 200 && a.mentions), 60_000);
  const mentionSave = answered.slice(from).find((a) => a.method === "PUT" && a.path.startsWith("/api/web/doc") && a.mentions);
  const MENTIONED = "mentioned you in “q”";
  const mentionCounted = await until(async () => (await bellOf(fo)) === "1", 60_000);
  const mentionToasted = await until(async () => (await toastsOf(fo)).slice(toastsSoFar).some((t) => t.endsWith(MENTIONED)), 30_000);
  await fo.at("bell").click();
  await fo.at("notification").first().waitFor({ timeout: 30_000 });
  const mentionRow = (await fo.at("notification").first().innerText()).replace(/\s+/g, " ").trim();
  await fo.at("notification").first().click();
  const opensNote = (await editorHas(fo, "Ask")) && (await until(async () => (await fo.page.locator(".ProseMirror .person-pill").allInnerTexts()).join("|") === `@${them.name}`, 15_000));
  // The list stays where it is beside a document it opened: read is what the domain was told, and the tab's title.
  const mentionRead =
    (await until(() => answered.slice(from).some((a) => a.method === "POST" && a.path === "/api/notifications/read" && a.status === 200), 15_000)) &&
    (await until(async () => !/^\(/.test(await fo.page.title()), 15_000));
  // Typed on, around the mention: a save, and nobody newly mentioned.
  from = answered.length;
  await boss.page.keyboard.type("to look at this.");
  const typedOn = await until(() => answered.slice(from).some((a) => a.method === "PUT" && a.path.startsWith("/api/web/doc") && a.status === 200), 60_000);
  const quietSaves = answered.slice(from).filter((a) => a.method === "PUT" && a.path.startsWith("/api/web/doc"));
  say(
    "a person picked from @ in a browser is a pill; the save says whom it newly mentions, and their own browser tells them: the bell, a toast, and a row that opens the note. Typing on tells nobody again",
    listed &&
      firstRow.includes(them.name) &&
      pill &&
      saidSave &&
      JSON.stringify(mentionSave?.mentions) === JSON.stringify([them.id]) &&
      mentionSave.parts.includes("md") &&
      mentionSave.parts.includes("meta") &&
      !warned &&
      mentionCounted &&
      mentionToasted &&
      mentionRow.includes(MENTIONED) &&
      opensNote &&
      mentionRead &&
      typedOn &&
      quietSaves.every((a) => a.mentions === undefined) &&
      !/^\(/.test(await fo.page.title()),
    `first row “${firstRow}”; save ${JSON.stringify(mentionSave ? { parts: mentionSave.parts, mentions: mentionSave.mentions } : null)}; row “${mentionRow}”; toasts ${JSON.stringify((await toastsOf(fo)).slice(toastsSoFar))}; later saves ${JSON.stringify(quietSaves.map((a) => a.parts))}`,
  );
  // Closed again, for what follows.
  await row(boss, `${MINE}/${PLANS}`).click();
  await gone(boss, `${MINE}/${PLANS}/q.md`, 5_000);

  /* 2n — a mention in My files, which nobody else can open: the pick is
          written, and warns, and the warning's Share opens the dialog with
          that person picked. Until it is shared they are told nothing; the
          share is what tells them. */
  await row(boss, `${MINE}/${ASK}.md`).click();
  await editorHas(boss, "A draft.");
  from = answered.length;
  await boss.page.locator(".ProseMirror p", { hasText: "A draft." }).first().click();
  await boss.page.keyboard.press("End");
  await boss.page.keyboard.type(" Ask @fo");
  const askListed = await until(async () => (await boss.page.locator(".doc-mention-menu:not(.for-comment)").filter({ hasText: them.name }).count()) > 0, 15_000);
  const askRow = askListed
    ? ((await boss.page.locator(".doc-mention-menu:not(.for-comment) [aria-selected='true']").first().innerText().catch(() => "")) ?? "").replace(/\s+/g, " ").trim()
    : "";
  await boss.page.keyboard.press("Enter");
  const askPill = await until(async () => (await boss.page.locator(".ProseMirror .person-pill").allInnerTexts()).join("|") === `@${them.name}`, 15_000);
  const askWarning = boss.page.locator(".toast").filter({ hasText: `${them.name} can't open this. Share it?` });
  const askWarned = await askWarning.first().waitFor({ timeout: 15_000 }).then(() => true, () => false);
  const askOffers = askWarned ? (await askWarning.first().locator(".toast-btn").allInnerTexts()).map((t) => t.trim()) : [];
  const askSaved = await until(() => answered.slice(from).some((a) => a.method === "PUT" && a.path.startsWith("/api/web/doc") && a.status === 200), 60_000);
  // Written and saved, and they can't open it: they are told nothing.
  await again(fo);
  const askQuiet = (await bellOf(fo)) === "";
  await askWarning.first().locator(".toast-btn", { hasText: "Share" }).click();
  await boss.at("share-people").waitFor({ timeout: 15_000 });
  const askEntered = await boss.at(`share-pick-${them.id}`).isChecked();
  const askReady = !(await boss.at("share-submit").isDisabled());
  await boss.at("share-submit").click();
  await boss.at("share-members").waitFor({ timeout: 60_000 });
  await closeDialog(boss);
  const askShare = (await spacesNow()).find((s) => s.name === ASK);
  await again(fo);
  const askCounted = await until(async () => (await bellOf(fo)) === "1", 60_000);
  await fo.at("bell").click();
  await fo.at("notification").first().waitFor({ timeout: 30_000 });
  const askRows = (await fo.at("notification").allInnerTexts()).map((t) => t.replace(/\s+/g, " ").trim());
  const askSaid = askRows[0] ?? "";
  await fo.at("notification").first().click();
  const askOpens = (await editorHas(fo, "A draft.")) && (await until(async () => (await fo.page.locator(".ProseMirror .person-pill").allInnerTexts()).join("|") === `@${them.name}`, 15_000));
  say(
    "a person picked from @ in a note in My files can't open it: the pick is written and warns, Share on the warning opens the dialog with them picked, and sharing it is what tells them",
    askListed &&
      askRow.includes(them.name) &&
      askRow.includes("can't open this") &&
      askPill &&
      askWarned &&
      askOffers.join("|") === "Share" &&
      askSaved &&
      askQuiet &&
      askEntered &&
      askReady &&
      JSON.stringify(askShare?.members) === JSON.stringify([them.id]) &&
      askCounted &&
      askSaid.includes(`shared “${ASK}” with you`) &&
      !askRows.some((t) => t.includes(`mentioned you in “${ASK}”`)) &&
      askOpens,
    `row “${askRow}”; offers ${JSON.stringify(askOffers)}; quiet before the share ${askQuiet}; their rows ${JSON.stringify(askRows.slice(0, 3))}`,
  );
  await fo.page.locator('[data-testid="notifications"] .sidebar-header-button').click();

  /* 2o — somebody who joined after this browser last asked who is here
          tells its person something: the toast and the row name them, not
          their id. */
  const zedCode = Array.from({ length: 20 }, () => CROCKFORD[Math.floor(Math.random() * 32)]).join("");
  const ZED = `Zed ${name}`;
  await owner("/api/auth/invites", { method: "POST", json: { email: `zed-${name}@example.com`, name: ZED, codeHash: sha(zedCode), expiresAt: Date.now() + 86_400_000 } });
  const zedJoin = await fetch(`http://localhost:${WORKER_PORT}/api/auth/join`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ code: `dkln-${zedCode.slice(0, 5)}-${zedCode.slice(5, 10)}-${zedCode.slice(10, 15)}-${zedCode.slice(15)}`, deviceId: `d-zed-${name}`, deviceName: "Zed's Mac" }),
  });
  const zed = await zedJoin.json().catch(() => ({}));
  const home = Object.entries((await ownerList()).files).find(([, f]) => f.path === "Home.md")?.[0];
  const toastsBeforeZed = (await toastsOf(fo)).length;
  const zedTold = await fetch(`http://localhost:${WORKER_PORT}/api/notifications/mentions`, {
    method: "POST",
    headers: { authorization: `Bearer ${zed.token}`, "content-type": "application/json", "x-doklin-device": `d-zed-${name}` },
    body: JSON.stringify({ items: [{ space: "", file: home, people: [them.id] }] }),
  });
  const ZED_SAID = `${ZED} mentioned you in “Home”`;
  const zedToasted = await until(async () => (await toastsOf(fo)).slice(toastsBeforeZed).some((t) => t.includes("mentioned you in “Home”")), 90_000);
  const zedToasts = (await toastsOf(fo)).slice(toastsBeforeZed).filter((t) => t.includes("mentioned you in “Home”"));
  await fo.at("bell").click();
  await fo.at("notification").first().waitFor({ timeout: 30_000 });
  const zedRow = (await fo.at("notification").first().innerText()).replace(/\s+/g, " ").trim();
  await fo.page.locator('[data-testid="notifications"] .sidebar-header-button').click();
  say(
    "a notification from somebody who joined a moment ago names them: the browser asks who they are before it says so",
    zedJoin.status === 201 && zedTold.status === 202 && zedToasted && zedToasts.every((t) => t === ZED_SAID) && zedRow.includes(ZED_SAID),
    `join ${zedJoin.status}, told ${zedTold.status}; toasts ${JSON.stringify(zedToasts)}; row “${zedRow}”`,
  );

  /* 3 — a folder larger than one request carries, with a note of it open */
  await row(boss, `${MINE}/${BOARD}`).click();
  await row(boss, `${MINE}/${BOARD}/n00.md`).click();
  await editorHas(boss, "Note 00");
  from = answered.length;
  await pick(boss, `${MINE}/${BOARD}`, "Share…");
  await boss.at("share-people").waitFor({ timeout: 15_000 });
  await boss.at(`share-pick-${them.id}`).check();
  await boss.at("share-submit").click();
  await boss.at("share-members").waitFor({ timeout: 90_000 });
  await closeDialog(boss);
  const board = (await spacesNow()).find((s) => s.name === BOARD);
  const boardMoves = moves(from);
  const inBoard = board ? await filesOf(board.id) : [];
  const leftBehind = (await filesOf(mine)).filter((x) => x.startsWith(`${BOARD}/`));
  say(
    "a folder of 21 files is shared in two requests, nothing of it is left in My files' own, and the note open in it stays open where it is",
    boardMoves.length === 2 &&
      boardMoves.every((m) => m.status === 200) &&
      inBoard.length === 21 &&
      inBoard.includes("n00.md") &&
      inBoard.includes("Sub/Deep.md") &&
      leftBehind.length === 0 &&
      (await row(boss, `${MINE}/${BOARD}/n00.md`).count()) === 1 &&
      /\bis-active\b/.test((await row(boss, `${MINE}/${BOARD}/n00.md`).getAttribute("class")) ?? "") &&
      (await editorHas(boss, "Note 00", 5_000)),
    `${boardMoves.length} move(s): ${boardMoves.map((m) => m.status).join(", ")}; ${inBoard.length} file(s) in it, ${leftBehind.length} left behind`,
  );
  await again(fo);
  await row(fo, `${SHARED}/${BOARD}`).click();
  await row(fo, `${SHARED}/${BOARD}/n07.md`).click();
  say("the person it is shared with opens a note of it in their own browser", await editorHas(fo, "Note 07"));
  // Closed again: the rest of this is done in a tree short enough to see whole.
  await row(boss, `${MINE}/${BOARD}`).click();
  await gone(boss, `${MINE}/${BOARD}/n00.md`, 5_000);

  /* 4 — a document is shared on its own */
  from = answered.length;
  await pick(boss, `${MINE}/${SECRET}.md`, "Share…");
  await boss.at("share-people").waitFor({ timeout: 15_000 });
  await boss.at(`share-pick-${them.id}`).check();
  await boss.at("share-submit").click();
  await boss.at("share-members").waitFor({ timeout: 60_000 });
  await closeDialog(boss);
  const docCall = answered.slice(from).find((a) => a.method === "POST" && a.path === "/api/spaces");
  const doc = docCall ? JSON.parse(docCall.body) : {};
  const secret = (await spacesNow()).find((s) => s.name === SECRET);
  await again(fo);
  const foHasDoc = await there(fo, `${SHARED}/${SECRET}.md`);
  await row(fo, `${SHARED}/${SECRET}.md`).click();
  say(
    "a document is shared on its own: a share of one document, still in My files for its owner and under Shared with me for the person picked",
    doc.kind === "document" &&
      doc.was === SECRET &&
      secret?.kind === "document" &&
      (await filesOf(secret.id)).join() === `${SECRET}.md` &&
      !(await filesOf(mine)).includes(`${SECRET}.md`) &&
      (await row(boss, `${MINE}/${SECRET}.md`).count()) === 1 &&
      (await marked(boss, `${MINE}/${SECRET}.md`)) &&
      foHasDoc &&
      (await editorHas(fo, "For two people.")),
    docCall?.body,
  );

  /* 5 — a carry that stops part of the way says so, in numbers, and is
         finished without being asked again */
  const REASON = "the bucket is not answering — try again in a moment";
  let asks = 0;
  refusing = (req) => (req.method === "POST" && req.url === "/api/web/move" && (asks += 1) === 2 ? { status: 503, error: REASON } : null);
  await pick(boss, `${MINE}/${HALF}`, "Share…");
  await boss.at("share-people").waitFor({ timeout: 15_000 });
  await boss.at(`share-pick-${them.id}`).check();
  await boss.at("share-submit").click();
  const partway = await boss.page.locator('[data-testid="share-dialog"] .modal-error').innerText({ timeout: 60_000 }).catch(() => "");
  const half = (await spacesNow()).find((s) => s.name === HALF);
  const reached = half ? (await filesOf(half.id)).length : 0;
  const stillMine = (await filesOf(mine)).filter((x) => x.startsWith(`${HALF}/`)).length;
  refusing = null;
  await closeDialog(boss);
  say(
    "stopped after the first sixteen files: the sentence says how many reached the share and that the rest are where only their owner opens them",
    partway.includes(`“${HALF}” is shared, but only 16 of 21 files reached it`) &&
      partway.includes("The bucket is not answering") &&
      partway.includes("open only to whoever could open them before") &&
      half !== undefined &&
      reached === 16 &&
      stillMine === 5,
    partway,
  );
  // The page loaded again is the next answer of the domain's.
  await again(boss);
  const finished = await until(async () => (await filesOf(half.id)).length === 21 && !(await filesOf(mine)).some((x) => x.startsWith(`${HALF}/`)), 60_000);
  say("the rest are carried at the next answer of the domain's, with nobody asking again", finished);

  /* 6 — and one that carries nothing leaves no share behind */
  from = answered.length;
  refusing = (req) => (req.method === "POST" && req.url === "/api/web/move" ? { status: 503, error: REASON } : null);
  await pick(boss, `${MINE}/${NONE}`, "Share…");
  await boss.at("share-people").waitFor({ timeout: 15_000 });
  await boss.at(`share-pick-${them.id}`).check();
  await boss.at("share-submit").click();
  const nothing = await boss.page.locator('[data-testid="share-dialog"] .modal-error').innerText({ timeout: 60_000 }).catch(() => "");
  refusing = null;
  const takenBack = answered.slice(from).some((x) => x.method === "DELETE" && /^\/api\/spaces\/s-/.test(x.path) && x.status === 200);
  say(
    "stopped before anything was carried: the share made for it is taken back, and the sentence is the reason alone",
    nothing.trim() === "The bucket is not answering — try again in a moment" &&
      takenBack &&
      !(await spacesNow()).some((s) => s.name === NONE) &&
      (await filesOf(mine)).filter((x) => x.startsWith(`${NONE}/`)).length === 2 &&
      !(await marked(boss, `${MINE}/${NONE}`)) &&
      (await boss.page.locator(".toast-text", { hasText: "no longer on this" }).count()) === 0,
    nothing,
  );
  await closeDialog(boss);

  /* 7 — what is shared with you is left, not deleted or moved */
  const foMenu = await labels(fo, `${SHARED}/${BOARD}`);
  await pick(fo, `${SHARED}/${BOARD}`, "Leave…");
  const leaveAsk = await question(fo);
  await fo.at("question-yes").click();
  const left = await gone(fo, `${SHARED}/${BOARD}`);
  say(
    "somebody leaves what is shared with them from their browser: it goes from their tree, the note of it they had open closes, and nothing says it was taken away",
    foMenu.includes("Leave…") &&
      foMenu.includes("Copy to My files") &&
      !foMenu.includes("Cut") &&
      !foMenu.includes("Delete") &&
      leaveAsk.includes(`Leave “${BOARD}”?`) &&
      leaveAsk.includes("The others keep theirs.") &&
      left &&
      !(await editorHas(fo, "Note 07", 1_000)) &&
      (await fo.page.locator(".toast-text", { hasText: "no longer on this" }).count()) === 0 &&
      !(await spacesNow()).find((s) => s.name === BOARD)?.members.includes(them.id),
    leaveAsk,
  );

  /* 8 — deleting a share is for everyone, is kept, and is brought back */
  from = answered.length;
  await pick(boss, `${MINE}/${PLANS}`, "Delete for everyone…");
  const deleteAsk = await question(boss);
  await boss.at("question-yes").click();
  const deleted = await gone(boss, `${MINE}/${PLANS}`);
  await again(fo);
  const goneForFo = (await row(fo, `${SHARED}/${PLANS}`).count()) === 0;
  const keptRow = (await spacesNow()).find((s) => s.id === plans.id);
  say(
    "a share deleted from a browser is gone for everyone it was shared with, and kept by the domain",
    deleteAsk.includes(`Delete “${PLANS}” for everyone?`) &&
      deleteAsk.includes("Recently deleted for 30 days") &&
      deleted &&
      answered.slice(from).some((x) => x.method === "DELETE" && x.path === `/api/spaces/${plans.id}` && x.status === 200) &&
      typeof keptRow?.deletedAt === "number" &&
      goneForFo,
    deleteAsk,
  );
  await boss.at("section-mine-toggle").click({ button: "right" });
  await boss.page.locator(".sidebar-menu-item").filter({ hasText: /^Recently deleted…$/ }).click();
  // Its own row: what the engine before this one shared and deleted is kept there too.
  const deletedPlans = boss.page.locator(`[data-testid="deleted-share"][data-share="${plans.id}"]`);
  await deletedPlans.waitFor({ timeout: 30_000 });
  const deletedRow = (await deletedPlans.innerText({ timeout: 15_000 })).replace(/\s+/g, " ").trim();
  await deletedPlans.locator('[data-testid="deleted-share-restore"]').click();
  const restoredHere = await until(async () => (await deletedPlans.count()) === 0, 30_000);
  await boss.page.locator('.ws-deleted [title="Back to files"]').click();
  const back = await there(boss, `${MINE}/${PLANS}`, 30_000);
  await again(fo);
  say(
    "My files' Recently deleted lists it in a browser too, and Restore brings it back for everyone, with its files and its people",
    deletedRow.includes(PLANS) &&
      deletedRow.includes("shared folder") &&
      restoredHere &&
      back &&
      (await marked(boss, `${MINE}/${PLANS}`)) &&
      (await filesOf(plans.id)).sort().join() === "p.md,q.md,q.meta.jsonl" &&
      (await spacesNow()).find((s) => s.id === plans.id)?.deletedAt === undefined &&
      (await there(fo, `${SHARED}/${PLANS}`)),
    deletedRow,
  );

  /* 9 — a private library: a section of its own beside Library, made on the
         domain for the people in it and nobody else. Its people find it
         after Library under its own name, with a lock and how many they
         are; a note made from its heading is the library's own; somebody
         added to it is addedTold, and has it from then on. */
  const FOUNDERS = `Founders ${name}`;
  const lib = (who) => who.page.locator(`[data-testid="section-team"][data-library="${FOUNDERS}"]`);
  const peopleIn = async (who) => (await lib(who).locator('[data-testid="section-team-people"]').innerText()).trim();
  const libraryId = `s-${sha(`${FOUNDERS} ${Date.now()}`).slice(0, 8)}`;
  const libraryMade = await owner("/api/spaces", { method: "POST", json: { id: libraryId, kind: "team", name: FOUNDERS, members: [] } });
  await again(boss);
  await again(fo);
  const libraryListed = await lib(boss).waitFor({ timeout: 30_000 }).then(() => true, () => false);
  const bossLists = await lists(boss);
  const emptyHint = libraryListed ? (await lib(boss).locator(".tree-section-hint").innerText()).trim() : "";
  say(
    "a private library is a list of its own after Library in the browser of somebody in it — its name, a lock, how many people — and is in nobody else's",
    libraryMade.status === 201 &&
      libraryListed &&
      bossLists.join("|") === `Library|${FOUNDERS}|My files` &&
      (await lib(boss).locator('[data-testid="section-lock"]').count()) === 1 &&
      (await peopleIn(boss)) === "1" &&
      emptyHint === `Only you can open what you put in “${FOUNDERS}”, until you add people to it.` &&
      (await row(boss, FOUNDERS).count()) === 0 &&
      (await lib(fo).count()) === 0 &&
      (await lists(fo)).join("|") === "Library|My files|Shared with me",
    `${bossLists.join(" | ")} // ${emptyHint}`,
  );
  await lib(boss).locator('[data-testid="new-team"]').click();
  await row(boss, `${FOUNDERS}/Untitled.md`).waitFor({ timeout: 15_000 });
  await boss.page.keyboard.type("Cap table");
  await boss.page.keyboard.press("Enter");
  const CAP = `${FOUNDERS}/Cap table.md`;
  const libraryNamed = await there(boss, CAP, 15_000);
  await boss.page.keyboard.type("For the founders.");
  const libraryStored = await until(async () => (await filesOf(libraryId)).join() === "Cap table.md", 20_000);
  const aloneChip = await boss.text("share-chip");
  await pick(boss, CAP, "Copy path");
  const agentPath = await until(async () => (await boss.copied()) === `${FOUNDERS}/Cap table`, 10_000);
  say(
    "its heading makes a note in it: the library's own file, which only its people can open, libraryNamed for an agent by the library",
    libraryNamed && libraryStored && aloneChip === "Only you" && agentPath && !(await filesOf(mine)).includes("Cap table.md"),
    `${aloneChip} // ${await boss.copied()}`,
  );
  const ADDED = `added you to “${FOUNDERS}”`;
  const addedTo = await owner(`/api/spaces/${libraryId}/members/${them.id}`, { method: "PUT" });
  await again(fo);
  await again(boss);
  const foHas = await lib(fo).waitFor({ timeout: 30_000 }).then(() => true, () => false);
  const foLists = await lists(fo);
  await row(fo, CAP).click();
  const foReads = await editorHas(fo, "For the founders.");
  const foChip = await fo.text("share-chip");
  await fo.at("bell").click();
  const addedRow = fo.at("notification").filter({ hasText: ADDED }).first();
  const addedTold = await addedRow.waitFor({ timeout: 30_000 }).then(() => true, () => false);
  const addedSaid = addedTold ? (await addedRow.innerText()).replace(/\s+/g, " ").trim() : "";
  await fo.page.locator('[title="Back to files"]').click();
  await pick(boss, CAP, "Copy link");
  const linkSaid = await boss.page
    .locator(".toast-text", { hasText: `Only the people in “${FOUNDERS}” can open it.` })
    .waitFor({ timeout: 15_000 })
    .then(() => true, () => false);
  say(
    "somebody added to a private library has it after Library in their own browser, reads what is in it, and is told so; its link says only the people in it can open it",
    addedTo.status === 200 &&
      foHas &&
      foLists.join("|") === `Library|${FOUNDERS}|My files|Shared with me` &&
      foReads &&
      foChip === "You and 1 other" &&
      (await peopleIn(fo)) === "2" &&
      (await peopleIn(boss)) === "2" &&
      addedSaid.includes(ADDED) &&
      addedSaid.includes("Private library · ") &&
      linkSaid &&
      String(await boss.copied()).includes(`&s=${libraryId}&`),
    `${foLists.join(" | ")} // ${addedSaid}`,
  );

  /* 10 — a private library made in the browser: *New Private Library…* on
          Library's heading, a name and the people picked. It is theirs and
          nobody else's: somebody outside it has no list of it, finds nothing
          of it by search, sees none of its notes among what links to a note
          of Library, is told nothing of it, and is refused it asked for by
          hand. */
  const OUT_EMAIL = `out-${name}@example.com`;
  const outCode = Array.from({ length: 20 }, () => CROCKFORD[Math.floor(Math.random() * 32)]).join("");
  const outInvited = await owner("/api/auth/invites", { method: "POST", json: { email: OUT_EMAIL, name: `Out ${name}`, codeHash: sha(outCode), expiresAt: Date.now() + 86_400_000 } });
  if (outInvited.status !== 201) throw new Error(`could not invite a third person: ${outInvited.status}`);
  const out = await open("somebody outside");
  await out.signIn(`doklin-invite ${ORIGIN} dkln-${outCode.slice(0, 5)}-${outCode.slice(5, 10)}-${outCode.slice(10, 15)}-${outCode.slice(15)}`);
  const outsider = (await (await owner("/api/auth/members")).json()).members.find((m) => m.email === OUT_EMAIL);
  const LEGAL = `Legal ${name}`;
  const WORD = `zebrafish${name}`;
  const PACT = `Pact-${name}.md`;
  await other.ask(`/api/web/doc?path=${encodeURIComponent(PACT)}`, { method: "PUT", body: JSON.stringify({ md: { text: "# Pact\n\nWhat a note of the library points at.\n", ifRev: null } }) });
  const libOf = (who, called) => who.page.locator(`[data-testid="section-team"][data-library="${called}"]`);
  const countOf = async (who, called) => (await libOf(who, called).locator('[data-testid="section-team-people"]').innerText()).trim();
  const headMenu = async (who, called, label) => {
    await libOf(who, called).locator('[data-testid="section-team-toggle"]').click({ button: "right" });
    await who.page.locator(".sidebar-menu-item").filter({ hasText: new RegExp(`^${label}$`) }).click();
  };
  const closeLibrary = async (who) => {
    await who.page.locator('[data-testid="library-dialog"] .modal-close').click();
    await who.at("library-dialog").waitFor({ state: "detached", timeout: 15_000 });
  };
  /** The People dialog's count, as written (its label is set in capitals). */
  const peopleSaid = async (who) => ((await who.at("library-count").textContent({ timeout: 15_000 })) ?? "").trim();
  const inDialog = async (who) => (await who.at("library-members").locator(".space-person-name").allInnerTexts()).map((t) => t.trim());
  from = answered.length;
  await boss.at("section-library-toggle").click({ button: "right" });
  await boss.page.locator(".sidebar-menu-item").filter({ hasText: /^New Private Library…$/ }).click();
  await boss.at("library-people").waitFor({ timeout: 15_000 });
  const newLibraryHint = await dialogText(boss, "library-hint");
  await boss.at("library-name").fill("Library");
  await boss.at("library-submit").click();
  const reservedSaid = await dialogText(boss, "library-error");
  await boss.at("library-name").fill(LEGAL);
  await boss.at(`library-pick-${them.id}`).check();
  await boss.at("library-submit").click();
  const legalListed = await libOf(boss, LEGAL).waitFor({ timeout: 30_000 }).then(() => true, () => false);
  const legalCall = answered.slice(from).findLast((a) => a.method === "POST" && a.path === "/api/spaces" && a.status === 201);
  const legalSent = legalCall ? JSON.parse(legalCall.body) : {};
  const legal = (await spacesNow()).find((s) => s.name === LEGAL);
  const legalPut = await other.ask(`/api/web/doc?space=${legal?.id}&path=Merger.md`, {
    method: "PUT",
    body: JSON.stringify({ md: { text: `# Merger\n\nTerms for ${WORD}. See [the pact](../Library/${PACT}).\n`, ifRev: null } }),
  });
  await again(fo);
  await again(out);
  /** The names of the notes a search for `word` lists; `wanted`: wait for one. */
  const finds = async (who, word, wanted) => {
    const at = answered.length;
    await who.page.locator(".sidebar-search").click();
    await who.page.locator(".ws-search-input").fill(word);
    if (wanted) await who.page.locator(".ws-result-row", { hasText: word }).first().waitFor({ timeout: 30_000 }).catch(() => {});
    else {
      await until(async () => answered.slice(at).some((a) => a.method === "GET" && a.path.startsWith("/api/web/search") && a.path.includes(word) && a.status === 200), 30_000);
      await who.page.waitForTimeout(800);
    }
    const names = (await who.page.locator(".ws-result-file-name").allInnerTexts()).map((n) => n.trim());
    await who.page.locator('button[title="Back to files"]').click();
    return names;
  };
  /** The notes listed as linking to Library's Pact; `wanted`: wait for one. */
  const linkers = async (who, wanted) => {
    const at = answered.length;
    await row(who, `Library/${PACT}`).click();
    await editorHas(who, "What a note of the library points at.");
    const names = () => who.page.locator('.editor-pane.is-focused [data-testid="linked-from"] .doc-linked-from-row .name').allInnerTexts();
    if (wanted) await until(async () => ((await names()).includes(wanted) ? true : null), 30_000);
    else {
      await until(async () => answered.slice(at).some((a) => a.method === "GET" && a.path.startsWith("/api/web/links") && a.path.includes(encodeURIComponent(PACT)) && a.status === 200), 30_000);
      await who.page.waitForTimeout(800);
    }
    return (await names()).map((n) => n.trim());
  };
  /** The library's file list, asked for as the page asks for it. */
  const byHand = (who) =>
    who.page.evaluate(
      async (path) => (await fetch(path, { headers: { "content-type": "application/json", "x-doklin-device": localStorage.getItem("doklin:web:device") ?? "" } })).status,
      `/api/spaces/${legal?.id}/files?since=0`,
    );
  const foFinds = await finds(fo, WORD, true);
  const foLinkers = await linkers(fo, "Merger");
  const outLists = await lists(out);
  const outFinds = await finds(out, WORD, false);
  const outLinkers = await linkers(out, null);
  await out.at("bell").click();
  await out.at("notifications").waitFor({ timeout: 15_000 });
  await out.page.waitForTimeout(800);
  const outTold = (await out.at("notification").allInnerTexts()).join(" | ");
  await out.page.locator('[title="Back to files"]').click();
  const handed = [await byHand(fo), await byHand(out)];
  say(
    "New Private Library… on Library's heading makes one in a browser from a name and the people picked, and a name the domain cannot give is refused in its sentence",
    newLibraryHint === "Only the people you pick can open it. To everyone else it does not exist." &&
      reservedSaid === "“Library” is a name Doklin uses itself. Give the library another name." &&
      legalListed &&
      legalSent.kind === "team" &&
      legalSent.name === LEGAL &&
      (legalSent.members ?? []).join() === them.id &&
      (await countOf(boss, LEGAL)) === "2" &&
      (await lists(boss)).join("|") === `Library|${FOUNDERS}|${LEGAL}|My files` &&
      (await libOf(fo, LEGAL).count()) === 1,
    `${reservedSaid} // ${JSON.stringify(legalSent)}`,
  );
  say(
    "to somebody outside a private library it does not exist: no list of it in their tree, nothing of it found by search, none of its notes among what links to a note of Library, nothing told of it, and nothing answered when it is asked for by hand — while somebody in it has all of that",
    legalPut.status === 200 &&
      foFinds.includes("Merger") &&
      foLinkers.includes("Merger") &&
      handed[0] === 200 &&
      !outLists.includes(LEGAL) &&
      !outLists.includes(FOUNDERS) &&
      outFinds.length === 0 &&
      !outLinkers.includes("Merger") &&
      !outTold.includes(LEGAL) &&
      handed[1] === 404,
    `in it: ${foFinds.join(",")} / ${foLinkers.join(",")} / ${handed[0]} // outside: ${outLists.join(" | ")} / ${outFinds.join(",") || "nothing found"} / ${outLinkers.join(",") || "no links"} / ${handed[1]}`,
  );

  /* 11 — People… on its heading: who is in it; somebody added has it and
          reads it; somebody taken out loses it; somebody leaves, and it
          goes from their browser with nothing said; its last person is told
          why they cannot. */
  await headMenu(boss, LEGAL, "People…");
  await boss.at("library-members").waitFor({ timeout: 15_000 });
  await boss.at(`library-add-${outsider.id}`).waitFor({ timeout: 15_000 });
  const legalPeople = [await peopleSaid(boss), ...(await inDialog(boss))];
  await boss.at(`library-add-${outsider.id}`).click();
  const addedHere = await until(async () => (await peopleSaid(boss)) === "3 people are in it", 30_000);
  await again(out);
  const outHas = await libOf(out, LEGAL).waitFor({ timeout: 30_000 }).then(() => true, () => false);
  await row(out, `${LEGAL}/Merger.md`).click();
  const outReads = await editorHas(out, `Terms for ${WORD}.`);
  await boss.at(`library-out-${outsider.id}`).click();
  const takeOutAsk = (await boss.page.locator('[data-testid="library-dialog"] .cloud-inline-confirm').innerText()).replace(/\s+/g, " ").trim();
  await boss.at(`library-out-yes-${outsider.id}`).click();
  const takenOut = await until(async () => (await peopleSaid(boss)) === "2 people are in it", 30_000);
  await closeLibrary(boss);
  await again(out);
  const outLost = (await libOf(out, LEGAL).count()) === 0 && !(await editorHas(out, `Terms for ${WORD}.`, 1_000));
  await headMenu(fo, LEGAL, "People…");
  await fo.at("library-leave").waitFor({ timeout: 15_000 });
  await fo.at("library-leave").click();
  const libraryLeaveAsk = await dialogText(fo, "library-leave-confirm");
  await fo.at("library-leave-yes").click();
  const foLeft = await until(async () => (await libOf(fo, LEGAL).count()) === 0, 30_000);
  const foDialogClosed = await until(async () => (await fo.at("library-dialog").count()) === 0, 15_000);
  const leftQuietly = !(await toastsOf(fo)).some((t) => t.includes(LEGAL) && t.includes("no longer on this"));
  await again(boss);
  const aloneCount = await countOf(boss, LEGAL);
  await headMenu(boss, LEGAL, "People…");
  await until(async () => (await peopleSaid(boss)) === "1 person is in it", 15_000);
  await boss.at("library-leave").click();
  const lastSaid = await dialogText(boss, "library-error");
  await closeLibrary(boss);
  say(
    "People… on a library's heading in a browser: somebody added has it and reads what is in it, somebody taken out loses it, somebody who leaves has it gone with nothing said, and its last person is told to add somebody or delete it",
    legalPeople.join("|") === `2 people are in it|Sherin|Fo ${name}` &&
      addedHere &&
      outHas &&
      outReads &&
      takeOutAsk.startsWith("Their devices delete their copy of it.") &&
      takenOut &&
      outLost &&
      libraryLeaveAsk.startsWith("It is removed from this browser and your other devices. The others keep theirs.") &&
      foLeft &&
      foDialogClosed &&
      leftQuietly &&
      aloneCount === "1" &&
      lastSaid === "A private library always has somebody in it, so its last person cannot leave. Add somebody else first, or delete the library." &&
      (await libOf(boss, LEGAL).count()) === 1,
    `${legalPeople.join(" | ")} // ${libraryLeaveAsk} // ${lastSaid}`,
  );

  /* 12 — Rename… and Delete library… on its heading, and back from
          Library's Recently deleted: each for everyone in it. */
  const backIn = await owner(`/api/spaces/${legal?.id}/members/${them.id}`, { method: "PUT" });
  await again(boss);
  await again(fo);
  const COUNSEL = `Counsel ${name}`;
  await headMenu(boss, LEGAL, "Rename…");
  const renameInput = libOf(boss, LEGAL).locator(".tree-create-input");
  await renameInput.waitFor({ timeout: 15_000 });
  await renameInput.fill(FOUNDERS);
  await boss.page.keyboard.press("Enter");
  const renameRefused = (await libOf(boss, LEGAL).locator(".tree-create-error").innerText({ timeout: 15_000 })).trim();
  await renameInput.fill(COUNSEL);
  await boss.page.keyboard.press("Enter");
  const renamedHere = await libOf(boss, COUNSEL).waitFor({ timeout: 30_000 }).then(() => true, () => false);
  const noteFollowed = await there(boss, `${COUNSEL}/Merger.md`);
  await again(fo);
  const renamedForFo = (await libOf(fo, COUNSEL).count()) === 1 && (await libOf(fo, LEGAL).count()) === 0 && (await there(fo, `${COUNSEL}/Merger.md`));
  from = answered.length;
  await headMenu(boss, COUNSEL, "Delete library…");
  const libraryDeleteAsk = await question(boss);
  await boss.at("question-yes").click();
  const libraryDeleted = await until(async () => (await libOf(boss, COUNSEL).count()) === 0, 30_000);
  const deleteCalled = answered.slice(from).some((x) => x.method === "DELETE" && x.path === `/api/spaces/${legal?.id}` && x.status === 200);
  await again(fo);
  const goneForBoth = (await libOf(fo, COUNSEL).count()) === 0;
  await boss.at("recently-deleted-button").click();
  const deletedLibrary = boss.page.locator(`[data-testid="deleted-share"][data-share="${legal?.id}"]`);
  await deletedLibrary.waitFor({ timeout: 30_000 });
  const deletedLibraryRow = (await deletedLibrary.innerText({ timeout: 15_000 })).replace(/\s+/g, " ").trim();
  await deletedLibrary.locator('[data-testid="deleted-share-restore"]').click();
  const restoredLibrary = await until(async () => (await deletedLibrary.count()) === 0, 30_000);
  const restoredSaid = await boss.page
    .locator(".toast-text", { hasText: `“${COUNSEL}” is back, for everyone in it.` })
    .waitFor({ timeout: 15_000 })
    .then(() => true, () => false);
  if ((await boss.page.locator('.ws-deleted [title="Back to files"]').count()) === 1) await boss.page.locator('.ws-deleted [title="Back to files"]').click();
  const libraryBack = await there(boss, `${COUNSEL}/Merger.md`, 30_000);
  await again(fo);
  say(
    "Rename… on a library's heading renames it for everyone in it, and a name the domain cannot give is refused under the heading; Delete library… asks first and takes it from everyone; Library's Recently deleted lists it, and Restore brings it back with its notes and its people",
    backIn.status === 200 &&
      renameRefused === `You already have a private library called “${FOUNDERS}”. Give this one another name.` &&
      renamedHere &&
      noteFollowed &&
      renamedForFo &&
      libraryDeleteAsk.includes(`Delete “${COUNSEL}” for everyone?`) &&
      libraryDeleteAsk.includes("Recently deleted for 30 days") &&
      libraryDeleted &&
      deleteCalled &&
      goneForBoth &&
      deletedLibraryRow.includes(COUNSEL) &&
      deletedLibraryRow.includes("private library") &&
      restoredLibrary &&
      restoredSaid &&
      libraryBack &&
      (await countOf(boss, COUNSEL)) === "2" &&
      (await there(fo, `${COUNSEL}/Merger.md`)),
    `${renameRefused} // ${libraryDeleteAsk} // ${deletedLibraryRow}`,
  );

  /* 13 — anyone makes one, from the workspace's menu too. Left with nobody
          — its one person removed from the workspace — the superadmin is
          told, the notification opens Library's Recently deleted, and Take
          over makes them its one person, with what was in it. */
  const ORPHAN = `Orphan ${name}`;
  from = answered.length;
  await out.page.locator(".sidebar-header-button").first().click();
  await out.at("sidebar-menu-new-library").click();
  await out.at("library-name").waitFor({ timeout: 15_000 });
  await out.at("library-name").fill(ORPHAN);
  await out.page.keyboard.press("Enter");
  const orphanMade = await libOf(out, ORPHAN).waitFor({ timeout: 30_000 }).then(() => true, () => false);
  const orphanCall = answered.slice(from).findLast((a) => a.method === "POST" && a.path === "/api/spaces" && a.status === 201);
  const orphanId = orphanCall ? JSON.parse(orphanCall.body).id : "";
  await libOf(out, ORPHAN).locator('[data-testid="new-team"]').click();
  await row(out, `${ORPHAN}/Untitled.md`).waitFor({ timeout: 15_000 });
  await out.page.keyboard.type("Left behind");
  await out.page.keyboard.press("Enter");
  await there(out, `${ORPHAN}/Left behind.md`, 15_000);
  from = answered.length;
  await out.page.keyboard.type("Kept for whoever takes it over.");
  const orphanStored = await until(
    async () => answered.slice(from).some((a) => a.method === "PUT" && a.path.startsWith(`/api/web/doc?space=${orphanId}`) && a.status === 200),
    30_000,
  );
  const outRemoved = await owner(`/api/auth/members/${outsider.id}`, { method: "DELETE" });
  await again(boss);
  await boss.at("bell").click();
  const nobodyRow = boss.at("notification").filter({ hasText: `“${ORPHAN}” has nobody in it now` }).first();
  const toldNobody = await nobodyRow.waitFor({ timeout: 30_000 }).then(() => true, () => false);
  if (toldNobody) await nobodyRow.click();
  const orphanRow = boss.page.locator(`[data-testid="deleted-unowned"][data-library="${ORPHAN}"]`);
  const orphanKept = await orphanRow.waitFor({ timeout: 30_000 }).then(() => true, () => false);
  const orphanWords = orphanKept ? (await orphanRow.innerText()).replace(/\s+/g, " ").trim() : "";
  from = answered.length;
  if (orphanKept) await orphanRow.locator('[data-testid="deleted-take-over"]').click();
  const takenSaid = await boss.page
    .locator(".toast-text", { hasText: `“${ORPHAN}” is back, and you are the one person in it.` })
    .waitFor({ timeout: 30_000 })
    .then(() => true, () => false);
  const adopted = answered.slice(from).some((a) => a.method === "POST" && a.path === `/api/spaces/${orphanId}/adopt` && a.status === 200);
  if (takenSaid) await boss.page.locator(".toast", { hasText: `“${ORPHAN}” is back` }).locator(".toast-btn", { hasText: "Add people" }).click();
  const orphanPeople = takenSaid ? [(await boss.page.locator('[data-testid="library-dialog"] .modal-title').innerText({ timeout: 15_000 })).trim(), await peopleSaid(boss)] : [];
  if (takenSaid) await closeLibrary(boss);
  if ((await boss.page.locator('.ws-deleted [title="Back to files"]').count()) === 1) await boss.page.locator('.ws-deleted [title="Back to files"]').click();
  const orphanBack = await there(boss, `${ORPHAN}/Left behind.md`, 30_000);
  if (orphanBack) await row(boss, `${ORPHAN}/Left behind.md`).click();
  say(
    "anyone makes a private library, from the workspace's menu too; left with nobody, the superadmin is told, its notification opens Library's Recently deleted, and Take over makes them its one person with what was in it",
    orphanMade &&
      orphanStored &&
      outRemoved.status === 204 &&
      toldNobody &&
      orphanWords.startsWith(`${ORPHAN} private library · nobody is in it · kept 30 more days`) &&
      adopted &&
      takenSaid &&
      orphanPeople.join("|") === `People in “${ORPHAN}”|1 person is in it` &&
      orphanBack &&
      (await editorHas(boss, "Kept for whoever takes it over.")) &&
      (await countOf(boss, ORPHAN)) === "1",
    `${orphanWords} // ${orphanPeople.join(" | ")}`,
  );
  say("nothing was refused by the page's policy, and nothing threw", trouble.length === 0, trouble.join(" | "));

  // What this shared goes with it: the next engine's owner starts with none of it.
  for (const s of await spacesNow()) {
    if (s.kind === "private" || !s.name.endsWith(name)) continue;
    for (let more = true; more; ) {
      const round = await (await owner(`/api/spaces/${s.id}`, { method: "DELETE" })).json();
      more = round.kept !== true && round.remaining === true;
    }
  }
  await other.close();
  await browser.close();
}

/* ---------- Tags ---------- */

async function driveTags(name) {
  const say = (what, ok, detail) => step(`${name}, tags: ${what}`, Boolean(ok), detail);
  const browser = await ENGINES[name].launch();
  const context = await browser.newContext({ ignoreHTTPSErrors: true, viewport: { width: 1280, height: 800 } });
  await context.addInitScript(() => Object.defineProperty(navigator, "platform", { get: () => "Win32" }));
  const page = await context.newPage();
  const trouble = [];
  let stage = "starting";
  page.on("console", (m) => {
    if (process.env.DEBUG_DRIVE) console.log(`  [${stage}] console.${m.type()}: ${m.text().slice(0, 200)}`);
    if (/Content Security Policy|Content-Security-Policy|Refused to/i.test(m.text())) trouble.push(`${stage}: ${m.text().slice(0, 200)}`);
  });
  page.on("pageerror", (e) => trouble.push(`${stage}: ${String(e).slice(0, 200)}`));

  // A folder of this engine's own; the list is the workspace's, made by each engine in its turn.
  const DIR = `Tags in ${name}`;
  const ONE = `${DIR}/One.md`;
  const TWO = `${DIR}/Two.md`;
  const THREE = `${DIR}/Three.md`;
  const other = await elsewhere(browser);
  const put = async (path, text) =>
    other.ask(`/api/web/doc?path=${encodeURIComponent(path)}`, { method: "PUT", body: JSON.stringify({ md: { text, ifRev: (await storedAt(path))?.rev ?? null } }) });
  const tagsNow = async () => (await ownerList()).tags ?? [];
  await other.ask("/api/web/tags", {
    method: "PUT",
    body: JSON.stringify({ at: "status", tag: { name: "status", values: ["Todo", "Doing", "Done"], desc: "What each value means." } }),
  });
  await put(ONE, "---\nstatus: Doing\n---\n# One\n\nA heron by the water.\n");
  await put(TWO, "---\nstatus: doing\nowner: Ada\n---\nTwo.\n");
  await put(THREE, "---\nstatus: Done\n---\nA heron too.\n");

  const row = (path) => page.locator(`[data-tree-path="${LIBRARY}/${path}"]`);
  const pane = () => page.locator(".editor-pane.is-focused");
  const chip = (tag) => pane().locator(`[data-testid="tag-chip-${tag}"]`);
  const menuItem = (label) => page.locator(".tag-menu").getByRole("menuitem", { name: label, exact: true });
  const names = () => page.locator(".ws-result-file-name").evaluateAll((els) => els.map((el) => el.innerText));
  const searched = (from) => answered.slice(from).filter((a) => a.method === "GET" && a.path.startsWith("/api/web/search"));

  await page.goto(`${ORIGIN}/app`);
  await page.locator('[data-testid="web-invite"]').fill(`doklin-invite ${ORIGIN} ${await deviceCode()}`);
  await page.click('[data-testid="web-sign-in"]');
  await row("Home.md").waitFor({ timeout: 60_000 });

  /* 1 — search by tag */
  stage = "search by tag";
  let from = answered.length;
  await page.locator(".sidebar-search").click();
  const input = page.locator(".ws-search-input");
  await input.fill("status:Doing");
  const byTag = await until(async () => {
    const got = await names();
    return got.length === 2 ? got : null;
  }, 30_000);
  const asked = searched(from);
  say(
    "status:Doing lists the notes with that tag, asked of the worker as a tag and no text",
    JSON.stringify(byTag) === JSON.stringify(["One", "Two"]) && asked.some((a) => a.status === 200 && /[?&]q=&/.test(a.path) && /[?&]tag=status%3ADoing\b/.test(a.path)),
    `${JSON.stringify(byTag)} ${asked.map((a) => a.path).join(" ")}`,
  );
  await input.fill("heron status:done");
  const withWords = await until(async () => {
    const got = await names();
    return JSON.stringify(got) === JSON.stringify(["Three"]) ? got : null;
  }, 30_000);
  say("words beside a tag find lines in the notes with it alone", withWords !== null, JSON.stringify(await names()));
  await page.keyboard.press("Escape");

  /* 2 — a value renamed */
  stage = "a value renamed";
  await row(DIR).click();
  await row(ONE).click();
  await chip("status").waitFor({ timeout: 30_000 });
  const before = (await chip("status").innerText()).replace(/\s+/g, " ").trim();
  await chip("status").click();
  await menuItem("Edit status…").click();
  const dialog = page.locator('[data-testid="tag-edit-dialog"]');
  await dialog.locator('[data-testid="tag-edit-value-1"]').fill("In progress");
  from = answered.length;
  await dialog.locator('[data-testid="tag-edit-save"]').click();
  const rewritten = await until(async () => {
    const [one, two, list] = await Promise.all([storedAt(ONE), storedAt(TWO), tagsNow()]);
    return one?.text.startsWith("---\nstatus: In progress\n---\n") &&
      two?.text === "---\nstatus: In progress\nowner: Ada\n---\nTwo.\n" &&
      JSON.stringify(list) === JSON.stringify([{ name: "status", values: ["Todo", "In progress", "Done"], desc: "What each value means." }])
      ? true
      : null;
  }, 45_000);
  say("the chip reads the note's value as the list spells it", before === "status Doing", before);
  say(
    "a value renamed rewrites the list, the open note and every other note that has it",
    rewritten && (await storedAt(THREE)).text === "---\nstatus: Done\n---\nA heron too.\n",
    JSON.stringify([(await storedAt(ONE))?.text, (await storedAt(TWO))?.text, await tagsNow()]),
  );
  say("…the notes found by a search for the old value", searched(from).some((a) => /[?&]tag=status%3ADoing\b/.test(a.path)));
  const after = await until(async () => {
    const text = (await chip("status").innerText()).replace(/\s+/g, " ").trim();
    return text === "status In progress" ? text : null;
  }, 15_000);
  say("the open note's chip follows", after !== null);

  /* 3 — Settings' Tags */
  stage = "Settings' Tags";
  const tagsPage = page.locator('[data-testid="tags-settings"]');
  await page.locator(".settings-fab").click();
  await page.locator('[data-testid="settings-tags"]').click();
  await tagsPage.waitFor({ timeout: 15_000 });
  const listed = (await tagsPage.locator(".tags-page-row").first().innerText()).replace(/\s+/g, " ").trim();
  from = answered.length;
  await tagsPage.locator('[data-testid="tags-new"]').click();
  await tagsPage.locator('[data-testid="tag-new-name"]').fill("Size");
  await tagsPage.locator('[data-testid="tag-new-values"]').fill("S\nM");
  await tagsPage.locator('[data-testid="tag-new-create"]').click();
  const made = await until(async () => ((await tagsNow()).some((d) => d.name === "Size") ? true : null), 15_000);
  const rows = await until(async () => ((await tagsPage.locator(".tags-page-row").count()) === 2 ? true : null), 15_000);
  say(
    "Settings' Tags lists the workspace's tags with what their values mean, and New tag adds one to the workspace",
    listed === "status Edit Todo In progress Done What each value means." &&
      made &&
      rows &&
      answered.slice(from).some((a) => a.method === "PUT" && a.path === "/api/web/tags" && a.status === 200),
    listed,
  );
  await tagsPage.locator('[data-testid="tags-edit-Size"]').click();
  await tagsPage.locator('[data-testid="tag-edit-delete"]').click();
  await tagsPage.locator('[data-testid="tag-edit-delete-confirm"]').click();
  const gone = await until(
    async () => (!(await tagsNow()).some((d) => d.name === "Size") && (await tagsPage.locator(".tags-page-row").count()) === 1 ? true : null),
    15_000,
  );
  say(
    "Delete takes it out of the workspace's tags, and the page's list follows",
    gone,
    JSON.stringify({ tags: await tagsNow(), rows: await tagsPage.locator(".tags-page-row").count(), error: await tagsPage.locator(".modal-error").allInnerTexts() }),
  );
  await page.keyboard.press("Escape");
  say("nothing was refused by the page's policy, and nothing threw", trouble.length === 0, trouble.join(" | "));

  await other.ask(`/api/web/folder?path=${encodeURIComponent(DIR)}`, { method: "DELETE" });
  await other.ask("/api/web/tags?name=status", { method: "DELETE" });
  await other.close();
  await browser.close();
}

/* ---------- Boards ---------- */

// A folder shown as a board in a browser (src/web/boards.ts): asked first
// about its note with no value, which gets the tag's first and is a card in
// that column before its save has gone; its boards.json written through
// `/api/web/board`, its notes' tags read in one request (`/api/web/tags`)
// and never one per card, a move between columns written to the note and the
// board and shown at once, a write over somebody else's merged by record, and
// *Show as Folder*.
async function driveBoards(name) {
  const say = (what, ok, detail) => step(`${name}, boards: ${what}`, Boolean(ok), detail);
  const browser = await ENGINES[name].launch();
  const context = await browser.newContext({ ignoreHTTPSErrors: true, viewport: { width: 1440, height: 860 } });
  await context.addInitScript(() => Object.defineProperty(navigator, "platform", { get: () => "Win32" }));
  const page = await context.newPage();
  const trouble = [];
  let stage = "starting";
  page.on("console", (m) => {
    if (process.env.DEBUG_DRIVE) console.log(`  [${stage}] console.${m.type()}: ${m.text().slice(0, 200)}`);
    if (/Content Security Policy|Content-Security-Policy|Refused to/i.test(m.text())) trouble.push(`${stage}: ${m.text().slice(0, 200)}`);
  });
  page.on("pageerror", (e) => trouble.push(`${stage}: ${String(e).slice(0, 200)}`));

  const DIR = `Planning in ${name}`;
  const A = `${DIR}/A.md`;
  const B = `${DIR}/B.md`;
  const C = `${DIR}/C.md`;
  const BOARD = `${DIR}/boards.json`;
  const other = await elsewhere(browser);
  const put = async (path, text) =>
    other.ask(`/api/web/doc?path=${encodeURIComponent(path)}`, { method: "PUT", body: JSON.stringify({ md: { text, ifRev: (await storedAt(path))?.rev ?? null } }) });
  await other.ask("/api/web/tags", {
    method: "PUT",
    body: JSON.stringify({ at: "status", tag: { name: "status", values: ["Todo", "Doing", "Done"] } }),
  });
  await put(A, "---\nstatus: Todo\n---\nA.\n");
  await put(B, "---\nstatus: doing\n---\nB.\n");
  await put(C, "No tag.\n");
  await put(`${DIR}/Sub/D.md`, "---\nstatus: Doing\n---\nIn a subfolder.\n");

  const row = (path) => page.locator(`[data-tree-path="${LIBRARY}/${path}"]`);
  const card = (n) => page.locator(`[data-card="${n}"]`);
  const columns = () =>
    page
      .locator('[data-testid="board-col"]')
      .evaluateAll((els) => els.map((el) => [el.getAttribute("aria-label"), [...el.querySelectorAll("[data-card]")].map((c) => c.dataset.card)]));
  const ranks = async () => Object.fromEntries(Object.entries(JSON.parse((await storedAt(BOARD))?.text ?? "{}").cards ?? {}).map(([n, c]) => [n, c.rank]));
  const drag = async (n, to) => {
    const from = await card(n).boundingBox();
    const add = await page.locator(`[data-testid="board-col"][aria-label="${to}"] .board-col-add`).boundingBox();
    await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
    await page.mouse.down();
    await page.mouse.move(from.x + from.width / 2 + 10, from.y + from.height / 2 + 10, { steps: 3 });
    await page.mouse.move(add.x + add.width / 2, add.y - 4, { steps: 12 });
    await sleep(150);
    await page.mouse.move(add.x + add.width / 2, add.y - 3);
    await page.mouse.up();
  };

  await page.goto(`${ORIGIN}/app`);
  await page.locator('[data-testid="web-invite"]').fill(`doklin-invite ${ORIGIN} ${await deviceCode()}`);
  await page.click('[data-testid="web-sign-in"]');
  await row("Home.md").waitFor({ timeout: 60_000 });

  /* 1 — Show as Board…: asked about the note with no value, from one
         request for the folder's tags and no note read; then that note gets
         the tag's first, the file goes through the board route, and the
         board opens with every card in a column of the tag's. */
  stage = "show as board";
  await row(DIR).waitFor({ timeout: 30_000 });
  await row(DIR).click({ button: "right" });
  await page.locator(".tree-context-menu button", { hasText: "Show as Board…" }).click();
  const notes = await Promise.all([A, B, C].map(storedAt));
  const readOf = (calls, files) => calls.filter((a) => a.method === "GET" && files.some((f) => f && a.path.includes(f.fid)));
  const tagsAsked = (calls) => calls.filter((a) => a.method === "GET" && a.path.startsWith("/api/web/tags") && a.status === 200).length;
  let from = answered.length;
  await page.locator('[data-testid="board-tag-pick"]', { hasText: "status" }).click();
  const question = await page.locator('[data-testid="board-fill"]').innerText({ timeout: 30_000 });
  const before = answered.slice(from);
  say(
    "a folder with a note that has no value asks first, from one request for the folder's tags, and writes nothing yet",
    question === `1 note in ${DIR} has no status. It will be set to “Todo”, its first value, so every card has a column. You can move it from there.` &&
      tagsAsked(before) === 1 &&
      readOf(before, notes).length === 0 &&
      !before.some((a) => a.method === "PUT") &&
      (await storedAt(BOARD)) === null &&
      (await storedAt(C))?.text === "No tag.\n",
    `${question} | ${before.map((a) => `${a.method} ${a.path} ${a.status}`).join(" ")}`,
  );
  from = answered.length;
  await page.locator('[data-testid="board-fill-confirm"]').click();
  // A browser sends the note's save a little later (src/web/saving.ts): what
  // the board shows is watched from the moment it opens until the save has
  // gone, and a little after.
  const WANTED = JSON.stringify([["Todo", ["A.md", "C.md"]], ["Doing", ["B.md"]], ["Done", []]]);
  const seen = [];
  const look = async () => {
    const cols = await columns().catch(() => []);
    if (cols.length > 0) seen.push(JSON.stringify(cols));
  };
  const filled = await until(async () => {
    await look();
    return (await storedAt(C))?.text === "---\nstatus: Todo\n---\nNo tag.\n" ? true : null;
  }, 45_000);
  for (let i = 0; i < 8; i += 1) {
    await sleep(250);
    await look();
  }
  const asked = answered.slice(from);
  say(
    "agreed to, the note gets the tag's first value, boards.json is written through the board route and the board opens",
    filled &&
      asked.some((a) => a.method === "PUT" && a.path.startsWith("/api/web/board") && a.status === 200) &&
      (await storedAt(BOARD))?.text === '{\n  "doklin": "boards",\n  "v": 1,\n  "tag": "status",\n  "cards": {}\n}\n',
    asked.map((a) => `${a.method} ${a.path} ${a.status}`).join(" "),
  );
  say(
    "the columns are the list's values and nothing else from the moment the board opens, before the note's save has gone and after: every card is in one, a subfolder's notes are not cards",
    seen.length > 1 && seen.every((cols) => cols === WANTED),
    `${seen.length} looks: ${[...new Set(seen)].join(" then ")}`,
  );
  say(
    "the board's cards' tags are not asked for a card at a time, and no note is read for them but the one that was written",
    tagsAsked(asked) <= 1 && readOf(asked, notes.slice(0, 2)).length === 0,
    asked.filter((a) => a.method === "GET").map((a) => `${a.path} ${a.status}`).join(" "),
  );

  /* 1b — a drag adds no column and takes none: the board a card is lifted
          from is the board it is put down on. */
  stage = "a card lifted";
  {
    const labels = async () => (await columns()).map((c) => c[0]);
    const at = await card("C.md").boundingBox();
    await page.mouse.move(at.x + at.width / 2, at.y + at.height / 2);
    await page.mouse.down();
    await page.mouse.move(at.x + at.width / 2 + 30, at.y + at.height / 2 + 30, { steps: 4 });
    const lifted = (await page.locator(".board.is-dragging").count()) === 1;
    const during = await labels();
    await page.mouse.move(at.x + at.width / 2, at.y + at.height / 2, { steps: 4 });
    await page.mouse.up();
    await sleep(400);
    say(
      "a card lifted changes no column",
      lifted && JSON.stringify(during) === JSON.stringify(["Todo", "Doing", "Done"]) && JSON.stringify(await labels()) === JSON.stringify(["Todo", "Doing", "Done"]),
      JSON.stringify(during),
    );
  }

  /* 2 — a card to another column: the note, then the board. The card stays
         where it was dropped while its note's save waits to go. */
  stage = "a card moved";
  await drag("A.md", "Doing");
  const columnOf = async (n) => (await columns()).find((c) => c[1].includes(n))?.[0];
  const dropped = await until(async () => (await columnOf("A.md")) === "Doing", 5_000);
  const places = new Set();
  const moved = await until(async () => {
    places.add(await columnOf("A.md"));
    const [a, r] = await Promise.all([storedAt(A), ranks()]);
    return a?.text === "---\nstatus: Doing\n---\nA.\n" && r["A.md"] && r["B.md"] ? r : null;
  }, 30_000);
  await sleep(800);
  places.add(await columnOf("A.md"));
  say("a card dragged to another column rewrites its note's tag and ranks the column", moved !== null, JSON.stringify(await ranks()));
  say("the card stays in the column it was dropped in while its note's save waits to go, and after", dropped && [...places].join() === "Doing", JSON.stringify([...places]));

  /* 3 — somebody else wrote the board meanwhile: the write is merged. */
  stage = "a write over somebody else's";
  const theirs = JSON.parse((await storedAt(BOARD)).text);
  theirs.cards["C.md"] = { rank: "a5" };
  const now = await storedAt(BOARD);
  const wrote = await other.ask(`/api/web/board?space=&path=${encodeURIComponent(DIR)}`, {
    method: "PUT",
    body: JSON.stringify({ text: JSON.stringify(theirs, null, 2) + "\n", ifRev: now.rev }),
  });
  from = answered.length;
  await drag("A.md", "Done");
  const merged = await until(async () => {
    const r = await ranks();
    return r["C.md"] === "a5" && (await storedAt(A))?.text.includes("status: Done") ? r : null;
  }, 30_000);
  say(
    "a board write over one somebody else made is merged by record: both changes stay",
    wrote.status === 200 && merged !== null,
    `${wrote.status} ${JSON.stringify(await ranks())} ${answered.slice(from).map((a) => `${a.method} ${a.path} ${a.status}`).join(" ")}`,
  );

  /* 4 — Show as Folder. */
  stage = "show as folder";
  await page.locator('[data-testid="board-show-folder"]').click();
  const gone = await until(async () => ((await storedAt(BOARD)) === null ? true : null), 30_000);
  say("Show as Folder deletes boards.json and closes the board", gone && (await page.locator('[data-testid="board"]').count()) === 0);
  say("nothing was refused by the page's policy, and nothing threw", trouble.length === 0, trouble.join(" | "));

  await other.ask(`/api/web/folder?path=${encodeURIComponent(DIR)}`, { method: "DELETE" });
  await other.ask("/api/web/tags?name=status", { method: "DELETE" });
  await other.close();
  await browser.close();
}

/* ---------- What a browser keeps, and stops keeping ---------- */

/** Over plain http, where Chromium caches as it does on a real domain (and
 *  takes a Secure cookie, localhost being what it is). */
async function driveCache() {
  const say = (what, ok, detail) => step(`chromium, cache: ${what}`, ok, detail);
  const browser = await chromium.launch();
  const context = await browser.newContext();
  const page = await context.newPage();
  await page.goto(`${PLAIN}/robots.txt`);
  const ask = (path, init = {}) =>
    page.evaluate(
      async ([path, init]) => {
        const res = await fetch(path, { ...init, headers: { "content-type": "application/json", "x-doklin-device": "d-drive-cache" } });
        const text = await res.text();
        return { status: res.status, text };
      },
      [path, init],
    );
  const reached = (path) => answered.filter((a) => a.path === path).length;

  const signed = await ask("/api/web/session", {
    method: "POST",
    body: JSON.stringify({ code: await deviceCode(), deviceId: "d-drive-cache", deviceName: "chromium, cache" }),
  });
  const { id: fid, hash } = JSON.parse((await ask("/api/files?since=0")).text).files.find((row) => row.gone === undefined);
  const blob = `/api/blobs/${fid}/${hash}`;
  const before = reached(blob);
  const first = await ask(blob);
  const second = await ask(blob);
  say(
    "a stored copy is read once and answered from the browser after",
    signed.status === 201 && first.status === 200 && second.text === first.text && reached(blob) === before + 1,
    `${reached(blob) - before} request(s) for two reads`,
  );

  // The Drive's files, opened in the app: each once, and then again.
  const { id: wsId } = (await (await owner("/api/meta")).json()).workspace;
  const files = [
    { file: await driveFile("kept.svg", Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 40 20"><rect width="40" height="20" fill="teal"/></svg>')), shown: '.dv-layer[alt="kept.svg"]:not(.is-waiting)' },
    { file: await driveFile("kept.html", Buffer.from("<!doctype html><title>Kept</title><h1>Kept</h1>")), shown: '[data-testid="dv-html"]', within: "h1" },
    { file: await driveFile("kept.pdf", pdfOf(3_000_000)), shown: ".dv canvas" },
    { file: await driveFile("kept.wav", wavOf(60)), shown: ".dv audio", plays: true },
  ];
  /** What a file's opening asked of the worker: links made to it, and its bytes. */
  const askedFor = (file, from) =>
    answered.slice(from).filter((a) => (a.method === "POST" && a.path.endsWith(`/files/${file.id}/links`)) || (a.path.startsWith("/api/drive/open/") && a.path.includes(`/${file.name}`)) || a.path.includes(`/files/${file.id}/bytes`));
  /** Open `one` by its link in a page of its own, as a tab or a reload does. */
  const openIn = async (tab, one) => {
    const from = answered.length;
    await tab.goto("about:blank");
    await tab.goto(`${PLAIN}/app#w=${wsId}&f=${one.file.id}`);
    await tab.locator(one.shown).first().waitFor({ state: one.plays ? "attached" : "visible", timeout: 60_000 });
    if (one.plays) await tab.waitForFunction((sel) => (document.querySelector(sel)?.readyState ?? 0) >= 4, one.shown, { timeout: 30_000 });
    if (one.within) await tab.frameLocator(one.shown).locator(one.within).waitFor({ timeout: 30_000 });
    await tab.waitForTimeout(500);
    return askedFor(one.file, from);
  };
  const linksHeld = () => page.evaluate(() => Object.values(JSON.parse(localStorage.getItem("doklin:web:view-links") ?? "{}")).map((held) => held.url));
  for (const one of files) {
    const opened = await openIn(page, one);
    const again = await openIn(page, one);
    const tab = await context.newPage();
    const elsewhere = await openIn(tab, one);
    await tab.close();
    say(
      `${one.file.name} is downloaded when it is opened, and not when it is opened again, here or in another tab`,
      opened.length > 0 && again.length === 0 && elsewhere.length === 0,
      `${opened.length}, then ${again.length}, then ${elsewhere.length} request(s)`,
    );
  }
  const [link] = await linksHeld();
  const askedOf = reached(new URL(link).pathname);

  await page.goto(`${PLAIN}/robots.txt`);
  const out = await ask("/api/auth/session", { method: "DELETE" });
  await page.waitForTimeout(300);
  await ask(new URL(link).pathname);
  say("signing out forgets the links to them, and what was kept of them", (await linksHeld()).length === 0 && reached(new URL(link).pathname) === askedOf + 1, `${(await linksHeld()).length} link(s), ${reached(new URL(link).pathname) - askedOf} request(s)`);
  const after = await ask(blob);
  say(
    "after signing out the copy is asked of the worker again, and refused",
    out.status === 204 && after.status === 401 && reached(blob) === before + 2,
    `${after.status}, ${reached(blob) - before} request(s) in all`,
  );
  await browser.close();
}

/* ---------- Linked from ---------- */

// The notes that link to a document, in a browser (`linkersOf`,
// src/web/backend.ts): asked of the worker's index, kept while the page
// knows of no change to the workspace's files, and asked again when
// somebody else's change arrives or a note this page sent has other links.
async function driveLinks(name) {
  const say = (what, ok, detail) => step(`${name}, links: ${what}`, Boolean(ok), detail);
  const browser = await ENGINES[name].launch();
  const context = await browser.newContext({ ignoreHTTPSErrors: true, viewport: { width: 1280, height: 800 } });
  await context.addInitScript(() => Object.defineProperty(navigator, "platform", { get: () => "Win32" }));
  const page = await context.newPage();
  const trouble = [];
  let stage = "starting";
  page.on("console", (m) => {
    if (process.env.DEBUG_DRIVE) console.log(`  [${stage}] console.${m.type()}: ${m.text().slice(0, 200)}`);
    if (/Content Security Policy|Content-Security-Policy|Refused to/i.test(m.text())) trouble.push(`${stage}: ${m.text().slice(0, 200)}`);
  });
  page.on("pageerror", (e) => trouble.push(`${stage}: ${String(e).slice(0, 200)}`));

  // A folder of this engine's own.
  const DIR = `Links in ${name}`;
  const TARGET = `${DIR}/Target.md`;
  const ONE = `${DIR}/One.md`;
  const TWO = `${DIR}/Deep/Two.md`;
  const THREE = `${DIR}/Three.md`;
  const other = await elsewhere(browser);
  const put = async (path, text) =>
    other.ask(`/api/web/doc?path=${encodeURIComponent(path)}`, { method: "PUT", body: JSON.stringify({ md: { text, ifRev: (await storedAt(path))?.rev ?? null } }) });
  await put(TARGET, "# Target\n\nWhat the others point at.\n");
  await put(ONE, "# One\n\nSee [the target](./Target.md).\n");
  await put(TWO, "# Two\n\nSee [the target](../Target.md) as well.\n");

  const row = (path) => page.locator(`[data-tree-path="${LIBRARY}/${path}"]`);
  const pane = () => page.locator(".editor-pane.is-focused");
  const list = () => pane().locator('[data-testid="linked-from"]');
  const names = () => list().locator(".doc-linked-from-row .name").evaluateAll((els) => els.map((el) => el.innerText).join(","));
  const listed = (want, ms = 30_000) => until(async () => ((await names()) === want ? true : null), ms);
  const linksAsked = (from) => answered.slice(from).filter((a) => a.method === "GET" && a.path.startsWith("/api/web/links"));

  await page.goto(`${ORIGIN}/app`);
  await page.locator('[data-testid="web-invite"]').fill(`doklin-invite ${ORIGIN} ${await deviceCode()}`);
  await page.click('[data-testid="web-sign-in"]');
  await row("Home.md").waitFor({ timeout: 60_000 });

  /* 1 — listed, and asked once */
  stage = "listed";
  let from = answered.length;
  await row(DIR).click();
  await row(TARGET).click();
  const first = await listed("One,Two");
  const where = first ? await list().locator(".doc-linked-from-row .where").evaluateAll((els) => els.map((el) => el.innerText).join(",")) : "";
  say(
    "the notes that link to a document are listed at its end, each with its folder, as the worker's index has them",
    first && where === `${DIR},${DIR}/Deep` && linksAsked(from).some((a) => a.status === 200 && a.path.includes(`path=${encodeURIComponent(TARGET)}`)),
    `${await names()} (${where}) ${linksAsked(from).map((a) => `${a.status} ${a.path}`).join(" ")}`,
  );
  from = answered.length;
  await row(ONE).click();
  await pane().locator(".ProseMirror h1", { hasText: "One" }).waitFor({ timeout: 20_000 });
  await row(TARGET).click();
  const again = await listed("One,Two");
  say(
    "going to another note and back asks the worker nothing more about it",
    again && !linksAsked(from).some((a) => a.path.includes(`path=${encodeURIComponent(TARGET)}`)),
    linksAsked(from).map((a) => a.path).join(" "),
  );

  /* 2 — somebody else's note */
  stage = "somebody else's note";
  await put(THREE, "# Three\n\nAnd [the target](./Target.md) from here.\n");
  say("a note somebody else writes that links to it is on the list by itself", await listed("One,Three,Two", 60_000), await names());

  /* 3 — a note saved here without its link */
  stage = "saved without its link";
  await row(ONE).click();
  await pane().locator(".ProseMirror h1", { hasText: "One" }).waitFor({ timeout: 20_000 });
  from = answered.length;
  await pane().locator(".ProseMirror p").first().click();
  await page.keyboard.press("Control+A");
  await page.keyboard.type("Nothing points anywhere now.");
  const sent = await until(async () => ((await storedAt(ONE))?.text.includes("Nothing points anywhere now.") ? true : null), 30_000);
  const quiet = linksAsked(from).filter((a) => a.path.includes(`path=${encodeURIComponent(TARGET)}`)).length === 0;
  await row(TARGET).click();
  say(
    "a note this page saves without its link is off the list once the save is sent",
    sent && (await listed("Three,Two")),
    await names(),
  );
  say("…and nothing was asked about the document while it was not shown", quiet);

  /* 4 — renamed here: the worker writes the links around it */
  stage = "renamed here";
  const GOAL = `${DIR}/Goal.md`;
  const AIM = `${DIR}/Aim.md`;
  const last = async (path) => (await storedAt(path))?.text.trim().split("\n").at(-1);
  const renameTo = async (path, name) => {
    await row(path).click({ button: "right" });
    await page.locator(".sidebar-menu-item").filter({ hasText: /^Rename…$/ }).click();
    await page.locator(".tree-create-input").fill(name);
    await page.keyboard.press("Enter");
  };
  // What this page sends for Three itself.
  const sentForThree = () => answered.slice(from).filter((a) => a.method === "PUT" && a.path.includes(encodeURIComponent("Three.md")));
  await row(THREE).click();
  await pane().locator(".ProseMirror h1", { hasText: "Three" }).waitFor({ timeout: 20_000 });
  // Three was written by somebody's request, so its link has no record:
  // the editor holds it by the document its path leads to all the same.
  await pane().locator(".ProseMirror").evaluate((el) => el.setAttribute("data-drive-mounted", "1"));
  const sameEditor = async () => (await pane().locator(".ProseMirror[data-drive-mounted]").count()) === 1;
  from = answered.length;
  await renameTo(TARGET, "Goal.md");
  await row(GOAL).waitFor({ timeout: 30_000 });
  const moves = answered.slice(from).filter((a) => a.method === "POST" && a.path.startsWith("/api/web/move"));
  const written = await until(
    async () => ((await storedAt(TWO))?.text.includes("](../Goal.md)") && (await storedAt(THREE))?.text.includes("](Goal.md)") ? true : null),
    30_000,
  );
  say(
    "a rename here has the notes that link to it written where it is now, a note in another folder and the one on screen",
    written && moves.some((a) => a.status === 200),
    `${await last(TWO)} | ${await last(THREE)} | ${moves.map((a) => a.status).join(",")}`,
  );
  const shown = await until(async () => ((await pane().locator('.ProseMirror a[href="Goal.md"]').count()) === 1 ? true : null), 15_000);
  // Long enough for a save the page would make of its own to have gone.
  await page.waitForTimeout(4_000);
  say(
    "the note on screen shows its link there, in the editor it was in, and the page writes nothing of its own",
    shown && (await sameEditor()) && sentForThree().length === 0 && (await page.locator(".conflict-banner").count()) === 0,
    `shown ${Boolean(shown)}, same editor ${await sameEditor()}, sent ${sentForThree().length}, banners ${await page.locator(".conflict-banner").count()}`,
  );
  // Renamed again and typed into at once, before the page has read what
  // the worker wrote: what is on the worker reads in as the note the editor
  // holds (`readsAs`, src/linkMark.ts), so the typing is saved over it.
  from = answered.length;
  await renameTo(GOAL, "Aim.md");
  await row(AIM).waitFor({ timeout: 30_000 });
  await pane().locator(".ProseMirror p").last().click();
  await page.keyboard.press("End");
  await page.keyboard.type(" Typed after the rename.");
  const kept = await until(async () => {
    const text = (await storedAt(THREE))?.text ?? "";
    return text.includes("Typed after the rename.") && text.includes("](Aim.md)") ? true : null;
  }, 30_000);
  say(
    "what is typed into it right after another rename is saved with its link as written: no conflict, no copy, nothing read in again",
    kept && (await sameEditor()) && (await page.locator(".conflict-banner").count()) === 0 && !(await storedAt(`${DIR}/Three (conflict).md`)),
    `${await last(THREE)} | same editor ${await sameEditor()}, banners ${await page.locator(".conflict-banner").count()}`,
  );
  const records = (await storedAt(`${DIR}/Three.meta.jsonl`))?.text ?? "";
  say("and its link's record is the renamed document's", records.includes('"id":"Aim.md"') && records.includes(`"file":"${(await storedAt(AIM))?.fid}"`), records.trim());
  await row(AIM).click();
  say("and the renamed document lists them still", await listed("Three,Two"), await names());
  say("nothing was refused by the page's policy, and nothing threw", trouble.length === 0, trouble.join(" | "));

  await other.ask(`/api/web/folder?path=${encodeURIComponent(DIR)}`, { method: "DELETE" });
  await other.close();
  await browser.close();
}

/* ---------- Integrations ---------- */

/** What Fireflies says when a meeting is ready, to `url`, signed with `secret`. */
async function meetingReady(url, secret, meeting) {
  const body = JSON.stringify({ event: "meeting.summarized", timestamp: Date.now(), meeting_id: meeting });
  const res = await fetch(`http://localhost:${WORKER_PORT}${new URL(url).pathname}`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-hub-signature": `sha256=${createHmac("sha256", secret).update(body).digest("hex")}` },
    body,
  });
  return res.status;
}

// Fireflies and Granola connected from a browser, with the worker's own
// answers and serve-worker.mjs standing in for both. What the pages do with every
// answer there is, drive-integrations.mjs holds.
async function driveIntegrations(name) {
  const say = (what, ok, detail) => step(`${name}, integrations: ${what}`, Boolean(ok), detail);
  const browser = await ENGINES[name].launch();
  const trouble = [];
  const her = await signedIn(browser, trouble)("the owner");
  await her.signIn(`doklin-invite ${ORIGIN} ${await deviceCode()}`);
  const { page, at, text } = her;
  const shows = (id, ms = 20_000) => at(id).waitFor({ timeout: ms }).then(() => true, () => false);
  const FOLDER = `Meetings in ${name}`;
  const openService = async (service) => {
    await page.locator(".settings-fab").click();
    await at("settings-cloud").click();
    await at("cloud-page-integrations").click();
    await at(`integration-open-${service}`).click();
  };

  /* 1 — the key */
  await openService("fireflies");
  await at("integration-connect").click();
  await at("integration-key").fill("not-a-key-it-knows");
  await at("integration-key-save").click();
  const refused = (await shows("integration-key-error")) ? await text("integration-key-error") : "";
  await at("integration-key").fill("harness-fireflies-key");
  await at("integration-key-save").click();
  say("a key Fireflies does not know is refused in words, and its own is taken", refused.includes("Fireflies") && (await shows("integration-step-folder")), refused);

  /* 2 — a folder nobody made yet */
  await at("folder-find").fill(FOLDER);
  await at("folders").locator("li button", { hasText: `My files / ${FOLDER}` }).first().click();
  const isPrivate = await at("integration-private").getAttribute("aria-checked");
  await at("integration-folder-save").click();
  say("a new folder of My files is chosen, with private meetings off", isPrivate === "false" && (await shows("integration-step-webhook")), isPrivate);

  /* 3 — the webhook: one signed with another secret, then Fireflies' own */
  await until(async () => ((await at("integration-url").inputValue()) !== "" ? true : null));
  const url = await at("integration-url").inputValue();
  await at("integration-copy-secret").click();
  const secret = await until(() => her.copied());
  const wrong = await meetingReady(url, "another secret", `HARNESS${name}`);
  const said = await until(async () => ((await text("integration-waiting")).includes("signed with another secret") ? true : null));
  const right = await meetingReady(url, secret, `HARNESS${name}`);
  const connected = await shows("integration-recent", 30_000);
  const came = await until(async () => ((await text("integration-recent")).includes("Weekly sync") ? true : null));
  say(
    "a call signed with another secret is refused and said; Fireflies' own finishes the steps by itself, and the meeting is listed",
    new URL(url).origin === ORIGIN && wrong === 401 && said && right === 200 && connected && came && (await text("integration-badge")) === "Connected",
    `${url} ${wrong} ${right}`,
  );

  /* 4 — the meeting, as a note */
  const open = at("integration-item-open").first();
  const words = () => page.evaluate(() => document.querySelector(".editor-pane.is-focused .ProseMirror")?.innerText ?? "");
  await open.click();
  const opened = await until(async () => ((await words()).includes("The launch is on the 4th.") ? true : null), 30_000);
  const shown = await words();
  say("Open closes the window and opens the note, with its summary, action items and transcript", opened && ["Summary", "Action items", "Transcript"].every((part) => shown.includes(part)), shown.slice(0, 120));

  /* 5 — the settings, kept by the worker */
  await openService("fireflies");
  await at("integration-private").click();
  await until(async () => ((await at("integration-private").getAttribute("aria-checked")) === "true" ? true : null));
  await at("integration-folder-change").click();
  await at("folder-find").fill("Projects");
  await at("folders").locator("li button", { hasText: "Library / Projects" }).first().click();
  await until(async () => ((await text("integration-folder")).includes("Library / Projects") ? true : null));
  await page.reload();
  await page.locator(`[data-tree-path="${LIBRARY}/Home.md"]`).waitFor({ timeout: 60_000 });
  await openService("fireflies");
  await shows("integration-folder");
  const kept = `${await text("integration-folder")}, private meetings ${await at("integration-private").getAttribute("aria-checked")}`;
  say("another folder and private meetings are there after the page is loaded again", kept.includes("Library / Projects") && kept.endsWith("true"), kept);

  /* 6 — disconnected */
  await at("integration-disconnect").click();
  await at("integration-leave-yes").click();
  const ended = await shows("integration-about");
  const after = await meetingReady(url, secret, `HARNESS${name}AFTER`);
  say("Disconnect shows Fireflies as before it was connected, and its address answers no more", ended && after === 404, String(after));

  /* 7 — Granola, signed in to in a tab of its own */
  const has = (title) => fetch(`http://localhost:${WORKER_PORT}/__granola/meetings`, { method: "POST", body: JSON.stringify([title]) });
  /** Granola's page, which `from` opens, gone through as far as the domain's. */
  const signIn = async (from, answer) => {
    const [tab] = await Promise.all([page.context().waitForEvent("page"), at(from).click()]);
    await tab.getByRole("link", { name: answer, exact: true }).click();
    await tab.locator("h1").waitFor();
    return tab;
  };
  const listed = (title, ms) => until(async () => ((await text("integration-recent")).includes(title) ? true : null), ms);
  await at("integration-back").click();
  await at("integration-go-granola").click();
  const no = await signIn("integration-sign-in", "Don’t allow");
  const nothing = await no.locator("body").innerText();
  await no.close();
  say("no on Granola's page connects nothing, in words", nothing.includes("Nothing was connected") && (await shows("integration-signing-in")), nothing);
  const yes = await signIn("integration-sign-in", "Allow");
  const whose = await yes.locator("body").innerText();
  const early = await at("integration-step-folder").isVisible();
  await yes.getByRole("button", { name: "Connect" }).click();
  await yes.getByRole("heading", { name: "Granola is connected" }).waitFor();
  await yes.close();
  const next = await shows("integration-step-folder");
  say("the page Granola goes back to says whose Doklin it is, and its button alone connects: the app goes on by itself", whose.includes("Sherin’s Doklin") && !early && next, whose);
  await at("folder-find").fill(FOLDER);
  await at("folders").locator("li button", { hasText: `My files / ${FOLDER}` }).first().click();
  await at("integration-folder-save").click();
  await shows("integration-check");
  await has(`Pricing ${name}`);
  await at("integration-check").click();
  const priced = await listed(`Pricing ${name}`);
  say("Check now brings in what Granola has written up since", priced && (await text("integration-badge")) === "Connected", await text("integration-recent"));
  await at("integration-only-change").click();
  await at("integration-only-folders").getByLabel("Sales").click();
  await at("integration-every").selectOption("60");
  const limited = await until(async () => ((await text("integration-only")).includes("Sales") && (await at("integration-every").inputValue()) === "60" ? true : null));
  await at("integration-only-folders").getByLabel("All meetings").click();
  await until(async () => ((await text("integration-only")).includes("All meetings") ? true : null));
  say("how often, and the folders there, are the person's to choose", limited, await text("integration-only"));

  /* 8 — signed out at Granola, and in again */
  await fetch(`http://localhost:${WORKER_PORT}/__granola/sign-out`, { method: "POST" });
  await has(`Hiring ${name}`);
  await at("integration-check").click();
  const told = (await shows("integration-trouble")) ? await text("integration-trouble") : "";
  const again = await signIn("integration-fix", "Allow");
  await again.getByRole("button", { name: "Connect" }).click();
  await again.getByRole("heading", { name: "Granola is connected" }).waitFor();
  await again.close();
  const hired = await listed(`Hiring ${name}`);
  say("signed out there, the page says so; signing in again brings in what came meanwhile", told.includes("signed you out") && hired && (await text("integration-badge")) === "Connected", told);

  /* 9 — an API key instead */
  /** Granola's calls about a meeting it has now written up: what each was answered. */
  const calls = async (title) => (await fetch(`http://localhost:${WORKER_PORT}/__granola/calls`, { method: "POST", body: JSON.stringify([title]) })).json();
  const uncalled = await calls(`Roadmap ${name}`);
  await at("integration-use-key").click();
  await at("integration-key").fill("not-a-key-it-knows");
  await at("integration-key-save").click();
  const unknown = (await shows("integration-key-error")) ? await text("integration-key-error") : "";
  await at("integration-key").fill("harness-granola-key");
  await at("integration-key-save").click();
  const keyed = await shows("integration-update-key");
  const webhook = await text("integration-webhook");
  const asked = await at("integration-checks").count();
  const gap = await listed(`Roadmap ${name}`);
  // The page stays open: what arrives is there by itself.
  const answers = await calls(`Budget ${name}`);
  const called = await listed(`Budget ${name}`, 40_000);
  say(
    "an API key takes over from the sign-in, with nothing to copy and nothing to check; what was ready before it comes in, and Granola calls about the next meeting, once",
    uncalled.length === 0 && gap && unknown.includes("Granola") && keyed && webhook.includes("Doklin made it") && asked === 0 && answers.join() === "200" && called && (await text("integration-badge")) === "Connected",
    JSON.stringify({ uncalled, gap, unknown, keyed, webhook, asked, answers, called }),
  );
  await open.click();
  const spoken = await until(async () => ((await words()).includes("The budget is approved.") ? true : null), 30_000);
  say("and its note has the transcript", spoken, (await words()).slice(0, 120));
  await openService("granola");
  await at("integration-disconnect").click();
  await at("integration-leave-yes").click();
  const left = await shows("integration-about");
  const silent = await calls(`Offsite ${name}`);
  say("Disconnect shows Granola as before it was connected, and takes its webhook back", left && silent.length === 0, JSON.stringify(silent));
  say("nothing was refused by the page's policy, and nothing threw", trouble.length === 0, trouble.join(" | "));
  await browser.close();
}

/* ---------- The agents Doklin calls ---------- */

const harness = async (path, json) =>
  (await fetch(`http://localhost:${WORKER_PORT}${path}`, json === undefined ? {} : { method: "POST", body: JSON.stringify(json) })).json();
/** The worker's clock, `minutes` on, and its timer run. */
const later = (minutes) => harness("/__later", { minutes });

// An agent called from a browser, with the worker's own answers. What the
// pages and the line under a tag do with every answer there is,
// drive-webhooks.mjs holds.
async function driveWebhooks(name) {
  const say = (what, ok, detail) => step(`${name}, webhooks: ${what}`, Boolean(ok), detail);
  const browser = await ENGINES[name].launch();
  const trouble = [];
  const her = await signedIn(browser, trouble)("the owner");
  await her.signIn(`doklin-invite ${ORIGIN} ${await deviceCode()}`);
  const { page, at, text } = her;
  const shows = (id, ms = 20_000) => at(id).first().waitFor({ timeout: ms }).then(() => true, () => false);
  const NAME = `Scout in ${name}`;
  const { agent } = await (
    await owner("/api/auth/agents", {
      method: "POST",
      json: { name: NAME, scopes: ["read", "comment", "edit"], codeHash: createHash("sha256").update(NAME).digest("hex"), expiresAt: Date.now() + 3_600_000 },
    })
  ).json();
  const bot = await harness("/__bot");
  const calls = async () => (await harness("/__bot")).calls.slice(bot.calls.length);

  /* 1 — set up: a login of its own, a refused key, a test call */
  await her.show("agents");
  await at(`agent-${agent.id}`).click();
  await at("agent-webhook").click();
  await at("webhook-service-claude").click();
  await at("webhook-login-make").click();
  await shows("webhook-login");
  const login = await at("webhook-login").inputValue();
  /** The agent's own calls, as `doklin` makes them: a note's text, or JSON. */
  const as = (path, body, method = "POST") =>
    fetch(`http://localhost:${WORKER_PORT}${path}`, {
      ...(body === undefined ? {} : { method, body: typeof body === "string" ? body : JSON.stringify(body) }),
      headers: { authorization: `Bearer ${login.split("@")[0]}`, "content-type": typeof body === "string" ? "text/markdown" : "application/json" },
    });
  const me = await (await as("/api/agent/me")).json().catch(() => null);
  say("a login to keep is made on the page, for this domain, and the agent works with it", login.endsWith(`@localhost:${PORT}`) && me?.agent?.id === agent.id, JSON.stringify(me).slice(0, 160));
  await at("webhook-again-1").click();
  await at("webhook-service-grok").click();
  await at("webhook-next").click();
  await at("webhook-url").fill(bot.url);
  await at("webhook-key").fill("not-its-key");
  await at("webhook-save").click();
  const refused = (await shows("webhook-line-error")) ? await text("webhook-line-error") : "";
  await at("webhook-key").fill(bot.key);
  await at("webhook-save").click();
  const taken = await shows("webhook-taken");
  say("a key the bot refuses is said, and its own is taken by a test call", refused.startsWith("Grok Bot refused the key") && taken && (await calls()).map((c) => c.event).join() === "test", refused);

  /* 2 — a folder */
  await at("webhook-add-folder").click();
  await at("folder-find").fill("Projects");
  await at("folders").locator("li button", { hasText: "Library / Projects" }).first().click();
  await shows("webhook-added-line");
  const counted = await until(async () => /in the last 30 days/.exec(await text("webhook-added-line"))?.input ?? null);
  await at("webhook-kind-changed").check();
  await at("webhook-folder-save").click();
  const listed = (await shows("webhook-folder")) ? await text("webhook-folder") : "";
  say("a folder of Library is one it is called about", listed.includes("Library / Projects") && counted, `${counted} ${listed}`);
  await page.locator(".cloud-modal .modal-close").click();

  /* 3 — tagged in a comment */
  const line = () => at("comment-tag-line").allInnerTexts();
  const reply = async (words) => {
    const box = page.locator(".comment-reply-composer textarea").first();
    await box.click();
    await page.keyboard.type("@Scout");
    await until(async () => (await page.locator('.doc-mention-menu.for-comment [data-kind="agent"].selected').count()) === 1);
    await page.keyboard.press("Enter");
    await page.keyboard.type(words);
    await page.keyboard.press("Enter");
  };
  await page.locator(`[data-tree-path="${LIBRARY}/Comments.md"]`).click();
  await page.getByText("Say it plainer.").first().waitFor({ timeout: 30_000 });
  await page.locator(".comment-card").first().click();
  await reply("make it one line.");
  const sent = await until(async () => ((await line()).some((l) => l.startsWith(`Sent to ${NAME}`)) ? true : null), 30_000);
  const call = (await calls()).at(-1);
  const note = await storedAt("Comments.md");
  const sidecar = await storedAt("Comments.meta.jsonl");
  say(
    "a tag calls it: the comment, the path, a link and the thread, and nothing the note says",
    sent &&
      call?.event === "tagged" &&
      call.comment === `@${NAME} make it one line.` &&
      call.path === "Library/Comments" &&
      call.thread === "plain1" &&
      call.text.includes(`doklin reply "${call.link}" plain1`) &&
      sidecar.text.includes(call.comment) &&
      !note.text.split("\n").some((l) => l.length > 20 && call.text.includes(l)),
    JSON.stringify(call).slice(0, 300),
  );

  /* 4 — its answer */
  const answer = await as("/api/agent/comments", { path: call?.path, thread: call?.thread, body: "It is one line now." });
  const said = await until(async () => ((await page.locator(".comment-entry").last().innerText()).includes("It is one line now.") ? true : null), 40_000);
  const entry = (await page.locator(".comment-entry").last().innerText()).replace(/\s+/g, " ");
  await page.keyboard.press("Escape");
  await at("bell").click();
  const told = await until(async () => ((await at("notification").allInnerTexts()).find((n) => n.includes(NAME)) ?? null), 40_000);
  await page.locator('[data-testid="notifications"] [title="Back to files"]').click();
  say(
    "its answer comes by itself, marked as an agent's, and its person is told",
    answer.status === 200 && said && entry.includes(`${NAME} Agent`) && (await line()).length === 0 && Boolean(told),
    `${answer.status} ${entry} | ${told}`,
  );

  /* 5 — nothing answers */
  await harness("/__bot", { answers: false });
  await page.locator(".comment-card").first().click();
  await reply("and the title?");
  const down = await until(async () => ((await line()).some((l) => l.startsWith(`Couldn’t reach ${NAME}`)) ? true : null), 30_000);
  await harness("/__bot", { answers: true });
  await later(6);
  await at("comment-tag-act").first().click();
  const reached = await until(async () => ((await line()).some((l) => l.startsWith(`Sent to ${NAME}`)) ? true : null), 30_000);
  const again = (await calls()).filter((c) => c.comment === `@${NAME} and the title?`);
  say("one nothing answers says so, goes by itself once something does, and goes once", down && reached && again.length === 1, `${again.length} calls`);

  /* 6 — notes: written by its person, by an agent, only opened */
  await later(6);
  const heard = (await calls()).length;
  await page.locator(`[data-tree-path="${LIBRARY}/Projects"]`).click();
  for (const [note, says] of [["plan", "The plan"], ["status", "Status"]]) {
    await page.locator(`[data-tree-path="${LIBRARY}/Projects/${note}.md"]`).click();
    await page.locator(".editor-pane.is-focused .ProseMirror h1", { hasText: says }).waitFor({ timeout: 30_000 });
  }
  // At its first words: its middle is a link.
  await page.locator(".editor-pane.is-focused .ProseMirror p").last().click({ position: { x: 6, y: 8 } });
  await page.keyboard.press("End");
  const from = answered.length;
  await page.keyboard.type(` Seen in ${name}.`);
  const saved = await until(() => answered.slice(from).find((a) => a.parts?.includes("md") && a.status === 200), 20_000);
  const put = await as(`/api/agent/doc?path=${encodeURIComponent(`Library/Projects/By ${name}`)}`, "# By the agent\n", "PUT");
  await later(2);
  const early = (await calls()).slice(heard);
  await later(6);
  const files = (await calls()).slice(heard);
  say(
    "a note its person wrote is told once five minutes have gone by, and what the agent wrote and what was only opened are not",
    put.ok &&
      early.length === 0 &&
      files.length === 1 &&
      files[0].event === "files" &&
      JSON.stringify(files[0].files.map((f) => [f.change, f.path])) === JSON.stringify([["changed", "Library/Projects/status"]]) &&
      !files[0].text.includes(`Seen in ${name}`),
    `${saved ? saved.path : "not saved"}, ${put.status}, ${early.length} early, ${JSON.stringify(files).slice(0, 300)}`,
  );
  await her.show("agents");
  await at(`agent-${agent.id}`).click();
  await at("agent-webhook").click();
  await shows("webhook-recent");
  const recent = await at("webhook-call").allInnerTexts();
  say("the page lists what was sent", recent.length >= 3 && recent[0].startsWith("1 file changed in Library / Projects") && recent[1].startsWith("Tagged in Comments"), JSON.stringify(recent));

  /* 7 — removed */
  await at("webhook-remove").click();
  await at("webhook-leave-yes").click();
  const none = await shows("webhook-step-1");
  await page.locator(".cloud-modal .modal-close").click();
  const refusedTag = await owner(`/api/auth/agents/${agent.id}/tags`, { method: "POST", json: { space: "", file: note.fid, thread: "plain1", comment: 1, said: "x" } });
  say("removed, nothing calls it", none && refusedTag.status === 409, String(refusedTag.status));
  say("nothing was refused by the page's policy, and nothing threw", trouble.length === 0, trouble.join(" | "));
  await browser.close();
}

/** A note's versions, and going back to one. */
async function driveHistory(name) {
  const say = (what, ok, detail) => step(`${name}, history: ${what}`, Boolean(ok), detail);
  const browser = await ENGINES[name].launch();
  const trouble = [];
  const her = await signedIn(browser, trouble)("the owner");
  const { page, at, text } = her;

  // A note the owner wrote, and an agent wrote over.
  const DIR = `History in ${name}`;
  const PLAN = `${DIR}/Plan.md`;
  const AGENT = `Scout of ${name}`;
  const code = Array.from({ length: 20 }, () => CROCKFORD[Math.floor(Math.random() * 32)]).join("");
  const MINE = "We open on Monday with twelve teams.\n\nThe risks are small.\n";
  const THEIRS = "We open on Friday with twelve teams.\n\nCall the press.\n";
  const made = await (
    await owner("/api/auth/agents", {
      method: "POST",
      json: { name: AGENT, scopes: ["read", "edit"], codeHash: createHash("sha256").update(code).digest("hex"), expiresAt: Date.now() + 3_600_000 },
    })
  ).json();
  const login = await (
    await fetch(`http://localhost:${WORKER_PORT}/api/agent/login`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ code: `dkla-${code.match(/.{5}/g).join("-")}`, host: "a box" }),
    })
  ).json();
  const AT = `/api/agent/doc?path=${encodeURIComponent(`Library/${DIR}/Plan`)}`;
  const write = (token, body, rev) =>
    fetch(`http://localhost:${WORKER_PORT}${AT}`, {
      method: "PUT",
      body,
      headers: { authorization: `Bearer ${token}`, "content-type": "text/markdown", "if-rev": String(rev) },
    });

  const other = await elsewhere(browser);
  const first = await other.ask(`/api/web/doc?path=${encodeURIComponent(PLAN)}`, { method: "PUT", body: JSON.stringify({ md: { text: MINE, ifRev: null } }) });
  const before = await storedAt(PLAN);
  const over = await write(login.token, THEIRS, before?.rev);
  say("a note one person wrote and an agent wrote over is there to go back on", first.status === 200 && made.agent && over.ok, `${first.status}, ${over.status}`);

  await her.signIn(`doklin-invite ${ORIGIN} ${await deviceCode()}`);
  const row = (path) => page.locator(`[data-tree-path="${LIBRARY}/${path}"]`);
  await row(DIR).click();
  await row(PLAN).click();
  const live = page.locator(".editor-wrap > [data-milkdown-root] .ProseMirror");
  await live.locator("p", { hasText: "Call the press." }).waitFor({ timeout: 30_000 });
  const versions = at("history-version");
  const rows = async () => (await versions.allInnerTexts()).map((t) => t.replace(/\s+/g, " "));
  const pick = (nth) => versions.nth(nth).locator(".history-version-pick").click();

  /* 1 — the line over the note, and the list it opens */
  const chip = await until(async () => (await text("edited-chip")).startsWith(AGENT) && text("edited-chip"), 15_000);
  await at("edited-chip").click();
  await until(async () => (await versions.count()) === 2);
  const listed = await rows();
  say(
    "the line over the note says the agent edited it last and opens its versions, with who made each",
    chip && / edited (just now|\d+ min ago)$/.test(chip) && listed[0]?.startsWith(`${AGENT} Now Agent`) && / You \d/.test(listed[1] ?? ""),
    `${chip}: ${listed.join(" | ")}`,
  );

  /* 2 — an old version where the note is */
  await pick(1);
  await page.locator(".version-preview .dk-back").first().waitFor({ timeout: 15_000 });
  const comesBack = (await page.locator(".version-preview .dk-back").allInnerTexts()).join("|");
  const goesAway = (await page.locator(".version-preview .dk-gone").allInnerTexts()).join("|");
  const banner = await text("version-banner");
  say(
    "an old version is marked with what comes back and what goes away, and the note is as it was",
    comesBack === "Monday|The risks are small." && goesAway === "Friday|Call the press." && banner.startsWith("Your version from") && (await storedAt(PLAN)).text === THEIRS,
    `${comesBack} / ${goesAway} / ${banner}`,
  );

  /* 3 — typing that has not been sent yet is a version too */
  await at("back-to-now").click();
  await live.locator("p", { hasText: "Call the press." }).click();
  await page.keyboard.press("End");
  await page.keyboard.type(" Today.");
  const typing = await until(async () => (await text("edited-chip")) === "You edited just now", 2500, 50);
  await pick(1);
  await until(async () => at("restore-version").isEnabled());
  await at("restore-version").click();
  const toast = page.locator(".toast", { hasText: "Restored your version" });
  const told = await toast.waitFor({ timeout: 20_000 }).then(() => toast.locator(".toast-text").innerText(), () => null);
  const restored = await until(async () => (await storedAt(PLAN)).text === MINE);
  const shows = await live.locator("p", { hasText: "The risks are small." }).waitFor({ timeout: 15_000 }).then(() => true, () => false);
  await until(async () => (await versions.count()) >= 4);
  const after = await rows();
  say(
    "a restore asks nothing, keeps what was typed first, and the note says what it said",
    typing && told && restored && shows && /^\S+ You Now .*Restored from /.test(after[0]) && after.some((r) => r.startsWith(AGENT)),
    `${typing ? "You edited just now" : "the line did not say so"}; ${told}; ${after.join(" | ")}`,
  );
  await toast.locator(".toast-btn", { hasText: "Undo" }).click();
  const undone = await until(async () => (await storedAt(PLAN)).text.includes("Call the press. Today."));
  say("Undo puts back what the restore replaced", undone && (await live.locator("p", { hasText: "Call the press. Today." }).waitFor({ timeout: 15_000 }).then(() => true, () => false)));

  /* 4 — a name, which keeps a version for good */
  await until(async () => (await rows())[0]?.includes("Restored from"));
  const last = (await versions.count()) - 1;
  await versions.nth(last).hover();
  await versions.nth(last).locator('[data-testid="name-version"]').click();
  await at("name-version-input").fill("The first plan");
  await page.keyboard.press("Enter");
  const label = await until(async () => (await rows()).at(-1)?.includes("The first plan"));
  await page.reload();
  await live.locator("p", { hasText: "Call the press. Today." }).waitFor({ timeout: 30_000 });
  await at("edited-chip").click();
  const kept = await until(async () => (await rows()).at(-1)?.includes("The first plan"));
  say("a version is named in its row, and has its name after a reload", label && kept, (await rows()).at(-1));

  /* 5 — out of reach */
  refusing = (req) => (req.url.startsWith("/api/history") ? { status: 503, error: "The domain is busy." } : null);
  await page.locator(".history-rail-close").click();
  await at("edited-chip").click();
  const refused = await at("history-error").innerText({ timeout: 15_000 }).catch(() => "");
  refusing = null;
  say("a list that can't be read says so, and the note is still there", refused.length > 0 && (await live.count()) === 1, refused);
  say("nothing was refused by the page's policy, and nothing threw", trouble.length === 0, trouble.join(" | "));
  await other.close();
  await browser.close();
}

let driven = 0;
if (parts.has("files")) await driveFiles();
for (const name of wanted) {
  if (!ENGINES[name]) throw new Error(`no such engine: ${name} (chromium, firefox, webkit)`);
  if (!(await installed(name))) continue;
  driven += 1;
  if (parts.has("cookie")) await drive(name);
  if (parts.has("app")) await driveApp(name);
  if (parts.has("writing")) await driveWriting(name);
  if (parts.has("rest")) await driveRest(name);
  if (parts.has("access")) await driveAccess(name);
  if (parts.has("sharing")) await driveSharing(name);
  if (parts.has("tags")) await driveTags(name);
  if (parts.has("boards")) await driveBoards(name);
  if (parts.has("links")) await driveLinks(name);
  if (parts.has("integrations")) await driveIntegrations(name);
  if (parts.has("webhooks")) await driveWebhooks(name);
  if (parts.has("history")) await driveHistory(name);
}
if (wanted.includes("chromium") && parts.has("cache")) await driveCache();

const passed = results.filter((r) => r.ok).length;
console.log(`\n${passed}/${results.length} passed, in ${driven} of ${wanted.length} engines`);
process.exit(passed === results.length && driven > 0 ? 0 : 1);
