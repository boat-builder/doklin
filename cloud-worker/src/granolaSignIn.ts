// Signing in to Granola: OAuth 2.1 with PKCE, as its MCP server asks for it
// (https://mcp.granola.ai/.well-known/oauth-protected-resource names the
// server that does it).
//
//   POST /api/integrations/granola/sign-in     → {url}: Granola's page, for the app to open in a
//                                              browser. The person signs in and allows it there
//   GET  /api/integrations/granola/signed-in   NO BEARER — Granola's page sends the browser back
//                                              here, with ?code&state or ?error&state
//   POST the same                              NO BEARER — the button of the page that GET answers:
//                                              the connection is made
//
// The browser that comes back need not be the app's, nor signed in here, so
// nothing about it says who it is. What says whose connection this is is
// `state`: 256 bits, made for one person, good once and for a quarter of an
// hour, held only as its hash. And whoever is at the browser is told whose
// Doklin their meetings would go to, and says yes to that, before anything is
// connected: a link somebody else started and sent on would otherwise be
// enough to read the meetings of whoever signs in through it.
//
// The worker registers itself at Granola anew for each sign-in, since a
// registration kept here could be gone there, which only the person at the
// browser would be told.
//
// What comes of it is a pair of tokens. The one that opens the account lasts
// a while; the other is traded for the next pair, and is good once. They are
// the connection's `key`, sealed.

import { randomHex, sha256Hex } from "./crypto";
import { MCP } from "./granola";
import { SIGN_IN_RE } from "./layout";
import { escapeHtml } from "./http";
import { oneLineOf } from "./outsideText";
import { shell } from "./static";

const AUTH = "https://mcp-auth.granola.ai";
const PATIENCE_MS = 15_000;
/** To read meetings, and to go on doing so. */
const SCOPE = "mcp offline_access";
/** How long somebody has, from the app to the page that says yes. */
export const SIGN_IN_MS = 15 * 60 * 1000;
/** A token this close to its end is not used any more. */
const NEARLY_MS = 60_000;

/** What opens an account signed in to: the client it was given to, and its
 *  tokens, `access` good until `until`. */
export type Tokens = { client: string; access: string; refresh: string; until: number };

/** What a sign-in on its way keeps, sealed: who asked, and what only they
 *  know. */
export type Begun = { client: string; verifier: string };

export const callbackOf = (origin: string): string => `${origin}/api/integrations/granola/signed-in`;

const base64Url = (bytes: Uint8Array): string => btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const objectOf = (v: unknown): Record<string, unknown> => (v !== null && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {});
const textOf = (v: unknown): string => (typeof v === "string" ? v : "");

/* ---------- What Granola is asked ---------- */

type Answer = { status: number; said: Record<string, unknown> };

async function ask(path: string, init: RequestInit): Promise<Answer | null> {
  try {
    const res = await fetch(`${AUTH}${path}`, { ...init, signal: AbortSignal.timeout(PATIENCE_MS) });
    const body = await res.text();
    let said: unknown = null;
    try {
      said = JSON.parse(body);
    } catch {
      // nothing it says in words is used
    }
    return { status: res.status, said: objectOf(said) };
  } catch {
    return null;
  }
}

/** A sign-in begun: the page to open, what comes back with it, and what is
 *  kept until then. Null when Granola can't be reached. */
export async function begin(origin: string): Promise<{ url: string; state: string; begun: Begun } | null> {
  const back = callbackOf(origin);
  const registered = await ask("/oauth2/register", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      client_name: "Doklin",
      redirect_uris: [back],
      grant_types: ["authorization_code", "refresh_token"],
      response_types: ["code"],
      token_endpoint_auth_method: "none",
    }),
  });
  const client = textOf(registered?.said.client_id);
  if (client === "") return null;
  const [state, verifier] = [randomHex(32), randomHex(32)];
  const challenge = base64Url(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier))));
  const url = new URL(`${AUTH}/oauth2/authorize`);
  url.search = new URLSearchParams({
    response_type: "code",
    client_id: client,
    redirect_uri: back,
    scope: SCOPE,
    state,
    code_challenge: challenge,
    code_challenge_method: "S256",
    resource: MCP,
  }).toString();
  return { url: url.href, state, begun: { client, verifier } };
}

async function tokens(client: string, form: Record<string, string>, before: string): Promise<Tokens | "key" | "down"> {
  const answer = await ask("/oauth2/token", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded", accept: "application/json" },
    body: new URLSearchParams({ client_id: client, resource: MCP, ...form }).toString(),
  });
  if (answer === null || answer.status === 429 || answer.status >= 500) return "down";
  const access = textOf(answer.said.access_token);
  if (answer.status !== 200 || access === "") return "key";
  const lasts = Number(answer.said.expires_in);
  return {
    client,
    access,
    refresh: textOf(answer.said.refresh_token) || before,
    until: Date.now() + (Number.isFinite(lasts) && lasts > 0 ? lasts : 300) * 1000,
  };
}

/** What the code a browser came back with is worth. */
export const finish = (origin: string, begun: Begun, code: string): Promise<Tokens | "key" | "down"> =>
  tokens(begun.client, { grant_type: "authorization_code", code, redirect_uri: callbackOf(origin), code_verifier: begun.verifier }, "");

/** Whether `t` still opens the account. */
export const goodFor = (t: Tokens, now: number): boolean => t.until - NEARLY_MS > now;

/** The next pair. `key`: Granola takes the old one no longer, and its person
 *  signs in again. */
export const renew = (t: Tokens): Promise<Tokens | "key" | "down"> =>
  t.refresh === "" ? Promise.resolve("key") : tokens(t.client, { grant_type: "refresh_token", refresh_token: t.refresh }, t.refresh);

/** Granola told that the tokens are not to be taken any more. */
export async function giveUp(t: Tokens): Promise<void> {
  await ask("/oauth2/revoke", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ client_id: t.client, token: t.refresh || t.access }).toString(),
  });
}

/** Tokens as they are kept, read back. */
export function tokensIn(kept: string | null): Tokens | null {
  try {
    const { client, access, refresh, until } = objectOf(JSON.parse(kept ?? ""));
    return typeof client === "string" && typeof access === "string" && typeof refresh === "string" && typeof until === "number" ? { client, access, refresh, until } : null;
  } catch {
    return null;
  }
}

/* ---------- The page the browser comes back to ---------- */

/** What a browser came back with: the sign-in it is about, and the code, or
 *  none when its person said no there. */
export type Back = { state: string; code: string };

/** Null for what Granola's page never sends. */
export function backIn(params: { get(name: string): unknown }): Back | null {
  const [state, code, from] = ["state", "code", "iss"].map((name) => textOf(params.get(name)));
  if (!SIGN_IN_RE.test(state) || code.length > 2048 || (from !== "" && from !== AUTH)) return null;
  return { state, code };
}

export const stateKey = (state: string): Promise<string> => sha256Hex(`granola sign-in\n${state}`);

/** The page is acted on by its reader alone: in no frame, by no script, and
 *  telling no other site its address, which has the code in it. (Told to
 *  nobody at all, a browser would not say where the button's form is from
 *  either, which `handleSignedIn` asks.) */
const PAGE_HEADERS = {
  "cache-control": "no-store",
  "referrer-policy": "same-origin",
  "x-frame-options": "DENY",
  "content-security-policy":
    "default-src 'none'; style-src 'unsafe-inline'; font-src 'self'; img-src 'self'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'",
};

const page = (title: string, text: string, status: number, more = ""): Response =>
  shell(title, `<h1>${escapeHtml(title)}</h1>\n<p class="muted">${escapeHtml(text)}</p>${more}`, status, PAGE_HEADERS);

/** Whose Doklin it would be, and the button that says yes. */
export function askingPage(back: Back, whose: { name: string; email: string }, host: string): Response {
  const who = oneLineOf(whose.name) || whose.email;
  const hidden = (name: string, value: string): string => `<input type="hidden" name="${name}" value="${escapeHtml(value)}">`;
  return page(
    "Connect Granola",
    `Notes of your Granola meetings will go to ${who}’s Doklin at ${host}${who === whose.email ? "" : ` (${whose.email})`}. If that isn’t you, close this page and nothing is connected.`,
    200,
    `\n<form class="actions" method="post">${hidden("state", back.state)}${hidden("code", back.code)}<button class="button" type="submit">Connect</button></form>`,
  );
}

export const donePage = (): Response => page("Granola is connected", "You can close this page and go back to Doklin.", 200);
export const overPage = (): Response => page("Start again from Doklin", "This sign-in was used already, or took longer than fifteen minutes. In Doklin, press Connect again.", 410);
export const noPage = (): Response => page("Nothing was connected", "You can close this page. To connect Granola after all, press Connect in Doklin again.", 200);
export const downPage = (): Response => page("Granola isn’t answering", "Nothing was connected. In Doklin, press Connect again in a moment.", 503);
export const refusedPage = (): Response =>
  page(
    "Granola didn’t allow it",
    "This account’s meetings can’t be read by other apps. If your workspace has an admin, they can allow it in Granola’s settings. Then press Connect in Doklin again.",
    403,
  );
