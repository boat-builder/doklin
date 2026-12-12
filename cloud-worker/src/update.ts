// The worker updating itself: the superadmin's (`workspace.manage`), from any
// app, with nobody touching Cloudflare after the domain's setup.
//
// Once, the superadmin pastes a Cloudflare API token that may edit this
// worker: Editor on Workers, for this one worker or the whole account. The
// worker finds itself on the account with it and keeps it as its
// own secret, `CLOUDFLARE_TOKEN`, set through Cloudflare's API with that same
// token: no device, no row and no answer ever holds it again. Which account
// and which worker it found are D1 `settings` rows.
//
// An update is the latest Doklin release, never an older one, put beside the
// running worker and switched to in one step. Workers Free gives a request
// 10 ms of CPU, so the update is short steps a client walks the worker
// through, each one request, and the worker only passes bytes along: what a
// release publishes is made for that (scripts/bundle-worker.mjs).
//
//   GET  /api/worker                 WorkerAnswer (wire.ts): {version, connected, script,
//                                    latest: {worker, tag}|null, update}
//   PUT  /api/worker/cloudflare      {paste}: the token, or Cloudflare's command that tests it
//                                    (readPaste) → the same answer, connected
//   POST /api/worker/update          start, or carry on with, an update to the latest
//                                    release → {phase: "files", worker, tag, files: [hash]}
//                                    (the files Cloudflare does not hold yet), or
//                                    {phase: "current"} when there is nothing newer
//   POST /api/worker/update/file     {hash} → one of those files, from the release to
//                                    Cloudflare → {left}
//   POST /api/worker/update/stage    the release's worker uploaded as a version nobody is sent
//                                    to → {phase: "staged", worker, header}: the
//                                    `Cloudflare-Workers-Version-Overrides` value that reaches it
//   POST /api/worker/update/switch   {ok, why?} — the client asked the staged version
//                                    `/api/meta` with that header: everyone to it (ok), or
//                                    nobody, with why it would not do → the status
//   POST /api/worker/update/finish   once everyone is on it: one section's file list from its
//                                    manifest into D1 (filesMove.ts) → {left}, asked again
//                                    until none is left; `POST update` answers
//                                    {phase: "finish", left} while any is
//
// Nothing changes for anybody until the switch, which is one deployment: a
// step that fails, or a client that goes away, leaves the old worker serving,
// and the next start carries on where the steps got to while Cloudflare still
// holds what was sent (an hour). Bindings are Cloudflare's to keep: the
// bucket, the database and the secrets carry over without the worker naming
// them, and the release says the rest (its compatibility date, cron, rate
// limits). Durable Object classes are the one thing a version upload cannot
// bring: a release that adds one needs the script upload API instead.

import type { Env } from "./env";
import { listsLeft, moveNext } from "./filesMove";
import { json, readJsonObject } from "./http";
import { withDb } from "./schema";
import { WORKER_VERSION } from "./version";
import type { WorkerAnswer } from "./wire";

/** Cloudflare's API. */
const API = "https://api.cloudflare.com/client/v4";
/** Doklin's releases: what every domain updates to. `latest` is GitHub's
 *  newest published release, drafts and pre-releases never. */
export const RELEASES = "https://github.com/boat-builder/doklin/releases";
/** What a release publishes for this (scripts/bundle-worker.mjs, release.yml). */
export const DEPLOY_ASSET = "doklin-cloud-deploy.json";
export const WEB_ASSET = "doklin-cloud-web.b64";
export const WORKER_ASSET = "doklin-cloud-worker.js";

/** How long Cloudflare keeps what an upload session was sent: its tokens
 *  last an hour. An update older than this starts over. */
const SESSION_MS = 50 * 60 * 1000;
/** How long the latest release, once looked up, is taken as the latest. */
const LATEST_MS = 60 * 60 * 1000;
/** The binding types Cloudflare carries from the running version to the
 *  next: the bucket, the database, the secrets (`OWNER_TOKEN`,
 *  `CLOUDFLARE_TOKEN`) and plain variables. Whatever else the worker binds,
 *  the release says. */
const KEPT = ["r2_bucket", "d1", "secret_text", "secret_key", "plain_text", "json"] as const;

/* ---------- What a release publishes ---------- */

export type ReleaseFile = {
  /** Where Cloudflare serves it: `/app.html`. */
  path: string;
  /** Cloudflare's name for its bytes (wrangler's: 32 hex). */
  hash: string;
  size: number;
  /** The Content-Type it is served with. */
  type: string;
  /** Where its base64 sits in `doklin-cloud-web.b64`. */
  at: number;
  length: number;
};

export type Release = {
  tag: string;
  worker: number;
  compatibilityDate: string;
  crons: string[];
  /** The bindings the release declares itself, sent as they are. */
  bindings: Record<string, unknown>[];
  /** The web directory's `_headers`. */
  headers: string;
  files: ReleaseFile[];
};

const TAG_RE = /^v\d+\.\d+\.\d+$/;
const ASSET_HASH_RE = /^[0-9a-f]{32}$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const VERSION_ID_RE = /^[0-9a-f-]{36}$/;
const isCount = (v: unknown): v is number => typeof v === "number" && Number.isSafeInteger(v) && v >= 0;

/** A release's `doklin-cloud-deploy.json`, or null when it is not one. */
export function parseRelease(v: unknown): Release | null {
  if (v === null || typeof v !== "object") return null;
  const r = v as Record<string, unknown>;
  if (typeof r.tag !== "string" || !TAG_RE.test(r.tag)) return null;
  if (!isCount(r.worker) || r.worker < 1) return null;
  if (typeof r.compatibilityDate !== "string" || !DATE_RE.test(r.compatibilityDate)) return null;
  if (!Array.isArray(r.crons) || !r.crons.every((c) => typeof c === "string")) return null;
  if (!Array.isArray(r.bindings) || !r.bindings.every((b) => b !== null && typeof b === "object" && !Array.isArray(b))) return null;
  if (typeof r.headers !== "string" || !Array.isArray(r.files) || r.files.length === 0) return null;
  const files: ReleaseFile[] = [];
  for (const f of r.files as unknown[]) {
    if (f === null || typeof f !== "object") return null;
    const o = f as Record<string, unknown>;
    if (typeof o.path !== "string" || !o.path.startsWith("/")) return null;
    if (typeof o.hash !== "string" || !ASSET_HASH_RE.test(o.hash)) return null;
    if (typeof o.type !== "string" || o.type.length === 0 || /[\r\n"]/.test(o.type)) return null;
    if (!isCount(o.size) || !isCount(o.at) || !isCount(o.length) || o.length === 0) return null;
    files.push({ path: o.path, hash: o.hash, size: o.size, type: o.type, at: o.at, length: o.length });
  }
  return {
    tag: r.tag,
    worker: r.worker,
    compatibilityDate: r.compatibilityDate,
    crons: r.crons as string[],
    bindings: r.bindings as Record<string, unknown>[],
    headers: r.headers,
    files,
  };
}

/** The latest release, read off GitHub, or a sentence saying why not. */
async function latestRelease(): Promise<Release | string> {
  let res: Response;
  try {
    res = await fetch(`${RELEASES}/latest/download/${DEPLOY_ASSET}`);
  } catch {
    return "GitHub, where Doklin's releases are, couldn't be reached — try again in a moment.";
  }
  if (!res.ok) return `GitHub answered ${res.status} for Doklin's latest release — try again in a moment.`;
  const release = parseRelease(await res.json().catch(() => null));
  return release ?? "Doklin's latest release doesn't describe its worker in a way this worker reads.";
}

/* ---------- Cloudflare ---------- */

type Answer = { status: number; result: unknown; error: string | null };

/** One call to Cloudflare's API with `token`: its status, its `result`, and
 *  the first error it gave. */
async function cloudflare(token: string, path: string, init: RequestInit = {}): Promise<Answer> {
  let res: Response;
  try {
    res = await fetch(`${API}${path}`, { ...init, headers: { authorization: `Bearer ${token}`, ...init.headers } });
  } catch {
    return { status: 0, result: null, error: "Cloudflare couldn't be reached" };
  }
  const body = (await res.json().catch(() => null)) as { result?: unknown; errors?: { message?: unknown }[] } | null;
  const said = body?.errors?.find((e) => typeof e?.message === "string")?.message;
  return { status: res.status, result: body?.result ?? null, error: res.ok ? null : typeof said === "string" ? said : `${res.status}` };
}

const jsonInit = (method: string, body: unknown): RequestInit => ({
  method,
  headers: { "content-type": "application/json" },
  body: JSON.stringify(body),
});

/** Which account and which worker the stored token updates. */
type Place = { account: string; script: string };

async function readPlace(env: Env): Promise<Place | null> {
  const rows = await withDb(env, (db) =>
    db.prepare("SELECT key, value FROM settings WHERE key IN ('cloudflare.account', 'cloudflare.script')").all<{ key: string; value: string }>(),
  );
  const got = new Map((rows?.results ?? []).map((r) => [r.key, r.value]));
  const account = got.get("cloudflare.account");
  const script = got.get("cloudflare.script");
  return account && script ? { account, script } : null;
}

/** What this domain's worker is called on Cloudflare, as far as the domain
 *  says: a workers.dev address carries it, and a custom domain's is Doklin's
 *  own naming (`doklin-<domain with dashes>`, src/cloudPrompts.ts
 *  `resourceName`). The name the token is made for, before it is connected. */
function nameOf(host: string): { name: string; dev: boolean } {
  const dev = host.match(/^([a-z0-9-]+)\.[^.]+\.workers\.dev$/);
  return dev ? { name: dev[1], dev: true } : { name: `doklin-${host.replace(/\./g, "-")}`, dev: false };
}

/** The worker this domain is served by: a custom domain's is asked of
 *  Cloudflare too, which a token made for one worker may not be let ask. */
async function candidates(token: string, account: string, host: string): Promise<string[]> {
  const own = nameOf(host);
  if (own.dev) return [own.name];
  const found = await cloudflare(token, `/accounts/${account}/workers/domains?hostname=${encodeURIComponent(host)}`);
  const named = Array.isArray(found.result)
    ? (found.result as { hostname?: unknown; service?: unknown }[])
        .filter((d) => d.hostname === host && typeof d.service === "string")
        .map((d) => d.service as string)
    : [];
  return [...new Set([...named, own.name])];
}

/** What the superadmin pasted: the token, and the account when the paste
 *  names one. Cloudflare's page shows the token, and beneath it a command
 *  that tests it, `curl …/accounts/<account id>/tokens/verify -H
 *  "Authorization: Bearer <token>"`; either does, and so does the token
 *  with the account's id beside it. */
export function readPaste(text: string): { token: string; account: string | null } | null {
  const account = text.match(/\/accounts\/([0-9a-f]{32})\b/)?.[1] ?? text.match(/(?:^|\s)([0-9a-f]{32})(?=\s|$)/)?.[1] ?? null;
  const bearer = text.match(/Bearer\s+([A-Za-z0-9_-]{20,200})\b/)?.[1];
  if (bearer) return { token: bearer, account };
  const words = text.split(/[\s"']+/).filter((w) => /^[A-Za-z0-9_-]{20,200}$/.test(w) && w !== account);
  return words.length === 1 ? { token: words[0], account } : null;
}

/** Connect: find this worker with the pasted token, then keep the token as
 *  the worker's own secret. Answers a sentence when it cannot. */
async function connect(env: Env, host: string, paste: { token: string; account: string | null }): Promise<Place | string> {
  const { token } = paste;
  let ids: string[];
  if (paste.account) {
    ids = [paste.account];
  } else {
    // Which accounts the token reaches. Cloudflare may not say to a token
    // made for Workers alone: then the paste has to.
    const accounts = await cloudflare(token, "/accounts?per_page=50");
    if (accounts.status === 401 || accounts.status === 400) {
      return "Cloudflare didn't accept this token. Copy it again from Cloudflare — it is shown only once, so you may need a new one.";
    }
    if (accounts.status === 0 || accounts.status >= 500) {
      return `Cloudflare couldn't be asked about this token (${accounts.error ?? accounts.status}) — try again in a moment.`;
    }
    ids = Array.isArray(accounts.result)
      ? (accounts.result as { id?: unknown }[]).flatMap((a) => (typeof a.id === "string" && /^[0-9a-f]{32}$/.test(a.id) ? [a.id] : []))
      : [];
    if (ids.length === 0) {
      return "Cloudflare won't say which account this token is for. Paste the test command Cloudflare shows under the token instead — it names the account — or the token with the Account ID beside it.";
    }
  }
  let readable: Place | null = null;
  const tried = new Set<string>();
  for (const account of ids.slice(0, 10)) {
    for (const script of await candidates(token, account, host)) {
      tried.add(script);
      const settings = await cloudflare(token, `/accounts/${account}/workers/scripts/${encodeURIComponent(script)}/settings`);
      if (settings.status === 200) {
        readable = { account, script };
        break;
      }
    }
    if (readable) break;
  }
  if (!readable) {
    return `This token can't reach ${[...tried].join(" or ")}, the worker serving ${host}. Make it on the Cloudflare account that worker is on, for that worker, with Editor on Workers.`;
  }
  const put = await cloudflare(
    token,
    `/accounts/${readable.account}/workers/scripts/${encodeURIComponent(readable.script)}/secrets`,
    jsonInit("PUT", { name: "CLOUDFLARE_TOKEN", text: token, type: "secret_text" }),
  );
  if (put.status === 403 || put.status === 401) {
    return `This token can see the worker ${readable.script} but not change it. Make one with Editor on Workers, not a read-only role.`;
  }
  if (put.status !== 200 && put.status !== 201) {
    return `Cloudflare wouldn't keep the token on ${readable.script} (${put.error ?? put.status}) — try again in a moment.`;
  }
  const place = readable;
  const saved = await withDb(env, (db) =>
    db.batch([
      db.prepare("INSERT INTO settings (key, value) VALUES ('cloudflare.account', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").bind(place.account),
      db.prepare("INSERT INTO settings (key, value) VALUES ('cloudflare.script', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").bind(place.script),
    ]),
  );
  return saved === null ? "the domain's database isn't answering — try again in a moment" : place;
}

/* ---------- The update's state (D1 `worker_update`, `worker_update_files`) ---------- */

type Row = {
  tag: string;
  worker: number;
  phase: "files" | "staged" | "switched" | "failed";
  upload: string;
  done: string | null;
  release: string;
  staged: string | null;
  previous: string | null;
  by: string;
  at: number;
  error: string | null;
};

/** The release less its file list: what the stage and the switch need. */
type Kept = Omit<Release, "files"> & { manifest: Record<string, { hash: string; size: number }> };

/** The update's row: undefined when there has been none, null when the
 *  database can't say. */
async function readRow(env: Env): Promise<Row | null | undefined> {
  const got = await withDb(env, async (db) => ({ row: await db.prepare("SELECT * FROM worker_update WHERE id = 1").first<Row>() }));
  return got === null ? null : (got.row ?? undefined);
}

/** Whether an update is under way and Cloudflare still holds what it sent. */
const underWay = (row: Row | null | undefined, now: number): row is Row =>
  row != null && (row.phase === "files" || row.phase === "staged") && now - row.at < SESSION_MS;

/** What the apps show: this worker's version, whether it holds a token, its
 *  name on Cloudflare, the latest release (looked up at most hourly), and
 *  the update under way or the last one. */
async function status(env: Env, host: string, now: number): Promise<Response> {
  const [place, row, cached, moving] = await Promise.all([
    readPlace(env),
    readRow(env),
    withDb(env, (db) => db.prepare("SELECT value FROM settings WHERE key = 'release.latest'").first<string>("value")),
    withDb(env, (db) => listsLeft(env, db)),
  ]);
  if (row === null || moving === null) return noDatabase();
  let latest: { worker: number; tag: string; at: number } | null = null;
  try {
    latest = cached ? JSON.parse(cached) : null;
  } catch {
    latest = null;
  }
  if (!latest || now - latest.at > LATEST_MS) {
    const release = await latestRelease();
    if (typeof release !== "string") {
      latest = { worker: release.worker, tag: release.tag, at: now };
      const value = JSON.stringify(latest);
      await withDb(env, (db) =>
        db.prepare("INSERT INTO settings (key, value) VALUES ('release.latest', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").bind(value).run(),
      );
    }
  }
  let update: WorkerAnswer["update"] = null;
  if (row) {
    const counts = await withDb(env, (db) =>
      db.prepare("SELECT COUNT(*) AS files, COALESCE(SUM(sent), 0) AS sent FROM worker_update_files").first<{ files: number; sent: number }>(),
    );
    update = {
      // An update left mid-way past what Cloudflare keeps has stopped: the
      // next start begins it again.
      phase: row.phase === "switched" || row.phase === "failed" ? row.phase : underWay(row, now) ? row.phase : "stopped",
      worker: row.worker,
      tag: row.tag,
      files: counts?.files ?? 0,
      sent: counts?.sent ?? 0,
      by: row.by,
      at: row.at,
      error: row.error,
    };
  }
  const answer: WorkerAnswer = {
    version: WORKER_VERSION,
    connected: place !== null,
    script: place?.script ?? nameOf(host).name,
    latest: latest ? { worker: latest.worker, tag: latest.tag } : null,
    update,
    moving,
  };
  return json(answer);
}

/** The stored token, or why there is none to use. */
function tokenOf(env: Env, place: Place | null): string | Response {
  if (!place) return json({ error: "Connect Cloudflare first: this worker holds no token to update itself with." }, 409);
  // Cloudflare puts a new secret in place in a new deployment, which takes a
  // moment to reach every request.
  if (!env.CLOUDFLARE_TOKEN) return json({ error: "Cloudflare is still putting the token in place — try again in a minute." }, 503);
  return env.CLOUDFLARE_TOKEN;
}

/** Start an update to the latest release, or carry on with the one under
 *  way — or finish the last one, whose lists have not all moved yet. */
async function start(env: Env, memberId: string, now: number): Promise<Response> {
  const moving = await withDb(env, (db) => listsLeft(env, db));
  if (moving === null) return noDatabase();
  if (moving > 0) return json({ phase: "finish", left: moving });
  const place = await readPlace(env);
  const token = tokenOf(env, place);
  if (typeof token !== "string") return token;
  const row = await readRow(env);
  if (row === null) return noDatabase();
  if (underWay(row, now)) {
    if (row.phase === "staged") return json({ phase: "staged", worker: row.worker, tag: row.tag, header: overrideHeader(place!, row.staged!) });
    const left = await withDb(env, (db) => db.prepare("SELECT hash FROM worker_update_files WHERE sent = 0 ORDER BY hash").all<{ hash: string }>());
    if (left === null) return noDatabase();
    return json({ phase: "files", worker: row.worker, tag: row.tag, files: left.results.map((r) => r.hash) });
  }
  const release = await latestRelease();
  if (typeof release === "string") return json({ error: release }, 502);
  if (release.worker <= WORKER_VERSION) return json({ phase: "current", worker: WORKER_VERSION });

  const manifest: Kept["manifest"] = {};
  for (const f of release.files) manifest[f.path] = { hash: f.hash, size: f.size };
  const session = await cloudflare(
    token,
    `/accounts/${place!.account}/workers/scripts/${encodeURIComponent(place!.script)}/assets-upload-session`,
    jsonInit("POST", { manifest }),
  );
  const got = session.result as { jwt?: unknown; buckets?: unknown } | null;
  if (session.status !== 200 || typeof got?.jwt !== "string") return json({ error: cloudflareRefused("start sending the release's files", session) }, 502);
  const wanted = new Set(Array.isArray(got.buckets) ? (got.buckets as unknown[]).flat().filter((h): h is string => typeof h === "string") : []);
  const files = release.files.filter((f) => wanted.has(f.hash));
  const { files: _all, ...rest } = release;
  const kept: Kept = { ...rest, manifest };
  // With nothing to send, the session's token is already the one that says
  // every file is there.
  const done = files.length === 0 ? got.jwt : null;
  const written = await withDb(env, (db) =>
    db.batch([
      db.prepare("DELETE FROM worker_update_files"),
      db.prepare(
        `INSERT INTO worker_update (id, tag, worker, phase, upload, done, release, staged, previous, by, at, error)
         VALUES (1, ?, ?, 'files', ?, ?, ?, NULL, NULL, ?, ?, NULL)
         ON CONFLICT(id) DO UPDATE SET tag = excluded.tag, worker = excluded.worker, phase = 'files', upload = excluded.upload,
           done = excluded.done, release = excluded.release, staged = NULL, previous = NULL, by = excluded.by, at = excluded.at, error = NULL`,
      ).bind(release.tag, release.worker, got.jwt, done, JSON.stringify(kept), memberId, now),
      // One statement for every file, however many: each one a batch
      // holds costs CPU to prepare.
      db.prepare(
        `INSERT OR IGNORE INTO worker_update_files (hash, type, at, length, sent)
         SELECT json_extract(value, '$.hash'), json_extract(value, '$.type'), json_extract(value, '$.at'), json_extract(value, '$.length'), 0
           FROM json_each(?)`,
      ).bind(JSON.stringify(files.map(({ hash, type, at, length }) => ({ hash, type, at, length })))),
    ]),
  );
  if (written === null) return noDatabase();
  return json({ phase: "files", worker: release.worker, tag: release.tag, files: [...new Set(files.map((f) => f.hash))].sort() });
}

/** One file, from the release to Cloudflare. Its base64 comes off GitHub as
 *  one range of the release's web file and is piped into the upload as it
 *  arrives: the worker never reads it (Workers Free's 10 ms). */
async function sendFile(env: Env, hash: string, now: number): Promise<Response> {
  const row = await readRow(env);
  if (row === null) return noDatabase();
  if (!underWay(row, now) || row.phase !== "files") return json({ error: "No update is sending files now — start it again." }, 409);
  const place = await readPlace(env);
  const token = tokenOf(env, place);
  if (typeof token !== "string") return token;
  const found = await withDb(env, async (db) => ({
    file: await db.prepare("SELECT type, at, length, sent FROM worker_update_files WHERE hash = ?").bind(hash).first<{ type: string; at: number; length: number; sent: number }>(),
  }));
  if (found === null) return noDatabase();
  const { file } = found;
  if (!file) return json({ error: "That file isn't part of this update." }, 404);
  if (file.sent === 1) return left(env);

  let source: Response;
  try {
    source = await fetch(`${RELEASES}/download/${row.tag}/${WEB_ASSET}`, {
      headers: { range: `bytes=${file.at}-${file.at + file.length - 1}` },
    });
  } catch {
    return json({ error: "GitHub, where Doklin's releases are, couldn't be reached — try again in a moment." }, 502);
  }
  if (source.status !== 206 || !source.body || Number(source.headers.get("content-length")) !== file.length) {
    await source.body?.cancel();
    return json({ error: `GitHub didn't send that file of ${row.tag} (${source.status}) — try again in a moment.` }, 502);
  }
  // A multipart body of one part, written as it goes: Cloudflare's upload
  // takes base64, by the file's hash.
  const encoder = new TextEncoder();
  const boundary = `doklin${crypto.randomUUID().replace(/-/g, "")}`;
  const head = encoder.encode(
    `--${boundary}\r\nContent-Disposition: form-data; name="${hash}"; filename="${hash}"\r\nContent-Type: ${file.type}\r\n\r\n`,
  );
  const tail = encoder.encode(`\r\n--${boundary}--\r\n`);
  const body = new FixedLengthStream(head.length + file.length + tail.length);
  // The answer is not held up by the writing: Cloudflare may answer before
  // it read everything (a refusal), and then the rest is let go.
  const stop = new AbortController();
  const writing = (async () => {
    const w = body.writable.getWriter();
    await w.write(head);
    w.releaseLock();
    await source.body!.pipeTo(body.writable, { preventClose: true, signal: stop.signal });
    const end = body.writable.getWriter();
    await end.write(tail);
    await end.close();
  })();
  writing.catch(() => undefined);
  const sent = await cloudflare(row.upload, `/accounts/${place!.account}/workers/assets/upload?base64=true`, {
    method: "POST",
    headers: { "content-type": `multipart/form-data; boundary=${boundary}` },
    body: body.readable,
  });
  stop.abort();
  if (sent.status === 401 || sent.status === 403) {
    await fail(env, "Cloudflare no longer takes this update's files: it waited too long. Start it again.");
    return json({ error: "Cloudflare no longer takes this update's files: it waited too long. Start it again." }, 409);
  }
  if (sent.status !== 201 && sent.status !== 202) return json({ error: cloudflareRefused("take a file of the release", sent) }, 502);
  const completion = sent.status === 201 && typeof (sent.result as { jwt?: unknown } | null)?.jwt === "string" ? ((sent.result as { jwt: string }).jwt) : null;
  const marked = await withDb(env, (db) =>
    db.batch([
      db.prepare("UPDATE worker_update_files SET sent = 1 WHERE hash = ?").bind(hash),
      ...(completion ? [db.prepare("UPDATE worker_update SET done = ? WHERE id = 1").bind(completion)] : []),
    ]),
  );
  if (marked === null) return noDatabase();
  return left(env);
}

const left = async (env: Env): Promise<Response> => {
  const n = await withDb(env, (db) => db.prepare("SELECT COUNT(*) AS n FROM worker_update_files WHERE sent = 0").first<number>("n"));
  return n === null ? noDatabase() : json({ left: n });
};

/** The release's worker, uploaded as a version Cloudflare sends nobody to,
 *  beside the running one. */
async function stage(env: Env, now: number): Promise<Response> {
  const row = await readRow(env);
  if (row === null) return noDatabase();
  if (!underWay(row, now)) return json({ error: "No update is under way — start it again." }, 409);
  const place = await readPlace(env);
  const token = tokenOf(env, place);
  if (typeof token !== "string") return token;
  const at = `/accounts/${place!.account}/workers/scripts/${encodeURIComponent(place!.script)}`;
  if (row.phase === "staged") return json({ phase: "staged", worker: row.worker, tag: row.tag, header: overrideHeader(place!, row.staged!) });

  const kept = JSON.parse(row.release) as Kept;
  let done = row.done;
  if (!done) {
    const unsent = await withDb(env, (db) => db.prepare("SELECT COUNT(*) AS n FROM worker_update_files WHERE sent = 0").first<number>("n"));
    if (unsent === null) return noDatabase();
    if (unsent > 0) return json({ error: "Some of the release's files haven't reached Cloudflare yet — send them, then try again." }, 409);
    // Every file is there but the answer that said so was lost: Cloudflare
    // says it again to a session with nothing left to send.
    const again = await cloudflare(token, `${at}/assets-upload-session`, jsonInit("POST", { manifest: kept.manifest }));
    const got = again.result as { jwt?: unknown; buckets?: unknown } | null;
    const empty = Array.isArray(got?.buckets) && (got.buckets as unknown[]).flat().length === 0;
    if (again.status !== 200 || typeof got?.jwt !== "string" || !empty) {
      return json({ error: "Some of the release's files haven't reached Cloudflare yet — send them, then try again." }, 409);
    }
    done = got.jwt;
  }

  const deployments = await cloudflare(token, `${at}/deployments`);
  const running = currentVersion(deployments.result);
  if (!running) return json({ error: cloudflareRefused("say which version is running", deployments) }, 502);

  let code: Response;
  try {
    code = await fetch(`${RELEASES}/download/${row.tag}/${WORKER_ASSET}`);
  } catch {
    return json({ error: "GitHub, where Doklin's releases are, couldn't be reached — try again in a moment." }, 502);
  }
  if (!code.ok) return json({ error: `GitHub answered ${code.status} for the worker of ${row.tag} — try again in a moment.` }, 502);
  const form = new FormData();
  const metadata = {
    main_module: WORKER_ASSET,
    compatibility_date: kept.compatibilityDate,
    bindings: kept.bindings,
    keep_bindings: KEPT,
    assets: { jwt: done, config: { _headers: kept.headers } },
    annotations: { "workers/message": `Doklin ${row.tag}`, "workers/tag": row.tag },
  };
  form.append("metadata", new Blob([JSON.stringify(metadata)], { type: "application/json" }));
  form.append(WORKER_ASSET, new File([await code.blob()], WORKER_ASSET, { type: "application/javascript+module" }));
  const uploaded = await cloudflare(token, `${at}/versions`, { method: "POST", body: form });
  const id = (uploaded.result as { id?: unknown } | null)?.id;
  if (uploaded.status !== 200 || typeof id !== "string" || !VERSION_ID_RE.test(id)) {
    return json({ error: cloudflareRefused(`take the worker of ${row.tag}`, uploaded) }, 502);
  }

  // The daily sweep's schedule is the script's, not a version's: set only
  // when a release changes it.
  const schedules = await cloudflare(token, `${at}/schedules`);
  const now_ = ((schedules.result as { schedules?: { cron?: unknown }[] } | null)?.schedules ?? []).map((s) => s.cron).filter((c) => typeof c === "string");
  if (schedules.status !== 200) return json({ error: cloudflareRefused("say when the daily sweep runs", schedules) }, 502);
  if (JSON.stringify([...now_].sort()) !== JSON.stringify([...kept.crons].sort())) {
    const set = await cloudflare(token, `${at}/schedules`, jsonInit("PUT", kept.crons.map((cron) => ({ cron }))));
    if (set.status !== 200) return json({ error: cloudflareRefused("change when the daily sweep runs", set) }, 502);
  }

  const staged = await deploy(token, at, [
    { version_id: running, percentage: 100 },
    { version_id: id, percentage: 0 },
  ]);
  if (staged) return json({ error: staged }, 502);
  const saved = await withDb(env, (db) =>
    db.prepare("UPDATE worker_update SET phase = 'staged', done = ?, staged = ?, previous = ? WHERE id = 1").bind(done, id, running).run(),
  );
  if (saved === null) return noDatabase();
  return json({ phase: "staged", worker: row.worker, tag: row.tag, header: overrideHeader(place!, id) });
}

/** The update's last step: one section's file list into D1. Never while an
 *  update is under way — that is a version staged beside the one that
 *  serves, which still writes the manifests. */
async function finish(env: Env, now: number): Promise<Response> {
  const row = await readRow(env);
  if (row === null) return noDatabase();
  if (underWay(row, now)) return json({ error: "The new worker isn't serving everyone yet: the file lists move once it is." }, 409);
  const moved = await withDb(env, (db) => moveNext(env, db));
  if (moved === null) return noDatabase();
  return "error" in moved ? json(moved, 409) : json(moved);
}

/** Everyone to the staged version, or — when the client found it would not
 *  do — nobody, and the update failed with why. */
async function switchTo(env: Env, host: string, body: Record<string, unknown>, now: number): Promise<Response> {
  const row = await readRow(env);
  if (row === null) return noDatabase();
  // A switch whose answer was lost is asked again: it is done.
  if (row?.phase === "switched" && body.ok === true) return status(env, host, now);
  if (!underWay(row, now) || row.phase !== "staged" || !row.staged || !row.previous) {
    return json({ error: "No new worker is waiting — start the update again." }, 409);
  }
  const place = await readPlace(env);
  const token = tokenOf(env, place);
  if (typeof token !== "string") return token;
  const at = `/accounts/${place!.account}/workers/scripts/${encodeURIComponent(place!.script)}`;
  if (body.ok === true) {
    const moved = await deploy(token, at, [{ version_id: row.staged, percentage: 100 }]);
    if (moved) return json({ error: moved }, 502);
    await withDb(env, (db) => db.prepare("UPDATE worker_update SET phase = 'switched', at = ? WHERE id = 1").bind(now).run());
    return status(env, host, now);
  }
  const why =
    typeof body.why === "string" && body.why.length > 0 && body.why.length <= 300
      ? body.why
      : `The worker of ${row.tag} didn't answer as it should, so ${WORKER_VERSION} stays.`;
  const back = await deploy(token, at, [{ version_id: row.previous, percentage: 100 }]);
  await fail(env, why);
  if (back) return json({ error: back }, 502);
  return status(env, host, now);
}

const fail = (env: Env, why: string): Promise<unknown> =>
  withDb(env, (db) => db.prepare("UPDATE worker_update SET phase = 'failed', error = ? WHERE id = 1").bind(why).run());

/** A deployment of these versions: null, or a sentence when Cloudflare refused. */
async function deploy(token: string, at: string, versions: { version_id: string; percentage: number }[]): Promise<string | null> {
  const r = await cloudflare(token, `${at}/deployments`, jsonInit("POST", { strategy: "percentage", versions }));
  return r.status === 200 ? null : cloudflareRefused("switch the worker's version", r);
}

/** The version most of the worker's traffic goes to, from its deployments. */
function currentVersion(result: unknown): string | null {
  const latest = (result as { deployments?: { versions?: { version_id?: unknown; percentage?: unknown }[] }[] } | null)?.deployments?.[0];
  const best = [...(latest?.versions ?? [])].sort((a, b) => Number(b.percentage) - Number(a.percentage))[0];
  return typeof best?.version_id === "string" ? best.version_id : null;
}

/** What reaches a version nobody is sent to: `<worker>="<version id>"`. */
const overrideHeader = (place: Place, version: string): string => `${place.script}="${version}"`;

const cloudflareRefused = (what: string, a: Answer): string =>
  `Cloudflare wouldn't ${what} (${a.error ?? a.status}). Nothing changed — try the update again.`;

const noDatabase = (): Response => json({ error: "the domain's database isn't answering — try again in a moment" }, 503);

/** `/api/worker…`, for a caller `workspace.manage` lets in (api.ts). */
export async function handleWorker(request: Request, env: Env, url: URL, parts: readonly string[], memberId: string): Promise<Response> {
  const now = Date.now();
  const host = url.host;
  const path = parts.slice(2).join("/");
  const method = request.method;
  if (path === "" && method === "GET") return status(env, host, now);
  if (path === "cloudflare" && method === "PUT") {
    const body = await readJsonObject(request);
    const paste = typeof body?.paste === "string" && body.paste.length <= 4000 ? readPaste(body.paste) : null;
    if (!paste) return json({ error: "That isn't a Cloudflare API token: copy the whole token Cloudflare showed." }, 400);
    const place = await connect(env, host, paste);
    if (typeof place === "string") return json({ error: place }, 422);
    return status(env, host, now);
  }
  if (path === "update" && method === "POST") return start(env, memberId, now);
  if (path === "update/file" && method === "POST") {
    const body = await readJsonObject(request);
    const hash = typeof body?.hash === "string" && ASSET_HASH_RE.test(body.hash) ? body.hash : null;
    if (!hash) return json({ error: "hash must be one of the update's files" }, 400);
    return sendFile(env, hash, now);
  }
  if (path === "update/stage" && method === "POST") return stage(env, now);
  if (path === "update/switch" && method === "POST") {
    const body = await readJsonObject(request);
    if (!body || typeof body.ok !== "boolean") return json({ error: "ok must be true or false" }, 400);
    return switchTo(env, host, body, now);
  }
  if (path === "update/finish" && method === "POST") return finish(env, now);
  return json({ error: "not found" }, 404);
}
