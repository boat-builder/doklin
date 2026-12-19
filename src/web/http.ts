// The browser version's one way to the worker: every request it makes is
// made here, and nothing outside src/web/ fetches at all (eslint holds it).
//
// The sign-in is a cookie this script cannot read (cloud-worker/src/auth.ts):
// the browser sends it on a request to the page's own origin, and the worker
// counts it only on such a request. So nothing here holds a credential, and
// every address is a path on this origin.
//
// Every request is counted, per UTC day, the way a Mac counts its own
// (engine/src/cloud/pace.rs): the domain's worker runs on an account whose
// requests are capped a day, and a request it refuses has been counted
// already.
//
// So is every request Cloudflare cut off before the worker could answer (on
// Workers Free, past 10 ms of CPU), and the domain is told (`x-doklin-cut`),
// for the Cloud panel. One that is safe to send twice — a read, and the
// changes the worker answers sent again as it answered them once (`again`) —
// is sent again after a pause, three times at most, saying so
// (`x-doklin-again: 1`), as doklin does (cli/src/http.rs).
//
// Every request also says which release this page is (`x-doklin-client`,
// cloud-worker/src/clients.ts: change both). The page is the worker's own, so
// a worker of another release refuses it with a 410: this tab was open
// across an update of the domain, and a reload brings the page it serves now.

import { version as RELEASE } from "../../package.json";

/** Where this browser keeps its device id: what presence, leases and the
 *  Devices list know it by. One per browser, shared by its tabs. */
const DEVICE_KEY = "doklin:web:device";
/** Today's requests and this week's cut-offs: `{ day, sent, told, cut }`.
 *  Shared by this browser's tabs. */
const USED_KEY = "doklin:web:used";
/** How often a request carries the count (`x-doklin-used`): `REPORT_EVERY_MS`, pace.rs. */
const REPORT_EVERY_MS = 15 * 60 * 1000;
const DAY_MS = 86_400_000;
/** How many UTC days of cut-offs are kept and reported: today and the six
 *  before (`CUT_OFF_DAYS`, cloud-worker/src/limits.ts). Change all. */
const CUT_OFF_DAYS = 7;
/** The pauses before a request Cloudflare cut off is sent again
 *  (`CUT_OFF_PAUSES`, cli/src/http.rs). */
const CUT_OFF_PAUSES_MS = [1000, 2000, 4000];

const randomHex = (bytes: number): string =>
  Array.from(crypto.getRandomValues(new Uint8Array(bytes)), (b) => b.toString(16).padStart(2, "0")).join("");

const stored = (key: string): string | null => {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
};
const store = (key: string, value: string): void => {
  try {
    localStorage.setItem(key, value);
  } catch {
    // A browser that keeps nothing still works: it is a new device each load.
  }
};

/** This browser's device id (`ID_RE`, cloud-worker/src/layout.ts), made on first use. */
export function deviceId(): string {
  const kept = stored(DEVICE_KEY);
  if (kept && /^[a-z0-9][a-z0-9_-]{2,63}$/.test(kept)) return kept;
  const made = `d-${randomHex(8)}`;
  store(DEVICE_KEY, made);
  return made;
}

/** What this browser is called wherever a device is named — Devices, who is
 *  here, who holds a document: "Chrome on Windows". */
export function deviceName(): string {
  const ua = navigator.userAgent;
  const browser = /Edg\//.test(ua)
    ? "Edge"
    : /Firefox\//.test(ua)
      ? "Firefox"
      : /Chrome\//.test(ua)
        ? "Chrome"
        : /Safari\//.test(ua)
          ? "Safari"
          : "A browser";
  const system = /Windows/.test(ua)
    ? "Windows"
    : /Macintosh|Mac OS X/.test(ua)
      ? "a Mac"
      : /CrOS/.test(ua)
        ? "a Chromebook"
        : /Linux/.test(ua)
          ? "Linux"
          : null;
  return system ? `${browser} on ${system}` : browser;
}

/** `cut` is this browser's requests Cloudflare cut off, by UTC day: the
 *  last week's, kept across days. */
type Used = { day: number; sent: number; told: number; cut: Record<string, number> };

function readUsed(now: number): Used {
  const day = Math.floor(now / DAY_MS);
  let u: Partial<Used> | null = null;
  try {
    u = JSON.parse(stored(USED_KEY) ?? "null") as Partial<Used> | null;
  } catch {
    // unreadable: the day starts over
  }
  const cut: Record<string, number> = {};
  for (const [d, n] of Object.entries(u?.cut ?? {})) {
    const at = Number(d);
    if (Number.isInteger(at) && at <= day && at + CUT_OFF_DAYS > day && Number.isInteger(n) && n > 0) cut[d] = n;
  }
  if (u && u.day === day && typeof u.sent === "number" && typeof u.told === "number") {
    return { day, sent: u.sent, told: u.told, cut };
  }
  return { day, sent: 0, told: 0, cut };
}

/** One more of this browser's requests cut off by Cloudflare. The next
 *  request says so at once, not in 15 minutes. */
function countCutOff(now: number): void {
  const used = readUsed(now);
  used.cut[used.day] = (used.cut[used.day] ?? 0) + 1;
  used.told = 0;
  store(USED_KEY, JSON.stringify(used));
}

/** This browser's requests to the domain today (UTC day). */
export const usedToday = (now = Date.now()): number => readUsed(now).sent;

/** The next 00:00 UTC, when the day's limits start over. */
export const nextDay = (now = Date.now()): number => (Math.floor(now / DAY_MS) + 1) * DAY_MS;

/** A request the domain refused: its status and its sentence. */
export class Refused extends Error {
  constructor(
    readonly status: number,
    message: string,
    readonly body: Record<string, unknown>,
    /** How long the domain asked this device to wait, in seconds (a `429`). */
    readonly retryAfter: number | null,
    /** Cloudflare's own page for an account past its day's requests: nothing
     *  on the domain answers until 00:00 UTC. */
    readonly dailyLimit: boolean,
    /** Cloudflare's own page for a request it cut off before the worker
     *  answered: nothing is wrong with the domain, and asking again later
     *  is answered. */
    readonly cutOff: boolean = false,
  ) {
    super(message);
    this.name = "Refused";
  }
}

/** The domain did not answer at all: no network, or no domain. */
export class Unreachable extends Error {
  constructor() {
    super("The workspace's domain isn't answering.");
    this.name = "Unreachable";
  }
}

let signedOut: () => void = () => {};
/** What happens when the worker says this browser is not signed in any more. */
export function onSignedOut(cb: () => void): void {
  signedOut = cb;
}

let outdated: () => void = () => {};
/** What happens when the worker says this page is of another release than
 *  its own: a request it answered `410`. */
export function onOutdated(cb: () => void): void {
  outdated = cb;
}

export type Ask = {
  body?: unknown;
  headers?: Record<string, string>;
  /** The request is to outlive the page that made it: one sent as the tab
   *  goes. A browser carries 64 KB of these at a time (`KEEPALIVE_BYTES`). */
  keepalive?: boolean;
  /** Sent twice, the worker answers it as it answered it once — a save, a
   *  move, a delete (cloud-worker/README.md, *Sent again*) — so one
   *  Cloudflare cut off is sent again. A read always is. */
  again?: boolean;
  /** Whether the request says which release this page is: all but one
   *  asking a worker about itself (worker.ts), which may be of another. */
  sayRelease?: boolean;
};

/** How much a request that outlives its page may carry: the browsers' limit
 *  is 64 KiB for all of a page's at once, headers aside. */
export const KEEPALIVE_BYTES = 60_000;

/** How many times Cloudflare cut a request off, by the answer it last gave,
 *  and whether it was one sent again: what its refusal says. */
const cutShort = new WeakMap<Response, { times: number; again: boolean }>();

/** Whether a page names this error code: the number on its own ("error
 *  code: 1102", "Error 1102"), not digits inside another, such as the page's
 *  Ray ID. The engine and doklin know Cloudflare's pages the same way
 *  (`names_code`, engine/src/cloud/remote.rs and cli/src/http.rs). Change
 *  all three. */
const namesCode = (text: string, code: string): boolean =>
  new RegExp(`(^|[^0-9A-Za-z])${code}($|[^0-9A-Za-z])`).test(text);

/** The worker's own answer, when the text is one: a JSON object. */
function workerAnswer(text: string): Record<string, unknown> | null {
  try {
    const parsed: unknown = JSON.parse(text);
    if (parsed !== null && typeof parsed === "object" && !Array.isArray(parsed)) return parsed as Record<string, unknown>;
  } catch {
    // not the worker's own answer
  }
  return null;
}

/** Whether a refusal is Cloudflare's page for a request it cut off (error
 *  1102). Its status is not documented, so it is known by what it says. */
async function isCutOff(res: Response): Promise<boolean> {
  if (res.ok || res.status === 304) return false;
  const text = await res
    .clone()
    .text()
    .catch(() => "");
  return workerAnswer(text) === null && namesCode(text, "1102");
}

const pause = (ms: number) => new Promise<void>((done) => setTimeout(done, ms));

/** One request to the worker. The answer is returned whatever its status;
 *  `Unreachable` is thrown when there is none. One Cloudflare cut off is
 *  counted, and sent again after a pause when it is safe to (`Ask.again`). */
export async function send(method: string, path: string, ask: Ask = {}): Promise<Response> {
  const again = !ask.keepalive && (ask.again ?? (method === "GET" || method === "HEAD"));
  for (let times = 1; ; times++) {
    const res = await sendOnce(method, path, ask, times > 1);
    if (!(await isCutOff(res))) return res;
    countCutOff(Date.now());
    const wait = CUT_OFF_PAUSES_MS[times - 1];
    if (!again || wait === undefined) {
      cutShort.set(res, { times, again });
      return res;
    }
    await pause(wait);
  }
}

/** One request counted against the day, and the headers it carries: who
 *  this browser is, which release, and now and then the count itself. */
function counted(ask: Pick<Ask, "headers" | "sayRelease">, again: boolean): Record<string, string> {
  const now = Date.now();
  const used = readUsed(now);
  used.sent += 1;
  const headers: Record<string, string> = {
    "x-doklin-device": deviceId(),
    ...(ask.sayRelease === false ? {} : { "x-doklin-client": `web/${RELEASE}` }),
    ...ask.headers,
    ...(again ? { "x-doklin-again": "1" } : {}),
  };
  if (now - used.told >= REPORT_EVERY_MS) {
    headers["x-doklin-used"] = String(used.sent);
    const cut = Object.entries(used.cut).map(([day, n]) => `${day}:${n}`);
    if (cut.length > 0) headers["x-doklin-cut"] = cut.join(",");
    used.told = now;
  }
  store(USED_KEY, JSON.stringify(used));
  return headers;
}

/** `again`: sent again after a cut-off, which the worker is told — only
 *  then is it answered by what the try before may have done. */
async function sendOnce(method: string, path: string, ask: Ask, again: boolean): Promise<Response> {
  const headers = counted(ask, again);
  if (ask.body !== undefined) headers["content-type"] = "application/json";
  let res: Response;
  try {
    res = await fetch(path, {
      method,
      headers,
      body: ask.body === undefined ? undefined : JSON.stringify(ask.body),
      keepalive: ask.keepalive === true,
      // Never another origin's answer, and never a redirect followed there.
      mode: "same-origin",
      credentials: "same-origin",
      redirect: "error",
    });
  } catch {
    throw new Unreachable();
  }
  if (res.status === 410) outdated();
  return res;
}

/** A refusal, read as the engine reads one (`status_of`,
 *  engine/src/cloud/remote.rs): the worker's own sentence where the answer
 *  carries one. Cloudflare answers for an account past its daily requests
 *  before the worker runs, and for a request it cut off, with pages of its
 *  own whose statuses are not documented, so those are known by what they
 *  say (`namesCode`). */
async function refusalOf(res: Response): Promise<Refused> {
  const text = await res.text().catch(() => "");
  const body = workerAnswer(text);
  const dailyLimit = body === null && namesCode(text, "1027");
  const cutOff = !dailyLimit && body === null && namesCode(text, "1102");
  const cut = cutShort.get(res) ?? { times: 1, again: false };
  const said = dailyLimit
    ? "Cloudflare’s requests for today are used up."
    : cutOff
      ? cut.again
        ? `Cloudflare cut this request off ${cut.times} times in a row. It may have gone through: look before you try again.`
        : "Cloudflare cut this request off before the domain could answer. It may have gone through: look before you try again."
      : typeof body?.error === "string"
        ? body.error
        : `The domain answered ${res.status}.`;
  const wait = Number(res.headers.get("retry-after")?.trim());
  return new Refused(
    res.status,
    said.charAt(0).toUpperCase() + said.slice(1),
    body ?? {},
    Number.isFinite(wait) && wait > 0 ? wait : null,
    dailyLimit,
    cutOff,
  );
}

/** One request whose answer has to be a success. A `401` after sign-in means
 *  the sign-in ended somewhere else (signed out from Devices, access taken
 *  away): the app is told, and the refusal is still thrown. */
export async function ask(method: string, path: string, opts: Ask = {}): Promise<Response> {
  const res = await send(method, path, opts);
  if (res.ok || res.status === 304) return res;
  const refused = await refusalOf(res);
  if (res.status === 401) signedOut();
  throw refused;
}

/** The same, read as JSON. */
export async function askJson<T>(method: string, path: string, opts: Ask = {}): Promise<T> {
  return (await (await ask(method, path, opts)).json()) as T;
}

/** A refusal made of an answer already in hand. */
export const refused = refusalOf;

/** Bytes sent as a request's body, told as they leave (`sent`, the bytes so
 *  far): a Drive upload's part. A browser tells how far a body has gone
 *  only to an `XMLHttpRequest`, so this is one. Answers as `ask` does,
 *  throwing the refusal; `signal` drops it, throwing an `AbortError`. */
export function sendBytes(
  method: string,
  path: string,
  body: Blob,
  opts: { sent?: (bytes: number) => void; signal?: AbortSignal } = {},
): Promise<Record<string, unknown>> {
  return new Promise((done, failed) => {
    if (opts.signal?.aborted) return failed(new DOMException("Dropped.", "AbortError"));
    const xhr = new XMLHttpRequest();
    xhr.open(method, path);
    for (const [name, value] of Object.entries(counted({}, false))) xhr.setRequestHeader(name, value);
    xhr.setRequestHeader("content-type", "application/octet-stream");
    xhr.upload.onprogress = (e) => opts.sent?.(e.loaded);
    const abort = () => xhr.abort();
    opts.signal?.addEventListener("abort", abort, { once: true });
    xhr.onabort = () => failed(new DOMException("Dropped.", "AbortError"));
    xhr.onerror = () => failed(new Unreachable());
    xhr.onload = () => {
      opts.signal?.removeEventListener("abort", abort);
      const res = new Response([204, 205, 304].includes(xhr.status) ? null : xhr.responseText, { status: xhr.status, headers: { "content-type": "application/json" } });
      if (xhr.status === 410) outdated();
      if (res.ok) {
        res.json().then((json) => done((json ?? {}) as Record<string, unknown>), () => done({}));
        return;
      }
      void refusalOf(res).then((refused) => {
        if (xhr.status === 401) signedOut();
        failed(refused);
      });
    };
    xhr.send(body);
  });
}
