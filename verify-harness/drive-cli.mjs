// Drives the `doklin` CLI end to end — the built binary (cli/) against the
// real worker, served by serve-worker.mjs over the seed workspace
// (cloud-worker/test/seed.mjs). Every command, in the output a script asks
// for (JSON, with --json) and the words an agent and a person both get (an
// agent through a pipe, a person on a pseudo-terminal, through script(1)),
// and every exit code:
//
//   0 done · 1 anything else · 2 bad usage · 3 not found · 4 not permitted ·
//   5 conflict · 6 not logged in, or the login was revoked · 7 the worker is
//   too old for the command · 8 the domain asked to slow down, or today's
//   Cloudflare requests are used up · 9 this doklin is too old for the domain
//
// It needs no browser and builds nothing. It starts the harness worker
// itself, on a port of its own, and stops it when it is done. Run:
//
//   (cd cli && cargo build --release)
//   node verify-harness/drive-cli.mjs            # VERBOSE=1 shows every command and its output
//
// How it is wired:
//
//   doklin ──► a recording relay (this file) ──► serve-worker.mjs
//
// The relay forwards every request untouched and notes it, so a check can
// say what the CLI actually asked — that `edit` sent the revision it read,
// that a search asked again after a 202, that a logout revoked the token.
// The worker answers public addresses under its own origin, which is where
// the checks open them.
//
// Each "machine" below is a scratch HOME and XDG_CONFIG_HOME, so the
// credentials file a login leaves is the scratch one and never the real one.
//
// Every path an agent types starts with its section: the seed's Home.md is
// Library/Home to the CLI, while a Mac's own sync calls (`macWrites`) name it
// as Library's file list stores it, Home.md.
//
// Two things are not the real worker, and say so where they are made: the
// "Macs" (a person's device token on the sync API, as an engine would use
// it: the superadmin's, and that of somebody she invites — a Mac is what
// shares a folder or a document, never an agent) and
// the worker that is behind (a stand-in that lacks the later routes —
// exit 7 cannot be had from a worker that is current). The terminal steps
// are skipped, out loud, where there is no script(1).
//
// NOT DRIVEN, on purpose: `doklin open` without --dry-run. It opens the
// Doklin app on the machine running this — the app somebody has open.
// `doklin()` below refuses to run the binary that way.
import { spawn } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { createServer as createTcpServer } from "node:net";
import { hostname, tmpdir } from "node:os";
import { join } from "node:path";
import { PIXEL_PNG, SEED_FILES, blobHash, changeFor, fidOf, readList } from "../cloud-worker/test/seed.mjs";

const ROOT = new URL("../", import.meta.url).pathname;
const BIN = join(ROOT, "cli/target/release/doklin");
if (!existsSync(BIN)) {
  console.error("There is no built CLI at cli/target/release/doklin — build it first:  (cd cli && cargo build --release)");
  process.exit(1);
}
const CLI_VERSION = /^version\s*=\s*"([^"]+)"/m.exec(readFileSync(join(ROOT, "cli/Cargo.toml"), "utf8"))?.[1];

/** The superadmin's device sign-in, which serve-worker.mjs traded its key for and printed. */
let OWNER;
const SCRATCH = mkdtempSync(join(tmpdir(), "doklin-drive-cli-"));
const sha256 = (input) => createHash("sha256").update(input).digest("hex");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/* ---------- Ports, servers, and stopping them ---------- */

const servers = [];
let workerPid = null;
function cleanup() {
  if (workerPid !== null) {
    try {
      process.kill(workerPid);
    } catch {
      // already gone
    }
    workerPid = null;
  }
  for (const s of servers) s.close();
  rmSync(SCRATCH, { recursive: true, force: true });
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

/** A small http server on a port of its own; `handle(req, body)` answers `[status, body, headers?]`. */
async function serve(handle) {
  const port = await freePort();
  const server = createServer(async (req, res) => {
    const chunks = [];
    for await (const c of req) chunks.push(c);
    try {
      const [status, body, headers = {}] = await handle(req, Buffer.concat(chunks));
      const bytes = Buffer.isBuffer(body) ? body : Buffer.from(typeof body === "string" ? body : JSON.stringify(body));
      const type = typeof body === "string" || Buffer.isBuffer(body) ? {} : { "content-type": "application/json" };
      res.writeHead(status, { ...type, ...headers, "content-length": bytes.length });
      res.end(bytes);
    } catch (e) {
      res.writeHead(502);
      res.end(String(e?.stack ?? e));
    }
  });
  await new Promise((resolve) => server.listen(port, resolve));
  servers.push(server);
  return port;
}

/* ---------- The harness worker ---------- */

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

/** A device's own calls — what the app's engine would make. Straight to the worker, never through the CLI. */
const deviceCalls = (token, device) => (path, { json, ...init } = {}) =>
  fetch(`${WORKER}${path}`, {
    ...init,
    ...(json === undefined ? {} : { body: JSON.stringify(json) }),
    headers: {
      authorization: `Bearer ${token}`,
      "x-doklin-device": device,
      "x-doklin-client": "0.0.0-drive",
      ...(json === undefined ? {} : { "content-type": "application/json" }),
      ...(init.headers ?? {}),
    },
  });
/** The owner's: Sherin, the superadmin, on her Mac. */
const owner = deviceCalls(OWNER, "d-drive");

/** A section's whole file list, read by a device's `calls` as an engine
 *  reads it (seed.mjs, `readList`); `at` is "/api" or "/api/spaces/<id>". */
const listOf = (calls, at = "/api") =>
  readList(async (path) => {
    const res = await calls(path);
    if (res.status !== 200) throw new Error(`reading ${path}: ${res.status} ${await res.text()}`);
    return res.json();
  }, at);

/** The owner's member id: what a Mac signs its changes with. */
const OWNER_ID = (await (await owner("/api/meta")).json()).you.memberId;

/* ---------- The relay the CLI talks through ---------- */

/** Every request the CLI made, in order: {method, url, status, headers, body, answer}. */
const calls = [];
const HOP = new Set(["host", "connection", "content-length", "transfer-encoding", "accept-encoding"]);
/** Run once, just before the relay forwards the next request `match` accepts — a change that lands between two requests of one command. */
let meanwhile = null;
/** Answered in the worker's place, once: the next request `match` accepts gets `answer` and never reaches the worker — a line that fails mid-transfer. */
let intercept = null;
/** Run once on the worker's bytes for the next request `match` accepts — bytes damaged on the way. */
let alter = null;
const RELAY_PORT = await serve(async (req, body) => {
  if (meanwhile?.match(req)) {
    const { run } = meanwhile;
    meanwhile = null;
    await run();
  }
  if (intercept?.match(req)) {
    const { answer } = intercept;
    intercept = null;
    calls.push({ method: req.method, url: req.url, status: answer[0], headers: req.headers, body: "", answer: JSON.stringify(answer[1]) });
    return answer;
  }
  const headers = {};
  for (const [k, v] of Object.entries(req.headers)) if (!HOP.has(k)) headers[k] = v;
  const upstream = await fetch(`${WORKER}${req.url}`, {
    method: req.method,
    headers,
    redirect: "manual",
    ...(body.length > 0 ? { body } : {}),
  });
  let bytes = Buffer.from(await upstream.arrayBuffer());
  if (alter?.match(req)) {
    const { run } = alter;
    alter = null;
    bytes = run(bytes);
  }
  calls.push({ method: req.method, url: req.url, status: upstream.status, headers: req.headers, body: body.length > 65_536 ? `(${body.length} bytes)` : body.toString("utf8"), answer: bytes.length > 65_536 ? `(${bytes.length} bytes)` : bytes.toString("utf8") });
  const out = {};
  upstream.headers.forEach((v, k) => {
    if (!HOP.has(k) && k !== "content-encoding") out[k] = v;
  });
  return [upstream.status, bytes, out];
});
/** The workspace's address, as the CLI is given it. */
const BASE = `http://localhost:${RELAY_PORT}`;
const DOMAIN = `localhost:${RELAY_PORT}`;
/** What the CLI asked since `from` (an index into `calls`), as "METHOD route → status". */
const asked = (from) => calls.slice(from).map((c) => `${c.method} ${c.url.replace(/^\/api\/agent\//, "").replace(/\?.*$/, "")} → ${c.status}`);
/**
 * How many pages the CLI read since `from`, following the cursor: the first
 * request names none, each one after it asks `after` the `next` of the answer
 * before, and the last answer has none. 0 when that is not what happened. (A
 * 202 is no page: the same one is asked for again.)
 */
const pagesRead = (from) => {
  const pages = calls.slice(from).filter((c) => c.status === 200);
  let next;
  for (const c of pages) {
    const after = new URL(c.url, "http://x").searchParams.get("after");
    if (after !== (next === undefined ? null : String(next))) return 0;
    next = JSON.parse(c.answer).next;
  }
  return next === undefined ? pages.length : 0;
};

/* ---------- Agents, as the owner's app makes them ---------- */

// The app mints the code, shows it once and sends only its sha256
// (engine/src/cloud/invite.rs): twenty Crockford characters, hashed in
// their canonical form, shown as dkla-XXXXX-XXXXX-XXXXX-XXXXX — an agent's
// login code — or dkln-…, a person's invite.
const CROCKFORD = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
function mintCode(prefix = "dkla") {
  const canonical = [...randomBytes(20)].map((b) => CROCKFORD[b % 32]).join("");
  return { shown: `${prefix}-${canonical.match(/.{5}/g).join("-")}`, canonical, hash: sha256(canonical) };
}

/** An agent of the owner's — or of the person whose device `as` is. */
async function addAgent(name, scopes, { codeLife = 3_600_000, as = owner } = {}) {
  const code = mintCode();
  const res = await as("/api/auth/agents", { method: "POST", json: { name, scopes, codeHash: code.hash, expiresAt: Date.now() + codeLife } });
  if (res.status !== 201) throw new Error(`could not add the agent ${name}: ${res.status} ${await res.text()}`);
  const { agent } = await res.json();
  return { id: agent.id, name, code: code.shown, canonical: code.canonical };
}

/** A fresh login code for an agent that has spent its first. */
async function newCode(agent) {
  const code = mintCode();
  const res = await owner(`/api/auth/agents/${agent.id}/code`, { method: "POST", json: { codeHash: code.hash, expiresAt: Date.now() + 3_600_000 } });
  if (res.status !== 201) throw new Error(`could not mint a code for ${agent.name}: ${res.status} ${await res.text()}`);
  return code.shown;
}

/** The owner's list: every agent with the machines it is logged in on. */
const listed = async (agent) => (await (await owner("/api/auth/agents")).json()).agents.find((a) => a.id === agent.id);

/** Somebody the owner invites, signed in on a Mac of their own: {id, mac} — their member id, and that Mac's calls. */
async function joins(email, name, device) {
  const code = mintCode("dkln");
  const invited = await owner("/api/auth/invites", { method: "POST", json: { email, name, codeHash: code.hash, expiresAt: Date.now() + 3_600_000 } });
  if (invited.status !== 201) throw new Error(`could not invite ${name}: ${invited.status} ${await invited.text()}`);
  const joined = await fetch(`${WORKER}/api/auth/join`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-doklin-client": "0.0.0-drive" },
    body: JSON.stringify({ code: code.shown, deviceId: device, deviceName: `${name}'s Mac` }),
  });
  if (joined.status !== 201) throw new Error(`${name} could not join: ${joined.status} ${await joined.text()}`);
  const { token, member } = await joined.json();
  return { id: member.id, mac: deviceCalls(token, device) };
}

/**
 * Share what is at `at` in a person's My files, the way their Mac does: the
 * share is made where its item is, and the item's files leave My files'
 * list for the share's own, under the ids they had. A document is named
 * without its extension. `person` is {id, mac}; answers the share.
 */
async function macShares(person, at, { kind = "folder", members = [] } = {}) {
  const sure = async (res, what) => {
    if (res.status !== 200 && res.status !== 201) throw new Error(`sharing ${at}: ${what} failed: ${res.status} ${await res.text()}`);
    return res;
  };
  const mine = (await (await sure(await person.mac("/api/spaces/private", { method: "PUT" }), "My files")).json()).space.id;
  const name = at.slice(at.lastIndexOf("/") + 1);
  const dir = at.includes("/") ? at.slice(0, at.lastIndexOf("/")) : "";
  const id = `s-${randomBytes(4).toString("hex")}`;
  const made = await sure(await person.mac("/api/spaces", { method: "POST", json: { id, kind, name, members, parent: mine, dir, was: at } }), "the share");
  const { space } = await made.json();
  const parent = await listOf(person.mac, `/api/spaces/${mine}`);
  const prefix = (kind === "folder" ? `${at}/` : `${at}.`).toLowerCase();
  const files = {};
  const left = { files: { ...parent.files }, tombstones: { ...parent.tombstones } };
  for (const [fid, f] of Object.entries(parent.files)) {
    if (!f.path.toLowerCase().startsWith(prefix)) continue;
    const blob = await sure(await person.mac(`/api/spaces/${mine}/blobs/${fid}/${f.hash}`), `reading ${f.path}`);
    const bytes = Buffer.from(await blob.arrayBuffer());
    await sure(await person.mac(`/api/spaces/${space.id}/blobs/${fid}/${f.hash}`, { method: "PUT", headers: { "content-type": "text/markdown" }, body: bytes }), `storing ${f.path}`);
    files[fid] = { ...f, path: kind === "folder" ? f.path.slice(prefix.length) : f.path.slice(dir === "" ? 0 : dir.length + 1) };
    delete left.files[fid];
    left.tombstones[fid] = { path: f.path, rev: f.rev + 1, ts: Date.now(), by: person.id, to: space.id };
  }
  if (Object.keys(files).length === 0) throw new Error(`sharing ${at}: nothing is there`);
  const filled = changeFor(await listOf(person.mac, `/api/spaces/${space.id}`), { files });
  await sure(await person.mac(`/api/spaces/${space.id}/files`, { method: "POST", json: filled }), "the share's list");
  await sure(await person.mac(`/api/spaces/${mine}/files`, { method: "POST", json: changeFor(parent, left) }), "My files' list");
  return space;
}

/**
 * A change made on a Mac: blobs, then the change of the list, each row over
 * the row it read — the sync API, which the worker does not mirror into its
 * search index.
 */
async function macWrites(files, { mtime = Date.now() } = {}) {
  for (let attempt = 0; attempt < 5; attempt += 1) {
    const have = await listOf(owner);
    const want = { files: { ...have.files }, tombstones: have.tombstones };
    const byPath = new Map(Object.entries(have.files).map(([fid, f]) => [f.path, fid]));
    for (const [path, text] of Object.entries(files)) {
      const bytes = Buffer.from(text, "utf8");
      const fid = byPath.get(path) ?? fidOf(path);
      const hash = blobHash(bytes);
      const put = await owner(`/api/blobs/${fid}/${hash}`, { method: "PUT", headers: { "content-type": "text/markdown" }, body: bytes });
      if (put.status !== 200) throw new Error(`blob for ${path} failed: ${put.status} ${await put.text()}`);
      want.files[fid] = { path, rev: (have.files[fid]?.rev ?? have.tombstones[fid]?.rev ?? 0) + 1, hash, size: bytes.length, mtime, by: OWNER_ID };
    }
    const res = await owner("/api/files", { method: "POST", json: changeFor(have, want) });
    if (res.status === 200) return;
    if (res.status !== 409) throw new Error(`the Mac's change failed: ${res.status} ${await res.text()}`);
  }
  throw new Error("the Mac's change kept losing the race");
}

/** A person's change of the tag list, as their Mac writes it. */
async function macTags(tags) {
  for (let attempt = 0; attempt < 5; attempt += 1) {
    const have = await listOf(owner);
    const change = changeFor(have, { ...have, tags });
    if (!change) return;
    const res = await owner("/api/files", { method: "POST", json: change });
    if (res.status === 200) return;
    if (res.status !== 409) throw new Error(`the Mac's change failed: ${res.status} ${await res.text()}`);
  }
  throw new Error("the Mac's change kept losing the race");
}

/* ---------- Running the binary ---------- */

const COMMANDS = [
  "login", "logout", "whoami", "ls", "info", "read", "view", "versions", "search", "links", "comments", "comment", "reply",
  "tags", "write", "edit", "revert", "tag", "mv", "rm", "publish", "unpublish", "published", "open",
];

/** A machine: its own HOME and config directory, and so its own credentials file. */
function machine(name) {
  const home = join(SCRATCH, name, "home");
  const xdg = join(SCRATCH, name, "config");
  mkdirSync(home, { recursive: true });
  mkdirSync(xdg, { recursive: true });
  return { name, home, xdg, dir: join(xdg, "doklin"), creds: join(xdg, "doklin", "credentials.json") };
}
const credsOf = (box) => JSON.parse(readFileSync(box.creds, "utf8"));

/** A scratch file with these bytes; answers its path. */
function scratchFile(name, content) {
  const path = join(SCRATCH, name);
  writeFileSync(path, content);
  return path;
}

const SCRIPT_ARGS = { darwin: (argv) => ["-q", "/dev/null", ...argv], linux: (argv) => ["-qec", argv.map((a) => `'${a.replaceAll("'", `'\\''`)}'`).join(" "), "/dev/null"] };
let trail = [];
const seen = new Set();

/** A command as a script asks it: `--json` after the command's own words, where no flag left without its value takes it. */
function asJson(args) {
  if (args.length === 0 || args.includes("--json")) return args;
  const words = args[0] === "drive" ? 2 : 1;
  return [...args.slice(0, words), "--json", ...args.slice(words)];
}

/**
 * Run the binary on a machine, as a script does: with `--json`, and `input` as
 * what was piped in. With `words` it is run as an agent runs it: piped, and no
 * `--json`. With `tty` it runs on a pseudo-terminal through script(1), and no
 * `--json`: what a person at a shell sees, stdout and stderr together.
 */
function doklin(box, given, { input = "", words = false, tty = false } = {}) {
  const args = words || tty ? given : asJson(given);
  if (args[0] === "open" && !args.includes("--dry-run") && !args.includes("--help")) {
    throw new Error("refusing to run `doklin open` for real: it opens the Doklin app on the machine running this");
  }
  const env = { PATH: process.env.PATH ?? "", HOME: box.home, XDG_CONFIG_HOME: box.xdg };
  const [cmd, argv] = tty ? ["script", SCRIPT_ARGS[process.platform]([BIN, ...args])] : [BIN, args];
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, argv, { env, cwd: SCRATCH, stdio: [tty ? "ignore" : "pipe", "pipe", "pipe"] });
    const out = [];
    const err = [];
    child.stdout.on("data", (c) => out.push(c));
    child.stderr.on("data", (c) => err.push(c));
    const timer = setTimeout(() => child.kill("SIGKILL"), 60_000);
    child.on("error", (e) => {
      clearTimeout(timer);
      reject(e);
    });
    child.on("close", (code, signal) => {
      clearTimeout(timer);
      const bytes = Buffer.concat(out);
      const r = {
        code: signal ? `killed by ${signal}` : code,
        bytes,
        // macOS script(1) may echo its synthetic EOF and erase it before the first line.
        out: tty ? bytes.toString("utf8").replace(/^\^D\x08\x08/, "").replaceAll("\r\n", "\n") : bytes.toString("utf8"),
        err: Buffer.concat(err).toString("utf8"),
        /** stdout, as the JSON it is with `--json`. */
        get json() {
          return JSON.parse(this.out);
        },
        /** stderr, as the JSON a refusal is with `--json`: the worker's own answer plus `exit`. */
        get problem() {
          return JSON.parse(this.err);
        },
        /** stderr, as what `read --json` says about the content it put on stdout. */
        get meta() {
          return JSON.parse(this.err);
        },
      };
      seen.add(r.code);
      const cut = (s) => (s.length > 700 ? `${s.slice(0, 700)}…` : s).trimEnd().replaceAll("\n", "\n              ");
      trail.push(`      $ doklin ${args.join(" ")}${tty ? "   (on a terminal)" : ""}   [${box.name}] → exit ${r.code}\n        stdout: ${cut(r.out)}\n        stderr: ${cut(r.err)}`);
      resolve(r);
    });
    if (!tty) {
      child.stdin.on("error", () => {}); // a command that refuses before reading closes the pipe
      child.stdin.end(input);
    }
  });
}

/** A refusal with `--json`: this exit code, the same code in the JSON on stderr, a sentence, and nothing on stdout. */
const refused = (r, exit, words = /./) => {
  if (r.code !== exit || r.out !== "") return false;
  const said = r.problem;
  return said.exit === exit && typeof said.error === "string" && words.test(said.error);
};

/* ---------- Reporting ---------- */

const results = [];
/** VERBOSE=1 prints what every step ran and got, not only the steps that failed. */
const VERBOSE = Boolean(process.env.VERBOSE);
/** One step. `fn` answers {label: held?, …}; every label that did not hold is named, with what was run. */
async function check(name, fn) {
  trail = [];
  let failed;
  try {
    failed = Object.entries(await fn())
      .filter(([, held]) => held !== true)
      .map(([label]) => label);
  } catch (e) {
    failed = [`it threw: ${e?.message ?? e}`];
  }
  const ok = failed.length === 0;
  results.push({ name, ok });
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${ok ? "" : `\n      not: ${failed.join("\n      not: ")}`}`);
  if (!ok || VERBOSE) for (const line of trail) console.log(line);
}

/** Deep equality that does not care which order an object's keys came in. */
const canon = (v) =>
  Array.isArray(v) ? v.map(canon) : v !== null && typeof v === "object" ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, canon(v[k])])) : v;
const same = (a, b) => JSON.stringify(canon(a)) === JSON.stringify(canon(b));

/** What a row or a result says of when its document was made and last
 *  changed, and by whom: the four automatic tags. */
const FACTS = ["created", "createdBy", "createdByName", "edited", "editedBy", "editedByName"];
/** A row or a result without those. */
const unfacted = (row) => Object.fromEntries(Object.entries(row ?? {}).filter(([key]) => !FACTS.includes(key)));
/** Whether a row or a result says when its document was made and changed, and by whom. */
const hasFacts = (row) => typeof row?.created === "number" && typeof row?.edited === "number" && typeof row?.createdBy === "string" && typeof row?.editedBy === "string";
const ALL_SCOPES = ["read", "comment", "edit", "publish"];

/* ====================================================================== */
/* 1 — what needs no workspace: help, the version, bad usage              */
/* ====================================================================== */

const nobody = machine("nobody");

await check("help: the overview lists every command; each topic and each command has a page; `<command> --help` is that page; an unknown topic is bad usage", async () => {
  const overview = await doklin(nobody, ["help"]);
  const facts = {
    "the overview prints and exits 0": overview.code === 0 && overview.out.startsWith("doklin — work with a Doklin workspace"),
    "--help and -h are the overview": (await doklin(nobody, ["--help"])).out === overview.out && (await doklin(nobody, ["-h"])).out === overview.out,
    "the overview says the exit codes": /Exit codes: 0 done · 2 bad usage · 3 not found · 4 not permitted · 5 conflict/.test(overview.out),
    "…8 among them": /8 the domain asked to slow down, or today's Cloudflare requests are used up/.test(overview.out),
    "the overview says only documents sync": /Doklin syncs Markdown documents; any other file in the\nfolder stays on the device it is on\./.test(overview.out),
    "the overview teaches no html version": !/--html/.test(overview.out) && /^  doklin help html +an html version from before views: reading one, moving it to a view$/m.test(overview.out),
  };
  for (const name of COMMANDS) facts[`the overview lists ${name}`] = new RegExp(`^  ${name}\\b`, "m").test(overview.out);
  for (const [topic, headline] of [["documents", "DOCUMENTS"], ["comments", "COMMENTS"], ["tags", "TAGS"], ["publishing", "PUBLISHING"], ["sections", "SECTIONS"], ["drawings", "DRAWINGS"], ["tables", "TABLES"], ["views", "VIEWS"], ["html", "HTML"], ["agent", "FOR AN AGENT"]]) {
    const r = await doklin(nobody, ["help", topic]);
    facts[`help ${topic}`] = r.code === 0 && r.out.startsWith(headline) && overview.out.includes(`doklin help ${topic}`);
  }
  for (const name of COMMANDS) {
    const own = await doklin(nobody, [name, "--help"]);
    facts[`${name} --help`] = own.code === 0 && own.out.startsWith(`doklin ${name}`) && own.err === "";
    // `help comments` and `help tags` are the topics above — how comments and
    // tags work — and the commands of those names keep their own pages under --help.
    if (name !== "comments" && name !== "tags") facts[`help ${name}`] = (await doklin(nobody, ["help", name])).out === own.out;
  }
  facts["read -h"] = (await doklin(nobody, ["read", "-h"])).out.startsWith("doklin read <doc>");
  const documents = (await doklin(nobody, ["help", "documents"])).out;
  facts["help documents says only documents sync"] =
    documents.includes("Doklin syncs Markdown documents. Any other file in a person's folder stays on\ntheir device") && !/plain file|a picture|a PDF|CSV/.test(documents);
  const html = (await doklin(nobody, ["help", "html"])).out;
  facts["help documents sends an html version to its own page, and no help says how to write one"] =
    /it still has an html version\nfrom before custom views\. Doklin shows those and no longer writes them: doklin\nhelp html/.test(documents) &&
    !/write [^\n]*--html/.test(overview.out + documents + (await doklin(nobody, ["help", "comments"])).out + (await doklin(nobody, ["help", "agent"])).out + (await doklin(nobody, ["help", "writing"])).out);
  facts["help html says what is left to do with one: read it, move it to a view or to the Drive, remove it"] =
    /`write --html` and `edit --html` are refused/.test(html) &&
    ["doklin read <doc> --html -o page.html", "doklin write <doc> --view", "doklin rm <doc> --html", 'doklin drive put "poster.html" "Library/Projects/"'].every((line) => html.includes(line));
  const agent = (await doklin(nobody, ["help", "agent"])).out;
  facts["no help mentions a plain file"] = !/plain file/.test(overview.out + documents + agent);
  facts["the overview says every path starts with its section"] =
    /Every path starts with the\nsection it is in, and a path with no section is refused:\n  Library\/… +everyone in the workspace sees it\n  My files\/… +your person's own; what they share of it stays there\n  Shared with me\/<name>\/… +what other people shared with your person\nA name with a space goes in quotes: doklin ls "My files\/Launch plans"\.\n/.test(overview.out);
  facts["the agent's brief says where new work goes, in the app's words"] = agent
    .replace(/\s+/g, " ")
    .includes(
      "You see what the person who gave you this sees. Every path starts with its section: Library/ is what everyone sees, My files/ is theirs, Shared with me/ is what others shared with them, and a private library they are in goes by its own name (Founders/) and is only its people's. `doklin ls` lists the ones they have. Put anything new under My files/ unless they tell you where it goes, and put a path with a space in quotes",
    );
  facts["no example path lacks its section"] = !/doklin (read|write|rm|comments?|reply|publish|unpublish|mv) (?!Library\/|"My files\/|"Shared with me\/|rm\b|<)/.test(
    [documents, agent, ...(await Promise.all(["comments", "publishing", "sections"].map(async (t) => (await doklin(nobody, ["help", t])).out)))].join("\n"),
  );
  facts["an unknown topic is exit 2"] = refused(await doklin(nobody, ["help", "nonsense"]), 2, /no help on "nonsense"/);
  return facts;
});

await check("every word after `doklin` is a command, on every system: alone it is the overview; anything else is bad usage", async () => {
  const overview = (await doklin(nobody, ["help"])).out;
  const alone = await doklin(nobody, []);
  return {
    "`doklin` alone prints the overview": alone.code === 0 && alone.out === overview,
    "an unknown word is exit 2": refused(await doklin(nobody, ["raed", "Library/Projects/plan"]), 2, /"raed" is not a doklin command — run `doklin help`/),
    "so is a path": refused(await doklin(nobody, ["notes.md"]), 2, /"notes\.md" is not a doklin command/),
    "and an option no command has": refused(await doklin(nobody, ["--nope"]), 2, /there is no --nope option/),
  };
});

await check("open: paths on this disk, made absolute and checked, no login; refused off a Mac (--dry-run: nothing is opened)", async () => {
  const file = scratchFile("open-me.md", "# Hi\n");
  const mac = process.platform === "darwin";
  const one = await doklin(nobody, ["open", "--dry-run", "open-me.md", SCRATCH]);
  const facts = {};
  if (mac) {
    // Where it runs is the folder itself (/private/var…), not the link to it
    // the temp folder's name goes through (/var…); a path given whole is kept.
    facts["a relative path is resolved where the command runs, a folder is fine too"] =
      one.code === 0 && JSON.stringify(JSON.parse(one.out)) === JSON.stringify({ links: [], opened: false, paths: [realpathSync(file), SCRATCH] });
    facts["no path is the app itself"] = JSON.parse((await doklin(nobody, ["open", "--dry-run"])).out).paths.length === 0;
    facts["a path that is not there is exit 3"] = refused(await doklin(nobody, ["open", "--dry-run", "nope.md"]), 3, /there is no file or folder at "nope\.md"/);
    const tty = await doklin(nobody, ["open", "--dry-run", "open-me.md"], { tty: true });
    facts["a person reads what would open"] = tty.out.includes("Would open open-me.md in Doklin.");
  } else {
    facts["off a Mac it is refused: there is no app here"] = refused(one, 1, /open hands files to the Doklin app, which runs only on a Mac/);
  }
  facts["it takes no options of its own"] = refused(await doklin(nobody, ["open", "--dry-run", "--force"]), 2, /--force/);
  return facts;
});

await check("version: `--version` is the crate's version", async () => {
  const r = await doklin(nobody, ["--version"]);
  return {
    "cli/Cargo.toml has a version": typeof CLI_VERSION === "string",
    "it prints it": r.code === 0 && r.out === `doklin ${CLI_VERSION}\n`,
    "`version` and -V too": (await doklin(nobody, ["version"])).out === r.out && (await doklin(nobody, ["-V"])).out === r.out,
  };
});

await check("bad usage is exit 2 before anything is asked of a domain: a missing argument, one too many, an option that does not exist, --md with --html", async () => {
  const from = calls.length;
  const cases = {
    "read with no document": ["read"],
    "info with no document": ["info"],
    "mv with one name": ["mv", "a"],
    "reply with no thread": ["reply", "a", "-m", "x"],
    "login with only a domain": ["login", BASE],
    "login with three words": ["login", BASE, "dkla-00000-00000-00000-00000", "extra"],
    "login to something that is no address": ["login", "not a domain", "dkla-00000-00000-00000-00000"],
    "ls with two folders": ["ls", "a", "b"],
    "an option no command has": ["ls", "--nope"],
    "an option this command lacks": ["ls", "--force"],
    "a short option that does not exist": ["ls", "-x"],
    "a value option with no value": ["read", "a", "-o"],
    "a switch given a value": ["ls", "--deep=yes"],
    "read --md --html": ["read", "a", "--md", "--html"],
    "write --if-rev that is no number": ["write", "a", "--if-rev", "latest"],
    "write --from a file that is not there": ["write", "a", "--from", join(SCRATCH, "no-such-file.md")],
    "edit with no --find": ["edit", "a", "--replace", "x"],
    "edit with no --replace": ["edit", "a", "--find", "x"],
    "comment with no --on": ["comment", "a", "-m", "x"],
    "comment with no -m": ["comment", "a", "--on", "x"],
    "comment rm with no thread": ["comment", "rm", "a"],
    "search with no text": ["search"],
    "search --limit 0": ["search", "x", "--limit", "0"],
    "search --limit that is no number": ["search", "x", "--limit", "many"],
    "links with no document": ["links"],
    "publish with nothing": ["publish"],
    "unpublish with nothing": ["unpublish"],
    "whoami with an argument": ["whoami", "me"],
  };
  const facts = {};
  for (const [label, args] of Object.entries(cases)) facts[label] = refused(await doklin(nobody, args, { input: "text" }), 2);
  facts["no request was made"] = calls.length === from;
  return facts;
});

await check("not logged in: every command that needs the workspace exits 6 and says how to get in — and asks nothing of anybody", async () => {
  const from = calls.length;
  const facts = {};
  const all = [
    ["whoami"], ["ls"], ["info", "Library/Home"], ["read", "Library/Home"], ["versions", "Library/Home"], ["revert", "Library/Home", "--to", "1", "--if-rev", "2"], ["search", "x"], ["links", "Library/Home"], ["comments", "Library/Home"], ["published"],
    ["write", "Library/Home"], ["edit", "Library/Home", "--find", "a", "--replace", "b"], ["mv", "Library/Home", "Library/Away"], ["rm", "Library/Home"],
    ["comment", "Library/Home", "--on", "a", "-m", "b"], ["reply", "Library/Home", "t", "-m", "b"], ["comment", "rm", "Library/Home", "t"],
    ["publish", "Library/Home"], ["unpublish", "Library/Home"], ["logout"],
  ];
  for (const args of all) facts[args.join(" ")] = refused(await doklin(nobody, args, { input: "text" }), 6, /not logged in/);
  const named = await doklin(nobody, ["ls", "-w", "nowhere.example.com"]);
  facts["-w for a domain this machine never logged in to"] = refused(named, 6, /not logged in to nowhere\.example\.com/);
  // On a Mac the app is the other way in; elsewhere there is no app to name.
  const app = /Doklin → Install Command Line Tool/;
  const bare = await doklin(nobody, ["ls"]);
  facts[process.platform === "darwin" ? "on a Mac, both name the menu item that logs in" : "off a Mac, neither names the app"] =
    process.platform === "darwin"
      ? app.test(bare.problem.error) && app.test(named.problem.error)
      : !app.test(bare.problem.error) && !app.test(named.problem.error);
  facts["no request was made"] = calls.length === from;
  facts["no credentials file was made"] = !existsSync(nobody.creds);
  return facts;
});

/* ====================================================================== */
/* 2 — login                                                              */
/* ====================================================================== */

const editor = await addAgent("Editor bot", ALL_SCOPES);
const reader = await addAgent("Reader bot", ["read"]);
const reviewer = await addAgent("Reviewer bot", ["read", "comment"]);
const writer = await addAgent("Writer bot", ["read", "edit"]);
const editorBox = machine("editor");
const readerBox = machine("reader");
const reviewerBox = machine("reviewer");
const writerBox = machine("writer");

await check("login: the line the owner hands over logs this machine in — the answer names the workspace, the agent and what it may do, and never the token", async () => {
  const from = calls.length;
  const r = await doklin(editorBox, ["login", BASE, editor.code]);
  const sent = calls[from];
  const creds = credsOf(editorBox);
  const entry = creds.workspaces[0];
  return {
    "exit 0": r.code === 0,
    "the answer": same(r.json, { workspace: r.json.workspace, agent: { id: editor.id, name: "Editor bot", kind: "personal" }, scopes: ALL_SCOPES, endpoint: BASE }) && r.json.workspace.name === "Notes",
    "nothing printed is the token": !r.out.includes("dka_") && !r.err.includes("dka_"),
    "one request: POST login": same(asked(from), ["POST login → 201"]),
    "it carried no bearer": sent.headers.authorization === undefined,
    "it said which client it is": sent.headers["x-doklin-client"] === `cli/${CLI_VERSION}`,
    "it sent the code and this machine's name": same(JSON.parse(sent.body), { code: editor.code, host: hostname() }),
    "the credentials file": creds.version === 1 && creds.workspaces.length === 1 && entry.endpoint === BASE && entry.name === "Notes" && entry.agent === "Editor bot",
    "it holds the token": /^dka_[0-9a-f]{64}$/.test(entry.token),
    "the file is 0600": (statSync(editorBox.creds).mode & 0o777) === 0o600,
    "its directory is 0700": (statSync(editorBox.dir).mode & 0o777) === 0o700,
    "nothing was left beside it": !existsSync(`${editorBox.creds}.tmp`),
    "nothing was written under HOME": !existsSync(join(editorBox.home, ".config")),
  };
});

await check("login: a code works once; a code typed loosely still works; an unknown, a spent and an expired code are the same refusal (exit 6); a malformed one is bad usage", async () => {
  const again = await doklin(machine("thief"), ["login", BASE, editor.code]);
  // As somebody retyped the line: the address in capitals with a slash on the
  // end, the code in lower case with no dashes and no prefix.
  const loose = await doklin(readerBox, ["login", `HTTP://LOCALHOST:${RELAY_PORT}/`, reader.canonical.toLowerCase()]);
  const shortLived = await addAgent("Late bot", ["read"], { codeLife: 1200 });
  await sleep(1300);
  const expired = await doklin(machine("late"), ["login", BASE, shortLived.code]);
  const unknown = await doklin(machine("guess"), ["login", BASE, mintCode().shown]);
  const malformed = await doklin(machine("typo"), ["login", BASE, "dkla-123"]);
  return {
    "a spent code is exit 6": refused(again, 6, /not valid/),
    "an expired code is exit 6": refused(expired, 6, /not valid/),
    "an unknown code is exit 6": refused(unknown, 6, /not valid/),
    "the three say the same thing": again.problem.error === expired.problem.error && expired.problem.error === unknown.problem.error,
    "a malformed code is exit 2": refused(malformed, 2, /not a Doklin login code/),
    "a refused login leaves no credentials": !existsSync(join(SCRATCH, "thief", "config", "doklin", "credentials.json")),
    "a loosely typed address and code log in": loose.code === 0 && loose.json.agent.name === "Reader bot" && same(loose.json.scopes, ["read"]),
    "the address is stored in its plain form": loose.code === 0 && credsOf(readerBox).workspaces[0].endpoint === BASE,
  };
});

await check("login: a domain typed without a scheme means https; one that cannot be reached is exit 1; one that is no Doklin worker is exit 1", async () => {
  const from = calls.length;
  // Nothing here speaks TLS, so https to the relay's port cannot connect —
  // which is the proof that https is what was tried.
  const bare = await doklin(machine("bare"), ["login", DOMAIN, mintCode().shown]);
  const closed = await freePort();
  const unreachable = await doklin(machine("offline"), ["login", `http://127.0.0.1:${closed}`, mintCode().shown]);
  const strangerPort = await serve(async () => [200, "<html><body>Just a website.</body></html>", { "content-type": "text/html" }]);
  const stranger = await doklin(machine("stranger"), ["login", `http://localhost:${strangerPort}`, mintCode().shown]);
  const emptyPort = await serve(async () => [200, {}]);
  const empty = await doklin(machine("empty"), ["login", `http://localhost:${emptyPort}`, mintCode().shown]);
  return {
    "no scheme means https": refused(bare, 1, new RegExp(`could not reach ${DOMAIN}`)) && calls.length === from,
    "unreachable is exit 1": refused(unreachable, 1, /could not reach 127\.0\.0\.1/),
    "a website that answers html is exit 1": refused(stranger, 1, /not what a Doklin worker sends/),
    "an answer with no token is exit 1": refused(empty, 1, /did not answer with a login/),
  };
});

await check("login again on a machine that is logged in: the new token replaces the old one, which is revoked — the owner sees one machine, not two", async () => {
  const before = credsOf(editorBox).workspaces[0].token;
  const from = calls.length;
  const r = await doklin(editorBox, ["login", BASE, await newCode(editor)]);
  const after = credsOf(editorBox);
  const mine = await listed(editor);
  return {
    "exit 0": r.code === 0,
    "still one entry, with a new token": after.workspaces.length === 1 && after.workspaces[0].token !== before,
    "the old login was let go": same(asked(from), ["POST login → 201", "DELETE login → 204"]) && calls[from + 1].headers.authorization === `Bearer ${before}`,
    "the owner sees one machine, by this machine's name": mine.machines.length === 1 && mine.machines[0].host === hostname(),
  };
});

await check("login <domain> -: the code is the first line piped in — how the Doklin app hands one over, off the command line; nothing piped in is bad usage that asks nothing", async () => {
  const terminal = await addAgent("Sherin's terminal (Studio)", ALL_SCOPES);
  const box = machine("terminal");
  const empty = calls.length;
  const nothing = await doklin(box, ["login", BASE, "-"], { input: "" });
  const blank = await doklin(box, ["login", BASE, "-"], { input: "\n  \n" });
  const askedNothing = calls.length === empty;
  const leftNothing = !existsSync(box.creds);
  const from = calls.length;
  const r = await doklin(box, ["login", BASE, "-"], { input: `${terminal.code}\n` });
  const sent = calls[from];
  return {
    "nothing piped in is exit 2": refused(nothing, 2, /nothing was piped in/),
    "a blank line is exit 2": refused(blank, 2, /nothing was piped in/),
    "neither asked the domain anything": askedNothing,
    "nor left a credentials file": leftNothing,
    "the piped code logs in": r.code === 0 && r.json.agent.name === "Sherin's terminal (Studio)" && same(r.json.scopes, ALL_SCOPES),
    "it sent the code it was piped": same(asked(from), ["POST login → 201"]) && JSON.parse(sent.body).code === terminal.code,
    "the credentials file holds the login": credsOf(box).workspaces[0].agent === "Sherin's terminal (Studio)",
  };
});

await check("the reviewer and the writer log in on machines of their own", async () => ({
  reviewer: (await doklin(reviewerBox, ["login", BASE, reviewer.code])).json.agent.name === "Reviewer bot",
  writer: (await doklin(writerBox, ["login", BASE, writer.code])).json.agent.name === "Writer bot",
}));

/* ====================================================================== */
/* 3 — reading: whoami, ls, info, read                                    */
/* ====================================================================== */

await check("whoami: the workspace, the agent, what it may do, the sections it sees and the worker's version", async () => {
  const asked = await doklin(editorBox, ["whoami"]);
  const me = asked.json;
  const readerMe = (await doklin(readerBox, ["whoami"])).json;
  return {
    "exit 0": asked.code === 0,
    who: same(me.agent, { id: editor.id, name: "Editor bot", kind: "personal" }) && me.workspace.name === "Notes",
    "what it may do": same(me.scopes, ALL_SCOPES) && same(readerMe.scopes, ["read"]) && readerMe.agent.name === "Reader bot",
    // Sherin's My files is a section of hers, so her agents see it too. Nothing is shared with her yet.
    "the sections it sees, Library first": same(me.sections, ["Library", "My files"]) && same(readerMe.sections, me.sections),
    "the worker": Number.isInteger(me.version),
    "the domain's limits come with it": Number.isInteger(me.limits?.cliDaily) && me.limits.plan === "free",
    "the fleet's sum is a number": Number.isInteger(me.limits?.fleetToday),
    "one line of JSON, nothing on stderr": asked.out.trim().split("\n").length === 1 && asked.err === "",
  };
});

await check("an agent reads words, as a person does: a pipe is no reason for JSON, and --json is the one that asks for it", async () => {
  const words = (args) => doklin(editorBox, args, { words: true });
  const me = await words(["whoami"]);
  const ls = await words(["ls", "Library/Projects"]);
  const read = await words(["read", "Library/Scratch", "--clean"]);
  const search = await words(["search", "not public"]);
  const files = await words(["drive", "ls"]);
  const missing = await words(["read", "Library/Nope"]);
  const usage = await words(["ls", "--nonsense"]);
  // What a script that failed leaves behind it: nothing, piped into a write.
  const blank = await words(["write", "Library/Scratch", "--force"]);
  const kept = await words(["read", "Library/Scratch", "--clean"]);
  const before = await words(["--json", "-w", DOMAIN, "whoami"]);
  return {
    whoami: me.code === 0 && me.out.startsWith(`Editor bot, Sherin's agent on Notes (${DOMAIN})\n`) && me.err === "",
    "ls is a line a document, with nothing on stderr": ls.code === 0 && ls.err === "" && ls.out.startsWith("Library/Projects/Roadmap/\n") && /^Library\/Projects\/status  \[md\]  · edited [^\n]+$/m.test(ls.out),
    "ls is a fraction of its JSON": ls.out.length * 2 < (await doklin(editorBox, ["ls", "Library/Projects"])).out.length,
    "read: the text alone on stdout, what it is on stderr": read.code === 0 && read.out === "# Scratch\n\nNot public.\n" && /^Library\/Scratch · markdown · revision \d+/.test(read.err),
    "search is the documents and the lines": search.code === 0 && /^Library\/Scratch  · edited [^\n]+\n  \d+: Not public\./m.test(search.out),
    "drive ls": files.code === 0 && files.out.startsWith("Library/"),
    "a refusal is a sentence on stderr, with its exit code": missing.code === 3 && missing.out === "" && missing.err.startsWith('doklin: there is no document at "Library/Nope"'),
    "a write with no text is refused, and the note keeps its own": blank.code === 2 && blank.err === "doklin: no text was piped in, so nothing was written — for an empty note, say --empty\n" && kept.out === read.out,
    "the flags every command takes may come before its name": before.code === 0 && before.json.agent.name === "Editor bot",
    "so is bad usage": usage.code === 2 && usage.out === "" && usage.err.startsWith("doklin: "),
  };
});

await check("ls: the sections at the top; in a folder, its folders, and documents with their versions — no address, never a sidecar, never a plain file", async () => {
  const top = (await doklin(editorBox, ["ls"])).json;
  const root = (await doklin(editorBox, ["ls", "Library"])).json;
  const projects = (await doklin(editorBox, ["ls", "Library/Projects"])).json;
  const slashed = (await doklin(editorBox, ["ls", "/Library/Projects/"])).json;
  const lower = (await doklin(editorBox, ["ls", "library/Projects"])).json;
  const deep = (await doklin(editorBox, ["ls", "--deep"])).json;
  const deepProjects = (await doklin(editorBox, ["ls", "Library/Projects", "--deep", "--json"])).json;
  const doc = (list, path) => list.documents.find((d) => d.path === path);
  const home = doc(root, "Library/Home");
  const plan = doc(projects, "Library/Projects/plan");
  return {
    // Sherin's My files is a section of hers, so her agents see it too.
    "the top is the sections, each with who can open it, and no document": same(top, {
      dir: "",
      folders: ["Library", "My files"],
      documents: [],
      sections: [{ path: "Library", kind: "library" }, { path: "My files", kind: "private" }],
    }),
    "Library's folders": same(root.folders, ["Library/Projects"]) && root.dir === "Library",
    "Library's documents": same(root.documents.map((d) => d.path), ["Library/Colours", "Library/Comments", "Library/Diagram", "Library/Home", "Library/Ideas", "Library/Scratch", "Library/Sizes"]),
    "a listing is folders and documents, nothing else": same(Object.keys(root).sort(), ["dir", "documents", "folders"]),
    "a row says no address, public or link: info does": same(Object.keys(unfacted(home)).sort(), ["md", "path"]) && same(Object.keys(unfacted(plan)).sort(), ["html", "md", "path"]),
    "a row says when its document was made and changed, and by whom": hasFacts(home) && hasFacts(plan),
    "a version's facts": home.md.file === "Home.md" && home.md.rev === 1 && home.md.size === Buffer.byteLength(SEED_FILES["Home.md"]) && home.html === undefined,
    "Projects' folders": same(projects.folders, ["Library/Projects/Roadmap"]) && projects.dir === "Library/Projects",
    "plan has both versions, in step": plan.md.file === "plan.md" && plan.html.file === "plan.html" && plan.htmlBehind === undefined,
    "status has only markdown": doc(projects, "Library/Projects/status").md.rev === 1 && doc(projects, "Library/Projects/status").html === undefined,
    "slashes around a folder are forgiven": same(slashed, projects),
    "a section's name in any case": same(lower.documents, projects.documents),
    "--deep is folders and documents too": same(Object.keys(deepProjects).sort(), ["dir", "documents", "folders"]) && deepProjects.documents.some((d) => d.path === "Library/Projects/Roadmap/Paint it"),
    "--deep at the top lists every section's documents and folders": deep.documents.some((d) => d.path === "Library/Projects/Roadmap/Launch") && deep.folders.includes("Library/Projects/Roadmap") && deep.folders.includes("My files"),
    "no sidecar anywhere": !JSON.stringify(deep).includes(".meta.jsonl"),
  };
});

await check("ls: a folder that is not there is exit 3; a hidden or an ignored one is bad usage", async () => ({
  missing: refused(await doklin(editorBox, ["ls", "Library/Nope"]), 3, /no folder "Library\/Nope"/),
  hidden: refused(await doklin(editorBox, ["ls", "Library/.git"]), 2, /hidden/),
  ignored: refused(await doklin(editorBox, ["ls", "Library/node_modules"]), 2, /does not sync/),
}));

await check("info: a document's versions, when it was made and changed and by whom, comment threads, link and public addresses — by its name or either file's; a plain file is refused", async () => {
  const plan = (await doklin(editorBox, ["info", "Library/Projects/plan"])).json;
  const byHtml = (await doklin(editorBox, ["info", "Library/Projects/plan.html"])).json;
  const byMd = (await doklin(editorBox, ["info", "Library/Projects/plan.md", "--json"])).json;
  const comments = (await doklin(editorBox, ["info", "Library/Comments"])).json;
  const home = (await doklin(editorBox, ["info", "Library/Home"])).json;
  const scratch = (await doklin(editorBox, ["info", "Library/Scratch"])).json;
  const ws = (await (await owner("/api/meta")).json()).workspace.id;
  const words = (await doklin(editorBox, ["info", "Library/Scratch"], { tty: true })).out;
  return {
    "a document": plan.kind === "document" && plan.path === "Library/Projects/plan" && plan.md.rev === 1 && plan.html.rev === 1 && plan.comments === 0,
    "each version's size": plan.md.size === Buffer.byteLength(SEED_FILES["Projects/plan.md"]) && plan.html.size === Buffer.byteLength(SEED_FILES["Projects/plan.html"]),
    "its address: its own page": same(plan.public, [`${WORKER}/plan`]),
    "Home is public at / and /home": same(home.public, [`${WORKER}/`, `${WORKER}/home`]),
    "Scratch is not public": scratch.public === undefined,
    "its link, as the app copies it: the markdown's": plan.link === `https://doklin.cc/open#d=${encodeURIComponent(DOMAIN)}&w=${ws}&f=${fidOf("Projects/plan.md")}`,
    "only the link, not the ids it is written from": plan.linkTo === undefined,
    "a person reads it beside the addresses": /\n  link {6}https:\/\/doklin\.cc\/open#\S+\n  public {4}no\n/.test(words),
    "when it was made and changed, and by whom": hasFacts(plan) && /\n  created {3}\d{4}-\d\d-\d\d \d\d:\d\d \([^)]+\) by \S[^\n]*\n  edited {4}\d{4}-\d\d-\d\d \d\d:\d\d \([^)]+\) by \S/.test(words),
    "the same document by either file's name": same(byHtml, plan) && same(byMd, plan),
    "its comment threads are counted": comments.comments === 1,
    "a plain file is bad usage that names what syncs": refused(await doklin(editorBox, ["info", "Library/Projects/assets/pic.png"]), 2, /^Doklin syncs markdown and html documents only — "pic\.png" is neither/),
    "what is not there is exit 3": refused(await doklin(editorBox, ["info", "Library/Nope"]), 3, /there is no document at "Library\/Nope"/),
    "a folder is told it is one": refused(await doklin(editorBox, ["read", "Library/Projects"]), 3, /^"Library\/Projects" is a folder, not a document — doklin ls lists it$/),
    "and a document, asked for as a folder": refused(await doklin(editorBox, ["ls", "Library/Projects/plan"]), 3, /^"Library\/Projects\/plan" is a document, not a folder — doklin info says what it has$/),
  };
});

await check("read: the text on stdout and what is known about it on stderr; --md, --html or an extension picks the version; --clean drops comment markers; -o writes a file", async () => {
  const md = await doklin(editorBox, ["read", "Library/Projects/plan"]);
  const html = await doklin(editorBox, ["read", "Library/Projects/plan", "--html"]);
  const byName = await doklin(editorBox, ["read", "Library/Projects/plan.html"]);
  const explicit = await doklin(editorBox, ["read", "Library/Projects/plan", "--md", "--json"]);
  const spaced = await doklin(editorBox, ["read", "Library/Projects/Roadmap/Ship the boat"]);
  const marked = await doklin(editorBox, ["read", "Library/Comments"]);
  const clean = await doklin(editorBox, ["read", "Library/Comments", "--clean"]);
  const copy = join(SCRATCH, "plan-copy.md");
  const toFile = await doklin(editorBox, ["read", "Library/Projects/plan", "-o", copy]);
  return {
    "markdown by default, byte for byte": md.code === 0 && md.out === SEED_FILES["Projects/plan.md"],
    "what it is, on stderr": same(md.meta, { kind: "document", path: "Library/Projects/plan", file: "Library/Projects/plan.md", rev: 1, version: "md" }),
    "--html": html.out === SEED_FILES["Projects/plan.html"] && same(html.meta, { kind: "document", path: "Library/Projects/plan", file: "Library/Projects/plan.html", rev: 1, version: "html" }),
    "the .html name picks the html": byName.out === html.out && byName.meta.version === "html",
    "--md": explicit.out === md.out && same(explicit.meta, md.meta),
    "a name with spaces — its frontmatter is its text like the rest": spaced.out === SEED_FILES["Projects/Roadmap/Ship the boat.md"] && same(spaced.meta, { kind: "document", path: "Library/Projects/Roadmap/Ship the boat", file: "Library/Projects/Roadmap/Ship the boat.md", rev: 1, version: "md" }),
    "comment markers are kept": marked.out === SEED_FILES["Comments.md"] && marked.out.includes("{=="),
    "--clean drops them and keeps the words": clean.code === 0 && !/\{==|==\}|\{>>|<<\}/.test(clean.out) && clean.out.includes("a highlighted phrase"),
    "-o writes the file and prints nothing": toFile.code === 0 && toFile.out === "" && readFileSync(copy, "utf8") === SEED_FILES["Projects/plan.md"] && toFile.meta.rev === 1,
  };
});

await check("a link to a page, as the app copies it, is taken wherever a document is named: the domain says where it leads, and the command runs in the link's workspace", async () => {
  const ws = (await (await owner("/api/meta")).json()).workspace.id;
  const link = (path, domain = DOMAIN) => `https://doklin.cc/open#d=${encodeURIComponent(domain)}&w=${ws}&f=${fidOf(path)}`;
  const from = calls.length;
  const read = await doklin(editorBox, ["read", link("Projects/plan.md")]);
  const steps = asked(from);
  const info = await doklin(editorBox, ["info", `<${link("Projects/plan.html")}>`]);
  const comments = await doklin(editorBox, ["comments", link("Comments.md")]);
  const wiped = `https://doklin.cc/open#d=${encodeURIComponent(DOMAIN)}&w=w-000000000000&f=${fidOf("Projects/plan.md")}`;
  const opened = await doklin(nobody, ["open", "--dry-run", link("Projects/plan.md")]);
  const forApp = link("Projects/plan.md").replace("https://doklin.cc/open", "doklin://open");
  const handed =
    process.platform === "darwin"
      ? ["open hands a link to the app as it is registered for it", opened.code === 0 && same(JSON.parse(opened.out).links, [forApp])]
      : ["off a Mac, open refuses a link as it refuses a path: there is no app here", refused(opened, 1, /open hands files to the Doklin app, which runs only on a Mac/)];
  return {
    "read takes it: the text, and the path it led to, in its section": read.code === 0 && read.out === SEED_FILES["Projects/plan.md"] && read.meta.path === "Library/Projects/plan",
    "one question first, then the read": same(steps, ["GET find → 200", "GET doc → 200"]),
    "info takes it in a mail's angle brackets, by its html file too": info.code === 0 && info.json.path === "Library/Projects/plan",
    "and comments": comments.code === 0 && comments.json.path === "Library/Comments",
    "a page that is not there is exit 3": refused(await doklin(editorBox, ["read", link("Nope.md")]), 3, /no page at that link/),
    "a link from before the domain was set up again is the same": refused(await doklin(editorBox, ["read", wiped]), 3, /no page at that link/),
    "a link to a workspace this machine is not logged in to says which": refused(await doklin(editorBox, ["read", link("Projects/plan.md", "elsewhere.example.com")]), 6, /not logged in to elsewhere\.example\.com/),
    "-w naming another workspace than the link's is bad usage": refused(await doklin(editorBox, ["read", link("Projects/plan.md"), "-w", "elsewhere.example.com"]), 2, /that link is to a page in localhost/),
    [handed[0]]: handed[1],
  };
});

await check("read: what is not there is exit 3 and says which half is missing; a sidecar, a plain file and a hidden path are bad usage", async () => {
  const noHtml = await doklin(editorBox, ["read", "Library/Home", "--html"]);
  return {
    "no such document": refused(await doklin(editorBox, ["read", "Library/Nope"]), 3, /there is no document at "Library\/Nope"/),
    "no html version": refused(noHtml, 3, /Library\/Home has no html version/) && noHtml.problem.code === "no_html",
    "a sidecar is not a document": refused(await doklin(editorBox, ["read", "Library/Sizes.meta.jsonl"]), 2, /comments commands/),
    "nor is a plain file": refused(await doklin(editorBox, ["read", "Library/Projects/Roadmap/notes.txt"]), 2, /Doklin syncs markdown and html documents only — "notes\.txt" is neither/),
    "a hidden path": refused(await doklin(editorBox, ["read", ".env"]), 2, /hidden/),
  };
});

await check("a path with no section is refused by every command that names one — exit 2, with the sentence that says which to use — and nothing changes", async () => {
  const said = /^Projects\/plan is in no section\. Say which: Library\/Projects\/plan \(everyone\), "My files\/Projects\/plan" \(only your person\) or "Shared with me\/<name>\/…" \(something shared with them\)\.$/;
  const facts = {};
  for (const args of [
    ["read", "Projects/plan"], ["versions", "Projects/plan"], ["revert", "Projects/plan", "--to", "1", "--if-rev", "1"], ["info", "Projects/plan"], ["comments", "Projects/plan"],
    ["write", "Projects/plan", "--force"], ["edit", "Projects/plan", "--find", "June", "--replace", "July"],
    ["comment", "Projects/plan", "--on", "June", "-m", "When?"], ["rm", "Projects/plan"],
    ["mv", "Projects/plan", "Library/Projects/plan-2"], ["mv", "Library/Projects/plan", "Projects/plan"],
    ["publish", "Projects/plan"], ["unpublish", "Projects/plan"],
  ]) {
    facts[args.join(" ")] = refused(await doklin(editorBox, args, { input: "# Lost\n" }), 2, said);
  }
  facts["ls of a folder with no section"] = refused(await doklin(editorBox, ["ls", "Projects"]), 2, /^Projects is in no section\. Say which: Library\/Projects \(everyone\)/);
  facts["search --in one"] = refused(await doklin(editorBox, ["search", "plan", "--in", "Projects"]), 2, /^Projects is in no section\./);
  const plan = await doklin(editorBox, ["read", "Library/Projects/plan"]);
  facts["the document is as it was"] = plan.out === SEED_FILES["Projects/plan.md"] && plan.meta.rev === 1;
  facts["nothing was made where the paths pointed"] = (await doklin(editorBox, ["info", "Library/Projects/plan-2"])).code === 3;
  return facts;
});

/* ====================================================================== */
/* 4 — changing documents: write, edit                                    */
/* ====================================================================== */

const ALPHA = "# Alpha\n\nThe boat ships in June if the paint dries.\n\nThe boat is blue. The boat is fast.\n";
const ALPHA_HTML =
  "<!doctype html><html><head><title>Alpha</title></head><body><h1>Alpha page</h1><p>The boat ships in June.</p><ul><li>One item</li><li>One more item</li></ul></body></html>";

await check("write: creates a document from what is piped in; replacing needs the revision that was read, or --force; the same text again writes nothing; --dry-run only says", async () => {
  const from = calls.length;
  const first = "first draft\n";
  const created = await doklin(editorBox, ["write", "Library/Drive/alpha"], { input: first });
  const bare = await doklin(editorBox, ["write", "Library/Drive/alpha"], { input: "lost\n" });
  const second = await doklin(editorBox, ["write", "Library/Drive/alpha", "--if-rev", "1"], { input: "# Alpha\n\nsecond draft\n" });
  const stale = await doklin(editorBox, ["write", "Library/Drive/alpha", "--if-rev", "1"], { input: "lost\n" });
  const both = await doklin(editorBox, ["write", "Library/Drive/alpha", "--if-rev", "2", "--force"], { input: "lost\n" });
  const forced = await doklin(editorBox, ["write", "Library/Drive/alpha", "--force", "--json"], { input: "# Alpha\n\nthird draft\n" });
  const unchanged = await doklin(editorBox, ["write", "Library/Drive/alpha", "--force"], { input: "# Alpha\n\nthird draft\n" });
  const dry = await doklin(editorBox, ["write", "Library/Drive/alpha", "--if-rev=3", "--dry-run"], { input: "never\n" });
  const now = await doklin(editorBox, ["read", "Library/Drive/alpha"]);
  const last = await doklin(editorBox, ["write", "Library/Drive/alpha", "--if-rev", "3"], { input: ALPHA });
  const info = (await doklin(editorBox, ["info", "Library/Drive/alpha"])).json;
  return {
    created: created.code === 0 && same(created.json, { kind: "document", path: "Library/Drive/alpha", version: "md", file: "alpha.md", rev: 1, size: Buffer.byteLength(first), created: true }),
    "creating answered 201": asked(from)[0] === "PUT doc → 201",
    "replacing with no revision is a conflict that names it": refused(bare, 5, /--if-rev 1/) && bare.problem.code === "needs_rev" && bare.problem.rev === 1,
    "--if-rev with the revision read": second.code === 0 && second.json.rev === 2 && second.json.created === false,
    "a stale --if-rev is a conflict that says where it is now": refused(stale, 5, /revision 2, not 1/) && stale.problem.rev === 2,
    "--if-rev with --force is bad usage": refused(both, 2, /not both/),
    "--force replaces whatever is there": forced.code === 0 && forced.json.rev === 3,
    "the same text again is not a revision": unchanged.code === 0 && unchanged.json.unchanged === true && unchanged.json.rev === 3,
    "--dry-run says what would happen": dry.code === 0 && dry.json.written === false && dry.json.rev === 4,
    "…and changes nothing": now.out === "# Alpha\n\nthird draft\n" && now.meta.rev === 3,
    "nothing refused was written": last.code === 0 && last.json.rev === 4,
    "it is signed with the agent": info.md.by === editor.id && info.md.byName === "Editor bot" && info.md.rev === 4,
  };
});

await check("write --from: a file's bytes become a document; a plain file — a CSV, a picture — is refused, and nothing is written", async () => {
  const beta = "# Beta\n\nA second document, from a file.\n";
  const made = await doklin(editorBox, ["write", "Library/Drive/beta", "--from", scratchFile("beta.md", beta)]);
  const from = calls.length;
  const csv = await doklin(editorBox, ["write", "Library/Drive/data.csv", "--from", scratchFile("data.csv", "name,knots\nAda,7\n")]);
  const picture = await doklin(editorBox, ["write", "Library/Drive/pic.png", "--force"], { input: PIXEL_PNG });
  const wire = asked(from);
  const listed = JSON.stringify((await doklin(editorBox, ["ls", "--deep"])).json);
  return {
    "a document from a file": made.code === 0 && made.json.created === true && (await doklin(editorBox, ["read", "Library/Drive/beta"])).out === beta,
    "a CSV is bad usage that names what syncs": refused(csv, 2, /^Doklin syncs markdown and html documents only — "data\.csv" is neither\. Name a document/),
    "so is a picture, --force or not": refused(picture, 2, /Doklin syncs markdown and html documents only — "pic\.png" is neither/),
    "the domain refused each": same(wire, ["PUT doc → 400", "PUT doc → 400"]),
    "nothing was written": !/data\.csv|pic\.png/.test(listed),
  };
});

await check("write: the answer ends with what the text does in Doklin that its markdown doesn't say — a second title, a table's comment that draws nothing — a line each, and only where the write brought it in", async () => {
  const opened = "# Launch plan\n\nWe ship in June.\n";
  const titled = await doklin(editorBox, ["write", "Library/Drive/Launch plan", "--from", scratchFile("titled.md", opened)], { tty: true });
  const table = "We ship in June.\n\n| Task | Owner |\n| --- | --- |\n| Billing <!-- row: blue --> | Priya |\n";
  const piped = await doklin(editorBox, ["write", "Library/Drive/Launch plan", "--if-rev", "1"], { input: table });
  const fixed = await doklin(editorBox, ["edit", "Library/Drive/Launch plan", "--find", "row: blue", "--replace", "row: purple"], { tty: true });
  const read = await doklin(editorBox, ["read", "Library/Drive/Launch plan"]);
  // Gone again, so that what the checks after this one list is theirs.
  const removed = await doklin(editorBox, ["rm", "Library/Drive/Launch plan"]);
  return {
    "the text answer says what was written, then the note": titled.code === 0 &&
      titled.out.startsWith(
        'Created the markdown version of Library/Drive/Launch plan — revision 1.\nIt opens with "# Launch plan", its name again: the app already shows the name above the text as its title, so readers see it twice. Remove that line.\n',
      ),
    "JSON carries the notes as the domain wrote them": piped.code === 0 &&
      same(piped.json.notes, ['"<!-- row: blue -->" draws nothing: "blue" is not one of the colours, which are grey, red, orange, yellow, green, teal, purple and pink.']),
    "an edit that fixes it has nothing to say": fixed.code === 0 && fixed.out.trim() === "Changed 1 place in the markdown version of Library/Drive/Launch plan — revision 3.",
    "the text is what was sent": read.out === table.replace("row: blue", "row: purple"),
    "and it is removed": removed.code === 0,
  };
});

const POSTER = "<!doctype html><html><body><h1>Regatta poster</h1><p>Saturday at one.</p></body></html>";

await check("html: a page from before custom views is listed and read, and takes a note beside it; nothing writes one — --html, a name ending .html, an html-only document with no flag — and each refusal says where to go", async () => {
  // The pages are a Mac's, as in the workspaces that made some before views.
  await macWrites({ "Drive/alpha.html": ALPHA_HTML, "Drive/poster.html": POSTER, "Drive/page.html": "<h1>Page</h1><p>Made first as html.</p>" });
  let from = calls.length;
  const html = await doklin(editorBox, ["write", "Library/Drive/alpha", "--html"], { input: ALPHA_HTML });
  const forced = await doklin(editorBox, ["write", "Library/Drive/alpha", "--html", "--force", "--dry-run"], { input: ALPHA_HTML });
  const unasked = asked(from);
  from = calls.length;
  const named = await doklin(editorBox, ["write", "Library/Drive/fresh.html"], { input: POSTER });
  const byName = asked(from);
  const row = (await doklin(editorBox, ["ls", "Library/Drive"])).json.documents.find((d) => d.path === "Library/Drive/alpha");
  const readHtml = await doklin(editorBox, ["read", "Library/Drive/alpha", "--html"]);

  const guess = await doklin(editorBox, ["write", "Library/Drive/poster", "--force"], { input: "# Poster\n" });
  const read = await doklin(editorBox, ["read", "Library/Drive/poster"]);
  const readMd = await doklin(editorBox, ["read", "Library/Drive/poster", "--md"]);
  const info = (await doklin(editorBox, ["info", "Library/Drive/poster"])).json;

  const addMd = await doklin(editorBox, ["write", "Library/Drive/page", "--md"], { input: "# Page\n\nIts markdown came second.\n" });
  const both = (await doklin(editorBox, ["info", "Library/Drive/page"])).json;
  const nowMd = await doklin(editorBox, ["read", "Library/Drive/page"]);
  const CLOSED = /^Doklin no longer writes html versions — a designed page is now a custom view of its note \(doklin help views\), and doklin help html says what to do with the html that is here$/;
  return {
    "--html is bad usage that sends to views, before anything is asked of the domain": refused(html, 2, CLOSED) && refused(forced, 2, CLOSED) && same(unasked, []),
    "a name ending .html is refused by the domain, in the same words": refused(named, 2, CLOSED) && named.problem.code === "html_closed" && same(byName, ["PUT doc → 400"]),
    "nothing was written": (await doklin(editorBox, ["read", "Library/Drive/fresh"])).code === 3 && readHtml.meta.rev === 1,
    "ls shows both versions": row.md.rev === 4 && row.html.rev === 1 && row.htmlBehind === undefined,
    "the page reads as it was written": readHtml.out === ALPHA_HTML && readHtml.meta.version === "html",
    "writing to an html-only document with no flag is refused, even forced": refused(guess, 2, /poster has only an html version, which Doklin no longer writes — say --md to give it a note beside the page \(doklin help html\)$/) && guess.problem.code === "html_only",
    "reading it with no flag gives the html": read.out === POSTER && read.meta.version === "html",
    "--md says there is none": refused(readMd, 3, /only an html version/) && readMd.problem.code === "no_md",
    "info shows the one version": info.html.rev === 1 && info.md === undefined,
    "--md gives an html page its note": addMd.code === 0 && addMd.json.version === "md" && addMd.json.created === true,
    "then the document has both, and reads as markdown": both.md.rev === 1 && both.html.rev === 1 && nowMd.meta.version === "md",
  };
});

await check("write: what the workspace cannot hold is refused — not text, a hidden or ignored path, a sidecar, a name taken in another case, a comment marker nobody started", async () => {
  const notText = await doklin(editorBox, ["write", "Library/Drive/garbled"], { input: Buffer.from([0x23, 0x20, 0xff, 0xfe, 0x0a]) });
  const invented = await doklin(editorBox, ["write", "Library/Drive/alpha", "--force"], { input: "# Alpha\n\nA {==made-up==}{>>#zzzzzz<<} marker.\n" });
  const facts = {
    "markdown that is not UTF-8": refused(notText, 2, /not UTF-8/),
    "a hidden path": refused(await doklin(editorBox, ["write", "Library/.secret/plan"], { input: "x" }), 2, /hidden/),
    "an ignored folder": refused(await doklin(editorBox, ["write", "Library/node_modules/plan"], { input: "x" }), 2, /does not sync/),
    "a sidecar": refused(await doklin(editorBox, ["write", "Library/Drive/alpha.meta.jsonl", "--force"], { input: "x" }), 2, /comments commands/),
    "a path that climbs out": refused(await doklin(editorBox, ["write", "../outside"], { input: "x" }), 2, /not a path in a workspace/),
    "a name taken in another case is that document, not a second one": refused(await doklin(editorBox, ["write", "Library/DRIVE/Alpha"], { input: "x" }), 5, /Library\/Drive\/alpha already exists/),
    "a marker no thread has": refused(invented, 2, /add a comment marker \(#zzzzzz\) — start a thread with `doklin comment`/) && invented.problem.code === "comments" && same(invented.problem.added, ["zzzzzz"]),
  };
  const alpha = await doklin(editorBox, ["read", "Library/Drive/alpha"]);
  facts["none of it touched the document"] = alpha.out === ALPHA && alpha.meta.rev === 4;
  const byOtherCase = await doklin(editorBox, ["read", "library/drive/ALPHA.md"]);
  facts["…and reads as it, under the name it has"] = byOtherCase.out === ALPHA && byOtherCase.meta.path === "Library/Drive/alpha";
  facts["none of it made a file"] = !/garbled|outside|secret|node_modules/.test(JSON.stringify((await doklin(editorBox, ["ls", "--deep"])).json));
  return facts;
});

await check("write: a name with spaces and letters beyond ASCII goes there and comes back the same", async () => {
  const name = "Library/Drive/Café notes ☕";
  const made = await doklin(editorBox, ["write", name], { input: "# Café\n\nÀ bientôt.\n" });
  const read = await doklin(editorBox, ["read", name]);
  const listed = (await doklin(editorBox, ["ls", "Library/Drive"])).json.documents.map((d) => d.path);
  // `--` ends the options, for a name that begins with a dash.
  const dashed = await doklin(editorBox, ["write", "--", "Library/Drive/-dashed"], { input: "- a list\n" });
  const dashedBack = await doklin(editorBox, ["read", "--clean", "--", "Library/Drive/-dashed"]);
  const dashedGone = await doklin(editorBox, ["rm", "--", "Library/Drive/-dashed"]);
  return {
    "a name that begins with a dash, after --": dashed.code === 0 && dashed.json.path === "Library/Drive/-dashed" && dashedBack.out === "- a list\n" && dashedGone.code === 0,
    created: made.code === 0 && made.json.path === name && made.json.file === "Café notes ☕.md",
    "read back": read.out === "# Café\n\nÀ bientôt.\n" && read.meta.path === name && read.meta.file === `${name}.md`,
    listed: listed.includes(name),
  };
});

await check("a change made on a Mac between the read and the write: the write is refused (exit 5) with the revision the document is at, and nothing is lost", async () => {
  const before = await doklin(editorBox, ["read", "Library/Scratch"]);
  await macWrites({ "Scratch.md": "# Scratch\n\nTyped on the Mac.\n" });
  const lost = await doklin(editorBox, ["write", "Library/Scratch", "--if-rev", String(before.meta.rev)], { input: "# Scratch\n\nFrom the bot.\n" });
  const after = await doklin(editorBox, ["read", "Library/Scratch"]);
  const redo = await doklin(editorBox, ["write", "Library/Scratch", "--if-rev", String(after.meta.rev)], { input: `${after.out}\nAnd from the bot.\n` });

  // The same inside one `edit`: the Mac's change lands after the CLI has read
  // the document and before its write arrives.
  meanwhile = {
    match: (req) => req.method === "PUT" && req.url.startsWith("/api/agent/doc"),
    run: () => macWrites({ "Scratch.md": "# Scratch\n\nTyped on the Mac again.\n" }),
  };
  const raced = await doklin(editorBox, ["edit", "Library/Scratch", "--find", "Typed on the Mac", "--replace", "Typed by the bot"]);
  const settled = await doklin(editorBox, ["read", "Library/Scratch"]);
  return {
    "the write is a conflict": refused(lost, 5, /changed after you read it/) && lost.problem.rev === before.meta.rev + 1,
    "the Mac's text is what is there": after.out === "# Scratch\n\nTyped on the Mac.\n" && after.meta.rev === before.meta.rev + 1,
    "reading again, then writing, works": redo.code === 0 && redo.json.rev === before.meta.rev + 2,
    "an edit that the Mac overtook is a conflict too": meanwhile === null && refused(raced, 5, /changed after you read it/),
    "…and the Mac's text stands": settled.out === "# Scratch\n\nTyped on the Mac again.\n",
  };
});

await check("versions, read --version, revert: what a document said before, whoever replaced it — listed by its revisions with who wrote each, one printed, one put back over the version that is there and no newer one; in words, columns", async () => {
  const doc = "Library/Kept/Launch plan";
  const first = "# Before\n\nThe beta opens on {==Tuesday==}{>>#when99<<} for everyone on the list.\n";
  const meta = '{"doklin":"meta","v":1}\n{"t":"mthread","id":"when99","comments":[{"author":"Sherin","at":1782900000000,"body":"Really?"}]}\n';
  await macWrites({ "Kept/Launch plan.md": first, "Kept/Launch plan.meta.jsonl": meta });
  const only = await doklin(editorBox, ["versions", doc], { words: true });
  await macWrites({ "Kept/Launch plan.md": "# After\n\nNo beta.\n" });
  const wrote = await doklin(editorBox, ["write", doc, "--if-rev", "2"], { input: "The bot's own.\n" });
  const listed = await doklin(editorBox, ["versions", doc]);
  const words = await doklin(editorBox, ["versions", doc], { words: true });
  const old = await doklin(editorBox, ["read", doc, "--version", "2"]);
  const oldWords = await doklin(editorBox, ["read", doc, "--version", "2"], { words: true });
  const none = await doklin(editorBox, ["read", doc, "--version", "77"]);
  const to = (n, rev, more = [], how = {}) => doklin(editorBox, ["revert", doc, "--to", n, ...(rev ? ["--if-rev", rev] : []), ...more], how);
  const noRev = await to("2");
  const dry = await to("2", "3", ["--dry-run"]);
  await macWrites({ "Kept/Launch plan.md": "Typed on a Mac meanwhile.\n" });
  const stale = await to("2", "3");
  const done = await to("2", "4", [], { words: true });
  const again = await to("2", "5");
  const after = await doklin(editorBox, ["read", doc]);
  const undone = await to("4", "5");
  const noted = await doklin(editorBox, ["versions", doc], { words: true });
  return {
    "a document written once says so": /^1  now  Sherin  today \d\d:\d\d\nNo earlier version of Library\/Kept\/Launch plan is kept yet\.\n$/.test(only.out),
    "what a write replaced is a version, with who wrote it": wrote.code === 0 && same(listed.json.versions.map((v) => [v.rev, v.now === true, v.byName, v.agent === true]), [[3, true, "Editor bot", true], [2, false, "Sherin", false]]),
    "in words, in columns": /^3  now  Editor bot \(agent\)  today \d\d:\d\d\n2       Sherin              today \d\d:\d\d\n$/.test(words.out),
    "read --version prints it, and says on stderr what it is": old.code === 0 && old.out === "# After\n\nNo beta.\n" && old.meta.rev === 2 && old.meta.now === 3 && oldWords.err === "Library/Kept/Launch plan · version 2 · it is at version 3 now\n",
    "one that is not kept is exit 3": refused(none, 3, /^no version of Library\/Kept\/Launch plan is kept at revision 77/),
    "revert without --if-rev: exit 2, with the number, who and when": refused(noRev, 2, /^Say which version is there as you see it: --if-rev 3 \(Editor bot \(agent\), today \d\d:\d\d\)\. Then nothing newer is replaced without you knowing\.$/),
    "a dry run says what it would make, and makes none": dry.code === 0 && dry.json.written === false && dry.json.rev === 4,
    "over a newer one than was seen: exit 5": refused(stale, 5, /^Library\/Kept\/Launch plan moved on: it is at version 4 now\./) && stale.problem.rev === 4,
    "reverted, in words": done.out === "Library/Kept/Launch plan now says what version 2 said. This is version 5.\nVersion 4 is still in its history.\n",
    "the same again writes nothing": again.code === 0 && again.json.unchanged === true,
    "it says what it said then": after.out === "# After\n\nNo beta.\n" && after.meta.rev === 5,
    "a revert is undone by another": undone.code === 0 && undone.json.rev === 6,
    "and the list says so": /^6  now  Editor bot \(agent\)  today \d\d:\d\d  \(says what version 4 said\)\n5       Editor bot \(agent\)  today \d\d:\d\d  \(says what version 2 said\)\n4       Sherin /.test(noted.out),
  };
});

await check("edit: changes part of a document with the revision it read; --find must occur once unless --all; nothing found is exit 3; --dry-run only says", async () => {
  let from = calls.length;
  const once = await doklin(editorBox, ["edit", "Library/Drive/alpha", "--find", "blue", "--replace", "green"]);
  const put = calls.slice(from).find((c) => c.method === "PUT");
  const wire = asked(from);

  from = calls.length;
  const none = await doklin(editorBox, ["edit", "Library/Drive/alpha", "--find", "no such words", "--replace", "x"]);
  const many = await doklin(editorBox, ["edit", "Library/Drive/alpha", "--find", "The boat", "--replace", "A boat"]);
  const refusedWire = asked(from);

  const all = await doklin(editorBox, ["edit", "Library/Drive/alpha", "--find", "is ", "--replace=was ", "--all", "--json"]);
  const cut = await doklin(editorBox, ["edit", "Library/Drive/alpha", "--find", " The boat was fast.", "--replace", ""]);
  const dry = await doklin(editorBox, ["edit", "Library/Drive/alpha", "--find", "green", "--replace", "red", "--dry-run"]);
  const now = await doklin(editorBox, ["read", "Library/Drive/alpha"]);
  from = calls.length;
  const html = await doklin(editorBox, ["edit", "Library/Drive/alpha", "--html", "--find", "Alpha page", "--replace", "Alpha, the page"]);
  const onlyHtml = await doklin(editorBox, ["edit", "Library/Drive/poster", "--find", "Saturday", "--replace", "Sunday"]);
  const htmlWire = asked(from);
  return {
    "one place changed": once.code === 0 && once.json.rev === 5 && once.json.version === "md",
    "a read, then a write that names the revision read": same(wire, ["GET doc → 200", "PUT doc → 200"]) && put.headers["if-rev"] === "4",
    "nothing found is exit 3": refused(none, 3, /does not occur in the markdown version of Library\/Drive\/alpha/),
    "found more than once is a conflict that counts them": refused(many, 5, /occurs 3 times/),
    "neither wrote anything": same(refusedWire, ["GET doc → 200", "GET doc → 200"]),
    "--all changes every one": all.code === 0 && all.json.rev === 6,
    "--replace may be empty": cut.code === 0 && cut.json.rev === 7,
    "--dry-run says what would happen": dry.code === 0 && dry.json.written === false && dry.json.rev === 8,
    "the text after all that": now.out === "# Alpha\n\nThe boat ships in June if the paint dries.\n\nThe boat was green.\n" && now.meta.rev === 7,
    "--html is refused, and sent to views": refused(html, 2, /^Doklin no longer writes html versions — a designed page is now a custom view of its note \(doklin help views\)/),
    "so is an edit of an html-only document, once its read says what it is": refused(onlyHtml, 2, /^Doklin no longer writes html versions/) && same(htmlWire, ["GET doc → 200"]),
    "neither page changed": (await doklin(editorBox, ["read", "Library/Drive/alpha", "--html"])).out === ALPHA_HTML && (await doklin(editorBox, ["read", "Library/Drive/poster"])).out === POSTER,
  };
});

await check("html is behind: changing the markdown of a document that has an html version says so — in the answer, with a note that sends the agent to its person and to views, in ls, in info, when reading — and nothing here brings it level", async () => {
  const edit = await doklin(editorBox, ["edit", "Library/Projects/plan", "--find", "June", "--replace", "July"]);
  const row = (await doklin(editorBox, ["ls", "Library/Projects"])).json.documents.find((d) => d.path === "Library/Projects/plan");
  const info = (await doklin(editorBox, ["info", "Library/Projects/plan"])).json;
  const read = await doklin(editorBox, ["read", "Library/Projects/plan"]);
  const rewritten = await doklin(editorBox, ["write", "Library/Projects/plan", "--html", "--if-rev", "1"], { input: SEED_FILES["Projects/plan.html"].replace("Rendered by hand", "Rendered again") });
  const after = (await doklin(editorBox, ["info", "Library/Projects/plan"])).json;
  return {
    "the edit's answer": edit.code === 0 && edit.json.rev === 2 && edit.json.htmlBehind === true,
    "its note": same(edit.json.notes, [
      "It still has an html version, from before custom views, which goes on saying what an older text said. Doklin no longer writes html: tell the person you work for, and move the page to a custom view when they say so (doklin help html).",
    ]),
    ls: row.htmlBehind === true,
    info: info.htmlBehind === true,
    read: read.out.includes("July") && read.meta.htmlBehind === true,
    "writing the html again is refused, and the page stays behind": refused(rewritten, 2, /^Doklin no longer writes html versions/) && after.htmlBehind === true && after.html.rev === 1,
  };
});


await check("a custom view: written, read, edited and removed by the note's name with --view; refused only when Doklin cannot read it; every write of the note says whether it still fits, and so do ls and info", async () => {
  const NOTE = "Plan.\n\n## Weekly\n\n- one\n- two\n";
  const VIEW = '<view>\n<style>.note h2 { color: red }</style>\n<toggle for="section.level-2"/>\n</view>\n';
  const note = await doklin(editorBox, ["write", "Library/Views/Plan"], { input: NOTE });
  const inspect = await doklin(editorBox, ["view", "inspect", "Library/Views/Plan"]);
  const scaffold = await doklin(editorBox, ["view", "scaffold", "Library/Views/Plan"], { words: true });
  const validated = await doklin(editorBox, ["view", "validate", "Library/Views/Plan", "--stdin"], { input: scaffold.out });
  const fromFile = join(SCRATCH, "scaffold.view");
  writeFileSync(fromFile, scaffold.out);
  const checkedFile = await doklin(editorBox, ["view", "validate", "Library/Views/Plan", "--from", fromFile]);
  const invalid = await doklin(editorBox, ["view", "validate", "Library/Views/Plan", "--stdin"], { input: '<view><script>bad()</script></view>' });
  const absent = await doklin(editorBox, ["read", "Library/Views/Plan", "--view"]);
  const unread = await doklin(editorBox, ["write", "Library/Views/Plan", "--view"], { input: '<view v="2"></view>' });
  const made = await doklin(editorBox, ["write", "Library/Views/Plan", "--view"], { input: VIEW });
  const installed = await doklin(editorBox, ["view", "validate", "Library/Views/Plan"]);
  const read = await doklin(editorBox, ["read", "Library/Views/Plan", "--view"]);
  const readNote = await doklin(editorBox, ["read", "Library/Views/Plan"]);
  const both = await doklin(editorBox, ["read", "Library/Views/Plan", "--view", "--md"]);
  const kept = await doklin(editorBox, ["edit", "Library/Views/Plan", "--find", "- two", "--replace", "- two\n- three"]);
  const broke = await doklin(editorBox, ["edit", "Library/Views/Plan", "--find", "## Weekly", "--replace", "Weekly:"]);
  const info = (await doklin(editorBox, ["info", "Library/Views/Plan"])).json;
  const fixed = await doklin(editorBox, ["edit", "Library/Views/Plan", "--view", "--find", '<toggle for="section.level-2"/>\n', "--replace", ""]);
  const row = (await doklin(editorBox, ["ls", "Library/Views"])).json.documents.find((d) => d.path === "Library/Views/Plan");
  const gone = await doklin(editorBox, ["rm", "Library/Views/Plan", "--view"]);
  const after = await doklin(editorBox, ["read", "Library/Views/Plan", "--view"]);
  return {
    "the note": note.code === 0,
    "inspect needs no .view": inspect.code === 0 && inspect.json.installed === false && inspect.json.parts.length === 0,
    "scaffold prints a valid sidecar and never creates it": scaffold.out.startsWith("<view>") && validated.json.fits && absent.code === 3,
    "installed and proposed files validate": checkedFile.code === 0 && checkedFile.json.fits && installed.code === 0 && installed.json.fits,
    "an unsafe proposal fails": invalid.code !== 0 && /scripts/.test(invalid.err),
    "a view Doklin cannot read is refused, with the reader's sentence": refused(unread, 2),
    "written beside its note, and said to fit": made.code === 0 && made.json.kind === "view" && made.json.created === true && made.json.fits === true,
    "read by the note's name": read.code === 0 && read.out === VIEW && read.meta.kind === "view" && read.meta.rev === 1,
    "a read of the note says it has one": readNote.code === 0 && readNote.meta.view === true,
    "--view with --md is bad usage": refused(both, 2, /say --view alone/),
    "a write of the note that keeps it says it still fits": kept.code === 0 && kept.json.view?.fits === true,
    "one that breaks it is stored, and says what no longer fits": broke.code === 0 && broke.json.view?.fits === false && broke.json.view.problems.length === 1,
    "info says what no longer fits": info.view?.fits === false && info.view.problems.length === 1,
    "edit --view changes the view": fixed.code === 0 && fixed.json.kind === "view" && fixed.json.rev === 2 && fixed.json.fits === true,
    "ls says it": row?.view?.file === "Plan.view",
    "rm --view takes the view alone": gone.code === 0 && gone.json.kind === "view" && refused(after, 3, /has no custom view/),
  };
});

/* ====================================================================== */
/* 5 — comments                                                           */
/* ====================================================================== */

/** The first thread on Library/Drive/alpha's markdown, and the one on its html. */
let thread;
let htmlThread;

await check("comment: starts a thread on words of the markdown — the text gains a marker there, and the words said are the agent's; comments lists it; reply answers it", async () => {
  const from = calls.length;
  const started = await doklin(editorBox, ["comment", "Library/Drive/alpha", "--on", "ships in June", "-m", "Is that still true?"]);
  thread = started.json.thread;
  const text = await doklin(editorBox, ["read", "Library/Drive/alpha"]);
  const clean = await doklin(editorBox, ["read", "Library/Drive/alpha", "--clean"]);
  const listed = (await doklin(editorBox, ["comments", "Library/Drive/alpha"])).json;
  const answered = await doklin(reviewerBox, ["reply", "Library/Drive/alpha", thread, "--message", "Yes."]);
  const after = (await doklin(reviewerBox, ["comments", "Library/Drive/alpha.md", "--json"])).json;
  const info = (await doklin(editorBox, ["info", "Library/Drive/alpha"])).json;
  const t = listed.threads[0];
  return {
    "the answer": started.code === 0 && typeof thread === "string" && thread.length > 0 && same(started.json, { path: "Library/Drive/alpha", thread, version: "md", on: "ships in June", line: 3 }),
    "starting one answered 201": asked(from)[0] === "POST comments → 201",
    "the marker is in the text, around those words": text.out === `# Alpha\n\nThe boat {==ships in June==}{>>#${thread}<<} if the paint dries.\n\nThe boat was green.\n`,
    "the markdown moved on a revision": text.meta.rev === 8,
    "--clean reads it without the marker": clean.out === "# Alpha\n\nThe boat ships in June if the paint dries.\n\nThe boat was green.\n",
    "comments lists it": listed.path === "Library/Drive/alpha" && listed.threads.length === 1 && t.id === thread && t.version === "md" && t.on === "ships in June" && t.line === 3 && t.orphaned === undefined,
    "said by the agent, just now": t.comments.length === 1 && t.comments[0].author === "Editor bot" && t.comments[0].body === "Is that still true?" && Math.abs(Date.now() - t.comments[0].at) < 60_000,
    "reply answers it": answered.code === 0 && same(answered.json, { path: "Library/Drive/alpha", thread, version: "md", comments: 2 }),
    "…under the name of who replied": same(after.threads[0].comments.map((c) => [c.author, c.body]), [["Editor bot", "Is that still true?"], ["Reviewer bot", "Yes."]]),
    "a reply does not touch the text": (await doklin(editorBox, ["read", "Library/Drive/alpha"])).meta.rev === 8,
    "info counts the thread": info.comments === 1,
    "the sidecar never shows": !JSON.stringify((await doklin(editorBox, ["ls", "Library/Drive"])).json).includes("meta.jsonl"),
  };
});

await check("comments: a thread somebody started in the app reads back — its words, who said what, and when — and an agent can answer it", async () => {
  // As the app leaves it on disk and a Mac syncs it: a bare marker in the
  // markdown, the conversation in the sidecar (src/metaFile.ts).
  await macWrites({
    "Review.md": "# Review\n\nThe keel is {==too shallow==}{>>#k3m9x2<<} for this hull.\n",
    "Review.meta.jsonl": '{"doklin":"meta","v":1}\n{"t":"mthread","id":"k3m9x2","comments":[{"author":"Ada","at":1757000000000,"body":"By how much?"}]}\n',
  });
  const seeded = (await doklin(readerBox, ["comments", "Library/Review"])).json;
  const answered = await doklin(reviewerBox, ["reply", "Library/Review", "k3m9x2", "-m", "Two inches."]);
  const after = (await doklin(readerBox, ["comments", "Library/Review"])).json.threads[0].comments;
  return {
    "the app's thread": same(seeded, {
      path: "Library/Review",
      threads: [{ id: "k3m9x2", version: "md", on: "too shallow", line: 3, comments: [{ author: "Ada", at: 1757000000000, body: "By how much?" }] }],
    }),
    "an agent answers it": answered.code === 0 && answered.json.comments === 2 && same(after.map((c) => c.author), ["Ada", "Reviewer bot"]),
    "the text keeps its marker": (await doklin(readerBox, ["read", "Library/Review"])).out.includes("{==too shallow==}{>>#k3m9x2<<}"),
  };
});

await check("reply, comments: a link to a document in a comment is said back as what it opens, and comments lists it under the comment's own words, where it leads now", async () => {
  const words = "As [Home](Home.md) says, not [the old one](Nope.md).";
  const opens = [{ words: "Home", path: "Library/Home" }, { words: "the old one", closed: true }];
  const dry = await doklin(reviewerBox, ["reply", "Library/Review", "k3m9x2", "-m", words, "--dry-run"]);
  const said = await doklin(reviewerBox, ["reply", "Library/Review", "k3m9x2", "-m", words]);
  const listed = (await doklin(readerBox, ["comments", "Library/Review"])).json.threads[0].comments;
  const typed = await doklin(reviewerBox, ["comments", "Library/Review"], { tty: true });
  const typedReply = await doklin(reviewerBox, ["reply", "Library/Review", "k3m9x2", "-m", "[Home](Home.md) again, and [gone](Nope.md).", "--dry-run"], { tty: true });
  return {
    "a dry run says what each would open": dry.code === 0 && dry.json.written === false && same(dry.json.links, opens),
    "the answer says what each opens": said.code === 0 && same(said.json.links, opens),
    "comments keeps the words, and says the same beside them": listed.length === 3 && listed[2].body === words && same(listed[2].links, opens),
    "a comment with no link says nothing of links": listed[0].links === undefined && listed[1].links === undefined,
    "on a terminal, under the comment": typed.out.includes('        "Home" → Library/Home\n') && typed.out.includes('        "the old one" → can\'t be opened'),
    "…and after a reply, as sentences": typedReply.out.includes('"Home" links to Library/Home.') && typedReply.out.includes('"gone" is a link that opens nothing: no document you can open is at its path, which starts from this document\'s folder.'),
  };
});

await check("comment: words that occur more than once, or only inside another comment, are a conflict (exit 5) that says where; words that are not there are exit 3; --dry-run starts nothing", async () => {
  const twice = await doklin(editorBox, ["comment", "Library/Drive/alpha", "--on", "The boat", "-m", "Which boat?"]);
  const absent = await doklin(editorBox, ["comment", "Library/Drive/alpha", "--on", "no such words", "-m", "?"]);
  const inside = await doklin(editorBox, ["comment", "Library/Drive/alpha", "--on", "ships in June", "-m", "Again?"]);
  const dry = await doklin(editorBox, ["comment", "Library/Drive/alpha", "--on", "paint dries", "-m", "Will it?", "--dry-run"]);
  const count = (await doklin(editorBox, ["comments", "Library/Drive/alpha"])).json.threads.length;
  return {
    "twice: every place is listed": refused(twice, 5, /occurs 2 times/) && twice.problem.code === "anchor" && same(twice.problem.occurrences.map((o) => o.line), [3, 5]),
    "not at all is not found": refused(absent, 3, /does not occur/) && absent.problem.code === "anchor",
    "only inside another comment": refused(inside, 5, /only occurs inside/) && inside.problem.code === "anchor",
    "--dry-run says where it would go": dry.code === 0 && dry.json.written === false && dry.json.on === "paint dries" && dry.json.line === 3,
    "…and starts nothing": count === 1 && (await doklin(editorBox, ["read", "Library/Drive/alpha"])).meta.rev === 8,
  };
});

await check("comment --html: a thread on an element of the html version, named by its opening words; the threads of both versions are one list", async () => {
  const started = await doklin(editorBox, ["comment", "Library/Drive/alpha", "--html", "--on", "One item", "-m", "Which one?"]);
  htmlThread = started.json.thread;
  const two = await doklin(editorBox, ["comment", "Library/Drive/alpha", "--html", "--on", "One", "-m", "?"]);
  const none = await doklin(editorBox, ["comment", "Library/Drive/alpha", "--html", "--on", "Nothing begins so", "-m", "?"]);
  const listed = (await doklin(editorBox, ["comments", "Library/Drive/alpha"])).json.threads;
  const poster = await doklin(reviewerBox, ["comment", "Library/Drive/poster", "--on", "Regatta", "-m", "Lovely."]);
  const noHtml = await doklin(editorBox, ["comment", "Library/Drive/beta", "--html", "--on", "Beta", "-m", "?"]);
  const noMd = await doklin(editorBox, ["comment", "Library/Drive/poster", "--md", "--on", "Regatta", "-m", "?"]);
  const h = listed.find((t) => t.id === htmlThread);
  return {
    "the answer names the element": started.code === 0 && same(started.json, { path: "Library/Drive/alpha", thread: htmlThread, version: "html", on: "One item", tag: "li" }),
    "the page itself is untouched": (await doklin(editorBox, ["read", "Library/Drive/alpha", "--html"])).meta.rev === 1,
    "two elements that begin so is a conflict, with the candidates": refused(two, 5, /2 elements/) && two.problem.code === "anchor" && same(two.problem.candidates, [{ tag: "li", text: "One item" }, { tag: "li", text: "One more item" }]),
    "none that begins so is not found": refused(none, 3, /nothing on the html page/),
    "both versions' threads are one list": same(listed.map((t) => t.version).sort(), ["html", "md"]) && h.tag === "li" && h.on === "One item" && h.comments[0].author === "Editor bot" && h.orphaned === undefined,
    "an html-only document takes a comment on its html with no flag": poster.code === 0 && poster.json.version === "html" && poster.json.tag === "h1" && poster.json.on === "Regatta poster",
    "--html where there is no html is exit 3": refused(noHtml, 3, /no html version/),
    "--md where there is no markdown is exit 3": refused(noMd, 3, /no markdown version/),
  };
});

await check("a write keeps every comment where it was: keeping a marker keeps its thread in place; dropping one or changing its words is refused, --force or not; comment rm removes a thread and unwraps its words", async () => {
  const kept = await doklin(editorBox, ["edit", "Library/Drive/alpha", "--find", "green", "--replace", "teal"]);
  const inPlace = (await doklin(editorBox, ["comments", "Library/Drive/alpha"])).json.threads.find((t) => t.id === thread);
  const MARKED = `# Alpha\n\nThe boat {==ships in June==}{>>#${thread}<<} if the paint dries.\n\nThe boat was teal.\n`;
  const dropped = await doklin(editorBox, ["edit", "Library/Drive/alpha", "--find", `{==ships in June==}{>>#${thread}<<}`, "--replace", "leaves in July"]);
  const reworded = await doklin(editorBox, ["edit", "Library/Drive/alpha", "--find", "ships in June", "--replace", "leaves in July"]);
  const forced = await doklin(editorBox, ["write", "Library/Drive/alpha", "--force"], { input: MARKED.replace(`{==ships in June==}{>>#${thread}<<}`, "leaves in July") });
  const untouched = await doklin(editorBox, ["read", "Library/Drive/alpha"]);
  const stillThere = (await doklin(editorBox, ["comments", "Library/Drive/alpha"])).json.threads.find((t) => t.id === thread);
  const removedFirst = await doklin(editorBox, ["comment", "rm", "Library/Drive/alpha", thread]);
  const rewritten = await doklin(editorBox, ["edit", "Library/Drive/alpha", "--find", "ships in June", "--replace", "leaves in July"]);

  const second = await doklin(editorBox, ["comment", "Library/Drive/alpha", "--on", "paint dries", "-m", "Will it?"]);
  const marked = await doklin(editorBox, ["read", "Library/Drive/alpha"]);
  const dry = await doklin(editorBox, ["comment", "rm", "Library/Drive/alpha", second.json.thread, "--dry-run"]);
  const removed = await doklin(editorBox, ["comment", "rm", "Library/Drive/alpha", second.json.thread, "--json"]);
  const plain = await doklin(editorBox, ["read", "Library/Drive/alpha"]);
  const left = (await doklin(editorBox, ["comments", "Library/Drive/alpha"])).json.threads;
  return {
    "a write that keeps the marker keeps the thread in place": kept.code === 0 && inPlace.on === "ships in June" && inPlace.orphaned === undefined,
    "a write that drops it is refused, and says how to remove the thread": refused(dropped, 2, new RegExp(`remove the marker of comment #${thread} \\(on "ships in June"\\).*\`doklin comment rm Library/Drive/alpha ${thread}\``)) && dropped.problem.code === "comments" && same(dropped.problem.threads, [thread]),
    "so is one that changes its words": refused(reworded, 2, new RegExp(`change the words of comment #${thread}`)) && same(reworded.problem.threads, [thread]),
    "--force does not get past it": refused(forced, 2, /remove the marker of comment/),
    "the text and the thread are as they were": untouched.out === MARKED && stillThere.orphaned === undefined && stillThere.comments.length === 2,
    "comment rm first, and then the words are the agent's to change": removedFirst.code === 0 && same(removedFirst.json, { path: "Library/Drive/alpha", thread, version: "md", removed: true }) && rewritten.code === 0,
    "a second thread marks its words": marked.out.includes(`the {==paint dries==}{>>#${second.json.thread}<<}.`),
    "comment rm --dry-run removes nothing": dry.code === 0 && dry.json.removed === false,
    "comment rm unwraps the words": removed.code === 0 && removed.json.removed === true && plain.out === "# Alpha\n\nThe boat leaves in July if the paint dries.\n\nThe boat was teal.\n",
    "only the html thread is left": same(left.map((t) => t.id), [htmlThread]),
  };
});

await check("comments: a thread or a document that is not there is exit 3; a plain file is no document to comment on", async () => ({
  "reply to no thread": refused(await doklin(editorBox, ["reply", "Library/Drive/alpha", "nosuch", "-m", "x"]), 3, /no thread #nosuch/),
  "comment rm of no thread": refused(await doklin(editorBox, ["comment", "rm", "Library/Drive/alpha", "nosuch"]), 3, /no thread #nosuch/),
  "comments on no document": refused(await doklin(editorBox, ["comments", "Library/Nope"]), 3, /no document at "Library\/Nope"/),
  "comment on no document": refused(await doklin(editorBox, ["comment", "Library/Nope", "--on", "a", "-m", "b"]), 3, /no document at "Library\/Nope"/),
  "a plain file": refused(await doklin(editorBox, ["comments", "Library/Drive/data.csv"]), 2, /Doklin syncs markdown and html documents only — "data\.csv" is neither/),
  "nor is one to start a thread on": refused(await doklin(editorBox, ["comment", "Library/Drive/data.csv", "--on", "Ada", "-m", "Who?"]), 2, /Doklin syncs markdown and html documents only/),
}));

/* ====================================================================== */
/* 6 — publishing                                                         */
/* ====================================================================== */

/** Library/Drive/alpha's page: {slug, url}. */
let alphaPage;
const published = async (box = editorBox) => (await doklin(box, ["published"])).json.pages;

await check("publish: a document gets an address that answers at once; publishing again changes nothing; --slug, --title and --desc; published lists it with who published it", async () => {
  const from = calls.length;
  const first = await doklin(editorBox, ["publish", "Library/Drive/alpha"]);
  alphaPage = { slug: first.json.slug, url: first.json.url };
  const page = await fetch(alphaPage.url);
  const again = await doklin(editorBox, ["publish", "Library/Drive/alpha.md", "--json"]);
  const named = await doklin(editorBox, ["publish", "Library/Drive/beta", "--slug", "beta-page", "--title", "Beta, in public", "--desc", "What beta is about"]);
  const betaPage = await fetch(`${WORKER}/beta-page`);
  const pages = await published();
  const bySlug = (slug) => pages.find((p) => p.slug === slug) ?? {};
  const mine = bySlug(alphaPage.slug);
  const addresses = (await doklin(editorBox, ["info", "Library/Drive/alpha"])).json.public;
  return {
    "the answer": first.code === 0 && /^[a-z2-9]{8}$/.test(alphaPage.slug) && same(first.json, { slug: alphaPage.slug, url: `${WORKER}/${alphaPage.slug}`, path: "Library/Drive/alpha", created: true }),
    "publishing answered 201": asked(from)[0] === "PUT pages → 201",
    "the address answers": page.status === 200,
    "again is the same page, and nothing is written": again.code === 0 && again.json.slug === alphaPage.slug && again.json.created === false && again.json.written === false,
    "--slug chooses the address": named.code === 0 && named.json.slug === "beta-page" && named.json.url === `${WORKER}/beta-page` && betaPage.status === 200,
    "--title is the page's title": (await betaPage.text()).includes("Beta, in public"),
    "published lists it, with who and when": mine.path === "Library/Drive/alpha" && mine.url === alphaPage.url && mine.by === editor.id && mine.byName === "Editor bot" && Math.abs(Date.now() - mine.at) < 60_000,
    "…and its title and description": bySlug("beta-page").title === "Beta, in public" && bySlug("beta-page").desc === "What beta is about",
    "the pages that were there, each a document's": bySlug("home").home === true && bySlug("plan").path === "Library/Projects/plan" && bySlug("status").title === "Status" && pages.every((p) => typeof p.path === "string" && p.kind === undefined),
    "info shows the address": same(addresses, [alphaPage.url]),
  };
});

await check("publish: an address already taken is a conflict (exit 5); one that is no address is bad usage; nothing to publish is exit 3; a folder has no page, and is told so", async () => {
  const taken = await doklin(editorBox, ["publish", "Library/Drive/page", "--slug", "plan"]);
  const bad = await doklin(editorBox, ["publish", "Library/Drive/page", "--slug", "No Such Address!"]);
  const missing = await doklin(editorBox, ["publish", "Library/Nope"]);
  const before = (await published()).map((p) => p.slug);
  const folder = await doklin(editorBox, ["publish", "Library/Drive/", "--slug", "drive"]);
  const bare = await doklin(editorBox, ["publish", "Library/Drive"]);
  const section = await doklin(editorBox, ["publish", "Library/", "--dry-run"]);
  const after = (await published()).map((p) => p.slug);
  const words = (await doklin(editorBox, ["publish", "Library/Drive/alpha"], { tty: true })).out;
  return {
    "an address that is taken": refused(taken, 5, /"plan" is already the address of/) && taken.problem.code === "slug_taken",
    "something that is no address": refused(bad, 2, /an address is 3 to 64 characters/),
    "nothing there to publish": refused(missing, 3, /there is no document at "Library\/Nope" to publish/),
    "a folder is no page": refused(folder, 2, /^"Library\/Drive" is a folder, and only a document has a page — publish or stop the documents in it one at a time$/),
    "…named without its slash too": refused(bare, 2, /^"Library\/Drive" is a folder/),
    "…nor is a section": refused(section, 2, /^"Library" is a folder/),
    "nothing was published": same(after, before),
    "a person reads where it is": words === `Library/Drive/alpha is published at ${alphaPage.url}\n`,
  };
});

/* ====================================================================== */
/* 7 — moving and removing                                                */
/* ====================================================================== */

await check("mv: a document moves whole — both versions and its comments — whatever extension is typed, and its page follows; into a folder; a rename; a folder; --dry-run only says", async () => {
  const dry = await doklin(editorBox, ["mv", "Library/Drive/alpha", "Library/Drive/Archive/alpha2", "--dry-run"]);
  const stillThere = (await doklin(editorBox, ["info", "Library/Drive/alpha"])).code === 0;
  const moved = await doklin(editorBox, ["mv", "Library/Drive/alpha.md", "Library/Drive/Archive/alpha2"]);
  const info = (await doklin(editorBox, ["info", "Library/Drive/Archive/alpha2"])).json;
  const threads = (await doklin(editorBox, ["comments", "Library/Drive/Archive/alpha2"])).json.threads;
  const gone = await doklin(editorBox, ["read", "Library/Drive/alpha"]);
  const page = await fetch(alphaPage.url);
  const listed = (await published()).find((p) => p.slug === alphaPage.slug) ?? {};
  const into = await doklin(editorBox, ["mv", "Library/Drive/beta", "Library/Drive/Archive/"]);
  const renamed = await doklin(editorBox, ["mv", "Library/Drive/Archive/beta", "Library/Drive/Archive/gamma", "--json"]);
  const folder = await doklin(editorBox, ["mv", "Library/Drive/Archive", "Library/Drive/Old"]);
  const old = (await doklin(editorBox, ["ls", "Library/Drive/Old"])).json;
  const text = await doklin(editorBox, ["read", "Library/Drive/Old/alpha2"]);
  return {
    "--dry-run says what would move": dry.code === 0 && same(dry.json, { kind: "document", from: "Library/Drive/alpha", to: "Library/Drive/Archive/alpha2", files: 3, links: { rewritten: 0, left: 0 }, moved: false }) && stillThere,
    "the document moved: markdown, html and comments": moved.code === 0 && same(moved.json, { kind: "document", from: "Library/Drive/alpha", to: "Library/Drive/Archive/alpha2", files: 3, links: { rewritten: 0, left: 0 } }),
    "both versions are there": info.md.file === "alpha2.md" && info.html.file === "alpha2.html" && info.comments === 1,
    "so are its comments": same(threads.map((t) => t.id), [htmlThread]),
    "nothing is left where it was": refused(gone, 3),
    "its page follows it": page.status === 200 && listed.path === "Library/Drive/Archive/alpha2",
    "a destination ending in / means into it": into.code === 0 && same(into.json, { kind: "document", from: "Library/Drive/beta", to: "Library/Drive/Archive/beta", files: 1, links: { rewritten: 0, left: 0 } }),
    "a rename": renamed.code === 0 && same(renamed.json, { kind: "document", from: "Library/Drive/Archive/beta", to: "Library/Drive/Archive/gamma", files: 1, links: { rewritten: 0, left: 0 } }),
    "a folder, with everything in it": folder.code === 0 && same(folder.json, { kind: "folder", from: "Library/Drive/Archive", to: "Library/Drive/Old", files: 4, links: { rewritten: 0, left: 0 } }),
    "what the folder holds now": same(old.documents.map((d) => d.path), ["Library/Drive/Old/alpha2", "Library/Drive/Old/gamma"]) && same(old.folders, []),
    "a move is not an edit: the text is the same": text.out === "# Alpha\n\nThe boat leaves in July if the paint dries.\n\nThe boat was teal.\n",
    "a renamed document's page follows it too": (await published()).find((p) => p.slug === "beta-page")?.path === "Library/Drive/Old/gamma" && (await fetch(`${WORKER}/beta-page`)).status === 200,
  };
});

await check("mv: into another section, a document keeps its link — a link from before still opens it, and info names its section now; inside a section its link stays; a section as the destination means into it", async () => {
  const fileOf = (link) => new URLSearchParams(new URL(link).hash.slice(1)).get("f");
  const made = await doklin(editorBox, ["write", "Library/Drive/linked"], { input: "# Linked\n" });
  const before = (await doklin(editorBox, ["info", "Library/Drive/linked"])).json.link;
  const dry = await doklin(editorBox, ["mv", "Library/Drive/linked", "My files/", "--dry-run"]);
  const words = (await doklin(editorBox, ["mv", "Library/Drive/linked", "My files/"], { tty: true })).out;
  const stale = await doklin(editorBox, ["read", before]);
  const after = (await doklin(editorBox, ["info", "My files/linked"])).json.link;
  const opened = await doklin(editorBox, ["read", after]);
  const renamed = await doklin(editorBox, ["mv", "My files/linked", "My files/kept"]);
  const kept = (await doklin(editorBox, ["info", "My files/kept"])).json.link;
  const back = await doklin(editorBox, ["mv", "My files/kept", "Library/"]);
  const home = (await doklin(editorBox, ["info", "Library/kept"])).json.link;
  return {
    "written, with a link": made.code === 0 && typeof before === "string",
    "a dry run says nothing of links": dry.code === 0 && dry.json.newLinks === undefined && dry.json.moved === false,
    "nor does the move": !/\blinks?\b/i.test(words),
    "a link from before still opens it": stale.code === 0 && stale.out === "# Linked\n" && stale.meta.path === "My files/linked",
    "info names its section now, under the same file": after !== before && /&s=p-[0-9a-f]+&/.test(after) && fileOf(after) === fileOf(before) && opened.code === 0 && opened.out === "# Linked\n",
    "a move inside the section keeps it": renamed.code === 0 && kept === after,
    "back in Library, it is the link it had": back.code === 0 && back.json.to === "Library/kept" && home === before,
  };
});

await check("mv: onto something that is there is a conflict (exit 5); nothing to move is exit 3; a folder into itself, a plain file, or anything to a hidden place, is bad usage", async () => ({
  "onto a document": refused(await doklin(editorBox, ["mv", "Library/Drive/Old/gamma", "Library/Drive/Old/alpha2"]), 5, /already/),
  "a plain file is no document to move": refused(await doklin(editorBox, ["mv", "Library/Drive/data.csv", "Library/Drive/Old"]), 2, /Doklin syncs markdown and html documents only — "data\.csv" is neither/),
  "nothing there": refused(await doklin(editorBox, ["mv", "Library/Nope", "Library/Somewhere"]), 3, /nothing at "Library\/Nope"/),
  "a section itself": refused(await doklin(editorBox, ["mv", "Library", "My files/Library"]), 2, /^Library is a section of this workspace, not a folder to move/),
  "a folder into itself": refused(await doklin(editorBox, ["mv", "Library/Drive/Old", "Library/Drive/Old/Inner"]), 2, /inside itself/),
  "to a hidden place": refused(await doklin(editorBox, ["mv", "Library/Drive/Old/gamma", "Library/.hidden/gamma"]), 2, /hidden/),
  "nothing moved": same((await doklin(editorBox, ["ls", "Library/Drive/Old"])).json.documents.map((d) => d.path), ["Library/Drive/Old/alpha2", "Library/Drive/Old/gamma"]),
}));

await check("a dot in a document's own name is no extension: every command takes the name as it is", async () => {
  const name = "Library/Drive/Push test 17.06";
  const made = await doklin(editorBox, ["write", name], { input: "# Push test\n" });
  const info = await doklin(editorBox, ["info", name]);
  const edited = await doklin(editorBox, ["edit", name, "--find", "Push", "--replace", "Pushed"]);
  const read = await doklin(editorBox, ["read", name]);
  const moved = await doklin(editorBox, ["mv", name, "Library/Drive/Push test 17.07"]);
  const gone = await doklin(editorBox, ["rm", "Library/Drive/Push test 17.07"]);
  return {
    "write makes it, as markdown": made.code === 0 && made.json.path === name && made.json.file === "Push test 17.06.md",
    "info finds it": info.code === 0 && info.json.path === name,
    "edit changes it": edited.code === 0,
    "read prints it": read.code === 0 && /Pushed test/.test(String(read.out)),
    "mv renames it to another": moved.code === 0,
    "rm removes it": gone.code === 0 && gone.json.path === "Library/Drive/Push test 17.07",
    "a file of another kind is still refused, and told how to be a document": refused(await doklin(editorBox, ["write", "Library/Drive/node.js"], { input: "x" }), 2, /"node\.js" is neither.*For a document really called "node\.js", say --md\./),
  };
});

await check("rm: one version with --html or --md, never the last; the whole document with its comments and its page; --dry-run only says; a plain file is refused", async () => {
  const RESTORE = "doklin cannot bring it back. A person can, in the Doklin app: Recently deleted lists it for 30 days when the app had saved a version of it, and a Mac that had synced it keeps a copy in its Trash.";
  const rmHelp = await doklin(editorBox, ["help", "rm"]);
  const dry = await doklin(editorBox, ["rm", "Library/Drive/Old/alpha2", "--html", "--dry-run"]);
  const html = await doklin(editorBox, ["rm", "Library/Drive/Old/alpha2", "--html"]);
  const info = (await doklin(editorBox, ["info", "Library/Drive/Old/alpha2"])).json;
  const last = await doklin(editorBox, ["rm", "Library/Drive/Old/alpha2", "--md"]);
  const noHtml = await doklin(editorBox, ["rm", "Library/Drive/Old/alpha2", "--html"]);
  const dryWhole = await doklin(editorBox, ["rm", "Library/Drive/Old/alpha2", "--dry-run"]);
  const dryWords = (await doklin(editorBox, ["rm", "Library/Drive/Old/alpha2", "--dry-run"], { tty: true })).out;
  const stillThere = (await doklin(editorBox, ["info", "Library/Drive/Old/alpha2"])).code === 0;
  const stillUp = (await fetch(alphaPage.url)).status;
  const whole = await doklin(editorBox, ["rm", "Library/Drive/Old/alpha2.md"]);
  const gone = await doklin(editorBox, ["read", "Library/Drive/Old/alpha2"]);
  const page = await fetch(alphaPage.url);
  const listed = (await published()).find((p) => p.slug === alphaPage.slug);
  return {
    "--dry-run says what would go": dry.code === 0 && same(dry.json, { kind: "document", path: "Library/Drive/Old/alpha2", versions: ["html"], threadsRemoved: 1, removed: false }),
    "--html removes the html, and the threads that were on it": html.code === 0 && same(html.json, { kind: "document", path: "Library/Drive/Old/alpha2", versions: ["html"], threadsRemoved: 1, restore: RESTORE }),
    "the document keeps its markdown": info.md.file === "alpha2.md" && info.html === undefined && info.comments === 0,
    "the last version cannot go that way": refused(last, 5, /only version/) && last.problem.code === "last_version",
    "a version that is not there is exit 3": refused(noHtml, 3, /no html version/),
    "rm --dry-run of the document says its page would stop, and stops nothing": dryWhole.code === 0 && dryWhole.json.removed === false && same(dryWhole.json.unpublished, [alphaPage.url]) && stillThere && stillUp === 200,
    "the whole document, by either name, and the page that stopped with it": whole.code === 0 && same(whole.json, { kind: "document", path: "Library/Drive/Old/alpha2", versions: ["md"], unpublished: [alphaPage.url], restore: RESTORE }),
    "and says who can bring it back, as rm's help does": /only a person can restore it, in the Doklin app/.test(String(rmHelp.out).replace(/\s+/g, " ")),
    "it is gone": refused(gone, 3),
    "its page went with it: the address answers 404 and is listed no more": page.status === 404 && listed === undefined,
    "a plain file is bad usage": refused(await doklin(editorBox, ["rm", "Library/Drive/Old/data.csv", "--json"]), 2, /Doklin syncs markdown and html documents only — "data\.csv" is neither/),
    "what is not there is exit 3": refused(await doklin(editorBox, ["rm", "Library/Nope"]), 3, /there is no document at "Library\/Nope"/),
    "a person reads which page would stop, and that a restore does not bring it back": dryWords.includes(`\nIts public page at ${alphaPage.url} would stop with it; restoring the document does not bring it back.\n`),
  };
});

await check("unpublish: by the document, by the address; a folder has no page to stop; what is not published is exit 3; --dry-run only says", async () => {
  const dry = await doklin(editorBox, ["unpublish", "Library/Drive/Old/gamma", "--dry-run"]);
  const stillUp = (await fetch(`${WORKER}/beta-page`)).status;
  const byDocument = await doklin(editorBox, ["unpublish", "Library/Drive/Old/gamma.md"]);
  const down = (await fetch(`${WORKER}/beta-page`)).status;
  const byFolder = await doklin(editorBox, ["unpublish", "Library/Drive/", "--json"]);
  await doklin(editorBox, ["publish", "Library/Drive/page", "--slug", "page-two"]);
  const byAddress = await doklin(editorBox, ["unpublish", "page-two", "--slug"]);
  await doklin(editorBox, ["publish", "Library/Drive/page", "--slug", "page-three"]);
  const byWord = await doklin(editorBox, ["unpublish", "page-three"]);
  const slugs = (await published()).map((p) => p.slug);
  return {
    "--dry-run says what would stop": dry.code === 0 && same(dry.json, { stopped: [{ slug: "beta-page", url: `${WORKER}/beta-page` }], written: false }) && stillUp === 200,
    "by the document": byDocument.code === 0 && same(byDocument.json, { stopped: [{ slug: "beta-page", url: `${WORKER}/beta-page` }] }) && down === 404,
    "a folder has no page to stop": refused(byFolder, 2, /^"Library\/Drive" is a folder, and only a document has a page/),
    "by the address, with --slug": byAddress.code === 0 && byAddress.json.stopped[0].slug === "page-two",
    "by the address alone": byWord.code === 0 && byWord.json.stopped[0].slug === "page-three",
    "none of them is listed any more": !slugs.some((s) => ["beta-page", "page-two", "page-three", alphaPage.slug].includes(s)),
    "the pages that were there still are": ["home", "plan", "status"].every((s) => slugs.includes(s)),
    "a document that is not published is exit 3": refused(await doklin(editorBox, ["unpublish", "Library/Scratch"]), 3, /"Library\/Scratch" is not published/),
    "an address nothing is published at is exit 3": refused(await doklin(editorBox, ["unpublish", "nothing-here", "--slug"]), 3, /nothing is published at "nothing-here"/),
  };
});

/* ====================================================================== */
/* 8 — search                                                             */
/* ====================================================================== */

await check("search: the first search waits while the domain reads the workspace into its index — a 202, asked again — and then answers: documents, their lines, a total", async () => {
  // Sixty documents a Mac synced: more than one request may read into the index.
  const herd = {};
  for (let i = 1; i <= 60; i += 1) herd[`Herd/doc-${String(i).padStart(2, "0")}.md`] = `# Doc ${i}\n\nA zebrafish swims here.\n`;
  await macWrites(herd);
  const from = calls.length;
  const first = await doklin(editorBox, ["search", "zebrafish"]);
  const wire = asked(from);
  const j = first.json;
  return {
    "it asked again while the index was being read": wire.filter((w) => w === "GET search → 202").length >= 1 && wire.at(-1) === "GET search → 200",
    "…and asked nothing else": wire.every((w) => w.startsWith("GET search")),
    "the whole answer, once": first.code === 0 && first.out.trim().split("\n").length === 1 && first.err === "",
    "documents, a total, and that there are more": j.query === "zebrafish" && j.total === 60 && j.results.length === 20 && j.truncated === true,
    "each with its lines": same(unfacted(j.results[0]), { path: "Library/Herd/doc-01", version: "md", matches: [{ line: 3, text: "A zebrafish swims here." }] }),
    "…and when it was made and changed, and by whom": hasFacts(j.results[0]) && typeof j.results[0].editedByName === "string",
  };
});

await check("search: whatever its case; a phrase, quoted or not; --in a folder; --limit; what was said in a comment; an html-only document; what a Mac just changed; nothing found is still exit 0; a name", async () => {
  await doklin(editorBox, ["write", "Library/Drive/zebra-note"], { input: `${Array.from({ length: 7 }, (_, i) => `Line ${i + 1}: the Zebrafish again.`).join("\n")}\n` });
  const inDrive = (await doklin(editorBox, ["search", "ZEBRAFISH", "--in", "Library/Drive"])).json;
  const inNowhere = await doklin(editorBox, ["search", "zebrafish", "--in", "Library/Hred"]);
  const inHerd = (await doklin(readerBox, ["search", "zebrafish", "--in", "Library/Herd", "--limit", "30"])).json;
  const capped = (await doklin(editorBox, ["search", "zebrafish", "--limit=100"])).json;
  const phrase = (await doklin(editorBox, ["search", "or", "a", "jetpack"])).json;
  const quoted = (await doklin(editorBox, ["search", "Or a jetpack", "--json"])).json;
  const comment = (await doklin(editorBox, ["search", "two inches"])).json;
  const htmlOnly = (await doklin(editorBox, ["search", "regatta"])).json;
  await macWrites({ "Scratch.md": "# Scratch\n\nThe halyard needs splicing.\n" });
  const fromMac = (await doklin(editorBox, ["search", "halyard"])).json;
  const nothing = await doklin(editorBox, ["search", "qqzzxxqq"]);
  const byName = (await doklin(editorBox, ["search", "Zebra-Note"])).json;
  await doklin(editorBox, ["rm", "Library/Drive/zebra-note"]);
  const afterRm = (await doklin(editorBox, ["search", "zebrafish", "--in", "Library/Drive"])).json;
  const poster = htmlOnly.results.find((r) => r.path === "Library/Drive/poster") ?? { matches: [{}] };
  return {
    "--in a folder that is not there is exit 3, not nothing found": refused(inNowhere, 3, /^there is no folder "Library\/Hred"$/),
    "case does not matter; --in keeps to a folder": inDrive.total === 1 && inDrive.dir === "Library/Drive" && inDrive.results[0].path === "Library/Drive/zebra-note",
    "five lines are shown and the rest counted": inDrive.results[0].matches.length === 5 && inDrive.results[0].moreLines === 2 && same(inDrive.results[0].matches[0], { line: 1, text: "Line 1: the Zebrafish again." }),
    "--limit shows that many": inHerd.total === 60 && inHerd.results.length === 30 && inHerd.truncated === true,
    "--limit is capped at 30": capped.total === 61 && capped.results.length === 30,
    "words not in quotes are a phrase": same(phrase.results.map(unfacted), [{ path: "Library/Ideas", version: "md", matches: [{ line: 3, text: "A teleporter, or a jetpack." }] }]) && same(quoted.results, phrase.results),
    "what was said in a comment": comment.total === 1 && comment.results[0].path === "Library/Review" && comment.results[0].inComments === true && same(comment.results[0].matches, []),
    "an html-only document, by the text of its page": poster.version === "html" && poster.matches[0].text === "Regatta poster" && poster.matches[0].line === undefined,
    "what a Mac just changed": fromMac.total === 1 && same(unfacted(fromMac.results[0]), { path: "Library/Scratch", version: "md", matches: [{ line: 3, text: "The halyard needs splicing." }] }),
    "…edited after it was made": hasFacts(fromMac.results[0]) && fromMac.results[0].edited > fromMac.results[0].created,
    "nothing found is an answer, not a refusal": nothing.code === 0 && nothing.json.total === 0 && same(nothing.json.results, []),
    "a document by its name": same(byName.results.map(unfacted), [{ path: "Library/Drive/zebra-note", version: "md", matches: [], inName: true }]),
    "a removed document is not found": afterRm.total === 0,
  };
});

await check("links: a link written through the CLI keeps its document when that is renamed — the rename writes it in the notes that link there, and says so; links says what a document links to and what links to it, to a program and to a person", async () => {
  await doklin(editorBox, ["write", "Library/Links/b"], { input: "# B\n" });
  await doklin(editorBox, ["write", "Library/Links/a"], { input: "# A\n\nSee [b](b.md) and [nowhere](gone.md).\n" });
  for (let i = 1; i <= 9; i += 1) await doklin(editorBox, ["write", `Library/Links/Many/n${i}`], { input: `# n${i}\n\nUp to [the b](../b.md).\n` });
  const wouldMove = await doklin(editorBox, ["mv", "Library/Links/b", "Library/Links/c", "--dry-run"]);
  const wouldSay = (await doklin(editorBox, ["mv", "Library/Links/b", "Library/Links/c", "--dry-run"], { tty: true })).out;
  const untouched = (await doklin(editorBox, ["read", "Library/Links/Many/n9"])).out;
  const sent = calls.length;
  const renamedB = await doklin(editorBox, ["mv", "Library/Links/b", "Library/Links/c"]);
  const rounds = asked(sent);
  // What the workspace stores, read as a Mac would: not what a read shows.
  const stored = await listOf(owner);
  const storedText = async (path) => {
    const [fid, f] = Object.entries(stored.files).find(([, x]) => x.path === path) ?? [];
    return fid ? (await owner(`/api/blobs/${fid}/${f.hash}`)).text() : null;
  };
  const said = (await doklin(editorBox, ["mv", "Library/Links/c", "Library/Links/c2"], { tty: true })).out;
  await doklin(editorBox, ["mv", "Library/Links/c2", "Library/Links/c"]);
  const read = await doklin(editorBox, ["read", "Library/Links/a"]);
  const from = calls.length;
  const both = await doklin(editorBox, ["links", "Library/Links/a"]);
  const wire = asked(from);
  const to = (await doklin(editorBox, ["links", "Library/Links/c", "--to"])).json;
  const onlyFrom = (await doklin(editorBox, ["links", "Library/Links/a", "--from"])).json;
  const words = (await doklin(editorBox, ["links", "Library/Links/a"], { tty: true })).out;
  const none = await doklin(editorBox, ["links", "Library/Links/nothing"]);
  return {
    "--dry-run counts the notes whose links would be rewritten, and writes none": wouldMove.code === 0 && same(wouldMove.json.links, { rewritten: 0, left: 10 }) && wouldMove.json.moved === false && untouched === "# n9\n\nUp to [the b](../b.md).\n",
    "and says so to a person": /Would move the document Library\/Links\/b to Library\/Links\/c \(1 file\)\. The links around it would be rewritten in 10 notes\./.test(wouldSay),
    "the rename answers what every round came to": renamedB.code === 0 && same(renamedB.json, { kind: "document", from: "Library/Links/b", to: "Library/Links/c", files: 1, links: { rewritten: 10, left: 0 } }),
    "asked of move, then of links from where each answer stopped": rounds[0].startsWith("POST move") && rounds.length > 1 && rounds.slice(1).every((w) => w.startsWith("POST links")) && rounds.at(-1) === "POST links → 200",
    "the notes are written where they are stored: a named link by its name now, the author's own words kept": (await storedText("Links/a.md")) === "# A\n\nSee [c](c.md) and [nowhere](gone.md).\n" && (await storedText("Links/Many/n9.md")) === "# n9\n\nUp to [the b](../c.md).\n",
    "a person is told how many notes were rewritten": /Moved the document Library\/Links\/c to Library\/Links\/c2 \(1 file\)\. The links around it were rewritten in 10 notes\./.test(said),
    "a read shows the link where its document is now, by its name now": read.out === "# A\n\nSee [c](c.md) and [nowhere](gone.md).\n",
    "with neither flag, both": both.code === 0 && same(both.json, { path: "Library/Links/a", to: [], from: [{ words: "c", path: "Library/Links/c" }, { words: "nowhere", closed: true }] }),
    "asked of links, and asked again while the index was read": wire.length >= 1 && wire.every((w) => w.startsWith("GET links")) && wire.at(-1) === "GET links → 200",
    "--to": same(to, { path: "Library/Links/c", to: [{ path: "Library/Links/a" }, ...Array.from({ length: 9 }, (_, i) => ({ path: `Library/Links/Many/n${i + 1}` }))] }),
    "--from": same(onlyFrom, { path: "Library/Links/a", from: [{ words: "c", path: "Library/Links/c" }, { words: "nowhere", closed: true }] }),
    "a person reads it as sentences": /Library\/Links\/a links to:\r?\n  "c" → Library\/Links\/c\r?\n  "nowhere" → can't be opened/.test(words) && /No document links to Library\/Links\/a\./.test(words),
    "a document that isn't there is exit 3": refused(none, 3),
  };
});

await check("mentions: an @ and a person's name written through the CLI mentions them, in the text or in a comment — the answer says who is newly mentioned and which @names are no mention, to a program and to a person; they are told once, and help says how", async () => {
  const maya = await joins("maya@example.com", "Maya Chen", "d-maya");
  const told = async () => (await (await maya.mac("/api/notifications")).json()).notifications;
  const wrote = await doklin(editorBox, ["write", "Library/Mentions/plan"], { input: "# Plan\n\nAsk @maya chen, not @Editor bot.\n\nWe sail from the harbour.\n" });
  const first = await told();
  const around = await doklin(editorBox, ["edit", "Library/Mentions/plan", "--find", "Ask @maya chen", "--replace", "Do tell @Maya Chen"]);
  const dry = await doklin(editorBox, ["write", "Library/Mentions/other", "--dry-run"], { input: "@Maya Chen\n" });
  const second = await told();
  const said = await doklin(editorBox, ["comment", "Library/Mentions/plan", "--on", "the harbour", "-m", "@Maya Chen which one?"]);
  const reply = (await doklin(editorBox, ["reply", "Library/Mentions/plan", said.json.thread, "-m", "@Maya Chen, or ask @Editor bot"], { tty: true })).out;
  const edited = (await doklin(editorBox, ["edit", "Library/Mentions/plan", "--find", "We sail", "--replace", "@Maya Chen, we sail"], { tty: true })).out;
  const after = await told();
  const help = (await doklin(editorBox, ["help", "documents"])).out;
  return {
    "the write answers who it mentions, who newly, and what is no mention": wrote.code === 0 && same(wrote.json.mentions, ["Maya Chen"]) && same(wrote.json.newMentions, ["Maya Chen"]) && same(wrote.json.notMentions, [{ name: "Editor bot", why: "Editor bot is an agent, and only a person is mentioned." }]),
    "she is told, by the agent, of a document in Library": first.length === 1 && first[0].kind === "mention" && first[0].actor === editor.id && first[0].space === "" && first[0].read === false,
    "typing around a mention tells nobody again": around.code === 0 && around.json.newMentions === undefined && same(around.json.mentions, ["Maya Chen"]),
    "a dry run says who would be told, and tells nobody": dry.code === 0 && dry.json.written === false && same(dry.json.newMentions, ["Maya Chen"]) && second.length === 1 && second[0].at === first[0].at,
    "a comment mentions as the text does": said.code === 0 && same(said.json.newMentions, ["Maya Chen"]),
    "a person reads who is told, and what is no mention, as sentences":
      /Answered thread #\S+ in Library\/Mentions\/plan — it has 2 comments now\.\nMentions Maya Chen, who is told if they can open it\.\n@Editor bot is not a mention: Editor bot is an agent, and only a person is mentioned\./.test(reply) &&
      /Changed 1 place in .*\nMentions Maya Chen, who is told if they can open it\./.test(edited),
    "told again of one document while it is unread, it is one row, newer": after.length === 1 && after[0].id === first[0].id && after[0].at > first[0].at,
    "help documents says how": /To mention somebody, write @ and their name as people here see it: @Maya Chen/.test(help),
  };
});

/* ====================================================================== */
/* 9 — tags                                                               */
/* ====================================================================== */

await check("tags: a person's list, and tags add adds a tag or a value to it; tag sets values from it and removes one, and a value it lacks is refused with the ones it has; ls and info show a document's tags; --where narrows ls and search, waiting for the index", async () => {
  await macTags([{ name: "status", values: ["Todo", "Doing", "Done"], desc: "Where a card stands.\nDone is shipped." }]);
  const made = [
    await doklin(editorBox, ["tags", "add", "priority", "p1", "P1"]),
    await doklin(editorBox, ["write", "Library/Board/one"], { input: "# One\n\nThe first card.\n" }),
    await doklin(editorBox, ["write", "Library/Board/two"], { input: "---\nstatus: Doing\n---\n# Two\n" }),
  ];
  const added = await doklin(editorBox, ["tags", "add", "Priority", "p2"]);
  const addedWords = (await doklin(editorBox, ["tags", "add", "priority", "P2"], { tty: true })).out;
  const readerAdds = await doklin(readerBox, ["tags", "add", "priority", "p3"]);
  const list = await doklin(readerBox, ["tags"]);
  const set = await doklin(editorBox, ["tag", "Library/Board/one", "status=doing", "priority=P1"]);
  const text = await doklin(editorBox, ["read", "Library/Board/one"]);
  const wrong = await doklin(editorBox, ["tag", "Library/Board/one", "status=Shipped"]);
  const noTag = await doklin(editorBox, ["tag", "Library/Board/one", "stage=Done"]);
  const byWrite = await doklin(editorBox, ["write", "Library/Board/three"], { input: "---\nstatus: Later\n---\n" });
  const readOnly = await doklin(readerBox, ["tag", "Library/Board/one", "status=Done"]);
  await macWrites({ "Board/four.md": "---\nstatus: Doing\n---\n# Four\n" });
  const from = calls.length;
  const doing = await doklin(editorBox, ["ls", "Library/Board", "--where", "status=Doing"]);
  const wire = asked(from);
  const ls = (await doklin(editorBox, ["ls", "Library/Board"])).json;
  const info = (await doklin(editorBox, ["info", "Library/Board/one"])).json;
  const search = (await doklin(editorBox, ["search", "first card", "--where", "status=Doing"])).json;
  const anyPriority = (await doklin(editorBox, ["search", "--where", "priority"])).json;
  const removed = (await doklin(editorBox, ["tag", "Library/Board/one", "priority="])).json;
  const lsWords = (await doklin(editorBox, ["ls", "Library/Board"], { tty: true })).out;
  const tagsWords = (await doklin(editorBox, ["tags"], { tty: true })).out;
  const setWords = (await doklin(editorBox, ["tag", "Library/Board/two", "status=Done"], { tty: true })).out;
  const noneWords = (await doklin(editorBox, ["ls", "Library/Board", "--where", "status=Todo"], { tty: true })).out;
  const gone = await Promise.all(["Library/Board/one", "Library/Board/two", "Library/Board/four"].map((d) => doklin(editorBox, ["rm", d])));
  await macTags([]);
  const doingTag = { name: "status", value: "Doing", known: true };
  return {
    "a tag is added, and two notes are written": made.every((r) => r.code === 0) && same(made[0].json, { tag: { name: "priority", values: ["p1"] }, added: ["p1"], created: true }),
    "a value is added to a tag, as the list spells it": same(added.json, { tag: { name: "priority", values: ["p1", "p2"] }, added: ["p2"] }),
    "…and one it has already is said so": addedWords.includes("priority has those already — p1 · p2. Nothing was written."),
    "adding needs edit": refused(readerAdds, 4),
    "tags: the list, with what its values mean": same(list.json, { tags: [{ name: "status", values: ["Todo", "Doing", "Done"], desc: "Where a card stands.\nDone is shipped." }, { name: "priority", values: ["p1", "p2"] }] }),
    "tag: the values as the list spells them": set.code === 0 && same(set.json, { path: "Library/Board/one", version: "md", rev: 2, tags: [doingTag, { name: "priority", value: "p1", known: true }] }),
    "…written at the top of the note": text.out === "---\nstatus: Doing\npriority: p1\n---\n# One\n\nThe first card.\n",
    "a value the list lacks is refused, saying the ones it has": refused(wrong, 2, /status takes Todo, Doing or Done, not "Shipped"/),
    "a tag the list lacks": refused(noTag, 2, /there is no tag called "stage"/),
    "a write that gives one a value the list lacks": refused(byWrite, 2, /status takes Todo, Doing or Done, not "Later"/),
    "tag needs edit": refused(readOnly, 4),
    "--where: the notes that have it, a Mac's among them": doing.code === 0 && same(doing.json.documents.map((d) => d.path), ["Library/Board/four", "Library/Board/one", "Library/Board/two"]),
    "…after the index caught up": wire.length >= 1 && wire.every((w) => w.startsWith("GET tree")) && wire.at(-1) === "GET tree → 200",
    "ls shows each note's tags": same(ls.documents.find((d) => d.path === "Library/Board/one")?.tags, [doingTag, { name: "priority", value: "p1", known: true }]) && ls.tagsBehind === undefined,
    "info too": same(info.tags, [doingTag, { name: "priority", value: "p1", known: true }]),
    "search with text and a tag": same(search.results.map((r) => r.path), ["Library/Board/one"]) && same(search.where, [{ name: "status", value: "Doing" }]),
    "search with a tag alone, any value": same(anyPriority.results.map(unfacted), [{ path: "Library/Board/one", version: "md", matches: [] }]),
    "tag priority= removes it": same(removed.tags, [doingTag]),
    "a person reads ls with the tags, and when it changed and by whom": /^Library\/Board\/one  \[md\]  status: Doing  · edited .+ by .+\r?$/m.test(lsWords),
    "…and the list": /The tags:\r?\n  status    Todo · Doing · Done\r?\n            Where a card stands\.\r?\n            Done is shipped\.\r?\n  priority  p1 · p2/.test(tagsWords),
    "…and what tag did": setWords.includes("Library/Board/two now has status: Done — revision 2."),
    "…and that nothing has it": noneWords.includes("No document here has status: Todo."),
    "and it is all removed again": gone.every((r) => r.code === 0),
  };
});

/* ====================================================================== */
/* 10 — what an agent may do                                              */
/* ====================================================================== */

await check("permissions: an agent that may only read reads everything and changes nothing — each refusal is exit 4 and names the permission it lacks", async () => {
  const facts = {};
  for (const args of [["whoami"], ["ls"], ["info", "Library/Home"], ["read", "Library/Home"], ["versions", "Library/Home"], ["read", "Library/Home", "--version", "1"], ["links", "Library/Home"], ["comments", "Library/Review"], ["published"], ["search", "halyard"]]) {
    facts[`may ${args.join(" ")}`] = (await doklin(readerBox, args)).code === 0;
  }
  const denied = {
    edit: [
      ["write", "Library/Drive/denied"], ["write", "Library/Home", "--force"], ["write", "Library/Drive/denied", "--dry-run"],
      ["edit", "Library/Home", "--find", "Welcome", "--replace", "Hello"], ["mv", "Library/Home", "Library/Away"], ["rm", "Library/Home"], ["rm", "Library/Home", "--dry-run"],
      ["revert", "Library/Home", "--to", "1", "--if-rev", "1"],
    ],
    comment: [["comment", "Library/Home", "--on", "Welcome", "-m", "hi"], ["reply", "Library/Review", "k3m9x2", "-m", "hi"], ["comment", "rm", "Library/Review", "k3m9x2"]],
    publish: [["publish", "Library/Scratch"], ["publish", "Library/Scratch", "--dry-run"], ["unpublish", "Library/Home"]],
  };
  for (const [need, list] of Object.entries(denied)) {
    for (const args of list) {
      const r = await doklin(readerBox, args, { input: "x\n" });
      facts[`may not ${args.join(" ")}`] = refused(r, 4, /this agent may not/) && r.problem.need === need && same(r.problem.scopes, ["read"]);
    }
  }
  facts["nothing changed"] = (await doklin(readerBox, ["read", "Library/Home"])).out === SEED_FILES["Home.md"] && (await doklin(readerBox, ["info", "Library/Drive/denied"])).code === 3;
  return facts;
});

await check("permissions: comment without edit is a reviewer; edit without publish cannot make anything public", async () => {
  const said = await doklin(reviewerBox, ["comment", "Library/Scratch", "--on", "halyard", "-m", "Which one?"]);
  const reviewerMay = (need, r) => refused(r, 4, /this agent may not/) && r.problem.need === need;
  const wrote = await doklin(writerBox, ["write", "Library/Drive/by-writer"], { input: "# Mine\n" });
  return {
    "a reviewer may comment": said.code === 0 && said.json.version === "md",
    "…and may not write": reviewerMay("edit", await doklin(reviewerBox, ["write", "Library/Scratch", "--force"], { input: "x" })),
    "…or move": reviewerMay("edit", await doklin(reviewerBox, ["mv", "Library/Scratch", "Library/Scratched"])),
    "…or remove": reviewerMay("edit", await doklin(reviewerBox, ["rm", "Library/Scratch"])),
    "…or publish": reviewerMay("publish", await doklin(reviewerBox, ["publish", "Library/Scratch"])),
    "a writer may write": wrote.code === 0 && wrote.json.created === true,
    "…and may not comment": reviewerMay("comment", await doklin(writerBox, ["comment", "Library/Drive/by-writer", "--on", "Mine", "-m", "hm"])),
    "…or publish": reviewerMay("publish", await doklin(writerBox, ["publish", "Library/Drive/by-writer"])),
    "…or stop publishing": reviewerMay("publish", await doklin(writerBox, ["unpublish", "Library/Home"])),
    "…but sees what is public": (await doklin(writerBox, ["published"])).code === 0,
  };
});

/* ====================================================================== */
/* 11 — what the owner takes away                                         */
/* ====================================================================== */

await check("what the owner takes away is gone on the next request: a permission (exit 4), one machine's login (exit 6), the agent itself (exit 6)", async () => {
  const narrow = await owner(`/api/auth/agents/${writer.id}`, { method: "POST", json: { scopes: ["read"] } });
  const narrowed = await doklin(writerBox, ["write", "Library/Drive/by-writer", "--force"], { input: "again\n" });
  const me = (await doklin(writerBox, ["whoami"])).json;

  const reviewerMachine = (await listed(reviewer)).machines[0];
  const revoke = await owner(`/api/auth/agents/${reviewer.id}/tokens/${reviewerMachine.id}`, { method: "DELETE" });
  const loggedOut = await doklin(reviewerBox, ["whoami"]);
  const loggedOutRead = await doklin(reviewerBox, ["read", "Library/Home"]);
  const loggedOutWrite = await doklin(reviewerBox, ["comment", "Library/Scratch", "--on", "splicing", "-m", "?"]);

  const remove = await owner(`/api/auth/agents/${writer.id}`, { method: "DELETE" });
  const removed = await doklin(writerBox, ["ls"]);
  return {
    "a permission": narrow.status === 200 && refused(narrowed, 4, /this agent may not change documents/) && same(me.scopes, ["read"]),
    "one machine's login": revoke.status === 204 && [loggedOut, loggedOutRead, loggedOutWrite].every((r) => refused(r, 6, /login to localhost:\d+ no longer works/)),
    "the agent itself": remove.status === 204 && refused(removed, 6, /no longer works/),
    "the refusal is the gate's own 401": loggedOut.problem.exit === 6 && calls.at(-1).status === 401,
  };
});

await check("a machine that was logged out by the owner logs in again with a new code", async () => {
  const r = await doklin(reviewerBox, ["login", BASE, await newCode(reviewer)]);
  const said = await doklin(reviewerBox, ["comment", "Library/Scratch", "--on", "splicing", "-m", "With what?"]);
  return {
    "login": r.code === 0 && credsOf(reviewerBox).workspaces.length === 1,
    "and works": said.code === 0,
    "the owner sees the one machine": (await listed(reviewer)).machines.length === 1,
  };
});

/* ====================================================================== */
/* 12 — more than one workspace on a machine                              */
/* ====================================================================== */

// The same worker under two addresses — through the relay, and straight to
// its own port — which the CLI knows as two domains, each with an agent of
// its own. (A second workspace would be a second worker; what -w picks is
// the entry in the credentials file, and that is what differs here.)
const DIRECT = `http://127.0.0.1:${WORKER_PORT}`;
const DIRECT_DOMAIN = `127.0.0.1:${WORKER_PORT}`;
const second = await addAgent("Second bot", ["read"]);
const third = await addAgent("Third bot", ["read", "edit"]);
const multi = machine("multi");

await check("-w: a machine logged in to two domains must say which; -w picks one, however the domain is spelt; logout takes one and leaves the other", async () => {
  const one = await doklin(multi, ["login", BASE, second.code]);
  const two = await doklin(multi, ["login", DIRECT, third.code]);
  const entries = credsOf(multi).workspaces.map((w) => [w.endpoint, w.agent]);
  const neither = await doklin(multi, ["whoami"]);
  const a = await doklin(multi, ["whoami", "-w", DOMAIN]);
  const b = await doklin(multi, ["whoami", "--workspace", `${DIRECT}/`]);
  const c = await doklin(multi, ["whoami", `--workspace=${DOMAIN.toUpperCase()}`]);
  const wrote = await doklin(multi, ["write", "Library/Drive/by-third", "-w", DIRECT_DOMAIN], { input: "# Third\n" });
  const denied = await doklin(multi, ["write", "Library/Drive/by-second", "-w", DOMAIN], { input: "# Second\n" });
  const elsewhere = await doklin(multi, ["whoami", "-w", "elsewhere.example.com"]);
  const which = await doklin(multi, ["logout"]);
  const out = await doklin(multi, ["logout", "-w", DOMAIN]);
  const left = credsOf(multi).workspaces.map((w) => w.endpoint);
  const alone = await doklin(multi, ["whoami"]);
  return {
    "both logins are kept": one.code === 0 && two.code === 0 && same(entries, [[BASE, "Second bot"], [DIRECT, "Third bot"]]),
    "with two, a command must be told which": refused(neither, 2, new RegExp(`logged in to ${DOMAIN}, ${DIRECT_DOMAIN} — say which with -w`)),
    "-w picks": a.json.agent.name === "Second bot" && b.json.agent.name === "Third bot" && c.json.agent.name === "Second bot",
    "each acts with its own permissions": wrote.code === 0 && refused(denied, 4),
    "-w for a domain not logged in to is exit 6": refused(elsewhere, 6, /not logged in to elsewhere\.example\.com/),
    "logout must be told which, too": refused(which, 2, /say which with -w/),
    "logout -w takes that one": out.code === 0 && same(out.json, { endpoint: BASE, loggedOut: true }) && same(left, [DIRECT]),
    "…revokes it on the domain, and leaves the other": (await listed(second)).machines.length === 0 && (await listed(third)).machines.length === 1,
    "with one left, no -w is needed": alone.code === 0 && alone.json.agent.name === "Third bot",
  };
});

/* ====================================================================== */
/* 13 — on a terminal                                                     */
/* ====================================================================== */

const canTty =
  process.platform in SCRIPT_ARGS &&
  (await new Promise((resolve) => {
    const probe = spawn("script", SCRIPT_ARGS[process.platform](["true"]), { stdio: "ignore" });
    probe.on("error", () => resolve(false));
    probe.on("close", (code) => resolve(code === 0));
  }));

if (!canTty) {
  console.log("SKIP  on a terminal: there is no script(1) here to give the CLI a terminal, so the sentences a person reads were not driven");
} else {
  const terminal = await addAgent("Terminal bot", ALL_SCOPES);
  const ttyBox = machine("terminal");
  const t = (args) => doklin(ttyBox, args, { tty: true });

  await check("on a terminal: sentences — login, whoami, ls, info, read, each change and its dry run, comments, published, search; --json is still JSON", async () => {
    const login = await t(["login", BASE, terminal.code]);
    const whoami = await t(["whoami"]);
    const ls = await t(["ls", "Library/Projects"]);
    const info = await t(["info", "Library/Projects/plan"]);
    const read = await t(["read", "Library/Scratch", "--clean"]);
    const write = await t(["write", "Library/Drive/typed", "--from", scratchFile("typed.md", "# Typed\n\nBy hand.\n")]);
    const dryWrite = await t(["write", "Library/Drive/typed", "--force", "--dry-run", "--from", scratchFile("typed-again.md", "# Typed\n\nAgain.\n")]);
    const edit = await t(["edit", "Library/Drive/typed", "--find", "By hand", "--replace", "By machine"]);
    const comment = await t(["comment", "Library/Drive/typed", "--on", "By machine", "-m", "Really?"]);
    const comments = await t(["comments", "Library/Drive/typed"]);
    const mv = await t(["mv", "Library/Drive/typed", "Library/Drive/typed-2", "--dry-run"]);
    const publish = await t(["publish", "Library/Drive/typed", "--dry-run"]);
    const pages = await t(["published"]);
    const search = await t(["search", "by machine"]);
    const rmDry = await t(["rm", "Library/Drive/typed", "--dry-run"]);
    const rm = await t(["rm", "Library/Drive/typed"]);
    const json = await t(["whoami", "--json"]);
    return {
      login: login.code === 0 && login.out.includes(`Logged in to Notes (${DOMAIN}) as Terminal bot. It may read, comment, edit and publish.`) && login.out.includes("doklin help agent") && !login.out.includes("dka_") &&
        login.out.includes("Every path starts with its section: Library/, My files/, Shared with me/, or the name of a private library your person is in. `doklin ls` lists the ones you have.\nPut new work under My files/ unless you are told where it goes, and put a path with a space in quotes."),
      whoami:
        whoami.out.includes(`Terminal bot, Sherin's agent on Notes (${DOMAIN})`) &&
        whoami.out.includes("It may read, comment, edit and publish.") &&
        whoami.out.includes("It sees Library/ and My files/.") &&
        /Worker version \d+\./.test(whoami.out),
      ls: ls.out.includes("Library/Projects/Roadmap/\n") && /Library\/Projects\/plan  \[md · html, html is behind\]  · edited [^\n]+ by [^\n]+\n/.test(ls.out) && ls.out.includes("Library/Projects/status  [md]  · edited ") && !ls.out.includes("http"),
      info: info.out.includes("Library/Projects/plan — a document") && /markdown\s+plan\.md  revision 2 · \d+ B · changed .* by Editor bot/.test(info.out) && /comments\s+none/.test(info.out) && /link\s+https:\/\/doklin\.cc\/open#/.test(info.out) && /public\s+http/.test(info.out),
      read: read.out.includes("The halyard needs splicing.") && /Library\/Scratch · markdown · revision \d+/.test(read.out),
      write: write.code === 0 && write.out.includes("Created the markdown version of Library/Drive/typed — revision 1."),
      "write --dry-run": dryWrite.out.includes("Would replace the markdown version of Library/Drive/typed, making it revision 2."),
      edit: edit.out.includes("Changed 1 place in the markdown version of Library/Drive/typed — revision 2."),
      comment: /Started thread #\S+ on "By machine", line 3 in Library\/Drive\/typed\./.test(comment.out),
      comments: /#\S+  markdown, line 3 — on "By machine"/.test(comments.out) && /Terminal bot · today \d\d:\d\d: Really\?/.test(comments.out),
      "mv --dry-run": mv.out.includes("Would move the document Library/Drive/typed to Library/Drive/typed-2 (2 files)."),
      "publish --dry-run": /^Would publish Library\/Drive\/typed at http:\S+\n$/.test(publish.out),
      published: /\/home  Library\/Home  \(the home page; published by /.test(pages.out) && /\/status  Library\/Projects\/status  \(published by /.test(pages.out),
      search: /Library\/Drive\/typed  · edited [^\n]+ by [^\n]+\n  3: By machine\./.test(search.out) && search.out.includes("1 document."),
      "rm --dry-run": rmDry.out.includes("Would remove the document Library/Drive/typed (markdown), and its comments.\nRemoving it cannot be undone from here: only a person can restore it, in the Doklin app (doklin help rm).") && !rmDry.out.includes("Trash"),
      rm: rm.out.includes("Removed the document Library/Drive/typed (markdown), and its comments.") && rm.out.includes("keeps a copy in its Trash"),
      "--json on a terminal is JSON": json.code === 0 && JSON.parse(json.out.slice(json.out.indexOf("{"))).agent.name === "Terminal bot",
    };
  });

  await check("on a terminal: the other sentences — a reply, a thread on html, html no longer written, a write that would drop a comment, html left behind, a thread a Mac's edit left without its words, publishing and stopping, a move, one version removed, a search that waits", async () => {
    // A document as a Mac synced it a minute ago: both versions, and a thread.
    const PAIR_HTML = "<h1>Pair</h1><p>The mast is too tall.</p>";
    await macWrites(
      {
        "Pair.md": "# Pair\n\nThe mast is {==too tall==}{>>#m4st01<<}.\n",
        "Pair.html": PAIR_HTML,
        "Pair.meta.jsonl": '{"doklin":"meta","v":1}\n{"t":"mthread","id":"m4st01","comments":[{"author":"Ada","at":1757000000000,"body":"How tall?"}]}\n',
      },
      { mtime: Date.now() - 60_000 },
    );
    const inStep = await t(["ls", "Library"]);
    const reply = await t(["reply", "Library/Pair", "m4st01", "-m", "Forty feet."]);
    const onHtml = await t(["comment", "Library/Pair", "--html", "--on", "The mast", "-m", "Shorter?"]);
    const closed = await t(["write", "Library/Pair", "--html", "--force", "--from", scratchFile("pair.html", PAIR_HTML)]);
    const dropping = await t(["edit", "Library/Pair", "--find", "{==too tall==}{>>#m4st01<<}", "--replace", "just right"]);
    const edit = await t(["edit", "Library/Pair", "--find", "The mast is", "--replace", "The mast was"]);
    // A person rewrites the sentence on their Mac: the thread loses its words, which is theirs to do.
    await macWrites({ "Pair.md": "# Pair\n\nThe mast is just right.\n" });
    const behind = await t(["ls", "Library"]);
    const info = await t(["info", "Library/Pair"]);
    const read = await t(["read", "Library/Pair"]);
    const comments = await t(["comments", "Library/Pair"]);
    const rmThread = await t(["comment", "rm", "Library/Pair", "m4st01"]);
    const publish = await t(["publish", "Library/Pair", "--slug", "pair-page"]);
    const again = await t(["publish", "Library/Pair"]);
    const mv = await t(["mv", "Library/Pair", "Library/Drive/Pair"]);
    const rmHtml = await t(["rm", "Library/Drive/Pair", "--html"]);
    const unpublish = await t(["unpublish", "pair-page", "--slug"]);
    await t(["publish", "Library/Drive/Pair", "--slug", "pair-page"]);
    const rm = await t(["rm", "Library/Drive/Pair"]);
    const file = await t(["info", "Library/Projects/assets/pic.png"]);
    const nothing = await t(["search", "qqzzxxqq"]);
    // Forty-five more documents from a Mac: the next search has reading to do first.
    const flock = {};
    for (let i = 1; i <= 45; i += 1) flock[`Flock/bird-${String(i).padStart(2, "0")}.md`] = `# Bird ${i}\n\nA heron wades here.\n`;
    await macWrites(flock);
    const waited = await t(["search", "zebrafish"]);
    const byName = await t(["search", "bird-07"]);
    return {
      "ls, in step": /^Library\/Pair  \[md · html\]  · edited [^\n]+ by [^\n]+$/m.test(inStep.out),
      reply: reply.out.includes("Answered thread #m4st01 in Library/Pair — it has 2 comments now."),
      "a thread on html": /Started thread #\S+ on the <p> that begins "The mast is too tall\." in Library\/Pair\./.test(onHtml.out),
      "html, no longer written": closed.code === 2 && closed.out.includes("doklin: Doklin no longer writes html versions — a designed page is now a custom view of its note (doklin help views), and doklin help html says what to do with the html that is here"),
      "a write that would drop a comment": dropping.code === 2 && dropping.out.includes('doklin: this write would remove the marker of comment #m4st01 (on "too tall")') && dropping.out.includes("`doklin comment rm Library/Pair m4st01`"),
      "an edit that leaves the html behind": edit.out.includes("Changed 1 place in the markdown version of Library/Pair — revision 2.") && edit.out.includes("\nIt still has an html version, from before custom views, which goes on saying what an older text said. Doklin no longer writes html: tell the person you work for, and move the page to a custom view when they say so (doklin help html).\n"),
      "ls, behind": /^Library\/Pair  \[md · html, html is behind\]  · edited [^\n]+$/m.test(behind.out),
      "info, behind": info.out.includes("(made from an older text than the markdown, and from before custom views: doklin help html)") && /comments\s+2 threads/.test(info.out) && /public\s+no/.test(info.out),
      "read, behind": read.out.includes("The mast is just right.") && read.out.includes("Library/Pair · markdown · revision 3 · its html version is behind this text"),
      "comments, with an orphan": comments.out.includes("#m4st01  markdown   (orphaned: the text it was on is gone)") && /#\S+  html, <p> — on "The mast is too tall\."/.test(comments.out) && /Ada · 2025-09-0\d \d\d:\d\d: How tall\?/.test(comments.out),
      "a thread removed": rmThread.out.includes("Removed thread #m4st01 from Library/Pair."),
      publish: publish.out.includes(`Published Library/Pair at ${WORKER}/pair-page`),
      "publish again": again.out.includes(`Library/Pair is published at ${WORKER}/pair-page`),
      mv: mv.out.includes("Moved the document Library/Pair to Library/Drive/Pair (3 files)."),
      "rm --html": rmHtml.out.includes("Removed the html version of Library/Drive/Pair.") && rmHtml.out.includes("1 comment thread on that version went with it."),
      "rm, of something published": rm.out.includes(`\nIts public page at ${WORKER}/pair-page stopped with it; restoring the document does not bring it back.\n`),
      unpublish: unpublish.out.includes(`Stopped publishing ${WORKER}/pair-page.`),
      "a plain file, refused in a sentence": file.code === 2 && file.out.includes('doklin: Doklin syncs markdown and html documents only — "pic.png" is neither. Name a document: plan or plan.md. For a document really called "pic.png", say --md.'),
      "nothing found": nothing.code === 0 && nothing.out.includes('Nothing has "qqzzxxqq" in its name or its text.'),
      "a search that waits says why, then answers": waited.out.includes("Reading the workspace into its search index") && waited.out.includes("60 documents match; 20 of them are shown — narrow it with --in <folder>, or raise --limit."),
      "found by its name": /Library\/Flock\/bird-07 — in its name  · edited [^\n]+\n1 document\./.test(byName.out),
    };
  });

  await check("on a terminal: a refusal is `doklin: ` and a sentence, with the same exit code — and the places a comment's words occur are listed under it; write waits for nothing", async () => {
    await doklin(ttyBox, ["write", "Library/Drive/echo"], { input: "An echo here.\n\nAn echo there.\n" });
    const missing = await t(["read", "Library/Nope"]);
    const noSection = await t(["read", "Projects/plan"]);
    const usage = await t(["read"]);
    const noPipe = await t(["write", "Library/Drive/typed"]);
    const conflict = await t(["write", "Library/Drive/echo", "--from", scratchFile("echo.md", "x\n")]);
    const ambiguous = await t(["comment", "Library/Drive/echo", "--on", "An echo", "-m", "Which?"]);
    const logout = await t(["logout"]);
    const after = await t(["whoami"]);
    return {
      "not found": missing.code === 3 && missing.out.includes('doklin: there is no document at "Library/Nope"') && !missing.out.includes('{"'),
      "a path with no section, refused in a sentence that says which to use":
        noSection.code === 2 && noSection.out.includes('doklin: Projects/plan is in no section. Say which: Library/Projects/plan (everyone), "My files/Projects/plan" (only your person) or "Shared with me/<name>/…" (something shared with them).'),
      "bad usage": usage.code === 2 && usage.out.includes("doklin: say which document — doklin read <doc>"),
      "write with nothing piped in is refused, not waited for": noPipe.code === 2 && noPipe.out.includes("doklin: pipe the new content in, or name a file with --from <file>"),
      "a conflict says how to go on": conflict.code === 5 && conflict.out.includes("--if-rev 1"),
      "an ambiguous comment lists each place": ambiguous.code === 5 && ambiguous.out.includes("  line 1: An echo here.") && ambiguous.out.includes("  line 3: An echo there."),
      logout: logout.code === 0 && logout.out.includes(`Logged out of ${DOMAIN}. This machine's token no longer works anywhere.`),
      "then not logged in": after.code === 6 && after.out.includes("doklin: this machine is not logged in"),
    };
  });
}

/* ====================================================================== */
/* 14 — sharing: what is shared stays where it is                         */
/* ====================================================================== */

// An agent shares nothing: Sherin's Mac and Dave's do (`macShares`, the sync
// API). What is driven is what their sharing looks like from a terminal — to
// the agent of the person who shared, and to the agent of the person it was
// shared with.
const sherin = { id: OWNER_ID, mac: owner };
const dave = await joins("dave@example.com", "Dave", "d-dave");
const daveBot = await addAgent("Dave's bot", ALL_SCOPES, { as: dave.mac });
const daveBox = machine("dave");

await check("sharing: a shared document stays where it is — its owner's agent finds it in My files, marked shared, and the person it is shared with under Shared with me; an agent renames it, and its owner's moves it within My files; deleting it or moving it elsewhere is refused (exit 5) in the worker's sentence", async () => {
  const FORECAST = "# Forecast\n\nRain on the regatta.\n";
  const wrote = [
    await doklin(editorBox, ["write", "My files/Work/Forecast"], { input: FORECAST }),
    await doklin(editorBox, ["write", "My files/Work/budget"], { input: "# Budget\n" }),
  ];
  const login = await doklin(daveBox, ["login", BASE, daveBot.code]);
  const before = (await doklin(daveBox, ["whoami"])).json.sections;
  await macShares(sherin, "Work/Forecast", { kind: "document", members: [dave.id] });

  const mine = (await doklin(editorBox, ["ls", "My files/Work"])).json;
  const deep = (await doklin(editorBox, ["ls", "My files/Work", "--deep"])).json;
  const read = await doklin(editorBox, ["read", "My files/Work/Forecast"]);
  const his = (await doklin(daveBox, ["whoami"])).json.sections;
  const top = (await doklin(daveBox, ["ls"])).json;
  const shared = (await doklin(daveBox, ["ls", "Shared with me"])).json;
  const hisRead = await doklin(daveBox, ["read", "shared with me/forecast.md"]);
  const notHis = await doklin(daveBox, ["read", "My files/Work/Forecast"]);

  const dry = await doklin(daveBox, ["mv", "Shared with me/Forecast", "Shared with me/Outlook", "--dry-run"]);
  const renamed = await doklin(daveBox, ["mv", "Shared with me/Forecast", "Shared with me/Outlook"]);
  const forSherin = await doklin(editorBox, ["read", "My files/Work/Outlook"]);
  const rm = await doklin(editorBox, ["rm", "My files/Work/Outlook"]);
  const hisRm = await doklin(daveBox, ["rm", "Shared with me/Outlook"]);
  const out = await doklin(editorBox, ["mv", "My files/Work/Outlook", "Library/"]);
  const hisOut = await doklin(daveBox, ["mv", "Shared with me/Outlook", "My files/Outlook"]);
  const within = await doklin(editorBox, ["mv", "My files/Work/Outlook", "My files/Archive/"]);
  const still = await doklin(daveBox, ["read", "Shared with me/Outlook"]);
  const facts = {
    "two documents are written, and Dave's agent logs in": wrote.every((r) => r.code === 0) && login.code === 0,
    "before anything is shared with him, Dave's agent sees two sections": same(before, ["Library", "My files"]),
    "its owner's agent lists it where it is: shared, and not opened": same(mine.documents.map((d) => [d.path, d.shared === true, d.md !== undefined]), [["My files/Work/budget", false, true], ["My files/Work/Forecast", true, false]]),
    "--deep opens it": same(deep.documents.map((d) => [d.path, d.md?.file, d.shared]), [["My files/Work/budget", "budget.md", undefined], ["My files/Work/Forecast", "Forecast.md", undefined]]),
    "…and reads it there": read.out === FORECAST && read.meta.path === "My files/Work/Forecast",
    "the person it is shared with gains a section": same(his, ["Library", "My files", "Shared with me"]) &&
      same(top, {
        dir: "",
        folders: ["Library", "My files", "Shared with me"],
        documents: [],
        sections: [{ path: "Library", kind: "library" }, { path: "My files", kind: "private" }, { path: "Shared with me", kind: "shared" }],
      }),
    "…and finds it there, under its own name": same(shared, { dir: "Shared with me", folders: [], documents: [{ path: "Shared with me/Forecast", shared: true }] }),
    "…and reads it, the section's name in any case": hisRead.out === FORECAST && hisRead.meta.path === "Shared with me/Forecast",
    "where its owner keeps it is nowhere to him": refused(notHis, 3, /there is no document at "My files\/Work\/Forecast"/),
    "a rename's dry run": dry.code === 0 && same(dry.json, { kind: "document", from: "Shared with me/Forecast", to: "Shared with me/Outlook", shared: true, moved: false }),
    "renamed by somebody it is shared with": renamed.code === 0 && same(renamed.json, { kind: "document", from: "Shared with me/Forecast", to: "Shared with me/Outlook", shared: true }),
    "…for its owner too, where it sits": forSherin.out === FORECAST && forSherin.meta.path === "My files/Work/Outlook",
    "an agent does not delete something shared": refused(rm, 5, /^"My files\/Work\/Outlook" is shared with people — an agent does not delete something shared\./) && rm.problem.code === "shared",
    "…whoever's agent it is": refused(hisRm, 5, /Its person deletes it, or leaves it, in Doklin\.$/) && hisRm.problem.code === "shared",
    "or move it to where other people open it": refused(out, 5, /changes who can open it: its person does that in Doklin\.$/) && refused(hisOut, 5, /changes who can open it/),
    "its owner's agent moves it within My files": within.code === 0 && same(within.json, { kind: "document", from: "My files/Work/Outlook", to: "My files/Archive/Outlook", shared: true }),
    "…and the person it is shared with sees no move": still.out === FORECAST,
  };
  if (canTty) {
    const row = (await doklin(editorBox, ["ls", "My files/Archive"], { tty: true })).out;
    const back = (await doklin(daveBox, ["mv", "Shared with me/Outlook", "Shared with me/Forecast"], { tty: true })).out;
    const nowhere = await doklin(daveBox, ["mv", "Shared with me/Forecast", "Shared with me/Forecast"], { tty: true });
    const no = await doklin(daveBox, ["rm", "Shared with me/Forecast"], { tty: true });
    const sees = (await doklin(daveBox, ["whoami"], { tty: true })).out;
    facts["a person reads that it is shared, in place of its versions"] = row.includes("My files/Archive/Outlook  (shared)\n");
    facts["…and what a rename did"] = back.includes("Moved the shared document Shared with me/Outlook to Shared with me/Forecast.");
    facts["…and that a move to where it is moved nothing"] = nowhere.code === 0 && nowhere.out.includes("The document Shared with me/Forecast is already there — nothing was moved.");
    facts["…and the refusal, as the worker says it"] = no.code === 5 && no.out.includes('doklin: "Shared with me/Forecast" is shared with people — an agent does not delete something shared. Its person deletes it, or leaves it, in Doklin.');
    facts["…and the sections, a name with spaces among them"] = sees.includes("It sees Library/, My files/ and Shared with me/.");
  }
  return facts;
});

await check("a path under a section's old name is refused (exit 2) with the worker's sentence, which names the one to use — and nothing is written", async () => {
  const from = calls.length;
  const read = await doklin(editorBox, ["read", "Private/notes"]);
  const write = await doklin(editorBox, ["write", "private/notes"], { input: "# Lost\n" });
  const ls = await doklin(editorBox, ["ls", "Restricted/Finance"]);
  const search = await doklin(editorBox, ["search", "boat", "--in", "Restricted"]);
  const wire = asked(from);
  return {
    "what was Private": refused(read, 2, /^Private is called "My files" now — use "My files\/…"\.$/) && refused(write, 2, /^Private is called "My files" now/),
    "what was Restricted": refused(ls, 2, /^There is no Restricted any more: what is shared stays where it was shared from — under "My files\/…" for its owner, and under "Shared with me\/…" for the people it is shared with\.$/) && refused(search, 2, /^There is no Restricted any more/),
    "each was the domain's to refuse": same(wire, ["GET doc → 400", "PUT doc → 400", "GET tree → 400", "GET search → 400"]),
    "nothing was made": refused(await doklin(editorBox, ["info", "My files/notes"]), 3),
  };
});

await check("many sections: everything shared is a section, and a request opens only so many — a deep listing, a search and what links to a document each ask again from where the answer stopped, and print one answer with no cursor in it; the public pages are one answer", async () => {
  const home = (await doklin(editorBox, ["info", "Library/Home"])).json.link;
  const names = Array.from({ length: 14 }, (_, i) => `n${String(i).padStart(2, "0")}`);
  const paths = names.map((n) => `My files/many/${n}`);
  const wrote = [];
  for (const n of names) wrote.push(await doklin(editorBox, ["write", `My files/many/${n}`], { input: `# ${n}\n\nThe tide table. See [home](${home}).\n` }));
  // Twelve of the fourteen shared, with nobody yet: each is a section of its own from the moment it is shared.
  for (const n of names.slice(0, 12)) await macShares(sherin, `many/${n}`, { kind: "document" });

  const flat = (await doklin(editorBox, ["ls", "My files/many"])).json;
  let from = calls.length;
  const deep = await doklin(editorBox, ["ls", "My files/many", "--deep"]);
  const deepPages = pagesRead(from);
  from = calls.length;
  const top = await doklin(editorBox, ["ls", "--deep"]);
  const topPages = pagesRead(from);
  from = calls.length;
  const found = await doklin(editorBox, ["search", "tide table", "--in", "My files/many"]);
  const foundPages = pagesRead(from);
  from = calls.length;
  const linked = await doklin(editorBox, ["links", "Library/Home", "--to"]);
  const linkedPages = pagesRead(from);
  // Nine of them public: with Library, more sections hold a page than one request opens,
  // and the pages of all of them are still one answer (one question of the database).
  const made = [];
  for (const n of names.slice(0, 9)) made.push(await doklin(editorBox, ["publish", `My files/many/${n}`, "--slug", `tide-${n}`]));
  from = calls.length;
  const pages = await doklin(editorBox, ["published"]);
  const pagesPages = pagesRead(from);

  const inOrder = (list) => list.every((x, i) => i === 0 || list[i - 1].toLowerCase() <= x.toLowerCase());
  const topDocs = top.json.documents.map((d) => d.path);
  const linkers = linked.json.to.map((l) => l.path);
  const slugs = pages.json.pages.map((p) => p.slug);
  const facts = {
    "fourteen notes, twelve of them shared, nine of those public": wrote.every((r) => r.code === 0) && made.every((r) => r.code === 0),
    "not deep, a listing opens none of them": same(flat.documents.map((d) => d.path), paths) && flat.documents.filter((d) => d.shared === true).length === 12 && flat.documents.filter((d) => d.md).length === 2,
    "a deep listing is read in two pages": deepPages === 2,
    "…and is one listing: every note with its version, in order, and no cursor": deep.code === 0 && same(Object.keys(deep.json).sort(), ["dir", "documents", "folders"]) && same(deep.json.documents.map((d) => [d.path, d.md?.rev]), paths.map((p) => [p, 1])),
    "the whole workspace, deep, is two pages too": topPages === 2,
    "…each folder said once, each list in one order": inOrder(top.json.folders) && new Set(top.json.folders.map((f) => f.toLowerCase())).size === top.json.folders.length && ["Library", "My files", "My files/many"].every((f) => top.json.folders.includes(f)) && inOrder(topDocs),
    "…and nothing left out": top.json.next === undefined && topDocs.includes("Library/Home") && topDocs.includes("My files/Archive/Forecast") && paths.every((p) => topDocs.includes(p)),
    "a search is read in two pages": foundPages === 2,
    "…and adds them up": found.code === 0 && found.json.total === 14 && found.json.next === undefined && found.json.truncated === undefined && same(found.json.results.map((r) => r.path), paths),
    "what links to a document is looked for in every section": linkedPages === 2 && linked.json.next === undefined && paths.every((p) => linkers.includes(p)) && inOrder(linkers),
    "the public pages of every section, in one answer": pagesPages === 1 && pages.json.next === undefined && names.slice(0, 9).every((n) => slugs.includes(`tide-${n}`)) && ["home", "plan", "status"].every((s) => slugs.includes(s)) && inOrder(slugs),
  };
  if (canTty) {
    const row = (await doklin(editorBox, ["ls", "My files/many"], { tty: true })).out;
    const words = (await doklin(editorBox, ["search", "tide table", "--in", "My files/many"], { tty: true })).out;
    facts["a person reads which are shared"] = row.includes("My files/many/n00  (shared)\n") && /My files\/many\/n13  \[md\]  · edited [^\n]+\n/.test(row);
    facts["…and one count for the whole search"] = /My files\/many\/n13  · edited [^\n]+\n  3: The tide table\./.test(words) && /\n14 documents\.\s*$/.test(words);
  }
  return facts;
});

/* ====================================================================== */
/* 14b — a private library: a section under its own name                  */
/* ====================================================================== */

// A private library is made by a person, in Doklin (here: Sherin's Mac, on
// the sync API), with Dave in it. What is driven is what it is to an agent:
// of somebody in it, and of somebody who is not.
await check("a private library: a section under its own name for the agents of the people in it — listed with who can open it, written to, read, searched and moved into — and no section at all to anybody else's", async () => {
  const TERMS = "# Terms\n\nFour years, with a one-year cliff.\n";
  const made = await owner("/api/spaces", { method: "POST", json: { id: `s-${randomBytes(4).toString("hex")}`, kind: "team", name: "Founders", members: [dave.id] } });
  const erin = await joins("erin@example.com", "Erin", "d-erin");
  const erinBot = await addAgent("Erin's bot", ALL_SCOPES, { as: erin.mac });
  const erinBox = machine("erin");
  const login = await doklin(erinBox, ["login", BASE, erinBot.code]);

  const top = (await doklin(editorBox, ["ls"])).json;
  const sees = (await doklin(editorBox, ["whoami"])).json.sections;
  const wrote = await doklin(editorBox, ["write", "Founders/Deals/terms"], { input: TERMS });
  const listed = (await doklin(daveBox, ["ls", "founders/Deals"])).json;
  const his = await doklin(daveBox, ["read", "Founders/Deals/terms"]);
  const draft = await doklin(editorBox, ["write", "My files/Work/cap-table"], { input: "# Cap table\n" });
  const dry = await doklin(editorBox, ["mv", "My files/Work/cap-table", "Founders/Deals/", "--dry-run"]);
  const moved = await doklin(editorBox, ["mv", "My files/Work/cap-table", "Founders/Deals/"]);
  const found = (await doklin(daveBox, ["search", "one-year cliff"])).json;
  const hers = (await doklin(erinBox, ["ls"])).json;
  const herSees = (await doklin(erinBox, ["whoami"])).json.sections;
  const notHers = await doklin(erinBox, ["read", "Founders/Deals/terms"]);
  const herSearch = (await doklin(erinBox, ["search", "one-year cliff"])).json;
  const facts = {
    "Sherin's Mac makes it, and Erin's agent logs in": made.status === 201 && login.code === 0,
    "an agent of somebody in it lists it among the sections, with who is in it": same(top.sections, [
      { path: "Library", kind: "library" },
      { path: "Founders", kind: "team", people: ["Dave", "Sherin"] },
      { path: "My files", kind: "private" },
    ]) && top.folders.includes("Founders"),
    "…and whoami names it, after Library": same(sees, ["Library", "Founders", "My files"]),
    "it is written to by its name": wrote.code === 0 && wrote.json.path === "Founders/Deals/terms" && wrote.json.created === true,
    "…and the other person's agent lists it there, the name in any case": same(listed.documents.map((d) => d.path), ["Founders/Deals/terms"]),
    "…and reads it": his.out === TERMS && his.meta.path === "Founders/Deals/terms",
    "a document of the person's own is moved into it": draft.code === 0 && dry.code === 0 && dry.json.moved === false && moved.code === 0 && moved.json.to === "Founders/Deals/cap-table",
    "…and is the library's from then on": (await doklin(daveBox, ["read", "Founders/Deals/cap-table"])).out === "# Cap table\n" && refused(await doklin(editorBox, ["info", "My files/Work/cap-table"]), 3),
    "a search finds what is in it": found.results.some((r) => r.path === "Founders/Deals/terms"),
    "to an agent of somebody who is not in it, it is no section": !hers.folders.includes("Founders") && !hers.sections.some((x) => x.kind === "team") && !herSees.includes("Founders"),
    "…a path into it is in no section, refused in the sentence that names the ones there are": refused(notHers, 2, /^Founders\/Deals\/terms is in no section\. Say which: Library\/Founders\/Deals\/terms \(everyone\), "My files\/Founders\/Deals\/terms" \(only your person\) or "Shared with me\/<name>\/…" \(something shared with them\)\.$/),
    "…and a search finds none of it": herSearch.total === 0,
  };
  if (canTty) {
    const row = (await doklin(editorBox, ["ls"], { tty: true })).out;
    const where = (await doklin(daveBox, ["whoami"], { tty: true })).out;
    facts["a person reads who each section is for, in the order the app lists them"] = row.includes(
      "Library/  (everyone)\nFounders/  (a private library: Dave and Sherin)\nMy files/  (only your person)\n",
    );
    facts["…and the library among what an agent sees"] = where.includes("It sees Library/, Founders/, My files/ and Shared with me/.");
  }
  return facts;
});

/* ====================================================================== */
/* 14c — the Drive: files that are not documents                          */
/* ====================================================================== */

// `doklin drive …` against the worker's Drive (cloud-worker/src/agentDrive.ts):
// files put and got whole, checked by their SHA-256 both ways, versions and
// the replace rules, a put of more than one part that is cut off and goes on,
// folders, moves to another section, Recently deleted, download addresses.
// The part size is the worker's own number (limits.ts), never retyped.
const PART_BYTES = Number(/^export const DRIVE_PART_BYTES = ([\d_]+);$/m.exec(readFileSync(join(ROOT, "cloud-worker/src/limits.ts"), "utf8"))?.[1].replaceAll("_", ""));
if (!(PART_BYTES > 0)) throw new Error("cloud-worker/src/limits.ts does not say DRIVE_PART_BYTES");
/** The help topic, word for word as the contract has it (docs/drive.md, *The CLI*). */
const DRIVE_HELP = (() => {
  const doc = readFileSync(join(ROOT, "docs/drive.md"), "utf8");
  const from = doc.indexOf("`doklin help drive`, word for word:");
  const block = doc.slice(from).split("```\n")[1];
  return block.slice(0, block.lastIndexOf("\n"));
})();
const LOGO_1 = '<svg xmlns="http://www.w3.org/2000/svg"><rect width="4" height="4"/></svg>\n';
const LOGO_2 = '<svg xmlns="http://www.w3.org/2000/svg"><circle r="2"/></svg>\n';
const LOGO_3 = '<svg xmlns="http://www.w3.org/2000/svg"><path d="M0 0h4"/></svg>\n';
/** A local folder of its own for each step, under the scratch one the binary runs in. */
const here = (name) => {
  const dir = join(SCRATCH, "drive", name);
  mkdirSync(dir, { recursive: true });
  return dir;
};
const driveAsked = (from) => asked(from).map((a) => a.replace(/^(\S+) drive\//, "$1 "));

await check("drive help: `doklin help drive` is the contract's page word for word, as is `doklin drive` alone; the overview lists the commands; a verb that is not one names the one that is", async () => {
  const topic = await doklin(nobody, ["help", "drive"]);
  const alone = await doklin(nobody, ["drive"], { words: true });
  const overview = (await doklin(nobody, ["help"])).out;
  const agent = (await doklin(nobody, ["help", "agent"])).out;
  const upload = await doklin(nobody, ["drive", "upload", "x", "Library/"]);
  const nonsense = await doklin(nobody, ["drive", "frobnicate"]);
  const ownHelp = await doklin(nobody, ["drive", "put", "--help"]);
  return {
    "help drive is the page": topic.code === 0 && topic.out === `${DRIVE_HELP}\n`,
    "drive alone is the same page": alone.code === 0 && alone.out === topic.out,
    "the overview lists every drive command": ["ls", "info", "versions", "get", "put", "mkdir", "mv", "rm", "restore", "revert", "link"].every((c) => new RegExp(`^  drive ${c}\\b`, "m").test(overview)),
    "…and the topic": overview.includes("doklin help drive"),
    "the agent's brief says where files go, --if-rev, and a download address only when asked": /doklin drive put/.test(agent) && /--if-rev/.test(agent) && /download address only when asked/.test(agent.replace(/\s+/g, " ")),
    "upload is put, said as bad usage": refused(upload, 2, /^There is no doklin drive upload\. Did you mean doklin drive put\? \(doklin help drive\)$/),
    "a verb that is nothing is bad usage": refused(nonsense, 2, /not a doklin drive command/),
    "a command's own help": ownHelp.code === 0 && ownHelp.out.startsWith("doklin drive put <local>… <to>"),
  };
});

await check("drive put: a new file into folders that are made on the way, hashed here; the same bytes again upload nothing; replacing needs --if-rev or --force, said in the contract's sentences; get brings it back, checked", async () => {
  const dir = here("put");
  const logo = join(dir, "logo.svg");
  writeFileSync(logo, LOGO_1);
  const from = calls.length;
  const first = await doklin(editorBox, ["drive", "put", logo, "Library/Brand/"]);
  const firstAsked = driveAsked(from);
  const started = JSON.parse(calls.slice(from).find((c) => c.method === "POST" && c.url === "/api/agent/drive/uploads" && c.status === 201)?.body ?? "{}");
  const again = await doklin(editorBox, ["drive", "put", logo, "Library/Brand/"]);
  writeFileSync(logo, LOGO_2);
  const noRev = await doklin(editorBox, ["drive", "put", logo, "Library/Brand/"]);
  const both = await doklin(editorBox, ["drive", "put", logo, "Library/Brand/", "--if-rev", "1", "--force"]);
  const dry = await doklin(editorBox, ["drive", "put", logo, "Library/Brand/", "--if-rev", "1", "--dry-run"]);
  const second = await doklin(editorBox, ["drive", "put", logo, "Library/Brand/", "--if-rev", "1"]);
  writeFileSync(logo, LOGO_3);
  const stale = await doklin(editorBox, ["drive", "put", logo, "Library/Brand/logo.svg", "--if-rev", "1"]);
  const forced = await doklin(editorBox, ["drive", "put", logo, "Library/Brand/logo.svg", "--force"]);
  const ls = (await doklin(editorBox, ["drive", "ls", "Library/Brand"])).json;
  const info = (await doklin(editorBox, ["drive", "info", "Library/Brand/logo.svg"])).json;
  const infoWords = (await doklin(editorBox, ["drive", "info", "Library/Brand/logo.svg"], { tty: true })).out;
  return {
    "a new file, version 1, its folder made": first.code === 0 && first.json.refused === 0 && same(first.json.madeFolders, ["Library/Brand"]) &&
      first.json.put.length === 1 && first.json.put[0].path === "Library/Brand/logo.svg" && first.json.put[0].version === 1 && first.json.put[0].created === true,
    "…the SHA-256 computed here went with the start": started.sha256 === sha256(LOGO_1) && first.json.put[0].sha256 === sha256(LOGO_1),
    "…asked: the start, no folder; the folder; the start, the part, the commit": same(firstAsked, ["POST uploads → 404", "POST folder → 201", "POST uploads → 201", `PUT uploads/${JSON.parse(calls.slice(from).find((c) => c.status === 201 && c.url === "/api/agent/drive/uploads").answer).upload.id}/parts/1 → 200`, `POST uploads/${JSON.parse(calls.slice(from).find((c) => c.status === 201 && c.url === "/api/agent/drive/uploads").answer).upload.id}/commit → 201`]),
    "the same bytes again: exit 0, nothing uploaded": again.code === 0 && again.json.put[0].unchanged === true && /is already this version \(version 1\)\. Nothing was uploaded\./.test(again.json.put[0].message),
    "other bytes without --if-rev: exit 5, sentence A2 with the version, who and when": noRev.code === 5 && noRev.json.refused === 1 &&
      /^Library\/Brand\/logo\.svg already exists \(version 1, Editor bot, today \d\d:\d\d\)\. Put it again with --if-rev 1 to replace that version, or --force\.$/.test(JSON.parse(noRev.err).error) && JSON.parse(noRev.err).code === "needs_rev",
    "--if-rev and --force together is bad usage": refused(both, 2),
    "a dry run says what it would make": dry.code === 0 && dry.json.put[0].dryRun === true && dry.json.put[0].version === 2,
    "--if-rev 1: version 2, which says what it replaced": second.code === 0 && second.json.put[0].version === 2 && second.json.put[0].replaced?.version === 1 && second.json.put[0].replaced?.byName === "Editor bot",
    "--if-rev of a version that moved on: exit 5, sentence A3": stale.code === 5 &&
      /^Library\/Brand\/logo\.svg moved on: Editor bot uploaded version 2 at \d\d:\d\d\. Get theirs beside yours \(doklin drive get Library\/Brand\/logo\.svg -o <another name>\), make your change on it, then put it with --if-rev 2\.$/.test(JSON.parse(stale.err).error),
    "--force: version 3": forced.code === 0 && forced.json.put[0].version === 3,
    "ls lists it with its version": ls.files.length === 1 && ls.files[0].path === "Library/Brand/logo.svg" && ls.files[0].version === 3 && ls.files[0].sha256 === sha256(LOGO_3),
    "info says who": info.file.byName === "Editor bot" && info.versions.length === 3,
    "…and of its thumbnail, an SVG's: the apps draw it": info.file.thumb.state === "self" && /^  thumbnail none needed: the apps draw the file itself$/m.test(infoWords),
  };
});

await check("drive put: several files need a folder ending in a slash; a folder goes as itself, hidden things left out, its empty folders made; --if-rev goes with one file; a folder's name without a slash is exit 5", async () => {
  const dir = here("several");
  writeFileSync(join(dir, "a.png"), PIXEL_PNG);
  writeFileSync(join(dir, "b.txt"), "b\n");
  const out = join(dir, "out");
  mkdirSync(join(out, "shots", "empty"), { recursive: true });
  mkdirSync(join(out, ".git"), { recursive: true });
  writeFileSync(join(out, "cover.png"), PIXEL_PNG);
  writeFileSync(join(out, ".DS_Store"), "x");
  writeFileSync(join(out, ".git", "HEAD"), "x");
  writeFileSync(join(out, "shots", "one.png"), PIXEL_PNG);
  const noSlash = await doklin(editorBox, ["drive", "put", join(dir, "a.png"), join(dir, "b.txt"), "Library/Brand"]);
  const rev = await doklin(editorBox, ["drive", "put", join(dir, "a.png"), join(dir, "b.txt"), "Library/Brand/", "--if-rev", "2"]);
  const ontoFolder = await doklin(editorBox, ["drive", "put", join(dir, "a.png"), "Library/Brand"]);
  const two = await doklin(editorBox, ["drive", "put", join(dir, "a.png"), join(dir, "b.txt"), "Library/Brand/"]);
  const folder = await doklin(editorBox, ["drive", "put", out, "Library/Campaigns/"]);
  const deep = (await doklin(editorBox, ["drive", "ls", "Library/Campaigns", "--deep"])).json;
  const missing = await doklin(editorBox, ["drive", "put", join(dir, "nope.png"), "Library/Brand/"]);
  return {
    "several files to a path with no slash: exit 2, the contract's sentence": refused(noSlash, 2, /^To put 2 files, name the folder they go into, ending in a slash: Library\/Brand\/$/),
    "--if-rev with several: exit 2": refused(rev, 2, /^--if-rev names the version one file replaces\. Put that file on its own\.$/),
    "one file onto a folder's name: exit 5, the contract's sentence": ontoFolder.code === 5 && JSON.parse(ontoFolder.err).error === "Library/Brand is a folder. To put a.png into it, end the path with a slash: Library/Brand/",
    "two files into the folder": two.code === 0 && same(two.json.put.map((p) => p.path), ["Library/Brand/a.png", "Library/Brand/b.txt"]),
    "a folder as itself, hidden things left out": folder.code === 0 && same(folder.json.put.map((p) => p.path), ["Library/Campaigns/out/cover.png", "Library/Campaigns/out/shots/one.png"]),
    "…its empty folder made": same(deep.folders.map((f) => f.path).sort(), ["Library/Campaigns/out", "Library/Campaigns/out/shots", "Library/Campaigns/out/shots/empty"]),
    "a local file that is not there: exit 3, nothing asked": refused(missing, 3, /^There is no .*nope\.png on this machine\.$/),
  };
});

await check("drive get: into the folder it runs in; the same file again downloads nothing; one that differs is never written over without --force; -o - is stdout with the facts on stderr; --version an older one; a folder comes as itself", async () => {
  const dir = here("get");
  const at = (name) => join(dir, name);
  const box = { ...editorBox };
  const run = (args) => doklin(box, args);
  // The binary runs in SCRATCH: -o names where, inside the step's own folder.
  const got = await run(["drive", "get", "Library/Brand/logo.svg", "-o", `${dir}/`]);
  const from = calls.length;
  const again = await run(["drive", "get", "Library/Brand/logo.svg", "-o", `${dir}/`]);
  const againAsked = driveAsked(from);
  writeFileSync(at("logo.svg"), "mine\n");
  const differs = await run(["drive", "get", "Library/Brand/logo.svg", "-o", at("logo.svg")]);
  const kept = readFileSync(at("logo.svg"), "utf8");
  const forced = await run(["drive", "get", "Library/Brand/logo.svg", "-o", at("logo.svg"), "--force"]);
  const stdout = await run(["drive", "get", "Library/Brand/logo.svg", "-o", "-"]);
  const older = await run(["drive", "get", "Library/Brand/logo.svg", "--version", "1", "-o", at("v1.svg")]);
  const noVersion = await run(["drive", "get", "Library/Brand/logo.svg", "--version", "9", "-o", at("v9.svg")]);
  const folder = await run(["drive", "get", "Library/Campaigns/out", "-o", at("kit/")]);
  const folderStdout = await run(["drive", "get", "Library/Campaigns/out", "-o", "-"]);
  return {
    "the current version, saved under its name": got.code === 0 && readFileSync(at("logo.svg"), "utf8") === LOGO_3 && got.json.version === 3 && got.json.byName === "Editor bot",
    "again: nothing downloaded, said so": again.code === 0 && again.json.unchanged === true && !againAsked.some((a) => a.startsWith("GET get")),
    "a local file that differs: exit 5, the contract's sentence, the file kept": refused(differs, 5, /is already on this machine and is not version 3 of Library\/Brand\/logo\.svg\. Say -o <another name> to keep both, or --force to replace it\.$/) && kept === "mine\n",
    "--force replaces it": forced.code === 0 && readFileSync(at("logo.svg"), "utf8") === LOGO_3,
    "-o -: the bytes on stdout, the facts on stderr": stdout.code === 0 && stdout.out === LOGO_3 && JSON.parse(stdout.err).sha256 === sha256(LOGO_3),
    "--version 1: that version, and which is current": older.code === 0 && readFileSync(at("v1.svg"), "utf8") === LOGO_1 && older.json.version === 1 && older.json.current === 3,
    "a version that is not there: exit 3": refused(noVersion, 3, /has no version 9\. Its newest is version 3\./) && !existsSync(at("v9.svg")),
    "a folder comes as itself, its empty folder too": folder.code === 0 && folder.json.got.length === 2 && readFileSync(at("kit/out/shots/one.png")).equals(PIXEL_PNG) && statSync(at("kit/out/shots/empty")).isDirectory(),
    "a folder to stdout is bad usage": refused(folderStdout, 2),
  };
});

await check("drive: a path as the app copies it, after drive:, is taken by every drive command and by a search; a command for documents says which drive command takes it; the help says what it is", async () => {
  const dir = here("copied");
  const run = (args) => doklin(editorBox, args);
  const saved = (name) => readFileSync(join(dir, name));
  const ls = await run(["drive", "ls", "drive:Library/Brand/"]);
  const info = await run(["drive", "info", "drive:Library/Brand/logo.svg"]);
  const got = await run(["drive", "get", "drive:Library/Brand/logo.svg", "-o", `${dir}/`]);
  const folder = await run(["drive", "get", "drive:Library/Campaigns/out/", "-o", `${dir}/`]);
  writeFileSync(join(dir, "note.txt"), "copied\n");
  const put = await run(["drive", "put", join(dir, "note.txt"), "drive:Library/Copied/"]);
  const moved = await run(["drive", "mv", "drive:Library/Copied/note.txt", "drive:Library/Copied/said.txt"]);
  const found = await run(["search", "said", "--in", "drive:Library/Copied/"]);
  const gone = await run(["drive", "rm", "drive:Library/Copied/", "-r"]);
  const read = await run(["read", "drive:Library/Brand/logo.svg"]);
  const list = await run(["ls", "drive:Library/Brand/"]);
  const write = await doklin(editorBox, ["write", "drive:Library/Brand/notes"], { input: "# No\n" });
  const help = async (topic) => (await doklin(nobody, ["help", ...topic])).out.replace(/\s+/g, " ");
  const pages = await Promise.all([[], ["agent"], ["drive"], ["sections"]].map(help));
  return {
    "ls of a folder": ls.code === 0 && ls.json.dir === "Library/Brand" && ls.json.files.some((f) => f.path === "Library/Brand/logo.svg"),
    "info of a file": info.code === 0 && info.json.file.path === "Library/Brand/logo.svg",
    "get of a file": got.code === 0 && saved("logo.svg").toString() === LOGO_3,
    "get of a folder, as itself": folder.code === 0 && saved("out/cover.png").equals(PIXEL_PNG),
    "put into a folder made on the way": put.code === 0 && put.json.put[0].path === "Library/Copied/note.txt",
    "mv": moved.code === 0 && moved.json.to === "Library/Copied/said.txt",
    "search --in looks in the Drive alone": found.code === 0 && same(found.json.drive.map((f) => f.path), ["Library/Copied/said.txt"]) && same(found.json.results, []),
    "rm -r": gone.code === 0 && (await run(["drive", "ls", "Library/Copied"])).code === 3,
    "read: bad usage, naming the commands that take it": refused(read, 2, /^drive:Library\/Brand\/logo\.svg is in the Drive, not among the documents\. The doklin drive commands take it: doklin drive get drive:Library\/Brand\/logo\.svg downloads it, and doklin drive info drive:Library\/Brand\/logo\.svg says what it is \(doklin help drive\)\.$/),
    "ls: the same for a folder": refused(list, 2, /The doklin drive commands take it: doklin drive ls drive:Library\/Brand lists it \(doklin help drive\)\.$/),
    "write: the same, nothing written": refused(write, 2, /is in the Drive, not among the documents\./),
    "help, help agent, help drive and help sections each say it": pages.every((page) => /starts with drive:/.test(page)),
  };
});

await check("drive get: bytes that arrive damaged are not kept — exit 1, the contract's sentence, nothing left behind", async () => {
  const dir = here("damaged");
  alter = { match: (req) => req.url.startsWith("/api/agent/drive/get?"), run: (bytes) => Buffer.concat([bytes.subarray(0, bytes.length - 2), Buffer.from("!\n")]) };
  const r = await doklin(editorBox, ["drive", "get", "Library/Brand/logo.svg", "-o", `${dir}/`]);
  return {
    "exit 1, said as the contract says": refused(r, 1, /^logo\.svg arrived damaged, so it was not saved\. Try again\.$/),
    "nothing written, no part file left": readdirSync(dir).length === 0,
  };
});

await check("drive put: a file of more than one part goes up in parts of the worker's size; cut off, the same command goes on from what landed, sending only what did not", async () => {
  const dir = here("big");
  const big = join(dir, "intro.mov");
  const bytes = randomBytes(PART_BYTES + 4096);
  writeFileSync(big, bytes);
  intercept = { match: (req) => req.method === "PUT" && /\/parts\/2$/.test(req.url), answer: [503, { error: "The line went down." }] };
  const from = calls.length;
  const cut = await doklin(editorBox, ["drive", "put", big, "Library/Video/"]);
  const held = JSON.parse(readFileSync(join(editorBox.dir, "drive-uploads.json"), "utf8"));
  const mid = calls.length;
  const resumed = await doklin(editorBox, ["drive", "put", big, "Library/Video/"]);
  const resumedAsked = driveAsked(mid).map((a) => a.replace(/uploads\/v-[0-9a-f]+/, "uploads/<id>"));
  const back = await doklin(editorBox, ["drive", "get", "Library/Video/intro.mov", "-o", join(dir, "back.mov")]);
  const firstAsked = driveAsked(from).slice(0, mid - from);
  return {
    "cut off: refused, the upload kept beside the file's path, size and time": cut.code === 1 && Object.values(held).flat().some((h) => h.local.endsWith("intro.mov") && h.size === bytes.length && h.path === "Library/Video/intro.mov"),
    "…it sent both parts": firstAsked.filter((a) => /^PUT uploads\/v-[0-9a-f]+\/parts\/[12] /.test(a)).length === 2,
    "the same command goes on: no new upload, only part 2, then the commit": resumed.code === 0 && same(resumedAsked, ["GET uploads/<id> → 200", "PUT uploads/<id>/parts/2 → 200", "POST uploads/<id>/commit → 201"]),
    "…says where it went on from": /intro\.mov: going on from 47\.7 MB of 47\.7 MB\.|intro\.mov: going on from [\d.]+ MB of [\d.]+ MB\./.test(resumed.err),
    "…and forgets it": !existsSync(join(editorBox.dir, "drive-uploads.json")) || Object.values(JSON.parse(readFileSync(join(editorBox.dir, "drive-uploads.json"), "utf8"))).flat().length === 0,
    "what comes back is what went up": back.code === 0 && readFileSync(join(dir, "back.mov")).equals(bytes),
  };
});

await check("drive mkdir, mv: a folder made, and one that is there is no error; a rename; into a folder made on the way; to another section, which says who sees it now", async () => {
  const made = await doklin(editorBox, ["drive", "mkdir", "Library/Brand/2026/Q1"]);
  const there = await doklin(editorBox, ["drive", "mkdir", "Library/Brand/2026"]);
  const renamed = await doklin(editorBox, ["drive", "mv", "Library/Brand/b.txt", "Library/Brand/notes.txt"]);
  const into = await doklin(editorBox, ["drive", "mv", "Library/Brand/a.png", "Library/Archive/2025/"]);
  const dry = await doklin(editorBox, ["drive", "mv", "Library/Brand/notes.txt", "Founders/", "--dry-run"]);
  const across = await doklin(editorBox, ["drive", "mv", "Library/Brand/notes.txt", "Founders/"]);
  const daveSees = await doklin(daveBox, ["drive", "ls", "Founders"]);
  return {
    "mkdir makes the folders": made.code === 0 && made.json.folder.path === "Library/Brand/2026/Q1",
    "…and one that is there is exit 0": there.code === 0 && there.json.exists === true,
    "a rename": renamed.code === 0 && renamed.json.to === "Library/Brand/notes.txt",
    "into a folder made on the way": into.code === 0 && into.json.to === "Library/Archive/2025/a.png" && same(into.json.madeFolders, ["Library/Archive/2025"]),
    "a dry run moves nothing": dry.code === 0 && dry.json.dryRun === true && same(dry.json.nowSeenBy, ["Dave", "Sherin"]),
    "to another section: who sees it now": across.code === 0 && across.json.to === "Founders/notes.txt" && same(across.json.nowSeenBy, ["Dave", "Sherin"]),
    "…and Dave's agent finds it there": daveSees.code === 0 && daveSees.json.files.some((f) => f.path === "Founders/notes.txt"),
  };
});

await check("drive rm, restore: a file to Recently deleted and back; a folder that holds files needs -r; ls --deleted lists what was deleted with its id; a restore by id", async () => {
  const file = await doklin(editorBox, ["drive", "rm", "Library/Brand/logo.svg"]);
  const gone = await doklin(editorBox, ["drive", "info", "Library/Brand/logo.svg"]);
  const noSection = await doklin(editorBox, ["drive", "ls", "--deleted"]);
  const back = await doklin(editorBox, ["drive", "restore", "Library/Brand/logo.svg"]);
  const noR = await doklin(editorBox, ["drive", "rm", "Library/Campaigns/out"]);
  const dry = await doklin(editorBox, ["drive", "rm", "-r", "Library/Campaigns/out", "--dry-run"]);
  const stillThere = (await doklin(editorBox, ["drive", "ls", "Library/Campaigns/out"])).code === 0;
  const folder = await doklin(editorBox, ["drive", "rm", "-r", "Library/Campaigns/out"]);
  const deleted = await doklin(editorBox, ["drive", "ls", "--deleted", "Library"]);
  const id = deleted.json.folders.find((f) => f.path === "Library/Campaigns/out")?.id;
  const byId = await doklin(editorBox, ["drive", "restore", id ?? "g-000000000000"]);
  const after = (await doklin(editorBox, ["drive", "ls", "Library/Campaigns/out", "--deep"])).json;
  return {
    "a file goes": file.code === 0 && file.json.removed[0].kind === "file" && refused(gone, 3),
    "--deleted needs a section": refused(noSection, 2),
    "it comes back by its path": back.code === 0 && back.json.path === "Library/Brand/logo.svg" && (await doklin(editorBox, ["drive", "info", "Library/Brand/logo.svg"])).code === 0,
    "a folder that holds files without -r: exit 2, the contract's sentence": refused(noR, 2, /^Library\/Campaigns\/out is a folder that holds 2 files\. To remove it with everything in it, say doklin drive rm -r Library\/Campaigns\/out\. It can be restored for 30 days\.$/),
    "a dry run removes nothing": dry.code === 0 && dry.json.removed[0].files === 2 && stillThere,
    "-r removes it": folder.code === 0 && folder.json.removed[0].kind === "folder",
    "ls --deleted lists it once, with its id and who": deleted.code === 0 && /^g-[0-9a-f]{12}$/.test(id ?? "") && deleted.json.folders.find((f) => f.id === id)?.deletedByName === "Editor bot" &&
      !deleted.json.files.some((f) => f.path.startsWith("Library/Campaigns/out/")),
    "restored by its id, with all it held": byId.code === 0 && byId.json.path === "Library/Campaigns/out" && after.files.length === 2,
  };
});

await check("drive versions, revert: every version newest first; revert without --if-rev tells the number; with it, an older version is the newest again and the ones it puts aside are named; a stale --if-rev is sentence A4", async () => {
  const versions = await doklin(editorBox, ["drive", "versions", "Library/Brand/logo.svg"]);
  const noRev = await doklin(editorBox, ["drive", "revert", "Library/Brand/logo.svg", "--to", "1"]);
  const noTo = await doklin(editorBox, ["drive", "revert", "Library/Brand/logo.svg", "--if-rev", "3"]);
  const dry = await doklin(editorBox, ["drive", "revert", "Library/Brand/logo.svg", "--to", "1", "--if-rev", "3", "--dry-run"]);
  const afterDry = (await doklin(editorBox, ["drive", "info", "Library/Brand/logo.svg"])).json.file.version;
  const reverted = await doklin(editorBox, ["drive", "revert", "Library/Brand/logo.svg", "--to", "1", "--if-rev", "3"]);
  const stale = await doklin(editorBox, ["drive", "revert", "Library/Brand/logo.svg", "--to", "2", "--if-rev", "3"]);
  const now = await doklin(editorBox, ["drive", "get", "Library/Brand/logo.svg", "-o", "-"]);
  return {
    "every version, newest first": versions.code === 0 && same(versions.json.versions.map((v) => v.version), [3, 2, 1]) && versions.json.file.path === "Library/Brand/logo.svg",
    "without --if-rev: exit 2, with the current number, who and when": refused(noRev, 2, /^Say which version is current as you see it: --if-rev 3 \(Editor bot, today \d\d:\d\d\)\. Then nothing newer is put aside without you knowing\.$/),
    "without --to: exit 2": refused(noTo, 2),
    "a dry run says the version it would make, and makes none": dry.code === 0 && dry.json.dryRun === true && dry.json.file.version === 4 && afterDry === 3,
    "reverted: version 4, made from 1; 2 and 3 no longer shown": reverted.code === 0 && reverted.json.file.version === 4 && same(reverted.json.noLongerShown, [{ version: 2, byName: "Editor bot" }, { version: 3, byName: "Editor bot" }]),
    "its bytes are version 1's": now.out === LOGO_1,
    "a stale --if-rev: exit 5, sentence A4": refused(stale, 5, /^Library\/Brand\/logo\.svg moved on: Editor bot uploaded version 4 at \d\d:\d\d\. Look at it \(doklin drive versions\), then revert with --if-rev 4\.$/),
  };
});

await check("drive link --download: the address alone on stdout, the sentence on stderr with how to switch it off; it fetches the file with no sign-in; info lists it by its id; link rm switches it off", async () => {
  const hours = await doklin(editorBox, ["drive", "link", "Library/Brand/logo.svg", "--hours", "2"]);
  const before = (await doklin(editorBox, ["drive", "info", "Library/Brand/logo.svg"])).json.links.length;
  const dry = await doklin(editorBox, ["drive", "link", "Library/Brand/logo.svg", "--download", "--hours", "2", "--dry-run"]);
  const afterDry = (await doklin(editorBox, ["drive", "info", "Library/Brand/logo.svg"])).json.links.length;
  const made = await doklin(editorBox, ["drive", "link", "Library/Brand/logo.svg", "--download", "--hours", "2"], { words: true });
  const url = made.out.trim();
  const id = /k-[0-9a-f]{8}/.exec(made.err)?.[0];
  const fetched = await fetch(url);
  const fetchedBytes = Buffer.from(await fetched.arrayBuffer()).toString("utf8");
  const info = (await doklin(editorBox, ["drive", "info", "Library/Brand/logo.svg"])).json;
  const off = await doklin(editorBox, ["drive", "link", "rm", "Library/Brand/logo.svg", id ?? "k-00000000"]);
  const after = await fetch(url);
  return {
    "--hours without --download: exit 2": refused(hours, 2),
    "a dry run makes no address, and says which version it would hand out": dry.code === 0 && dry.json.dryRun === true && dry.json.link.version === 4 && dry.json.link.url === undefined && afterDry === before,
    "the address alone on stdout": made.code === 0 && /^http:\/\/localhost:\d+\/api\/drive\/open\/\S+\/logo\.svg\n$/.test(made.out),
    "the sentence on stderr": /^Anyone with this address can download version 4 of Library\/Brand\/logo\.svg until today \d\d:\d\d\. It is shown this once\. Switch it off with doklin drive link rm Library\/Brand\/logo\.svg k-[0-9a-f]{8}\.\n$/.test(made.err) ||
      /^Anyone with this address can download version 4 of Library\/Brand\/logo\.svg until tomorrow \d\d:\d\d\./.test(made.err),
    "it fetches the bytes with no sign-in": fetched.status === 200 && fetchedBytes === LOGO_1,
    "info lists it by its id and who made it, never its address": info.links.some((l) => l.id === id && l.byName === "Editor bot" && l.url === undefined),
    "link rm switches it off": off.code === 0 && off.json.removed === id && after.status >= 400,
  };
});

await check("drive: an agent that may only read is refused every change (exit 4) and reads all the same; a path that is not there is exit 3", async () => {
  const dir = here("reader");
  writeFileSync(join(dir, "x.svg"), LOGO_1);
  const put = await doklin(readerBox, ["drive", "put", join(dir, "x.svg"), "Library/Brand/"]);
  const rm = await doklin(readerBox, ["drive", "rm", "Library/Brand/logo.svg"]);
  const ls = await doklin(readerBox, ["drive", "ls", "Library/Brand"]);
  const none = await doklin(editorBox, ["drive", "info", "Library/Brand/nope.svg"]);
  return {
    "put: exit 4": refused(put, 4),
    "rm: exit 4": refused(rm, 4),
    "ls works": ls.code === 0 && ls.json.files.some((f) => f.path === "Library/Brand/logo.svg"),
    "not there: exit 3": refused(none, 3),
  };
});

await check("drive shares: a folder Sherin's Mac shares stays where it is, listed there as shared; Dave's agent finds it under Shared with me and puts into it; it is not removed by an agent (exit 5)", async () => {
  const dir = here("share");
  writeFileSync(join(dir, "deck.pdf"), "%PDF-1.4\n");
  const put = await doklin(editorBox, ["drive", "put", join(dir, "deck.pdf"), "My files/Partner kit/"]);
  const kit = (await doklin(editorBox, ["drive", "ls", "My files"])).json.folders.find((f) => f.path === "My files/Partner kit");
  const mine = (await (await owner("/api/spaces/private", { method: "PUT" })).json()).space.id;
  const made = await owner("/api/spaces", { method: "POST", json: { id: `s-${randomBytes(4).toString("hex")}`, kind: "drive", parent: mine, item: { folder: kit?.id }, members: [dave.id] } });
  const hers = (await doklin(editorBox, ["drive", "ls", "My files"])).json;
  const top = (await doklin(daveBox, ["drive", "ls"])).json;
  const shared = (await doklin(daveBox, ["drive", "ls", "Shared with me"])).json;
  writeFileSync(join(dir, "notes.txt"), "from Dave\n");
  const his = await doklin(daveBox, ["drive", "put", join(dir, "notes.txt"), "Shared with me/Partner kit/"]);
  const inside = (await doklin(editorBox, ["drive", "ls", "My files/Partner kit"])).json;
  const rm = await doklin(editorBox, ["drive", "rm", "-r", "My files/Partner kit"]);
  const facts = {
    "a file put into a folder of My files": put.code === 0 && Boolean(kit?.id),
    "Sherin's Mac shares the folder with Dave": made.status === 201,
    "her agent lists it where it was, as a share": hers.shares?.some((x) => x.path === "My files/Partner kit" && x.kind === "folder") && !hers.folders.some((f) => f.path === "My files/Partner kit"),
    "Dave's agent has Shared with me among its sections": top.sections.some((x) => x.path === "Shared with me" && x.kind === "shared"),
    "…and the share in it": shared.shares?.some((x) => x.path === "Shared with me/Partner kit"),
    "Dave's agent puts into it": his.code === 0 && his.json.put[0].path === "Shared with me/Partner kit/notes.txt",
    "…and Sherin's agent finds it there": same(inside.files.map((f) => f.path), ["My files/Partner kit/deck.pdf", "My files/Partner kit/notes.txt"]),
    "an agent removes no share: exit 5, the worker's sentence": rm.code === 5 && JSON.parse(rm.err).code === "shared",
  };
  if (canTty) facts["on a terminal it is marked shared"] = (await doklin(editorBox, ["drive", "ls", "My files"], { tty: true })).out.includes("My files/Partner kit/  (shared)");
  return facts;
});

if (canTty) {
  await check("drive on a terminal: a file's row is its version, size, who and how long ago; the sections say who sees each", async () => {
    const ls = (await doklin(editorBox, ["drive", "ls", "Library/Brand"], { tty: true })).out;
    const top = (await doklin(editorBox, ["drive", "ls"], { tty: true })).out;
    return {
      "a file's row": /^Library\/Brand\/logo\.svg  version 4 · [\d.]+ B · Editor bot, (just now|\d+ min ago)$/m.test(ls),
      "a folder's row": /^Library\/Brand\/2026\/$/m.test(ls),
      "the sections, with who sees each": top.includes("Library/  (everyone)") && top.includes("My files/  (only your person)"),
    };
  });
}

/* ====================================================================== */
/* 15 — logout                                                            */
/* ====================================================================== */

await check("logout: --dry-run only says; logout revokes this machine's token on the domain and forgets it here; a login the domain already forgot is still a logout", async () => {
  const token = credsOf(editorBox).workspaces[0].token;
  const dry = await doklin(editorBox, ["logout", "--dry-run"]);
  const still = (await doklin(editorBox, ["whoami"])).code;
  const from = calls.length;
  const out = await doklin(editorBox, ["logout"]);
  const wire = asked(from);
  const after = await doklin(editorBox, ["whoami"]);
  const direct = await fetch(`${WORKER}/api/agent/me`, { headers: { authorization: `Bearer ${token}` } });
  const again = await doklin(editorBox, ["logout"]);

  // The reader's login is revoked by the owner first; its logout has nothing to revoke.
  const readerMachine = (await listed(reader)).machines[0];
  await owner(`/api/auth/agents/${reader.id}/tokens/${readerMachine.id}`, { method: "DELETE" });
  const forgotten = await doklin(readerBox, ["logout"]);
  return {
    "--dry-run logs nothing out": dry.code === 0 && same(dry.json, { endpoint: BASE, loggedOut: false }) && still === 0,
    logout: out.code === 0 && same(out.json, { endpoint: BASE, loggedOut: true }),
    "one request: the token revokes itself": same(wire, ["DELETE login → 204"]),
    "it is forgotten here, and the file stays private": same(credsOf(editorBox).workspaces, []) && (statSync(editorBox.creds).mode & 0o777) === 0o600,
    "the owner sees no machine": (await listed(editor)).machines.length === 0,
    "the token no longer works anywhere": direct.status === 401,
    "after it, the machine is not logged in": refused(after, 6, /not logged in/),
    "logging out twice is exit 6": refused(again, 6, /not logged in/),
    "a login the domain forgot is still a logout": forgotten.code === 0 && forgotten.json.loggedOut === true && same(credsOf(readerBox).workspaces, []),
  };
});

/* ====================================================================== */
/* 16 — the CLI's own allowance                                           */
/* ====================================================================== */

await check("allowance: every request is counted beside the credentials; the count rides a signed-in request at most every 15 minutes; past the domain's cliDaily nothing is sent and it is exit 8", async () => {
  const counted = await addAgent("Counted bot", ["read"]);
  const box = machine("counted");
  const file = join(box.dir, "usage.json");
  const today = () => JSON.parse(readFileSync(file, "utf8"))[DOMAIN];
  const from = calls.length;
  const login = await doklin(box, ["login", BASE, counted.code]);
  const afterLogin = today();
  const whoami = await doklin(box, ["whoami"]);
  const ls = await doklin(box, ["ls"]);
  const wire = calls.slice(from);
  const afterThree = today();
  // The rest of today's allowance, spent: what a loop would have done by now.
  writeFileSync(file, JSON.stringify({ [DOMAIN]: { ...afterThree, requests: afterThree.limits.cliDaily } }));
  const before = calls.length;
  const spent = await doklin(box, ["ls"]);
  return {
    "login, whoami and ls": login.code === 0 && whoami.code === 0 && ls.code === 0,
    "the count is kept as privately as the login": (statSync(file).mode & 0o777) === 0o600,
    "the login is counted, and the domain's limits kept": afterLogin.requests === 1 && afterLogin.limits.cliDaily === whoami.json.limits.cliDaily && Number.isInteger(afterLogin.day),
    "every request after it too": afterThree.requests === 3 && wire.length === 3,
    "a login reports nothing": wire[0].url === "/api/agent/login" && wire[0].headers["x-doklin-used"] === undefined,
    "the first signed-in request reports the count so far": wire[1].headers["x-doklin-used"] === "2",
    "the next, within 15 minutes, does not": wire[2].headers["x-doklin-used"] === undefined,
    "past the allowance it is exit 8, saying when it comes back": refused(spent, 8, new RegExp(`^this machine has sent its [\\d,]+ requests to ${DOMAIN} for today — it can send again at \\S+`)),
    "and nothing is sent": calls.length === before,
  };
});

/* ====================================================================== */
/* 17 — a worker that is behind                                           */
/* ====================================================================== */

// Not the real worker: a stand-in that answers login and `me` and knows no
// other route — the way one from an earlier release answers a command it
// has no route for.
const behind = { asked: [] };
const behindPort = await serve(async (req) => {
  const route = new URL(req.url, "http://x").pathname.replace(/^\/api\/agent\//, "");
  behind.asked.push(`${req.method} ${route}`);
  const about = { agent: { id: "a-00000000", name: "Old bot" }, scopes: ALL_SCOPES, workspace: { id: "w-old", name: "Old notes" }, version: 9 };
  if (req.method === "POST" && route === "login") return [201, { token: `dka_${"0".repeat(64)}`, ...about }];
  if (req.method === "GET" && route === "me") return [200, about];
  if (route === "doc") return [405, { error: "method not allowed" }];
  return [404, { error: "not found" }];
});
const behindBox = machine("behind");

await check("a worker that is behind: a route it does not know, or a method, is exit 7 and says whose worker", async () => {
  const login = await doklin(behindBox, ["login", `http://localhost:${behindPort}`, mintCode().shown]);
  const whoami = await doklin(behindBox, ["whoami"]);
  const from = behind.asked.length;
  const search = await doklin(behindBox, ["search", "x"]);
  const searchAsked = behind.asked.slice(from);
  const ls = await doklin(behindBox, ["ls"]);
  const read = await doklin(behindBox, ["read", "Library/Home"]);
  const tags = await doklin(behindBox, ["tags"]);
  const versions = await doklin(behindBox, ["versions", "Library/Home"]);
  const earlier = await doklin(behindBox, ["read", "Library/Home", "--version", "1"]);
  const revert = await doklin(behindBox, ["revert", "Library/Home", "--to", "1", "--if-rev", "2"]);
  const drive = await doklin(behindBox, ["drive", "ls", "Library"]);
  const fromView = behind.asked.length;
  const view = await doklin(behindBox, ["write", "Library/Home", "--view", "--force"], { input: '<view>\n</view>\n' });
  const viewAsked = behind.asked.slice(fromView);
  return {
    "login and whoami work": login.code === 0 && whoami.code === 0 && whoami.json.agent.name === "Old bot",
    "a route the worker does not know is exit 7, and says whose worker": refused(search, 7, new RegExp(`the worker on localhost:${behindPort} is too old for this command`)),
    "…it was asked once": same(searchAsked, ["GET search"]),
    "ls too": refused(ls, 7, /too old/),
    "a method it does not know": refused(read, 7, /too old/),
    "tags too": refused(tags, 7, /too old/),
    "a worker from before versions: the list, one read and a revert": [versions, earlier, revert].every((r) => refused(r, 7, /too old/)),
    "a worker without the Drive: drive is exit 7 too": refused(drive, 7, /too old/),
    "a worker from before views: --view is exit 7, and never a write of the note": refused(view, 7, /too old/) && same(viewAsked, ["PUT view"]),
  };
});

/* ====================================================================== */
/* 18 — a doklin older than the domain answers                            */
/* ====================================================================== */

// A stand-in again: the real worker turns nobody away until a release is
// marked mandatory (cloud-worker/src/version.ts), and what it says then is
// the worker's tests'. This one answers every request the way it would.
const TOO_OLD = `This is doklin ${CLI_VERSION}, and the domain needs 99.0.0 or newer. Update it: curl -fsSL https://github.com/boat-builder/doklin/releases/latest/download/install-doklin.sh | sh — or, on a Mac with the Doklin app, update the app.`;
const newerAsked = [];
const newerPort = await serve(async (req) => {
  newerAsked.push(`${req.method} ${new URL(req.url, "http://x").pathname}`);
  return [410, { error: TOO_OLD }];
});

await check("a domain that needs a newer doklin: every command, a login included, is exit 9 in the worker's words, which say how to update", async () => {
  const box = machine("too-old");
  const login = await doklin(box, ["login", `http://localhost:${newerPort}`, mintCode().shown]);
  return {
    "a login is exit 9 with the worker's sentence": refused(login, 9) && login.problem.error === TOO_OLD,
    "asked once": same(newerAsked, ["POST /api/agent/login"]),
  };
});

/* ====================================================================== */
/* 19 — the whole run                                                     */
/* ====================================================================== */

await check("the whole run: every exit code was seen; the CLI asked only the document API, and always said which client it is", async () => {
  const facts = {};
  for (const code of [0, 1, 2, 3, 4, 5, 6, 7, 8, 9]) facts[`exit ${code}`] = seen.has(code);
  facts["no other exit code"] = [...seen].every((code) => Number.isInteger(code) && code >= 0 && code <= 9);
  facts["only /api/agent/ was asked"] = calls.length > 0 && calls.every((c) => c.url.startsWith("/api/agent/"));
  facts["x-doklin-client on every request"] = calls.every((c) => c.headers["x-doklin-client"] === `cli/${CLI_VERSION}`);
  return facts;
});

const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} steps passed`);
process.exit(failed.length === 0 ? 0 : 1);
