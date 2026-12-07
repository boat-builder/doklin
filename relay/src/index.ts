// Doklin's push relay — one Cloudflare Worker at push.doklin.cc.
//
// A workspace's own worker cannot reach a phone whose app is closed: Apple
// takes a notification for an app only from whoever holds that app's push
// key, and that is Doklin's, here. So a workspace's worker seals each
// notification for the device it is going to and hands it over, and this
// passes it to Apple as it came (apns.ts).
//
//   POST /v1/push   {pushes: [{to, env, kind, id, sealed, key}]} → {results: ["sent" | "gone" |
//                   "later" | "refused"]}, one for each, in order. 40 a request at most
//   GET  /          a line saying what this is, and which of Apple's services it has a key for
//
// What it holds: the key. What it keeps: the token made from it (signer.ts)
// and nothing else — no list of devices, of workspaces or of what was sent,
// and nothing here is logged. What it sees of a notification: the device's
// address, which kind it is (or that it is word of something read), and
// bytes it has no key to.
//
// Anybody may ask: a workspace is its admin's own worker, on a domain this
// relay has never heard of, so there is nobody to tell apart. An address is
// only known to the workspaces its device signed up with, and all one of
// them can have shown there is the line apns.ts fixes. `DEVICE_RATE` is how
// often.

import { MOST, readPushes, requestFor, resultOf, tokenRanOut, type Environment, type Push, type Result } from "./apns";
import type { Env } from "./env";

export { Signer } from "./signer";

/** The most a request's body is: `MOST` notifications of Apple's 4096 bytes
 *  each, and what names them. */
const MOST_BODY = MOST * 6000;

/** How long Apple is given to answer one. */
const APPLE_WAIT = 10_000;

const json = (data: unknown, status = 200): Response =>
  new Response(JSON.stringify(data), { status, headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" } });

/** The tokens of one request: each of Apple's services asked once, and once
 *  more when Apple says the token it was shown has run out. */
class Tokens {
  private held = new Map<Environment, Promise<string | null>>();
  private renewed = new Set<Environment>();

  constructor(private env: Env) {}

  private ask(env: Environment, not?: string): Promise<string | null> {
    const signer = this.env.SIGNER.get(this.env.SIGNER.idFromName("apple"));
    // An object that cannot be reached is a notification not sent now.
    return signer.token(env, not).catch(() => null);
  }

  of(env: Environment): Promise<string | null> {
    const held = this.held.get(env) ?? this.ask(env);
    this.held.set(env, held);
    return held;
  }

  /** Another, in place of the one that ran out; null when this request has been given one already. */
  after(env: Environment, ranOut: string): Promise<string | null> {
    if (this.renewed.has(env)) return this.of(env).then((token) => (token === ranOut ? null : token));
    this.renewed.add(env);
    const next = this.ask(env, ranOut);
    this.held.set(env, next);
    return next;
  }
}

/** Hand one to Apple, and say what became of it. */
async function send(env: Env, tokens: Tokens, push: Push): Promise<Result> {
  // One device is sent only so much, whoever asks. A limiter that cannot
  // answer stops nobody.
  const under = env.DEVICE_RATE ? await env.DEVICE_RATE.limit({ key: push.to }).then((o) => o.success, () => true) : true;
  if (!under) return "later";

  let token = await tokens.of(push.env);
  for (let attempt = 0; token !== null && attempt < 2; attempt += 1) {
    let status: number;
    let reason: string;
    try {
      const { url, init } = requestFor(push, token, Date.now());
      const res = await fetch(url, { ...init, signal: AbortSignal.timeout(APPLE_WAIT) });
      status = res.status;
      const said = status === 200 ? null : ((await res.json().catch(() => null)) as { reason?: unknown } | null);
      reason = typeof said?.reason === "string" ? said.reason : "";
      if (status === 200) await res.body?.cancel();
    } catch {
      return "later";
    }
    if (!tokenRanOut(status, reason)) {
      // The relay's own trouble, said where its keeper reads it, with
      // nothing of whose notification it was.
      if (status === 403) console.error(`Apple refused the relay's ${push.env} token: ${reason}`);
      return resultOf(status, reason);
    }
    token = await tokens.after(push.env, token);
  }
  return "later";
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);

    if (url.pathname === "/") {
      if (request.method !== "GET" && request.method !== "HEAD") return json({ error: "method not allowed" }, 405);
      const has = (key?: string, id?: string): string => (key && id ? "yes" : "no");
      return new Response(
        "Doklin's push relay: it passes sealed notifications from a workspace's own worker to Apple. https://doklin.cc\n" +
          `Apple keys: production ${has(env.APNS_KEY, env.APNS_KEY_ID)}, sandbox ${has(env.APNS_SANDBOX_KEY, env.APNS_SANDBOX_KEY_ID)}.\n`,
        { headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" } },
      );
    }

    if (url.pathname !== "/v1/push") return json({ error: "not found" }, 404);
    if (request.method !== "POST") return json({ error: "method not allowed" }, 405);

    const text = await request.text();
    if (text.length > MOST_BODY) return json({ error: `a request is ${MOST} notifications at most` }, 413);
    let body: unknown;
    try {
      body = JSON.parse(text);
    } catch {
      return json({ error: "invalid json body" }, 400);
    }
    const pushes = readPushes(body);
    if (typeof pushes === "string") return json({ error: pushes }, 400);

    const tokens = new Tokens(env);
    const results = await Promise.all(pushes.map((push) => send(env, tokens, push)));
    return json({ results });
  },
} satisfies ExportedHandler<Env>;
