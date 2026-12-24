// Drives the iOS app's core (ios/DoklinKit) end to end — the engine it
// links and the models the screens use, against the real worker, served by
// serve-worker.mjs over the seed workspace (cloud-worker/test/seed.mjs). The
// views are not driven: they need a simulator. Everything they call is.
//
// It starts the harness worker itself, on a port of its own, builds the
// engine this machine links (scripts/ios-engine.sh host), mints the device
// code the phone joins with — the way a Mac's Add a device does, sending
// only the code's hash — and runs the package's tests with the line in the
// environment:
//
//   DOKLIN_TEST_DEVICE_LINE   doklin-invite http://localhost:<port> dkln-… — works once
//   DOKLIN_TEST_DRIVE         where this script answers what only the domain's side
//                             can do: another person sharing a folder with this one,
//                             or making a private library with this one in it,
//                             a private library left with nobody,
//                             something shared deleted on another device
//
// Run (a Mac with Xcode, or any machine with a Swift toolchain, and cargo):
//
//   node verify-harness/drive-ios.mjs
//   node verify-harness/drive-ios.mjs -- <command…>   # another way to run `swift test`,
//                                                     # e.g. inside a container on the host network
//
// Without this, `swift test` in ios/DoklinKit runs everything that needs no
// worker and skips the rest.
//
// And the app itself, on a Mac with Xcode:
//
//   node verify-harness/drive-ios.mjs --app
//
// builds it, starts an iPhone simulator and runs ios/DoklinUITests — one
// journey per test class through the real screens against this worker
// (DoklinUITests: join, browse, read, edit, tick a box, search, relaunch,
// remove from this iPhone; PeopleUITests: people, devices, agents, who is
// here, sharing a folder and a document, what is shared with this person,
// leaving and deleting for everyone, a private library made, managed,
// deleted, restored and taken over; HistoryUITests: a note's versions, the
// workspace's moments, recently deleted; IntegrationsUITests: Fireflies
// connected in its three steps, a meeting that arrives as a note, its folder
// changed, and disconnected, and Granola signed in to, checked and
// disconnected; WebhooksUITests: an agent's webhook set up, a folder added to
// it, the agent tagged in a comment and its answer read, and the webhook
// removed; CommentsUITests: a thread read,
// started, answered and removed, a note published and stopped, published
// pages; TagsUITests: a tag made, set and renamed, a note found by it;
// BoardUITests: a folder shown as a board, cards moved and made, shown as a
// folder again; TablesUITests: a table read, with its header row and first
// column held, on a screen of its own, and a cell's copies, then a table
// made, filled from the bar over the keyboard and changed from its panel;
// DriveUITests: the Drive's places, an empty Library, a folder made from +
// and listed by the domain, then opened),
// each then checked against what it left on the domain. A journey asks this script, at an address it
// serves, for what only the domain's side can do: its line, another device
// editing a document, another person sharing a folder with this one,
// something shared deleted elsewhere, Fireflies calling, and an agent
// replying. What was on screen at each step is printed (the
// lines that begin `UI>`), and the whole xcodebuild log and the screenshots
// are left in $DOKLIN_DRIVE_OUT (a temporary folder when unset; the path is
// printed). DOKLIN_ONLY=<class> runs one class; DOKLIN_SIMULATOR=<udid>
// picks the simulator rather than the newest iPhone.
import { execFileSync, spawn } from "node:child_process";
import { createDecipheriv, createHash, createHmac, hkdfSync, randomBytes } from "node:crypto";
import { createWriteStream, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { createServer as createHttpServer } from "node:http";
import { createServer as createTcpServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { SEED_FILES, blobHash, changeFor, fidOf, readList } from "../cloud-worker/test/seed.mjs";

const ROOT = new URL("../", import.meta.url).pathname;
/** The superadmin's device sign-in, which serve-worker.mjs traded its key for and printed. */
let OWNER;
const sha256 = (input) => createHash("sha256").update(input).digest("hex");

let workerPid = null;
function cleanup() {
  if (workerPid === null) return;
  try {
    process.kill(workerPid);
  } catch {
    // already gone
  }
  workerPid = null;
}
process.on("exit", cleanup);
process.on("SIGINT", () => process.exit(130));
process.on("SIGTERM", () => process.exit(143));

/** A port nothing is listening on. */
const freePort = () =>
  new Promise((resolve, reject) => {
    const probe = createTcpServer();
    probe.on("error", reject);
    probe.listen(0, () => {
      const { port } = probe.address();
      probe.close(() => resolve(port));
    });
  });

const WORKER_PORT = await freePort();
const WORKER = `http://localhost:${WORKER_PORT}`;
console.log(`starting the harness worker on ${WORKER}…`);
await new Promise((resolve, reject) => {
  const child = spawn(process.execPath, [join(ROOT, "verify-harness/serve-worker.mjs"), "--no-app"], {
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

// The app mints the code, shows it once and sends only its sha256
// (engine/src/cloud/invite.rs): twenty Crockford characters, hashed in
// their canonical form, shown as dkln-XXXXX-XXXXX-XXXXX-XXXXX.
const CROCKFORD = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";

const asOwner = { authorization: `Bearer ${OWNER}`, "content-type": "application/json", "x-doklin-device": "d-drive", "x-doklin-client": "0.0.0-drive" };

/** A section's whole file list, read with `headers` as an engine reads it
 *  (seed.mjs, `readList`); `at` is "/api" or "/api/spaces/<id>". */
const listOf = (headers, at = "/api") =>
  readList(async (path) => {
    const res = await fetch(`${WORKER}${path}`, { headers });
    if (!res.ok) throw new Error(`could not read ${path}: ${res.status} ${await res.text()}`);
    return res.json();
  }, at);

if (!OWNER) throw new Error("the harness worker did not print the superadmin's token");

/** A fresh code as an app mints one: what the domain is sent of it, and what a person types. */
function freshCode() {
  const canonical = [...randomBytes(20)].map((b) => CROCKFORD[b % 32]).join("");
  return { hash: sha256(canonical), shown: `dkln-${canonical.match(/.{5}/g).join("-")}` };
}

// A device is added by a person, for themselves: the code another device of
// Sherin's — the superadmin, whose Mac this script stands for — joins with.
async function deviceLine() {
  const code = freshCode();
  const res = await fetch(`${WORKER}/api/auth/devices/code`, {
    method: "POST",
    headers: asOwner,
    body: JSON.stringify({ codeHash: code.hash, expiresAt: Date.now() + 3_600_000 }),
  });
  if (res.status !== 201) throw new Error(`could not mint a device code: ${res.status} ${await res.text()}`);
  return `doklin-invite ${WORKER} ${code.shown}`;
}

/** Another device of Sherin's — the Mac this script stands for — editing
 *  `path` now: it is here, and holds the document until it stops beating. */
async function editingElsewhere(path) {
  const res = await fetch(`${WORKER}/api/poll`, {
    method: "POST",
    headers: asOwner,
    body: JSON.stringify({ name: "Sherin's Mac (drive)", path }),
  });
  if (!res.ok) throw new Error(`could not say another device is editing ${path}: ${res.status} ${await res.text()}`);
  return `editing ${path}`;
}

/** Fireflies' call that a meeting of Sherin's is ready, signed with the
 *  secret her connection gives it: what its Send Test Event does, and every
 *  meeting after it. serve-worker.mjs stands in for the meeting itself. */
async function meetingReady() {
  const given = await fetch(`${WORKER}/api/integrations/fireflies/webhook`, { headers: asOwner });
  if (!given.ok) throw new Error(`Sherin has not connected Fireflies: ${given.status} ${await given.text()}`);
  const { url, secret } = await given.json();
  const body = JSON.stringify({ event: "meeting.summarized", timestamp: Date.now(), meeting_id: "HARNESSWEEKLY" });
  const signature = `sha256=${createHmac("sha256", secret).update(body).digest("hex")}`;
  const res = await fetch(`${WORKER}${new URL(url).pathname}`, { method: "POST", headers: { "content-type": "application/json", "x-hub-signature": signature }, body });
  if (!res.ok) throw new Error(`Fireflies' call was refused: ${res.status} ${await res.text()}`);
  return "a meeting is ready";
}

/** serve-worker.mjs's own answer at `path`, given `what` to do first. */
async function harness(path, what) {
  const res = await fetch(`${WORKER}${path}`, what && { method: "POST", body: JSON.stringify(what) });
  if (!res.ok) throw new Error(`the harness worker refused ${path}: ${res.status} ${await res.text()}`);
  return res.text();
}

/** An agent of Sherin's called `name`, added on another device of hers. */
async function hired(name) {
  const res = await fetch(`${WORKER}/api/auth/agents`, {
    method: "POST",
    headers: asOwner,
    body: JSON.stringify({ name, scopes: ["read", "comment", "edit"], codeHash: freshCode().hash, expiresAt: Date.now() + 3_600_000 }),
  });
  if (res.status !== 201) throw new Error(`could not add the agent ${name}: ${res.status} ${await res.text()}`);
  return `added ${name}`;
}

/** An agent's reply in a thread of the note at `path`, as `doklin reply`
 *  makes it with the login it was given. */
async function agentReplies(login, path, thread, body) {
  const res = await fetch(`${WORKER}/api/agent/comments`, {
    method: "POST",
    headers: { authorization: `Bearer ${login.split("@")[0]}`, "content-type": "application/json" },
    body: JSON.stringify({ path, thread, body }),
  });
  if (!res.ok) throw new Error(`the agent could not reply on ${path}: ${res.status} ${await res.text()}`);
  return `replied on ${path}`;
}

/** The page a phone was given to sign in to Granola on, gone through as a
 *  browser would: yes there, and Connect on the domain's own page after it. */
async function signedInToGranola(page) {
  const linked = async (url, link) => {
    const html = await (await fetch(url)).text();
    const found = link.exec(html)?.[1]?.replace(/&amp;/g, "&");
    if (!found) throw new Error(`${url} has nothing to press:\n${html}`);
    return { found, html };
  };
  const { found: back } = await linked(page, /<a href="([^"]+)">Allow</);
  const { html } = await linked(back, /(<button class="button" type="submit">Connect)/);
  const form = new URLSearchParams([...html.matchAll(/<input type="hidden" name="([^"]+)" value="([^"]*)">/g)].map(([, name, value]) => [name, value]));
  const at = new URL(back);
  const res = await fetch(`${at.origin}${at.pathname}`, { method: "POST", headers: { origin: at.origin }, body: form });
  if (!res.ok) throw new Error(`the domain did not connect Granola: ${res.status} ${await res.text()}`);
  return "signed in to Granola";
}

/** A meeting of Sherin's that Granola has just written up. */
async function granolaHas(title) {
  const res = await fetch(`${WORKER}/__granola/meetings`, { method: "POST", body: JSON.stringify([title]) });
  if (!res.ok) throw new Error(`the stand-in for Granola took no meeting: ${res.status}`);
  return `Granola has ${title}`;
}

/** The same, with Sherin's API key given to the workspace: Granola calls the
 *  webhook that made. */
async function granolaCalls(title) {
  const res = await fetch(`${WORKER}/__granola/calls`, { method: "POST", body: JSON.stringify([title]) });
  const answered = await res.text();
  if (answered !== "[200]") throw new Error(`Granola's one call was not taken: ${res.status} ${answered}`);
  return `Granola called about ${title}`;
}

/** The shared folder called `name`, which Sherin keeps in her My files,
 *  deleted for everyone on another device of hers. One that holds something
 *  is kept, to be restored; an empty one is erased, a batch at a time. */
async function deletedElsewhere(name) {
  const listed = await fetch(`${WORKER}/api/spaces`, { headers: asOwner });
  if (!listed.ok) throw new Error(`could not list what is shared: ${listed.status} ${await listed.text()}`);
  const space = (await listed.json()).spaces.find((s) => s.kind === "folder" && s.name === name && !s.deletedAt);
  if (!space) throw new Error(`nothing shared is called ${name}`);
  for (;;) {
    const res = await fetch(`${WORKER}/api/spaces/${space.id}`, { method: "DELETE", headers: asOwner });
    if (!res.ok) throw new Error(`could not delete ${name}: ${res.status} ${await res.text()}`);
    if (!(await res.json()).remaining) return `deleted ${name}`;
  }
}

/** Cy, another person of the workspace, signed in on a Mac of his own: Sherin
 *  invites him as the first journey asks for him, and he trades the code in. */
let cy;
async function asCy() {
  if (cy) return cy;
  const code = freshCode();
  const invited = await fetch(`${WORKER}/api/auth/invites`, {
    method: "POST",
    headers: asOwner,
    body: JSON.stringify({ email: "cy@example.com", name: "Cy", codeHash: code.hash, expiresAt: Date.now() + 3_600_000 }),
  });
  if (invited.status !== 201) throw new Error(`could not invite Cy: ${invited.status} ${await invited.text()}`);
  const joined = await fetch(`${WORKER}/api/auth/join`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-doklin-client": "0.0.0-drive" },
    body: JSON.stringify({ code: code.shown, deviceId: "d-cy", deviceName: "Cy's Mac (drive)" }),
  });
  if (joined.status !== 201) throw new Error(`Cy could not join: ${joined.status} ${await joined.text()}`);
  const { token, member } = await joined.json();
  cy = {
    member,
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json", "x-doklin-device": "d-cy", "x-doklin-client": "0.0.0-drive" },
  };
  return cy;
}

/** Cy's requests to the domain — each must answer `wanted`, or `what` he
 *  was doing is said to have failed — and Sherin, as the workspace's people
 *  list has her. */
async function cyAndSherin(what) {
  const who = await asCy();
  const call = async (path, init, wanted) => {
    const res = await fetch(`${WORKER}${path}`, { ...init, headers: { ...who.headers, ...(init?.headers ?? {}) } });
    if (res.status !== wanted) throw new Error(`Cy could not ${what} (${init?.method ?? "GET"} ${path}): ${res.status} ${await res.text()}`);
    return res;
  };
  const members = await (await fetch(`${WORKER}/api/auth/members`, { headers: asOwner })).json();
  const sherin = members.members.find((m) => m.email === "sherin@example.com");
  if (!sherin) throw new Error("Sherin is not among the workspace's people");
  return { who, call, sherin };
}

/** One note of Cy's — or of whoever `who` and `call` are — in the section
 *  `id`, at `path` there, as a Mac puts one: its bytes, then the change of
 *  the section's list with it in. */
async function cyPuts({ who, call }, id, path, text) {
  const note = Buffer.from(text, "utf8");
  const fid = fidOf(`${id}/${path}`);
  const hash = blobHash(note);
  await call(`/api/spaces/${id}/blobs/${fid}/${hash}`, { method: "PUT", headers: { "content-type": "text/markdown" }, body: note }, 200);
  const held = await listOf(who.headers, `/api/spaces/${id}`);
  const change = changeFor(held, { files: { ...held.files, [fid]: { path, rev: 1, hash, size: note.length, mtime: Date.now(), by: who.member.id } }, tombstones: held.tombstones });
  await call(`/api/spaces/${id}/files`, { method: "POST", body: JSON.stringify(change) }, 200);
}

/** A folder called `name`, holding one note, that Cy keeps in his My files
 *  and shares with Sherin: what she finds under Shared with me. Made as a Mac
 *  makes one — the share, its note's bytes, then its list. */
async function sharedWithSherin(name) {
  const cy = await cyAndSherin(`share ${name}`);
  const mine = (await (await cy.call("/api/spaces/private", { method: "PUT" }, 200)).json()).space;
  const id = `s-${randomBytes(4).toString("hex")}`;
  const share = { id, kind: "folder", name, parent: mine.id, dir: "", was: name, members: [cy.sherin.id] };
  await cy.call("/api/spaces", { method: "POST", body: JSON.stringify(share) }, 201);
  await cyPuts(cy, id, "Numbers.md", `# Numbers\n\nShared by Cy, in ${name}.\n`);
  return `shared ${name}`;
}

/** Everything the workspace's worker has handed the relay, oldest first
 *  (serve-worker.mjs stands in for it). */
const handedToTheRelay = async () => (await fetch(`${WORKER}/__relay`)).json();

/** What the relay was handed for a device, as that device has it: which of
 *  Apple's services it named, which kind it is, and what was sealed, opened
 *  with the key the device's `secret` (hex) makes for this workspace
 *  (verify-harness/push-fixture.json). */
function asThePhoneOpensIt(found, secret) {
  const key = hkdfSync("sha256", Buffer.from(secret, "hex"), Buffer.alloc(0), `doklin-push-1:${found.key}`, 32);
  const bytes = Buffer.from(found.sealed, "base64");
  const opening = createDecipheriv("aes-256-gcm", Buffer.from(key), bytes.subarray(0, 12));
  opening.setAuthTag(bytes.subarray(bytes.length - 16));
  const opened = JSON.parse(Buffer.concat([opening.update(bytes.subarray(12, bytes.length - 16)), opening.final()]).toString("utf8"));
  return JSON.stringify({ env: found.env, kind: found.kind, opened });
}

/** The notification `id` as the workspace's worker handed it to the relay
 *  for the device Apple reaches at `to`. A worker sends after it has
 *  answered, so it is waited for. */
async function pushedTo(to, id, secret) {
  let found;
  await eventually(async () => {
    found = (await handedToTheRelay()).find((push) => push.to === to && push.id === id);
    return found !== undefined;
  });
  if (!found) throw new Error(`the relay was handed no notification ${id} for ${to}`);
  return asThePhoneOpensIt(found, secret);
}

/** The private libraries Cy made, by name: their ids. */
const libraries = new Map();

/** A private library called `name` that Cy makes, with Sherin in it and one
 *  note: what she finds under its own heading, beside Library. Made as a
 *  Mac makes one. */
async function libraryWithSherin(name) {
  const cy = await cyAndSherin(`make the private library ${name}`);
  const id = `s-${randomBytes(4).toString("hex")}`;
  await cy.call("/api/spaces", { method: "POST", body: JSON.stringify({ id, kind: "team", name, members: [cy.sherin.id] }) }, 201);
  await cyPuts(cy, id, "Cap table.md", `# Cap table\n\nKept by Cy, in ${name}.\n`);
  libraries.set(name, id);
  return `made the private library ${name}`;
}

/** Whether the private library called `name` holds a document at `path`, as
 *  Cy reads it from the domain: what Sherin's device wrote in it has landed.
 *  Waited for, since her sync may still be on its way. */
async function inLibrary(name, path) {
  const cy = await cyAndSherin(`read the private library ${name}`);
  const id = libraries.get(name);
  if (!id) throw new Error(`Cy made no private library called ${name}`);
  const until = Date.now() + 30_000;
  for (;;) {
    const paths = Object.values((await listOf(cy.who.headers, `/api/spaces/${id}`)).files).map((file) => file.path);
    if (paths.includes(path)) return `${name} holds ${path}`;
    if (Date.now() > until) throw new Error(`${name} never held ${path} on the domain; it holds ${JSON.stringify(paths)}`);
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
}

/** Sherin taken out of the private library called `name`, by Cy. */
async function outOfLibrary(name) {
  const cy = await cyAndSherin(`take Sherin out of the private library ${name}`);
  const id = libraries.get(name);
  if (!id) throw new Error(`Cy made no private library called ${name}`);
  await cy.call(`/api/spaces/${id}/members/${cy.sherin.id}`, { method: "DELETE" }, 204);
  return `Sherin is no longer in ${name}`;
}

/** A private library called `name` left with nobody. Dee, somebody new to
 *  the workspace, makes it with only herself in it and puts a note there;
 *  then Sherin, on another device of hers, removes Dee from the workspace.
 *  Nobody is in it from then on, and it is the superadmin's to take over. */
async function orphaned(name) {
  const code = freshCode();
  const tag = randomBytes(3).toString("hex");
  const invited = await fetch(`${WORKER}/api/auth/invites`, {
    method: "POST",
    headers: asOwner,
    body: JSON.stringify({ email: `dee-${tag}@example.com`, name: "Dee", codeHash: code.hash, expiresAt: Date.now() + 3_600_000 }),
  });
  if (invited.status !== 201) throw new Error(`could not invite Dee: ${invited.status} ${await invited.text()}`);
  const joined = await fetch(`${WORKER}/api/auth/join`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-doklin-client": "0.0.0-drive" },
    body: JSON.stringify({ code: code.shown, deviceId: `d-dee-${tag}`, deviceName: "Dee's Mac (drive)" }),
  });
  if (joined.status !== 201) throw new Error(`Dee could not join: ${joined.status} ${await joined.text()}`);
  const { token, member } = await joined.json();
  const who = {
    member,
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json", "x-doklin-device": `d-dee-${tag}`, "x-doklin-client": "0.0.0-drive" },
  };
  const call = async (path, init, wanted) => {
    const res = await fetch(`${WORKER}${path}`, { ...init, headers: { ...who.headers, ...(init?.headers ?? {}) } });
    if (res.status !== wanted) throw new Error(`Dee could not make the private library ${name} (${init?.method ?? "GET"} ${path}): ${res.status} ${await res.text()}`);
    return res;
  };
  const id = `s-${randomBytes(4).toString("hex")}`;
  await call("/api/spaces", { method: "POST", body: JSON.stringify({ id, kind: "team", name, members: [] }) }, 201);
  await cyPuts({ who, call }, id, "Terms.md", `# Terms\n\nKept by Dee, in ${name}.\n`);
  const removed = await fetch(`${WORKER}/api/auth/members/${member.id}`, { method: "DELETE", headers: asOwner });
  if (removed.status !== 204) throw new Error(`Sherin could not remove Dee: ${removed.status} ${await removed.text()}`);
  return `${name} has nobody in it`;
}

/** Cy mentions Sherin in the note of the folder called `name` that he shares
 *  with her (`sharedWithSherin`), as his Mac says once a save of his has
 *  synced: she is told. */
async function cyMentionsSherin(name) {
  const cy = await cyAndSherin(`mention Sherin in ${name}`);
  const listed = await (await cy.call("/api/spaces", {}, 200)).json();
  const space = listed.spaces.find((s) => s.kind === "folder" && s.name === name && !s.deletedAt);
  if (!space) throw new Error(`Cy shares nothing called ${name}`);
  const items = [{ space: space.id, file: fidOf(`${space.id}/Numbers.md`), people: [cy.sherin.id] }];
  await cy.call("/api/notifications/mentions", { method: "POST", body: JSON.stringify({ items }) }, 202);
  return `mentioned Sherin in ${name}`;
}

/** Sherin reads the notification `id` on another device of hers. Her phone,
 *  which Apple reaches at `to`, is sent word of what she has left unread:
 *  what the relay was handed for it then, as the phone opens it. */
async function readElsewhere(id, to, secret) {
  const before = (await handedToTheRelay()).length;
  const res = await fetch(`${WORKER}/api/notifications/read`, { method: "POST", headers: asOwner, body: JSON.stringify({ ids: [id] }) });
  if (!res.ok) throw new Error(`Sherin could not read ${id} on her other device: ${res.status} ${await res.text()}`);
  let found;
  await eventually(async () => {
    found = (await handedToTheRelay()).slice(before).find((push) => push.to === to && push.kind === "read");
    return found !== undefined;
  });
  if (!found) throw new Error(`the relay was handed no word for ${to} that ${id} was read`);
  return asThePhoneOpensIt(found, secret);
}

/** Cy, told of being mentioned by Sherin in the document at `path` of
 *  something shared with them both: a `mention` row of Cy's, from Sherin,
 *  for that file. A device says whom a sync newly mentions once the sync has
 *  landed, so the row is waited for. */
async function cyWasMentioned(path) {
  const who = await asCy();
  const read = async (at) => {
    const res = await fetch(`${WORKER}${at}`, { headers: who.headers });
    if (!res.ok) throw new Error(`Cy could not read ${at}: ${res.status} ${await res.text()}`);
    return res.json();
  };
  const members = await (await fetch(`${WORKER}/api/auth/members`, { headers: asOwner })).json();
  const sherin = members.members.find((m) => m.email === "sherin@example.com");
  if (!sherin) throw new Error("Sherin is not among the workspace's people");
  const until = Date.now() + 30_000;
  for (;;) {
    const rows = (await read("/api/notifications")).notifications.filter((n) => n.kind === "mention" && n.actor === sherin.id);
    for (const row of rows) {
      const list = await listOf(who.headers, `/api/spaces/${row.space}`);
      if (list.files[row.file]?.path === path) return `Cy was told of the mention in ${path}`;
    }
    if (Date.now() > until) throw new Error(`Cy was never told that Sherin mentioned him in ${path}; his mentions: ${JSON.stringify(rows)}`);
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
}

/** A note with a custom view (docs/views.md), as an agent leaves one through
 *  doklin on a Mac: what ViewsUITests reads, switches, edits in place, and
 *  takes the view of away. Its part `days` holds two sections, which the
 *  view makes tabs. */
const VIEWED_NOTE = `We ship on Friday.

<!-- part: days -->
## Days

### Monday

Freeze the build.

### Friday

Ship it.
`;
const VIEWED_VIEW = `<view v="1">
<style>
section.days { padding: 12px 14px; border-radius: 12px; background: var(--raised); }
</style>
<tabs for="section.days"/>
</view>
`;

/** Sherin, on her Mac, puts files in Library as it puts them: their bytes,
 *  then the change of its list with them in. */
async function sherinPuts(files) {
  const members = await (await fetch(`${WORKER}/api/auth/members`, { headers: asOwner })).json();
  const sherin = members.members.find((m) => m.email === "sherin@example.com");
  if (!sherin) throw new Error("Sherin is not among the workspace's people");
  const held = await listOf(asOwner);
  const added = {};
  for (const [path, text] of Object.entries(files)) {
    const bytes = Buffer.from(text, "utf8");
    const fid = fidOf(path);
    const hash = blobHash(bytes);
    const put = await fetch(`${WORKER}/api/blobs/${fid}/${hash}`, { method: "PUT", headers: { ...asOwner, "content-type": "text/markdown" }, body: bytes });
    if (put.status !== 200) throw new Error(`could not put ${path}: ${put.status} ${await put.text()}`);
    added[fid] = { path, rev: 1, hash, size: bytes.length, mtime: Date.now(), by: sherin.id };
  }
  const change = changeFor(held, { files: { ...held.files, ...added }, tombstones: held.tombstones });
  const res = await fetch(`${WORKER}/api/files`, { method: "POST", headers: asOwner, body: JSON.stringify(change) });
  if (res.status !== 200) throw new Error(`could not list ${Object.keys(files).join(", ")}: ${res.status} ${await res.text()}`);
}

/** The note called `name` in Library, with its custom view beside it. */
async function viewedNote(name) {
  await sherinPuts({ [`${name}.md`]: VIEWED_NOTE, [`${name}.view`]: VIEWED_VIEW });
  return `wrote ${name} and its view`;
}

/** The note called `name` in Library, with a comment of somebody's on it:
 *  the seed's Comments, under another name. */
async function commentedNote(name) {
  await sherinPuts({ [`${name}.md`]: SEED_FILES["Comments.md"], [`${name}.meta.jsonl`]: SEED_FILES["Comments.meta.jsonl"] });
  return `wrote ${name} and its comment`;
}

/** Library's list holds a file at `path`, once what the iPhone did has
 *  synced: a minute, then a sentence. */
async function heldOnTheDomain(path) {
  if (!(await eventually(() => onTheDomain(path)))) throw new Error(`the domain holds no ${path}`);
  return `held ${path}`;
}

/** Whether Library's file list holds a file at `path`. */
async function onTheDomain(path) {
  return Object.values((await listOf(asOwner)).files).some((file) => file.path === path);
}

/** The workspace's tags, as Library's list holds them. */
async function tagsOnTheDomain() {
  return (await listOf(asOwner)).tags ?? [];
}

/** Whether the domain holds the tags `want` — `among` others, when another
 *  journey made some too — and Ideas with `lines` (or one of them, when
 *  given several) above the seed's text. */
async function tagsAre(want, lines, { among = false } = {}) {
  const tags = await tagsOnTheDomain();
  const ideas = await textOnTheDomain("Ideas.md");
  const held = among ? want.every((tag) => tags.some((t) => isDeepStrictEqual(t, tag))) : isDeepStrictEqual(tags, want);
  if (!held || ![lines].flat().some((line) => ideas === `---\n${line}\n---\n${SEED_FILES["Ideas.md"]}`)) {
    console.error(`the tags the app made are not on the domain as a Mac would make them:\n${JSON.stringify(tags)}\n${ideas}`);
    return false;
  }
  return true;
}

/** The text of a file in the shared workspace, as the domain holds it; null when it holds none. */
async function textOnTheDomain(path) {
  const found = Object.entries((await listOf(asOwner)).files).find(([, file]) => file.path === path);
  if (!found) return null;
  const blob = await fetch(`${WORKER}/api/blobs/${found[0]}/${found[1].hash}`, { headers: asOwner });
  return blob.ok ? blob.text() : null;
}

/** What each journey left on the domain, asked of the domain itself. */
const ON_THE_DOMAIN = {
  DoklinUITests: async () => {
    if (!(await onTheDomain("Phone list.md"))) {
      console.error("the note made in the app never reached the domain");
      return false;
    }
    console.log("the note made in the app is on the domain");
    return true;
  },
  // The note as the seed has it (the thread started and removed, unwrapped
  // again), and the seed's thread with the reply that stayed — in the bytes a
  // Mac writes, stamped to the second. The reply links Scratch, picked from
  // the list an @ opens: its words hold the link as a note writes one, and
  // the sidecar files which file it means.
  CommentsUITests: async () => {
    const md = await textOnTheDomain("Comments.md");
    const meta = await textOnTheDomain("Comments.meta.jsonl");
    const link = JSON.stringify({ t: "link", id: "Scratch.md", file: fidOf("Scratch.md") });
    const want = new RegExp(
      String.raw`^\{"doklin":"meta","v":1\}\n${link.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\n\{"t":"mthread","id":"plain1","comments":\[\{"author":"Ada","at":1757000000000,"body":"Say it plainer\."\},\{"author":"Sherin","at":\d+000,"body":"Plainer, then\. See \[Scratch\]\(Scratch\.md\)"\}\]\}\n$`,
    );
    if (md !== SEED_FILES["Comments.md"] || !want.test(meta ?? "")) {
      console.error(`the comments the app wrote are not on the domain as a Mac would write them:\n${md}\n${meta}`);
      return false;
    }
    console.log("the comments the app wrote are on the domain");
    return true;
  },
  // The board's notes with the tags they got as it was made, and its moves
  // and its "+ New" gave them, in the bytes a Mac writes, the tag it made in
  // the list, and its boards.json gone again with Show as Folder.
  BoardUITests: async () => {
    const want = {
      "Sprint/Fix the login.md": "---\nStage: Done\n---\n",
      "Sprint/Write the docs.md": "---\nStage: Doing\n---\n",
      "Sprint/Ship it.md": "---\nStage: Todo\n---\n",
    };
    const stage = { name: "Stage", values: ["Todo", "Doing", "Done"] };
    const tagged = async () => {
      for (const [path, text] of Object.entries(want)) if ((await textOnTheDomain(path)) !== text) return false;
      if (!(await tagsOnTheDomain()).some((tag) => isDeepStrictEqual(tag, stage))) return false;
      return !(await onTheDomain("Sprint/boards.json"));
    };
    if (!(await eventually(tagged))) {
      const got = await Promise.all(Object.keys(want).map(async (path) => `${path}: ${JSON.stringify(await textOnTheDomain(path))}`));
      console.error(`the board's notes are not on the domain as a Mac would write them, its tag isn't listed, or its boards.json is still there:\n${got.join("\n")}\n${JSON.stringify(await tagsOnTheDomain())}`);
      return false;
    }
    console.log("the board's notes, its tag and its folder are on the domain");
    return true;
  },
  // The tags the app made, beside whatever tag another journey made:
  // Status, with the value renamed, and the note that has it renamed to
  // match, its own text untouched under its block; Due, a day, set to
  // tomorrow; Lead, a person, set to the person at the iPhone, whose record
  // the note's comments file keeps; and Edited by, switched on.
  TagsUITests: async () => {
    const want = [
      { name: "Status", values: ["Todo", "Underway", "Done"], desc: "Where a piece of work is." },
      { name: "Due", values: [], kind: "date" },
      { name: "Lead", values: [], kind: "person" },
      { name: "Edited by", values: [], kind: "editedBy" },
    ];
    // Tomorrow in the simulator's zone, which is this Mac's: from now, or
    // from before a midnight that passed since the journey picked it.
    const tomorrow = (ago) => {
      const day = new Date(Date.now() - ago);
      day.setDate(day.getDate() + 1);
      return `${day.getFullYear()}-${String(day.getMonth() + 1).padStart(2, "0")}-${String(day.getDate()).padStart(2, "0")}`;
    };
    const lines = [0, 30 * 60_000].map((ago) => `Status: Underway\nDue: ${tomorrow(ago)}\nLead: Sherin`);
    if (!(await tagsAre(want, lines, { among: true }))) return false;
    const members = await (await fetch(`${WORKER}/api/auth/members`, { headers: asOwner })).json();
    const sherin = members.members.find((m) => m.email === "sherin@example.com");
    const sidecar = (await textOnTheDomain("Ideas.meta.jsonl")) ?? "";
    const records = sidecar.split("\n").filter((line) => line.trim()).map((line) => JSON.parse(line));
    if (!sherin || !records.some((r) => r.t === "person" && r.member === sherin.id)) {
      console.error(`Ideas' comments file keeps no record of the person its Lead names:\n${sidecar}`);
      return false;
    }
    console.log("the tags the app made are on the domain");
    return true;
  },
  // The note with a view, as the app left it: edited in its view, renamed
  // and moved into Projects (its view along with it, which the journey asked
  // of the domain as it went), and its view removed.
  ViewsUITests: async () => {
    const note = "Projects/Launch days.md";
    const done = async () =>
      ((await textOnTheDomain(note)) ?? "").includes("On time.") &&
      !(await onTheDomain("Projects/Launch days.view")) &&
      !(await onTheDomain("Launch week.md")) &&
      !(await onTheDomain("Launch week.view"));
    if (!(await eventually(done))) {
      console.error(`the note with a view is not on the domain as the app left it:\n${await textOnTheDomain(note)}`);
      return false;
    }
    console.log("the note with a view is on the domain as the app left it");
    return true;
  },
  // The meetings Fireflies called about, and Granola was asked for and, once
  // it had a key, called about, notes of theirs in Sherin's My files, which
  // stay now that she has disconnected both.
  IntegrationsUITests: async () => {
    const mine = (await (await fetch(`${WORKER}/api/spaces/private`, { method: "PUT", headers: asOwner })).json()).space;
    const { files } = await listOf(asOwner, `/api/spaces/${mine.id}`);
    const by = (title) => Object.values(files).find((file) => new RegExp(`^Meetings/\\d{4}-\\d\\d-\\d\\d ${title}\\.md$`).test(file.path))?.by;
    const { connections } = await (await fetch(`${WORKER}/api/integrations`, { headers: asOwner })).json();
    if (by("Weekly sync") !== "x-fireflies" || by("Pricing") !== "x-granola" || by("Budget") !== "x-granola" || connections.length > 0) {
      console.error(`the meetings are not notes of Fireflies' and Granola's in My files, or one is still connected: ${JSON.stringify({ files, connections })}`);
      return false;
    }
    console.log("the meetings are notes of Fireflies' and Granola's on the domain, and both are disconnected");
    return true;
  },
  // What the bot was sent as the app was used: a test, then the comment that
  // tags it, with the path and the thread, and nothing anybody else said.
  // The comment and the agent's answer are the note's; and nothing calls the
  // agent now that its webhook is removed.
  WebhooksUITests: async () => {
    const calls = JSON.parse(await harness("/__bot")).calls;
    const tagged = calls.find((call) => call.event === "tagged" && call.path === "Library/Pricing");
    const { agents } = await (await fetch(`${WORKER}/api/auth/agents`, { headers: asOwner })).json();
    const scout = agents.find((agent) => agent.name === "Scout");
    const meta = (await textOnTheDomain("Pricing.meta.jsonl")) ?? "";
    const right =
      calls[0]?.event === "test" &&
      tagged?.comment === "@Scout make it one line." &&
      tagged.thread === "plain1" &&
      !JSON.stringify(tagged).includes("Say it plainer.") &&
      meta.includes('"body":"@Scout make it one line."') &&
      meta.includes('"body":"It is one line now."') &&
      scout !== undefined &&
      scout.webhook == null;
    if (!right) {
      console.error(`the agent was not called as the app said, or can still be: ${JSON.stringify({ calls, scout, meta })}`);
      return false;
    }
    console.log("the agent the app tagged was called, answered on the domain, and is not called any more");
    return true;
  },
  // The table the app made, in the bytes a Mac writes (compact, as a table
  // made in the editor is): the column the panel moved left of the other and
  // made yellow (the colour is in its header cell), and what was typed once
  // the keyboard was back in the cell the panel was about.
  TablesUITests: async () => {
    const table = [
      "| Shade <!-- column: yellow --> | Fruit |  |",
      "| :--- | :--- | :--- |",
      "| Reddish | Apple |  |",
      "|  |  |  |",
      "",
    ].join("\n");
    if (!(await eventually(async () => (await textOnTheDomain("Table try.md"))?.includes(table) ?? false))) {
      console.error(`the table made in the app is not on the domain as a Mac would write it:\n${await textOnTheDomain("Table try.md")}`);
      return false;
    }
    console.log("the table made in the app is on the domain");
    return true;
  },
};

/** Asks `check` again for up to a minute, until it holds: what a journey
 *  did last may still be on its way to the domain as the journey ends. */
async function eventually(check) {
  for (let tries = 0; tries < 30; tries += 1) {
    if (await check()) return true;
    await new Promise((resolve) => setTimeout(resolve, 2000));
  }
  return check();
}

/** What a run asks of the domain's side, answered at the address this gives:
 *    /line                 a device line. A line works once, and a person has
 *                          one code waiting at a time — a new one stops the
 *                          last — so each journey asks for its own as it starts,
 *                          rather than every line being minted up front, when
 *                          only the last would still work.
 *    /editing?path=<rel>   another device editing a document of the workspace.
 *    /shared?name=<name>   another person sharing a folder, with a note in it, with Sherin.
 *    /library?name=<name>  another person making a private library, with a note in it, with Sherin in it.
 *    /inLibrary?name=<name>&path=<rel>  whether that library holds a document at `path` on the domain.
 *    /outOfLibrary?name=<name>          Sherin taken out of that library by the person who made it.
 *    /orphaned?name=<name> a private library left with nobody: somebody new makes it, alone in it
 *                          with a note, and is removed from the workspace.
 *    /deleted?name=<name>  a folder Sherin shares deleted for everyone on another device of hers.
 *    /mentioned?path=<rel> whether Cy was told that Sherin mentioned them in a document.
 *    /pushed?to=<address>&id=<notification>&secret=<hex>
 *                          what the workspace's worker handed the relay for a phone whose app is
 *                          closed, opened as that phone opens it.
 *    /mentions?name=<name> Cy mentioning Sherin in the note of the folder he shares with her.
 *    /read?id=<notification>&to=<address>&secret=<hex>
 *                          Sherin reading a notification on another device of hers: the word of
 *                          what is left that the relay was handed for her phone, as it opens it.
 *    /meeting              Fireflies calling: a meeting of Sherin's is ready.
 *    /hired?name=<name>    an agent of Sherin's, added on another device of hers.
 *    /bot                  the bot an agent's webhook can call here: its address, its key, and
 *                          every call it was sent.
 *    /botAnswers?yes=<bool>  whether anything answers at that address from now on.
 *    /botKey?is=<key>      the one key the bot takes from now on.
 *    /replies?login=<login>&path=<path>&thread=<id>&body=<words>
 *                          an agent, with the login it was given, replying in a thread.
 *    /later?minutes=<n>    the domain's clock moved on, and its timer run.
 *    /commented?name=<name>  a note in Library with a comment on it.
 *    /signedIn?page=<url>  the page a phone was given to sign in to Granola on, gone through elsewhere.
 *    /granolaHas?title=<title>  a meeting of Sherin's that Granola has written up.
 *    /granolaCalls?title=<title>  the same, once she gave an API key: Granola calls about it.
 *    /viewed?name=<name>   a note in Library with a custom view, as an agent leaves one on her Mac.
 *    /held?path=<rel>      whether Library holds a file at `path` on the domain, once synced. */
async function serveAsks() {
  const server = createHttpServer((req, res) => {
    const url = new URL(req.url, "http://localhost");
    const asks = {
      "/line": () => deviceLine(),
      "/editing": () => editingElsewhere(url.searchParams.get("path") ?? ""),
      "/shared": () => sharedWithSherin(url.searchParams.get("name") ?? ""),
      "/library": () => libraryWithSherin(url.searchParams.get("name") ?? ""),
      "/inLibrary": () => inLibrary(url.searchParams.get("name") ?? "", url.searchParams.get("path") ?? ""),
      "/outOfLibrary": () => outOfLibrary(url.searchParams.get("name") ?? ""),
      "/orphaned": () => orphaned(url.searchParams.get("name") ?? ""),
      "/deleted": () => deletedElsewhere(url.searchParams.get("name") ?? ""),
      "/mentioned": () => cyWasMentioned(url.searchParams.get("path") ?? ""),
      "/pushed": () => pushedTo(url.searchParams.get("to") ?? "", url.searchParams.get("id") ?? "", url.searchParams.get("secret") ?? ""),
      "/mentions": () => cyMentionsSherin(url.searchParams.get("name") ?? ""),
      "/read": () => readElsewhere(url.searchParams.get("id") ?? "", url.searchParams.get("to") ?? "", url.searchParams.get("secret") ?? ""),
      "/meeting": () => meetingReady(),
      "/hired": () => hired(url.searchParams.get("name") ?? ""),
      "/bot": () => harness("/__bot"),
      "/botAnswers": () => harness("/__bot", { answers: url.searchParams.get("yes") === "true" }),
      "/botKey": () => harness("/__bot", { key: url.searchParams.get("is") }),
      "/replies": () => agentReplies(...["login", "path", "thread", "body"].map((name) => url.searchParams.get(name) ?? "")),
      "/later": () => harness("/__later", { minutes: Number(url.searchParams.get("minutes")) }),
      "/commented": () => commentedNote(url.searchParams.get("name") ?? ""),
      "/signedIn": () => signedInToGranola(url.searchParams.get("page") ?? ""),
      "/granolaHas": () => granolaHas(url.searchParams.get("title") ?? ""),
      "/granolaCalls": () => granolaCalls(url.searchParams.get("title") ?? ""),
      "/viewed": () => viewedNote(url.searchParams.get("name") ?? ""),
      "/held": () => heldOnTheDomain(url.searchParams.get("path") ?? ""),
    };
    const asked = asks[url.pathname]?.() ?? Promise.reject(new Error(`nothing at ${url.pathname}`));
    asked.then(
      (said) => res.writeHead(200, { "content-type": "text/plain" }).end(said),
      (e) => res.writeHead(500, { "content-type": "text/plain" }).end(String(e)),
    );
  });
  await new Promise((resolve) => server.listen(0, "localhost", resolve));
  return { at: `http://localhost:${server.address().port}`, close: () => server.close() };
}

/* ---------- The core: `swift test`, or the command after `--` ---------- */

async function driveCore() {
  const line = await deviceLine();
  const asks = await serveAsks();
  const split = process.argv.indexOf("--");
  // The package links the engine; `swift test` is told where this machine's is.
  const engine = join(ROOT, "ios/Engine/host");
  if (split < 0) execFileSync(join(ROOT, "scripts/ios-engine.sh"), ["host"], { stdio: "inherit" });
  const command =
    split >= 0 ? process.argv.slice(split + 1) : ["swift", "test", "--package-path", join(ROOT, "ios/DoklinKit"), "-Xlinker", `-L${engine}`];
  console.log(`running: ${command.join(" ")}`);
  const status = await new Promise((resolve, reject) => {
    const child = spawn(command[0], command.slice(1), {
      env: { ...process.env, DOKLIN_TEST_DEVICE_LINE: line, DOKLIN_TEST_DRIVE: asks.at },
      stdio: "inherit",
    });
    child.on("error", reject);
    child.on("exit", (code) => resolve(code ?? 1));
  });
  asks.close();
  if (status !== 0) return status;
  // What the engine said it synced, asked of the domain itself: the note
  // made there, under the name EngineLiveTests last gave it.
  if (!(await onTheDomain("Renamed on the phone.md")) || (await onTheDomain("From the phone.md"))) {
    console.error("the note the engine wrote and renamed is not on the domain under its new name alone");
    return 1;
  }
  console.log("the note the engine wrote is on the domain");
  // The tag EngineLiveTests made and renamed, and the note it renamed.
  const stage = { name: "Stage", values: ["Todo", "Underway", "Done"], desc: "Where a piece of work is." };
  if (!(await tagsAre([stage], "Stage: Underway"))) return 1;
  console.log("the tags the engine made are on the domain");
  return 0;
}

/* ---------- The app: its UI tests in a simulator ---------- */

/** An iPhone simulator this Xcode can run: the newest runtime its SDK covers. */
function pickSimulator() {
  const xcrun = (...args) => execFileSync("xcrun", args, { encoding: "utf8" });
  const sdk = xcrun("--sdk", "iphonesimulator", "--show-sdk-version").trim().split(".").map(Number);
  const newerThanSdk = ([major, minor]) => major > sdk[0] || (major === sdk[0] && minor > (sdk[1] ?? 0));
  const runtimes = Object.entries(JSON.parse(xcrun("simctl", "list", "devices", "available", "-j")).devices)
    .map(([runtime, devices]) => ({ version: /iOS-(\d+)-(\d+)/.exec(runtime)?.slice(1).map(Number), devices }))
    .filter((r) => r.version && !newerThanSdk(r.version))
    .sort((a, b) => b.version[0] - a.version[0] || b.version[1] - a.version[1]);
  for (const { version, devices } of runtimes) {
    const phones = devices.filter((d) => d.name.startsWith("iPhone"));
    const phone = phones.find((d) => !d.name.includes("SE")) ?? phones[0];
    if (phone) return { udid: phone.udid, name: `${phone.name}, iOS ${version.join(".")}` };
  }
  throw new Error("There is no iPhone simulator this Xcode can run — add one under Xcode → Settings → Components.");
}

/** How long a simulator is given to start, in milliseconds: a first start on
 *  a machine that never ran one moves its data over first. */
const SIMULATOR_START = 10 * 60_000;

/**
 * Start the simulator, and wait until it has finished starting. Left to
 * xcodebuild, it is started as the tests are about to run, and says it is up
 * while iOS is still starting inside it: the first launch into that one
 * outlasts what XCTest waits for a launch ("Timed out while acquiring
 * background assertion"), and the first journey fails before it began. Here
 * it is up before the tests are built, and has settled by the first launch.
 */
function startSimulator(simulator) {
  try {
    // -b: start it when it is not started; either way, wait for it.
    execFileSync("xcrun", ["simctl", "bootstatus", simulator.udid, "-b"], { stdio: "inherit", timeout: SIMULATOR_START });
  } catch (e) {
    throw new Error(`${simulator.name} did not start: ${e.message}`);
  }
}

async function driveApp() {
  // What a journey asks of the domain's side (ios/DoklinUITests/UITestCase.swift).
  const asks = await serveAsks();
  const out = process.env.DOKLIN_DRIVE_OUT || mkdtempSync(join(tmpdir(), "doklin-drive-ios-"));
  mkdirSync(out, { recursive: true });
  const result = join(out, "DoklinUITests.xcresult");
  rmSync(result, { recursive: true, force: true });
  const simulator = process.env.DOKLIN_SIMULATOR
    ? { udid: process.env.DOKLIN_SIMULATOR, name: `the simulator ${process.env.DOKLIN_SIMULATOR}` }
    : pickSimulator();
  console.log(`driving the app on ${simulator.name}; the full log and the screenshots go to ${out}`);
  startSimulator(simulator);

  const log = createWriteStream(join(out, "xcodebuild.log"));
  // What a reader of the run wants: the screens, the tests, and anything that went wrong.
  const worthSaying = /^UI> |^Test (Case|Suite) |^\s*Executed |^\*\* |error:|: error |Testing failed|Testing started/;
  const status = await new Promise((resolve, reject) => {
    const child = spawn(
      "xcodebuild",
      [
        "test",
        "-project", join(ROOT, "ios/Doklin.xcodeproj"),
        "-scheme", "Doklin",
        "-destination", `id=${simulator.udid}`,
        "-resultBundlePath", result,
        ...(process.env.DOKLIN_ONLY ? [`-only-testing:DoklinUITests/${process.env.DOKLIN_ONLY}`] : []),
        ...(process.env.DOKLIN_DERIVED_DATA ? ["-derivedDataPath", process.env.DOKLIN_DERIVED_DATA] : []),
      ],
      {
        // xcodebuild hands the test runner every variable named TEST_RUNNER_<name>, as <name>.
        env: { ...process.env, TEST_RUNNER_DOKLIN_TEST_DRIVE: asks.at },
        stdio: ["ignore", "pipe", "pipe"],
      },
    );
    let rest = "";
    const hear = (chunk) => {
      log.write(chunk);
      const lines = (rest + chunk).split("\n");
      rest = lines.pop();
      for (const line of lines) if (worthSaying.test(line)) console.log(line);
    };
    child.stdout.on("data", hear);
    child.stderr.on("data", hear);
    child.on("error", reject);
    child.on("exit", (code) => resolve(code ?? 1));
  });
  await new Promise((resolve) => log.end(resolve));
  asks.close();

  // The screenshots out of the result bundle, as files anybody can open. Best effort.
  try {
    execFileSync("xcrun", ["xcresulttool", "export", "attachments", "--path", result, "--output-path", join(out, "screenshots")], { stdio: "ignore" });
  } catch {
    console.log("the screenshots stay inside the result bundle — this Xcode's xcresulttool does not export them");
  }
  if (status !== 0) return status;
  const only = process.env.DOKLIN_ONLY;
  for (const [name, check] of Object.entries(ON_THE_DOMAIN)) {
    if ((!only || only === name) && !(await check())) return 1;
  }
  return 0;
}

const status = await (process.argv.includes("--app") ? driveApp() : driveCore());
cleanup();
process.exit(status);
